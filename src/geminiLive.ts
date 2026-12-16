import * as overview from "./sessionOverview";
import { ReplyTurn, inlineFile, linkedFile } from "./replyFiles";
import { executeUnifiedTool, getEnabledToolDefs, getMemoryPromptSuffix } from "./localTools";
import { getCachedSecret } from "./secrets";
import { acquireSmartMicStream } from "./aecMic";
import type { SmartMicHandle } from "./aecMic";
import { createMicTapNode } from "./micWorklet";
import {
  onExchangeEnded,
  onModelSpeakingChange,
  onUserVoiceExchangeStart,
} from "./mediaDuck";
import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { GoogleGenAI, Modality, Type } from "@google/genai";

export type LiveStatus = "muted" | "standby" | "connecting" | "listening" | "speaking" | "no-key" | "error";

export interface UploadAttachment {
  name: string;
  mimeType: string;
  data?: string;
  text?: string;
}

export interface McpToolInfo {
  serverId: string;
  serverName: string;
  name: string;
  description: string;
  inputSchema: any;
}

export function migrateAegisStorage() {
  if (localStorage.getItem("aegis_migrated_v1") === "1") return;
  const pairs: [string, string][] = [
    ["aetheris_theme", "aegis_theme"],
    ["aetheris_voice", "aegis_voice"],
    ["aetheris_voice_chatgpt", "aegis_voice_chatgpt"],
    ["aetheris_voice_claude", "aegis_voice_claude"],
    ["aetheris_hotkey", "aegis_hotkey"],
    ["aetheris_tool_g_search", "aegis_tool_g_search"],
    ["aetheris_tool_pc_apps", "aegis_tool_pc_apps"],
    ["aetheris_tool_github", "aegis_tool_github"],
    ["aetheris_tool_figma", "aegis_tool_figma"],
    ["aetheris_tool_higgsfield", "aegis_tool_higgsfield"],
    ["aetheris_tool_local_fs", "aegis_tool_local_fs"],
    ["aetheris_tool_vercel", "aegis_tool_vercel"],
    ["aetheris_tool_linear", "aegis_tool_linear"],
  ];
  for (const [oldKey, newKey] of pairs) {
    const val = localStorage.getItem(oldKey);
    if (val !== null && localStorage.getItem(newKey) === null) {
      localStorage.setItem(newKey, val);
    }
  }
  localStorage.setItem("aegis_migrated_v1", "1");
}

function jsonSchemaToGemini(schema: any): any {
  if (!schema || typeof schema !== "object") {
    return { type: Type.OBJECT, properties: {} };
  }
  const rawType = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  const typeMap: Record<string, any> = {
    string: Type.STRING,
    number: Type.NUMBER,
    integer: Type.INTEGER,
    boolean: Type.BOOLEAN,
    array: Type.ARRAY,
    object: Type.OBJECT,
  };
  const out: any = {
    type: typeMap[String(rawType || "object").toLowerCase()] || Type.OBJECT,
  };
  if (typeof schema.description === "string" && schema.description) {
    out.description = schema.description.slice(0, 240);
  }
  if (out.type === Type.OBJECT) {
    const props: Record<string, any> = {};
    if (schema.properties && typeof schema.properties === "object") {
      for (const [k, v] of Object.entries(schema.properties)) {
        props[k] = jsonSchemaToGemini(v);
      }
    }
    out.properties = props;
    if (Array.isArray(schema.required) && schema.required.length > 0) {
      out.required = schema.required.filter((r: unknown) => typeof r === "string" && r in props);
    }
  } else if (out.type === Type.ARRAY) {
    out.items = jsonSchemaToGemini(schema.items || { type: "string" });
  }
  return out;
}

interface LiveCallbacks {
  onStatus: (status: LiveStatus, detail?: string) => void;
  onAudioLevel: (level: number) => void;
}

