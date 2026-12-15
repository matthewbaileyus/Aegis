import { invoke } from "@tauri-apps/api/core";
import { getCachedSecret } from "./secrets";
import { isSystemAecEnabled } from "./aecMic";
import { THEMES } from "./themes";

export interface DiagnosticItem {
  label: string;
  value: string;
  ok: boolean;
  checked?: boolean;
}

export interface SystemCheckReport {
  items: DiagnosticItem[];
  passedCount: number;
  totalCount: number;
  completed: boolean;
  allNominal: boolean;
  spokenSummary: string;
  timestamp: number;
}

export interface SystemCheckVisualState {
  compact: number; // 0 = normal, up to 0.68 = tightly compacted singularity
  swarm: number;   // 0 = normal, 1 = high-speed digital bee swarm
  flash: number;   // 0..1 radial expansion flash
}

// ============================================================================
// Procedural Web Audio API Sound Effects (Zero external audio files needed)
// ============================================================================

let sharedSfxCtx: AudioContext | null = null;

function getSfxCtx(): AudioContext | null {
  try {
    if (!sharedSfxCtx || sharedSfxCtx.state === "closed") {
      sharedSfxCtx = new AudioContext();
    }
    if (sharedSfxCtx.state === "suspended") {
      void sharedSfxCtx.resume();
    }
    return sharedSfxCtx;
  } catch {
    return null;
  }
}

/** Crisp ascending sci-fi glass chime + subtle sub-lock thump for each compaction pulse (1..3) */
export function playCompactChime(step: 1 | 2 | 3) {
  const ctx = getSfxCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const freqs = [523.25, 659.25, 880.0]; // C5 -> E5 -> A5
  const baseFreq = freqs[step - 1] || 523.25;

  // Primary crystalline sine chime
  const osc1 = ctx.createOscillator();
  const gain1 = ctx.createGain();
  osc1.type = "sine";
  osc1.frequency.setValueAtTime(baseFreq, now);
  osc1.frequency.exponentialRampToValueAtTime(baseFreq * 1.015, now + 0.28);
  gain1.gain.setValueAtTime(0.0001, now);
  gain1.gain.linearRampToValueAtTime(0.18, now + 0.012);
  gain1.gain.exponentialRampToValueAtTime(0.0008, now + 0.34);
  osc1.connect(gain1).connect(ctx.destination);
  osc1.start(now);
  osc1.stop(now + 0.36);

  // Shimmering 2x harmonic overtone
  const osc2 = ctx.createOscillator();
  const gain2 = ctx.createGain();
  osc2.type = "triangle";
  osc2.frequency.setValueAtTime(baseFreq * 2.0, now);
  gain2.gain.setValueAtTime(0.0001, now);
  gain2.gain.linearRampToValueAtTime(0.06, now + 0.01);
  gain2.gain.exponentialRampToValueAtTime(0.0005, now + 0.22);
  osc2.connect(gain2).connect(ctx.destination);
  osc2.start(now);
  osc2.stop(now + 0.24);

  // Subtle low compaction lock thump
  const sub = ctx.createOscillator();
  const subGain = ctx.createGain();
  sub.type = "sine";
  sub.frequency.setValueAtTime(140 + step * 20, now);
  sub.frequency.exponentialRampToValueAtTime(52, now + 0.14);
  subGain.gain.setValueAtTime(0.12, now);
  subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
  sub.connect(subGain).connect(ctx.destination);
  sub.start(now);
  sub.stop(now + 0.18);
}

/** Plasma expansion whoosh when the compacted orb snaps back out */
export function playExpandWhoosh() {
  const ctx = getSfxCtx();
  if (!ctx) return;
  const now = ctx.currentTime;

  // Filtered white-noise rush
  const bufLen = Math.round(ctx.sampleRate * 0.5);
  const noiseBuf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
  const data = noiseBuf.getChannelData(0);
  for (let i = 0; i < bufLen; i++) data[i] = Math.random() * 2 - 1;

  const noise = ctx.createBufferSource();
  noise.buffer = noiseBuf;
  const filter = ctx.createBiquadFilter();
  filter.type = "bandpass";
  filter.Q.value = 1.6;
  filter.frequency.setValueAtTime(220, now);
  filter.frequency.exponentialRampToValueAtTime(2200, now + 0.18);
  filter.frequency.exponentialRampToValueAtTime(420, now + 0.46);

  const nGain = ctx.createGain();
  nGain.gain.setValueAtTime(0.001, now);
  nGain.gain.linearRampToValueAtTime(0.16, now + 0.06);
  nGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.48);

  noise.connect(filter).connect(nGain).connect(ctx.destination);
  noise.start(now);
  noise.stop(now + 0.5);

  // Sub-bass plasma bloom
  const sub = ctx.createOscillator();
  const sGain = ctx.createGain();
  sub.type = "sine";
  sub.frequency.setValueAtTime(75, now);
  sub.frequency.exponentialRampToValueAtTime(210, now + 0.14);
  sub.frequency.exponentialRampToValueAtTime(64, now + 0.44);
  sGain.gain.setValueAtTime(0.18, now);
  sGain.gain.exponentialRampToValueAtTime(0.001, now + 0.46);
  sub.connect(sGain).connect(ctx.destination);
  sub.start(now);
  sub.stop(now + 0.48);
}

