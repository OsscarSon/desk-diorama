import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { SceneHandle, SceneProps } from '../../types/scene';
import {
  createDioramaRenderer,
  createGradientBackdropTexture,
  createGrainTexture,
  createSoftStudioEnv,
  disposeThreeScene,
  resizeDioramaRenderer,
} from '../../utils/threeHelpers';
import { createDioramaComposer } from '../../utils/postFX';
import { createPBRMaterialMaps } from '../../utils/pbrTextures';
import { createMiniPerson } from '../../utils/miniPeople';
import { DioramaSound } from '../../utils/sound';

type PondMood = 'jade' | 'autumn' | 'moonlight';
type KoiVariety = 'kohaku' | 'sanke' | 'yamabuki' | 'showa';

interface MoodPreset {
  bgTop: string;
  bgMid: string;
  bgBottom: string;
  fogColor: number;
  fogDensity: number;
  sunColor: number;
  sunIntensity: number;
  sunPos: [number, number, number];
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  rimColor: number;
  rimIntensity: number;
  waterShallow: THREE.Color;
  waterDeep: THREE.Color;
  causticColor: THREE.Color;
  causticStrength: number;
  bedTint: THREE.Color;
  reflectSky: THREE.Color;
  specColor: THREE.Color;
  specIntensity: number;
  moonGlow: number;
  lanternIntensity: number;
  exposure: number;
  moteColor: number;
  moteOpacity: number;
  moteGlow: boolean;
  showMaple: boolean;
}

const MOOD_PRESETS: Record<PondMood, MoodPreset> = {
  jade: {
    bgTop: '#16252c',
    bgMid: '#132026',
    bgBottom: '#0d1519',
    fogColor: 0x132026,
    fogDensity: 0.024,
    sunColor: 0xfff5e0,
    sunIntensity: 2.35,
    sunPos: [7.5, 11.5, 6.2],
    hemiSky: 0xbde6e3,
    hemiGround: 0x263830,
    hemiIntensity: 1.05,
    rimColor: 0x7fd4cb,
    rimIntensity: 0.85,
    waterShallow: new THREE.Color('#1f6b64'),
    waterDeep: new THREE.Color('#0c3336'),
    causticColor: new THREE.Color('#aef5dc'),
    causticStrength: 0.56,
    bedTint: new THREE.Color('#92aa9e'),
    reflectSky: new THREE.Color('#9cdad4'),
    specColor: new THREE.Color('#fff9e8'),
    specIntensity: 0.65,
    moonGlow: 0.0,
    lanternIntensity: 0.8,
    exposure: 1.08,
    moteColor: 0xeafff2,
    moteOpacity: 0.42,
    moteGlow: false,
    showMaple: false,
  },
  autumn: {
    bgTop: '#241b16',
    bgMid: '#1d1612',
    bgBottom: '#120d0b',
    fogColor: 0x1d1612,
    fogDensity: 0.025,
    sunColor: 0xffcf94,
    sunIntensity: 2.45,
    sunPos: [8.8, 7.6, 5.8],
    hemiSky: 0xf7cfa0,
    hemiGround: 0x3b2619,
    hemiIntensity: 0.95,
    rimColor: 0xe89c62,
    rimIntensity: 0.9,
    waterShallow: new THREE.Color('#5a4630'),
    waterDeep: new THREE.Color('#241c17'),
    causticColor: new THREE.Color('#ffd392'),
    causticStrength: 0.48,
    bedTint: new THREE.Color('#b0967e'),
    reflectSky: new THREE.Color('#f0be88'),
    specColor: new THREE.Color('#ffe0ad'),
    specIntensity: 0.72,
    moonGlow: 0.0,
    lanternIntensity: 1.6,
    exposure: 1.06,
    moteColor: 0xffcf8f,
    moteOpacity: 0.48,
    moteGlow: false,
    showMaple: true,
  },
  moonlight: {
    bgTop: '#0b1224',
    bgMid: '#0d152a',
    bgBottom: '#070b17',
    fogColor: 0x0c1427,
    fogDensity: 0.026,
    sunColor: 0xbcd3ff,
    sunIntensity: 1.45,
    sunPos: [-5.5, 9.8, -8.2],
    hemiSky: 0x5c7eb8,
    hemiGround: 0x111728,
    hemiIntensity: 0.85,
    rimColor: 0x89b3f5,
    rimIntensity: 1.15,
    waterShallow: new THREE.Color('#13284a'),
    waterDeep: new THREE.Color('#071024'),
    causticColor: new THREE.Color('#7eb3f7'),
    causticStrength: 0.42,
    bedTint: new THREE.Color('#687d9c'),
    reflectSky: new THREE.Color('#9ec2f7'),
    specColor: new THREE.Color('#e8f1ff'),
    specIntensity: 0.85,
    moonGlow: 1.0,
    lanternIntensity: 3.2,
    exposure: 1.12,
    moteColor: 0xffe494,
    moteOpacity: 0.82,
    moteGlow: true,
    showMaple: false,
  },
};

const MAX_KOI = 11;
const MAX_RIPPLES = 16;
const MAX_PELLETS = 28;
const POND_DEPTH = -0.82;
const WATER_Y = 0.0;
const BASE_RADIUS = 5.4;

function pondRadiusAt(angle: number): number {
  return (
    BASE_RADIUS +
    0.26 * Math.sin(angle * 3.0 + 0.45) +
    0.15 * Math.cos(angle * 5.0 - 0.72) +
    0.08 * Math.sin(angle * 2.0 - 0.25)
  );
}

function isInsidePond(x: number, z: number, margin = 0): boolean {
  const r = Math.hypot(x, z);
  const a = Math.atan2(z, x);
  return r < pondRadiusAt(a) - margin;
}

function normalizeMood(raw: unknown): PondMood {
  if (raw === 'autumn' || raw === 'moonlight') return raw;
  return 'jade';
}

function clampKoiCount(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : 7;
  return Math.max(3, Math.min(MAX_KOI, n));
}

function seededRand(seedRef: { v: number }): number {
  seedRef.v = (seedRef.v * 16807) % 2147483647;
  return (seedRef.v - 1) / 2147483646;
}

