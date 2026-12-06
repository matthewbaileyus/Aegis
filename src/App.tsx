import { Suspense, lazy, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { getCurrentWindow, currentMonitor, PhysicalPosition } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { emit, listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { register, unregisterAll } from "@tauri-apps/plugin-global-shortcut";
import { serveOverview } from "./sessionOverview";
import type { GeminiLiveEngine, UploadAttachment } from "./geminiLive";
import type { OpenAILiveEngine } from "./openaiLive";
import type { ClaudeVoiceEngine } from "./claudeVoice";
import { THEMES, migrateAegisStorage } from "./themes";
import { getCachedSecret, hydrateSecrets } from "./secrets";
import type { OrbLiveRefs } from "./DustOrb";
import "./App.css";

const LazyPanelView = lazy(() => import("./PanelView").then((m) => ({ default: m.PanelView })));
const LazyDustOrb = lazy(() => import("./DustOrb").then((m) => ({ default: m.DustOrb })));
const LazyReplyMoons = lazy(() => import("./ReplyMoons").then((m) => ({ default: m.ReplyMoons })));

type OrbState = "idle" | "listening" | "thinking" | "speaking";
type ActiveEngine = GeminiLiveEngine | OpenAILiveEngine | ClaudeVoiceEngine;

migrateAegisStorage();

const MOONS = [
  { id: "voice", label: "Mic", path: "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z M19 10v2a7 7 0 0 1-14 0v-2 M12 19v3" },
  { id: "vision", label: "Screen Vision", path: "M2 4a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4Z M8 21h8 M12 17v4" },
  { id: "upload", label: "Upload Files", path: "M12 5v14 M5 12h14" },
  { id: "plugins", label: "Plug-ins", path: "M12 22v-5 M9 8V2 M15 8V2 M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" },
  { id: "dashboard", label: "Dashboard", path: "M3 3h7v7H3z M14 3h7v7h-7z M14 14h7v7h-7z M3 14h7v7H3z" },
];

const MOON_BURST_COLORS: Record<string, { bright: string; glow: string }> = {
  voice: { bright: "#f87171", glow: "#ef4444" },
  vision: { bright: "#4ade80", glow: "#22c55e" },
  upload: { bright: "#f3d5b5", glow: "#d4a373" },
  plugins: { bright: "#fde047", glow: "#eab308" },
  dashboard: { bright: "#67e8f9", glow: "#06b6d4" },
};

const MIC_OFF_PATH = "M2 2l20 20 M9 9v3a3 3 0 0 0 5.12 2.12 M15 9.34V5a3 3 0 0 0-5.94-.6 M17 16.95A7 7 0 0 1 5 12v-2 M19 10v2a7 7 0 0 1-.11 1.23 M12 19v3";

async function openPanelWindow(panelId: string, title: string, width: number, height: number) {
  const label = `panel-${panelId}`;
  const existing = await WebviewWindow.getByLabel(label);
  if (existing) {
    await existing.show();
    await existing.setFocus();
    return;
  }
  new WebviewWindow(label, {
    url: `index.html#${panelId}`,
    title,
    width,
    height,
    center: panelId === "dashboard",
    decorations: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: panelId === "dashboard",
  });
}

export default function App() {
  const hash = window.location.hash.replace("#", "");
  if (hash) {
    return (
      <Suspense fallback={null}>
        <LazyPanelView panel={hash} />
      </Suspense>
    );
  }
  return <OrbApp />;
}

function OrbApp() {

  const replyAnchor = useRef<HTMLDivElement | null>(null);
  const moonRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [themeIndex, setThemeIndex] = useState<number>(() => Number(localStorage.getItem("aegis_theme") || "0"));
  const [micMuted, setMicMuted] = useState(false);
  const [visionActive, setVisionActive] = useState<boolean>(() => {
    localStorage.setItem("aegis_vision", "0");
    localStorage.setItem("aegis_tool_desktop_control", "0");
    return false;
  });
  const [moonBurstKeys, setMoonBurstKeys] = useState<Record<string, number>>({});
  const triggerMoonBurst = (id: string) => {
    setMoonBurstKeys((prev) => ({ ...prev, [id]: (prev[id] || 0) + 1 }));
    stateRef.current.pulseTrigger += 1;
  };
  const [orbState, setOrbState] = useState<OrbState>("listening");
  const [hoveredMoon, setHoveredMoon] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string>("");
  const [ghostMode, setGhostMode] = useState<boolean>(false);
  const [hotkey, setHotkey] = useState<string>(() => localStorage.getItem("aegis_hotkey") || "CommandOrControl+Shift+G");

  const savedSolidPosRef = useRef<{ x: number; y: number } | null>(null);
  const ghostModeRef = useRef<boolean>(false);
  const liveEngineRef = useRef<ActiveEngine | null>(null);

  const stateRef = useRef<OrbLiveRefs & { orbitAngle: number; orbitR: number }>({
    themeIndex: Number(localStorage.getItem("aegis_theme") || "0"),
    micMuted: false,
    orbState: "listening",
    hovering: false,
    orbitAngle: -Math.PI / 2,
    orbitR: 83,
    audioLevel: 0,
    ghostMode: false,
    pointerX: 0,
    pointerY: 0,
    pulseTrigger: 0,
  });

  useEffect(() => {
    stateRef.current.themeIndex = themeIndex;
    stateRef.current.micMuted = micMuted;
    stateRef.current.orbState = orbState;
    stateRef.current.ghostMode = ghostMode;
  }, [themeIndex, micMuted, orbState, ghostMode]);

  const toggleGhostMode = async () => {
    const win = getCurrentWindow();
    const nextGhost = !ghostModeRef.current;
    ghostModeRef.current = nextGhost;
    setGhostMode(nextGhost);

    if (nextGhost) {
      try {
        const pos = await win.outerPosition();
        savedSolidPosRef.current = { x: pos.x, y: pos.y };
        const monitor = await currentMonitor();
        const size = await win.outerSize();
        if (monitor) {
          const snapX = monitor.position.x + monitor.size.width - size.width + 52;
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
    const uTrayDash = listen("tray-open-dashboard", () => { void openPanelWindow("dashboard", "Aegis Dashboard", 760, 540); });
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
      stopOverview();
    };
  }, []);

  // Silent background check for newer GitHub releases 8s after launch
  useEffect(() => {
    const timer = window.setTimeout(() => {
      invoke<{ updateAvailable: boolean; latestVersion: string }>("check_for_updates")
        .then((info) => {
          if (info?.updateAvailable) {
            setStatusNote(`Update v${info.latestVersion} ready — open Dashboard`);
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

  const updateMoonOrbits = (dt: number) => {
    const targetR = stateRef.current.hovering ? 88 : 83;
    stateRef.current.orbitR += (targetR - stateRef.current.orbitR) * Math.min(1, dt * 7.5);
    const orbitR = stateRef.current.orbitR;
    if (!stateRef.current.hovering) {
      stateRef.current.orbitAngle += dt * 0.28;
    }
    MOONS.forEach((_, idx) => {
      const el = moonRefs.current[idx];
      if (!el) return;
      const angle = stateRef.current.orbitAngle + (idx * Math.PI * 2) / MOONS.length;
      const mx = Math.cos(angle) * orbitR;
      const my = Math.sin(angle) * orbitR;
      const position = `translate(${mx.toFixed(1)}px, ${my.toFixed(1)}px)`;
      el.style.transform = position;
      if (MOONS[idx].id === "upload" && replyAnchor.current) {
        replyAnchor.current.style.transform = position + " rotate(" + angle + "rad)";
        replyAnchor.current.style.setProperty("--upright", -angle + "rad");
      }
    });
  };

  const theme = THEMES[themeIndex] || THEMES[0];

  const handleMoonClick = async (id: string, label: string) => {
    if (id === "voice") {
      triggerMoonBurst("voice");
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
      if (finalState) {
        triggerMoonBurst("vision");
      }
      setStatusNote(finalState ? "Screen Vision + Control ON" : "Screen Vision OFF");
      setTimeout(() => setStatusNote(""), 1800);
      return;
    }
    triggerMoonBurst(id);
    if (id === "dashboard") {
      await openPanelWindow("dashboard", "Aegis Dashboard", 760, 540);
    } else if (id === "plugins") {
      await openPanelWindow(id, label, 380, 520);
    } else {
      await openPanelWindow(id, label, 340, 380);
    }
  };

  return (
    <div
      style={{
        position: "relative",
        width: 260,
        height: 260,
        opacity: ghostMode ? 0.2 : 1,
        transition: "opacity 0.25s ease",
        pointerEvents: ghostMode ? "none" : "auto",
      }}
      onMouseEnter={() => { if (!ghostMode) stateRef.current.hovering = true; }}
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
        setHoveredMoon(null);
      }}
    >
      <Suspense fallback={null}>
        <LazyDustOrb liveRef={stateRef} onFrame={updateMoonOrbits} />
      </Suspense>

      <div
        onMouseDown={(e) => {
          if (e.button === 0 && e.detail === 1) {
            e.preventDefault();
            getCurrentWindow().startDragging().catch(() => {});
          }
        }}
        onDoubleClick={() => {
          const next = (themeIndex + 1) % THEMES.length;
          setThemeIndex(next);
          localStorage.setItem("aegis_theme", String(next));
          stateRef.current.pulseTrigger += 1;
          void emit("theme-changed", next);
        }}
        title="Drag to move • Double-click to switch Gemini / Claude / ChatGPT"
        style={{
          position: "absolute", left: "50%", top: "50%", width: 112, height: 112,
          transform: "translate(-50%, -50%)", borderRadius: "50%", cursor: "grab", zIndex: 10
        }}
      />

      <Suspense fallback={null}>
        <LazyReplyMoons hidden={ghostMode} anchor={replyAnchor} />
      </Suspense>
      {!ghostMode && MOONS.map((m, idx) => {
        const isMutedMic = m.id === "voice" && micMuted;
        const isLiveVision = m.id === "vision" && visionActive;
        const moonColor = isMutedMic ? "#ef4444" : isLiveVision ? "#22c55e" : theme.accent;
        const iconPath = isMutedMic ? MIC_OFF_PATH : m.path;
        const moonLabel =
          m.id === "voice"
            ? (micMuted ? "Mic Muted" : "Mic Active")
            : m.id === "vision"
            ? (visionActive ? "Screen Vision + Control ON" : "Screen Vision")
            : m.label;

        return (
          <button
            key={m.id}
            ref={(el) => { moonRefs.current[idx] = el; }}
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              void handleMoonClick(m.id, moonLabel);
            }}
            onMouseEnter={() => setHoveredMoon(moonLabel)}
            onMouseLeave={() => setHoveredMoon(null)}
            style={{
              position: "absolute", left: "50%", top: "50%", width: 36, height: 36,
              marginLeft: -18, marginTop: -18, borderRadius: "50%",
              border: `2px solid ${moonColor}`,
              backgroundColor: isMutedMic ? "#dc2626" : isLiveVision ? "#15803d" : "#0b1120",
              opacity: 1, color: "#ffffff", display: "flex", alignItems: "center",
              justifyContent: "center", cursor: "pointer",
              boxShadow: isLiveVision ? undefined : `0 3px 12px rgba(0,0,0,0.85), 0 0 10px ${moonColor}`,
              animation: isLiveVision ? "visionPulse 1.8s ease-in-out infinite" : "none",
              zIndex: 15, padding: 0
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <path d={iconPath} />
            </svg>
            {(moonBurstKeys[m.id] || 0) > 0 && (
              <span
                key={moonBurstKeys[m.id]}
                className="moon-starburst"
                aria-hidden="true"
                style={{
                  "--burst-bright": MOON_BURST_COLORS[m.id]?.bright || theme.accent,
                  "--burst-glow": MOON_BURST_COLORS[m.id]?.glow || theme.accent,
                } as CSSProperties}
              >
                <span className="moon-starburst-ring" />
                {Array.from({ length: 12 }, (_, rayIdx) => (
                  <span
                    key={rayIdx}
                    className="moon-starburst-ray"
                    style={{ "--ray-angle": `${rayIdx * 30}deg` } as CSSProperties}
                  />
                ))}
              </span>
            )}
          </button>
        );
      })}

      {(hoveredMoon || statusNote) && (
        <div style={{
          position: "absolute", bottom: 4, left: "50%", transform: "translateX(-50%)",
          padding: "4px 12px", borderRadius: 999,
          background: "linear-gradient(155deg, rgba(8, 18, 36, 0.84), rgba(4, 10, 22, 0.88))",
          backdropFilter: "blur(14px)",
          border: `1px solid ${
            (hoveredMoon || statusNote).includes("Muted")
              ? "#ef4444"
              : (hoveredMoon || statusNote).includes("Screen Vision + Control ON")
              ? "#22c55e"
              : theme.accent
          }`,
          boxShadow: `0 0 14px ${
            (hoveredMoon || statusNote).includes("Muted")
              ? "rgba(239, 68, 68, 0.4)"
              : (hoveredMoon || statusNote).includes("Screen Vision + Control ON")
              ? "rgba(34, 197, 94, 0.4)"
              : theme.accent + "55"
          }, 0 1px 0 rgba(255,255,255,0.16) inset`,
          color: "#f0f9ff", fontSize: 10.5, fontWeight: 700, letterSpacing: "0.06em",
          textTransform: "uppercase", fontFamily: "Segoe UI Variable, Segoe UI, sans-serif",
          whiteSpace: "nowrap", pointerEvents: "none", zIndex: 20
        }}>
          {hoveredMoon || statusNote}
        </div>
      )}
    </div>
  );
}
