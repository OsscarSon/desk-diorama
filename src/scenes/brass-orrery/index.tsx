import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { SceneHandle, SceneProps } from '../../types/scene';
import {
  captureRendererFrame,
  createDioramaRenderer,
  createWoodTexture,
  disposeThreeScene,
  resizeDioramaRenderer,
} from '../../utils/threeHelpers';
import { DioramaSound } from '../../utils/sound';

type OrrerySkin = 'classic-brass' | 'glass-wind';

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

function createMuseumEnvTexture(renderer: THREE.WebGLRenderer): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#4f4232');
  grad.addColorStop(0.35, '#2b2420');
  grad.addColorStop(0.65, '#161314');
  grad.addColorStop(1, '#0d0b0d');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 256);

  const spots: Array<[number, number, number, number, string]> = [
    [160, 48, 170, 52, 'rgba(255, 232, 186, 0.95)'],
    [380, 74, 120, 40, 'rgba(202, 218, 250, 0.65)'],
    [260, 145, 220, 28, 'rgba(235, 190, 120, 0.35)'],
  ];
  for (const [cx, cy, rw, rh, col] of spots) {
    const r = ctx.createRadialGradient(cx, cy, 4, cx, cy, rw * 0.6);
    r.addColorStop(0, col);
    r.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, rh / rw);
    ctx.fillStyle = r;
    ctx.beginPath();
    ctx.arc(0, 0, rw * 0.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  const eq = new THREE.CanvasTexture(canvas);
  eq.mapping = THREE.EquirectangularReflectionMapping;
  eq.colorSpace = THREE.SRGBColorSpace;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromEquirectangular(eq);
  eq.dispose();
  pmrem.dispose();
  return env.texture;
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
      const envTex = createMuseumEnvTexture(renderer);
      scene.environment = envTex;

      const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
      camera.position.copy(DEFAULT_CAM_POS);

      const controls = new OrbitControls(camera, canvas);
      controls.enableDamping = true;
      controls.dampingFactor = 0.06;
      controls.target.copy(DEFAULT_CAM_TARGET);
      controls.minDistance = 4.6;
      controls.maxDistance = 18;
      controls.maxPolarAngle = Math.PI * 0.49;
      controls.update();

      // Museum lighting
      const hemi = new THREE.HemisphereLight('#f2dec2', '#261d17', 0.55);
      scene.add(hemi);

      const spot = new THREE.DirectionalLight('#ffe7be', 2.2);
      spot.position.set(5.5, 10.5, 6.5);
      spot.castShadow = true;
      spot.shadow.mapSize.set(1024, 1024);
      spot.shadow.camera.near = 1;
      spot.shadow.camera.far = 26;
      spot.shadow.camera.left = -6.5;
      spot.shadow.camera.right = 6.5;
      spot.shadow.camera.top = 6.5;
      spot.shadow.camera.bottom = -6.5;
      spot.shadow.bias = -0.0005;
      spot.shadow.radius = 2.6;
      scene.add(spot);

      const rimLight = new THREE.DirectionalLight('#aecaff', 0.95);
      rimLight.position.set(-7, 5, -6);
      scene.add(rimLight);

      const sunLight = new THREE.PointLight('#ffbe5c', 2.4, 14, 1.4);
      sunLight.position.set(0, 1.75, 0);
      scene.add(sunLight);

      // Subtle shadow floor
      const floorGeo = new THREE.CircleGeometry(12, 64);
      floorGeo.rotateX(-Math.PI / 2);
      const floor = new THREE.Mesh(floorGeo, new THREE.ShadowMaterial({ opacity: 0.45 }));
      floor.position.y = -1.8;
      floor.receiveShadow = true;
      scene.add(floor);

      // Textures & materials
      const woodTex = createWoodTexture(512, '#624027', '#3a2313');
      woodTex.repeat.set(3, 1);
      const degreeTex = createEngravedDegreeRingTexture(1024);

      const walnutMat = new THREE.MeshStandardMaterial({
        map: woodTex,
        roughness: 0.48,
        metalness: 0.06,
      });

      const brassMat = new THREE.MeshStandardMaterial({
        color: '#d9ae59',
        metalness: 0.94,
        roughness: 0.22,
      });

      const darkBrassMat = new THREE.MeshStandardMaterial({
        color: '#9a7533',
        metalness: 0.9,
        roughness: 0.32,
      });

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
        color: '#ffd978',
        emissive: '#ff9d24',
        emissiveIntensity: 1.55,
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
        const sunTarget = selId === 'sun' ? 1.75 + pulse * 0.55 : 1.55;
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
          renderer.render(scene, camera);
        }
      };

      canvas.addEventListener('pointerdown', onPointerDown, true);
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);

      const handleResize = () => {
        resizeDioramaRenderer(renderer, camera, container.clientWidth, container.clientHeight);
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
        baseGroup.position.y = -e * 1.15;
        degreeGroup.position.y = -e * 0.38;
        drumGroup.position.y = e * 0.12;
        sunGroup.position.y = 1.75 + e * 1.45;
        sunLight.position.y = sunGroup.position.y;
        for (const g of gearMeshes) {
          g.mesh.position.y = g.baseY + e * g.lift;
        }
        for (const p of planets) {
          p.armGroup.position.y = p.spec.armBaseY + e * p.spec.explodeLift;
        }
      };

      let rafId = 0;
      let lastTime = performance.now();
      let elapsed = 0;
      let disposed = false;

      const stepFrame = (dt: number) => {
        const { explodeTarget, autoDrive, skin, orbitSpeed } = stateRef.current;
        elapsed += dt;

        if (skin !== appliedSkin) {
          applySkin(skin);
        }

        // Smooth explode interpolation
        currentExplode += (explodeTarget - currentExplode) * Math.min(1, dt * 7);
        applyExplode(currentExplode);

        // Apply crank inertia & auto-drive
        if (!draggingCrank) {
          if (Math.abs(crankVelocity) > 0.005) {
            crankAngle += crankVelocity * dt;
            masterPhase += crankVelocity * dt * 0.35;
            crankVelocity *= Math.pow(0.08, dt); // silky brass damping
          } else {
            crankVelocity = 0;
          }
          if (autoDrive) {
            const drive = dt * 0.42 * orbitSpeed;
            masterPhase += drive;
            crankAngle += drive * 1.8;
          }
        }

        // Subtle brass gear tooth click audio synced to crank rotation notches
        const tickIdx = Math.floor(crankAngle / 0.52);
        if (tickIdx !== lastTickIndex) {
          if (Math.abs(crankVelocity) > 0.15 || draggingCrank) {
            if (!stateRef.current.muted) {
              sound.playBrassTick(tickIdx % 4 === 0);
            }
          }
          lastTickIndex = tickIdx;
        }

        crankPivot.rotation.x = crankAngle;
        bevelGear.rotation.x = crankAngle;

        for (const g of gearMeshes) {
          g.mesh.rotation.y = masterPhase * g.ratio * 2.4;
        }

        coronaMat.uniforms.uTime.value = elapsed;

        // Gentle warm emissive pulse on selected celestial body
        applySelectionGlow(Math.min(1, dt * 8));

        // Relax glide factor smoothly back toward responsive tracking after ephemeris sync
        glideFactor += (10.0 - glideFactor) * Math.min(1, dt * 1.1);
        const armLerp = Math.min(1, dt * glideFactor);

        for (const p of planets) {
          const desiredAngle = p.baseAngle + masterPhase * p.spec.speedRatio;
          p.armAngle += (desiredAngle - p.armAngle) * armLerp;
          p.armGroup.rotation.y = p.armAngle;
          p.globeMesh.rotation.y += dt * (0.45 + p.spec.speedRatio * 0.15);

          if (p.moonPivot) {
            p.moonPivot.rotation.y = p.spec.initialAngle + masterPhase * 6.5;
          }
          if (p.windGroup.visible) {
            p.windGroup.rotation.y += dt * (0.85 + p.spec.speedRatio * 0.25);
            p.windGroup.rotation.z = Math.sin(elapsed * 0.7 + p.spec.initialAngle) * 0.14;
          }
        }

        controls.update();
        renderer.render(scene, camera);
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

      resetFnRef.current = () => {
        camera.position.copy(DEFAULT_CAM_POS);
        controls.target.copy(DEFAULT_CAM_TARGET);
        controls.update();
        crankVelocity = 0;
        for (const p of planets) {
          p.baseAngle = p.spec.initialAngle - masterPhase * p.spec.speedRatio;
          p.armAngle = p.spec.initialAngle;
        }
        glideFactor = 10.0;
        stepFrame(0.016);
      };

      syncTodayFnRef.current = () => {
        const now = new Date();
        const d = getJulianDaysSinceJ2000(now);
        const twoPi = Math.PI * 2;
        for (const p of planets) {
          const lonDeg = p.spec.j2000L0 + p.spec.meanMotionDegPerDay * d;
          const targetLon = normalizeRadians((lonDeg * Math.PI) / 180);
          // Shortest angular arc from current arm position to today's true longitude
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
        glideFactor = 3.2; // graceful spring-like glide to today's ephemeris
        if (!stateRef.current.muted) {
          sound.playGlassChime();
        }
        const label = `已同步今日真实星历 · ${formatDateYMD(now)}`;
        setSyncToast(label);
        setSyncToastVisible(true);
        if (toastFadeTimerRef.current !== null) {
          window.clearTimeout(toastFadeTimerRef.current);
        }
        toastFadeTimerRef.current = window.setTimeout(() => {
          setSyncToastVisible(false);
          toastFadeTimerRef.current = null;
        }, 4000);
        if (stateRef.current.paused) {
          renderer.render(scene, camera);
        }
      };

      captureFnRef.current = () => captureRendererFrame(renderer, scene, camera);

      return () => {
        disposed = true;
        if (rafId !== 0) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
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
        for (const t of planetTextures) t.dispose();
        for (const p of planets) {
          p.classicMat.dispose();
          p.glassMat.dispose();
        }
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

          <div className="rounded-full border border-amber-200/20 bg-neutral-950/60 px-3.5 py-1.5 text-[11px] tracking-wide text-amber-100/80 backdrop-blur-md">
            拖动右侧黄铜摇柄旋转轨道 · 点击天体查看资料
          </div>
        </div>
      </div>
    );
  }
);

export default BrassOrrery;
