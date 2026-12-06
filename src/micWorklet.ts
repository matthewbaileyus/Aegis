// Off-thread AudioWorklet microphone tap (RMS + optional 16kHz Int16 PCM / Float32 chunking)
// Falls back to ScriptProcessorNode only if AudioWorklet is unavailable in the host WebView.

export interface MicTapFrame {
  rms: number;
  sampleCount: number;
  pcm16?: Int16Array;
  float32?: Float32Array;
}

export interface MicTapOptions {
  chunkSize?: number;
  downsampleTo16k?: boolean;
  emitFloat32?: boolean;
}

const WORKLET_CODE = `
class AegisMicTapProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.chunkSize = opts.chunkSize || 2048;
    this.downsampleTo16k = Boolean(opts.downsampleTo16k);
    this.emitFloat32 = Boolean(opts.emitFloat32);
    this.buf = new Float32Array(this.chunkSize);
    this.offset = 0;
  }

  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (!input || input.length === 0) return true;

    let readIdx = 0;
    while (readIdx < input.length) {
      const space = this.chunkSize - this.offset;
      const take = Math.min(space, input.length - readIdx);
      this.buf.set(input.subarray(readIdx, readIdx + take), this.offset);
      this.offset += take;
      readIdx += take;

      if (this.offset >= this.chunkSize) {
        let sum = 0;
        for (let i = 0; i < this.chunkSize; i++) {
          const s = this.buf[i];
          sum += s * s;
        }
        const rms = Math.sqrt(sum / this.chunkSize);
        const msg = { rms, sampleCount: this.chunkSize };
        const transfer = [];

        if (this.downsampleTo16k) {
          const ratio = sampleRate / 16000;
          const outLen = Math.round(this.chunkSize / ratio);
          const pcm = new Int16Array(outLen);
          let offRes = 0;
          let offBuf = 0;
          while (offRes < outLen) {
            const nextOff = Math.round((offRes + 1) * ratio);
            let accum = 0;
            let count = 0;
            for (let i = offBuf; i < nextOff && i < this.chunkSize; i++) {
              accum += this.buf[i];
              count++;
            }
            const sample = count > 0 ? accum / count : 0;
            const clamped = sample < -1 ? -1 : sample > 1 ? 1 : sample;
            pcm[offRes] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
            offRes++;
            offBuf = nextOff;
          }
          msg.pcm16 = pcm;
          transfer.push(pcm.buffer);
        }

        if (this.emitFloat32) {
          const copy = new Float32Array(this.chunkSize);
          copy.set(this.buf);
          msg.float32 = copy;
          transfer.push(copy.buffer);
        }

        this.port.postMessage(msg, transfer);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("aegis-mic-tap", AegisMicTapProcessor);
`;

const registeredContexts = new WeakSet<AudioContext>();
let cachedWorkletUrl: string | null = null;

function getWorkletUrl(): string {
  if (!cachedWorkletUrl) {
    const blob = new Blob([WORKLET_CODE], { type: "application/javascript" });
    cachedWorkletUrl = URL.createObjectURL(blob);
  }
  return cachedWorkletUrl;
}

function downsampleToInt16Fallback(input: Float32Array, inRate: number): Int16Array {
  const ratio = inRate / 16000;
  const outLen = Math.round(input.length / ratio);
  const pcm = new Int16Array(outLen);
  let offRes = 0;
  let offBuf = 0;
  while (offRes < outLen) {
    const nextOff = Math.round((offRes + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offBuf; i < nextOff && i < input.length; i++) {
      accum += input[i];
      count++;
    }
    const sample = count > 0 ? accum / count : 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    pcm[offRes] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    offRes++;
    offBuf = nextOff;
  }
  return pcm;
}

export async function createMicTapNode(
  ctx: AudioContext,
  options: MicTapOptions,
  onFrame: (frame: MicTapFrame) => void
): Promise<AudioNode> {
  const chunkSize = options.chunkSize ?? 2048;

  if (ctx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
    try {
      if (!registeredContexts.has(ctx)) {
        await ctx.audioWorklet.addModule(getWorkletUrl());
        registeredContexts.add(ctx);
      }
      const node = new AudioWorkletNode(ctx, "aegis-mic-tap", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        processorOptions: {
          chunkSize,
          downsampleTo16k: Boolean(options.downsampleTo16k),
          emitFloat32: Boolean(options.emitFloat32),
        },
      });
      node.port.onmessage = (ev: MessageEvent<MicTapFrame>) => {
        onFrame(ev.data);
      };
      return node;
    } catch (err) {
      console.warn("AudioWorklet unavailable, falling back to ScriptProcessorNode:", err);
    }
  }

  // Fallback for environments without AudioWorklet
  const proc = ctx.createScriptProcessor(chunkSize, 1, 1);
  proc.onaudioprocess = (ev) => {
    const input = ev.inputBuffer.getChannelData(0);
    let sum = 0;
    for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
    const frame: MicTapFrame = {
      rms: Math.sqrt(sum / input.length),
      sampleCount: input.length,
    };
    if (options.downsampleTo16k) {
      frame.pcm16 = downsampleToInt16Fallback(input, ctx.sampleRate);
    }
    if (options.emitFloat32) {
      const copy = new Float32Array(input.length);
      copy.set(input);
      frame.float32 = copy;
    }
    onFrame(frame);
  };
  return proc;
}