const MODELS = [
  "gemini-3.8-live",
  "gemini-2.5-flash-native-audio-latest",
  "gemini-3.1-flash-live-preview",
];

function arrayBufferToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToInt16(base64: string): Int16Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Int16Array(bytes.buffer);
}

let singletonEngine: GeminiLiveEngine | null = null;

export class GeminiLiveEngine {
  private destroyed = false;
  private sessionId = 0;
  private cb: LiveCallbacks;
  private apiKey = "";
  private voiceName = localStorage.getItem("aegis_voice") || "Aoede";
  private muted = false;
  private lastStatus: LiveStatus | "" = "";
  private micHandle: SmartMicHandle | null = null;
  private micStream: MediaStream | null = null;
  private inputCtx: AudioContext | null = null;
  private outputCtx: AudioContext | null = null;
  private outputAnalyser: AnalyserNode | null = null;
  private analyserData: Uint8Array<ArrayBuffer> | null = null;
  private speakingMeterTimer: number | null = null;
  private processor: AudioNode | null = null;
  private session: any = null;
  private connecting = false;
  private nextPlayTime = 0;
  private response = new ReplyTurn();
  private measuredReplies = new WeakSet<ReplyTurn>();
  private activeSources: AudioBufferSourceNode[] = [];
  private sleepTimer: number | null = null;
  private preRoll: string[] = [];
  private speakingFrames = 0;
  private isModelSpeaking = false;
  private speakingEndTimer: number | null = null;
  private visionEnabled = false;
  private visionInterval: number | null = null;
  private lastFrameSig = "";
  private pendingUpload: { attachments: UploadAttachment[]; note: string } | null = null;
  private mcpTools: McpToolInfo[] = [];

  constructor(cb: LiveCallbacks) {
    migrateAegisStorage();
    if (singletonEngine) singletonEngine.destroy();
    singletonEngine = this;
    this.cb = cb;
    this.voiceName = localStorage.getItem("aegis_voice") || "Aoede";
  }

  async refreshMcpTools(reconnect = true) {
    try {
      this.mcpTools = await invoke<McpToolInfo[]>("mcp_list_tools");
      if (reconnect && this.session) {
        this.disconnectSession();
      }
    } catch (err) {
      console.warn("Failed to refresh MCP tools:", err);
    }
  }

  private emitStatus(status: LiveStatus, detail?: string, force = false) {
    if (this.destroyed) return;
    if (!force && this.lastStatus === status) return;
    this.lastStatus = status;
    overview.liveStatus(status, detail);
    this.cb.onStatus(status, detail);
  }

  private getKey(): string {
    const stored = getCachedSecret("key_gemini");
    if (stored) this.apiKey = stored;
    return this.apiKey;
  }

  setGoogleSearch(enabled: boolean) {
    localStorage.setItem("aegis_tool_g_search", enabled ? "1" : "0");
    overview.activity(`Google Search Grounding ${enabled ? "ON" : "OFF"}`);
    this.disconnectSession();
    if (!this.muted) this.emitStatus("standby", enabled ? "Google Search ON" : "Google Search OFF", true);
  }

  setPcApps(enabled: boolean) {
    localStorage.setItem("aegis_tool_pc_apps", enabled ? "1" : "0");
    overview.activity(`Windows App & Window Control ${enabled ? "ON" : "OFF"}`);
    this.disconnectSession();
    if (!this.muted) this.emitStatus("standby", enabled ? "App Launcher ON" : "App Launcher OFF", true);
  }

  setDesktopControl(enabled: boolean) {
    localStorage.setItem("aegis_tool_desktop_control", enabled ? "1" : "0");
    overview.activity(`Desktop Control ${enabled ? "ON" : "OFF"}`);
    this.disconnectSession();
    if (!this.muted) this.emitStatus("standby", enabled ? "Desktop Control ON" : "Desktop Control OFF", true);
  }

