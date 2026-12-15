import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { MemoryView, SessionOverview, TranscriptView } from "./Overview";
import type { OrbStyleId } from "./DustOrb";
import type { McpToolInfo, UploadAttachment } from "./geminiLive";
import { getCachedSecret, hydrateSecrets, saveSecret } from "./secrets";
import { isSystemAecEnabled, setSystemAecEnabled } from "./aecMic";
import { isAutoPauseMediaEnabled, setAutoPauseMediaEnabled } from "./mediaDuck";
import { THEMES } from "./themes";
import "./PanelHud.css";

export { THEMES };

const GEMINI_VOICES: [string, string][] = [
  ["Aoede", "Breezy"], ["Puck", "Upbeat"], ["Charon", "Informative"], ["Kore", "Firm"],
  ["Fenrir", "Excitable"], ["Zephyr", "Bright"], ["Leda", "Youthful"], ["Orus", "Firm"],
  ["Achernar", "Soft"], ["Achird", "Friendly"], ["Algenib", "Gravelly"], ["Algieba", "Smooth"],
  ["Alnilam", "Firm"], ["Autonoe", "Bright"], ["Callirrhoe", "Easy-going"], ["Despina", "Smooth"],
  ["Enceladus", "Breathy"], ["Erinome", "Clear"], ["Gacrux", "Mature"], ["Iapetus", "Clear"],
  ["Laomedeia", "Upbeat"], ["Pulcherrima", "Forward"], ["Rasalgethi", "Informative"],
  ["Sadachbia", "Lively"], ["Sadaltager", "Knowledgeable"], ["Schedar", "Even"],
  ["Sulafat", "Warm"], ["Umbriel", "Easy-going"], ["Vindemiatrix", "Gentle"], ["Zubenelgenubi", "Casual"],
];

const OPENAI_VOICES: [string, string][] = [
  ["marin", "Recommended"], ["cedar", "Recommended"], ["alloy", "Neutral"], ["ash", "Expressive"],
  ["ballad", "Warm"], ["coral", "Clear"], ["echo", "Smooth"], ["sage", "Calm"],
  ["shimmer", "Bright"], ["verse", "Dynamic"],
];

function PluginLogo({ id }: { id: string }) {
  switch (id) {
    case "g-search":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
          <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47a5.53 5.53 0 0 1-2.4 3.63v3h3.88c2.27-2.09 3.54-5.17 3.54-8.87z" />
          <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3c-1.07.72-2.45 1.15-4.05 1.15-3.12 0-5.77-2.11-6.72-4.96H1.29v3.09A12 12 0 0 0 12 24z" />
          <path fill="#FBBC05" d="M5.28 14.28A7.2 7.2 0 0 1 4.9 12c0-.79.14-1.56.38-2.28V6.63H1.29a12 12 0 0 0 0 10.74l3.99-3.09z" />
          <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.63l3.99 3.09c.95-2.85 3.6-4.97 6.72-4.97z" />
        </svg>
      );
    case "pc-apps":
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
          <path fill="#00A4EF" d="M3 3h8.5v8.5H3V3zm9.5 0H21v8.5h-8.5V3zM3 12.5h8.5V21H3v-8.5zm9.5 0H21V21h-8.5v-8.5z" />
        </svg>
      );
    case "github":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
          <path fill="#ffffff" d="M12 2C6.48 2 2 6.58 2 12.26c0 4.53 2.87 8.37 6.84 9.73.5.09.68-.22.68-.49 0-.24-.01-.88-.01-1.72-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.49-1.11-1.49-.91-.64.07-.63.07-.63 1 .07 1.53 1.05 1.53 1.05.89 1.56 2.34 1.11 2.91.85.09-.66.35-1.11.63-1.37-2.22-.26-4.56-1.14-4.56-5.06 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05A9.38 9.38 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.93-2.34 4.8-4.57 5.05.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.26 10.26 0 0 0 22 12.26C22 6.58 17.52 2 12 2z" />
        </svg>
      );
    case "figma":
      return (
        <svg width="16" height="16" viewBox="0 0 38 57" aria-hidden="true">
          <path fill="#1ABCFE" d="M19 28.5a9.5 9.5 0 1 1 19 0 9.5 9.5 0 0 1-19 0z" />
          <path fill="#0ACF83" d="M0 47.5A9.5 9.5 0 0 1 9.5 38H19v9.5a9.5 9.5 0 1 1-19 0z" />
          <path fill="#FF7262" d="M19 0v19h9.5a9.5 9.5 0 1 0 0-19H19z" />
          <path fill="#F24E1E" d="M0 9.5A9.5 9.5 0 0 0 9.5 19H19V0H9.5A9.5 9.5 0 0 0 0 9.5z" />
          <path fill="#A259FF" d="M0 28.5A9.5 9.5 0 0 0 9.5 38H19V19H9.5A9.5 9.5 0 0 0 0 28.5z" />
        </svg>
      );
    case "higgsfield":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
          <rect width="24" height="24" rx="5" fill="#D4FF00" />
          <path fill="#09090B" d="M5.5 5h3.2v5.4h6.6V5h3.2v14h-3.2v-5.7H8.7V19H5.5V5z" />
        </svg>
      );
    case "local_fs":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
          <path fill="#F59E0B" d="M2 6a2 2 0 0 1 2-2h5.2l2 2H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6z" />
          <path fill="#FCD34D" d="M2 9h20v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9z" />
        </svg>
      );
    case "vercel":
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
          <path fill="#ffffff" d="M12 3L22 20.5H2L12 3z" />
        </svg>
      );
    case "linear":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="10" fill="#5E6AD2" />
          <path stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" d="M5.2 13.8l5 5M6.3 10.6l7.1 7.1M8.2 8.2l7.6 7.6M11 6.4l6.6 6.6" />
        </svg>
      );
    case "clipboard":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="8" y="2" width="8" height="4" rx="1" />
          <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
          <path d="M9 12h6M9 16h4" />
        </svg>
      );
    case "mcp":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#a78bfa" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="6" cy="12" r="3" />
          <circle cx="18" cy="6" r="3" />
          <circle cx="18" cy="18" r="3" />
          <path d="M8.7 10.7l6.6-3.4M8.7 13.3l6.6 3.4" />
        </svg>
      );
    default:
      return null;
  }
}

