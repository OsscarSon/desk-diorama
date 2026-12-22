import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import * as THREE from 'three';
import type { SceneHandle, SceneProps } from '../../types/scene';
import {
  captureRendererFrame,
  createDioramaRenderer,
  disposeThreeScene,
} from '../../utils/threeHelpers';
import { DioramaSound } from '../../utils/sound';

type CitySceneMode = 'tokyo' | 'taipei' | 'highway';

interface ParsedValues {
  cityScene: CitySceneMode;
  fogSpeed: number;
  rainIntensity: number;
}

function parseValues(values: SceneProps['values']): ParsedValues {
  const rawCity = values.cityScene;
  const cityScene: CitySceneMode =
    rawCity === 'tokyo' || rawCity === 'taipei' || rawCity === 'highway'
      ? rawCity
      : 'tokyo';
  const fogSpeed =
    typeof values.fogSpeed === 'number'
      ? Math.max(0, Math.min(1.0, values.fogSpeed))
      : 0.35;
  const rainIntensity =
    typeof values.rainIntensity === 'number'
      ? Math.max(0.2, Math.min(1.5, values.rainIntensity))
      : 0.9;
  return { cityScene, fogSpeed, rainIntensity };
}

interface CityPalette {
  skyTop: THREE.Color;
  skyBot: THREE.Color;
  c1: THREE.Color;
  c2: THREE.Color;
  c3: THREE.Color;
  c4: THREE.Color;
  mistTint: THREE.Color;
  highwayBlend: number;
}

function getCityPalette(mode: CitySceneMode): CityPalette {
  if (mode === 'taipei') {
    return {
      skyTop: new THREE.Color('#13111c'),
      skyBot: new THREE.Color('#281a18'),
      c1: new THREE.Color('#ffaa3b'), // warm tungsten gold
      c2: new THREE.Color('#ff4936'), // vermilion lantern
      c3: new THREE.Color('#34c9a2'), // jade arcade glow
      c4: new THREE.Color('#ffdca2'), // warm shop ivory
      mistTint: new THREE.Color('#5a514d'),
      highwayBlend: 0,
    };
  }
  if (mode === 'highway') {
    return {
      skyTop: new THREE.Color('#0c121a'),
      skyBot: new THREE.Color('#191e27'),
      c1: new THREE.Color('#ff2e42'), // ruby taillight
      c2: new THREE.Color('#fff2d4'), // oncoming ivory headlight
      c3: new THREE.Color('#ffa24d'), // sodium highway lamp
      c4: new THREE.Color('#7ca8d9'), // cool slate ambient
      mistTint: new THREE.Color('#45515e'),
      highwayBlend: 1,
    };
  }
  // default: tokyo
  return {
    skyTop: new THREE.Color('#0c1026'),
    skyBot: new THREE.Color('#1e1633'),
    c1: new THREE.Color('#ff5ea2'), // rose-pink neon
    c2: new THREE.Color('#ffb54a'), // amber streetlamp
    c3: new THREE.Color('#3de2ff'), // cyan vertical signage
    c4: new THREE.Color('#a480ff'), // soft violet glow
    mistTint: new THREE.Color('#48506b'),
    highwayBlend: 0,
  };
}

const TEX_SIZE = 512;
const MAX_DROPS = 96;

interface RainDrop {
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  radius: number;
  wobblePhase: number;
  wobbleFreq: number;
  pauseTimer: number;
  jitterTimer: number;
  targetVx: number;
  active: boolean;
  elongation: number;
}

function createDrop(initialRandomY: boolean, seedOffset: number): RainDrop {
  const s = (n: number) => {
    const x = Math.sin(seedOffset * 12.9898 + n * 78.233) * 43758.5453;
    return x - Math.floor(x);
  };
  const r = 4.2 + Math.pow(Math.random(), 1.6) * 8.6;
  const x = Math.random() * TEX_SIZE;
  const y = initialRandomY ? Math.random() * TEX_SIZE : -r * 2.5 - Math.random() * 90;
  return {
    x,
    y,
    prevX: x,
    prevY: y,
    vx: 0,
    vy: 14 + Math.random() * 38,
    radius: r,
    wobblePhase: s(1) * Math.PI * 2,
    wobbleFreq: 3.5 + s(2) * 4.5,
    pauseTimer: initialRandomY ? Math.random() * 0.6 : Math.random() * 0.35,
    jitterTimer: 0.2 + Math.random() * 0.55,
    targetVx: (Math.random() - 0.45) * 18,
    active: true,
    elongation: 1.15 + Math.random() * 0.42,
  };
}

/**
 * Pre-bake a 64×64 spherical teardrop normal-map sprite:
 *   R = lens distortion dx (128 = neutral)
 *   G = lens distortion dy (128 = neutral)
 *   B = rounded dome thickness (0..255)
 *   A = crisp teardrop silhouette alpha
 */