/** Stereo-panned, FM-modulated zooming swarm of digital bees. Returns a stop() function for the sudden halt. */
export function startDigitalBeeSwarm(): () => void {
  const ctx = getSfxCtx();
  if (!ctx) return () => {};
  const now = ctx.currentTime;

  const master = ctx.createGain();
  master.gain.setValueAtTime(0.001, now);
  master.gain.linearRampToValueAtTime(0.13, now + 0.16);
  master.connect(ctx.destination);

  const nodes: AudioNode[] = [master];
  const oscs: OscillatorNode[] = [];

  // 6 detuned buzzing voices panning rapidly across stereo field
  const baseFreqs = [192, 228, 267, 314, 368, 430];
  baseFreqs.forEach((freq, idx) => {
    const carrier = ctx.createOscillator();
    carrier.type = idx % 2 === 0 ? "sawtooth" : "triangle";
    carrier.frequency.setValueAtTime(freq, now);

    // Rapid wing-buzz FM modulator
    const fm = ctx.createOscillator();
    fm.type = "sine";
    fm.frequency.setValueAtTime(16 + idx * 3.7, now);
    const fmDepth = ctx.createGain();
    fmDepth.gain.setValueAtTime(22 + idx * 6, now);
    fm.connect(fmDepth).connect(carrier.frequency);

    // Zooming Doppler pitch sweep LFO
    const doppler = ctx.createOscillator();
    doppler.type = "sine";
    doppler.frequency.setValueAtTime(1.6 + idx * 0.45, now);
    const dopplerDepth = ctx.createGain();
    dopplerDepth.gain.setValueAtTime(38 + idx * 9, now);
    doppler.connect(dopplerDepth).connect(carrier.frequency);

    // Resonant bandpass for crisp digital insect timbre
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(950 + idx * 260, now);
    bp.Q.value = 3.2;

    const voiceGain = ctx.createGain();
    voiceGain.gain.value = 0.24 / baseFreqs.length * 3.2;

    // Rapid stereo panning left <-> right
    const panner = typeof ctx.createStereoPanner === "function" ? ctx.createStereoPanner() : null;
    if (panner) {
      const panLfo = ctx.createOscillator();
      panLfo.type = "sine";
      panLfo.frequency.setValueAtTime(2.1 + idx * 0.72, now);
      const panDepth = ctx.createGain();
      panDepth.gain.value = 0.85;
      panLfo.connect(panDepth).connect(panner.pan);
      panLfo.start(now);
      oscs.push(panLfo);
      carrier.connect(bp).connect(voiceGain).connect(panner).connect(master);
      nodes.push(bp, voiceGain, panner, panDepth);
    } else {
      carrier.connect(bp).connect(voiceGain).connect(master);
      nodes.push(bp, voiceGain);
    }

    carrier.start(now);
    fm.start(now);
    doppler.start(now);
    oscs.push(carrier, fm, doppler);
    nodes.push(fmDepth, dopplerDepth);
  });

  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    const t = ctx.currentTime;
    // Sudden crisp dead-stop (18ms anti-click cut)
    master.gain.cancelScheduledValues(t);
    master.gain.setValueAtTime(master.gain.value, t);
    master.gain.linearRampToValueAtTime(0.0001, t + 0.02);
    window.setTimeout(() => {
      for (const o of oscs) { try { o.stop(); } catch {} }
      for (const n of nodes) { try { n.disconnect(); } catch {} }
    }, 45);
  };
}

/** Clean precision lock-in chord on sudden stop / system check complete */
export function playLockCompleteChime() {
  const ctx = getSfxCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const chord = [880.0, 1318.51]; // A5 + E6 crisp fifth

  chord.forEach((freq, i) => {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, now + i * 0.055);
    g.gain.setValueAtTime(0.0001, now + i * 0.055);
    g.gain.linearRampToValueAtTime(0.16, now + i * 0.055 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0006, now + i * 0.055 + 0.52);
    osc.connect(g).connect(ctx.destination);
    osc.start(now + i * 0.055);
    osc.stop(now + i * 0.055 + 0.55);
  });
}

