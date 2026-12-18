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
  checkCompact?: number; // 0..0.68 system check compaction target
  checkSwarm?: number;   // 0..1 system check high-energy storm/swarm target
  checkFlash?: number;   // 0..1 system check rapid expansion flash
}

interface CloudPalette {
  deep: [number, number, number];
  mid: [number, number, number];
  accent: [number, number, number];
  bright: [number, number, number];
  fallbackHex: [string, string, string];
}

// Matches THEMES in themes.ts: 0=Gemini, 1=Claude, 2=ChatGPT
const PALETTES: CloudPalette[] = [
  // 0: Google Gemini (Rich Cobalt / Luminous Sky Blue / Soft Violet / Sunlit White)
  {
    deep: [0.06, 0.22, 0.62],
    mid: [0.18, 0.58, 0.98],
    accent: [0.56, 0.45, 0.99],
    bright: [0.94, 0.98, 1.0],
    fallbackHex: ["#0f389e", "#38bdf8", "#eef7ff"],
  },
  // 1: Anthropic Claude (Deep Terracotta / Warm Coral / Sunlit Amber / Cream)
  {
    deep: [0.48, 0.16, 0.08],
    mid: [0.88, 0.44, 0.24],
    accent: [0.98, 0.68, 0.22],
    bright: [1.0, 0.96, 0.88],
    fallbackHex: ["#7a2914", "#e0703d", "#fff5e0"],
  },
  // 2: OpenAI ChatGPT (Deep Ocean Teal / Bright Aqua Emerald / Crisp Mint / Pure White)
  {
    deep: [0.04, 0.36, 0.46],
    mid: [0.12, 0.72, 0.68],
    accent: [0.36, 0.88, 0.78],
    bright: [0.95, 1.0, 0.98],
    fallbackHex: ["#0a5c75", "#1eb8ad", "#f2fffa"],
  },
];

const MUTED_DEEP: [number, number, number] = [0.32, 0.08, 0.12];
const MUTED_MID: [number, number, number] = [0.72, 0.22, 0.28];

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    console.error("CloudOrb shader compile error:", gl.getShaderInfoLog(sh));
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
    console.error("CloudOrb program link error:", gl.getProgramInfoLog(prog));
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

const CLOUD_VS = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  float x = (gl_VertexID == 1 || gl_VertexID == 3) ? 1.0 : -1.0;
  float y = (gl_VertexID >= 2) ? 1.0 : -1.0;
  vUv = vec2(x, y);
  gl_Position = vec4(x, y, 0.0, 1.0);
}
`;

// ChatGPT Voice / Gemini Live-inspired solid volumetric 3D cloud sphere
const CLOUD_FS = `#version 300 es
precision highp float;
in vec2 vUv;

uniform float uTime;
uniform float uRot;
uniform float uVoice;
uniform float uListen;
uniform float uThink;
uniform float uSpeak;
uniform float uMuted;
uniform float uPulse;
uniform float uCompact;
uniform float uSwarm;
uniform float uSwarmTime;
uniform float uFlash;
uniform vec2 uPointer;
uniform vec3 uDeep;
uniform vec3 uMid;
uniform vec3 uAccent;
uniform vec3 uBright;

out vec4 fragColor;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float noise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash(i + vec3(0,0,0)), hash(i + vec3(1,0,0)), f.x),
        mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
        mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y),
    f.z
  );
}

float fbm(vec3 p) {
  float v = 0.0;
  float a = 0.52;
  mat3 rot = mat3(
     0.80,  0.60,  0.00,
    -0.60,  0.80,  0.00,
     0.00,  0.00,  1.00
  );
  for (int i = 0; i < 5; i++) {
    v += a * noise(p);
    p = rot * p * 2.03 + vec3(1.7, -1.2, 0.9);
    a *= 0.50;
  }
  return v;
}

