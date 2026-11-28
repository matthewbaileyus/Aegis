import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { noteExternalMediaActivity } from "./mediaDuck";

export interface AecAudioFrame {
  pcm16_b64: string;
  clean_rms: number;
  ref_rms: number;
  canceling: boolean;
}

export interface AecTelemetry {
  cleanRms: number;
  refRms: number;
  canceling: boolean;
  lastVoiceAt: number;
  updatedAt: number;
}

export interface SmartMicHandle {
  stream: MediaStream;
  usingSystemAec: boolean;
  release: () => void;
}

const AEC_PREF_KEY = "aegis_system_aec";

let activeAecConsumers = 0;
const telemetry: AecTelemetry = {
  cleanRms: 0,
  refRms: 0,
  canceling: false,
  lastVoiceAt: 0,
  updatedAt: 0,
};

export function isSystemAecEnabled(): boolean {
  return localStorage.getItem(AEC_PREF_KEY) !== "0";
}

export function setSystemAecEnabled(enabled: boolean) {
  localStorage.setItem(AEC_PREF_KEY, enabled ? "1" : "0");
}

export function getAecTelemetry(): AecTelemetry {
  return telemetry;
}

function decodePcm16Base64ToFloat(b64: string): Float32Array {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
  const view = new Int16Array(bytes.buffer, 0, Math.floor(len / 2));
  const out = new Float32Array(view.length);
  for (let i = 0; i < view.length; i++) out[i] = view[i] / 32768;
  return out;
}

/**
 * Acquires a microphone MediaStream.
 * When Windows WASAPI System-Wide Echo Cancellation is enabled, captures the mic +
 * speaker loopback in Rust, cancels playing video/music audio via PBFDAF AEC, and
 * bridges the clean 16 kHz voice stream into a standard WebAudio MediaStream.
 * Automatically falls back to browser getUserMedia if disabled or unavailable.
 */
export async function acquireSmartMicStream(): Promise<SmartMicHandle> {
  if (isSystemAecEnabled()) {
    try {
      await invoke<boolean>("aec_start");
      activeAecConsumers += 1;

      const ctx = new AudioContext({ sampleRate: 16000 });
      if (ctx.state === "suspended") {
        await ctx.resume().catch(() => {});
      }

      const dest = ctx.createMediaStreamDestination();
      const processor = ctx.createScriptProcessor(512, 1, 1);

      // Ring buffer holding up to ~192 ms (3072 samples at 16 kHz)
      const RING_CAP = 4096;
      const ring = new Float32Array(RING_CAP);
      let writeIdx = 0;
      let readIdx = 0;
      let available = 0;
      let primed = false;

      const pushSamples = (samples: Float32Array) => {
        // Keep latency tight: if more than ~128 ms queued, drop oldest
        const maxQueued = 2048;
        if (available + samples.length > maxQueued) {
          const drop = available + samples.length - maxQueued;
          readIdx = (readIdx + drop) % RING_CAP;
          available = Math.max(0, available - drop);
        }
        for (let i = 0; i < samples.length; i++) {
          ring[writeIdx] = samples[i];
          writeIdx = (writeIdx + 1) % RING_CAP;
          if (available < RING_CAP) available++;
          else readIdx = (readIdx + 1) % RING_CAP;
        }
        if (!primed && available >= 512) {
          primed = true;
        }
      };

      processor.onaudioprocess = (ev) => {
        const out = ev.outputBuffer.getChannelData(0);
        if (!primed) {
          out.fill(0);
          return;
        }
        for (let i = 0; i < out.length; i++) {
          if (available > 0) {
            out[i] = ring[readIdx];
            readIdx = (readIdx + 1) % RING_CAP;
            available--;
          } else {
            out[i] = 0;
          }
        }
      };

      // Connect a silent dummy source so ScriptProcessorNode always fires in Chromium/WebView2
      const dummyOsc = ctx.createConstantSource();
      dummyOsc.offset.value = 0;
      dummyOsc.connect(processor);
      processor.connect(dest);
      dummyOsc.start();

      let released = false;
      const unlisten: UnlistenFn = await listen<AecAudioFrame>("aec-audio-frame", (ev) => {
        if (released) return;
        const p = ev.payload;
        if (!p || !p.pcm16_b64) return;
        const now = Date.now();
        telemetry.cleanRms = p.clean_rms;
        telemetry.refRms = p.ref_rms;
        telemetry.canceling = p.canceling;
        telemetry.updatedAt = now;
        noteExternalMediaActivity(p.ref_rms);
        if (p.clean_rms > 0.014) {
          telemetry.lastVoiceAt = now;
        }
        pushSamples(decodePcm16Base64ToFloat(p.pcm16_b64));
      });

      const release = () => {
        if (released) return;
        released = true;
        try { unlisten(); } catch {}
        try { dummyOsc.stop(); } catch {}
        try { processor.disconnect(); } catch {}
        try { ctx.close(); } catch {}
        dest.stream.getTracks().forEach((t) => t.stop());
        activeAecConsumers = Math.max(0, activeAecConsumers - 1);
        if (activeAecConsumers === 0) {
          void invoke("aec_stop").catch(() => {});
        }
      };

      return { stream: dest.stream, usingSystemAec: true, release };
    } catch (err) {
      console.warn("WASAPI System AEC unavailable, falling back to browser mic:", err);
      activeAecConsumers = Math.max(0, activeAecConsumers - 1);
    }
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  return {
    stream,
    usingSystemAec: false,
    release: () => {
      stream.getTracks().forEach((t) => t.stop());
    },
  };
}
