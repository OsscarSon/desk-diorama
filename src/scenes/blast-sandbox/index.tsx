import {
  forwardRef,
  useCallback,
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
  createGradientBackdropTexture,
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

type StructureKind =
  | 'jenga-tower'
  | 'porcelain-stack'
  | 'domino-spiral'
  | 'marble-pyramid';
type ToolKind = 'bomb' | 'cannon' | 'vortex' | 'push';
type MaterialKind = 'wood' | 'ceramic' | 'metal' | 'glass';

interface DynamicPiece {
  id: number;
  rb: RAPIER.RigidBody;
  mesh: THREE.Object3D;
  materialKind: MaterialKind;
  pitchIndex: number;
  prevVy: number;
  prevSpeed: number;
  lastSoundAt: number;
  isCannonball?: boolean;
}

interface PlantedBomb {
  id: number;
  mesh: THREE.Group;
  ledMat: THREE.MeshStandardMaterial;
  attachedPiece: DynamicPiece | null;
  localOffset: THREE.Vector3;
  localQuat: THREE.Quaternion;
  worldPos: THREE.Vector3;
  phase: number;
  armedDetonate: boolean;
}

interface ShockwaveRing {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
  maxScale: number;
}

interface SparkBurst {
  points: THREE.Points;
  geo: THREE.BufferGeometry;
  mat: THREE.PointsMaterial;
  velocities: Float32Array;
  age: number;
  duration: number;
}

const TABLE_RADIUS = 7.2;
const TABLE_THICKNESS = 0.48;
const WALL_RADIUS = 6.95;
const WALL_HEIGHT = 5.0;
const GAP = 0.002;
const MAX_BOMBS = 6;
const MAX_CANNONBALLS = 10;
const DEFAULT_CAM_POS = new THREE.Vector3(6.8, 5.4, 8.2);
const DEFAULT_CAM_TARGET = new THREE.Vector3(0, 1.15, 0);

const TOOL_HINTS: Record<ToolKind, string> = {
  bomb: '左键贴定时炸弹 · 右键环绕 · Space 一键引爆',
  cannon: '左键发射黄铜炮球 · 右键环绕视角',
  vortex: '按住左键拖拽黑洞漩涡 · 松开抛飞 · 右键环绕',
  push: '左键点击或划过推飞刚体 · 右键环绕视角',
};

function parseStructure(v: unknown): StructureKind {
  if (
    v === 'jenga-tower' ||
    v === 'porcelain-stack' ||
    v === 'domino-spiral' ||
    v === 'marble-pyramid'
  ) {
    return v;
  }
  return 'jenga-tower';
}

function parseTool(v: unknown): ToolKind {
  if (v === 'bomb' || v === 'cannon' || v === 'vortex' || v === 'push') {
    return v;
  }
  return 'bomb';
}

function disposeObjectTree(root: THREE.Object3D, skipMats: Set<THREE.Material>, skipGeos: Set<THREE.BufferGeometry>): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry && mesh.geometry instanceof THREE.BufferGeometry && !skipGeos.has(mesh.geometry)) {
      mesh.geometry.dispose();
    }
    if (mesh.material) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (m && !skipMats.has(m)) {
          m.dispose();
        }
      }
    }
  });
}

function createPlateGeometry(outerRadius: number, height: number): THREE.LatheGeometry {
  const halfH = height * 0.5;
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0, -halfH),
    new THREE.Vector2(outerRadius * 0.62, -halfH),
    new THREE.Vector2(outerRadius * 0.66, -halfH + height * 0.16),
    new THREE.Vector2(outerRadius * 0.94, halfH * 0.55),
    new THREE.Vector2(outerRadius, halfH),
    new THREE.Vector2(outerRadius * 0.96, halfH),
    new THREE.Vector2(outerRadius * 0.88, halfH * 0.25),
    new THREE.Vector2(outerRadius * 0.58, -halfH + height * 0.34),
    new THREE.Vector2(0, -halfH + height * 0.34),
  ];
  return new THREE.LatheGeometry(pts, 28);
}

function createBowlGeometry(
  bottomRadius: number,
  topRadius: number,
  height: number
): THREE.LatheGeometry {
  const halfH = height * 0.5;
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0, -halfH),
    new THREE.Vector2(bottomRadius * 0.86, -halfH),
    new THREE.Vector2(bottomRadius * 0.88, -halfH + height * 0.1),
    new THREE.Vector2(bottomRadius * 1.08, -halfH + height * 0.28),
    new THREE.Vector2(topRadius * 0.98, halfH * 0.72),
    new THREE.Vector2(topRadius, halfH),
    new THREE.Vector2(topRadius * 0.91, halfH),
    new THREE.Vector2(topRadius * 0.86, halfH * 0.45),
    new THREE.Vector2(bottomRadius * 0.78, -halfH + height * 0.24),
    new THREE.Vector2(0, -halfH + height * 0.22),
  ];
  return new THREE.LatheGeometry(pts, 28);
}

function createCupGeometry(radius: number, height: number): THREE.LatheGeometry {
  const halfH = height * 0.5;
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0, -halfH),
    new THREE.Vector2(radius * 0.76, -halfH),
    new THREE.Vector2(radius * 0.92, -halfH + height * 0.22),
    new THREE.Vector2(radius * 0.98, halfH * 0.75),
    new THREE.Vector2(radius, halfH),
    new THREE.Vector2(radius * 0.88, halfH),
    new THREE.Vector2(radius * 0.84, halfH * 0.55),
    new THREE.Vector2(radius * 0.68, -halfH + height * 0.2),
    new THREE.Vector2(0, -halfH + height * 0.2),
  ];
  return new THREE.LatheGeometry(pts, 24);
}

