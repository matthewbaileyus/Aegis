import { invoke } from "@tauri-apps/api/core";
import * as overview from "./sessionOverview";
import { ReplyTurn } from "./replyFiles";
import type { LiveStatus, McpToolInfo, UploadAttachment } from "./geminiLive";
import { executeUnifiedTool, getEnabledToolDefs, getMemoryPromptSuffix } from "./localTools";
import { getCachedSecret } from "./secrets";
import { acquireSmartMicStream } from "./aecMic";
import type { SmartMicHandle } from "./aecMic";
import {
  keepMediaPaused,
  onExchangeEnded,
  onModelSpeakingChange,
  onUserVoiceExchangeStart,
} from "./mediaDuck";

interface LiveCallbacks {
  onStatus: (status: LiveStatus, detail?: string) => void;
  onAudioLevel: (level: number) => void;
}

const OPENAI_REALTIME_MODEL = "gpt-realtime";

export class OpenAILiveEngine {
  private destroyed = false;
  private sessionId = 0;
  private cb: LiveCallbacks;
  private apiKey = getCachedSecret("key_chatgpt");
  private voiceName = (localStorage.getItem("aegis_voice_chatgpt") || "marin").trim();
  private muted = false;
  private visionEnabled = false;
  private micHandle: SmartMicHandle | null = null;
  private micStream: MediaStream | null = null;
  private inputCtx: AudioContext | null = null;
  private micGate: GainNode | null = null;
  private gatedDest: MediaStreamAudioDestinationNode | null = null;
  private gateOpenUntil = 0;
  private processor: ScriptProcessorNode | null = null;
  private rawRecorder: ScriptProcessorNode | null = null;
  private preRoll: Float32Array[] = [];
  private replayingPreRoll = false;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private remoteAudio: HTMLAudioElement | null = null;
  private outputCtx: AudioContext | null = null;
  private outputAnalyser: AnalyserNode | null = null;
  private analyserData: Uint8Array<ArrayBuffer> | null = null;
  private meterTimer: number | null = null;
  private sleepTimer: number | null = null;
  private connecting = false;
  private speakingFrames = 0;
  private isModelSpeaking = false;
  private responseAudioDone = false;
  private silentSpeakingTicks = 0;
  private response = new ReplyTurn();
  private mcpTools: McpToolInfo[] = [];
  private mcpMap = new Map<string, McpToolInfo>();
  private lastStatus: LiveStatus | "" = "";

  constructor(cb: LiveCallbacks) {
    this.cb = cb;
  }

  private emitStatus(status: LiveStatus, detail?: string, force = false) {
    if (this.destroyed) return;
    if (!force && this.lastStatus === status) return;
    this.lastStatus = status;
    overview.liveStatus(status, detail);
    this.cb.onStatus(status, detail);
  }

  private getKey(): string {
    const stored = getCachedSecret("key_chatgpt");
    if (stored) this.apiKey = stored;
    return this.apiKey;
  }

  setApiKey(key: string) {
    this.apiKey = key.trim();
    if (this.apiKey && !this.muted && !this.pc) {
      this.emitStatus("standby", "OpenAI Ready", true);
    }
  }

  setVoice(name: string) {
    this.voiceName = (name || "marin").trim();
    localStorage.setItem("aegis_voice_chatgpt", this.voiceName);
    this.disconnectSession();
    if (!this.muted) this.emitStatus("standby", "Voice: " + this.voiceName, true);
  }

  async previewVoice(name: string) {
    this.setVoice(name);
    await this.ensureMic();
    await this.connectSession(`Greet me in one short sentence saying your voice is ${this.voiceName} and Aegis is ready.`);
  }