function createPondShape(inset = 0, segments = 96): THREE.Shape {
  const shape = new THREE.Shape();
  for (let i = 0; i <= segments; i++) {
    const t = (i / segments) * Math.PI * 2;
    const r = Math.max(0.5, pondRadiusAt(t) - inset);
    const x = Math.cos(t) * r;
    const y = -Math.sin(t) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  return shape;
}

function createPebbleBedTexture(size = 512): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#2e2d29';
  ctx.fillRect(0, 0, size, size);

  const s = { v: 9173 };
  const palette = [
    '#6d6558',
    '#827462',
    '#57564f',
    '#7a6c59',
    '#4c554c',
    '#8c7962',
    '#63584b',
    '#968670',
    '#524d47',
  ];

  // Layered smooth river stones wrapping seamlessly
  for (let layer = 0; layer < 2; layer++) {
    const count = layer === 0 ? 420 : 280;
    for (let i = 0; i < count; i++) {
      const cx = seededRand(s) * size;
      const cy = seededRand(s) * size;
      const rx = (layer === 0 ? 11 : 7) + seededRand(s) * (layer === 0 ? 16 : 9);
      const ry = rx * (0.62 + seededRand(s) * 0.35);
      const rot = seededRand(s) * Math.PI;
      const base = palette[Math.floor(seededRand(s) * palette.length)];

      for (const ox of [-size, 0, size]) {
        for (const oy of [-size, 0, size]) {
          if (
            cx + ox < -rx * 2 ||
            cx + ox > size + rx * 2 ||
            cy + oy < -ry * 2 ||
            cy + oy > size + ry * 2
          ) {
            continue;
          }
          ctx.save();
          ctx.translate(cx + ox, cy + oy);
          ctx.rotate(rot);

          // Crevice shadow
          ctx.fillStyle = 'rgba(18, 20, 18, 0.55)';
          ctx.beginPath();
          ctx.ellipse(2, 2.5, rx * 1.03, ry * 1.03, 0, 0, Math.PI * 2);
          ctx.fill();

          // Stone body with slight highlight gradient
          const grad = ctx.createRadialGradient(
            -rx * 0.25,
            -ry * 0.25,
            rx * 0.1,
            0,
            0,
            rx * 1.1
          );
          grad.addColorStop(0, base);
          grad.addColorStop(1, '#32302b');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
          ctx.fill();

          // Subtle wet sheen spot
          ctx.fillStyle = 'rgba(235, 228, 212, 0.12)';
          ctx.beginPath();
          ctx.ellipse(-rx * 0.24, -ry * 0.22, rx * 0.32, ry * 0.22, 0, 0, Math.PI * 2);
          ctx.fill();

          ctx.restore();
        }
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2.4, 2.4);
  tex.needsUpdate = true;
  return tex;
}

function createLotusPadTexture(size = 256): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size / 2;

  const grad = ctx.createRadialGradient(half, half, 4, half, half, half);
  grad.addColorStop(0, '#5c9159');
  grad.addColorStop(0.28, '#3f7644');
  grad.addColorStop(0.84, '#2d5c37');
  grad.addColorStop(1, '#23472b');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Delicate radial veins
  ctx.strokeStyle = 'rgba(134, 186, 114, 0.35)';
  ctx.lineWidth = 1.6;
  const veins = 19;
  for (let i = 0; i < veins; i++) {
    const a = (i / veins) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(half, half);
    const midR = half * 0.52;
    const endR = half * 0.96;
    const wobble = (i % 2 === 0 ? 1 : -1) * 0.04;
    ctx.quadraticCurveTo(
      half + Math.cos(a + wobble) * midR,
      half + Math.sin(a + wobble) * midR,
      half + Math.cos(a) * endR,
      half + Math.sin(a) * endR
    );
    ctx.stroke();
  }

  // Subtle rim tint & waxy mottling
  const s = { v: 3321 };
  for (let i = 0; i < 90; i++) {
    const x = seededRand(s) * size;
    const y = seededRand(s) * size;
    const r = 3 + seededRand(s) * 12;
    ctx.fillStyle =
      seededRand(s) > 0.5
        ? 'rgba(155, 200, 128, 0.06)'
        : 'rgba(28, 52, 30, 0.08)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Tiny center stem spot
  ctx.fillStyle = '#97bf7a';
  ctx.beginPath();
  ctx.arc(half, half, 5, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createKoiPatternTexture(
  variety: KoiVariety,
  seed: number
): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const s = { v: seed };

  if (variety === 'yamabuki') {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#f7c948');
    g.addColorStop(0.5, '#ffe07d');
    g.addColorStop(1, '#e8a82e');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  } else if (variety === 'showa') {
    ctx.fillStyle = '#f28b3b';
    ctx.fillRect(0, 0, w, h);
  } else {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#f4efe6');
    g.addColorStop(0.5, '#fffdf9');
    g.addColorStop(1, '#efe7da');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  // Subtle pearlescent dorsal scale lattice
  ctx.strokeStyle =
    variety === 'yamabuki'
      ? 'rgba(196, 128, 12, 0.22)'
      : 'rgba(180, 165, 148, 0.16)';
  ctx.lineWidth = 1;
  for (let row = 0; row < 10; row++) {
    for (let col = 0; col < 18; col++) {
      const x = col * 15 + (row % 2) * 7.5;
      const y = row * 13;
      ctx.beginPath();
      ctx.arc(x, y, 7, -Math.PI * 0.45, Math.PI * 0.45);
      ctx.stroke();
    }
  }

  const drawBlob = (
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    color: string,
    rot = 0
  ) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  if (variety === 'kohaku') {
    const red = '#e63e28';
    drawBlob(w * 0.25, h * 0.5, 36 + seededRand(s) * 18, 30, red, (seededRand(s) - 0.5) * 0.5);
    drawBlob(w * 0.56, h * 0.44 + (seededRand(s) - 0.5) * 16, 44, 34, red, (seededRand(s) - 0.5) * 0.6);
    drawBlob(w * 0.8, h * 0.56, 26, 24, '#d9331e', 0.3);
  } else if (variety === 'sanke') {
    const verm = '#ea4c28';
    drawBlob(w * 0.24, h * 0.48, 30, 26, verm, -0.2);
    drawBlob(w * 0.58, h * 0.52, 38, 28, verm, 0.25);
    drawBlob(w * 0.78, h * 0.45, 22, 20, verm, -0.35);
    // Sumi ink spots
    for (let i = 0; i < 6; i++) {
      drawBlob(
        w * (0.2 + seededRand(s) * 0.65),
        h * (0.22 + seededRand(s) * 0.56),
        8 + seededRand(s) * 11,
        6 + seededRand(s) * 8,
        '#1b1c20',
        seededRand(s) * Math.PI
      );
    }
  } else if (variety === 'showa') {
    // Ivory flashes & deep sumi saddles
    drawBlob(w * 0.3, h * 0.38, 28, 20, '#fff7ec', 0.2);
    drawBlob(w * 0.66, h * 0.6, 26, 18, '#fff7ec', -0.2);
    drawBlob(w * 0.42, h * 0.5, 32, 38, '#17191f', 0.15);
    drawBlob(w * 0.74, h * 0.48, 24, 32, '#17191f', -0.2);
    drawBlob(w * 0.18, h * 0.52, 16, 20, '#1c1f26', 0.4);
  } else {
    // Subtle platinum shimmer band along Yamabuki spine
    const shine = ctx.createLinearGradient(0, h * 0.3, 0, h * 0.7);
    shine.addColorStop(0, 'rgba(255,250,210,0)');
    shine.addColorStop(0.5, 'rgba(255,250,210,0.42)');
    shine.addColorStop(1, 'rgba(255,250,210,0)');
    ctx.fillStyle = shine;
    ctx.fillRect(0, h * 0.28, w, h * 0.44);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createMapleLeafGeometry(): THREE.ShapeGeometry {
  const s = new THREE.Shape();
  // Stylized delicate 5-lobed Japanese maple leaf
  const pts: Array<[number, number]> = [
    [0.0, -0.18],
    [0.06, -0.05],
    [0.24, -0.11],
    [0.14, -0.01],
    [0.31, 0.08],
    [0.12, 0.09],
    [0.16, 0.27],
    [0.05, 0.14],
    [0.0, 0.34],
    [-0.05, 0.14],
    [-0.16, 0.27],
    [-0.12, 0.09],
    [-0.31, 0.08],
    [-0.14, -0.01],
    [-0.24, -0.11],
    [-0.06, -0.05],
  ];
  pts.forEach(([x, y], i) => {
    if (i === 0) s.moveTo(x, y);
    else s.lineTo(x, y);
  });
  s.closePath();
  const geo = new THREE.ShapeGeometry(s);
  geo.rotateX(-Math.PI / 2);
  return geo;
}

function createLotusPadGeometry(radius: number): THREE.BufferGeometry {
  const geo = new THREE.CircleGeometry(radius, 36, 0.18, Math.PI * 2 - 0.36);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x, z) / radius;
    const angle = Math.atan2(z, x);
    // Gentle cupped profile + delicate edge undulation
    const y = Math.pow(r, 2.2) * 0.045 + Math.sin(angle * 7) * 0.008 * r;
    pos.setY(i, y);
  }
  geo.computeVertexNormals();
  return geo;
}

function createSoftShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 32, 4, 64, 32, 54);
  grad.addColorStop(0, 'rgba(6, 12, 16, 0.42)');
  grad.addColorStop(0.55, 'rgba(6, 12, 16, 0.18)');
  grad.addColorStop(1, 'rgba(6, 12, 16, 0)');
  ctx.fillStyle = grad;
  ctx.scale(1, 0.5);
  ctx.beginPath();
  ctx.arc(64, 64, 58, 0, Math.PI * 2);
  ctx.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function createGlowDotTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  grad.addColorStop(0.35, 'rgba(255, 240, 200, 0.65)');
  grad.addColorStop(1, 'rgba(255, 230, 160, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

interface KoiAgent {
  root: THREE.Group;
  shadow: THREE.Mesh;
  segTorso1: THREE.Group;
  segTorso2: THREE.Group;
  segTailBase: THREE.Group;
  tailFan: THREE.Mesh;
  pecLeft: THREE.Mesh;
  pecRight: THREE.Mesh;
  x: number;
  z: number;
  y: number;
  heading: number;
  speed: number;
  baseSpeed: number;
  phase: number;
  scale: number;
  wanderTimer: number;
  turnTarget: number;
  excited: number;
}

interface PelletItem {
  mesh: THREE.Mesh;
  active: boolean;
  x: number;
  z: number;
  vx: number;
  vz: number;
  life: number;
  bobPhase: number;
}

interface LotusPadItem {
  group: THREE.Group;
  baseX: number;
  baseZ: number;
  radius: number;
  phase: number;
  baseRotY: number;
}

interface MapleLeafItem {
  mesh: THREE.Mesh;
  orbitR: number;
  angle: number;
  speed: number;
  spin: number;
  bobPhase: number;
}

interface RippleSlot {
  x: number;
  z: number;
  age: number;
  strength: number;
}

const KoiPondScene = forwardRef<SceneHandle, SceneProps>(
  function KoiPondScene(
    { values, paused, muted, onCanvasThemeChange },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    const moodRef = useRef<PondMood>(normalizeMood(values.pondMood));
    const koiCountRef = useRef<number>(clampKoiCount(values.koiCount));
    const autoRippleRef = useRef<boolean>(values.autoRipple !== false);
    const pausedRef = useRef<boolean>(paused);
    const mutedRef = useRef<boolean>(muted);

    const apiRef = useRef<{
      applyMood: (mood: PondMood) => void;
      applyKoiCount: (count: number) => void;
      feedCenter: () => void;
      reset: () => void;
      setPaused: (p: boolean) => void;
      setMuted: (m: boolean) => void;
      captureFrame: () => string | null;
    } | null>(null);

    useEffect(() => {
      onCanvasThemeChange?.('dark');
    }, [onCanvasThemeChange]);

    useEffect(() => {
      const m = normalizeMood(values.pondMood);
      moodRef.current = m;
      apiRef.current?.applyMood(m);
    }, [values.pondMood]);

    useEffect(() => {
      const c = clampKoiCount(values.koiCount);
      koiCountRef.current = c;
      apiRef.current?.applyKoiCount(c);
    }, [values.koiCount]);

    useEffect(() => {
      autoRippleRef.current = values.autoRipple !== false;
    }, [values.autoRipple]);

    useEffect(() => {
      pausedRef.current = paused;
      apiRef.current?.setPaused(paused);
    }, [paused]);

    useEffect(() => {
      mutedRef.current = muted;
      apiRef.current?.setMuted(muted);
    }, [muted]);

    useImperativeHandle(
      ref,
      () => ({
        reset: () => apiRef.current?.reset(),
        setPaused: (p: boolean) => {
          pausedRef.current = p;
          apiRef.current?.setPaused(p);
        },
        setMuted: (m: boolean) => {
          mutedRef.current = m;
          apiRef.current?.setMuted(m);
        },
        captureFrame: () => apiRef.current?.captureFrame() ?? null,
        triggerAction: (key: string) => {
          if (key === 'feedKoi') {
            apiRef.current?.feedCenter();
          }
        },
      }),
      []
    );

    useEffect(() => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;

      const renderer = createDioramaRenderer(canvas, {
        shadows: true,
        exposure: MOOD_PRESETS[moodRef.current].exposure,
      });

      const scene = new THREE.Scene();
      const initPreset = MOOD_PRESETS[moodRef.current];
      scene.background = createGradientBackdropTexture(
        initPreset.bgTop,
        initPreset.bgBottom,
        initPreset.bgMid
      );
      scene.fog = new THREE.FogExp2(initPreset.fogColor, initPreset.fogDensity);
      const envTex = createSoftStudioEnv(renderer, 'cool');
      scene.environment = envTex;

      const camera = new THREE.PerspectiveCamera(38, 16 / 9, 0.2, 80);
      const defaultCamPos = new THREE.Vector3(0.85, 11.4, 13.4);
      const defaultTarget = new THREE.Vector3(-0.35, -0.05, 0.15);
      camera.position.copy(defaultCamPos);

      const composer = createDioramaComposer(renderer, scene, camera, {
        strength: 0.22,
        radius: 0.4,
        threshold: 0.88,
      });

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.target.copy(defaultTarget);
      controls.enableDamping = true;
      controls.dampingFactor = 0.06;
      controls.minDistance = 5.4;
      controls.maxDistance = 20.5;
      controls.maxPolarAngle = Math.PI * 0.455;
      controls.minPolarAngle = 0.2;
      controls.update();

      const sound = new DioramaSound();
      sound.setMuted(mutedRef.current);

      // Lights
      const hemiLight = new THREE.HemisphereLight(
        initPreset.hemiSky,
        initPreset.hemiGround,
        initPreset.hemiIntensity
      );
      scene.add(hemiLight);

      const sunLight = new THREE.DirectionalLight(
        initPreset.sunColor,
        initPreset.sunIntensity
      );
      sunLight.position.set(...initPreset.sunPos);
      sunLight.castShadow = true;
      sunLight.shadow.mapSize.set(1024, 1024);
      sunLight.shadow.camera.near = 2;
      sunLight.shadow.camera.far = 30;
      const shExtent = 8.4;
      sunLight.shadow.camera.left = -shExtent;
      sunLight.shadow.camera.right = shExtent;
      sunLight.shadow.camera.top = shExtent;
      sunLight.shadow.camera.bottom = -shExtent;
      sunLight.shadow.bias = -0.0005;
      scene.add(sunLight);

      const rimLight = new THREE.DirectionalLight(
        initPreset.rimColor,
        initPreset.rimIntensity
      );
      rimLight.position.set(-7.5, 5.2, -6.5);
      scene.add(rimLight);

      // Outer dark slate table plinth
      const slateTex = createGrainTexture(256, '#232830', 14);
      slateTex.repeat.set(6, 6);
      const slateMat = new THREE.MeshStandardMaterial({
        map: slateTex,
        color: 0x3b414c,
        roughness: 0.88,
        metalness: 0.06,
      });

      // Outer apron with hole for the pond basin
      const apronOuter = new THREE.Shape();
      apronOuter.absarc(0, 0, 24, 0, Math.PI * 2, false);
      const pondHole = createPondShape(0.05, 84);
      apronOuter.holes.push(pondHole);
      const apronGeo = new THREE.ShapeGeometry(apronOuter, 48);
      apronGeo.rotateX(-Math.PI / 2);
      const apronMesh = new THREE.Mesh(apronGeo, slateMat);
      apronMesh.position.y = 0.08;
      apronMesh.receiveShadow = true;
      scene.add(apronMesh);

      // Recessed inner basin wall skirt
      const wallWallPts: number[] = [];
      const wallUvs: number[] = [];
      const wallSegs = 96;
      const topY = 0.28;
      for (let i = 0; i <= wallSegs; i++) {
        const t = (i / wallSegs) * Math.PI * 2;
        const r = pondRadiusAt(t) + 0.04;
        const x = Math.cos(t) * r;
        const z = Math.sin(t) * r;
        const xIn = Math.cos(t) * (r - 0.14);
        const zIn = Math.sin(t) * (r - 0.14);
        wallWallPts.push(x, topY, z, xIn, POND_DEPTH - 0.06, zIn);
        wallUvs.push(i / wallSegs, 1, i / wallSegs, 0);
      }
      const wallIndices: number[] = [];
      for (let i = 0; i < wallSegs; i++) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        wallIndices.push(a, c, b, b, c, d);
      }
      const wallGeo = new THREE.BufferGeometry();
      wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(wallWallPts, 3));
      wallGeo.setAttribute('uv', new THREE.Float32BufferAttribute(wallUvs, 2));
      wallGeo.setIndex(wallIndices);
      wallGeo.computeVertexNormals();
      const wallMat = new THREE.MeshStandardMaterial({
        color: 0x202728,
        roughness: 0.92,
        metalness: 0.05,
        side: THREE.DoubleSide,
      });
      const wallMesh = new THREE.Mesh(wallGeo, wallMat);
      scene.add(wallMesh);

      // Submerged pebbled pond bed with animated GLSL caustics
      const pebbleTex = createPebbleBedTexture(512);
      const bedShape = createPondShape(-0.22, 84);
      const bedGeo = new THREE.ShapeGeometry(bedShape, 36);
      bedGeo.rotateX(-Math.PI / 2);
      // Map UVs neatly to world XZ so pebbles have uniform scale
      const bedPos = bedGeo.attributes.position as THREE.BufferAttribute;
      const bedUv = bedGeo.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < bedPos.count; i++) {
        bedUv.setXY(
          i,
          bedPos.getX(i) * 0.12 + 0.5,
          bedPos.getZ(i) * 0.12 + 0.5
        );
      }

      const rippleUniforms: THREE.Vector4[] = Array.from(
        { length: MAX_RIPPLES },
        () => new THREE.Vector4(0, 0, 99, 0)
      );

      const bedUniforms = {
        uTime: { value: 0 },
        uPebbleMap: { value: pebbleTex },
        uCausticColor: { value: initPreset.causticColor.clone() },
        uCausticStrength: { value: initPreset.causticStrength },
        uBedTint: { value: initPreset.bedTint.clone() },
        uDeepColor: { value: initPreset.waterDeep.clone() },
      };

      const bedMat = new THREE.ShaderMaterial({
        uniforms: bedUniforms,
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vWorldPos;
          void main() {
            vUv = uv;
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vWorldPos = wp.xyz;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform sampler2D uPebbleMap;
          uniform vec3 uCausticColor;
          uniform float uCausticStrength;
          uniform vec3 uBedTint;
          uniform vec3 uDeepColor;
          varying vec2 vUv;
          varying vec3 vWorldPos;

          float causticPattern(vec2 p, float t) {
            vec2 a = p * 1.15 + vec2(t * 0.22, -t * 0.16);
            vec2 b = p * 1.38 + vec2(-t * 0.19, t * 0.24);
            float w1 = sin(a.x * 2.4 + sin(a.y * 2.1 + t * 0.7)) * cos(a.y * 2.2 - cos(a.x * 1.9 - t * 0.5));
            float w2 = sin(b.x * 2.8 - cos(b.y * 2.4 - t * 0.6)) * cos(b.y * 2.6 + sin(b.x * 2.3 + t * 0.8));
            float ridge = 1.0 - abs(w1 + w2) * 0.82;
            return pow(clamp(ridge, 0.0, 1.0), 4.2);
          }

          void main() {
            vec2 p = vWorldPos.xz;
            vec3 stone = texture2D(uPebbleMap, vUv * 2.2).rgb * uBedTint;

            // Dual-layer animated underwater caustics
            float c1 = causticPattern(p * 0.58, uTime);
            float c2 = causticPattern(p * 0.82 + vec2(3.1, -1.7), -uTime * 0.85);
            float c = clamp(c1 * 0.75 + c2 * 0.6, 0.0, 1.0);

            // Soft radial ambient occlusion near rim stones
            float r = length(p);
            float edgeAO = smoothstep(5.55, 3.3, r);
            vec3 base = mix(uDeepColor * 0.52, stone, edgeAO * 0.78 + 0.22);

            // Absorb light slightly with depth
            vec3 submerged = mix(uDeepColor, base, 0.68);
            vec3 col = submerged + uCausticColor * c * uCausticStrength * (0.45 + edgeAO * 0.55);

            gl_FragColor = vec4(col, 1.0);
          }
        `,
      });
      const bedMesh = new THREE.Mesh(bedGeo, bedMat);
      bedMesh.position.y = POND_DEPTH;
      scene.add(bedMesh);

      // Scatter a few smooth 3D submerged river rocks on the pond bed for depth parallax
      const randS = { v: 2026 };
      const stoneGrain = createGrainTexture(128, '#555853', 18);
      const subStoneMat = new THREE.MeshStandardMaterial({
        map: stoneGrain,
        color: 0x565952,
        roughness: 0.76,
        metalness: 0.05,
      });
      const subStoneGeo = new THREE.DodecahedronGeometry(0.45, 2);
      const sPos = subStoneGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < sPos.count; i++) {
        const vx = sPos.getX(i);
        const vy = sPos.getY(i);
        const vz = sPos.getZ(i);
        const n = 1 + Math.sin(vx * 5.2 + vz * 4.1) * 0.1 + Math.cos(vy * 6.0) * 0.08;
        sPos.setXYZ(i, vx * n, vy * 0.55 * n, vz * n);
      }
      subStoneGeo.computeVertexNormals();

      for (let i = 0; i < 14; i++) {
        const a = seededRand(randS) * Math.PI * 2;
        const rr = 0.8 + seededRand(randS) * 3.85;
        const m = new THREE.Mesh(subStoneGeo, subStoneMat);
        const sc = 0.45 + seededRand(randS) * 0.85;
        m.scale.set(sc * (0.8 + seededRand(randS) * 0.5), sc * 0.75, sc);
        m.position.set(Math.cos(a) * rr, POND_DEPTH + 0.08 * sc, Math.sin(a) * rr);
        m.rotation.y = seededRand(randS) * Math.PI * 2;
        scene.add(m);
      }

      // Sculpted dark mossy river-stone rim border
      const cobbleMaps = createPBRMaterialMaps('stone-cobble', { repeatX: 2, repeatY: 2 });
      const rimMatDark = new THREE.MeshStandardMaterial({
        map: cobbleMaps.map,
        normalMap: cobbleMaps.normalMap,
        normalScale: new THREE.Vector2(0.8, 0.8),
        roughnessMap: cobbleMaps.roughnessMap,
        color: 0x5c6266,
        roughness: 1.0,
        metalness: 0.04,
      });
      const rimMatMid = new THREE.MeshStandardMaterial({
        map: cobbleMaps.map,
        normalMap: cobbleMaps.normalMap,
        normalScale: new THREE.Vector2(0.8, 0.8),
        roughnessMap: cobbleMaps.roughnessMap,
        color: 0x707672,
        roughness: 1.0,
        metalness: 0.04,
      });
      const mossMat = new THREE.MeshStandardMaterial({
        color: 0x42663a,
        roughness: 0.96,
        metalness: 0.0,
      });

      const makeRockGeometry = (seedVal: number, flatY = 0.6) => {
        const geo = new THREE.IcosahedronGeometry(0.65, 2);
        const p = geo.attributes.position as THREE.BufferAttribute;
        for (let i = 0; i < p.count; i++) {
          const x = p.getX(i);
          const y = p.getY(i);
          const z = p.getZ(i);
          const w =
            1 +
            0.14 * Math.sin(x * 3.7 + seedVal) +
            0.11 * Math.cos(z * 4.3 - seedVal * 0.7) +
            0.09 * Math.sin(y * 4.8 + x * 2.1);
          p.setXYZ(i, x * w, y * flatY * w, z * w);
        }
        geo.computeVertexNormals();
        return geo;
      };

      const rockGeos = [
        makeRockGeometry(1.1, 0.56),
        makeRockGeometry(2.7, 0.64),
        makeRockGeometry(4.3, 0.5),
      ];
      const mossCapGeo = new THREE.SphereGeometry(0.32, 12, 8);
      mossCapGeo.scale(1.1, 0.3, 0.95);

      const deckAngle = -0.34;
      const rimCount = 46;
      for (let i = 0; i < rimCount; i++) {
        const a = (i / rimCount) * Math.PI * 2 + (seededRand(randS) - 0.5) * 0.04;
        // Leave clear opening at back-right pond edge for the cedar viewing deck
        let aDiff = a - deckAngle;
        while (aDiff > Math.PI) aDiff -= Math.PI * 2;
        while (aDiff < -Math.PI) aDiff += Math.PI * 2;
        if (Math.abs(aDiff) < 0.22) continue;
        const r = pondRadiusAt(a) + 0.12 + (seededRand(randS) - 0.5) * 0.24;
        const geo = rockGeos[i % rockGeos.length];
        const rock = new THREE.Mesh(geo, i % 2 === 0 ? rimMatDark : rimMatMid);
        const sx = 0.92 + seededRand(randS) * 0.65;
        const sy = 0.62 + seededRand(randS) * 0.62;
        const sz = 0.85 + seededRand(randS) * 0.55;
        rock.scale.set(sx, sy, sz);
        rock.position.set(
          Math.cos(a) * r,
          0.08 + sy * 0.12,
          Math.sin(a) * r
        );
        rock.rotation.set(
          (seededRand(randS) - 0.5) * 0.22,
          a + Math.PI * 0.5 + (seededRand(randS) - 0.5) * 0.5,
          (seededRand(randS) - 0.5) * 0.2
        );
        rock.castShadow = true;
        rock.receiveShadow = true;
        scene.add(rock);

        if (seededRand(randS) > 0.56) {
          const moss = new THREE.Mesh(mossCapGeo, mossMat);
          moss.position.set(
            rock.position.x + (seededRand(randS) - 0.5) * 0.16,
            rock.position.y + sy * 0.28,
            rock.position.z + (seededRand(randS) - 0.5) * 0.16
          );
          moss.scale.set(
            0.7 + seededRand(randS) * 0.9,
            0.75 + seededRand(randS) * 0.6,
            0.7 + seededRand(randS) * 0.8
          );
          moss.rotation.y = seededRand(randS) * Math.PI * 2;
          moss.receiveShadow = true;
          scene.add(moss);
        }
      }

      // Hero boulder cluster (back-left)
      const heroPositions: Array<[number, number, number, number, number]> = [
        [-4.55, 0.52, -3.55, 1.85, 1.45],
        [-3.65, 0.34, -4.35, 1.35, 1.05],
        [-5.15, 0.3, -2.65, 1.2, 0.95],
      ];
      heroPositions.forEach(([hx, hy, hz, scXZ, scY], idx) => {
        const b = new THREE.Mesh(rockGeos[idx % rockGeos.length], rimMatDark);
        b.scale.set(scXZ, scY, scXZ * 0.88);
        b.position.set(hx, hy, hz);
        b.rotation.y = idx * 1.4 + 0.5;
        b.castShadow = true;
        b.receiveShadow = true;
        scene.add(b);

        const m = new THREE.Mesh(mossCapGeo, mossMat);
        m.position.set(hx + 0.08, hy + scY * 0.34, hz + 0.06);
        m.scale.set(scXZ * 0.72, 0.85, scXZ * 0.6);
        m.receiveShadow = true;
        scene.add(m);
      });

      // Miniature fern tufts beside back-left boulders
      const fernMat = new THREE.MeshStandardMaterial({
        color: 0x3b6e39,
        roughness: 0.78,
        side: THREE.DoubleSide,
      });
      const frondShape = new THREE.Shape();
      frondShape.moveTo(0, 0);
      frondShape.quadraticCurveTo(0.11, 0.35, 0.02, 0.85);
      frondShape.quadraticCurveTo(-0.08, 0.35, 0, 0);
      const frondGeo = new THREE.ShapeGeometry(frondShape, 6);
      const fernLocations: Array<[number, number, number]> = [
        [-3.95, 0.48, -3.85],
        [-4.92, 0.36, -3.02],
        [4.5, 0.32, -3.55],
      ];
      fernLocations.forEach(([fx, fy, fz], fi) => {
        const fg = new THREE.Group();
        fg.position.set(fx, fy, fz);
        const fronds = 7;
        for (let k = 0; k < fronds; k++) {
          const fm = new THREE.Mesh(frondGeo, fernMat);
          const ang = (k / fronds) * Math.PI * 2 + fi * 0.7;
          fm.rotation.y = ang;
          fm.rotation.x = 0.62 + (k % 3) * 0.14;
          fm.scale.setScalar(0.85 + (k % 2) * 0.28);
          fm.castShadow = true;
          fg.add(fm);
        }
        scene.add(fg);
      });

      // Japanese Yukimi-dōrō stone lantern (back-right ledge)
      const lanternGroup = new THREE.Group();
      lanternGroup.position.set(4.1, 0.18, -3.55);
      lanternGroup.rotation.y = -0.58;
      const lStoneMat = new THREE.MeshStandardMaterial({
        map: cobbleMaps.map,
        normalMap: cobbleMaps.normalMap,
        normalScale: new THREE.Vector2(0.82, 0.82),
        roughnessMap: cobbleMaps.roughnessMap,
        color: 0x8d9088,
        roughness: 1.0,
        metalness: 0.04,
      });
      // Base pedestal legs (3 gentle legs)
      for (let i = 0; i < 3; i++) {
        const la = (i / 3) * Math.PI * 2;
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.15, 0.44, 8), lStoneMat);
        leg.position.set(Math.cos(la) * 0.28, 0.22, Math.sin(la) * 0.28);
        leg.rotation.z = -Math.cos(la) * 0.18;
        leg.rotation.x = Math.sin(la) * 0.18;
        leg.castShadow = true;
        leg.receiveShadow = true;
        lanternGroup.add(leg);
      }
      // Mid platform
      const lBase = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.34, 0.14, 6), lStoneMat);
      lBase.position.y = 0.48;
      lBase.castShadow = true;
      lBase.receiveShadow = true;
      lanternGroup.add(lBase);
      // Glowing paper core
      const lanternCoreMat = new THREE.MeshStandardMaterial({
        color: 0xfff0c4,
        emissive: 0xffb347,
        emissiveIntensity:
          moodRef.current === 'moonlight' ? 2.6 : moodRef.current === 'autumn' ? 2.1 : 1.6,
        roughness: 0.4,
        toneMapped: false,
      });
      const lCore = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.34, 6), lanternCoreMat);
      lCore.position.y = 0.72;
      lanternGroup.add(lCore);
      // Corner pillars
      for (let i = 0; i < 6; i++) {
        const pa = (i / 6) * Math.PI * 2;
        const p = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.36, 6), lStoneMat);
        p.position.set(Math.cos(pa) * 0.23, 0.72, Math.sin(pa) * 0.23);
        p.castShadow = true;
        lanternGroup.add(p);
      }
      // Broad curved umbrella roof
      const lRoof = new THREE.Mesh(new THREE.ConeGeometry(0.76, 0.36, 6), lStoneMat);
      lRoof.position.y = 1.07;
      lRoof.castShadow = true;
      lRoof.receiveShadow = true;
      lanternGroup.add(lRoof);
      // Finial knob (hōju)
      const lFinial = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), lStoneMat);
      lFinial.scale.set(1, 1.25, 1);
      lFinial.position.y = 1.3;
      lanternGroup.add(lFinial);
      scene.add(lanternGroup);

      const lanternLight = new THREE.PointLight(0xffb454, initPreset.lanternIntensity, 7.5, 1.6);
      lanternLight.position.set(4.1, 0.92, -3.55);
      scene.add(lanternLight);

      // Serene flat cedar viewing deck (engawa) tucked cleanly at back-right pond edge
      const deckRadius = pondRadiusAt(deckAngle) + 0.42;
      const deckX = Math.cos(deckAngle) * deckRadius;
      const deckZ = Math.sin(deckAngle) * deckRadius;
      const deckGroup = new THREE.Group();
      deckGroup.position.set(deckX, 0, deckZ);
      deckGroup.rotation.y = Math.atan2(-deckX, -deckZ); // local +Z faces pond center (0, 0)

      const cedarMat = new THREE.MeshStandardMaterial({
        color: 0x8a5d3b,
        roughness: 0.78,
        metalness: 0.04,
      });
      const darkBeamMat = new THREE.MeshStandardMaterial({
        color: 0x4b3322,
        roughness: 0.86,
        metalness: 0.04,
      });
      const cushionMat = new THREE.MeshStandardMaterial({
        color: 0xc29c74,
        roughness: 0.92,
        metalness: 0.0,
      });

      // Support beams resting firmly into the slate apron (y = 0.08)
      for (const bx of [-0.72, 0.72]) {
        const beam = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 1.32), darkBeamMat);
        beam.position.set(bx, 0.14, -0.05);
        beam.castShadow = true;
        beam.receiveShadow = true;
        deckGroup.add(beam);
      }

      // Slatted cedar deck planks (top surface y = 0.26, local Z in [-0.75, +0.75])
      const plankCount = 7;
      const plankDepth = 1.5 / plankCount;
      for (let i = 0; i < plankCount; i++) {
        const plank = new THREE.Mesh(
          new THREE.BoxGeometry(1.92, 0.045, plankDepth - 0.022),
          cedarMat
        );
        plank.position.set(0, 0.2375, -0.75 + plankDepth * (i + 0.5));
        plank.castShadow = true;
        plank.receiveShadow = true;
        deckGroup.add(plank);
      }

      // Mossy corner stone accent flanking the deck's rear edge
      const stepStone = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.08, 0.42), rimMatMid);
      stepStone.position.set(0, 0.11, -0.98);
      stepStone.castShadow = true;
      stepStone.receiveShadow = true;
      deckGroup.add(stepStone);

      // Woven zabuton cushion pad (top y = 0.305)
      const cushion = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.045, 0.42), cushionMat);
      cushion.position.set(0, 0.2825, 0.52);
      cushion.castShadow = true;
      cushion.receiveShadow = true;
      deckGroup.add(cushion);

      // Pondside Viewer seated calmly facing the koi pond
      const viewerScale = 0.92;
      const pondViewer = createMiniPerson({
        id: 'pond-viewer',
        label: 'Pondside Viewer',
        pose: 'sit-chill',
        scale: viewerScale,
        outfitColor: '#4e6c78',
        pantsColor: '#2d3b44',
        scarfColor: '#d8b498',
        hairStyle: 'bun',
      });
      // Thigh underside sits flush on cushion top (y = 0.305); legs hang cleanly past front edge (z = 0.75)
      pondViewer.group.position.set(0, 0.305 - 0.12 * viewerScale, 0.65);
      deckGroup.add(pondViewer.group);

      scene.add(deckGroup);

      // Subtle translucent reflective top water surface with ripples GLSL shader
      const waterShape = createPondShape(0.0, 96);
      const waterGeo = new THREE.ShapeGeometry(waterShape, 48);
      waterGeo.rotateX(-Math.PI / 2);

      const waterUniforms = {
        uTime: { value: 0 },
        uShallowColor: { value: initPreset.waterShallow.clone() },
        uDeepColor: { value: initPreset.waterDeep.clone() },
        uReflectSky: { value: initPreset.reflectSky.clone() },
        uSpecColor: { value: initPreset.specColor.clone() },
        uSpecIntensity: { value: initPreset.specIntensity },
        uMoonGlow: { value: initPreset.moonGlow },
        uSunDir: { value: new THREE.Vector3(...initPreset.sunPos).normalize() },
        uRipples: { value: rippleUniforms },
        uLanternPos: { value: new THREE.Vector3(4.1, 0.92, -3.55) },
        uLanternGlow: { value: initPreset.lanternIntensity * 0.2 },
      };

      const waterMat = new THREE.ShaderMaterial({
        uniforms: waterUniforms,
        transparent: true,
        depthWrite: false,
        vertexShader: /* glsl */ `
          uniform float uTime;
          varying vec3 vWorldPos;
          void main() {
            vec4 wp = modelMatrix * vec4(position, 1.0);
            float w = sin(wp.x * 1.45 + uTime * 1.1) * cos(wp.z * 1.25 - uTime * 0.9) * 0.012;
            wp.y += w;
            vWorldPos = wp.xyz;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform vec3 uShallowColor;
          uniform vec3 uDeepColor;
          uniform vec3 uReflectSky;
          uniform vec3 uSpecColor;
          uniform float uSpecIntensity;
          uniform float uMoonGlow;
          uniform vec3 uSunDir;
          uniform vec4 uRipples[${MAX_RIPPLES}];
          uniform vec3 uLanternPos;
          uniform float uLanternGlow;
          varying vec3 vWorldPos;

          void main() {
            vec2 p = vWorldPos.xz;

            // Base subtle ambient capillary wave gradient
            vec2 grad = vec2(
              cos(p.x * 2.1 + uTime * 1.3) * 0.032 + sin(p.y * 2.9 - uTime * 1.1) * 0.02,
              -sin(p.y * 2.2 - uTime * 1.15) * 0.032 + cos(p.x * 2.7 + uTime * 1.0) * 0.02
            );

            // Expanding concentric ripple rings
            float ringHighlight = 0.0;
            for (int i = 0; i < ${MAX_RIPPLES}; i++) {
              vec4 rip = uRipples[i];
              float age = rip.z;
              float strength = rip.w;
              if (strength <= 0.001 || age > 3.6) continue;
              vec2 dvec = p - rip.xy;
              float dist = length(dvec);
              float front = age * 1.45;
              float delta = dist - front;
              float fade = pow(max(0.0, 1.0 - age / 3.6), 1.65) * strength;
              // Crisp dual-crest concentric wave packet
              float wave = sin(delta * 11.5) * exp(-delta * delta * 6.5) * fade;
              float innerEcho = sin((delta + 0.36) * 10.0) * exp(-(delta + 0.36) * (delta + 0.36) * 9.0) * fade * 0.42;
              float totalW = wave + innerEcho;
              vec2 dir = dist > 0.0001 ? dvec / dist : vec2(0.0);
              grad += dir * totalW * 0.38;
              ringHighlight += max(0.0, wave) * 0.55 + max(0.0, innerEcho) * 0.35;
            }

            vec3 N = normalize(vec3(-grad.x, 1.0, -grad.y));
            vec3 V = normalize(cameraPosition - vWorldPos);
            float ndotv = max(dot(N, V), 0.0);
            float fresnel = pow(1.0 - ndotv, 3.0);

            // Depth-tinted clear water absorption
            float r = length(p);
            float edge = smoothstep(5.45, 3.4, r);
            vec3 tint = mix(uDeepColor, uShallowColor, 0.35 + edge * 0.35);

            // Crisp specular sunlight / moonlight glint
            vec3 H = normalize(uSunDir + V);
            float spec = pow(max(dot(N, H), 0.0), 72.0) * uSpecIntensity;
            float broadSpec = pow(max(dot(N, H), 0.0), 16.0) * uSpecIntensity * 0.16;

            // Soft moon reflection shimmer on water in moonlight mode
            float moonDisc = 0.0;
            if (uMoonGlow > 0.01) {
              vec2 mp = p - vec2(-1.45, -1.95);
              float mDist = length(mp + grad * 0.75);
              moonDisc = smoothstep(1.28, 0.32, mDist) * 0.45 + smoothstep(2.4, 0.5, mDist) * 0.16;
              moonDisc *= uMoonGlow;
            }

            // Warm lantern water reflection near the stone lantern
            vec3 lVec = uLanternPos - vWorldPos;
            float lDist = length(lVec.xz);
            float lRefl = exp(-lDist * lDist * 0.22) * uLanternGlow * (0.65 + grad.x * 2.0);
            lRefl = max(0.0, lRefl);

            vec3 col = mix(tint, uReflectSky, fresnel * 0.56);
            col += uSpecColor * (spec * 1.65 + broadSpec);
            col += vec3(0.86, 0.93, 1.0) * moonDisc;
            col += vec3(1.0, 0.72, 0.34) * lRefl * 0.48;
            col += mix(uReflectSky, uSpecColor, 0.65) * ringHighlight * 0.42;

            // Keep center crystal-clear so koi & pebbles shine through
            float alpha = clamp(0.24 + fresnel * 0.42 + (1.0 - edge) * 0.14 + ringHighlight * 0.28 + moonDisc * 0.22, 0.22, 0.76);
            gl_FragColor = vec4(col, alpha);
          }
        `,
      });

      const waterMesh = new THREE.Mesh(waterGeo, waterMat);
      waterMesh.position.y = WATER_Y;
      waterMesh.renderOrder = 2;
      scene.add(waterMesh);

      // Invisible pick plane for clicking to toss food pellets
      const pickPlane = new THREE.Mesh(
        new THREE.CircleGeometry(BASE_RADIUS + 0.2, 48).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ visible: false })
      );
      pickPlane.position.y = WATER_Y + 0.01;
      scene.add(pickPlane);

      // Floating jade lotus pads & blush-pink blossoms
      const padTex = createLotusPadTexture(256);
      const padMat = new THREE.MeshStandardMaterial({
        map: padTex,
        roughness: 0.52,
        metalness: 0.04,
        side: THREE.DoubleSide,
      });

      const lotusPads: LotusPadItem[] = [];
      const padSpecs: Array<[number, number, number, number]> = [
        [-2.55, -2.15, 0.76, 0.4],
        [-3.45, -1.25, 0.58, 2.2],
        [-1.65, -2.95, 0.54, 1.4],
        [-2.95, 1.75, 0.68, -0.7],
        [-2.05, 2.65, 0.5, 1.1],
        [2.75, -1.9, 0.66, 3.8],
        [3.35, -0.88, 0.52, 0.9],
        [2.5, 2.45, 0.62, -1.8],
        [1.55, 3.1, 0.46, 2.8],
      ];

      padSpecs.forEach(([px, pz, pr, rotY], i) => {
        const grp = new THREE.Group();
        const mesh = new THREE.Mesh(createLotusPadGeometry(pr), padMat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        grp.add(mesh);
        grp.position.set(px, WATER_Y + 0.025, pz);
        grp.rotation.y = rotY;
        scene.add(grp);
        lotusPads.push({
          group: grp,
          baseX: px,
          baseZ: pz,
          radius: pr,
          phase: i * 1.15,
          baseRotY: rotY,
        });
      });

      // Helper to build delicate blush-pink lotus blossom
      const petalShape = new THREE.Shape();
      petalShape.moveTo(0, 0);
      petalShape.quadraticCurveTo(0.16, 0.14, 0.08, 0.36);
      petalShape.quadraticCurveTo(0, 0.45, 0, 0.46);
      petalShape.quadraticCurveTo(0, 0.45, -0.08, 0.36);
      petalShape.quadraticCurveTo(-0.16, 0.14, 0, 0);
      const petalGeo = new THREE.ShapeGeometry(petalShape, 8);
      const pPos = petalGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pPos.count; i++) {
        const py = pPos.getY(i);
        pPos.setZ(i, Math.pow(py / 0.46, 1.8) * 0.11);
      }
      petalGeo.computeVertexNormals();

      const outerPetalMat = new THREE.MeshStandardMaterial({
        color: 0xf7bfd0,
        roughness: 0.42,
        metalness: 0.02,
        side: THREE.DoubleSide,
      });
      const innerPetalMat = new THREE.MeshStandardMaterial({
        color: 0xffd9e5,
        roughness: 0.38,
        metalness: 0.02,
        side: THREE.DoubleSide,
      });
      const stamenMat = new THREE.MeshStandardMaterial({
        color: 0xf7ca48,
        roughness: 0.55,
      });

      const addLotusFlower = (padIdx: number, offsetX: number, offsetZ: number, scale: number, open = true) => {
        const flower = new THREE.Group();
        const outerCount = 8;
        for (let k = 0; k < outerCount; k++) {
          const pm = new THREE.Mesh(petalGeo, outerPetalMat);
          pm.rotation.order = 'YXZ';
          pm.rotation.y = (k / outerCount) * Math.PI * 2;
          pm.rotation.x = open ? 1.05 : 0.48;
          pm.castShadow = true;
          flower.add(pm);
        }
        const innerCount = 6;
        for (let k = 0; k < innerCount; k++) {
          const pm = new THREE.Mesh(petalGeo, innerPetalMat);
          pm.rotation.order = 'YXZ';
          pm.rotation.y = (k / innerCount) * Math.PI * 2 + 0.32;
          pm.rotation.x = open ? 0.62 : 0.25;
          pm.scale.setScalar(0.8);
          pm.castShadow = true;
          flower.add(pm);
        }
        if (open) {
          const center = new THREE.Mesh(new THREE.SphereGeometry(0.085, 10, 8), stamenMat);
          center.scale.set(1, 0.55, 1);
          center.position.y = 0.09;
          flower.add(center);
        }
        flower.scale.setScalar(scale);
        flower.position.set(offsetX, 0.03, offsetZ);
        lotusPads[padIdx].group.add(flower);
      };

      addLotusFlower(0, 0.22, -0.1, 1.05, true);
      addLotusFlower(3, -0.18, 0.22, 0.92, true);
      addLotusFlower(5, 0.14, 0.18, 0.88, true);
      addLotusFlower(7, -0.1, -0.15, 0.72, false);

      // Autumn crimson maple leaves (visible in 'autumn' mood)
      const mapleGeo = createMapleLeafGeometry();
      const mapleColors = [0xc93524, 0xdc5a2b, 0xa8241d, 0xe27b32, 0xb53c21];
      const mapleGroup = new THREE.Group();
      mapleGroup.visible = initPreset.showMaple;
      scene.add(mapleGroup);
      const mapleLeaves: MapleLeafItem[] = [];
      for (let i = 0; i < 14; i++) {
        const mMat = new THREE.MeshStandardMaterial({
          color: mapleColors[i % mapleColors.length],
          roughness: 0.62,
          side: THREE.DoubleSide,
        });
        const leaf = new THREE.Mesh(mapleGeo, mMat);
        const orbitR = 1.05 + seededRand(randS) * 3.5;
        const angle = seededRand(randS) * Math.PI * 2;
        leaf.scale.setScalar(0.8 + seededRand(randS) * 0.65);
        leaf.position.set(Math.cos(angle) * orbitR, WATER_Y + 0.022, Math.sin(angle) * orbitR);
        leaf.rotation.y = seededRand(randS) * Math.PI * 2;
        mapleGroup.add(leaf);
        mapleLeaves.push({
          mesh: leaf,
          orbitR,
          angle,
          speed: 0.015 + seededRand(randS) * 0.025,
          spin: (seededRand(randS) - 0.5) * 0.18,
          bobPhase: seededRand(randS) * Math.PI * 2,
        });
      }

      // Build articulated Koi fish pool (MAX_KOI = 11)
      const koiVarieties: KoiVariety[] = [
        'kohaku',
        'yamabuki',
        'sanke',
        'showa',
        'kohaku',
        'sanke',
        'yamabuki',
        'showa',
        'kohaku',
        'sanke',
        'yamabuki',
      ];
      const finMat = new THREE.MeshStandardMaterial({
        color: 0xfef8ef,
        roughness: 0.32,
        transparent: true,
        opacity: 0.62,
        side: THREE.DoubleSide,
      });
      const goldFinMat = new THREE.MeshStandardMaterial({
        color: 0xffe49e,
        roughness: 0.3,
        transparent: true,
        opacity: 0.65,
        side: THREE.DoubleSide,
      });
      const eyeMat = new THREE.MeshStandardMaterial({
        color: 0x111318,
        roughness: 0.15,
        metalness: 0.2,
      });
      const shadowTex = createSoftShadowTexture();
      const shadowMat = new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        depthWrite: false,
        opacity: 0.72,
      });
      const shadowGeo = new THREE.PlaneGeometry(1.15, 0.56);
      shadowGeo.rotateX(-Math.PI / 2);

      // Shared fin geometries
      const tailShape = new THREE.Shape();
      tailShape.moveTo(0, 0);
      tailShape.quadraticCurveTo(-0.22, 0.22, -0.44, 0.28);
      tailShape.quadraticCurveTo(-0.32, 0.06, -0.32, 0);
      tailShape.quadraticCurveTo(-0.32, -0.06, -0.44, -0.28);
      tailShape.quadraticCurveTo(-0.22, -0.22, 0, 0);
      const tailGeo = new THREE.ShapeGeometry(tailShape, 8);

      const pecShape = new THREE.Shape();
      pecShape.moveTo(0, 0);
      pecShape.quadraticCurveTo(-0.08, 0.24, -0.26, 0.3);
      pecShape.quadraticCurveTo(-0.24, 0.1, -0.14, 0);
      pecShape.closePath();
      const pecGeo = new THREE.ShapeGeometry(pecShape, 8);
      pecGeo.rotateX(-Math.PI / 2);

      const dorsalShape = new THREE.Shape();
      dorsalShape.moveTo(0.18, 0);
      dorsalShape.quadraticCurveTo(0.0, 0.14, -0.22, 0.09);
      dorsalShape.lineTo(-0.22, 0);
      dorsalShape.closePath();
      const dorsalGeo = new THREE.ShapeGeometry(dorsalShape, 6);

      const koiAgents: KoiAgent[] = [];
      for (let i = 0; i < MAX_KOI; i++) {
        const variety = koiVarieties[i];
        const tex = createKoiPatternTexture(variety, 500 + i * 173);
        const bodyMat = new THREE.MeshStandardMaterial({
          map: tex,
          roughness: 0.26,
          metalness: variety === 'yamabuki' ? 0.22 : 0.06,
        });
        const fMat = variety === 'yamabuki' ? goldFinMat : finMat;

        const root = new THREE.Group();

        // Head & front shoulders (faces +X locally)
        const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.145, 16, 12), bodyMat);
        headMesh.scale.set(1.55, 0.68, 0.92);
        headMesh.position.set(0.24, 0, 0);
        headMesh.castShadow = true;
        root.add(headMesh);

        // Eyes
        const eyeGeo = new THREE.SphereGeometry(0.022, 8, 6);
        const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
        eyeL.position.set(0.36, 0.032, 0.088);
        const eyeR = new THREE.Mesh(eyeGeo, eyeMat);
        eyeR.position.set(0.36, 0.032, -0.088);
        root.add(eyeL, eyeR);

        // Pectoral fins (left/right)
        const pecLeft = new THREE.Mesh(pecGeo, fMat);
        pecLeft.position.set(0.16, -0.02, 0.11);
        pecLeft.rotation.y = -0.35;
        root.add(pecLeft);

        const pecRight = new THREE.Mesh(pecGeo, fMat);
        pecRight.scale.z = -1;
        pecRight.position.set(0.16, -0.02, -0.11);
        pecRight.rotation.y = 0.35;
        root.add(pecRight);

        // Torso Segment 1
        const segTorso1 = new THREE.Group();
        segTorso1.position.set(0.06, 0, 0);
        const t1Mesh = new THREE.Mesh(new THREE.SphereGeometry(0.14, 14, 10), bodyMat);
        t1Mesh.scale.set(1.45, 0.68, 0.86);
        t1Mesh.position.set(-0.08, 0, 0);
        t1Mesh.castShadow = true;
        segTorso1.add(t1Mesh);

        const dorsal = new THREE.Mesh(dorsalGeo, fMat);
        dorsal.position.set(-0.06, 0.075, 0);
        segTorso1.add(dorsal);
        root.add(segTorso1);

        // Torso Segment 2
        const segTorso2 = new THREE.Group();
        segTorso2.position.set(-0.22, 0, 0);
        const t2Mesh = new THREE.Mesh(new THREE.SphereGeometry(0.105, 12, 10), bodyMat);
        t2Mesh.scale.set(1.5, 0.68, 0.72);
        t2Mesh.position.set(-0.08, 0, 0);
        t2Mesh.castShadow = true;
        segTorso2.add(t2Mesh);
        segTorso1.add(segTorso2);

        // Tail Peduncle
        const segTailBase = new THREE.Group();
        segTailBase.position.set(-0.2, 0, 0);
        const tbMesh = new THREE.Mesh(new THREE.SphereGeometry(0.066, 10, 8), bodyMat);
        tbMesh.scale.set(1.45, 0.72, 0.56);
        tbMesh.position.set(-0.06, 0, 0);
        segTailBase.add(tbMesh);

        // Flowing translucent tail fan
        const tailFan = new THREE.Mesh(tailGeo, fMat);
        tailFan.position.set(-0.11, 0, 0);
        segTailBase.add(tailFan);
        segTorso2.add(segTailBase);

        // Soft cast shadow onto pond bed
        const shadow = new THREE.Mesh(shadowGeo, shadowMat);
        shadow.position.y = POND_DEPTH + 0.03;
        shadow.renderOrder = 0;
        scene.add(shadow);

        const ang = (i / MAX_KOI) * Math.PI * 2 + 0.3;
        const rad = 1.2 + (i % 3) * 0.95;
        const scale = 0.88 + (i % 4) * 0.12;
        root.scale.setScalar(scale);
        root.position.set(Math.cos(ang) * rad, -0.22 - (i % 3) * 0.08, Math.sin(ang) * rad);
        root.rotation.y = -(ang + Math.PI * 0.5);
        root.visible = i < koiCountRef.current;
        shadow.visible = i < koiCountRef.current;
        scene.add(root);

        koiAgents.push({
          root,
          shadow,
          segTorso1,
          segTorso2,
          segTailBase,
          tailFan,
          pecLeft,
          pecRight,
          x: root.position.x,
          z: root.position.z,
          y: root.position.y,
          heading: ang + Math.PI * 0.5,
          speed: 0.78 + seededRand(randS) * 0.25,
          baseSpeed: 0.72 + seededRand(randS) * 0.28,
          phase: seededRand(randS) * Math.PI * 2,
          scale,
          wanderTimer: 1 + seededRand(randS) * 3,
          turnTarget: 0,
          excited: 0,
        });
      }

      // Food pellet pool
      const pelletGeo = new THREE.SphereGeometry(0.062, 10, 8);
      pelletGeo.scale(1.1, 0.72, 1.0);
      const pelletMat = new THREE.MeshStandardMaterial({
        color: 0xa36c3d,
        roughness: 0.72,
      });
      const pellets: PelletItem[] = [];
      for (let i = 0; i < MAX_PELLETS; i++) {
        const pm = new THREE.Mesh(pelletGeo, pelletMat);
        pm.visible = false;
        pm.castShadow = true;
        scene.add(pm);
        pellets.push({
          mesh: pm,
          active: false,
          x: 0,
          z: 0,
          vx: 0,
          vz: 0,
          life: 0,
          bobPhase: i * 0.9,
        });
      }

      // Ambient drifting motes / moonlight fireflies
      const moteCount = 46;
      const motePositions = new Float32Array(moteCount * 3);
      const motePhases = new Float32Array(moteCount);
      for (let i = 0; i < moteCount; i++) {
        const a = seededRand(randS) * Math.PI * 2;
        const r = Math.sqrt(seededRand(randS)) * 5.2;
        motePositions[i * 3] = Math.cos(a) * r;
        motePositions[i * 3 + 1] = 0.28 + seededRand(randS) * 2.2;
        motePositions[i * 3 + 2] = Math.sin(a) * r;
        motePhases[i] = seededRand(randS) * Math.PI * 2;
      }
      const moteGeo = new THREE.BufferGeometry();
      moteGeo.setAttribute('position', new THREE.BufferAttribute(motePositions, 3));
      const glowTex = createGlowDotTexture();
      const moteMat = new THREE.PointsMaterial({
        map: glowTex,
        color: initPreset.moteColor,
        size: initPreset.moteGlow ? 0.24 : 0.14,
        transparent: true,
        opacity: initPreset.moteOpacity,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const motes = new THREE.Points(moteGeo, moteMat);
      scene.add(motes);

      // Ripple manager
      const ripples: RippleSlot[] = Array.from({ length: MAX_RIPPLES }, () => ({
        x: 0,
        z: 0,
        age: 99,
        strength: 0,
      }));
      let rippleCursor = 0;

      const spawnRipple = (x: number, z: number, strength = 1.0) => {
        const slot = ripples[rippleCursor];
        slot.x = x;
        slot.z = z;
        slot.age = 0;
        slot.strength = strength;
        rippleCursor = (rippleCursor + 1) % MAX_RIPPLES;
      };

      const tossFoodAt = (tx: number, tz: number, playAudio = true) => {
        const count = 4 + Math.floor(Math.random() * 3); // 4-6 pellets
        let spawned = 0;
        for (let i = 0; i < count; i++) {
          const slot = pellets.find((p) => !p.active);
          if (!slot) break;
          const a = Math.random() * Math.PI * 2;
          const spread = 0.08 + Math.random() * 0.48;
          const px = tx + Math.cos(a) * spread;
          const pz = tz + Math.sin(a) * spread;
          if (!isInsidePond(px, pz, 0.65)) continue;
          slot.active = true;
          slot.x = px;
          slot.z = pz;
          slot.vx = Math.cos(a) * (0.08 + Math.random() * 0.12);
          slot.vz = Math.sin(a) * (0.08 + Math.random() * 0.12);
          slot.life = 28;
          slot.mesh.position.set(px, WATER_Y + 0.025, pz);
          slot.mesh.visible = true;
          spawnRipple(px, pz, 0.85);
          spawned++;
        }
        if (spawned > 0) {
          pondViewer.triggerGesture();
          if (playAudio && !mutedRef.current) {
            sound.playWaterPlop();
          }
        }
      };

      const feedCenter = () => {
        const a = Math.random() * Math.PI * 2;
        const r = 0.25 + Math.random() * 0.95;
        tossFoodAt(Math.cos(a) * r, Math.sin(a) * r, true);
      };

      const applyMood = (mood: PondMood) => {
        const p = MOOD_PRESETS[mood];
        if (scene.background instanceof THREE.Texture) {
          scene.background.dispose();
        }
        scene.background = createGradientBackdropTexture(p.bgTop, p.bgBottom, p.bgMid);
        if (scene.fog instanceof THREE.FogExp2) {
          scene.fog.color.setHex(p.fogColor);
          scene.fog.density = p.fogDensity;
        }
        sunLight.color.setHex(p.sunColor);
        sunLight.intensity = p.sunIntensity;
        sunLight.position.set(...p.sunPos);
        hemiLight.color.setHex(p.hemiSky);
        hemiLight.groundColor.setHex(p.hemiGround);
        hemiLight.intensity = p.hemiIntensity;
        rimLight.color.setHex(p.rimColor);
        rimLight.intensity = p.rimIntensity;
        lanternLight.intensity = p.lanternIntensity;
        lanternCoreMat.emissiveIntensity = mood === 'moonlight' ? 2.6 : mood === 'autumn' ? 2.1 : 1.6;

        bedUniforms.uCausticColor.value.copy(p.causticColor);
        bedUniforms.uCausticStrength.value = p.causticStrength;
        bedUniforms.uBedTint.value.copy(p.bedTint);
        bedUniforms.uDeepColor.value.copy(p.waterDeep);

        waterUniforms.uShallowColor.value.copy(p.waterShallow);
        waterUniforms.uDeepColor.value.copy(p.waterDeep);
        waterUniforms.uReflectSky.value.copy(p.reflectSky);
        waterUniforms.uSpecColor.value.copy(p.specColor);
        waterUniforms.uSpecIntensity.value = p.specIntensity;
        waterUniforms.uMoonGlow.value = p.moonGlow;
        waterUniforms.uSunDir.value.set(...p.sunPos).normalize();
        waterUniforms.uLanternGlow.value = p.lanternIntensity * 0.22;

        moteMat.color.setHex(p.moteColor);
        moteMat.size = p.moteGlow ? 0.24 : 0.14;
        moteMat.opacity = p.moteOpacity;

        mapleGroup.visible = p.showMaple;
        renderer.toneMappingExposure = p.exposure;
      };

      const applyKoiCount = (count: number) => {
        for (let i = 0; i < MAX_KOI; i++) {
          const vis = i < count;
          koiAgents[i].root.visible = vis;
          koiAgents[i].shadow.visible = vis;
        }
      };

      // Pointer click-to-feed detection (short left click < 5px)
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      let downX = 0;
      let downY = 0;
      let downButton = -1;

      const onPointerDown = (e: PointerEvent) => {
        downX = e.clientX;
        downY = e.clientY;
        downButton = e.button;
      };

      const onPointerUp = (e: PointerEvent) => {
        if (downButton !== 0) return;
        const dist = Math.hypot(e.clientX - downX, e.clientY - downY);
        if (dist >= 5) return;
        const rect = canvas.getBoundingClientRect();
        pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const hitsViewer = raycaster.intersectObject(pondViewer.group, true);
        if (hitsViewer.length > 0 && hitsViewer[0].object.userData.interactive === 'mini-person') {
          pondViewer.triggerReact();
          sound.playPersonGreet(0);
          return;
        }
        const hits = raycaster.intersectObject(pickPlane, false);
        if (hits.length > 0) {
          const pt = hits[0].point;
          if (isInsidePond(pt.x, pt.z, 0.55)) {
            tossFoodAt(pt.x, pt.z, true);
          }
        }
      };

      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('pointerup', onPointerUp);

      // Resize handling
      const updateSize = () => {
        resizeDioramaRenderer(
          renderer,
          camera,
          container.clientWidth,
          container.clientHeight
        );
        composer.resize(container.clientWidth, container.clientHeight);
      };
      updateSize();
      const ro = new ResizeObserver(updateSize);
      ro.observe(container);

      // Animation loop
      let simTime = 0;
      let autoRippleTimer = 1.2;
      let rafId = 0;
      let lastTs = 0;
      let disposed = false;

      const renderOnce = () => {
        controls.update();
        composer.render();
      };

      const step = (dt: number) => {
        simTime += dt;
        pondViewer.update(dt, simTime);
        bedUniforms.uTime.value = simTime;
        waterUniforms.uTime.value = simTime;

        // Ambient droplet ripples
        if (autoRippleRef.current) {
          autoRippleTimer -= dt;
          if (autoRippleTimer <= 0) {
            autoRippleTimer = 1.35 + Math.random() * 1.45;
            const a = Math.random() * Math.PI * 2;
            const rr = 0.6 + Math.random() * 3.6;
            spawnRipple(Math.cos(a) * rr, Math.sin(a) * rr, 0.58 + Math.random() * 0.25);
          }
        }

        // Update ripples
        for (let i = 0; i < MAX_RIPPLES; i++) {
          const r = ripples[i];
          if (r.age < 10) r.age += dt;
          rippleUniforms[i].set(r.x, r.z, r.age, r.strength);
        }

        // Update lantern gentle candle flicker
        const baseLantern = MOOD_PRESETS[moodRef.current].lanternIntensity;
        lanternLight.intensity =
          baseLantern * (0.94 + Math.sin(simTime * 5.2) * 0.04 + Math.sin(simTime * 11.7) * 0.025);

        // Update lotus pads gently bobbing
        for (let i = 0; i < lotusPads.length; i++) {
          const pad = lotusPads[i];
          pad.group.position.y = WATER_Y + 0.024 + Math.sin(simTime * 1.15 + pad.phase) * 0.011;
          pad.group.rotation.z = Math.sin(simTime * 0.8 + pad.phase) * 0.024;
          pad.group.rotation.x = Math.cos(simTime * 0.72 + pad.phase * 0.9) * 0.022;
        }

        // Update drifting autumn maple leaves
        if (mapleGroup.visible) {
          for (let i = 0; i < mapleLeaves.length; i++) {
            const lf = mapleLeaves[i];
            lf.angle += lf.speed * dt;
            lf.mesh.position.x = Math.cos(lf.angle) * lf.orbitR;
            lf.mesh.position.z = Math.sin(lf.angle) * lf.orbitR;
            lf.mesh.position.y = WATER_Y + 0.022 + Math.sin(simTime * 1.4 + lf.bobPhase) * 0.009;
            lf.mesh.rotation.y += lf.spin * dt;
          }
        }

        // Update floating food pellets
        for (let i = 0; i < MAX_PELLETS; i++) {
          const p = pellets[i];
          if (!p.active) continue;
          p.life -= dt;
          p.x += p.vx * dt;
          p.z += p.vz * dt;
          p.vx *= Math.pow(0.18, dt);
          p.vz *= Math.pow(0.18, dt);
          if (!isInsidePond(p.x, p.z, 0.55) || p.life <= 0) {
            p.active = false;
            p.mesh.visible = false;
            continue;
          }
          p.mesh.position.set(p.x, WATER_Y + 0.022 + Math.sin(simTime * 2.8 + p.bobPhase) * 0.01, p.z);
        }

        // Update articulated Koi swimming
        const activeCount = koiCountRef.current;
        for (let i = 0; i < activeCount; i++) {
          const k = koiAgents[i];
          k.excited = Math.max(0, k.excited - dt * 0.8);

          // Look for nearest active food pellet
          let bestIdx = -1;
          let bestDist = 5.4;
          for (let pIdx = 0; pIdx < MAX_PELLETS; pIdx++) {
            const pel = pellets[pIdx];
            if (!pel.active) continue;
            const d = Math.hypot(pel.x - k.x, pel.z - k.z);
            if (d < bestDist) {
              bestDist = d;
              bestIdx = pIdx;
            }
          }

          let desiredTurn = k.turnTarget;
          let targetSpeed = k.baseSpeed;
          let targetY = -0.22 - (i % 3) * 0.08;

          if (bestIdx >= 0) {
            const pel = pellets[bestIdx];
            const toPel = Math.atan2(pel.z - k.z, pel.x - k.x);
            let diff = toPel - k.heading;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            desiredTurn = THREE.MathUtils.clamp(diff * 2.8, -2.8, 2.8);
            targetSpeed = k.baseSpeed * (bestDist > 0.7 ? 1.85 : 1.25);
            targetY = -0.14;
            k.excited = Math.max(k.excited, 0.55);

            if (bestDist < 0.36) {
              // Nibble pellet!
              pel.active = false;
              pel.mesh.visible = false;
              spawnRipple(pel.x, pel.z, 0.92);
              k.excited = 1.0;
              if (!mutedRef.current && Math.random() < 0.55) {
                sound.playWaterPlop();
              }
            }
          } else {
            // Peaceful meandering wander
            k.wanderTimer -= dt;
            if (k.wanderTimer <= 0) {
              k.wanderTimer = 1.6 + Math.random() * 2.6;
              k.turnTarget = (Math.random() - 0.5) * 0.95;
            }
            // Gentle inner boundary steering
            const distFromCenter = Math.hypot(k.x, k.z);
            const curAngle = Math.atan2(k.z, k.x);
            const maxR = pondRadiusAt(curAngle) - 1.18;
            if (distFromCenter > maxR) {
              const inward = Math.atan2(-k.z, -k.x);
              let diff = inward - k.heading;
              while (diff > Math.PI) diff -= Math.PI * 2;
              while (diff < -Math.PI) diff += Math.PI * 2;
              desiredTurn = THREE.MathUtils.clamp(diff * 2.4, -2.2, 2.2);
            }
          }

          // Soft separation from neighbor koi
          let sepX = 0;
          let sepZ = 0;
          for (let j = 0; j < activeCount; j++) {
            if (i === j) continue;
            const o = koiAgents[j];
            const dx = k.x - o.x;
            const dz = k.z - o.z;
            const d = Math.hypot(dx, dz);
            if (d > 0.01 && d < 1.15) {
              const push = (1.15 - d) / 1.15;
              sepX += (dx / d) * push;
              sepZ += (dz / d) * push;
            }
          }
          if (Math.hypot(sepX, sepZ) > 0.05) {
            const away = Math.atan2(sepZ, sepX);
            let diff = away - k.heading;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            desiredTurn += THREE.MathUtils.clamp(diff * 1.15, -1.2, 1.2);
          }

          k.heading += desiredTurn * dt;
          k.speed = THREE.MathUtils.lerp(k.speed, targetSpeed, dt * 3.0);
          k.x += Math.cos(k.heading) * k.speed * dt;
          k.z += Math.sin(k.heading) * k.speed * dt;
          k.y = THREE.MathUtils.lerp(k.y, targetY, dt * 2.5);

          // Hard safety clamp inside pond
          const rNow = Math.hypot(k.x, k.z);
          const aNow = Math.atan2(k.z, k.x);
          const safeR = pondRadiusAt(aNow) - 0.72;
          if (rNow > safeR) {
            k.x = Math.cos(aNow) * safeR;
            k.z = Math.sin(aNow) * safeR;
          }

          k.root.position.set(k.x, k.y, k.z);
          k.root.rotation.y = -k.heading;

          // Sinusoidal S-curve articulation scaled by swim speed & turn
          const swimFreq = 4.2 + k.speed * 3.6 + k.excited * 2.5;
          k.phase += swimFreq * dt;
          const bendAmp = 0.14 + k.excited * 0.06;
          const curveBias = THREE.MathUtils.clamp(desiredTurn * 0.12, -0.22, 0.22);

          k.segTorso1.rotation.y = Math.sin(k.phase) * bendAmp + curveBias;
          k.segTorso2.rotation.y = Math.sin(k.phase - 0.95) * (bendAmp * 1.45) + curveBias * 0.9;
          k.segTailBase.rotation.y = Math.sin(k.phase - 1.9) * (bendAmp * 1.95) + curveBias * 0.75;
          k.tailFan.rotation.y = Math.sin(k.phase - 2.6) * (bendAmp * 1.3);

          // Delicate pectoral fin sculling
          const pecFlap = Math.sin(k.phase * 0.65) * 0.24;
          k.pecLeft.rotation.y = -0.35 + pecFlap;
          k.pecRight.rotation.y = 0.35 - pecFlap;

          // Subtle projected shadow on pond bed
          k.shadow.position.set(k.x - 0.18, POND_DEPTH + 0.032, k.z - 0.14);
          k.shadow.rotation.y = -k.heading;
          k.shadow.scale.setScalar(k.scale * 0.98);
        }

        // Ambient drifting motes / fireflies
        const mp = moteGeo.attributes.position as THREE.BufferAttribute;
        for (let i = 0; i < moteCount; i++) {
          const ph = motePhases[i];
          const py = mp.getY(i) + Math.sin(simTime * 0.9 + ph) * 0.0028;
          const px = mp.getX(i) + Math.cos(simTime * 0.45 + ph) * 0.0022;
          mp.setXY(i, px, py);
        }
        mp.needsUpdate = true;
      };

      const animate = (ts: number) => {
        if (disposed || pausedRef.current) {
          rafId = 0;
          return;
        }
        const dt = lastTs === 0 ? 0.016 : Math.min(0.033, Math.max(0.001, (ts - lastTs) / 1000));
        lastTs = ts;
        step(dt);
        renderOnce();
        rafId = requestAnimationFrame(animate);
      };

      const startLoop = () => {
        if (disposed || rafId !== 0 || pausedRef.current) return;
        lastTs = 0;
        rafId = requestAnimationFrame(animate);
      };

      const stopLoop = () => {
        if (rafId !== 0) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      };

      const reset = () => {
        camera.position.copy(defaultCamPos);
        controls.target.copy(defaultTarget);
        controls.update();
        for (let i = 0; i < MAX_PELLETS; i++) {
          pellets[i].active = false;
          pellets[i].mesh.visible = false;
        }
        for (let i = 0; i < MAX_KOI; i++) {
          const ang = (i / MAX_KOI) * Math.PI * 2 + 0.3;
          const rad = 1.2 + (i % 3) * 0.95;
          koiAgents[i].x = Math.cos(ang) * rad;
          koiAgents[i].z = Math.sin(ang) * rad;
          koiAgents[i].heading = ang + Math.PI * 0.5;
          koiAgents[i].excited = 0;
        }
        spawnRipple(0, 0, 1.0);
        renderOnce();
      };

      apiRef.current = {
        applyMood,
        applyKoiCount,
        feedCenter,
        reset,
        setPaused: (p: boolean) => {
          if (p) {
            stopLoop();
            renderOnce();
          } else {
            startLoop();
          }
        },
        setMuted: (m: boolean) => sound.setMuted(m),
        captureFrame: () => composer.captureFrame(),
      };

      // Initial render so frame 0 is lush even if paused
      spawnRipple(-0.6, 0.4, 0.72);
      spawnRipple(1.2, -0.7, 0.55);
      step(0.016);
      renderOnce();
      if (!pausedRef.current) startLoop();

      return () => {
        disposed = true;
        stopLoop();
        apiRef.current = null;
        ro.disconnect();
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointerup', onPointerUp);
        controls.dispose();
        cobbleMaps.dispose();
        composer.dispose();
        sound.dispose();
        disposeThreeScene(scene, renderer);
      };
    }, []);

    return (
      <div
        ref={containerRef}
        style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}
      >
        <canvas
          ref={canvasRef}
          style={{ display: 'block', width: '100%', height: '100%', cursor: 'pointer' }}
        />
      </div>
    );
  }
);

export default KoiPondScene;
