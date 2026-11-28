import type { LiveStatus } from "./geminiLive";
import { subscribeReplies } from "./replyFiles";
import type { ReplyFile } from "./replyFiles";

export const overviewChannel = "aegis-session-overview-v1";
export type FileRow = { id: string; name: string; kind: string; time: number };
export type TranscriptRow = { id: number; time: number; role: "user" | "assistant"; text: string };
export type Overview = {
  status: LiveStatus; level: number; model: string; voice: string;
  connectMs: number | null; replyMs: number | null;
  activity: { id: number; time: number; message: string }[];
  files: FileRow[];
  transcript: TranscriptRow[];
};
export type Request = { op: "read" | "clear" | "clear_transcript" } | { op: "open"; id: string };
export type Result = { state: Overview } | { file: ReplyFile } | { error: string };
const state: Overview = { status: "standby", level: 0, model: "", voice: "",
  connectMs: null, replyMs: null, activity: [], files: [], transcript: [] };
const files = new Map<string, ReplyFile>();
let sequence = 0;
let transcriptSeq = 0;
let connecting: number | null = null;
let lastSound: number | null = null;

export function activity(message: string) {
  state.activity.unshift({ id: ++sequence, time: Date.now(), message });
  state.activity.length = Math.min(state.activity.length, 50);
}
let openTranscriptRole: "user" | "assistant" | null = null;

export function endTranscriptTurn() {
  openTranscriptRole = null;
}

export function addTranscript(role: "user" | "assistant", text: string, streamChunk = false) {
  if (!text || !text.trim()) return;
  const last = state.transcript[state.transcript.length - 1];
  if (streamChunk && last && last.role === role && openTranscriptRole === role) {
    const needsSpace =
      !/\s$/.test(last.text) &&
      !/^\s/.test(text) &&
      !/^[.,!?;:'")\]}]/.test(text);
    last.text = (last.text + (needsSpace ? " " : "") + text).replace(/\s+/g, " ").trim();
    last.time = Date.now();
    return;
  }
  const clean = text.trim();
  if (!streamChunk && last && last.role === role && Date.now() - last.time < 4000 && last.text === clean) return;
  state.transcript.push({ id: ++transcriptSeq, time: Date.now(), role, text: clean });
  openTranscriptRole = streamChunk ? role : null;
  if (state.transcript.length > 100) {
    state.transcript.splice(0, state.transcript.length - 100);
  }
}
export function liveStatus(status: LiveStatus, detail?: string) {
  state.status = status;
  if (status === "error" || status === "no-key") activity(detail || "Voice connection needs attention");
  if (status === "muted") { state.level = 0; activity("Microphone muted"); }
}
export function micSample(rms: number, playing: boolean) {
  state.level = Math.min(1, rms * 9);
  if (playing || rms <= .023) return;
  const now = performance.now();
  if (lastSound === null || now - lastSound > 700) activity("Sound detected");
  lastSound = now;
}
export function startConnection() {
  connecting = performance.now();
  activity("Connecting to voice session");
}
export function connected(model: string, voice: string) {
  state.model = model; state.voice = voice;
  if (connecting !== null) state.connectMs = performance.now() - connecting;
  connecting = null;
  activity(`Connected · ${model}`);
}
export function disconnected() {
  if (state.model) activity("Voice session closed");
  state.model = ""; state.voice = ""; connecting = null; lastSound = null;
}
export function playbackStart(delayMs: number) {
  state.replyMs = lastSound === null ? null : Math.max(0, performance.now() + delayMs - lastSound);
  lastSound = null;
  activity("Reply playback started");
}
export function serveOverview() {
  const channel = new BroadcastChannel(overviewChannel);
  const off = subscribeReplies(({file}) => {
    if (!file || files.has(file.id)) return;
    files.set(file.id, file);
    state.files.unshift({ id: file.id, name: file.name, time: Date.now(),
      kind: file.url ? "Link" : file.blob?.type.split("/")[0] || "File" });
    activity("Attachment available · " + file.name);
  });
  channel.onmessage = ({data}: MessageEvent<Request>) => {
    if (data.op === "open") {
      const file = files.get(data.id);
      channel.postMessage(file ? { file } : { error: "This attachment has been cleared." });
    } else if (data.op === "read" || data.op === "clear" || data.op === "clear_transcript") {
      if (data.op === "clear") { files.clear(); state.files = []; activity("Attachment shelf cleared"); }
      if (data.op === "clear_transcript") { state.transcript = []; activity("Transcript cleared"); }
      channel.postMessage({ state });
    }
  };
  return () => { channel.close(); off(); };
}

