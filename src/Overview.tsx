import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { FilePreview } from "./ReplyMoons";
import type { ReplyFile } from "./replyFiles";
import { overviewChannel } from "./sessionOverview";
import type { Overview, Result } from "./sessionOverview";
import "./Overview.css";

const labels = { muted: "Microphone muted", standby: "Standby", connecting: "Connecting",
  listening: "Listening", speaking: "Speaking", "no-key": "API key needed", error: "Needs attention" };
const clock = (time: number) => new Date(time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
const duration = (ms: number | null) => ms === null ? "—" : ms < 1000 ? Math.round(ms) + " ms" : (ms / 1000).toFixed(1) + " s";

export function SessionOverview({ theme }: { theme: string }) {
  const [state, setState] = useState<Overview | null>(null);
  const [preview, setPreview] = useState<ReplyFile | null>(null);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    const bus = new BroadcastChannel(overviewChannel);
    channel.current = bus;
    bus.onmessage = ({data}: MessageEvent<Result>) => {
      if ("state" in data) setState(data.state);
      else if ("error" in data) setError(data.error);
      else if (data.file.url) void openUrl(data.file.url).catch(() => setError("Could not open the link."));
      else setPreview(data.file);
    };
    const poll = () => bus.postMessage({ op: "read" });
    poll();
    const timer = window.setInterval(poll, 250);
    return () => { window.clearInterval(timer); bus.close(); channel.current = null; };
  }, []);
  if (!state) return <p role="status">Connecting to the orb…</p>;
  return <div className="session-overview">
    <section className="session-card session-live">
      <div><h2>Live status</h2><strong className="session-status">{labels[state.status]}</strong></div>
      <div><h3>Microphone input</h3><meter aria-label="Microphone input" min={0} max={1} value={state.level} /></div>
      <dl><div><dt>Connected model</dt><dd>{state.model || "Disconnected"}</dd></div>
      {state.model && <div><dt>Voice</dt><dd>{state.voice}</dd></div>}
      <div><dt>Orb theme</dt><dd>{theme}</dd></div></dl>
    </section>
    <section className="session-card"><h2>Recent activity</h2>
      {!state.activity.length && <p>Session events will appear here.</p>}
      <ol>{state.activity.slice(0, expanded ? 50 : 5).map(row => <li key={row.id}><time>{clock(row.time)}</time><span>{row.message}</span></li>)}</ol>
      {state.activity.length > 5 && <button onClick={() => setExpanded(!expanded)}>{expanded ? "Show latest five" : "Show earlier events"}</button>}
    </section>
    <section className="session-card"><h2>Response timing</h2>
      <dl><div><dt>Last connection</dt><dd>{duration(state.connectMs)}</dd></div>
      <div><dt>Speech to reply · estimated</dt><dd>{duration(state.replyMs)}</dd></div></dl>
      <p>Measured from the last detected speech sound to the scheduled start of the spoken reply.</p>
    </section>
    <section className="session-card session-files"><header><h2>Recent attachments</h2>
      {!!state.files.length && <button onClick={() => { setPreview(null); channel.current?.postMessage({ op: "clear" }); }}>Clear shelf</button>}</header>
      <p>{state.files.length ? "Available until you clear this shelf or quit the orb." : "Files and screenshots you receive during this launch will appear here."}</p>
      {state.files.map(file => <div className="session-file" key={file.id}><span aria-hidden="true">▤</span><div><strong>{file.name}</strong><small>{file.kind} · {clock(file.time)}</small></div>
      <button aria-label={"Open " + file.name} onClick={() => { setError(""); channel.current?.postMessage({ op: "open", id: file.id }); }}>Open</button></div>)}
    </section>
    {error && <p role="alert">{error}</p>}
    {preview && <FilePreview key={preview.id} file={preview} close={() => setPreview(null)} />}
  </div>;
}

export function TranscriptView({ accent }: { accent: string }) {
  const [state, setState] = useState<Overview | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const bus = new BroadcastChannel(overviewChannel);
    channel.current = bus;
    bus.onmessage = ({ data }: MessageEvent<Result>) => {
      if ("state" in data) setState(data.state);
    };
    const poll = () => bus.postMessage({ op: "read" });
    poll();
    const timer = window.setInterval(poll, 350);
    return () => { window.clearInterval(timer); bus.close(); channel.current = null; };
  }, []);

  const rows = state?.transcript || [];
  const lastRow = rows[rows.length - 1];
  const scrollKey = `${rows.length}:${lastRow?.text.length || 0}`;
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [scrollKey]);

  if (!state) return <p role="status">Connecting to Aegis…</p>;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: 1, color: "#94a3b8", fontWeight: 700 }}>
          Live Conversation Transcript ({rows.length})
        </span>
        {rows.length > 0 && (
          <button
            type="button"
            onClick={() => channel.current?.postMessage({ op: "clear_transcript" })}
            style={{ padding: "4px 10px", borderRadius: 8, border: "1px solid rgba(255,255,255,0.14)", background: "#111a2e", color: "#cbd5e1", fontSize: 11, cursor: "pointer" }}
          >
            Clear
          </button>
        )}
      </div>

      {rows.length === 0 ? (
        <div style={{ padding: 24, borderRadius: 12, background: "#0e1526", border: "1px solid rgba(255,255,255,0.08)", color: "#94a3b8", textAlign: "center", fontSize: 12 }}>
          Spoken replies and transcripts from this session will appear here with 1-click Copy.
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {rows.map((row) => {
            const isUser = row.role === "user";
            return (
              <div
                key={row.id}
                style={{
                  alignSelf: isUser ? "flex-end" : "flex-start",
                  maxWidth: "84%",
                  minWidth: "42%",
                  padding: "10px 13px",
                  borderRadius: isUser ? "14px 14px 4px 14px" : "14px 14px 14px 4px",
                  background: isUser ? "#17253d" : "#10182b",
                  border: `1px solid ${isUser ? "rgba(148,163,184,0.25)" : accent + "55"}`,
                  display: "flex",
                  flexDirection: "column",
                  gap: 5,
                  userSelect: "text",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <strong style={{ fontSize: 10.5, color: isUser ? "#cbd5e1" : accent, textTransform: "uppercase", letterSpacing: 0.6 }}>
                      {isUser ? "You" : "Aegis"}
                    </strong>
                    <time style={{ fontSize: 10, color: "#64748b" }}>{clock(row.time)}</time>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await invoke("write_clipboard", { text: row.text });
                      } catch {
                        await navigator.clipboard?.writeText(row.text).catch(() => {});
                      }
                      setCopiedId(row.id);
                      setTimeout(() => setCopiedId((cur) => (cur === row.id ? null : cur)), 1500);
                    }}
                    style={{
                      padding: "2px 8px",
                      borderRadius: 6,
                      border: "1px solid rgba(255,255,255,0.14)",
                      background: copiedId === row.id ? "#22c55e" : "rgba(255,255,255,0.06)",
                      color: copiedId === row.id ? "#04160b" : "#cbd5e1",
                      fontSize: 10,
                      fontWeight: 700,
                      cursor: "pointer",
                    }}
                  >
                    {copiedId === row.id ? "Copied!" : "Copy"}
                  </button>
                </div>
                <div style={{ fontSize: 13, lineHeight: 1.5, color: "#f1f5f9", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                  {row.text}
                </div>
              </div>
            );
          })}
          <div ref={bottomRef} />
        </div>
      )}
    </div>
  );
}