interface McpServerEntry {
  id: string;
  name: string;
  logo: string;
  transport: "http" | "stdio";
  url?: string;
  token?: string;
  command?: string;
  args?: string[];
  builtin?: boolean;
}

const DEFAULT_MCP_SERVERS: McpServerEntry[] = [
  { id: "github-mcp", name: "GitHub MCP", logo: "github", transport: "http", url: "https://api.githubcopilot.com/mcp/", token: "", builtin: true },
  { id: "figma-mcp", name: "Figma MCP", logo: "figma", transport: "http", url: "https://mcp.figma.com/mcp", token: "", builtin: true },
  { id: "higgsfield-mcp", name: "Higgsfield AI MCP", logo: "higgsfield", transport: "http", url: "https://mcp.higgsfield.ai/mcp", token: "", builtin: true },
  { id: "linear-mcp", name: "Linear MCP", logo: "linear", transport: "http", url: "https://mcp.linear.app/mcp", token: "", builtin: true },
  { id: "vercel-mcp", name: "Vercel MCP", logo: "vercel", transport: "http", url: "https://mcp.vercel.com", token: "", builtin: true },
];

function loadMcpServers(): McpServerEntry[] {
  try {
    const raw = localStorage.getItem("aegis_mcp_servers");
    if (!raw) return DEFAULT_MCP_SERVERS;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      const ids = new Set(parsed.map((s: McpServerEntry) => s.id));
      const missing = DEFAULT_MCP_SERVERS.filter((d) => !ids.has(d.id));
      return missing.length > 0 ? [...parsed, ...missing] : parsed;
    }
  } catch {}
  return DEFAULT_MCP_SERVERS;
}

async function readFileAsAttachment(file: File): Promise<UploadAttachment> {
  const mimeType = file.type || "application/octet-stream";
  const isText =
    mimeType.startsWith("text/") ||
    /\.(txt|md|json|csv|xml|yaml|yml|ts|tsx|js|jsx|py|rs|html|css|log)$/i.test(file.name);
  if (isText && file.size <= 200_000) {
    return { name: file.name, mimeType, text: await file.text() };
  }
  const buf = await file.slice(0, 4_000_000).arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return { name: file.name, mimeType, data: btoa(binary) };
}

const IS_MAC = typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent);
const KEYCHAIN_LABEL = IS_MAC ? "macOS Keychain" : "Windows Credential Manager";