  setGoogleSearch(_enabled: boolean) {}
  setPcApps(enabled: boolean) {
    localStorage.setItem("aegis_tool_pc_apps", enabled ? "1" : "0");
    this.disconnectSession();
  }
  setDesktopControl(enabled: boolean) {
    localStorage.setItem("aegis_tool_desktop_control", enabled ? "1" : "0");
    this.disconnectSession();
  }
  setPluginEnabled(pluginId: string, enabled: boolean, label: string) {
    localStorage.setItem(`aegis_tool_${pluginId}`, enabled ? "1" : "0");
    overview.activity(`${label} ${enabled ? "ON" : "OFF"}`);
    this.disconnectSession();
  }

  async refreshMcpTools(reconnect = true) {
    try {
      this.mcpTools = await invoke<McpToolInfo[]>("mcp_list_tools");
      if (reconnect && this.pc) this.disconnectSession();
    } catch {}
  }

  async setVisionEnabled(enabled: boolean): Promise<boolean> {
    this.visionEnabled = enabled;
    localStorage.setItem("aegis_vision", enabled ? "1" : "0");
    localStorage.setItem("aegis_tool_desktop_control", enabled ? "1" : "0");
    overview.activity(enabled ? "Screen Vision & Desktop Control ON" : "Screen Vision & Desktop Control OFF");
    if (this.pc) this.disconnectSession();
    return enabled;
  }

  async setMuted(muted: boolean) {
    this.muted = muted;
    if (muted) {
      this.disconnectSession();
      this.cb.onAudioLevel(0);
      this.emitStatus("muted", "Mic Muted", true);
    } else {
      await this.ensureMic();
      if (this.micStream) this.emitStatus("standby", "OpenAI Standby", true);
    }
  }

  async startLocalMonitor() {
    if (!this.muted) {
      await this.ensureMic();
      if (this.micStream) this.emitStatus("standby", "OpenAI Ready", true);
    }
  }

  async sendUploadedFiles(attachments: UploadAttachment[], note: string) {
    const text = [
      ...attachments.map((a) => (a.text ? `[File ${a.name}]\n${a.text}` : `[Attached file: ${a.name}]`)),
      note.trim() || "Confirm you received these files and ask how I'd like to use them.",
    ].join("\n\n");
    await this.ensureMic();
    await this.connectSession(text);
  }

  async reloadAudioInput() {
    this.disconnectSession();
    if (this.rawRecorder) { try { this.rawRecorder.disconnect(); } catch {} this.rawRecorder = null; }
    if (this.processor) { try { this.processor.disconnect(); } catch {} this.processor = null; }
    if (this.micHandle) { this.micHandle.release(); this.micHandle = null; }
    this.micStream = null;
    if (this.inputCtx) { try { this.inputCtx.close(); } catch {} this.inputCtx = null; }
    if (!this.muted) {
      await this.ensureMic();
      if (this.micStream) this.emitStatus("standby", "Audio input refreshed", true);
    }
  }

