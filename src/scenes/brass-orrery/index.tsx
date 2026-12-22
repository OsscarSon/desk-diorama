import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { SceneHandle, SceneProps } from '../../types/scene';
import {
  createDioramaRenderer,
  createSoftStudioEnv,
  createWoodTexture,
  disposeThreeScene,
  resizeDioramaRenderer,
} from '../../utils/threeHelpers';
import { createDioramaComposer } from '../../utils/postFX';
import { createPBRMaterialMaps } from '../../utils/pbrTextures';
import { DioramaSound } from '../../utils/sound';

let rapierInitPromise: Promise<typeof RAPIER> | null = null;
function ensureRapier(): Promise<typeof RAPIER> {
  if (!rapierInitPromise) {
    rapierInitPromise = RAPIER.init()
      .then(() => RAPIER)
      .catch((err) => {
        rapierInitPromise = null;
        throw err;
      });
  }
  return rapierInitPromise;
}

type OrrerySkin = 'classic-brass' | 'glass-wind';
type BlastPhase = 'intact' | 'fuse' | 'blasted' | 'reassembling';

interface OrreryBlastBody {
  id: string;
  obj: THREE.Object3D;
  dir: THREE.Vector3;
  impulse: number;
  halfHeight: number;
  density: number;
  groupBits: number;
  rb: RAPIER.RigidBody | null;
  prevVy: number;
  prevSpeed: number;
  buildColliders: (rapier: typeof RAPIER, world: RAPIER.World, rb: RAPIER.RigidBody) => void;
  getRestPose: (e: number, outPos: THREE.Vector3, outQuat: THREE.Quaternion) => void;
}

interface PlanetSpec {
  id: string;
  name: string;
  enName: string;
  orbitR: number;
  radius: number;
  speedRatio: number; // relative to Earth = 1
  initialAngle: number;
  classicColor: string;
  glassColor: string;
  armBaseY: number;
  explodeLift: number;
  hasMoon?: boolean;
  hasRings?: boolean;
  textureKind: 'mercury' | 'venus' | 'earth' | 'mars' | 'jupiter' | 'saturn';
  // J2000.0 heliocentric mean ecliptic longitude elements (degrees)
  j2000L0: number;
  meanMotionDegPerDay: number;
  periodLabel: string;
  distanceAu: string;
  note: string;
}

interface CelestialCardInfo {
  id: string;
  name: string;
  enName: string;
  periodLabel: string;
  distanceAu: string;
  note: string;
}

const SUN_INFO: CelestialCardInfo = {
  id: 'sun',
  name: '太阳',
  enName: 'Sun',
  periodLabel: '自转约 25.4 天',
  distanceAu: '0.00 AU（中心恒星）',
  note: '占据太阳系 99.86% 的质量，以引力与辐射主宰着所有行星的轨道节律。',
};

const PLANET_SPECS: PlanetSpec[] = [
  {
    id: 'mercury',
    name: '水星',
    enName: 'Mercury',
    orbitR: 1.02,
    radius: 0.13,
    speedRatio: 2.35,
    initialAngle: 0.4,
    classicColor: '#a69e94',
    glassColor: '#e2d7c5',
    armBaseY: 0.88,
    explodeLift: 0.95,
    textureKind: 'mercury',
    j2000L0: 252.2509,
    meanMotionDegPerDay: 4.09233445,
    periodLabel: '88.0 天',
    distanceAu: '0.39 AU',
    note: '距太阳最近的岩石行星，表面布满撞击坑，昼夜温差超过 600℃。',
  },
  {
    id: 'venus',
    name: '金星',
    enName: 'Venus',
    orbitR: 1.48,
    radius: 0.19,
    speedRatio: 1.55,
    initialAngle: 2.1,
    classicColor: '#d9b982',
    glassColor: '#f5d99d',
    armBaseY: 0.78,
    explodeLift: 1.45,
    textureKind: 'venus',
    j2000L0: 181.9798,
    meanMotionDegPerDay: 1.60213034,
    periodLabel: '224.7 天',
    distanceAu: '0.72 AU',
    note: '裹挟浓密硫酸云层与失控温室效应，是夜空中除月亮外最亮的天体。',
  },
  {
    id: 'earth',
    name: '地球',
    enName: 'Earth',
    orbitR: 2.02,
    radius: 0.22,
    speedRatio: 1.0,
    initialAngle: 3.7,
    classicColor: '#3b73a8',
    glassColor: '#76c5f0',
    armBaseY: 0.68,
    explodeLift: 1.98,
    hasMoon: true,
    textureKind: 'earth',
    j2000L0: 100.4665,
    meanMotionDegPerDay: 0.98564736,
    periodLabel: '365.25 天',
    distanceAu: '1.00 AU',
    note: '液态海洋与恰到好处的磁场保护，让它成为已知唯一孕育生命的蓝色星球。',
  },
  {
    id: 'mars',
    name: '火星',
    enName: 'Mars',
    orbitR: 2.52,
    radius: 0.165,
    speedRatio: 0.68,
    initialAngle: 5.2,
    classicColor: '#b55c3c',
    glassColor: '#f09473',
    armBaseY: 0.58,
    explodeLift: 2.5,
    textureKind: 'mars',
    j2000L0: 355.433,
    meanMotionDegPerDay: 0.52403295,
    periodLabel: '687.0 天',
    distanceAu: '1.52 AU',
    note: '氧化铁沙尘赋予它赤红面貌，并矗立着太阳系最高的奥林匹斯山。',
  },
  {
    id: 'jupiter',
    name: '木星',
    enName: 'Jupiter',
    orbitR: 3.22,
    radius: 0.36,
    speedRatio: 0.36,
    initialAngle: 1.25,
    classicColor: '#c9a67d',
    glassColor: '#f2ca99',
    armBaseY: 0.46,
    explodeLift: 3.08,
    textureKind: 'jupiter',
    j2000L0: 34.3515,
    meanMotionDegPerDay: 0.08309121,
    periodLabel: '11.86 年',
    distanceAu: '5.20 AU',
    note: '太阳系最大的气态巨行星，持续数世纪的大红斑风暴横跨其南半球。',
  },
  {
    id: 'saturn',
    name: '土星',
    enName: 'Saturn',
    orbitR: 3.98,
    radius: 0.29,
    speedRatio: 0.22,
    initialAngle: 4.35,
    classicColor: '#d4be8e',
    glassColor: '#f7e5b7',
    armBaseY: 0.34,
    explodeLift: 3.68,
    hasRings: true,
    textureKind: 'saturn',
    j2000L0: 50.0774,
    meanMotionDegPerDay: 0.03345965,
    periodLabel: '29.46 年',
    distanceAu: '9.54 AU',
    note: '由亿万冰晶与岩石碎片编织而成的壮丽行星环，是太阳系最典雅的剪影。',
  },
];

const BODY_INFO_MAP: Record<string, CelestialCardInfo> = {
  sun: SUN_INFO,
  ...Object.fromEntries(
    PLANET_SPECS.map((p) => [
      p.id,
      {
        id: p.id,
        name: p.name,
        enName: p.enName,
        periodLabel: p.periodLabel,
        distanceAu: p.distanceAu,
        note: p.note,
      },
    ])
  ),
};

function getJulianDaysSinceJ2000(date: Date): number {
  return (date.getTime() - Date.UTC(2000, 0, 1, 12, 0, 0)) / 86400000;
}

function normalizeRadians(angle: number): number {
  const twoPi = Math.PI * 2;
  return ((angle % twoPi) + twoPi) % twoPi;
}

