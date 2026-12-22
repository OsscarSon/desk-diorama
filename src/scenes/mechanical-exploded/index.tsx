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

interface PartMeta {
  id: string;
  name: string;
  role: string;
}

type DriveMode = 'smooth' | 'high-beat';
type BlastPhase = 'intact' | 'fuse' | 'blasted' | 'reassembling';

interface BlastBodyState {
  id: string;
  obj: THREE.Object3D;
  dir: THREE.Vector3;
  impulse: number;
  halfHeight: number;
  colliderKind: 'cylinder' | 'cuboid';
  colliderRadius: number;
  colliderHX: number;
  colliderHZ: number;
  density: number;
  groupBits: number;
  restPos: THREE.Vector3;
  restQuat: THREE.Quaternion;
  rb: RAPIER.RigidBody | null;
  prevVy: number;
  prevSpeed: number;
}

const PART_META: Record<string, PartMeta> = {
  mainplate: {
    id: 'mainplate',
    name: '机芯主夹板',
    role: '经鱼鳞纹拉丝打磨的镀铑金属基底，精确定位所有轴眼与支撑柱。',
  },
  barrel: {
    id: 'barrel',
    name: '发条盒',
    role: '储存弹性势能并经主齿轮系持续输出稳定动力扭矩。',
  },
  centerWheel: {
    id: 'centerWheel',
    name: '中心轮',
    role: '接收发条盒动力并直接驱动中央时针与分针轴系。',
  },
  thirdWheel: {
    id: 'thirdWheel',
    name: '过轮（三轮）',
    role: '作为中间减速与换向级，将扭矩平稳传递至秒轮。',
  },
  fourthWheel: {
    id: 'fourthWheel',
    name: '秒轮（四轮）',
    role: '承载蓝钢小秒针，以精密传动比联动擒纵机构。',
  },
  escapeWheel: {
    id: 'escapeWheel',
    name: '擒纵轮',
    role: '瑞士俱乐部齿形结构，随擒纵叉每次摆动按固定步距间歇释放能量。',
  },
  palletFork: {
    id: 'palletFork',
    name: '擒纵叉',
    role: '两枚合成红宝石叉瓦交替锁止与释放擒纵轮，将旋转运动化为脉冲节拍。',
  },
  balanceWheel: {
    id: 'balanceWheel',
    name: '摆轮与游丝',
    role: '与同心蓝钢游丝共振形成等时振荡，决定整枚机芯的走时精度。',
  },
  topBridge: {
    id: 'topBridge',
    name: '镂空夹板桥',
    role: '以蓝钢螺丝与红宝石轴承固定轮系上轴尖，兼具刚性与观赏镂空。',
  },
};

const GEAR_MODULE = 0.064;
const CENTER_TEETH = 24;
const BARREL_TEETH = 36;
const THIRD_TEETH = 28;
const FOURTH_TEETH = 20;
const ESCAPE_TEETH = 15;

// Angles in (x, -z) convention to match Three.js rotation.y on XZ plane
const PHI_CENTER_TO_BARREL = 2.52;
const PHI_CENTER_TO_THIRD = -0.26;
const PHI_THIRD_TO_FOURTH = -1.96;
const PHI_FOURTH_TO_ESCAPE = -2.86;

const DIST_CB = ((CENTER_TEETH + BARREL_TEETH) * GEAR_MODULE) / 2;
const DIST_CT = ((CENTER_TEETH + THIRD_TEETH) * GEAR_MODULE) / 2;
const DIST_TF = ((THIRD_TEETH + FOURTH_TEETH) * GEAR_MODULE) / 2;
const DIST_FE = ((FOURTH_TEETH + ESCAPE_TEETH) * GEAR_MODULE) / 2;

const POS_CENTER = { x: 0, z: 0 };
const POS_BARREL = {
  x: POS_CENTER.x + Math.cos(PHI_CENTER_TO_BARREL) * DIST_CB,
  z: POS_CENTER.z - Math.sin(PHI_CENTER_TO_BARREL) * DIST_CB,
};
const POS_THIRD = {
  x: POS_CENTER.x + Math.cos(PHI_CENTER_TO_THIRD) * DIST_CT,
  z: POS_CENTER.z - Math.sin(PHI_CENTER_TO_THIRD) * DIST_CT,
};
const POS_FOURTH = {
  x: POS_THIRD.x + Math.cos(PHI_THIRD_TO_FOURTH) * DIST_TF,
  z: POS_THIRD.z - Math.sin(PHI_THIRD_TO_FOURTH) * DIST_TF,
};
const POS_ESCAPE = {
  x: POS_FOURTH.x + Math.cos(PHI_FOURTH_TO_ESCAPE) * DIST_FE,
  z: POS_FOURTH.z - Math.sin(PHI_FOURTH_TO_ESCAPE) * DIST_FE,
};
const POS_BALANCE = { x: -1.42, z: -1.48 };
const POS_PALLET = {
  x: (POS_ESCAPE.x + POS_BALANCE.x) * 0.5 + 0.08,
  z: (POS_ESCAPE.z + POS_BALANCE.z) * 0.5 - 0.14,
};

const DEFAULT_CAM_POS = new THREE.Vector3(3.15, 6.15, 6.85);
const DEFAULT_CAM_TARGET = new THREE.Vector3(0, 0.45, -0.2);

function createStudioBackdropTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(256, 220, 40, 256, 256, 360);
  grad.addColorStop(0, '#2a2c32');
  grad.addColorStop(0.55, '#191a1e');
  grad.addColorStop(1, '#0e0f12');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createPerlageTexture(size = 512): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#aeb3bc';
  ctx.fillRect(0, 0, size, size);

  const cx = size / 2;
  const cy = size / 2;
  // Concentric overlapping circular graining (perlage)
  for (let ring = 0; ring < 14; ring++) {
    const r = ring * 18;
    const count = Math.max(1, Math.round((ring * 2 * Math.PI) / 1.25));
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + ring * 0.25;
      const px = cx + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      for (let k = 1; k <= 5; k++) {
        ctx.strokeStyle =
          k % 2 === 0 ? 'rgba(255,255,255,0.22)' : 'rgba(55,60,72,0.16)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(px, py, k * 3.1, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createChapterRingTexture(size = 1024): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;
  ctx.clearRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(220, 198, 152, 0.55)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(c, c, c * 0.94, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(220, 198, 152, 0.28)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(c, c, c * 0.875, 0, Math.PI * 2);
  ctx.stroke();

  for (let i = 0; i < 60; i++) {
    const a = (i / 60) * Math.PI * 2 - Math.PI / 2;
    const major = i % 5 === 0;
    const r0 = c * (major ? 0.878 : 0.905);
    const r1 = c * 0.938;
    ctx.strokeStyle = major
      ? 'rgba(235, 214, 168, 0.92)'
      : 'rgba(195, 180, 148, 0.45)';
    ctx.lineWidth = major ? 4 : 2;
    ctx.beginPath();
    ctx.moveTo(c + Math.cos(a) * r0, c + Math.sin(a) * r0);
    ctx.lineTo(c + Math.cos(a) * r1, c + Math.sin(a) * r1);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBrushedMetalTexture(baseHex: string, streakHex: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, 256, 256);

  let seed = 9187;
  const rand = () => {
    seed = (seed * 48271) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  ctx.strokeStyle = streakHex;
  for (let y = 0; y < 256; y += 1) {
    ctx.globalAlpha = 0.04 + rand() * 0.1;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(256, y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function createInvoluteGearGeometry(opts: {
  teeth: number;
  module: number;
  thickness: number;
  spokes: number;
  boreRadius: number;
  hubRadius: number;
  rimWidth: number;
  bevel?: number;
}): THREE.ExtrudeGeometry {
  const {
    teeth,
    module,
    thickness,
    spokes,
    boreRadius,
    hubRadius,
    rimWidth,
    bevel = 0.012,
  } = opts;
  const rPitch = (teeth * module) / 2;
  const rOuter = rPitch + 0.88 * module;
  const rRoot = rPitch - 1.12 * module;
  const step = (Math.PI * 2) / teeth;

  const shape = new THREE.Shape();
  for (let i = 0; i < teeth; i++) {
    const a = i * step;
    const a0 = a - step * 0.36;
    const a1 = a - step * 0.23;
    const a2 = a - step * 0.115;
    const a3 = a + step * 0.115;
    const a4 = a + step * 0.23;
    const a5 = a + step * 0.36;

    const p0x = Math.cos(a0) * rRoot;
    const p0y = Math.sin(a0) * rRoot;
    if (i === 0) {
      shape.moveTo(p0x, p0y);
    } else {
      shape.lineTo(p0x, p0y);
    }
    shape.lineTo(Math.cos(a1) * rRoot, Math.sin(a1) * rRoot);
    shape.lineTo(Math.cos(a2) * rOuter, Math.sin(a2) * rOuter);
    shape.lineTo(Math.cos(a3) * rOuter, Math.sin(a3) * rOuter);
    shape.lineTo(Math.cos(a4) * rRoot, Math.sin(a4) * rRoot);
    shape.lineTo(Math.cos(a5) * rRoot, Math.sin(a5) * rRoot);
  }
  shape.closePath();

  // Central bore hole
  const bore = new THREE.Path();
  bore.absarc(0, 0, boreRadius, 0, Math.PI * 2, true);
  shape.holes.push(bore);

  // Spoked cutouts
  const rInner = Math.max(hubRadius, boreRadius + 0.06);
  const rOuterCut = rRoot - rimWidth;
  if (spokes >= 3 && rOuterCut - rInner > 0.09) {
    const sector = (Math.PI * 2) / spokes;
    const halfSpokeAngle = Math.min(0.16, 0.085 / ((rInner + rOuterCut) * 0.5));
    const segs = 10;
    for (let s = 0; s < spokes; s++) {
      const startA = s * sector + halfSpokeAngle * 1.45;
      const endA = (s + 1) * sector - halfSpokeAngle * 1.45;
      if (endA - startA < 0.14) continue;
      const hole = new THREE.Path();
      for (let k = 0; k <= segs; k++) {
        const ang = startA + ((endA - startA) * k) / segs;
        const x = Math.cos(ang) * rOuterCut;
        const y = Math.sin(ang) * rOuterCut;
        if (k === 0) hole.moveTo(x, y);
        else hole.lineTo(x, y);
      }
      const innerPad = halfSpokeAngle * 0.45;
      for (let k = segs; k >= 0; k--) {
        const ang =
          startA +
          innerPad +
          ((endA - startA - innerPad * 2) * k) / Math.max(1, segs);
        const x = Math.cos(ang) * rInner;
        const y = Math.sin(ang) * rInner;
        hole.lineTo(x, y);
      }
      hole.closePath();
      shape.holes.push(hole);
    }
  }

  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments: 16,
  });
  geom.translate(0, 0, -thickness / 2);
  geom.rotateX(-Math.PI / 2);
  geom.computeVertexNormals();
  return geom;
}

function createClubEscapeWheelGeometry(
  teeth: number,
  module: number,
  thickness: number
): THREE.ExtrudeGeometry {
  const rPitch = (teeth * module) / 2;
  const rOuter = rPitch + 0.96 * module;
  const rRoot = rPitch - 1.25 * module;
  const step = (Math.PI * 2) / teeth;

  const shape = new THREE.Shape();
  for (let i = 0; i < teeth; i++) {
    const a = i * step;
    const baseLead = a - step * 0.24;
    const tipLead = a + step * 0.08;
    const tipTrail = a + step * 0.26;
    const baseTrail = a + step * 0.08;
    const rMid = (rRoot + rOuter) * 0.56;

    if (i === 0) {
      shape.moveTo(Math.cos(baseLead) * rRoot, Math.sin(baseLead) * rRoot);
    } else {
      shape.lineTo(Math.cos(baseLead) * rRoot, Math.sin(baseLead) * rRoot);
    }
    shape.lineTo(Math.cos(a - step * 0.06) * rMid, Math.sin(a - step * 0.06) * rMid);
    shape.lineTo(Math.cos(tipLead) * rOuter, Math.sin(tipLead) * rOuter);
    shape.lineTo(Math.cos(tipTrail) * rOuter * 0.97, Math.sin(tipTrail) * rOuter * 0.97);
    shape.lineTo(Math.cos(baseTrail) * rRoot, Math.sin(baseTrail) * rRoot);
  }
  shape.closePath();

  const bore = new THREE.Path();
  bore.absarc(0, 0, 0.075, 0, Math.PI * 2, true);
  shape.holes.push(bore);

  const spokes = 4;
  const sector = (Math.PI * 2) / spokes;
  for (let s = 0; s < spokes; s++) {
    const a0 = s * sector + 0.22;
    const a1 = (s + 1) * sector - 0.22;
    const h = new THREE.Path();
    for (let k = 0; k <= 8; k++) {
      const ang = a0 + ((a1 - a0) * k) / 8;
      const x = Math.cos(ang) * (rRoot - 0.05);
      const y = Math.sin(ang) * (rRoot - 0.05);
      if (k === 0) h.moveTo(x, y);
      else h.lineTo(x, y);
    }
    for (let k = 8; k >= 0; k--) {
      const ang = a0 + 0.1 + ((a1 - a0 - 0.2) * k) / 8;
      h.lineTo(Math.cos(ang) * 0.145, Math.sin(ang) * 0.145);
    }
    h.closePath();
    shape.holes.push(h);
  }

  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.008,
    bevelSegments: 2,
  });
  geom.translate(0, 0, -thickness / 2);
  geom.rotateX(-Math.PI / 2);
  geom.computeVertexNormals();
  return geom;
}

function createSlottedScrew(
  radius: number,
  height: number,
  bluedMat: THREE.Material,
  slotMat: THREE.Material
): THREE.Group {
  const g = new THREE.Group();
  const head = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius * 0.96, height, 20),
    bluedMat
  );
  head.castShadow = true;
  g.add(head);

  const slot = new THREE.Mesh(
    new THREE.BoxGeometry(radius * 1.95, height * 0.42, radius * 0.24),
    slotMat
  );
  slot.position.y = height * 0.36;
  g.add(slot);
  return g;
}

function createRubyBearing(
  outerR: number,
  rubyMat: THREE.Material,
  goldMat: THREE.Material
): THREE.Group {
  const g = new THREE.Group();
  const chaton = new THREE.Mesh(
    new THREE.TorusGeometry(outerR, outerR * 0.28, 12, 24),
    goldMat
  );
  chaton.rotation.x = Math.PI / 2;
  g.add(chaton);

  const jewel = new THREE.Mesh(
    new THREE.CylinderGeometry(outerR * 0.85, outerR * 0.72, outerR * 0.55, 20),
    rubyMat
  );
  jewel.position.y = 0.01;
  g.add(jewel);
  return g;
}

function tagInteractivePart(obj: THREE.Object3D, partId: string): void {
  obj.userData.partId = partId;
  obj.traverse((child) => {
    child.userData.partId = partId;
  });
}

const MechanicalExploded = forwardRef<SceneHandle, SceneProps>(
  function MechanicalExploded({ values, paused, muted, onCanvasThemeChange }, ref) {
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);

    const [selectedPart, setSelectedPart] = useState<PartMeta | null>(null);
    const [hoveredName, setHoveredName] = useState<string | null>(null);
    const [powerReserveUi, setPowerReserveUi] = useState(78);
    const [crownActive, setCrownActive] = useState(false);
    const [blastPhaseUi, setBlastPhaseUi] = useState<BlastPhase>('intact');

    const stateRef = useRef({
      explodeTarget:
        typeof values.explode === 'number' ? values.explode : 0.15,
      driveMode:
        (values.driveMode === 'high-beat' ? 'high-beat' : 'smooth') as DriveMode,
      speed:
        values.speed !== undefined ? Number(values.speed) : 1,
      realTime:
        typeof values.realTime === 'boolean' ? values.realTime : false,
      cutawayBridge:
        typeof values.cutawayBridge === 'boolean' ? values.cutawayBridge : true,
      paused,
      muted,
      selectedPartId: null as string | null,
      hoveredPartId: null as string | null,
      powerReserve: 78,
    });

    const resetFnRef = useRef<(() => void) | null>(null);
    const captureFnRef = useRef<(() => string | null) | null>(null);
    const detonateFnRef = useRef<(() => void) | null>(null);
    const reassembleFnRef = useRef<(() => void) | null>(null);
    const soundRef = useRef<DioramaSound | null>(null);
    const kickLoopRef = useRef<(() => void) | null>(null);

    useEffect(() => {
      onCanvasThemeChange?.('dark');
    }, [onCanvasThemeChange]);

    useEffect(() => {
      stateRef.current.explodeTarget =
        typeof values.explode === 'number' ? values.explode : 0.15;
      stateRef.current.driveMode =
        values.driveMode === 'high-beat' ? 'high-beat' : 'smooth';
      stateRef.current.speed =
        values.speed !== undefined ? Number(values.speed) : 1;
      stateRef.current.realTime =
        typeof values.realTime === 'boolean' ? values.realTime : false;
      stateRef.current.cutawayBridge =
        typeof values.cutawayBridge === 'boolean' ? values.cutawayBridge : true;
    }, [values.explode, values.driveMode, values.speed, values.realTime, values.cutawayBridge]);

    useEffect(() => {
      stateRef.current.paused = paused;
      if (!paused) {
        kickLoopRef.current?.();
      }
    }, [paused]);

    useEffect(() => {
      stateRef.current.muted = muted;
      soundRef.current?.setMuted(muted);
    }, [muted]);

    useImperativeHandle(ref, () => ({
      reset: () => {
        setSelectedPart(null);
        stateRef.current.selectedPartId = null;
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
        if (key === 'detonate') {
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
        exposure: 1.12,
      });

      const scene = new THREE.Scene();
      const backdropTex = createStudioBackdropTexture();
      scene.background = backdropTex;
      const envTex = createSoftStudioEnv(renderer, 'studio');
      scene.environment = envTex;

      const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 80);
      camera.position.copy(DEFAULT_CAM_POS);

      const controls = new OrbitControls(camera, canvas);
      controls.enableDamping = true;
      controls.dampingFactor = 0.065;
      controls.target.copy(DEFAULT_CAM_TARGET);
      controls.minDistance = 4.2;
      controls.maxDistance = 18.5;
      controls.maxPolarAngle = Math.PI * 0.49;
      controls.update();

      // Selective half-resolution bloom composer (high threshold so only jewels, sparks & fuse bloom)
      const composer = createDioramaComposer(renderer, scene, camera, {
        strength: 0.14,
        radius: 0.35,
        threshold: 1.2,
      });

      // Lighting
      const hemi = new THREE.HemisphereLight('#d6d9e4', '#26231f', 0.58);
      scene.add(hemi);

      const keyLight = new THREE.DirectionalLight('#fff2db', 1.75);
      keyLight.position.set(5.5, 9.5, 6.2);
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 1;
      keyLight.shadow.camera.far = 24;
      keyLight.shadow.camera.left = -7.2;
      keyLight.shadow.camera.right = 7.2;
      keyLight.shadow.camera.top = 7.2;
      keyLight.shadow.camera.bottom = -7.2;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.radius = 2.8;
      scene.add(keyLight);

      const rimLight = new THREE.DirectionalLight('#b9d4ff', 1.15);
      rimLight.position.set(-6.5, 5.2, -5.5);
      scene.add(rimLight);

      const warmFill = new THREE.PointLight('#f5c98a', 1.35, 16, 1.5);
      warmFill.position.set(-2.5, 2.2, 4.2);
      scene.add(warmFill);

      // Shared PBR materials
      const perlageTex = createPerlageTexture(512);
      const brushedRhodiumTex = createBrushedMetalTexture('#bfc4cc', '#e8ecf4');
      const chapterTex = createChapterRingTexture(1024);
      const walnutPBR = createPBRMaterialMaps('walnut', { repeatX: 3, repeatY: 3 });
      const brassPBR = createPBRMaterialMaps('brushed-brass', { repeatX: 2, repeatY: 2 });

      // Grounded walnut workbench tabletop (top surface at exact y = -1.25)
      const TABLE_TOP_Y = -1.25;
      const WALL_RADIUS = 6.0;
      const benchThickness = 0.36;
      const benchGeo = new THREE.CylinderGeometry(6.65, 6.85, benchThickness, 96);
      const benchMat = new THREE.MeshStandardMaterial({
        map: walnutPBR.map,
        normalMap: walnutPBR.normalMap,
        normalScale: new THREE.Vector2(0.7, 0.7),
        roughnessMap: walnutPBR.roughnessMap,
        roughness: 0.92,
        metalness: 0.08,
      });
      const benchMesh = new THREE.Mesh(benchGeo, benchMat);
      benchMesh.position.y = TABLE_TOP_Y - benchThickness * 0.5;
      benchMesh.receiveShadow = true;
      scene.add(benchMesh);

      const benchRimMat = new THREE.MeshStandardMaterial({
        color: '#cfa455',
        map: brassPBR.map,
        normalMap: brassPBR.normalMap,
        normalScale: new THREE.Vector2(0.42, 0.42),
        roughnessMap: brassPBR.roughnessMap,
        metalness: 0.92,
        roughness: 1.0,
      });
      const benchRim = new THREE.Mesh(
        new THREE.TorusGeometry(6.65, 0.068, 14, 96),
        benchRimMat
      );
      benchRim.rotation.x = Math.PI / 2;
      benchRim.position.y = TABLE_TOP_Y - 0.035;
      benchRim.receiveShadow = true;
      scene.add(benchRim);

      const benchInlay = new THREE.Mesh(
        new THREE.RingGeometry(4.32, 4.38, 96),
        benchRimMat
      );
      benchInlay.rotation.x = -Math.PI / 2;
      benchInlay.position.y = TABLE_TOP_Y + 0.004;
      benchInlay.receiveShadow = true;
      scene.add(benchInlay);

      const rhodiumPlateMat = new THREE.MeshStandardMaterial({
        color: '#b8bdc6',
        map: perlageTex,
        metalness: 0.86,
        roughness: 0.34,
      });

      const rhodiumWheelMat = new THREE.MeshStandardMaterial({
        color: '#d2d7e0',
        map: brushedRhodiumTex,
        metalness: 0.92,
        roughness: 0.22,
      });

      const brassMat = new THREE.MeshStandardMaterial({
        color: '#e0b768',
        map: brassPBR.map,
        normalMap: brassPBR.normalMap,
        normalScale: new THREE.Vector2(0.45, 0.45),
        roughnessMap: brassPBR.roughnessMap,
        metalness: 0.92,
        roughness: 1.0,
      });

      const goldMat = new THREE.MeshStandardMaterial({
        color: '#e8c16b',
        normalMap: brassPBR.normalMap,
        normalScale: new THREE.Vector2(0.22, 0.22),
        roughnessMap: brassPBR.roughnessMap,
        metalness: 0.95,
        roughness: 0.82,
      });

      const darkSteelMat = new THREE.MeshStandardMaterial({
        color: '#5a606c',
        metalness: 0.92,
        roughness: 0.28,
      });

      const bluedSteelMat = new THREE.MeshStandardMaterial({
        color: '#2052a8',
        emissive: '#071b40',
        emissiveIntensity: 0.35,
        metalness: 0.92,
        roughness: 0.16,
      });

      const slotDarkMat = new THREE.MeshStandardMaterial({
        color: '#0e1930',
        metalness: 0.5,
        roughness: 0.5,
      });

      const rubyMat = new THREE.MeshPhysicalMaterial({
        color: '#ff2b6b',
        emissive: '#e01655',
        emissiveIntensity: 1.9,
        toneMapped: false,
        metalness: 0.08,
        roughness: 0.12,
        transmission: 0.55,
        thickness: 0.22,
        ior: 1.77,
      });

      const bridgeMat = new THREE.MeshStandardMaterial({
        color: '#c8cdd6',
        map: brushedRhodiumTex,
        metalness: 0.88,
        roughness: 0.26,
        transparent: true,
        opacity: 1,
      });

      const root = new THREE.Group();
      scene.add(root);

      const partGroups: Record<string, THREE.Group> = {};
      const partHighlightMeshes: Record<string, THREE.MeshStandardMaterial[]> = {};

      const registerPartMaterial = (partId: string, mat: THREE.MeshStandardMaterial) => {
        if (!partHighlightMeshes[partId]) partHighlightMeshes[partId] = [];
        partHighlightMeshes[partId].push(mat);
      };

      // Clone dedicated material per major assembly for crisp individual hover/select glow
      const makeHighlightable = (partId: string, base: THREE.MeshStandardMaterial) => {
        const cloned = base.clone();
        registerPartMaterial(partId, cloned);
        return cloned;
      };

      // === 1. Mainplate ===
      const mainplateGroup = new THREE.Group();
      partGroups.mainplate = mainplateGroup;
      const plateMat = makeHighlightable('mainplate', rhodiumPlateMat);

      const plateDisc = new THREE.Mesh(
        new THREE.CylinderGeometry(3.48, 3.55, 0.26, 72),
        plateMat
      );
      plateDisc.receiveShadow = true;
      plateDisc.castShadow = true;
      mainplateGroup.add(plateDisc);

      // Subtle outer case bezel rim
      const bezelRing = new THREE.Mesh(
        new THREE.TorusGeometry(3.52, 0.13, 18, 84),
        brassMat
      );
      bezelRing.rotation.x = Math.PI / 2;
      bezelRing.position.y = 0.08;
      bezelRing.castShadow = true;
      mainplateGroup.add(bezelRing);

      const chapterOverlay = new THREE.Mesh(
        new THREE.RingGeometry(2.96, 3.45, 72),
        new THREE.MeshBasicMaterial({
          map: chapterTex,
          transparent: true,
          depthWrite: false,
        })
      );
      chapterOverlay.rotation.x = -Math.PI / 2;
      chapterOverlay.position.y = 0.136;
      mainplateGroup.add(chapterOverlay);

      // Four brass movement pillars
      const pillarCoords: Array<[number, number]> = [
        [-2.75, 0.95],
        [2.72, 0.85],
        [2.42, -1.65],
        [-2.25, -2.05],
      ];
      for (const [px, pz] of pillarCoords) {
        const pillar = new THREE.Mesh(
          new THREE.CylinderGeometry(0.11, 0.13, 0.56, 20),
          brassMat
        );
        pillar.position.set(px, 0.4, pz);
        pillar.castShadow = true;
        mainplateGroup.add(pillar);
      }

      // Mainplate jewel recesses
      for (const p of [POS_CENTER, POS_THIRD, POS_FOURTH, POS_ESCAPE, POS_BALANCE]) {
        const j = createRubyBearing(0.09, rubyMat, goldMat);
        j.position.set(p.x, 0.132, p.z);
        mainplateGroup.add(j);
      }
      tagInteractivePart(mainplateGroup, 'mainplate');

      // === Interactive Fluted Brass Winding Crown & Stem (mounted outside bezel rim r=3.52) ===
      const crownAssembly = new THREE.Group();
      crownAssembly.position.set(3.52, 0.04, 0);
      mainplateGroup.add(crownAssembly);

      // Case tube collar on bezel edge
      const crownTube = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.2, 0.24, 24),
        darkSteelMat
      );
      crownTube.rotation.z = Math.PI / 2;
      crownTube.position.x = 0.08;
      crownTube.castShadow = true;
      crownAssembly.add(crownTube);

      // Winding stem shaft
      const crownStem = new THREE.Mesh(
        new THREE.CylinderGeometry(0.08, 0.08, 0.36, 16),
        darkSteelMat
      );
      crownStem.rotation.z = Math.PI / 2;
      crownStem.position.x = 0.24;
      crownAssembly.add(crownStem);

      // Rotating fluted satin-brass crown head
      const crownSpinGroup = new THREE.Group();
      crownSpinGroup.position.x = 0.44;
      crownAssembly.add(crownSpinGroup);

      const crownMat = brassMat.clone();
      const crownBody = new THREE.Mesh(
        new THREE.CylinderGeometry(0.31, 0.33, 0.26, 32),
        crownMat
      );
      crownBody.rotation.z = Math.PI / 2;
      crownBody.castShadow = true;
      crownBody.receiveShadow = true;
      crownSpinGroup.add(crownBody);

      // 18 machined fluting ribs around circumference so rotation reads unmistakably
      const fluteGeo = new THREE.BoxGeometry(0.24, 0.036, 0.042);
      for (let i = 0; i < 18; i++) {
        const a = (i / 18) * Math.PI * 2;
        const rib = new THREE.Mesh(fluteGeo, goldMat);
        rib.position.set(0, Math.cos(a) * 0.328, Math.sin(a) * 0.328);
        rib.rotation.x = a;
        crownSpinGroup.add(rib);
      }

      // Stepped outer face & tiny blued index marker dot
      const crownCap = new THREE.Mesh(
        new THREE.CylinderGeometry(0.24, 0.29, 0.05, 24),
        goldMat
      );
      crownCap.rotation.z = Math.PI / 2;
      crownCap.position.x = 0.145;
      crownSpinGroup.add(crownCap);

      const crownDot = new THREE.Mesh(
        new THREE.SphereGeometry(0.042, 12, 10),
        bluedSteelMat
      );
      crownDot.position.set(0.165, 0.14, 0);
      crownSpinGroup.add(crownDot);

      // Generous invisible collider for effortless hover & vertical winding drag
      const crownHitCollider = new THREE.Mesh(
        new THREE.SphereGeometry(0.58, 12, 12),
        new THREE.MeshBasicMaterial({ visible: false })
      );
      crownHitCollider.position.x = 0.06;
      crownSpinGroup.add(crownHitCollider);

      root.add(mainplateGroup);

      // === 2. Mainspring Barrel ===
      const barrelGroup = new THREE.Group();
      barrelGroup.position.set(POS_BARREL.x, 0, POS_BARREL.z);
      partGroups.barrel = barrelGroup;
      const barrelWheelMat = makeHighlightable('barrel', brassMat);

      const barrelGear = new THREE.Mesh(
        createInvoluteGearGeometry({
          teeth: BARREL_TEETH,
          module: GEAR_MODULE,
          thickness: 0.14,
          spokes: 6,
          boreRadius: 0.12,
          hubRadius: 0.24,
          rimWidth: 0.16,
          bevel: 0.012,
        }),
        barrelWheelMat
      );
      barrelGear.castShadow = true;
      barrelGear.receiveShadow = true;
      barrelGroup.add(barrelGear);

      // Open drum rim showing coiled mainspring inside
      const drumWall = new THREE.Mesh(
        new THREE.CylinderGeometry(0.95, 0.95, 0.28, 48, 1, true),
        barrelWheelMat
      );
      drumWall.position.y = 0.2;
      drumWall.castShadow = true;
      barrelGroup.add(drumWall);

      const drumRim = new THREE.Mesh(
        new THREE.TorusGeometry(0.94, 0.036, 12, 56),
        goldMat
      );
      drumRim.rotation.x = Math.PI / 2;
      drumRim.position.y = 0.34;
      barrelGroup.add(drumRim);

      // Visible coiled blued steel mainspring inside the drum
      const msPoints: THREE.Vector3[] = [];
      const msTurns = 5.2;
      const msSteps = 180;
      for (let i = 0; i <= msSteps; i++) {
        const u = i / msSteps;
        const a = u * Math.PI * 2 * msTurns;
        const r = 0.16 + u * 0.72;
        msPoints.push(new THREE.Vector3(Math.cos(a) * r, 0.22, Math.sin(a) * r));
      }
      const msCurve = new THREE.CatmullRomCurve3(msPoints);
      const mainspring = new THREE.Mesh(
        new THREE.TubeGeometry(msCurve, 180, 0.019, 6, false),
        bluedSteelMat
      );
      barrelGroup.add(mainspring);

      const barrelArbor = new THREE.Mesh(
        new THREE.CylinderGeometry(0.11, 0.11, 0.56, 20),
        darkSteelMat
      );
      barrelArbor.position.y = 0.16;
      barrelGroup.add(barrelArbor);

      // Ratchet cap screw on top
      const barrelRatchetScrew = createSlottedScrew(0.13, 0.07, bluedSteelMat, slotDarkMat);
      barrelRatchetScrew.position.y = 0.45;
      barrelGroup.add(barrelRatchetScrew);

      tagInteractivePart(barrelGroup, 'barrel');
      root.add(barrelGroup);

      // === 3. Center Wheel ===
      const centerGroup = new THREE.Group();
      centerGroup.position.set(POS_CENTER.x, 0, POS_CENTER.z);
      partGroups.centerWheel = centerGroup;
      const centerWheelMat = makeHighlightable('centerWheel', rhodiumWheelMat);

      const centerGear = new THREE.Mesh(
        createInvoluteGearGeometry({
          teeth: CENTER_TEETH,
          module: GEAR_MODULE,
          thickness: 0.13,
          spokes: 5,
          boreRadius: 0.085,
          hubRadius: 0.19,
          rimWidth: 0.12,
          bevel: 0.011,
        }),
        centerWheelMat
      );
      centerGear.castShadow = true;
      centerGear.receiveShadow = true;
      centerGroup.add(centerGear);

      const centerPinion = new THREE.Mesh(
        new THREE.CylinderGeometry(0.12, 0.12, 0.52, 20),
        darkSteelMat
      );
      centerPinion.position.y = 0.18;
      centerGroup.add(centerPinion);

      // Separate central blued Hour & Minute hands group so it lifts nicely on explode
      const handsGroup = new THREE.Group();
      handsGroup.position.set(POS_CENTER.x, 0, POS_CENTER.z);

      const makeHand = (length: number, width: number, yOff: number) => {
        const s = new THREE.Shape();
        s.moveTo(-length * 0.16, -width * 0.55);
        s.lineTo(length * 0.72, -width * 0.45);
        s.lineTo(length, 0);
        s.lineTo(length * 0.72, width * 0.45);
        s.lineTo(-length * 0.16, width * 0.55);
        s.closePath();
        const g = new THREE.ExtrudeGeometry(s, {
          depth: 0.028,
          bevelEnabled: true,
          bevelThickness: 0.008,
          bevelSize: 0.006,
          bevelSegments: 2,
        });
        g.rotateX(-Math.PI / 2);
        const mesh = new THREE.Mesh(g, bluedSteelMat);
        mesh.position.y = yOff;
        mesh.castShadow = true;
        return mesh;
      };

      const hourHand = makeHand(1.72, 0.145, 0.0);
      const minuteHand = makeHand(2.68, 0.095, 0.055);
      const handCap = new THREE.Mesh(
        new THREE.CylinderGeometry(0.115, 0.13, 0.13, 24),
        goldMat
      );
      handCap.position.y = 0.055;
      handsGroup.add(hourHand, minuteHand, handCap);
      tagInteractivePart(handsGroup, 'centerWheel');
      root.add(handsGroup);

      tagInteractivePart(centerGroup, 'centerWheel');
      root.add(centerGroup);

      // === 4. Third Wheel ===
      const thirdGroup = new THREE.Group();
      thirdGroup.position.set(POS_THIRD.x, 0, POS_THIRD.z);
      partGroups.thirdWheel = thirdGroup;
      const thirdWheelMat = makeHighlightable('thirdWheel', brassMat);

      const thirdGear = new THREE.Mesh(
        createInvoluteGearGeometry({
          teeth: THIRD_TEETH,
          module: GEAR_MODULE,
          thickness: 0.12,
          spokes: 5,
          boreRadius: 0.075,
          hubRadius: 0.18,
          rimWidth: 0.12,
          bevel: 0.01,
        }),
        thirdWheelMat
      );
      thirdGear.castShadow = true;
      thirdGear.receiveShadow = true;
      thirdGroup.add(thirdGear);

      const thirdArbor = new THREE.Mesh(
        new THREE.CylinderGeometry(0.08, 0.08, 0.48, 16),
        darkSteelMat
      );
      thirdArbor.position.y = 0.12;
      thirdGroup.add(thirdArbor);
      tagInteractivePart(thirdGroup, 'thirdWheel');
      root.add(thirdGroup);

      // === 5. Fourth Wheel (with sweeping blued small seconds hand) ===
      const fourthGroup = new THREE.Group();
      fourthGroup.position.set(POS_FOURTH.x, 0, POS_FOURTH.z);
      partGroups.fourthWheel = fourthGroup;
      const fourthWheelMat = makeHighlightable('fourthWheel', rhodiumWheelMat);

      const fourthGear = new THREE.Mesh(
        createInvoluteGearGeometry({
          teeth: FOURTH_TEETH,
          module: GEAR_MODULE,
          thickness: 0.11,
          spokes: 5,
          boreRadius: 0.068,
          hubRadius: 0.15,
          rimWidth: 0.1,
          bevel: 0.01,
        }),
        fourthWheelMat
      );
      fourthGear.castShadow = true;
      fourthGear.receiveShadow = true;
      fourthGroup.add(fourthGear);

      const fourthArbor = new THREE.Mesh(
        new THREE.CylinderGeometry(0.065, 0.065, 0.56, 16),
        darkSteelMat
      );
      fourthArbor.position.y = 0.18;
      fourthGroup.add(fourthArbor);

      const smallSeconds = makeHand(0.72, 0.036, 0.44);
      fourthGroup.add(smallSeconds);
      tagInteractivePart(fourthGroup, 'fourthWheel');
      root.add(fourthGroup);

      // === 6. Swiss Club-Tooth Escape Wheel ===
      const escapeGroup = new THREE.Group();
      escapeGroup.position.set(POS_ESCAPE.x, 0, POS_ESCAPE.z);
      partGroups.escapeWheel = escapeGroup;
      const escapeWheelMat = makeHighlightable('escapeWheel', goldMat);

      const escapeGear = new THREE.Mesh(
        createClubEscapeWheelGeometry(ESCAPE_TEETH, GEAR_MODULE, 0.095),
        escapeWheelMat
      );
      escapeGear.castShadow = true;
      escapeGear.receiveShadow = true;
      escapeGroup.add(escapeGear);

      const escapeArbor = new THREE.Mesh(
        new THREE.CylinderGeometry(0.055, 0.055, 0.46, 16),
        darkSteelMat
      );
      escapeArbor.position.y = 0.12;
      escapeGroup.add(escapeArbor);
      tagInteractivePart(escapeGroup, 'escapeWheel');
      root.add(escapeGroup);

      // === 7. Pallet Fork ===
      const palletGroup = new THREE.Group();
      palletGroup.position.set(POS_PALLET.x, 0, POS_PALLET.z);
      partGroups.palletFork = palletGroup;
      const palletMat = makeHighlightable('palletFork', darkSteelMat);

      const forkBody = new THREE.Group();
      // Lever arm toward balance
      const lever = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.065, 0.075), palletMat);
      lever.position.set(-0.28, 0, 0);
      lever.castShadow = true;
      forkBody.add(lever);

      // Cross anchor arms toward escape wheel
      const armA = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.07, 0.42), palletMat);
      armA.position.set(0.12, 0, 0.22);
      armA.rotation.y = 0.42;
      forkBody.add(armA);

      const armB = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.07, 0.42), palletMat);
      armB.position.set(0.12, 0, -0.22);
      armB.rotation.y = -0.42;
      forkBody.add(armB);

      // Glowing ruby pallet stones
      const stoneA = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.085, 0.14), rubyMat);
      stoneA.position.set(0.24, 0.005, 0.34);
      stoneA.rotation.y = 0.45;
      forkBody.add(stoneA);

      const stoneB = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.085, 0.14), rubyMat);
      stoneB.position.set(0.24, 0.005, -0.34);
      stoneB.rotation.y = -0.45;
      forkBody.add(stoneB);

      const forkPivot = new THREE.Mesh(
        new THREE.CylinderGeometry(0.065, 0.065, 0.32, 16),
        goldMat
      );
      forkBody.add(forkPivot);
      // Orient lever toward balance wheel
      forkBody.rotation.y = Math.atan2(-(POS_BALANCE.z - POS_PALLET.z), POS_BALANCE.x - POS_PALLET.x) + Math.PI;
      palletGroup.add(forkBody);
      tagInteractivePart(palletGroup, 'palletFork');
      root.add(palletGroup);

      // === 8. Balance Wheel & Pulsing Blue Hairspring ===
      const balanceGroup = new THREE.Group();
      balanceGroup.position.set(POS_BALANCE.x, 0, POS_BALANCE.z);
      partGroups.balanceWheel = balanceGroup;
      const balanceRimMat = makeHighlightable('balanceWheel', goldMat);

      const balanceSpinGroup = new THREE.Group();
      balanceGroup.add(balanceSpinGroup);

      const balanceRim = new THREE.Mesh(
        new THREE.TorusGeometry(0.84, 0.068, 16, 64),
        balanceRimMat
      );
      balanceRim.rotation.x = Math.PI / 2;
      balanceRim.castShadow = true;
      balanceSpinGroup.add(balanceRim);

      // Crossbar spokes
      const crossBar = new THREE.Mesh(new THREE.BoxGeometry(1.64, 0.052, 0.1), balanceRimMat);
      crossBar.castShadow = true;
      balanceSpinGroup.add(crossBar);

      // 12 regulating rim screws
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        const screw = new THREE.Mesh(
          new THREE.CylinderGeometry(0.036, 0.036, 0.1, 10),
          brassMat
        );
        screw.rotation.z = Math.PI / 2;
        screw.rotation.y = -a;
        screw.position.set(Math.cos(a) * 0.92, 0, Math.sin(a) * 0.92);
        balanceSpinGroup.add(screw);
      }

      // Ruby impulse jewel
      const impulseJewel = new THREE.Mesh(
        new THREE.CylinderGeometry(0.05, 0.05, 0.14, 14),
        rubyMat
      );
      impulseJewel.position.set(0.24, -0.06, 0);
      balanceSpinGroup.add(impulseJewel);

      const balanceStaff = new THREE.Mesh(
        new THREE.CylinderGeometry(0.072, 0.072, 0.56, 20),
        darkSteelMat
      );
      balanceStaff.position.y = 0.06;
      balanceGroup.add(balanceStaff);

      // Dynamic breathing concentric blue hairspring ribbon (zero GC, analytical normals)
      const HS_SEGS = 192;
      const HS_TURNS = 5.4;
      const hsPositions = new Float32Array((HS_SEGS + 1) * 2 * 3);
      const hsNormals = new Float32Array((HS_SEGS + 1) * 2 * 3);
      const hsIndices: number[] = [];
      for (let i = 0; i < HS_SEGS; i++) {
        const v0 = i * 2;
        hsIndices.push(v0, v0 + 1, v0 + 2, v0 + 1, v0 + 3, v0 + 2);
      }
      const hsGeo = new THREE.BufferGeometry();
      const hsPosAttr = new THREE.BufferAttribute(hsPositions, 3);
      const hsNormAttr = new THREE.BufferAttribute(hsNormals, 3);
      hsGeo.setAttribute('position', hsPosAttr);
      hsGeo.setAttribute('normal', hsNormAttr);
      hsGeo.setIndex(hsIndices);
      const hairspringMat = new THREE.MeshStandardMaterial({
        color: '#3477f5',
        emissive: '#0c2c70',
        emissiveIntensity: 0.45,
        metalness: 0.9,
        roughness: 0.18,
        side: THREE.DoubleSide,
      });
      const hairspringMesh = new THREE.Mesh(hsGeo, hairspringMat);
      hairspringMesh.position.y = 0.18;
      balanceGroup.add(hairspringMesh);

      let lastHsAngle = Number.NaN;
      const updateHairspring = (oscAngle: number) => {
        if (Math.abs(oscAngle - lastHsAngle) < 1e-4) return;
        lastHsAngle = oscAngle;
        const breath = oscAngle * 0.068;
        for (let i = 0; i <= HS_SEGS; i++) {
          const u = i / HS_SEGS;
          const envelope = Math.sin(u * Math.PI); // pinned at collet (u=0) and stud (u=1)
          const r = 0.11 + u * 0.52 + breath * envelope * (0.4 + 0.6 * u);
          const a = u * Math.PI * 2 * HS_TURNS + oscAngle * (1 - u);
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          const x = ca * r;
          const z = sa * r;
          const base = i * 6;
          hsPositions[base] = x;
          hsPositions[base + 1] = -0.022;
          hsPositions[base + 2] = z;
          hsPositions[base + 3] = x;
          hsPositions[base + 4] = 0.022;
          hsPositions[base + 5] = z;
          hsNormals[base] = ca;
          hsNormals[base + 1] = 0;
          hsNormals[base + 2] = sa;
          hsNormals[base + 3] = ca;
          hsNormals[base + 4] = 0;
          hsNormals[base + 5] = sa;
        }
        hsPosAttr.needsUpdate = true;
        hsNormAttr.needsUpdate = true;
      };
      updateHairspring(0);
      tagInteractivePart(balanceGroup, 'balanceWheel');
      root.add(balanceGroup);

      // === 9. Sculpted Cutaway Top Bridge & Balance Cock ===
      const bridgeGroup = new THREE.Group();
      partGroups.topBridge = bridgeGroup;
      const topBridgeMat = makeHighlightable('topBridge', bridgeMat);

      const bridgeShape = new THREE.Shape();
      bridgeShape.moveTo(-2.75, 0.35);
      bridgeShape.quadraticCurveTo(-2.2, 1.95, -0.5, 1.92);
      bridgeShape.quadraticCurveTo(1.25, 1.85, 2.25, 0.3);
      bridgeShape.quadraticCurveTo(2.75, -0.9, 1.85, -2.05);
      bridgeShape.quadraticCurveTo(0.8, -2.6, -0.15, -2.18);
      bridgeShape.quadraticCurveTo(-0.4, -1.65, 0.35, -1.35);
      bridgeShape.quadraticCurveTo(1.05, -0.8, 0.65, 0.15);
      bridgeShape.quadraticCurveTo(0.15, 0.95, -0.85, 0.65);
      bridgeShape.quadraticCurveTo(-1.85, 0.25, -2.75, 0.35);
      // Cutout window above barrel mainspring
      const barrelWin = new THREE.Path();
      barrelWin.absarc(POS_BARREL.x, -POS_BARREL.z, 0.56, 0, Math.PI * 2, true);
      bridgeShape.holes.push(barrelWin);

      const bridgeGeo = new THREE.ExtrudeGeometry(bridgeShape, {
        depth: 0.14,
        bevelEnabled: true,
        bevelThickness: 0.025,
        bevelSize: 0.025,
        bevelSegments: 2,
      });
      bridgeGeo.rotateX(-Math.PI / 2);
      bridgeGeo.computeVertexNormals();

      const mainBridgeMesh = new THREE.Mesh(bridgeGeo, topBridgeMat);
      mainBridgeMesh.castShadow = true;
      mainBridgeMesh.receiveShadow = true;
      bridgeGroup.add(mainBridgeMesh);

      // Separate sculpted balance cock
      const cockShape = new THREE.Shape();
      cockShape.moveTo(-2.95, 1.2);
      cockShape.quadraticCurveTo(-2.3, 0.45, -1.1, 0.85);
      cockShape.quadraticCurveTo(-0.62, 1.48, -1.1, 2.02);
      cockShape.quadraticCurveTo(-2.15, 2.38, -2.95, 1.2);
      const cockGeo = new THREE.ExtrudeGeometry(cockShape, {
        depth: 0.12,
        bevelEnabled: true,
        bevelThickness: 0.02,
        bevelSize: 0.02,
        bevelSegments: 2,
      });
      cockGeo.rotateX(-Math.PI / 2);
      cockGeo.computeVertexNormals();
      const cockMesh = new THREE.Mesh(cockGeo, topBridgeMat);
      cockMesh.position.y = 0.04;
      cockMesh.castShadow = true;
      bridgeGroup.add(cockMesh);

      // Bridge jewel chatons & blued slotted screws
      for (const p of [POS_BARREL, POS_THIRD, POS_FOURTH, POS_ESCAPE, POS_BALANCE]) {
        const j = createRubyBearing(0.11, rubyMat, goldMat);
        j.position.set(p.x, 0.165, p.z);
        bridgeGroup.add(j);
      }

      const screwCoords: Array<[number, number]> = [
        [-2.42, -0.52],
        [1.92, -0.45],
        [1.56, 1.52],
        [-0.92, -1.42],
        [-2.48, -1.52],
      ];
      for (const [sx, sz] of screwCoords) {
        const s = createSlottedScrew(0.11, 0.08, bluedSteelMat, slotDarkMat);
        s.position.set(sx, 0.18, sz);
        bridgeGroup.add(s);
      }
      tagInteractivePart(bridgeGroup, 'topBridge');
      root.add(bridgeGroup);

      // === Hairline Brass Vertical Alignment Guides (appear when exploded) ===
      const guideLineMat = new THREE.LineBasicMaterial({
        color: '#d9b56c',
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const guidePositions: number[] = [];
      for (const p of [POS_BARREL, POS_CENTER, POS_THIRD, POS_FOURTH, POS_ESCAPE, POS_BALANCE]) {
        guidePositions.push(p.x, 0.05, p.z, p.x, 3.6, p.z);
      }
      const guideGeo = new THREE.BufferGeometry();
      guideGeo.setAttribute('position', new THREE.Float32BufferAttribute(guidePositions, 3));
      const guideLines = new THREE.LineSegments(guideGeo, guideLineMat);
      root.add(guideLines);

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
        new THREE.CylinderGeometry(0.24, 0.28, 0.26, 20),
        fuseCapMat
      );
      fuseBody.castShadow = true;
      fuseChargeGroup.add(fuseBody);
      const fuseCollar = new THREE.Mesh(
        new THREE.TorusGeometry(0.26, 0.036, 10, 24),
        goldMat
      );
      fuseCollar.rotation.x = Math.PI / 2;
      fuseCollar.position.y = -0.08;
      fuseChargeGroup.add(fuseCollar);
      const fuseCore = new THREE.Mesh(
        new THREE.CylinderGeometry(0.16, 0.16, 0.06, 16),
        fuseGlowMat
      );
      fuseCore.position.y = 0.135;
      fuseChargeGroup.add(fuseCore);
      const fuseWickCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0.15, 0),
        new THREE.Vector3(0.05, 0.3, 0.03),
        new THREE.Vector3(0.16, 0.42, -0.04),
      ]);
      const fuseWick = new THREE.Mesh(
        new THREE.TubeGeometry(fuseWickCurve, 12, 0.022, 6, false),
        darkSteelMat
      );
      fuseChargeGroup.add(fuseWick);
      const fuseSparkMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(2.4, 2.0, 1.0),
        toneMapped: false,
      });
      const fuseSparkTip = new THREE.Mesh(
        new THREE.SphereGeometry(0.065, 10, 8),
        fuseSparkMat
      );
      fuseSparkTip.position.set(0.16, 0.42, -0.04);
      fuseChargeGroup.add(fuseSparkTip);
      const fuseLight = new THREE.PointLight('#ff8f32', 0, 7, 1.5);
      fuseLight.position.set(0, 0.38, 0);
      fuseChargeGroup.add(fuseLight);
      scene.add(fuseChargeGroup);

      // Golden translucent shockwave ring + secondary outer echo ring
      const shockMat = new THREE.MeshBasicMaterial({
        color: '#ffd982',
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const shockRing = new THREE.Mesh(
        new THREE.RingGeometry(0.72, 1.0, 64),
        shockMat
      );
      shockRing.rotation.x = -Math.PI / 2;
      shockRing.position.set(0, 0.55, 0);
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
        new THREE.TorusGeometry(0.95, 0.045, 10, 64),
        shockEchoMat
      );
      shockEcho.rotation.x = Math.PI / 2;
      shockEcho.position.set(0, 0.55, 0);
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
        size: 0.28,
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

      // Blast body states for all 10 precision assemblies
      const makeBlastBody = (
        id: string,
        obj: THREE.Object3D,
        dx: number,
        dy: number,
        dz: number,
        impulse: number,
        opts: {
          halfHeight: number;
          colliderKind: 'cylinder' | 'cuboid';
          colliderRadius?: number;
          colliderHX?: number;
          colliderHZ?: number;
          density?: number;
          groupBits?: number;
        }
      ): BlastBodyState => {
        const dir = new THREE.Vector3(dx, dy, dz).normalize();
        return {
          id,
          obj,
          dir,
          impulse,
          halfHeight: opts.halfHeight,
          colliderKind: opts.colliderKind,
          colliderRadius: opts.colliderRadius ?? 0.5,
          colliderHX: opts.colliderHX ?? 0.5,
          colliderHZ: opts.colliderHZ ?? 0.5,
          density: opts.density ?? 1.2,
          groupBits: opts.groupBits ?? CG_NESTED,
          restPos: new THREE.Vector3(),
          restQuat: new THREE.Quaternion(),
          rb: null,
          prevVy: 0,
          prevSpeed: 0,
        };
      };

      const blastBodies: Record<string, BlastBodyState> = {
        mainplate: makeBlastBody('mainplate', mainplateGroup, 0.08, 0.35, 0.14, 3.0, {
          halfHeight: 0.14,
          colliderKind: 'cylinder',
          colliderRadius: 3.45,
          density: 2.8,
          groupBits: CG_OUTER,
        }),
        barrel: makeBlastBody('barrel', barrelGroup, POS_BARREL.x, 1.35, POS_BARREL.z, 5.4, {
          halfHeight: 0.24,
          colliderKind: 'cylinder',
          colliderRadius: 0.94,
          density: 1.4,
          groupBits: CG_OUTER,
        }),
        center: makeBlastBody('center', centerGroup, -0.45, 1.6, 0.65, 5.0, {
          halfHeight: 0.18,
          colliderKind: 'cylinder',
          colliderRadius: 0.78,
          density: 1.2,
          groupBits: CG_NESTED,
        }),
        third: makeBlastBody('third', thirdGroup, POS_THIRD.x, 1.45, POS_THIRD.z, 5.8, {
          halfHeight: 0.16,
          colliderKind: 'cylinder',
          colliderRadius: 0.88,
          density: 1.2,
          groupBits: CG_NESTED,
        }),
        fourth: makeBlastBody('fourth', fourthGroup, POS_FOURTH.x, 1.75, POS_FOURTH.z, 6.2, {
          halfHeight: 0.18,
          colliderKind: 'cylinder',
          colliderRadius: 0.64,
          density: 1.0,
          groupBits: CG_NESTED,
        }),
        escape: makeBlastBody('escape', escapeGroup, POS_ESCAPE.x, 1.9, POS_ESCAPE.z, 6.6, {
          halfHeight: 0.14,
          colliderKind: 'cylinder',
          colliderRadius: 0.48,
          density: 0.9,
          groupBits: CG_NESTED,
        }),
        pallet: makeBlastBody('pallet', palletGroup, POS_PALLET.x, 2.0, POS_PALLET.z, 6.8, {
          halfHeight: 0.08,
          colliderKind: 'cuboid',
          colliderHX: 0.42,
          colliderHZ: 0.36,
          density: 0.8,
          groupBits: CG_NESTED,
        }),
        balance: makeBlastBody('balance', balanceGroup, POS_BALANCE.x, 1.85, POS_BALANCE.z, 5.9, {
          halfHeight: 0.15,
          colliderKind: 'cylinder',
          colliderRadius: 0.85,
          density: 1.1,
          groupBits: CG_OUTER,
        }),
        hands: makeBlastBody('hands', handsGroup, 0.35, 2.25, 0.45, 6.4, {
          halfHeight: 0.08,
          colliderKind: 'cuboid',
          colliderHX: 1.32,
          colliderHZ: 0.24,
          density: 0.6,
          groupBits: CG_NESTED,
        }),
        bridge: makeBlastBody('bridge', bridgeGroup, -0.28, 2.4, -0.32, 5.6, {
          halfHeight: 0.12,
          colliderKind: 'cylinder',
          colliderRadius: 2.15,
          density: 1.5,
          groupBits: CG_OUTER,
        }),
      };
      const blastBodyList = Object.values(blastBodies);

      let physicsWorld: RAPIER.World | null = null;
      let pendingBurst = false;
      let blastPhase: BlastPhase = 'intact';
      let fuseTimer = 0;
      let shockTimer = 0;
      let sparkTimer = 0;
      let shakeTimer = 0;
      const lastShakeOffset = new THREE.Vector3();
      const FUSE_DURATION = 0.45;
      const SHOCK_DURATION = 0.75;
      const SPARK_DURATION = 1.9;
      const SHAKE_DURATION = 0.36;
      const tmpQuat = new THREE.Quaternion();
      const tmpVec = new THREE.Vector3();

      const freePhysicsWorld = () => {
        for (const b of blastBodyList) {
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

      const computeRestPose = (
        id: string,
        e: number,
        trainBaseAngles: {
          barrel: number;
          center: number;
          third: number;
          fourth: number;
          escape: number;
          pallet: number;
        },
        outPos: THREE.Vector3,
        outQuat: THREE.Quaternion
      ) => {
        let rx = 0;
        let ry = 0;
        let rz = 0;
        let yaw = 0;
        switch (id) {
          case 'mainplate':
            ry = -e * 0.48;
            break;
          case 'barrel':
            rx = POS_BARREL.x; ry = 0.28 + e * 0.54; rz = POS_BARREL.z;
            yaw = trainBaseAngles.barrel;
            break;
          case 'center':
            rx = POS_CENTER.x; ry = 0.28 + e * 1.18; rz = POS_CENTER.z;
            yaw = trainBaseAngles.center;
            break;
          case 'third':
            rx = POS_THIRD.x; ry = 0.28 + e * 0.84; rz = POS_THIRD.z;
            yaw = trainBaseAngles.third;
            break;
          case 'fourth':
            rx = POS_FOURTH.x; ry = 0.28 + e * 1.54; rz = POS_FOURTH.z;
            yaw = trainBaseAngles.fourth;
            break;
          case 'escape':
            rx = POS_ESCAPE.x; ry = 0.28 + e * 1.88; rz = POS_ESCAPE.z;
            yaw = trainBaseAngles.escape;
            break;
          case 'pallet':
            rx = POS_PALLET.x; ry = 0.28 + e * 2.12; rz = POS_PALLET.z;
            yaw = trainBaseAngles.pallet;
            break;
          case 'balance':
            rx = POS_BALANCE.x; ry = 0.5 + e * 2.48; rz = POS_BALANCE.z;
            break;
          case 'hands':
            rx = POS_CENTER.x; ry = 0.72 + e * 2.86; rz = POS_CENTER.z;
            break;
          case 'bridge':
            ry = 0.62 + e * 3.28;
            break;
        }
        outPos.set(rx, ry, rz);
        outQuat.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, yaw);
      };

      const applyBlastToGroups = (
        escapeBaseY: number,
        trainBaseAngles: {
          barrel: number;
          center: number;
          third: number;
          fourth: number;
          escape: number;
          pallet: number;
        }
      ) => {
        if (blastPhase !== 'intact') return;
        mainplateGroup.position.set(0, -currentExplode * 0.48, 0);
        mainplateGroup.rotation.set(0, 0, 0);

        barrelGroup.position.set(POS_BARREL.x, 0.28 + currentExplode * 0.54, POS_BARREL.z);
        barrelGroup.rotation.set(0, trainBaseAngles.barrel, 0);

        centerGroup.position.set(POS_CENTER.x, 0.28 + currentExplode * 1.18, POS_CENTER.z);
        centerGroup.rotation.set(0, trainBaseAngles.center, 0);

        thirdGroup.position.set(POS_THIRD.x, 0.28 + currentExplode * 0.84, POS_THIRD.z);
        thirdGroup.rotation.set(0, trainBaseAngles.third, 0);

        fourthGroup.position.set(POS_FOURTH.x, 0.28 + currentExplode * 1.54, POS_FOURTH.z);
        fourthGroup.rotation.set(0, trainBaseAngles.fourth, 0);

        escapeGroup.position.set(POS_ESCAPE.x, escapeBaseY, POS_ESCAPE.z);
        escapeGroup.rotation.set(0, trainBaseAngles.escape, 0);

        palletGroup.position.set(POS_PALLET.x, 0.28 + currentExplode * 2.12, POS_PALLET.z);
        palletGroup.rotation.set(0, trainBaseAngles.pallet, 0);

        balanceGroup.position.set(POS_BALANCE.x, 0.5 + currentExplode * 2.48, POS_BALANCE.z);
        balanceGroup.rotation.set(0, 0, 0);

        handsGroup.position.set(POS_CENTER.x, 0.72 + currentExplode * 2.86, POS_CENTER.z);
        handsGroup.rotation.set(0, 0, 0);

        bridgeGroup.position.set(0, 0.62 + currentExplode * 3.28, 0);
        bridgeGroup.rotation.set(0, 0, 0);
      };

      const spawnRapierBlastWorld = (rapier: typeof RAPIER) => {
        freePhysicsWorld();
        const world = new rapier.World({ x: 0, y: -9.81, z: 0 });

        // Static walnut workbench ground collider (top surface exactly at TABLE_TOP_Y)
        const groundBody = world.createRigidBody(
          rapier.RigidBodyDesc.fixed().setTranslation(0, TABLE_TOP_Y - 0.25, 0)
        );
        world.createCollider(
          rapier.ColliderDesc.cuboid(10, 0.25, 10)
            .setRestitution(0.42)
            .setFriction(0.55)
            .setCollisionGroups(CG_ENV),
          groundBody
        );

        // 12-segment invisible circular containment wall ring (radius ≈ 6.0)
        const wallSegs = 12;
        const wallHalfW = WALL_RADIUS * Math.tan(Math.PI / wallSegs) + 0.25;
        for (let i = 0; i < wallSegs; i++) {
          const ang = (i / wallSegs) * Math.PI * 2;
          const wx = Math.cos(ang) * WALL_RADIUS;
          const wz = Math.sin(ang) * WALL_RADIUS;
          const qy = Math.sin(-ang * 0.5);
          const qw = Math.cos(-ang * 0.5);
          const wallBody = world.createRigidBody(
            rapier.RigidBodyDesc.fixed()
              .setTranslation(wx, TABLE_TOP_Y + 3.0, wz)
              .setRotation({ x: 0, y: qy, z: 0, w: qw })
          );
          world.createCollider(
            rapier.ColliderDesc.cuboid(0.22, 3.2, wallHalfW)
              .setRestitution(0.45)
              .setFriction(0.3)
              .setCollisionGroups(CG_ENV),
            wallBody
          );
        }

        // Dynamic rigid body for each watch assembly group
        blastBodyList.forEach((b, idx) => {
          b.restPos.copy(b.obj.position);
          b.restQuat.copy(b.obj.quaternion);

          // Tiny vertical launch clearance so stacked layers never suffer frame-0 depenetration spikes
          const liftClearance = b.id === 'mainplate' ? 0.06 : 0.14 + (idx % 4) * 0.09;
          const spawnY = Math.max(TABLE_TOP_Y + b.halfHeight + 0.05, b.obj.position.y + liftClearance);

          const rbDesc = rapier.RigidBodyDesc.dynamic()
            .setTranslation(b.obj.position.x, spawnY, b.obj.position.z)
            .setRotation({
              x: b.obj.quaternion.x,
              y: b.obj.quaternion.y,
              z: b.obj.quaternion.z,
              w: b.obj.quaternion.w,
            })
            .setLinearDamping(0.42)
            .setAngularDamping(0.5)
            .setCanSleep(true);
          const rb = world.createRigidBody(rbDesc);
          rb.enableCcd(true);

          const colDesc =
            b.colliderKind === 'cylinder'
              ? rapier.ColliderDesc.cylinder(b.halfHeight, b.colliderRadius)
              : rapier.ColliderDesc.cuboid(b.colliderHX, b.halfHeight, b.colliderHZ);
          colDesc
            .setDensity(b.density)
            .setRestitution(0.42)
            .setFriction(0.55)
            .setCollisionGroups(b.groupBits);
          world.createCollider(colDesc, rb);

          // Apply mass-scaled radial/upward blast impulse + tumbling torque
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
          const spinScale = mass * (b.id === 'mainplate' ? 0.35 : 0.95);
          rb.applyTorqueImpulse(
            {
              x: sign * (1.2 + (idx % 3) * 0.5) * spinScale,
              y: (idx % 2 === 0 ? -1 : 1) * (1.4 + (idx % 4) * 0.35) * spinScale,
              z: sign * (0.95 + ((idx + 1) % 3) * 0.42) * spinScale,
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

        // Launch radial shockwave rings
        shockRing.visible = true;
        shockRing.scale.setScalar(0.2);
        shockMat.opacity = 0.85;
        shockEcho.visible = true;
        shockEcho.scale.setScalar(0.18);
        shockEchoMat.opacity = 0.92;

        // Burst 60 sparks outward
        sparkPoints.visible = true;
        sparkMat.opacity = 1;
        for (let i = 0; i < SPARK_COUNT; i++) {
          const theta = (i / SPARK_COUNT) * Math.PI * 2 + Math.sin(i * 12.7) * 0.35;
          const elev = 0.15 + ((i * 37) % 100) / 100 * 1.15 - 0.35;
          const spd = 2.8 + ((i * 53) % 100) / 100 * 5.6;
          sparkPositions[i * 3] = Math.cos(theta) * 0.15;
          sparkPositions[i * 3 + 1] = 0.52;
          sparkPositions[i * 3 + 2] = Math.sin(theta) * 0.15;
          sparkVels[i].set(
            Math.cos(theta) * spd,
            elev * spd * 0.85 + 0.8,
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
          applyBlastToGroups(0.28 + currentExplode * 1.88, cachedTrainAngles);
          return;
        }
        if (!stateRef.current.muted) {
          sound.playMagneticSnap();
        }
        setPhase('reassembling');
      };

      const cachedTrainAngles = {
        barrel: 0,
        center: 0,
        third: 0,
        fourth: 0,
        escape: 0,
        pallet: 0,
      };

      // === Initial exact meshing offsets (in (x,-z) convention) ===
      const thetaBarrel0 = 0;
      const thetaCenter0 =
        PHI_CENTER_TO_BARREL +
        Math.PI +
        Math.PI / CENTER_TEETH -
        (thetaBarrel0 - PHI_CENTER_TO_BARREL) * (BARREL_TEETH / CENTER_TEETH);

      const applyGearAngles = (
        escapeAngle: number,
        trainAngle: number,
        syncHandsToClock: boolean
      ) => {
        cachedTrainAngles.escape = escapeAngle;

        // Fourth wheel meshes smoothly with continuous upstream train angle
        const phiEF = PHI_FOURTH_TO_ESCAPE + Math.PI;
        const thetaFourth =
          phiEF +
          Math.PI +
          Math.PI / FOURTH_TEETH -
          (trainAngle - phiEF) * (ESCAPE_TEETH / FOURTH_TEETH);
        cachedTrainAngles.fourth = thetaFourth;

        // Third wheel meshes with fourth wheel
        const phiFT = PHI_THIRD_TO_FOURTH + Math.PI;
        const thetaThird =
          phiFT +
          Math.PI +
          Math.PI / THIRD_TEETH -
          (thetaFourth - phiFT) * (FOURTH_TEETH / THIRD_TEETH);
        cachedTrainAngles.third = thetaThird;

        // Center wheel meshes with third wheel
        const phiTC = PHI_CENTER_TO_THIRD + Math.PI;
        const thetaCenter =
          phiTC +
          Math.PI +
          Math.PI / CENTER_TEETH -
          (thetaThird - phiTC) * (THIRD_TEETH / CENTER_TEETH);
        cachedTrainAngles.center = thetaCenter;

        // Barrel meshes with center wheel
        const thetaBarrel =
          PHI_CENTER_TO_BARREL +
          Math.PI +
          Math.PI / BARREL_TEETH -
          (thetaCenter - PHI_CENTER_TO_BARREL) * (CENTER_TEETH / BARREL_TEETH);
        cachedTrainAngles.barrel = thetaBarrel;

        if (blastPhase === 'intact') {
          escapeGroup.rotation.y = escapeAngle;
          fourthGroup.rotation.y = thetaFourth;
          thirdGroup.rotation.y = thetaThird;
          centerGroup.rotation.y = thetaCenter;
          barrelGroup.rotation.y = thetaBarrel;
        }

        if (syncHandsToClock) {
          const now = new Date();
          const sec = now.getSeconds() + now.getMilliseconds() / 1000;
          const min = now.getMinutes() + sec / 60;
          const hr = (now.getHours() % 12) + min / 60;
          // Dial convention: 12 o'clock is -Z (rotation.y = +PI/2), clockwise decreases angle
          hourHand.rotation.y = Math.PI / 2 - (hr / 12) * Math.PI * 2;
          minuteHand.rotation.y = Math.PI / 2 - (min / 60) * Math.PI * 2;
          smallSeconds.rotation.y =
            Math.PI / 2 - (sec / 60) * Math.PI * 2 - thetaFourth;
        } else {
          minuteHand.rotation.y = thetaCenter - thetaCenter0;
          hourHand.rotation.y = (thetaCenter - thetaCenter0) * 0.25 + 1.05;
          smallSeconds.rotation.y = 0;
        }
      };

      // Kinematics state
      const SMOOTH_BEAT_HZ = 2.5; // serene Spring Drive harmonic resonance
      const HIGH_BEAT_HZ = 4.0; // crisp 4 Hz (8 ticks/sec, 28,800 vph)
      const ESCAPE_STEP = (Math.PI * 2) / ESCAPE_TEETH;
      const HALF_TOOTH = ESCAPE_STEP * 0.5;
      let stepAccum = 0; // monotonic continuous beat count across mode switches
      let prevBeatIdx = 0;
      let displayedEscapeAngle = 0;
      let crownSpinAngle = 0;
      let mainspringTwist = 0;
      let ratchetAccum = 0;
      let lastReportedPower = 78;
      let powerUiTimer = 0;
      let currentExplode = stateRef.current.explodeTarget;
      let currentBridgeOpacity = stateRef.current.cutawayBridge ? 0.34 : 1;

      const applyMainspringVisual = (powerPct: number) => {
        // Coils tighten subtly as power reserve rises from 0% to 100%
        const coilScale = 1.0 - (powerPct / 100) * 0.22;
        mainspring.scale.set(coilScale, 1, coilScale);
        mainspring.rotation.y = mainspringTwist;
      };

      const applyExplode = (e: number) => {
        applyBlastToGroups(0.28 + e * 1.88, cachedTrainAngles);
        const guideHide = blastPhase === 'intact' ? 1 : 0;
        guideLineMat.opacity = Math.min(0.45, Math.max(0, (e - 0.04) * 0.65)) * guideHide;
      };

      applyGearAngles(0, 0, stateRef.current.realTime);
      applyMainspringVisual(stateRef.current.powerReserve);
      applyExplode(currentExplode);

      // Raycasting for interactive part highlight + brass winding crown
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      let pointerDownX = 0;
      let pointerDownY = 0;
      let draggingCrown = false;
      let hoveringCrown = false;
      let lastCrownY = 0;
      let suppressNextClick = false;

      const setCrownUiActive = (active: boolean) => {
        setCrownActive((prev) => (prev === active ? prev : active));
      };

      const hitTestCrown = (clientX: number, clientY: number): boolean => {
        const rect = canvas.getBoundingClientRect();
        pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        return raycaster.intersectObject(crownSpinGroup, true).length > 0;
      };

      const hitTestPart = (clientX: number, clientY: number): string | null => {
        const rect = canvas.getBoundingClientRect();
        pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const hits = raycaster.intersectObjects(Object.values(partGroups), true);
        for (const h of hits) {
          const partId = h.object.userData.partId as string | undefined;
          if (partId && PART_META[partId]) return partId;
        }
        return null;
      };

      const onPointerDown = (ev: PointerEvent) => {
        if (blastPhase === 'intact' && hitTestCrown(ev.clientX, ev.clientY)) {
          draggingCrown = true;
          suppressNextClick = true;
          lastCrownY = ev.clientY;
          controls.enabled = false;
          canvas.style.cursor = 'ns-resize';
          setCrownUiActive(true);
          ev.stopPropagation();
          return;
        }
        pointerDownX = ev.clientX;
        pointerDownY = ev.clientY;
      };

      const onPointerMove = (ev: PointerEvent) => {
        if (draggingCrown) {
          const dy = lastCrownY - ev.clientY; // drag up = wind tighter
          lastCrownY = ev.clientY;
          crownSpinAngle += dy * 0.036;
          crownSpinGroup.rotation.x = crownSpinAngle;
          if (dy > 0) {
            stateRef.current.powerReserve = Math.min(
              100,
              stateRef.current.powerReserve + dy * 0.28
            );
            mainspringTwist += dy * 0.015;
            ratchetAccum += dy * 0.036;
            while (ratchetAccum >= 0.3) {
              ratchetAccum -= 0.3;
              if (!stateRef.current.muted) {
                sound.playRatchetClick();
              }
            }
            const rounded = Math.round(stateRef.current.powerReserve);
            if (rounded !== lastReportedPower) {
              lastReportedPower = rounded;
              setPowerReserveUi(rounded);
            }
            applyMainspringVisual(stateRef.current.powerReserve);
          }
          if (stateRef.current.paused) {
            composer.render();
          }
          return;
        }

        const overCrown = hitTestCrown(ev.clientX, ev.clientY);
        if (overCrown !== hoveringCrown) {
          hoveringCrown = overCrown;
          setCrownUiActive(overCrown);
          if (overCrown) {
            stateRef.current.hoveredPartId = null;
            setHoveredName(null);
            canvas.style.cursor = 'ns-resize';
            return;
          }
        }
        if (overCrown) return;

        const id = hitTestPart(ev.clientX, ev.clientY);
        if (id !== stateRef.current.hoveredPartId) {
          stateRef.current.hoveredPartId = id;
          canvas.style.cursor = id ? 'pointer' : 'grab';
          setHoveredName(id ? PART_META[id].name : null);
        }
      };

      const onPointerUp = (ev: PointerEvent) => {
        if (draggingCrown) {
          draggingCrown = false;
          controls.enabled = true;
          const stillOver = hitTestCrown(ev.clientX, ev.clientY);
          hoveringCrown = stillOver;
          setCrownUiActive(stillOver);
          canvas.style.cursor = stillOver ? 'ns-resize' : 'grab';
          return;
        }
        if (suppressNextClick) {
          suppressNextClick = false;
          return;
        }
        const dist = Math.hypot(ev.clientX - pointerDownX, ev.clientY - pointerDownY);
        if (dist > 5) return; // ignore orbit drags
        const id = hitTestPart(ev.clientX, ev.clientY);
        stateRef.current.selectedPartId = id;
        setSelectedPart(id ? PART_META[id] : null);
        if (id && !stateRef.current.muted) {
          sound.playSwitchClick();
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

      // Animation loop with pause-safe rAF
      let rafId = 0;
      let lastTime = performance.now();
      let disposed = false;

      const updateHighlightEmissive = () => {
        const sel = stateRef.current.selectedPartId;
        const hov = stateRef.current.hoveredPartId;
        for (const [id, mats] of Object.entries(partHighlightMeshes)) {
          const targetEmissive =
            id === sel ? 0.34 : id === hov ? 0.16 : 0;
          const colorHex = id === sel ? '#f5c76b' : '#b7d4ff';
          for (const mat of mats) {
            mat.emissive.set(colorHex);
            mat.emissiveIntensity += (targetEmissive - mat.emissiveIntensity) * 0.16;
          }
        }
        // Subtle warm highlight on brass crown when hovered or winding
        crownMat.emissive.set('#f5c76b');
        const crownTarget = draggingCrown ? 0.42 : hoveringCrown ? 0.2 : 0;
        crownMat.emissiveIntensity += (crownTarget - crownMat.emissiveIntensity) * 0.2;
      };

      const stepFrame = (dt: number) => {
        clearShakeFromCamera();
        const { explodeTarget, driveMode, speed, realTime, cutawayBridge } = stateRef.current;

        // Smooth explode interpolation
        currentExplode += (explodeTarget - currentExplode) * Math.min(1, dt * 8);

        // Smooth bridge cutaway translucency
        const bridgeTargetOp = cutawayBridge ? 0.28 : 1.0;
        currentBridgeOpacity += (bridgeTargetOp - currentBridgeOpacity) * Math.min(1, dt * 7);
        for (const mat of partHighlightMeshes.topBridge ?? []) {
          mat.opacity = currentBridgeOpacity;
          mat.depthWrite = currentBridgeOpacity > 0.72;
        }

        // Power reserve drains gently while running (unless realTime sync is active)
        let torqueFactor = 1.0;
        if (speed > 0 && !realTime && blastPhase === 'intact') {
          if (stateRef.current.powerReserve > 0) {
            stateRef.current.powerReserve = Math.max(
              0,
              stateRef.current.powerReserve - dt * 0.55 * speed
            );
          }
          // Soft coast-down only in the last 5% of reserve
          torqueFactor = Math.min(1, stateRef.current.powerReserve / 5);
          powerUiTimer += dt;
          if (powerUiTimer >= 0.25) {
            powerUiTimer = 0;
            const rounded = Math.round(stateRef.current.powerReserve);
            if (rounded !== lastReportedPower) {
              lastReportedPower = rounded;
              setPowerReserveUi(rounded);
            }
          }
        }
        applyMainspringVisual(stateRef.current.powerReserve);

        const effectiveSpeed = realTime ? Math.max(speed, 0.2) : speed * torqueFactor;
        const isHighBeat = driveMode === 'high-beat';

        // Balance wheel & escapement kinematics
        if (effectiveSpeed > 0.001) {
          const beatHz = isHighBeat ? HIGH_BEAT_HZ : SMOOTH_BEAT_HZ;
          stepAccum += dt * beatHz * 2 * effectiveSpeed;
          const beatIdx = Math.floor(stepAccum);
          const frac = stepAccum - beatIdx;

          if (beatIdx !== prevBeatIdx) {
            prevBeatIdx = beatIdx;
            if (isHighBeat && !stateRef.current.muted && blastPhase === 'intact') {
              sound.playBrassTick(beatIdx % 2 === 0);
            }
          }

          // Continuous resonant oscillation for golden balance wheel & blue hairspring
          const balanceOsc = Math.sin(stepAccum * Math.PI) * (isHighBeat ? 2.15 : 1.95);
          balanceSpinGroup.rotation.y = balanceOsc;
          updateHairspring(balanceOsc * 0.55);

          // Smooth uniform upstream gear train angle (zero stop-start stutter in both modes)
          const smoothTrainAngle = -stepAccum * HALF_TOOTH;

          if (isHighBeat) {
            // Crisp eased half-tooth impulse ONLY on escape wheel & pallet fork
            const forkSign = beatIdx % 2 === 0 ? 1 : -1;
            const t = Math.min(1, frac / 0.28);
            const eased = t * t * (3 - 2 * t);
            const forkAngle = (-forkSign + forkSign * 2 * eased) * 0.175;
            cachedTrainAngles.pallet += (forkAngle - cachedTrainAngles.pallet) * Math.min(1, dt * 28);

            const pulsedEscape = -(beatIdx + eased) * HALF_TOOTH;
            displayedEscapeAngle +=
              (pulsedEscape - displayedEscapeAngle) * Math.min(1, dt * 26);
          } else {
            // Spring Drive mode: entire train & escape wheel glide seamlessly
            const gentleFork = Math.sin(stepAccum * Math.PI) * 0.12;
            cachedTrainAngles.pallet += (gentleFork - cachedTrainAngles.pallet) * Math.min(1, dt * 14);
            displayedEscapeAngle +=
              (smoothTrainAngle - displayedEscapeAngle) * Math.min(1, dt * 16);
          }

          applyGearAngles(displayedEscapeAngle, smoothTrainAngle, realTime);
        } else if (realTime) {
          applyGearAngles(displayedEscapeAngle, -stepAccum * HALF_TOOTH, true);
        }

        // === Blast & Fuse State Machine ===
        if (blastPhase === 'fuse') {
          fuseTimer += dt;
          const u = Math.min(1, fuseTimer / FUSE_DURATION);
          // Crisp drop-in onto movement center
          const dropT = Math.min(1, fuseTimer / 0.13);
          const easedDrop = 1 - Math.pow(1 - dropT, 3);
          fuseChargeGroup.position.set(0, 1.95 * (1 - easedDrop) + 0.85 + currentExplode * 1.1, 0);
          fuseChargeGroup.scale.setScalar(1 + u * 0.18);
          const pulse = 0.5 + 0.5 * Math.sin(u * Math.PI * 10);
          fuseGlowMat.emissiveIntensity = 1.8 + pulse * 1.4 + u * 1.0;
          fuseSparkTip.scale.setScalar(0.8 + pulse * 1.35);
          fuseLight.intensity = 2.0 + pulse * 3.8;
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
            for (const b of blastBodyList) {
              const rb = b.rb;
              if (!rb) continue;
              const t = rb.translation();
              const r = rb.rotation();
              const v = rb.linvel();
              const speedNow = Math.hypot(v.x, v.y, v.z);
              const dvY = v.y - b.prevVy;
              const dSpeed = Math.abs(speedNow - b.prevSpeed);
              const nearTable = t.y - b.halfHeight < TABLE_TOP_Y + 0.32;
              const nearWall = Math.hypot(t.x, t.z) > WALL_RADIUS - 0.95;

              if (
                !stateRef.current.muted &&
                ((nearTable && dvY > 1.35) || (nearWall && dSpeed > 2.2))
              ) {
                const impact = Math.max(dvY, dSpeed * 0.75);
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
          for (const b of blastBodyList) {
            computeRestPose(b.id, currentExplode, cachedTrainAngles, tmpVec, tmpQuat);
            b.obj.position.lerp(tmpVec, pull);
            b.obj.quaternion.slerp(tmpQuat, pull);
            maxDist = Math.max(maxDist, b.obj.position.distanceTo(tmpVec));
            maxAngle = Math.max(maxAngle, b.obj.quaternion.angleTo(tmpQuat));
          }
          if (maxDist < 0.01 && maxAngle < 0.015) {
            setPhase('intact');
            applyBlastToGroups(0.28 + currentExplode * 1.88, cachedTrainAngles);
          }
        }

        // Update golden shockwave rings
        if (shockTimer > 0) {
          shockTimer = Math.max(0, shockTimer - dt);
          const p = 1 - shockTimer / SHOCK_DURATION;
          const eased = 1 - Math.pow(1 - p, 3);
          shockRing.scale.setScalar(0.35 + eased * 6.8);
          shockMat.opacity = (1 - p) * (1 - p) * 0.85;
          shockEcho.scale.setScalar(0.25 + eased * 5.2);
          shockEchoMat.opacity = (1 - p) * 0.75;
          if (shockTimer === 0) {
            shockRing.visible = false;
            shockEcho.visible = false;
          }
        }

        // Update 60 glowing sparks
        if (sparkTimer > 0) {
          sparkTimer = Math.max(0, sparkTimer - dt);
          const p = 1 - sparkTimer / SPARK_DURATION;
          const sparkDrag = Math.pow(0.16, dt);
          for (let i = 0; i < SPARK_COUNT; i++) {
            sparkPositions[i * 3] += sparkVels[i].x * dt;
            sparkPositions[i * 3 + 1] += sparkVels[i].y * dt;
            sparkPositions[i * 3 + 2] += sparkVels[i].z * dt;
            sparkVels[i].multiplyScalar(sparkDrag);
            sparkVels[i].y -= 0.45 * dt;
          }
          sparkPosAttr.needsUpdate = true;
          sparkMat.opacity = Math.max(0, 1 - p * p);
          if (sparkTimer === 0) {
            sparkPoints.visible = false;
          }
        }

        applyExplode(currentExplode);
        updateHighlightEmissive();
        controls.update();

        // Crisp brief micro-shake right after detonation (never drifts OrbitControls)
        if (shakeTimer > 0) {
          shakeTimer = Math.max(0, shakeTimer - dt);
          const mag = Math.pow(shakeTimer / SHAKE_DURATION, 1.8) * 0.28;
          lastShakeOffset.set(
            Math.sin(shakeTimer * 78) * mag,
            Math.cos(shakeTimer * 63) * mag * 0.8,
            Math.sin(shakeTimer * 51) * mag * 0.6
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

      // Render an immediate crisp frame even if initially paused
      stepFrame(0.016);
      if (!stateRef.current.paused) {
        kickLoop();
      }

      detonateFnRef.current = () => {
        if (blastPhase === 'blasted') {
          startReassemble(true);
          if (stateRef.current.paused) stepFrame(0.016);
          return;
        }
        if (blastPhase !== 'intact') return;
        // Pre-warm Rapier WASM in parallel during the 0.45s fuse countdown
        void ensureRapier().catch(() => {});
        fuseTimer = 0;
        pendingBurst = false;
        fuseChargeGroup.visible = true;
        fuseChargeGroup.position.set(0, 2.8, 0);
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
        stateRef.current.powerReserve = 78;
        lastReportedPower = 78;
        setPowerReserveUi(78);
        applyMainspringVisual(78);
        if (blastPhase === 'blasted' || blastPhase === 'fuse') {
          startReassemble(true);
        }
        stepFrame(0.016);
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
        perlageTex.dispose();
        brushedRhodiumTex.dispose();
        chapterTex.dispose();
        walnutPBR.dispose();
        brassPBR.dispose();
        benchMat.dispose();
        benchRimMat.dispose();
        rhodiumPlateMat.dispose();
        rhodiumWheelMat.dispose();
        crownMat.dispose();
        bridgeMat.dispose();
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

        {/* Bottom-center restrained HUD stack: power reserve bar + hover/part caption */}
        <div className="pointer-events-none absolute bottom-16 left-1/2 z-20 flex -translate-x-1/2 flex-col items-center gap-2 md:bottom-4">
          {/* Restrained floating caption pill for clicked part */}
          {selectedPart && (
            <div className="pointer-events-auto max-w-sm rounded-xl border border-amber-200/25 bg-neutral-950/75 px-4 py-2.5 text-neutral-100 shadow-xl backdrop-blur-md">
              <div className="flex items-center justify-between gap-4">
                <span className="text-xs font-semibold tracking-wide text-amber-200">
                  {selectedPart.name}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    stateRef.current.selectedPartId = null;
                    setSelectedPart(null);
                  }}
                  className="text-[10px] text-neutral-400 transition hover:text-neutral-200"
                >
                  收起
                </button>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-neutral-300">
                {selectedPart.role}
              </p>
            </div>
          )}

          {/* Subtle hover label when moving over parts before clicking */}
          {!selectedPart && hoveredName && (
            <div className="rounded-full border border-amber-200/20 bg-neutral-950/65 px-3.5 py-1.5 text-xs tracking-wide text-amber-100/90 backdrop-blur-md">
              {hoveredName} · 点击查看结构说明
            </div>
          )}

          {/* Minimal brass power-reserve line widget */}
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

          <div className="flex items-center gap-2.5 rounded-full border border-amber-200/18 bg-neutral-950/60 px-3 py-1.5 backdrop-blur-md">
            <span className="text-[10px] tracking-wider text-neutral-400">
              动力
            </span>
            <div className="relative h-[3px] w-16 overflow-hidden rounded-full bg-neutral-700/70">
              <div
                className="h-full rounded-full bg-gradient-to-r from-amber-500/80 to-amber-200/95 transition-[width] duration-150"
                style={{ width: `${Math.max(0, Math.min(100, powerReserveUi))}%` }}
              />
            </div>
            <span className="w-7 text-right font-mono text-[10px] tabular-nums text-amber-100/90">
              {powerReserveUi}%
            </span>
            {crownActive && (
              <span className="border-l border-amber-200/15 pl-2.5 text-[10px] tracking-wide text-amber-200/85">
                拖动右侧表冠上链
              </span>
            )}
          </div>
        </div>
      </div>
    );
  }
);

export default MechanicalExploded;