  private async ensureMic() {
    if (this.destroyed || (this.micStream && this.inputCtx)) return;
    try {
      const handle = await acquireSmartMicStream();
      if (this.destroyed) {
        handle.release();
        return;
      }
      this.micHandle = handle;
      const stream = handle.stream;
      this.micStream = stream;
      if (handle.usingSystemAec) {
        overview.activity("System-Wide Echo Cancellation active (WASAPI AEC)");
      }
      this.inputCtx = new AudioContext();
      const source = this.inputCtx.createMediaStreamSource(stream);
      this.micGate = this.inputCtx.createGain();
      this.micGate.gain.value = 0;
      this.gatedDest = this.inputCtx.createMediaStreamDestination();
      source.connect(this.micGate);
      this.micGate.connect(this.gatedDest);

      // Voice-band bandpass filter (450 Hz) for the detector branch only so high-frequency keyboard clacks & mouse clicks are ignored.
      const voiceFilter = this.inputCtx.createBiquadFilter();
      voiceFilter.type = "bandpass";
      voiceFilter.frequency.value = 450;
      voiceFilter.Q.value = 0.9;

      this.processor = this.inputCtx.createScriptProcessor(2048, 1, 1);
      this.rawRecorder = this.inputCtx.createScriptProcessor(2048, 1, 1);
      const silent = this.inputCtx.createGain();
      silent.gain.value = 0;

      this.rawRecorder.onaudioprocess = (ev) => {
        if (this.destroyed || this.muted || (this.pc && !this.connecting)) return;
        const raw = ev.inputBuffer.getChannelData(0);
        const copy = new Float32Array(raw.length);
        copy.set(raw);
        this.preRoll.push(copy);
        const maxChunks = this.connecting ? 240 : 12;
        if (this.preRoll.length > maxChunks) {
          this.preRoll.splice(0, this.preRoll.length - maxChunks);
        }
      };

      this.processor.onaudioprocess = (ev) => {
        if (this.destroyed || this.muted) {
          if (this.micGate) this.micGate.gain.value = 0;
          return;
        }
        const input = ev.inputBuffer.getChannelData(0);
        let sum = 0;
        for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
        const rms = Math.sqrt(sum / input.length);
        overview.micSample(rms * 2.2, this.isModelSpeaking);
        if (!this.isModelSpeaking) {
          this.cb.onAudioLevel(rms > 0.008 ? Math.min(1, rms * 18) : 0);
        }
        const nowMs = performance.now();
        if (rms > 0.009) {
          this.speakingFrames++;
          if (this.speakingFrames >= 2) {
            this.gateOpenUntil = nowMs + 1600;
            if (this.speakingFrames >= 3 && !this.isModelSpeaking) {
              onUserVoiceExchangeStart();
            }
            if (this.pc) {
              this.resetSleepTimer();
            } else if (!this.connecting && this.speakingFrames >= 3) {
              const key = this.getKey();
              if (!key) this.emitStatus("no-key", "Add OpenAI key in Dashboard");
              else void this.connectSession();
            }
          }
        } else {
          this.speakingFrames = Math.max(0, this.speakingFrames - 1);
        }
        if (this.micGate) {
          this.micGate.gain.value =
            !this.isModelSpeaking && !this.replayingPreRoll && nowMs < this.gateOpenUntil ? 1 : 0;
        }
      };

      source.connect(this.rawRecorder);
      this.rawRecorder.connect(silent);
      source.connect(voiceFilter);
      voiceFilter.connect(this.processor);
      this.processor.connect(silent);
      silent.connect(this.inputCtx.destination);
    } catch (err: any) {
      this.emitStatus("error", "Mic blocked: " + (err?.message || "check Windows mic"), true);
    }
  }

