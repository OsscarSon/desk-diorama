import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { SceneHandle, SceneProps } from '../../types/scene';
import {
  captureRendererFrame,
  createDioramaRenderer,
  createGradientBackdropTexture,
  createGrainTexture,
  createWoodTexture,
  disposeThreeScene,
  getRealTimeLightingSlot,
  resizeDioramaRenderer,
} from '../../utils/threeHelpers';
import { DioramaSound } from '../../utils/sound';

type WeatherMode = 'sunny' | 'rain' | 'mist' | 'evening';
type InteractionMode = 'spray' | 'place-stone';

interface TerrariumSettings {
  weather: WeatherMode;
  interaction: InteractionMode;
  humidity: number;
}

interface DropletState {
  angle: number;
  t: number; // 0 = top shoulder, 1 = bottom rim
  speed: number;
  scale: number;
  active: boolean;
  fade: number;
  wobblePhase: number;
}

interface AddedItem {
  mesh: THREE.Object3D;
  targetY: number;
  startY: number;
  age: number;
  scale: number;
}

interface MistPuff {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  age: number;
  life: number;
  baseScale: number;
}

interface FireflyState {
  angle: number;
  radius: number;
  height: number;
  speed: number;
  phase: number;
  bobAmp: number;
}

function createSeededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Computes the bell dome radius at normalized vertical parameter t in [0, 1].
 * Matches the LatheGeometry dome profile so droplets and mist sit snugly on the glass.
 */
function getDomeProfilePoint(t: number): { r: number; y: number } {
  const bottomY = 0.14;
  const wallTopY = 2.45;
  const domeTopY = 3.92;
  const radius = 1.78;

  if (t <= 0.58) {
    const k = t / 0.58;
    const y = domeTopY - (domeTopY - wallTopY) * k;
    const r = radius * Math.sin(k * Math.PI * 0.5);
    return { r, y };
  }
  const k = (t - 0.58) / 0.42;
  return {
    r: radius,
    y: wallTopY - (wallTopY - bottomY) * k,
  };
}

/**
 * Height of the undulating moss terrain inside the terrarium base.
 */
function getMossHeight(x: number, z: number): number {
  const distSq = x * x + z * z;
  const r = Math.sqrt(distSq);
  const edgeFalloff = Math.max(0, Math.min(1, 1 - Math.pow(r / 1.72, 2.4)));
  const moundA = 0.34 * Math.exp(-((x + 0.42) ** 2 + (z + 0.28) ** 2) / 0.82);
  const moundB = 0.24 * Math.exp(-((x - 0.55) ** 2 + (z - 0.15) ** 2) / 0.65);
  const moundC = 0.16 * Math.exp(-((x - 0.05) ** 2 + (z + 0.65) ** 2) / 0.45);
  const dip = -0.1 * Math.exp(-((x + 0.08) ** 2 + (z - 0.55) ** 2) / 0.38);
  const ripple = Math.sin(x * 3.1 + 0.4) * Math.cos(z * 2.8 - 0.3) * 0.04;
  return 0.72 + (moundA + moundB + moundC + dip + ripple) * edgeFalloff;
}

function createCondensationTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 512, 512);

  // Soft vertical haze heaviest in lower-mid glass band
  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0.0, 'rgba(232, 244, 242, 0.52)');
  grad.addColorStop(0.32, 'rgba(228, 241, 240, 0.34)');
  grad.addColorStop(0.68, 'rgba(225, 238, 236, 0.18)');
  grad.addColorStop(1.0, 'rgba(220, 234, 232, 0.45)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  // Subtle dappled micro-droplet blotches
  const rand = createSeededRandom(8842);
  for (let i = 0; i < 650; i++) {
    const x = rand() * 512;
    const y = rand() * 512;
    const r = 1 + rand() * 6.5;
    const a = 0.04 + rand() * 0.14;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(255, 255, 255, ${a.toFixed(3)})`);
    g.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createSoftCircleTexture(innerRgba: string, outerRgba: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, innerRgba);
  grad.addColorStop(1, outerRgba);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createGrassBladeGeometry(): THREE.BufferGeometry {
  const segs = 4;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const height = 0.24;
  const baseWidth = 0.022;

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const w = baseWidth * (1 - t * 0.92);
    const y = t * height;
    const curveZ = t * t * 0.05;
    positions.push(-w, y, curveZ, w, y, curveZ);
    uvs.push(0, t, 1, t);
    if (i < segs) {
      const idx = i * 2;
      indices.push(idx, idx + 1, idx + 2, idx + 1, idx + 3, idx + 2);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function createFernFrondGeometry(length: number, width: number): THREE.BufferGeometry {
  const segs = 9;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    // Arch gracefully outward and droop slightly at tip
    const z = t * length;
    const y = Math.sin(t * Math.PI * 0.85) * length * 0.32 - t * t * length * 0.14;
    // Scalloped leaflet silhouette
    const envelope = Math.sin(Math.pow(t, 0.72) * Math.PI);
    const notch = 0.72 + 0.28 * Math.abs(Math.sin(t * Math.PI * 6));
    const w = width * envelope * notch;
    const curl = Math.abs(w) * 0.22;

    positions.push(-w, y + curl, z, 0, y, z, w, y + curl, z);
    uvs.push(0, t, 0.5, t, 1, t);

    if (i < segs) {
      const row = i * 3;
      const next = (i + 1) * 3;
      indices.push(row, row + 1, next, row + 1, next + 1, next);
      indices.push(row + 1, row + 2, next + 1, row + 2, next + 2, next + 1);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function createCrystalGeometry(radius: number, height: number): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry();
  const sides = 6;
  const bodyH = height * 0.72;
  const positions: number[] = [];
  const indices: number[] = [];

  // Base center = 0
  positions.push(0, 0, 0);
  // Bottom ring: 1..6
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    positions.push(Math.cos(a) * radius, 0, Math.sin(a) * radius);
  }
  // Shoulder ring: 7..12
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    const r = radius * 0.88;
    positions.push(Math.cos(a) * r, bodyH, Math.sin(a) * r);
  }
  // Tip = 13
  positions.push(0, height, 0);

  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    // Bottom cap
    indices.push(0, 1 + next, 1 + i);
    // Body quad
    const b0 = 1 + i;
    const b1 = 1 + next;
    const s0 = 7 + i;
    const s1 = 7 + next;
    indices.push(b0, b1, s1, b0, s1, s0);
    // Pointed crown
    indices.push(s0, s1, 13);
  }

  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

const PLANTED_AT_KEY = 'desk-diorama:terrarium-planted-at';
const BONUS_DAYS_KEY = 'desk-diorama:terrarium-bonus-days';

function readTerrariumAge(): { plantedAt: number; bonusDays: number; ageDays: number } {
  const now = Date.now();
  let plantedAt = now;
  let bonusDays = 0;
  try {
    const savedPlanted = window.localStorage.getItem(PLANTED_AT_KEY);
    const parsedPlanted = savedPlanted ? Number(savedPlanted) : NaN;
    if (Number.isFinite(parsedPlanted) && parsedPlanted > 0 && parsedPlanted <= now) {
      plantedAt = parsedPlanted;
    } else {
      window.localStorage.setItem(PLANTED_AT_KEY, String(now));
    }
    const savedBonus = window.localStorage.getItem(BONUS_DAYS_KEY);
    const parsedBonus = savedBonus ? Number(savedBonus) : NaN;
    if (Number.isFinite(parsedBonus) && parsedBonus >= 0) {
      bonusDays = Math.floor(parsedBonus);
    }
  } catch {
    // ignore storage errors
  }
  const ageDays = Math.min(30, Math.max(1, 1 + Math.floor((now - plantedAt) / 86400000) + bonusDays));
  return { plantedAt, bonusDays, ageDays };
}

function parseSettings(values: SceneProps['values'], globalRealTime?: boolean): TerrariumSettings {
  let weather: WeatherMode;
  if (globalRealTime) {
    const slot = getRealTimeLightingSlot();
    weather = slot === 'night' || slot === 'dusk' ? 'evening' : 'sunny';
  } else {
    const weatherRaw = values.weather;
    weather =
      weatherRaw === 'rain' || weatherRaw === 'mist' || weatherRaw === 'evening' || weatherRaw === 'sunny'
        ? weatherRaw
        : 'sunny';
  }

  const interaction: InteractionMode =
    values.interaction === 'place-stone' ? 'place-stone' : 'spray';

  const humidityRaw = typeof values.humidity === 'number' ? values.humidity : 0.35;
  const humidity = Math.max(0, Math.min(1, humidityRaw));

  return { weather, interaction, humidity };
}

const TerrariumJarScene = forwardRef<SceneHandle, SceneProps>(
  ({ values, paused, muted, globalRealTime, onCanvasThemeChange }, ref) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    const growthRef = useRef<{ plantedAt: number; bonusDays: number; ageDays: number }>(
      typeof window !== 'undefined'
        ? readTerrariumAge()
        : { plantedAt: Date.now(), bonusDays: 0, ageDays: 1 }
    );
    const [ageDays, setAgeDays] = useState<number>(growthRef.current.ageDays);

    const settingsRef = useRef<TerrariumSettings>(parseSettings(values, globalRealTime));
    const pausedRef = useRef<boolean>(paused);
    const mutedRef = useRef<boolean>(muted);
    const soundRef = useRef<DioramaSound | null>(null);

    const sceneApiRef = useRef<{
      reset: () => void;
      setPaused: (p: boolean) => void;
      setMuted: (m: boolean) => void;
      captureFrame: () => string | null;
      triggerAction: (key: string) => void;
      applyWeatherAudio: () => void;
      applyGrowth: (days: number, immediate?: boolean) => void;
    } | null>(null);

    useEffect(() => {
      onCanvasThemeChange?.('dark');
    }, [onCanvasThemeChange]);

    useEffect(() => {
      settingsRef.current = parseSettings(values, globalRealTime);
      sceneApiRef.current?.applyWeatherAudio();
    }, [values, globalRealTime]);

    useEffect(() => {
      pausedRef.current = paused;
      sceneApiRef.current?.setPaused(paused);
    }, [paused]);

    useEffect(() => {
      mutedRef.current = muted;
      soundRef.current?.setMuted(muted);
      sceneApiRef.current?.applyWeatherAudio();
    }, [muted]);

    useImperativeHandle(ref, () => ({
      reset: () => sceneApiRef.current?.reset(),
      setPaused: (p: boolean) => sceneApiRef.current?.setPaused(p),
      setMuted: (m: boolean) => sceneApiRef.current?.setMuted(m),
      captureFrame: () => sceneApiRef.current?.captureFrame() ?? null,
      triggerAction: (key: string) => sceneApiRef.current?.triggerAction(key),
    }));

    useEffect(() => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;

      const sound = new DioramaSound();
      sound.setMuted(mutedRef.current);
      soundRef.current = sound;

      const renderer = createDioramaRenderer(canvas, { alpha: false, shadows: true, exposure: 1.06 });
      const scene = new THREE.Scene();
      const backdropTex = createGradientBackdropTexture('#1e1b18', '#0d0c0b', '#141312');
      scene.background = backdropTex;

      const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 60);
      const defaultCamPos = new THREE.Vector3(5.85, 4.45, 7.65);
      const defaultTarget = new THREE.Vector3(0, 1.72, 0);
      camera.position.copy(defaultCamPos);

      const controls = new OrbitControls(camera, canvas);
      controls.target.copy(defaultTarget);
      controls.enableDamping = true;
      controls.dampingFactor = 0.06;
      controls.minDistance = 3.2;
      controls.maxDistance = 12.0;
      controls.maxPolarAngle = Math.PI * 0.495;
      controls.minPolarAngle = 0.12;
      controls.enablePan = false;
      controls.update();

      // Lighting rig
      const hemiLight = new THREE.HemisphereLight('#fff2dc', '#2d241c', 0.72);
      scene.add(hemiLight);

      const keyLight = new THREE.DirectionalLight('#ffe4ba', 2.15);
      keyLight.position.set(5.5, 8.2, 4.2);
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 1;
      keyLight.shadow.camera.far = 20;
      keyLight.shadow.camera.left = -3.4;
      keyLight.shadow.camera.right = 3.4;
      keyLight.shadow.camera.top = 4.6;
      keyLight.shadow.camera.bottom = -1.6;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.025;
      scene.add(keyLight);

      const rimLight = new THREE.DirectionalLight('#8eb1d9', 0.95);
      rimLight.position.set(-5.2, 4.0, -4.6);
      scene.add(rimLight);

      const crystalGlowLight = new THREE.PointLight('#d88ef0', 0.45, 4.2, 1.8);
      crystalGlowLight.position.set(-0.28, 1.45, -0.15);
      scene.add(crystalGlowLight);

      const mossFillLight = new THREE.PointLight('#f5c97a', 0.25, 3.8, 1.6);
      mossFillLight.position.set(0.6, 1.9, 0.5);
      scene.add(mossFillLight);

      const rand = createSeededRandom(20261222);

      // Matte dark studio surface to ground contact shadow
      const studioFloorTex = createGrainTexture(128, '#1a1816', 6);
      studioFloorTex.repeat.set(6, 6);
      const studioFloor = new THREE.Mesh(
        new THREE.CircleGeometry(14, 64),
        new THREE.MeshStandardMaterial({
          map: studioFloorTex,
          roughness: 0.92,
          metalness: 0.04,
        })
      );
      studioFloor.rotation.x = -Math.PI / 2;
      studioFloor.position.y = -0.26;
      studioFloor.receiveShadow = true;
      scene.add(studioFloor);

      // Turned dark walnut wood coaster
      const walnutTex = createWoodTexture(256, '#50321d', '#2c190c');
      walnutTex.repeat.set(2, 1);
      const coasterProfile = [
        new THREE.Vector2(0.0, -0.26),
        new THREE.Vector2(2.08, -0.26),
        new THREE.Vector2(2.14, -0.21),
        new THREE.Vector2(2.16, -0.14),
        new THREE.Vector2(2.06, -0.02),
        new THREE.Vector2(2.02, 0.14),
        new THREE.Vector2(1.94, 0.18),
        new THREE.Vector2(1.86, 0.18),
        new THREE.Vector2(1.82, 0.09),
        new THREE.Vector2(1.70, 0.09),
        new THREE.Vector2(1.66, 0.13),
        new THREE.Vector2(0.0, 0.13),
      ];
      const coasterGeom = new THREE.LatheGeometry(coasterProfile, 64);
      const coasterMat = new THREE.MeshStandardMaterial({
        map: walnutTex,
        roughness: 0.56,
        metalness: 0.06,
      });
      const coaster = new THREE.Mesh(coasterGeom, coasterMat);
      coaster.castShadow = true;
      coaster.receiveShadow = true;
      scene.add(coaster);

      // Subtle inlaid brass ring on coaster edge
      const brassRing = new THREE.Mesh(
        new THREE.TorusGeometry(2.04, 0.018, 12, 72),
        new THREE.MeshStandardMaterial({
          color: '#c8a258',
          roughness: 0.34,
          metalness: 0.85,
        })
      );
      brassRing.rotation.x = Math.PI / 2;
      brassRing.position.y = 0.02;
      scene.add(brassRing);

      // Cutaway geological strata inside the lower rim
      const strataGroup = new THREE.Group();
      scene.add(strataGroup);

      // Layer 1: Drainage river pebble bed core
      const pebbleCore = new THREE.Mesh(
        new THREE.CylinderGeometry(1.70, 1.69, 0.22, 48),
        new THREE.MeshStandardMaterial({ color: '#45413d', roughness: 0.96 })
      );
      pebbleCore.position.y = 0.24;
      pebbleCore.receiveShadow = true;
      strataGroup.add(pebbleCore);

      // Visible rounded river pebbles around perimeter cutaway & slightly recessed bed
      const pebbleGeom = new THREE.IcosahedronGeometry(0.11, 1);
      const pebbleMat = new THREE.MeshStandardMaterial({ roughness: 0.72, metalness: 0.04 });
      const pebbleCount = 86;
      const pebbles = new THREE.InstancedMesh(pebbleGeom, pebbleMat, pebbleCount);
      pebbles.castShadow = false;
      pebbles.receiveShadow = true;
      const dummy = new THREE.Object3D();
      const pebbleColors = ['#7c746a', '#95897d', '#5c5853', '#a69a8b', '#6d6962'];
      for (let i = 0; i < pebbleCount; i++) {
        const ring = i < 64 ? 1.6 + rand() * 0.08 : rand() * 1.5;
        const a = i < 64 ? (i / 64) * Math.PI * 2 + (rand() - 0.5) * 0.14 : rand() * Math.PI * 2;
        const py = i < 64 ? 0.19 + (i % 3) * 0.068 + (rand() - 0.5) * 0.025 : 0.34;
        dummy.position.set(Math.cos(a) * ring, py, Math.sin(a) * ring);
        dummy.rotation.set(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI);
        dummy.scale.set(0.85 + rand() * 0.55, 0.45 + rand() * 0.28, 0.75 + rand() * 0.45);
        dummy.updateMatrix();
        pebbles.setMatrixAt(i, dummy.matrix);
        pebbles.setColorAt(i, new THREE.Color(pebbleColors[i % pebbleColors.length]));
      }
      pebbles.instanceMatrix.needsUpdate = true;
      if (pebbles.instanceColor) pebbles.instanceColor.needsUpdate = true;
      strataGroup.add(pebbles);

      // Layer 2: Activated charcoal
      const charcoalTex = createGrainTexture(128, '#232220', 18);
      charcoalTex.repeat.set(4, 1);
      const charcoalBand = new THREE.Mesh(
        new THREE.CylinderGeometry(1.72, 1.71, 0.12, 48),
        new THREE.MeshStandardMaterial({
          map: charcoalTex,
          roughness: 0.94,
          metalness: 0.08,
        })
      );
      charcoalBand.position.y = 0.41;
      charcoalBand.receiveShadow = true;
      strataGroup.add(charcoalBand);

      // Layer 3: Rich potting soil band
      const soilTex = createGrainTexture(128, '#402c1d', 20);
      soilTex.repeat.set(4, 1.5);
      const soilBand = new THREE.Mesh(
        new THREE.CylinderGeometry(1.73, 1.72, 0.28, 48),
        new THREE.MeshStandardMaterial({
          map: soilTex,
          roughness: 0.96,
          metalness: 0.02,
        })
      );
      soilBand.position.y = 0.61;
      soilBand.receiveShadow = true;
      strataGroup.add(soilBand);

      // Layer 4: Undulating velvety moss terrain cap
      const mossTex = createGrainTexture(256, '#4f6d31', 22);
      mossTex.repeat.set(3, 3);
      const terrainGeom = new THREE.CircleGeometry(1.725, 48);
      // Subdivide via ring-based polar grid for smooth undulating mounds
      const radialRings = 16;
      const angularSegs = 48;
      const tPositions: number[] = [0, getMossHeight(0, 0), 0];
      const tUvs: number[] = [0.5, 0.5];
      const tColors: number[] = [];
      const mossColorLow = new THREE.Color('#354f22');
      const mossColorMid = new THREE.Color('#517331');
      const mossColorHigh = new THREE.Color('#6f9142');
      const tempColor = new THREE.Color();

      tempColor.lerpColors(mossColorMid, mossColorHigh, Math.max(0, Math.min(1, (getMossHeight(0, 0) - 0.72) / 0.35)));
      tColors.push(tempColor.r, tempColor.g, tempColor.b);

      for (let rIdx = 1; rIdx <= radialRings; rIdx++) {
        const radius = (rIdx / radialRings) * 1.73;
        for (let aIdx = 0; aIdx < angularSegs; aIdx++) {
          const theta = (aIdx / angularSegs) * Math.PI * 2;
          const x = Math.cos(theta) * radius;
          const z = Math.sin(theta) * radius;
          const y = getMossHeight(x, z);
          tPositions.push(x, y, z);
          tUvs.push(0.5 + (x / 3.5), 0.5 + (z / 3.5));

          const hNorm = Math.max(0, Math.min(1, (y - 0.66) / 0.42));
          if (hNorm < 0.5) {
            tempColor.lerpColors(mossColorLow, mossColorMid, hNorm * 2);
          } else {
            tempColor.lerpColors(mossColorMid, mossColorHigh, (hNorm - 0.5) * 2);
          }
          tColors.push(tempColor.r, tempColor.g, tempColor.b);
        }
      }

      const tIndices: number[] = [];
      for (let aIdx = 0; aIdx < angularSegs; aIdx++) {
        const next = (aIdx + 1) % angularSegs;
        tIndices.push(0, 1 + next, 1 + aIdx);
      }
      for (let rIdx = 1; rIdx < radialRings; rIdx++) {
        const ringStart = 1 + (rIdx - 1) * angularSegs;
        const nextStart = 1 + rIdx * angularSegs;
        for (let aIdx = 0; aIdx < angularSegs; aIdx++) {
          const next = (aIdx + 1) % angularSegs;
          tIndices.push(ringStart + aIdx, ringStart + next, nextStart + next);
          tIndices.push(ringStart + aIdx, nextStart + next, nextStart + aIdx);
        }
      }

      terrainGeom.dispose();
      const mossTerrainGeom = new THREE.BufferGeometry();
      mossTerrainGeom.setAttribute('position', new THREE.Float32BufferAttribute(tPositions, 3));
      mossTerrainGeom.setAttribute('uv', new THREE.Float32BufferAttribute(tUvs, 2));
      mossTerrainGeom.setAttribute('color', new THREE.Float32BufferAttribute(tColors, 3));
      mossTerrainGeom.setIndex(tIndices);
      mossTerrainGeom.computeVertexNormals();

      const mossTerrain = new THREE.Mesh(
        mossTerrainGeom,
        new THREE.MeshStandardMaterial({
          map: mossTex,
          vertexColors: true,
          roughness: 0.94,
          metalness: 0.01,
        })
      );
      mossTerrain.receiveShadow = true;
      mossTerrain.castShadow = true;
      strataGroup.add(mossTerrain);

      // Soft velvety moss cushion tufts
      const tuftGeom = new THREE.SphereGeometry(0.18, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.56);
      const tuftMat = new THREE.MeshStandardMaterial({
        color: '#ffffff',
        roughness: 0.96,
        metalness: 0,
      });
      const tuftCount = 34;
      const tufts = new THREE.InstancedMesh(tuftGeom, tuftMat, tuftCount);
      tufts.receiveShadow = true;
      tufts.castShadow = true;
      const tuftPalette = ['#4b6e2e', '#5e8438', '#3e5c26', '#729443', '#527335'];
      const tuftBases: Array<{
        pos: THREE.Vector3;
        rotY: number;
        sx: number;
        sy: number;
        sz: number;
      }> = [];
      for (let i = 0; i < tuftCount; i++) {
        const r = 0.25 + rand() * 1.28;
        const a = rand() * Math.PI * 2;
        const tx = Math.cos(a) * r;
        const tz = Math.sin(a) * r;
        const ty = getMossHeight(tx, tz) - 0.035;
        const rotY = rand() * Math.PI * 2;
        const s = 0.65 + rand() * 1.15;
        const sy = 0.35 + rand() * 0.35;
        const sz = s * (0.8 + rand() * 0.35);
        tuftBases.push({ pos: new THREE.Vector3(tx, ty, tz), rotY, sx: s, sy, sz });
        dummy.position.set(tx, ty, tz);
        dummy.rotation.set(0, rotY, 0);
        dummy.scale.set(s, sy, sz);
        dummy.updateMatrix();
        tufts.setMatrixAt(i, dummy.matrix);
        tufts.setColorAt(i, new THREE.Color(tuftPalette[i % tuftPalette.length]));
      }
      tufts.instanceMatrix.needsUpdate = true;
      if (tufts.instanceColor) tufts.instanceColor.needsUpdate = true;
      strataGroup.add(tufts);

      // Small decorative stepping pebbles winding across front moss dip
      const pathStoneMat = new THREE.MeshStandardMaterial({ color: '#9c958a', roughness: 0.78 });
      const pathCoords: Array<[number, number, number]> = [
        [0.02, 1.05, 0.13],
        [-0.08, 0.80, 0.11],
        [-0.04, 0.56, 0.10],
        [0.08, 0.34, 0.09],
        [-0.12, 0.14, 0.08],
      ];
      for (const [px, pz, ps] of pathCoords) {
        const st = new THREE.Mesh(new THREE.CylinderGeometry(ps, ps * 1.12, 0.045, 9), pathStoneMat);
        st.position.set(px, getMossHeight(px, pz) + 0.012, pz);
        st.rotation.y = rand() * Math.PI;
        st.scale.set(1.0 + rand() * 0.3, 1, 0.82 + rand() * 0.25);
        st.castShadow = true;
        st.receiveShadow = true;
        strataGroup.add(st);
      }

      // Mossy granite stones flanking crystals & driftwood
      const graniteMat = new THREE.MeshStandardMaterial({ color: '#6b6d68', roughness: 0.86, metalness: 0.05 });
      const graniteConfigs: Array<[number, number, number, number, number]> = [
        [-0.58, -0.32, 0.36, 0.30, 0.28],
        [-0.22, -0.58, 0.29, 0.26, 0.24],
        [0.62, -0.26, 0.28, 0.22, 0.24],
        [0.34, 0.58, 0.22, 0.14, 0.18],
        [-0.78, 0.42, 0.20, 0.13, 0.17],
      ];
      for (const [gx, gz, sx, sy, sz] of graniteConfigs) {
        const rockGeom = new THREE.DodecahedronGeometry(1, 0);
        const rock = new THREE.Mesh(rockGeom, graniteMat);
        rock.position.set(gx, getMossHeight(gx, gz) + sy * 0.35, gz);
        rock.scale.set(sx, sy, sz);
        rock.rotation.set(rand() * 0.4, rand() * Math.PI, rand() * 0.3);
        rock.castShadow = true;
        rock.receiveShadow = true;
        strataGroup.add(rock);
      }

      // Gnarled driftwood branch
      const driftwoodTex = createWoodTexture(128, '#7c6752', '#4c3e30');
      const driftMat = new THREE.MeshStandardMaterial({
        map: driftwoodTex,
        roughness: 0.88,
        metalness: 0.02,
      });
      const mainCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0.95, getMossHeight(0.95, 0.35) + 0.02, 0.35),
        new THREE.Vector3(0.58, getMossHeight(0.58, 0.08) + 0.28, 0.08),
        new THREE.Vector3(0.24, getMossHeight(0.24, -0.22) + 0.62, -0.22),
        new THREE.Vector3(-0.08, getMossHeight(-0.08, -0.45) + 1.02, -0.45),
        new THREE.Vector3(-0.28, getMossHeight(-0.28, -0.35) + 1.28, -0.35),
      ]);
      const mainBranch = new THREE.Mesh(new THREE.TubeGeometry(mainCurve, 22, 0.068, 8, false), driftMat);
      mainBranch.castShadow = true;
      mainBranch.receiveShadow = true;
      strataGroup.add(mainBranch);

      const twigCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0.28, 1.38, -0.18),
        new THREE.Vector3(0.52, 1.62, -0.32),
        new THREE.Vector3(0.68, 1.88, -0.26),
      ]);
      const twig = new THREE.Mesh(new THREE.TubeGeometry(twigCurve, 10, 0.032, 6, false), driftMat);
      twig.castShadow = true;
      strataGroup.add(twig);

      // Translucent glowing amethyst & rose-quartz crystal clusters
      const amethystMat = new THREE.MeshPhysicalMaterial({
        color: '#a36be0',
        emissive: '#6e2db5',
        emissiveIntensity: 0.28,
        roughness: 0.16,
        metalness: 0.08,
        transparent: true,
        opacity: 0.86,
        clearcoat: 0.85,
        clearcoatRoughness: 0.1,
      });
      const roseQuartzMat = new THREE.MeshPhysicalMaterial({
        color: '#e8a2ba',
        emissive: '#b5567b',
        emissiveIntensity: 0.22,
        roughness: 0.18,
        metalness: 0.06,
        transparent: true,
        opacity: 0.84,
        clearcoat: 0.8,
        clearcoatRoughness: 0.12,
      });

      const crystalSpecs: Array<{
        x: number;
        z: number;
        r: number;
        h: number;
        rx: number;
        rz: number;
        rose?: boolean;
      }> = [
        { x: -0.36, z: -0.16, r: 0.11, h: 0.92, rx: 0.14, rz: 0.18 },
        { x: -0.20, z: -0.24, r: 0.085, h: 0.68, rx: -0.12, rz: -0.22 },
        { x: -0.49, z: -0.04, r: 0.072, h: 0.54, rx: 0.22, rz: 0.34 },
        { x: -0.28, z: -0.02, r: 0.062, h: 0.44, rx: 0.32, rz: -0.10, rose: true },
        { x: 0.48, z: -0.38, r: 0.082, h: 0.58, rx: -0.18, rz: -0.20, rose: true },
        { x: 0.60, z: -0.42, r: 0.06, h: 0.42, rx: -0.08, rz: -0.36, rose: true },
      ];
      for (const spec of crystalSpecs) {
        const mesh = new THREE.Mesh(
          createCrystalGeometry(spec.r, spec.h),
          spec.rose ? roseQuartzMat : amethystMat
        );
        mesh.position.set(spec.x, getMossHeight(spec.x, spec.z) + 0.02, spec.z);
        mesh.rotation.set(spec.rx, rand() * Math.PI, spec.rz);
        mesh.castShadow = true;
        strataGroup.add(mesh);
      }

      // Multi-frond arching ferns
      const fernGroup = new THREE.Group();
      strataGroup.add(fernGroup);
      const fernMatDark = new THREE.MeshStandardMaterial({
        color: '#3f7636',
        roughness: 0.68,
        metalness: 0.02,
        side: THREE.DoubleSide,
      });
      const fernMatBright = new THREE.MeshStandardMaterial({
        color: '#5a9442',
        roughness: 0.62,
        metalness: 0.02,
        side: THREE.DoubleSide,
      });

      const fernRosettes: Array<{ x: number; z: number; fronds: number; scale: number }> = [
        { x: -0.82, z: -0.08, fronds: 10, scale: 1.08 },
        { x: 0.72, z: 0.05, fronds: 9, scale: 0.96 },
        { x: 0.14, z: -0.78, fronds: 8, scale: 0.88 },
      ];
      const animatedFronds: Array<{ mesh: THREE.Object3D; baseRx: number; phase: number; amp: number }> = [];
      const fernRoots: THREE.Group[] = [];
      for (const rosette of fernRosettes) {
        const root = new THREE.Group();
        root.position.set(rosette.x, getMossHeight(rosette.x, rosette.z) + 0.02, rosette.z);
        fernRoots.push(root);
        for (let i = 0; i < rosette.fronds; i++) {
          const angle = (i / rosette.fronds) * Math.PI * 2 + (rand() - 0.5) * 0.25;
          const length = (0.72 + rand() * 0.34) * rosette.scale;
          const width = (0.14 + rand() * 0.05) * rosette.scale;
          const frond = new THREE.Mesh(
            createFernFrondGeometry(length, width),
            i % 2 === 0 ? fernMatBright : fernMatDark
          );
          const pivot = new THREE.Group();
          pivot.rotation.y = angle;
          const baseRx = -0.32 - rand() * 0.34;
          frond.rotation.x = baseRx;
          frond.castShadow = true;
          pivot.add(frond);
          root.add(pivot);
          animatedFronds.push({
            mesh: frond,
            baseRx,
            phase: rand() * Math.PI * 2,
            amp: 0.032 + rand() * 0.025,
          });
        }
        fernGroup.add(root);
      }

      // Tiny mushrooms with cream stems and terracotta caps
      const stemMat = new THREE.MeshStandardMaterial({ color: '#ece2cf', roughness: 0.82 });
      const capMat = new THREE.MeshStandardMaterial({ color: '#c46a4a', roughness: 0.65 });
      const capMatLight = new THREE.MeshStandardMaterial({ color: '#d4825c', roughness: 0.68 });
      const mushroomSpecs: Array<[number, number, number, number]> = [
        [0.44, 0.42, 0.20, 0.085],
        [0.54, 0.36, 0.14, 0.062],
        [0.37, 0.34, 0.11, 0.048],
        [-0.64, 0.58, 0.18, 0.078],
        [-0.55, 0.64, 0.12, 0.054],
        [-0.14, -0.78, 0.15, 0.068],
        [0.86, -0.36, 0.13, 0.058],
      ];
      for (let i = 0; i < mushroomSpecs.length; i++) {
        const [mx, mz, mh, capR] = mushroomSpecs[i];
        const mGroup = new THREE.Group();
        mGroup.position.set(mx, getMossHeight(mx, mz) - 0.01, mz);
        mGroup.rotation.set((rand() - 0.5) * 0.22, rand() * Math.PI * 2, (rand() - 0.5) * 0.22);

        const stem = new THREE.Mesh(new THREE.CylinderGeometry(capR * 0.22, capR * 0.32, mh, 8), stemMat);
        stem.position.y = mh * 0.5;
        stem.castShadow = true;
        mGroup.add(stem);

        const cap = new THREE.Mesh(
          new THREE.SphereGeometry(capR, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.58),
          i % 2 === 0 ? capMat : capMatLight
        );
        cap.position.y = mh * 0.92;
        cap.scale.y = 0.72;
        cap.castShadow = true;
        mGroup.add(cap);

        strataGroup.add(mGroup);
      }

      // Growth-unlocked sprouting mushrooms & delicate white moss buds
      const growthSprouts: Array<{ group: THREE.Group; minDay: number }> = [];
      const sproutMushroomSpecs: Array<[number, number, number, number, number]> = [
        [-0.32, 0.92, 0.14, 0.064, 3],
        [0.82, 0.44, 0.12, 0.056, 3],
        [-0.92, -0.48, 0.17, 0.074, 6],
        [0.24, 0.72, 0.11, 0.052, 6],
        [0.64, -0.68, 0.16, 0.07, 10],
        [-0.48, -0.84, 0.13, 0.06, 10],
      ];
      for (let i = 0; i < sproutMushroomSpecs.length; i++) {
        const [mx, mz, mh, capR, minDay] = sproutMushroomSpecs[i];
        const mGroup = new THREE.Group();
        mGroup.position.set(mx, getMossHeight(mx, mz) - 0.01, mz);
        mGroup.rotation.set((rand() - 0.5) * 0.22, rand() * Math.PI * 2, (rand() - 0.5) * 0.22);
        const stem = new THREE.Mesh(new THREE.CylinderGeometry(capR * 0.22, capR * 0.32, mh, 8), stemMat);
        stem.position.y = mh * 0.5;
        stem.castShadow = true;
        mGroup.add(stem);
        const cap = new THREE.Mesh(
          new THREE.SphereGeometry(capR, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.58),
          i % 2 === 0 ? capMatLight : capMat
        );
        cap.position.y = mh * 0.92;
        cap.scale.y = 0.72;
        cap.castShadow = true;
        mGroup.add(cap);
        mGroup.visible = false;
        strataGroup.add(mGroup);
        growthSprouts.push({ group: mGroup, minDay });
      }

      const budStemMat = new THREE.MeshStandardMaterial({ color: '#6b9445', roughness: 0.85 });
      const budHeadMat = new THREE.MeshStandardMaterial({
        color: '#f7f3ea',
        emissive: '#e8e2d0',
        emissiveIntensity: 0.18,
        roughness: 0.55,
      });
      const budSpecs: Array<[number, number, number]> = [
        [-0.22, 0.68, 3],
        [0.42, 0.84, 3],
        [-0.86, 0.18, 3],
        [0.95, 0.12, 6],
        [-0.64, -0.68, 6],
        [0.12, -0.52, 6],
        [-0.14, 1.12, 10],
        [0.62, 0.68, 10],
        [-0.98, 0.52, 10],
      ];
      for (const [bx, bz, minDay] of budSpecs) {
        const bGroup = new THREE.Group();
        bGroup.position.set(bx, getMossHeight(bx, bz) - 0.01, bz);
        for (let j = 0; j < 2; j++) {
          const ox = (j - 0.5) * 0.06;
          const oz = (rand() - 0.5) * 0.06;
          const h = 0.11 + rand() * 0.06;
          const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.008, h, 5), budStemMat);
          stem.position.set(ox, h * 0.5, oz);
          stem.rotation.z = (rand() - 0.5) * 0.25;
          const head = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 6), budHeadMat);
          head.position.set(ox, h, oz);
          bGroup.add(stem, head);
        }
        bGroup.visible = false;
        strataGroup.add(bGroup);
        growthSprouts.push({ group: bGroup, minDay });
      }

      let visualAgeDays = growthRef.current.ageDays;
      const applyGrowthVisuals = (days: number) => {
        const t = THREE.MathUtils.clamp((days - 1) / 29, 0, 1);
        const mossScale = THREE.MathUtils.lerp(0.78, 1.18, t);
        for (let i = 0; i < tuftBases.length; i++) {
          const tb = tuftBases[i];
          dummy.position.copy(tb.pos);
          dummy.rotation.set(0, tb.rotY, 0);
          dummy.scale.set(tb.sx * mossScale, tb.sy * mossScale, tb.sz * mossScale);
          dummy.updateMatrix();
          tufts.setMatrixAt(i, dummy.matrix);
        }
        tufts.instanceMatrix.needsUpdate = true;

        const fernH = THREE.MathUtils.lerp(0.72, 1.25, t);
        const fernXZ = THREE.MathUtils.lerp(0.84, 1.12, t);
        for (const root of fernRoots) {
          root.scale.set(fernXZ, fernH, fernXZ);
        }

        for (const sp of growthSprouts) {
          if (days < sp.minDay) {
            sp.group.visible = false;
            sp.group.scale.setScalar(0.001);
          } else {
            sp.group.visible = true;
            const localT = THREE.MathUtils.clamp((days - sp.minDay + 0.6) / 4.5, 0, 1);
            const sc = THREE.MathUtils.lerp(0.42, 1.14, localT);
            sp.group.scale.setScalar(sc);
          }
        }
      };
      applyGrowthVisuals(visualAgeDays);

      // InstancedMesh of 480 gently swaying moss/grass blades via custom ShaderMaterial
      const bladeCount = 480;
      const bladeGeom = createGrassBladeGeometry();
      const grassUniforms = {
        uTime: { value: 0 },
        uWind: { value: 1.0 },
        uLightDir: { value: new THREE.Vector3(0.55, 0.78, 0.42).normalize() },
        uLightColor: { value: new THREE.Color('#ffe8c4') },
        uAmbientColor: { value: new THREE.Color('#5a6d49') },
      };
      const bladeMat = new THREE.ShaderMaterial({
        uniforms: grassUniforms,
        side: THREE.DoubleSide,
        vertexShader: /* glsl */ `
          uniform float uTime;
          uniform float uWind;
          varying vec2 vUv;
          varying vec3 vColor;
          varying float vShade;
          void main() {
            vUv = uv;
            vColor = instanceColor;
            vec3 pos = position;
            vec4 worldOrigin = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
            float phase = worldOrigin.x * 2.4 + worldOrigin.z * 2.1;
            float sway = sin(uTime * 1.35 + phase) * 0.032 + sin(uTime * 2.4 + phase * 1.7) * 0.012;
            pos.x += sway * uv.y * uv.y * uWind;
            pos.z += sway * 0.65 * uv.y * uv.y * uWind;
            vec4 worldPos = instanceMatrix * vec4(pos, 1.0);
            vShade = 0.55 + 0.45 * uv.y;
            gl_Position = projectionMatrix * viewMatrix * worldPos;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uLightColor;
          uniform vec3 uAmbientColor;
          varying vec2 vUv;
          varying vec3 vColor;
          varying float vShade;
          void main() {
            vec3 col = vColor * mix(uAmbientColor * 0.85, uLightColor * 1.1, vUv.y * 0.75 + 0.15) * vShade;
            gl_FragColor = vec4(col, 1.0);
          }
        `,
      });
      const grassBlades = new THREE.InstancedMesh(bladeGeom, bladeMat, bladeCount);
      const bladeColors = ['#4d7c2e', '#65943c', '#3c6326', '#7ba44b', '#568536'];
      for (let i = 0; i < bladeCount; i++) {
        const r = Math.sqrt(rand()) * 1.56;
        const a = rand() * Math.PI * 2;
        const gx = Math.cos(a) * r;
        const gz = Math.sin(a) * r;
        dummy.position.set(gx, getMossHeight(gx, gz) - 0.015, gz);
        dummy.rotation.set((rand() - 0.5) * 0.25, rand() * Math.PI * 2, (rand() - 0.5) * 0.25);
        const sc = 0.65 + rand() * 1.1;
        dummy.scale.set(0.85 + rand() * 0.4, sc, 1);
        dummy.updateMatrix();
        grassBlades.setMatrixAt(i, dummy.matrix);
        grassBlades.setColorAt(i, new THREE.Color(bladeColors[i % bladeColors.length]));
      }
      grassBlades.instanceMatrix.needsUpdate = true;
      if (grassBlades.instanceColor) grassBlades.instanceColor.needsUpdate = true;
      strataGroup.add(grassBlades);

      // Group for user-dropped stones / mini crystals
      const addedGroup = new THREE.Group();
      strataGroup.add(addedGroup);
      const addedItems: AddedItem[] = [];

      // Sunny volumetric light shaft inside the dome
      const sunShaftMat = new THREE.MeshBasicMaterial({
        color: '#ffe5ad',
        transparent: true,
        opacity: 0.065,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const sunShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 1.15, 3.1, 20, 1, true), sunShaftMat);
      sunShaft.position.set(0.42, 2.05, 0.22);
      sunShaft.rotation.z = 0.34;
      sunShaft.rotation.x = -0.18;
      scene.add(sunShaft);

      // Rain streaks outside the jar
      const rainCount = 160;
      const rainPositions = new Float32Array(rainCount * 6);
      const rainData: Array<{ x: number; y: number; z: number; speed: number; len: number }> = [];
      for (let i = 0; i < rainCount; i++) {
        const rr = 2.05 + rand() * 2.6;
        const a = rand() * Math.PI * 2;
        const d = {
          x: Math.cos(a) * rr,
          y: rand() * 6.5 - 0.5,
          z: Math.sin(a) * rr,
          speed: 5.2 + rand() * 2.6,
          len: 0.32 + rand() * 0.28,
        };
        rainData.push(d);
        rainPositions[i * 6] = d.x;
        rainPositions[i * 6 + 1] = d.y;
        rainPositions[i * 6 + 2] = d.z;
        rainPositions[i * 6 + 3] = d.x + 0.04;
        rainPositions[i * 6 + 4] = d.y + d.len;
        rainPositions[i * 6 + 5] = d.z;
      }
      const rainGeom = new THREE.BufferGeometry();
      rainGeom.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
      const rainMat = new THREE.LineBasicMaterial({
        color: '#b8d4ec',
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const rainLines = new THREE.LineSegments(rainGeom, rainMat);
      scene.add(rainLines);

      // Evening fireflies drifting softly inside the dome
      const fireflyCount = 26;
      const fireflyPositions = new Float32Array(fireflyCount * 3);
      const fireflies: FireflyState[] = [];
      for (let i = 0; i < fireflyCount; i++) {
        fireflies.push({
          angle: rand() * Math.PI * 2,
          radius: 0.25 + rand() * 1.15,
          height: 1.05 + rand() * 1.65,
          speed: (0.18 + rand() * 0.28) * (rand() < 0.5 ? 1 : -1),
          phase: rand() * Math.PI * 2,
          bobAmp: 0.14 + rand() * 0.16,
        });
      }
      const fireflyGeom = new THREE.BufferGeometry();
      fireflyGeom.setAttribute('position', new THREE.BufferAttribute(fireflyPositions, 3));
      const fireflyTex = createSoftCircleTexture('rgba(255, 240, 145, 1)', 'rgba(255, 210, 90, 0)');
      const fireflyMat = new THREE.PointsMaterial({
        map: fireflyTex,
        size: 0.22,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const fireflyPoints = new THREE.Points(fireflyGeom, fireflyMat);
      scene.add(fireflyPoints);

      // Dreamy internal mist wisps (for mist weather)
      const mistWispTex = createSoftCircleTexture('rgba(222, 236, 232, 0.32)', 'rgba(222, 236, 232, 0)');
      const mistWisps: Array<{ sprite: THREE.Sprite; baseAngle: number; radius: number; y: number; speed: number }> = [];
      for (let i = 0; i < 8; i++) {
        const sp = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: mistWispTex,
            transparent: true,
            opacity: 0,
            depthWrite: false,
          })
        );
        const s = 1.6 + rand() * 1.1;
        sp.scale.set(s, s * 0.58, 1);
        scene.add(sp);
        mistWisps.push({
          sprite: sp,
          baseAngle: (i / 8) * Math.PI * 2,
          radius: 0.3 + rand() * 0.65,
          y: 1.05 + rand() * 1.15,
          speed: 0.12 + rand() * 0.14,
        });
      }

      // Bell glass dome geometry
      const domeProfile: THREE.Vector2[] = [];
      const domeSamples = 40;
      for (let i = domeSamples; i >= 0; i--) {
        const t = i / domeSamples;
        const pt = getDomeProfilePoint(t);
        domeProfile.push(new THREE.Vector2(Math.max(0.001, pt.r), pt.y));
      }
      const domeGeom = new THREE.LatheGeometry(domeProfile, 64);

      const glassMat = new THREE.MeshPhysicalMaterial({
        color: '#e5f2f4',
        transparent: true,
        opacity: 0.13,
        roughness: 0.07,
        metalness: 0.04,
        clearcoat: 1.0,
        clearcoatRoughness: 0.05,
        depthWrite: false,
        side: THREE.FrontSide,
      });
      const glassDome = new THREE.Mesh(domeGeom, glassMat);
      glassDome.renderOrder = 10;
      scene.add(glassDome);

      // Subtle fresnel rim dome for crisp hand-blown glass silhouette
      const fresnelMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uRimColor: { value: new THREE.Color('#cce8f0') },
          uIntensity: { value: 0.42 },
        },
        vertexShader: /* glsl */ `
          varying vec3 vNormalView;
          varying vec3 vViewPos;
          void main() {
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vViewPos = -mvPos.xyz;
            vNormalView = normalize(normalMatrix * normal);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uRimColor;
          uniform float uIntensity;
          varying vec3 vNormalView;
          varying vec3 vViewPos;
          void main() {
            vec3 n = normalize(vNormalView);
            vec3 v = normalize(vViewPos);
            float fresnel = pow(1.0 - max(0.0, dot(n, v)), 3.2);
            gl_FragColor = vec4(uRimColor, fresnel * uIntensity);
          }
        `,
      });
      const fresnelDome = new THREE.Mesh(domeGeom, fresnelMat);
      fresnelDome.scale.setScalar(1.003);
      fresnelDome.renderOrder = 11;
      scene.add(fresnelDome);

      // Lower thickened glass rim ring
      const glassRim = new THREE.Mesh(
        new THREE.TorusGeometry(1.78, 0.045, 14, 64),
        new THREE.MeshPhysicalMaterial({
          color: '#dceef0',
          transparent: true,
          opacity: 0.42,
          roughness: 0.1,
          metalness: 0.08,
          clearcoat: 1.0,
        })
      );
      glassRim.rotation.x = Math.PI / 2;
      glassRim.position.y = 0.16;
      glassRim.renderOrder = 12;
      scene.add(glassRim);

      // Inner condensation mist layer
      const condensationTex = createCondensationTexture();
      const condensationMat = new THREE.MeshBasicMaterial({
        map: condensationTex,
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
        side: THREE.FrontSide,
      });
      const condensationDome = new THREE.Mesh(domeGeom, condensationMat);
      condensationDome.scale.setScalar(0.992);
      condensationDome.renderOrder = 9;
      scene.add(condensationDome);

      // Cork lid knob on top of the dome
      const corkTex = createGrainTexture(128, '#b88c5e', 24);
      const corkGroup = new THREE.Group();
      const corkMat = new THREE.MeshStandardMaterial({ map: corkTex, roughness: 0.92, metalness: 0.0 });
      const corkNeck = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.27, 0.22, 24), corkMat);
      corkNeck.position.y = 3.94;
      corkNeck.castShadow = true;
      corkGroup.add(corkNeck);

      const corkCap = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.36, 0.18, 28), corkMat);
      corkCap.position.y = 4.10;
      corkCap.castShadow = true;
      corkGroup.add(corkCap);

      const corkRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.33, 0.018, 8, 28),
        new THREE.MeshStandardMaterial({ color: '#8f6c48', roughness: 0.95 })
      );
      corkRing.rotation.x = Math.PI / 2;
      corkRing.position.y = 4.02;
      corkGroup.add(corkRing);

      scene.add(corkGroup);

      // Animated sliding water droplets inside the glass dome
      const dropletCount = 88;
      const dropletGeom = new THREE.SphereGeometry(0.032, 8, 8);
      const dropletMat = new THREE.MeshPhysicalMaterial({
        color: '#eef8fc',
        transparent: true,
        opacity: 0.72,
        roughness: 0.04,
        metalness: 0.12,
        clearcoat: 1.0,
        depthWrite: false,
      });
      const dropletsMesh = new THREE.InstancedMesh(dropletGeom, dropletMat, dropletCount);
      dropletsMesh.renderOrder = 12;
      scene.add(dropletsMesh);

      const droplets: DropletState[] = [];
      for (let i = 0; i < dropletCount; i++) {
        droplets.push({
          angle: rand() * Math.PI * 2,
          t: 0.18 + rand() * 0.78,
          speed: 0.018 + rand() * 0.042,
          scale: 0.55 + rand() * 1.15,
          active: i < 24,
          fade: i < 24 ? 1 : 0,
          wobblePhase: rand() * Math.PI * 2,
        });
      }

      // Transient spray mist puffs
      const mistPuffs: MistPuff[] = [];
      const puffGeom = new THREE.PlaneGeometry(0.55, 0.55);
      const puffTex = createSoftCircleTexture('rgba(242, 249, 252, 0.55)', 'rgba(242, 249, 252, 0)');
      let sprayBoost = 0;

      const triggerMistSpray = (origin?: THREE.Vector3) => {
        sound.playMistSpray();
        sprayBoost = Math.min(1, sprayBoost + 0.65);

        // Activate additional sliding droplets
        let woke = 0;
        for (const d of droplets) {
          if (!d.active && woke < 36) {
            d.active = true;
            d.t = 0.2 + rand() * 0.55;
            d.angle = rand() * Math.PI * 2;
            d.fade = 0.2;
            woke++;
          } else if (d.active && rand() < 0.25) {
            d.speed = Math.min(0.11, d.speed + 0.025);
          }
        }

        const baseOrigin = origin ?? new THREE.Vector3(0.45, 2.35, 1.55);
        for (let i = 0; i < 14; i++) {
          const mat = new THREE.MeshBasicMaterial({
            map: puffTex,
            transparent: true,
            opacity: 0.5,
            depthWrite: false,
            side: THREE.DoubleSide,
          });
          const m = new THREE.Mesh(puffGeom, mat);
          m.position.copy(baseOrigin);
          m.position.x += (rand() - 0.5) * 0.35;
          m.position.y += (rand() - 0.5) * 0.35;
          m.position.z += (rand() - 0.5) * 0.22;
          m.renderOrder = 14;
          scene.add(m);
          mistPuffs.push({
            mesh: m,
            vel: new THREE.Vector3(
              (rand() - 0.5) * 0.85,
              0.15 + rand() * 0.4,
              (rand() - 0.5) * 0.55
            ),
            age: 0,
            life: 0.9 + rand() * 0.65,
            baseScale: 0.75 + rand() * 0.75,
          });
        }
      };

      const dropStoneOrCrystal = (point: THREE.Vector3) => {
        // Clamp cleanly inside dome
        const r = Math.hypot(point.x, point.z);
        const cx = r > 1.38 ? (point.x / r) * 1.38 : point.x;
        const cz = r > 1.38 ? (point.z / r) * 1.38 : point.z;
        const targetY = getMossHeight(cx, cz) + 0.04;

        let mesh: THREE.Object3D;
        if (rand() < 0.35) {
          const isRose = rand() < 0.5;
          const crystal = new THREE.Mesh(
            createCrystalGeometry(0.055 + rand() * 0.03, 0.26 + rand() * 0.22),
            isRose ? roseQuartzMat : amethystMat
          );
          crystal.rotation.set((rand() - 0.5) * 0.35, rand() * Math.PI * 2, (rand() - 0.5) * 0.35);
          crystal.castShadow = true;
          mesh = crystal;
        } else {
          const tone = ['#8f877d', '#6e6a64', '#a89f92', '#7a8072'][Math.floor(rand() * 4)];
          const stone = new THREE.Mesh(
            new THREE.IcosahedronGeometry(0.085 + rand() * 0.045, 1),
            new THREE.MeshStandardMaterial({ color: tone, roughness: 0.72 })
          );
          stone.scale.set(1.1 + rand() * 0.3, 0.55 + rand() * 0.25, 0.9 + rand() * 0.3);
          stone.rotation.y = rand() * Math.PI;
          stone.castShadow = true;
          stone.receiveShadow = true;
          mesh = stone;
        }

        const startY = targetY + 1.05;
        mesh.position.set(cx, startY, cz);
        addedGroup.add(mesh);
        addedItems.push({ mesh, targetY, startY, age: 0, scale: 1 });

        if (addedItems.length > 26) {
          const oldest = addedItems.shift();
          if (oldest) {
            addedGroup.remove(oldest.mesh);
            if (oldest.mesh instanceof THREE.Mesh) {
              oldest.mesh.geometry.dispose();
            }
          }
        }
        sound.playStoneTap();
      };

      // Weather lighting interpolation state
      const weatherTargets: Record<
        WeatherMode,
        {
          hemiSky: THREE.Color;
          hemiGround: THREE.Color;
          hemiInt: number;
          keyColor: THREE.Color;
          keyInt: number;
          rimColor: THREE.Color;
          rimInt: number;
          exposure: number;
          shaftOpacity: number;
          rainOpacity: number;
          fireflyOpacity: number;
          crystalGlow: number;
          mistWispOpacity: number;
          ambientGrass: THREE.Color;
          lightGrass: THREE.Color;
        }
      > = {
        sunny: {
          hemiSky: new THREE.Color('#fff2dc'),
          hemiGround: new THREE.Color('#30261d'),
          hemiInt: 0.78,
          keyColor: new THREE.Color('#ffe4b8'),
          keyInt: 2.35,
          rimColor: new THREE.Color('#9ec0e0'),
          rimInt: 0.92,
          exposure: 1.08,
          shaftOpacity: 0.075,
          rainOpacity: 0,
          fireflyOpacity: 0,
          crystalGlow: 0.25,
          mistWispOpacity: 0.04,
          ambientGrass: new THREE.Color('#5a6d49'),
          lightGrass: new THREE.Color('#ffe8c4'),
        },
        rain: {
          hemiSky: new THREE.Color('#9cb4c9'),
          hemiGround: new THREE.Color('#1f262a'),
          hemiInt: 0.68,
          keyColor: new THREE.Color('#c2d6e8'),
          keyInt: 1.25,
          rimColor: new THREE.Color('#7ca3cc'),
          rimInt: 1.15,
          exposure: 0.96,
          shaftOpacity: 0,
          rainOpacity: 0.42,
          fireflyOpacity: 0,
          crystalGlow: 0.35,
          mistWispOpacity: 0.14,
          ambientGrass: new THREE.Color('#3f5a5c'),
          lightGrass: new THREE.Color('#c6dce8'),
        },
        mist: {
          hemiSky: new THREE.Color('#d2dfdc'),
          hemiGround: new THREE.Color('#2c332d'),
          hemiInt: 0.92,
          keyColor: new THREE.Color('#e8efe8'),
          keyInt: 1.35,
          rimColor: new THREE.Color('#b6cccb'),
          rimInt: 1.08,
          exposure: 1.02,
          shaftOpacity: 0.03,
          rainOpacity: 0,
          fireflyOpacity: 0,
          crystalGlow: 0.30,
          mistWispOpacity: 0.32,
          ambientGrass: new THREE.Color('#64796c'),
          lightGrass: new THREE.Color('#e3efe7'),
        },
        evening: {
          hemiSky: new THREE.Color('#3f5482'),
          hemiGround: new THREE.Color('#171420'),
          hemiInt: 0.56,
          keyColor: new THREE.Color('#7f9fd4'),
          keyInt: 0.95,
          rimColor: new THREE.Color('#7887d8'),
          rimInt: 1.1,
          exposure: 0.94,
          shaftOpacity: 0,
          rainOpacity: 0,
          fireflyOpacity: 0.95,
          crystalGlow: 0.85,
          mistWispOpacity: 0.08,
          ambientGrass: new THREE.Color('#2c3d59'),
          lightGrass: new THREE.Color('#9ab4e8'),
        },
      };

      const applyWeatherAudio = () => {
        const w = settingsRef.current.weather;
        sound.setRainAmbience(w === 'rain' && !mutedRef.current, 0.045);
      };
      applyWeatherAudio();

      // Pointer click raycasting
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      let downX = 0;
      let downY = 0;

      const onPointerDown = (e: PointerEvent) => {
        downX = e.clientX;
        downY = e.clientY;
      };

      const onPointerUp = (e: PointerEvent) => {
        if (e.button !== 0) return;
        const dist = Math.hypot(e.clientX - downX, e.clientY - downY);
        if (dist > 6) return;

        const rect = canvas.getBoundingClientRect();
        pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);

        if (settingsRef.current.interaction === 'spray') {
          const hits = raycaster.intersectObject(glassDome, false);
          if (hits.length > 0) {
            triggerMistSpray(hits[0].point);
          } else {
            triggerMistSpray();
          }
        } else {
          const hits = raycaster.intersectObject(mossTerrain, false);
          if (hits.length > 0) {
            dropStoneOrCrystal(hits[0].point);
          }
        }
      };

      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('pointerup', onPointerUp);

      // Resize observer
      const handleResize = () => {
        resizeDioramaRenderer(renderer, camera, container.clientWidth, container.clientHeight);
      };
      handleResize();
      const resizeObserver = new ResizeObserver(handleResize);
      resizeObserver.observe(container);

      // Animation loop
      let rafId = 0;
      let lastTime = performance.now();
      let simTime = 0;

      const renderFrame = (dt: number) => {
        simTime += dt;
        const s = settingsRef.current;
        const wt = weatherTargets[s.weather];
        const lerpK = 1 - Math.exp(-dt * 3.2);

        // Smooth lighting transitions
        hemiLight.color.lerp(wt.hemiSky, lerpK);
        hemiLight.groundColor.lerp(wt.hemiGround, lerpK);
        hemiLight.intensity += (wt.hemiInt - hemiLight.intensity) * lerpK;
        keyLight.color.lerp(wt.keyColor, lerpK);
        keyLight.intensity += (wt.keyInt - keyLight.intensity) * lerpK;
        rimLight.color.lerp(wt.rimColor, lerpK);
        rimLight.intensity += (wt.rimInt - rimLight.intensity) * lerpK;
        renderer.toneMappingExposure += (wt.exposure - renderer.toneMappingExposure) * lerpK;

        sunShaftMat.opacity += (wt.shaftOpacity - sunShaftMat.opacity) * lerpK;
        rainMat.opacity += (wt.rainOpacity - rainMat.opacity) * lerpK;
        fireflyMat.opacity += (wt.fireflyOpacity - fireflyMat.opacity) * lerpK;
        amethystMat.emissiveIntensity += (wt.crystalGlow - amethystMat.emissiveIntensity) * lerpK;
        roseQuartzMat.emissiveIntensity += (wt.crystalGlow * 0.85 - roseQuartzMat.emissiveIntensity) * lerpK;
        crystalGlowLight.intensity += ((s.weather === 'evening' ? 1.15 : 0.36) - crystalGlowLight.intensity) * lerpK;
        mossFillLight.intensity += ((s.weather === 'evening' ? 0.55 : 0.22) - mossFillLight.intensity) * lerpK;

        // Grass wind shader
        grassUniforms.uTime.value = simTime;
        grassUniforms.uWind.value += ((s.weather === 'rain' ? 1.55 : 0.92) - grassUniforms.uWind.value) * lerpK;
        grassUniforms.uAmbientColor.value.lerp(wt.ambientGrass, lerpK);
        grassUniforms.uLightColor.value.lerp(wt.lightGrass, lerpK);

        // Gentle fern sway & smooth real-day growth transition
        for (const f of animatedFronds) {
          f.mesh.rotation.x = f.baseRx + Math.sin(simTime * 1.1 + f.phase) * f.amp;
        }
        const targetDays = growthRef.current.ageDays;
        if (Math.abs(targetDays - visualAgeDays) > 0.01) {
          visualAgeDays += (targetDays - visualAgeDays) * (1 - Math.exp(-dt * 4.5));
          applyGrowthVisuals(visualAgeDays);
        }

        // Condensation mist decays spray boost smoothly
        sprayBoost = Math.max(0, sprayBoost - dt * 0.085);
        const targetCond =
          Math.min(0.88, s.humidity * 0.54 + sprayBoost * 0.38 + (s.weather === 'mist' ? 0.24 : s.weather === 'rain' ? 0.14 : 0));
        condensationMat.opacity += (targetCond - condensationMat.opacity) * lerpK;
        condensationTex.offset.x = (simTime * 0.008) % 1;

        // Mist wisps
        for (let i = 0; i < mistWisps.length; i++) {
          const wisp = mistWisps[i];
          const a = wisp.baseAngle + simTime * wisp.speed;
          wisp.sprite.position.set(
            Math.cos(a) * wisp.radius,
            wisp.y + Math.sin(simTime * 0.6 + i) * 0.12,
            Math.sin(a) * wisp.radius
          );
          const m = wisp.sprite.material as THREE.SpriteMaterial;
          const targetOp = wt.mistWispOpacity + sprayBoost * 0.12;
          m.opacity += (targetOp - m.opacity) * lerpK;
        }

        // Rain streaks outside
        if (rainMat.opacity > 0.01) {
          const attr = rainGeom.getAttribute('position') as THREE.BufferAttribute;
          const arr = attr.array as Float32Array;
          for (let i = 0; i < rainCount; i++) {
            const d = rainData[i];
            d.y -= d.speed * dt;
            if (d.y < -0.3) {
              d.y = 5.8 + rand() * 1.4;
            }
            arr[i * 6] = d.x;
            arr[i * 6 + 1] = d.y;
            arr[i * 6 + 2] = d.z;
            arr[i * 6 + 3] = d.x + 0.05;
            arr[i * 6 + 4] = d.y + d.len;
            arr[i * 6 + 5] = d.z;
          }
          attr.needsUpdate = true;
        }

        // Evening fireflies
        if (fireflyMat.opacity > 0.01) {
          const attr = fireflyGeom.getAttribute('position') as THREE.BufferAttribute;
          const arr = attr.array as Float32Array;
          for (let i = 0; i < fireflyCount; i++) {
            const f = fireflies[i];
            const a = f.angle + simTime * f.speed;
            arr[i * 3] = Math.cos(a) * f.radius;
            arr[i * 3 + 1] = f.height + Math.sin(simTime * 1.4 + f.phase) * f.bobAmp;
            arr[i * 3 + 2] = Math.sin(a) * f.radius;
          }
          attr.needsUpdate = true;
        }

        // Sliding water droplets on inner curved glass dome
        const activeTarget = Math.floor(
          10 + s.humidity * 48 + (s.weather === 'rain' ? 28 : 0) + sprayBoost * 24
        );
        const speedMult = s.weather === 'rain' ? 1.55 : sprayBoost > 0.1 ? 1.4 : 0.72 + s.humidity * 0.55;
        for (let i = 0; i < dropletCount; i++) {
          const d = droplets[i];
          if (i < activeTarget) d.active = true;
          if (d.active) {
            d.fade = Math.min(1, d.fade + dt * 1.4);
            d.t += d.speed * speedMult * dt;
            if (d.t > 0.96) {
              if (i >= activeTarget && sprayBoost < 0.05) {
                d.active = false;
                d.fade = 0;
              } else {
                d.t = 0.16 + rand() * 0.14;
                d.angle = rand() * Math.PI * 2;
              }
            }
          } else {
            d.fade = Math.max(0, d.fade - dt * 0.6);
          }

          const pt = getDomeProfilePoint(d.t);
          const rr = Math.max(0.01, pt.r - 0.014);
          const wobble = Math.sin(simTime * 1.5 + d.wobblePhase) * 0.008;
          dummy.position.set(
            Math.cos(d.angle + wobble) * rr,
            pt.y,
            Math.sin(d.angle + wobble) * rr
          );
          const sVal = d.scale * d.fade;
          dummy.scale.set(sVal * 0.78, sVal * 1.32, sVal * 0.78);
          dummy.rotation.set(0, -d.angle, 0);
          dummy.updateMatrix();
          dropletsMesh.setMatrixAt(i, dummy.matrix);
        }
        dropletsMesh.instanceMatrix.needsUpdate = true;

        // Spray mist puff burst animation
        for (let i = mistPuffs.length - 1; i >= 0; i--) {
          const p = mistPuffs[i];
          p.age += dt;
          if (p.age >= p.life) {
            scene.remove(p.mesh);
            (p.mesh.material as THREE.Material).dispose();
            mistPuffs.splice(i, 1);
            continue;
          }
          const k = p.age / p.life;
          p.mesh.position.addScaledVector(p.vel, dt);
          p.mesh.lookAt(camera.position);
          const sc = p.baseScale * (0.6 + k * 1.65);
          p.mesh.scale.set(sc, sc, 1);
          (p.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - k) * 0.42;
        }

        // Bouncy drop-in for placed stones/crystals
        for (const item of addedItems) {
          if (item.age < 0.7) {
            item.age += dt;
            const k = Math.min(1, item.age / 0.42);
            const ease = k < 1 ? 1 - Math.pow(1 - k, 3) : 1;
            const bounce = k < 1 ? Math.sin(k * Math.PI * 2.5) * (1 - k) * 0.08 : 0;
            item.mesh.position.y = item.startY + (item.targetY - item.startY) * ease + Math.abs(bounce);
          }
        }

        controls.update();
        renderer.render(scene, camera);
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

      // Render one immediate frame even if paused
      renderFrame(0.016);
      if (!pausedRef.current) {
        startLoop();
      }

      sceneApiRef.current = {
        reset: () => {
          camera.position.copy(defaultCamPos);
          controls.target.copy(defaultTarget);
          controls.update();
          sprayBoost = 0;
          while (addedItems.length > 0) {
            const it = addedItems.pop();
            if (it) {
              addedGroup.remove(it.mesh);
              if (it.mesh instanceof THREE.Mesh) {
                it.mesh.geometry.dispose();
              }
            }
          }
          renderFrame(0.016);
        },
        setPaused: (p: boolean) => {
          pausedRef.current = p;
          if (p) {
            stopLoop();
            sound.setRainAmbience(false, 0);
          } else {
            applyWeatherAudio();
            startLoop();
          }
        },
        setMuted: (m: boolean) => {
          mutedRef.current = m;
          sound.setMuted(m);
          applyWeatherAudio();
        },
        captureFrame: () => captureRendererFrame(renderer, scene, camera),
        triggerAction: (key: string) => {
          if (key === 'sprayMist') {
            triggerMistSpray();
          } else if (key === 'growDay') {
            const nextBonus = growthRef.current.bonusDays + 2;
            const now = Date.now();
            const nextAge = Math.min(
              30,
              Math.max(1, 1 + Math.floor((now - growthRef.current.plantedAt) / 86400000) + nextBonus)
            );
            growthRef.current = {
              ...growthRef.current,
              bonusDays: nextBonus,
              ageDays: nextAge,
            };
            try {
              window.localStorage.setItem(BONUS_DAYS_KEY, String(nextBonus));
            } catch {
              // ignore storage errors
            }
            setAgeDays(nextAge);
            sound.playPentatonicChime(nextAge);
            if (pausedRef.current) {
              visualAgeDays = nextAge;
              applyGrowthVisuals(nextAge);
              renderFrame(0.016);
            }
          }
        },
        applyWeatherAudio,
        applyGrowth: (days: number, immediate = false) => {
          if (immediate) {
            visualAgeDays = days;
            applyGrowthVisuals(days);
          }
        },
      };

      return () => {
        stopLoop();
        sceneApiRef.current = null;
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointerup', onPointerUp);
        resizeObserver.disconnect();
        controls.dispose();
        sound.dispose();
        soundRef.current = null;
        puffGeom.dispose();
        puffTex.dispose();
        disposeThreeScene(scene, renderer);
      };
    }, []);

    return (
      <div ref={containerRef} className="relative h-full w-full overflow-hidden">
        <canvas ref={canvasRef} className="block h-full w-full cursor-pointer" />
        <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border border-emerald-200/15 bg-black/50 px-3.5 py-1.5 text-xs tracking-wide text-emerald-100/85 shadow-lg backdrop-blur-md">
          生态瓶 · 培育第 {ageDays} 天
        </div>
      </div>
    );
  }
);

TerrariumJarScene.displayName = 'TerrariumJarScene';

export default TerrariumJarScene;
