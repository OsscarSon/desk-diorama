import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { SceneHandle, SceneProps } from '../../types/scene';
import {
  createDioramaRenderer,
  createGradientBackdropTexture,
  createGrainTexture,
  createSignTexture,
  createWoodTexture,
  disposeThreeScene,
  getRealTimeLightingSlot,
  resizeDioramaRenderer,
} from '../../utils/threeHelpers';
import { createDioramaComposer } from '../../utils/postFX';
import { createPBRMaterialMaps } from '../../utils/pbrTextures';
import { createMiniPerson, type MiniPersonHandle } from '../../utils/miniPeople';
import { DioramaSound } from '../../utils/sound';
import {
  CAT_HOME_SCENE,
  getCatHostScene,
  subscribeCatHost,
} from '../../utils/wanderingCat';

type LightingMode = 'dusk' | 'night' | 'day';
type RoomId = 'kopitiam' | 'apothecary' | 'mart' | 'bookstore' | 'bakery' | 'attic';

interface LanternState {
  pivot: THREE.Group;
  phase: number;
  baseAmp: number;
  extraVel: number;
  angle: number;
  vel: number;
}

interface SteamPuff {
  mesh: THREE.Mesh;
  originY: number;
  originX: number;
  originZ: number;
  phase: number;
  speed: number;
  isKopi?: boolean;
}

interface LightingPreset {
  bgTop: string;
  bgMid: string;
  bgBottom: string;
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  keyColor: string;
  keyIntensity: number;
  keyPos: [number, number, number];
  rimColor: string;
  rimIntensity: number;
  warmPointScale: number;
  coolPointScale: number;
  skylightColor: string;
  skylightEmissive: number;
  exposure: number;
}

const LIGHTING_PRESETS: Record<LightingMode, LightingPreset> = {
  dusk: {
    bgTop: '#161515',
    bgMid: '#1f1d1b',
    bgBottom: '#2b2623',
    hemiSky: '#7d8ea8',
    hemiGround: '#40342b',
    hemiIntensity: 0.72,
    keyColor: '#ffd4a6',
    keyIntensity: 1.5,
    keyPos: [9, 13, 10],
    rimColor: '#79a8c9',
    rimIntensity: 0.9,
    warmPointScale: 1.0,
    coolPointScale: 1.0,
    skylightColor: '#4c7599',
    skylightEmissive: 0.65,
    exposure: 1.12,
  },
  night: {
    bgTop: '#0d0d10',
    bgMid: '#141418',
    bgBottom: '#1c191a',
    hemiSky: '#3b4b66',
    hemiGround: '#241c17',
    hemiIntensity: 0.42,
    keyColor: '#9ab4d6',
    keyIntensity: 0.72,
    keyPos: [8, 12, 9],
    rimColor: '#5c8cb8',
    rimIntensity: 0.8,
    warmPointScale: 1.45,
    coolPointScale: 1.35,
    skylightColor: '#254266',
    skylightEmissive: 0.42,
    exposure: 1.16,
  },
  day: {
    bgTop: '#242322',
    bgMid: '#2f2d2a',
    bgBottom: '#3c3732',
    hemiSky: '#dce6ee',
    hemiGround: '#6e5c4c',
    hemiIntensity: 1.25,
    keyColor: '#fff1dc',
    keyIntensity: 2.35,
    keyPos: [10, 15, 11],
    rimColor: '#9fc5de',
    rimIntensity: 0.65,
    warmPointScale: 0.35,
    coolPointScale: 0.55,
    skylightColor: '#a6d2ed',
    skylightEmissive: 0.9,
    exposure: 1.02,
  },
};

