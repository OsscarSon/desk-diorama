import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { SceneHandle, SceneProps } from '../../types/scene';
import {
  createDioramaRenderer,
  createGradientBackdropTexture,
  createGrainTexture,
  disposeThreeScene,
  getRealTimeLightingSlot,
  resizeDioramaRenderer,
} from '../../utils/threeHelpers';
import { createDioramaComposer } from '../../utils/postFX';
import { createPBRMaterialMaps } from '../../utils/pbrTextures';
import { createMiniPerson, type MiniPersonHandle } from '../../utils/miniPeople';
import { DioramaSound } from '../../utils/sound';

type ColorMode = 'mediterranean' | 'coastal-white' | 'autumn-brick' | 'auto-cycle';
type ToolMode = 'build' | 'demolish';
type TimeOfDay = 'morning' | 'afternoon' | 'dusk';

interface CellData {
  x: number;
  y: number;
  z: number;
  colorIndex: number;
  placedAt: number;
  springScale: number;
  springVel: number;
  group?: THREE.Group;
  isStaggered?: boolean;
  delay?: number;
}

interface GullState {
  group: THREE.Group;
  leftWing: THREE.Mesh;
  rightWing: THREE.Mesh;
  radius: number;
  height: number;
  speed: number;
  angle: number;
  bobPhase: number;
  flapPhase: number;
  flapSpeed: number;
  centerX: number;
  centerZ: number;
}

interface BoatState {
  group: THREE.Group;
  baseX: number;
  baseZ: number;
  baseYaw: number;
  phase: number;
}

interface SavedCell {
  x: number;
  y: number;
  z: number;
  colorIndex: number;
}

interface SmokePuffSlot {
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  originX: number;
  originY: number;
  originZ: number;
  phase: number;
  speed: number;
  driftPhase: number;
  active: boolean;
}

const STORAGE_KEY = 'desk-diorama:townscaper-v1';
const PUFFS_PER_CHIMNEY = 3;
const MAX_CHIMNEY_SOURCES = 16;
const MAX_SMOKE_PUFFS = MAX_CHIMNEY_SOURCES * PUFFS_PER_CHIMNEY;

function createSmokeTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(246, 243, 238, 0.92)');
  grad.addColorStop(0.42, 'rgba(236, 233, 229, 0.48)');
  grad.addColorStop(1, 'rgba(228, 226, 224, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function sanitizeSavedCells(parsed: unknown): SavedCell[] | null {
  if (!Array.isArray(parsed) || parsed.length === 0) return null;
  const result: SavedCell[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const x = rec.x;
    const y = rec.y;
    const z = rec.z;
    const colorIndex = rec.colorIndex;
    if (
      typeof x !== 'number' || !Number.isInteger(x) || x < 0 || x >= GRID_SIZE ||
      typeof y !== 'number' || !Number.isInteger(y) || y < 0 || y >= MAX_HEIGHT ||
      typeof z !== 'number' || !Number.isInteger(z) || z < 0 || z >= GRID_SIZE ||
      typeof colorIndex !== 'number' || !Number.isInteger(colorIndex) || colorIndex < 0
    ) {
      continue;
    }
    const k = cellKey(x, y, z);
    if (seen.has(k)) continue;
    seen.add(k);
    result.push({ x, y, z, colorIndex });
  }
  return result.length > 0 ? result : null;
}

function encodeCellsToUrlSafeBase64(list: SavedCell[]): string {
  const json = JSON.stringify(list);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeCellsFromUrlSafeBase64(encoded: string): SavedCell[] | null {
  try {
    const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + '='.repeat(padLen);
    const binary = window.atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const json = new TextDecoder().decode(bytes);
    const parsed: unknown = JSON.parse(json);
    return sanitizeSavedCells(parsed);
  } catch {
    return null;
  }
}

function resolveTimeOfDay(rawTime: TimeOfDay, globalRealTime?: boolean): TimeOfDay {
  if (!globalRealTime) return rawTime;
  const slot = getRealTimeLightingSlot();
  if (slot === 'morning') return 'morning';
  if (slot === 'day') return 'afternoon';
  return 'dusk';
}

function loadSavedTown(): SavedCell[] | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return sanitizeSavedCells(parsed);
  } catch {
    return null;
  }
}

interface TimePreset {
  skyTop: string;
  skyMid: string;
  skyBottom: string;
  fogColor: string;
  fogDensity: number;
  seaDeep: string;
  seaShallow: string;
  seaHorizon: string;
  seaFoam: string;
  sunColor: string;
  sunIntensity: number;
  sunPos: [number, number, number];
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  rimColor: string;
  rimIntensity: number;
  windowEmissive: string;
  windowEmissiveIntensity: number;
  lanternEmissiveIntensity: number;
  exposure: number;
}

const GRID_SIZE = 11;
const HALF_GRID = 5;
const CELL_SIZE = 1.1;
const CELL_HEIGHT = 0.85;
const MAX_HEIGHT = 7;

const PALETTES: Record<Exclude<ColorMode, 'auto-cycle'>, string[]> = {
  mediterranean: [
    '#f2efe9', // warm cream
    '#e48a73', // coral terracotta
    '#e6b86a', // golden ochre
    '#9bc4b5', // soft seafoam mint
    '#8db4cc', // pastel sky blue
    '#e8c4b8', // dusty blush
    '#d96b52', // burnt coral
  ],
  'coastal-white': [
    '#f5f6f8', // cycladic white
    '#eceae4', // warm chalk
    '#e3e8ee', // pale mist blue
    '#d6e3ee', // soft aegean wash
    '#e6dfd5', // coastal limestone
    '#cfe0dd', // faint sea glass
    '#f0ebe3', // alabaster
  ],
  'autumn-brick': [
    '#c96f53', // rust brick
    '#a85741', // deep terracotta
    '#d49c54', // mustard ochre
    '#e3d6c3', // warm plaster
    '#8b997a', // olive sage
    '#b58367', // sienna clay
    '#d8bfa4', // sandstone
  ],
};

const ROOF_COLORS: Record<Exclude<ColorMode, 'auto-cycle'>, string> = {
  mediterranean: '#c25e42',
  'coastal-white': '#4f82ad',
  'autumn-brick': '#7a3f2f',
};

const SPIRE_CAP_COLORS: Record<Exclude<ColorMode, 'auto-cycle'>, string> = {
  mediterranean: '#68938b',
  'coastal-white': '#3a6f9c',
  'autumn-brick': '#586957',
};

const TIME_PRESETS: Record<TimeOfDay, TimePreset> = {
  morning: {
    skyTop: '#6b94a6',
    skyMid: '#9dbdc7',
    skyBottom: '#d9e5e5',
    fogColor: '#c3d5d7',
    fogDensity: 0.015,
    seaDeep: '#3f6e78',
    seaShallow: '#5d929b',
    seaHorizon: '#bdd2d4',
    seaFoam: '#eef7f7',
    sunColor: '#fff1db',
    sunIntensity: 2.15,
    sunPos: [14, 15, 10],
    hemiSky: '#c7dfe8',
    hemiGround: '#756859',
    hemiIntensity: 0.95,
    rimColor: '#9cc8d9',
    rimIntensity: 0.55,
    windowEmissive: '#ffcf86',
    windowEmissiveIntensity: 0.22,
    lanternEmissiveIntensity: 0.55,
    exposure: 1.06,
  },
  afternoon: {
    skyTop: '#4e7989',
    skyMid: '#789fa8',
    skyBottom: '#b8cdd0',
    fogColor: '#8fafb3',
    fogDensity: 0.016,
    seaDeep: '#385f69',
    seaShallow: '#4f7c84',
    seaHorizon: '#8aadb1',
    seaFoam: '#e4f0f0',
    sunColor: '#ffe7c4',
    sunIntensity: 2.35,
    sunPos: [-12, 14, 11],
    hemiSky: '#bfd5dc',
    hemiGround: '#6d5e4e',
    hemiIntensity: 0.85,
    rimColor: '#8ab7c7',
    rimIntensity: 0.55,
    windowEmissive: '#ffca78',
    windowEmissiveIntensity: 0.35,
    lanternEmissiveIntensity: 0.75,
    exposure: 1.08,
  },
  dusk: {
    skyTop: '#243a49',
    skyMid: '#435a68',
    skyBottom: '#9e7c6d',
    fogColor: '#4c5b65',
    fogDensity: 0.02,
    seaDeep: '#223e48',
    seaShallow: '#31545f',
    seaHorizon: '#63686f',
    seaFoam: '#b6cad0',
    sunColor: '#ffa773',
    sunIntensity: 1.55,
    sunPos: [-16, 6.5, 9],
    hemiSky: '#567085',
    hemiGround: '#3e332b',
    hemiIntensity: 0.58,
    rimColor: '#6992b3',
    rimIntensity: 0.65,
    windowEmissive: '#ffbe66',
    windowEmissiveIntensity: 1.85,
    lanternEmissiveIntensity: 2.45,
    exposure: 1.12,
  },
};

function cellKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

function hashCell(x: number, y: number, z: number, salt = 0): number {
  let h = (x * 374761393 + y * 668265263 + z * 2147483647 + salt * 1274126177) | 0;
  h = ((h ^ (h >> 13)) * 1274126177) | 0;
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}

function gridToWorld(gx: number, gy: number, gz: number): THREE.Vector3 {
  return new THREE.Vector3(
    (gx - HALF_GRID) * CELL_SIZE,
    gy * CELL_HEIGHT,
    (gz - HALF_GRID) * CELL_SIZE
  );
}

