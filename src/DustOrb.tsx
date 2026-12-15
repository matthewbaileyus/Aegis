import { useEffect, useRef } from "react";
import type { MutableRefObject } from "react";

export type OrbVisualState = "idle" | "listening" | "thinking" | "speaking";

export interface OrbLiveRefs {
  themeIndex: number;
  micMuted: boolean;
  orbState: OrbVisualState;
  hovering: boolean;
  audioLevel: number;
  ghostMode: boolean;
  pointerX: number; // normalized -1..1 relative to orb center
  pointerY: number; // normalized -1..1 relative to orb center
  pulseTrigger: number; // increment to fire a radial pulse
}

interface DustPalette {
  backing: [number, number, number];
  dustDark: [number, number, number];
  dustLit: [number, number, number];
  vein: [number, number, number];
  core: [number, number, number];
  glitter: [number, number, number];
  fallbackHex: string[];
}

// Matches THEMES in PanelView.tsx: 0=Gemini, 1=Claude, 2=ChatGPT
const PALETTES: DustPalette[] = [
  // 0: Google Gemini (Sky Blue / Indigo / Violet / Ice)
  {
    backing: [0.03, 0.06, 0.16],
    dustDark: [0.11, 0.26, 0.62],
    dustLit: [0.22, 0.74, 0.97],
    vein: [0.56, 0.52, 0.99],
    core: [0.42, 0.36, 0.96],
    glitter: [0.88, 0.95, 1.0],
    fallbackHex: ["#38bdf8", "#818cf8", "#c084fc", "#e0f2fe"],
  },
  // 1: Anthropic Claude (Terracotta / Amber / Gold / Warm Cream)
  {
    backing: [0.14, 0.06, 0.03],
    dustDark: [0.52, 0.23, 0.14],
    dustLit: [0.86, 0.47, 0.34],
    vein: [0.96, 0.62, 0.08],
    core: [0.91, 0.45, 0.12],
    glitter: [1.0, 0.95, 0.78],
    fallbackHex: ["#d97757", "#f59e0b", "#fbbf24", "#fef3c7"],
  },
  // 2: OpenAI ChatGPT (Emerald / Teal / Mint / Seafoam)
  {
    backing: [0.02, 0.11, 0.09],
    dustDark: [0.05, 0.36, 0.29],
    dustLit: [0.08, 0.72, 0.65],
    vein: [0.2, 0.85, 0.61],
    core: [0.06, 0.64, 0.5],
    glitter: [0.82, 0.98, 0.9],
    fallbackHex: ["#10a37f", "#14b8a6", "#34d399", "#d1fae5"],
  },
];

const MUTED_ACCENT: [number, number, number] = [0.88, 0.24, 0.28];

// Deterministic fast PRNG so particle distribution is silky and artifact-free
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Build a tileable 32x32x32 3D value-noise texture for GPU harmonic folding & curl flow
function createNoise3DData(size = 32): Uint8Array {
  const rand = mulberry32(0xae61502);
  const grid = new Float32Array(size * size * size);
  for (let i = 0; i < grid.length; i++) grid[i] = rand();

  // One smooth periodic 3D box-blur pass so linear GPU sampling looks organic
  const out = new Uint8Array(size * size * size * 4);
  const idx = (x: number, y: number, z: number) =>
    (((z + size) % size) * size + ((y + size) % size)) * size + ((x + size) % size);

  for (let z = 0; z < size; z++) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        let sum = 0;
        let dx = 0;
        let dy = 0;
        let dz = 0;
        for (let oz = -1; oz <= 1; oz++) {
          for (let oy = -1; oy <= 1; oy++) {
            for (let ox = -1; ox <= 1; ox++) {
              const v = grid[idx(x + ox, y + oy, z + oz)];
              const w = ox === 0 && oy === 0 && oz === 0 ? 4 : 1;
              sum += v * w;
            }
          }
        }
        const center = sum / 30;
        dx = (grid[idx(x + 1, y, z)] - grid[idx(x - 1, y, z)]) * 0.5 + 0.5;
        dy = (grid[idx(x, y + 1, z)] - grid[idx(x, y - 1, z)]) * 0.5 + 0.5;
        dz = (grid[idx(x, y, z + 1)] - grid[idx(x, y, z - 1)]) * 0.5 + 0.5;

        const p = idx(x, y, z) * 4;
        out[p] = Math.max(0, Math.min(255, Math.round(center * 255)));
        out[p + 1] = Math.max(0, Math.min(255, Math.round(dx * 255)));
        out[p + 2] = Math.max(0, Math.min(255, Math.round(dy * 255)));
        out[p + 3] = Math.max(0, Math.min(255, Math.round(dz * 255)));
      }
    }
  }
  return out;
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    console.error("DustOrb shader compile error:", gl.getShaderInfoLog(sh));
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function createProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) return null;
  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    console.error("DustOrb program link error:", gl.getProgramInfoLog(prog));
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