  setPluginEnabled(pluginId: string, enabled: boolean, label: string) {
    localStorage.setItem(`aegis_tool_${pluginId}`, enabled ? "1" : "0");
    overview.activity(`${label} ${enabled ? "ON" : "OFF"}`);
    this.disconnectSession();
    if (!this.muted) this.emitStatus("standby", `${label} ${enabled ? "ON" : "OFF"}`, true);
  }

  setVoice(name: string) {
    this.voiceName = (name || "Aoede").trim();
    localStorage.setItem("aegis_voice", this.voiceName);
    this.disconnectSession();
    if (!this.muted) this.emitStatus("standby", "Voice: " + this.voiceName, true);
  }

  async previewVoice(name: string) {
    this.voiceName = (name || "Aoede").trim();
    localStorage.setItem("aegis_voice", this.voiceName);
    this.disconnectSession();
    const key = this.getKey();
    if (!key) {
      this.emitStatus("no-key", "Add Gemini key in Dashboard", true);
      return;
    }
    this.pendingUpload = {
      attachments: [],
      note: `Greet me in one short sentence saying your voice is ${this.voiceName} and you are ready to help.`,
    };
    await this.ensureAudio();
    this.connectSession(0);
  }

  async setVisionEnabled(enabled: boolean): Promise<boolean> {
    this.visionEnabled = enabled;
    localStorage.setItem("aegis_vision", enabled ? "1" : "0");
    localStorage.setItem("aegis_tool_desktop_control", enabled ? "1" : "0");
    overview.activity(enabled ? "Screen Vision & Desktop Control ON" : "Screen Vision & Desktop Control OFF");
    if (!enabled) {
      this.stopVisionLoop();
      this.lastFrameSig = "";
    }
    if (this.session) {
      this.disconnectSession();
    }
    return enabled;
  }

  private startVisionLoop() {
    this.stopVisionLoop();
    if (!this.visionEnabled || !this.session) return;
    this.lastFrameSig = "";
    this.sendScreenFrame(true);
    this.visionInterval = window.setInterval(() => {
      if (this.session && !this.muted && this.visionEnabled) {
        this.sendScreenFrame(false);
      }
    }, 2000);
  }

  private stopVisionLoop() {
    if (this.visionInterval) {
      window.clearInterval(this.visionInterval);
      this.visionInterval = null;
    }
  }

  private async sendScreenFrame(force = false) {
    if (this.destroyed || !this.session || !this.visionEnabled || this.muted) return;
    const myId = this.sessionId;
    try {
      const b64 = await invoke<string>("capture_screen_jpeg");
      if (this.destroyed || !this.visionEnabled || this.muted || !this.session || myId !== this.sessionId) return;
      if (!b64) return;
      const sig = b64.length + ":" + b64.slice(100, 140) + b64.slice(-40);
      if (!force && sig === this.lastFrameSig) return;
      this.lastFrameSig = sig;
      this.session.sendRealtimeInput({
        video: { data: b64, mimeType: "image/jpeg" },
      });
    } catch (err) {
      console.error("Native screen capture error:", err);
    }
  }

  async sendUploadedFiles(attachments: UploadAttachment[], note: string) {
    if (!attachments.length && !note.trim()) return;
    const key = this.getKey();
    if (!key) {
      this.emitStatus("no-key", "Add Gemini key in Dashboard", true);
      return;
    }
    this.pendingUpload = { attachments, note };
    if (this.session) {
      this.flushPendingUpload();
    } else {
      await this.ensureAudio();
      this.connectSession(0);
    }
  }

