import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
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

function classifyActivity(msg: string): { label: string; cls: string } {
  const m = msg.toLowerCase();
  if (m.includes("fail") || m.includes("error") || m.includes("blocked") || m.includes("not valid")) return { label: "Failed", cls: "err" };
  if (m.includes("warn") || m.includes("muted") || m.includes("key")) return { label: "Check", cls: "warn" };
  if (m.includes("connected") || m.includes("active") || m.includes("saved") || m.includes("passed") || m.includes("on")) return { label: "Passed", cls: "ok" };
  return { label: "Event", cls: "" };
}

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
  if (!state) return <p role="status" style={{ color: "rgba(176, 206, 236, 0.8)", fontFamily: "Consolas, monospace", fontSize: 12 }}>ESTABLISHING TELEMETRY LINK…</p>;
  const litSegments = Math.min(18, Math.round(Math.pow(Math.max(0, state.level), 0.72) * 18));
  return <div className="session-overview">
    <section className="session-card session-live">
      <div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <h2>Live Status</h2>
          <button
            type="button"
            onClick={() => { void emit("run-system-check", true); }}
            style={{ padding: "3px 9px", fontSize: 10 }}
          >
            Run System Check
          </button>
        </div>
        <strong className="session-status">
          <span className="session-status-dot" aria-hidden="true" />
          {labels[state.status]}
        </strong>
      </div>
      <div>
        <h3>Microphone Input</h3>
        <div className="hud-meter" role="meter" aria-label="Microphone input" aria-valuemin={0} aria-valuemax={1} aria-valuenow={Number(state.level.toFixed(2))}>
          {Array.from({ length: 18 }, (_, i) => (
            <span key={i} className={`hud-meter-seg${i < litSegments ? " lit" : ""}`} />
          ))}
        </div>
      </div>
      <dl><div><dt>Connected model</dt><dd>{state.model || "Disconnected"}</dd></div>
      {state.model && <div><dt>Voice</dt><dd>{state.voice}</dd></div>}
      <div><dt>Orb theme</dt><dd>{theme}</dd></div></dl>
    </section>
    <section className="session-card"><h2>Recent activity</h2>
      {!state.activity.length && <p>Session events will appear here.</p>}
      <ol>{state.activity.slice(0, expanded ? 50 : 5).map(row => {
        const badge = classifyActivity(row.message);
        return <li key={row.id}><time>{clock(row.time)}</time><span>{row.message}</span><span className={`activity-pill ${badge.cls}`}>{badge.label}</span></li>;
      })}</ol>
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

  if (!state) return <p role="status" style={{ color: "rgba(176, 206, 236, 0.8)", fontFamily: "Consolas, monospace", fontSize: 12 }}>SYNCING VOICE TRANSCRIPT…</p>;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span className="hud-section-title">
          Live Conversation Transcript ({rows.length})
        </span>
        {rows.length > 0 && (
          <button
            type="button"
            className="hud-btn-ghost"
            onClick={() => channel.current?.postMessage({ op: "clear_transcript" })}
            style={{ padding: "4px 10px", fontSize: 10 }}
          >
            Clear
          </button>
        )}
      </div>

      {rows.length === 0 ? (
        <div className="hud-card" style={{ padding: 26, color: "rgba(176, 206, 236, 0.78)", textAlign: "center", fontSize: 12 }}>
          Spoken replies and live transcripts from this session will appear here with 1-click Copy.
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
                  padding: "11px 14px",
                  borderRadius: isUser ? "14px 14px 4px 14px" : "14px 14px 14px 4px",
                  background: isUser
                    ? "linear-gradient(155deg, rgba(28, 48, 78, 0.58), rgba(14, 26, 48, 0.72))"
                    : "linear-gradient(155deg, rgba(var(--hud-rgb, 56, 189, 248), 0.14), rgba(7, 16, 32, 0.78))",
                  border: `1px solid ${isUser ? "rgba(164, 198, 232, 0.28)" : accent + "66"}`,
                  boxShadow: isUser
                    ? "0 1px 0 rgba(255,255,255,0.08) inset, 0 6px 18px rgba(0,0,0,0.24)"
                    : `0 1px 0 rgba(255,255,255,0.12) inset, 0 0 18px ${accent}1f, 0 6px 18px rgba(0,0,0,0.28)`,
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  userSelect: "text",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <strong style={{ fontFamily: "Consolas, monospace", fontSize: 10.5, color: isUser ? "#dbeafe" : accent, textTransform: "uppercase", letterSpacing: 1 }}>
                      {isUser ? "You" : "Aegis"}
                    </strong>
                    <time style={{ fontFamily: "Consolas, monospace", fontSize: 10, color: "rgba(148, 188, 224, 0.7)" }}>{clock(row.time)}</time>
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
                      padding: "2px 9px",
                      borderRadius: 7,
                      border: `1px solid ${copiedId === row.id ? "rgba(74,222,128,0.8)" : "rgba(var(--hud-rgb, 56, 189, 248), 0.35)"}`,
                      background: copiedId === row.id ? "rgba(34,197,94,0.25)" : "rgba(var(--hud-rgb, 56, 189, 248), 0.1)",
                      color: copiedId === row.id ? "#bbf7d0" : "#dbeafe",
                      fontSize: 10,
                      fontWeight: 700,
                      letterSpacing: 0.5,
                      textTransform: "uppercase",
                      cursor: "pointer",
                    }}
                  >
                    {copiedId === row.id ? "Copied" : "Copy"}
                  </button>
                </div>
                <div style={{ fontSize: 13, lineHeight: 1.52, color: "#f0f9ff", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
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

interface MemoryRecord {
  id: string;
  text: string;
  createdAt: number;
}

export function MemoryView() {
  const [items, setItems] = useState<MemoryRecord[]>([]);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState("");

  const refresh = async () => {
    try {
      const list = await invoke<MemoryRecord[]>("memory_list");
      setItems(Array.isArray(list) ? list : []);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void refresh(); }, []);

  const addMemory = async () => {
    const text = draft.trim();
    if (!text) return;
    try {
      await invoke("memory_save", { text });
      setDraft("");
      setStatus("Saved to long-term memory");
      setTimeout(() => setStatus(""), 2200);
      await refresh();
    } catch (err) {
      setStatus("Error: " + String(err).slice(0, 50));
    }
  };

  const removeMemory = async (id: string) => {
    try {
      await invoke("memory_delete", { id });
      setItems((prev) => prev.filter((x) => x.id !== id));
    } catch {}
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div>
          <div className="hud-section-title">Persistent Personal Memory ({items.length})</div>
          <div className="hud-section-sub">Inspect, add, or erase facts Aegis remembers across restarts.</div>
        </div>
        <button type="button" className="hud-btn-ghost" onClick={() => { void refresh(); }} style={{ padding: "4px 10px", fontSize: 10 }}>
          Refresh
        </button>
      </div>

      <div style={{ display: "flex", gap: 8 }}>
        <input
          type="text"
          className="hud-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void addMemory(); }}
          placeholder="Add a preference or fact (e.g. Keep answers short)..."
        />
        <button
          type="button"
          className="hud-btn-primary"
          disabled={!draft.trim()}
          onClick={() => { void addMemory(); }}
          style={{ width: "auto", padding: "8px 16px", flexShrink: 0 }}
        >
          Save
        </button>
      </div>

      {status && <div className="hud-toast">{status}</div>}

      {loading ? (
        <div className="hud-card" style={{ textAlign: "center", color: "rgba(176, 206, 236, 0.78)" }}>Loading memory vault…</div>
      ) : items.length === 0 ? (
        <div className="hud-card" style={{ padding: 24, textAlign: "center", color: "rgba(176, 206, 236, 0.78)" }}>
          No saved memories yet. Tell Aegis &ldquo;Remember that…&rdquo; or add one above.
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {items.slice().reverse().map((m) => (
            <div key={m.id} className="hud-row">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 12.5, color: "#f0f9ff", overflowWrap: "anywhere" }}>{m.text}</div>
                <div className="hud-section-sub" style={{ fontFamily: "Consolas, monospace", fontSize: 10 }}>
                  {new Date(m.createdAt).toLocaleDateString([], { month: "short", day: "numeric" })} · {clock(m.createdAt)}
                </div>
              </div>
              <button
                type="button"
                className="hud-btn-ghost"
                onClick={() => { void removeMemory(m.id); }}
                style={{ padding: "4px 9px", fontSize: 10, borderColor: "rgba(248, 113, 113, 0.45)", color: "#fecaca" }}
              >
                Erase
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