// ============================================================================
// PASS 1: Subtle dark-tinted radial backing sphere so the orb stays vivid over
// bright white Windows apps & wallpapers without any hard border.
// ============================================================================
const BACKING_VS = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  float x = (gl_VertexID == 1 || gl_VertexID == 3) ? 1.0 : -1.0;
  float y = (gl_VertexID >= 2) ? 1.0 : -1.0;
  vUv = vec2(x, y);
  gl_Position = vec4(x, y, 0.0, 1.0);
}
`;

const BACKING_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform vec3 uBackingColor;
uniform vec3 uCoreColor;
uniform vec3 uVeinColor;
uniform float uEnergy;
uniform float uVoice;
uniform float uListen;
uniform float uThink;
uniform float uSpeak;
uniform float uWavePhase;
uniform float uPulse;
out vec4 fragColor;

void main() {
  float d = length(vUv);
  // Scaled 3x larger inside the 440x440 orb canvas (no orbiting moons needed)
  float thinkPulse = sin(uWavePhase * 2.2) * 0.022 * uThink;
  float radius = 0.64
    + uListen * (0.02 + uVoice * 0.055)
    + uThink * (0.015 + thinkPulse)
    + uSpeak * (0.06 + uVoice * 0.085)
    + uPulse * 0.04;

  float mask = 1.0 - smoothstep(radius * 0.15, radius * 1.22, d);
  float coreMask = 1.0 - smoothstep(0.0, radius * 0.88, d);

  // Subtle luminous outer halo ring during listening & thinking
  float ringDist = abs(d - (radius * 0.96));
  float listenRing = exp(-ringDist * ringDist * 260.0) * (uListen * (0.28 + uVoice * 0.55) + uThink * (0.34 + 0.18 * sin(uWavePhase * 2.6)));

  float alpha = clamp(mask * (0.54 + uEnergy * 0.12 + uSpeak * 0.08 + uVoice * 0.08) + listenRing * 0.42, 0.0, 0.95);
  vec3 coreTint = mix(uCoreColor * 0.45, uVeinColor * 0.82, clamp(uSpeak * 0.45 + uThink * 0.5 + uVoice * 0.45, 0.0, 1.0));
  vec3 col = mix(uBackingColor, coreTint, coreMask * (0.48 + uEnergy * 0.25 + uSpeak * 0.24 + uVoice * 0.22));
  col += uVeinColor * listenRing * 0.85;
  fragColor = vec4(col * alpha, alpha);
}
`;

// ============================================================================
// PASS 2: Internal Volumetric Gas / Ember Layer (~420 soft Gaussian sprites)
// ============================================================================
const GAS_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aRand; // x=size, y=phase, z=colorMix

uniform float uTime;
uniform float uRotY;
uniform float uDpr;
uniform float uEnergy;
uniform float uVoice;
uniform float uListen;
uniform float uThink;
uniform float uSpeak;
uniform float uWavePhase;
uniform float uPulse;
uniform vec2 uPointer;

out float vAlpha;
out float vColorMix;

void main() {
  float angY = uRotY * (0.72 + uThink * 0.45) + aRand.y * 0.4;
  float angX = sin(uTime * 0.24 + aRand.y) * 0.26;

  float cy = cos(angY), sy = sin(angY);
  float cx = cos(angX), sx = sin(angX);

  vec3 p = aPos;
  // Idle: calm compact core | Listening: gentle voice swell | Thinking: focused pulsing reactor | Speaking: radiant bloom
  float thinkFocus = 1.0 - uThink * 0.16 + sin(uWavePhase * 2.2 + aRand.y * 6.2831) * 0.06 * uThink;
  float breathe = (0.90 + sin(uTime * 1.05 + aRand.y * 6.2831) * 0.035) * thinkFocus
    + uListen * uVoice * 0.14
    + uSpeak * (0.10 + uVoice * 0.22)
    + uPulse * 0.10;
  p *= breathe;

  // Rotate in 3D
  vec3 r1 = vec3(p.x * cy - p.z * sy, p.y, p.x * sy + p.z * cy);
  vec3 r2 = vec3(r1.x, r1.y * cx - r1.z * sx, r1.y * sx + r1.z * cx);

  // Gentle hover attraction
  r2.xy += uPointer * 0.024;

  // Perspective camera closer (z = 3.45) for a commanding 3x holographic sphere
  float camZ = 3.45;
  float f = 1.0 / tan(radians(17.0));
  float z = camZ - r2.z;
  vec2 ndc = (r2.xy * f) / z;

  gl_Position = vec4(ndc, 0.0, 1.0);
  gl_PointSize = (26.0 + aRand.x * 34.0) * (1.0 + uSpeak * 0.16 + uVoice * 0.22) * uDpr * (3.2 / z);

  float depthFade = smoothstep(-0.75, 0.75, r2.z);
  vAlpha = (0.034 + uListen * (0.015 + uVoice * 0.045) + uThink * 0.048 + uSpeak * (0.045 + uVoice * 0.065)) * (0.55 + 0.45 * depthFade);
  vColorMix = aRand.z;
}
`;

const GAS_FS = `#version 300 es
precision highp float;

in float vAlpha;
in float vColorMix;

uniform vec3 uCoreColor;
uniform vec3 uVeinColor;
out vec4 fragColor;

void main() {
  vec2 uv = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(uv, uv);
  if (r2 > 1.0) discard;
  float g = exp(-r2 * 3.4);
  vec3 col = mix(uCoreColor, uVeinColor, vColorMix);
  float a = g * vAlpha;
  fragColor = vec4(col, a);
}
`;

// ============================================================================
// PASS 3: 3-Region Folded Dust & Specular Glitter (38,000 particles)
//   - 80% Inner folded harmonic shells (3 concentric perturbed ribbon sheets)
//   - 14% Mid-volume fill
//   -  6% Outer breathing fringe
//   - Top ~7% drawn in additive sparkle sub-range for glowing veins + glitter
// ============================================================================
const DUST_VS = `#version 300 es
precision highp float;
precision highp sampler3D;