void main() {
  // Smooth organic breathing radius + 3x system check compaction & expansion flash
  float breath = sin(uTime * 1.05) * 0.011;
  float speakScale = uSpeak * (0.028 + uVoice * 0.062) + uListen * (0.014 + uVoice * 0.034) + uPulse * 0.036 + uFlash * 0.11;
  float baseRadius = 0.72 + breath + speakScale;
  float radius = max(0.20, baseRadius * (1.0 - uCompact * 0.66));

  vec2 p = vUv / radius;
  float r = length(p);

  // Soft ambient outer atmospheric halo around the solid cloud sphere
  float halo = exp(-max(0.0, r - 0.92) * 3.8) * (0.28 + uSpeak * 0.16 + uListen * 0.12 + uVoice * 0.16 + uCompact * 0.28 + uFlash * 0.45);
  vec3 haloCol = mix(uMid, uAccent, 0.45);

  if (r > 1.38) {
    fragColor = vec4(0.0);
    return;
  }

  // Crisp, silky anti-aliased spherical silhouette
  float sphereAlpha = 1.0 - smoothstep(0.966, 1.005, r);
  float z = sqrt(max(0.0, 1.0 - min(1.0, r * r)));
  vec3 N = normalize(vec3(p, z));

  // Rotate 3D sphere coordinates smoothly + subtle pointer parallax + thinking/swarm swirl
  float swirl = uThink * (1.1 - r * 0.55) * sin(uTime * 0.85) + uSwarm * (2.6 - r * 1.4) * sin(uSwarmTime * 3.2);
  float ang = uRot + swirl + uPointer.x * 0.22;
  float c = cos(ang), s = sin(ang);
  vec3 sp = vec3(N.x * c - N.z * s, N.y + uPointer.y * 0.14, N.x * s + N.z * c);

  // Two-stage domain-warped FBM for billowy, silky sky clouds inside the solid sphere
  float flowT = uTime + uSwarmTime * 2.2 * uSwarm;
  vec3 drift1 = vec3(flowT * 0.16, -flowT * 0.11, flowT * 0.09);
  vec3 drift2 = vec3(-flowT * 0.12, flowT * 0.15, -flowT * 0.08);
  vec3 q = vec3(
    fbm(sp * 1.85 + drift1),
    fbm(sp * 1.85 + vec3(5.2, 1.3, 2.8) + drift2),
    fbm(sp * 1.85 + vec3(2.1, 7.4, 4.1) - drift1 * 0.7)
  );

  float warpAmt = 1.45 + uSpeak * (0.35 + uVoice * 0.45) + uThink * 0.38 + uSwarm * 1.25;
  float cloud = fbm(sp * (2.15 + uSwarm * 1.4) + q * warpAmt + drift2 * 0.8);
  float cloudDetail = fbm(sp * (3.8 + uSwarm * 2.5) - q * 1.2 + drift1 * 1.1);

  // Shape cloud density into rich billowy puffs (soft shadows + sunlit white crests)
  float billow = smoothstep(0.24, 0.84, cloud * 0.78 + cloudDetail * 0.28);
  float wisp = smoothstep(0.42, 0.90, q.y * 0.6 + cloud * 0.5);

  // Layer colors: deep sky -> mid azure -> accent violet/gold/mint -> bright sunlit white cloud peaks
  vec3 col = mix(uDeep, uMid, smoothstep(0.12, 0.72, billow + N.y * 0.18));
  col = mix(col, uAccent, wisp * (0.48 + uSpeak * 0.22 + uThink * 0.18 + uSwarm * 0.32));
  col = mix(col, uBright, smoothstep(0.54, 0.92, billow + uVoice * 0.16 + uListen * 0.08 + uCompact * 0.25 + uFlash * 0.35) * 0.90);

  // Electric high-frequency cloud sparkles during System Check digital bee swarm
  if (uSwarm > 0.01) {
    float spark = pow(max(0.0, cloudDetail), 4.0) * uSwarm * 1.6;
    col += uBright * spark;
  }

  // Soft 3D spherical daylight shading + luminous translucent Fresnel rim
  vec3 lightDir = normalize(vec3(-0.42, 0.58, 0.70));
  float ndl = max(0.0, dot(N, lightDir));
  float fresnel = pow(1.0 - max(0.0, N.z), 2.5);

  col *= (0.78 + 0.34 * ndl);
  col += mix(uMid, uBright, 0.65) * fresnel * (0.42 + uListen * 0.28 + uSpeak * 0.24 + uVoice * 0.22 + uCompact * 0.45 + uFlash * 0.55);

  // Subtle top-left glossy sky-marble specular sheen
  float spec = pow(max(0.0, dot(N, normalize(vec3(-0.35, 0.48, 0.82)))), 14.0);
  col += uBright * spec * 0.28;

  // Dim slightly when muted so mute state is unmistakably legible
  col *= mix(1.0, 0.78, uMuted);

  // Composite solid cloud sphere over soft outer ambient halo
  vec3 outCol = mix(haloCol * halo, col, sphereAlpha);
  float outAlpha = clamp(sphereAlpha + halo * (1.0 - sphereAlpha), 0.0, 1.0);
  fragColor = vec4(outCol * outAlpha, outAlpha);
}
`;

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

    const SIZE = 300;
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
        t += dt;
        const cx = SIZE / 2, cy = SIZE / 2;
        const baseR = 104 * (1 - (st.checkCompact || 0) * 0.65) + Math.sin(t * 1.4) * 2.5 + st.audioLevel * 8;

        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, SIZE, SIZE);
        const grad = ctx.createRadialGradient(cx - baseR * 0.25, cy - baseR * 0.25, baseR * 0.1, cx, cy, baseR);
        grad.addColorStop(0, pal.fallbackHex[2]);
        grad.addColorStop(0.55, pal.fallbackHex[1]);
        grad.addColorStop(1, pal.fallbackHex[0]);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, baseR, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      };
      rafId = requestAnimationFrame(draw2D);
      return () => cancelAnimationFrame(rafId);
    };

    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: true,
      depth: false,
      stencil: false,
      powerPreference: "low-power",
      preserveDrawingBuffer: false,
    });

    if (!gl) {
      return startFallback2D();
    }

    const prog = createProgram(gl, CLOUD_VS, CLOUD_FS);
    if (!prog) {
      return startFallback2D();
    }

    const vao = gl.createVertexArray();
    const u = {
      time: gl.getUniformLocation(prog, "uTime"),
      rot: gl.getUniformLocation(prog, "uRot"),
      voice: gl.getUniformLocation(prog, "uVoice"),
      listen: gl.getUniformLocation(prog, "uListen"),
      think: gl.getUniformLocation(prog, "uThink"),
      speak: gl.getUniformLocation(prog, "uSpeak"),
      muted: gl.getUniformLocation(prog, "uMuted"),
      pulse: gl.getUniformLocation(prog, "uPulse"),
      compact: gl.getUniformLocation(prog, "uCompact"),
      swarm: gl.getUniformLocation(prog, "uSwarm"),
      swarmTime: gl.getUniformLocation(prog, "uSwarmTime"),
      flash: gl.getUniformLocation(prog, "uFlash"),
      pointer: gl.getUniformLocation(prog, "uPointer"),
      deep: gl.getUniformLocation(prog, "uDeep"),
      mid: gl.getUniformLocation(prog, "uMid"),
      accent: gl.getUniformLocation(prog, "uAccent"),
      bright: gl.getUniformLocation(prog, "uBright"),
    };

    const initPal = PALETTES[liveRef.current.themeIndex] || PALETTES[0];
    const curDeep: [number, number, number] = [...initPal.deep];
    const curMid: [number, number, number] = [...initPal.mid];
    const curAccent: [number, number, number] = [...initPal.accent];
    const curBright: [number, number, number] = [...initPal.bright];

    let curVoice = 0;
    let curListen = 0;
    let curThink = 0;
    let curSpeak = 0;
    let curMuted = 0;
    let curCompact = 0;
    let curSwarm = 0;
    let curFlash = 0;
    let curPtrX = 0;
    let curPtrY = 0;
    let pulseVal = 0;
    let lastPulseTrigger = liveRef.current.pulseTrigger;
    let simTime = 0;
    let rot = 0;
    let swarmTime = 0;
    let lastNow = performance.now();
    let frameParity = 0;
    let rafId = 0;

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const render = (now: number) => {
      rafId = requestAnimationFrame(render);
      const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;
      onFrameRef.current?.(dt);

      const st = liveRef.current;
      if (st.ghostMode) {
        frameParity = (frameParity + 1) & 1;
        if (frameParity === 1) return;
      }

      if (st.pulseTrigger !== lastPulseTrigger) {
        lastPulseTrigger = st.pulseTrigger;
        pulseVal = 1.0;
      }
      pulseVal = Math.max(0, pulseVal - dt * 1.4);

      const mode = st.micMuted ? "idle" : st.orbState;
      const stateSmooth = 1 - Math.exp(-dt * 3.2);
      const ptrSmooth = 1 - Math.exp(-dt * 3.5);
      const colorSmooth = 1 - Math.exp(-dt * 3.0);

      curListen += ((mode === "listening" ? 1 : 0) - curListen) * stateSmooth;
      curThink += ((mode === "thinking" ? 1 : 0) - curThink) * stateSmooth;
      curSpeak += ((mode === "speaking" ? 1 : 0) - curSpeak) * stateSmooth;
      curMuted += ((st.micMuted ? 1 : 0) - curMuted) * stateSmooth;

      // Smooth voice envelope with gentle speaking cadence floor
      const speakingFloor = curSpeak * (0.24 + 0.14 * Math.sin(simTime * 2.8));
      const rawVoice = st.micMuted
        ? 0
        : Math.max(speakingFloor, Math.min(1, Math.pow(Math.max(0, st.audioLevel), 0.7) * 1.15));
      const voiceRate = rawVoice > curVoice ? 6.0 : 2.4;
      curVoice += (rawVoice - curVoice) * (1 - Math.exp(-dt * voiceRate));

      curPtrX += ((st.hovering ? st.pointerX : 0) - curPtrX) * ptrSmooth;
      curPtrY += ((st.hovering ? st.pointerY : 0) - curPtrY) * ptrSmooth;

      // System check choreography smoothing
      const targetCompact = st.checkCompact || 0;
      const compactRate = targetCompact > curCompact ? 9.5 : 16.0;
      curCompact += (targetCompact - curCompact) * (1 - Math.exp(-dt * compactRate));

      const targetSwarm = st.checkSwarm || 0;
      const swarmRate = targetSwarm > curSwarm ? 7.5 : 28.0;
      curSwarm += (targetSwarm - curSwarm) * (1 - Math.exp(-dt * swarmRate));

      const targetFlash = st.checkFlash || 0;
      if (targetFlash > curFlash) curFlash = targetFlash;
      else curFlash = Math.max(0, curFlash - dt * 2.4);

      const pal = PALETTES[st.themeIndex] || PALETTES[0];
      const mutedMix = curMuted * 0.55;
      const targetDeep: [number, number, number] = [
        pal.deep[0] * (1 - mutedMix) + MUTED_DEEP[0] * mutedMix,
        pal.deep[1] * (1 - mutedMix) + MUTED_DEEP[1] * mutedMix,
        pal.deep[2] * (1 - mutedMix) + MUTED_DEEP[2] * mutedMix,
      ];
      const targetMid: [number, number, number] = [
        pal.mid[0] * (1 - mutedMix) + MUTED_MID[0] * mutedMix,
        pal.mid[1] * (1 - mutedMix) + MUTED_MID[1] * mutedMix,
        pal.mid[2] * (1 - mutedMix) + MUTED_MID[2] * mutedMix,
      ];

      lerp3(curDeep, targetDeep, colorSmooth);
      lerp3(curMid, targetMid, colorSmooth);
      lerp3(curAccent, pal.accent, colorSmooth);
      lerp3(curBright, pal.bright, colorSmooth);

      simTime += dt * (0.68 + curListen * 0.22 + curThink * 0.72 + curSpeak * 0.56 + curVoice * 0.40);
      rot += dt * (0.14 + curThink * 0.42 + curSpeak * 0.18 + curVoice * 0.10);
      if (curSwarm > 0.002) {
        swarmTime += dt * (1.2 + curSwarm * 1.4);
      }

      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(prog);
      gl.bindVertexArray(vao);
      gl.uniform1f(u.time, simTime);
      gl.uniform1f(u.rot, rot);
      gl.uniform1f(u.voice, curVoice);
      gl.uniform1f(u.listen, curListen);
      gl.uniform1f(u.think, curThink);
      gl.uniform1f(u.speak, curSpeak);
      gl.uniform1f(u.muted, curMuted);
      gl.uniform1f(u.pulse, pulseVal);
      gl.uniform1f(u.compact, curCompact);
      gl.uniform1f(u.swarm, curSwarm);
      gl.uniform1f(u.swarmTime, swarmTime);
      gl.uniform1f(u.flash, curFlash);
      gl.uniform2f(u.pointer, curPtrX, curPtrY);
      gl.uniform3fv(u.deep, curDeep);
      gl.uniform3fv(u.mid, curMid);
      gl.uniform3fv(u.accent, curAccent);
      gl.uniform3fv(u.bright, curBright);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    rafId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(rafId);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(prog);
    };
  }, [liveRef]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        display: "block",
        width: 300,
        height: 300,
        pointerEvents: "none",
      }}
    />
  );
}