  private flushPendingUpload() {
    if (!this.session || !this.pendingUpload) return;
    const { attachments, note } = this.pendingUpload;
    this.pendingUpload = null;

    const parts: any[] = [];
    for (const att of attachments) {
      if (att.text !== undefined) {
        parts.push({ text: `[Attached file: ${att.name}]\n${att.text}` });
      } else if (att.data) {
        parts.push({ inlineData: { mimeType: att.mimeType, data: att.data } });
        parts.push({ text: `[Attached ${att.mimeType}: ${att.name}]` });
      }
    }
    const promptText = note.trim()
      ? note.trim()
      : `I just uploaded ${attachments.map((a) => a.name).join(", ")}. Briefly confirm you received it and ask how I'd like to use it.`;
    parts.push({ text: promptText });

    try {
      this.resetSleepTimer();
      this.session.sendClientContent({
        turns: [{ role: "user", parts }],
        turnComplete: true,
      });
    } catch (err) {
      console.error("Failed sending uploaded files:", err);
    }
  }

  setApiKey(key: string) {
    this.apiKey = key.trim();
    if (this.apiKey && !this.muted && !this.session) {
      this.emitStatus("standby", "Gemini Ready", true);
    }
  }

  async setMuted(muted: boolean) {
    this.muted = muted;
    if (muted) {
      this.disconnectSession();
      this.cb.onAudioLevel(0);
      this.emitStatus("muted", "Mic Muted", true);
    } else {
      await this.ensureAudio();
      if (this.micStream) this.emitStatus("standby", "Mic Active", true);
    }
  }

  async startLocalMonitor() {
    if (!this.muted) {
      await this.ensureAudio();
      if (this.micStream) this.emitStatus("standby");
    }
  }

  private ensureOutputAudio() {
    if (!this.outputCtx) {
      this.outputCtx = new AudioContext({ sampleRate: 24000 });
    }
    if (!this.outputAnalyser) {
      this.outputAnalyser = this.outputCtx.createAnalyser();
      this.outputAnalyser.fftSize = 256;
      this.outputAnalyser.connect(this.outputCtx.destination);
      this.analyserData = new Uint8Array(new ArrayBuffer(this.outputAnalyser.fftSize));
    }
    if (this.outputCtx.state === "suspended") {
      this.outputCtx.resume().catch(() => {});
    }
  }