  private async connectSession(initialPrompt?: string) {
    const key = this.getKey();
    if (this.destroyed || this.muted || !key) {
      if (!key) this.emitStatus("no-key", "Add OpenAI key in Dashboard", true);
      return;
    }
    if (this.connecting || this.pc) {
      this.disconnectSession();
    }
    const myId = ++this.sessionId;
    this.connecting = true;
    overview.startConnection();
    this.emitStatus("connecting", `OpenAI (${this.voiceName})...`, true);

    let pc: RTCPeerConnection | null = null;
    try {
      await this.refreshMcpTools(false);
      if (this.destroyed || myId !== this.sessionId) return;
      const { defs, mcpMap } = getEnabledToolDefs(this.visionEnabled, this.mcpTools);
      this.mcpMap = mcpMap;

      const toolSpecs = defs.map((d) => ({
        type: "function",
        name: d.name,
        description: d.description,
        parameters: d.parameters,
      }));
      const memorySuffix = await getMemoryPromptSuffix();
      if (this.destroyed || myId !== this.sessionId) return;
      const systemInstructions =
        "You are Aegis, a sharp, friendly desktop AI companion floating on the user's Windows screen. Always respond in English unless the user clearly speaks to you in another language. When Screen Vision is enabled, ALWAYS call inspect_screen before answering any question about what is on the screen or before clicking UI elements—never guess what is on the screen. When navigating to a known website section (like GitHub Settings -> https://github.com/settings/profile), prefer open_url directly instead of clicking tiny top-right icons. Never click near the top-right Windows close button (x>=965, y<=35). Keep spoken replies concise and natural." +
        memorySuffix;

      const sessionInfo = await invoke<any>("openai_realtime_session", {
        apiKey: key,
        body: {
          session: {
            type: "realtime",
            model: OPENAI_REALTIME_MODEL,
            instructions: systemInstructions,
            audio: {
              input: {
                noise_reduction: { type: "near_field" },
                turn_detection: {
                  type: "semantic_vad",
                  eagerness: "low",
                },
              },
              output: {
                voice: this.voiceName || "marin",
              },
            },
            tools: toolSpecs,
            tool_choice: "auto",
          },
        },
      });
      if (this.destroyed || myId !== this.sessionId) return;

      const ephemeralKey = sessionInfo?.value || sessionInfo?.client_secret?.value;
      if (!ephemeralKey) throw new Error("OpenAI did not return a realtime client secret.");

      pc = new RTCPeerConnection();
      this.pc = pc;

      const audioEl = document.createElement("audio");
      audioEl.autoplay = true;
      this.remoteAudio = audioEl;

      pc.ontrack = (e) => {
        if (this.destroyed || myId !== this.sessionId) return;
        const stream = e.streams[0];
        audioEl.srcObject = stream;
        try {
          this.outputCtx = new AudioContext();
          const src = this.outputCtx.createMediaStreamSource(stream);
          this.outputAnalyser = this.outputCtx.createAnalyser();
          this.outputAnalyser.fftSize = 256;
          this.analyserData = new Uint8Array(new ArrayBuffer(this.outputAnalyser.fftSize));
          src.connect(this.outputAnalyser);
          this.startSpeakingMeter();
        } catch {}
      };

      const sendStream = this.gatedDest?.stream || this.micStream;
      if (sendStream) {
        for (const track of sendStream.getAudioTracks()) {
          pc.addTrack(track, sendStream);
        }
      }

      const dc = pc.createDataChannel("oai-events");
      this.dc = dc;

      dc.onopen = () => {
        if (this.destroyed || myId !== this.sessionId) return;
        this.connecting = false;
        overview.connected(OPENAI_REALTIME_MODEL, this.voiceName);
        this.emitStatus("listening", `OpenAI · ${this.voiceName}`, true);
        this.resetSleepTimer();
        dc.send(JSON.stringify({
          type: "session.update",
          session: {
            type: "realtime",
            instructions: systemInstructions,
            tools: toolSpecs,
            tool_choice: "auto",
          },
        }));
        overview.activity(`OpenAI tools ready (${toolSpecs.length})`);
        if (initialPrompt) {
          this.preRoll = [];
          dc.send(JSON.stringify({
            type: "conversation.item.create",
            item: { type: "message", role: "user", content: [{ type: "input_text", text: initialPrompt }] },
          }));
          dc.send(JSON.stringify({ type: "response.create" }));
        } else if (this.preRoll.length > 0 && this.inputCtx && this.gatedDest) {
          this.replayStartupAudio(myId);
        }
      };

      dc.onmessage = (ev) => {
        if (this.destroyed || myId !== this.sessionId) return;
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "error") {
            const errMsg = msg.error?.message || msg.error?.code || "OpenAI Realtime error";
            overview.activity(`OpenAI error · ${String(errMsg).slice(0, 120)}`);
            console.error("OpenAI Realtime error:", msg.error);
          } else if (
            (msg.type === "response.output_audio_transcript.done" || msg.type === "response.audio_transcript.done") &&
            typeof msg.transcript === "string"
          ) {
            overview.addTranscript("assistant", msg.transcript);
          } else if (
            msg.type === "conversation.item.input_audio_transcription.completed" &&
            typeof msg.transcript === "string"
          ) {
            overview.addTranscript("user", msg.transcript);
          } else if (msg.type === "response.audio.delta" || msg.type === "output_audio_buffer.started") {
            this.isModelSpeaking = true;
            this.responseAudioDone = false;
            this.silentSpeakingTicks = 0;
            onModelSpeakingChange(true);
            this.emitStatus("speaking");
            this.resetSleepTimer();
          } else if (msg.type === "output_audio_buffer.stopped") {
            this.isModelSpeaking = false;
            this.responseAudioDone = false;
            this.silentSpeakingTicks = 0;
            onModelSpeakingChange(false);
            this.cb.onAudioLevel(0);
            this.response.end();
            this.response = new ReplyTurn();
            if (!this.muted) this.emitStatus("listening");
          } else if (msg.type === "response.done") {
            // Generation finished, but WebRTC audio buffer may still be playing for several seconds.
            // Keep speaking state active until output_audio_buffer.stopped (or real audio silence).
            this.responseAudioDone = true;
            if (!this.isModelSpeaking) {
              onModelSpeakingChange(false);
              this.response.end();
              this.response = new ReplyTurn();
              if (!this.muted) this.emitStatus("listening");
            }
          } else if (msg.type === "response.function_call_arguments.done") {
            keepMediaPaused();
            const callId = msg.call_id;
            const fnName = msg.name;
            overview.activity(`Tool call · ${fnName}`);
            let parsedArgs: Record<string, any> = {};
            try { parsedArgs = JSON.parse(msg.arguments || "{}"); } catch {}
            void (async () => {
              const result = await executeUnifiedTool(fnName, parsedArgs, {
                visionEnabled: this.visionEnabled,
                turn: this.response,
                mcpMap: this.mcpMap,
              });
              if (myId === this.sessionId && this.dc?.readyState === "open") {
                this.dc.send(JSON.stringify({
                  type: "conversation.item.create",
                  item: { type: "function_call_output", call_id: callId, output: JSON.stringify(result) },
                }));
                this.dc.send(JSON.stringify({ type: "response.create" }));
              }
            })();
          }
        } catch {}
      };