function createRng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function createPitchedRoofGeometry(
  width: number,
  depth: number,
  height: number
): THREE.BufferGeometry {
  const hw = width / 2;
  const hd = depth / 2;
  const geom = new THREE.BufferGeometry();

  // Ridge runs along X axis by default (length = width, slopes face +Z and -Z)
  const positions = new Float32Array([
    // Front slope (+Z)
    -hw, 0, hd,
    hw, 0, hd,
    hw, height, 0,
    -hw, 0, hd,
    hw, height, 0,
    -hw, height, 0,

    // Back slope (-Z)
    hw, 0, -hd,
    -hw, 0, -hd,
    -hw, height, 0,
    hw, 0, -hd,
    -hw, height, 0,
    hw, height, 0,

    // Right gable (+X)
    hw, 0, hd,
    hw, 0, -hd,
    hw, height, 0,

    // Left gable (-X)
    -hw, 0, -hd,
    -hw, 0, hd,
    -hw, height, 0,

    // Bottom cap
    -hw, 0, -hd,
    hw, 0, -hd,
    hw, 0, hd,
    -hw, 0, -hd,
    hw, 0, hd,
    -hw, 0, hd,
  ]);

  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.computeVertexNormals();
  return geom;
}

function createStarterTown(): Array<{ x: number; y: number; z: number; colorIndex: number }> {
  const list: Array<{ x: number; y: number; z: number; colorIndex: number }> = [];
  const added = new Set<string>();
  const add = (x: number, y: number, z: number, colorIndex: number) => {
    const k = cellKey(x, y, z);
    if (added.has(k)) return;
    if (x < 0 || x >= GRID_SIZE || z < 0 || z >= GRID_SIZE || y < 0 || y >= MAX_HEIGHT) return;
    added.add(k);
    list.push({ x, y, z, colorIndex });
  };

  // Stone seawall peninsula (y = 0)
  const baseCoords: Array<[number, number]> = [
    [3, 4], [4, 4], [5, 4], [6, 4], [7, 4],
    [3, 5], [4, 5], [5, 5], [6, 5], [7, 5], [8, 5],
    [3, 6], [4, 6], [5, 6], [6, 6], [7, 6],
    [4, 7], [5, 7], [6, 7],
    [5, 3], [6, 3],
    [2, 5],
  ];
  for (const [x, z] of baseCoords) {
    add(x, 0, z, 0);
  }

  // First story pastel houses
  add(4, 1, 4, 1); // coral
  add(5, 1, 4, 2); // ochre
  add(6, 1, 4, 0); // cream
  add(7, 1, 4, 4); // sky blue
  add(3, 1, 5, 3); // mint
  add(4, 1, 5, 0); // cream (hill core)
  add(5, 1, 5, 0); // cream bell tower base
  add(6, 1, 5, 5); // blush
  add(7, 1, 5, 2); // ochre
  add(3, 1, 6, 4); // sky blue
  add(4, 1, 6, 6); // burnt coral
  add(6, 1, 6, 1); // coral (right pier of archway)
  add(4, 1, 7, 2); // ochre waterfront
  add(5, 1, 3, 3); // mint harbor house

  // Notice (5,1,6) is intentionally empty so (5,2,6) forms a coastal archway span!

  // Second story stepped terraces + arch bridge
  add(4, 2, 4, 2); // ochre
  add(5, 2, 4, 0); // cream
  add(6, 2, 4, 3); // mint
  add(4, 2, 5, 1); // coral
  add(5, 2, 5, 0); // bell tower shaft
  add(6, 2, 5, 4); // sky blue
  add(4, 2, 6, 5); // blush (left anchor of archway)
  add(5, 2, 6, 0); // archway bridge span!
  add(6, 2, 6, 1); // coral (right anchor of archway)

  // Third story hillside cluster
  add(4, 3, 5, 2); // ochre shoulder
  add(5, 3, 5, 0); // white bell tower
  add(5, 3, 4, 1); // coral upper gable
  add(6, 3, 5, 0); // cream neighbor

  // Isolated white bell tower crowning the hill -> triggers coastal spire turret!
  add(5, 4, 5, 0);
  add(5, 5, 5, 0);

  // Cute solitary sea-stack lighthouse turret on east quay
  add(8, 1, 5, 0);
  add(8, 2, 5, 4);
  add(8, 3, 5, 0);

  return list;
}

function generateProceduralTown(seed: number): Array<{ x: number; y: number; z: number; colorIndex: number }> {
  const rng = createRng(seed);
  const list: Array<{ x: number; y: number; z: number; colorIndex: number }> = [];
  const added = new Set<string>();
  const add = (x: number, y: number, z: number, colorIndex: number) => {
    const k = cellKey(x, y, z);
    if (added.has(k)) return;
    if (x < 1 || x >= GRID_SIZE - 1 || z < 1 || z >= GRID_SIZE - 1 || y < 0 || y >= MAX_HEIGHT) return;
    added.add(k);
    list.push({ x, y, z, colorIndex });
  };

  // Pick a random slight center for the island peninsula
  const cx = 4.5 + (rng() - 0.5) * 1.4;
  const cz = 4.8 + (rng() - 0.5) * 1.2;
  const rx = 2.4 + rng() * 0.9;
  const rz = 2.0 + rng() * 0.9;

  const baseCells: Array<[number, number, number]> = [];
  for (let x = 1; x < GRID_SIZE - 1; x++) {
    for (let z = 1; z < GRID_SIZE - 1; z++) {
      const dx = (x - cx) / rx;
      const dz = (z - cz) / rz;
      const dist = Math.sqrt(dx * dx + dz * dz) + (rng() - 0.5) * 0.48;
      if (dist < 1.05) {
        add(x, 0, z, 0);
        baseCells.push([x, z, dist]);
      }
    }
  }

  // Ensure a cute dock arm sticking out
  const dockDir = Math.floor(rng() * 4);
  const dx = dockDir === 0 ? 1 : dockDir === 1 ? -1 : 0;
  const dz = dockDir === 2 ? 1 : dockDir === 3 ? -1 : 0;
  if (baseCells.length > 0) {
    baseCells.sort((a, b) => a[2] - b[2]);
    const [bx, bz] = baseCells[baseCells.length - 1];
    add(bx + dx, 0, bz + dz, 0);
  }

  // Stepped hillside houses
  for (const [x, z, dist] of baseCells) {
    if (dist > 0.92 && rng() < 0.48) continue; // leave stone quay terraces
    const maxLocal = Math.max(1, Math.min(4, Math.round(3.6 - dist * 2.5 + rng() * 1.3)));
    const mainColor = Math.floor(rng() * 7);
    for (let y = 1; y <= maxLocal; y++) {
      const cIdx = y === 1 ? mainColor : rng() < 0.4 ? mainColor : Math.floor(rng() * 7);
      add(x, y, z, cIdx);
    }
  }

  // Place a dramatic white bell tower spire on the highest core cell
  if (baseCells.length > 0) {
    const [tx, tz] = baseCells[0];
    for (let y = 1; y <= 5; y++) {
      const existing = list.find((c) => c.x === tx && c.y === y && c.z === tz);
      if (existing) {
        existing.colorIndex = 0;
      } else {
        add(tx, y, tz, 0);
      }
    }
    // Isolate top floors slightly so spire triggers cleanly
    for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (let y = 4; y <= 5; y++) {
        const idx = list.findIndex((c) => c.x === tx + nx && c.y === y && c.z === tz + nz);
        if (idx >= 0) {
          list.splice(idx, 1);
          added.delete(cellKey(tx + nx, y, tz + nz));
        }
      }
    }
  }

  // Carve one cozy archway tunnel near an edge if feasible
  for (const [x, z, dist] of baseCells) {
    if (dist > 0.35 && dist < 0.78) {
      const hasUp = added.has(cellKey(x, 2, z));
      const hasLeft = added.has(cellKey(x - 1, 1, z)) && added.has(cellKey(x + 1, 1, z));
      const hasFront = added.has(cellKey(x, 1, z - 1)) && added.has(cellKey(x, 1, z + 1));
      if (hasUp && (hasLeft || hasFront)) {
        const idx = list.findIndex((c) => c.x === x && c.y === 1 && c.z === z);
        if (idx >= 0) {
          list.splice(idx, 1);
          added.delete(cellKey(x, 1, z));
          break;
        }
      }
    }
  }

  // Optional tiny sea-stack turret off the peninsula
  const outer = baseCells[Math.floor(rng() * baseCells.length)];
  if (outer) {
    const sx = Math.max(1, Math.min(GRID_SIZE - 2, outer[0] + dx * 2));
    const sz = Math.max(1, Math.min(GRID_SIZE - 2, outer[1] + dz * 2));
    if (!added.has(cellKey(sx, 0, sz))) {
      add(sx, 0, sz, 0);
      add(sx, 1, sz, 0);
      add(sx, 2, sz, Math.floor(rng() * 5));
      add(sx, 3, sz, 0);
    }
  }

  return list;
}