function createDropLensSprite(size = 64): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  for (let py = 0; py < size; py++) {
    const ny = (py / (size - 1)) * 2 - 1; // -1 top, +1 bottom
    for (let px = 0; px < size; px++) {
      const nx = (px / (size - 1)) * 2 - 1;
      // Slightly pear-shaped teardrop profile (narrower top, plump lower belly)
      const widthScale = 0.72 + 0.34 * ((ny + 1) * 0.5);
      const sx = nx / widthScale;
      const sy = ny * 0.96 - 0.04;
      const r2 = sx * sx + sy * sy;
      const idx = (py * size + px) * 4;

      if (r2 >= 1.0) {
        d[idx] = 128;
        d[idx + 1] = 128;
        d[idx + 2] = 0;
        d[idx + 3] = 0;
        continue;
      }

      const nz = Math.sqrt(Math.max(0, 1 - r2));
      // Convex droplet lens refraction (subtle vertical gravity bulge)
      const rOut = Math.round(128 + sx * nz * 124);
      const gOut = Math.round(128 + (sy + 0.12 * nz) * nz * 124);
      const bOut = Math.round(Math.pow(nz, 0.72) * 255);
      const edgeAA = Math.min(1, (1 - Math.sqrt(r2)) * 6.5);

      d[idx] = Math.max(0, Math.min(255, rOut));
      d[idx + 1] = Math.max(0, Math.min(255, gOut));
      d[idx + 2] = Math.max(0, Math.min(255, bOut));
      d[idx + 3] = Math.round(edgeAA * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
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

  uniform float uTime;
  uniform vec2 uResolution;
  uniform sampler2D uFogTex;
  uniform sampler2D uDropTex;
  uniform vec3 uSkyTop;
  uniform vec3 uSkyBot;
  uniform vec3 uC1;
  uniform vec3 uC2;
  uniform vec3 uC3;
  uniform vec3 uC4;
  uniform vec3 uMistTint;
  uniform float uHighway;
  uniform float uBreath;
  uniform float uRainIntensity;

  float hash11(float p) {
    p = fract(p * 0.1031);
    p *= p + 33.33;
    p *= p + p;
    return fract(p);
  }

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  // Smooth circular aperture bokeh orb with delicate bright rim ring
  float bokehOrb(vec2 p, vec2 center, float radius, float softness) {
    float d = length(p - center);
    float body = smoothstep(radius + softness, radius - softness * 0.6, d);
    float rim = smoothstep(radius * 0.55, radius * 0.92, d) *
                smoothstep(radius + softness * 0.6, radius * 0.92, d);
    return body * 0.78 + rim * 0.34;
  }

  // Vertical glowing neon sign bar (soft out-of-focus rectangle)
  float neonBar(vec2 p, vec2 center, vec2 halfSize, float blur) {
    vec2 d = abs(p - center) - halfSize;
    float dist = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
    return smoothstep(blur, -blur * 0.35, dist);
  }

  // Procedural background night city + drifting neon bokeh + passing vehicles
  // Analytical blurAmt (0 = crystal clear glass, 1 = heavily frosted condensation)
  vec3 renderCity(vec2 uv, float t, float blurAmt) {
    float aspect = max(0.5, uResolution.x / max(1.0, uResolution.y));
    vec2 p = vec2((uv.x - 0.5) * aspect, uv.y - 0.5);
    float crisp = 1.0 - blurAmt * 0.72;

    // Rich nocturnal sky gradient
    vec3 col = mix(uSkyBot, uSkyTop, smoothstep(-0.5, 0.55, p.y));

    // Soft atmospheric horizon glow band (avoid pow(negative, 2.0) NaN on ANGLE/D3D11!)
    float hy = (p.y + 0.08) * 3.8;
    float horizonGlow = exp(-hy * hy);
    col += mix(uC2, uC1, 0.45) * horizonGlow * 0.16;

    // Subtle distant city building silhouettes
    float bId = floor((p.x + t * 0.035) * 7.5);
    float bH = -0.05 + hash11(bId * 13.7) * 0.34;
    float bEdge = 0.03 + blurAmt * 0.08;
    float bMask = smoothstep(bH + bEdge, bH - bEdge, p.y);
    col = mix(col, col * 0.45, bMask * (1.0 - uHighway * 0.65) * 0.7 * crisp);

    // ---- City Neon & Streetlight Bokeh (Tokyo & Taipei) ----
    float cityWeight = 1.0 - uHighway;
    if (cityWeight > 0.01) {
      vec3 cityCol = vec3(0.0);
      float barBlur = 0.07 + blurAmt * 0.11;

      // Slow drifting vertical neon signage panels (8 columns)
      for (int i = 0; i < 8; i++) {
        float fi = float(i);
        float speed = 0.025 + hash11(fi + 2.1) * 0.03;
        float span = aspect + 1.2;
        float sx = mod(fi * (span / 8.0) - t * speed + span * 0.5, span) - span * 0.5;
        float sy = -0.06 + hash11(fi + 7.3) * 0.38;
        float bw = 0.03 + hash11(fi + 11.4) * 0.038;
        float bh = 0.09 + hash11(fi + 19.2) * 0.16;
        float flicker = 0.88 + 0.12 * sin(t * (2.5 + fi) + fi * 3.1);
        float glow = neonBar(p, vec2(sx, sy), vec2(bw, bh), barBlur);
        float sel = hash11(fi * 4.7 + 1.3);
        vec3 nCol = sel < 0.32 ? uC1 : (sel < 0.64 ? uC2 : (sel < 0.86 ? uC3 : uC4));
        cityCol += nCol * glow * (0.52 + 0.28 * hash11(fi + 31.0)) * flicker;
      }

      // Soft round foreground & mid bokeh orbs (14 warm lanterns / shop windows / lamps)
      for (int i = 0; i < 14; i++) {
        float fi = float(i);
        float layer = fi < 8.0 ? 0.055 : 0.13;
        float span = aspect + 1.0;
        float ox = mod(fi * (span / 7.0) + hash11(fi * 3.1) * 0.6 - t * layer + span * 0.5, span) - span * 0.5;
        float oy = -0.34 + hash11(fi * 9.7 + 5.2) * 0.72 + sin(t * 0.45 + fi) * 0.015;
        float rad = fi < 8.0 ? (0.048 + hash11(fi + 41.0) * 0.055) : (0.072 + hash11(fi + 52.0) * 0.075);
        float soft = rad * (0.35 + blurAmt * 0.95) + 0.02 + blurAmt * 0.055;
        float orb = bokehOrb(p, vec2(ox, oy), rad + blurAmt * 0.025, soft);
        float sel = hash11(fi * 7.9 + 2.7);
        vec3 oCol = sel < 0.28 ? uC2 : (sel < 0.56 ? uC1 : (sel < 0.8 ? uC4 : uC3));
        cityCol += oCol * orb * (fi < 8.0 ? 0.5 : 0.66);
      }

      // Subtle glowing window grid flecks on far high-rises
      vec2 winUv = vec2(p.x * 26.0 + t * 0.7, p.y * 22.0);
      vec2 winCell = floor(winUv);
      vec2 winF = fract(winUv) - 0.5;
      float winOn = step(0.76, hash21(winCell));
      float winShape = smoothstep(0.32, 0.08, max(abs(winF.x), abs(winF.y)));
      float winBand = smoothstep(-0.32, -0.05, p.y) * smoothstep(0.38, 0.08, p.y);
      cityCol += uC4 * winOn * winShape * winBand * 0.16 * crisp;

      // Wet street shimmer reflection along lower pane
      float reflMask = smoothstep(-0.08, -0.45, p.y);
      cityCol += mix(uC1, uC2, 0.5 + 0.5 * sin(p.x * 5.0 - t * 0.6)) * reflMask * 0.2;

      col += cityCol * cityWeight;
    }

    // ---- Midnight Highway Streaming Lights ----
    if (uHighway > 0.01) {
      vec3 hwCol = vec3(0.0);
      float roadMask = smoothstep(0.06, -0.35, p.y);
      hwCol += vec3(0.06, 0.07, 0.1) * roadMask;

      // Overhead amber sodium streetlamps marching past in rhythm (6 lamps)
      for (int i = 0; i < 6; i++) {
        float fi = float(i);
        float z = fract(fi / 6.0 - t * 0.22);
        float persp = 1.0 / (0.28 + z * 1.4);
        float lx = -0.18 * persp + 0.06;
        float ly = 0.02 + 0.19 * persp * 0.52;
        float rad = 0.032 + 0.065 * (1.0 - z);
        float soft = rad * (0.45 + blurAmt * 0.95) + blurAmt * 0.04;
        hwCol += uC3 * bokehOrb(p, vec2(lx, ly), rad, soft) * (0.35 + 0.55 * (1.0 - z));
      }

      // Streaming ruby taillight pairs on right side (6 vehicles)
      for (int i = 0; i < 6; i++) {
        float fi = float(i);
        float z = fract(fi * 0.193 - t * (0.24 + hash11(fi) * 0.1));
        float depth = pow(max(0.0, 1.0 - z), 1.35);
        float lane = hash11(fi * 5.3) > 0.5 ? 0.14 : 0.34;
        float cx = lane * (0.35 + depth * 1.55);
        float cy = -0.06 - depth * 0.34;
        float r = 0.024 + depth * 0.088;
        float soft = r * (0.42 + blurAmt * 0.9) + blurAmt * 0.035;
        float streak = 0.04 + depth * 0.12;
        hwCol += uC1 * bokehOrb(p, vec2(cx - r * 0.9, cy), r, soft) * (0.45 + 0.65 * depth);
        hwCol += uC1 * bokehOrb(p, vec2(cx + r * 0.9, cy), r, soft) * (0.45 + 0.65 * depth);
        hwCol += uC1 * neonBar(p, vec2(cx + streak * 0.3, cy), vec2(streak, r * 0.28), r * 0.5 + blurAmt * 0.05) * 0.26 * depth;
      }

      // Oncoming soft ivory headlight flares on left side (5 vehicles)
      for (int i = 0; i < 5; i++) {
        float fi = float(i);
        float z = fract(fi * 0.21 + t * (0.32 + hash11(fi + 9.0) * 0.14));
        float depth = pow(max(0.0, 1.0 - z), 1.5);
        float cx = -0.18 - depth * 0.95;
        float cy = -0.05 - depth * 0.32;
        float r = 0.028 + depth * 0.095;
        float soft = r * (0.48 + blurAmt * 0.95) + blurAmt * 0.04;
        hwCol += uC2 * bokehOrb(p, vec2(cx, cy), r, soft) * (0.38 + 0.6 * depth);
        hwCol += uC2 * bokehOrb(p, vec2(cx + r * 1.6, cy), r * 0.88, soft) * (0.32 + 0.5 * depth);
      }

      col += hwCol * uHighway;
    }

    // Passing soft headlight sweep illuminating mist slightly across lower pane
    float sweepX = mod(t * 0.28, 3.6) - 1.8;
    float sxDiff = (p.x - sweepX) * 2.2;
    float sweep = exp(-sxDiff * sxDiff) * smoothstep(0.15, -0.45, p.y);
    col += mix(uC2, uC4, 0.3) * sweep * 0.12;

    // Distant diagonal falling silver rain streaks outside the glass
    vec2 rUv = vec2(p.x * 16.0 + p.y * 2.6, p.y * 4.5 + t * 4.6);
    float rCol = floor(rUv.x);
    float rPhase = hash11(rCol * 19.3);
    float rY = fract(rUv.y * (0.75 + rPhase * 0.55) + rPhase * 7.0);
    float rX = abs(fract(rUv.x) - 0.5);
    float streak = smoothstep(0.085, 0.0, rX) * smoothstep(0.0, 0.18, rY) * smoothstep(0.55, 0.15, rY);
    col += mix(vec3(0.65, 0.78, 0.95), uC4, 0.35) * streak * 0.11 * crisp * clamp(uRainIntensity, 0.2, 1.5);

    return col;
  }

  // Subtle static micro-condensation beads directly in GLSL for ultra-lush glass texture
  vec3 microBeads(vec2 uv, float density) {
    float aspect = max(0.5, uResolution.x / max(1.0, uResolution.y));
    vec2 g = vec2(uv.x * aspect, uv.y) * density;
    vec2 id = floor(g);
    vec2 f = fract(g) - 0.5;
    float h = hash21(id);
    if (h < 0.38) return vec3(0.0);
    vec2 jitter = (vec2(hash21(id + 3.1), hash21(id + 7.7)) - 0.5) * 0.48;
    vec2 d = f - jitter;
    float rad = 0.07 + 0.11 * hash21(id + 13.3);
    float len = length(d);
    if (len > rad) return vec3(0.0);
    float z = sqrt(max(0.0, 1.0 - (len * len) / (rad * rad)));
    return vec3((d / rad) * z, z);
  }

  void main() {
    vec2 uv = vUv;
    float fog = texture2D(uFogTex, uv).r;
    fog = clamp(fog + uBreath * (0.35 + 0.45 * smoothstep(0.75, 0.1, length(uv - vec2(0.5, 0.42)))), 0.0, 1.0);
    float fogMask = smoothstep(0.06, 0.92, fog);

    // Sample animated raindrop normal/thickness texture
    vec4 dropSample = texture2D(uDropTex, uv);
    float dropMask = smoothstep(0.08, 0.28, dropSample.b);
    vec2 dropNormal = (dropSample.rg - 0.5) * 2.0 * dropMask;

    // Add tiny static shimmering micro-beads (subtle on foggy areas, crisp on clear borders)
    vec3 mb1 = microBeads(uv, 36.0);
    vec3 mb2 = microBeads(uv + vec2(0.37, 0.61), 62.0);
    vec3 mb = mb1.z > mb2.z ? mb1 : mb2;
    float mbMask = smoothstep(0.08, 0.28, mb.z) * (0.28 + 0.72 * fog) * clamp(uRainIntensity, 0.35, 1.4);

    // Single analytical city pass modulated smoothly by fogMask (10x faster than 9-tap blur!)
    vec3 glassCol = renderCity(uv, uTime, fogMask);

    // Tactile frosted condensation scatter & micro-grain
    float grain = (hash21(uv * uResolution * 0.65) - 0.5) * 0.022;
    vec3 fogged = glassCol * 0.92 + uMistTint * 0.1 + grain;
    fogged += vec3(0.14, 0.14, 0.16) * uBreath * smoothstep(0.68, 0.08, length(uv - vec2(0.5, 0.44)));

    float edgeHighlight = fog * (1.0 - fog) * 4.0;
    glassCol = mix(glassCol, fogged, fogMask * 0.68);
    glassCol += vec3(0.06, 0.08, 0.1) * edgeHighlight * 0.28;

    // Render subtle micro-beads with cheap specular pop (no extra full city loop!)
    if (mbMask > 0.05) {
      float mbSpec = pow(max(0.0, dot(normalize(vec3(-mb.x, mb.y, mb.z)), normalize(vec3(-0.45, 0.62, 0.64)))), 14.0);
      vec3 mbCol = glassCol * 1.18 + vec3(0.85, 0.92, 1.0) * mbSpec * 0.58;
      glassCol = mix(glassCol, mbCol, mbMask * 0.65);
    }

    // Render large active glossy refractive teardrop beads!
    if (dropMask > 0.02) {
      vec2 refrUv = clamp(uv - dropNormal * 0.082, 0.0, 1.0);
      vec3 refrCol = renderCity(refrUv, uTime, 0.0) * 1.28;
      vec3 n3 = normalize(vec3(dropNormal.x, -dropNormal.y, max(0.15, dropSample.b)));
      float spec1 = pow(max(0.0, dot(n3, normalize(vec3(-0.42, 0.62, 0.66)))), 18.0);
      float spec2 = pow(max(0.0, dot(n3, normalize(vec3(0.38, -0.58, 0.72)))), 10.0);
      float rimDark = smoothstep(0.6, 0.12, dropSample.b) * smoothstep(-0.2, 0.75, dropNormal.y);
      refrCol *= 1.0 - rimDark * 0.45;
      refrCol += vec3(0.95, 0.97, 1.0) * spec1 * 0.92;
      refrCol += mix(uC2, uC3, 0.4) * spec2 * 0.25;
      glassCol = mix(glassCol, refrCol, smoothstep(0.08, 0.42, dropSample.b));
    }

    // Subtle poetic windowpane frame vignette & warm sill edge at very bottom
    vec2 edge = min(uv, 1.0 - uv);
    float frame = smoothstep(0.0, 0.032, min(edge.x * 1.2, edge.y));
    float vignette = 0.72 + 0.28 * smoothstep(0.95, 0.25, length((uv - 0.5) * vec2(1.15, 1.0)));
    glassCol *= vignette * (0.42 + 0.58 * frame);
    float sill = smoothstep(0.035, 0.0, uv.y);
    glassCol += vec3(0.22, 0.14, 0.09) * sill * 0.35;

    // Gentle tone boost & sRGB-friendly soft shoulder
    glassCol = glassCol / (glassCol + vec3(0.92));
    glassCol = pow(max(glassCol, vec3(0.0)), vec3(0.88));

    gl_FragColor = vec4(glassCol, 1.0);
  }
`;

const RainyWindowScene = forwardRef<SceneHandle, SceneProps>(
  function RainyWindowScene({ values, paused, muted, onCanvasThemeChange }, ref) {
    const containerRef = useRef<HTMLDivElement | null>(null);

    const valuesRef = useRef<ParsedValues>(parseValues(values));
    const pausedRef = useRef<boolean>(paused);
    const manualPausedRef = useRef<boolean>(false);
    const mutedRef = useRef<boolean>(muted);

    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const sceneRef = useRef<THREE.Scene | null>(null);
    const cameraRef = useRef<THREE.OrthographicCamera | null>(null);
    const soundRef = useRef<DioramaSound | null>(null);
    const rafRef = useRef<number | null>(null);
    const lastTimeRef = useRef<number>(0);
    const elapsedRef = useRef<number>(0);
    const breathRef = useRef<number>(0);
    const fogCtxRef = useRef<CanvasRenderingContext2D | null>(null);
    const fogTexRef = useRef<THREE.CanvasTexture | null>(null);
    const seedFogRef = useRef<() => void>(() => {});
    const startLoopRef = useRef<() => void>(() => {});
    const renderOnceRef = useRef<() => void>(() => {});
    const syncAudioRef = useRef<() => void>(() => {});

    useEffect(() => {
      onCanvasThemeChange?.('dark');
    }, [onCanvasThemeChange]);

    useEffect(() => {
      valuesRef.current = parseValues(values);
      syncAudioRef.current();
    }, [values]);

    useEffect(() => {
      pausedRef.current = paused;
      syncAudioRef.current();
      if (paused) {
        if (rafRef.current !== null) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
      } else {
        startLoopRef.current();
      }
    }, [paused]);

    useEffect(() => {
      mutedRef.current = muted;
      soundRef.current?.setMuted(muted);
      syncAudioRef.current();
    }, [muted]);

    useImperativeHandle(ref, () => ({
      reset: () => {
        breathRef.current = 0;
        seedFogRef.current();
        renderOnceRef.current();
      },
      setPaused: (p: boolean) => {
        manualPausedRef.current = p;
        syncAudioRef.current();
        if (p) {
          if (rafRef.current !== null) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
          }
        } else {
          startLoopRef.current();
        }
      },
      setMuted: (m: boolean) => {
        mutedRef.current = m;
        soundRef.current?.setMuted(m);
        syncAudioRef.current();
      },
      captureFrame: () => {
        const r = rendererRef.current;
        const s = sceneRef.current;
        const c = cameraRef.current;
        if (!r || !s || !c) return null;
        return captureRendererFrame(r, s, c);
      },
      triggerAction: (key: string) => {
        if (key === 'breathFog') {
          breathRef.current = 1.0;
          const fCtx = fogCtxRef.current;
          const fTex = fogTexRef.current;
          if (fCtx && fTex) {
            // Soft warm breath condensation bloom directly on the center-lower glass
            const grad = fCtx.createRadialGradient(
              TEX_SIZE * 0.5,
              TEX_SIZE * 0.54,
              12,
              TEX_SIZE * 0.5,
              TEX_SIZE * 0.54,
              TEX_SIZE * 0.44
            );
            grad.addColorStop(0, 'rgba(255,255,255,0.68)');
            grad.addColorStop(0.55, 'rgba(255,255,255,0.34)');
            grad.addColorStop(1, 'rgba(255,255,255,0)');
            fCtx.fillStyle = grad;
            fCtx.fillRect(0, 0, TEX_SIZE, TEX_SIZE);
            fTex.needsUpdate = true;
          }
          if (!mutedRef.current) {
            soundRef.current?.playMistSpray();
          }
          renderOnceRef.current();
        }
      },
    }));

    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;

      const canvas = document.createElement('canvas');
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.display = 'block';
      canvas.style.cursor = 'crosshair';
      canvas.style.touchAction = 'none';
      container.appendChild(canvas);

      const renderer = createDioramaRenderer(canvas, { shadows: false, exposure: 1.0 });
      rendererRef.current = renderer;

      const scene = new THREE.Scene();
      sceneRef.current = scene;

      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 1;
      cameraRef.current = camera;

      const sound = new DioramaSound();
      sound.setMuted(mutedRef.current);
      soundRef.current = sound;

      const syncAudio = () => {
        const shouldPlay =
          !mutedRef.current && !pausedRef.current && !manualPausedRef.current;
        const vol = 0.055 * (0.65 + valuesRef.current.rainIntensity * 0.35);
        sound.setRainAmbience(shouldPlay, Math.min(0.085, vol));
      };
      syncAudioRef.current = syncAudio;

      // 1. Live 512×512 fog condensation mask (white = foggy mist, black = wiped crystal-clear)
      const fogCanvas = document.createElement('canvas');
      fogCanvas.width = TEX_SIZE;
      fogCanvas.height = TEX_SIZE;
      const fogCtx = fogCanvas.getContext('2d')!;
      fogCtxRef.current = fogCtx;

      const fogTex = new THREE.CanvasTexture(fogCanvas);
      fogTex.minFilter = THREE.LinearFilter;
      fogTex.magFilter = THREE.LinearFilter;
      fogTex.wrapS = THREE.ClampToEdgeWrapping;
      fogTex.wrapT = THREE.ClampToEdgeWrapping;
      fogTexRef.current = fogTex;

      // Pre-populate artistic condensation with a few poetic natural raindrop streaks!
      const seedInitialFog = () => {
        fogCtx.fillStyle = '#cfcfcf';
        fogCtx.fillRect(0, 0, TEX_SIZE, TEX_SIZE);
        // Subtle extra thickness near outer edges
        const edgeGrad = fogCtx.createRadialGradient(
          TEX_SIZE * 0.5,
          TEX_SIZE * 0.5,
          TEX_SIZE * 0.18,
          TEX_SIZE * 0.5,
          TEX_SIZE * 0.5,
          TEX_SIZE * 0.62
        );
        edgeGrad.addColorStop(0, 'rgba(0,0,0,0.28)');
        edgeGrad.addColorStop(1, 'rgba(255,255,255,0.45)');
        fogCtx.fillStyle = edgeGrad;
        fogCtx.fillRect(0, 0, TEX_SIZE, TEX_SIZE);

        // Delicate smooth pre-cleared rain ribbons so the window feels poetic on frame 1
        fogCtx.lineCap = 'round';
        fogCtx.lineJoin = 'round';
        for (let i = 0; i < 9; i++) {
          const baseX = 52 + (i / 8) * (TEX_SIZE - 104) + (Math.random() - 0.5) * 20;
          const phase = Math.random() * Math.PI * 2;
          const amp = 4 + Math.random() * 6;
          const freq = 0.014 + Math.random() * 0.01;
          const endY = 140 + Math.random() * 340;
          const w = 3.2 + Math.random() * 4.0;
          // Soft outer feather pass + subtle core pass
          for (const [alpha, scale] of [
            [0.24, 1.9],
            [0.42, 1.0],
          ] as const) {
            fogCtx.strokeStyle = `rgba(0,0,0,${alpha})`;
            fogCtx.lineWidth = w * scale;
            fogCtx.beginPath();
            fogCtx.moveTo(baseX + Math.sin(phase) * amp, 0);
            const steps = 28;
            for (let s = 1; s <= steps; s++) {
              const py = (s / steps) * endY;
              const px = baseX + Math.sin(py * freq + phase) * amp;
              fogCtx.lineTo(px, py);
            }
            fogCtx.stroke();
          }
        }
        fogTex.needsUpdate = true;
      };
      seedFogRef.current = seedInitialFog;
      seedInitialFog();

      // 2. Live 512×512 refractive teardrop normal/thickness buffer
      const dropCanvas = document.createElement('canvas');
      dropCanvas.width = TEX_SIZE;
      dropCanvas.height = TEX_SIZE;
      const dropCtx = dropCanvas.getContext('2d')!;
      const dropTex = new THREE.CanvasTexture(dropCanvas);
      dropTex.minFilter = THREE.LinearFilter;
      dropTex.magFilter = THREE.LinearFilter;
      dropTex.wrapS = THREE.ClampToEdgeWrapping;
      dropTex.wrapT = THREE.ClampToEdgeWrapping;

      const lensSprite = createDropLensSprite(64);
      const drops: RainDrop[] = Array.from({ length: MAX_DROPS }, (_, i) =>
        createDrop(true, i + 1)
      );

      // 3. Fullscreen Shader Quad
      const initPal = getCityPalette(valuesRef.current.cityScene);
      const curSkyTop = initPal.skyTop.clone();
      const curSkyBot = initPal.skyBot.clone();
      const curC1 = initPal.c1.clone();
      const curC2 = initPal.c2.clone();
      const curC3 = initPal.c3.clone();
      const curC4 = initPal.c4.clone();
      const curMist = initPal.mistTint.clone();

      const uniforms = {
        uTime: { value: 0 },
        uResolution: { value: new THREE.Vector2(800, 600) },
        uFogTex: { value: fogTex },
        uDropTex: { value: dropTex },
        uSkyTop: { value: curSkyTop },
        uSkyBot: { value: curSkyBot },
        uC1: { value: curC1 },
        uC2: { value: curC2 },
        uC3: { value: curC3 },
        uC4: { value: curC4 },
        uMistTint: { value: curMist },
        uHighway: { value: initPal.highwayBlend },
        uBreath: { value: 0 },
        uRainIntensity: { value: valuesRef.current.rainIntensity },
      };

      const quadGeo = new THREE.PlaneGeometry(2, 2);
      const quadMat = new THREE.ShaderMaterial({
        vertexShader: VERTEX_SHADER,
        fragmentShader: FRAGMENT_SHADER,
        uniforms,
        depthWrite: false,
        depthTest: false,
      });
      const quad = new THREE.Mesh(quadGeo, quadMat);
      quad.frustumCulled = false;
      scene.add(quad);

      // 4. Tactile pointer fog-wiping (supports mouse & touch, smooth ribbon interpolation)
      let wiping = false;
      let lastPx = 0;
      let lastPy = 0;

      const stampWipe = (x: number, y: number, radius = 24, strength = 0.85) => {
        const g = fogCtx.createRadialGradient(x, y, radius * 0.16, x, y, radius);
        g.addColorStop(0, `rgba(0,0,0,${strength})`);
        g.addColorStop(0.62, `rgba(0,0,0,${strength * 0.65})`);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        fogCtx.fillStyle = g;
        fogCtx.beginPath();
        fogCtx.arc(x, y, radius, 0, Math.PI * 2);
        fogCtx.fill();
      };

      const wipeSegment = (x0: number, y0: number, x1: number, y1: number) => {
        const dx = x1 - x0;
        const dy = y1 - y0;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const steps = Math.max(1, Math.ceil(dist / 5));
        for (let i = 0; i <= steps; i++) {
          const f = i / steps;
          stampWipe(x0 + dx * f, y0 + dy * f, 25, 0.72);
        }
        fogTex.needsUpdate = true;
      };

      const clientToFogXY = (ev: PointerEvent): [number, number] => {
        const rect = canvas.getBoundingClientRect();
        const nx = (ev.clientX - rect.left) / Math.max(1, rect.width);
        const ny = (ev.clientY - rect.top) / Math.max(1, rect.height);
        return [
          Math.max(0, Math.min(TEX_SIZE, nx * TEX_SIZE)),
          Math.max(0, Math.min(TEX_SIZE, ny * TEX_SIZE)),
        ];
      };

      const onPointerDown = (ev: PointerEvent) => {
        if (ev.button !== 0 && ev.pointerType === 'mouse') return;
        wiping = true;
        // Unlock Web Audio rain ambience on first direct interaction when unmuted
        syncAudio();
        const [x, y] = clientToFogXY(ev);
        lastPx = x;
        lastPy = y;
        stampWipe(x, y, 27, 0.88);
        fogTex.needsUpdate = true;
        canvas.setPointerCapture(ev.pointerId);
      };

      const onPointerMove = (ev: PointerEvent) => {
        if (!wiping) return;
        const [x, y] = clientToFogXY(ev);
        wipeSegment(lastPx, lastPy, x, y);
        lastPx = x;
        lastPy = y;
      };

      const endWipe = (ev: PointerEvent) => {
        if (!wiping) return;
        wiping = false;
        try {
          canvas.releasePointerCapture(ev.pointerId);
        } catch {
          // ignore
        }
      };

      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('pointermove', onPointerMove);
      canvas.addEventListener('pointerup', endWipe);
      canvas.addEventListener('pointercancel', endWipe);

      const handleResize = () => {
        const rect = container.getBoundingClientRect();
        const w = Math.max(1, Math.floor(rect.width));
        const h = Math.max(1, Math.floor(rect.height));
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        renderer.setPixelRatio(dpr);
        renderer.setSize(w, h, false);
        uniforms.uResolution.value.set(w * dpr, h * dpr);
        renderer.render(scene, camera);
      };

      const ro = new ResizeObserver(handleResize);
      ro.observe(container);
      handleResize();

      let fogAccum = 0;

      const stepFrame = (dt: number) => {
        elapsedRef.current += dt;
        const t = elapsedRef.current;
        const { cityScene, fogSpeed, rainIntensity } = valuesRef.current;

        // Smooth palette transitions when switching cities
        const targetPal = getCityPalette(cityScene);
        const mixK = Math.min(1, dt * 3.8);
        curSkyTop.lerp(targetPal.skyTop, mixK);
        curSkyBot.lerp(targetPal.skyBot, mixK);
        curC1.lerp(targetPal.c1, mixK);
        curC2.lerp(targetPal.c2, mixK);
        curC3.lerp(targetPal.c3, mixK);
        curC4.lerp(targetPal.c4, mixK);
        curMist.lerp(targetPal.mistTint, mixK);
        uniforms.uHighway.value += (targetPal.highwayBlend - uniforms.uHighway.value) * mixK;

        // Smooth breath fog decay
        if (breathRef.current > 0.001) {
          breathRef.current = Math.max(0, breathRef.current - dt * 0.68);
        }

        // Slowly creep condensation mist back across wiped windowpane
        if (fogSpeed > 0.005) {
          fogAccum += dt * fogSpeed * 0.055;
          if (fogAccum >= 0.012) {
            fogCtx.fillStyle = `rgba(255,255,255,${Math.min(0.08, fogAccum)})`;
            fogCtx.fillRect(0, 0, TEX_SIZE, TEX_SIZE);
            fogAccum = 0;
            fogTex.needsUpdate = true;
          }
        }

        // Update & draw ~65 gravity-driven wobbling raindrops (scaled by rainIntensity)
        const activeTarget = Math.max(
          18,
          Math.min(MAX_DROPS, Math.round(rainIntensity * 72))
        );
        const speedMult = 0.65 + rainIntensity * 0.55;

        // Clear drop refraction buffer to neutral (R=128, G=128, B=0)
        dropCtx.fillStyle = '#808000';
        dropCtx.fillRect(0, 0, TEX_SIZE, TEX_SIZE);

        fogCtx.lineCap = 'round';
        let fogDirty = false;

        for (let i = 0; i < activeTarget; i++) {
          const d = drops[i];
          d.prevX = d.x;
          d.prevY = d.y;

          // Realistic surface-tension stop-and-go meandering motion
          d.pauseTimer -= dt;
          if (d.pauseTimer <= 0) {
            d.jitterTimer -= dt;
            if (d.jitterTimer <= 0) {
              d.jitterTimer = 0.16 + Math.random() * 0.45;
              d.targetVx = (Math.random() - 0.46) * 26 * (1 + d.radius * 0.04);
              // Occasional brief cling hesitation on glass
              if (Math.random() < 0.18 && d.vy < 45) {
                d.pauseTimer = 0.12 + Math.random() * 0.35;
              }
            }
            const accel = (28 + d.radius * 8.2) * speedMult;
            d.vy = Math.min((120 + d.radius * 12) * speedMult, d.vy + accel * dt);
            d.vx += (d.targetVx - d.vx) * Math.min(1, dt * 4.2);

            d.x += (d.vx + Math.sin(t * d.wobbleFreq + d.wobblePhase) * 9.5) * dt;
            d.y += d.vy * dt;

            // Erase thin crystal-clear trail right through the condensation fog mask!
            const moveDist = Math.abs(d.y - d.prevY) + Math.abs(d.x - d.prevX);
            if (moveDist > 0.35 && d.y >= 0 && d.y <= TEX_SIZE) {
              fogCtx.strokeStyle = 'rgba(0,0,0,0.44)';
              fogCtx.lineWidth = Math.max(2.2, d.radius * 1.18);
              fogCtx.beginPath();
              fogCtx.moveTo(d.prevX, d.prevY);
              fogCtx.lineTo(d.x, d.y);
              fogCtx.stroke();
              fogDirty = true;
            }
          }

          // Recycle smoothly at bottom or sides
          if (d.y > TEX_SIZE + d.radius * 3 || d.x < -30 || d.x > TEX_SIZE + 30) {
            const nextR = 4.2 + Math.pow(Math.random(), 1.55) * 8.8;
            d.x = Math.random() * TEX_SIZE;
            d.y = -nextR * 2.2 - Math.random() * 60;
            d.prevX = d.x;
            d.prevY = d.y;
            d.radius = nextR;
            d.vy = 18 + Math.random() * 34;
            d.vx = 0;
            d.pauseTimer = Math.random() * 0.4;
          }

          // Stamp glossy refractive teardrop normal sprite onto dropCanvas
          const stretch =
            d.elongation + Math.min(0.45, d.vy * 0.0022) + Math.sin(t * d.wobbleFreq * 1.4 + d.wobblePhase) * 0.06;
          const dw = d.radius * 2.05;
          const dh = dw * stretch;
          dropCtx.drawImage(lensSprite, d.x - dw * 0.5, d.y - dh * 0.55, dw, dh);
        }

        dropTex.needsUpdate = true;
        if (fogDirty) {
          fogTex.needsUpdate = true;
        }

        uniforms.uTime.value = t;
        uniforms.uBreath.value = breathRef.current;
        uniforms.uRainIntensity.value = rainIntensity;

        renderer.render(scene, camera);
      };

      renderOnceRef.current = () => {
        uniforms.uBreath.value = breathRef.current;
        renderer.render(scene, camera);
      };

      const tick = (now: number) => {
        if (pausedRef.current || manualPausedRef.current) {
          rafRef.current = null;
          return;
        }
        const rawDt = (now - lastTimeRef.current) / 1000;
        lastTimeRef.current = now;
        const dt = Math.min(0.033, Math.max(0.001, rawDt));
        stepFrame(dt);
        rafRef.current = requestAnimationFrame(tick);
      };

      const startLoop = () => {
        if (rafRef.current !== null) return;
        if (pausedRef.current || manualPausedRef.current) return;
        lastTimeRef.current = performance.now();
        rafRef.current = requestAnimationFrame(tick);
      };
      startLoopRef.current = startLoop;

      // Render one vibrant initial frame immediately
      stepFrame(0.016);
      syncAudio();

      if (!pausedRef.current && !manualPausedRef.current) {
        startLoop();
      }

      return () => {
        if (rafRef.current !== null) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        ro.disconnect();
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerup', endWipe);
        canvas.removeEventListener('pointercancel', endWipe);
        sound.setRainAmbience(false, 0);
        sound.dispose();
        soundRef.current = null;
        fogTex.dispose();
        dropTex.dispose();
        fogCtxRef.current = null;
        fogTexRef.current = null;
        disposeThreeScene(scene, renderer);
        if (canvas.parentNode === container) {
          container.removeChild(canvas);
        }
        rendererRef.current = null;
        sceneRef.current = null;
        cameraRef.current = null;
      };
    }, []);

    return (
      <div
        ref={containerRef}
        className="relative h-full w-full overflow-hidden select-none touch-none"
      />
    );
  }
);

export default RainyWindowScene;
