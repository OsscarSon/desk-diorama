import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { SceneHandle, SceneProps } from '../../types/scene';
import {
  createDioramaRenderer,
  createGradientBackdropTexture,
  createGrainTexture,
  createWoodTexture,
  disposeThreeScene,
  getRealTimeLightingSlot,
  resizeDioramaRenderer,
} from '../../utils/threeHelpers';
import { createDioramaComposer } from '../../utils/postFX';
import { createPBRMaterialMaps } from '../../utils/pbrTextures';
import { createMiniPerson } from '../../utils/miniPeople';
import { DioramaSound } from '../../utils/sound';
import {
  createMiniOrangeCat,
  getCatHostScene,
  sendCatHome,
  subscribeCatHost,
} from '../../utils/wanderingCat';

interface RoomSettings {
  explode: number;
  lampOn: boolean;
  fanOn: boolean;
  windowRain: boolean;
}

function createRugTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 192;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#b45a3e';
  ctx.fillRect(0, 0, 256, 192);

  // Woven horizontal fiber stripes
  ctx.fillStyle = 'rgba(0,0,0,0.06)';
  for (let y = 0; y < 192; y += 4) {
    ctx.fillRect(0, y, 256, 1);
  }

  // Cream inner border
  ctx.strokeStyle = '#eadcc7';
  ctx.lineWidth = 8;
  ctx.strokeRect(14, 14, 228, 164);
  ctx.strokeStyle = '#7e3a28';
  ctx.lineWidth = 3;
  ctx.strokeRect(24, 24, 208, 144);

  // Subtle geometric diamond motifs
  ctx.strokeStyle = '#efe1cb';
  ctx.lineWidth = 3.5;
  for (let i = 0; i < 3; i++) {
    const cx = 68 + i * 60;
    const cy = 96;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 34);
    ctx.lineTo(cx + 24, cy);
    ctx.lineTo(cx, cy + 34);
    ctx.lineTo(cx - 24, cy);
    ctx.closePath();
    ctx.stroke();

    ctx.fillStyle = '#d99e60';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 12);
    ctx.lineTo(cx + 9, cy);
    ctx.lineTo(cx, cy + 12);
    ctx.lineTo(cx - 9, cy);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createArtworkTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 192;
  canvas.height = 240;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#f2eadc';
  ctx.fillRect(0, 0, 192, 240);

  // Soft mid-century landscape print
  ctx.fillStyle = '#e5b887';
  ctx.beginPath();
  ctx.arc(118, 78, 34, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#c88d68';
  ctx.beginPath();
  ctx.moveTo(16, 178);
  ctx.quadraticCurveTo(68, 112, 132, 168);
  ctx.lineTo(176, 145);
  ctx.lineTo(176, 214);
  ctx.lineTo(16, 214);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#536b58';
  ctx.beginPath();
  ctx.moveTo(16, 194);
  ctx.quadraticCurveTo(88, 140, 176, 186);
  ctx.lineTo(176, 224);
  ctx.lineTo(16, 224);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#3c4d42';
  ctx.fillRect(16, 208, 160, 16);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createSketchbookTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#f4eee2';
  ctx.fillRect(0, 0, 128, 96);
  // Center spine crease
  ctx.fillStyle = '#d3c9b7';
  ctx.fillRect(62, 0, 4, 96);
  // Tiny charcoal ink lines
  ctx.strokeStyle = '#625d55';
  ctx.lineWidth = 1.6;
  for (let i = 0; i < 6; i++) {
    ctx.beginPath();
    ctx.moveTo(12, 18 + i * 10);
    ctx.lineTo(52 - (i % 2) * 8, 18 + i * 10);
    ctx.stroke();
  }
  // Tiny botanical doodle on right page
  ctx.strokeStyle = '#4f6d4f';
  ctx.beginPath();
  ctx.moveTo(94, 74);
  ctx.quadraticCurveTo(92, 45, 98, 22);
  ctx.stroke();
  ctx.fillStyle = '#6e8c68';
  ctx.beginPath();
  ctx.ellipse(84, 48, 9, 4, -0.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(106, 40, 9, 4, 0.5, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createRainGlassTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 256);

  let s = 31337;
  const rand = () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };

  for (let i = 0; i < 42; i++) {
    const x = rand() * 128;
    const y = rand() * 256;
    const len = 18 + rand() * 34;
    const grad = ctx.createLinearGradient(x, y, x - 3, y + len);
    grad.addColorStop(0, 'rgba(205, 228, 250, 0)');
    grad.addColorStop(0.7, 'rgba(205, 228, 250, 0.45)');
    grad.addColorStop(1, 'rgba(235, 246, 255, 0.72)');
    ctx.strokeStyle = grad;
    ctx.lineWidth = 1.2 + rand() * 1.1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - 3, y + len);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function parseSettings(values: SceneProps['values']): RoomSettings {
  return {
    explode: typeof values.explode === 'number' ? Math.max(0, Math.min(1, values.explode)) : 0,
    lampOn: typeof values.lampOn === 'boolean' ? values.lampOn : true,
    fanOn: typeof values.fanOn === 'boolean' ? values.fanOn : true,
    windowRain: typeof values.windowRain === 'boolean' ? values.windowRain : false,
  };
}

const CutawayRoomScene = forwardRef<SceneHandle, SceneProps>(
  ({ values, paused, muted, globalRealTime, onCanvasThemeChange }, ref) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    const parsed = parseSettings(values);
    const prevPropRef = useRef<RoomSettings>(parsed);
    const stateRef = useRef<RoomSettings>({ ...parsed });
    const globalRealTimeRef = useRef<boolean>(Boolean(globalRealTime));
    const pausedRef = useRef<boolean>(paused);
    const mutedRef = useRef<boolean>(muted);
    const soundRef = useRef<DioramaSound | null>(null);
    const [catToast, setCatToast] = useState<string | null>(null);
    const toastTimerRef = useRef<number | null>(null);
    const mountedRef = useRef<boolean>(true);

    const showCatToast = (msg: string) => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (mountedRef.current) setCatToast(msg);
      toastTimerRef.current = window.setTimeout(() => {
        toastTimerRef.current = null;
        if (mountedRef.current) setCatToast(null);
      }, 3200);
    };

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
        if (toastTimerRef.current !== null) {
          window.clearTimeout(toastTimerRef.current);
          toastTimerRef.current = null;
        }
      };
    }, []);

    const sceneApiRef = useRef<{
      reset: () => void;
      setPaused: (p: boolean) => void;
      setMuted: (m: boolean) => void;
      captureFrame: () => string | null;
      syncRainAudio: () => void;
    } | null>(null);

    useEffect(() => {
      onCanvasThemeChange?.('dark');
    }, [onCanvasThemeChange]);

    // Sync incoming prop values cleanly while preserving direct 3D click toggles until a prop actually changes.
    useEffect(() => {
      const next = parseSettings(values);
      const prev = prevPropRef.current;
      stateRef.current.explode = next.explode;
      if (next.lampOn !== prev.lampOn) stateRef.current.lampOn = next.lampOn;
      if (next.fanOn !== prev.fanOn) stateRef.current.fanOn = next.fanOn;
      if (next.windowRain !== prev.windowRain) {
        stateRef.current.windowRain = next.windowRain;
      }
      prevPropRef.current = next;
      sceneApiRef.current?.syncRainAudio();
    }, [values]);

    useEffect(() => {
      const enabled = Boolean(globalRealTime);
      globalRealTimeRef.current = enabled;
      if (enabled) {
        const slot = getRealTimeLightingSlot();
        if (slot === 'dusk' || slot === 'night') {
          stateRef.current.lampOn = true;
        }
      }
    }, [globalRealTime]);

    useEffect(() => {
      pausedRef.current = paused;
      sceneApiRef.current?.setPaused(paused);
    }, [paused]);

    useEffect(() => {
      mutedRef.current = muted;
      soundRef.current?.setMuted(muted);
      sceneApiRef.current?.syncRainAudio();
    }, [muted]);

    useImperativeHandle(ref, () => ({
      reset: () => sceneApiRef.current?.reset(),
      setPaused: (p: boolean) => sceneApiRef.current?.setPaused(p),
      setMuted: (m: boolean) => sceneApiRef.current?.setMuted(m),
      captureFrame: () => sceneApiRef.current?.captureFrame() ?? null,
    }));

    useEffect(() => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;

      const sound = new DioramaSound();
      sound.setMuted(mutedRef.current);
      soundRef.current = sound;

      const renderer = createDioramaRenderer(canvas, { alpha: false, shadows: true, exposure: 1.05 });
      const scene = new THREE.Scene();
      scene.background = createGradientBackdropTexture('#23242b', '#101116', '#17181f');

      const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 80);
      const defaultCamPos = new THREE.Vector3(7.4, 6.2, 7.8);
      const defaultTarget = new THREE.Vector3(0, 1.35, 0);
      camera.position.copy(defaultCamPos);

      const controls = new OrbitControls(camera, canvas);
      controls.target.copy(defaultTarget);
      controls.enableDamping = true;
      controls.dampingFactor = 0.065;
      controls.minDistance = 4.6;
      controls.maxDistance = 18.0;
      controls.maxPolarAngle = Math.PI * 0.56;
      controls.minPolarAngle = 0.18;
      controls.enablePan = false;
      controls.update();

      // Lighting rig
      const hemiLight = new THREE.HemisphereLight('#fff3e0', '#2b2d38', 0.65);
      scene.add(hemiLight);

      const keyLight = new THREE.DirectionalLight('#ffeed2', 1.95);
      keyLight.position.set(7.0, 10.5, 6.2);
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 1;
      keyLight.shadow.camera.far = 28;
      keyLight.shadow.camera.left = -5.5;
      keyLight.shadow.camera.right = 5.5;
      keyLight.shadow.camera.top = 7.5;
      keyLight.shadow.camera.bottom = -4.0;
      keyLight.shadow.bias = -0.0006;
      keyLight.shadow.normalBias = 0.03;
      scene.add(keyLight);

      const rimLight = new THREE.DirectionalLight('#8ca6cf', 0.78);
      rimLight.position.set(-7.5, 5.2, -5.8);
      scene.add(rimLight);

      // Soft shared procedural textures & PBR maps
      const walnutPBR = createPBRMaterialMaps('walnut', { repeatX: 2, repeatY: 2 });
      const oakTex = createWoodTexture(256, '#b78958', '#8d6238');
      oakTex.repeat.set(2, 2);
      const darkOakTex = createWoodTexture(256, '#7a5434', '#50341e');
      const plasterTex = createGrainTexture(128, '#ebe2d4', 10);
      plasterTex.repeat.set(2, 2);

      // Shared materials
      const walnutMat = new THREE.MeshStandardMaterial({
        map: walnutPBR.map,
        normalMap: walnutPBR.normalMap,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughnessMap: walnutPBR.roughnessMap,
        roughness: 1.0,
        metalness: 0.05,
      });
      const oakMat = new THREE.MeshStandardMaterial({ map: oakTex, roughness: 0.62, metalness: 0.03 });
      const darkOakMat = new THREE.MeshStandardMaterial({ map: darkOakTex, roughness: 0.6, metalness: 0.04 });
      const plasterMat = new THREE.MeshStandardMaterial({ map: plasterTex, roughness: 0.9, metalness: 0.01 });
      const brassMat = new THREE.MeshStandardMaterial({ color: '#d4ab5a', roughness: 0.28, metalness: 0.88 });
      const bronzeMat = new THREE.MeshStandardMaterial({ color: '#3b342d', roughness: 0.48, metalness: 0.62 });
      const creamStoneMat = new THREE.MeshStandardMaterial({ color: '#ede7dc', roughness: 0.48, metalness: 0.04 });

      // Room dimensions
      const roomSize = 4.8;
      const half = roomSize / 2;
      const wallThick = 0.24;
      const wallH = 3.1;

      // ============================================================
      // Clean Layered Strata Groups for Smooth Exploded View
      // Note: Individual furniture & decor sub-groups are structured
      // so a future optional GLTFLoader `.glb` asset can replace any
      // placeholder procedural group cleanly without altering layout.
      // ============================================================
      const layerFloor = new THREE.Group();
      const layerWalls = new THREE.Group();
      const layerFurniture = new THREE.Group();
      const layerDecor = new THREE.Group();
      const layerRoof = new THREE.Group();
      scene.add(layerFloor, layerWalls, layerFurniture, layerDecor, layerRoof);

      // Clickable raycast groups
      const lampHitTargets: THREE.Object3D[] = [];
      const fanHitTargets: THREE.Object3D[] = [];
      const windowHitTargets: THREE.Object3D[] = [];

      // -------------------------
      // LAYER 1: FLOOR & PLINTH
      // -------------------------
      const plinth = new THREE.Mesh(new THREE.BoxGeometry(roomSize + 0.34, 0.36, roomSize + 0.34), walnutMat);
      plinth.position.y = -0.22;
      plinth.castShadow = true;
      plinth.receiveShadow = true;
      layerFloor.add(plinth);

      // Chamfered lower foot rim
      const plinthBase = new THREE.Mesh(new THREE.BoxGeometry(roomSize + 0.16, 0.14, roomSize + 0.16), darkOakMat);
      plinthBase.position.y = -0.46;
      plinthBase.castShadow = true;
      plinthBase.receiveShadow = true;
      layerFloor.add(plinthBase);

      // Subtle brass inlay accent band
      const brassTrim = new THREE.Mesh(new THREE.BoxGeometry(roomSize + 0.36, 0.035, roomSize + 0.36), brassMat);
      brassTrim.position.y = -0.06;
      layerFloor.add(brassTrim);

      // Warm oak floorboard deck
      const floorBase = new THREE.Mesh(new THREE.BoxGeometry(roomSize, 0.08, roomSize), oakMat);
      floorBase.position.y = -0.02;
      floorBase.receiveShadow = true;
      layerFloor.add(floorBase);

      // Crisp plank seam strips across oak floor
      const seamMat = new THREE.MeshStandardMaterial({ color: '#6b492c', roughness: 0.85 });
      for (let i = 1; i < 10; i++) {
        const zPos = -half + (i / 10) * roomSize;
        const seam = new THREE.Mesh(new THREE.BoxGeometry(roomSize, 0.008, 0.015), seamMat);
        seam.position.set(0, 0.021, zPos);
        layerFloor.add(seam);
      }

      // Woven terracotta rug
      const rugTex = createRugTexture();
      const rugMesh = new THREE.Mesh(
        new THREE.BoxGeometry(2.65, 0.024, 1.95),
        new THREE.MeshStandardMaterial({ map: rugTex, roughness: 0.94, metalness: 0.0 })
      );
      rugMesh.position.set(0.28, 0.032, 0.42);
      rugMesh.receiveShadow = true;
      layerFloor.add(rugMesh);

      // Tiny cream fringe tassels on left/right rug edges
      const fringeMat = new THREE.MeshStandardMaterial({ color: '#eadcc7', roughness: 0.96 });
      for (let i = 0; i < 12; i++) {
        const tz = 0.42 - 0.88 + (i / 11) * 1.76;
        const fL = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.012, 0.032), fringeMat);
        fL.position.set(0.28 - 1.37, 0.028, tz);
        layerFloor.add(fL);
        const fR = fL.clone();
        fR.position.x = 0.28 + 1.37;
        layerFloor.add(fR);
      }

      // -------------------------
      // LAYER 2: CUTAWAY WALLS
      // -------------------------
      // Left wall (-X side)
      const leftWall = new THREE.Mesh(new THREE.BoxGeometry(wallThick, wallH, roomSize), plasterMat);
      leftWall.position.set(-half + wallThick / 2, wallH / 2, 0);
      leftWall.castShadow = true;
      leftWall.receiveShadow = true;
      layerWalls.add(leftWall);

      // Wainscoting on left wall
      const wainscotL = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.95, roomSize - wallThick), darkOakMat);
      wainscotL.position.set(-half + wallThick + 0.025, 0.475, wallThick / 2);
      wainscotL.receiveShadow = true;
      layerWalls.add(wainscotL);

      const railL = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.08, roomSize - wallThick), darkOakMat);
      railL.position.set(-half + wallThick + 0.045, 0.96, wallThick / 2);
      layerWalls.add(railL);

      // Baseboard left
      const baseL = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.14, roomSize - wallThick), walnutMat);
      baseL.position.set(-half + wallThick + 0.035, 0.07, wallThick / 2);
      layerWalls.add(baseL);

      // Back wall (-Z side) with arched window cutout via Shape + Hole + ExtrudeGeometry
      const backWallShape = new THREE.Shape();
      backWallShape.moveTo(-half, 0);
      backWallShape.lineTo(half, 0);
      backWallShape.lineTo(half, wallH);
      backWallShape.lineTo(-half, wallH);
      backWallShape.closePath();

      const winCx = -0.35;
      const winBottom = 1.02;
      const winW = 1.38;
      const winRectTop = 1.98;
      const winHole = new THREE.Path();
      winHole.moveTo(winCx - winW / 2, winBottom);
      winHole.lineTo(winCx + winW / 2, winBottom);
      winHole.lineTo(winCx + winW / 2, winRectTop);
      winHole.absarc(winCx, winRectTop, winW / 2, 0, Math.PI, false);
      winHole.closePath();
      backWallShape.holes.push(winHole);

      const backWallGeom = new THREE.ExtrudeGeometry(backWallShape, {
        depth: wallThick,
        bevelEnabled: false,
        curveSegments: 24,
      });
      const backWall = new THREE.Mesh(backWallGeom, plasterMat);
      backWall.position.set(0, 0, -half);
      backWall.castShadow = true;
      backWall.receiveShadow = true;
      layerWalls.add(backWall);

      // Wainscoting on back wall
      const wainscotB = new THREE.Mesh(new THREE.BoxGeometry(roomSize - wallThick, 0.95, 0.05), darkOakMat);
      wainscotB.position.set(wallThick / 2, 0.475, -half + wallThick + 0.025);
      wainscotB.receiveShadow = true;
      layerWalls.add(wainscotB);

      const railB = new THREE.Mesh(new THREE.BoxGeometry(roomSize - wallThick, 0.08, 0.09), darkOakMat);
      railB.position.set(wallThick / 2, 0.96, -half + wallThick + 0.045);
      layerWalls.add(railB);

      const baseB = new THREE.Mesh(new THREE.BoxGeometry(roomSize - wallThick, 0.14, 0.075), walnutMat);
      baseB.position.set(wallThick / 2, 0.07, -half + wallThick + 0.035);
      layerWalls.add(baseB);

      // Arched window dark sill, muntins, glass, sky backdrop, and rain overlay
      const winGroup = new THREE.Group();
      layerWalls.add(winGroup);

      const winSill = new THREE.Mesh(new THREE.BoxGeometry(winW + 0.24, 0.08, 0.36), walnutMat);
      winSill.position.set(winCx, winBottom, -half + wallThick * 0.56);
      winSill.castShadow = true;
      winSill.receiveShadow = true;
      winGroup.add(winSill);

      // Outer bronze arch frame
      const archRing = new THREE.Mesh(
        new THREE.TorusGeometry(winW / 2 - 0.01, 0.036, 8, 28, Math.PI),
        bronzeMat
      );
      archRing.position.set(winCx, winRectTop, -half + wallThick * 0.55);
      winGroup.add(archRing);

      // Window muntins
      const muntinV = new THREE.Mesh(new THREE.BoxGeometry(0.04, 1.62, 0.05), bronzeMat);
      muntinV.position.set(winCx, winBottom + 0.81, -half + wallThick * 0.55);
      winGroup.add(muntinV);

      const muntinH1 = new THREE.Mesh(new THREE.BoxGeometry(winW, 0.04, 0.05), bronzeMat);
      muntinH1.position.set(winCx, winBottom + 0.58, -half + wallThick * 0.55);
      winGroup.add(muntinH1);

      const muntinH2 = new THREE.Mesh(new THREE.BoxGeometry(winW, 0.04, 0.05), bronzeMat);
      muntinH2.position.set(winCx, winRectTop, -half + wallThick * 0.55);
      winGroup.add(muntinH2);

      // Exterior sky panel behind window (changes tint when rain is on!)
      const skyCardShape = new THREE.Shape();
      skyCardShape.moveTo(-winW / 2, 0);
      skyCardShape.lineTo(winW / 2, 0);
      skyCardShape.lineTo(winW / 2, winRectTop - winBottom);
      skyCardShape.absarc(0, winRectTop - winBottom, winW / 2, 0, Math.PI, false);
      skyCardShape.closePath();

      const windowSkyMat = new THREE.MeshBasicMaterial({ color: '#d7e2ec' });
      const windowSkyMesh = new THREE.Mesh(new THREE.ShapeGeometry(skyCardShape, 24), windowSkyMat);
      windowSkyMesh.position.set(winCx, winBottom, -half + 0.015);
      winGroup.add(windowSkyMesh);

      // Rain streak animated overlay right outside glass
      const rainGlassTex = createRainGlassTexture();
      const windowRainMat = new THREE.MeshBasicMaterial({
        map: rainGlassTex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const windowRainMesh = new THREE.Mesh(new THREE.ShapeGeometry(skyCardShape, 24), windowRainMat);
      windowRainMesh.position.set(winCx, winBottom, -half + 0.06);
      winGroup.add(windowRainMesh);

      // Translucent glass pane (clickable hit target!)
      const windowGlassMat = new THREE.MeshPhysicalMaterial({
        color: '#dcebf2',
        transparent: true,
        opacity: 0.24,
        roughness: 0.08,
        clearcoat: 1.0,
        depthWrite: false,
      });
      const windowGlassMesh = new THREE.Mesh(new THREE.ShapeGeometry(skyCardShape, 24), windowGlassMat);
      windowGlassMesh.position.set(winCx, winBottom, -half + wallThick * 0.55);
      winGroup.add(windowGlassMesh);
      windowHitTargets.push(windowGlassMesh, windowSkyMesh, muntinV, muntinH1, muntinH2);

      // Framed mid-century artwork on left wall
      const artGroup = new THREE.Group();
      artGroup.position.set(-half + wallThick + 0.03, 1.92, 0.72);
      const artFrame = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.96, 0.78), oakMat);
      artFrame.castShadow = true;
      artGroup.add(artFrame);
      const artCanvasMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(0.68, 0.86),
        new THREE.MeshStandardMaterial({ map: createArtworkTexture(), roughness: 0.78 })
      );
      artCanvasMesh.rotation.y = Math.PI / 2;
      artCanvasMesh.position.x = 0.03;
      artGroup.add(artCanvasMesh);
      layerWalls.add(artGroup);

      // Wall cut-edge subtle cream-grey plaster cap trim
      const capMat = new THREE.MeshStandardMaterial({ color: '#c9bfae', roughness: 0.92 });
      const topCapL = new THREE.Mesh(new THREE.BoxGeometry(wallThick + 0.02, 0.04, roomSize), capMat);
      topCapL.position.set(-half + wallThick / 2, wallH + 0.02, 0);
      layerWalls.add(topCapL);
      const topCapB = new THREE.Mesh(new THREE.BoxGeometry(roomSize, 0.04, wallThick + 0.02), capMat);
      topCapB.position.set(0, wallH + 0.02, -half + wallThick / 2);
      layerWalls.add(topCapB);

      // -------------------------
      // LAYER 3: FURNITURE
      // -------------------------
      // 3a. Writing desk near arched window
      const deskGroup = new THREE.Group();
      deskGroup.position.set(-0.42, 0, -1.52);
      layerFurniture.add(deskGroup);

      const deskTop = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.08, 0.86), oakMat);
      deskTop.position.y = 0.92;
      deskTop.castShadow = true;
      deskTop.receiveShadow = true;
      deskGroup.add(deskTop);

      const deskApron = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.14, 0.74), darkOakMat);
      deskApron.position.y = 0.82;
      deskGroup.add(deskApron);

      const drawerKnob = new THREE.Mesh(new THREE.SphereGeometry(0.025, 10, 8), brassMat);
      drawerKnob.position.set(0, 0.82, 0.39);
      deskGroup.add(drawerKnob);

      const legOffsets: Array<[number, number]> = [
        [-0.76, -0.32],
        [0.76, -0.32],
        [-0.76, 0.32],
        [0.76, 0.32],
      ];
      for (const [lx, lz] of legOffsets) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.026, 0.88, 10), oakMat);
        leg.position.set(lx, 0.44, lz);
        leg.castShadow = true;
        deskGroup.add(leg);
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.024, 0.08, 10), brassMat);
        cap.position.set(lx, 0.04, lz);
        deskGroup.add(cap);
      }

      // Open sketchbook
      const bookMesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.46, 0.025, 0.34),
        new THREE.MeshStandardMaterial({ map: createSketchbookTexture(), roughness: 0.92 })
      );
      bookMesh.position.set(0.06, 0.975, 0.08);
      bookMesh.rotation.y = -0.14;
      bookMesh.castShadow = true;
      deskGroup.add(bookMesh);

      // Ceramic coffee mug on desk
      const deskMug = new THREE.Mesh(
        new THREE.CylinderGeometry(0.058, 0.052, 0.11, 14),
        new THREE.MeshStandardMaterial({ color: '#e9dfd0', roughness: 0.42 })
      );
      deskMug.position.set(0.56, 1.015, 0.16);
      deskMug.castShadow = true;
      deskGroup.add(deskMug);
      const mugCoffee = new THREE.Mesh(
        new THREE.CircleGeometry(0.048, 12),
        new THREE.MeshStandardMaterial({ color: '#3b2416', roughness: 0.2 })
      );
      mugCoffee.rotation.x = -Math.PI / 2;
      mugCoffee.position.set(0.56, 1.068, 0.16);
      deskGroup.add(mugCoffee);

      // Glowing Brass Banker's Lamp (clickable to toggle!)
      const lampGroup = new THREE.Group();
      lampGroup.position.set(-0.52, 0.96, -0.14);
      lampGroup.rotation.y = 0.45;
      deskGroup.add(lampGroup);

      const lampBase = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 0.05, 16), brassMat);
      lampBase.position.y = 0.025;
      lampBase.castShadow = true;
      lampGroup.add(lampBase);

      const lampStem = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 0.38, 10), brassMat);
      lampStem.position.set(0, 0.22, -0.02);
      lampStem.rotation.x = 0.14;
      lampGroup.add(lampStem);

      const lampShadeMat = new THREE.MeshStandardMaterial({
        color: '#237552',
        emissive: '#3fa86b',
        emissiveIntensity: 1.25,
        roughness: 0.22,
        metalness: 0.12,
        toneMapped: false,
      });
      const lampShade = new THREE.Mesh(
        new THREE.CylinderGeometry(0.095, 0.12, 0.28, 14, 1, false, 0, Math.PI),
        lampShadeMat
      );
      lampShade.rotation.z = Math.PI / 2;
      lampShade.rotation.x = -Math.PI / 2;
      lampShade.position.set(0, 0.40, 0.06);
      lampShade.castShadow = true;
      lampGroup.add(lampShade);

      const bulbMat = new THREE.MeshStandardMaterial({
        color: '#fff2cc',
        emissive: '#ffcf6e',
        emissiveIntensity: 2.2,
        roughness: 0.18,
        toneMapped: false,
      });
      const lampBulb = new THREE.Mesh(new THREE.SphereGeometry(0.052, 12, 10), bulbMat);
      lampBulb.position.set(0, 0.35, 0.06);
      lampGroup.add(lampBulb);

      const deskLampLight = new THREE.PointLight('#ffca74', 2.4, 5.2, 1.45);
      deskLampLight.position.set(0, 0.34, 0.12);
      lampGroup.add(deskLampLight);

      lampHitTargets.push(lampBase, lampStem, lampShade, lampBulb);

      // Oak desk chair with brass footrest & cozy seated room inhabitant
      // Parented inside deskGroup -> layerFurniture so they stay locked during exploded-view transitions!
      const deskChairGroup = new THREE.Group();
      deskChairGroup.position.set(0.12, 0, 0.74);
      deskChairGroup.rotation.y = 2.22;
      deskGroup.add(deskChairGroup);

      const dChairSeat = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.06, 0.50), oakMat);
      dChairSeat.position.set(0, 0.42, 0);
      dChairSeat.castShadow = true;
      dChairSeat.receiveShadow = true;
      deskChairGroup.add(dChairSeat);

      const dChairBack = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.42, 0.055), oakMat);
      dChairBack.position.set(0, 0.69, -0.23);
      dChairBack.rotation.x = -0.14;
      dChairBack.castShadow = true;
      deskChairGroup.add(dChairBack);

      // Subtle brass spindles connecting seat to backrest
      for (const bx of [-0.18, 0, 0.18]) {
        const spindle = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.24, 8), brassMat);
        spindle.position.set(bx, 0.52, -0.21);
        deskChairGroup.add(spindle);
      }

      // Splayed walnut legs resting cleanly on the oak floorboards (y = 0.02)
      const dChairLegs: Array<[number, number, number, number]> = [
        [-0.22, -0.19, -0.06, -0.06],
        [0.22, -0.19, -0.06, 0.06],
        [-0.22, 0.19, 0.06, -0.06],
        [0.22, 0.19, 0.06, 0.06],
      ];
      for (const [lx, lz, rx, rz] of dChairLegs) {
        const cLeg = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.018, 0.40, 8), walnutMat);
        cLeg.position.set(lx, 0.21, lz);
        cLeg.rotation.set(rx, 0, rz);
        cLeg.castShadow = true;
        deskChairGroup.add(cLeg);
      }

      // Cozy front footrest bar right beneath the seated inhabitant's shoes (top y = 0.254)
      const footrest = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.028, 0.09), oakMat);
      footrest.position.set(0, 0.24, 0.26);
      footrest.castShadow = true;
      deskChairGroup.add(footrest);
      // Small side stretchers tying footrest into front chair legs
      for (const sx of [-0.21, 0.21]) {
        const brace = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.026, 0.11), walnutMat);
        brace.position.set(sx, 0.24, 0.215);
        deskChairGroup.add(brace);
      }

      // Cozy room inhabitant reading in a knit sweater on the oak desk chair
      const roomPerson = createMiniPerson({
        id: 'room-reader',
        label: 'Cozy Reader',
        pose: 'sit-read',
        scale: 1.68,
        outfitColor: '#c77d5a',
        pantsColor: '#3c424f',
        hairStyle: 'bun',
        glasses: true,
        scarfColor: '#e8dcc8',
      });
      // Seat flush on cushion top (y=0.45): hip bottom is local y=0.12*1.68=0.2016 -> group.y=0.25; shoes rest cleanly on footrest (y=0.254)
      roomPerson.group.position.set(0, 0.25, 0);
      deskChairGroup.add(roomPerson.group);

      // 3b. Tufted olive armchair angled gracefully over the rug
      const chairGroup = new THREE.Group();
      chairGroup.position.set(-0.62, 0, 0.72);
      chairGroup.rotation.y = 0.65;
      layerFurniture.add(chairGroup);

      const oliveFabricMat = new THREE.MeshStandardMaterial({ color: '#5c6a4a', roughness: 0.92, metalness: 0.0 });
      const oliveDarkMat = new THREE.MeshStandardMaterial({ color: '#465237', roughness: 0.95 });

      const seat = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.22, 0.86), oliveFabricMat);
      seat.position.y = 0.46;
      seat.castShadow = true;
      seat.receiveShadow = true;
      chairGroup.add(seat);

      const backrest = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.62, 0.22), oliveFabricMat);
      backrest.position.set(0, 0.82, -0.34);
      backrest.rotation.x = -0.14;
      backrest.castShadow = true;
      chairGroup.add(backrest);

      // Tuft button accents on backrest
      for (let r = 0; r < 2; r++) {
        for (let c = 0; c < 3; c++) {
          const tuft = new THREE.Mesh(new THREE.SphereGeometry(0.025, 8, 8), oliveDarkMat);
          tuft.position.set(-0.24 + c * 0.24, 0.74 + r * 0.20, -0.22 + r * 0.025);
          chairGroup.add(tuft);
        }
      }

      const armL = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.34, 0.82), oliveDarkMat);
      armL.position.set(-0.46, 0.64, -0.02);
      armL.castShadow = true;
      chairGroup.add(armL);
      const armR = armL.clone();
      armR.position.x = 0.46;
      chairGroup.add(armR);

      // Throw pillow in warm mustard-ochre
      const pillow = new THREE.Mesh(
        new THREE.BoxGeometry(0.36, 0.30, 0.11),
        new THREE.MeshStandardMaterial({ color: '#d49a4c', roughness: 0.9 })
      );
      pillow.position.set(0.18, 0.72, -0.14);
      pillow.rotation.set(-0.28, -0.22, 0.15);
      pillow.castShadow = true;
      chairGroup.add(pillow);

      // Splayed wooden legs
      const chairLegs: Array<[number, number, number, number]> = [
        [-0.36, -0.32, -0.12, -0.12],
        [0.36, -0.32, -0.12, 0.12],
        [-0.36, 0.32, 0.12, -0.12],
        [0.36, 0.32, 0.12, 0.12],
      ];
      for (const [cx, cz, rx, rz] of chairLegs) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.022, 0.38, 8), walnutMat);
        leg.position.set(cx, 0.19, cz);
        leg.rotation.set(rx, 0, rz);
        leg.castShadow = true;
        chairGroup.add(leg);
      }

      // Visiting wandering orange tabby cat curled comfortably on the olive armchair seat
      const wanderingCat = createMiniOrangeCat(0.88);
      wanderingCat.group.position.set(-0.12, 0.57, 0.08);
      wanderingCat.group.rotation.y = 0.22;
      wanderingCat.group.visible = getCatHostScene() === 'cutaway-room';
      chairGroup.add(wanderingCat.group);

      // 3c. Corner Espresso Coffee Nook (right back wall)
      const coffeeGroup = new THREE.Group();
      coffeeGroup.position.set(1.48, 0, -1.62);
      layerFurniture.add(coffeeGroup);

      const cabinet = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.94, 0.86), walnutMat);
      cabinet.position.y = 0.47;
      cabinet.castShadow = true;
      cabinet.receiveShadow = true;
      coffeeGroup.add(cabinet);

      // Cabinet door recesses & brass handles
      for (let i = 0; i < 2; i++) {
        const door = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.74, 0.04), darkOakMat);
        door.position.set(-0.36 + i * 0.72, 0.48, 0.44);
        coffeeGroup.add(door);
        const pull = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.14, 8), brassMat);
        pull.position.set(-0.08 + i * 0.16, 0.56, 0.48);
        coffeeGroup.add(pull);
      }

      const counterTop = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.075, 0.94), creamStoneMat);
      counterTop.position.y = 0.975;
      counterTop.castShadow = true;
      counterTop.receiveShadow = true;
      coffeeGroup.add(counterTop);

      // Espresso machine
      const steelMat = new THREE.MeshStandardMaterial({ color: '#c4c7cc', roughness: 0.25, metalness: 0.85 });
      const espressoBody = new THREE.Mesh(
        new THREE.BoxGeometry(0.46, 0.42, 0.42),
        new THREE.MeshStandardMaterial({ color: '#2b2e33', roughness: 0.36, metalness: 0.5 })
      );
      espressoBody.position.set(-0.12, 1.22, -0.06);
      espressoBody.castShadow = true;
      coffeeGroup.add(espressoBody);

      const espressoTrim = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.08, 0.04), steelMat);
      espressoTrim.position.set(-0.12, 1.36, 0.16);
      coffeeGroup.add(espressoTrim);

      const groupHead = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.08, 12), steelMat);
      groupHead.position.set(-0.12, 1.22, 0.19);
      coffeeGroup.add(groupHead);

      const dripTray = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.04, 0.2), steelMat);
      dripTray.position.set(-0.12, 1.03, 0.21);
      coffeeGroup.add(dripTray);

      // Tiny espresso cups
      const cupMat = new THREE.MeshStandardMaterial({ color: '#f2eadc', roughness: 0.35 });
      for (let i = 0; i < 2; i++) {
        const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.032, 0.068, 12), cupMat);
        cup.position.set(-0.2 + i * 0.16, 1.084, 0.21);
        coffeeGroup.add(cup);
      }

      // Grinder & coffee bean jar
      const jar = new THREE.Mesh(
        new THREE.CylinderGeometry(0.075, 0.075, 0.22, 14),
        new THREE.MeshStandardMaterial({ color: '#5c3c24', roughness: 0.48 })
      );
      jar.position.set(0.38, 1.12, -0.04);
      coffeeGroup.add(jar);
      const jarLid = new THREE.Mesh(new THREE.CylinderGeometry(0.078, 0.078, 0.035, 14), oakMat);
      jarLid.position.set(0.38, 1.245, -0.04);
      coffeeGroup.add(jarLid);

      // Floating oak shelf above espresso machine
      const coffeeShelf = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.06, 0.28), oakMat);
      coffeeShelf.position.set(0.0, 1.88, -0.26);
      coffeeShelf.castShadow = true;
      coffeeGroup.add(coffeeShelf);

      // Tiny ceramic canisters on floating shelf
      const canisterColors = ['#c96f4b', '#6d8267', '#e8dfd0'];
      for (let i = 0; i < 3; i++) {
        const can = new THREE.Mesh(
          new THREE.CylinderGeometry(0.068, 0.068, 0.16 + (i % 2) * 0.05, 12),
          new THREE.MeshStandardMaterial({ color: canisterColors[i], roughness: 0.5 })
        );
        can.position.set(-0.34 + i * 0.28, 2.0 + (i % 2) * 0.025, -0.24);
        coffeeGroup.add(can);
      }

      // -------------------------
      // LAYER 4: DECOR
      // -------------------------
      // 4a. Tall bookshelf against left (-X) wall
      const shelfGroup = new THREE.Group();
      shelfGroup.position.set(-1.90, 0, -0.45);
      layerDecor.add(shelfGroup);

      const shelfH = 2.38;
      const shelfW = 0.42;
      const shelfD = 1.24;
      const sideL = new THREE.Mesh(new THREE.BoxGeometry(shelfW, shelfH, 0.055), walnutMat);
      sideL.position.set(0, shelfH / 2, -shelfD / 2);
      sideL.castShadow = true;
      shelfGroup.add(sideL);
      const sideR = sideL.clone();
      sideR.position.z = shelfD / 2;
      shelfGroup.add(sideR);

      const backPanel = new THREE.Mesh(new THREE.BoxGeometry(0.04, shelfH, shelfD), darkOakMat);
      backPanel.position.set(-shelfW / 2 + 0.02, shelfH / 2, 0);
      shelfGroup.add(backPanel);

      const shelfHeights = [0.06, 0.62, 1.18, 1.74, shelfH - 0.03];
      for (const sh of shelfHeights) {
        const board = new THREE.Mesh(new THREE.BoxGeometry(shelfW, 0.05, shelfD), walnutMat);
        board.position.set(0, sh, 0);
        board.castShadow = true;
        board.receiveShadow = true;
        shelfGroup.add(board);
      }

      // Colorful literary miniature books
      const bookPalette = ['#9e4038', '#466153', '#c89444', '#384c66', '#d9cab0', '#b56343', '#5c4b68'];
      let bIdx = 0;
      for (let row = 0; row < 3; row++) {
        const baseY = shelfHeights[row + 1] + 0.025;
        let zCursor = -0.5;
        while (zCursor < 0.46) {
          const bw = 0.055 + ((bIdx * 17) % 5) * 0.012;
          const bh = 0.28 + ((bIdx * 31) % 7) * 0.026;
          const bd = 0.26 + ((bIdx * 13) % 4) * 0.02;
          const book = new THREE.Mesh(
            new THREE.BoxGeometry(bd, bh, bw),
            new THREE.MeshStandardMaterial({ color: bookPalette[bIdx % bookPalette.length], roughness: 0.78 })
          );
          book.position.set(0.04, baseY + bh / 2, zCursor + bw / 2);
          if (bIdx % 9 === 0) book.rotation.x = 0.14;
          book.castShadow = true;
          shelfGroup.add(book);
          zCursor += bw + 0.016;
          bIdx++;
        }
      }

      // Tiny ceramic vase on top of bookshelf
      const vase = new THREE.Mesh(
        new THREE.LatheGeometry(
          [
            new THREE.Vector2(0.0, 0),
            new THREE.Vector2(0.09, 0),
            new THREE.Vector2(0.13, 0.12),
            new THREE.Vector2(0.06, 0.24),
            new THREE.Vector2(0.075, 0.30),
          ],
          16
        ),
        new THREE.MeshStandardMaterial({ color: '#e5dac8', roughness: 0.45 })
      );
      vase.position.set(0.02, shelfH - 0.005, 0.26);
      vase.castShadow = true;
      shelfGroup.add(vase);

      // 4b. Potted Monstera Plant in terracotta pot near right corner
      const plantGroup = new THREE.Group();
      plantGroup.position.set(1.72, 0, 0.32);
      layerDecor.add(plantGroup);

      // Wooden cross stand
      const standMat = darkOakMat;
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
        const pLeg = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.32, 8), standMat);
        pLeg.position.set(Math.cos(a) * 0.22, 0.16, Math.sin(a) * 0.22);
        plantGroup.add(pLeg);
      }

      const pot = new THREE.Mesh(
        new THREE.CylinderGeometry(0.24, 0.17, 0.34, 18),
        new THREE.MeshStandardMaterial({ color: '#b86242', roughness: 0.8 })
      );
      pot.position.y = 0.34;
      pot.castShadow = true;
      plantGroup.add(pot);

      const soilDisc = new THREE.Mesh(
        new THREE.CircleGeometry(0.22, 16),
        new THREE.MeshStandardMaterial({ color: '#3b2b1e', roughness: 0.96 })
      );
      soilDisc.rotation.x = -Math.PI / 2;
      soilDisc.position.y = 0.50;
      plantGroup.add(soilDisc);

      // Sculpted Monstera-like arched leaves
      const leafMat = new THREE.MeshStandardMaterial({
        color: '#3f6e3f',
        roughness: 0.58,
        side: THREE.DoubleSide,
      });
      const leafShape = new THREE.Shape();
      leafShape.moveTo(0, 0);
      leafShape.quadraticCurveTo(-0.22, 0.12, -0.18, 0.34);
      leafShape.quadraticCurveTo(-0.08, 0.46, 0, 0.52);
      leafShape.quadraticCurveTo(0.08, 0.46, 0.18, 0.34);
      leafShape.quadraticCurveTo(0.22, 0.12, 0, 0);
      const leafGeom = new THREE.ShapeGeometry(leafShape, 12);

      for (let i = 0; i < 6; i++) {
        const angle = (i / 6) * Math.PI * 2 + 0.3;
        const stem = new THREE.Mesh(
          new THREE.CylinderGeometry(0.012, 0.016, 0.46 + (i % 2) * 0.18, 6),
          leafMat
        );
        stem.position.set(Math.cos(angle) * 0.10, 0.68 + (i % 2) * 0.08, Math.sin(angle) * 0.10);
        stem.rotation.z = -Math.cos(angle) * 0.38;
        stem.rotation.x = Math.sin(angle) * 0.38;
        plantGroup.add(stem);

        const leaf = new THREE.Mesh(leafGeom, leafMat);
        leaf.position.set(Math.cos(angle) * 0.24, 0.88 + (i % 2) * 0.12, Math.sin(angle) * 0.24);
        leaf.rotation.y = -angle + Math.PI / 2;
        leaf.rotation.x = -0.68 - (i % 3) * 0.14;
        leaf.castShadow = true;
        plantGroup.add(leaf);
      }

      // 4c. Vinyl record wooden crate & floor cushion
      const crateGroup = new THREE.Group();
      crateGroup.position.set(-1.68, 0, 1.38);
      crateGroup.rotation.y = 0.22;
      layerDecor.add(crateGroup);

      const crate = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.38, 0.46), oakMat);
      crate.position.y = 0.19;
      crate.castShadow = true;
      crateGroup.add(crate);

      for (let i = 0; i < 5; i++) {
        const rec = new THREE.Mesh(
          new THREE.BoxGeometry(0.44, 0.44, 0.025),
          new THREE.MeshStandardMaterial({ color: bookPalette[(i + 2) % bookPalette.length], roughness: 0.7 })
        );
        rec.position.set(0, 0.32, -0.14 + i * 0.065);
        crateGroup.add(rec);
      }

      // Plush floor cushion
      const cushion = new THREE.Mesh(
        new THREE.CylinderGeometry(0.36, 0.39, 0.16, 20),
        new THREE.MeshStandardMaterial({ color: '#c48358', roughness: 0.94 })
      );
      cushion.position.set(0.88, 0.11, 1.18);
      cushion.castShadow = true;
      cushion.receiveShadow = true;
      layerDecor.add(cushion);

      // -------------------------
      // LAYER 5: ROOF BEAMS & SPINNING BRASS CEILING FAN
      // -------------------------
      const roofY = wallH + 0.08;
      // Outer perimeter cream cornice frame
      const corniceL = new THREE.Mesh(new THREE.BoxGeometry(wallThick + 0.12, 0.16, roomSize + 0.08), plasterMat);
      corniceL.position.set(-half + wallThick / 2, roofY, 0);
      corniceL.castShadow = true;
      layerRoof.add(corniceL);

      const corniceB = new THREE.Mesh(new THREE.BoxGeometry(roomSize + 0.08, 0.16, wallThick + 0.12), plasterMat);
      corniceB.position.set(0, roofY, -half + wallThick / 2);
      corniceB.castShadow = true;
      layerRoof.add(corniceB);

      // Exposed cutaway wooden ceiling beams
      for (let i = 0; i < 3; i++) {
        const zBeam = -1.6 + i * 1.45;
        const beam = new THREE.Mesh(new THREE.BoxGeometry(roomSize - 0.12, 0.18, 0.22), darkOakMat);
        beam.position.set(0.05, roofY + 0.02, zBeam);
        beam.castShadow = true;
        layerRoof.add(beam);
      }
      // Perpendicular central ridge beam holding the fan
      const ridgeBeam = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.22, roomSize - 0.14), walnutMat);
      ridgeBeam.position.set(0.0, roofY + 0.04, 0.0);
      ridgeBeam.castShadow = true;
      layerRoof.add(ridgeBeam);

      // Spinning Brass Ceiling Fan (clickable to toggle!)
      const fanAssembly = new THREE.Group();
      fanAssembly.position.set(0.0, roofY - 0.08, -0.15);
      layerRoof.add(fanAssembly);

      const canopy = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.11, 0.1, 16), brassMat);
      fanAssembly.add(canopy);
      const downrod = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.44, 12), brassMat);
      downrod.position.y = -0.24;
      fanAssembly.add(downrod);

      const fanRotor = new THREE.Group();
      fanRotor.position.y = -0.46;
      fanAssembly.add(fanRotor);

      const motor = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.20, 0.14, 20), brassMat);
      motor.castShadow = true;
      fanRotor.add(motor);

      const globeMat = new THREE.MeshStandardMaterial({
        color: '#fff4de',
        emissive: '#ffd58f',
        emissiveIntensity: 1.05,
        roughness: 0.25,
        toneMapped: false,
      });
      const fanGlobe = new THREE.Mesh(new THREE.SphereGeometry(0.14, 16, 12), globeMat);
      fanGlobe.position.y = -0.14;
      fanRotor.add(fanGlobe);

      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2;
        const bladePivot = new THREE.Group();
        bladePivot.rotation.y = a;

        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.025, 0.055), brassMat);
        arm.position.set(0.24, 0.0, 0);
        bladePivot.add(arm);

        const blade = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.024, 0.22), walnutMat);
        blade.position.set(0.84, 0.0, 0);
        blade.rotation.x = 0.16; // Pitched angle
        blade.castShadow = true;
        bladePivot.add(blade);

        fanRotor.add(bladePivot);
        fanHitTargets.push(arm, blade);
      }
      fanHitTargets.push(motor, fanGlobe, canopy, downrod);

      // -------------------------
      // Subtle Dashed Vertical Exploded-View Guide Lines
      // -------------------------
      const guideLinePositions = new Float32Array(4 * 2 * 3);
      const guideCorners: Array<[number, number]> = [
        [-half, -half],
        [half, -half],
        [-half, half],
        [half, half],
      ];
      for (let i = 0; i < 4; i++) {
        const [gx, gz] = guideCorners[i];
        guideLinePositions[i * 6] = gx;
        guideLinePositions[i * 6 + 1] = 0;
        guideLinePositions[i * 6 + 2] = gz;
        guideLinePositions[i * 6 + 3] = gx;
        guideLinePositions[i * 6 + 4] = 1;
        guideLinePositions[i * 6 + 5] = gz;
      }
      const guideGeom = new THREE.BufferGeometry();
      guideGeom.setAttribute('position', new THREE.BufferAttribute(guideLinePositions, 3));
      const guideMat = new THREE.LineDashedMaterial({
        color: '#d4b483',
        dashSize: 0.14,
        gapSize: 0.1,
        transparent: true,
        opacity: 0,
      });
      const guideLines = new THREE.LineSegments(guideGeom, guideMat);
      guideLines.computeLineDistances();
      scene.add(guideLines);

      const syncRainAudio = () => {
        sound.setRainAmbience(stateRef.current.windowRain && !mutedRef.current && !pausedRef.current, 0.032);
      };
      syncRainAudio();

      // Pointer hover cursor & 3D click toggling
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      let downX = 0;
      let downY = 0;

      const updatePointer = (e: PointerEvent) => {
        const rect = canvas.getBoundingClientRect();
        pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
      };

      const onPointerMove = (e: PointerEvent) => {
        updatePointer(e);
        const all = [
          ...lampHitTargets,
          ...fanHitTargets,
          ...windowHitTargets,
          roomPerson.group,
          ...(wanderingCat.group.visible ? [wanderingCat.group] : []),
        ];
        const hits = raycaster.intersectObjects(all, true);
        canvas.style.cursor = hits.length > 0 ? 'pointer' : 'grab';
      };

      const onPointerDown = (e: PointerEvent) => {
        downX = e.clientX;
        downY = e.clientY;
      };

      const onPointerUp = (e: PointerEvent) => {
        if (e.button !== 0) return;
        if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
        updatePointer(e);

        const personHits = raycaster.intersectObject(roomPerson.group, true);
        if (personHits.length > 0 && personHits[0].object.userData?.interactive === 'mini-person') {
          roomPerson.triggerReact();
          sound.playPersonGreet(0);
          return;
        }
        if (
          wanderingCat.group.visible &&
          raycaster.intersectObject(wanderingCat.group, true).length > 0
        ) {
          wanderingCat.triggerHappy();
          sound.playCatMeow();
          sendCatHome();
          showCatToast('小橘猫伸了个懒腰，溜回南洋茶室了');
          return;
        }
        if (raycaster.intersectObjects(lampHitTargets, false).length > 0) {
          stateRef.current.lampOn = !stateRef.current.lampOn;
          sound.playSwitchClick();
          return;
        }
        if (raycaster.intersectObjects(fanHitTargets, false).length > 0) {
          stateRef.current.fanOn = !stateRef.current.fanOn;
          sound.playSwitchClick();
          return;
        }
        if (raycaster.intersectObjects(windowHitTargets, false).length > 0) {
          stateRef.current.windowRain = !stateRef.current.windowRain;
          sound.playSwitchClick();
          syncRainAudio();
        }
      };

      canvas.addEventListener('pointermove', onPointerMove);
      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('pointerup', onPointerUp);

      // Resize observer + subtle selective bloom composer
      const composer = createDioramaComposer(renderer, scene, camera, {
        strength: 0.22,
        radius: 0.4,
        threshold: 0.9,
      });

      const handleResize = () => {
        resizeDioramaRenderer(renderer, camera, container.clientWidth, container.clientHeight);
        composer.resize(container.clientWidth, container.clientHeight);
      };
      handleResize();
      const resizeObserver = new ResizeObserver(handleResize);
      resizeObserver.observe(container);

      const unsubscribeCat = subscribeCatHost((host) => {
        wanderingCat.group.visible = host === 'cutaway-room';
        if (pausedRef.current) composer.render();
      });

      // Animation state
      let rafId = 0;
      let lastTime = performance.now();
      let simTime = 0;
      let currentExplode = stateRef.current.explode;
      let fanSpeed = stateRef.current.fanOn ? 3.2 : 0;
      const rainSkyColor = new THREE.Color('#6a7b91');
      const sunnySkyColor = new THREE.Color('#d7e2ec');
      const morningSkyColor = new THREE.Color('#dbeaf4');
      const duskSkyColor = new THREE.Color('#a67568');
      const nightSkyColor = new THREE.Color('#192238');
      const targetSkyColor = new THREE.Color();
      const targetHemiSky = new THREE.Color();
      const targetKeyColor = new THREE.Color();

      if (globalRealTimeRef.current) {
        const slot = getRealTimeLightingSlot();
        if (slot === 'dusk' || slot === 'night') {
          stateRef.current.lampOn = true;
        }
      }

      const renderFrame = (dt: number) => {
        simTime += dt;
        const s = stateRef.current;
        const k = 1 - Math.exp(-dt * 5.2);

        if (wanderingCat.group.visible) {
          wanderingCat.update(dt, simTime);
        }
        roomPerson.update(dt, simTime);

        // Smooth exploded-view lerp
        currentExplode += (s.explode - currentExplode) * k;
        layerFloor.position.y = -0.52 * currentExplode;
        layerWalls.position.y = 0.58 * currentExplode;
        layerFurniture.position.y = 1.62 * currentExplode;
        layerDecor.position.y = 2.68 * currentExplode;
        layerRoof.position.y = 3.72 * currentExplode;

        // Vertical dashed guide lines appear cleanly when explode > 0.05
        const guideTargetOpacity = currentExplode > 0.05 ? Math.min(0.42, (currentExplode - 0.05) * 0.9) : 0;
        guideMat.opacity += (guideTargetOpacity - guideMat.opacity) * k;
        if (guideMat.opacity > 0.01) {
          const posAttr = guideGeom.getAttribute('position') as THREE.BufferAttribute;
          const arr = posAttr.array as Float32Array;
          const yBot = layerFloor.position.y;
          const yTop = layerRoof.position.y + roofY;
          for (let i = 0; i < 4; i++) {
            arr[i * 6 + 1] = yBot;
            arr[i * 6 + 4] = yTop;
          }
          posAttr.needsUpdate = true;
          guideLines.computeLineDistances();
        }

        // Lamp toggle smooth response
        const targetLampLight = s.lampOn ? 2.65 : 0;
        deskLampLight.intensity += (targetLampLight - deskLampLight.intensity) * k;
        lampShadeMat.emissiveIntensity += ((s.lampOn ? 1.25 : 0.03) - lampShadeMat.emissiveIntensity) * k;
        globeMat.emissiveIntensity += ((s.lampOn ? 1.05 : 0.02) - globeMat.emissiveIntensity) * k;
        bulbMat.emissiveIntensity += ((s.lampOn ? 2.2 : 0.0) - bulbMat.emissiveIntensity) * k;
        bulbMat.color.setHex(s.lampOn ? 0xfff2cc : 0x6b675c);

        // Spinning ceiling fan inertia
        const targetFanSpeed = s.fanOn ? 3.2 : 0;
        fanSpeed += (targetFanSpeed - fanSpeed) * (1 - Math.exp(-dt * 2.4));
        fanRotor.rotation.y += fanSpeed * dt;

        // Window rain streak animation & cozy mood dimming (plus optional global real-time sky)
        let targetKeyInt = s.windowRain ? 1.35 : 1.98;
        let targetHemiInt = 0.65;
        let targetRimInt = 0.78;
        targetSkyColor.copy(s.windowRain ? rainSkyColor : sunnySkyColor);
        targetHemiSky.set('#fff3e0');
        targetKeyColor.set('#ffeed2');

        if (globalRealTimeRef.current) {
          const slot = getRealTimeLightingSlot();
          if (slot === 'night') {
            targetSkyColor.copy(nightSkyColor);
            targetHemiSky.set('#465b88');
            targetKeyColor.set('#9ab6e0');
            targetKeyInt = s.windowRain ? 0.52 : 0.68;
            targetHemiInt = 0.36;
            targetRimInt = 0.55;
          } else if (slot === 'dusk') {
            targetSkyColor.copy(s.windowRain ? rainSkyColor.clone().multiplyScalar(0.75) : duskSkyColor);
            targetHemiSky.set('#c4988e');
            targetKeyColor.set('#ffc594');
            targetKeyInt = s.windowRain ? 0.85 : 1.12;
            targetHemiInt = 0.48;
            targetRimInt = 0.68;
          } else if (slot === 'morning') {
            targetSkyColor.copy(s.windowRain ? rainSkyColor : morningSkyColor);
            targetHemiSky.set('#e8f2fc');
            targetKeyColor.set('#fff4e0');
            targetKeyInt = s.windowRain ? 1.25 : 1.85;
            targetHemiInt = 0.72;
          }
        }

        windowSkyMat.color.lerp(targetSkyColor, k);
        windowRainMat.opacity += ((s.windowRain ? 0.82 : 0) - windowRainMat.opacity) * k;
        if (windowRainMat.opacity > 0.01) {
          rainGlassTex.offset.y = (rainGlassTex.offset.y + dt * 1.45) % 1;
          rainGlassTex.offset.x = (rainGlassTex.offset.x + dt * 0.12) % 1;
        }
        keyLight.intensity += (targetKeyInt - keyLight.intensity) * k;
        keyLight.color.lerp(targetKeyColor, k);
        hemiLight.intensity += (targetHemiInt - hemiLight.intensity) * k;
        hemiLight.color.lerp(targetHemiSky, k);
        rimLight.intensity += (targetRimInt - rimLight.intensity) * k;

        controls.update();
        composer.render();
      };

      const tick = (now: number) => {
        if (pausedRef.current) {
          rafId = 0;
          return;
        }
        const dt = Math.min(0.033, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;
        renderFrame(dt);
        rafId = requestAnimationFrame(tick);
      };

      const startLoop = () => {
        if (rafId === 0 && !pausedRef.current) {
          lastTime = performance.now();
          rafId = requestAnimationFrame(tick);
        }
      };

      const stopLoop = () => {
        if (rafId !== 0) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      };

      renderFrame(0.016);
      if (!pausedRef.current) {
        startLoop();
      }

      sceneApiRef.current = {
        reset: () => {
          camera.position.copy(defaultCamPos);
          controls.target.copy(defaultTarget);
          controls.update();
          stateRef.current = { ...prevPropRef.current };
          syncRainAudio();
          renderFrame(0.016);
        },
        setPaused: (p: boolean) => {
          pausedRef.current = p;
          if (p) {
            stopLoop();
            sound.setRainAmbience(false, 0);
          } else {
            syncRainAudio();
            startLoop();
          }
        },
        setMuted: (m: boolean) => {
          mutedRef.current = m;
          sound.setMuted(m);
          syncRainAudio();
        },
        captureFrame: () => composer.captureFrame(),
        syncRainAudio,
      };

      return () => {
        stopLoop();
        unsubscribeCat();
        sceneApiRef.current = null;
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointerup', onPointerUp);
        resizeObserver.disconnect();
        controls.dispose();
        sound.dispose();
        soundRef.current = null;
        walnutPBR.dispose();
        composer.dispose();
        disposeThreeScene(scene, renderer);
      };
    }, []);

    return (
      <div ref={containerRef} className="relative h-full w-full overflow-hidden">
        <canvas ref={canvasRef} className="block h-full w-full cursor-grab active:cursor-grabbing" />
        {catToast && (
          <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border border-amber-200/20 bg-black/60 px-3.5 py-1.5 text-xs tracking-wide text-amber-100/95 shadow-lg backdrop-blur-md">
            {catToast}
          </div>
        )}
      </div>
    );
  }
);

CutawayRoomScene.displayName = 'CutawayRoomScene';

export default CutawayRoomScene;
