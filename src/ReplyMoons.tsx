import { useEffect, useRef, useState } from "react";
import type { CSSProperties, RefObject } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { subscribeReplies } from "./replyFiles";
import type { ReplyFile } from "./replyFiles";
import "./ReplyMoons.css";

type Moon = { file: ReplyFile; turn: string; index: number; slot: number; popping: boolean; burstKey: number };

export function FilePreview({ file, close }: { file: ReplyFile; close: () => void }) {
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const blob = file.blob!;
  const mime = blob.type.split(";")[0];
  const readable = /^(text\/|application\/(json|xml|yaml))/.test(mime);
  useEffect(() => {
    let active = true;
    const local = URL.createObjectURL(blob);
    setUrl(local);
    if (readable) void blob.slice(0, 65536).text().then(value => {
      if (active) setText(value + (blob.size > 65536 ? "\n…" : ""));
    });
    return () => { active = false; URL.revokeObjectURL(local); };
  }, [blob, readable]);
  return <section className="reply-preview" role="dialog" aria-label={file.name}
    onKeyDown={e => { if (e.key === "Escape") close(); }}>
    <header><strong>{file.name}</strong><button autoFocus onClick={close} aria-label="Close preview">×</button></header>
    {mime.startsWith("image/") ? <img src={url || undefined} alt={file.name} /> :
      mime.startsWith("audio/") ? <audio controls src={url || undefined} /> :
      mime.startsWith("video/") ? <video controls src={url || undefined} /> :
      readable ? <pre>{text}</pre> :
      <p>{mime || "Binary file"} · {Math.max(1, Math.ceil(blob.size / 1024))} KB<br/>Save this file to open it in its desktop app.</p>}
    {url && <a href={url} download={file.name}>Save file</a>}
  </section>;
}

const satelliteSlots = [[25, 22], [25, -22], [-3, 41], [-3, -41]];

export function ReplyMoons({ hidden, anchor }: {
  hidden: boolean; anchor: RefObject<HTMLDivElement | null>;
}) {
  const [moons, setMoons] = useState<Moon[]>([]);
  const [preview, setPreview] = useState<ReplyFile | null>(null);
  const [error, setError] = useState("");
  const [page, setPage] = useState(0);
  const serial = useRef(0);

  useEffect(() => {
    const timers = new Set<number>();
    const pending = new Set<string>();
    const later = (fn: () => void, ms: number) => {
      const id = window.setTimeout(() => { timers.delete(id); fn(); }, ms);
      timers.add(id);
    };
    const off = subscribeReplies(({ turn, file }) => {
      if (file) {
        pending.add(turn);
        const moon = { file, turn, index: serial.current++, popping: false, burstKey: 1 };
        setMoons(list => {
          const occupied = new Set(list.map(m => m.slot));
          let slot = 0;
          while (occupied.has(slot)) slot++;
          return [...list, { ...moon, slot }];
        });
      } else if (pending.delete(turn)) {
        later(() => {
          setMoons(list => list.map(m => m.turn === turn ? { ...m, popping: true, burstKey: m.burstKey + 1 } : m));
          later(() => setMoons(list => list.filter(m => m.turn !== turn)), 480);
        }, 60000);
      }
    });
    return () => { off(); timers.forEach(id => window.clearTimeout(id)); };
  }, []);

  const pages = [...new Set(moons.map(m => Math.floor(m.slot / 3)))].sort((a,b) => a-b);
  const currentPage = pages.includes(page) ? page : pages[0];
  return <div hidden={hidden}>
    <div className="reply-anchor" ref={anchor}>
    {moons.filter(m => Math.floor(m.slot / 3) === currentPage).map(({ file, index, slot, popping, burstKey }) => {
      const [x, y] = satelliteSlots[slot % 3];
      const style = {
        "--moon-color": "hsl(" + ((284 + index * 137.508) % 360) + " 95% 70%)",
        "--x": x + "px", "--y": y + "px",      } as CSSProperties;
      return <div key={file.id} className={"reply-track" + (popping ? " burst" : "")} style={style}>
        <button className="reply-moon" title={file.name} aria-label={"Open " + file.name}
          disabled={popping} onClick={() => {
            setError("");
            setMoons(list => list.map(m => m.file.id === file.id ? { ...m, burstKey: m.burstKey + 1 } : m));
            if (file.url) void openUrl(file.url).catch(() => setError("Could not open " + file.name));
            else setPreview(file);
          }}>
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" aria-hidden="true">
            <path d="M4 1.5h5l3.5 3.5v9.5H4z M9 1.5V5h3.5 M6 8h4.5 M6 10.5h3"/>
          </svg>
        </button>
        {burstKey > 0 && (
          <span key={burstKey} className="reply-starburst" aria-hidden="true">
            <span className="reply-starburst-ring" />
            {Array.from({ length: 10 }, (_, rayIdx) => (
              <span
                key={rayIdx}
                className="reply-starburst-ray"
                style={{ "--ray-angle": `${rayIdx * 36}deg` } as CSSProperties}
              />
            ))}
          </span>
        )}
        {popping && Array.from({ length: 27 }, (_, i) => {
          const angle = i * 2.4 + index;
          const dist = 9 + (i * 13 % 22);
          return <i key={i} className="reply-grain" style={{
            "--dx": Math.cos(angle) * dist + "px", "--dy": Math.sin(angle) * dist + 3 + "px",
            background: i % 6 ? "var(--moon-color)" : "white", width: i % 3 ? 2 : 1,
          } as CSSProperties}/>;
        })}
      </div>;
    })}
    {pages.length > 1 && <button type="button" className="reply-page"
      aria-label="Next attachment group" title="Next attachment group"
      onClick={() => setPage(pages[(pages.indexOf(currentPage) + 1) % pages.length])}>
      {pages.indexOf(currentPage) + 1}/{pages.length}
    </button>}
    </div>
    {preview && <FilePreview key={preview.id} file={preview} close={() => setPreview(null)} />}
    {error && <button className="reply-error" onClick={() => setError("")}>{error} ×</button>}
  </div>;
}