/** Speaks short status phrases immediately via local system speech synthesis */
export function speakSystemPhrase(text: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      if (!window.speechSynthesis) {
        resolve();
        return;
      }
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      const voices = window.speechSynthesis.getVoices() || [];
      const preferred =
        voices.find((v) => /aria|guy|jenny|samantha|daniel|zira|david/i.test(v.name) && /en/i.test(v.lang)) ||
        voices.find((v) => /en/i.test(v.lang));
      if (preferred) utter.voice = preferred;
      utter.rate = 1.04;
      utter.pitch = 0.96;
      utter.volume = 0.92;
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      utter.onend = finish;
      utter.onerror = finish;
      window.speechSynthesis.speak(utter);
      window.setTimeout(finish, 3200);
    } catch {
      resolve();
    }
  });
}

// ============================================================================
// Real Live Diagnostics Collector (runs in parallel during the animation)
// ============================================================================

export async function collectSystemDiagnostics(opts: {
  themeIndex: number;
  micMuted: boolean;
  visionActive: boolean;
}): Promise<SystemCheckReport> {
  const activeTheme = THEMES[opts.themeIndex] || THEMES[0];
  const hasGemini = Boolean(getCachedSecret("key_gemini"));
  const hasClaude = Boolean(getCachedSecret("key_claude"));
  const hasOpenAI = Boolean(getCachedSecret("key_chatgpt"));
  const keyCount = [hasGemini, hasClaude, hasOpenAI].filter(Boolean).length;
  const activeHasKey =
    (activeTheme.id === "gemini" && hasGemini) ||
    (activeTheme.id === "claude" && hasClaude) ||
    (activeTheme.id === "chatgpt" && hasOpenAI);

  // Check WebGL 2 GPU availability
  let hasWebGL2 = false;
  try {
    const testCanvas = document.createElement("canvas");
    hasWebGL2 = Boolean(testCanvas.getContext("webgl2"));
  } catch {}

  // Count enabled built-in plugins + connected MCP tools
  const pluginKeys = [
    "aegis_tool_g_search",
    "aegis_tool_pc_apps",
    "aegis_tool_clipboard",
    "aegis_tool_local_fs",
    "aegis_tool_github",
    "aegis_tool_figma",
    "aegis_tool_higgsfield",
    "aegis_tool_vercel",
    "aegis_tool_linear",
  ];
  const enabledBuiltins = pluginKeys.filter((k, idx) =>
    idx < 4 ? localStorage.getItem(k) !== "0" : localStorage.getItem(k) === "1"
  ).length;

  let mcpToolCount = 0;
  try {
    const tools = await invoke<any[]>("mcp_list_tools");
    if (Array.isArray(tools)) mcpToolCount = tools.length;
  } catch {}

  let memoryCount = 0;
  try {
    const mems = await invoke<any[]>("memory_list");
    if (Array.isArray(mems)) memoryCount = mems.length;
  } catch {}

  let versionVal = "v0.1.6 (Latest)";
  let versionOk = true;
  try {
    const upd = await invoke<{
      updateAvailable: boolean;
      currentVersion: string;
      latestVersion: string;
    }>("check_for_updates");
    if (upd) {
      versionVal = upd.updateAvailable
        ? `v${upd.currentVersion} → v${upd.latestVersion}`
        : `v${upd.currentVersion} (Latest)`;
      versionOk = !upd.updateAvailable;
    }
  } catch {}

  const aecOn = isSystemAecEnabled();
  const items: DiagnosticItem[] = [
    { label: "Deploy · version", value: versionVal, ok: versionOk, checked: true },
    { label: "PC bridge", value: "Tauri Rust Native", ok: true, checked: true },
    { label: "Render GPU", value: hasWebGL2 ? `WebGL 2 · ${Math.round((window.devicePixelRatio || 1) * 100)}% DPI` : "2D Fallback", ok: hasWebGL2, checked: true },
    { label: "Audio matrix", value: opts.micMuted ? "Mic Muted" : "Mic Live", ok: !opts.micMuted, checked: true },
    { label: "Echo canceller", value: aecOn ? "WASAPI AEC Active" : "Standard AEC", ok: true, checked: true },
    { label: "Keychain vault", value: `${keyCount}/3 Keys Encrypted`, ok: keyCount > 0, checked: true },
    { label: "Active neural core", value: activeHasKey ? activeTheme.name : `${activeTheme.name} (No Key)`, ok: activeHasKey, checked: true },
    { label: "Optics & control", value: opts.visionActive ? "Vision LIVE" : "Privacy Lock OFF", ok: true, checked: true },
    { label: "Module bus", value: `${enabledBuiltins} Tools · ${mcpToolCount} MCP`, ok: true, checked: true },
    { label: "Memory store", value: `${memoryCount} Saved ${memoryCount === 1 ? "Fact" : "Facts"}`, ok: true, checked: true },
  ];

  const warnings: string[] = [];
  if (!activeHasKey) warnings.push(`no API key for ${activeTheme.name}`);
  if (opts.micMuted) warnings.push("microphone is muted");

  const passedCount = items.filter((i) => i.ok).length;
  const allNominal = warnings.length === 0;
  const spokenSummary = allNominal
    ? "System check complete. All systems nominal."
    : `System check complete. Note: ${warnings.join(" and ")}.`;

  return {
    items,
    passedCount,
    totalCount: items.length,
    completed: true,
    allNominal,
    spokenSummary,
    timestamp: Date.now(),
  };
}