layout(location = 0) in vec3 aDir;    // unit sphere direction
layout(location = 1) in vec4 aMeta;   // x=baseRadius, y=region(0=shell,1=mid,2=fringe), z=size, w=phase
layout(location = 2) in float aSpark; // 0..1 glitter/vein selector

uniform sampler3D uNoise;
uniform float uTime;
uniform float uRotY;
uniform float uDpr;
uniform float uEnergy;    // 0=rest, 0.45=listen, 0.75=think, 1.0=speak
uniform float uVoice;     // smoothed audioLevel 0..1
uniform float uListen;    // 0..1 listening state weight
uniform float uThink;     // 0..1 thinking/connecting state weight
uniform float uSpeak;     // 0..1 speaking state weight
uniform float uWavePhase; // monotonically integrated phase for fluid sound/think waves
uniform float uMuted;     // 0..1
uniform float uPulse;     // 0..1 radial shockwave
uniform vec2 uPointer;    // hover stir -1..1
uniform vec3 uLampPos;    // internal orbiting light position

out float vDepth;
out float vLamp;
out float vVein;
out float vTwinkle;
out float vSpark;
out float vRegion;
out float vAlpha;

void main() {
  float t = uTime;
  float phase = aMeta.w;
  float region = aMeta.y;

  // Smoothly integrated orbital rotation (never rewinds or jerks when voice changes)
  // During "thinking", add a subtle latitude-dependent spiral twist so it forms a coherent gyroscopic vortex
  float thinkTwist = aDir.y * uThink * 0.85;
  float rotY = uRotY + thinkTwist;
  float rotX = sin(t * 0.18) * (0.24 - uThink * 0.08) + uPointer.y * 0.12;
  float rotZ = uPointer.x * -0.09 + sin(uWavePhase * 0.7) * 0.08 * uThink;

  float cy = cos(rotY), sy = sin(rotY);
  float cx = cos(rotX), sx = sin(rotX);

  vec3 n = aDir;
  // Sample 3D procedural noise twice for serene folded harmonic ribbons
  vec3 flow = vec3(t * 0.028, -t * 0.02, t * 0.024);
  vec4 n1 = textureLod(uNoise, n * 0.62 + flow, 0.0);
  vec4 n2 = textureLod(uNoise, n * 1.25 - flow * 1.2 + vec3(0.31, 0.17, 0.43), 0.0);

  // Calm harmonic shell displacement (fluid ribbons instead of jittery spikes)
  float harmonic = sin(n.x * 4.2 + t * 0.62 + n1.r * 2.5)
                 * cos(n.y * 3.8 - t * 0.52 + n2.r * 2.1)
                 + sin(n.z * 4.5 + t * 0.48) * 0.34;

  float amp = (region < 0.5)
    ? (0.052 + uListen * 0.02 + uSpeak * 0.042 + uVoice * 0.055)
    : (region < 1.5)
      ? (0.042 + uListen * 0.016 + uSpeak * 0.032 + uVoice * 0.042)
      : (0.032 + uListen * 0.024 + uSpeak * 0.038 + uVoice * 0.048);

  // State-specific fluid choreography (all smooth, zero jitter):
  // 1) Listening: attentive upward ripple rings responding smoothly to your voice
  float listenRipple = sin(n.y * 5.2 - uWavePhase * 1.5) * uListen * (0.018 + uVoice * 0.072);

  // 2) Thinking: coherent equatorial JARVIS energy band + subtle breathing contraction
  float equator = exp(-n.y * n.y * 6.5);
  float thinkSculpt = uThink * (equator * (0.095 + 0.035 * sin(uWavePhase * 2.2 + n.x * 3.0)) - 0.045);

  // 3) Speaking: unmistakable rhythmic vocal bloom + flowing acoustic surface wave
  float speakWave = sin(n.y * 5.8 - uWavePhase * 2.0) * cos(n.x * 3.2 + uWavePhase * 1.1) * uSpeak * (0.028 + uVoice * 0.092);
  float speakBloom = uSpeak * (0.048 + uVoice * 0.115) + uListen * (uVoice * 0.055);

  // Smooth radial pulse on model switch / moon click
  float smoothPulse = uPulse * uPulse * (3.0 - 2.0 * uPulse);
  float wave = sin(aMeta.x * 6.5 - smoothPulse * 5.2) * smoothPulse * 0.06;

  // Idle is slightly more compact (0.91x) so active states visibly come alive
  float stateScale = 0.91 + uListen * 0.05 + uThink * 0.03 + uSpeak * 0.09;
  float r = aMeta.x * stateScale + harmonic * amp + (n1.r - 0.5) * 0.065 + listenRipple + thinkSculpt + speakWave + speakBloom + wave;
  // Clamp tightly so particles stay inside the 5 orbiting moons (<= 0.84 world units)
  r = clamp(r, 0.20, 0.84);

  // Gentle curl-like tangential swirl along the shell surface
  vec3 curl = (n1.gba - 0.5) * 2.0;
  vec3 tangent = curl - n * dot(curl, n);
  vec3 pos = n * r + tangent * (0.04 + uEnergy * 0.03 + uVoice * 0.045);

  // Apply 3D orbital rotation
  vec3 r1 = vec3(pos.x * cy - pos.z * sy, pos.y, pos.x * sy + pos.z * cy);
  vec3 r2 = vec3(r1.x, r1.y * cx - r1.z * sx, r1.y * sx + r1.z * cx);
  float cz = cos(rotZ), sz = sin(rotZ);
  vec3 p = vec3(r2.x * cz - r2.y * sz, r2.x * sz + r2.y * cz, r2.z);

  // Subtle hover stirring near pointer
  vec2 toPtr = p.xy - uPointer * 0.45;
  float ptrDist = length(toPtr);
  float stir = exp(-ptrDist * ptrDist * 5.0) * 0.024;
  p.xy += vec2(-toPtr.y, toPtr.x) * stir;

  // Perspective projection (closer camera z = 3.45 for true 3x orb presence)
  float camZ = 3.45;
  float f = 1.0 / tan(radians(17.0));
  float z = camZ - p.z;
  vec2 ndc = (p.xy * f) / z;

  gl_Position = vec4(ndc, 0.0, 1.0);

  // Depth (0 = back, 1 = front)
  vDepth = clamp((p.z + 0.85) / 1.7, 0.0, 1.0);

  // Internal orbiting lamp illumination + attentive rim glow when listening/speaking
  vec3 toLamp = uLampPos - p;
  float lampDist = length(toLamp);
  float lampAtten = 1.0 / (0.35 + lampDist * lampDist * 2.1);
  float rim = pow(max(0.0001, 1.0 - abs(normalize(p).z)), 1.6);
  float rimBoost = rim * (0.20 + uListen * (0.32 + uVoice * 0.42) + uSpeak * (0.24 + uVoice * 0.35) + uThink * 0.25);
  vLamp = clamp(lampAtten * (0.85 + uSpeak * 0.28 + uVoice * 0.25) + rimBoost, 0.0, 1.0);

  // Animated glowing energy veins — calm in idle, sweeping halo in thinking, luminous surge in speaking
  float channel = abs(sin((n1.r * 3.5 + n2.r * 2.1 + harmonic * 0.55) * 3.14159 - uWavePhase * 0.72));
  float thinkBand = equator * uThink * (0.55 + 0.45 * sin(atan(n.z, n.x) * 3.0 - uWavePhase * 2.4));
  vVein = pow(max(0.0001, clamp(1.0 - channel, 0.0, 1.0)), 4.6) * (0.42 + uListen * (0.32 + uVoice * 0.85) + uThink * 0.75 + uSpeak * (0.78 + uVoice * 1.25)) + thinkBand * 0.95;

  // Calm shimmer for fine glitter specks
  vTwinkle = 0.62 + 0.38 * sin(t * (1.45 + aSpark * 2.1) + phase * 6.2831);
  vSpark = aSpark;
  vRegion = region;

  // Point size scaled cleanly for 440x440 HiDPI 3x orb
  float isGlitter = step(0.86, aSpark);
  float basePt = aMeta.z * (1.35 + isGlitter * 0.55) * (0.85 + vDepth * 0.45);
  gl_PointSize = clamp(basePt * uDpr * (3.45 / z), 1.2, 8.5 * uDpr);

  // Region & state alpha
  float regionAlpha = (region < 0.5) ? 0.62 : (region < 1.5) ? 0.42 : 0.28;
  vAlpha = regionAlpha * (0.36 + 0.64 * vDepth) * mix(1.0, 0.58, uMuted);
}
`;

const DUST_FS = `#version 300 es
precision highp float;

