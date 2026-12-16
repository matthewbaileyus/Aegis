import { Suspense, lazy, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { getCurrentWindow, currentMonitor, PhysicalPosition, LogicalPosition } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { emit, listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { register, unregisterAll } from "@tauri-apps/plugin-global-shortcut";
import { serveOverview } from "./sessionOverview";
import type { GeminiLiveEngine, UploadAttachment } from "./geminiLive";
import type { OpenAILiveEngine } from "./openaiLive";
import type { ClaudeVoiceEngine } from "./claudeVoice";
import { THEMES, migrateAegisStorage } from "./themes";
import { getCachedSecret, hydrateSecrets, setCachedSecret } from "./secrets";
import type { OrbLiveRefs, OrbStyleId } from "./DustOrb";
import { runSystemCheckSequence } from "./systemCheck";
import type { SystemCheckReport } from "./systemCheck";
import "./App.css";

const LazyPanelView = lazy(() => import("./PanelView").then((m) => ({ default: m.PanelView })));
const LazyDustOrb = lazy(() => import("./DustOrb").then((m) => ({ default: m.DustOrb })));

type OrbState = "idle" | "listening" | "thinking" | "speaking";
type ActiveEngine = GeminiLiveEngine | OpenAILiveEngine | ClaudeVoiceEngine;

migrateAegisStorage();

const HUD_ACTIONS = [
  { id: "voice", label: "Mic", path: "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z M19 10v2a7 7 0 0 1-14 0v-2 M12 19v3" },
  { id: "vision", label: "Vision", path: "M2 4a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4Z M8 21h8 M12 17v4" },
  { id: "upload", label: "Uplink", path: "M12 16V4 M7 9l5-5 5 5 M4 20h16" },
  { id: "plugins", label: "Modules", path: "M12 22v-5 M9 8V2 M15 8V2 M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" },
  { id: "dashboard", label: "HUD", path: "M3 3h7v7H3z M14 3h7v7h-7z M14 14h7v7h-7z M3 14h7v7H3z" },
  { id: "syscheck", label: "Check", path: "M22 12h-4l-3 9L9 3l-3 9H2" },
];

const MIC_OFF_PATH = "M2 2l20 20 M9 9v3a3 3 0 0 0 5.12 2.12 M15 9.34V5a3 3 0 0 0-5.94-.6 M17 16.95A7 7 0 0 1 5 12v-2 M19 10v2a7 7 0 0 1-.11 1.23 M12 19v3";

/**
 * Projects a translucent glass HUD window outward from the orb toward the center
 * of the user's monitor (like Iron Man helmet visor panels emerging from the orb).
 */
async function openPanelWindow(panelId: string, title: string, width: number, height: number) {
  const label = `panel-${panelId}`;
  let targetX: number | undefined;
  let targetY: number | undefined;
  let origin: "left" | "right" = "left";

  try {
    const orbWin = getCurrentWindow();
    const [pos, size, monitor] = await Promise.all([
      orbWin.outerPosition(),
      orbWin.outerSize(),
      currentMonitor(),
    ]);
    const scale = monitor?.scaleFactor || window.devicePixelRatio || 1;
    const orbX = pos.x / scale;
    const orbY = pos.y / scale;
    const orbW = size.width / scale;
    const orbH = size.height / scale;

    const monX = monitor ? monitor.position.x / scale : 0;
    const monY = monitor ? monitor.position.y / scale : 0;
    const monW = monitor ? monitor.size.width / scale : window.screen.availWidth || 1920;
    const monH = monitor ? monitor.size.height / scale : window.screen.availHeight || 1080;

    const orbCenterX = orbX + orbW / 2;
    const monCenterX = monX + monW / 2;
    const gap = 14;
    const pad = 20;

    if (orbCenterX <= monCenterX) {
      // Orb is on the left half -> project glass panel outward to the right (into line of sight)
      origin = "left";
      targetX = Math.round(Math.min(monX + monW - width - pad, orbX + orbW + gap));
    } else {
      // Orb is on the right half -> project glass panel outward to the left (into line of sight)
      origin = "right";
      targetX = Math.round(Math.max(monX + pad, orbX - width - gap));
    }

    const idealY = orbY + (orbH - height) / 2;
    targetY = Math.round(Math.max(monY + pad, Math.min(monY + monH - height - pad - 40, idealY)));
  } catch {
    // Fallback to centered if monitor metrics are unavailable
  }

  const existing = await WebviewWindow.getByLabel(label);
  if (existing) {
    if (targetX !== undefined && targetY !== undefined) {
      await existing.setPosition(new LogicalPosition(targetX, targetY)).catch(() => {});
    }
    await existing.show();
    await existing.setFocus();
    await emit("hud-reproject", { panel: panelId, origin }).catch(() => {});
    return;
  }

  new WebviewWindow(label, {
    url: `index.html#${panelId}?origin=${origin}`,
    title,
    width,
    height,
    x: targetX,
    y: targetY,
    center: targetX === undefined,
    decorations: false,
    transparent: true,
    alwaysOnTop: true,
    shadow: false,
    resizable: panelId === "dashboard",
  });
}

export default function App() {
  const rawHash = window.location.hash.replace("#", "");
  if (rawHash) {
    const [panelName, query] = rawHash.split("?");
    const params = new URLSearchParams(query || "");
    const origin = params.get("origin") === "right" ? "right" : "left";
    return (
      <Suspense fallback={null}>
        <LazyPanelView panel={panelName} origin={origin} />
      </Suspense>
    );
  }
  return <OrbApp />;
}

function OrbApp() {
  const [themeIndex, setThemeIndex] = useState<number>(() => Number(localStorage.getItem("aegis_theme") || "0"));
  const [orbStyle, setOrbStyle] = useState<OrbStyleId>(() => {
    const saved = localStorage.getItem("aegis_orb_style");
    return saved === "kalmex" || saved === "gyro" ? saved : "nebula";
  });
  const [micMuted, setMicMuted] = useState(false);
  const [visionActive, setVisionActive] = useState<boolean>(() => {
    localStorage.setItem("aegis_vision", "0");
    localStorage.setItem("aegis_tool_desktop_control", "0");
    return false;
  });
  const [orbState, setOrbState] = useState<OrbState>("listening");
  const [visorOpen, setVisorOpen] = useState(false);
  const [visorPinned, setVisorPinned] = useState(false);
  const [statusNote, setStatusNote] = useState<string>("");
  const [diagReport, setDiagReport] = useState<SystemCheckReport | null>(null);
  const [ghostMode, setGhostMode] = useState<boolean>(false);
  const [hotkey, setHotkey] = useState<string>(() => localStorage.getItem("aegis_hotkey") || "CommandOrControl+Shift+G");

  const hideTimerRef = useRef<number | null>(null);
  const diagTimerRef = useRef<number | null>(null);
  const sysCheckRunningRef = useRef<boolean>(false);
  const visionActiveRef = useRef<boolean>(false);
  const savedSolidPosRef = useRef<{ x: number; y: number } | null>(null);
  const ghostModeRef = useRef<boolean>(false);
  const liveEngineRef = useRef<ActiveEngine | null>(null);

  const stateRef = useRef<OrbLiveRefs>({
    themeIndex: Number(localStorage.getItem("aegis_theme") || "0"),
    orbStyle: (localStorage.getItem("aegis_orb_style") as OrbStyleId) || "nebula",
    micMuted: false,
    orbState: "listening",
    hovering: false,
    audioLevel: 0,
    ghostMode: false,
    pointerX: 0,
    pointerY: 0,
    pulseTrigger: 0,
    checkCompact: 0,
    checkSwarm: 0,
    checkFlash: 0,
  });

  useEffect(() => {
    stateRef.current.themeIndex = themeIndex;
    stateRef.current.orbStyle = orbStyle;
    stateRef.current.micMuted = micMuted;
    stateRef.current.orbState = orbState;
    stateRef.current.ghostMode = ghostMode;
    visionActiveRef.current = visionActive;
  }, [themeIndex, orbStyle, micMuted, orbState, ghostMode, visionActive]);

  const triggerSystemCheck = async () => {
    if (sysCheckRunningRef.current) return;
    sysCheckRunningRef.current = true;
    setDiagReport(null);
    setVisorOpen(false);
    setVisorPinned(false);
    if (diagTimerRef.current !== null) {
      window.clearTimeout(diagTimerRef.current);
      diagTimerRef.current = null;
    }
    try {
      const report = await runSystemCheckSequence({
        themeIndex: stateRef.current.themeIndex,
        micMuted: stateRef.current.micMuted,
        visionActive: visionActiveRef.current,
        onVisual: (v) => {
          stateRef.current.checkCompact = v.compact;
          stateRef.current.checkSwarm = v.swarm;
          stateRef.current.checkFlash = v.flash;
        },
        onPhaseText: (text) => setStatusNote(text),
        onProgress: (partial) => setDiagReport(partial),
      });
      setDiagReport(report);
      diagTimerRef.current = window.setTimeout(() => {
        setDiagReport(null);
        setStatusNote((cur) => (cur.includes("SYSTEM") ? "" : cur));
      }, 8500);
    } finally {
      stateRef.current.checkCompact = 0;
      stateRef.current.checkSwarm = 0;
      stateRef.current.checkFlash = 0;
      sysCheckRunningRef.current = false;
    }
  };

  const toggleGhostMode = async () => {
    const win = getCurrentWindow();
    const nextGhost = !ghostModeRef.current;
    ghostModeRef.current = nextGhost;
    setGhostMode(nextGhost);
    if (nextGhost) {
      setVisorOpen(false);
      setVisorPinned(false);
    }

    if (nextGhost) {
      try {
        const pos = await win.outerPosition();
        savedSolidPosRef.current = { x: pos.x, y: pos.y };
        const monitor = await currentMonitor();
        const size = await win.outerSize();
        if (monitor) {
          const snapX = monitor.position.x + monitor.size.width - size.width + 95;
          const snapY = monitor.position.y + Math.round((monitor.size.height - size.height) / 2);
          await win.setPosition(new PhysicalPosition(snapX, snapY));
        }
        await win.setIgnoreCursorEvents(true);
      } catch (err) {
        console.error("Ghost mode error:", err);
      }
    } else {
      try {
        await win.setIgnoreCursorEvents(false);
        if (savedSolidPosRef.current) {
          await win.setPosition(new PhysicalPosition(savedSolidPosRef.current.x, savedSolidPosRef.current.y));
        }
      } catch (err) {
        console.error("Solid mode error:", err);
      }
    }
  };

  useEffect(() => {
    let active = true;
    const bindShortcut = async (combo: string) => {
      try {
        await unregisterAll();
        if (!active) return;
        await register(combo, (event) => {
          if (event.state === "Pressed") void toggleGhostMode();
        });
      } catch (err) {
        console.error("Shortcut register failed:", err);
      }
    };
    void bindShortcut(hotkey);
    const uKey = listen<string>("hotkey-changed", (e) => {
      setHotkey(e.payload);
      localStorage.setItem("aegis_hotkey", e.payload);
    });
    return () => {
      active = false;
      uKey.then((u) => u());
      unregisterAll().catch(() => {});
    };
  }, [hotkey]);

  useEffect(() => {
    const stopOverview = serveOverview();
    const uKeys = listen<any>("keys-updated", (e) => {
      const payload = e.payload;
      if (payload && typeof payload === "object") {
        if (typeof payload.gemini === "string") setCachedSecret("key_gemini", payload.gemini);
        if (typeof payload.claude === "string") setCachedSecret("key_claude", payload.claude);
        if (typeof payload.chatgpt === "string") setCachedSecret("key_chatgpt", payload.chatgpt);
      }
      const engine = liveEngineRef.current;
      if (!engine) return;
      if (typeof payload === "string") {
        engine.setApiKey(payload);
      } else if (payload && typeof payload === "object") {
        const provider = (THEMES[stateRef.current.themeIndex] || THEMES[0]).id;
        engine.setApiKey(String(payload[provider] || ""));
      }
    });
    const uVoice = listen<any>("voice-changed", (e) => {
      const p = e.payload;
      const v = typeof p === "string" ? p : p?.voice || "Aoede";
      liveEngineRef.current?.setVoice(v);
    });
    const uTestVoice = listen<any>("test-voice", (e) => {
      const p = e.payload;
      const v = typeof p === "string" ? p : p?.voice || "Aoede";
      void liveEngineRef.current?.previewVoice(v);
    });
    const uSearch = listen<boolean>("google-search-changed", (e) => liveEngineRef.current?.setGoogleSearch(Boolean(e.payload)));
    const uPcApps = listen<boolean>("pc-apps-changed", (e) => liveEngineRef.current?.setPcApps(Boolean(e.payload)));
    const uPlugin = listen<{ id: string; enabled: boolean; name: string }>("plugin-changed", (e) => {
      liveEngineRef.current?.setPluginEnabled(e.payload.id, Boolean(e.payload.enabled), e.payload.name);
    });
    const uMcp = listen("mcp-updated", () => { void liveEngineRef.current?.refreshMcpTools(true); });
    const uAec = listen("aec-changed", () => { void liveEngineRef.current?.reloadAudioInput(); });
    const uTrayGhost = listen("tray-toggle-ghost", () => { void toggleGhostMode(); });
    const uTrayDash = listen("tray-open-dashboard", () => { void openPanelWindow("dashboard", "Aegis Command HUD", 760, 540); });
    const uTheme = listen<number>("theme-changed", (e) => {
      setThemeIndex(e.payload);
      localStorage.setItem("aegis_theme", String(e.payload));
      stateRef.current.pulseTrigger += 1;
    });
    const uFiles = listen<{ attachments: UploadAttachment[]; note: string; model: string }>("files-sent", (e) => {
      const { attachments = [], note = "", model = "" } = e.payload || {};
      const count = attachments.length;
      setStatusNote(`Sent ${count} file${count > 1 ? "s" : ""} to ${model}`);
      setTimeout(() => setStatusNote(""), 2400);
      void liveEngineRef.current?.sendUploadedFiles(attachments, note);
    });
    const uOrbStyle = listen<OrbStyleId>("orb-style-changed", (e) => {
      const nextStyle = e.payload === "kalmex" || e.payload === "gyro" ? e.payload : "nebula";
      setOrbStyle(nextStyle);
      localStorage.setItem("aegis_orb_style", nextStyle);
      stateRef.current.pulseTrigger += 1;
    });
    const uSysCheck = listen("run-system-check", () => { void triggerSystemCheck(); });
    return () => {
      uKeys.then((u) => u());
      uVoice.then((u) => u());
      uTestVoice.then((u) => u());
      uSearch.then((u) => u());
      uPcApps.then((u) => u());
      uPlugin.then((u) => u());
      uMcp.then((u) => u());
      uAec.then((u) => u());
      uTrayGhost.then((u) => u());
      uTrayDash.then((u) => u());
      uTheme.then((u) => u());
      uFiles.then((u) => u());
      uOrbStyle.then((u) => u());
      uSysCheck.then((u) => u());
      stopOverview();
    };
  }, []);

  // Optional animated System Check on launch if enabled in Settings
  useEffect(() => {
    if (localStorage.getItem("aegis_startup_check") !== "1") return;
    const t = window.setTimeout(() => { void triggerSystemCheck(); }, 1100);
    return () => window.clearTimeout(t);
  }, []);

  // Silent background check for newer GitHub releases 8s after launch
  useEffect(() => {
    const timer = window.setTimeout(() => {
      invoke<{ updateAvailable: boolean; latestVersion: string }>("check_for_updates")
        .then((info) => {
          if (info?.updateAvailable) {
            setStatusNote(`Update v${info.latestVersion} ready — open HUD`);
            setTimeout(() => setStatusNote((cur) => (cur.includes("Update v") ? "" : cur)), 6000);
          }
        })
        .catch(() => {});
    }, 8000);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let engine: ActiveEngine | null = null;
    const provider = (THEMES[themeIndex] || THEMES[0]).id;
    const callbacks = {
      onStatus: (status: any, detail?: string) => {
        const d = (detail || "").toLowerCase();
        const isThinkingDetail =
          d.includes("thinking") ||
          d.includes("connecting") ||
          d.includes("searching") ||
          d.includes("running") ||
          d.includes("processing");
        if (status === "speaking") setOrbState("speaking");
        else if (status === "connecting" || isThinkingDetail) setOrbState("thinking");
        else if (status === "listening") setOrbState("listening");
        else setOrbState("idle");
        if (detail) {
          setStatusNote(detail);
          setTimeout(() => setStatusNote((cur) => (cur === detail ? "" : cur)), 2400);
        }
      },
      onAudioLevel: (lvl: number) => {
        stateRef.current.audioLevel = stateRef.current.audioLevel * 0.68 + lvl * 0.32;
      },
    };

    const boot = async () => {
      const created: ActiveEngine =
        provider === "chatgpt"
          ? new (await import("./openaiLive")).OpenAILiveEngine(callbacks)
          : provider === "claude"
          ? new (await import("./claudeVoice")).ClaudeVoiceEngine(callbacks)
          : new (await import("./geminiLive")).GeminiLiveEngine(callbacks);

      if (cancelled) {
        created.destroy();
        return;
      }

      engine = created;
      liveEngineRef.current = created;
      const keyName = provider === "chatgpt" ? "key_chatgpt" : provider === "claude" ? "key_claude" : "key_gemini";
      created.setApiKey(getCachedSecret(keyName));
      void hydrateSecrets().then(() => {
        if (!cancelled && liveEngineRef.current === created) {
          created.setApiKey(getCachedSecret(keyName));
        }
      });
      if (localStorage.getItem("aegis_vision") === "1") {
        void created.setVisionEnabled(true);
      }
      if (stateRef.current.micMuted) {
        void created.setMuted(true);
      } else {
        void created.startLocalMonitor();
      }
    };

    void boot();

    return () => {
      cancelled = true;
      if (engine) {
        engine.destroy();
        if (liveEngineRef.current === engine) liveEngineRef.current = null;
      }
    };
  }, [themeIndex]);

  const theme = THEMES[themeIndex] || THEMES[0];

  const showVisor = () => {
    if (ghostMode) return;
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    setVisorOpen(true);
  };

  const scheduleHideVisor = () => {
    if (visorPinned) return;
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      setVisorOpen(false);
      hideTimerRef.current = null;
    }, 420);
  };

  const handleHudAction = async (id: string) => {
    stateRef.current.pulseTrigger += 1;
    if (id === "voice") {
      const nextMuted = !micMuted;
      setMicMuted(nextMuted);
      setOrbState(nextMuted ? "idle" : "listening");
      liveEngineRef.current?.setMuted(nextMuted);
      setStatusNote(nextMuted ? "Mic Muted" : "Standby ($0)");
      setTimeout(() => setStatusNote(""), 1800);
      return;
    }
    if (id === "vision") {
      const nextVision = !visionActive;
      const ok = await liveEngineRef.current?.setVisionEnabled(nextVision);
      const finalState = nextVision ? Boolean(ok) : false;
      setVisionActive(finalState);
      setStatusNote(finalState ? "Optics + Control ON" : "Optics OFF");
      setTimeout(() => setStatusNote(""), 1800);
      return;
    }
    if (id === "syscheck") {
      void triggerSystemCheck();
      return;
    }
    if (id === "dashboard") {
      await openPanelWindow("dashboard", "Aegis Command HUD", 760, 540);
    } else if (id === "plugins") {
      await openPanelWindow("plugins", "Aegis Module Matrix", 400, 540);
    } else if (id === "upload") {
      await openPanelWindow("upload", "Aegis Data Uplink", 360, 400);
    }
  };

  return (
    <div
      className="orb-stage"
      style={{
        opacity: ghostMode ? 0.2 : 1,
        pointerEvents: ghostMode ? "none" : "auto",
      }}
      onMouseEnter={() => {
        if (ghostMode) return;
        stateRef.current.hovering = true;
        showVisor();
      }}
      onMouseMove={(e) => {
        if (ghostMode) return;
        const rect = e.currentTarget.getBoundingClientRect();
        stateRef.current.pointerX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        stateRef.current.pointerY = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
      }}
      onMouseLeave={() => {
        stateRef.current.hovering = false;
        stateRef.current.pointerX = 0;
        stateRef.current.pointerY = 0;
        scheduleHideVisor();
      }}
    >
      <Suspense fallback={null}>
        <LazyDustOrb liveRef={stateRef} />
      </Suspense>

      {/* Large 3x Orb Interaction Hit Target: drag to move, click to pin/toggle HUD visor, double-click to switch AI core */}
      <div
        onMouseDown={(e) => {
          if (e.button === 0 && e.detail === 1) {
            e.preventDefault();
            getCurrentWindow().startDragging().catch(() => {});
          }
        }}
        onClick={(e) => {
          if (e.detail === 1) {
            const nextPin = !visorPinned;
            setVisorPinned(nextPin);
            setVisorOpen(true);
          }
        }}
        onDoubleClick={() => {
          const next = (themeIndex + 1) % THEMES.length;
          setThemeIndex(next);
          localStorage.setItem("aegis_theme", String(next));
          stateRef.current.pulseTrigger += 1;
          setStatusNote(`Core: ${THEMES[next].name}`);
          setTimeout(() => setStatusNote(""), 1800);
          void emit("theme-changed", next);
        }}
        title="Drag to move • Click to pin HUD dock • Double-click to switch Gemini / Claude / ChatGPT"
        style={{
          position: "absolute",
          left: "50%",
          top: 220,
          width: 290,
          height: 290,
          transform: "translate(-50%, -50%)",
          borderRadius: "50%",
          cursor: "grab",
          zIndex: 10,
        }}
      />

      {/* Iron Man Translucent Glass HUD Visor Bar (projects out of the orb on hover/click, fades away when idle) */}
      {!ghostMode && !diagReport && (
        <div
          className={`visor-dock${visorOpen || visorPinned ? " open" : ""}`}
          style={{
            "--dock-accent": theme.accent,
            "--dock-rgb": theme.rgb,
          } as CSSProperties}
          onMouseEnter={showVisor}
          onMouseLeave={scheduleHideVisor}
        >
          {HUD_ACTIONS.map((act) => {
            const isMutedMic = act.id === "voice" && micMuted;
            const isLiveVision = act.id === "vision" && visionActive;
            const iconPath = isMutedMic ? MIC_OFF_PATH : act.path;
            const label =
              act.id === "voice" ? (micMuted ? "Muted" : "Mic") :
              act.id === "vision" ? (visionActive ? "Live" : "Vision") :
              act.label;

            return (
              <button
                key={act.id}
                type="button"
                className={`visor-btn${isMutedMic ? " muted" : ""}${isLiveVision ? " vision-on" : ""}`}
                onClick={(e) => {
                  e.stopPropagation();
                  e.currentTarget.blur();
                  void handleHudAction(act.id);
                }}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                  <path d={iconPath} />
                </svg>
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      )}

      {!ghostMode && diagReport && (
        <div
          className="diag-glass-card"
          style={{
            "--dock-accent": theme.accent,
            "--dock-rgb": theme.rgb,
          } as CSSProperties}
        >
          <div className="diag-head">
            <strong>SYSTEM CHECK</strong>
            <span className="diag-counter">
              {diagReport.items.length === 0
                ? "Starting checks..."
                : `${diagReport.passedCount} of ${diagReport.totalCount} passed`}
            </span>
            <button
              type="button"
              className="diag-close"
              onClick={() => {
                setDiagReport(null);
                setStatusNote("");
              }}
              aria-label="Dismiss diagnostics"
            >×</button>
          </div>
          <div className="diag-progress">
            <div
              className="diag-progress-fill"
              style={{ width: `${Math.round((diagReport.items.length / Math.max(1, diagReport.totalCount)) * 100)}%` }}
            />
          </div>
          <div className="diag-list">
            {diagReport.items.map((item) => (
              <div key={item.label} className="diag-item">
                <div className="diag-item-left">
                  <span className={`diag-check${item.ok ? "" : " warn"}`}>{item.ok ? "✓" : "!"}</span>
                  <span className="diag-name">{item.label}</span>
                  <span className="diag-detail" title={item.value}>· {item.value}</span>
                </div>
                <span className={`diag-pill${item.ok ? "" : " warn"}`}>{item.ok ? "Passed" : "Check"}</span>
              </div>
            ))}
          </div>
          {diagReport.completed && (
            <div className={`diag-clear-banner${diagReport.allNominal ? "" : " warn"}`}>
              {diagReport.allNominal ? "SYSTEM CLEAR" : "CHECK COMPLETE · ATTENTION"}
            </div>
          )}
        </div>
      )}

      {statusNote && (
        <div
          className="visor-status-pill"
          style={{
            border: `1px solid ${
              statusNote.includes("Muted")
                ? "rgba(239, 68, 68, 0.85)"
                : statusNote.includes("Optics + Control ON")
                ? "rgba(34, 197, 94, 0.85)"
                : `rgba(${theme.rgb}, 0.72)`
            }`,
            boxShadow: `0 0 18px ${
              statusNote.includes("Muted")
                ? "rgba(239, 68, 68, 0.42)"
                : statusNote.includes("Optics + Control ON")
                ? "rgba(34, 197, 94, 0.42)"
                : `rgba(${theme.rgb}, 0.36)`
            }, 0 1px 0 rgba(255,255,255,0.22) inset`,
          }}
        >
          {statusNote}
        </div>
      )}
    </div>
  );
}