function createTileFloorTexture(
  colorA: string,
  colorB: string,
  accent: string
): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const cells = 8;
  const step = size / cells;

  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      ctx.fillStyle = (x + y) % 2 === 0 ? colorA : colorB;
      ctx.fillRect(x * step, y * step, step, step);
      ctx.strokeStyle = 'rgba(40,36,32,0.14)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x * step + 0.5, y * step + 0.5, step - 1, step - 1);
      if ((x + y) % 2 === 0) {
        ctx.fillStyle = accent;
        ctx.globalAlpha = 0.25;
        ctx.beginPath();
        ctx.arc(x * step + step / 2, y * step + step / 2, step * 0.14, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  tex.needsUpdate = true;
  return tex;
}

function createApothecaryCabinetTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#47281a';
  ctx.fillRect(0, 0, w, h);

  const cols = 6;
  const rows = 8;
  const cw = w / cols;
  const ch = h / rows;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = c * cw + 3;
      const y = r * ch + 3;
      const dw = cw - 6;
      const dh = ch - 6;
      ctx.fillStyle = (r + c) % 2 === 0 ? '#6e3f28' : '#633823';
      ctx.fillRect(x, y, dw, dh);
      ctx.strokeStyle = '#361c11';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, dw, dh);

      // Tiny cream herb label
      ctx.fillStyle = '#e8d7b7';
      ctx.fillRect(x + dw * 0.28, y + dh * 0.18, dw * 0.44, dh * 0.28);
      // Tiny brass pull ring
      ctx.fillStyle = '#d4a94d';
      ctx.beginPath();
      ctx.arc(x + dw / 2, y + dh * 0.68, 2.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createArtCanvasTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 160;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#f2e8d5';
  ctx.fillRect(0, 0, 128, 160);
  // Warm sunset coastal painting motif
  ctx.fillStyle = '#3b6a7a';
  ctx.fillRect(10, 92, 108, 56);
  ctx.fillStyle = '#e89564';
  ctx.beginPath();
  ctx.arc(64, 72, 26, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#d65d4f';
  ctx.fillRect(10, 10, 108, 24);
  ctx.fillStyle = '#f0c678';
  ctx.fillRect(10, 34, 108, 30);
  ctx.fillStyle = '#1f2c33';
  ctx.fillRect(28, 86, 22, 20);
  ctx.fillRect(54, 76, 18, 30);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function resolveStreetLighting(raw: LightingMode, globalRealTime?: boolean): LightingMode {
  if (!globalRealTime) return raw;
  const slot = getRealTimeLightingSlot();
  if (slot === 'dusk') return 'dusk';
  if (slot === 'night') return 'night';
  return 'day';
}

const VoxelStreetScene = forwardRef<SceneHandle, SceneProps>(
  ({ values, paused, muted, globalRealTime, onCanvasThemeChange }, ref) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    const lightingRef = useRef<LightingMode>(
      resolveStreetLighting((values.lighting as LightingMode) || 'dusk', globalRealTime)
    );
    const rainRef = useRef<boolean>(Boolean(values.rain));
    const autoRotateRef = useRef<boolean>(
      values.autoRotate !== undefined ? Boolean(values.autoRotate) : true
    );
    const pausedRef = useRef<boolean>(paused);
    const mutedRef = useRef<boolean>(muted);

    const applyLightingRef = useRef<((mode: LightingMode) => void) | null>(null);
    const applyRainRef = useRef<((active: boolean) => void) | null>(null);
    const applyAutoRotateRef = useRef<((enabled: boolean) => void) | null>(null);
    const toggleAllLampsRef = useRef<(() => void) | null>(null);
    const resetCameraRef = useRef<(() => void) | null>(null);
    const setLoopPausedRef = useRef<((p: boolean) => void) | null>(null);
    const captureRef = useRef<(() => string | null) | null>(null);
    const soundRef = useRef<DioramaSound | null>(null);

    useEffect(() => {
      onCanvasThemeChange?.('dark');
    }, [onCanvasThemeChange]);

    useEffect(() => {
      const nextLight = resolveStreetLighting(
        (values.lighting as LightingMode) || 'dusk',
        globalRealTime
      );
      if (nextLight !== lightingRef.current) {
        lightingRef.current = nextLight;
        applyLightingRef.current?.(nextLight);
      }
      const nextRain = Boolean(values.rain);
      if (nextRain !== rainRef.current) {
        rainRef.current = nextRain;
        applyRainRef.current?.(nextRain);
        soundRef.current?.setRainAmbience(nextRain, 0.05);
      }
      const nextRotate = values.autoRotate !== undefined ? Boolean(values.autoRotate) : true;
      if (nextRotate !== autoRotateRef.current) {
        autoRotateRef.current = nextRotate;
        applyAutoRotateRef.current?.(nextRotate);
      }
    }, [values.lighting, values.rain, values.autoRotate, globalRealTime]);

    useEffect(() => {
      pausedRef.current = paused;
      setLoopPausedRef.current?.(paused);
    }, [paused]);

    useEffect(() => {
      mutedRef.current = muted;
      soundRef.current?.setMuted(muted);
      if (!muted && rainRef.current) {
        soundRef.current?.setRainAmbience(true, 0.05);
      }
    }, [muted]);

    useImperativeHandle(ref, () => ({
      reset: () => {
        resetCameraRef.current?.();
      },
      setPaused: (p: boolean) => {
        pausedRef.current = p;
        setLoopPausedRef.current?.(p);
      },
      setMuted: (m: boolean) => {
        mutedRef.current = m;
        soundRef.current?.setMuted(m);
        if (!m && rainRef.current) {
          soundRef.current?.setRainAmbience(true, 0.05);
        }
      },
      captureFrame: () => captureRef.current?.() ?? null,
      triggerAction: (key: string) => {
        if (key === 'toggleLamps') {
          toggleAllLampsRef.current?.();
          soundRef.current?.playSwitchClick();
        }
      },
    }));

    useEffect(() => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;

      const sound = new DioramaSound();
      sound.setMuted(mutedRef.current);
      if (!mutedRef.current && rainRef.current) {
        sound.setRainAmbience(true, 0.05);
      }
      soundRef.current = sound;

      const renderer = createDioramaRenderer(canvas, { shadows: true, exposure: 1.12 });
      const scene = new THREE.Scene();

      const width = container.clientWidth || 800;
      const height = container.clientHeight || 600;
      const camera = new THREE.PerspectiveCamera(34, width / height, 0.2, 120);
      const defaultCamPos = new THREE.Vector3(10.5, 7.6, 10.8);
      const defaultTarget = new THREE.Vector3(0.15, 2.35, -0.15);
      camera.position.copy(defaultCamPos);

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.target.copy(defaultTarget);
      controls.enableDamping = true;
      controls.dampingFactor = 0.065;
      controls.autoRotate = autoRotateRef.current;
      controls.autoRotateSpeed = 0.58;
      controls.maxPolarAngle = Math.PI * 0.49;
      controls.minPolarAngle = 0.22;
      controls.minDistance = 6.5;
      controls.maxDistance = 26;
      controls.update();

      resizeDioramaRenderer(renderer, camera, width, height);

      const composer = createDioramaComposer(renderer, scene, camera, {
        strength: 0.24,
        radius: 0.42,
        threshold: 0.92,
      });

      // Studio matte dark gradient backdrop
      const initPreset = LIGHTING_PRESETS[lightingRef.current];
      scene.background = createGradientBackdropTexture(
        initPreset.bgTop,
        initPreset.bgBottom,
        initPreset.bgMid
      );

      // Lights (strictly max 3 PointLights for Intel integrated GPU speed)
      const hemiLight = new THREE.HemisphereLight(
        initPreset.hemiSky,
        initPreset.hemiGround,
        initPreset.hemiIntensity
      );
      scene.add(hemiLight);

      const keyLight = new THREE.DirectionalLight(initPreset.keyColor, initPreset.keyIntensity);
      keyLight.position.set(...initPreset.keyPos);
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 2;
      keyLight.shadow.camera.far = 36;
      const sExt = 7.5;
      keyLight.shadow.camera.left = -sExt;
      keyLight.shadow.camera.right = sExt;
      keyLight.shadow.camera.top = sExt;
      keyLight.shadow.camera.bottom = -sExt;
      keyLight.shadow.bias = -0.0007;
      scene.add(keyLight);

      const rimLight = new THREE.DirectionalLight(initPreset.rimColor, initPreset.rimIntensity);
      rimLight.position.set(-10, 7, -9);
      scene.add(rimLight);

      const ptGroundWarm = new THREE.PointLight('#ffac5c', 9.5, 8.5, 1.8);
      ptGroundWarm.position.set(-0.6, 1.85, 0.35);
      scene.add(ptGroundWarm);

      const ptFridgeCool = new THREE.PointLight('#8ceaff', 6.8, 5.5, 1.9);
      ptFridgeCool.position.set(2.05, 1.25, -0.35);
      scene.add(ptFridgeCool);

      const ptUpperWarm = new THREE.PointLight('#ffc078', 8.0, 7.5, 1.85);
      ptUpperWarm.position.set(-0.3, 4.15, -1.0);
      scene.add(ptUpperWarm);

      // Shared textures & procedural PBR maps
      const plasterTex = createGrainTexture(128, '#ffffff', 11);
      const woodTex = createWoodTexture(256, '#875835', '#52321b');
      const darkWoodTex = createWoodTexture(256, '#4f3222', '#2f1c12');
      const kopitiamTileTex = createTileFloorTexture('#ebe2d1', '#6da392', '#d9a452');
      const apothecaryTex = createApothecaryCabinetTexture();
      const artTex = createArtCanvasTexture();

      const sidewalkPBR = createPBRMaterialMaps('stone-cobble', { repeatX: 4, repeatY: 4 });
      const plasterPBR = createPBRMaterialMaps('plaster-stucco', { repeatX: 2, repeatY: 2 });

      // Materials
      const plinthMat = new THREE.MeshStandardMaterial({ color: '#211f1d', roughness: 0.72, metalness: 0.12 });
      const brassMat = new THREE.MeshStandardMaterial({ color: '#c49d56', roughness: 0.35, metalness: 0.78 });
      const asphaltMat = new THREE.MeshStandardMaterial({ color: '#333436', roughness: 0.85, metalness: 0.05 });
      const sidewalkMat = new THREE.MeshStandardMaterial({
        color: '#e5dfd5',
        map: sidewalkPBR.map,
        normalMap: sidewalkPBR.normalMap,
        normalScale: new THREE.Vector2(0.75, 0.75),
        roughnessMap: sidewalkPBR.roughnessMap,
        roughness: 1.0,
      });
      const creamWallMat = new THREE.MeshStandardMaterial({
        color: '#efe3cd',
        map: plasterPBR.map,
        normalMap: plasterPBR.normalMap,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughnessMap: plasterPBR.roughnessMap,
        roughness: 1.0,
      });
      const jadeWallMat = new THREE.MeshStandardMaterial({
        color: '#67a390',
        map: plasterPBR.map,
        normalMap: plasterPBR.normalMap,
        normalScale: new THREE.Vector2(0.45, 0.45),
        roughnessMap: plasterPBR.roughnessMap,
        roughness: 1.0,
      });
      const sageTrimMat = new THREE.MeshStandardMaterial({ color: '#4c7c6d', roughness: 0.78 });
      const warmShellMat = new THREE.MeshStandardMaterial({
        color: '#804c3c',
        map: plasterPBR.map,
        normalMap: plasterPBR.normalMap,
        normalScale: new THREE.Vector2(0.6, 0.6),
        roughnessMap: plasterPBR.roughnessMap,
        roughness: 1.0,
      });
      const woodMat = new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.75 });
      const darkWoodMat = new THREE.MeshStandardMaterial({ map: darkWoodTex, roughness: 0.72 });
      const roofTileMat = new THREE.MeshStandardMaterial({ color: '#a84b36', map: plasterTex, roughness: 0.8 });
      const roofDarkMat = new THREE.MeshStandardMaterial({ color: '#7c3526', roughness: 0.82 });
      const ironMat = new THREE.MeshStandardMaterial({ color: '#2b2d2f', roughness: 0.45, metalness: 0.65 });
      const marbleMat = new THREE.MeshStandardMaterial({ color: '#edeae4', roughness: 0.32, metalness: 0.08 });
      const ceramicMat = new THREE.MeshStandardMaterial({ color: '#d7cab3', roughness: 0.42 });
      const glassBottleMat = new THREE.MeshStandardMaterial({ color: '#e8e0cf', roughness: 0.25, transparent: true, opacity: 0.82 });
      const shutterTealMat = new THREE.MeshStandardMaterial({ color: '#3c7a74', roughness: 0.72 });
      const shutterSiennaMat = new THREE.MeshStandardMaterial({ color: '#9c4e36', roughness: 0.74 });
      const leafMat = new THREE.MeshStandardMaterial({ color: '#3f6e44', roughness: 0.82 });
      const leafLightMat = new THREE.MeshStandardMaterial({ color: '#588c52', roughness: 0.8 });
      const blossomMat = new THREE.MeshStandardMaterial({ color: '#d93b6e', roughness: 0.72 });
      const blossomSoftMat = new THREE.MeshStandardMaterial({ color: '#eb6c94', roughness: 0.7 });
      const potMat = new THREE.MeshStandardMaterial({ color: '#b56343', roughness: 0.84 });
      const bambooMat = new THREE.MeshStandardMaterial({ color: '#c7a46b', roughness: 0.82 });

      const puddleMat = new THREE.MeshStandardMaterial({
        color: '#465863',
        roughness: 0.08,
        metalness: 0.65,
        transparent: true,
        opacity: 0.22,
      });

      const skylightMat = new THREE.MeshStandardMaterial({
        color: '#7da5c4',
        emissive: new THREE.Color(initPreset.skylightColor),
        emissiveIntensity: initPreset.skylightEmissive,
        roughness: 0.2,
      });

      // Per-room toggleable lamp state & emissive materials
      const roomStates: Record<RoomId, boolean> = {
        kopitiam: true,
        apothecary: true,
        mart: true,
        bookstore: true,
        bakery: true,
        attic: true,
      };
      let globalLampsOn = true;

      const roomLampMats: Record<RoomId, THREE.MeshStandardMaterial> = {
        kopitiam: new THREE.MeshStandardMaterial({ color: '#ffe5ad', emissive: '#ffaa4a', emissiveIntensity: 2.2, toneMapped: false }),
        apothecary: new THREE.MeshStandardMaterial({ color: '#ffe0a3', emissive: '#ff9d3b', emissiveIntensity: 2.1, toneMapped: false }),
        mart: new THREE.MeshStandardMaterial({ color: '#dcf8ff', emissive: '#80e5ff', emissiveIntensity: 2.25, toneMapped: false }),
        bookstore: new THREE.MeshStandardMaterial({ color: '#ffe3a8', emissive: '#ffb052', emissiveIntensity: 2.0, toneMapped: false }),
        bakery: new THREE.MeshStandardMaterial({ color: '#ffebd1', emissive: '#ffa64a', emissiveIntensity: 2.05, toneMapped: false }),
        attic: new THREE.MeshStandardMaterial({ color: '#ffdf9e', emissive: '#ffae45', emissiveIntensity: 2.3, toneMapped: false }),
      };

      const lanternGlowMat = new THREE.MeshStandardMaterial({
        color: '#d92f29',
        emissive: new THREE.Color('#ff4e26'),
        emissiveIntensity: 1.25,
        roughness: 0.55,
        toneMapped: false,
      });

      const root = new THREE.Group();
      scene.add(root);

      const interactiveMeshes: THREE.Object3D[] = [];
      const lanterns: LanternState[] = [];
      const steamPuffs: SteamPuff[] = [];
      let kopiSteamBurst = 0;

      type InteractiveType = 'room' | 'lantern' | 'cat' | 'kopi' | 'vinyl';
      const tagInteractive = (obj: THREE.Object3D, type: InteractiveType, room?: RoomId) => {
        obj.userData = { interactiveType: type, room };
        interactiveMeshes.push(obj);
      };

      const addBox = (
        parent: THREE.Object3D,
        w: number,
        h: number,
        d: number,
        x: number,
        y: number,
        z: number,
        mat: THREE.Material,
        castShadow = true
      ): THREE.Mesh => {
        const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
        m.position.set(x, y, z);
        m.castShadow = castShadow;
        m.receiveShadow = true;
        parent.add(m);
        return m;
      };

      // =========================================================
      // PLINTH BASE & CORNER ROAD SLICE
      // =========================================================
      addBox(root, 7.6, 0.42, 7.6, 0, -0.45, 0, plinthMat, false);
      addBox(root, 7.66, 0.04, 7.66, 0, -0.62, 0, brassMat, false);

      // Asphalt corner road deck
      addBox(root, 7.2, 0.14, 7.2, 0, -0.17, 0, asphaltMat, false);
      // Dashed yellow crosswalk stripes
      const stripeMat = new THREE.MeshStandardMaterial({ color: '#d9c58d', roughness: 0.85 });
      for (let i = 0; i < 4; i++) {
        addBox(root, 0.28, 0.015, 0.9, -2.1 + i * 0.62, -0.092, 3.05, stripeMat, false);
        addBox(root, 0.9, 0.015, 0.28, 3.05, -0.092, -1.9 + i * 0.62, stripeMat, false);
      }
      // Wet puddles on asphalt catching light glints
      const puddleGeo = new THREE.CircleGeometry(0.65, 20);
      puddleGeo.rotateX(-Math.PI / 2);
      const puddle1 = new THREE.Mesh(puddleGeo, puddleMat);
      puddle1.position.set(1.2, -0.093, 2.95);
      puddle1.scale.set(1.3, 1, 0.72);
      root.add(puddle1);

      const puddle2 = new THREE.Mesh(puddleGeo, puddleMat);
      puddle2.position.set(2.92, -0.093, 0.85);
      puddle2.scale.set(0.8, 1, 1.35);
      root.add(puddle2);

      // Five-foot way raised tiled sidewalk L-platform
      addBox(root, 5.95, 0.22, 5.95, -0.32, 0.01, -0.32, sidewalkMat, true);
      // Subtle curb step
      addBox(root, 6.08, 0.06, 6.08, -0.32, -0.07, -0.32, new THREE.MeshStandardMaterial({ color: '#6b655f', roughness: 0.9 }), false);

      // Helper for potted bougainvillea & monstera
      const addBougainvilleaPot = (x: number, y: number, z: number, scale = 1) => {
        const g = new THREE.Group();
        g.position.set(x, y, z);
        g.scale.setScalar(scale);
        const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.14, 0.26, 8), potMat);
        pot.position.y = 0.13;
        pot.castShadow = true;
        g.add(pot);
        const leafCoords: Array<[number, number, number, number]> = [
          [0, 0.34, 0, 0.22],
          [-0.14, 0.42, 0.08, 0.16],
          [0.14, 0.38, -0.06, 0.17],
          [0.05, 0.52, 0.06, 0.15],
          [-0.08, 0.48, -0.1, 0.14],
        ];
        for (const [lx, ly, lz, s] of leafCoords) {
          const b = new THREE.Mesh(new THREE.BoxGeometry(s, s, s), lx < 0 ? leafMat : leafLightMat);
          b.position.set(lx, ly, lz);
          b.rotation.set(lx, ly, lz);
          b.castShadow = true;
          g.add(b);
        }
        const flowerCoords: Array<[number, number, number, number]> = [
          [0.12, 0.52, 0.1, 0.11],
          [-0.16, 0.55, 0.02, 0.1],
          [0.02, 0.62, -0.08, 0.095],
          [0.2, 0.42, 0.14, 0.09],
        ];
        for (let i = 0; i < flowerCoords.length; i++) {
          const [fx, fy, fz, s] = flowerCoords[i];
          const fl = new THREE.Mesh(
            new THREE.BoxGeometry(s, s, s),
            i % 2 === 0 ? blossomMat : blossomSoftMat
          );
          fl.position.set(fx, fy, fz);
          fl.rotation.set(0.3 * i, 0.5 * i, 0.2);
          g.add(fl);
        }
        root.add(g);
      };

      const addMonsteraPot = (x: number, y: number, z: number, scale = 1) => {
        const g = new THREE.Group();
        g.position.set(x, y, z);
        g.scale.setScalar(scale);
        const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.12, 0.24, 8), ceramicMat);
        pot.position.y = 0.12;
        pot.castShadow = true;
        g.add(pot);
        for (let i = 0; i < 5; i++) {
          const angle = (i / 5) * Math.PI * 2;
          const leaf = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.025, 0.26), i % 2 === 0 ? leafMat : leafLightMat);
          leaf.position.set(Math.sin(angle) * 0.14, 0.34 + (i % 2) * 0.07, Math.cos(angle) * 0.14);
          leaf.rotation.y = angle;
          leaf.rotation.x = 0.45;
          leaf.castShadow = true;
          g.add(leaf);
        }
        root.add(g);
      };

      // Helper for swaying red silk lanterns
      const addLantern = (x: number, y: number, z: number, phase: number, scale = 1) => {
        const pivot = new THREE.Group();
        pivot.position.set(x, y, z);
        pivot.scale.setScalar(scale);

        // Cord
        const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.2, 4), ironMat);
        cord.position.y = -0.1;
        pivot.add(cord);

        // Silk body
        const body = new THREE.Mesh(new THREE.SphereGeometry(0.15, 10, 8), lanternGlowMat);
        body.scale.set(1, 1.28, 1);
        body.position.y = -0.34;
        body.castShadow = true;
        pivot.add(body);
        tagInteractive(body, 'lantern');

        // Gold caps
        const capTop = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, 0.045, 8), brassMat);
        capTop.position.y = -0.18;
        const capBot = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.06, 0.04, 8), brassMat);
        capBot.position.y = -0.51;
        pivot.add(capTop, capBot);

        // Tassel
        const tassel = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.025, 0.15, 5), blossomMat);
        tassel.position.y = -0.6;
        pivot.add(tassel);

        root.add(pivot);
        lanterns.push({ pivot, phase, baseAmp: 0.055, extraVel: 0, angle: 0, vel: 0 });
      };

      // Helper for sign boards using createSignTexture
      const addSign = (
        text: string,
        bgHex: string,
        textHex: string,
        borderHex: string,
        w: number,
        h: number,
        x: number,
        y: number,
        z: number,
        rotY: number,
        room: RoomId,
        doubleSided = false
      ) => {
        const tex = createSignTexture(text, bgHex, textHex, borderHex, 256, 96);
        const faceMat = new THREE.MeshStandardMaterial({
          map: tex,
          roughness: 0.48,
          emissive: new THREE.Color('#ffcf8f'),
          emissiveMap: tex,
          emissiveIntensity: 0.28,
        });
        const sideMat = darkWoodMat;
        const mats = doubleSided
          ? [sideMat, sideMat, sideMat, sideMat, faceMat, faceMat]
          : [sideMat, sideMat, sideMat, sideMat, faceMat, sideMat];
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.08), mats);
        mesh.position.set(x, y, z);
        mesh.rotation.y = rotY;
        mesh.castShadow = true;
        root.add(mesh);
        tagInteractive(mesh, 'room', room);
        return mesh;
      };

      // Helper for louvered wooden shuttered windows
      const addShutteredWindow = (
        x: number,
        y: number,
        z: number,
        rotY: number,
        mat: THREE.Material
      ) => {
        const g = new THREE.Group();
        g.position.set(x, y, z);
        g.rotation.y = rotY;
        addBox(g, 0.62, 0.88, 0.08, 0, 0, 0, darkWoodMat);
        addBox(g, 0.5, 0.74, 0.05, 0, 0, 0.02, roomLampMats.bookstore, false);
        const leftShut = addBox(g, 0.28, 0.78, 0.04, -0.34, 0, 0.14, mat);
        leftShut.rotation.y = -0.65;
        const rightShut = addBox(g, 0.28, 0.78, 0.04, 0.34, 0, 0.14, mat);
        rightShut.rotation.y = 0.65;
        root.add(g);
      };

      // =========================================================
      // STRUCTURAL BACK CUTAWAY WALLS (L-shape at -X and -Z)
      // =========================================================
      // Main back wall (-Z)
      addBox(root, 5.75, 2.25, 0.26, -0.32, 1.24, -3.02, warmShellMat);
      // Left side wall (-X)
      addBox(root, 0.26, 2.25, 5.75, -3.02, 1.24, -0.32, warmShellMat);

      // Divider interior walls on Ground floor
      addBox(root, 2.4, 2.1, 0.16, -1.7, 1.17, -0.62, creamWallMat);
      addBox(root, 0.16, 2.1, 2.4, 0.75, 1.17, -1.78, creamWallMat);

      // =========================================================
      // GROUND LEVEL 1: 南洋茶室 (Corner Kopitiam)
      // =========================================================
      const kopiFloor = addBox(
        root,
        3.6,
        0.04,
        2.7,
        -1.08,
        0.135,
        0.78,
        new THREE.MeshStandardMaterial({ map: kopitiamTileTex, roughness: 0.65 }),
        false
      );
      tagInteractive(kopiFloor, 'room', 'kopitiam');

      // Mint-jade dado wainscot on inner back wall of kopitiam
      addBox(root, 2.38, 0.72, 0.08, -1.7, 0.52, -0.51, jadeWallMat);
      addBox(root, 0.08, 0.72, 2.7, -2.86, 0.52, 0.8, jadeWallMat);

      // Five-foot way (五脚基) corner arcade columns & arches
      const colPositions: Array<[number, number]> = [
        [-2.82, 2.15],
        [-0.95, 2.15],
        [0.85, 2.15],
        [2.42, 0.75],
      ];
      for (const [cx, cz] of colPositions) {
        addBox(root, 0.28, 2.02, 0.28, cx, 1.12, cz, creamWallMat);
        addBox(root, 0.34, 0.72, 0.34, cx, 0.48, cz, jadeWallMat);
        addBox(root, 0.36, 0.12, 0.36, cx, 2.08, cz, sageTrimMat);
      }
      // Front arch lintel beam
      addBox(root, 4.05, 0.24, 0.3, -0.95, 2.18, 2.15, jadeWallMat);
      addBox(root, 0.3, 0.24, 3.1, 2.42, 2.18, -0.7, jadeWallMat);

      // Helper to orient a cylindrical wrought-iron rod between two exact 3D points
      const addRodBetween = (
        parent: THREE.Object3D,
        a: THREE.Vector3,
        b: THREE.Vector3,
        radius: number,
        mat: THREE.Material
      ): THREE.Mesh => {
        const dir = new THREE.Vector3().subVectors(b, a);
        const len = dir.length();
        const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, len, 8), mat);
        mesh.position.addVectors(a, b).multiplyScalar(0.5);
        mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
        mesh.castShadow = true;
        parent.add(mesh);
        return mesh;
      };

      // Round marble kopitiam tables, wooden stools & steaming porcelain Kopi cups
      const addKopitiamTable = (tx: number, tz: number) => {
        const tg = new THREE.Group();
        tg.position.set(tx, 0.155, tz);
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.14, 0.52, 8), ironMat);
        leg.position.y = 0.26;
        leg.castShadow = true;
        tg.add(leg);
        const top = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.045, 16), marbleMat);
        top.position.y = 0.53;
        top.castShadow = true;
        tg.add(top);
        tagInteractive(top, 'kopi');

        // Classic Nanyang porcelain saucer with jade rim + tapered Kopi cup + handle
        const saucer = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.048, 0.014, 12), ceramicMat);
        saucer.position.set(-0.1, 0.56, 0.04);
        const saucerRim = new THREE.Mesh(new THREE.TorusGeometry(0.064, 0.006, 6, 14), jadeWallMat);
        saucerRim.rotation.x = Math.PI / 2;
        saucerRim.position.set(-0.1, 0.567, 0.04);
        const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.032, 0.062, 12), ceramicMat);
        cup.position.set(-0.1, 0.596, 0.04);
        cup.castShadow = true;
        const coffeeLiquid = new THREE.Mesh(
          new THREE.CylinderGeometry(0.036, 0.036, 0.006, 10),
          new THREE.MeshStandardMaterial({ color: '#3b2114', roughness: 0.22, metalness: 0.08 })
        );
        coffeeLiquid.position.set(-0.1, 0.625, 0.04);
        const handle = new THREE.Mesh(new THREE.TorusGeometry(0.018, 0.0055, 6, 10, Math.PI), ceramicMat);
        handle.rotation.z = -Math.PI / 2;
        handle.position.set(-0.056, 0.596, 0.04);
        tg.add(saucer, saucerRim, cup, coffeeLiquid, handle);
        tagInteractive(cup, 'kopi');
        tagInteractive(saucer, 'kopi');

        // Kaya toast plate with toasted bread & pat of butter
        const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.078, 0.06, 0.012, 12), ceramicMat);
        plate.position.set(0.1, 0.559, -0.05);
        const toast = new THREE.Mesh(
          new THREE.BoxGeometry(0.11, 0.032, 0.09),
          new THREE.MeshStandardMaterial({ color: '#d9a45f', roughness: 0.75 })
        );
        toast.position.set(0.1, 0.58, -0.05);
        const butter = new THREE.Mesh(
          new THREE.BoxGeometry(0.036, 0.012, 0.036),
          new THREE.MeshStandardMaterial({ color: '#f7df8d', roughness: 0.55 })
        );
        butter.position.set(0.1, 0.6, -0.05);
        tg.add(plate, toast, butter);
        tagInteractive(plate, 'kopi');

        // Soft animated rising steam puffs above the Kopi cup
        const cupWorldX = tx - 0.1;
        const cupWorldZ = tz + 0.04;
        for (let p = 0; p < 3; p++) {
          const puffMat = new THREE.MeshBasicMaterial({
            color: '#f5f2eb',
            transparent: true,
            opacity: 0.2,
            depthWrite: false,
          });
          const puff = new THREE.Mesh(new THREE.SphereGeometry(0.042, 7, 7), puffMat);
          puff.position.set(cupWorldX, 0.8 + p * 0.12, cupWorldZ);
          root.add(puff);
          steamPuffs.push({
            mesh: puff,
            originX: cupWorldX,
            originY: 0.79,
            originZ: cupWorldZ,
            phase: p * 0.34 + tx * 0.7,
            speed: 0.42 + p * 0.05,
            isKopi: true,
          });
        }

        // Two wooden stools (low authentic kopitiam height so seated diners rest both feet & hips cleanly)
        for (const ox of [-0.4, 0.4]) {
          const stool = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.105, 0.18, 10), woodMat);
          stool.position.set(ox, 0.09, 0.08);
          stool.castShadow = true;
          stool.receiveShadow = true;
          tg.add(stool);
        }
        root.add(tg);
      };
      addKopitiamTable(-1.95, 1.05);
      addKopitiamTable(-0.62, 1.18);

      // Espresso / Kaya counter (shifted gently forward so Kopitiam Uncle stands cleanly behind it)
      addBox(root, 1.75, 0.54, 0.5, -1.65, 0.425, 0.12, woodMat);
      addBox(root, 1.82, 0.06, 0.56, -1.65, 0.725, 0.12, marbleMat);
      // Brass coffee kettle
      const kettle = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 0.24, 10), brassMat);
      kettle.position.set(-2.1, 0.875, 0.12);
      root.add(kettle);
      // Glowing glass pastry case
      addBox(root, 0.58, 0.3, 0.32, -1.2, 0.905, 0.12, glassBottleMat, false);
      addBox(root, 0.44, 0.08, 0.2, -1.2, 0.825, 0.12, bambooMat, false);

      // Kopitiam pendant bulb lamp
      addBox(root, 0.04, 0.5, 0.04, -1.25, 1.92, 0.72, ironMat, false);
      const kopiBulb = new THREE.Mesh(new THREE.SphereGeometry(0.1, 10, 8), roomLampMats.kopitiam);
      kopiBulb.position.set(-1.25, 1.65, 0.72);
      root.add(kopiBulb);
      tagInteractive(kopiBulb, 'room', 'kopitiam');

      // Chalkboard menu inside kopitiam
      addSign('冰咖啡·咖椰', '#273832', '#f5e8c7', '#80a18c', 0.96, 0.42, -1.72, 1.56, -0.5, 0, 'kopitiam');

      // =========================================================
      // GROUND LEVEL 1: 百草堂 (Traditional Chinese Apothecary)
      // =========================================================
      const apothFloor = addBox(
        root,
        3.55,
        0.04,
        2.15,
        -1.08,
        0.135,
        -1.78,
        new THREE.MeshStandardMaterial({ color: '#6b4731', roughness: 0.78 }),
        false
      );
      tagInteractive(apothFloor, 'room', 'apothecary');

      // Medicine drawer cabinet against back wall
      const cabinetMat = new THREE.MeshStandardMaterial({ map: apothecaryTex, roughness: 0.72 });
      addBox(root, 2.55, 1.72, 0.38, -1.32, 1.02, -2.68, cabinetMat);
      // Apothecary wood counter
      addBox(root, 2.05, 0.66, 0.48, -1.35, 0.49, -1.55, darkWoodMat);
      // Ceramic medicinal jars on counter
      for (let i = 0; i < 4; i++) {
        const jar = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.08, 0.19, 8), ceramicMat);
        jar.position.set(-2.05 + i * 0.42, 0.91, -1.55);
        jar.castShadow = true;
        root.add(jar);
      }
      // Hanging herb bundles
      for (let i = 0; i < 4; i++) {
        const herb = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.28, 6), i % 2 === 0 ? leafMat : bambooMat);
        herb.position.set(-2.1 + i * 0.55, 1.9, -2.05);
        root.add(herb);
      }
      // Apothecary lamp
      const apothBulb = new THREE.Mesh(new THREE.SphereGeometry(0.095, 10, 8), roomLampMats.apothecary);
      apothBulb.position.set(-1.35, 1.78, -1.45);
      root.add(apothBulb);
      tagInteractive(apothBulb, 'room', 'apothecary');

      // =========================================================
      // GROUND LEVEL 1: 街角便利杂货 (Corner Sundry + Glowing Cool Fridge)
      // =========================================================
      const martFloor = addBox(
        root,
        1.65,
        0.04,
        3.65,
        1.64,
        0.135,
        -1.08,
        new THREE.MeshStandardMaterial({ color: '#d8d3c8', roughness: 0.72 }),
        false
      );
      tagInteractive(martFloor, 'room', 'mart');

      // Cool cyan-white glowing drink fridge!
      addBox(root, 0.85, 1.62, 0.48, 1.85, 0.97, -2.6, new THREE.MeshStandardMaterial({ color: '#dce6ec', roughness: 0.35 }));
      const fridgeGlow = addBox(root, 0.7, 1.32, 0.08, 1.85, 1.0, -2.35, roomLampMats.mart, false);
      tagInteractive(fridgeGlow, 'room', 'mart');
      // Colorful tiny drink cans inside fridge shelves
      const canColors = ['#e05344', '#4fa36b', '#e8c456', '#3d7cc9', '#f08a3d'];
      for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 5; col++) {
          addBox(
            root,
            0.09,
            0.16,
            0.08,
            1.6 + col * 0.125,
            0.66 + row * 0.34,
            -2.29,
            new THREE.MeshStandardMaterial({ color: canColors[(row + col) % canColors.length], roughness: 0.35 }),
            false
          );
        }
      }
      // Grocery snack display shelves on east side
      addBox(root, 0.34, 1.15, 1.55, 2.08, 0.74, -0.95, woodMat);
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 4; c++) {
          addBox(
            root,
            0.22,
            0.18,
            0.22,
            1.98,
            0.42 + r * 0.34,
            -1.45 + c * 0.34,
            new THREE.MeshStandardMaterial({ color: canColors[(r * 2 + c) % canColors.length], roughness: 0.6 }),
            false
          );
        }
      }

      // =========================================================
      // MIDDLE LEVEL 2 FLOOR SLAB (stepped back!)
      // =========================================================
      addBox(root, 5.75, 0.22, 3.65, -0.32, 2.26, -1.32, creamWallMat);
      // Lower kopitiam awning / balcony edge projecting forward
      addBox(root, 4.35, 0.14, 1.85, -0.95, 2.24, 1.38, roofTileMat);
      // Balcony balustrade along terrace edge
      addBox(root, 5.5, 0.06, 0.08, -0.32, 2.82, 0.45, ironMat);
      for (let i = 0; i < 14; i++) {
        addBox(root, 0.04, 0.46, 0.04, -2.9 + i * 0.4, 2.58, 0.45, ironMat, false);
      }
      // AC outdoor condenser unit mounted on side wall
      addBox(root, 0.45, 0.36, 0.26, 2.66, 2.7, -1.25, new THREE.MeshStandardMaterial({ color: '#d9d5cc', roughness: 0.55 }));
      const fanGrill = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.04, 10), ironMat);
      fanGrill.rotation.z = Math.PI / 2;
      fanGrill.position.set(2.89, 2.7, -1.25);
      root.add(fanGrill);

      // Level 2 structural back walls (-Z and -X)
      addBox(root, 5.65, 1.98, 0.24, -0.32, 3.36, -3.02, creamWallMat);
      addBox(root, 0.24, 1.98, 3.45, -3.02, 3.36, -1.38, creamWallMat);
      // Interior divider between Bookstore & Dim Sum Bakery
      addBox(root, 0.14, 1.88, 2.7, 0.55, 3.32, -1.65, warmShellMat);

      // Classic Nanyang louvered shuttered windows on Level 2 facade corners
      addShutteredWindow(-3.16, 3.42, -1.55, -Math.PI / 2, shutterTealMat);
      addShutteredWindow(-1.85, 3.42, -3.16, Math.PI, shutterSiennaMat);

      // =========================================================
      // MIDDLE LEVEL 2: 旧书店 (Vintage Secondhand Bookstore)
      // =========================================================
      const bookFloor = addBox(
        root,
        3.4,
        0.04,
        2.9,
        -1.2,
        2.39,
        -1.45,
        new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.72 }),
        false
      );
      tagInteractive(bookFloor, 'room', 'bookstore');

      // Tall wooden bookshelves packed with colorful voxel books
      const bookColors = ['#b84b39', '#3b736c', '#d9a44a', '#e8dcc6', '#3d5878', '#7d8a5e', '#8c5368'];
      const shelfBack = addBox(root, 2.65, 1.72, 0.36, -1.38, 3.25, -2.7, darkWoodMat);
      tagInteractive(shelfBack, 'vinyl');
      for (let row = 0; row < 4; row++) {
        let bx = -2.55;
        while (bx < -0.22) {
          const bw = 0.08 + ((Math.abs(Math.sin(bx * 17 + row * 7))) * 0.06);
          const bh = 0.22 + ((Math.abs(Math.cos(bx * 13 + row * 11))) * 0.1);
          const color = bookColors[Math.floor(Math.abs(Math.sin(bx * 23 + row * 5)) * bookColors.length) % bookColors.length];
          addBox(
            root,
            bw,
            bh,
            0.22,
            bx,
            2.58 + row * 0.39 + bh * 0.5,
            -2.55,
            new THREE.MeshStandardMaterial({ color, roughness: 0.78 }),
            false
          );
          bx += bw + 0.02;
        }
      }
      // Vintage wooden ladder leaning against bookshelf
      const ladder = new THREE.Group();
      ladder.position.set(-0.62, 3.16, -2.26);
      ladder.rotation.x = -0.2;
      const ladL = addBox(ladder, 0.05, 1.58, 0.05, -0.16, 0, 0, woodMat);
      const ladR = addBox(ladder, 0.05, 1.58, 0.05, 0.16, 0, 0, woodMat);
      tagInteractive(ladL, 'vinyl');
      tagInteractive(ladR, 'vinyl');
      for (let r = 0; r < 5; r++) {
        addBox(ladder, 0.32, 0.04, 0.04, 0, -0.58 + r * 0.29, 0, woodMat);
      }
      root.add(ladder);

      // Cozy reading stool beside the reading desk for the upstairs bookstore reader
      const readingStool = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.12, 0.18, 12), woodMat);
      readingStool.position.set(-0.82, 2.41 + 0.09, -1.02);
      readingStool.castShadow = true;
      readingStool.receiveShadow = true;
      root.add(readingStool);

      // Reading desk with warm lamp
      const readDesk = addBox(root, 1.05, 0.48, 0.52, -1.6, 2.65, -1.25, woodMat);
      tagInteractive(readDesk, 'vinyl');
      addBox(root, 0.28, 0.04, 0.22, -1.78, 2.91, -1.25, new THREE.MeshStandardMaterial({ color: '#f2e9d8', roughness: 0.85 }));
      const bookLampShade = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.16, 10), roomLampMats.bookstore);
      bookLampShade.position.set(-1.3, 3.16, -1.32);
      root.add(bookLampShade);
      addBox(root, 0.04, 0.24, 0.04, -1.3, 3.0, -1.32, brassMat);
      tagInteractive(bookLampShade, 'room', 'bookstore');

      // =========================================================
      // MIDDLE LEVEL 2: 手作面点铺 (Dim Sum & Bakery)
      // =========================================================
      const bakeryFloor = addBox(
        root,
        1.8,
        0.04,
        2.9,
        1.52,
        2.39,
        -1.45,
        new THREE.MeshStandardMaterial({ map: kopitiamTileTex, roughness: 0.65 }),
        false
      );
      tagInteractive(bakeryFloor, 'room', 'bakery');

      // Warm bread display counter
      addBox(root, 1.48, 0.58, 0.52, 1.48, 2.7, -1.72, woodMat);
      addBox(root, 1.4, 0.05, 0.56, 1.48, 3.0, -1.72, marbleMat);
      // Stacked bamboo steamer baskets with gentle rising steam puffs
      for (const sx of [1.12, 1.52]) {
        const stacks = sx < 1.3 ? 3 : 2;
        for (let i = 0; i < stacks; i++) {
          const basket = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.1, 12), bambooMat);
          basket.position.set(sx, 3.08 + i * 0.11, -1.72);
          basket.castShadow = true;
          root.add(basket);
        }
        const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 0.05, 12), bambooMat);
        lid.position.set(sx, 3.08 + stacks * 0.11, -1.72);
        root.add(lid);

        // Rising steam puff sprites
        for (let p = 0; p < 3; p++) {
          const puffMat = new THREE.MeshBasicMaterial({
            color: '#f2f0eb',
            transparent: true,
            opacity: 0.25,
            depthWrite: false,
          });
          const puff = new THREE.Mesh(new THREE.SphereGeometry(0.085, 8, 8), puffMat);
          puff.position.set(sx + (p - 1) * 0.04, 3.45 + p * 0.18, -1.72);
          root.add(puff);
          steamPuffs.push({
            mesh: puff,
            originX: sx + (p - 1) * 0.04,
            originY: 3.42,
            originZ: -1.72,
            phase: p * 1.9 + sx,
            speed: 0.55 + p * 0.08,
          });
        }
      }
      const bakeryBulb = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), roomLampMats.bakery);
      bakeryBulb.position.set(1.48, 3.92, -1.55);
      root.add(bakeryBulb);
      tagInteractive(bakeryBulb, 'room', 'bakery');

      // =========================================================
      // TOP LEVEL 3: 阁楼画室 / 唱片屋 (Attic Art Studio & Vinyl Loft)
      // =========================================================
      addBox(root, 5.65, 0.22, 2.75, -0.32, 4.44, -1.78, creamWallMat);
      // Terrace railing on right side of attic roof deck
      addBox(root, 1.8, 0.05, 0.06, 1.5, 4.92, -0.52, ironMat);
      for (let i = 0; i < 6; i++) {
        addBox(root, 0.035, 0.36, 0.035, 0.68 + i * 0.32, 4.74, -0.52, ironMat, false);
      }

      // Attic studio walls
      addBox(root, 3.55, 1.48, 0.22, -1.25, 5.26, -3.02, creamWallMat);
      addBox(root, 0.22, 1.48, 2.45, -2.92, 5.26, -1.88, creamWallMat);
      addBox(root, 0.18, 1.48, 2.45, 0.48, 5.26, -1.88, warmShellMat);

      // Pitched terracotta attic cutaway roof with skylight window!
      const roofSlab = addBox(root, 4.05, 0.18, 2.65, -1.2, 6.08, -2.02, roofTileMat);
      roofSlab.rotation.x = 0.26;
      const roofRidge = addBox(root, 4.18, 0.16, 0.22, -1.2, 6.42, -3.04, roofDarkMat);
      roofRidge.castShadow = true;

      // Skylight window glowing gently with dusk/night sky
      const skyFrame = addBox(root, 1.32, 0.1, 0.92, -1.35, 6.18, -1.92, darkWoodMat);
      skyFrame.rotation.x = 0.26;
      const skylight = addBox(root, 1.12, 0.06, 0.72, -1.35, 6.21, -1.92, skylightMat, false);
      skylight.rotation.x = 0.26;

      // Attic desk + golden lamp
      addBox(root, 1.15, 0.5, 0.56, -1.78, 4.8, -2.35, woodMat);
      const atticLamp = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.18, 10), roomLampMats.attic);
      atticLamp.position.set(-2.12, 5.28, -2.4);
      root.add(atticLamp);
      addBox(root, 0.04, 0.25, 0.04, -2.12, 5.14, -2.4, brassMat);
      tagInteractive(atticLamp, 'room', 'attic');

      // Vinyl record rack & spinning turntable
      let vinylSpinning = true;
      const vinylRack = addBox(root, 0.95, 0.56, 0.42, -0.35, 4.83, -2.56, darkWoodMat);
      tagInteractive(vinylRack, 'vinyl');
      for (let v = 0; v < 8; v++) {
        addBox(
          root,
          0.035,
          0.28,
          0.28,
          -0.68 + v * 0.085,
          4.86,
          -2.48,
          new THREE.MeshStandardMaterial({ color: bookColors[v % bookColors.length], roughness: 0.55 }),
          false
        );
      }
      // Mini spinning turntable on top of vinyl rack
      const turntableBase = addBox(root, 0.38, 0.06, 0.3, -0.35, 5.14, -2.56, ironMat);
      tagInteractive(turntableBase, 'vinyl');

      const platterGroup = new THREE.Group();
      platterGroup.position.set(-0.39, 5.182, -2.56);
      const platter = new THREE.Mesh(
        new THREE.CylinderGeometry(0.125, 0.125, 0.018, 24),
        new THREE.MeshStandardMaterial({ color: '#161618', roughness: 0.25, metalness: 0.15 })
      );
      platter.castShadow = true;
      const grooveRing = new THREE.Mesh(
        new THREE.RingGeometry(0.06, 0.108, 24),
        new THREE.MeshStandardMaterial({ color: '#2b2b30', roughness: 0.32, metalness: 0.3 })
      );
      grooveRing.rotation.x = -Math.PI / 2;
      grooveRing.position.y = 0.01;
      const recLabel = new THREE.Mesh(
        new THREE.CylinderGeometry(0.044, 0.044, 0.005, 16),
        new THREE.MeshStandardMaterial({ color: '#d95c45', roughness: 0.48 })
      );
      recLabel.position.y = 0.01;
      const labelStripe = new THREE.Mesh(
        new THREE.BoxGeometry(0.038, 0.006, 0.012),
        new THREE.MeshStandardMaterial({ color: '#f5ead6', roughness: 0.5 })
      );
      labelStripe.position.set(0.018, 0.012, 0);
      const spindle = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.028, 6), brassMat);
      spindle.position.y = 0.018;
      platterGroup.add(platter, grooveRing, recLabel, labelStripe, spindle);
      root.add(platterGroup);
      tagInteractive(platter, 'vinyl');

      // Tiny pivoted tonearm
      const tonearmPivot = new THREE.Group();
      tonearmPivot.position.set(-0.21, 5.195, -2.65);
      const tonearmBase = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.026, 0.028, 8), brassMat);
      const tonearmRod = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.01, 0.19), brassMat);
      tonearmRod.position.set(0, 0.012, 0.085);
      const cartridge = new THREE.Mesh(
        new THREE.BoxGeometry(0.024, 0.016, 0.032),
        new THREE.MeshStandardMaterial({ color: '#e0d6c2', roughness: 0.4 })
      );
      cartridge.position.set(0, 0.006, 0.175);
      tonearmPivot.add(tonearmBase, tonearmRod, cartridge);
      tonearmPivot.rotation.y = -0.72;
      root.add(tonearmPivot);

      // Warm glowing indicator LED
      const turntableLedMat = new THREE.MeshStandardMaterial({
        color: '#ffcf70',
        emissive: new THREE.Color('#ff9d2e'),
        emissiveIntensity: 2.2,
        roughness: 0.25,
        toneMapped: false,
      });
      const turntableLed = new THREE.Mesh(new THREE.SphereGeometry(0.014, 8, 8), turntableLedMat);
      turntableLed.position.set(-0.2, 5.174, -2.435);
      root.add(turntableLed);
      tagInteractive(turntableLed, 'vinyl');

      // Wooden painter easel with colorful canvas!
      const easel = new THREE.Group();
      easel.position.set(-0.52, 4.55, -1.25);
      easel.rotation.y = -0.5;
      addBox(easel, 0.05, 0.96, 0.05, -0.16, 0.46, 0, woodMat);
      addBox(easel, 0.05, 0.96, 0.05, 0.16, 0.46, 0, woodMat);
      const painting = new THREE.Mesh(
        new THREE.BoxGeometry(0.46, 0.58, 0.04),
        new THREE.MeshStandardMaterial({ map: artTex, roughness: 0.72 })
      );
      painting.position.set(0, 0.62, 0.05);
      painting.rotation.x = -0.15;
      easel.add(painting);
      root.add(easel);

      // Cozy rug on attic floor
      const atticRug = addBox(
        root,
        1.5,
        0.02,
        1.15,
        -1.15,
        4.565,
        -1.42,
        new THREE.MeshStandardMaterial({ color: '#9c4c43', roughness: 0.95 }),
        false
      );
      tagInteractive(atticRug, 'vinyl');

      // =========================================================
      // RETRO CHINESE SHOP SIGNS + PHYSICAL MOUNTING BRACKETS
      // =========================================================
      addSign('南洋茶室', '#2c5c50', '#f5e1a4', '#d4a94d', 1.68, 0.54, -0.95, 2.52, 2.34, 0, 'kopitiam');
      // Backing brackets anchoring 南洋茶室 cleanly onto the front awning lip & lintel beam
      for (const sx of [-1.52, -0.38]) {
        addBox(root, 0.045, 0.62, 0.035, sx, 2.48, 2.285, ironMat);
        addBox(root, 0.08, 0.03, 0.14, sx, 2.32, 2.22, ironMat); // awning top flange foot
        addBox(root, 0.08, 0.12, 0.03, sx, 2.22, 2.305, ironMat); // front beam lip tab
      }

      addSign('百草堂', '#4f1f1a', '#f2cf7e', '#c99b44', 1.38, 0.46, -1.45, 2.5, 0.55, 0, 'apothecary');
      // Backing iron clamp brackets tying 百草堂 to the Level 2 balustrade & slab edge
      for (const sx of [-1.9, -1.0]) {
        addBox(root, 0.045, 0.48, 0.035, sx, 2.5, 0.5, ironMat);
        addBox(root, 0.06, 0.04, 0.09, sx, 2.68, 0.47, ironMat); // top clamp to rail
        addBox(root, 0.06, 0.04, 0.11, sx, 2.39, 0.46, ironMat); // lower foot to terrace slab
      }

      addSign('旧书店', '#33454f', '#f0dec0', '#96b3b0', 1.32, 0.42, -1.25, 4.6, -0.36, 0, 'bookstore');
      // Backing iron brackets bolted to Level 3 slab face & terrace top
      for (const sx of [-1.68, -0.82]) {
        addBox(root, 0.045, 0.46, 0.035, sx, 4.56, -0.415, ironMat);
        addBox(root, 0.08, 0.03, 0.15, sx, 4.565, -0.485, ironMat); // top return foot on slab
        addBox(root, 0.08, 0.12, 0.03, sx, 4.41, -0.408, ironMat); // face bolt plate
      }

      // Iconic projecting double-sided corner blade sign: 炭烤面包
      addSign('炭烤面包', '#9c3b29', '#fcebc7', '#e8b954', 1.16, 0.44, 1.48, 2.56, 2.15, Math.PI / 2, 'bakery', true);
      // Outer wrought-iron channel frame hugging the 炭烤面包 blade sign cleanly
      addBox(root, 0.1, 0.038, 1.2, 1.48, 2.79, 2.15, ironMat); // top frame rail
      addBox(root, 0.1, 0.038, 1.2, 1.48, 2.33, 2.15, ironMat); // bottom frame rail
      addBox(root, 0.1, 0.49, 0.038, 1.48, 2.56, 1.56, ironMat); // rear vertical cap
      addBox(root, 0.1, 0.49, 0.038, 1.48, 2.56, 2.74, ironMat); // front vertical cap
      // Vertical wrought-iron mast anchored flush against the front-right green column (x=0.99, z=2.15)
      addBox(root, 0.06, 1.12, 0.06, 1.01, 2.5, 2.15, ironMat);
      const mastFinial = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 8), brassMat);
      mastFinial.position.set(1.01, 3.08, 2.15);
      root.add(mastFinial);
      // Anchor flange plates bolted directly into column shaft & awning edge
      addBox(root, 0.05, 0.24, 0.22, 0.995, 1.98, 2.15, ironMat); // column lower flange plate
      addBox(root, 0.14, 0.045, 0.22, 1.03, 2.32, 2.15, ironMat); // beam/awning top collar plate
      addBox(root, 0.05, 0.16, 0.22, 1.235, 2.24, 2.15, ironMat); // awning east-edge anchor plate
      // Tiny brass bolt heads on column flange
      for (const bz of [2.09, 2.21]) {
        const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.03, 6), brassMat);
        bolt.rotation.z = Math.PI / 2;
        bolt.position.set(1.028, 1.98, bz);
        root.add(bolt);
      }
      // Top & bottom horizontal L-bracket cantilever arms anchored into mast/awning
      addBox(root, 0.56, 0.045, 0.045, 1.29, 2.86, 2.15, ironMat); // top horizontal arm
      const topTip = new THREE.Mesh(new THREE.SphereGeometry(0.034, 8, 8), brassMat);
      topTip.position.set(1.58, 2.86, 2.15);
      root.add(topTip);
      addBox(root, 0.56, 0.045, 0.045, 1.29, 2.29, 2.15, ironMat); // bottom horizontal arm
      // Center vertical hanger links connecting cantilever arms to sign frame rails
      addBox(root, 0.035, 0.06, 0.035, 1.48, 2.825, 2.15, ironMat);
      addBox(root, 0.035, 0.04, 0.035, 1.48, 2.31, 2.15, ironMat);
      // Longitudinal hanging bar + twin outer iron hanger rings along the top of the sign
      addBox(root, 0.032, 0.032, 0.9, 1.48, 2.86, 2.15, ironMat);
      for (const rz of [1.76, 2.54]) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.028, 0.008, 6, 12), brassMat);
        ring.position.set(1.48, 2.828, rz);
        root.add(ring);
      }
      // Upper & lower diagonal wrought-iron brace rods (truss triangle clearing sign text & awning!)
      addRodBetween(
        root,
        new THREE.Vector3(1.01, 3.03, 2.15),
        new THREE.Vector3(1.5, 2.86, 2.15),
        0.018,
        ironMat
      );
      addRodBetween(
        root,
        new THREE.Vector3(1.01, 1.94, 2.15),
        new THREE.Vector3(1.5, 2.29, 2.15),
        0.018,
        ironMat
      );

      // =========================================================
      // CUTE ORANGE TABBY CAT (骑楼橘猫) perched at kopitiam threshold
      // =========================================================
      const catGroup = new THREE.Group();
      const catBaseY = 0.12;
      catGroup.position.set(0.18, catBaseY, 2.32);
      catGroup.rotation.y = 0.44;
      catGroup.visible = getCatHostScene() === CAT_HOME_SCENE;
      root.add(catGroup);

      const catOrangeMat = new THREE.MeshStandardMaterial({ color: '#e08338', roughness: 0.8 });
      const catStripeMat = new THREE.MeshStandardMaterial({ color: '#b5521d', roughness: 0.82 });
      const catCreamMat = new THREE.MeshStandardMaterial({ color: '#f5e8d2', roughness: 0.85 });
      const catPinkMat = new THREE.MeshStandardMaterial({ color: '#e28f8b', roughness: 0.65 });
      const catEyeMat = new THREE.MeshStandardMaterial({ color: '#1b1614', roughness: 0.15, metalness: 0.2 });

      const catBodyGroup = new THREE.Group();
      catGroup.add(catBodyGroup);

      // Rounded seated haunches & torso
      const catHaunch = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.13, 0.18), catOrangeMat);
      catHaunch.position.set(0, 0.065, -0.02);
      catHaunch.castShadow = true;
      catBodyGroup.add(catHaunch);

      const catChest = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.11, 0.09), catCreamMat);
      catChest.position.set(0, 0.09, 0.055);
      catBodyGroup.add(catChest);

      // Subtle dorsal tabby stripes
      for (const sz of [-0.07, -0.02, 0.03]) {
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.165, 0.02, 0.024), catStripeMat);
        stripe.position.set(0, 0.125, sz);
        catBodyGroup.add(stripe);
      }

      // Cute cream front paws tucked in front
      for (const px of [-0.042, 0.042]) {
        const paw = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.038, 0.065), catCreamMat);
        paw.position.set(px, 0.019, 0.088);
        paw.castShadow = true;
        catBodyGroup.add(paw);
      }

      // Head pivot for playful ear perk / tilt
      const catHeadPivot = new THREE.Group();
      catHeadPivot.position.set(0, 0.145, 0.055);
      catBodyGroup.add(catHeadPivot);

      const catHead = new THREE.Mesh(new THREE.BoxGeometry(0.145, 0.12, 0.125), catOrangeMat);
      catHead.position.y = 0.045;
      catHead.castShadow = true;
      catHeadPivot.add(catHead);

      // Forehead tabby "M" stripes
      const headStripe = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.028, 0.012), catStripeMat);
      headStripe.position.set(0, 0.085, 0.061);
      catHeadPivot.add(headStripe);

      // Cream snout + tiny pink nose
      const snout = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.044, 0.028), catCreamMat);
      snout.position.set(0, 0.026, 0.068);
      const nose = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.015, 0.012), catPinkMat);
      nose.position.set(0, 0.036, 0.082);
      catHeadPivot.add(snout, nose);

      // Glossy dark eyes
      for (const ex of [-0.036, 0.036]) {
        const eye = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.022, 0.012), catEyeMat);
        eye.position.set(ex, 0.058, 0.062);
        catHeadPivot.add(eye);
      }

      // Ears with inner pink triangles (pivoted so they perk upward!)
      const catEars: THREE.Group[] = [];
      for (const ex of [-0.046, 0.046]) {
        const earPivot = new THREE.Group();
        earPivot.position.set(ex, 0.105, 0.005);
        const earOuter = new THREE.Mesh(new THREE.ConeGeometry(0.028, 0.056, 4), catOrangeMat);
        earOuter.rotation.y = Math.PI / 4;
        earOuter.position.y = 0.026;
        earOuter.castShadow = true;
        const earInner = new THREE.Mesh(new THREE.ConeGeometry(0.014, 0.034, 4), catPinkMat);
        earInner.rotation.y = Math.PI / 4;
        earInner.position.set(0, 0.022, 0.012);
        earPivot.add(earOuter, earInner);
        catHeadPivot.add(earPivot);
        catEars.push(earPivot);
      }

      // Gently wagging curved tail
      const catTailPivot = new THREE.Group();
      catTailPivot.position.set(0, 0.055, -0.105);
      catBodyGroup.add(catTailPivot);
      const tailSeg1 = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.022, 0.11, 6), catOrangeMat);
      tailSeg1.rotation.x = -0.55;
      tailSeg1.position.set(0, 0.04, -0.038);
      const tailSeg2 = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.02, 0.1, 6), catStripeMat);
      tailSeg2.rotation.x = -0.12;
      tailSeg2.position.set(0, 0.115, -0.068);
      const tailTip = new THREE.Mesh(new THREE.SphereGeometry(0.02, 6, 6), catCreamMat);
      tailTip.position.set(0, 0.165, -0.072);
      catTailPivot.add(tailSeg1, tailSeg2, tailTip);

      // Padded invisible click collider so clicking the cat feels effortless
      const catHit = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 8, 8),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
      );
      catHit.position.set(0, 0.14, 0.02);
      catGroup.add(catHit);
      tagInteractive(catHit, 'cat');
      let catAnimTimer = 0;

      // =========================================================
      // VINTAGE PASTEL MINT-AND-CREAM VESPA SCOOTER by crosswalk
      // =========================================================
      const scooterGroup = new THREE.Group();
      scooterGroup.position.set(2.65, -0.1, 3.05);
      scooterGroup.rotation.y = -Math.PI / 2 - 0.12;
      scooterGroup.rotation.z = 0.07; // gentle kickstand lean
      root.add(scooterGroup);

      const scooterMintMat = new THREE.MeshStandardMaterial({ color: '#7fc7b2', roughness: 0.36, metalness: 0.12 });
      const scooterCreamMat = new THREE.MeshStandardMaterial({ color: '#f3ebd8', roughness: 0.48 });
      const tireMat = new THREE.MeshStandardMaterial({ color: '#242527', roughness: 0.88 });
      const seatLeatherMat = new THREE.MeshStandardMaterial({ color: '#6e4226', roughness: 0.72 });
      const chromeMat = new THREE.MeshStandardMaterial({ color: '#d7dce0', roughness: 0.24, metalness: 0.82 });
      const scooterHeadlampMat = new THREE.MeshStandardMaterial({
        color: '#fff1cc',
        emissive: new THREE.Color('#ffd37a'),
        emissiveIntensity: 1.85,
        roughness: 0.2,
        toneMapped: false,
      });

      const addScooterWheel = (wz: number) => {
        const wg = new THREE.Group();
        wg.position.set(0, 0.12, wz);
        const tire = new THREE.Mesh(new THREE.TorusGeometry(0.085, 0.036, 8, 16), tireMat);
        tire.rotation.y = Math.PI / 2;
        tire.castShadow = true;
        const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 0.044, 12), scooterCreamMat);
        rim.rotation.z = Math.PI / 2;
        const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.056, 8), chromeMat);
        hub.rotation.z = Math.PI / 2;
        wg.add(tire, rim, hub);
        scooterGroup.add(wg);
      };
      addScooterWheel(-0.26); // rear wheel
      addScooterWheel(0.28);  // front wheel

      // Rear sculpted cowl body (rounded vintage Vespa silhouette)
      const rearCowl = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.22, 0.34), scooterMintMat);
      rearCowl.position.set(0, 0.22, -0.2);
      rearCowl.castShadow = true;
      scooterGroup.add(rearCowl);
      for (const sx of [-0.115, 0.115]) {
        const sideBubble = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), scooterMintMat);
        sideBubble.scale.set(0.38, 0.92, 1.35);
        sideBubble.position.set(sx, 0.22, -0.22);
        scooterGroup.add(sideBubble);
      }

      // Cream step-through floorboard
      addBox(scooterGroup, 0.18, 0.045, 0.32, 0, 0.115, 0.06, scooterCreamMat);

      // Curved front leg shield apron + fender
      const shield = new THREE.Mesh(new THREE.BoxGeometry(0.23, 0.34, 0.075), scooterMintMat);
      shield.position.set(0, 0.31, 0.22);
      shield.rotation.x = -0.24;
      shield.castShadow = true;
      const shieldTrim = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.28, 0.025), scooterCreamMat);
      shieldTrim.position.set(0, 0.3, 0.255);
      shieldTrim.rotation.x = -0.24;
      const frontFender = new THREE.Mesh(new THREE.SphereGeometry(0.115, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.55), scooterMintMat);
      frontFender.scale.set(0.62, 0.95, 1.25);
      frontFender.position.set(0, 0.16, 0.29);
      scooterGroup.add(shield, shieldTrim, frontFender);

      // Brown leather saddle seat
      const seat = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.07, 0.28), seatLeatherMat);
      seat.position.set(0, 0.355, -0.15);
      seat.castShadow = true;
      const seatTrim = new THREE.Mesh(new THREE.BoxGeometry(0.168, 0.015, 0.285), scooterCreamMat);
      seatTrim.position.set(0, 0.325, -0.15);
      scooterGroup.add(seat, seatTrim);

      // Tiny rear taillight & chrome luggage loop
      const tailLight = new THREE.Mesh(
        new THREE.BoxGeometry(0.055, 0.036, 0.025),
        new THREE.MeshStandardMaterial({ color: '#d94538', emissive: '#b5281c', emissiveIntensity: 0.75 })
      );
      tailLight.position.set(0, 0.255, -0.375);
      scooterGroup.add(tailLight);

      // Handlebar column, grips, warm headlamp & round side mirror
      const steeringCol = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.032, 0.26, 8), scooterMintMat);
      steeringCol.position.set(0, 0.41, 0.185);
      steeringCol.rotation.x = -0.22;
      const handlebar = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.34, 8), chromeMat);
      handlebar.rotation.z = Math.PI / 2;
      handlebar.position.set(0, 0.51, 0.165);
      for (const gx of [-0.155, 0.155]) {
        const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.06, 8), seatLeatherMat);
        grip.rotation.z = Math.PI / 2;
        grip.position.set(gx, 0.51, 0.165);
        scooterGroup.add(grip);
      }
      const lampHousing = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.04, 0.07, 12), scooterCreamMat);
      lampHousing.rotation.x = Math.PI / 2;
      lampHousing.position.set(0, 0.51, 0.205);
      const lampLens = new THREE.Mesh(new THREE.CircleGeometry(0.038, 12), scooterHeadlampMat);
      lampLens.position.set(0, 0.51, 0.242);
      // Mirror on stalk
      const mirrorStalk = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.11, 6), chromeMat);
      mirrorStalk.position.set(-0.115, 0.56, 0.17);
      mirrorStalk.rotation.z = 0.22;
      const mirrorHead = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.012, 12), chromeMat);
      mirrorHead.rotation.x = Math.PI / 2;
      mirrorHead.position.set(-0.132, 0.615, 0.17);
      // Subtle kickstand resting on asphalt
      addRodBetween(
        scooterGroup,
        new THREE.Vector3(-0.08, 0.09, -0.02),
        new THREE.Vector3(-0.15, 0.0, -0.02),
        0.009,
        chromeMat
      );
      scooterGroup.add(steeringCol, handlebar, lampHousing, lampLens, mirrorStalk, mirrorHead);

      // =========================================================
      // SWAYING RED SILK LANTERNS
      // =========================================================
      addLantern(-2.35, 2.12, 2.32, 0.0, 0.95);
      addLantern(-0.95, 2.12, 2.32, 1.1, 1.0);
      addLantern(0.45, 2.12, 2.32, 2.3, 0.95);
      addLantern(2.58, 2.12, 0.45, 3.1, 0.92);
      addLantern(2.58, 2.12, -1.2, 4.2, 0.92);
      addLantern(-2.4, 4.35, -0.38, 0.8, 0.82);
      addLantern(0.35, 4.35, -0.38, 2.6, 0.82);

      // =========================================================
      // LUSH POTTED BOUGAINVILLEA & MONSTERA PLANTS
      // =========================================================
      addBougainvilleaPot(-2.72, 0.12, 2.58, 1.08);
      addBougainvilleaPot(1.68, 2.38, 0.12, 0.96);
      addBougainvilleaPot(-2.45, 2.38, 0.12, 0.92);
      addMonsteraPot(2.15, 0.12, 1.55, 1.05);
      addMonsteraPot(-2.45, 4.55, -1.05, 0.95);
      addMonsteraPot(1.82, 4.55, -1.18, 0.88);

      // =========================================================
      // CHARMING N-SCALE MINIATURE FIGURINES (strictly grounded!)
      // =========================================================
      const miniPeople: MiniPersonHandle[] = [];
      const miniPersonMap = new Map<string, { handle: MiniPersonHandle; idx: number }>();
      const miniPersonGroups: THREE.Object3D[] = [];

      const registerPerson = (id: string, handle: MiniPersonHandle, idx: number) => {
        miniPeople.push(handle);
        miniPersonMap.set(id, { handle, idx });
        miniPersonGroups.push(handle.group);
        root.add(handle.group);
      };

      // 1. Kopitiam Uncle standing behind the ground-floor kopi counter (floor y = 0.155)
      const kopitiamUncle = createMiniPerson({
        id: 'kopitiam-uncle',
        label: 'Kopitiam Uncle',
        pose: 'stand-shop',
        scale: 1.32,
        apronColor: '#f2eadc',
        outfitColor: '#2f5d50',
        pantsColor: '#2f353d',
        hairStyle: 'short',
        prop: 'coffee',
      });
      kopitiamUncle.group.position.set(-1.62, 0.155, -0.3);
      kopitiamUncle.group.rotation.y = 0.12;
      registerPerson('kopitiam-uncle', kopitiamUncle, 0);

      // 2. Umbrella Pedestrian strolling gently along the front five-foot-way sidewalk (y = 0.12)
      const umbrellaPedestrian = createMiniPerson({
        id: 'umbrella-pedestrian',
        label: 'Umbrella Pedestrian',
        pose: 'walk',
        scale: 1.12,
        outfitColor: '#d96b52',
        pantsColor: '#3a4252',
        hairStyle: 'bob',
        prop: 'umbrella',
        umbrellaColor: '#e85f5c',
        umbrellaOpen: rainRef.current,
      });
      umbrellaPedestrian.group.position.set(-0.6, 0.12, 2.52);
      umbrellaPedestrian.group.rotation.y = Math.PI / 2;
      registerPerson('umbrella-pedestrian', umbrellaPedestrian, 1);

      // 3. Outdoor Kopitiam Diner seated on the right stool at front kopitiam table (floor y = 0.155, stool top = 0.335)
      const kopitiamDiner = createMiniPerson({
        id: 'kopitiam-diner',
        label: 'Kopitiam Diner',
        pose: 'sit-chill',
        scale: 1.35,
        outfitColor: '#486d94',
        pantsColor: '#383d4a',
        hairStyle: 'ponytail',
        prop: 'coffee',
      });
      kopitiamDiner.group.position.set(-0.22, 0.155, 1.26);
      kopitiamDiner.group.rotation.y = Math.atan2(-0.62 - -0.22, 1.18 - 1.26);
      registerPerson('kopitiam-diner', kopitiamDiner, 2);

      // 4. Bookstore Reader seated upstairs beside the reading desk (floor y = 2.41, stool top = 2.59)
      const bookstoreReader = createMiniPerson({
        id: 'bookstore-reader',
        label: 'Bookstore Reader',
        pose: 'sit-read',
        scale: 1.32,
        outfitColor: '#8d6448',
        pantsColor: '#363b47',
        glasses: true,
        hat: 'beret',
        hatColor: '#5c3c36',
        hairStyle: 'bob',
      });
      bookstoreReader.group.position.set(-0.82, 2.41, -1.02);
      bookstoreReader.group.rotation.y = 0.52;
      registerPerson('bookstore-reader', bookstoreReader, 3);

      // Gentle back-and-forth strolling state along the front five-foot-way
      let pedX = -0.6;
      let pedDir: 1 | -1 = 1;
      let pedPauseTimer = 0;
      let pedYaw = Math.PI / 2;

      // =========================================================
      // TROPICAL RAIN STREAKS (LineSegments for crisp visual feel)
      // =========================================================
      const RAIN_COUNT = 260;
      const rainPositions = new Float32Array(RAIN_COUNT * 2 * 3);
      const rainSeeds: Array<{ x: number; y: number; z: number; speed: number; len: number }> = [];
      for (let i = 0; i < RAIN_COUNT; i++) {
        const rx = (Math.random() - 0.5) * 9.5;
        const ry = Math.random() * 8.5;
        const rz = (Math.random() - 0.5) * 9.5;
        const speed = 7.5 + Math.random() * 4.5;
        const len = 0.34 + Math.random() * 0.25;
        rainSeeds.push({ x: rx, y: ry, z: rz, speed, len });
        rainPositions[i * 6] = rx;
        rainPositions[i * 6 + 1] = ry;
        rainPositions[i * 6 + 2] = rz;
        rainPositions[i * 6 + 3] = rx;
        rainPositions[i * 6 + 4] = ry - len;
        rainPositions[i * 6 + 5] = rz;
      }
      const rainGeo = new THREE.BufferGeometry();
      rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
      const rainMat = new THREE.LineBasicMaterial({
        color: '#b7d7eb',
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
      });
      const rainLines = new THREE.LineSegments(rainGeo, rainMat);
      rainLines.visible = rainRef.current;
      scene.add(rainLines);

      // Helper to sync light intensities from preset + per-room toggle states
      const syncLights = () => {
        const preset = LIGHTING_PRESETS[lightingRef.current];
        const warmScale = preset.warmPointScale;
        const coolScale = preset.coolPointScale;

        const groundWarmFactor =
          (roomStates.kopitiam ? 0.65 : 0) + (roomStates.apothecary ? 0.35 : 0);
        ptGroundWarm.intensity = 9.5 * warmScale * groundWarmFactor;

        ptFridgeCool.intensity = roomStates.mart ? 6.8 * coolScale : 0.2;

        const upperWarmFactor =
          (roomStates.bookstore ? 0.4 : 0) +
          (roomStates.bakery ? 0.25 : 0) +
          (roomStates.attic ? 0.35 : 0);
        ptUpperWarm.intensity = 8.0 * warmScale * upperWarmFactor;

        const baseEmissive = lightingRef.current === 'day' ? 0.55 : lightingRef.current === 'night' ? 2.5 : 2.1;
        (Object.keys(roomLampMats) as RoomId[]).forEach((rid) => {
          roomLampMats[rid].emissiveIntensity = roomStates[rid] ? baseEmissive : 0.08;
        });
        lanternGlowMat.emissiveIntensity = globalLampsOn
          ? lightingRef.current === 'day' ? 0.35 : lightingRef.current === 'night' ? 1.75 : 1.25
          : 0.12;
        scooterHeadlampMat.emissiveIntensity =
          lightingRef.current === 'day' ? 0.2 : lightingRef.current === 'night' ? 2.4 : 1.8;
      };

      const applyLighting = (mode: LightingMode) => {
        const p = LIGHTING_PRESETS[mode];
        if (scene.background instanceof THREE.Texture) {
          scene.background.dispose();
        }
        scene.background = createGradientBackdropTexture(p.bgTop, p.bgBottom, p.bgMid);
        hemiLight.color.set(p.hemiSky);
        hemiLight.groundColor.set(p.hemiGround);
        hemiLight.intensity = p.hemiIntensity;
        keyLight.color.set(p.keyColor);
        keyLight.intensity = p.keyIntensity;
        keyLight.position.set(...p.keyPos);
        rimLight.color.set(p.rimColor);
        rimLight.intensity = p.rimIntensity;
        skylightMat.emissive.set(p.skylightColor);
        skylightMat.emissiveIntensity = p.skylightEmissive;
        renderer.toneMappingExposure = p.exposure;
        composer.bloomPass.strength = mode === 'day' ? 0.06 : mode === 'night' ? 0.28 : 0.22;
        syncLights();
      };

      const applyRain = (active: boolean) => {
        rainLines.visible = active;
        puddleMat.opacity = active ? 0.62 : 0.22;
        puddleMat.roughness = active ? 0.04 : 0.12;
        umbrellaPedestrian.setUmbrellaOpen(active);
      };

      applyLighting(lightingRef.current);
      applyRain(rainRef.current);

      applyLightingRef.current = applyLighting;
      applyRainRef.current = applyRain;
      applyAutoRotateRef.current = (enabled: boolean) => {
        controls.autoRotate = enabled;
      };
      toggleAllLampsRef.current = () => {
        globalLampsOn = !globalLampsOn;
        (Object.keys(roomStates) as RoomId[]).forEach((rid) => {
          roomStates[rid] = globalLampsOn;
        });
        syncLights();
      };
      resetCameraRef.current = () => {
        camera.position.copy(defaultCamPos);
        controls.target.copy(defaultTarget);
        controls.update();
      };
      captureRef.current = () => composer.captureFrame();

      // Interaction: click mini-person, sign, lantern, cat, kopi, vinyl, or room
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      let downX = 0;
      let downY = 0;
      let isDown = false;

      const onPointerMove = (e: PointerEvent) => {
        const rect = renderer.domElement.getBoundingClientRect();
        pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const pHits = raycaster.intersectObjects(miniPersonGroups, true);
        if (pHits.length > 0) {
          renderer.domElement.style.cursor = 'pointer';
          return;
        }
        const iHits = raycaster.intersectObjects(interactiveMeshes, false);
        renderer.domElement.style.cursor = iHits.length > 0 ? 'pointer' : 'grab';
      };

      const onPointerDown = (e: PointerEvent) => {
        isDown = true;
        downX = e.clientX;
        downY = e.clientY;
      };

      const onPointerUp = (e: PointerEvent) => {
        if (!isDown) return;
        isDown = false;
        if (Math.hypot(e.clientX - downX, e.clientY - downY) >= 5) return;

        const rect = renderer.domElement.getBoundingClientRect();
        pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);

        const hits = raycaster.intersectObjects([...interactiveMeshes, ...miniPersonGroups], true);
        if (hits.length === 0) return;

        const firstHit = hits[0].object;
        if (firstHit.userData?.interactive === 'mini-person') {
          const entry = miniPersonMap.get(String(firstHit.userData.personId));
          if (entry) {
            entry.handle.triggerReact();
            sound.playPersonGreet(entry.idx);
          }
          return;
        }

        const data = firstHit.userData as {
          interactiveType?: InteractiveType;
          room?: RoomId;
        };
        if (data.interactiveType === 'cat') {
          if (!catGroup.visible) return;
          catAnimTimer = 0.85;
          sound.playCatMeow();
        } else if (data.interactiveType === 'kopi') {
          kopiSteamBurst = 1.0;
          sound.playSwitchClick();
        } else if (data.interactiveType === 'vinyl') {
          vinylSpinning = !vinylSpinning;
          sound.playSwitchClick();
        } else if (data.interactiveType === 'lantern') {
          for (const l of lanterns) {
            l.vel += (Math.random() > 0.5 ? 1 : -1) * (3.6 + Math.random() * 1.4);
          }
          sound.playSwitchClick();
        } else if (data.interactiveType === 'room' && data.room) {
          roomStates[data.room] = !roomStates[data.room];
          globalLampsOn = Object.values(roomStates).some(Boolean);
          syncLights();
          sound.playSwitchClick();
        }
      };

      const dom = renderer.domElement;
      dom.addEventListener('pointermove', onPointerMove);
      dom.addEventListener('pointerdown', onPointerDown);
      dom.addEventListener('pointerup', onPointerUp);

      const ro = new ResizeObserver(() => {
        if (!container) return;
        const w = container.clientWidth;
        const h = container.clientHeight;
        if (w > 0 && h > 0) {
          resizeDioramaRenderer(renderer, camera, w, h);
          composer.resize(w, h);
        }
      });
      ro.observe(container);

      // Animation loop
      let rafId = 0;
      let lastTime = performance.now();
      let simTime = 0;
      let isRunning = !pausedRef.current;

      const animate = (now: number) => {
        if (!isRunning) return;
        rafId = requestAnimationFrame(animate);

        const dt = Math.min(0.033, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;
        simTime += dt;

        // Swaying red silk lanterns (gentle wind + spring swing impulse)
        for (const l of lanterns) {
          const targetAngle = Math.sin(simTime * 1.7 + l.phase) * l.baseAmp;
          const force = (targetAngle - l.angle) * 18.0;
          l.vel += (force - l.vel * 2.8) * dt;
          l.angle += l.vel * dt;
          l.pivot.rotation.z = l.angle;
          l.pivot.rotation.x = Math.cos(simTime * 1.2 + l.phase) * 0.032;
        }

        // Gentle steam puffs rising from bamboo steamer baskets & Kopi porcelain cups
        if (kopiSteamBurst > 0) {
          kopiSteamBurst = Math.max(0, kopiSteamBurst - dt * 0.55);
        }
        for (const sp of steamPuffs) {
          if (sp.isKopi) {
            const boost = 1 + kopiSteamBurst * 1.1;
            const t = ((simTime * sp.speed * (1 + kopiSteamBurst * 0.45) + sp.phase) % 1.0 + 1.0) % 1.0;
            sp.mesh.position.set(
              sp.originX + Math.sin(simTime * 1.4 + sp.phase * 6) * 0.025 + t * 0.03,
              sp.originY + t * (0.34 + kopiSteamBurst * 0.14),
              sp.originZ + Math.cos(simTime * 1.1 + sp.phase * 5) * 0.018
            );
            sp.mesh.scale.setScalar((0.55 + t * 0.95) * (1 + kopiSteamBurst * 0.35));
            const m = sp.mesh.material as THREE.MeshBasicMaterial;
            m.opacity = Math.sin(t * Math.PI) * 0.22 * boost;
          } else {
            const t = ((simTime * sp.speed + sp.phase) % 1.0 + 1.0) % 1.0;
            sp.mesh.position.y = sp.originY + t * 0.65;
            sp.mesh.scale.setScalar(0.65 + t * 0.9);
            const m = sp.mesh.material as THREE.MeshBasicMaterial;
            m.opacity = Math.sin(t * Math.PI) * 0.24;
          }
        }

        // Cute orange tabby cat idle tail wag + playful click hop/stretch/ear-perk
        if (catAnimTimer > 0) {
          catAnimTimer = Math.max(0, catAnimTimer - dt);
          const p = 1 - catAnimTimer / 0.85;
          const hop = Math.sin(Math.min(1, p * 1.4) * Math.PI) * 0.16;
          catGroup.position.y = catBaseY + Math.max(0, hop);
          const stretch = 1 + Math.sin(p * Math.PI) * 0.2;
          catBodyGroup.scale.set(1 / Math.sqrt(stretch), stretch, 1 / Math.sqrt(stretch));
          catHeadPivot.rotation.x = -Math.sin(p * Math.PI) * 0.28;
          catHeadPivot.rotation.z = Math.sin(p * Math.PI * 2) * 0.16;
          catEars[0].rotation.z = Math.sin(p * Math.PI) * 0.22;
          catEars[1].rotation.z = -Math.sin(p * Math.PI) * 0.22;
          catTailPivot.rotation.z = Math.sin(simTime * 15) * 0.45;
        } else {
          catGroup.position.y = catBaseY;
          catBodyGroup.scale.set(1, 1 + Math.sin(simTime * 1.8) * 0.025, 1);
          catHeadPivot.rotation.x = Math.sin(simTime * 0.9) * 0.04;
          catHeadPivot.rotation.z = Math.sin(simTime * 0.65) * 0.05;
          catEars[0].rotation.z = 0;
          catEars[1].rotation.z = 0;
          catTailPivot.rotation.z = Math.sin(simTime * 2.8) * 0.28;
        }

        // Spinning attic vinyl turntable platter, tonearm & warm LED
        if (vinylSpinning) {
          platterGroup.rotation.y -= dt * 2.4;
          tonearmPivot.rotation.y += (-0.72 - tonearmPivot.rotation.y) * Math.min(1, dt * 6);
          turntableLedMat.emissiveIntensity = 1.9 + Math.sin(simTime * 3.2) * 0.28;
        } else {
          tonearmPivot.rotation.y += (-0.15 - tonearmPivot.rotation.y) * Math.min(1, dt * 6);
          turntableLedMat.emissiveIntensity = 0.22;
        }

        // Miniature figurines breathing/reading/walking along the five-foot-way
        const targetYaw = pedDir === 1 ? Math.PI / 2 : -Math.PI / 2;
        if (pedPauseTimer > 0) {
          pedPauseTimer = Math.max(0, pedPauseTimer - dt);
        } else {
          pedX += pedDir * 0.42 * dt;
          if (pedX >= 1.95) {
            pedX = 1.95;
            pedDir = -1;
            pedPauseTimer = 0.25;
          } else if (pedX <= -2.05) {
            pedX = -2.05;
            pedDir = 1;
            pedPauseTimer = 0.25;
          }
        }
        // Shortest-arc smooth yaw turn at sidewalk corners
        let yawDiff = targetYaw - pedYaw;
        while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
        while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
        pedYaw += yawDiff * Math.min(1, dt * 5.2);
        umbrellaPedestrian.group.position.x = pedX;
        umbrellaPedestrian.group.position.z = 2.52;
        umbrellaPedestrian.group.rotation.y = pedYaw;

        for (const p of miniPeople) {
          p.update(dt, simTime);
        }

        // Falling tropical rain streaks
        if (rainLines.visible) {
          const posAttr = rainGeo.getAttribute('position') as THREE.BufferAttribute;
          const arr = posAttr.array as Float32Array;
          for (let i = 0; i < RAIN_COUNT; i++) {
            const s = rainSeeds[i];
            s.y -= s.speed * dt;
            if (s.y < -0.1) {
              s.y = 8.4 + Math.random() * 1.2;
              s.x = (Math.random() - 0.5) * 9.5;
              s.z = (Math.random() - 0.5) * 9.5;
            }
            arr[i * 6] = s.x;
            arr[i * 6 + 1] = s.y;
            arr[i * 6 + 2] = s.z;
            arr[i * 6 + 3] = s.x - 0.04;
            arr[i * 6 + 4] = s.y - s.len;
            arr[i * 6 + 5] = s.z;
          }
          posAttr.needsUpdate = true;
        }

        controls.update();
        composer.render();
      };

      const setLoopPaused = (nextPaused: boolean) => {
        if (nextPaused) {
          isRunning = false;
          if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = 0;
          }
          composer.render();
        } else if (!isRunning) {
          isRunning = true;
          lastTime = performance.now();
          rafId = requestAnimationFrame(animate);
        }
      };
      setLoopPausedRef.current = setLoopPaused;

      const onControlsChange = () => {
        if (!isRunning) {
          composer.render();
        }
      };
      controls.addEventListener('change', onControlsChange);

      const unsubscribeCat = subscribeCatHost((host) => {
        catGroup.visible = host === CAT_HOME_SCENE;
        if (!isRunning) {
          composer.render();
        }
      });

      composer.render();
      if (isRunning) {
        rafId = requestAnimationFrame(animate);
      }

      return () => {
        isRunning = false;
        unsubscribeCat();
        if (rafId) cancelAnimationFrame(rafId);
        ro.disconnect();
        controls.removeEventListener('change', onControlsChange);
        dom.removeEventListener('pointermove', onPointerMove);
        dom.removeEventListener('pointerdown', onPointerDown);
        dom.removeEventListener('pointerup', onPointerUp);
        controls.dispose();
        sound.dispose();
        soundRef.current = null;
        applyLightingRef.current = null;
        applyRainRef.current = null;
        applyAutoRotateRef.current = null;
        toggleAllLampsRef.current = null;
        resetCameraRef.current = null;
        setLoopPausedRef.current = null;
        captureRef.current = null;
        sidewalkPBR.dispose();
        plasterPBR.dispose();
        composer.dispose();
        disposeThreeScene(scene, renderer);
      };
    }, []);

    return (
      <div
        ref={containerRef}
        className="relative h-full w-full overflow-hidden select-none"
      >
        <canvas ref={canvasRef} className="block h-full w-full cursor-grab active:cursor-grabbing" />
      </div>
    );
  }
);

VoxelStreetScene.displayName = 'VoxelStreetScene';

export default VoxelStreetScene;