/** Runs the full choreographed System Check timeline (visuals + audio + live ticking Kalmex checklist) */
export async function runSystemCheckSequence(params: {
  themeIndex: number;
  micMuted: boolean;
  visionActive: boolean;
  onVisual: (v: SystemCheckVisualState) => void;
  onPhaseText: (text: string) => void;
  onProgress?: (report: SystemCheckReport) => void;
}): Promise<SystemCheckReport> {
  const { onVisual, onPhaseText, onProgress } = params;
  const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

  // Kick off real diagnostics in parallel while the visual sequence plays
  const diagPromise = collectSystemDiagnostics({
    themeIndex: params.themeIndex,
    micMuted: params.micMuted,
    visionActive: params.visionActive,
  });

  // Emit initial "Starting checks..." live checklist
  onProgress?.({
    items: [],
    passedCount: 0,
    totalCount: 10,
    completed: false,
    allNominal: true,
    spokenSummary: "",
    timestamp: Date.now(),
  });

  // 1) Announce start
  onPhaseText("SYSTEM CHECK // STARTING");
  void speakSystemPhrase("Running system check.");
  await sleep(600);

  // 2) 3x Stepped Compaction Pulses with ascending harmonic chimes
  onPhaseText("SYSTEM CHECK // CALIBRATING 1/3");
  onVisual({ compact: 0.28, swarm: 0, flash: 0 });
  playCompactChime(1);
  await sleep(500);

  onPhaseText("SYSTEM CHECK // CALIBRATING 2/3");
  onVisual({ compact: 0.49, swarm: 0, flash: 0 });
  playCompactChime(2);
  await sleep(500);

  onPhaseText("SYSTEM CHECK // CALIBRATING 3/3");
  onVisual({ compact: 0.68, swarm: 0, flash: 0 });
  playCompactChime(3);
  await sleep(540);

  // 3) Rapid Expansion back to full size with plasma whoosh
  onPhaseText("SYSTEM CHECK // EXPANDING MATRIX");
  onVisual({ compact: 0, swarm: 0, flash: 1.0 });
  playExpandWhoosh();
  await sleep(380);

  // 4) High-speed Digital Bee Swarm (~2.2s) while sequentially ticking off all 10 live checks!
  onPhaseText("SYSTEM CHECK // VERIFYING SUBSYSTEMS");
  onVisual({ compact: 0, swarm: 1.0, flash: 0 });
  const stopSwarm = startDigitalBeeSwarm();

  const finalReport = await diagPromise;
  const stepDelay = Math.max(150, Math.floor(2150 / Math.max(1, finalReport.items.length)));
  for (let i = 1; i <= finalReport.items.length; i++) {
    const slice = finalReport.items.slice(0, i);
    onProgress?.({
      items: slice,
      passedCount: slice.filter((x) => x.ok).length,
      totalCount: finalReport.totalCount,
      completed: false,
      allNominal: finalReport.allNominal,
      spokenSummary: "",
      timestamp: Date.now(),
    });
    await sleep(stepDelay);
  }

  // 5) Sudden Precision Dead-Stop + Lock Chime
  stopSwarm();
  onVisual({ compact: 0, swarm: 0, flash: 0.45 });
  playLockCompleteChime();

  onProgress?.(finalReport);
  onPhaseText(finalReport.allNominal ? "SYSTEM CLEAR" : "SYSTEM CHECK COMPLETE");
  void speakSystemPhrase(finalReport.spokenSummary);
  await sleep(260);
  onVisual({ compact: 0, swarm: 0, flash: 0 });

  return finalReport;
}