  private startSpeakingMeter() {
    if (this.speakingMeterTimer !== null) return;
    this.speakingMeterTimer = window.setInterval(() => {
      if (this.destroyed || !this.isModelSpeaking || !this.outputAnalyser || !this.analyserData) {
        this.stopSpeakingMeter();
        return;
      }
      this.outputAnalyser.getByteTimeDomainData(this.analyserData);
      let sum = 0;
      for (let i = 0; i < this.analyserData.length; i++) {
        const v = (this.analyserData[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / this.analyserData.length);
      this.cb.onAudioLevel(Math.min(1, rms * 5.5));
    }, 25);
  }

  private stopSpeakingMeter() {
    if (this.speakingMeterTimer !== null) {
      window.clearInterval(this.speakingMeterTimer);
      this.speakingMeterTimer = null;
    }
  }

  async reloadAudioInput() {
    this.disconnectSession();
    if (this.processor) { try { this.processor.disconnect(); } catch {} this.processor = null; }
    if (this.micHandle) { this.micHandle.release(); this.micHandle = null; }
    this.micStream = null;
    if (this.inputCtx) { try { this.inputCtx.close(); } catch {} this.inputCtx = null; }
    if (!this.muted) {
      await this.ensureAudio();
      if (this.micStream) this.emitStatus("standby", "Audio input refreshed", true);
    }
  }

  private async ensureAudio() {
    if (this.destroyed) return;
    this.ensureOutputAudio();
    if (this.micStream && this.inputCtx) {
      if (this.inputCtx.state === "suspended") await this.inputCtx.resume();
      return;
    }
    try {
      const handle = await acquireSmartMicStream();
      if (this.destroyed) {
        handle.release();
        return;
      }
      this.micHandle = handle;
      this.micStream = handle.stream;
      if (handle.usingSystemAec) {
        overview.activity("System-Wide Echo Cancellation active (WASAPI AEC)");
      }
      this.inputCtx = new AudioContext();
      const source = this.inputCtx.createMediaStreamSource(this.micStream);
      const silentGain = this.inputCtx.createGain();
      silentGain.gain.value = 0;

      this.processor = await createMicTapNode(
        this.inputCtx,
        { chunkSize: 2048, downsampleTo16k: true },
        (frame) => {
          if (this.destroyed || this.muted || !frame.pcm16) return;
          const rms = frame.rms;
          overview.micSample(rms, this.isModelSpeaking);
          if (!this.isModelSpeaking) {
            this.cb.onAudioLevel(rms > 0.012 ? Math.min(1, rms * 9) : 0);
          }

          const b64 = arrayBufferToBase64(new Uint8Array(frame.pcm16.buffer));

          if (!this.session) {
            if (this.connecting) {
              // Keep the first words through model setup and fallback attempts.
              const maxChunks = Math.ceil(30 * (this.inputCtx?.sampleRate || 48000) / frame.sampleCount);
              if (this.preRoll.length < maxChunks) this.preRoll.push(b64);
            } else {
              this.preRoll.push(b64);
              if (this.preRoll.length > 8) this.preRoll.shift();
            }
          }

          if (rms > 0.017) {
            this.speakingFrames++;
            if (this.speakingFrames >= 2 && !this.isModelSpeaking) {
              onUserVoiceExchangeStart();
            }
            if (this.session) {
              this.resetSleepTimer();
            } else if (!this.connecting && this.speakingFrames >= 2) {
              const key = this.getKey();
              if (!key) {
                this.emitStatus("no-key", "Add Gemini key in Dashboard");
              } else {
                this.connectSession(0);
              }
            }
          } else {
            this.speakingFrames = Math.max(0, this.speakingFrames - 1);
          }

          if (this.session) {
            try {
              this.session.sendRealtimeInput({
                audio: { data: b64, mimeType: "audio/pcm;rate=16000" },
              });
            } catch {}
          }
        }
      );

      if (this.destroyed || !this.inputCtx) return;
      source.connect(this.processor);
      this.processor.connect(silentGain);
      silentGain.connect(this.inputCtx.destination);
    } catch (err: any) {
      console.error("Mic error:", err);
      this.emitStatus("error", "Mic blocked: " + (err?.message || "check Windows mic"), true);
    }
  }

  private async connectSession(modelIdx = 0) {
    const key = this.getKey();
    if (this.destroyed || this.connecting || this.session || this.muted || !key) return;
    const model = MODELS[modelIdx];
    if (!model) return;

    const myId = ++this.sessionId;
    if (modelIdx === 0) overview.startConnection();
    const activeV = (localStorage.getItem("aegis_voice") || this.voiceName || "Aoede").trim();
    this.connecting = true;
    this.emitStatus("connecting", `Waking (${activeV})...`, true);

    try {
      await this.refreshMcpTools(false);

      // Google AI Studio now issues "AQ." Auth Keys alongside classic "AIza..." keys.
      // For "AQ." keys, try minting a v1alpha ephemeral Live token first; if that fails,
      // fall back to direct v1beta connection so whichever path Google accepts succeeds.
      let ai: GoogleGenAI | null = null;
      if (key.startsWith("AQ.")) {
        try {
          const authClient = new GoogleGenAI({ apiKey: key, httpOptions: { apiVersion: "v1alpha" } });
          const expireTime = new Date(Date.now() + 30 * 60 * 1000).toISOString();
          const newSessionExpireTime = new Date(Date.now() + 2 * 60 * 1000).toISOString();
          const token = await authClient.authTokens.create({
            config: {
              uses: 1,
              expireTime,
              newSessionExpireTime,
            },
          });
          if (token?.name) {
            ai = new GoogleGenAI({ apiKey: token.name, httpOptions: { apiVersion: "v1alpha" } });
          }
        } catch (tokenErr) {
          console.warn("AQ ephemeral token exchange failed, trying direct v1beta:", tokenErr);
        }
      }
      if (!ai) {
        ai = new GoogleGenAI({ apiKey: key, httpOptions: { apiVersion: "v1beta" } });
      }
      let opened = false;
      const captures = new Map<string | symbol, symbol>();
      const memorySuffix = await getMemoryPromptSuffix();
      const { defs, mcpMap } = getEnabledToolDefs(this.visionEnabled, this.mcpTools, false);
      const functionDeclarations: any[] = defs.map((d) => {
        const hasProps = d.parameters?.properties && Object.keys(d.parameters.properties).length > 0;
        return hasProps
          ? { name: d.name, description: d.description, parameters: jsonSchemaToGemini(d.parameters) }
          : { name: d.name, description: d.description };
      });

      const sess = await ai.live.connect({
        model,
        config: {
          responseModalities: [Modality.AUDIO],
          tools: [
            ...(localStorage.getItem("aegis_tool_g_search") !== "0" ? [{ googleSearch: {} }] : []),
            { functionDeclarations },
          ],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: activeV } },
          },
          systemInstruction: {
            parts: [{ text: "You are Aegis, a sharp, friendly desktop AI companion floating on the user's Windows screen. Keep spoken replies concise and natural." + memorySuffix }],
          },
        },
        callbacks: {
          onmessage: (msg: any) => {
            if (this.destroyed || myId !== this.sessionId) return;
            for (const id of msg.toolCallCancellation?.ids || []) captures.delete(id);
            for (const call of msg.toolCall?.functionCalls || []) {
              if (call.name === "take_screenshot") {
                const session = this.session;
                const captureId = call.id ?? Symbol();
                if (!session || captures.has(captureId)) continue;
                const turn = this.response;
                overview.activity("Screenshot requested");
                const release = turn.holdCapture();
                const token = Symbol();
                captures.set(captureId, token);
                this.resetSleepTimer();
                const valid = () => captures.get(captureId) === token && !this.destroyed &&
                  myId === this.sessionId && this.session === session;
                void (async () => {
                  let response;
                  try {
                    const jpeg = await invoke<string>("capture_screen_jpeg");
                    if (!valid()) return;
                    if (!jpeg) throw new Error("Windows returned an empty image");
                    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
                    turn.add(inlineFile("Screenshot-" + stamp + ".jpg", "image/jpeg", jpeg));
                    response = { delivered: true };
                  } catch (err) {
                    if (!valid()) return;
                    const reason = String(err instanceof Error ? err.message : err).slice(0, 180);
                    this.emitStatus("error", "Screenshot: " + reason, true);
                    response = { error: "Screenshot failed: " + reason };
                  }
                  if (valid()) session.sendToolResponse({
                    functionResponses: [{ id: call.id, name: call.name, response }],
                  });
                })().catch(() => console.warn("Screenshot acknowledgement failed")).finally(() => {
                  release();
                  if (captures.get(captureId) === token) captures.delete(captureId);
                });
                continue;
              }

              const session = this.session;
              const callKey = call.id ?? Symbol();
              if (!session || captures.has(callKey)) continue;
              const token = Symbol();
              captures.set(callKey, token);
              this.resetSleepTimer();
              const turn = this.response;
              const valid = () => captures.get(callKey) === token && !this.destroyed &&
                myId === this.sessionId && this.session === session;
              void (async () => {
                const response = await executeUnifiedTool(call.name, call.args || {}, {
                  visionEnabled: this.visionEnabled,
                  turn,
                  mcpMap,
                });
                if (valid()) session.sendToolResponse({
                  functionResponses: [{ id: call.id, name: call.name, response }],
                });
              })().catch(() => console.warn(`${call.name} acknowledgement failed`)).finally(() => {
                if (captures.get(callKey) === token) captures.delete(callKey);
              });
            }
            if (msg?.serverContent?.interrupted) {
              captures.clear();
              this.stopPlayback();
              this.endReply();
              return;
            }
            if (msg?.serverContent?.inputTranscription?.text) {
              overview.addTranscript("user", msg.serverContent.inputTranscription.text, true);
            }
            if (msg?.serverContent?.outputTranscription?.text) {
              overview.addTranscript("assistant", msg.serverContent.outputTranscription.text, true);
            }
            const parts = msg?.serverContent?.modelTurn?.parts;
            if (Array.isArray(parts)) {
              for (const part of parts) {
                if (typeof part?.text === "string" && part.text.trim()) {
                  overview.addTranscript("assistant", part.text, true);
                }
                const b64 = part?.inlineData?.data;
                const type = String(part.inlineData?.mimeType || "").toLowerCase();
                const name = part.inlineData?.displayName;
                if (b64 && /^audio\/pcm(?:;|$)/.test(type) && !name) {
                  this.resetSleepTimer();
                  this.playPcm24k(b64);
                } else {
                  try {
                    if (b64) this.response.add(inlineFile(name, type || "application/octet-stream", b64));
                    else if (part.fileData?.fileUri) {
                      this.response.add(linkedFile(part.fileData.displayName, part.fileData.fileUri));
                    }
                  } catch { console.warn("Unusable attachment in live reply"); }
                }
              }
            }
            if (msg.serverContent?.turnComplete) {
              overview.endTranscriptTurn();
              this.endReply();
            }
          },
          onerror: (err: any) => {
            console.error("Gemini Live error:", err);
          },
          onclose: (ev: any) => {
            if (this.destroyed || myId !== this.sessionId) return;
            this.endReply();
            console.warn("Gemini Live closed:", ev?.code, ev?.reason);
            this.connecting = false;
            this.session = null;
            if (opened) overview.disconnected();
            if (!opened && modelIdx + 1 < MODELS.length) {
              this.connectSession(modelIdx + 1);
              return;
            }
            this.preRoll = [];
            this.speakingFrames = 0;
            if (ev?.reason) {
              this.emitStatus("error", ev.reason.slice(0, 48), true);
            } else if (!this.muted) {
              this.emitStatus("standby");
            }
          },
        },
      });

      if (this.destroyed || myId !== this.sessionId) {
        try { sess.close(); } catch {}
        return;
      }
      this.session = sess;
      overview.connected(model, activeV);
      opened = true;
      this.connecting = false;
      for (const chunk of this.preRoll) {
        sess.sendRealtimeInput({ audio: { data: chunk, mimeType: "audio/pcm;rate=16000" } });
      }
      this.preRoll = [];
      this.emitStatus("listening", `Live ${model} · ${activeV}`, true);
      this.resetSleepTimer();
      emit("live-debug", `Connected: ${model} • Voice: ${activeV}`).catch(() => {});
      this.startVisionLoop();
      this.flushPendingUpload();
    } catch (err: any) {
      if (this.destroyed || myId !== this.sessionId) return;
      if (this.session) {
        this.disconnectSession();
        this.emitStatus("error", "Could not send startup audio. Please try again.", true);
        return;
      }
      console.error("Connect failed:", err);
      this.connecting = false;
      if (modelIdx + 1 < MODELS.length) {
        this.connectSession(modelIdx + 1);
      } else {
        this.preRoll = [];
        this.speakingFrames = 0;
        this.emitStatus("error", (err?.message || "Connection failed").slice(0, 48), true);
      }
    }
  }

  private endReply() {
    this.response.end();
    this.response = new ReplyTurn();
  }

  private playPcm24k(base64: string) {
    if (this.destroyed) return;
    this.ensureOutputAudio();
    const int16 = base64ToInt16(base64);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) {
      float32[i] = int16[i] / 32768;
    }
    if (this.speakingEndTimer !== null) {
      window.clearTimeout(this.speakingEndTimer);
      this.speakingEndTimer = null;
    }
    this.isModelSpeaking = true;
    onModelSpeakingChange(true);
    this.emitStatus("speaking");
    this.startSpeakingMeter();

    const buffer = this.outputCtx!.createBuffer(1, float32.length, 24000);
    buffer.getChannelData(0).set(float32);

    const src = this.outputCtx!.createBufferSource();
    src.buffer = buffer;
    src.connect(this.outputAnalyser!);

    const now = this.outputCtx!.currentTime;
    if (this.nextPlayTime < now) this.nextPlayTime = now + 0.02;
    src.start(this.nextPlayTime);
    if (!this.measuredReplies.has(this.response)) {
      this.measuredReplies.add(this.response);
      overview.playbackStart(1000 * Math.max(0, this.nextPlayTime - now));
    }
    this.nextPlayTime += buffer.duration;
    const reply = this.response;
    reply.audioStarted();
    this.activeSources.push(src);

    src.onended = () => {
      reply.audioEnded();
      this.activeSources = this.activeSources.filter((s) => s !== src);
      if (this.activeSources.length === 0) {
        if (this.speakingEndTimer !== null) window.clearTimeout(this.speakingEndTimer);
        // Short grace window so brief network gaps between streamed chunks don't drop the speaking state
        this.speakingEndTimer = window.setTimeout(() => {
          this.speakingEndTimer = null;
          if (this.activeSources.length > 0) return;
          this.isModelSpeaking = false;
          onModelSpeakingChange(false);
          this.stopSpeakingMeter();
          this.cb.onAudioLevel(0);
          if (this.session && !this.muted) {
            this.emitStatus("listening");
          }
        }, 360);
      }
    };
  }

  private stopPlayback() {
    if (this.speakingEndTimer !== null) {
      window.clearTimeout(this.speakingEndTimer);
      this.speakingEndTimer = null;
    }
    for (const s of this.activeSources) {
      try { s.stop(); } catch {}
    }
    this.activeSources = [];
    this.nextPlayTime = 0;
    this.isModelSpeaking = false;
    this.stopSpeakingMeter();
    this.cb.onAudioLevel(0);
  }

  private resetSleepTimer() {
    if (this.sleepTimer) window.clearTimeout(this.sleepTimer);
    this.sleepTimer = window.setTimeout(() => {
      if (!this.isModelSpeaking) {
        this.disconnectSession();
        if (!this.muted) {
          this.emitStatus("standby");
        }
      } else {
        this.resetSleepTimer();
      }
    }, 20000);
  }

  disconnectSession() {
    this.preRoll = [];
    this.speakingFrames = 0;
    onExchangeEnded();
    this.endReply();
    this.sessionId++;
    overview.disconnected();
    this.stopVisionLoop();
    if (this.sleepTimer) {
      window.clearTimeout(this.sleepTimer);
      this.sleepTimer = null;
    }
    this.stopPlayback();
    if (this.session) {
      try { this.session.close(); } catch {}
      this.session = null;
    }
    this.connecting = false;
  }

  destroy() {
    this.destroyed = true;
    if (singletonEngine === this) singletonEngine = null;
    this.setVisionEnabled(false);
    this.disconnectSession();
    if (this.processor) {
      try { this.processor.disconnect(); } catch {}
      this.processor = null;
    }
    if (this.micHandle) {
      this.micHandle.release();
      this.micHandle = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    if (this.inputCtx) {
      try { this.inputCtx.close(); } catch {}
      this.inputCtx = null;
    }
    this.stopSpeakingMeter();
    if (this.outputAnalyser) {
      try { this.outputAnalyser.disconnect(); } catch {}
      this.outputAnalyser = null;
    }
    this.analyserData = null;
    if (this.outputCtx) {
      try { this.outputCtx.close(); } catch {}
      this.outputCtx = null;
    }
  }
}