in float vDepth;
in float vLamp;
in float vVein;
in float vTwinkle;
in float vSpark;
in float vRegion;
in float vAlpha;

uniform vec3 uDustDark;
uniform vec3 uDustLit;
uniform vec3 uVeinColor;
uniform vec3 uGlitterColor;
uniform float uAdditivePass; // 0.0 = main folded dust body, 1.0 = bright vein & glitter sparks

out vec4 fragColor;

void main() {
  vec2 uv = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(uv, uv);
  if (r2 > 1.0) discard;

  // Soft circular dust grain vs sharp sparkling diamond core for glitter
  float softDisc = exp(-r2 * (uAdditivePass > 0.5 ? 4.2 : 2.9));

  // Shade folded dust from deep shadow color -> lit theme color -> luminous veins
  vec3 dustCol = mix(uDustDark, uDustLit, clamp(vLamp * 0.85 + vDepth * 0.25, 0.0, 1.0));
  dustCol = mix(dustCol, uVeinColor, clamp(vVein * 0.85, 0.0, 0.92));

  if (uAdditivePass > 0.5) {
    // Specular glitter & hot vein embers
    float glitterBoost = smoothstep(0.72, 0.98, vSpark);
    vec3 sparkCol = mix(uVeinColor, uGlitterColor, 0.55 + glitterBoost * 0.45);
    float sparkAlpha = softDisc * vTwinkle * (0.42 + glitterBoost * 0.58 + vVein * 0.45) * (0.45 + 0.55 * vDepth);
    fragColor = vec4(sparkCol, clamp(sparkAlpha, 0.0, 1.0));
  } else {
    // Rich translucent dust body (stays crisp over both white & dark desktops)
    float a = softDisc * vAlpha * (0.78 + 0.22 * vTwinkle);
    fragColor = vec4(dustCol, clamp(a, 0.0, 0.95));
  }
}
`;

// Fallback 2D particles (only used if WebGL 2 is unavailable)
const FALLBACK_PARTICLES = Array.from({ length: 1350 }, (_, i) => {
  const n = 1350;
  const phi = Math.acos(1 - (2 * (i + 0.5)) / n);
  const theta = Math.PI * (1 + Math.sqrt(5)) * i;
  return {
    phi,
    theta,
    size: 0.52 + (i % 6) * 0.2,
    colorIdx: i % 4,
    phase: (i * 0.37) % (Math.PI * 2),
    drift: 0.42 + ((i * 37) % 66) / 100,
  };
});

function lerp3(cur: [number, number, number], target: [number, number, number], k: number) {
  cur[0] += (target[0] - cur[0]) * k;
  cur[1] += (target[1] - cur[1]) * k;
  cur[2] += (target[2] - cur[2]) * k;
}

interface DustOrbProps {
  liveRef: MutableRefObject<OrbLiveRefs>;
  onFrame?: (dt: number) => void;
}

export function DustOrb({ liveRef, onFrame }: DustOrbProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const SIZE = 440;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(SIZE * dpr);
    canvas.height = Math.round(SIZE * dpr);

    const startFallback2D = () => {
      const ctx = canvas.getContext("2d");
      let rafId = 0;
      let t = 0;
      let last = performance.now();
      const draw2D = (now: number) => {
        rafId = requestAnimationFrame(draw2D);
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        onFrameRef.current?.(dt);
        if (!ctx) return;

        const st = liveRef.current;
        const pal = PALETTES[st.themeIndex] || PALETTES[0];
        const activeMode = st.micMuted ? "idle" : st.orbState;
        const speed = activeMode === "speaking" ? 0.95 : activeMode === "listening" ? 0.72 : 0.45;
        t += dt * speed;

        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const cx = 220, cy = 220, baseR = 132;
        ctx.clearRect(0, 0, SIZE, SIZE);
        const nebula = ctx.createRadialGradient(cx, cy, 4, cx, cy, baseR * 1.65);
        nebula.addColorStop(0, pal.fallbackHex[0] + (st.micMuted ? "26" : "4d"));
        nebula.addColorStop(0.55, pal.fallbackHex[1] + "22");
        nebula.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = nebula;
        ctx.beginPath();
        ctx.arc(cx, cy, baseR * 1.65, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalCompositeOperation = "lighter";
        const rotY = t * 0.75;
        const rotX = Math.sin(t * 0.4) * 0.45;
        const cosY = Math.cos(rotY), sinY = Math.sin(rotY);
        const cosX = Math.cos(rotX), sinX = Math.sin(rotX);
        const fov = 220;
        for (let i = 0; i < FALLBACK_PARTICLES.length; i++) {
          const p = FALLBACK_PARTICLES[i];
          const liveBoost = Math.min(1, st.audioLevel) * 6.5;
          const waveAmp = (activeMode === "speaking" ? 2.8 : activeMode === "listening" ? 1.8 : 0.9) + liveBoost;
          const ripple = Math.sin(p.phi * 3.0 + t * 1.6 + p.phase) * Math.cos(p.theta * 1.8 - t * 1.2) * waveAmp;
          const r = baseR * p.drift + ripple;
          const x0 = r * Math.sin(p.phi) * Math.cos(p.theta);
          const y0 = r * Math.cos(p.phi);
          const z0 = r * Math.sin(p.phi) * Math.sin(p.theta);
          const x1 = x0 * cosY - z0 * sinY;
          const z1 = x0 * sinY + z0 * cosY;
          const y2 = y0 * cosX - z1 * sinX;
          const z2 = y0 * sinX + z1 * cosX;
          const scale = fov / (fov - z2);
          ctx.globalAlpha = Math.max(0.18, Math.min(1, (z2 + baseR) / (2 * baseR))) * (0.65 + 0.35 * Math.sin(t * 4.5 + p.phase)) * (st.micMuted ? 0.55 : 0.96);
          ctx.fillStyle = pal.fallbackHex[p.colorIdx];
          ctx.beginPath();
          ctx.arc(cx + x1 * scale, cy + y2 * scale, p.size * scale, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      };
      rafId = requestAnimationFrame(draw2D);
      return () => cancelAnimationFrame(rafId);
    };

    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "low-power",
      preserveDrawingBuffer: false,
    });

    if (!gl) {
      return startFallback2D();
    }

    // Compile WebGL 2 programs
    const backingProg = createProgram(gl, BACKING_VS, BACKING_FS);
    const gasProg = createProgram(gl, GAS_VS, GAS_FS);
    const dustProg = createProgram(gl, DUST_VS, DUST_FS);
    if (!backingProg || !gasProg || !dustProg) {
      if (backingProg) gl.deleteProgram(backingProg);
      if (gasProg) gl.deleteProgram(gasProg);
      if (dustProg) gl.deleteProgram(dustProg);
      return startFallback2D();
    }

    // 1) Procedural 32x32x32 3D Noise Texture
    const noiseTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, noiseTex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.REPEAT);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 32, 32, 32, 0, gl.RGBA, gl.UNSIGNED_BYTE, createNoise3DData(32));

    // 2) Backing VAO (attribute-less quad via gl_VertexID)
    const backingVao = gl.createVertexArray();

    // 3) Internal Gas/Ember Sprites (~420 soft Gaussian sprites)
    const GAS_COUNT = 420;
    const rand = mulberry32(0x51a9c3);
    const gasData = new Float32Array(GAS_COUNT * 6);
    for (let i = 0; i < GAS_COUNT; i++) {
      const u = rand() * 2 - 1;
      const theta = rand() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      const rad = Math.pow(rand(), 0.65) * 0.56;
      const o = i * 6;
      gasData[o] = s * Math.cos(theta) * rad;
      gasData[o + 1] = u * rad;
      gasData[o + 2] = s * Math.sin(theta) * rad;
      gasData[o + 3] = rand(); // size
      gasData[o + 4] = rand(); // phase
      gasData[o + 5] = rand(); // colorMix
    }
    const gasVao = gl.createVertexArray();
    const gasVbo = gl.createBuffer();
    gl.bindVertexArray(gasVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gasVbo);
    gl.bufferData(gl.ARRAY_BUFFER, gasData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);

    // 4) 3-Region Dust + Specular Glitter (38,000 total: 35,200 dust body + 2,800 glitter/vein sparks)
    const BODY_COUNT = 35200;
    const SPARK_COUNT = 2800;
    const TOTAL_DUST = BODY_COUNT + SPARK_COUNT;
    // Stride: aDir(3) + aMeta(4) + aSpark(1) = 8 floats = 32 bytes
    const dustData = new Float32Array(TOTAL_DUST * 8);

    const fillParticle = (idx: number, isSpark: boolean) => {
      const u = rand() * 2 - 1;
      const theta = rand() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      const dx = s * Math.cos(theta);
      const dy = u;
      const dz = s * Math.sin(theta);

      // 80% inner folded harmonic shells (3 concentric sheets), 14% mid-volume fill, 6% outer fringe
      const pick = rand();
      let region = 0;
      let baseR = 0.62;
      if (pick < 0.80) {
        region = 0;
        const shell = Math.floor(rand() * 3); // 3 concentric ribbon shells
        baseR = (shell === 0 ? 0.44 : shell === 1 ? 0.56 : 0.67) + (rand() - 0.5) * 0.045;
      } else if (pick < 0.94) {
        region = 1;
        baseR = 0.28 + Math.pow(rand(), 0.75) * 0.44;
      } else {
        region = 2;
        baseR = 0.69 + rand() * 0.11;
      }

      const size = isSpark
        ? 1.45 + rand() * 1.45
        : (region === 0 ? 1.15 + rand() * 0.95 : region === 1 ? 1.0 + rand() * 0.8 : 0.9 + rand() * 0.7);
      const phase = rand();
      const sparkVal = isSpark ? 0.68 + rand() * 0.32 : rand() * 0.45;

      const o = idx * 8;
      dustData[o] = dx;
      dustData[o + 1] = dy;
      dustData[o + 2] = dz;
      dustData[o + 3] = baseR;
      dustData[o + 4] = region;
      dustData[o + 5] = size;
      dustData[o + 6] = phase;
      dustData[o + 7] = sparkVal;
    };

    for (let i = 0; i < BODY_COUNT; i++) fillParticle(i, false);
    for (let i = 0; i < SPARK_COUNT; i++) fillParticle(BODY_COUNT + i, true);

    const dustVao = gl.createVertexArray();
    const dustVbo = gl.createBuffer();
    gl.bindVertexArray(dustVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, dustVbo);
    gl.bufferData(gl.ARRAY_BUFFER, dustData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 32, 28);
    gl.bindVertexArray(null);

    // Uniform locations
    const uBack = {
      backing: gl.getUniformLocation(backingProg, "uBackingColor"),
      core: gl.getUniformLocation(backingProg, "uCoreColor"),
      vein: gl.getUniformLocation(backingProg, "uVeinColor"),
      energy: gl.getUniformLocation(backingProg, "uEnergy"),
      voice: gl.getUniformLocation(backingProg, "uVoice"),
      listen: gl.getUniformLocation(backingProg, "uListen"),
      think: gl.getUniformLocation(backingProg, "uThink"),
      speak: gl.getUniformLocation(backingProg, "uSpeak"),
      wavePhase: gl.getUniformLocation(backingProg, "uWavePhase"),
      pulse: gl.getUniformLocation(backingProg, "uPulse"),
    };
    const uGas = {
      time: gl.getUniformLocation(gasProg, "uTime"),
      rotY: gl.getUniformLocation(gasProg, "uRotY"),
      dpr: gl.getUniformLocation(gasProg, "uDpr"),
      energy: gl.getUniformLocation(gasProg, "uEnergy"),
      voice: gl.getUniformLocation(gasProg, "uVoice"),
      listen: gl.getUniformLocation(gasProg, "uListen"),
      think: gl.getUniformLocation(gasProg, "uThink"),
      speak: gl.getUniformLocation(gasProg, "uSpeak"),
      wavePhase: gl.getUniformLocation(gasProg, "uWavePhase"),
      pulse: gl.getUniformLocation(gasProg, "uPulse"),
      pointer: gl.getUniformLocation(gasProg, "uPointer"),
      core: gl.getUniformLocation(gasProg, "uCoreColor"),
      vein: gl.getUniformLocation(gasProg, "uVeinColor"),
    };
    const uDust = {
      noise: gl.getUniformLocation(dustProg, "uNoise"),
      time: gl.getUniformLocation(dustProg, "uTime"),
      rotY: gl.getUniformLocation(dustProg, "uRotY"),
      dpr: gl.getUniformLocation(dustProg, "uDpr"),
      energy: gl.getUniformLocation(dustProg, "uEnergy"),
      voice: gl.getUniformLocation(dustProg, "uVoice"),
      listen: gl.getUniformLocation(dustProg, "uListen"),
      think: gl.getUniformLocation(dustProg, "uThink"),
      speak: gl.getUniformLocation(dustProg, "uSpeak"),
      wavePhase: gl.getUniformLocation(dustProg, "uWavePhase"),
      muted: gl.getUniformLocation(dustProg, "uMuted"),
      pulse: gl.getUniformLocation(dustProg, "uPulse"),
      pointer: gl.getUniformLocation(dustProg, "uPointer"),
      lampPos: gl.getUniformLocation(dustProg, "uLampPos"),
      dustDark: gl.getUniformLocation(dustProg, "uDustDark"),
      dustLit: gl.getUniformLocation(dustProg, "uDustLit"),
      vein: gl.getUniformLocation(dustProg, "uVeinColor"),
      glitter: gl.getUniformLocation(dustProg, "uGlitterColor"),
      additivePass: gl.getUniformLocation(dustProg, "uAdditivePass"),
    };

    // Smoothly interpolated live colors & state
    const initPal = PALETTES[liveRef.current.themeIndex] || PALETTES[0];
    const curBacking: [number, number, number] = [...initPal.backing];
    const curDustDark: [number, number, number] = [...initPal.dustDark];
    const curDustLit: [number, number, number] = [...initPal.dustLit];
    const curVein: [number, number, number] = [...initPal.vein];
    const curCore: [number, number, number] = [...initPal.core];
    const curGlitter: [number, number, number] = [...initPal.glitter];

    let curEnergy = 0.2;
    let curVoice = 0;
    let curListen = 0;
    let curThink = 0;
    let curSpeak = 0;
    let curMuted = 0;
    let curPtrX = 0;
    let curPtrY = 0;
    let pulseVal = 0;
    let lastPulseTrigger = liveRef.current.pulseTrigger;
    let simTime = 0;
    let rotY = 0;
    let wavePhase = 0;
    let lastNow = performance.now();
    let frameParity = 0;
    let rafId = 0;

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);

    const render = (now: number) => {
      rafId = requestAnimationFrame(render);
      const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;

      // Always advance moon orbits smoothly on every frame
      onFrameRef.current?.(dt);

      const st = liveRef.current;

      // In Ghost Mode, throttle WebGL draws to ~30fps to save laptop GPU/battery
      if (st.ghostMode) {
        frameParity = (frameParity + 1) & 1;
        if (frameParity === 1) return;
      }

      if (st.pulseTrigger !== lastPulseTrigger) {
        lastPulseTrigger = st.pulseTrigger;
        pulseVal = 1.0;
      }
      pulseVal = Math.max(0, pulseVal - dt * 0.95);

      const targetMuted = st.micMuted ? 1.0 : 0.0;
      const mode = st.micMuted ? "idle" : st.orbState;
      const targetListen = mode === "listening" ? 1.0 : 0.0;
      const targetThink = mode === "thinking" ? 1.0 : 0.0;
      const targetSpeak = mode === "speaking" ? 1.0 : 0.0;
      const targetEnergy =
        mode === "speaking" ? 1.0
        : mode === "thinking" ? 0.72
        : mode === "listening" ? 0.45
        : 0.10;

      // Liquid state morphing (distinct states, zero sudden snaps)
      const stateSmooth = 1 - Math.exp(-dt * 3.2);
      const ptrSmooth = 1 - Math.exp(-dt * 3.5);
      const colorSmooth = 1 - Math.exp(-dt * 3.0);

      curEnergy += (targetEnergy - curEnergy) * stateSmooth;
      curListen += (targetListen - curListen) * stateSmooth;
      curThink += (targetThink - curThink) * stateSmooth;
      curSpeak += (targetSpeak - curSpeak) * stateSmooth;
      curMuted += (targetMuted - curMuted) * stateSmooth;

      // Responsive yet silky voice envelope: catches spoken phrasing cleanly without jitter
      // Keep a gentle fluid speaking cadence floor while speaking so brief pauses between words stay alive
      const speakingFloor = curSpeak * (0.24 + 0.12 * Math.sin(wavePhase * 1.9));
      const rawVoice = st.micMuted
        ? 0
        : Math.max(speakingFloor, Math.min(1, Math.pow(Math.max(0, st.audioLevel), 0.7) * 1.15));
      const voiceRate = rawVoice > curVoice ? 6.2 : 2.3;
      curVoice += (rawVoice - curVoice) * (1 - Math.exp(-dt * voiceRate));

      curPtrX += ((st.hovering ? st.pointerX : 0) - curPtrX) * ptrSmooth;
      curPtrY += ((st.hovering ? st.pointerY : 0) - curPtrY) * ptrSmooth;

      const pal = PALETTES[st.themeIndex] || PALETTES[0];
      const mutedMix = curMuted * 0.48;
      const targetVein: [number, number, number] = [
        pal.vein[0] * (1 - mutedMix) + MUTED_ACCENT[0] * mutedMix,
        pal.vein[1] * (1 - mutedMix) + MUTED_ACCENT[1] * mutedMix,
        pal.vein[2] * (1 - mutedMix) + MUTED_ACCENT[2] * mutedMix,
      ];
      const targetCore: [number, number, number] = [
        pal.core[0] * (1 - mutedMix) + MUTED_ACCENT[0] * mutedMix,
        pal.core[1] * (1 - mutedMix) + MUTED_ACCENT[1] * mutedMix,
        pal.core[2] * (1 - mutedMix) + MUTED_ACCENT[2] * mutedMix,
      ];

      lerp3(curBacking, pal.backing, colorSmooth);
      lerp3(curDustDark, pal.dustDark, colorSmooth);
      lerp3(curDustLit, pal.dustLit, colorSmooth);
      lerp3(curVein, targetVein, colorSmooth);
      lerp3(curCore, targetCore, colorSmooth);
      lerp3(curGlitter, pal.glitter, colorSmooth);

      // Monotonically integrate flow time, orbital rotation, and wave phase (zero angular whiplash)
      simTime += dt * (0.48 + curListen * 0.18 + curThink * 0.42 + curSpeak * 0.34 + curVoice * 0.25);
      rotY += dt * (0.16 + curListen * 0.10 + curThink * 0.52 + curSpeak * 0.24 + curVoice * 0.14);
      wavePhase += dt * (0.9 + curListen * 1.1 + curThink * 2.1 + curSpeak * 1.8 + curVoice * 1.4);

      // Internal orbiting light position
      const lampX = Math.cos(simTime * 0.65) * 0.42;
      const lampY = Math.sin(simTime * 0.48) * 0.34;
      const lampZ = Math.sin(simTime * 0.65) * 0.42 + 0.15;

      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      // PASS 1: Soft dark-tinted contrast backing (premultiplied alpha)
      gl.useProgram(backingProg);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform3fv(uBack.backing, curBacking);
      gl.uniform3fv(uBack.core, curCore);
      gl.uniform3fv(uBack.vein, curVein);
      gl.uniform1f(uBack.energy, curEnergy);
      gl.uniform1f(uBack.voice, curVoice);
      gl.uniform1f(uBack.listen, curListen);
      gl.uniform1f(uBack.think, curThink);
      gl.uniform1f(uBack.speak, curSpeak);
      gl.uniform1f(uBack.wavePhase, wavePhase);
      gl.uniform1f(uBack.pulse, pulseVal);
      gl.bindVertexArray(backingVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // PASS 2: Internal volumetric gas / ember layer (additive glow)
      gl.useProgram(gasProg);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform1f(uGas.time, simTime);
      gl.uniform1f(uGas.rotY, rotY);
      gl.uniform1f(uGas.dpr, dpr);
      gl.uniform1f(uGas.energy, curEnergy);
      gl.uniform1f(uGas.voice, curVoice);
      gl.uniform1f(uGas.listen, curListen);
      gl.uniform1f(uGas.think, curThink);
      gl.uniform1f(uGas.speak, curSpeak);
      gl.uniform1f(uGas.wavePhase, wavePhase);
      gl.uniform1f(uGas.pulse, pulseVal);
      gl.uniform2f(uGas.pointer, curPtrX, curPtrY);
      gl.uniform3fv(uGas.core, curCore);
      gl.uniform3fv(uGas.vein, curVein);
      gl.bindVertexArray(gasVao);
      gl.drawArrays(gl.POINTS, 0, GAS_COUNT);

      // PASS 3A: 3-Region Folded Dust Body (translucent depth-shaded dust)
      gl.useProgram(dustProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_3D, noiseTex);
      gl.uniform1i(uDust.noise, 0);
      gl.uniform1f(uDust.time, simTime);
      gl.uniform1f(uDust.rotY, rotY);
      gl.uniform1f(uDust.dpr, dpr);
      gl.uniform1f(uDust.energy, curEnergy);
      gl.uniform1f(uDust.voice, curVoice);
      gl.uniform1f(uDust.listen, curListen);
      gl.uniform1f(uDust.think, curThink);
      gl.uniform1f(uDust.speak, curSpeak);
      gl.uniform1f(uDust.wavePhase, wavePhase);
      gl.uniform1f(uDust.muted, curMuted);
      gl.uniform1f(uDust.pulse, pulseVal);
      gl.uniform2f(uDust.pointer, curPtrX, curPtrY);
      gl.uniform3f(uDust.lampPos, lampX, lampY, lampZ);
      gl.uniform3fv(uDust.dustDark, curDustDark);
      gl.uniform3fv(uDust.dustLit, curDustLit);
      gl.uniform3fv(uDust.vein, curVein);
      gl.uniform3fv(uDust.glitter, curGlitter);

      gl.bindVertexArray(dustVao);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform1f(uDust.additivePass, 0.0);
      gl.drawArrays(gl.POINTS, 0, BODY_COUNT);

      // PASS 3B: Glowing Veins & Specular Glitter Sparks (additive sparkle)
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform1f(uDust.additivePass, 1.0);
      gl.drawArrays(gl.POINTS, BODY_COUNT, SPARK_COUNT);
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      gl.deleteTexture(noiseTex);
      gl.deleteBuffer(gasVbo);
      gl.deleteBuffer(dustVbo);
      gl.deleteVertexArray(backingVao);
      gl.deleteVertexArray(gasVao);
      gl.deleteVertexArray(dustVao);
      gl.deleteProgram(backingProg);
      gl.deleteProgram(gasProg);
      gl.deleteProgram(dustProg);
    };
  }, [liveRef]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        display: "block",
        width: 440,
        height: 440,
        pointerEvents: "none",
      }}
    />
  );
}