export function PanelView({ panel, origin = "left" }: { panel: string; origin?: "left" | "right" }) {
  const [activeTheme, setActiveTheme] = useState<number>(() => Number(localStorage.getItem("aegis_theme") || "0"));
  const [projOrigin, setProjOrigin] = useState<"left" | "right">(origin);
  const [beamKey, setBeamKey] = useState(0);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [uploadNote, setUploadNote] = useState("");
  const [tab, setTab] = useState<"overview" | "transcript" | "memory" | "settings">("overview");
  const [orbStyle, setOrbStyle] = useState<OrbStyleId>(() => {
    const s = localStorage.getItem("aegis_orb_style");
    return s === "kalmex" || s === "gyro" ? s : "nebula";
  });
  const [nowClock, setNowClock] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNowClock(new Date()), 10000);
    return () => window.clearInterval(t);
  }, []);
  const [savedMsg, setSavedMsg] = useState("");
  const [dissolving, setDissolving] = useState(false);
  const dustCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hotkey, setHotkey] = useState<string>(() => localStorage.getItem("aegis_hotkey") || "CommandOrControl+Shift+G");

  const [claudeVoices, setClaudeVoices] = useState<[string, string][]>([
    ["Windows Default", "System TTS"],
    ["Microsoft Aria", "Natural Female"],
    ["Microsoft Guy", "Natural Male"],
    ["Microsoft Jenny", "Warm Female"],
  ]);
  const [voicesByModel, setVoicesByModel] = useState<Record<string, string>>({
    gemini: localStorage.getItem("aegis_voice") || "Aoede",
    chatgpt: localStorage.getItem("aegis_voice_chatgpt") || "marin",
    claude: localStorage.getItem("aegis_voice_claude") || "gemini:Charon",
  });

  const [googleSearchEnabled, setGoogleSearchEnabled] = useState<boolean>(
    () => localStorage.getItem("aegis_tool_g_search") !== "0"
  );

  const [plugins, setPlugins] = useState([
    { id: "pc-apps", name: IS_MAC ? "macOS App & Window Control" : "Windows App & Window Control", enabled: localStorage.getItem("aegis_tool_pc_apps") !== "0" },
    { id: "clipboard", name: "Clipboard Superpowers", enabled: localStorage.getItem("aegis_tool_clipboard") !== "0" },
    { id: "local_fs", name: "Local Filesystem (Read-Only)", enabled: localStorage.getItem("aegis_tool_local_fs") !== "0" },
    { id: "github", name: "GitHub", enabled: localStorage.getItem("aegis_tool_github") === "1" },
    { id: "figma", name: "Figma", enabled: localStorage.getItem("aegis_tool_figma") === "1" },
    { id: "higgsfield", name: "Higgsfield AI", enabled: localStorage.getItem("aegis_tool_higgsfield") === "1" },
    { id: "vercel", name: "Vercel", enabled: localStorage.getItem("aegis_tool_vercel") === "1" },
    { id: "linear", name: "Linear", enabled: localStorage.getItem("aegis_tool_linear") === "1" },
  ]);

  const [mcpServers, setMcpServers] = useState<McpServerEntry[]>(loadMcpServers);
  const [mcpStatus, setMcpStatus] = useState<Record<string, { state: "idle" | "connecting" | "connected" | "error"; detail?: string }>>({});
  const [showAddMcp, setShowAddMcp] = useState(false);
  const [newMcpName, setNewMcpName] = useState("");
  const [newMcpTransport, setNewMcpTransport] = useState<"http" | "stdio">("http");
  const [newMcpUrl, setNewMcpUrl] = useState("");
  const [newMcpCmd, setNewMcpCmd] = useState("");
  const [newMcpArgs, setNewMcpArgs] = useState("");
  const [newMcpToken, setNewMcpToken] = useState("");

  useEffect(() => {
    if (panel !== "plugins") return;
    invoke<McpToolInfo[]>("mcp_list_tools")
      .then((tools) => {
        const counts: Record<string, number> = {};
        for (const t of tools) counts[t.serverId] = (counts[t.serverId] || 0) + 1;
        setMcpStatus((prev) => {
          const next = { ...prev };
          for (const [id, count] of Object.entries(counts)) {
            next[id] = { state: "connected", detail: `${count} tool${count === 1 ? "" : "s"}` };
          }
          return next;
        });
      })
      .catch(() => {});
  }, [panel]);

  const saveMcpServers = (list: McpServerEntry[]) => {
    setMcpServers(list);
    localStorage.setItem("aegis_mcp_servers", JSON.stringify(list));
  };

  const toggleMcpConnection = async (srv: McpServerEntry) => {
    const cur = mcpStatus[srv.id];
    if (cur?.state === "connected") {
      try {
        await invoke("mcp_disconnect_server", { serverId: srv.id });
        setMcpStatus((p) => ({ ...p, [srv.id]: { state: "idle" } }));
        await emit("mcp-updated", true);
      } catch (err) {
        setMcpStatus((p) => ({ ...p, [srv.id]: { state: "error", detail: String(err) } }));
      }
      return;
    }
    setMcpStatus((p) => ({ ...p, [srv.id]: { state: "connecting", detail: "Connecting..." } }));
    try {
      const tools = await invoke<McpToolInfo[]>("mcp_connect_server", {
        config: {
          id: srv.id,
          name: srv.name,
          transport: srv.transport,
          url: srv.url || null,
          token: srv.token || null,
          command: srv.command || null,
          args: srv.args || null,
          env: null,
        },
      });
      setMcpStatus((p) => ({
        ...p,
        [srv.id]: { state: "connected", detail: `${tools.length} tool${tools.length === 1 ? "" : "s"}` },
      }));
      await emit("mcp-updated", true);
    } catch (err) {
      setMcpStatus((p) => ({
        ...p,
        [srv.id]: { state: "error", detail: String(err).slice(0, 90) },
      }));
    }
  };

  const [keys, setKeys] = useState({
    gemini: getCachedSecret("key_gemini"),
    claude: getCachedSecret("key_claude"),
    chatgpt: getCachedSecret("key_chatgpt"),
  });
  const [autostart, setAutostart] = useState(false);
  const [startupCheck, setStartupCheck] = useState<boolean>(() => localStorage.getItem("aegis_startup_check") === "1");
  const [systemAec, setSystemAec] = useState<boolean>(() => isSystemAecEnabled());
  const [autoPauseMedia, setAutoPauseMedia] = useState<boolean>(() => isAutoPauseMediaEnabled());
  const [updateInfo, setUpdateInfo] = useState<{
    updateAvailable: boolean;
    currentVersion: string;
    latestVersion: string;
    downloadUrl: string | null;
    assetName: string | null;
    htmlUrl: string;
  } | null>(null);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateInstalling, setUpdateInstalling] = useState(false);

  const runUpdateCheck = async (silent = false) => {
    setUpdateChecking(true);
    try {
      const info = await invoke<{
        updateAvailable: boolean;
        currentVersion: string;
        latestVersion: string;
        downloadUrl: string | null;
        assetName: string | null;
        htmlUrl: string;
      }>("check_for_updates");
      setUpdateInfo(info);
      if (!silent) {
        setSavedMsg(
          info.updateAvailable
            ? `Update v${info.latestVersion} available!`
            : `Aegis v${info.currentVersion} is up to date`
        );
        setTimeout(() => setSavedMsg(""), 3000);
      }
    } catch (err) {
      if (!silent) {
        setSavedMsg("Update check failed: " + String(err).slice(0, 50));
        setTimeout(() => setSavedMsg(""), 3000);
      }
    } finally {
      setUpdateChecking(false);
    }
  };

  const installUpdate = async () => {
    if (!updateInfo?.downloadUrl || !updateInfo.assetName || updateInstalling) return;
    setUpdateInstalling(true);
    setSavedMsg(`Downloading ${updateInfo.assetName}...`);
    try {
      const msg = await invoke<string>("install_latest_update", {
        downloadUrl: updateInfo.downloadUrl,
        assetName: updateInfo.assetName,
      });
      setSavedMsg(msg);
    } catch (err) {
      setSavedMsg("Update error: " + String(err).slice(0, 60));
      setUpdateInstalling(false);
    }
  };

  useEffect(() => {
    if (panel !== "dashboard") return;
    void hydrateSecrets().then(() => {
      setKeys({
        gemini: getCachedSecret("key_gemini"),
        claude: getCachedSecret("key_claude"),
        chatgpt: getCachedSecret("key_chatgpt"),
      });
    });
    invoke<boolean>("get_autostart_enabled")
      .then((enabled) => setAutostart(Boolean(enabled)))
      .catch(() => {});
    void runUpdateCheck(true);
  }, [panel]);

  const th = THEMES[activeTheme] || THEMES[0];
  const currentVoiceList = th.id === "gemini" ? GEMINI_VOICES : th.id === "chatgpt" ? OPENAI_VOICES : [...GEMINI_VOICES, ...OPENAI_VOICES, ...claudeVoices];
  const activeVoice = voicesByModel[th.id] || currentVoiceList[0]?.[0] || "Aoede";

  useEffect(() => {
    const loadSys = () => {
      const list = window.speechSynthesis?.getVoices() || [];
      if (list.length > 0) setClaudeVoices(list.map((v) => [v.name, v.lang]));
    };
    loadSys();
    if (window.speechSynthesis) window.speechSynthesis.onvoiceschanged = loadSys;
  }, []);

  useEffect(() => {
    const u1 = listen<number>("theme-changed", (e) => setActiveTheme(e.payload));
    const u3 = listen<string>("live-debug", (e) => setSavedMsg(e.payload));
    const u4 = listen<{ panel: string; origin: "left" | "right" }>("hud-reproject", (e) => {
      if (e.payload?.panel === panel) {
        if (e.payload.origin) setProjOrigin(e.payload.origin);
        setBeamKey((k) => k + 1);
      }
    });
    return () => { u1.then((u) => u()); u3.then((u) => u()); u4.then((u) => u()); };
  }, [panel]);

  const selectModel = async (idx: number) => {
    setActiveTheme(idx);
    localStorage.setItem("aegis_theme", String(idx));
    await emit("theme-changed", idx);
  };

  const dissolveAndClose = () => {
    if (dissolving) return;
    setDissolving(true);

    const canvas = dustCanvasRef.current;
    const surface = canvas?.nextElementSibling;
    const ctx = canvas?.getContext("2d");

    const close = () => getCurrentWindow().close().catch(() => {
      if (surface instanceof HTMLElement) surface.style.clipPath = "";
      setDissolving(false);
    });

    if (!canvas || !ctx || !(surface instanceof HTMLElement) ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      void close();
      return;
    }

    const w = window.innerWidth;
    const h = window.innerHeight;
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    ctx.scale(scale, scale);

    const edgeOffset = (y: number) =>
      0.22 * w * (y / h) + 5 * Math.sin(y / 17) + 3 * Math.sin(y / 7);
    const span = w * 1.22 + 18;
    const sweep = 260;
    const count = Math.min(2600, Math.max(430, Math.round(w * h / 115)));

    const grains = Array.from({ length: count }, () => {
      const x = Math.random() * w;
      const y = Math.random() * h;
      const rim = Math.min(x, y, w - x, h - y) < 5;
      const spark = Math.random() < (rim ? 0.18 : 0.025);
      const tinted = rim || spark || Math.random() < 0.23;
      const palette = tinted ? th.colors : ["#344059", "#506079", "#79859b"];

      return {
        x, y, spark,
        color: palette[Math.floor(Math.random() * palette.length)],
        birth: sweep * (w + 9 + edgeOffset(y) - x) / span,
        life: 115 + Math.random() * 155,
        vx: -28 - Math.random() * (spark ? 220 : 150),
        vy: -110 + Math.random() * 155,
        size: spark ? 1.5 : 0.6 + Math.random() * 1.35,
        flash: 0.18 + Math.random() * 0.45,
      };
    });

    const start = performance.now();
    const frame = (now: number) => {
      const ms = now - start;
      const front = w + 9 - span * Math.min(1, ms / sweep);
      const points = ["0px 0px"];

      for (let i = 0; i <= 32; i++) {
        const y = h * i / 32;
        points.push((front + edgeOffset(y)).toFixed(1) + "px " + y + "px");
      }
      points.push("0px " + h + "px");
      surface.style.clipPath = ms >= sweep
        ? "inset(100%)"
        : "polygon(" + points.join(",") + ")";

      ctx.clearRect(0, 0, w, h);

      for (const g of grains) {
        const age = ms - g.birth;
        if (age < 0 || age >= g.life) continue;

        const t = age / 1000;
        const p = age / g.life;
        const travel = (1 - Math.exp(-4 * t)) / 4;
        const x = g.x + g.vx * travel;
        const y = g.y + g.vy * travel + 250 * t * t;

        ctx.fillStyle = g.color;
        ctx.globalAlpha = 1 - p * p;
        ctx.fillRect(x, y, g.size, g.size);

        if (g.spark) {
          const glint = Math.max(0, 1 - Math.abs(p - g.flash) * 9);
          if (glint > 0) {
            ctx.fillStyle = "#f4fbff";
            ctx.globalAlpha = glint * (1 - p);
            ctx.fillRect(x - 3 * glint, y, 1 + 6 * glint, 1);
            ctx.fillRect(x, y - 2 * glint, 1, 1 + 4 * glint);
          }
        }
      }

      ctx.globalAlpha = 1;
      if (ms < sweep + 270) requestAnimationFrame(frame);
      else void close();
    };

    requestAnimationFrame(frame);
  };

  const saveKeys = async () => {
    await Promise.all([
      saveSecret("key_gemini", keys.gemini),
      saveSecret("key_claude", keys.claude),
      saveSecret("key_chatgpt", keys.chatgpt),
    ]);
    await emit("keys-updated", keys);
    await emit("voice-changed", { provider: th.id, voice: voicesByModel[th.id] });
    setSavedMsg(`Settings saved & keys encrypted in ${KEYCHAIN_LABEL}`);
    setTimeout(() => setSavedMsg(""), 2600);
  };

  const addFiles = (incoming: File[]) => {
    if (!incoming.length) return;
    setSelectedFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}:${f.size}`));
      const next = [...prev];
      for (const f of incoming) {
        const sig = `${f.name}:${f.size}`;
        if (!seen.has(sig)) {
          seen.add(sig);
          next.push(f);
        }
      }
      return next;
    });
  };

  const titles: Record<string, string> = {
    upload: "AEGIS // DATA UPLINK",
    plugins: "AEGIS // MODULE MATRIX",
    dashboard: "AEGIS // COMMAND HUD",
  };

  const hudStyle = {
    "--hud-accent": th.accent,
    "--hud-rgb": th.rgb,
    pointerEvents: dissolving ? "none" : "auto",
  } as CSSProperties;

  return (
    <div className="hud-viewport">
      <canvas
        ref={dustCanvasRef}
        style={{
          position: "fixed", inset: 0, width: "100vw", height: "100vh",
          pointerEvents: "none", zIndex: 99, display: dissolving ? "block" : "none"
        }}
      />
      <div className={`hud-shell project-from-${projOrigin}`} style={hudStyle}>
        <span key={beamKey} className="hud-beam" aria-hidden="true" />
        <span className="hud-corner tl" aria-hidden="true" />
        <span className="hud-corner tr" aria-hidden="true" />
        <span className="hud-corner bl" aria-hidden="true" />
        <span className="hud-corner br" aria-hidden="true" />
        <span className="hud-scanline" aria-hidden="true" />

        <div
          className="hud-header"
          onMouseDown={(e) => { if (e.button === 0) getCurrentWindow().startDragging().catch(() => {}); }}
        >
          <div className="hud-title-group">
            <span className="hud-arc-dot" aria-hidden="true" />
            <strong className="hud-title">{titles[panel] || "AEGIS // HUD"}</strong>
            <span className="hud-model-chip">{th.name.replace("Google ", "").replace("Anthropic ", "").replace("OpenAI ", "")}</span>
          </div>
          {panel === "dashboard" && (
            <div className="hud-clock" aria-hidden="true">
              <span className="hud-clock-time">
                {nowClock.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </span>
              <span className="hud-clock-date">
                {nowClock.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}
              </span>
            </div>
          )}
          <button
            type="button"
            className="hud-close"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={dissolveAndClose}
            aria-label="Close panel"
          >×</button>
        </div>

        {panel === "dashboard" && (
          <nav className="hud-nav" aria-label="Dashboard sections">
            <button aria-pressed={tab === "overview"} onClick={() => setTab("overview")}>Overview</button>
            <button aria-pressed={tab === "transcript"} onClick={() => setTab("transcript")}>Transcript</button>
            <button aria-pressed={tab === "memory"} onClick={() => setTab("memory")}>Memory</button>
            <button aria-pressed={tab === "settings"} onClick={() => setTab("settings")}>Settings</button>
          </nav>
        )}

        {panel === "dashboard" && updateInfo?.updateAvailable && (
          <div style={{
            position: "relative", zIndex: 3, margin: "10px 16px 0", padding: "9px 12px",
            borderRadius: 11, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10,
            background: `linear-gradient(135deg, rgba(${th.rgb}, 0.2), rgba(7, 16, 34, 0.85))`,
            border: `1px solid ${th.accent}`,
            boxShadow: `0 0 18px rgba(${th.rgb}, 0.28)`
          }}>
            <div style={{ fontSize: 11.5, color: "#eef7ff" }}>
              <strong style={{ color: th.accent }}>Update Available: v{updateInfo.latestVersion}</strong>
              <span style={{ color: "rgba(186, 214, 242, 0.8)", marginLeft: 8 }}>Current: v{updateInfo.currentVersion}</span>
            </div>
            <button
              type="button"
              className="hud-btn-primary"
              disabled={updateInstalling || !updateInfo.downloadUrl}
              onClick={() => { void installUpdate(); }}
              style={{ width: "auto", padding: "5px 12px", fontSize: 10.5 }}
            >
              {updateInstalling ? "Downloading..." : "Download & Install"}
            </button>
          </div>
        )}

        <div className="hud-body">
          {panel === "upload" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <label
                className={`hud-dropzone${selectedFiles.length > 0 ? " compact" : ""}${dragOver ? " dragover" : ""}`}
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  addFiles(Array.from(e.dataTransfer.files || []));
                }}
              >
                <div className="hud-reticle">+</div>
                <div style={{ fontWeight: 700, fontSize: 12, letterSpacing: 0.4, color: "#eef7ff" }}>
                  {selectedFiles.length > 0 ? "Add More Files (Click or Drop)" : "Drop Files, Images, or Docs"}
                </div>
                <div style={{ fontSize: 10.5, color: "rgba(164, 196, 228, 0.72)", marginTop: 3 }}>
                  Hold Ctrl / Shift to queue multiple items
                </div>
                <input type="file" multiple style={{ display: "none" }} onChange={(e) => {
                  addFiles(Array.from(e.target.files || []));
                  e.target.value = "";
                }} />
              </label>

              {selectedFiles.length > 0 && (
                <div className="hud-scroll" style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 112, overflowY: "auto" }}>
                  <div className="hud-section-title">Queued Payload ({selectedFiles.length})</div>
                  {selectedFiles.map((f, i) => (
                    <div key={`${f.name}-${i}`} className="hud-row" style={{ padding: "6px 10px" }}>
                      <span style={{ fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.name}</span>
                      <button
                        type="button"
                        onClick={() => setSelectedFiles((prev) => prev.filter((_, idx) => idx !== i))}
                        style={{ background: "transparent", border: "none", color: "rgba(186, 214, 242, 0.8)", cursor: "pointer", fontSize: 14, fontWeight: 700, padding: 0 }}
                        aria-label={`Remove ${f.name}`}
                      >×</button>
                    </div>
                  ))}
                </div>
              )}

              <input
                type="text"
                className="hud-input"
                value={uploadNote}
                onChange={(e) => setUploadNote(e.target.value)}
                placeholder={`Optional directive for ${th.name}...`}
              />

              <button
                type="button"
                className="hud-btn-primary"
                disabled={selectedFiles.length === 0}
                onClick={async () => {
                  if (selectedFiles.length === 0) return;
                  const attachments = await Promise.all(selectedFiles.map(readFileAsAttachment));
                  await emit("files-sent", { attachments, note: uploadNote, model: th.name });
                  dissolveAndClose();
                }}
              >
                {selectedFiles.length === 0 ? "Select a File First" : `Transmit ${selectedFiles.length} File${selectedFiles.length > 1 ? "s" : ""} to ${th.name}`}
              </button>
            </div>
          )}

          {panel === "plugins" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div className="hud-section-title">Search &amp; Grounding</div>
                <div className={`hud-row${googleSearchEnabled ? " active-glow" : ""}`}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                    <div className="hud-icon-well"><PluginLogo id="g-search" /></div>
                    <span style={{ fontSize: 12, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>Google Search Grounding</span>
                  </div>
                  <button
                    type="button"
                    className="hud-switch"
                    data-on={googleSearchEnabled ? "true" : "false"}
                    onClick={() => {
                      const nextEnabled = !googleSearchEnabled;
                      setGoogleSearchEnabled(nextEnabled);
                      localStorage.setItem("aegis_tool_g_search", nextEnabled ? "1" : "0");
                      emit("google-search-changed", nextEnabled).catch(() => {});
                    }}
                  >{googleSearchEnabled ? "ON" : "OFF"}</button>
                </div>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div>
                  <div className="hud-section-title">Developer &amp; Desktop Plug-ins</div>
                  <div className="hud-section-sub">Built-in native modules — instant activation, no login required.</div>
                </div>
                {plugins.map((pl) => (
                  <div key={pl.id} className={`hud-row${pl.enabled ? " active-glow" : ""}`}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                      <div className="hud-icon-well"><PluginLogo id={pl.id} /></div>
                      <span style={{ fontSize: 12, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{pl.name}</span>
                    </div>
                    <button
                      type="button"
                      className="hud-switch"
                      data-on={pl.enabled ? "true" : "false"}
                      onClick={() => {
                        const nextEnabled = !pl.enabled;
                        setPlugins((arr) => arr.map((x) => x.id === pl.id ? { ...x, enabled: nextEnabled } : x));
                        if (pl.id === "pc-apps") {
                          localStorage.setItem("aegis_tool_pc_apps", nextEnabled ? "1" : "0");
                          emit("pc-apps-changed", nextEnabled).catch(() => {});
                        } else {
                          localStorage.setItem(`aegis_tool_${pl.id}`, nextEnabled ? "1" : "0");
                          emit("plugin-changed", { id: pl.id, enabled: nextEnabled, name: pl.name }).catch(() => {});
                        }
                      }}
                    >{pl.enabled ? "ON" : "OFF"}</button>
                  </div>
                ))}
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                  <div>
                    <div className="hud-section-title">Universal MCP Servers</div>
                    <div className="hud-section-sub">Connect external HTTP or stdio MCP servers for live tools.</div>
                  </div>
                  <button
                    type="button"
                    className="hud-btn-ghost"
                    style={{ padding: "4px 9px", fontSize: 10, flexShrink: 0 }}
                    onClick={() => setShowAddMcp((v) => !v)}
                  >{showAddMcp ? "Cancel" : "+ Add MCP"}</button>
                </div>

                {showAddMcp && (
                  <div className="hud-card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <input
                      type="text"
                      className="hud-input"
                      value={newMcpName}
                      onChange={(e) => setNewMcpName(e.target.value)}
                      placeholder="Server name (e.g. Notion MCP)"
                    />
                    <select
                      className="hud-select"
                      value={newMcpTransport}
                      onChange={(e) => setNewMcpTransport(e.target.value as "http" | "stdio")}
                    >
                      <option value="http">Remote HTTP / HTTPS MCP</option>
                      <option value="stdio">Local Command (stdio)</option>
                    </select>
                    {newMcpTransport === "http" ? (
                      <>
                        <input
                          type="text"
                          className="hud-input"
                          value={newMcpUrl}
                          onChange={(e) => setNewMcpUrl(e.target.value)}
                          placeholder="https://mcp.example.com/mcp"
                        />
                        <input
                          type="password"
                          className="hud-input"
                          value={newMcpToken}
                          onChange={(e) => setNewMcpToken(e.target.value)}
                          placeholder="Optional Bearer token"
                        />
                      </>
                    ) : (
                      <>
                        <input
                          type="text"
                          className="hud-input"
                          value={newMcpCmd}
                          onChange={(e) => setNewMcpCmd(e.target.value)}
                          placeholder="Command (e.g. npx)"
                        />
                        <input
                          type="text"
                          className="hud-input"
                          value={newMcpArgs}
                          onChange={(e) => setNewMcpArgs(e.target.value)}
                          placeholder="Args (e.g. -y @modelcontextprotocol/server-everything)"
                        />
                      </>
                    )}
                    <button
                      type="button"
                      className="hud-btn-primary"
                      style={{ padding: "8px 12px", fontSize: 11 }}
                      onClick={() => {
                        if (!newMcpName.trim()) return;
                        if (newMcpTransport === "http" && !newMcpUrl.trim()) return;
                        if (newMcpTransport === "stdio" && !newMcpCmd.trim()) return;
                        const id = newMcpName.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-" + Date.now().toString(36).slice(-3);
                        const entry: McpServerEntry = {
                          id,
                          name: newMcpName.trim(),
                          logo: "mcp",
                          transport: newMcpTransport,
                          url: newMcpTransport === "http" ? newMcpUrl.trim() : undefined,
                          token: newMcpTransport === "http" ? newMcpToken.trim() : undefined,
                          command: newMcpTransport === "stdio" ? newMcpCmd.trim() : undefined,
                          args: newMcpTransport === "stdio" && newMcpArgs.trim() ? newMcpArgs.trim().split(/\s+/) : undefined,
                        };
                        saveMcpServers([...mcpServers, entry]);
                        setNewMcpName(""); setNewMcpUrl(""); setNewMcpCmd(""); setNewMcpArgs(""); setNewMcpToken("");
                        setShowAddMcp(false);
                      }}
                    >Save MCP Server</button>
                  </div>
                )}

                {mcpServers.map((srv) => {
                  const st = mcpStatus[srv.id] || { state: "idle" };
                  const connected = st.state === "connected";
                  const connecting = st.state === "connecting";
                  return (
                    <div key={srv.id} className={`hud-row${connected ? " connected" : ""}`} style={{ flexDirection: "column", alignItems: "stretch", gap: 7 }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                          <div className="hud-icon-well" style={{ width: 28, height: 28 }}>
                            <PluginLogo id={srv.logo} />
                          </div>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 12, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{srv.name}</div>
                            <div style={{ fontSize: 10, color: st.state === "error" ? "#f87171" : connected ? "#4ade80" : "rgba(164, 196, 228, 0.7)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                              {st.detail || (srv.transport === "http" ? srv.url : `${srv.command} ${(srv.args || []).join(" ")}`)}
                            </div>
                          </div>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
                          <button
                            type="button"
                            className="hud-switch green"
                            data-on={connected ? "true" : "false"}
                            disabled={connecting}
                            style={{ cursor: connecting ? "wait" : "pointer" }}
                            onClick={() => { void toggleMcpConnection(srv); }}
                          >{connecting ? "..." : connected ? "LINKED" : "LINK"}</button>
                          {!srv.builtin && (
                            <button
                              type="button"
                              title="Remove server"
                              className="hud-close"
                              style={{ width: 22, height: 22, fontSize: 12, borderRadius: 6 }}
                              onClick={() => {
                                if (connected) void invoke("mcp_disconnect_server", { serverId: srv.id }).catch(() => {});
                                saveMcpServers(mcpServers.filter((x) => x.id !== srv.id));
                              }}
                            >×</button>
                          )}
                        </div>
                      </div>
                      {srv.transport === "http" && !connected && (
                        <input
                          type="password"
                          className="hud-input"
                          style={{ padding: "6px 9px", fontSize: 11 }}
                          value={srv.token || ""}
                          onChange={(e) => {
                            const val = e.target.value;
                            saveMcpServers(mcpServers.map((x) => x.id === srv.id ? { ...x, token: val } : x));
                          }}
                          placeholder="Bearer token / PAT (if required)"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {panel === "dashboard" && tab === "overview" && <SessionOverview theme={th.name} />}
          {panel === "dashboard" && tab === "transcript" && <TranscriptView accent={th.accent} />}
          {panel === "dashboard" && tab === "memory" && <MemoryView />}
          {panel === "dashboard" && tab === "settings" && (
            <div className="session-settings" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div className="hud-section-title">Neural Core &amp; Theme</div>
                {THEMES.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`hud-theme-card${activeTheme === idx ? " selected" : ""}`}
                    onClick={() => selectModel(idx)}
                  >
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 13 }}>{item.name}</div>
                      <div style={{ fontSize: 11, color: "rgba(164, 196, 228, 0.76)" }}>
                        {activeTheme === idx ? "Active Core" : item.subtitle}
                      </div>
                    </div>
                    <span style={{
                      width: 12, height: 12, borderRadius: "50%",
                      background: item.accent,
                      boxShadow: `0 0 12px ${item.accent}, 0 0 22px ${item.accent}88`
                    }} />
                  </button>
                ))}

                <div className="hud-card" style={{ marginTop: 4, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div className="hud-section-title">Orb Visual Style</div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
                    {([
                      { id: "nebula", label: "4D Liquid", desc: "Plasma Sphere" },
                      { id: "kalmex", label: "Kalmex Ring", desc: "Halo Nebula" },
                      { id: "gyro", label: "Mira Gyro", desc: "Orbital Rings" },
                    ] as const).map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        className={`hud-theme-card${orbStyle === st.id ? " selected" : ""}`}
                        style={{ padding: "8px 9px", flexDirection: "column", alignItems: "flex-start", gap: 2 }}
                        onClick={async () => {
                          setOrbStyle(st.id);
                          localStorage.setItem("aegis_orb_style", st.id);
                          await emit("orb-style-changed", st.id);
                          setSavedMsg(`Orb style: ${st.label}`);
                          setTimeout(() => setSavedMsg(""), 2000);
                        }}
                      >
                        <div style={{ fontWeight: 700, fontSize: 11 }}>{st.label}</div>
                        <div style={{ fontSize: 9.5, color: "rgba(164, 196, 228, 0.72)" }}>{st.desc}</div>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="hud-card" style={{ marginTop: 4, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div className="hud-section-title">
                    Voice Matrix — {th.name} ({currentVoiceList.length})
                  </div>
                  <select
                    className="hud-select"
                    value={activeVoice}
                    onChange={async (e) => {
                      const nextV = e.target.value;
                      setVoicesByModel((prev) => ({ ...prev, [th.id]: nextV }));
                      if (th.id === "gemini") {
                        localStorage.setItem("aegis_voice", nextV);
                      } else {
                        localStorage.setItem("aegis_voice_" + th.id, nextV);
                      }
                      await emit("voice-changed", { provider: th.id, voice: nextV });
                      setSavedMsg(`Assigned ${nextV} to ${th.name}`);
                      setTimeout(() => setSavedMsg(""), 2200);
                    }}
                  >
                    {th.id === "claude" ? (
                      <>
                        <optgroup label="Gemini HD Voices (30)">
                          {GEMINI_VOICES.map(([vName, vDesc]) => (
                            <option key={`g-${vName}`} value={`gemini:${vName}`}>{vName} — {vDesc} (Gemini HD)</option>
                          ))}
                        </optgroup>
                        <optgroup label="OpenAI HD Voices (10)">
                          {OPENAI_VOICES.map(([vName, vDesc]) => (
                            <option key={`o-${vName}`} value={`openai:${vName}`}>{vName} — {vDesc} (OpenAI HD)</option>
                          ))}
                        </optgroup>
                        <optgroup label={IS_MAC ? "macOS Local Voices (Free Offline)" : "Windows Local Voices (Free Offline)"}>
                          {claudeVoices.map(([vName, vDesc]) => (
                            <option key={`w-${vName}`} value={`system:${vName}`}>{vName} — {vDesc}</option>
                          ))}
                        </optgroup>
                      </>
                    ) : (
                      currentVoiceList.map(([vName, vDesc]) => (
                        <option key={vName} value={vName}>{vName} — {vDesc}</option>
                      ))
                    )}
                  </select>
                  <button
                    type="button"
                    className="hud-btn-ghost"
                    style={{ width: "100%" }}
                    onClick={async () => {
                      if (th.id === "gemini") localStorage.setItem("aegis_voice", activeVoice);
                      else localStorage.setItem("aegis_voice_" + th.id, activeVoice);
                      await emit("test-voice", { provider: th.id, voice: activeVoice });
                      setSavedMsg(`Testing ${activeVoice}...`);
                      setTimeout(() => setSavedMsg(""), 2200);
                    }}
                  >
                    Test {activeVoice.replace(/^(system|gemini|openai):/, "")} Voice Live
                  </button>
                </div>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div>
                  <div className="hud-section-title">API Keys &amp; System Controls</div>
                  <div className="hud-section-sub">Encrypted in {KEYCHAIN_LABEL}</div>
                </div>
                {(["gemini", "claude", "chatgpt"] as const).map((k) => (
                  <div key={k}>
                    <label style={{ display: "block", fontSize: 11, color: "rgba(204, 228, 250, 0.85)", marginBottom: 4, textTransform: "capitalize" }}>{k} API Key</label>
                    <input
                      type="password"
                      className="hud-input"
                      value={keys[k]}
                      onChange={(e) => setKeys({ ...keys, [k]: e.target.value })}
                      placeholder={`Paste ${k} key...`}
                    />
                  </div>
                ))}
                <div>
                  <label style={{ display: "block", fontSize: 11, color: "rgba(204, 228, 250, 0.85)", marginBottom: 4 }}>Solid ↔ Ghost Mode Hotkey</label>
                  <select
                    className="hud-select"
                    value={hotkey}
                    onChange={async (e) => {
                      const nextKey = e.target.value;
                      setHotkey(nextKey);
                      localStorage.setItem("aegis_hotkey", nextKey);
                      await emit("hotkey-changed", nextKey);
                      setSavedMsg("Hotkey updated to " + nextKey.replace("CommandOrControl", "Ctrl"));
                      setTimeout(() => setSavedMsg(""), 2200);
                    }}
                  >
                    <option value="CommandOrControl+Shift+G">Ctrl + Shift + G (Default)</option>
                    <option value="Alt+Space">Alt + Space</option>
                    <option value="CommandOrControl+Alt+O">Ctrl + Alt + O</option>
                    <option value="F9">F9</option>
                  </select>
                </div>
                <div className={`hud-row${systemAec ? " active-glow" : ""}`}>
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 600, color: "#eef7ff" }}>Video &amp; Speaker Echo Cancellation</div>
                    <div className="hud-section-sub">WASAPI loopback AEC ignores playing videos</div>
                  </div>
                  <button
                    type="button"
                    className="hud-switch"
                    data-on={systemAec ? "true" : "false"}
                    onClick={async () => {
                      const next = !systemAec;
                      setSystemAec(next);
                      setSystemAecEnabled(next);
                      await emit("aec-changed", next);
                      setSavedMsg(next ? "System-Wide Video Echo Cancellation ON" : "System-Wide Video Echo Cancellation OFF");
                      setTimeout(() => setSavedMsg(""), 2400);
                    }}
                  >{systemAec ? "ON" : "OFF"}</button>
                </div>
                <div className={`hud-row${autoPauseMedia ? " active-glow" : ""}`}>
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 600, color: "#eef7ff" }}>Auto-Pause Video While Talking</div>
                    <div className="hud-section-sub">Pauses playing video &amp; resumes after reply</div>
                  </div>
                  <button
                    type="button"
                    className="hud-switch"
                    data-on={autoPauseMedia ? "true" : "false"}
                    onClick={() => {
                      const next = !autoPauseMedia;
                      setAutoPauseMedia(next);
                      setAutoPauseMediaEnabled(next);
                      setSavedMsg(next ? "Auto-Pause Video ON" : "Auto-Pause Video OFF");
                      setTimeout(() => setSavedMsg(""), 2200);
                    }}
                  >{autoPauseMedia ? "ON" : "OFF"}</button>
                </div>
                <div className={`hud-row${startupCheck ? " active-glow" : ""}`}>
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 600, color: "#eef7ff" }}>Run System Check on Startup</div>
                    <div className="hud-section-sub">Animated core diagnostic &amp; chime sequence on launch</div>
                  </div>
                  <button
                    type="button"
                    className="hud-switch"
                    data-on={startupCheck ? "true" : "false"}
                    onClick={() => {
                      const next = !startupCheck;
                      setStartupCheck(next);
                      localStorage.setItem("aegis_startup_check", next ? "1" : "0");
                      setSavedMsg(next ? "Startup System Check ON" : "Startup System Check OFF");
                      setTimeout(() => setSavedMsg(""), 2200);
                    }}
                  >{startupCheck ? "ON" : "OFF"}</button>
                </div>
                <div className={`hud-row${autostart ? " active-glow" : ""}`}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: "#eef7ff" }}>Launch Aegis on Startup</span>
                  <button
                    type="button"
                    className="hud-switch"
                    data-on={autostart ? "true" : "false"}
                    onClick={async () => {
                      const next = !autostart;
                      try {
                        const actual = await invoke<boolean>("set_autostart_enabled", { enabled: next });
                        setAutostart(Boolean(actual));
                        setSavedMsg(actual ? "Launch on startup ON" : "Launch on startup OFF");
                        setTimeout(() => setSavedMsg(""), 2200);
                      } catch (err) {
                        setSavedMsg("Autostart error: " + String(err).slice(0, 40));
                      }
                    }}
                  >{autostart ? "ON" : "OFF"}</button>
                </div>
                <div className="hud-row">
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 600, color: "#eef7ff" }}>
                      Software Updates {updateInfo ? `(v${updateInfo.currentVersion})` : ""}
                    </div>
                    <div className="hud-section-sub">
                      {updateInfo?.updateAvailable
                        ? `v${updateInfo.latestVersion} ready to install`
                        : "Checks GitHub Releases automatically"}
                    </div>
                  </div>
                  {updateInfo?.updateAvailable && updateInfo.downloadUrl ? (
                    <button
                      type="button"
                      className="hud-btn-primary"
                      disabled={updateInstalling}
                      onClick={() => { void installUpdate(); }}
                      style={{ width: "auto", padding: "5px 11px", fontSize: 10.5 }}
                    >
                      {updateInstalling ? "Downloading..." : `Install v${updateInfo.latestVersion}`}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="hud-btn-ghost"
                      disabled={updateChecking}
                      onClick={() => { void runUpdateCheck(false); }}
                      style={{ padding: "5px 10px", fontSize: 10.5 }}
                    >
                      {updateChecking ? "Checking..." : "Check Now"}
                    </button>
                  )}
                </div>
                <button type="button" className="hud-btn-primary" onClick={saveKeys} style={{ marginTop: 4 }}>
                  Save Configuration
                </button>
                {savedMsg && <div className="hud-toast">{savedMsg}</div>}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