      const offer = await pc.createOffer();
      if (this.destroyed || myId !== this.sessionId) { pc.close(); return; }
      await pc.setLocalDescription(offer);
      if (this.destroyed || myId !== this.sessionId) { pc.close(); return; }

      const sdpResp = await fetch("https://api.openai.com/v1/realtime/calls", {
        method: "POST",
        body: offer.sdp,
        headers: {
          Authorization: `Bearer ${ephemeralKey}`,
          "Content-Type": "application/sdp",
        },
      });
      if (this.destroyed || myId !== this.sessionId) { pc.close(); return; }
      if (!sdpResp.ok) {
        const errText = await sdpResp.text().catch(() => "");
        throw new Error(`OpenAI WebRTC failed (HTTP ${sdpResp.status}) ${errText.slice(0, 80)}`);
      }
      const answerSdp = await sdpResp.text();
      if (this.destroyed || myId !== this.sessionId) { pc.close(); return; }
      await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
    } catch (err: any) {
      if (pc && pc !== this.pc) { try { pc.close(); } catch {} }
      if (this.destroyed || myId !== this.sessionId) return;
      this.connecting = false;
      this.disconnectSession();
      this.emitStatus("error", String(err?.message || err).slice(0, 48), true);
    }
  }

  private replayStartupAudio(myId: number) {
    if (!this.inputCtx || !this.gatedDest || this.preRoll.length === 0) return;
    const chunks = this.preRoll;
    this.preRoll = [];
    const sampleRate = this.inputCtx.sampleRate;
    const totalSamples = chunks.reduce((acc, c) => acc + c.length, 0);
    const trailingSilence = Math.round(sampleRate * 0.45);
    const buf = this.inputCtx.createBuffer(1, totalSamples + trailingSilence, sampleRate);
    const data = buf.getChannelData(0);
    let offset = 0;
    for (const c of chunks) {
      data.set(c, offset);
      offset += c.length;
    }
    this.replayingPreRoll = true;
    if (this.micGate) this.micGate.gain.value = 0;
    const src = this.inputCtx.createBufferSource();
    src.buffer = buf;
    src.connect(this.gatedDest);
    src.onended = () => {
      if (myId === this.sessionId) {
        this.replayingPreRoll = false;
      }
      try { src.disconnect(); } catch {}
    };
    src.start();
  }

  private startSpeakingMeter() {
    if (this.meterTimer !== null) return;
    this.meterTimer = window.setInterval(() => {
      if (!this.outputAnalyser || !this.analyserData) return;
      if (!this.isModelSpeaking) return;
      this.outputAnalyser.getByteTimeDomainData(this.analyserData);
      let sum = 0;
      for (let i = 0; i < this.analyserData.length; i++) {
        const v = (this.analyserData[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / this.analyserData.length);
      this.cb.onAudioLevel(Math.min(1, rms * 5.5));
      if (this.responseAudioDone) {
        if (rms < 0.004) {
          this.silentSpeakingTicks++;
          if (this.silentSpeakingTicks >= 24) { // ~600ms of real silence after response.done
            this.isModelSpeaking = false;
            this.responseAudioDone = false;
            this.silentSpeakingTicks = 0;
            onModelSpeakingChange(false);
            this.cb.onAudioLevel(0);
            this.response.end();
            this.response = new ReplyTurn();
            if (!this.muted) this.emitStatus("listening");
          }
        } else {
          this.silentSpeakingTicks = 0;
        }
      }
    }, 25);
  }

  private resetSleepTimer() {
    if (this.sleepTimer) window.clearTimeout(this.sleepTimer);
    this.sleepTimer = window.setTimeout(() => {
      if (!this.isModelSpeaking) {
        this.disconnectSession();
        if (!this.muted) this.emitStatus("standby", "OpenAI Standby");
      } else {
        this.resetSleepTimer();
      }
    }, 20000);
  }

  disconnectSession() {
    this.sessionId++;
    onExchangeEnded();
    this.preRoll = [];
    this.replayingPreRoll = false;
    if (this.sleepTimer) { window.clearTimeout(this.sleepTimer); this.sleepTimer = null; }
    if (this.meterTimer !== null) { window.clearInterval(this.meterTimer); this.meterTimer = null; }
    if (this.dc) { try { this.dc.close(); } catch {} this.dc = null; }
    if (this.pc) { try { this.pc.close(); } catch {} this.pc = null; }
    if (this.remoteAudio) {
      try { this.remoteAudio.pause(); } catch {}
      this.remoteAudio.srcObject = null;
      this.remoteAudio = null;
    }
    if (this.outputCtx) { try { this.outputCtx.close(); } catch {} this.outputCtx = null; }
    this.outputAnalyser = null;
    this.analyserData = null;
    this.isModelSpeaking = false;
    this.connecting = false;
    this.speakingFrames = 0;
    this.cb.onAudioLevel(0);
    overview.disconnected();
  }

  destroy() {
    this.destroyed = true;
    this.disconnectSession();
    if (this.rawRecorder) { try { this.rawRecorder.disconnect(); } catch {} this.rawRecorder = null; }
    if (this.processor) { try { this.processor.disconnect(); } catch {} this.processor = null; }
    if (this.micHandle) { this.micHandle.release(); this.micHandle = null; }
    if (this.micStream) { this.micStream.getTracks().forEach((t) => t.stop()); this.micStream = null; }
    if (this.inputCtx) { try { this.inputCtx.close(); } catch {} this.inputCtx = null; }
  }
}
