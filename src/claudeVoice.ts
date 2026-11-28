import { invoke } from "@tauri-apps/api/core";
import * as overview from "./sessionOverview";
import { ReplyTurn } from "./replyFiles";
import type { LiveStatus, McpToolInfo, UploadAttachment } from "./geminiLive";
import { executeUnifiedTool, getEnabledToolDefs, getMemoryPromptSuffix } from "./localTools";
import { getCachedSecret } from "./secrets";
import { acquireSmartMicStream, getAecTelemetry, isSystemAecEnabled } from "./aecMic";
import type { SmartMicHandle } from "./aecMic";
import {
  onExchangeEnded,
  onModelSpeakingChange,
  onUserVoiceExchangeStart,
} from "./mediaDuck";

interface LiveCallbacks {
  onStatus: (status: LiveStatus, detail?: string) => void;
  onAudioLevel: (level: number) => void;
}

const CLAUDE_MODEL = "claude-sonnet-4-20250514";

export class ClaudeVoiceEngine {
  private destroyed = false;
  private cb: LiveCallbacks;
  private apiKey = getCachedSecret("key_claude");
  private voiceName = (localStorage.getItem("aegis_voice_claude") || "system:Windows Default").trim();
  private muted = false;
  private visionEnabled = false;
  private recognition: any = null;
  private aecMonitor: SmartMicHandle | null = null;
  private busy = false;
  private isModelSpeaking = false;
  private history: any[] = [];
  private mcpTools: McpToolInfo[] = [];
  private pulseTimer: number | null = null;
  private outputCtx: AudioContext | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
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
    const stored = getCachedSecret("key_claude");
    if (stored) this.apiKey = stored;
    return this.apiKey;
  }

  setApiKey(key: string) {
    this.apiKey = key.trim();
    if (this.apiKey && !this.muted) {
      this.emitStatus("listening", "Claude Ready", true);
    }
  }

  setVoice(name: string) {
    this.voiceName = (name || "system:Windows Default").trim();
    localStorage.setItem("aegis_voice_claude", this.voiceName);
  }

  async previewVoice(name: string) {
    this.setVoice(name);
    this.speak(`Hello, I'm Aegis powered by Claude.`);
  }

  setGoogleSearch(_enabled: boolean) {}
  setPcApps(enabled: boolean) { localStorage.setItem("aegis_tool_pc_apps", enabled ? "1" : "0"); }
  setDesktopControl(enabled: boolean) { localStorage.setItem("aegis_tool_desktop_control", enabled ? "1" : "0"); }
  setPluginEnabled(pluginId: string, enabled: boolean, label: string) {
    localStorage.setItem(`aegis_tool_${pluginId}`, enabled ? "1" : "0");
    overview.activity(`${label} ${enabled ? "ON" : "OFF"}`);
  }

  async refreshMcpTools(_reconnect = true) {
    try {
      this.mcpTools = await invoke<McpToolInfo[]>("mcp_list_tools");
    } catch {}
  }

  async setVisionEnabled(enabled: boolean): Promise<boolean> {
    this.visionEnabled = enabled;
    localStorage.setItem("aegis_vision", enabled ? "1" : "0");
    localStorage.setItem("aegis_tool_desktop_control", enabled ? "1" : "0");
    overview.activity(enabled ? "Screen Vision & Desktop Control ON" : "Screen Vision & Desktop Control OFF");
    return enabled;
  }

  async setMuted(muted: boolean) {
    this.muted = muted;
    if (muted) {
      this.stopRecognition();
      window.speechSynthesis?.cancel();
      this.stopPulse();
      this.emitStatus("muted", "Mic Muted", true);
    } else {
      await this.startLocalMonitor();
    }
  }

  async reloadAudioInput() {
    if (this.aecMonitor) { this.aecMonitor.release(); this.aecMonitor = null; }
    if (!this.muted && isSystemAecEnabled()) {
      try { this.aecMonitor = await acquireSmartMicStream(); } catch {}
    }
  }

  async startLocalMonitor() {
    if (this.destroyed || this.muted) return;
    if (!this.aecMonitor && isSystemAecEnabled()) {
      try {
        const h = await acquireSmartMicStream();
        if (this.destroyed) h.release();
        else this.aecMonitor = h;
      } catch {}
    }
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      this.emitStatus("standby", "Claude Ready (upload/chat)", true);
      return;
    }
    this.stopRecognition();
    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = false;
    rec.lang = "en-US";
    rec.onresult = (ev: any) => {
      if (this.destroyed || this.muted || this.busy) return;
      const last = ev.results[ev.results.length - 1];
      const transcript = last?.[0]?.transcript?.trim();
      if (!transcript) return;
      if (isSystemAecEnabled()) {
        const t = getAecTelemetry();
        const now = Date.now();
        // If speaker audio is playing and WASAPI AEC saw no human voice above the echo floor recently, ignore video bleed
        if (t.canceling && now - t.updatedAt < 500 && now - t.lastVoiceAt > 2000) {
          return;
        }
      }
      overview.activity(`Heard · "${transcript.slice(0, 60)}"`);
      void this.handleUserTurn(transcript);
    };
    rec.onend = () => {
      if (!this.destroyed && !this.muted) {
        window.setTimeout(() => {
          if (!this.destroyed && !this.muted && this.recognition === rec) {
            try { rec.start(); } catch {}
          }
        }, 400);
      }
    };
    rec.onerror = () => {};
    this.recognition = rec;
    try { rec.start(); } catch {}
    this.emitStatus("listening", "Claude Listening", true);
  }

  async sendUploadedFiles(attachments: UploadAttachment[], note: string) {
    const text = [
      ...attachments.map((a) => (a.text ? `[Attached ${a.name}]\n${a.text}` : `[Attached ${a.name}]`)),
      note.trim() || "Summarize what I just uploaded.",
    ].join("\n\n");
    await this.handleUserTurn(text);
  }

  private async handleUserTurn(userText: string) {
    const key = this.getKey();
    if (!key) {
      this.emitStatus("no-key", "Add Claude key in Dashboard", true);
      return;
    }
    if (this.busy) return;
    this.busy = true;
    onUserVoiceExchangeStart();
    overview.addTranscript("user", userText);
    overview.startConnection();
    this.emitStatus("connecting", "Claude thinking...", true);

    const turn = new ReplyTurn();
    try {
      await this.refreshMcpTools(false);
      const memorySuffix = await getMemoryPromptSuffix();
      const { defs, mcpMap } = getEnabledToolDefs(this.visionEnabled, this.mcpTools, false);
      const tools = defs.map((d) => ({
        name: d.name,
        description: d.description,
        input_schema: d.parameters,
      }));

      const content: any[] = [];
      if (this.visionEnabled) {
        try {
          const b64 = await invoke<string>("capture_screen_jpeg");
          if (b64) {
            content.push({
              type: "image",
              source: { type: "base64", media_type: "image/jpeg", data: b64 },
            });
          }
        } catch {}
      }
      content.push({ type: "text", text: userText });

      this.history.push({ role: "user", content });
      if (this.history.length > 16) this.history = this.history.slice(-16);

      let finalText = "";
      for (let step = 0; step < 5; step++) {
        const resp = await invoke<any>("anthropic_messages", {
          apiKey: key,
          body: {
            model: CLAUDE_MODEL,
            max_tokens: 512,
            system: "You are Aegis, a sharp, friendly desktop AI companion floating on the user's Windows screen. Keep spoken replies concise and natural." + memorySuffix,
            tools,
            messages: this.history,
          },
        });
        overview.connected(CLAUDE_MODEL, this.voiceName);
        const blocks: any[] = Array.isArray(resp.content) ? resp.content : [];
        this.history.push({ role: "assistant", content: blocks });

        const toolUses = blocks.filter((b) => b.type === "tool_use");
        const textBlocks = blocks.filter((b) => b.type === "text").map((b) => b.text).join(" ").trim();
        if (textBlocks) finalText = textBlocks;

        if (toolUses.length === 0) break;

        const toolResults: any[] = [];
        for (const tu of toolUses) {
          const res = await executeUnifiedTool(tu.name, tu.input || {}, {
            visionEnabled: this.visionEnabled,
            turn,
            mcpMap,
          });
          toolResults.push({
            type: "tool_result",
            tool_use_id: tu.id,
            content: JSON.stringify(res),
          });
        }
        this.history.push({ role: "user", content: toolResults });
      }

      if (finalText) {
        overview.addTranscript("assistant", finalText);
        await this.speak(finalText);
      }
    } catch (err: any) {
      this.emitStatus("error", String(err?.message || err).slice(0, 48), true);
    } finally {
      turn.end();
      this.busy = false;
      if (!this.destroyed && !this.muted && !this.isModelSpeaking) {
        this.emitStatus("listening");
      }
    }
  }

  private async speak(text: string): Promise<void> {
    if (this.destroyed) return;
    if (this.voiceName.startsWith("openai:")) {
      const openaiKey = getCachedSecret("key_chatgpt");
      if (openaiKey) {
        try {
          const voice = this.voiceName.slice("openai:".length) || "marin";
          const b64 = await invoke<string>("openai_tts", { apiKey: openaiKey, voice, text });
          if (this.destroyed) return;
          await this.playBase64Audio(b64);
          return;
        } catch (err) {
          console.warn("OpenAI HD TTS fallback to Windows TTS:", err);
        }
      }
    }
    return new Promise((resolve) => {
      if (this.destroyed || !window.speechSynthesis) {
        resolve();
        return;
      }
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      const cleanName = this.voiceName.replace(/^(system|gemini|openai):/, "");
      const voices = window.speechSynthesis.getVoices();
      const match = voices.find((v) => v.name === cleanName);
      if (match) utter.voice = match;

      utter.onstart = () => {
        this.isModelSpeaking = true;
        onModelSpeakingChange(true);
        this.emitStatus("speaking");
        overview.playbackStart(0);
        this.startPulse();
      };
      utter.onend = () => {
        this.isModelSpeaking = false;
        onModelSpeakingChange(false);
        this.stopPulse();
        if (!this.muted) this.emitStatus("listening");
        resolve();
      };
      utter.onerror = () => {
        this.isModelSpeaking = false;
        onModelSpeakingChange(false);
        this.stopPulse();
        resolve();
      };
      window.speechSynthesis.speak(utter);
    });
  }

  private async playBase64Audio(b64: string): Promise<void> {
    if (!this.outputCtx) this.outputCtx = new AudioContext();
    if (this.outputCtx.state === "suspended") await this.outputCtx.resume().catch(() => {});
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const audioBuf = await this.outputCtx.decodeAudioData(bytes.buffer.slice(0));
    if (this.destroyed) return;

    const analyser = this.outputCtx.createAnalyser();
    analyser.fftSize = 256;
    const data = new Uint8Array(new ArrayBuffer(analyser.fftSize));
    const src = this.outputCtx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(analyser);
    analyser.connect(this.outputCtx.destination);
    this.activeSource = src;

    return new Promise((resolve) => {
      this.isModelSpeaking = true;
      onModelSpeakingChange(true);
      this.emitStatus("speaking");
      overview.playbackStart(0);
      this.stopPulse();
      this.pulseTimer = window.setInterval(() => {
        if (!this.isModelSpeaking) return;
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        this.cb.onAudioLevel(Math.min(1, Math.sqrt(sum / data.length) * 5.5));
      }, 25);

      src.onended = () => {
        this.activeSource = null;
        this.isModelSpeaking = false;
        onModelSpeakingChange(false);
        this.stopPulse();
        if (!this.muted) this.emitStatus("listening");
        resolve();
      };
      src.start();
    });
  }

  private startPulse() {
    this.stopPulse();
    let phase = 0;
    this.pulseTimer = window.setInterval(() => {
      phase += 0.35;
      this.cb.onAudioLevel(0.28 + Math.abs(Math.sin(phase)) * 0.45);
    }, 40);
  }

  private stopPulse() {
    if (this.pulseTimer !== null) {
      window.clearInterval(this.pulseTimer);
      this.pulseTimer = null;
    }
    this.cb.onAudioLevel(0);
  }

  private stopRecognition() {
    if (this.recognition) {
      try { this.recognition.stop(); } catch {}
      this.recognition = null;
    }
  }

  destroy() {
    this.destroyed = true;
    onExchangeEnded();
    this.stopRecognition();
    this.stopPulse();
    if (this.aecMonitor) { this.aecMonitor.release(); this.aecMonitor = null; }
    if (this.activeSource) { try { this.activeSource.stop(); } catch {} this.activeSource = null; }
    if (this.outputCtx) { try { this.outputCtx.close(); } catch {} this.outputCtx = null; }
    window.speechSynthesis?.cancel();
  }
}