export default forwardRef<SceneHandle, SceneProps>(function BlastSandbox(
  { values, paused, muted },
  ref
) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [physicsReady, setPhysicsReady] = useState(false);
  const [bombCount, setBombCount] = useState(0);

  const structureRef = useRef<StructureKind>(parseStructure(values.structure));
  const toolRef = useRef<ToolKind>(parseTool(values.tool));
  const slowMoRef = useRef<boolean>(Boolean(values.slowMo));
  const pausedRef = useRef<boolean>(paused);
  const mutedRef = useRef<boolean>(muted);

  const actionsRef = useRef<{
    detonateAll: () => void;
    respawn: () => void;
    reset: () => void;
    captureFrame: () => string | null;
    setMuted: (m: boolean) => void;
    setPaused: (p: boolean) => void;
  } | null>(null);

  // Sync incoming props to live refs
  useEffect(() => {
    const nextStructure = parseStructure(values.structure);
    const changed = nextStructure !== structureRef.current;
    structureRef.current = nextStructure;
    if (changed && actionsRef.current) {
      actionsRef.current.respawn();
    }
  }, [values.structure]);

  useEffect(() => {
    toolRef.current = parseTool(values.tool);
  }, [values.tool]);

  useEffect(() => {
    slowMoRef.current = Boolean(values.slowMo);
  }, [values.slowMo]);

  useEffect(() => {
    pausedRef.current = paused;
    actionsRef.current?.setPaused(paused);
  }, [paused]);

  useEffect(() => {
    mutedRef.current = muted;
    actionsRef.current?.setMuted(muted);
  }, [muted]);

  const handleDetonateClick = useCallback(() => {
    actionsRef.current?.detonateAll();
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      reset() {
        actionsRef.current?.reset();
      },
      setPaused(p: boolean) {
        pausedRef.current = p;
        actionsRef.current?.setPaused(p);
      },
      setMuted(m: boolean) {
        mutedRef.current = m;
        actionsRef.current?.setMuted(m);
      },
      captureFrame() {
        return actionsRef.current?.captureFrame() ?? null;
      },
      triggerAction(key: string) {
        if (key === 'detonateAll') {
          actionsRef.current?.detonateAll();
        } else if (key === 'respawn') {
          actionsRef.current?.respawn();
        }
      },
    }),
    []
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;

    // Create dedicated canvas inside useEffect for clean React StrictMode isolation
    const canvas = document.createElement('canvas');
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.cursor = 'crosshair';
    container.appendChild(canvas);

    const sound = new DioramaSound();
    sound.setMuted(mutedRef.current);

    // Renderer + Scene + Camera + PostFX
    const renderer = createDioramaRenderer(canvas, {
      shadows: true,
      exposure: 1.08,
    });
    const scene = new THREE.Scene();
    scene.background = createGradientBackdropTexture('#241d19', '#0c0a09', '#171210');
    scene.fog = new THREE.Fog('#120f0d', 20, 42);
    const envTex = createSoftStudioEnv(renderer, 'warm');
    scene.environment = envTex;

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 100);
    camera.position.copy(DEFAULT_CAM_POS);

    resizeDioramaRenderer(renderer, camera, width, height);

    const composer = createDioramaComposer(renderer, scene, camera, {
      strength: 0.22,
      radius: 0.38,
      threshold: 1.08,
    });

    const controls = new OrbitControls(camera, canvas);
    controls.target.copy(DEFAULT_CAM_TARGET);
    controls.enableDamping = true;
    controls.dampingFactor = 0.065;
    controls.minDistance = 4.2;
    controls.maxDistance = 21.0;
    controls.maxPolarAngle = Math.PI * 0.485;
    controls.minPolarAngle = 0.18;
    controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.ROTATE,
    };
    controls.update();

    // Shared PBR textures (disposed explicitly on cleanup)
    const walnutMaps = createPBRMaterialMaps('walnut', { repeatX: 3, repeatY: 3 });
    const brassMaps = createPBRMaterialMaps('brushed-brass', { repeatX: 2, repeatY: 2 });
    const brassRimMaps = createPBRMaterialMaps('brushed-brass', { repeatX: 8, repeatY: 1 });
    const ceramicCeladonMaps = createPBRMaterialMaps('ceramic-glaze', {
      repeatX: 1,
      repeatY: 1,
      tintHex: '#9ec4b6',
    });
    const ceramicIvoryMaps = createPBRMaterialMaps('ceramic-glaze', {
      repeatX: 1,
      repeatY: 1,
      tintHex: '#f1eadd',
    });
    const ceramicCobaltMaps = createPBRMaterialMaps('ceramic-glaze', {
      repeatX: 1,
      repeatY: 1,
      tintHex: '#43699e',
    });

    // Reusable studio lighting
    const hemiLight = new THREE.HemisphereLight('#fff2dc', '#30251f', 0.85);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight('#ffeed2', 2.4);
    keyLight.position.set(7.5, 13.0, 6.5);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 2;
    keyLight.shadow.camera.far = 32;
    const sBound = 8.4;
    keyLight.shadow.camera.left = -sBound;
    keyLight.shadow.camera.right = sBound;
    keyLight.shadow.camera.top = sBound;
    keyLight.shadow.camera.bottom = -sBound;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.025;
    keyLight.shadow.radius = 3;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight('#9dc2ea', 0.95);
    rimLight.position.set(-8.0, 6.5, -7.5);
    scene.add(rimLight);

    const fillLight = new THREE.DirectionalLight('#ffcf99', 0.45);
    fillLight.position.set(-5.0, 3.0, 8.0);
    scene.add(fillLight);

    // Single reusable blast flash PointLight (avoids shader recompiles)
    const blastFlashLight = new THREE.PointLight('#ff9a3d', 0, 18, 1.5);
    blastFlashLight.position.set(0, 1.5, 0);
    scene.add(blastFlashLight);
    let blastFlashEnergy = 0;

    // Static stage: Circular Walnut PBR Tabletop + Brushed-Brass Lip Rim + Inlaid Center Ring
    const stageGroup = new THREE.Group();
    scene.add(stageGroup);

    const tableMat = new THREE.MeshStandardMaterial({
      map: walnutMaps.map,
      normalMap: walnutMaps.normalMap,
      roughnessMap: walnutMaps.roughnessMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 0.72,
      metalness: 0.06,
      envMapIntensity: 0.95,
    });
    const tableMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(TABLE_RADIUS, TABLE_RADIUS * 0.992, TABLE_THICKNESS, 72),
      tableMat
    );
    tableMesh.position.y = -TABLE_THICKNESS * 0.5;
    tableMesh.receiveShadow = true;
    tableMesh.castShadow = true;
    tableMesh.userData.isTabletop = true;
    stageGroup.add(tableMesh);

    // Subtle dark stepped plinth underneath tabletop
    const plinthMat = new THREE.MeshStandardMaterial({
      color: '#1e1612',
      roughness: 0.75,
      metalness: 0.1,
    });
    const plinthMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(TABLE_RADIUS * 0.76, TABLE_RADIUS * 0.72, 0.36, 48),
      plinthMat
    );
    plinthMesh.position.y = -TABLE_THICKNESS - 0.18;
    stageGroup.add(plinthMesh);

    // Brushed-brass lip rim around circular tabletop
    const brassRimMat = new THREE.MeshStandardMaterial({
      map: brassRimMaps.map,
      normalMap: brassRimMaps.normalMap,
      roughnessMap: brassRimMaps.roughnessMap,
      metalness: 0.92,
      roughness: 0.28,
      envMapIntensity: 1.35,
    });
    const rimTorus = new THREE.Mesh(
      new THREE.TorusGeometry(TABLE_RADIUS, 0.095, 16, 96),
      brassRimMat
    );
    rimTorus.rotation.x = Math.PI * 0.5;
    rimTorus.position.y = -0.025;
    rimTorus.receiveShadow = true;
    rimTorus.castShadow = true;
    stageGroup.add(rimTorus);

    // Subtle inlaid brass center target rings & compass ticks
    const inlayMat = new THREE.MeshStandardMaterial({
      map: brassMaps.map,
      normalMap: brassMaps.normalMap,
      roughnessMap: brassMaps.roughnessMap,
      metalness: 0.88,
      roughness: 0.32,
      envMapIntensity: 1.25,
    });
    const makeInlayRing = (rIn: number, rOut: number, y: number, opacity = 0.75) => {
      const mat = inlayMat.clone();
      mat.transparent = opacity < 1;
      mat.opacity = opacity;
      const ring = new THREE.Mesh(new THREE.RingGeometry(rIn, rOut, 72), mat);
      ring.rotation.x = -Math.PI * 0.5;
      ring.position.y = y;
      ring.receiveShadow = true;
      stageGroup.add(ring);
    };
    makeInlayRing(1.52, 1.56, 0.002, 0.52);
    makeInlayRing(3.45, 3.49, 0.002, 0.38);
    makeInlayRing(5.4, 5.44, 0.002, 0.25);

    const tickGeo = new THREE.PlaneGeometry(0.03, 0.24);
    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * Math.PI * 2;
      const tick = new THREE.Mesh(tickGeo, inlayMat);
      tick.rotation.x = -Math.PI * 0.5;
      tick.rotation.z = -ang;
      tick.position.set(Math.sin(ang) * 5.62, 0.0025, Math.cos(ang) * 5.62);
      tick.receiveShadow = true;
      stageGroup.add(tick);
    }

    // Shared materials used across structures & tools (tracked so structure teardown doesn't dispose them)
    const sharedBrassMat = new THREE.MeshStandardMaterial({
      map: brassMaps.map,
      normalMap: brassMaps.normalMap,
      roughnessMap: brassMaps.roughnessMap,
      metalness: 0.94,
      roughness: 0.22,
      envMapIntensity: 1.55,
    });
    const sharedBombBodyMat = new THREE.MeshStandardMaterial({
      color: '#252629',
      roughness: 0.58,
      metalness: 0.35,
    });
    const sharedCeramicCeladon = new THREE.MeshPhysicalMaterial({
      map: ceramicCeladonMaps.map,
      normalMap: ceramicCeladonMaps.normalMap,
      roughnessMap: ceramicCeladonMaps.roughnessMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughness: 0.14,
      metalness: 0.02,
      clearcoat: 0.92,
      clearcoatRoughness: 0.08,
      envMapIntensity: 1.45,
    });
    const sharedCeramicIvory = new THREE.MeshPhysicalMaterial({
      map: ceramicIvoryMaps.map,
      normalMap: ceramicIvoryMaps.normalMap,
      roughnessMap: ceramicIvoryMaps.roughnessMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughness: 0.13,
      metalness: 0.02,
      clearcoat: 0.92,
      clearcoatRoughness: 0.08,
      envMapIntensity: 1.45,
    });
    const sharedCeramicCobalt = new THREE.MeshPhysicalMaterial({
      map: ceramicCobaltMaps.map,
      normalMap: ceramicCobaltMaps.normalMap,
      roughnessMap: ceramicCobaltMaps.roughnessMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughness: 0.12,
      metalness: 0.04,
      clearcoat: 0.95,
      clearcoatRoughness: 0.06,
      envMapIntensity: 1.55,
    });
    const sharedTrayWoodMat = new THREE.MeshStandardMaterial({
      map: walnutMaps.map,
      normalMap: walnutMaps.normalMap,
      roughnessMap: walnutMaps.roughnessMap,
      color: '#c9a684',
      roughness: 0.62,
      metalness: 0.08,
    });

    const sharedCannonGeo = new THREE.SphereGeometry(0.28, 24, 18);
    const sharedBombSphereGeo = new THREE.SphereGeometry(0.19, 20, 16);
    const sharedBombCapGeo = new THREE.CylinderGeometry(0.065, 0.082, 0.075, 16);
    const sharedBombLedGeo = new THREE.SphereGeometry(0.045, 12, 10);
    const sharedShockwaveGeo = new THREE.TorusGeometry(0.55, 0.085, 12, 48);

    const persistentMats = new Set<THREE.Material>([
      sharedBrassMat,
      sharedBombBodyMat,
      sharedCeramicCeladon,
      sharedCeramicIvory,
      sharedCeramicCobalt,
      sharedTrayWoodMat,
    ]);
    const persistentGeos = new Set<THREE.BufferGeometry>([
      sharedCannonGeo,
      sharedBombSphereGeo,
      sharedBombCapGeo,
      sharedBombLedGeo,
      sharedShockwaveGeo,
    ]);

    // Dynamic layers
    const dynamicGroup = new THREE.Group();
    scene.add(dynamicGroup);
    const trayGroup = new THREE.Group();
    scene.add(trayGroup);
    const fxGroup = new THREE.Group();
    scene.add(fxGroup);
    const bombGroup = new THREE.Group();
    scene.add(bombGroup);

    // Vortex visual indicator (swirling violet-gold tabletop black hole)
    const vortexGroup = new THREE.Group();
    vortexGroup.visible = false;
    const vortexCoreMat = new THREE.MeshBasicMaterial({
      color: '#12081c',
    });
    const vortexCore = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 20, 16),
      vortexCoreMat
    );
    vortexGroup.add(vortexCore);

    const vortexInnerRingMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#b66bff').multiplyScalar(1.85),
      toneMapped: false,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const vortexInnerRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.58, 0.055, 12, 48),
      vortexInnerRingMat
    );
    vortexInnerRing.rotation.x = Math.PI * 0.5;
    vortexGroup.add(vortexInnerRing);

    const vortexOuterRingMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#ffbd59').multiplyScalar(1.65),
      toneMapped: false,
      transparent: true,
      opacity: 0.8,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const vortexOuterRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.18, 0.04, 10, 64),
      vortexOuterRingMat
    );
    vortexOuterRing.rotation.x = Math.PI * 0.44;
    vortexGroup.add(vortexOuterRing);

    const vortexSwirlMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#8e52ff').multiplyScalar(1.4),
      toneMapped: false,
      transparent: true,
      opacity: 0.48,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const vortexDisc = new THREE.Mesh(
      new THREE.RingGeometry(0.38, 1.9, 48),
      vortexSwirlMat
    );
    vortexDisc.rotation.x = -Math.PI * 0.5;
    vortexDisc.position.y = -0.26;
    vortexGroup.add(vortexDisc);
    scene.add(vortexGroup);

    // Physics state
    let rapierMod: typeof RAPIER | null = null;
    let world: RAPIER.World | null = null;
    let staticTrayBodies: RAPIER.RigidBody[] = [];
    let pieces: DynamicPiece[] = [];
    let cannonballs: DynamicPiece[] = [];
    let bombs: PlantedBomb[] = [];
    let shockwaves: ShockwaveRing[] = [];
    let sparkBursts: SparkBurst[] = [];
    let detonationTimers: number[] = [];
    let nextPieceId = 1;
    let nextBombId = 1;
    let globalLastSoundAt = 0;

    // Camera micro-shake state
    let shakeStrength = 0;
    const prevShakeOffset = new THREE.Vector3();
    const curShakeOffset = new THREE.Vector3();

    // Vortex interaction state
    let vortexActive = false;
    const vortexPos = new THREE.Vector3(0, 0.36, 0);

    // Pointer / raycast state
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const pointerDownPos = new THREE.Vector2();
    const lastPointerPos = new THREE.Vector2();
    let pointerIsDown = false;
    let pointerButton = 0;
    let pointerMoved = false;
    let activePushTool = false;
    let lastPushAt = 0;
    let pointerDownHitBody: DynamicPiece | null = null;

    const clearTimers = () => {
      for (const id of detonationTimers) {
        window.clearTimeout(id);
      }
      detonationTimers = [];
    };

    const syncBombCount = () => {
      if (!disposed) {
        setBombCount(bombs.length);
      }
    };

    const clearBombs = () => {
      for (const b of bombs) {
        bombGroup.remove(b.mesh);
        b.ledMat.dispose();
      }
      bombs = [];
      syncBombCount();
    };

    const clearFX = () => {
      for (const s of shockwaves) {
        fxGroup.remove(s.mesh);
        s.mat.dispose();
      }
      shockwaves = [];
      for (const b of sparkBursts) {
        fxGroup.remove(b.points);
        b.geo.dispose();
        b.mat.dispose();
      }
      sparkBursts = [];
      blastFlashEnergy = 0;
      blastFlashLight.intensity = 0;
    };

    const clearDynamicAndTray = () => {
      if (world) {
        for (const p of pieces) {
          world.removeRigidBody(p.rb);
        }
        for (const tb of staticTrayBodies) {
          world.removeRigidBody(tb);
        }
      }
      pieces = [];
      cannonballs = [];
      staticTrayBodies = [];

      while (dynamicGroup.children.length > 0) {
        const child = dynamicGroup.children[0];
        dynamicGroup.remove(child);
        disposeObjectTree(child, persistentMats, persistentGeos);
      }
      while (trayGroup.children.length > 0) {
        const child = trayGroup.children[0];
        trayGroup.remove(child);
        disposeObjectTree(child, persistentMats, persistentGeos);
      }
    };

    const registerPiece = (
      rb: RAPIER.RigidBody,
      mesh: THREE.Object3D,
      materialKind: MaterialKind,
      isCannonball = false
    ): DynamicPiece => {
      const id = nextPieceId++;
      mesh.userData.pieceId = id;
      mesh.traverse((child) => {
        child.userData.pieceId = id;
      });
      dynamicGroup.add(mesh);
      const piece: DynamicPiece = {
        id,
        rb,
        mesh,
        materialKind,
        pitchIndex: id % 8,
        prevVy: 0,
        prevSpeed: 0,
        lastSoundAt: 0,
        isCannonball,
      };
      pieces.push(piece);
      return piece;
    };

    const findPieceByObject = (obj: THREE.Object3D): DynamicPiece | null => {
      const pid = obj.userData?.pieceId as number | undefined;
      if (!pid) return null;
      return pieces.find((p) => p.id === pid) ?? null;
    };

    const setNdcFromEvent = (ev: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      ndc.x = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      ndc.y = -((ev.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    };

    const playImpactSound = (kind: MaterialKind, intensity: number, pitch: number) => {
      const now = performance.now();
      if (now - globalLastSoundAt < 45) return;
      globalLastSoundAt = now;
      if (kind === 'ceramic') {
        sound.playCeramicShatter(intensity);
      } else if (kind === 'metal') {
        sound.playMetalClink(intensity);
      } else if (kind === 'glass') {
        sound.playCeramicShatter(intensity * 0.7);
      } else {
        sound.playWoodPop(pitch);
      }
    };

    // --- Spawn FX helpers ---
    const spawnShockwave = (pos: THREE.Vector3, maxScale = 7.2, colorHex = '#ff9d3b') => {
      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(colorHex).multiplyScalar(2.4),
        toneMapped: false,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(sharedShockwaveGeo, mat);
      mesh.rotation.x = Math.PI * 0.5;
      mesh.position.set(pos.x, Math.max(0.14, pos.y), pos.z);
      mesh.scale.setScalar(0.2);
      fxGroup.add(mesh);
      shockwaves.push({
        mesh,
        mat,
        age: 0,
        duration: 0.52,
        maxScale,
      });
    };

    const spawnSparks = (pos: THREE.Vector3, count = 72) => {
      const positions = new Float32Array(count * 3);
      const colors = new Float32Array(count * 3);
      const velocities = new Float32Array(count * 3);
      const cGold = new THREE.Color('#ffd066').multiplyScalar(2.2);
      const cOrange = new THREE.Color('#ff6e24').multiplyScalar(2.4);
      const cWhite = new THREE.Color('#fff5dc').multiplyScalar(2.6);

      for (let i = 0; i < count; i++) {
        positions[i * 3] = pos.x;
        positions[i * 3 + 1] = Math.max(0.12, pos.y);
        positions[i * 3 + 2] = pos.z;

        const theta = Math.random() * Math.PI * 2;
        const upBias = 0.25 + Math.random() * 0.95;
        const speed = 3.2 + Math.random() * 7.8;
        velocities[i * 3] = Math.cos(theta) * speed * (0.45 + Math.random() * 0.75);
        velocities[i * 3 + 1] = upBias * speed * 0.95;
        velocities[i * 3 + 2] = Math.sin(theta) * speed * (0.45 + Math.random() * 0.75);

        const pick = Math.random();
        const col = pick < 0.25 ? cWhite : pick < 0.65 ? cGold : cOrange;
        colors[i * 3] = col.r;
        colors[i * 3 + 1] = col.g;
        colors[i * 3 + 2] = col.b;
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

      const mat = new THREE.PointsMaterial({
        size: 0.22,
        vertexColors: true,
        transparent: true,
        opacity: 1,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
        sizeAttenuation: true,
      });

      const points = new THREE.Points(geo, mat);
      fxGroup.add(points);
      sparkBursts.push({
        points,
        geo,
        mat,
        velocities,
        age: 0,
        duration: 0.95 + Math.random() * 0.35,
      });
    };

    const spawnMuzzleSparks = (pos: THREE.Vector3, dir: THREE.Vector3) => {
      const count = 14;
      const positions = new Float32Array(count * 3);
      const colors = new Float32Array(count * 3);
      const velocities = new Float32Array(count * 3);
      const c = new THREE.Color('#ffd380').multiplyScalar(2.0);
      for (let i = 0; i < count; i++) {
        positions[i * 3] = pos.x;
        positions[i * 3 + 1] = pos.y;
        positions[i * 3 + 2] = pos.z;
        velocities[i * 3] = dir.x * (2 + Math.random() * 3) + (Math.random() - 0.5) * 2.5;
        velocities[i * 3 + 1] = dir.y * (2 + Math.random() * 3) + (Math.random() - 0.5) * 2.5;
        velocities[i * 3 + 2] = dir.z * (2 + Math.random() * 3) + (Math.random() - 0.5) * 2.5;
        colors[i * 3] = c.r;
        colors[i * 3 + 1] = c.g;
        colors[i * 3 + 2] = c.b;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      const mat = new THREE.PointsMaterial({
        size: 0.16,
        vertexColors: true,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      const points = new THREE.Points(geo, mat);
      fxGroup.add(points);
      sparkBursts.push({ points, geo, mat, velocities, age: 0, duration: 0.35 });
    };

    const detonateAtPoint = (origin: THREE.Vector3) => {
      if (!world) return;
      sound.playExplosion();
      spawnShockwave(origin, 7.2, '#ff9d3b');
      spawnShockwave(origin.clone().add(new THREE.Vector3(0, 0.18, 0)), 4.6, '#fff0b3');
      spawnSparks(origin, 72);

      blastFlashLight.position.set(origin.x, Math.max(0.65, origin.y + 0.5), origin.z);
      blastFlashEnergy = 26;
      blastFlashLight.intensity = blastFlashEnergy;
      shakeStrength = Math.min(0.45, shakeStrength + 0.24);

      const blastRadius = 5.6;
      const tmp = new THREE.Vector3();
      for (const p of pieces) {
        const t = p.rb.translation();
        tmp.set(t.x - origin.x, t.y - origin.y, t.z - origin.z);
        const dist = tmp.length();
        if (dist > blastRadius) continue;

        const falloff = Math.pow(1 - dist / blastRadius, 1.35);
        const horizLen = Math.hypot(tmp.x, tmp.z);
        const nx = horizLen > 0.001 ? tmp.x / horizLen : Math.random() - 0.5;
        const nz = horizLen > 0.001 ? tmp.z / horizLen : Math.random() - 0.5;
        const mass = Math.max(0.25, p.rb.mass());
        const strength = (6.8 + falloff * 14.5) * Math.min(2.4, Math.sqrt(mass));

        p.rb.wakeUp();
        p.rb.applyImpulse(
          {
            x: nx * strength,
            y: (4.6 + falloff * 10.5) * Math.min(2.2, Math.sqrt(mass)),
            z: nz * strength,
          },
          true
        );
        const spin = (1.6 + falloff * 4.2) * Math.min(1.6, Math.sqrt(mass));
        p.rb.applyTorqueImpulse(
          {
            x: (Math.random() - 0.5) * spin,
            y: (Math.random() - 0.5) * spin,
            z: (Math.random() - 0.5) * spin,
          },
          true
        );
      }
    };

    const createBombMesh = () => {
      const g = new THREE.Group();
      const body = new THREE.Mesh(sharedBombSphereGeo, sharedBombBodyMat);
      body.castShadow = true;
      body.receiveShadow = true;
      g.add(body);

      const cap = new THREE.Mesh(sharedBombCapGeo, sharedBrassMat);
      cap.position.y = 0.175;
      cap.castShadow = true;
      g.add(cap);

      const ledMat = new THREE.MeshStandardMaterial({
        color: '#ff2b2b',
        emissive: new THREE.Color('#ff2211'),
        emissiveIntensity: 2.2,
        toneMapped: false,
        roughness: 0.2,
      });
      const led = new THREE.Mesh(sharedBombLedGeo, ledMat);
      led.position.y = 0.24;
      g.add(led);

      return { group: g, ledMat };
    };

    const plantBombAt = (
      worldPoint: THREE.Vector3,
      attachedPiece: DynamicPiece | null,
      surfaceNormal?: THREE.Vector3
    ): PlantedBomb => {
      // Keep max MAX_BOMBS planted by evicting the oldest
      if (bombs.length >= MAX_BOMBS) {
        const oldest = bombs.shift()!;
        bombGroup.remove(oldest.mesh);
        oldest.ledMat.dispose();
      }

      const { group, ledMat } = createBombMesh();
      const pos = worldPoint.clone();
      if (surfaceNormal) {
        pos.addScaledVector(surfaceNormal, 0.17);
      } else {
        pos.y = Math.max(0.19, pos.y);
      }
      if (!attachedPiece) {
        pos.y = Math.max(0.19, pos.y);
      }
      group.position.copy(pos);
      if (surfaceNormal) {
        const up = new THREE.Vector3(0, 1, 0);
        const q = new THREE.Quaternion().setFromUnitVectors(up, surfaceNormal.clone().normalize());
        group.quaternion.copy(q);
      }
      bombGroup.add(group);

      const localOffset = new THREE.Vector3();
      const localQuat = new THREE.Quaternion();
      if (attachedPiece) {
        const t = attachedPiece.rb.translation();
        const r = attachedPiece.rb.rotation();
        const invQ = new THREE.Quaternion(r.x, r.y, r.z, r.w).invert();
        localOffset.copy(pos).sub(new THREE.Vector3(t.x, t.y, t.z)).applyQuaternion(invQ);
        localQuat.copy(invQ).multiply(group.quaternion);
      }

      const bomb: PlantedBomb = {
        id: nextBombId++,
        mesh: group,
        ledMat,
        attachedPiece,
        localOffset,
        localQuat,
        worldPos: pos.clone(),
        phase: Math.random() * Math.PI * 2,
        armedDetonate: false,
      };
      bombs.push(bomb);
      sound.playSwitchClick();
      syncBombCount();
      return bomb;
    };

    const fireCannonball = (targetPoint: THREE.Vector3) => {
      if (!world || !rapierMod) return;

      // Keep max MAX_CANNONBALLS active (evict oldest)
      while (cannonballs.length >= MAX_CANNONBALLS) {
        const old = cannonballs.shift()!;
        for (const b of bombs) {
          if (b.attachedPiece?.id === old.id) {
            b.attachedPiece = null;
          }
        }
        world.removeRigidBody(old.rb);
        dynamicGroup.remove(old.mesh);
        pieces = pieces.filter((p) => p.id !== old.id);
      }

      const forward = new THREE.Vector3();
      camera.getWorldDirection(forward);
      const spawnPos = camera.position.clone().addScaledVector(forward, 1.45);
      // Slight downward offset so muzzle appears cleanly below eye line
      spawnPos.y -= 0.25;

      const aim = targetPoint.clone().sub(spawnPos);
      const dist = Math.max(1.0, aim.length());
      aim.normalize();
      // Gentle ballistic arc compensation
      const speed = 21.5;
      const flightTime = dist / speed;
      const vel = aim.multiplyScalar(speed);
      vel.y += 0.5 * 9.81 * flightTime * 0.65;

      const rbDesc = rapierMod.RigidBodyDesc.dynamic()
        .setTranslation(spawnPos.x, spawnPos.y, spawnPos.z)
        .setLinvel(vel.x, vel.y, vel.z)
        .setLinearDamping(0.04)
        .setAngularDamping(0.12)
        .setCcdEnabled(true);
      const rb = world.createRigidBody(rbDesc);
      world.createCollider(
        rapierMod.ColliderDesc.ball(0.28)
          .setDensity(8.5)
          .setRestitution(0.45)
          .setFriction(0.35),
        rb
      );

      const mesh = new THREE.Mesh(sharedCannonGeo, sharedBrassMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.position.copy(spawnPos);

      const piece = registerPiece(rb, mesh, 'metal', true);
      cannonballs.push(piece);

      spawnMuzzleSparks(spawnPos, forward);
      sound.playWoodPop(2);
    };

    const detonateAll = () => {
      if (!world) return;
      clearTimers();

      if (bombs.length === 0) {
        // Spawn 1 dramatic center-front bomb and detonate it after a short pulsing beat
        const dramaticPos = new THREE.Vector3(0, 0.2, 1.45);
        const autoBomb = plantBombAt(dramaticPos, null);
        autoBomb.armedDetonate = true;
        const tid = window.setTimeout(() => {
          if (disposed) return;
          const idx = bombs.findIndex((b) => b.id === autoBomb.id);
          if (idx !== -1) {
            const p = bombs[idx].worldPos.clone();
            bombGroup.remove(bombs[idx].mesh);
            bombs[idx].ledMat.dispose();
            bombs.splice(idx, 1);
            syncBombCount();
            detonateAtPoint(p);
          }
        }, 160);
        detonationTimers.push(tid);
        return;
      }

      const snapshot = [...bombs];
      snapshot.forEach((b, idx) => {
        b.armedDetonate = true;
        const tid = window.setTimeout(() => {
          if (disposed) return;
          const curIdx = bombs.findIndex((item) => item.id === b.id);
          if (curIdx !== -1) {
            const p = bombs[curIdx].worldPos.clone();
            bombGroup.remove(bombs[curIdx].mesh);
            bombs[curIdx].ledMat.dispose();
            bombs.splice(curIdx, 1);
            syncBombCount();
            detonateAtPoint(p);
          }
        }, idx * 120);
        detonationTimers.push(tid);
      });
    };

    // --- 4 Precision-Stacked Structures (zero frame-0 interpenetration) ---
    const buildJengaTower = (rapier: typeof RAPIER, w: RAPIER.World) => {
      const bw = 0.44;
      const bh = 0.24;
      const bl = 1.32;
      const hw = bw * 0.5;
      const hh = bh * 0.5;
      const hl = bl * 0.5;
      const sideGap = 0.015;
      const offsets = [-(bw + sideGap), 0, bw + sideGap];

      const palette = [
        '#d7b286', // warm maple
        '#c48a69', // terracotta wood
        '#8ea896', // sage pastel
        '#e8dcc8', // birch cream
        '#829ab1', // muted slate blue
        '#d9a18e', // dusty blush
      ];
      const boxGeo = new THREE.BoxGeometry(bw, bh, bl);

      const stories = 10;
      for (let layer = 0; layer < stories; layer++) {
        const y = GAP + hh + layer * (bh + GAP);
        const odd = layer % 2 === 1;
        const q = odd
          ? { x: 0, y: Math.sin(Math.PI * 0.25), z: 0, w: Math.cos(Math.PI * 0.25) }
          : { x: 0, y: 0, z: 0, w: 1 };

        for (let k = 0; k < 3; k++) {
          const x = odd ? 0 : offsets[k];
          const z = odd ? offsets[k] : 0;

          const rb = w.createRigidBody(
            rapier.RigidBodyDesc.dynamic()
              .setTranslation(x, y, z)
              .setRotation(q)
              .setLinearDamping(0.05)
              .setAngularDamping(0.09)
          );
          w.createCollider(
            rapier.ColliderDesc.cuboid(hw, hh, hl)
              .setDensity(0.95)
              .setRestitution(0.14)
              .setFriction(0.68),
            rb
          );

          const mat = new THREE.MeshStandardMaterial({
            color: palette[(layer + k) % palette.length],
            roughness: 0.56,
            metalness: 0.04,
            envMapIntensity: 0.9,
          });
          const mesh = new THREE.Mesh(boxGeo.clone(), mat);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.position.set(x, y, z);
          mesh.quaternion.set(q.x, q.y, q.z, q.w);
          registerPiece(rb, mesh, 'wood');
        }
      }

      // Golden pyramid / spire topper (31st body)
      const topOfLayer9 = GAP + stories * (bh + GAP);
      const baseH = 0.1;
      const baseY = topOfLayer9 + baseH * 0.5;
      const rbTop = w.createRigidBody(
        rapier.RigidBodyDesc.dynamic()
          .setTranslation(0, baseY, 0)
          .setLinearDamping(0.05)
          .setAngularDamping(0.08)
      );
      w.createCollider(
        rapier.ColliderDesc.cuboid(0.32, baseH * 0.5, 0.32)
          .setDensity(2.2)
          .setRestitution(0.22)
          .setFriction(0.62),
        rbTop
      );
      w.createCollider(
        rapier.ColliderDesc.ball(0.2)
          .setTranslation(0, 0.25, 0)
          .setDensity(1.5)
          .setRestitution(0.25),
        rbTop
      );

      const topper = new THREE.Group();
      const plinth = new THREE.Mesh(
        new THREE.BoxGeometry(0.64, baseH, 0.64),
        sharedBrassMat
      );
      plinth.castShadow = true;
      plinth.receiveShadow = true;
      topper.add(plinth);

      const pyramid = new THREE.Mesh(
        new THREE.ConeGeometry(0.38, 0.54, 4),
        sharedBrassMat
      );
      pyramid.rotation.y = Math.PI * 0.25;
      pyramid.position.y = baseH * 0.5 + 0.27;
      pyramid.castShadow = true;
      topper.add(pyramid);

      const finialMat = new THREE.MeshStandardMaterial({
        color: '#ffe082',
        emissive: new THREE.Color('#ffaa2b'),
        emissiveIntensity: 1.35,
        toneMapped: false,
        roughness: 0.18,
        metalness: 0.85,
      });
      const finial = new THREE.Mesh(new THREE.SphereGeometry(0.09, 14, 12), finialMat);
      finial.position.y = baseH * 0.5 + 0.58;
      topper.add(finial);
      topper.position.set(0, baseY, 0);

      registerPiece(rbTop, topper, 'metal');
      boxGeo.dispose();
    };

    const buildPorcelainStack = (rapier: typeof RAPIER, w: RAPIER.World) => {
      const stacks: Array<{
        x: number;
        z: number;
        mats: [THREE.Material, THREE.Material, THREE.Material];
      }> = [
        {
          x: -1.75,
          z: 0.92,
          mats: [sharedCeramicCeladon, sharedCeramicIvory, sharedCeramicCeladon],
        },
        {
          x: 0,
          z: -1.25,
          mats: [sharedCeramicCobalt, sharedCeramicIvory, sharedCeramicCobalt],
        },
        {
          x: 1.75,
          z: 0.92,
          mats: [sharedCeramicIvory, sharedCeramicCeladon, sharedCeramicCobalt],
        },
      ];

      const plateR = 0.86;
      const plateH = 0.11;
      const bowlBotR = 0.42;
      const bowlTopR = 0.62;
      const bowlH = 0.24;
      const cupR = 0.26;
      const cupH = 0.28;

      const plateGeo = createPlateGeometry(plateR, plateH);
      const bowlGeo = createBowlGeometry(bowlBotR, bowlTopR, bowlH);
      const cupGeo = createCupGeometry(cupR, cupH);
      const handleGeo = new THREE.TorusGeometry(0.085, 0.022, 8, 16, Math.PI * 1.15);

      for (let sIdx = 0; sIdx < stacks.length; sIdx++) {
        const st = stacks[sIdx];
        let curTopY = 0;

        // 4 gleaming plates per stack
        for (let i = 0; i < 4; i++) {
          const jitterX = (i % 2 === 0 ? 1 : -1) * 0.015;
          const jitterZ = (i % 2 === 0 ? -1 : 1) * 0.01;
          const y = curTopY + GAP + plateH * 0.5;
          curTopY = y + plateH * 0.5;

          const rb = w.createRigidBody(
            rapier.RigidBodyDesc.dynamic()
              .setTranslation(st.x + jitterX, y, st.z + jitterZ)
              .setLinearDamping(0.05)
              .setAngularDamping(0.1)
          );
          w.createCollider(
            rapier.ColliderDesc.cylinder(plateH * 0.5, plateR * 0.92)
              .setDensity(1.5)
              .setRestitution(0.18)
              .setFriction(0.62),
            rb
          );
          const mesh = new THREE.Mesh(plateGeo.clone(), st.mats[i % 3]);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.position.set(st.x + jitterX, y, st.z + jitterZ);
          registerPiece(rb, mesh, 'ceramic');
        }

        // 3 deep bowls per stack
        for (let i = 0; i < 3; i++) {
          const y = curTopY + GAP + bowlH * 0.5;
          curTopY = y + bowlH * 0.5;

          const rb = w.createRigidBody(
            rapier.RigidBodyDesc.dynamic()
              .setTranslation(st.x, y, st.z)
              .setLinearDamping(0.05)
              .setAngularDamping(0.1)
          );
          w.createCollider(
            rapier.ColliderDesc.cylinder(bowlH * 0.5, bowlTopR * 0.88)
              .setDensity(1.35)
              .setRestitution(0.2)
              .setFriction(0.6),
            rb
          );
          const mesh = new THREE.Mesh(bowlGeo.clone(), st.mats[(i + 1) % 3]);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.position.set(st.x, y, st.z);
          registerPiece(rb, mesh, 'ceramic');
        }

        // 2 teacups per stack
        for (let i = 0; i < 2; i++) {
          const y = curTopY + GAP + cupH * 0.5;
          curTopY = y + cupH * 0.5;

          const rb = w.createRigidBody(
            rapier.RigidBodyDesc.dynamic()
              .setTranslation(st.x, y, st.z)
              .setLinearDamping(0.06)
              .setAngularDamping(0.1)
          );
          w.createCollider(
            rapier.ColliderDesc.cylinder(cupH * 0.5, cupR * 0.92)
              .setDensity(1.2)
              .setRestitution(0.22)
              .setFriction(0.58),
            rb
          );

          const cupGrp = new THREE.Group();
          const cupBody = new THREE.Mesh(cupGeo.clone(), st.mats[(i + 2) % 3]);
          cupBody.castShadow = true;
          cupBody.receiveShadow = true;
          cupGrp.add(cupBody);

          const handle = new THREE.Mesh(handleGeo.clone(), st.mats[(i + 2) % 3]);
          handle.position.set(cupR * 0.95, 0.01, 0);
          handle.rotation.z = -Math.PI * 0.58;
          handle.castShadow = true;
          cupGrp.add(handle);

          const yaw = sIdx * 1.1 + i * 2.1;
          const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
          rb.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
          cupGrp.position.set(st.x, y, st.z);
          cupGrp.quaternion.copy(q);

          registerPiece(rb, cupGrp, 'ceramic');
        }
      }

      plateGeo.dispose();
      bowlGeo.dispose();
      cupGeo.dispose();
      handleGeo.dispose();
    };

    const buildDominoSpiral = (rapier: typeof RAPIER, w: RAPIER.World) => {
      // 28 colorful domino tiles along an Archimedes spiral winding INWARD to center brass bell tower
      const tileCount = 28;
      const thick = 0.09;
      const height = 0.68;
      const width = 0.34;
      const targetArcStep = 0.45; // golden spacing for 0.68 height domino cascade

      // Integrate r(theta) = r0 + a * theta from inside out for uniform arc length spacing
      const r0 = 1.05;
      const a = 0.36;
      const pts: Array<{ x: number; z: number; tx: number; tz: number }> = [];

      let theta = 0;
      const pushPoint = (th: number) => {
        const r = r0 + a * th;
        const x = Math.cos(th) * r;
        const z = Math.sin(th) * r;
        const dr = a;
        const dx = dr * Math.cos(th) - r * Math.sin(th);
        const dz = dr * Math.sin(th) + r * Math.cos(th);
        const len = Math.hypot(dx, dz) || 1;
        pts.push({ x, z, tx: -dx / len, tz: -dz / len }); // tangent points INWARD
      };

      pushPoint(theta);
      for (let i = 1; i < tileCount; i++) {
        let accum = 0;
        let prevR = r0 + a * theta;
        let prevX = Math.cos(theta) * prevR;
        let prevZ = Math.sin(theta) * prevR;
        while (accum < targetArcStep) {
          theta += 0.008;
          const curR = r0 + a * theta;
          const curX = Math.cos(theta) * curR;
          const curZ = Math.sin(theta) * curR;
          accum += Math.hypot(curX - prevX, curZ - prevZ);
          prevX = curX;
          prevZ = curZ;
        }
        pushPoint(theta);
      }

      const dominoGeo = new THREE.BoxGeometry(thick, height, width);
      const stripeGeo = new THREE.BoxGeometry(thick + 0.008, 0.045, width * 0.72);
      const y = GAP + height * 0.5;

      // Build from inner (index 0) to outer (index tileCount - 1)
      for (let i = 0; i < pts.length; i++) {
        const pt = pts[i];
        // Local +X axis aligns with inward tangent (tx, tz)
        const yaw = Math.atan2(-pt.tz, pt.tx);
        const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);

        const rb = w.createRigidBody(
          rapier.RigidBodyDesc.dynamic()
            .setTranslation(pt.x, y, pt.z)
            .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
            .setLinearDamping(0.03)
            .setAngularDamping(0.05)
        );
        w.createCollider(
          rapier.ColliderDesc.cuboid(thick * 0.5, height * 0.5, width * 0.5)
            .setDensity(1.0)
            .setRestitution(0.16)
            .setFriction(0.54),
          rb
        );

        const isStarter = i === pts.length - 1;
        const hue = i / pts.length;
        const color = isStarter
          ? new THREE.Color('#ff5f40')
          : new THREE.Color().setHSL(0.04 + hue * 0.56, 0.62, 0.62);

        const tileGrp = new THREE.Group();
        const bodyMat = new THREE.MeshStandardMaterial({
          color,
          roughness: 0.36,
          metalness: 0.08,
          envMapIntensity: 1.05,
        });
        const body = new THREE.Mesh(dominoGeo.clone(), bodyMat);
        body.castShadow = true;
        body.receiveShadow = true;
        tileGrp.add(body);

        const stripe = new THREE.Mesh(stripeGeo.clone(), sharedBrassMat);
        stripe.position.y = height * 0.24;
        tileGrp.add(stripe);

        if (isStarter) {
          // Subtle warm emissive crown dot on the starter domino so user spots it instantly
          const starterDotMat = new THREE.MeshStandardMaterial({
            color: '#fff1c2',
            emissive: new THREE.Color('#ff6a2b'),
            emissiveIntensity: 1.8,
            toneMapped: false,
          });
          const dot = new THREE.Mesh(new THREE.SphereGeometry(0.065, 12, 10), starterDotMat);
          dot.position.y = height * 0.5 + 0.09;
          tileGrp.add(dot);
        }

        tileGrp.position.set(pt.x, y, pt.z);
        tileGrp.quaternion.copy(q);
        registerPiece(rb, tileGrp, 'wood');
      }

      // 3-body Brass Bell Tower at the center (faces the innermost domino!)
      const innerPt = pts[0];
      const towerYaw = Math.atan2(-innerPt.tz, innerPt.tx);
      const tq = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), towerYaw);
      const rightDir = new THREE.Vector3(-innerPt.tz, 0, innerPt.tx).normalize();
      const pillarOffset = 0.34;
      const pillarH = 0.92;
      const pillarW = 0.14;

      for (const side of [-1, 1]) {
        const px = rightDir.x * side * pillarOffset;
        const pz = rightDir.z * side * pillarOffset;
        const py = GAP + pillarH * 0.5;
        const rb = w.createRigidBody(
          rapier.RigidBodyDesc.dynamic()
            .setTranslation(px, py, pz)
            .setRotation({ x: tq.x, y: tq.y, z: tq.z, w: tq.w })
            .setLinearDamping(0.05)
            .setAngularDamping(0.08)
        );
        w.createCollider(
          rapier.ColliderDesc.cuboid(pillarW * 0.5, pillarH * 0.5, pillarW * 0.5)
            .setDensity(2.4)
            .setRestitution(0.24)
            .setFriction(0.58),
          rb
        );
        const mesh = new THREE.Mesh(
          new THREE.BoxGeometry(pillarW, pillarH, pillarW),
          sharedBrassMat
        );
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.position.set(px, py, pz);
        mesh.quaternion.copy(tq);
        registerPiece(rb, mesh, 'metal');
      }

      // Crossbar beam + hanging gleaming brass bell (31st body)
      const beamH = 0.14;
      const beamY = GAP + pillarH + GAP + beamH * 0.5;
      const rbBeam = w.createRigidBody(
        rapier.RigidBodyDesc.dynamic()
          .setTranslation(0, beamY, 0)
          .setRotation({ x: tq.x, y: tq.y, z: tq.z, w: tq.w })
          .setLinearDamping(0.05)
          .setAngularDamping(0.08)
      );
      w.createCollider(
        rapier.ColliderDesc.cuboid(0.11, beamH * 0.5, 0.48)
          .setDensity(2.8)
          .setRestitution(0.28)
          .setFriction(0.55),
        rbBeam
      );
      const beamGrp = new THREE.Group();
      const beamMesh = new THREE.Mesh(new THREE.BoxGeometry(0.22, beamH, 0.96), sharedBrassMat);
      beamMesh.castShadow = true;
      beamGrp.add(beamMesh);

      const bell = new THREE.Mesh(
        new THREE.CylinderGeometry(0.08, 0.19, 0.34, 20),
        sharedBrassMat
      );
      bell.position.y = -0.24;
      bell.castShadow = true;
      beamGrp.add(bell);

      const bellKnob = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 10), sharedBrassMat);
      bellKnob.position.y = 0.11;
      beamGrp.add(bellKnob);

      beamGrp.position.set(0, beamY, 0);
      beamGrp.quaternion.copy(tq);
      registerPiece(rbBeam, beamGrp, 'metal');

      dominoGeo.dispose();
      stripeGeo.dispose();
    };

    const buildMarblePyramid = (rapier: typeof RAPIER, w: RAPIER.World) => {
      const R = 0.34;
      const S = 2 * R + 0.006; // slight clean horizontal spacing
      const dxy = S / Math.SQRT2;
      const dy = Math.sqrt(Math.max(0.01, Math.pow(2 * R + 0.005, 2) - dxy * dxy)) + 0.002;

      // Low 4-rail static walnut rim tray cradling the 4×4 base layer cleanly
      const innerHalf = 1.5 * S + R + 0.004;
      const railH = 0.28;
      const railThick = 0.22;
      const railLen = innerHalf * 2 + railThick * 2;
      const rails: Array<[number, number, number, number]> = [
        [0, -(innerHalf + railThick * 0.5), railLen, railThick],
        [0, innerHalf + railThick * 0.5, railLen, railThick],
        [-(innerHalf + railThick * 0.5), 0, railThick, innerHalf * 2],
        [innerHalf + railThick * 0.5, 0, railThick, innerHalf * 2],
      ];

      for (const [rx, rz, sx, sz] of rails) {
        const rb = w.createRigidBody(
          rapier.RigidBodyDesc.fixed().setTranslation(rx, railH * 0.5, rz)
        );
        w.createCollider(
          rapier.ColliderDesc.cuboid(sx * 0.5, railH * 0.5, sz * 0.5)
            .setRestitution(0.32)
            .setFriction(0.55),
          rb
        );
        staticTrayBodies.push(rb);

        const railMesh = new THREE.Mesh(
          new THREE.BoxGeometry(sx, railH, sz),
          sharedTrayWoodMat
        );
        railMesh.position.set(rx, railH * 0.5, rz);
        railMesh.castShadow = true;
        railMesh.receiveShadow = true;
        trayGroup.add(railMesh);
      }

      // Decorative brass corner brackets
      const bracketGeo = new THREE.BoxGeometry(railThick + 0.04, railH + 0.025, railThick + 0.04);
      for (const cx of [-1, 1]) {
        for (const cz of [-1, 1]) {
          const cap = new THREE.Mesh(bracketGeo, sharedBrassMat);
          cap.position.set(
            cx * (innerHalf + railThick * 0.5),
            railH * 0.5,
            cz * (innerHalf + railThick * 0.5)
          );
          cap.castShadow = true;
          trayGroup.add(cap);
        }
      }

      // 3-layer + 1 apex sphere pyramid (16 + 9 + 4 + 1 = 30 dynamic spheres)
      const sphereGeo = new THREE.SphereGeometry(R, 24, 18);
      const glassColors = ['#2d9cdb', '#e05a47', '#2fa87d', '#9b6bdf', '#f2b84b'];

      let idx = 0;
      const layers = [4, 3, 2, 1];
      for (let li = 0; li < layers.length; li++) {
        const count = layers[li];
        const y = GAP + R + li * dy;
        const startOffset = -((count - 1) * S) * 0.5;

        for (let ix = 0; ix < count; ix++) {
          for (let iz = 0; iz < count; iz++) {
            const x = startOffset + ix * S;
            const z = startOffset + iz * S;
            const isApex = count === 1;
            const isBrass = isApex || (ix + iz + li) % 3 === 0;

            const rb = w.createRigidBody(
              rapier.RigidBodyDesc.dynamic()
                .setTranslation(x, y, z)
                .setLinearDamping(0.035)
                .setAngularDamping(0.045)
            );
            w.createCollider(
              rapier.ColliderDesc.ball(R)
                .setDensity(isBrass ? 4.2 : 2.3)
                .setRestitution(isBrass ? 0.52 : 0.62)
                .setFriction(0.26),
              rb
            );

            const mat = isBrass
              ? sharedBrassMat
              : new THREE.MeshPhysicalMaterial({
                  color: glassColors[idx % glassColors.length],
                  roughness: 0.06,
                  metalness: 0.05,
                  clearcoat: 1.0,
                  clearcoatRoughness: 0.04,
                  envMapIntensity: 1.65,
                });

            const mesh = new THREE.Mesh(sphereGeo.clone(), mat);
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            mesh.position.set(x, y, z);
            registerPiece(rb, mesh, isBrass ? 'metal' : 'glass');
            idx++;
          }
        }
      }

      sphereGeo.dispose();
    };

    const rebuildStructure = () => {
      if (!rapierMod || !world) return;
      clearTimers();
      clearBombs();
      clearFX();
      clearDynamicAndTray();
      vortexActive = false;
      vortexGroup.visible = false;

      const kind = structureRef.current;
      if (kind === 'jenga-tower') {
        buildJengaTower(rapierMod, world);
      } else if (kind === 'porcelain-stack') {
        buildPorcelainStack(rapierMod, world);
      } else if (kind === 'domino-spiral') {
        buildDominoSpiral(rapierMod, world);
      } else {
        buildMarblePyramid(rapierMod, world);
      }
    };

    const initPhysicsWorld = (rapier: typeof RAPIER) => {
      rapierMod = rapier;
      world = new rapier.World({ x: 0, y: -9.81, z: 0 });
      world.timestep = 1 / 60;

      // Static circular walnut tabletop ground collider (top surface strictly at y = 0.0)
      const groundBody = world.createRigidBody(
        rapier.RigidBodyDesc.fixed().setTranslation(0, -0.25, 0)
      );
      world.createCollider(
        rapier.ColliderDesc.cylinder(0.25, TABLE_RADIUS + 0.08)
          .setRestitution(0.32)
          .setFriction(0.66),
        groundBody
      );

      // 12-segment invisible circular containment rim (r = 6.95, height = 5.0)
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
            .setTranslation(wx, WALL_HEIGHT * 0.5, wz)
            .setRotation({ x: 0, y: qy, z: 0, w: qw })
        );
        world.createCollider(
          rapier.ColliderDesc.cuboid(0.24, WALL_HEIGHT * 0.5, wallHalfW)
            .setRestitution(0.45)
            .setFriction(0.3),
          wallBody
        );
      }

      setPhysicsReady(true);
      rebuildStructure();
    };

    // Start async Rapier WASM init
    ensureRapier()
      .then((rapier) => {
        if (disposed) return;
        initPhysicsWorld(rapier);
      })
      .catch((err) => {
        console.error('Failed to initialize Rapier3D:', err);
      });

    // --- Pointer interaction handlers ---
    const getRaycastHit = (ev: PointerEvent) => {
      setNdcFromEvent(ev);
      raycaster.setFromCamera(ndc, camera);
      const bodyHits = raycaster.intersectObjects(dynamicGroup.children, true);
      if (bodyHits.length > 0) {
        const hit = bodyHits[0];
        const piece = findPieceByObject(hit.object);
        const worldNormal = hit.face
          ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize()
          : new THREE.Vector3(0, 1, 0);
        return {
          point: hit.point.clone(),
          piece,
          normal: worldNormal,
        };
      }
      const planePt = new THREE.Vector3();
      const hitPlane = raycaster.ray.intersectPlane(groundPlane, planePt);
      if (hitPlane && Math.hypot(planePt.x, planePt.z) <= TABLE_RADIUS - 0.15) {
        return {
          point: planePt,
          piece: null as DynamicPiece | null,
          normal: new THREE.Vector3(0, 1, 0),
        };
      }
      return null;
    };

    const getGroundPoint = (ev: PointerEvent): THREE.Vector3 | null => {
      setNdcFromEvent(ev);
      raycaster.setFromCamera(ndc, camera);
      const pt = new THREE.Vector3();
      if (raycaster.ray.intersectPlane(groundPlane, pt)) {
        const r = Math.hypot(pt.x, pt.z);
        if (r > TABLE_RADIUS - 0.2) {
          pt.x *= (TABLE_RADIUS - 0.2) / r;
          pt.z *= (TABLE_RADIUS - 0.2) / r;
        }
        return pt;
      }
      return null;
    };

    const applyPushToPiece = (piece: DynamicPiece, hitPoint: THREE.Vector3, dir: THREE.Vector3, strength: number) => {
      const mass = Math.max(0.25, piece.rb.mass());
      const impScale = strength * Math.min(2.2, Math.sqrt(mass));
      piece.rb.wakeUp();
      piece.rb.applyImpulseAtPoint(
        { x: dir.x * impScale, y: dir.y * impScale, z: dir.z * impScale },
        { x: hitPoint.x, y: hitPoint.y, z: hitPoint.z },
        true
      );
      playImpactSound(piece.materialKind, Math.min(1, strength / 12), piece.pitchIndex);
    };

    const onPointerDown = (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      pointerIsDown = true;
      pointerButton = ev.button;
      pointerMoved = false;
      pointerDownPos.set(ev.clientX, ev.clientY);
      lastPointerPos.set(ev.clientX, ev.clientY);

      const tool = toolRef.current;
      const hit = getRaycastHit(ev);
      pointerDownHitBody = hit?.piece ?? null;

      if (tool === 'vortex' && hit) {
        controls.enabled = false;
        vortexActive = true;
        vortexPos.set(hit.point.x, 0.36, hit.point.z);
        vortexGroup.position.copy(vortexPos);
        vortexGroup.visible = true;
      } else if (tool === 'push' && hit?.piece) {
        controls.enabled = false;
        activePushTool = true;
      }
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (!pointerIsDown || pointerButton !== 0) return;
      const moveDist = Math.hypot(
        ev.clientX - pointerDownPos.x,
        ev.clientY - pointerDownPos.y
      );
      if (moveDist > 6) pointerMoved = true;

      const tool = toolRef.current;
      if (tool === 'vortex' && vortexActive) {
        const gp = getGroundPoint(ev);
        if (gp) {
          vortexPos.set(gp.x, 0.36, gp.z);
          vortexGroup.position.copy(vortexPos);
        }
      } else if (tool === 'push' && activePushTool) {
        const now = performance.now();
        if (now - lastPushAt > 55) {
          const hit = getRaycastHit(ev);
          const dx = ev.clientX - lastPointerPos.x;
          const dy = ev.clientY - lastPointerPos.y;
          if (hit?.piece && Math.hypot(dx, dy) > 2) {
            const camRight = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize();
            const camUp = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).normalize();
            const pushDir = camRight
              .multiplyScalar(dx)
              .addScaledVector(camUp, -dy * 0.7)
              .normalize();
            pushDir.y = Math.max(0.18, pushDir.y);
            pushDir.normalize();
            applyPushToPiece(hit.piece, hit.point, pushDir, 7.5);
            lastPushAt = now;
          }
        }
      }
      lastPointerPos.set(ev.clientX, ev.clientY);
    };

    const onPointerUp = (ev: PointerEvent) => {
      if (!pointerIsDown) return;
      const wasVortex = vortexActive;
      const wasPushDrag = activePushTool;

      pointerIsDown = false;
      vortexActive = false;
      activePushTool = false;
      controls.enabled = true;

      if (wasVortex) {
        vortexGroup.visible = false;
        // Gently fling trapped bodies outward on release!
        if (world) {
          const tmp = new THREE.Vector3();
          for (const p of pieces) {
            const t = p.rb.translation();
            tmp.set(t.x - vortexPos.x, t.y - vortexPos.y, t.z - vortexPos.z);
            const dist = tmp.length();
            if (dist < 4.5) {
              const horiz = Math.hypot(tmp.x, tmp.z) || 1;
              const boost = (1 - dist / 4.5) * 5.2 + 2.2;
              p.rb.wakeUp();
              p.rb.applyImpulse(
                {
                  x: (tmp.x / horiz) * boost,
                  y: 2.2 + Math.random() * 1.4,
                  z: (tmp.z / horiz) * boost,
                },
                true
              );
            }
          }
        }
        sound.playMistSpray();
        pointerDownHitBody = null;
        return;
      }

      if (wasPushDrag && pointerMoved) {
        pointerDownHitBody = null;
        return;
      }

      // Crisp left click (not orbiting)
      if (ev.button === 0 && !pointerMoved) {
        const tool = toolRef.current;
        const hit = getRaycastHit(ev);
        if (tool === 'bomb' && hit) {
          plantBombAt(hit.point, hit.piece, hit.normal);
        } else if (tool === 'cannon') {
          const target = hit ? hit.point : new THREE.Vector3(0, 1.0, 0);
          fireCannonball(target);
        } else if (tool === 'push') {
          const piece = hit?.piece ?? pointerDownHitBody;
          if (piece && hit) {
            const dir = new THREE.Vector3();
            camera.getWorldDirection(dir);
            dir.y = Math.max(0.14, dir.y * 0.35 + 0.22);
            dir.normalize();
            applyPushToPiece(piece, hit.point, dir, 9.2);
          }
        }
      }

      pointerDownHitBody = null;
    };

    const onContextMenu = (ev: MouseEvent) => ev.preventDefault();

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.code !== 'Space') return;
      const target = ev.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      ev.preventDefault();
      detonateAll();
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('keydown', onKeyDown);

    // ResizeObserver
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(1, entry.contentRect.width);
        const h = Math.max(1, entry.contentRect.height);
        resizeDioramaRenderer(renderer, camera, w, h);
        composer.resize(w, h);
      }
    });
    ro.observe(container);

    // Expose imperative handles
    actionsRef.current = {
      detonateAll,
      respawn: rebuildStructure,
      reset() {
        camera.position.copy(DEFAULT_CAM_POS);
        controls.target.copy(DEFAULT_CAM_TARGET);
        controls.update();
        shakeStrength = 0;
        prevShakeOffset.set(0, 0, 0);
        rebuildStructure();
      },
      captureFrame() {
        return composer.captureFrame();
      },
      setMuted(m: boolean) {
        sound.setMuted(m);
      },
      setPaused() {
        // Handled cleanly inside rAF loop via pausedRef
      },
    };

    // Main animation & physics loop
    let rafId = 0;
    let lastTime = performance.now();
    let elapsed = 0;
    const tmpVec = new THREE.Vector3();
    const tmpQuat = new THREE.Quaternion();

    const animate = (now: number) => {
      if (disposed) return;
      rafId = requestAnimationFrame(animate);

      const rawDt = Math.min(0.05, (now - lastTime) * 0.001);
      lastTime = now;

      // Undo previous frame's camera micro-shake before OrbitControls updates
      camera.position.sub(prevShakeOffset);
      controls.update();

      if (!pausedRef.current) {
        const timeScale = slowMoRef.current ? 0.18 : 1.0;
        const fxDt = rawDt * (slowMoRef.current ? 0.28 : 1.0);
        elapsed += rawDt;

        // 1. Vortex tornado forces while holding left click
        if (vortexActive && world) {
          vortexInnerRing.rotation.z += rawDt * 4.8;
          vortexOuterRing.rotation.z -= rawDt * 3.1;
          vortexDisc.rotation.z += rawDt * 2.5;
          const pulse = 1 + Math.sin(elapsed * 9) * 0.08;
          vortexGroup.scale.setScalar(pulse);

          for (const p of pieces) {
            const t = p.rb.translation();
            const dx = vortexPos.x - t.x;
            const dz = vortexPos.z - t.z;
            const dist = Math.hypot(dx, dz);
            if (dist < 5.6 && dist > 0.05) {
              p.rb.wakeUp();
              const mass = Math.max(0.25, p.rb.mass());
              const pullFactor = Math.pow(1 - dist / 5.6, 0.85);
              const nx = dx / dist;
              const nz = dz / dist;
              // Tangential swirl vector around Y
              const tx = -nz;
              const tz = nx;
              const targetY = 1.65 + (1 - dist / 5.6) * 1.45;
              const lift = (targetY - t.y) * 9.5 + 4.8;
              const inward = 16.0 * pullFactor + 4.0;
              const swirl = 14.5 * pullFactor + 3.2;

              p.rb.applyImpulse(
                {
                  x: (nx * inward + tx * swirl) * mass * rawDt * 1.65,
                  y: lift * mass * rawDt * 1.45,
                  z: (nz * inward + tz * swirl) * mass * rawDt * 1.65,
                },
                true
              );
            }
          }
        }

        // 2. Step Rapier physics cleanly (smooth fractional timestep in slow-mo)
        if (world) {
          world.timestep = (1 / 60) * timeScale;
          world.step();

          // Sync rigid body transforms -> Three.js meshes & monitor impacts for audio
          for (const p of pieces) {
            const t = p.rb.translation();
            const r = p.rb.rotation();
            p.mesh.position.set(t.x, t.y, t.z);
            p.mesh.quaternion.set(r.x, r.y, r.z, r.w);

            const lv = p.rb.linvel();
            const speed = Math.hypot(lv.x, lv.y, lv.z);
            const vyDelta = Math.abs(p.prevVy - lv.y);
            const speedDrop = p.prevSpeed - speed;

            if (
              now - p.lastSoundAt > 125 &&
              ((t.y < 0.95 && vyDelta > 1.85) || speedDrop > 2.45)
            ) {
              const metric = Math.max(vyDelta, speedDrop);
              const intensity = Math.max(0.15, Math.min(1.0, (metric - 1.5) / 8.0));
              playImpactSound(p.materialKind, intensity, p.pitchIndex);
              p.lastSoundAt = now;
            }
            p.prevVy = lv.y;
            p.prevSpeed = speed;
          }
        }

        // 3. Update planted bombs (stick to body + pulse HDR LED)
        for (const b of bombs) {
          if (b.attachedPiece) {
            const t = b.attachedPiece.rb.translation();
            const r = b.attachedPiece.rb.rotation();
            tmpQuat.set(r.x, r.y, r.z, r.w);
            tmpVec.copy(b.localOffset).applyQuaternion(tmpQuat);
            b.worldPos.set(t.x + tmpVec.x, t.y + tmpVec.y, t.z + tmpVec.z);
            b.mesh.position.copy(b.worldPos);
            b.mesh.quaternion.copy(tmpQuat).multiply(b.localQuat);
          }
          const freq = b.armedDetonate ? 26 : 6.2;
          const pulse = 0.5 + 0.5 * Math.sin(elapsed * freq + b.phase);
          b.ledMat.emissiveIntensity = b.armedDetonate ? 1.8 + pulse * 3.0 : 0.7 + pulse * 2.1;
        }

        // 4. Update shockwave rings
        for (let i = shockwaves.length - 1; i >= 0; i--) {
          const s = shockwaves[i];
          s.age += fxDt;
          const u = s.age / s.duration;
          if (u >= 1) {
            fxGroup.remove(s.mesh);
            s.mat.dispose();
            shockwaves.splice(i, 1);
            continue;
          }
          const ease = 1 - Math.pow(1 - u, 3);
          s.mesh.scale.setScalar(0.2 + ease * s.maxScale);
          s.mat.opacity = Math.max(0, (1 - u) * (1 - u));
        }

        // 5. Update HDR spark bursts
        for (let i = sparkBursts.length - 1; i >= 0; i--) {
          const b = sparkBursts[i];
          b.age += fxDt;
          const u = b.age / b.duration;
          if (u >= 1) {
            fxGroup.remove(b.points);
            b.geo.dispose();
            b.mat.dispose();
            sparkBursts.splice(i, 1);
            continue;
          }
          const posAttr = b.geo.getAttribute('position') as THREE.BufferAttribute;
          const arr = posAttr.array as Float32Array;
          const count = arr.length / 3;
          const damp = Math.pow(0.25, fxDt);
          for (let k = 0; k < count; k++) {
            const idx3 = k * 3;
            b.velocities[idx3 + 1] -= 13.5 * fxDt;
            b.velocities[idx3] *= damp;
            b.velocities[idx3 + 2] *= damp;
            arr[idx3] += b.velocities[idx3] * fxDt;
            arr[idx3 + 1] += b.velocities[idx3 + 1] * fxDt;
            arr[idx3 + 2] += b.velocities[idx3 + 2] * fxDt;
            if (arr[idx3 + 1] < 0.04) {
              arr[idx3 + 1] = 0.04;
              b.velocities[idx3 + 1] = Math.abs(b.velocities[idx3 + 1]) * 0.35;
            }
          }
          posAttr.needsUpdate = true;
          b.mat.opacity = Math.max(0, 1 - Math.pow(u, 1.4));
        }

        // 6. Decay blast flash PointLight
        if (blastFlashEnergy > 0.05) {
          blastFlashEnergy *= Math.pow(0.015, fxDt);
          blastFlashLight.intensity = blastFlashEnergy;
        } else {
          blastFlashEnergy = 0;
          blastFlashLight.intensity = 0;
        }

        // 7. Decay camera micro-shake
        if (shakeStrength > 0.002) {
          curShakeOffset.set(
            (Math.random() - 0.5) * 2 * shakeStrength,
            (Math.random() - 0.5) * 2 * shakeStrength,
            (Math.random() - 0.5) * 2 * shakeStrength
          );
          shakeStrength *= Math.pow(0.02, rawDt);
        } else {
          shakeStrength = 0;
          curShakeOffset.set(0, 0, 0);
        }
      } else {
        curShakeOffset.set(0, 0, 0);
      }

      camera.position.add(curShakeOffset);
      prevShakeOffset.copy(curShakeOffset);

      composer.render();
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      disposed = true;
      actionsRef.current = null;
      cancelAnimationFrame(rafId);
      clearTimers();

      ro.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('keydown', onKeyDown);

      clearBombs();
      clearFX();
      clearDynamicAndTray();

      controls.dispose();
      sound.dispose();

      if (world) {
        world.free();
        world = null;
      }

      // Dispose composer BEFORE disposeThreeScene
      composer.dispose();

      walnutMaps.dispose();
      brassMaps.dispose();
      brassRimMaps.dispose();
      ceramicCeladonMaps.dispose();
      ceramicIvoryMaps.dispose();
      ceramicCobaltMaps.dispose();

      disposeThreeScene(scene, renderer);
      if (canvas.parentElement === container) {
        container.removeChild(canvas);
      }
    };
  }, []);

  const activeTool = parseTool(values.tool);
  const isSlowMo = Boolean(values.slowMo);

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden select-none">
      {/* Minimal frosted bottom-center HUD pill */}
      <div className="pointer-events-none absolute bottom-5 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2.5">
        {!physicsReady ? (
          <div className="flex items-center gap-2 rounded-full border border-white/15 bg-black/55 px-4 py-2 text-xs font-medium text-amber-100/90 shadow-lg backdrop-blur-md">
            <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
            <span>正在初始化物理引擎...</span>
          </div>
        ) : (
          <div className="flex items-center gap-2.5 rounded-full border border-white/12 bg-neutral-950/60 px-3.5 py-1.5 text-xs text-neutral-200/90 shadow-xl backdrop-blur-md">
            <span className="whitespace-nowrap">{TOOL_HINTS[activeTool]}</span>

            {isSlowMo && (
              <span className="rounded-full border border-sky-400/35 bg-sky-500/20 px-2 py-0.5 text-[11px] font-medium text-sky-200">
                子弹时间 0.18×
              </span>
            )}

            {bombCount > 0 && (
              <>
                <span className="h-3.5 w-px bg-white/15" />
                <button
                  type="button"
                  onClick={handleDetonateClick}
                  className="pointer-events-auto cursor-pointer rounded-full border border-red-400/45 bg-red-500/25 px-2.5 py-0.5 text-[11px] font-semibold text-red-100 transition hover:bg-red-500/40 active:scale-95"
                >
                  一键引爆 ({bombCount})
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
});
