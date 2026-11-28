import { invoke } from "@tauri-apps/api/core";
import * as overview from "./sessionOverview";

const AUTO_PAUSE_PREF_KEY = "aegis_auto_pause_media";

let lastExternalAudioAt = 0;
let pausedByAegis = false;
let aegisSpeaking = false;
let resumeTimer: number | null = null;
let fallbackResumeTimer: number | null = null;

export function isAutoPauseMediaEnabled(): boolean {
  return localStorage.getItem(AUTO_PAUSE_PREF_KEY) !== "0";
}

export function setAutoPauseMediaEnabled(enabled: boolean) {
  localStorage.setItem(AUTO_PAUSE_PREF_KEY, enabled ? "1" : "0");
  if (!enabled) {
    clearAutoPauseState();
  }
}

/**
 * Called by the WASAPI AEC loopback feed on every audio frame.
 * Tracks when external PC audio (YouTube, Netflix, Spotify, etc.) is actively playing.
 */
export function noteExternalMediaActivity(refRms: number) {
  if (!aegisSpeaking && !pausedByAegis && refRms > 0.004) {
    lastExternalAudioAt = Date.now();
  }
}

function clearTimers() {
  if (resumeTimer !== null) {
    window.clearTimeout(resumeTimer);
    resumeTimer = null;
  }
  if (fallbackResumeTimer !== null) {
    window.clearTimeout(fallbackResumeTimer);
    fallbackResumeTimer = null;
  }
}

function scheduleResume(delayMs: number) {
  clearTimers();
  if (!pausedByAegis) return;
  resumeTimer = window.setTimeout(() => {
    resumeTimer = null;
    if (!pausedByAegis || aegisSpeaking) return;
    pausedByAegis = false;
    void invoke("media_control", { action: "play_pause", steps: null })
      .then(() => overview.activity("Resumed video/media after voice exchange"))
      .catch(() => {});
  }, delayMs);
}

/**
 * Called whenever the user starts speaking to Aegis or continues a voice turn.
 * If external video/music was actively playing, pauses it once and remembers to resume it
 * after Aegis finishes responding.
 */
export function onUserVoiceExchangeStart() {
  clearTimers();
  if (!isAutoPauseMediaEnabled()) return;

  if (pausedByAegis) {
    // Already paused by Aegis; arm a safety fallback in case no model reply arrives
    fallbackResumeTimer = window.setTimeout(() => {
      if (pausedByAegis && !aegisSpeaking) scheduleResume(600);
    }, 9000);
    return;
  }

  // Only send Play/Pause if WASAPI loopback confirmed external audio was actually playing
  const mediaWasPlaying = Date.now() - lastExternalAudioAt < 1400;
  if (!mediaWasPlaying) return;

  pausedByAegis = true;
  void invoke("media_control", { action: "play_pause", steps: null })
    .then(() => overview.activity("Auto-paused playing video for voice exchange"))
    .catch(() => {
      pausedByAegis = false;
    });

  // Safety fallback if the user spoke a quick noise or no model response comes back
  fallbackResumeTimer = window.setTimeout(() => {
    if (pausedByAegis && !aegisSpeaking) scheduleResume(600);
  }, 9000);
}

/** Keep media paused during tool execution or active model processing. */
export function keepMediaPaused() {
  if (!pausedByAegis) return;
  clearTimers();
  fallbackResumeTimer = window.setTimeout(() => {
    if (pausedByAegis && !aegisSpeaking) scheduleResume(800);
  }, 12000);
}

/**
 * Called when Aegis starts or finishes speaking its response.
 * Keeps media paused throughout the response, then smoothly resumes after a short
 * follow-up grace window (~1.8s) once the exchange completes.
 */
export function onModelSpeakingChange(speaking: boolean) {
  aegisSpeaking = speaking;
  if (speaking) {
    clearTimers();
  } else if (pausedByAegis) {
    scheduleResume(1800);
  }
}

/** Called when a session disconnects, errors, or the user mutes the mic. */
export function onExchangeEnded() {
  aegisSpeaking = false;
  if (pausedByAegis) {
    scheduleResume(700);
  }
}

/**
 * Called when the user explicitly asks Aegis to pause/play media via media_control
 * so auto-resume never undoes an intentional pause/play command.
 */
export function clearAutoPauseState() {
  clearTimers();
  pausedByAegis = false;
}