const TownscaperMiniScene = forwardRef<SceneHandle, SceneProps>(
  ({ values, paused, muted, globalRealTime, onCanvasThemeChange }, ref) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    const colorModeRef = useRef<ColorMode>((values.colorMode as ColorMode) || 'mediterranean');
    const toolModeRef = useRef<ToolMode>((values.toolMode as ToolMode) || 'build');
    const timeOfDayRef = useRef<TimeOfDay>(
      resolveTimeOfDay((values.timeOfDay as TimeOfDay) || 'afternoon', globalRealTime)
    );
    const pausedRef = useRef<boolean>(paused);
    const mutedRef = useRef<boolean>(muted);

    const applyTimeRef = useRef<((mode: TimeOfDay) => void) | null>(null);
    const applyPaletteRef = useRef<((mode: ColorMode) => void) | null>(null);
    const generateTownRef = useRef<((starter?: boolean) => void) | null>(null);
    const exportStateRef = useRef<(() => string | null) | null>(null);
    const importStateRef = useRef<((encoded: string) => void) | null>(null);
    const resetCameraRef = useRef<(() => void) | null>(null);
    const setLoopPausedRef = useRef<((p: boolean) => void) | null>(null);
    const captureRef = useRef<(() => string | null) | null>(null);
    const soundRef = useRef<DioramaSound | null>(null);

    useEffect(() => {
      onCanvasThemeChange?.('dark');
    }, [onCanvasThemeChange]);

    useEffect(() => {
      const nextColor = (values.colorMode as ColorMode) || 'mediterranean';
      if (nextColor !== colorModeRef.current) {
        colorModeRef.current = nextColor;
        applyPaletteRef.current?.(nextColor);
      }
      toolModeRef.current = (values.toolMode as ToolMode) || 'build';
      const nextTime = resolveTimeOfDay(
        (values.timeOfDay as TimeOfDay) || 'afternoon',
        globalRealTime
      );
      if (nextTime !== timeOfDayRef.current) {
        timeOfDayRef.current = nextTime;
        applyTimeRef.current?.(nextTime);
      }
    }, [values.colorMode, values.toolMode, values.timeOfDay, globalRealTime]);

    useEffect(() => {
      pausedRef.current = paused;
      setLoopPausedRef.current?.(paused);
    }, [paused]);

    useEffect(() => {
      mutedRef.current = muted;
      soundRef.current?.setMuted(muted);
    }, [muted]);

    useImperativeHandle(ref, () => ({
      reset: () => {
        resetCameraRef.current?.();
        generateTownRef.current?.(true);
      },
      setPaused: (p: boolean) => {
        pausedRef.current = p;
        setLoopPausedRef.current?.(p);
      },
      setMuted: (m: boolean) => {
        mutedRef.current = m;
        soundRef.current?.setMuted(m);
      },
      captureFrame: () => captureRef.current?.() ?? null,
      triggerAction: (key: string) => {
        if (key === 'generateTown') {
          generateTownRef.current?.(false);
          soundRef.current?.playPentatonicChime(Math.floor(Math.random() * 6));
        }
      },
      exportState: () => exportStateRef.current?.() ?? null,
      importState: (encoded: string) => importStateRef.current?.(encoded),
    }));

    useEffect(() => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;

      const sound = new DioramaSound();
      sound.setMuted(mutedRef.current);
      soundRef.current = sound;

      const renderer = createDioramaRenderer(canvas, { shadows: true, exposure: 1.08 });
      const scene = new THREE.Scene();

      const width = container.clientWidth || 800;
      const height = container.clientHeight || 600;
      const camera = new THREE.PerspectiveCamera(38, width / height, 0.2, 160);
      const defaultCamPos = new THREE.Vector3(10.8, 8.8, 12.2);
      const defaultTarget = new THREE.Vector3(0, 1.35, 0);
      camera.position.copy(defaultCamPos);

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.target.copy(defaultTarget);
      controls.enableDamping = true;
      controls.dampingFactor = 0.065;
      controls.maxPolarAngle = Math.PI * 0.465;
      controls.minPolarAngle = 0.16;
      controls.minDistance = 5.5;
      controls.maxDistance = 28;
      controls.update();

      resizeDioramaRenderer(renderer, camera, width, height);
      const composer = createDioramaComposer(renderer, scene, camera, {
        strength: 0.22,
        radius: 0.4,
        threshold: 0.92,
      });
      const renderScene = () => composer.render();

      // Fog & initial sky backdrop
      const fog = new THREE.FogExp2(TIME_PRESETS[timeOfDayRef.current].fogColor, TIME_PRESETS[timeOfDayRef.current].fogDensity);
      scene.fog = fog;
      scene.background = createGradientBackdropTexture(
        TIME_PRESETS[timeOfDayRef.current].skyTop,
        TIME_PRESETS[timeOfDayRef.current].skyBottom,
        TIME_PRESETS[timeOfDayRef.current].skyMid
      );

      // Lighting rig
      const hemiLight = new THREE.HemisphereLight('#bfd5dc', '#6d5e4e', 0.85);
      scene.add(hemiLight);

      const sunLight = new THREE.DirectionalLight('#ffe7c4', 2.35);
      sunLight.position.set(-12, 14, 11);
      sunLight.castShadow = true;
      sunLight.shadow.mapSize.set(1024, 1024);
      sunLight.shadow.camera.near = 2;
      sunLight.shadow.camera.far = 42;
      const shadowExtent = 9.5;
      sunLight.shadow.camera.left = -shadowExtent;
      sunLight.shadow.camera.right = shadowExtent;
      sunLight.shadow.camera.top = shadowExtent;
      sunLight.shadow.camera.bottom = -shadowExtent;
      sunLight.shadow.bias = -0.0008;
      scene.add(sunLight);

      const rimLight = new THREE.DirectionalLight('#8ab7c7', 0.55);
      rimLight.position.set(12, 6, -12);
      scene.add(rimLight);

      // Subtle procedural plaster stucco PBR maps + grain textures
      const stuccoMaps = createPBRMaterialMaps('plaster-stucco', { repeatX: 1, repeatY: 1 });
      const plasterGrain = createGrainTexture(128, '#ffffff', 14);
      plasterGrain.repeat.set(1, 1);

      const stoneGrain = createGrainTexture(128, '#c6bfb2', 20);
      stoneGrain.repeat.set(2, 1);

      // Sea ShaderMaterial
      const seaUniforms = {
        uTime: { value: 0 },
        uDeepColor: { value: new THREE.Color(TIME_PRESETS[timeOfDayRef.current].seaDeep) },
        uShallowColor: { value: new THREE.Color(TIME_PRESETS[timeOfDayRef.current].seaShallow) },
        uHorizonColor: { value: new THREE.Color(TIME_PRESETS[timeOfDayRef.current].seaHorizon) },
        uSunColor: { value: new THREE.Color(TIME_PRESETS[timeOfDayRef.current].sunColor) },
        uSunDir: { value: new THREE.Vector3(-12, 14, 11).normalize() },
      };

      const seaMat = new THREE.ShaderMaterial({
        uniforms: seaUniforms,
        vertexShader: `
          uniform float uTime;
          varying vec3 vWorldPos;
          varying float vWave;
          void main() {
            vec3 pos = position;
            vec4 world = modelMatrix * vec4(pos, 1.0);
            float w = sin(world.x * 0.48 + uTime * 0.9) * cos(world.z * 0.42 - uTime * 0.65) * 0.045;
            w += sin(world.x * 1.1 - world.z * 0.8 + uTime * 1.4) * 0.018;
            world.y += w;
            vWorldPos = world.xyz;
            vWave = w;
            gl_Position = projectionMatrix * viewMatrix * world;
          }
        `,
        fragmentShader: `
          uniform float uTime;
          uniform vec3 uDeepColor;
          uniform vec3 uShallowColor;
          uniform vec3 uHorizonColor;
          uniform vec3 uSunColor;
          uniform vec3 uSunDir;
          varying vec3 vWorldPos;
          varying float vWave;

          void main() {
            float dist = length(vWorldPos.xz);
            float shallowMask = exp(-dist * 0.14);
            vec3 base = mix(uDeepColor, uShallowColor, shallowMask);

            // Stylized soft rippling bands
            float r1 = sin(vWorldPos.x * 2.1 + uTime * 0.85 + sin(vWorldPos.z * 1.3 - uTime * 0.4) * 1.1);
            float r2 = sin(vWorldPos.z * 2.5 - uTime * 0.72 + cos(vWorldPos.x * 1.6 + uTime * 0.55) * 0.9);
            float crest = smoothstep(0.68, 0.98, (r1 + r2) * 0.5 + vWave * 3.2);
            base = mix(base, base * 1.14 + vec3(0.06, 0.08, 0.08), crest * 0.42);

            // Gentle Fresnel horizon reflection
            vec3 viewDir = normalize(cameraPosition - vWorldPos);
            float fresnel = pow(1.0 - max(dot(viewDir, vec3(0.0, 1.0, 0.0)), 0.0), 3.0);
            base = mix(base, uHorizonColor, clamp(fresnel * 0.72, 0.0, 0.78));

            // Soft specular sun glints
            vec3 n = normalize(vec3(
              cos(vWorldPos.x * 1.8 + uTime * 0.9) * 0.06,
              1.0,
              sin(vWorldPos.z * 1.9 - uTime * 0.7) * 0.06
            ));
            vec3 halfVec = normalize(uSunDir + viewDir);
            float spec = pow(max(dot(n, halfVec), 0.0), 64.0);
            base += uSunColor * spec * 0.45;

            // Smooth distance fog fade into horizon
            float fogMix = smoothstep(14.0, 48.0, dist);
            base = mix(base, uHorizonColor, fogMix);

            gl_FragColor = vec4(base, 1.0);
          }
        `,
      });

      const seaGeo = new THREE.PlaneGeometry(110, 110, 64, 64);
      seaGeo.rotateX(-Math.PI / 2);
      const seaMesh = new THREE.Mesh(seaGeo, seaMat);
      seaMesh.position.y = -0.18;
      seaMesh.receiveShadow = true;
      scene.add(seaMesh);

      // Subtle raycast plane for placing y=0 blocks on the water grid
      const waterHitGeo = new THREE.PlaneGeometry(GRID_SIZE * CELL_SIZE, GRID_SIZE * CELL_SIZE);
      waterHitGeo.rotateX(-Math.PI / 2);
      const waterHitMat = new THREE.MeshBasicMaterial({ visible: false });
      const waterHitPlane = new THREE.Mesh(waterHitGeo, waterHitMat);
      waterHitPlane.position.y = 0;
      scene.add(waterHitPlane);

      // Faint subtle coastal grid outline when hovering (minimal architectural aesthetic)
      const gridHelper = new THREE.GridHelper(
        GRID_SIZE * CELL_SIZE,
        GRID_SIZE,
        '#d7e6e6',
        '#d7e6e6'
      );
      gridHelper.position.y = -0.14;
      const gridMats = Array.isArray(gridHelper.material)
        ? gridHelper.material
        : [gridHelper.material];
      for (const gm of gridMats) {
        gm.transparent = true;
        gm.opacity = 0.08;
        gm.depthWrite = false;
      }
      scene.add(gridHelper);

      // Shared geometries for fast rebuilds and zero GC thrashing
      const seawallBodyGeo = new THREE.BoxGeometry(CELL_SIZE * 1.01, CELL_HEIGHT * 0.92, CELL_SIZE * 1.01);
      const wallBodyGeo = new THREE.BoxGeometry(CELL_SIZE * 0.96, CELL_HEIGHT, CELL_SIZE * 0.96);
      const roofGeo = createPitchedRoofGeometry(CELL_SIZE * 1.08, CELL_SIZE * 1.08, 0.56);
      const sharedGeos = {
        seawallBody: seawallBodyGeo,
        seawallWet: new THREE.BoxGeometry(CELL_SIZE * 1.05, 0.36, CELL_SIZE * 1.05),
        seawallCap: new THREE.BoxGeometry(CELL_SIZE * 1.045, 0.11, CELL_SIZE * 1.045),
        seawallEdges: new THREE.EdgesGeometry(seawallBodyGeo),
        wallBody: wallBodyGeo,
        wallEdges: new THREE.EdgesGeometry(wallBodyGeo),
        ledge: new THREE.BoxGeometry(CELL_SIZE * 1.02, 0.065, CELL_SIZE * 1.02),
        windowFrame: new THREE.BoxGeometry(0.24, 0.34, 0.05),
        windowGlass: new THREE.BoxGeometry(0.16, 0.25, 0.03),
        windowSill: new THREE.BoxGeometry(0.28, 0.045, 0.095),
        roof: roofGeo,
        roofRidge: new THREE.BoxGeometry(CELL_SIZE * 1.12, 0.055, 0.08),
        roofEdges: new THREE.EdgesGeometry(roofGeo),
        chimney: new THREE.BoxGeometry(0.16, 0.36, 0.16),
        chimneyCap: new THREE.BoxGeometry(0.22, 0.05, 0.22),
        spireDrum: new THREE.CylinderGeometry(0.35, 0.38, 0.38, 8),
        spireLantern: new THREE.CylinderGeometry(0.23, 0.23, 0.24, 8),
        spireCone: new THREE.ConeGeometry(0.42, 1.05, 8),
        spireFinial: new THREE.SphereGeometry(0.055, 10, 8),
        stiltPillar: new THREE.CylinderGeometry(0.065, 0.075, 1.0, 8),
        archRib: new THREE.TorusGeometry(0.44, 0.06, 8, 16, Math.PI),
        bollard: new THREE.CylinderGeometry(0.045, 0.055, 0.16, 8),
        treeTrunk: new THREE.CylinderGeometry(0.025, 0.035, 0.14, 6),
        treeCanopy: new THREE.ConeGeometry(0.11, 0.38, 7),
        foamRing: new THREE.RingGeometry(CELL_SIZE * 0.56, CELL_SIZE * 0.78, 24),
        hitBox: new THREE.BoxGeometry(CELL_SIZE, CELL_HEIGHT, CELL_SIZE),
      };
      sharedGeos.foamRing.rotateX(-Math.PI / 2);

      // Shared materials
      const stoneMat = new THREE.MeshStandardMaterial({
        color: '#b8b1a3',
        map: stoneGrain,
        roughness: 0.92,
        metalness: 0.02,
      });
      const wetStoneMat = new THREE.MeshStandardMaterial({
        color: '#6e6a62',
        roughness: 0.52,
        metalness: 0.08,
      });
      const capStoneMat = new THREE.MeshStandardMaterial({
        color: '#d4cdc0',
        roughness: 0.85,
        metalness: 0.02,
      });
      const ledgeMat = new THREE.MeshStandardMaterial({
        color: '#ebe4d8',
        roughness: 0.86,
        metalness: 0.02,
      });
      const frameMat = new THREE.MeshStandardMaterial({
        color: '#6a5240',
        roughness: 0.78,
        metalness: 0.05,
      });
      const stiltMat = new THREE.MeshStandardMaterial({
        color: '#79624b',
        roughness: 0.88,
        metalness: 0.03,
      });
      const ironMat = new THREE.MeshStandardMaterial({
        color: '#343b3f',
        roughness: 0.5,
        metalness: 0.55,
      });
      const foliageMat = new THREE.MeshStandardMaterial({
        color: '#4e7351',
        roughness: 0.88,
        metalness: 0.02,
      });
      const edgeLineMat = new THREE.LineBasicMaterial({
        color: '#2e2b27',
        transparent: true,
        opacity: 0.19,
      });
      const roofEdgeMat = new THREE.LineBasicMaterial({
        color: '#3d2219',
        transparent: true,
        opacity: 0.22,
      });
      const windowGlassMat = new THREE.MeshStandardMaterial({
        color: '#3d4c55',
        emissive: new THREE.Color(TIME_PRESETS[timeOfDayRef.current].windowEmissive),
        emissiveIntensity: TIME_PRESETS[timeOfDayRef.current].windowEmissiveIntensity,
        roughness: 0.25,
        metalness: 0.15,
        toneMapped: false,
      });
      const lanternMat = new THREE.MeshStandardMaterial({
        color: '#ffe4ad',
        emissive: new THREE.Color('#ffbe66'),
        emissiveIntensity: TIME_PRESETS[timeOfDayRef.current].lanternEmissiveIntensity,
        roughness: 0.2,
        toneMapped: false,
      });
      const roofMat = new THREE.MeshStandardMaterial({
        color: ROOF_COLORS.mediterranean,
        map: plasterGrain,
        roughness: 0.78,
        metalness: 0.04,
      });
      const spireCapMat = new THREE.MeshStandardMaterial({
        color: SPIRE_CAP_COLORS.mediterranean,
        roughness: 0.55,
        metalness: 0.24,
      });
      const foamMat = new THREE.MeshBasicMaterial({
        color: TIME_PRESETS[timeOfDayRef.current].seaFoam,
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
      });
      const hitMat = new THREE.MeshBasicMaterial({ visible: false });

      const wallMats: THREE.MeshStandardMaterial[] = PALETTES.mediterranean.map(
        (hex) =>
          new THREE.MeshStandardMaterial({
            color: hex,
            map: stuccoMaps.map,
            normalMap: stuccoMaps.normalMap,
            normalScale: new THREE.Vector2(0.32, 0.32),
            roughnessMap: stuccoMaps.roughnessMap,
            roughness: 1.0,
            metalness: 0.02,
          })
      );

      // Hover preview ghost cube
      const ghostGroup = new THREE.Group();
      ghostGroup.visible = false;
      const ghostBoxGeo = new THREE.BoxGeometry(CELL_SIZE * 0.99, CELL_HEIGHT * 0.99, CELL_SIZE * 0.99);
      const ghostFillMat = new THREE.MeshBasicMaterial({
        color: '#e8f4f2',
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
      });
      const ghostWireMat = new THREE.LineBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0.82,
      });
      const ghostFill = new THREE.Mesh(ghostBoxGeo, ghostFillMat);
      const ghostWire = new THREE.LineSegments(new THREE.EdgesGeometry(ghostBoxGeo), ghostWireMat);
      ghostGroup.add(ghostFill, ghostWire);
      scene.add(ghostGroup);

      // Town container & state
      const townGroup = new THREE.Group();
      scene.add(townGroup);
      const cells = new Map<string, CellData>();
      const hitMeshes: THREE.Mesh[] = [];
      const foamRings: Array<{ mesh: THREE.Mesh; phase: number }> = [];
      let autoCycleIdx = 1;
      let townSeed = 2026;
      let simTime = 0;

      // 3 cheerful seaside townsfolk anchored dynamically on exposed walkable quay terraces (y = 0)
      interface TownsfolkSlot {
        id: string;
        handle: MiniPersonHandle;
        anchorKey: string | null;
        baseYaw: number;
      }
      const townsfolkGroup = new THREE.Group();
      scene.add(townsfolkGroup);
      const townsfolk: TownsfolkSlot[] = [
        {
          id: 'town-coral',
          handle: createMiniPerson({
            id: 'town-coral',
            pose: 'walk',
            scale: 0.4,
            outfitColor: '#e06b5c',
            pantsColor: '#3a4a5e',
            hairColor: '#3b2820',
            hairStyle: 'bob',
            scarfColor: '#f4e6cf',
            emoteColor: '#ff96a8',
          }),
          anchorKey: null,
          baseYaw: 0.55,
        },
        {
          id: 'town-sailor',
          handle: createMiniPerson({
            id: 'town-sailor',
            pose: 'stand-station',
            scale: 0.42,
            outfitColor: '#253b5e',
            pantsColor: '#e6e2d8',
            hairColor: '#231c18',
            hairStyle: 'short',
            hat: 'peaked-cap',
            hatColor: '#f4f2ec',
            scarfColor: '#c94a44',
            emoteColor: '#ffd478',
          }),
          anchorKey: null,
          baseYaw: -0.62,
        },
        {
          id: 'town-sunlit',
          handle: createMiniPerson({
            id: 'town-sunlit',
            pose: 'stand-shop',
            scale: 0.38,
            outfitColor: '#f0c44d',
            pantsColor: '#e8b63a',
            hairColor: '#5a3a22',
            hairStyle: 'ponytail',
            hat: 'straw-hat',
            hatColor: '#e8cb8e',
            prop: 'coffee',
            emoteColor: '#ffe082',
          }),
          anchorKey: null,
          baseYaw: 0.2,
        },
      ];
      for (const tf of townsfolk) {
        tf.handle.group.visible = false;
        tf.handle.group.rotation.y = tf.baseYaw;
        townsfolkGroup.add(tf.handle.group);
      }
      const SEAWALL_TOP_Y = CELL_HEIGHT * 0.94 + 0.055; // exact cap mesh top

      const reanchorTownsfolk = () => {
        const candidates: Array<{
          key: string;
          cell: CellData;
          offsetX: number;
          offsetZ: number;
          score: number;
        }> = [];
        cells.forEach((cell) => {
          if (cell.y !== 0) return;
          if (cells.has(cellKey(cell.x, 1, cell.z))) return;
          const nXPos = cells.has(cellKey(cell.x + 1, 0, cell.z));
          const nXNeg = cells.has(cellKey(cell.x - 1, 0, cell.z));
          const nZPos = cells.has(cellKey(cell.x, 0, cell.z + 1));
          const nZNeg = cells.has(cellKey(cell.x, 0, cell.z - 1));
          const neighborCount =
            (nXPos ? 1 : 0) + (nXNeg ? 1 : 0) + (nZPos ? 1 : 0) + (nZNeg ? 1 : 0);
          // Steer clear of outer corner bollards/cypress pots on exposed quay corners
          let offsetX = 0;
          let offsetZ = 0;
          if (neighborCount <= 2) {
            const bx = !nXPos ? 0.36 : !nXNeg ? -0.36 : 0;
            const bz = !nZPos ? 0.36 : !nZNeg ? -0.36 : 0;
            offsetX = -bx * 0.42;
            offsetZ = -bz * 0.42;
          }
          // Prefer sunny front-facing quay terraces
          const score = cell.z * 1.4 - Math.abs(cell.x - HALF_GRID) * 0.35 + (neighborCount <= 2 ? 0.5 : 0);
          candidates.push({
            key: cellKey(cell.x, 0, cell.z),
            cell,
            offsetX,
            offsetZ,
            score,
          });
        });

        candidates.sort((a, b) => b.score - a.score);
        const chosen: typeof candidates = [];
        const usedKeys = new Set<string>();

        // Pass 1: pick well-separated promenade terraces
        for (const c of candidates) {
          if (chosen.length >= townsfolk.length) break;
          const tooClose = chosen.some(
            (other) => Math.hypot(c.cell.x - other.cell.x, c.cell.z - other.cell.z) < 1.6
          );
          if (!tooClose) {
            chosen.push(c);
            usedKeys.add(c.key);
          }
        }
        // Pass 2: fill remaining from any other exposed quay terraces
        for (const c of candidates) {
          if (chosen.length >= townsfolk.length) break;
          if (!usedKeys.has(c.key)) {
            chosen.push(c);
            usedKeys.add(c.key);
          }
        }

        for (let i = 0; i < townsfolk.length; i++) {
          const tf = townsfolk[i];
          const pick = chosen[i];
          if (!pick) {
            tf.anchorKey = null;
            tf.handle.group.visible = false;
            continue;
          }
          tf.anchorKey = pick.key;
          const wp = gridToWorld(pick.cell.x, 0, pick.cell.z);
          tf.handle.group.position.set(
            wp.x + pick.offsetX,
            wp.y + SEAWALL_TOP_Y,
            wp.z + pick.offsetZ
          );
          tf.handle.group.rotation.y = tf.baseYaw + (hashCell(pick.cell.x, 0, pick.cell.z, 7) - 0.5) * 0.6;
          tf.handle.group.visible = pick.cell.springScale >= 0.8;
        }
      };

      // Zero-GC pooled chimney smoke puff sprites (lives outside townGroup so rebuilds never reallocate)
      const smokeGroup = new THREE.Group();
      scene.add(smokeGroup);
      const smokeTex = createSmokeTexture();
      const smokePool: SmokePuffSlot[] = [];
      for (let i = 0; i < MAX_SMOKE_PUFFS; i++) {
        const mat = new THREE.SpriteMaterial({
          map: smokeTex,
          color: '#f2efe8',
          transparent: true,
          opacity: 0,
          depthWrite: false,
        });
        const sprite = new THREE.Sprite(mat);
        sprite.visible = false;
        smokeGroup.add(sprite);
        smokePool.push({
          sprite,
          mat,
          originX: 0,
          originY: 0,
          originZ: 0,
          phase: 0,
          speed: 0.28,
          driftPhase: 0,
          active: false,
        });
      }
      const chimneyScratch = new THREE.Vector3();

      const saveTownToStorage = () => {
        try {
          const payload: SavedCell[] = [];
          cells.forEach((cell) => {
            payload.push({ x: cell.x, y: cell.y, z: cell.z, colorIndex: cell.colorIndex });
          });
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
        } catch {
          // ignore storage quota or privacy-mode errors
        }
      };

      // Ambient miniature rowboat gently bobbing near the seawall
      const boats: BoatState[] = [];
      const createRowboat = (x: number, z: number, yaw: number, hullHex: string, phase: number) => {
        const boat = new THREE.Group();
        const hullMat = new THREE.MeshStandardMaterial({ color: hullHex, roughness: 0.72 });
        const trimMat = new THREE.MeshStandardMaterial({ color: '#e9dfd1', roughness: 0.78 });
        const hull = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.14, 0.86), hullMat);
        hull.position.y = 0.04;
        hull.castShadow = true;
        boat.add(hull);

        const bow = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.34, 4), hullMat);
        bow.rotation.x = Math.PI / 2;
        bow.rotation.y = Math.PI / 4;
        bow.position.set(0, 0.05, 0.52);
        boat.add(bow);

        const seat1 = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.04, 0.12), trimMat);
        seat1.position.set(0, 0.12, 0.14);
        boat.add(seat1);

        const seat2 = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.04, 0.12), trimMat);
        seat2.position.set(0, 0.12, -0.18);
        boat.add(seat2);

        const gunwale = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.035, 0.88), trimMat);
        gunwale.position.set(0, 0.11, 0);
        boat.add(gunwale);

        boat.position.set(x, -0.14, z);
        boat.rotation.y = yaw;
        scene.add(boat);
        boats.push({ group: boat, baseX: x, baseZ: z, baseYaw: yaw, phase });
      };
      createRowboat(4.6, 3.6, 0.65, '#c95c48', 0);
      createRowboat(-4.2, 4.1, -0.5, '#f0eadf', 2.2);

      // Gentle circling white seagulls
      const gulls: GullState[] = [];
      const gullMat = new THREE.MeshBasicMaterial({ color: '#f7fafa', side: THREE.DoubleSide });
      const gullWingGeo = new THREE.BufferGeometry();
      gullWingGeo.setAttribute(
        'position',
        new THREE.BufferAttribute(
          new Float32Array([
            0, 0, 0.06,
            0.34, 0.02, -0.05,
            0, 0, -0.08,
          ]),
          3
        )
      );
      gullWingGeo.computeVertexNormals();

      for (let i = 0; i < 6; i++) {
        const g = new THREE.Group();
        const rightWing = new THREE.Mesh(gullWingGeo, gullMat);
        const leftWing = new THREE.Mesh(gullWingGeo, gullMat);
        leftWing.scale.x = -1;
        g.add(leftWing, rightWing);
        const scale = 0.72 + (i % 3) * 0.22;
        g.scale.setScalar(scale);
        scene.add(g);
        gulls.push({
          group: g,
          leftWing,
          rightWing,
          radius: 5.0 + i * 1.15,
          height: 5.6 + (i % 3) * 1.25,
          speed: (0.19 + (i % 4) * 0.045) * (i % 2 === 0 ? 1 : -1),
          angle: (i / 6) * Math.PI * 2,
          bobPhase: i * 1.4,
          flapPhase: i * 2.1,
          flapSpeed: 3.6 + (i % 3) * 0.7,
          centerX: (i % 2 === 0 ? 0.6 : -0.8),
          centerZ: (i % 3 === 0 ? -0.4 : 0.7),
        });
      }

      const clearTownObjects = () => {
        while (townGroup.children.length > 0) {
          townGroup.remove(townGroup.children[0]);
        }
        hitMeshes.length = 0;
        foamRings.length = 0;
      };

      const rebuildTownMeshes = () => {
        clearTownObjects();
        let chimneyCount = 0;

        const has = (x: number, y: number, z: number) => cells.has(cellKey(x, y, z));

        cells.forEach((cell) => {
          const { x, y, z } = cell;
          const worldPos = gridToWorld(x, y, z);

          // Exact-aligned invisible hit mesh for rock-solid clicking
          const hitMesh = new THREE.Mesh(sharedGeos.hitBox, hitMat);
          hitMesh.position.set(worldPos.x, worldPos.y + CELL_HEIGHT / 2, worldPos.z);
          hitMesh.userData = { gx: x, gy: y, gz: z };
          townGroup.add(hitMesh);
          hitMeshes.push(hitMesh);

          const group = new THREE.Group();
          group.position.set(worldPos.x, worldPos.y, worldPos.z);
          group.scale.setScalar(Math.max(0.001, cell.springScale));
          cell.group = group;

          // Subtle deterministic organic corner/yaw feel on visual block
          const microYaw = (hashCell(x, y, z, 1) - 0.5) * 0.036;
          const visual = new THREE.Group();
          visual.rotation.y = y === 0 ? microYaw * 0.35 : microYaw;
          group.add(visual);

          const nXPos = has(x + 1, y, z);
          const nXNeg = has(x - 1, y, z);
          const nZPos = has(x, y, z + 1);
          const nZNeg = has(x, y, z - 1);
          const hasAbove = has(x, y + 1, z);
          const hasBelow = y > 0 && has(x, y - 1, z);
          const neighborCount = (nXPos ? 1 : 0) + (nXNeg ? 1 : 0) + (nZPos ? 1 : 0) + (nZNeg ? 1 : 0);

          if (y === 0) {
            // Weathered stone seawall foundation with wet waterline plinth
            const body = new THREE.Mesh(sharedGeos.seawallBody, stoneMat);
            body.position.y = CELL_HEIGHT * 0.44;
            body.castShadow = true;
            body.receiveShadow = true;
            visual.add(body);

            const wet = new THREE.Mesh(sharedGeos.seawallWet, wetStoneMat);
            wet.position.y = -0.04;
            wet.receiveShadow = true;
            visual.add(wet);

            const cap = new THREE.Mesh(sharedGeos.seawallCap, capStoneMat);
            cap.position.y = CELL_HEIGHT * 0.94;
            cap.castShadow = true;
            cap.receiveShadow = true;
            visual.add(cap);

            const edges = new THREE.LineSegments(sharedGeos.seawallEdges, edgeLineMat);
            edges.position.y = CELL_HEIGHT * 0.44;
            visual.add(edges);

            // Mooring bollard on exposed outer quay corners
            if (!hasAbove && neighborCount <= 2) {
              const bx = !nXPos ? 0.36 : !nXNeg ? -0.36 : 0;
              const bz = !nZPos ? 0.36 : !nZNeg ? -0.36 : 0;
              if (hashCell(x, 0, z, 9) > 0.42) {
                const bollard = new THREE.Mesh(sharedGeos.bollard, ironMat);
                bollard.position.set(bx, CELL_HEIGHT * 0.94 + 0.1, bz);
                bollard.castShadow = true;
                visual.add(bollard);
              } else {
                // Occasional tiny Mediterranean cypress pot on stone terrace
                const trunk = new THREE.Mesh(sharedGeos.treeTrunk, stiltMat);
                trunk.position.set(bx * 0.85, CELL_HEIGHT * 0.94 + 0.08, bz * 0.85);
                const canopy = new THREE.Mesh(sharedGeos.treeCanopy, foliageMat);
                canopy.position.set(bx * 0.85, CELL_HEIGHT * 0.94 + 0.28, bz * 0.85);
                canopy.castShadow = true;
                visual.add(trunk, canopy);
              }
            }

            // Animated coastal shoreline foam ring around exposed seawalls
            if (neighborCount < 4) {
              const ring = new THREE.Mesh(sharedGeos.foamRing, foamMat);
              ring.position.set(worldPos.x, -0.155, worldPos.z);
              townGroup.add(ring);
              foamRings.push({ mesh: ring, phase: hashCell(x, 0, z, 4) * Math.PI * 2 });
            }
          } else {
            // Painted plaster house block
            const mat = wallMats[cell.colorIndex % wallMats.length];
            const body = new THREE.Mesh(sharedGeos.wallBody, mat);
            body.position.y = CELL_HEIGHT / 2;
            body.castShadow = true;
            body.receiveShadow = true;
            visual.add(body);

            const edges = new THREE.LineSegments(sharedGeos.wallEdges, edgeLineMat);
            edges.position.y = CELL_HEIGHT / 2;
            visual.add(edges);

            // Decorative floor ledge molding
            const ledge = new THREE.Mesh(sharedGeos.ledge, ledgeMat);
            ledge.position.y = CELL_HEIGHT - 0.025;
            ledge.castShadow = true;
            ledge.receiveShadow = true;
            visual.add(ledge);

            // Tiny recessed windows on exposed horizontal sides
            const addWindowsOnFace = (
              nx: number,
              nz: number,
              rotY: number,
              salt: number
            ) => {
              const offsets = hashCell(x, y, z, salt) > 0.45 ? [-0.21, 0.21] : [0];
              for (const off of offsets) {
                const winGroup = new THREE.Group();
                winGroup.rotation.y = rotY;
                const d = CELL_SIZE * 0.48;
                winGroup.position.set(
                  nx * d + (nz !== 0 ? off : 0),
                  CELL_HEIGHT * 0.5,
                  nz * d + (nx !== 0 ? off : 0)
                );

                const frame = new THREE.Mesh(sharedGeos.windowFrame, frameMat);
                frame.position.z = 0.008;
                const glass = new THREE.Mesh(sharedGeos.windowGlass, windowGlassMat);
                glass.position.z = 0.022;
                const sill = new THREE.Mesh(sharedGeos.windowSill, ledgeMat);
                sill.position.set(0, -0.175, 0.025);
                winGroup.add(frame, glass, sill);
                visual.add(winGroup);
              }
            };

            if (!nZPos) addWindowsOnFace(0, 1, 0, 11);
            if (!nZNeg) addWindowsOnFace(0, -1, Math.PI, 12);
            if (!nXPos) addWindowsOnFace(1, 0, Math.PI / 2, 13);
            if (!nXNeg) addWindowsOnFace(-1, 0, -Math.PI / 2, 14);

            // Unsupported bottom -> sprout wooden/stone stilts or arch pillar down to surface/sea
            if (!hasBelow) {
              let dropHeight = worldPos.y + 0.3;
              for (let sy = y - 1; sy >= 0; sy--) {
                if (has(x, sy, z)) {
                  dropHeight = (y - sy - 1) * CELL_HEIGHT + 0.08;
                  break;
                }
              }

              // Archway bridge ribs when adjacent cells below exist!
              const archX = has(x - 1, y - 1, z) && has(x + 1, y - 1, z);
              const archZ = has(x, y - 1, z - 1) && has(x, y - 1, z + 1);
              if (archX || archZ) {
                const arch = new THREE.Mesh(sharedGeos.archRib, ledgeMat);
                arch.position.y = -0.34;
                if (archZ && !archX) {
                  arch.rotation.y = Math.PI / 2;
                }
                arch.castShadow = true;
                visual.add(arch);
              } else {
                const stiltOffsets: Array<[number, number]> = [
                  [-0.36, -0.36],
                  [0.36, -0.36],
                  [-0.36, 0.36],
                  [0.36, 0.36],
                ];
                for (const [ox, oz] of stiltOffsets) {
                  const stilt = new THREE.Mesh(sharedGeos.stiltPillar, stiltMat);
                  stilt.scale.y = Math.max(0.2, dropHeight);
                  stilt.position.set(ox, -dropHeight / 2, oz);
                  stilt.castShadow = true;
                  visual.add(stilt);
                }
              }
            }

            // Exposed top -> coastal spire turret on isolated tall stacks OR pitched terracotta roof
            if (!hasAbove) {
              if (y >= 3 && neighborCount === 0) {
                // Pointed coastal bell-tower / lantern turret spire
                const drum = new THREE.Mesh(sharedGeos.spireDrum, ledgeMat);
                drum.position.y = CELL_HEIGHT + 0.19;
                drum.castShadow = true;
                visual.add(drum);

                const lantern = new THREE.Mesh(sharedGeos.spireLantern, lanternMat);
                lantern.position.y = CELL_HEIGHT + 0.44;
                visual.add(lantern);

                const cone = new THREE.Mesh(sharedGeos.spireCone, spireCapMat);
                cone.position.y = CELL_HEIGHT + 1.05;
                cone.castShadow = true;
                visual.add(cone);

                const finial = new THREE.Mesh(sharedGeos.spireFinial, ironMat);
                finial.position.y = CELL_HEIGHT + 1.6;
                visual.add(finial);
              } else {
                // Pitched tiled roof oriented to match horizontal neighbors
                const xNeighbors = (nXPos ? 1 : 0) + (nXNeg ? 1 : 0);
                const zNeighbors = (nZPos ? 1 : 0) + (nZNeg ? 1 : 0);
                const rotate90 = zNeighbors > xNeighbors || (zNeighbors === xNeighbors && hashCell(x, y, z, 21) > 0.5);

                const roofGroup = new THREE.Group();
                roofGroup.position.y = CELL_HEIGHT;
                if (rotate90) {
                  roofGroup.rotation.y = Math.PI / 2;
                }

                const roof = new THREE.Mesh(sharedGeos.roof, roofMat);
                roof.castShadow = true;
                roof.receiveShadow = true;
                roofGroup.add(roof);

                const ridge = new THREE.Mesh(sharedGeos.roofRidge, capStoneMat);
                ridge.position.y = 0.56;
                roofGroup.add(ridge);

                const rEdges = new THREE.LineSegments(sharedGeos.roofEdges, roofEdgeMat);
                roofGroup.add(rEdges);

                if (hashCell(x, y, z, 31) > 0.62) {
                  const chimney = new THREE.Mesh(sharedGeos.chimney, ledgeMat);
                  chimney.position.set(0.24, 0.36, -0.22);
                  chimney.castShadow = true;
                  const cCap = new THREE.Mesh(sharedGeos.chimneyCap, roofMat);
                  cCap.position.set(0.24, 0.55, -0.22);
                  roofGroup.add(chimney, cCap);

                  // Assign zero-GC pooled rising smoke puffs to this chimney tip
                  if (chimneyCount < MAX_CHIMNEY_SOURCES) {
                    const totalYaw = (rotate90 ? Math.PI / 2 : 0) + visual.rotation.y;
                    const cosY = Math.cos(totalYaw);
                    const sinY = Math.sin(totalYaw);
                    chimneyScratch.set(
                      worldPos.x + 0.24 * cosY - 0.22 * sinY,
                      worldPos.y + CELL_HEIGHT + 0.62,
                      worldPos.z - 0.24 * sinY - 0.22 * cosY
                    );
                    const baseSlot = chimneyCount * PUFFS_PER_CHIMNEY;
                    const seedBase = hashCell(x, y, z, 47);
                    for (let p = 0; p < PUFFS_PER_CHIMNEY; p++) {
                      const slot = smokePool[baseSlot + p];
                      slot.originX = chimneyScratch.x;
                      slot.originY = chimneyScratch.y;
                      slot.originZ = chimneyScratch.z;
                      slot.phase = seedBase + p / PUFFS_PER_CHIMNEY;
                      slot.speed = 0.22 + (seedBase * 0.08);
                      slot.driftPhase = seedBase * Math.PI * 2 + p * 1.4;
                      slot.active = true;
                      slot.sprite.visible = true;
                    }
                    chimneyCount++;
                  }
                }

                visual.add(roofGroup);
              }
            }
          }

          townGroup.add(group);
        });

        // Deactivate any unused pooled smoke puff slots
        for (let i = chimneyCount * PUFFS_PER_CHIMNEY; i < MAX_SMOKE_PUFFS; i++) {
          smokePool[i].active = false;
          smokePool[i].sprite.visible = false;
        }

        reanchorTownsfolk();
      };

      const applyPalette = (mode: ColorMode) => {
        const effective: Exclude<ColorMode, 'auto-cycle'> =
          mode === 'auto-cycle' ? 'mediterranean' : mode;
        const palette = PALETTES[effective];
        for (let i = 0; i < wallMats.length; i++) {
          wallMats[i].color.set(palette[i % palette.length]);
        }
        roofMat.color.set(ROOF_COLORS[effective]);
        spireCapMat.color.set(SPIRE_CAP_COLORS[effective]);
      };

      const applyTimeOfDay = (mode: TimeOfDay) => {
        const preset = TIME_PRESETS[mode];
        if (scene.background instanceof THREE.Texture) {
          scene.background.dispose();
        }
        scene.background = createGradientBackdropTexture(
          preset.skyTop,
          preset.skyBottom,
          preset.skyMid
        );
        fog.color.set(preset.fogColor);
        fog.density = preset.fogDensity;

        seaUniforms.uDeepColor.value.set(preset.seaDeep);
        seaUniforms.uShallowColor.value.set(preset.seaShallow);
        seaUniforms.uHorizonColor.value.set(preset.seaHorizon);
        seaUniforms.uSunColor.value.set(preset.sunColor);
        seaUniforms.uSunDir.value.set(...preset.sunPos).normalize();

        sunLight.color.set(preset.sunColor);
        sunLight.intensity = preset.sunIntensity;
        sunLight.position.set(...preset.sunPos);

        hemiLight.color.set(preset.hemiSky);
        hemiLight.groundColor.set(preset.hemiGround);
        hemiLight.intensity = preset.hemiIntensity;

        rimLight.color.set(preset.rimColor);
        rimLight.intensity = preset.rimIntensity;

        windowGlassMat.emissive.set(preset.windowEmissive);
        windowGlassMat.emissiveIntensity = preset.windowEmissiveIntensity;
        lanternMat.emissiveIntensity = preset.lanternEmissiveIntensity;
        foamMat.color.set(preset.seaFoam);
        renderer.toneMappingExposure = preset.exposure;
      };

      const loadTown = (starter = false, persist = true) => {
        cells.clear();
        const layout = starter
          ? createStarterTown()
          : generateProceduralTown((townSeed = (townSeed * 1664525 + 1013904223) >>> 0));

        for (const item of layout) {
          const distFromCenter = Math.hypot(item.x - HALF_GRID, item.z - HALF_GRID);
          const delay = starter ? 0 : Math.min(0.45, distFromCenter * 0.045 + item.y * 0.055);
          cells.set(cellKey(item.x, item.y, item.z), {
            x: item.x,
            y: item.y,
            z: item.z,
            colorIndex: item.colorIndex,
            placedAt: simTime,
            springScale: starter ? 1 : 0.001,
            springVel: starter ? 0 : 7.5,
            isStaggered: !starter,
            delay,
          });
        }
        rebuildTownMeshes();
        if (persist) {
          saveTownToStorage();
        }
      };

      applyPalette(colorModeRef.current);
      applyTimeOfDay(timeOfDayRef.current);
      const savedTown = loadSavedTown();
      if (savedTown) {
        cells.clear();
        for (const item of savedTown) {
          cells.set(cellKey(item.x, item.y, item.z), {
            x: item.x,
            y: item.y,
            z: item.z,
            colorIndex: item.colorIndex,
            placedAt: simTime,
            springScale: 1,
            springVel: 0,
          });
        }
        rebuildTownMeshes();
      } else {
        loadTown(true, false);
      }

      applyPaletteRef.current = applyPalette;
      applyTimeRef.current = applyTimeOfDay;
      generateTownRef.current = loadTown;
      exportStateRef.current = () => {
        try {
          const payload: SavedCell[] = [];
          cells.forEach((cell) => {
            payload.push({ x: cell.x, y: cell.y, z: cell.z, colorIndex: cell.colorIndex });
          });
          return encodeCellsToUrlSafeBase64(payload);
        } catch {
          return null;
        }
      };
      importStateRef.current = (encoded: string) => {
        const decoded = decodeCellsFromUrlSafeBase64(encoded);
        if (!decoded) return;
        cells.clear();
        for (const item of decoded) {
          cells.set(cellKey(item.x, item.y, item.z), {
            x: item.x,
            y: item.y,
            z: item.z,
            colorIndex: item.colorIndex,
            placedAt: simTime,
            springScale: pausedRef.current ? 1 : 0.12,
            springVel: pausedRef.current ? 0 : 9.5,
          });
        }
        rebuildTownMeshes();
        saveTownToStorage();
        if (pausedRef.current) {
          renderScene();
        }
      };
      resetCameraRef.current = () => {
        camera.position.copy(defaultCamPos);
        controls.target.copy(defaultTarget);
        controls.update();
      };
      captureRef.current = () => composer.captureFrame();

      // Raycasting & hover preview
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      let pointerDownX = 0;
      let pointerDownY = 0;
      let isPointerDown = false;
      let hoveredBuildCell: { x: number; y: number; z: number } | null = null;
      let hoveredDemolishCell: { x: number; y: number; z: number } | null = null;

      const pickPersonIndex = (clientX: number, clientY: number): number => {
        const rect = renderer.domElement.getBoundingClientRect();
        pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const targets = townsfolk
          .filter((tf) => tf.handle.group.visible)
          .map((tf) => tf.handle.group);
        if (targets.length === 0) return -1;
        const hits = raycaster.intersectObjects(targets, true);
        if (hits.length === 0) return -1;
        const hitObj = hits[0].object;
        if (hitObj.userData?.interactive !== 'mini-person') return -1;
        const pid = hitObj.userData.personId as string | undefined;
        return townsfolk.findIndex((tf) => tf.id === pid);
      };

      const updateHover = (clientX: number, clientY: number) => {
        if (pickPersonIndex(clientX, clientY) >= 0) {
          hoveredBuildCell = null;
          hoveredDemolishCell = null;
          ghostGroup.visible = false;
          return;
        }
        const rect = renderer.domElement.getBoundingClientRect();
        pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;

        raycaster.setFromCamera(pointer, camera);
        hoveredBuildCell = null;
        hoveredDemolishCell = null;

        const blockHits = raycaster.intersectObjects(hitMeshes, false);
        if (blockHits.length > 0) {
          const hit = blockHits[0];
          const data = hit.object.userData as { gx: number; gy: number; gz: number };
          hoveredDemolishCell = { x: data.gx, y: data.gy, z: data.gz };

          if (hit.face) {
            const nx = Math.round(hit.face.normal.x);
            const ny = Math.round(hit.face.normal.y);
            const nz = Math.round(hit.face.normal.z);
            const tx = data.gx + nx;
            const ty = data.gy + ny;
            const tz = data.gz + nz;
            if (
              tx >= 0 && tx < GRID_SIZE &&
              tz >= 0 && tz < GRID_SIZE &&
              ty >= 0 && ty < MAX_HEIGHT &&
              !cells.has(cellKey(tx, ty, tz))
            ) {
              hoveredBuildCell = { x: tx, y: ty, z: tz };
            }
          }
        } else {
          const waterHits = raycaster.intersectObject(waterHitPlane, false);
          if (waterHits.length > 0) {
            const pt = waterHits[0].point;
            const gx = Math.round(pt.x / CELL_SIZE + HALF_GRID);
            const gz = Math.round(pt.z / CELL_SIZE + HALF_GRID);
            if (
              gx >= 0 && gx < GRID_SIZE &&
              gz >= 0 && gz < GRID_SIZE &&
              !cells.has(cellKey(gx, 0, gz))
            ) {
              hoveredBuildCell = { x: gx, y: 0, z: gz };
            }
          }
        }

        const target =
          toolModeRef.current === 'demolish' ? hoveredDemolishCell : hoveredBuildCell;
        if (target) {
          const wp = gridToWorld(target.x, target.y, target.z);
          ghostGroup.position.set(wp.x, wp.y + CELL_HEIGHT / 2, wp.z);
          ghostGroup.visible = true;
          if (toolModeRef.current === 'demolish') {
            ghostFillMat.color.set('#e06353');
            ghostWireMat.color.set('#ffd2cc');
          } else {
            ghostFillMat.color.set('#e6f5f2');
            ghostWireMat.color.set('#ffffff');
          }
        } else {
          ghostGroup.visible = false;
        }
      };

      const placeBlock = (x: number, y: number, z: number) => {
        const k = cellKey(x, y, z);
        if (cells.has(k)) return;
        const colorIndex =
          y === 0
            ? 0
            : colorModeRef.current === 'auto-cycle'
            ? (autoCycleIdx = (autoCycleIdx + 1) % 7)
            : Math.floor(hashCell(x, y, z, Math.floor(simTime * 10)) * 7);

        cells.set(k, {
          x,
          y,
          z,
          colorIndex,
          placedAt: simTime,
          springScale: 0.12,
          springVel: 11.5,
        });
        rebuildTownMeshes();
        saveTownToStorage();
        sound.playWoodPop(y + x);
      };

      const removeBlock = (x: number, y: number, z: number) => {
        const k = cellKey(x, y, z);
        if (!cells.has(k)) return;
        cells.delete(k);
        rebuildTownMeshes();
        saveTownToStorage();
        sound.playStoneTap();
      };

      const onPointerMove = (e: PointerEvent) => {
        if (isPointerDown) {
          const dist = Math.hypot(e.clientX - pointerDownX, e.clientY - pointerDownY);
          if (dist > 5) ghostGroup.visible = false;
          return;
        }
        updateHover(e.clientX, e.clientY);
      };

      const onPointerDown = (e: PointerEvent) => {
        isPointerDown = true;
        pointerDownX = e.clientX;
        pointerDownY = e.clientY;
        updateHover(e.clientX, e.clientY);
      };

      const onPointerUp = (e: PointerEvent) => {
        if (!isPointerDown) return;
        isPointerDown = false;
        const dist = Math.hypot(e.clientX - pointerDownX, e.clientY - pointerDownY);
        if (dist >= 5) return; // drag orbit, not click

        if (e.button === 0) {
          const pIdx = pickPersonIndex(e.clientX, e.clientY);
          if (pIdx >= 0) {
            townsfolk[pIdx].handle.triggerReact();
            sound.playPersonGreet(pIdx);
            return;
          }
        }

        updateHover(e.clientX, e.clientY);
        if (e.button === 2) {
          if (hoveredDemolishCell) {
            removeBlock(hoveredDemolishCell.x, hoveredDemolishCell.y, hoveredDemolishCell.z);
          }
        } else if (e.button === 0) {
          if (toolModeRef.current === 'demolish') {
            if (hoveredDemolishCell) {
              removeBlock(hoveredDemolishCell.x, hoveredDemolishCell.y, hoveredDemolishCell.z);
            }
          } else if (hoveredBuildCell) {
            placeBlock(hoveredBuildCell.x, hoveredBuildCell.y, hoveredBuildCell.z);
          }
        }
        updateHover(e.clientX, e.clientY);
      };

      const onPointerLeave = () => {
        isPointerDown = false;
        ghostGroup.visible = false;
      };

      const onContextMenu = (e: MouseEvent) => {
        e.preventDefault();
      };

      const dom = renderer.domElement;
      dom.addEventListener('pointermove', onPointerMove);
      dom.addEventListener('pointerdown', onPointerDown);
      dom.addEventListener('pointerup', onPointerUp);
      dom.addEventListener('pointerleave', onPointerLeave);
      dom.addEventListener('contextmenu', onContextMenu);

      // Resize observer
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

      // Animation loop with strict pause & dt clamp
      let rafId = 0;
      let lastTime = performance.now();
      let isRunning = !pausedRef.current;

      const animate = (now: number) => {
        if (!isRunning) return;
        rafId = requestAnimationFrame(animate);

        const dt = Math.min(0.033, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;
        simTime += dt;

        seaUniforms.uTime.value = simTime;

        // Animate block spring pop-ins
        cells.forEach((cell) => {
          if (!cell.group) return;
          if (cell.isStaggered && cell.delay && simTime - cell.placedAt < cell.delay) {
            cell.group.scale.setScalar(0.001);
            return;
          }
          if (Math.abs(1 - cell.springScale) > 0.002 || Math.abs(cell.springVel) > 0.002) {
            const stiffness = 175;
            const damping = 15;
            const force = (1 - cell.springScale) * stiffness;
            cell.springVel += (force - cell.springVel * damping) * dt;
            cell.springScale = Math.max(0.01, cell.springScale + cell.springVel * dt);
            cell.group.scale.setScalar(cell.springScale);
          } else if (cell.springScale !== 1) {
            cell.springScale = 1;
            cell.springVel = 0;
            cell.group.scale.setScalar(1);
          }
        });

        // Subtle foam pulse along shoreline
        for (const f of foamRings) {
          const s = 0.96 + Math.sin(simTime * 1.6 + f.phase) * 0.075;
          f.mesh.scale.set(s, s, 1);
        }

        // Bobbing coastal rowboats
        for (const b of boats) {
          b.group.position.y = -0.13 + Math.sin(simTime * 1.45 + b.phase) * 0.032;
          b.group.rotation.z = Math.sin(simTime * 1.2 + b.phase) * 0.045;
          b.group.rotation.x = Math.cos(simTime * 1.05 + b.phase) * 0.032;
        }

        // Gentle rising chimney smoke puffs drifting in the coastal breeze
        const smokeAlphaMax = timeOfDayRef.current === 'dusk' ? 0.34 : 0.42;
        for (let i = 0; i < MAX_SMOKE_PUFFS; i++) {
          const slot = smokePool[i];
          if (!slot.active) continue;
          const t = ((simTime * slot.speed + slot.phase) % 1.0 + 1.0) % 1.0;
          const sway = Math.sin(simTime * 0.9 + slot.driftPhase) * 0.075 * t;
          slot.sprite.position.set(
            slot.originX + t * 0.44 + sway,
            slot.originY + t * 1.38,
            slot.originZ + t * 0.16 + Math.cos(simTime * 0.7 + slot.driftPhase) * 0.04 * t
          );
          const s = 0.16 + t * 0.38;
          slot.sprite.scale.set(s, s, 1);
          slot.mat.opacity = Math.sin(t * Math.PI) * smokeAlphaMax;
        }

        // Subtle warm organic window & lantern shimmer at dusk
        if (timeOfDayRef.current === 'dusk') {
          windowGlassMat.emissiveIntensity =
            TIME_PRESETS.dusk.windowEmissiveIntensity +
            Math.sin(simTime * 1.35) * 0.12 +
            Math.sin(simTime * 2.9 + 1.1) * 0.05;
          lanternMat.emissiveIntensity =
            TIME_PRESETS.dusk.lanternEmissiveIntensity +
            Math.sin(simTime * 1.8 + 0.5) * 0.18;
        }

        // Circling seagulls
        for (const g of gulls) {
          g.angle += g.speed * dt;
          const x = g.centerX + Math.cos(g.angle) * g.radius;
          const z = g.centerZ + Math.sin(g.angle) * g.radius;
          const y = g.height + Math.sin(simTime * 0.9 + g.bobPhase) * 0.28;
          g.group.position.set(x, y, z);
          g.group.rotation.y = -g.angle + (g.speed > 0 ? Math.PI : 0);
          const flap = Math.sin(simTime * g.flapSpeed + g.flapPhase) * 0.38;
          g.rightWing.rotation.z = flap;
          g.leftWing.rotation.z = -flap;
        }

        // Update townsfolk idle/react animations & sync visibility with spring pop-in
        for (const tf of townsfolk) {
          if (tf.anchorKey) {
            const anchorCell = cells.get(tf.anchorKey);
            const show = !!anchorCell && anchorCell.springScale >= 0.8;
            tf.handle.group.visible = show;
            if (show) {
              tf.handle.update(dt, simTime);
            }
          }
        }

        controls.update();
        renderScene();
      };

      const setLoopPaused = (nextPaused: boolean) => {
        if (nextPaused) {
          isRunning = false;
          if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = 0;
          }
          // Render once so paused state is crisp
          renderScene();
        } else if (!isRunning) {
          isRunning = true;
          lastTime = performance.now();
          rafId = requestAnimationFrame(animate);
        }
      };

      setLoopPausedRef.current = setLoopPaused;

      // Initial render (and start loop if not paused)
      renderScene();
      if (isRunning) {
        rafId = requestAnimationFrame(animate);
      }

      const onControlsChange = () => {
        if (!isRunning) {
          renderScene();
        }
      };
      controls.addEventListener('change', onControlsChange);

      return () => {
        isRunning = false;
        if (rafId) cancelAnimationFrame(rafId);
        ro.disconnect();
        controls.removeEventListener('change', onControlsChange);
        dom.removeEventListener('pointermove', onPointerMove);
        dom.removeEventListener('pointerdown', onPointerDown);
        dom.removeEventListener('pointerup', onPointerUp);
        dom.removeEventListener('pointerleave', onPointerLeave);
        dom.removeEventListener('contextmenu', onContextMenu);
        controls.dispose();
        sound.dispose();
        soundRef.current = null;
        applyPaletteRef.current = null;
        applyTimeRef.current = null;
        generateTownRef.current = null;
        exportStateRef.current = null;
        importStateRef.current = null;
        resetCameraRef.current = null;
        setLoopPausedRef.current = null;
        captureRef.current = null;
        for (const g of Object.values(sharedGeos)) {
          g.dispose();
        }
        stuccoMaps.dispose();
        composer.dispose();
        disposeThreeScene(scene, renderer);
      };
    }, []);

    return (
      <div
        ref={containerRef}
        className="relative h-full w-full overflow-hidden select-none"
      >
        <canvas ref={canvasRef} className="block h-full w-full cursor-pointer" />
      </div>
    );
  }
);

TownscaperMiniScene.displayName = 'TownscaperMiniScene';

export default TownscaperMiniScene;