function formatDateYMD(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const DEFAULT_CAM_POS = new THREE.Vector3(7.9, 6.2, 9.9);
const DEFAULT_CAM_TARGET = new THREE.Vector3(-0.35, 0.45, 0);

function createStudyBackdropTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(256, 200, 30, 256, 260, 370);
  grad.addColorStop(0, '#2a241f');
  grad.addColorStop(0.5, '#171517');
  grad.addColorStop(1, '#0d0c0f');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createEngravedDegreeRingTexture(size = 1024): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;

  ctx.fillStyle = '#c9a155';
  ctx.fillRect(0, 0, size, size);

  // Subtle concentric lathe brushing
  for (let r = 340; r < 510; r += 2) {
    ctx.strokeStyle = r % 4 === 0 ? 'rgba(255,238,195,0.14)' : 'rgba(65,45,15,0.12)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(c, c, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Engraved border circles
  ctx.strokeStyle = '#3a2910';
  ctx.lineWidth = 4;
  for (const r of [c * 0.96, c * 0.88, c * 0.78]) {
    ctx.beginPath();
    ctx.arc(c, c, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Degree tick marks
  for (let deg = 0; deg < 360; deg++) {
    const a = (deg * Math.PI) / 180;
    const isMajor = deg % 30 === 0;
    const isMid = deg % 10 === 0;
    const isFive = deg % 5 === 0;
    const rOuter = c * 0.955;
    const rInner = isMajor
      ? c * 0.885
      : isMid
        ? c * 0.905
        : isFive
          ? c * 0.922
          : c * 0.935;
    ctx.strokeStyle = isMajor ? '#241808' : '#3d2b12';
    ctx.lineWidth = isMajor ? 4 : isMid ? 2.5 : 1.2;
    ctx.beginPath();
    ctx.moveTo(c + Math.cos(a) * rInner, c + Math.sin(a) * rInner);
    ctx.lineTo(c + Math.cos(a) * rOuter, c + Math.sin(a) * rOuter);
    ctx.stroke();
  }

  // Classical zodiac & seasonal inscriptions
  const zodiac = [
    'ARIES', 'TAURUS', 'GEMINI', 'CANCER',
    'LEO', 'VIRGO', 'LIBRA', 'SCORPIO',
    'SAGITT.', 'CAPRIC.', 'AQUARIUS', 'PISCES',
  ];
  ctx.fillStyle = '#2b1d09';
  ctx.font = '700 22px "Georgia", serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < 12; i++) {
    const a = ((i * 30 + 15) * Math.PI) / 180;
    ctx.save();
    ctx.translate(c + Math.cos(a) * c * 0.83, c + Math.sin(a) * c * 0.83);
    ctx.rotate(a + Math.PI / 2);
    ctx.fillText(zodiac[i], 0, 0);
    ctx.restore();
  }

  const cardinals = ['0°', '90°', '180°', '270°'];
  ctx.font = '700 24px "Georgia", serif';
  for (let i = 0; i < 4; i++) {
    const a = (i * 90 * Math.PI) / 180;
    ctx.save();
    ctx.translate(c + Math.cos(a) * c * 0.918, c + Math.sin(a) * c * 0.918);
    ctx.rotate(a + Math.PI / 2);
    ctx.fillStyle = '#1f1406';
    ctx.fillText(cardinals[i], 0, 0);
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createPlanetTexture(kind: PlanetSpec['textureKind']): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  let seed = kind.charCodeAt(0) * 193 + kind.charCodeAt(1) * 97;
  const rand = () => {
    seed = (seed * 48271) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  if (kind === 'jupiter') {
    const bands = [
      '#c7a074', '#e3cca8', '#9f6c48', '#d9bf98', '#b98258',
      '#e9d6b8', '#a8744e', '#cfaf84', '#8f5e3f', '#dfc49f',
    ];
    for (let y = 0; y < 128; y++) {
      const idx = Math.floor((y / 128) * bands.length);
      ctx.fillStyle = bands[idx];
      ctx.fillRect(0, y, 256, 1);
      ctx.fillStyle = `rgba(60,30,15,${rand() * 0.14})`;
      ctx.fillRect(0, y, 256, 1);
    }
    // Great Red Spot
    ctx.fillStyle = '#b65438';
    ctx.beginPath();
    ctx.ellipse(148, 78, 20, 10, 0, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 'saturn') {
    const bands = ['#decb9c', '#cbb381', '#e8d7af', '#bda16d', '#e1ce9e', '#c9b07d'];
    for (let y = 0; y < 128; y++) {
      ctx.fillStyle = bands[Math.floor((y / 128) * bands.length)];
      ctx.fillRect(0, y, 256, 1);
      ctx.fillStyle = `rgba(255,248,220,${rand() * 0.12})`;
      ctx.fillRect(0, y, 256, 1);
    }
  } else if (kind === 'earth') {
    ctx.fillStyle = '#255c8c';
    ctx.fillRect(0, 0, 256, 128);
    // Stylized antique-globe landmass patches
    ctx.fillStyle = '#6f8f5e';
    const blobs: Array<[number, number, number, number]> = [
      [62, 48, 28, 22], [78, 82, 16, 26], [138, 42, 22, 14],
      [148, 72, 22, 24], [192, 46, 36, 22], [212, 92, 16, 12],
    ];
    for (const [bx, by, rx, ry] of blobs) {
      ctx.beginPath();
      ctx.ellipse(bx, by, rx, ry, rand() * 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
    // Soft cloud wisps
    ctx.fillStyle = 'rgba(248,246,238,0.34)';
    for (let i = 0; i < 16; i++) {
      ctx.beginPath();
      ctx.ellipse(rand() * 256, rand() * 128, 12 + rand() * 22, 3 + rand() * 4, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === 'mars') {
    ctx.fillStyle = '#b45a38';
    ctx.fillRect(0, 0, 256, 128);
    for (let i = 0; i < 42; i++) {
      ctx.fillStyle = rand() > 0.5 ? 'rgba(130,52,28,0.32)' : 'rgba(220,136,92,0.22)';
      ctx.beginPath();
      ctx.ellipse(rand() * 256, rand() * 128, 6 + rand() * 20, 4 + rand() * 10, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    // Polar caps
    ctx.fillStyle = 'rgba(242,232,218,0.75)';
    ctx.fillRect(0, 0, 256, 7);
    ctx.fillRect(0, 121, 256, 7);
  } else if (kind === 'venus') {
    ctx.fillStyle = '#d4b37a';
    ctx.fillRect(0, 0, 256, 128);
    for (let y = 0; y < 128; y++) {
      ctx.fillStyle = `rgba(245,222,175,${0.08 + 0.14 * Math.sin(y * 0.16)})`;
      ctx.fillRect(0, y, 256, 2);
    }
  } else {
    ctx.fillStyle = '#9c938a';
    ctx.fillRect(0, 0, 256, 128);
    for (let i = 0; i < 38; i++) {
      ctx.fillStyle = rand() > 0.5 ? 'rgba(72,66,60,0.28)' : 'rgba(210,202,190,0.2)';
      ctx.beginPath();
      ctx.arc(rand() * 256, rand() * 128, 2 + rand() * 7, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBrassGearGeometry(teeth: number, rPitch: number, thickness: number): THREE.ExtrudeGeometry {
  const m = (2 * rPitch) / teeth;
  const rO = rPitch + 0.85 * m;
  const rR = rPitch - 1.1 * m;
  const step = (Math.PI * 2) / teeth;
  const shape = new THREE.Shape();
  for (let i = 0; i < teeth; i++) {
    const a = i * step;
    if (i === 0) shape.moveTo(Math.cos(a - step * 0.34) * rR, Math.sin(a - step * 0.34) * rR);
    else shape.lineTo(Math.cos(a - step * 0.34) * rR, Math.sin(a - step * 0.34) * rR);
    shape.lineTo(Math.cos(a - step * 0.12) * rO, Math.sin(a - step * 0.12) * rO);
    shape.lineTo(Math.cos(a + step * 0.12) * rO, Math.sin(a + step * 0.12) * rO);
    shape.lineTo(Math.cos(a + step * 0.34) * rR, Math.sin(a + step * 0.34) * rR);
  }
  shape.closePath();

  const hole = new THREE.Path();
  hole.absarc(0, 0, rR * 0.3, 0, Math.PI * 2, true);
  shape.holes.push(hole);

  const g = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: 0.01,
    bevelSize: 0.008,
    bevelSegments: 2,
  });
  g.translate(0, 0, -thickness / 2);
  g.rotateX(-Math.PI / 2);
  g.computeVertexNormals();
  return g;
}

const BrassOrrery = forwardRef<SceneHandle, SceneProps>(
  function BrassOrrery({ values, paused, muted, onCanvasThemeChange }, ref) {
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);

    const [selectedBody, setSelectedBody] = useState<CelestialCardInfo | null>(null);
    const [syncToast, setSyncToast] = useState<string | null>(null);
    const [syncToastVisible, setSyncToastVisible] = useState(false);
    const [blastPhaseUi, setBlastPhaseUi] = useState<BlastPhase>('intact');

    const initialYear =
      typeof values.targetYear === 'number' ? Math.round(values.targetYear) : 2026;
    const prevTargetYearRef = useRef<number>(initialYear);

    const stateRef = useRef({
      explodeTarget: typeof values.explode === 'number' ? values.explode : 0,
      autoDrive: typeof values.autoDrive === 'boolean' ? values.autoDrive : true,
      skin: (values.skin === 'glass-wind' ? 'glass-wind' : 'classic-brass') as OrrerySkin,
      orbitSpeed: typeof values.orbitSpeed === 'number' ? values.orbitSpeed : 1.0,
      paused,
      muted,
      selectedBodyId: null as string | null,
    });

    const resetFnRef = useRef<(() => void) | null>(null);
    const syncTodayFnRef = useRef<(() => void) | null>(null);
    const glideDateFnRef = useRef<((date: Date, label: string) => void) | null>(null);
    const detonateFnRef = useRef<(() => void) | null>(null);
    const reassembleFnRef = useRef<(() => void) | null>(null);
    const captureFnRef = useRef<(() => string | null) | null>(null);
    const soundRef = useRef<DioramaSound | null>(null);
    const kickLoopRef = useRef<(() => void) | null>(null);
    const toastFadeTimerRef = useRef<number | null>(null);

    useEffect(() => {
      return () => {
        if (toastFadeTimerRef.current !== null) {
          window.clearTimeout(toastFadeTimerRef.current);
          toastFadeTimerRef.current = null;
        }
      };
    }, []);

    useEffect(() => {
      onCanvasThemeChange?.('dark');
    }, [onCanvasThemeChange]);

    useEffect(() => {
      stateRef.current.explodeTarget = typeof values.explode === 'number' ? values.explode : 0;
      stateRef.current.autoDrive = typeof values.autoDrive === 'boolean' ? values.autoDrive : true;
      stateRef.current.skin = values.skin === 'glass-wind' ? 'glass-wind' : 'classic-brass';
      stateRef.current.orbitSpeed = typeof values.orbitSpeed === 'number' ? values.orbitSpeed : 1.0;
    }, [values.explode, values.autoDrive, values.skin, values.orbitSpeed]);

    useEffect(() => {
      const nextYear =
        typeof values.targetYear === 'number'
          ? Math.max(1950, Math.min(2050, Math.round(values.targetYear)))
          : 2026;
      if (nextYear !== prevTargetYearRef.current) {
        prevTargetYearRef.current = nextYear;
        const targetDate = new Date(Date.UTC(nextYear, 6, 1, 12, 0, 0));
        glideDateFnRef.current?.(targetDate, `星历时光机 · ${nextYear} 年`);
      }
    }, [values.targetYear]);

    useEffect(() => {
      stateRef.current.paused = paused;
      if (!paused) kickLoopRef.current?.();
    }, [paused]);

    useEffect(() => {
      stateRef.current.muted = muted;
      soundRef.current?.setMuted(muted);
    }, [muted]);

    useImperativeHandle(ref, () => ({
      reset: () => {
        stateRef.current.selectedBodyId = null;
        setSelectedBody(null);
        resetFnRef.current?.();
      },
      setPaused: (p: boolean) => {
        stateRef.current.paused = p;
        if (!p) kickLoopRef.current?.();
      },
      setMuted: (m: boolean) => {
        stateRef.current.muted = m;
        soundRef.current?.setMuted(m);
      },
      captureFrame: () => captureFnRef.current?.() ?? null,
      triggerAction: (key: string) => {
        if (key === 'syncToday') {
          syncTodayFnRef.current?.();
        } else if (key === 'nextAlignment') {
          glideDateFnRef.current?.(
            new Date(Date.UTC(2040, 8, 8, 12, 0, 0)),
            '行星大聚会 · 2040-09-08'
          );
        } else if (key === 'detonate') {
          detonateFnRef.current?.();
        }
      },
    }));

    useEffect(() => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;

      const sound = new DioramaSound();
      sound.setMuted(stateRef.current.muted);
      soundRef.current = sound;

      const renderer = createDioramaRenderer(canvas, {
        alpha: false,
        shadows: true,
        exposure: 1.15,
      });

      const scene = new THREE.Scene();
      const backdropTex = createStudyBackdropTexture();
      scene.background = backdropTex;
      const envTex = createSoftStudioEnv(renderer, 'warm');
      scene.environment = envTex;

      const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
      camera.position.copy(DEFAULT_CAM_POS);

      const controls = new OrbitControls(camera, canvas);
      controls.enableDamping = true;
      controls.dampingFactor = 0.06;
      controls.target.copy(DEFAULT_CAM_TARGET);
      controls.minDistance = 4.6;
      controls.maxDistance = 21;
      controls.maxPolarAngle = Math.PI * 0.49;
      controls.update();

      // Selective half-resolution bloom composer (high threshold so only sun core, sparks & fuse bloom)
      const composer = createDioramaComposer(renderer, scene, camera, {
        strength: 0.16,
        radius: 0.36,
        threshold: 1.18,
      });

      // Museum lighting
      const hemi = new THREE.HemisphereLight('#f2dec2', '#261d17', 0.55);
      scene.add(hemi);

      const spot = new THREE.DirectionalLight('#ffe7be', 2.2);
      spot.position.set(5.5, 10.5, 6.5);
      spot.castShadow = true;
      spot.shadow.mapSize.set(1024, 1024);
      spot.shadow.camera.near = 1;
      spot.shadow.camera.far = 26;
      spot.shadow.camera.left = -8.2;
      spot.shadow.camera.right = 8.2;
      spot.shadow.camera.top = 8.2;
      spot.shadow.camera.bottom = -8.2;
      spot.shadow.bias = -0.0005;
      spot.shadow.radius = 2.6;
      scene.add(spot);

      const rimLight = new THREE.DirectionalLight('#aecaff', 0.95);
      rimLight.position.set(-7, 5, -6);
      scene.add(rimLight);

      const sunLight = new THREE.PointLight('#ffbe5c', 2.4, 14, 1.4);
      sunLight.position.set(0, 1.75, 0);
      scene.add(sunLight);

      // Textures & PBR materials
      const woodTex = createWoodTexture(512, '#624027', '#3a2313');
      woodTex.repeat.set(3, 1);
      const degreeTex = createEngravedDegreeRingTexture(1024);
      const walnutPBR = createPBRMaterialMaps('walnut', { repeatX: 3, repeatY: 3 });
      const brassPBR = createPBRMaterialMaps('brushed-brass', { repeatX: 2, repeatY: 2 });

      // Grounded walnut observatory tabletop (top surface at exact y = -1.80 matching the 4 brass ball feet)
      const TABLE_TOP_Y = -1.8;
      const WALL_RADIUS = 7.2;
      const tabletopThickness = 0.42;
      const tabletopMat = new THREE.MeshStandardMaterial({
        map: walnutPBR.map,
        normalMap: walnutPBR.normalMap,
        normalScale: new THREE.Vector2(0.7, 0.7),
        roughnessMap: walnutPBR.roughnessMap,
        roughness: 0.92,
        metalness: 0.08,
      });
      const tabletop = new THREE.Mesh(
        new THREE.CylinderGeometry(7.75, 7.95, tabletopThickness, 96),
        tabletopMat
      );
      tabletop.position.y = TABLE_TOP_Y - tabletopThickness * 0.5;
      tabletop.receiveShadow = true;
      scene.add(tabletop);

      const walnutMat = new THREE.MeshStandardMaterial({
        map: woodTex,
        roughness: 0.48,
        metalness: 0.06,
      });

      const brassMat = new THREE.MeshStandardMaterial({
        color: '#e0b763',
        map: brassPBR.map,
        normalMap: brassPBR.normalMap,
        normalScale: new THREE.Vector2(0.42, 0.42),
        roughnessMap: brassPBR.roughnessMap,
        metalness: 0.92,
        roughness: 1.0,
      });

      const darkBrassMat = new THREE.MeshStandardMaterial({
        color: '#a37b36',
        normalMap: brassPBR.normalMap,
        normalScale: new THREE.Vector2(0.48, 0.48),
        roughnessMap: brassPBR.roughnessMap,
        metalness: 0.9,
        roughness: 1.0,
      });

      // Decorative brushed-brass tabletop rim molding & inlaid meridian ring
      const tabletopRim = new THREE.Mesh(
        new THREE.TorusGeometry(7.75, 0.075, 14, 96),
        brassMat
      );
      tabletopRim.rotation.x = Math.PI / 2;
      tabletopRim.position.y = TABLE_TOP_Y - 0.04;
      tabletopRim.receiveShadow = true;
      scene.add(tabletopRim);

      const tabletopInlay = new THREE.Mesh(
        new THREE.RingGeometry(5.05, 5.13, 96),
        brassMat
      );
      tabletopInlay.rotation.x = -Math.PI / 2;
      tabletopInlay.position.y = TABLE_TOP_Y + 0.004;
      tabletopInlay.receiveShadow = true;
      scene.add(tabletopInlay);

      const degreeRingMat = new THREE.MeshStandardMaterial({
        map: degreeTex,
        metalness: 0.85,
        roughness: 0.28,
        side: THREE.DoubleSide,
      });

      const goldWindMat = new THREE.MeshBasicMaterial({
        color: '#ffe08f',
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
      });

      const root = new THREE.Group();
      scene.add(root);

      // === 1. Turned Walnut Base & 4 Brass Ball/Claw Feet ===
      const baseGroup = new THREE.Group();
      const lathePts = [
        new THREE.Vector2(0.01, -0.95),
        new THREE.Vector2(2.65, -0.95),
        new THREE.Vector2(2.75, -0.82),
        new THREE.Vector2(2.58, -0.68),
        new THREE.Vector2(2.22, -0.58),
        new THREE.Vector2(2.12, -0.35),
        new THREE.Vector2(2.38, -0.2),
        new THREE.Vector2(2.42, -0.05),
        new THREE.Vector2(2.15, 0.0),
        new THREE.Vector2(0.01, 0.0),
      ];
      const plinth = new THREE.Mesh(new THREE.LatheGeometry(lathePts, 64), walnutMat);
      plinth.position.y = -0.55;
      plinth.castShadow = true;
      plinth.receiveShadow = true;
      baseGroup.add(plinth);

      // Brass decorative collar on plinth
      const plinthRim = new THREE.Mesh(
        new THREE.TorusGeometry(2.39, 0.055, 14, 72),
        brassMat
      );
      plinthRim.rotation.x = Math.PI / 2;
      plinthRim.position.y = -0.66;
      baseGroup.add(plinthRim);

      // 4 turned brass ball feet
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
        const fx = Math.cos(a) * 2.15;
        const fz = Math.sin(a) * 2.15;
        const foot = new THREE.Group();
        foot.position.set(fx, -1.62, fz);
        const ball = new THREE.Mesh(new THREE.SphereGeometry(0.18, 20, 16), brassMat);
        ball.castShadow = true;
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.14, 0.12, 20), darkBrassMat);
        cap.position.y = 0.14;
        foot.add(ball, cap);
        baseGroup.add(foot);
      }

      // === Interactive Side Brass Hand Crank ===
      const crankMount = new THREE.Group();
      crankMount.position.set(2.34, -0.92, 0.0);
      const bushing = new THREE.Mesh(
        new THREE.CylinderGeometry(0.16, 0.19, 0.24, 24),
        darkBrassMat
      );
      bushing.rotation.z = Math.PI / 2;
      crankMount.add(bushing);

      const crankPivot = new THREE.Group();
      crankPivot.position.x = 0.18;
      crankMount.add(crankPivot);

      const crankAxle = new THREE.Mesh(
        new THREE.CylinderGeometry(0.065, 0.065, 0.34, 16),
        brassMat
      );
      crankAxle.rotation.z = Math.PI / 2;
      crankAxle.position.x = 0.08;
      crankPivot.add(crankAxle);

      const crankArm = new THREE.Mesh(
        new THREE.BoxGeometry(0.08, 0.92, 0.14),
        brassMat
      );
      crankArm.position.set(0.26, 0.42, 0);
      crankArm.castShadow = true;
      crankPivot.add(crankArm);

      const crankKnobShaft = new THREE.Mesh(
        new THREE.CylinderGeometry(0.055, 0.055, 0.42, 16),
        darkBrassMat
      );
      crankKnobShaft.rotation.z = Math.PI / 2;
      crankKnobShaft.position.set(0.46, 0.84, 0);
      crankPivot.add(crankKnobShaft);

      const crankHandle = new THREE.Mesh(
        new THREE.CylinderGeometry(0.13, 0.11, 0.44, 20),
        walnutMat
      );
      crankHandle.rotation.z = Math.PI / 2;
      crankHandle.position.set(0.62, 0.84, 0);
      crankHandle.castShadow = true;
      crankPivot.add(crankHandle);

      const crankFinial = new THREE.Mesh(new THREE.SphereGeometry(0.115, 18, 14), brassMat);
      crankFinial.position.set(0.84, 0.84, 0);
      crankPivot.add(crankFinial);

      // Large generous invisible hit collider around crank handle for effortless dragging
      const crankHitCollider = new THREE.Mesh(
        new THREE.SphereGeometry(0.68, 12, 12),
        new THREE.MeshBasicMaterial({ visible: false })
      );
      crankHitCollider.position.set(0.55, 0.84, 0);
      crankPivot.add(crankHitCollider);

      baseGroup.add(crankMount);
      root.add(baseGroup);

      // === 2. Engraved Outer Degree Ring & 4 Curved Stanchions ===
      const degreeGroup = new THREE.Group();
      const ringPlane = new THREE.Mesh(
        new THREE.RingGeometry(3.25, 4.48, 96),
        degreeRingMat
      );
      ringPlane.rotation.x = -Math.PI / 2;
      ringPlane.position.y = 0.0;
      ringPlane.receiveShadow = true;
      degreeGroup.add(ringPlane);

      const outerRim = new THREE.Mesh(
        new THREE.TorusGeometry(4.48, 0.065, 14, 96),
        brassMat
      );
      outerRim.rotation.x = Math.PI / 2;
      outerRim.castShadow = true;
      degreeGroup.add(outerRim);

      const innerRim = new THREE.Mesh(
        new THREE.TorusGeometry(3.25, 0.045, 12, 96),
        darkBrassMat
      );
      innerRim.rotation.x = Math.PI / 2;
      degreeGroup.add(innerRim);

      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
        const pts = [
          new THREE.Vector3(Math.cos(a) * 1.92, -0.78, Math.sin(a) * 1.92),
          new THREE.Vector3(Math.cos(a) * 2.85, -0.62, Math.sin(a) * 2.85),
          new THREE.Vector3(Math.cos(a) * 3.55, -0.25, Math.sin(a) * 3.55),
          new THREE.Vector3(Math.cos(a) * 3.82, -0.02, Math.sin(a) * 3.82),
        ];
        const curve = new THREE.CatmullRomCurve3(pts);
        const stanchion = new THREE.Mesh(
          new THREE.TubeGeometry(curve, 24, 0.068, 10, false),
          brassMat
        );
        stanchion.castShadow = true;
        degreeGroup.add(stanchion);
      }
      root.add(degreeGroup);

      // === 3. Central Spindle & Cutaway Brass Gear Drum ===
      const spindle = new THREE.Mesh(
        new THREE.CylinderGeometry(0.14, 0.17, 6.2, 24),
        brassMat
      );
      spindle.position.y = 1.9;
      spindle.castShadow = true;
      root.add(spindle);

      const drumGroup = new THREE.Group();
      // Cutaway 250-degree brass drum shell so internal gears shine out
      const drumWall = new THREE.Mesh(
        new THREE.CylinderGeometry(1.18, 1.18, 0.88, 48, 1, true, 0.55, Math.PI * 1.48),
        darkBrassMat
      );
      drumWall.material.side = THREE.DoubleSide;
      drumWall.position.y = -0.1;
      drumGroup.add(drumWall);

      const drumTopRim = new THREE.Mesh(
        new THREE.TorusGeometry(1.18, 0.048, 12, 64),
        brassMat
      );
      drumTopRim.rotation.x = Math.PI / 2;
      drumTopRim.position.y = 0.34;
      drumGroup.add(drumTopRim);

      const drumBotRim = new THREE.Mesh(
        new THREE.TorusGeometry(1.18, 0.048, 12, 64),
        brassMat
      );
      drumBotRim.rotation.x = Math.PI / 2;
      drumBotRim.position.y = -0.54;
      drumGroup.add(drumBotRim);
      root.add(drumGroup);

      // Internal stacked brass gears
      const gearMeshes: Array<{ mesh: THREE.Mesh; ratio: number; baseY: number; lift: number }> = [];
      const gearConfigs: Array<[number, number, number, number, number]> = [
        [28, 0.86, 0.09, -0.34, 0.18],
        [22, 0.68, 0.08, -0.14, 0.42],
        [32, 0.94, 0.08, 0.06, 0.64],
        [18, 0.56, 0.08, 0.24, 0.82],
      ];
      for (const [teeth, r, thick, y, lift] of gearConfigs) {
        const g = new THREE.Mesh(
          createBrassGearGeometry(teeth, r, thick),
          teeth % 4 === 0 ? brassMat : darkBrassMat
        );
        g.position.y = y;
        g.castShadow = true;
        root.add(g);
        gearMeshes.push({ mesh: g, ratio: (teeth % 4 === 0 ? 1 : -1) * (24 / teeth), baseY: y, lift });
      }

      // Vertical offset bevel drive gear connecting to crank
      const bevelGear = new THREE.Mesh(createBrassGearGeometry(16, 0.44, 0.08), brassMat);
      bevelGear.position.set(0.84, -0.22, 0);
      bevelGear.rotation.z = Math.PI / 2;
      drumGroup.add(bevelGear);

      // === 4. Central Glowing Sun + Soft Corona ===
      const sunGroup = new THREE.Group();
      const sunMat = new THREE.MeshStandardMaterial({
        color: '#ffdf85',
        emissive: '#ff9d24',
        emissiveIntensity: 2.05,
        toneMapped: false,
        roughness: 0.22,
        metalness: 0.1,
      });
      const sunSphere = new THREE.Mesh(new THREE.SphereGeometry(0.56, 32, 24), sunMat);
      sunSphere.userData.bodyId = 'sun';
      sunGroup.add(sunSphere);

      const clickableBodies: THREE.Object3D[] = [sunSphere];

      const coronaMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.BackSide,
        uniforms: {
          uTime: { value: 0 },
        },
        vertexShader: `
          varying vec3 vNormal;
          varying vec3 vView;
          void main() {
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            vNormal = normalize(normalMatrix * normal);
            vView = normalize(-mv.xyz);
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: `
          uniform float uTime;
          varying vec3 vNormal;
          varying vec3 vView;
          void main() {
            float rim = pow(clamp(1.0 + dot(vNormal, vView), 0.0, 1.0), 2.1);
            float pulse = 0.88 + 0.12 * sin(uTime * 2.2);
            vec3 col = mix(vec3(1.0, 0.48, 0.08), vec3(1.0, 0.86, 0.45), rim);
            gl_FragColor = vec4(col, rim * 0.72 * pulse);
          }
        `,
      });
      const corona = new THREE.Mesh(new THREE.SphereGeometry(0.86, 28, 20), coronaMat);
      sunGroup.add(corona);
      root.add(sunGroup);

      // === 5. Six Tiered Brass Planetary Arms & Dual-Skin Globes ===
      interface PlanetRuntime {
        spec: PlanetSpec;
        armGroup: THREE.Group;
        globeGroup: THREE.Group;
        globeMesh: THREE.Mesh;
        classicMat: THREE.MeshStandardMaterial;
        glassMat: THREE.MeshPhysicalMaterial;
        windGroup: THREE.Group;
        moonPivot?: THREE.Group;
        baseAngle: number;
        armAngle: number;
      }

      const planetTextures: THREE.CanvasTexture[] = [];
      const planets: PlanetRuntime[] = [];

      for (const spec of PLANET_SPECS) {
        const armGroup = new THREE.Group();
        armGroup.position.y = spec.armBaseY;
        armGroup.rotation.y = spec.initialAngle;

        // Collar around central spindle
        const collar = new THREE.Mesh(
          new THREE.CylinderGeometry(0.28, 0.28, 0.12, 24),
          darkBrassMat
        );
        armGroup.add(collar);

        // Horizontal brass arm rod
        const rod = new THREE.Mesh(
          new THREE.CylinderGeometry(0.036, 0.036, spec.orbitR, 14),
          brassMat
        );
        rod.rotation.z = Math.PI / 2;
        rod.position.x = spec.orbitR * 0.5;
        rod.castShadow = true;
        armGroup.add(rod);

        // Faint brass orbit track hairline ring
        const trackRing = new THREE.Mesh(
          new THREE.TorusGeometry(spec.orbitR, 0.008, 6, 96),
          new THREE.MeshBasicMaterial({
            color: '#c9a65d',
            transparent: true,
            opacity: 0.28,
          })
        );
        trackRing.rotation.x = Math.PI / 2;
        trackRing.position.y = -0.02;
        armGroup.add(trackRing);

        // Upright riser stalk holding the planet above the arm
        const stalkH = 1.75 - spec.armBaseY;
        const stalk = new THREE.Mesh(
          new THREE.CylinderGeometry(0.028, 0.034, stalkH, 14),
          brassMat
        );
        stalk.position.set(spec.orbitR, stalkH * 0.5, 0);
        stalk.castShadow = true;
        armGroup.add(stalk);

        const cup = new THREE.Mesh(
          new THREE.TorusGeometry(spec.radius * 0.52, 0.018, 10, 24),
          brassMat
        );
        cup.rotation.x = Math.PI / 2;
        cup.position.set(spec.orbitR, stalkH - spec.radius * 0.88, 0);
        armGroup.add(cup);

        const globeGroup = new THREE.Group();
        globeGroup.position.set(spec.orbitR, stalkH, 0);
        armGroup.add(globeGroup);

        const pTex = createPlanetTexture(spec.textureKind);
        planetTextures.push(pTex);

        const classicMat = new THREE.MeshStandardMaterial({
          map: pTex,
          roughness: 0.62,
          metalness: 0.08,
        });

        const glassMat = new THREE.MeshPhysicalMaterial({
          color: spec.glassColor,
          emissive: spec.glassColor,
          emissiveIntensity: 0.16,
          roughness: 0.22,
          metalness: 0.04,
          transmission: 0.72,
          thickness: spec.radius * 2.2,
          ior: 1.48,
          transparent: true,
          opacity: 0.92,
        });

        const globeMesh = new THREE.Mesh(
          new THREE.SphereGeometry(spec.radius, 32, 24),
          stateRef.current.skin === 'glass-wind' ? glassMat : classicMat
        );
        globeMesh.castShadow = true;
        globeMesh.userData.bodyId = spec.id;
        globeGroup.add(globeMesh);

        // Generous invisible hit sphere for effortless clicking on smaller planets
        const bodyHit = new THREE.Mesh(
          new THREE.SphereGeometry(Math.max(spec.radius * 1.45, 0.3), 10, 8),
          new THREE.MeshBasicMaterial({ visible: false })
        );
        bodyHit.userData.bodyId = spec.id;
        globeGroup.add(bodyHit);
        clickableBodies.push(bodyHit);

        // Delicate flowing golden meridian/latitude wind-band rings (visible in 'glass-wind' skin)
        const windGroup = new THREE.Group();
        for (let k = 0; k < 3; k++) {
          const wr = spec.radius * (1.2 + k * 0.11);
          const arcLen = Math.PI * (0.95 + k * 0.25);
          const windArc = new THREE.Mesh(
            new THREE.TorusGeometry(wr, 0.012, 8, 48, arcLen),
            goldWindMat
          );
          windArc.rotation.set(
            0.42 * (k - 1) + 0.35,
            k * 1.1,
            k * 0.62
          );
          windGroup.add(windArc);
        }
        windGroup.visible = stateRef.current.skin === 'glass-wind';
        globeGroup.add(windGroup);

        // Saturn tilted rings
        if (spec.hasRings) {
          const satRing = new THREE.Mesh(
            new THREE.RingGeometry(spec.radius * 1.38, spec.radius * 2.28, 64),
            new THREE.MeshStandardMaterial({
              color: '#dfc792',
              roughness: 0.45,
              metalness: 0.35,
              transparent: true,
              opacity: 0.85,
              side: THREE.DoubleSide,
            })
          );
          satRing.rotation.x = Math.PI * 0.38;
          satRing.rotation.y = 0.25;
          globeGroup.add(satRing);
        }

        // Earth orbiting Moon
        let moonPivot: THREE.Group | undefined;
        if (spec.hasMoon) {
          moonPivot = new THREE.Group();
          const mArm = new THREE.Mesh(
            new THREE.CylinderGeometry(0.01, 0.01, 0.42, 8),
            brassMat
          );
          mArm.rotation.z = Math.PI / 2;
          mArm.position.x = 0.21;
          moonPivot.add(mArm);

          const moon = new THREE.Mesh(
            new THREE.SphereGeometry(0.068, 18, 14),
            new THREE.MeshStandardMaterial({ color: '#c8c4bc', roughness: 0.82 })
          );
          moon.position.x = 0.42;
          moonPivot.add(moon);
          globeGroup.add(moonPivot);
        }

        root.add(armGroup);
        planets.push({
          spec,
          armGroup,
          globeGroup,
          globeMesh,
          classicMat,
          glassMat,
          windGroup,
          moonPivot,
          baseAngle: spec.initialAngle,
          armAngle: spec.initialAngle,
        });
      }

      // === Stress-Relief "Plant Bomb & Blast Apart" FX ===
      const fuseChargeGroup = new THREE.Group();
      fuseChargeGroup.visible = false;
      const fuseCapMat = new THREE.MeshStandardMaterial({
        color: '#c99b42',
        metalness: 0.9,
        roughness: 0.25,
      });
      const fuseGlowMat = new THREE.MeshStandardMaterial({
        color: '#ffdf8c',
        emissive: '#ff6f1a',
        emissiveIntensity: 2.2,
        toneMapped: false,
        roughness: 0.2,
        metalness: 0.1,
      });
      const fuseBody = new THREE.Mesh(
        new THREE.CylinderGeometry(0.28, 0.34, 0.32, 20),
        fuseCapMat
      );
      fuseBody.castShadow = true;
      fuseChargeGroup.add(fuseBody);
      const fuseCollar = new THREE.Mesh(
        new THREE.TorusGeometry(0.31, 0.04, 10, 24),
        brassMat
      );
      fuseCollar.rotation.x = Math.PI / 2;
      fuseCollar.position.y = -0.1;
      fuseChargeGroup.add(fuseCollar);
      const fuseCore = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.18, 0.07, 16),
        fuseGlowMat
      );
      fuseCore.position.y = 0.165;
      fuseChargeGroup.add(fuseCore);
      const fuseWickCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0.18, 0),
        new THREE.Vector3(0.06, 0.36, 0.04),
        new THREE.Vector3(0.2, 0.5, -0.05),
      ]);
      const fuseWick = new THREE.Mesh(
        new THREE.TubeGeometry(fuseWickCurve, 12, 0.025, 6, false),
        darkBrassMat
      );
      fuseChargeGroup.add(fuseWick);
      const fuseSparkMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(2.4, 2.0, 1.0),
        toneMapped: false,
      });
      const fuseSparkTip = new THREE.Mesh(
        new THREE.SphereGeometry(0.078, 10, 8),
        fuseSparkMat
      );
      fuseSparkTip.position.set(0.2, 0.5, -0.05);
      fuseChargeGroup.add(fuseSparkTip);
      const fuseLight = new THREE.PointLight('#ff8f32', 0, 8, 1.5);
      fuseLight.position.set(0, 0.45, 0);
      fuseChargeGroup.add(fuseLight);
      scene.add(fuseChargeGroup);

      const shockMat = new THREE.MeshBasicMaterial({
        color: '#ffd982',
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const shockRing = new THREE.Mesh(new THREE.RingGeometry(0.75, 1.04, 64), shockMat);
      shockRing.rotation.x = -Math.PI / 2;
      shockRing.position.set(0, 1.75, 0);
      shockRing.visible = false;
      scene.add(shockRing);

      const shockEchoMat = new THREE.MeshBasicMaterial({
        color: '#fff1c2',
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const shockEcho = new THREE.Mesh(
        new THREE.TorusGeometry(0.95, 0.055, 10, 64),
        shockEchoMat
      );
      shockEcho.rotation.x = Math.PI / 2;
      shockEcho.position.set(0, 1.75, 0);
      shockEcho.visible = false;
      scene.add(shockEcho);

      // 60 glowing spark particles
      const SPARK_COUNT = 60;
      const sparkPositions = new Float32Array(SPARK_COUNT * 3);
      const sparkColors = new Float32Array(SPARK_COUNT * 3);
      const sparkVels: THREE.Vector3[] = [];
      const sparkCanvas = document.createElement('canvas');
      sparkCanvas.width = 32;
      sparkCanvas.height = 32;
      const sctx = sparkCanvas.getContext('2d')!;
      const sgrad = sctx.createRadialGradient(16, 16, 1, 16, 16, 15);
      sgrad.addColorStop(0, 'rgba(255,255,240,1)');
      sgrad.addColorStop(0.35, 'rgba(255,212,115,0.92)');
      sgrad.addColorStop(1, 'rgba(255,140,35,0)');
      sctx.fillStyle = sgrad;
      sctx.fillRect(0, 0, 32, 32);
      const sparkSpriteTex = new THREE.CanvasTexture(sparkCanvas);
      sparkSpriteTex.colorSpace = THREE.SRGBColorSpace;
      for (let i = 0; i < SPARK_COUNT; i++) {
        sparkVels.push(new THREE.Vector3());
        const mix = (i % 7) / 6;
        sparkColors[i * 3] = 2.15;
        sparkColors[i * 3 + 1] = 1.25 + mix * 0.6;
        sparkColors[i * 3 + 2] = 0.4 + mix * 0.65;
      }
      const sparkGeo = new THREE.BufferGeometry();
      const sparkPosAttr = new THREE.BufferAttribute(sparkPositions, 3);
      sparkGeo.setAttribute('position', sparkPosAttr);
      sparkGeo.setAttribute('color', new THREE.BufferAttribute(sparkColors, 3));
      const sparkMat = new THREE.PointsMaterial({
        size: 0.36,
        map: sparkSpriteTex,
        vertexColors: true,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        sizeAttenuation: true,
        toneMapped: false,
      });
      const sparkPoints = new THREE.Points(sparkGeo, sparkMat);
      sparkPoints.visible = false;
      sparkPoints.frustumCulled = false;
      scene.add(sparkPoints);

      // Collision groups: env(0x1) hits all; outer(0x2) hits env+outer; nested(0x4) hits env
      const CG_ENV = (0x0001 << 16) | 0x0007;
      const CG_OUTER = (0x0002 << 16) | 0x0003;
      const CG_NESTED = (0x0004 << 16) | 0x0001;

      const makeOrreryBlastBody = (opts: {
        id: string;
        obj: THREE.Object3D;
        dx: number;
        dy: number;
        dz: number;
        impulse: number;
        halfHeight: number;
        density: number;
        groupBits: number;
        buildColliders: (rapier: typeof RAPIER, world: RAPIER.World, rb: RAPIER.RigidBody) => void;
        getRestPose: (e: number, outPos: THREE.Vector3, outQuat: THREE.Quaternion) => void;
      }): OrreryBlastBody => ({
        id: opts.id,
        obj: opts.obj,
        dir: new THREE.Vector3(opts.dx, opts.dy, opts.dz).normalize(),
        impulse: opts.impulse,
        halfHeight: opts.halfHeight,
        density: opts.density,
        groupBits: opts.groupBits,
        rb: null,
        prevVy: 0,
        prevSpeed: 0,
        buildColliders: opts.buildColliders,
        getRestPose: opts.getRestPose,
      });

      const blastBase = makeOrreryBlastBody({
        id: 'base',
        obj: baseGroup,
        dx: 0.06, dy: 0.35, dz: -0.06,
        impulse: 2.8,
        halfHeight: 0.58,
        density: 2.6,
        groupBits: CG_OUTER,
        buildColliders: (rapier, world, rb) => {
          // Bottom sits at local y = -1.80 matching the 4 brass ball feet
          world.createCollider(
            rapier.ColliderDesc.cylinder(0.58, 2.52)
              .setTranslation(0, -1.22, 0)
              .setDensity(2.6)
              .setRestitution(0.42)
              .setFriction(0.55)
              .setCollisionGroups(CG_OUTER),
            rb
          );
        },
        getRestPose: (e, outPos, outQuat) => {
          outPos.set(0, -e * 1.15, 0);
          outQuat.identity();
        },
      });

      const blastDegree = makeOrreryBlastBody({
        id: 'degree',
        obj: degreeGroup,
        dx: -0.22, dy: 1.05, dz: 0.24,
        impulse: 4.8,
        halfHeight: 0.14,
        density: 1.4,
        groupBits: CG_OUTER,
        buildColliders: (rapier, world, rb) => {
          world.createCollider(
            rapier.ColliderDesc.cylinder(0.14, 4.35)
              .setDensity(1.4)
              .setRestitution(0.42)
              .setFriction(0.55)
              .setCollisionGroups(CG_OUTER),
            rb
          );
        },
        getRestPose: (e, outPos, outQuat) => {
          outPos.set(0, -e * 0.38, 0);
          outQuat.identity();
        },
      });

      const blastSpindle = makeOrreryBlastBody({
        id: 'spindle',
        obj: spindle,
        dx: 0.16, dy: 1.25, dz: 0.18,
        impulse: 5.4,
        halfHeight: 1.8,
        density: 1.2,
        groupBits: CG_NESTED,
        buildColliders: (rapier, world, rb) => {
          world.createCollider(
            rapier.ColliderDesc.cylinder(1.8, 0.18)
              .setDensity(1.2)
              .setRestitution(0.42)
              .setFriction(0.55)
              .setCollisionGroups(CG_NESTED),
            rb
          );
        },
        getRestPose: (_e, outPos, outQuat) => {
          outPos.set(0, 1.9, 0);
          outQuat.identity();
        },
      });

      const blastDrum = makeOrreryBlastBody({
        id: 'drum',
        obj: drumGroup,
        dx: -0.45, dy: 1.15, dz: -0.38,
        impulse: 5.2,
        halfHeight: 0.44,
        density: 1.5,
        groupBits: CG_NESTED,
        buildColliders: (rapier, world, rb) => {
          world.createCollider(
            rapier.ColliderDesc.cylinder(0.44, 1.18)
              .setTranslation(0, -0.1, 0)
              .setDensity(1.5)
              .setRestitution(0.42)
              .setFriction(0.55)
              .setCollisionGroups(CG_NESTED),
            rb
          );
        },
        getRestPose: (e, outPos, outQuat) => {
          outPos.set(0, e * 0.12, 0);
          outQuat.identity();
        },
      });

      const blastSun = makeOrreryBlastBody({
        id: 'sun',
        obj: sunGroup,
        dx: 0.12, dy: 1.6, dz: 0.15,
        impulse: 6.8,
        halfHeight: 0.56,
        density: 1.1,
        groupBits: CG_OUTER,
        buildColliders: (rapier, world, rb) => {
          world.createCollider(
            rapier.ColliderDesc.ball(0.56)
              .setDensity(1.1)
              .setRestitution(0.48)
              .setFriction(0.5)
              .setCollisionGroups(CG_OUTER),
            rb
          );
        },
        getRestPose: (e, outPos, outQuat) => {
          outPos.set(0, 1.75 + e * 1.45, 0);
          outQuat.identity();
        },
      });

      const blastGears = gearMeshes.map((g, idx) => {
        const a = (idx / Math.max(1, gearMeshes.length)) * Math.PI * 2 + 0.4;
        const r = gearConfigs[idx][1];
        return makeOrreryBlastBody({
          id: `gear-${idx}`,
          obj: g.mesh,
          dx: Math.cos(a) * 0.95, dy: 1.1 + idx * 0.22, dz: Math.sin(a) * 0.95,
          impulse: 5.8 + idx * 0.35,
          halfHeight: 0.09,
          density: 1.1,
          groupBits: CG_NESTED,
          buildColliders: (rapier, world, rb) => {
            world.createCollider(
              rapier.ColliderDesc.cylinder(0.09, r)
                .setDensity(1.1)
                .setRestitution(0.42)
                .setFriction(0.55)
                .setCollisionGroups(CG_NESTED),
              rb
            );
          },
          getRestPose: (e, outPos, outQuat) => {
            outPos.set(0, g.baseY + e * g.lift, 0);
            outQuat.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, masterPhase * g.ratio * 2.4);
          },
        });
      });

      const blastPlanets = planets.map((p, idx) => {
        const a = p.armAngle;
        const stalkH = 1.75 - p.spec.armBaseY;
        return makeOrreryBlastBody({
          id: `planet-${p.spec.id}`,
          obj: p.armGroup,
          dx: Math.cos(a) * 1.1, dy: 1.2 + (idx % 3) * 0.35, dz: -Math.sin(a) * 1.1,
          impulse: 5.8 + idx * 0.45,
          halfHeight: 0.24,
          density: 0.95,
          groupBits: CG_NESTED,
          buildColliders: (rapier, world, rb) => {
            // Compound collider: brass arm bar + planet globe
            world.createCollider(
              rapier.ColliderDesc.cuboid(p.spec.orbitR * 0.5, 0.14, 0.16)
                .setTranslation(p.spec.orbitR * 0.5, 0.08, 0)
                .setDensity(0.9)
                .setRestitution(0.42)
                .setFriction(0.55)
                .setCollisionGroups(CG_NESTED),
              rb
            );
            world.createCollider(
              rapier.ColliderDesc.ball(Math.max(0.14, p.spec.radius))
                .setTranslation(p.spec.orbitR, stalkH, 0)
                .setDensity(1.0)
                .setRestitution(0.45)
                .setFriction(0.5)
                .setCollisionGroups(CG_NESTED),
              rb
            );
          },
          getRestPose: (e, outPos, outQuat) => {
            outPos.set(0, p.spec.armBaseY + e * p.spec.explodeLift, 0);
            outQuat.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, p.armAngle);
          },
        });
      });

      const allBlastBodies: OrreryBlastBody[] = [
        blastBase,
        blastDegree,
        blastSpindle,
        blastDrum,
        blastSun,
        ...blastGears,
        ...blastPlanets,
      ];

      let physicsWorld: RAPIER.World | null = null;
      let pendingBurst = false;
      let blastPhase: BlastPhase = 'intact';
      let fuseTimer = 0;
      let shockTimer = 0;
      let sparkTimer = 0;
      let shakeTimer = 0;
      const lastShakeOffset = new THREE.Vector3();
      const FUSE_DURATION = 0.45;
      const SHOCK_DURATION = 0.82;
      const SPARK_DURATION = 1.95;
      const SHAKE_DURATION = 0.38;
      const tmpPos = new THREE.Vector3();
      const tmpQuat = new THREE.Quaternion();

      const freePhysicsWorld = () => {
        for (const b of allBlastBodies) {
          b.rb = null;
          b.prevVy = 0;
          b.prevSpeed = 0;
        }
        if (physicsWorld) {
          try {
            physicsWorld.free();
          } catch {
            // ignore if already freed
          }
          physicsWorld = null;
        }
      };

      const clearShakeFromCamera = () => {
        if (lastShakeOffset.lengthSq() > 0) {
          camera.position.sub(lastShakeOffset);
          lastShakeOffset.set(0, 0, 0);
        }
      };

      const setPhase = (next: BlastPhase) => {
        blastPhase = next;
        setBlastPhaseUi(next);
      };

      const spawnRapierBlastWorld = (rapier: typeof RAPIER) => {
        freePhysicsWorld();
        const world = new rapier.World({ x: 0, y: -9.81, z: 0 });

        // Static walnut observatory tabletop ground collider (top surface exact y = -1.80)
        const groundBody = world.createRigidBody(
          rapier.RigidBodyDesc.fixed().setTranslation(0, TABLE_TOP_Y - 0.25, 0)
        );
        world.createCollider(
          rapier.ColliderDesc.cuboid(12, 0.25, 12)
            .setRestitution(0.42)
            .setFriction(0.55)
            .setCollisionGroups(CG_ENV),
          groundBody
        );

        // 12-segment invisible circular containment wall ring (radius ≈ 7.2)
        const wallSegs = 12;
        const wallHalfW = WALL_RADIUS * Math.tan(Math.PI / wallSegs) + 0.3;
        for (let i = 0; i < wallSegs; i++) {
          const ang = (i / wallSegs) * Math.PI * 2;
          const wx = Math.cos(ang) * WALL_RADIUS;
          const wz = Math.sin(ang) * WALL_RADIUS;
          const qy = Math.sin(-ang * 0.5);
          const qw = Math.cos(-ang * 0.5);
          const wallBody = world.createRigidBody(
            rapier.RigidBodyDesc.fixed()
              .setTranslation(wx, TABLE_TOP_Y + 3.5, wz)
              .setRotation({ x: 0, y: qy, z: 0, w: qw })
          );
          world.createCollider(
            rapier.ColliderDesc.cuboid(0.24, 3.8, wallHalfW)
              .setRestitution(0.45)
              .setFriction(0.32)
              .setCollisionGroups(CG_ENV),
            wallBody
          );
        }

        // Refresh outward planet directions based on their live orbital angles
        planets.forEach((p, idx) => {
          const a = p.armAngle;
          blastPlanets[idx].dir
            .set(Math.cos(a) * 1.15, 0.95 + (idx % 3) * 0.35, -Math.sin(a) * 1.15)
            .normalize();
        });

        // Create dynamic rigid bodies for all orrery assemblies
        allBlastBodies.forEach((b, idx) => {
          const lift = b.id === 'base' ? 0.08 : 0.14 + (idx % 4) * 0.08;
          const spawnY = Math.max(
            TABLE_TOP_Y + (b.id === 'base' ? 1.82 : b.halfHeight + 0.08),
            b.obj.position.y + lift
          );

          const rbDesc = rapier.RigidBodyDesc.dynamic()
            .setTranslation(b.obj.position.x, spawnY, b.obj.position.z)
            .setRotation({
              x: b.obj.quaternion.x,
              y: b.obj.quaternion.y,
              z: b.obj.quaternion.z,
              w: b.obj.quaternion.w,
            })
            .setLinearDamping(0.42)
            .setAngularDamping(0.52)
            .setCanSleep(true);
          const rb = world.createRigidBody(rbDesc);
          rb.enableCcd(true);
          b.buildColliders(rapier, world, rb);

          const mass = Math.max(0.1, rb.mass());
          const impScale = b.impulse * mass;
          rb.applyImpulse(
            {
              x: b.dir.x * impScale,
              y: Math.max(2.0, b.dir.y * b.impulse) * mass,
              z: b.dir.z * impScale,
            },
            true
          );

          const sign = idx % 2 === 0 ? 1 : -1;
          const spinScale = mass * (b.id === 'base' ? 0.25 : 0.85);
          rb.applyTorqueImpulse(
            {
              x: sign * (1.0 + (idx % 3) * 0.4) * spinScale,
              y: (idx % 2 === 0 ? -1 : 1) * (1.25 + (idx % 4) * 0.3) * spinScale,
              z: sign * (0.8 + ((idx + 1) % 3) * 0.35) * spinScale,
            },
            true
          );

          b.rb = rb;
          b.prevVy = rb.linvel().y;
          b.prevSpeed = Math.hypot(rb.linvel().x, rb.linvel().y, rb.linvel().z);
        });

        physicsWorld = world;
      };

      const triggerExplosionBurst = (rapier: typeof RAPIER) => {
        if (disposed) return;
        pendingBurst = false;
        setPhase('blasted');
        shockTimer = SHOCK_DURATION;
        sparkTimer = SPARK_DURATION;
        shakeTimer = SHAKE_DURATION;
        fuseChargeGroup.visible = false;
        fuseLight.intensity = 0;
        if (!stateRef.current.muted) {
          sound.playExplosion();
        }

        const originY = 1.75 + currentExplode * 1.45;
        shockRing.position.set(0, originY, 0);
        shockRing.visible = true;
        shockRing.scale.setScalar(0.2);
        shockMat.opacity = 0.88;
        shockEcho.position.set(0, originY, 0);
        shockEcho.visible = true;
        shockEcho.scale.setScalar(0.18);
        shockEchoMat.opacity = 0.94;

        sparkPoints.visible = true;
        sparkMat.opacity = 1;
        for (let i = 0; i < SPARK_COUNT; i++) {
          const theta = (i / SPARK_COUNT) * Math.PI * 2 + Math.sin(i * 12.7) * 0.35;
          const elev = 0.15 + ((i * 37) % 100) / 100 * 1.2 - 0.4;
          const spd = 3.2 + ((i * 53) % 100) / 100 * 6.5;
          sparkPositions[i * 3] = Math.cos(theta) * 0.2;
          sparkPositions[i * 3 + 1] = originY;
          sparkPositions[i * 3 + 2] = Math.sin(theta) * 0.2;
          sparkVels[i].set(
            Math.cos(theta) * spd,
            elev * spd * 0.8 + 0.7,
            Math.sin(theta) * spd
          );
        }
        sparkPosAttr.needsUpdate = true;

        spawnRapierBlastWorld(rapier);
      };

      const startReassemble = (instantIfPaused = false) => {
        pendingBurst = false;
        fuseChargeGroup.visible = false;
        fuseLight.intensity = 0;
        freePhysicsWorld();
        if (instantIfPaused && stateRef.current.paused) {
          shockRing.visible = false;
          shockEcho.visible = false;
          sparkPoints.visible = false;
          clearShakeFromCamera();
          setPhase('intact');
          applyExplode(currentExplode);
          return;
        }
        if (!stateRef.current.muted) {
          sound.playMagneticSnap();
        }
        setPhase('reassembling');
      };

      // === Interactive Crank Dragging State ===
      let crankAngle = 0;
      let crankVelocity = 0; // manual impulse velocity from dragging crank
      let masterPhase = 0; // drives all planetary angles proportionally
      let lastTickIndex = 0;
      let currentExplode = stateRef.current.explodeTarget;
      let appliedSkin: OrrerySkin = stateRef.current.skin;

      let draggingCrank = false;
      let lastDragAngle = 0;
      let pointerDownX = 0;
      let pointerDownY = 0;
      let suppressBodyClick = false;
      let glideFactor = 10.0; // slows smoothly to 3.6 during ephemeris sync glide
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      const crankScreenCenter = new THREE.Vector3();

      const getPointerAngleAroundCrank = (clientX: number, clientY: number): number => {
        crankMount.getWorldPosition(crankScreenCenter);
        crankScreenCenter.project(camera);
        const rect = canvas.getBoundingClientRect();
        const sx = (crankScreenCenter.x * 0.5 + 0.5) * rect.width + rect.left;
        const sy = (-crankScreenCenter.y * 0.5 + 0.5) * rect.height + rect.top;
        return Math.atan2(clientY - sy, clientX - sx);
      };

      const hitTestBody = (clientX: number, clientY: number): string | null => {
        const rect = canvas.getBoundingClientRect();
        pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const hits = raycaster.intersectObjects(clickableBodies, false);
        for (const h of hits) {
          const id = h.object.userData.bodyId as string | undefined;
          if (id && BODY_INFO_MAP[id]) return id;
        }
        return null;
      };

      const onPointerDown = (ev: PointerEvent) => {
        pointerDownX = ev.clientX;
        pointerDownY = ev.clientY;
        if (blastPhase !== 'intact') return;
        const rect = canvas.getBoundingClientRect();
        pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const hits = raycaster.intersectObject(crankPivot, true);
        if (hits.length > 0) {
          draggingCrank = true;
          suppressBodyClick = true;
          controls.enabled = false;
          canvas.style.cursor = 'grabbing';
          lastDragAngle = getPointerAngleAroundCrank(ev.clientX, ev.clientY);
          ev.stopPropagation();
        }
      };

      const onPointerMove = (ev: PointerEvent) => {
        if (draggingCrank) {
          const ang = getPointerAngleAroundCrank(ev.clientX, ev.clientY);
          let delta = ang - lastDragAngle;
          if (delta > Math.PI) delta -= Math.PI * 2;
          if (delta < -Math.PI) delta += Math.PI * 2;
          lastDragAngle = ang;
          crankAngle += delta;
          crankVelocity = delta * 18;
          masterPhase += delta * 0.35;
          return;
        }
        const rect = canvas.getBoundingClientRect();
        pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        if (raycaster.intersectObject(crankPivot, true).length > 0) {
          canvas.style.cursor = 'grab';
          return;
        }
        const bodyId = hitTestBody(ev.clientX, ev.clientY);
        canvas.style.cursor = bodyId ? 'pointer' : 'default';
      };

      const applySelectionGlow = (blend: number) => {
        const selId = stateRef.current.selectedBodyId;
        const pulse = 0.5 + 0.5 * Math.sin(elapsed * 3.4);
        const sunTarget = selId === 'sun' ? 2.25 + pulse * 0.35 : 2.05;
        sunMat.emissiveIntensity += (sunTarget - sunMat.emissiveIntensity) * blend;
        const coronaTargetScale = selId === 'sun' ? 1.09 + pulse * 0.05 : 1.0;
        corona.scale.setScalar(
          corona.scale.x + (coronaTargetScale - corona.scale.x) * blend
        );
        for (const p of planets) {
          const isSelected = selId === p.spec.id;
          p.classicMat.emissive.set('#f5b856');
          const classicTarget = isSelected ? 0.24 + pulse * 0.26 : 0;
          p.classicMat.emissiveIntensity +=
            (classicTarget - p.classicMat.emissiveIntensity) * blend;
          const glassTarget = isSelected ? 0.36 + pulse * 0.3 : 0.16;
          p.glassMat.emissiveIntensity +=
            (glassTarget - p.glassMat.emissiveIntensity) * blend;
        }
      };

      const onPointerUp = (ev: PointerEvent) => {
        if (draggingCrank) {
          draggingCrank = false;
          controls.enabled = true;
          canvas.style.cursor = 'grab';
          return;
        }
        if (suppressBodyClick) {
          suppressBodyClick = false;
          return;
        }
        const dist = Math.hypot(ev.clientX - pointerDownX, ev.clientY - pointerDownY);
        if (dist >= 5) return; // ignore orbit drags

        const id = hitTestBody(ev.clientX, ev.clientY);
        stateRef.current.selectedBodyId = id;
        setSelectedBody(id ? BODY_INFO_MAP[id] : null);
        if (id && !stateRef.current.muted) {
          const chimeIdx =
            id === 'sun' ? 0 : Math.max(1, PLANET_SPECS.findIndex((p) => p.id === id) + 1);
          sound.playPentatonicChime(chimeIdx);
        }
        if (stateRef.current.paused) {
          applySelectionGlow(1);
          composer.render();
        }
      };

      canvas.addEventListener('pointerdown', onPointerDown, true);
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);

      const handleResize = () => {
        const w = container.clientWidth;
        const h = container.clientHeight;
        resizeDioramaRenderer(renderer, camera, w, h);
        composer.resize(w, h);
      };
      const resizeObserver = new ResizeObserver(handleResize);
      resizeObserver.observe(container);
      window.addEventListener('resize', handleResize);
      handleResize();

      const applySkin = (skin: OrrerySkin) => {
        const isGlass = skin === 'glass-wind';
        for (const p of planets) {
          p.globeMesh.material = isGlass ? p.glassMat : p.classicMat;
          p.windGroup.visible = isGlass;
        }
        appliedSkin = skin;
      };

      const applyExplode = (e: number) => {
        if (blastPhase !== 'intact') {
          sunLight.position.copy(sunGroup.position);
          return;
        }
        baseGroup.position.set(0, -e * 1.15, 0);
        baseGroup.rotation.set(0, 0, 0);

        degreeGroup.position.set(0, -e * 0.38, 0);
        degreeGroup.rotation.set(0, 0, 0);

        spindle.position.set(0, 1.9, 0);
        spindle.rotation.set(0, 0, 0);

        drumGroup.position.set(0, e * 0.12, 0);
        drumGroup.rotation.set(0, 0, 0);

        sunGroup.position.set(0, 1.75 + e * 1.45, 0);
        sunGroup.rotation.set(0, 0, 0);
        sunLight.position.copy(sunGroup.position);

        gearMeshes.forEach((g) => {
          g.mesh.position.set(0, g.baseY + e * g.lift, 0);
          g.mesh.rotation.set(0, masterPhase * g.ratio * 2.4, 0);
        });

        planets.forEach((p) => {
          p.armGroup.position.set(0, p.spec.armBaseY + e * p.spec.explodeLift, 0);
          p.armGroup.rotation.set(0, p.armAngle, 0);
        });
      };

      let rafId = 0;
      let lastTime = performance.now();
      let elapsed = 0;
      let disposed = false;

      const stepFrame = (dt: number) => {
        clearShakeFromCamera();
        const { explodeTarget, autoDrive, skin, orbitSpeed } = stateRef.current;
        elapsed += dt;

        if (skin !== appliedSkin) {
          applySkin(skin);
        }

        // Smooth explode interpolation
        currentExplode += (explodeTarget - currentExplode) * Math.min(1, dt * 7);

        // Apply crank inertia & auto-drive
        if (!draggingCrank) {
          if (Math.abs(crankVelocity) > 0.005) {
            crankAngle += crankVelocity * dt;
            masterPhase += crankVelocity * dt * 0.35;
            crankVelocity *= Math.pow(0.08, dt); // silky brass damping
          } else {
            crankVelocity = 0;
          }
          if (autoDrive && blastPhase === 'intact') {
            const drive = dt * 0.42 * orbitSpeed;
            masterPhase += drive;
            crankAngle += drive * 1.8;
          }
        }

        // Subtle brass gear tooth click audio synced to crank rotation notches
        const tickIdx = Math.floor(crankAngle / 0.52);
        if (tickIdx !== lastTickIndex) {
          if (Math.abs(crankVelocity) > 0.15 || draggingCrank) {
            if (!stateRef.current.muted && blastPhase === 'intact') {
              sound.playBrassTick(tickIdx % 4 === 0);
            }
          }
          lastTickIndex = tickIdx;
        }

        crankPivot.rotation.x = crankAngle;
        bevelGear.rotation.x = crankAngle;

        coronaMat.uniforms.uTime.value = elapsed;

        // Gentle warm emissive pulse on selected celestial body
        applySelectionGlow(Math.min(1, dt * 8));

        // Relax glide factor smoothly back toward responsive tracking after ephemeris sync
        glideFactor += (10.0 - glideFactor) * Math.min(1, dt * 1.1);
        const armLerp = Math.min(1, dt * glideFactor);

        for (const p of planets) {
          const desiredAngle = p.baseAngle + masterPhase * p.spec.speedRatio;
          p.armAngle += (desiredAngle - p.armAngle) * armLerp;
          p.globeMesh.rotation.y += dt * (0.45 + p.spec.speedRatio * 0.15);

          if (p.moonPivot) {
            p.moonPivot.rotation.y = p.spec.initialAngle + masterPhase * 6.5;
          }
          if (p.windGroup.visible) {
            p.windGroup.rotation.y += dt * (0.85 + p.spec.speedRatio * 0.25);
            p.windGroup.rotation.z = Math.sin(elapsed * 0.7 + p.spec.initialAngle) * 0.14;
          }
        }

        // === Fuse & Rapier Rigid-Body Blast State Machine ===
        if (blastPhase === 'fuse') {
          fuseTimer += dt;
          const u = Math.min(1, fuseTimer / FUSE_DURATION);
          const dropT = Math.min(1, fuseTimer / 0.13);
          const easedDrop = 1 - Math.pow(1 - dropT, 3);
          const restY = 2.48 + currentExplode * 1.45;
          fuseChargeGroup.position.set(0, restY + 2.2 * (1 - easedDrop), 0);
          fuseChargeGroup.scale.setScalar(1 + u * 0.2);
          const pulse = 0.5 + 0.5 * Math.sin(u * Math.PI * 10);
          fuseGlowMat.emissiveIntensity = 1.8 + pulse * 1.4 + u * 1.0;
          fuseSparkTip.scale.setScalar(0.8 + pulse * 1.35);
          fuseLight.intensity = 2.2 + pulse * 3.8;
          if (fuseTimer >= FUSE_DURATION && !pendingBurst) {
            pendingBurst = true;
            ensureRapier()
              .then((rapier) => {
                if (disposed || blastPhase !== 'fuse') {
                  pendingBurst = false;
                  return;
                }
                triggerExplosionBurst(rapier);
              })
              .catch(() => {
                pendingBurst = false;
                fuseChargeGroup.visible = false;
                fuseLight.intensity = 0;
                setPhase('intact');
              });
          }
        } else if (blastPhase === 'blasted') {
          if (physicsWorld && !disposed) {
            const world = physicsWorld;
            world.timestep = Math.min(0.033, Math.max(0.004, dt));
            world.step();
            for (const b of allBlastBodies) {
              const rb = b.rb;
              if (!rb) continue;
              const t = rb.translation();
              const r = rb.rotation();
              const v = rb.linvel();
              const speedNow = Math.hypot(v.x, v.y, v.z);
              const dvY = v.y - b.prevVy;
              const dSpeed = Math.abs(speedNow - b.prevSpeed);
              const bottomOffset = b.id === 'base' ? 1.8 : b.halfHeight;
              const nearTable = t.y - bottomOffset < TABLE_TOP_Y + 0.35;
              const nearWall = Math.hypot(t.x, t.z) > WALL_RADIUS - 1.1;

              if (
                !stateRef.current.muted &&
                ((nearTable && dvY > 1.3) || (nearWall && dSpeed > 2.1))
              ) {
                const impact = Math.max(dvY, dSpeed * 0.72);
                sound.playMetalClink(Math.min(1.0, impact / 6.8));
              }

              b.prevVy = v.y;
              b.prevSpeed = speedNow;
              b.obj.position.set(t.x, t.y, t.z);
              b.obj.quaternion.set(r.x, r.y, r.z, r.w);
            }
          }
        } else if (blastPhase === 'reassembling') {
          const pull = Math.min(1, dt * 8.5);
          let maxDist = 0;
          let maxAngle = 0;
          for (const b of allBlastBodies) {
            b.getRestPose(currentExplode, tmpPos, tmpQuat);
            b.obj.position.lerp(tmpPos, pull);
            b.obj.quaternion.slerp(tmpQuat, pull);
            maxDist = Math.max(maxDist, b.obj.position.distanceTo(tmpPos));
            maxAngle = Math.max(maxAngle, b.obj.quaternion.angleTo(tmpQuat));
          }
          if (maxDist < 0.012 && maxAngle < 0.016) {
            setPhase('intact');
            applyExplode(currentExplode);
          }
        }

        if (shockTimer > 0) {
          shockTimer = Math.max(0, shockTimer - dt);
          const p = 1 - shockTimer / SHOCK_DURATION;
          const eased = 1 - Math.pow(1 - p, 3);
          shockRing.scale.setScalar(0.35 + eased * 8.4);
          shockMat.opacity = (1 - p) * (1 - p) * 0.88;
          shockEcho.scale.setScalar(0.28 + eased * 6.4);
          shockEchoMat.opacity = (1 - p) * 0.78;
          if (shockTimer === 0) {
            shockRing.visible = false;
            shockEcho.visible = false;
          }
        }

        if (sparkTimer > 0) {
          sparkTimer = Math.max(0, sparkTimer - dt);
          const p = 1 - sparkTimer / SPARK_DURATION;
          const sparkDrag = Math.pow(0.16, dt);
          for (let i = 0; i < SPARK_COUNT; i++) {
            sparkPositions[i * 3] += sparkVels[i].x * dt;
            sparkPositions[i * 3 + 1] += sparkVels[i].y * dt;
            sparkPositions[i * 3 + 2] += sparkVels[i].z * dt;
            sparkVels[i].multiplyScalar(sparkDrag);
            sparkVels[i].y -= 0.4 * dt;
          }
          sparkPosAttr.needsUpdate = true;
          sparkMat.opacity = Math.max(0, 1 - p * p);
          if (sparkTimer === 0) {
            sparkPoints.visible = false;
          }
        }

        applyExplode(currentExplode);
        controls.update();

        // Crisp brief camera micro-shake right after detonation
        if (shakeTimer > 0) {
          shakeTimer = Math.max(0, shakeTimer - dt);
          const mag = Math.pow(shakeTimer / SHAKE_DURATION, 1.8) * 0.34;
          lastShakeOffset.set(
            Math.sin(shakeTimer * 76) * mag,
            Math.cos(shakeTimer * 61) * mag * 0.8,
            Math.sin(shakeTimer * 49) * mag * 0.6
          );
          camera.position.add(lastShakeOffset);
        }

        composer.render();
      };

      const renderLoop = (now: number) => {
        rafId = 0;
        if (disposed || stateRef.current.paused) return;
        const dt = Math.min(0.033, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;
        stepFrame(dt);
        rafId = requestAnimationFrame(renderLoop);
      };

      const kickLoop = () => {
        if (disposed || stateRef.current.paused || rafId !== 0) return;
        lastTime = performance.now();
        rafId = requestAnimationFrame(renderLoop);
      };
      kickLoopRef.current = kickLoop;

      stepFrame(0.016);
      if (!stateRef.current.paused) {
        kickLoop();
      }

      const showToast = (label: string) => {
        setSyncToast(label);
        setSyncToastVisible(true);
        if (toastFadeTimerRef.current !== null) {
          window.clearTimeout(toastFadeTimerRef.current);
        }
        toastFadeTimerRef.current = window.setTimeout(() => {
          setSyncToastVisible(false);
          toastFadeTimerRef.current = null;
        }, 4000);
      };

      const glideToDate = (date: Date, label: string) => {
        const d = getJulianDaysSinceJ2000(date);
        const twoPi = Math.PI * 2;
        for (const p of planets) {
          const lonDeg = p.spec.j2000L0 + p.spec.meanMotionDegPerDay * d;
          const targetLon = normalizeRadians((lonDeg * Math.PI) / 180);
          // Shortest angular arc from current arm position to target ephemeris longitude
          const currentMod = normalizeRadians(p.armAngle);
          let delta = targetLon - currentMod;
          if (delta > Math.PI) delta -= twoPi;
          if (delta < -Math.PI) delta += twoPi;
          const targetAngle = p.armAngle + delta;
          p.baseAngle = targetAngle - masterPhase * p.spec.speedRatio;
          if (stateRef.current.paused) {
            p.armAngle = targetAngle;
            p.armGroup.rotation.y = targetAngle;
          }
        }
        glideFactor = 3.2; // graceful spring-like glide to target ephemeris
        if (!stateRef.current.muted) {
          sound.playGlassChime();
        }
        showToast(label);
        if (stateRef.current.paused) {
          applyExplode(currentExplode);
          composer.render();
        }
      };

      glideDateFnRef.current = glideToDate;

      detonateFnRef.current = () => {
        if (blastPhase === 'blasted') {
          startReassemble(true);
          if (stateRef.current.paused) stepFrame(0.016);
          return;
        }
        if (blastPhase !== 'intact') return;
        // Pre-warm Rapier WASM during the 0.45s fuse countdown
        void ensureRapier().catch(() => {});
        fuseTimer = 0;
        pendingBurst = false;
        fuseChargeGroup.visible = true;
        fuseChargeGroup.position.set(0, 4.6, 0);
        setPhase('fuse');
        if (!stateRef.current.muted) {
          sound.playBrassTick(true);
        }
        if (stateRef.current.paused) {
          pendingBurst = true;
          ensureRapier()
            .then((rapier) => {
              if (disposed || blastPhase !== 'fuse') {
                pendingBurst = false;
                return;
              }
              triggerExplosionBurst(rapier);
              stepFrame(0.016);
            })
            .catch(() => {
              pendingBurst = false;
              fuseChargeGroup.visible = false;
              fuseLight.intensity = 0;
              setPhase('intact');
            });
        }
      };

      reassembleFnRef.current = () => {
        if (blastPhase === 'blasted' || blastPhase === 'fuse') {
          startReassemble(true);
          if (stateRef.current.paused) stepFrame(0.016);
        }
      };

      resetFnRef.current = () => {
        clearShakeFromCamera();
        camera.position.copy(DEFAULT_CAM_POS);
        controls.target.copy(DEFAULT_CAM_TARGET);
        controls.update();
        crankVelocity = 0;
        for (const p of planets) {
          p.baseAngle = p.spec.initialAngle - masterPhase * p.spec.speedRatio;
          p.armAngle = p.spec.initialAngle;
        }
        glideFactor = 10.0;
        if (blastPhase === 'blasted' || blastPhase === 'fuse') {
          startReassemble(true);
        }
        stepFrame(0.016);
      };

      syncTodayFnRef.current = () => {
        const now = new Date();
        glideToDate(now, `已同步今日真实星历 · ${formatDateYMD(now)}`);
      };

      captureFnRef.current = () => composer.captureFrame();

      return () => {
        disposed = true;
        if (rafId !== 0) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        freePhysicsWorld();
        canvas.removeEventListener('pointerdown', onPointerDown, true);
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        resizeObserver.disconnect();
        window.removeEventListener('resize', handleResize);
        controls.dispose();
        sound.dispose();
        soundRef.current = null;
        backdropTex.dispose();
        envTex.dispose();
        woodTex.dispose();
        degreeTex.dispose();
        walnutPBR.dispose();
        brassPBR.dispose();
        tabletopMat.dispose();
        for (const t of planetTextures) t.dispose();
        for (const p of planets) {
          p.classicMat.dispose();
          p.glassMat.dispose();
        }
        fuseCapMat.dispose();
        fuseGlowMat.dispose();
        fuseSparkMat.dispose();
        shockMat.dispose();
        shockEchoMat.dispose();
        sparkSpriteTex.dispose();
        sparkMat.dispose();
        composer.dispose();
        disposeThreeScene(scene, renderer);
      };
    }, []);

    return (
      <div ref={containerRef} className="relative h-full w-full overflow-hidden">
        <canvas ref={canvasRef} className="block h-full w-full outline-none" />

        <div className="pointer-events-none absolute bottom-16 left-1/2 z-20 flex -translate-x-1/2 flex-col items-center gap-2 md:bottom-4">
          {/* Brief ephemeris sync confirmation pill (auto-fades after 4s) */}
          {syncToast && (
            <div
              className={`rounded-full border border-amber-200/25 bg-neutral-950/70 px-3.5 py-1.5 text-[11px] tracking-wide text-amber-200/95 backdrop-blur-md transition-opacity duration-700 ${
                syncToastVisible ? 'opacity-100' : 'opacity-0'
              }`}
            >
              {syncToast}
            </div>
          )}

          {/* Restrained astronomy card for clicked Sun or planet */}
          {selectedBody && (
            <div className="pointer-events-auto max-w-xs rounded-xl border border-amber-200/25 bg-neutral-950/78 px-4 py-3 text-neutral-100 shadow-xl backdrop-blur-md">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-baseline gap-1.5">
                  <span className="text-xs font-semibold tracking-wide text-amber-200">
                    {selectedBody.name}
                  </span>
                  <span className="text-[10px] tracking-wider text-amber-100/45">
                    {selectedBody.enName}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    stateRef.current.selectedBodyId = null;
                    setSelectedBody(null);
                  }}
                  className="text-[10px] text-neutral-400 transition hover:text-neutral-200"
                >
                  收起
                </button>
              </div>
              <div className="mt-1.5 flex items-center gap-3 text-[10px] text-amber-100/70">
                <span>周期 · {selectedBody.periodLabel}</span>
                <span className="text-amber-200/25">|</span>
                <span>距离 · {selectedBody.distanceAu}</span>
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-neutral-300">
                {selectedBody.note}
              </p>
            </div>
          )}

          {blastPhaseUi === 'fuse' && (
            <div className="rounded-full border border-amber-400/40 bg-amber-950/75 px-3.5 py-1.5 text-[11px] font-medium tracking-wide text-amber-200 backdrop-blur-md">
              引信点燃 · 即将拆解
            </div>
          )}

          {blastPhaseUi === 'blasted' && (
            <button
              type="button"
              onClick={() => reassembleFnRef.current?.()}
              className="pointer-events-auto rounded-full border border-amber-300/45 bg-amber-500/20 px-4 py-1.5 text-xs font-medium tracking-wide text-amber-100 shadow-lg backdrop-blur-md transition hover:border-amber-200/70 hover:bg-amber-400/30 active:scale-95"
            >
              磁力吸合复原
            </button>
          )}

          <div className="rounded-full border border-amber-200/20 bg-neutral-950/60 px-3.5 py-1.5 text-[11px] tracking-wide text-amber-100/80 backdrop-blur-md">
            拖动右侧黄铜摇柄旋转轨道 · 点击天体查看资料
          </div>
        </div>
      </div>
    );
  }
);

export default BrassOrrery;
