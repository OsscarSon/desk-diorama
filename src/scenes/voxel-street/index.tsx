import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { SceneHandle, SceneProps } from '../../types/scene';
import {
  captureRendererFrame,
  createDioramaRenderer,
  createGradientBackdropTexture,
  createGrainTexture,
  createSignTexture,
  createWoodTexture,
  disposeThreeScene,
  resizeDioramaRenderer,
} from '../../utils/threeHelpers';
import { DioramaSound } from '../../utils/sound';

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
  phase: number;
  speed: number;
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

const VoxelStreetScene = forwardRef<SceneHandle, SceneProps>(
  ({ values, paused, muted, onCanvasThemeChange }, ref) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    const lightingRef = useRef<LightingMode>((values.lighting as LightingMode) || 'dusk');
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
      const nextLight = (values.lighting as LightingMode) || 'dusk';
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
    }, [values.lighting, values.rain, values.autoRotate]);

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

      // Shared textures
      const plasterTex = createGrainTexture(128, '#ffffff', 11);
      const woodTex = createWoodTexture(256, '#875835', '#52321b');
      const darkWoodTex = createWoodTexture(256, '#4f3222', '#2f1c12');
      const kopitiamTileTex = createTileFloorTexture('#ebe2d1', '#6da392', '#d9a452');
      const streetTileTex = createTileFloorTexture('#8d867e', '#807971', '#5f5a55');
      const apothecaryTex = createApothecaryCabinetTexture();
      const artTex = createArtCanvasTexture();

      // Materials
      const plinthMat = new THREE.MeshStandardMaterial({ color: '#211f1d', roughness: 0.72, metalness: 0.12 });
      const brassMat = new THREE.MeshStandardMaterial({ color: '#c49d56', roughness: 0.35, metalness: 0.78 });
      const asphaltMat = new THREE.MeshStandardMaterial({ color: '#333436', roughness: 0.85, metalness: 0.05 });
      const sidewalkMat = new THREE.MeshStandardMaterial({ map: streetTileTex, roughness: 0.82 });
      const creamWallMat = new THREE.MeshStandardMaterial({ color: '#e9dcc6', map: plasterTex, roughness: 0.88 });
      const jadeWallMat = new THREE.MeshStandardMaterial({ color: '#619987', map: plasterTex, roughness: 0.82 });
      const sageTrimMat = new THREE.MeshStandardMaterial({ color: '#4c7c6d', roughness: 0.78 });
      const warmShellMat = new THREE.MeshStandardMaterial({ color: '#784839', map: plasterTex, roughness: 0.9 });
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
        kopitiam: new THREE.MeshStandardMaterial({ color: '#ffe5ad', emissive: '#ffaa4a', emissiveIntensity: 2.2 }),
        apothecary: new THREE.MeshStandardMaterial({ color: '#ffe0a3', emissive: '#ff9d3b', emissiveIntensity: 2.1 }),
        mart: new THREE.MeshStandardMaterial({ color: '#dcf8ff', emissive: '#80e5ff', emissiveIntensity: 2.25 }),
        bookstore: new THREE.MeshStandardMaterial({ color: '#ffe3a8', emissive: '#ffb052', emissiveIntensity: 2.0 }),
        bakery: new THREE.MeshStandardMaterial({ color: '#ffebd1', emissive: '#ffa64a', emissiveIntensity: 2.05 }),
        attic: new THREE.MeshStandardMaterial({ color: '#ffdf9e', emissive: '#ffae45', emissiveIntensity: 2.3 }),
      };

      const lanternGlowMat = new THREE.MeshStandardMaterial({
        color: '#d92f29',
        emissive: new THREE.Color('#ff4e26'),
        emissiveIntensity: 1.15,
        roughness: 0.55,
      });

      const root = new THREE.Group();
      scene.add(root);

      const interactiveMeshes: THREE.Object3D[] = [];
      const lanterns: LanternState[] = [];
      const steamPuffs: SteamPuff[] = [];

      const tagInteractive = (obj: THREE.Object3D, type: 'room' | 'lantern', room?: RoomId) => {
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

      // Round marble kopitiam tables & wooden stools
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
        // Tiny coffee cup & kaya toast plate
        const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.025, 0.05, 8), ceramicMat);
        cup.position.set(-0.1, 0.58, 0.04);
        const toast = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.03, 0.09), new THREE.MeshStandardMaterial({ color: '#d9a45f', roughness: 0.75 }));
        toast.position.set(0.09, 0.57, -0.05);
        tg.add(cup, toast);

        // Two wooden stools
        for (const ox of [-0.4, 0.4]) {
          const stool = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.1, 0.3, 8), woodMat);
          stool.position.set(ox, 0.15, 0.08);
          stool.castShadow = true;
          tg.add(stool);
        }
        root.add(tg);
      };
      addKopitiamTable(-1.95, 1.05);
      addKopitiamTable(-0.62, 1.18);

      // Espresso / Kaya counter
      addBox(root, 1.75, 0.68, 0.52, -1.65, 0.5, -0.15, woodMat);
      addBox(root, 1.82, 0.06, 0.58, -1.65, 0.86, -0.15, marbleMat);
      // Brass coffee kettle
      const kettle = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 0.24, 10), brassMat);
      kettle.position.set(-2.1, 1.0, -0.15);
      root.add(kettle);
      // Glowing glass pastry case
      addBox(root, 0.58, 0.3, 0.32, -1.2, 1.04, -0.15, glassBottleMat, false);
      addBox(root, 0.44, 0.08, 0.2, -1.2, 0.96, -0.15, bambooMat, false);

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
      tagInteractive(shelfBack, 'room', 'bookstore');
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
      addBox(ladder, 0.05, 1.58, 0.05, -0.16, 0, 0, woodMat);
      addBox(ladder, 0.05, 1.58, 0.05, 0.16, 0, 0, woodMat);
      for (let r = 0; r < 5; r++) {
        addBox(ladder, 0.32, 0.04, 0.04, 0, -0.58 + r * 0.29, 0, woodMat);
      }
      root.add(ladder);

      // Reading desk with warm lamp
      addBox(root, 1.05, 0.48, 0.52, -1.6, 2.65, -1.25, woodMat);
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
          steamPuffs.push({ mesh: puff, originY: 3.42, phase: p * 1.9 + sx, speed: 0.55 + p * 0.08 });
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

      // Vinyl record rack & turntable
      addBox(root, 0.95, 0.56, 0.42, -0.35, 4.83, -2.56, darkWoodMat);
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
      // Mini turntable on top of vinyl rack
      addBox(root, 0.34, 0.06, 0.28, -0.35, 5.14, -2.56, ironMat);
      const platter = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.02, 16), new THREE.MeshStandardMaterial({ color: '#18181a', roughness: 0.28 }));
      platter.position.set(-0.37, 5.18, -2.56);
      root.add(platter);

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
      addBox(root, 1.5, 0.02, 1.15, -1.15, 4.565, -1.42, new THREE.MeshStandardMaterial({ color: '#9c4c43', roughness: 0.95 }), false);

      // =========================================================
      // RETRO CHINESE SHOP SIGNS (createSignTexture)
      // =========================================================
      addSign('南洋茶室', '#2c5c50', '#f5e1a4', '#d4a94d', 1.68, 0.54, -0.95, 2.52, 2.34, 0, 'kopitiam');
      addSign('百草堂', '#4f1f1a', '#f2cf7e', '#c99b44', 1.38, 0.46, -1.45, 2.5, 0.55, 0, 'apothecary');
      addSign('旧书店', '#33454f', '#f0dec0', '#96b3b0', 1.32, 0.42, -1.25, 4.6, -0.36, 0, 'bookstore');
      // Iconic projecting double-sided vertical/horizontal corner blade sign
      addSign('炭烤面包', '#9c3b29', '#fcebc7', '#e8b954', 1.16, 0.44, 1.48, 2.56, 2.15, Math.PI / 2, 'bakery', true);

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

        const baseEmissive = lightingRef.current === 'day' ? 0.75 : lightingRef.current === 'night' ? 2.6 : 2.15;
        (Object.keys(roomLampMats) as RoomId[]).forEach((rid) => {
          roomLampMats[rid].emissiveIntensity = roomStates[rid] ? baseEmissive : 0.08;
        });
        lanternGlowMat.emissiveIntensity = globalLampsOn
          ? lightingRef.current === 'day' ? 0.55 : lightingRef.current === 'night' ? 1.55 : 1.15
          : 0.12;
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
        syncLights();
      };

      const applyRain = (active: boolean) => {
        rainLines.visible = active;
        puddleMat.opacity = active ? 0.62 : 0.22;
        puddleMat.roughness = active ? 0.04 : 0.12;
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
      captureRef.current = () => captureRendererFrame(renderer, scene, camera);

      // Interaction: click sign, lantern, or room
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      let downX = 0;
      let downY = 0;
      let isDown = false;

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

        const hits = raycaster.intersectObjects(interactiveMeshes, false);
        if (hits.length === 0) return;

        const data = hits[0].object.userData as {
          interactiveType?: 'room' | 'lantern';
          room?: RoomId;
        };
        if (data.interactiveType === 'lantern') {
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
      dom.addEventListener('pointerdown', onPointerDown);
      dom.addEventListener('pointerup', onPointerUp);

      const ro = new ResizeObserver(() => {
        if (!container) return;
        const w = container.clientWidth;
        const h = container.clientHeight;
        if (w > 0 && h > 0) {
          resizeDioramaRenderer(renderer, camera, w, h);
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

        // Gentle steam puffs rising from bamboo steamer baskets
        for (const sp of steamPuffs) {
          const t = ((simTime * sp.speed + sp.phase) % 1.0 + 1.0) % 1.0;
          sp.mesh.position.y = sp.originY + t * 0.65;
          sp.mesh.scale.setScalar(0.65 + t * 0.9);
          const m = sp.mesh.material as THREE.MeshBasicMaterial;
          m.opacity = Math.sin(t * Math.PI) * 0.24;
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
        renderer.render(scene, camera);
      };

      const setLoopPaused = (nextPaused: boolean) => {
        if (nextPaused) {
          isRunning = false;
          if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = 0;
          }
          renderer.render(scene, camera);
        } else if (!isRunning) {
          isRunning = true;
          lastTime = performance.now();
          rafId = requestAnimationFrame(animate);
        }
      };
      setLoopPausedRef.current = setLoopPaused;

      const onControlsChange = () => {
        if (!isRunning) {
          renderer.render(scene, camera);
        }
      };
      controls.addEventListener('change', onControlsChange);

      renderer.render(scene, camera);
      if (isRunning) {
        rafId = requestAnimationFrame(animate);
      }

      return () => {
        isRunning = false;
        if (rafId) cancelAnimationFrame(rafId);
        ro.disconnect();
        controls.removeEventListener('change', onControlsChange);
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
