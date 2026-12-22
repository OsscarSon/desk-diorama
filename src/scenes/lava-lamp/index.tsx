import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from 'react';
import * as THREE from 'three';
import type { SceneHandle, SceneProps } from '../../types/scene';
import {
  captureRendererFrame,
  createDioramaRenderer,
  disposeThreeScene,
  resizeDioramaRenderer,
} from '../../utils/threeHelpers';
import { DioramaSound } from '../../utils/sound';

type PaletteId = 'amber' | 'sakura' | 'ocean' | 'sunset';

interface PaletteColors {
  waxCore: THREE.Color;
  waxMid: THREE.Color;
  waxRim: THREE.Color;
  liquidTop: THREE.Color;
  liquidBot: THREE.Color;
  bulbGlow: THREE.Color;
  metalTint: THREE.Color;
  metalRough: number;
  ambientHalo: THREE.Color;
}

const PALETTES: Record<PaletteId, PaletteColors> = {
  amber: {
    waxCore: new THREE.Color('#fff0a6'),
    waxMid: new THREE.Color('#ff7b1c'),
    waxRim: new THREE.Color('#b8250a'),
    liquidTop: new THREE.Color('#1a0c1b'),
    liquidBot: new THREE.Color('#4a1932'),
    bulbGlow: new THREE.Color('#ff9d3b'),
    metalTint: new THREE.Color('#d4ad6d'),
    metalRough: 0.24,
    ambientHalo: new THREE.Color('#ff6e1f'),
  },
  sakura: {
    waxCore: new THREE.Color('#ffe8f6'),
    waxMid: new THREE.Color('#ff4fa3'),
    waxRim: new THREE.Color('#9c196e'),
    liquidTop: new THREE.Color('#150f29'),
    liquidBot: new THREE.Color('#34195e'),
    bulbGlow: new THREE.Color('#ff8cd0'),
    metalTint: new THREE.Color('#d8c8cf'),
    metalRough: 0.2,
    ambientHalo: new THREE.Color('#e856a8'),
  },
  ocean: {
    waxCore: new THREE.Color('#ecff9e'),
    waxMid: new THREE.Color('#44e8b4'),
    waxRim: new THREE.Color('#0c7e8c'),
    liquidTop: new THREE.Color('#05161f'),
    liquidBot: new THREE.Color('#093b47'),
    bulbGlow: new THREE.Color('#66ffcf'),
    metalTint: new THREE.Color('#b8c3cb'),
    metalRough: 0.19,
    ambientHalo: new THREE.Color('#2bdba9'),
  },
  sunset: {
    waxCore: new THREE.Color('#ffe7be'),
    waxMid: new THREE.Color('#ff6352'),
    waxRim: new THREE.Color('#9e1b3b'),
    liquidTop: new THREE.Color('#17132c'),
    liquidBot: new THREE.Color('#451c47'),
    bulbGlow: new THREE.Color('#ff8a5c'),
    metalTint: new THREE.Color('#cfa072'),
    metalRough: 0.25,
    ambientHalo: new THREE.Color('#ff5e57'),
  },
};

function isPaletteId(v: unknown): v is PaletteId {
  return v === 'amber' || v === 'sakura' || v === 'ocean' || v === 'sunset';
}

interface WaxBlob {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  baseRadius: number;
  temp: number; // 0 = cool/sinking, 1 = hot/rising
  phase: number;
  stretch: number;
}

const MAX_BLOBS = 12;

function getGlassInnerRadius(y: number): number {
  const t = Math.max(0, Math.min(1, (y + 0.92) / 2.14));
  const belly = Math.sin(Math.pow(t, 0.72) * Math.PI) * 0.085;
  const base = 0.485 * (1 - t) + 0.295 * t;
  return base + belly - 0.036;
}

function createInitialBlobs(): WaxBlob[] {
  const seededSpecs: Array<[number, number, number, number, number]> = [
    [0.02, -0.58, 0.03, 0.25, 0.88],
    [-0.1, -0.18, 0.06, 0.21, 0.82],
    [0.12, 0.28, -0.05, 0.19, 0.65],
    [-0.06, 0.68, -0.04, 0.165, 0.34],
    [0.08, 0.94, 0.04, 0.135, 0.18],
    [-0.15, -0.44, -0.08, 0.16, 0.76],
    [0.14, -0.02, 0.09, 0.145, 0.56],
    [-0.02, 0.46, 0.08, 0.155, 0.42],
    [0.06, -0.74, -0.09, 0.18, 0.92],
    [-0.11, 0.12, -0.09, 0.13, 0.28],
    [0.09, 0.78, -0.03, 0.115, 0.22],
    [-0.04, -0.32, 0.11, 0.125, 0.62],
  ];

  return seededSpecs.map(([x, y, z, r, temp], i) => ({
    x,
    y,
    z,
    vx: 0,
    vy: (temp - 0.5) * 0.14,
    vz: 0,
    baseRadius: r,
    temp,
    phase: i * 1.37 + 0.4,
    stretch: 1.0,
  }));
}

const VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = /* glsl */ `
precision highp float;

varying vec2 vUv;

uniform vec2 uResolution;
uniform float uTime;
uniform float uHeat;
uniform int uBlobCount;
uniform vec2 uOrbit;
uniform vec3 uPointerWorld;
uniform float uPointerActive;
uniform float uStirEnergy;

uniform vec4 uBlobs[12];
uniform vec4 uBlobMeta[12];

uniform vec3 uWaxCore;
uniform vec3 uWaxMid;
uniform vec3 uWaxRim;
uniform vec3 uLiquidTop;
uniform vec3 uLiquidBot;
uniform vec3 uBulbGlow;
uniform vec3 uMetalTint;
uniform float uMetalRough;
uniform vec3 uAmbientHalo;

const float Y_TABLE = -1.70;
const float Y_BASE_TOP = -0.92;
const float Y_CAP_BOT = 1.22;
const float Y_CAP_TOP = 1.72;

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

mat2 rot2(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// Glass outer radius profile (classic mid-century Astro taper)
float glassOuterR(float y) {
  float t = clamp((y - Y_BASE_TOP) / (Y_CAP_BOT - Y_BASE_TOP), 0.0, 1.0);
  float belly = sin(pow(t, 0.72) * 3.14159265) * 0.085;
  return mix(0.485, 0.295, t) + belly;
}

// Brushed metal base profile (flared conical pedestal)
float baseOuterR(float y) {
  float t = clamp((y - Y_TABLE) / (Y_BASE_TOP - Y_TABLE), 0.0, 1.0);
  // Hourglass mid-century silhouette: wide foot -> slim waist -> flared collar
  float foot = smoothstep(0.0, 0.05, t);
  float r = mix(0.615, 0.492, t) - sin(t * 3.14159265) * 0.145;
  // Crisp collar lip near glass junction
  float lip = smoothstep(0.89, 0.96, t) * 0.022;
  // Machined subtle decorative groove rings
  float groove1 = exp(-pow((t - 0.87) * 52.0, 2.0)) * 0.008;
  float groove2 = exp(-pow((t - 0.06) * 44.0, 2.0)) * 0.006;
  return (r + lip - groove1 - groove2) * (0.955 + 0.045 * foot);
}

// Matching conical top cap profile
float capOuterR(float y) {
  float t = clamp((y - Y_CAP_BOT) / (Y_CAP_TOP - Y_CAP_BOT), 0.0, 1.0);
  float r = mix(0.302, 0.132, pow(t, 0.92));
  float rim = exp(-pow((t - 0.04) * 30.0, 2.0)) * 0.014;
  float dome = smoothstep(0.84, 1.0, t);
  r = mix(r + rim, 0.0, dome * dome * 0.92);
  return r;
}

float sdBase(vec3 p) {
  float dR = length(p.xz) - baseOuterR(p.y);
  float dY = max(Y_TABLE - p.y, p.y - Y_BASE_TOP);
  float d = max(dR, dY);
  return d * 0.72;
}

float sdCap(vec3 p) {
  float dR = length(p.xz) - capOuterR(p.y);
  float dY = max(Y_CAP_BOT - p.y, p.y - Y_CAP_TOP);
  // Round the top rim gently
  float topRound = smoothstep(Y_CAP_TOP - 0.06, Y_CAP_TOP, p.y);
  float d = length(max(vec2(dR, dY), 0.0)) + min(max(dR, dY), 0.0);
  return (d - topRound * 0.006) * 0.72;
}

float sdGlass(vec3 p) {
  float dR = length(p.xz) - glassOuterR(p.y);
  float dY = max(Y_BASE_TOP - p.y, p.y - Y_CAP_BOT);
  return max(dR, dY) * 0.78;
}

// Returns vec2(dist, matId): 1 = base, 2 = cap, 3 = glass
vec2 mapLamp(vec3 p) {
  float db = sdBase(p);
  float dc = sdCap(p);
  float dg = sdGlass(p);

  float d = db;
  float id = 1.0;
  if (dc < d) {
    d = dc;
    id = 2.0;
  }
  if (dg < d) {
    d = dg;
    id = 3.0;
  }
  return vec2(d, id);
}

vec3 calcLampNormal(vec3 p, float id) {
  vec2 e = vec2(0.002, -0.002);
  if (id < 1.5) {
    return normalize(
      e.xyy * sdBase(p + e.xyy) +
      e.yyx * sdBase(p + e.yyx) +
      e.yxy * sdBase(p + e.yxy) +
      e.xxx * sdBase(p + e.xxx)
    );
  } else if (id < 2.5) {
    return normalize(
      e.xyy * sdCap(p + e.xyy) +
      e.yyx * sdCap(p + e.yyx) +
      e.yxy * sdCap(p + e.yxy) +
      e.xxx * sdCap(p + e.xxx)
    );
  }
  return normalize(
    e.xyy * sdGlass(p + e.xyy) +
    e.yyx * sdGlass(p + e.yyx) +
    e.yxy * sdGlass(p + e.yxy) +
    e.xxx * sdGlass(p + e.xxx)
  );
}

// Wax metaballs SDF fused with warm bottom reservoir pool & subtle top droplet meniscus
float mapWax(vec3 p, out float outHeat) {
  // Subtle molten wax pool resting at the bottom of the glass vessel
  float poolWave = sin(p.x * 5.2 + uTime * 0.7) * cos(p.z * 4.8 - uTime * 0.55) * 0.032 * (0.5 + 0.5 * uHeat);
  float poolY = p.y - (Y_BASE_TOP + 0.14 + poolWave);
  float rInner = glassOuterR(p.y) - 0.04;
  float poolDist = max(poolY, length(p.xz) - rInner + 0.02);
  // Gently mound toward the heated center
  poolDist -= exp(-dot(p.xz, p.xz) * 14.0) * 0.065;

  // Tiny dome reservoir clinging softly at the very top cap underside
  float topDome = length((p - vec3(0.0, Y_CAP_BOT + 0.04, 0.0)) * vec3(1.0, 2.2, 1.0)) - 0.24;

  float d = poolDist;
  float heatSum = 0.92 * exp(-max(poolDist, 0.0) * 6.0);
  float weightSum = exp(-max(poolDist, 0.0) * 6.0) + 0.0001;

  d = smin(d, topDome, 0.14);
  float tw = exp(-max(topDome, 0.0) * 5.0);
  heatSum += 0.22 * tw;
  weightSum += tw;

  for (int i = 0; i < 12; i++) {
    if (i >= uBlobCount) break;
    vec4 b = uBlobs[i];
    vec4 m = uBlobMeta[i];
    vec3 q = p - b.xyz;
    float stretch = m.x;
    q.y /= stretch;
    // Slight organic pinch when moving swiftly
    float taper = 1.0 + clamp(q.y * 0.7, -0.18, 0.18) * (stretch - 1.0);
    q.xz *= taper;
    float bd = (length(q) - b.w) * min(1.0, stretch);
    d = smin(d, bd, 0.22);

    float w = exp(-max(bd + 0.08, 0.0) * 6.5);
    heatSum += m.y * w;
    weightSum += w;
  }

  // Keep wax strictly inside the glass vessel wall
  float wall = length(p.xz) - rInner;
  d = max(d, wall);
  outHeat = clamp(heatSum / weightSum, 0.0, 1.0);
  return d;
}

float mapWaxFast(vec3 p) {
  float poolWave = sin(p.x * 5.2 + uTime * 0.7) * cos(p.z * 4.8 - uTime * 0.55) * 0.032 * (0.5 + 0.5 * uHeat);
  float poolY = p.y - (Y_BASE_TOP + 0.14 + poolWave);
  float rInner = glassOuterR(p.y) - 0.04;
  float poolDist = max(poolY, length(p.xz) - rInner + 0.02);
  poolDist -= exp(-dot(p.xz, p.xz) * 14.0) * 0.065;
  float topDome = length((p - vec3(0.0, Y_CAP_BOT + 0.04, 0.0)) * vec3(1.0, 2.2, 1.0)) - 0.24;

  float d = smin(poolDist, topDome, 0.14);
  for (int i = 0; i < 12; i++) {
    if (i >= uBlobCount) break;
    vec4 b = uBlobs[i];
    vec4 m = uBlobMeta[i];
    vec3 q = p - b.xyz;
    float stretch = m.x;
    q.y /= stretch;
    float taper = 1.0 + clamp(q.y * 0.7, -0.18, 0.18) * (stretch - 1.0);
    q.xz *= taper;
    float bd = (length(q) - b.w) * min(1.0, stretch);
    d = smin(d, bd, 0.22);
  }
  return max(d, length(p.xz) - rInner);
}

vec3 calcWaxNormal(vec3 p) {
  vec2 e = vec2(0.004, -0.004);
  return normalize(
    e.xyy * mapWaxFast(p + e.xyy) +
    e.yyx * mapWaxFast(p + e.yyx) +
    e.yxy * mapWaxFast(p + e.yxy) +
    e.xxx * mapWaxFast(p + e.xxx)
  );
}

// Fast analytical bounding cylinder intersection for early-out
bool intersectCylinder(vec3 ro, vec3 rd, float radius, float yMin, float yMax, out float t0, out float t1) {
  float a = dot(rd.xz, rd.xz);
  float b = 2.0 * dot(ro.xz, rd.xz);
  float c = dot(ro.xz, ro.xz) - radius * radius;
  float disc = b * b - 4.0 * a * c;
  if (a < 1e-6) {
    if (c > 0.0) return false;
    t0 = 0.0;
    t1 = 20.0;
  } else {
    if (disc < 0.0) return false;
    float sq = sqrt(disc);
    t0 = (-b - sq) / (2.0 * a);
    t1 = (-b + sq) / (2.0 * a);
  }

  float ty0 = (yMin - ro.y) / (rd.y + (abs(rd.y) < 1e-6 ? 1e-6 : 0.0));
  float ty1 = (yMax - ro.y) / (rd.y + (abs(rd.y) < 1e-6 ? 1e-6 : 0.0));
  if (ty0 > ty1) {
    float tmp = ty0;
    ty0 = ty1;
    ty1 = tmp;
  }
  t0 = max(max(t0, ty0), 0.0);
  t1 = min(t1, ty1);
  return t1 > t0;
}

vec3 shadeMetal(vec3 p, vec3 n, vec3 v, float id) {
  // Subtle horizontal brushed lathe grain
  float angle = atan(p.z, p.x);
  float fineBands = sin(p.y * 260.0 + sin(angle * 3.0) * 0.4) * 0.5 + 0.5;
  float microGrain = hash21(vec2(floor(p.y * 420.0), floor(angle * 22.0)));
  float brushed = mix(fineBands, microGrain, 0.35);

  float rough = clamp(uMetalRough + (brushed - 0.5) * 0.08, 0.12, 0.55);
  vec3 baseColor = uMetalTint * (0.9 + 0.14 * brushed);

  // Studio softbox lighting
  vec3 lKey = normalize(vec3(-0.75, 0.55, 0.85));
  vec3 lRim = normalize(vec3(0.85, 0.35, -0.35));
  vec3 lTop = normalize(vec3(0.0, 1.0, 0.25));

  vec3 r = reflect(-v, n);
  float fresnel = 0.04 + 0.96 * pow(1.0 - max(dot(n, v), 0.0), 4.0);

  // Anisotropic-like horizontal ribbon reflections from studio softboxes
  float stripKey = smoothstep(0.55, 0.96, dot(r, lKey)) * (1.25 - rough);
  float stripWarm = pow(max(dot(normalize(vec3(r.x, r.y * 0.45, r.z)), normalize(vec3(-0.72, 0.12, 0.68))), 0.0), mix(18.0, 5.0, rough));
  float stripCool = pow(max(dot(normalize(vec3(r.x, r.y * 0.4, r.z)), normalize(vec3(0.82, 0.18, 0.48))), 0.0), mix(24.0, 6.0, rough));
  float stripBack = pow(max(dot(r, lRim), 0.0), 10.0) * 0.55;
  float topBounce = max(dot(r, lTop), 0.0) * 0.35;

  // Dark room floor/horizon studio reflection band
  float horizonBand = exp(-pow(r.y * 3.8, 2.0)) * 0.32;
  vec3 envCol = vec3(0.07, 0.06, 0.08) +
    vec3(1.0, 0.93, 0.84) * (stripKey * 0.95 + stripWarm * 0.92) +
    vec3(0.72, 0.82, 1.0) * (stripCool * 0.78 + stripBack * 0.65) +
    vec3(0.95, 0.92, 0.90) * topBounce * 0.5 +
    uAmbientHalo * horizonBand * 0.45;

  // Ambient occlusion near seams (tabletop foot & glass collar)
  float ao = 1.0;
  if (id < 1.5) {
    ao *= smoothstep(Y_TABLE, Y_TABLE + 0.08, p.y) * 0.55 + 0.45;
    float collarSeam = exp(-pow((p.y - Y_BASE_TOP) * 32.0, 2.0));
    ao *= 1.0 - collarSeam * 0.35;
  } else {
    float capSeam = exp(-pow((p.y - Y_CAP_BOT) * 32.0, 2.0));
    ao *= 1.0 - capSeam * 0.32;
  }

  vec3 col = baseColor * (0.14 + 0.86 * envCol) * ao;
  col += mix(baseColor, vec3(1.0), 0.4) * fresnel * envCol * 0.38 * ao;

  // Warm bulb bounce glowing onto inside rim of base collar and softly down the waist
  float power = 0.65 + 0.55 * uHeat;
  if (id < 1.5) {
    float collarGlow = exp(-pow((Y_BASE_TOP - p.y) * 5.2, 2.0)) * (0.35 + 0.65 * max(n.y, 0.0));
    float baseBounce = exp(-max(p.y - Y_TABLE, 0.0) * 3.8) * max(-n.y * 0.6 + 0.4, 0.0);
    col += uBulbGlow * (collarGlow * 0.48 + baseBounce * 0.14) * power;
    // Tiny subtle pin-hole vent rim glow around base lip
    float ventBand = exp(-pow((p.y - (Y_BASE_TOP - 0.09)) * 75.0, 2.0));
    float ventDots = smoothstep(0.65, 0.92, sin(angle * 28.0));
    col += uBulbGlow * ventBand * ventDots * 0.22 * power;
  } else {
    // Soft upward bounce from wax onto underside lip of top cap
    float capBounce = exp(-max(p.y - Y_CAP_BOT, 0.0) * 4.5) * (0.3 + 0.7 * max(-n.y, 0.0));
    col += uAmbientHalo * capBounce * 0.28 * power;
  }

  return col;
}

vec3 shadeBackdrop(vec2 pScreen, float yNorm) {
  // Serene moody dark tabletop backdrop (#121014 core)
  vec3 topCol = vec3(0.042, 0.036, 0.052);
  vec3 midCol = vec3(0.072, 0.062, 0.078);
  vec3 botCol = vec3(0.038, 0.032, 0.044);
  vec3 bg = mix(botCol, midCol, smoothstep(0.0, 0.45, yNorm));
  bg = mix(bg, topCol, smoothstep(0.45, 1.0, yNorm));

  // Soft studio cyclorama halo behind the lamp vessel
  float lampDist = length((pScreen - vec2(0.0, 0.06)) * vec2(1.55, 0.92));
  float power = 0.55 + 0.55 * uHeat;
  bg += uAmbientHalo * exp(-lampDist * lampDist * 2.6) * 0.16 * power;
  bg += vec3(0.16, 0.14, 0.20) * exp(-lampDist * lampDist * 1.15) * 0.14;

  // Gentle vignette
  float vig = smoothstep(2.05, 0.45, length(pScreen));
  bg *= 0.65 + 0.35 * vig;
  return bg;
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * uResolution.xy);
  // Fit entire lamp cleanly inside both 1280x720 and mobile 390x844
  float fitHeight = uResolution.y * 0.541;
  float fitWidth = uResolution.x * 1.16;
  float scale = min(fitHeight, fitWidth);
  vec2 pScreen = uv / scale;

  // Camera rig with gentle drag-orbit yaw & limited pitch
  float yaw = uOrbit.x;
  float pitch = uOrbit.y;
  float camDist = 6.2;
  vec3 target = vec3(0.0, 0.02, 0.0);
  vec3 ro = target + vec3(
    sin(yaw) * cos(pitch) * camDist,
    sin(pitch) * camDist + 0.35,
    cos(yaw) * cos(pitch) * camDist
  );

  vec3 fw = normalize(target - ro);
  vec3 rt = normalize(cross(fw, vec3(0.0, 1.0, 0.0)));
  vec3 up = cross(rt, fw);
  float fovScale = 2.48;
  vec3 rd = normalize(fw * fovScale + rt * pScreen.x + up * pScreen.y);

  // Subtle filmic grain prevents dark gradient banding
  float dither = (hash21(gl_FragCoord.xy) - 0.5) / 255.0;

  vec3 col = shadeBackdrop(pScreen, vUv.y);

  // Analytical tabletop plane intersection (y = Y_TABLE)
  float tTable = 1000.0;
  if (rd.y < -0.001) {
    float tt = (Y_TABLE - ro.y) / rd.y;
    if (tt > 0.0) {
      tTable = tt;
      vec3 tp = ro + rd * tt;
      float distR = length(tp.xz);
      // Soft matte dark tabletop surface fading into cyclorama seamlessly
      float tableMask = smoothstep(5.8, 1.4, distR);
      float tableGrain = hash21(tp.xz * 24.0) * 0.015;
      vec3 tableCol = vec3(0.052, 0.044, 0.056) + tableGrain;

      // Soft contact shadow directly under pedestal foot
      float footShadow = smoothstep(0.56, 0.88, distR);
      tableCol *= 0.25 + 0.75 * footShadow;

      // Warm ambient pool cast by the glowing lamp onto the dark tabletop
      float power = 0.5 + 0.55 * uHeat;
      float poolGlow = exp(-distR * distR * 0.85) * smoothstep(0.52, 0.85, distR);
      float nearRing = exp(-pow((distR - 0.76) * 3.8, 2.0));
      tableCol += uAmbientHalo * (poolGlow * 0.14 + nearRing * 0.06) * power;

      // Subtle glossy tabletop reflection of the brass base rim
      vec3 refCol = uMetalTint * exp(-pow((distR - 0.66) * 8.5, 2.0)) * 0.12;
      tableCol += refCol * smoothstep(0.58, 0.64, distR);

      col = mix(col, tableCol, tableMask);
    }
  }

  // Tight bounding cylinder around the lamp silhouette
  float tEnter, tExit;
  if (intersectCylinder(ro, rd, 0.72, Y_TABLE - 0.02, Y_CAP_TOP + 0.06, tEnter, tExit)) {
    float t = tEnter;
    bool hit = false;
    float matId = 0.0;

    for (int i = 0; i < 46; i++) {
      vec3 p = ro + rd * t;
      vec2 res = mapLamp(p);
      if (res.x < 0.002) {
        hit = true;
        matId = res.y;
        break;
      }
      t += res.x;
      if (t > tExit) break;
    }

    if (hit && t < tTable) {
      vec3 hitP = ro + rd * t;
      vec3 hitN = calcLampNormal(hitP, matId);
      vec3 viewDir = -rd;

      if (matId < 2.5) {
        // Brushed brass/chrome conical base or matching top cap
        col = shadeMetal(hitP, hitN, viewDir, matId);
      } else {
        // Glass vessel: march internal molten wax metaballs!
        float yNormGlass = clamp((hitP.y - Y_BASE_TOP) / (Y_CAP_BOT - Y_BASE_TOP), 0.0, 1.0);
        float radialGlass = 1.0 - max(dot(hitN, viewDir), 0.0);
        float fresnelGlass = 0.04 + 0.96 * pow(radialGlass, 3.6);

        // Background color tinted by liquid column depth (Beer-Lambert feel)
        float heatPower = 0.45 + 0.72 * uHeat;
        vec3 liqBase = mix(uLiquidBot, uLiquidTop, pow(yNormGlass, 0.78));
        // Subtle radial glow from glowing bulb inside base
        float bulbAtten = exp(-yNormGlass * 2.6);
        vec3 liqCol = liqBase * (0.85 + 0.45 * heatPower) + uBulbGlow * bulbAtten * 0.24 * heatPower;

        // Slight inner refraction bending ray into the liquid column
        vec3 rdIn = normalize(mix(rd, refract(rd, hitN, 1.0 / 1.18), 0.55));
        float wt = 0.032;
        float waxHit = 0.0;
        float waxHeat = 0.5;
        vec3 wp = hitP;
        float travel = 0.0;
        float minWaxDist = 10.0;

        for (int s = 0; s < 40; s++) {
          wp = hitP + rdIn * wt;
          // Stop if ray exits the tapered glass vessel bounds
          if (wp.y < Y_BASE_TOP + 0.01 || wp.y > Y_CAP_BOT - 0.01 || length(wp.xz) > glassOuterR(wp.y) - 0.01) {
            break;
          }
          float wd = mapWax(wp, waxHeat);
          minWaxDist = min(minWaxDist, wd);
          if (wd < 0.004) {
            waxHit = 1.0;
            break;
          }
          float stepLen = max(wd * 0.85, 0.012);
          wt += stepLen;
          travel = wt;
          if (wt > 1.35) break;
        }

        // Soft subsurface scattering glow halo in the liquid around wax silhouettes
        float sssHalo = exp(-minWaxDist * 8.5) * 0.28 * (0.65 + 0.55 * heatPower);
        liqCol += uWaxMid * sssHalo;

        // Subtle interactive pointer thermal shimmer inside the vessel
        if (uPointerActive > 0.01) {
          float pDist = length(hitP - uPointerWorld);
          liqCol += uBulbGlow * exp(-pDist * pDist * 4.5) * 0.16 * uPointerActive;
        }

        // Subtle swirling spark sheen when user stirs the lamp
        if (uStirEnergy > 0.01) {
          float swirl = sin(hitP.y * 12.0 + atan(hitP.z, hitP.x) * 3.0 - uTime * 8.0) * 0.5 + 0.5;
          liqCol += uWaxCore * swirl * uStirEnergy * 0.08 * (1.0 - radialGlass);
        }

        vec3 interiorCol = liqCol;

        if (waxHit > 0.5) {
          vec3 wn = calcWaxNormal(wp);
          float wY = clamp((wp.y - Y_BASE_TOP) / (Y_CAP_BOT - Y_BASE_TOP), 0.0, 1.0);
          float wRim = pow(1.0 - max(dot(wn, -rdIn), 0.0), 1.85);
          // Subsurface lighting from incandescent bottom bulb
          float bottomLight = clamp(0.45 - wn.y * 0.65, 0.0, 1.0);
          float innerHeat = clamp(waxHeat * 0.72 + (1.0 - wY) * 0.48 + bottomLight * 0.28, 0.0, 1.0);
          // Center depth glow (core glows hotter near lamp axis & bottom)
          float coreGlow = (1.0 - wRim) * (0.35 + 0.65 * innerHeat) * (0.72 + 0.42 * uHeat);

          vec3 waxCol = mix(uWaxRim, uWaxMid, smoothstep(0.05, 0.62, innerHeat));
          waxCol = mix(waxCol, uWaxCore, smoothstep(0.42, 0.96, coreGlow));
          // Velvety dark rim near glass silhouette
          waxCol = mix(waxCol, uWaxRim * 0.68, wRim * 0.62);

          // Tiny crisp wet glossy specular from bottom coil inside the wax
          float wetSpec = pow(max(dot(reflect(rdIn, wn), normalize(vec3(-0.4, 0.65, 0.6))), 0.0), 22.0);
          waxCol += uWaxCore * wetSpec * 0.22;

          // Attenuate slightly through liquid thickness
          float absorb = exp(-travel * 0.62);
          interiorCol = mix(liqCol, waxCol, 0.92 * absorb + 0.08);
        }

        // Subtle thick glass sidewall edge tint & crisp Fresnel softbox ribbons
        vec3 glassEdgeCol = mix(uAmbientHalo, vec3(0.95, 0.96, 1.0), 0.55);
        vec3 rGlass = reflect(rd, hitN);

        // Tall studio softbox left highlight strip
        float leftStrip = smoothstep(0.84, 0.985, dot(normalize(vec3(rGlass.x, rGlass.y * 0.14, rGlass.z)), normalize(vec3(-0.68, 0.05, 0.73))));
        // Crisp cool right thin rim strip
        float rightStrip = smoothstep(0.91, 0.992, dot(normalize(vec3(rGlass.x, rGlass.y * 0.12, rGlass.z)), normalize(vec3(0.76, 0.04, 0.65))));
        // Delicate curved window glint near upper-left shoulder
        float shoulderGlint = exp(-pow((hitP.y - 0.58) * 3.4, 2.0)) * leftStrip;

        vec3 glassSpec =
          vec3(1.0, 0.95, 0.88) * (leftStrip * 0.36 + shoulderGlint * 0.28) +
          vec3(0.75, 0.86, 1.0) * rightStrip * 0.28;

        col = mix(interiorCol, glassEdgeCol * 0.85, fresnelGlass * 0.36);
        col += glassSpec * (0.45 + 0.55 * fresnelGlass);

        // Subtle inner rim vignette where glass meets top cap & base collar
        float seamTop = exp(-pow((Y_CAP_BOT - hitP.y) * 26.0, 2.0));
        float seamBot = exp(-pow((hitP.y - Y_BASE_TOP) * 28.0, 2.0));
        col *= 1.0 - seamTop * 0.38;
        col += uBulbGlow * seamBot * 0.35 * heatPower;
      }
    }
  }

  col += dither;
  // Subtle ACES-ish tone lift & gamma handled by WebGLRenderer outputColorSpace
  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

const LavaLampScene = forwardRef<SceneHandle, SceneProps>(function LavaLampScene(
  { values, paused, muted, onCanvasThemeChange },
  ref
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pausedRef = useRef(paused);
  const mutedRef = useRef(muted);
  const valuesRef = useRef(values);
  const soundRef = useRef<DioramaSound | null>(null);

  const engineRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.OrthographicCamera;
    uniforms: Record<string, THREE.IUniform>;
    blobs: WaxBlob[];
    orbit: { yaw: number; pitch: number; targetYaw: number; targetPitch: number };
    pointer: { world: THREE.Vector3; active: number; targetActive: number; x: number; y: number };
    stirEnergy: number;
    simTime: number;
    rafId: number | null;
    startLoop: () => void;
    stopLoop: () => void;
    resetState: () => void;
    triggerStir: () => void;
  } | null>(null);

  useEffect(() => {
    onCanvasThemeChange?.('dark');
  }, [onCanvasThemeChange]);

  useEffect(() => {
    valuesRef.current = values;
  }, [values]);

  useEffect(() => {
    pausedRef.current = paused;
    const engine = engineRef.current;
    if (!engine) return;
    if (paused) {
      engine.stopLoop();
    } else {
      engine.startLoop();
    }
  }, [paused]);

  useEffect(() => {
    mutedRef.current = muted;
    soundRef.current?.setMuted(muted);
  }, [muted]);

  useImperativeHandle(
    ref,
    () => ({
      reset() {
        engineRef.current?.resetState();
      },
      setPaused(nextPaused: boolean) {
        pausedRef.current = nextPaused;
        const engine = engineRef.current;
        if (!engine) return;
        if (nextPaused) {
          engine.stopLoop();
        } else {
          engine.startLoop();
        }
      },
      setMuted(nextMuted: boolean) {
        mutedRef.current = nextMuted;
        soundRef.current?.setMuted(nextMuted);
      },
      captureFrame() {
        const engine = engineRef.current;
        if (!engine) return null;
        return captureRendererFrame(engine.renderer, engine.scene, engine.camera);
      },
      triggerAction(key: string) {
        if (key === 'stirWax') {
          engineRef.current?.triggerStir();
        }
      },
    }),
    []
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const canvas = document.createElement('canvas');
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.touchAction = 'none';
    container.appendChild(canvas);

    const sound = new DioramaSound();
    sound.setMuted(mutedRef.current);
    soundRef.current = sound;

    const renderer = createDioramaRenderer(canvas, {
      alpha: false,
      shadows: false,
      exposure: 1.08,
    });

    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const blobs = createInitialBlobs();
    const blobVecs = Array.from({ length: MAX_BLOBS }, () => new THREE.Vector4());
    const blobMetas = Array.from({ length: MAX_BLOBS }, () => new THREE.Vector4());

    const initialPaletteId: PaletteId = isPaletteId(valuesRef.current.palette)
      ? valuesRef.current.palette
      : 'amber';
    const initPal = PALETTES[initialPaletteId];

    const currentPal = {
      waxCore: initPal.waxCore.clone(),
      waxMid: initPal.waxMid.clone(),
      waxRim: initPal.waxRim.clone(),
      liquidTop: initPal.liquidTop.clone(),
      liquidBot: initPal.liquidBot.clone(),
      bulbGlow: initPal.bulbGlow.clone(),
      metalTint: initPal.metalTint.clone(),
      metalRough: initPal.metalRough,
      ambientHalo: initPal.ambientHalo.clone(),
    };

    const uniforms: Record<string, THREE.IUniform> = {
      uResolution: { value: new THREE.Vector2(1280, 720) },
      uTime: { value: 0 },
      uHeat: { value: Number(valuesRef.current.heat ?? 1.0) },
      uBlobCount: { value: Math.round(Number(valuesRef.current.blobCount ?? 10)) },
      uOrbit: { value: new THREE.Vector2(0, 0.04) },
      uPointerWorld: { value: new THREE.Vector3(0, 0, 0) },
      uPointerActive: { value: 0 },
      uStirEnergy: { value: 0 },
      uBlobs: { value: blobVecs },
      uBlobMeta: { value: blobMetas },
      uWaxCore: { value: currentPal.waxCore },
      uWaxMid: { value: currentPal.waxMid },
      uWaxRim: { value: currentPal.waxRim },
      uLiquidTop: { value: currentPal.liquidTop },
      uLiquidBot: { value: currentPal.liquidBot },
      uBulbGlow: { value: currentPal.bulbGlow },
      uMetalTint: { value: currentPal.metalTint },
      uMetalRough: { value: currentPal.metalRough },
      uAmbientHalo: { value: currentPal.ambientHalo },
    };

    const quadGeo = new THREE.PlaneGeometry(2, 2);
    const quadMat = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      uniforms,
      depthWrite: false,
      depthTest: false,
    });
    const quadMesh = new THREE.Mesh(quadGeo, quadMat);
    scene.add(quadMesh);

    const orbit = { yaw: 0.25, pitch: 0.04, targetYaw: 0.25, targetPitch: 0.04 };
    const pointer = {
      world: new THREE.Vector3(0, 0, 0),
      active: 0,
      targetActive: 0,
      x: 0,
      y: 0,
    };

    let stirEnergy = 0;
    let simTime = 0;
    let lastNow = performance.now();
    let rafId: number | null = null;
    let dragging = false;
    let lastDragX = 0;
    let lastDragY = 0;

    const updateSize = () => {
      const rect = container.getBoundingClientRect();
      const w = Math.max(1, rect.width);
      const h = Math.max(1, rect.height);
      resizeDioramaRenderer(renderer, camera, w, h, 2);
      const dpr = renderer.getPixelRatio();
      (uniforms.uResolution.value as THREE.Vector2).set(w * dpr, h * dpr);
      if (pausedRef.current) {
        renderer.render(scene, camera);
      }
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(container);

    const screenToLampWorld = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      const nx = (clientX - rect.left - rect.width * 0.5);
      const ny = -(clientY - rect.top - rect.height * 0.5);
      const fitHeight = rect.height * 0.541;
      const fitWidth = rect.width * 1.16;
      const scale = Math.min(fitHeight, fitWidth);
      const px = (nx / scale) * (6.2 / 2.48);
      const py = (ny / scale) * (6.2 / 2.48) + 0.02;
      const inside = Math.abs(px) < 0.72 && py > -0.95 && py < 1.25;
      return { px, py, inside };
    };

    const onPointerDown = (e: PointerEvent) => {
      dragging = true;
      lastDragX = e.clientX;
      lastDragY = e.clientY;
      canvas.setPointerCapture(e.pointerId);

      const { px, py, inside } = screenToLampWorld(e.clientX, e.clientY);
      if (inside) {
        pointer.targetActive = 1;
        const cosY = Math.cos(orbit.yaw);
        const sinY = Math.sin(orbit.yaw);
        pointer.world.set(px * cosY, py, -px * sinY);
        if (!mutedRef.current) {
          sound.playWaterPlop();
        }
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const { px, py, inside } = screenToLampWorld(e.clientX, e.clientY);
      pointer.x = px;
      pointer.y = py;
      const cosY = Math.cos(orbit.yaw);
      const sinY = Math.sin(orbit.yaw);
      pointer.world.set(px * cosY, py, -px * sinY);
      pointer.targetActive = inside ? 1 : 0;

      if (dragging) {
        const dx = e.clientX - lastDragX;
        const dy = e.clientY - lastDragY;
        lastDragX = e.clientX;
        lastDragY = e.clientY;
        orbit.targetYaw += dx * 0.008;
        orbit.targetPitch = Math.max(-0.22, Math.min(0.26, orbit.targetPitch + dy * 0.005));

        if (inside) {
          // Gentle drag nudge transfers lateral velocity to nearby wax blobs
          for (let i = 0; i < blobs.length; i++) {
            const b = blobs[i];
            const dist = Math.hypot(b.x - pointer.world.x, b.y - pointer.world.y);
            if (dist < 0.72) {
              const push = (1 - dist / 0.72) * 0.012;
              b.vx += dx * push * cosY;
              b.vz -= dx * push * sinY;
              b.vy -= dy * push * 0.85;
              b.temp = Math.min(1, b.temp + 0.04 * (1 - dist / 0.72));
            }
          }
        }
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      dragging = false;
      if (canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
    };

    const onPointerLeave = () => {
      dragging = false;
      pointer.targetActive = 0;
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointerleave', onPointerLeave);

    const stepSimulation = (dt: number) => {
      const heat = Math.max(0.3, Math.min(2.0, Number(valuesRef.current.heat ?? 1.0)));
      const blobCount = Math.max(6, Math.min(12, Math.round(Number(valuesRef.current.blobCount ?? 10))));
      const palId: PaletteId = isPaletteId(valuesRef.current.palette)
        ? valuesRef.current.palette
        : 'amber';
      const targetPal = PALETTES[palId];

      // Smooth palette color transitions
      const lerpAlpha = 1 - Math.exp(-dt * 4.2);
      currentPal.waxCore.lerp(targetPal.waxCore, lerpAlpha);
      currentPal.waxMid.lerp(targetPal.waxMid, lerpAlpha);
      currentPal.waxRim.lerp(targetPal.waxRim, lerpAlpha);
      currentPal.liquidTop.lerp(targetPal.liquidTop, lerpAlpha);
      currentPal.liquidBot.lerp(targetPal.liquidBot, lerpAlpha);
      currentPal.bulbGlow.lerp(targetPal.bulbGlow, lerpAlpha);
      currentPal.metalTint.lerp(targetPal.metalTint, lerpAlpha);
      currentPal.ambientHalo.lerp(targetPal.ambientHalo, lerpAlpha);
      currentPal.metalRough += (targetPal.metalRough - currentPal.metalRough) * lerpAlpha;

      uniforms.uHeat.value = heat;
      uniforms.uBlobCount.value = blobCount;
      uniforms.uMetalRough.value = currentPal.metalRough;

      // Smooth orbit & pointer attenuation
      orbit.yaw += (orbit.targetYaw - orbit.yaw) * (1 - Math.exp(-dt * 7));
      orbit.pitch += (orbit.targetPitch - orbit.pitch) * (1 - Math.exp(-dt * 7));
      (uniforms.uOrbit.value as THREE.Vector2).set(orbit.yaw, orbit.pitch);

      pointer.active += (pointer.targetActive - pointer.active) * (1 - Math.exp(-dt * 8));
      uniforms.uPointerActive.value = pointer.active;
      (uniforms.uPointerWorld.value as THREE.Vector3).copy(pointer.world);

      stirEnergy *= Math.exp(-dt * 1.15);
      uniforms.uStirEnergy.value = stirEnergy;

      // Update thermal buoyancy wax blobs inside tapered glass bounds
      const yMin = -0.82;
      const yMax = 1.04;
      simTime += dt * (0.65 + heat * 0.42);
      uniforms.uTime.value = simTime;

      for (let i = 0; i < MAX_BLOBS; i++) {
        const b = blobs[i];
        if (i >= blobCount) {
          blobVecs[i].set(0, -3, 0, 0);
          blobMetas[i].set(1, 0, 0, 0);
          continue;
        }

        // Bottom heats wax quickly; top cools wax slowly
        const heightNorm = Math.max(0, Math.min(1, (b.y - yMin) / (yMax - yMin)));
        if (heightNorm < 0.24) {
          b.temp += (0.28 + heat * 0.24) * dt;
        } else if (heightNorm > 0.72) {
          b.temp -= (0.22 + (1.0 / (0.6 + heat)) * 0.14) * dt;
        } else {
          // Gentle convective drift toward natural polarity
          b.temp += Math.sin(simTime * 0.45 + b.phase) * 0.045 * dt;
        }
        b.temp = Math.max(0, Math.min(1, b.temp));

        // Buoyancy force
        const buoyancy = (b.temp - 0.47) * (0.52 + heat * 0.45);
        b.vy += buoyancy * dt;

        // Subtle helical thermal swirl
        const swirlR = 0.08 + stirEnergy * 0.55;
        b.vx += (-b.z * swirlR + Math.sin(simTime * 0.7 + b.phase + b.y * 2.1) * 0.09) * dt;
        b.vz += (b.x * swirlR + Math.cos(simTime * 0.62 + b.phase * 1.3 + b.y * 1.9) * 0.09) * dt;

        // Gentle pointer attraction/warming when cursor hovers across the lamp
        if (pointer.active > 0.02) {
          const dx = pointer.world.x - b.x;
          const dy = pointer.world.y - b.y;
          const dz = pointer.world.z - b.z;
          const distSq = dx * dx + dy * dy + dz * dz;
          if (distSq < 0.65) {
            const influence = (1 - distSq / 0.65) * pointer.active;
            b.vx += dx * influence * 0.35 * dt;
            b.vy += (dy * 0.28 + 0.18) * influence * dt;
            b.vz += dz * influence * 0.35 * dt;
            b.temp = Math.min(1, b.temp + influence * 0.18 * dt);
          }
        }

        // Viscous fluid damping
        const damp = Math.exp(-dt * 2.15);
        b.vx *= damp;
        b.vy *= damp;
        b.vz *= damp;

        // Soft blob-to-blob separation prevents collapsing into a single ball
        for (let j = i + 1; j < blobCount; j++) {
          const other = blobs[j];
          const dx = b.x - other.x;
          const dy = b.y - other.y;
          const dz = b.z - other.z;
          const d = Math.hypot(dx, dy, dz) + 1e-4;
          const minDist = (b.baseRadius + other.baseRadius) * 0.78;
          if (d < minDist) {
            const push = (minDist - d) * 0.45 * dt;
            const nx = dx / d;
            const ny = dy / d;
            const nz = dz / d;
            b.vx += nx * push;
            b.vy += ny * push * 0.6;
            b.vz += nz * push;
            other.vx -= nx * push;
            other.vy -= ny * push * 0.6;
            other.vz -= nz * push;
          }
        }

        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.z += b.vz * dt;

        // Keep gently inside tapered glass inner wall
        const innerR = getGlassInnerRadius(b.y);
        const maxR = Math.max(0.05, innerR - b.baseRadius * 0.42);
        const r = Math.hypot(b.x, b.z);
        if (r > maxR) {
          const inv = maxR / r;
          b.x *= inv;
          b.z *= inv;
          const nx = b.x / maxR;
          const nz = b.z / maxR;
          const radialVel = b.vx * nx + b.vz * nz;
          if (radialVel > 0) {
            b.vx -= nx * radialVel * 1.3;
            b.vz -= nz * radialVel * 1.3;
          }
        }

        if (b.y < yMin + b.baseRadius * 0.35) {
          b.y = yMin + b.baseRadius * 0.35;
          b.vy = Math.abs(b.vy) * 0.25 + 0.04;
        } else if (b.y > yMax - b.baseRadius * 0.35) {
          b.y = yMax - b.baseRadius * 0.35;
          b.vy = -Math.abs(b.vy) * 0.25 - 0.03;
        }

        // Organic vertical elongation proportional to buoyant speed
        const speedY = Math.abs(b.vy);
        const targetStretch = 1.0 + Math.min(0.45, speedY * 1.15) + Math.sin(simTime * 1.1 + b.phase) * 0.06;
        b.stretch += (targetStretch - b.stretch) * (1 - Math.exp(-dt * 4.5));

        const breathe = 1.0 + Math.sin(simTime * 0.8 + b.phase * 1.7) * 0.045;
        blobVecs[i].set(b.x, b.y, b.z, b.baseRadius * breathe);
        blobMetas[i].set(b.stretch, b.temp, b.phase, 0);
      }
    };

    const tick = (now: number) => {
      if (pausedRef.current) {
        rafId = null;
        return;
      }
      const rawDt = (now - lastNow) * 0.001;
      lastNow = now;
      const dt = Math.min(0.033, Math.max(0.001, rawDt));

      stepSimulation(dt);
      renderer.render(scene, camera);
      rafId = requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (rafId !== null || pausedRef.current) return;
      lastNow = performance.now();
      rafId = requestAnimationFrame(tick);
    };

    const stopLoop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const resetState = () => {
      const fresh = createInitialBlobs();
      for (let i = 0; i < MAX_BLOBS; i++) {
        blobs[i] = fresh[i];
      }
      orbit.yaw = 0.25;
      orbit.pitch = 0.04;
      orbit.targetYaw = 0.25;
      orbit.targetPitch = 0.04;
      stirEnergy = 0;
      simTime = 0;
      stepSimulation(0.016);
      renderer.render(scene, camera);
    };

    const triggerStir = () => {
      stirEnergy = Math.min(1.6, stirEnergy + 1.1);
      for (let i = 0; i < blobs.length; i++) {
        const b = blobs[i];
        const angle = Math.atan2(b.z, b.x) + Math.PI * 0.5;
        b.vx += Math.cos(angle) * 0.42;
        b.vz += Math.sin(angle) * 0.42;
        b.vy += (0.28 - (b.y > 0.4 ? 0.35 : 0)) * (0.65 + (i % 3) * 0.2);
        b.temp = Math.min(1, b.temp + 0.18);
      }
      if (!mutedRef.current) {
        sound.playGlassChime();
      }
    };

    engineRef.current = {
      renderer,
      scene,
      camera,
      uniforms,
      blobs,
      orbit,
      pointer,
      stirEnergy,
      simTime,
      rafId,
      startLoop,
      stopLoop,
      resetState,
      triggerStir,
    };

    // Prime first frame immediately so thumbnails/captures are populated even if paused
    stepSimulation(0.016);
    renderer.render(scene, camera);
    if (!pausedRef.current) {
      startLoop();
    }

    return () => {
      stopLoop();
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      sound.dispose();
      soundRef.current = null;
      disposeThreeScene(scene, renderer);
      if (canvas.parentElement === container) {
        container.removeChild(canvas);
      }
      engineRef.current = null;
    };
  }, []);

  return (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        backgroundColor: '#121014',
        overflow: 'hidden',
      }}
    />
  );
});

export default LavaLampScene;
