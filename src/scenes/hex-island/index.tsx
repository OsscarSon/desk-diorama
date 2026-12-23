import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { SceneHandle, SceneProps } from '../../types/scene';
import {
  captureRendererFrame,
  createDioramaRenderer,
  createGradientBackdropTexture,
  disposeThreeScene,
  resizeDioramaRenderer,
} from '../../utils/threeHelpers';
import { DioramaSound } from '../../utils/sound';
import { createMiniPerson, type MiniPersonHandle } from '../../utils/miniPeople';
import {
  createMiniOrangeCat,
  getCatHostScene,
  sendCatHome,
  subscribeCatHost,
} from '../../utils/wanderingCat';

type TileType = 'forest' | 'stream' | 'cottage' | 'terrace' | 'windmill' | 'firefly';
type TileSelection = 'auto' | TileType;
type ThemeId = 'autumn' | 'coastal' | 'tropical';

const ISLAND_RADIUS = 3; // 37 tiles total
const HEX_RADIUS = 1.0;
const HEX_INNER = 0.962;
const HEX_APOTHEM = HEX_RADIUS * Math.sqrt(3) * 0.5;
const TILE_HEIGHT = 0.42;
const TILE_TOP_Y = TILE_HEIGHT * 0.5;

const AXIAL_DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, 0],
  [-1, 1],
  [0, 1],
];

const AUTO_CYCLE: readonly TileType[] = [
  'cottage',
  'forest',
  'terrace',
  'stream',
  'windmill',
  'firefly',
];
const STORAGE_KEY = 'desk-diorama:hex-island-v1';

interface SavedHexIsland {
  theme?: ThemeId;
  tiles?: Record<string, TileType>;
}

function isValidTileType(value: unknown): value is TileType {
  return (
    value === 'forest' ||
    value === 'stream' ||
    value === 'cottage' ||
    value === 'terrace' ||
    value === 'windmill' ||
    value === 'firefly'
  );
}

function encodeBase64Url(str: string): string {
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64Url(encoded: string): string {
  let b64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) b64 += '=';
  return atob(b64);
}

function normalizeAngle2Pi(angle: number): number {
  const tau = Math.PI * 2;
  return ((angle % tau) + tau) % tau;
}

function angleCrossedForward(prev: number, curr: number, target: number): boolean {
  if (curr >= prev) {
    return target > prev && target <= curr;
  }
  // Wrapped across 2π -> 0
  return target > prev || target <= curr;
}

function hexRingIndex(q: number, r: number): number {
  return Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
}

function loadSavedIsland(): SavedHexIsland | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const result: SavedHexIsland = {};
    if (obj.theme === 'autumn' || obj.theme === 'coastal' || obj.theme === 'tropical') {
      result.theme = obj.theme;
    }
    if (obj.tiles && typeof obj.tiles === 'object' && !Array.isArray(obj.tiles)) {
      const tilesRecord = obj.tiles as Record<string, unknown>;
      const validTiles: Record<string, TileType> = {};
      for (const [k, v] of Object.entries(tilesRecord)) {
        if (isValidTileType(v)) {
          validTiles[k] = v;
        }
      }
      result.tiles = validTiles;
    }
    return result;
  } catch {
    return null;
  }
}

function persistIslandState(theme: ThemeId, slots: Map<string, SlotData>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const tiles: Record<string, TileType> = {};
    for (const [key, slot] of slots.entries()) {
      if (slot.type) {
        tiles[key] = slot.type;
      }
    }
    const payload: SavedHexIsland = { theme, tiles };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or privacy mode errors
  }
}

interface ThemePalette {
  id: ThemeId;
  skyTop: string;
  skyMid: string;
  skyBottom: string;
  fogHex: string;
  sunHex: string;
  sunIntensity: number;
  hemiSky: string;
  hemiGround: string;
  rimHex: string;
  waterDeep: string;
  waterShallow: string;
  waterSun: string;
  waterFoam: string;
  cliffMain: string;
  cliffDark: string;
  slotBase: string;
  slotRim: string;
  slotEmptyTop: string;
  grass: string;
  grassAlt: string;
  stone: string;
  stoneDark: string;
  streamWater: string;
  bank: string;
  wood: string;
  treePalette: readonly string[];
  trunk: string;
  wall: string;
  wallAlt: string;
  roof: string;
  roofAlt: string;
  windowGlow: string;
  terraceTops: readonly string[];
  terraceWall: string;
  terraceWet: boolean;
  cursorColor: string;
  lilyPad: string;
  lotus: string;
  birdColor: string;
}

const THEMES: Record<ThemeId, ThemePalette> = {
  autumn: {
    id: 'autumn',
    skyTop: '#242936',
    skyMid: '#5c4b45',
    skyBottom: '#1c2029',
    fogHex: '#2f2d34',
    sunHex: '#ffd8a3',
    sunIntensity: 2.35,
    hemiSky: '#d4c3b4',
    hemiGround: '#3d332c',
    rimHex: '#84a2bf',
    waterDeep: '#233b47',
    waterShallow: '#486870',
    waterSun: '#f5cc8b',
    waterFoam: '#d9cbb8',
    cliffMain: '#524b47',
    cliffDark: '#353130',
    slotBase: '#45403d',
    slotRim: '#6e655c',
    slotEmptyTop: '#56504b',
    grass: '#888f4c',
    grassAlt: '#777e41',
    stone: '#8a8279',
    stoneDark: '#59524b',
    streamWater: '#4a8e9c',
    bank: '#9e8e74',
    wood: '#6b472b',
    treePalette: ['#c95b2b', '#de8a2f', '#a83c2a', '#4f6841'],
    trunk: '#4a3324',
    wall: '#efe3cf',
    wallAlt: '#e3d0b5',
    roof: '#9e4431',
    roofAlt: '#4f5561',
    windowGlow: '#ffcb73',
    terraceTops: ['#d9a843', '#c89235', '#e4ba59'],
    terraceWall: '#6e523a',
    terraceWet: false,
    cursorColor: '#ffe0a3',
    lilyPad: '#597546',
    lotus: '#f0b8b0',
    birdColor: '#e8d8c5',
  },
  coastal: {
    id: 'coastal',
    skyTop: '#1c3252',
    skyMid: '#4c7ca8',
    skyBottom: '#162740',
    fogHex: '#2f5070',
    sunHex: '#fff1d1',
    sunIntensity: 2.55,
    hemiSky: '#c7e3ff',
    hemiGround: '#594e3f',
    rimHex: '#8ec7eb',
    waterDeep: '#18547a',
    waterShallow: '#3d99bd',
    waterSun: '#fff2cc',
    waterFoam: '#e4f2f7',
    cliffMain: '#a69d8f',
    cliffDark: '#6b645a',
    slotBase: '#7c756b',
    slotRim: '#cfc7b8',
    slotEmptyTop: '#9c9589',
    grass: '#8f9e60',
    grassAlt: '#7e8f53',
    stone: '#d8d2c6',
    stoneDark: '#8c867b',
    streamWater: '#349ec2',
    bank: '#ded4c1',
    wood: '#7d5a3b',
    treePalette: ['#426947', '#537d4f', '#35543c', '#6c8754'],
    trunk: '#5c4431',
    wall: '#f7f5f0',
    wallAlt: '#ebe6dc',
    roof: '#275ea8',
    roofAlt: '#3b79c7',
    windowGlow: '#ffd485',
    terraceTops: ['#e2cfa1', '#d6be86', '#eadba9'],
    terraceWall: '#bfb4a0',
    terraceWet: false,
    cursorColor: '#a8e3ff',
    lilyPad: '#588260',
    lotus: '#fff0eb',
    birdColor: '#f5f2eb',
  },
  tropical: {
    id: 'tropical',
    skyTop: '#162b2d',
    skyMid: '#37665e',
    skyBottom: '#102022',
    fogHex: '#244542',
    sunHex: '#ffebd0',
    sunIntensity: 2.3,
    hemiSky: '#b7e6d8',
    hemiGround: '#2d3b2c',
    rimHex: '#6dd1bd',
    waterDeep: '#0f575a',
    waterShallow: '#2d9e93',
    waterSun: '#e4f7cf',
    waterFoam: '#c7ebe2',
    cliffMain: '#475249',
    cliffDark: '#2c362e',
    slotBase: '#3c473e',
    slotRim: '#62735f',
    slotEmptyTop: '#4c594b',
    grass: '#3b7a42',
    grassAlt: '#2e6635',
    stone: '#6b756c',
    stoneDark: '#424a44',
    streamWater: '#2bb0a5',
    bank: '#7a7054',
    wood: '#614126',
    treePalette: ['#1f6e3c', '#2e8a4a', '#48a156', '#185430'],
    trunk: '#523b26',
    wall: '#9e7149',
    wallAlt: '#825836',
    roof: '#b58d4e',
    roofAlt: '#8f6934',
    windowGlow: '#ffc966',
    terraceTops: ['#54b072', '#3d9973', '#6bc478'],
    terraceWall: '#4d5c45',
    terraceWet: true,
    cursorColor: '#9cf5d5',
    lilyPad: '#2c7a49',
    lotus: '#f7c1d1',
    birdColor: '#e6f5ee',
  },
};

function axialKey(q: number, r: number): string {
  return `${q},${r}`;
}

function axialToWorld(q: number, r: number): { x: number; z: number } {
  return {
    x: HEX_RADIUS * Math.sqrt(3) * (q + r * 0.5),
    z: HEX_RADIUS * 1.5 * r,
  };
}

function dirAngle(dq: number, dr: number): number {
  const dx = Math.sqrt(3) * (dq + dr * 0.5);
  const dz = 1.5 * dr;
  return Math.atan2(dz, dx);
}

function seededRand(seed: number): () => number {
  let s = Math.abs(Math.floor(seed * 9301 + 49297)) % 233280;
  return () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
}

function parseTheme(v: unknown): ThemeId {
  if (v === 'coastal' || v === 'tropical' || v === 'autumn') return v;
  return 'autumn';
}

function parseTileType(v: unknown): TileSelection {
  if (
    v === 'forest' ||
    v === 'stream' ||
    v === 'cottage' ||
    v === 'terrace' ||
    v === 'windmill' ||
    v === 'firefly' ||
    v === 'auto'
  ) {
    return v;
  }
  return 'auto';
}

function parseBpm(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) {
    return Math.max(70, Math.min(140, v));
  }
  return 104;
}

function disposeGroupContents(group: THREE.Group): void {
  const geoms = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry && mesh.geometry instanceof THREE.BufferGeometry) {
      geoms.add(mesh.geometry);
    }
    if (mesh.material) {
      if (Array.isArray(mesh.material)) {
        for (const m of mesh.material) mats.add(m);
      } else {
        mats.add(mesh.material);
      }
    }
  });
  for (const g of geoms) g.dispose();
  for (const m of mats) m.dispose();
  while (group.children.length > 0) {
    group.remove(group.children[0]);
  }
}

interface SmokePuff {
  mesh: THREE.Mesh;
  baseY: number;
  baseX: number;
  baseZ: number;
  phase: number;
}

interface FireflyOrb {
  mesh: THREE.Mesh;
  radius: number;
  baseY: number;
  speed: number;
  phase: number;
}

interface BuiltTile {
  group: THREE.Group;
  smokePuffs: SmokePuff[];
  rotors?: THREE.Object3D[];
  fireflies?: FireflyOrb[];
}

function makeHexTopBase(
  palette: ThemePalette,
  topColor: string,
  height = TILE_HEIGHT
): THREE.Group {
  const g = new THREE.Group();
  const baseMat = new THREE.MeshStandardMaterial({
    color: palette.stoneDark,
    roughness: 0.9,
    metalness: 0.04,
  });
  const topMat = new THREE.MeshStandardMaterial({
    color: topColor,
    roughness: 0.88,
    metalness: 0.02,
  });

  const rim = new THREE.Mesh(
    new THREE.CylinderGeometry(HEX_INNER, HEX_INNER * 0.94, height * 0.8, 6),
    baseMat
  );
  rim.position.y = -height * 0.1;
  rim.castShadow = true;
  rim.receiveShadow = true;
  g.add(rim);

  const cap = new THREE.Mesh(
    new THREE.CylinderGeometry(HEX_INNER * 0.985, HEX_INNER, height * 0.28, 6),
    topMat
  );
  cap.position.y = height * 0.36;
  cap.castShadow = true;
  cap.receiveShadow = true;
  g.add(cap);

  return g;
}

function buildForestTile(
  palette: ThemePalette,
  seed: number
): BuiltTile {
  const group = new THREE.Group();
  const rand = seededRand(seed);
  group.add(makeHexTopBase(palette, rand() > 0.5 ? palette.grass : palette.grassAlt));

  const trunkMat = new THREE.MeshStandardMaterial({
    color: palette.trunk,
    roughness: 0.94,
  });

  const treeCount = 4 + Math.floor(rand() * 2);
  for (let i = 0; i < treeCount; i++) {
    const angle = (i / treeCount) * Math.PI * 2 + (rand() - 0.5) * 0.45;
    const dist = i === 0 ? rand() * 0.12 : 0.3 + rand() * 0.28;
    const tx = Math.cos(angle) * dist;
    const tz = Math.sin(angle) * dist;
    const scale = 0.78 + rand() * 0.44;
    const foliageHex =
      palette.treePalette[Math.floor(rand() * palette.treePalette.length)];
    const folMat = new THREE.MeshStandardMaterial({
      color: foliageHex,
      roughness: 0.88,
      metalness: 0.02,
    });

    if (palette.id === 'tropical') {
      // Graceful arched palm tree
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(tx, TILE_TOP_Y, tz),
        new THREE.Vector3(tx + Math.cos(angle) * 0.09, TILE_TOP_Y + 0.34 * scale, tz + Math.sin(angle) * 0.09),
        new THREE.Vector3(tx + Math.cos(angle) * 0.18, TILE_TOP_Y + 0.68 * scale, tz + Math.sin(angle) * 0.18),
      ]);
      const trunk = new THREE.Mesh(
        new THREE.TubeGeometry(curve, 8, 0.036 * scale, 6, false),
        trunkMat
      );
      trunk.castShadow = true;
      group.add(trunk);

      const top = curve.getPoint(1);
      for (let f = 0; f < 5; f++) {
        const fa = (f / 5) * Math.PI * 2 + rand() * 0.4;
        const frond = new THREE.Mesh(
          new THREE.ConeGeometry(0.08 * scale, 0.38 * scale, 4),
          folMat
        );
        frond.scale.set(1.0, 1.0, 0.28);
        frond.position.set(
          top.x + Math.cos(fa) * 0.14 * scale,
          top.y - 0.02,
          top.z + Math.sin(fa) * 0.14 * scale
        );
        frond.rotation.order = 'YXZ';
        frond.rotation.y = -fa + Math.PI * 0.5;
        frond.rotation.x = Math.PI * 0.6;
        frond.castShadow = true;
        group.add(frond);
      }
    } else if (palette.id === 'autumn' && rand() > 0.35) {
      // Warm rounded maple tree
      const trunk = new THREE.Mesh(
        new THREE.CylinderGeometry(0.026 * scale, 0.045 * scale, 0.36 * scale, 6),
        trunkMat
      );
      trunk.position.set(tx, TILE_TOP_Y + 0.18 * scale, tz);
      trunk.castShadow = true;
      group.add(trunk);

      const crown = new THREE.Mesh(
        new THREE.IcosahedronGeometry(0.22 * scale, 1),
        folMat
      );
      crown.scale.set(1.08, 0.92, 1.04);
      crown.position.set(tx, TILE_TOP_Y + 0.44 * scale, tz);
      crown.castShadow = true;
      crown.receiveShadow = true;
      group.add(crown);

      const tuft = new THREE.Mesh(
        new THREE.IcosahedronGeometry(0.13 * scale, 1),
        folMat
      );
      tuft.position.set(
        tx + (rand() - 0.5) * 0.16 * scale,
        TILE_TOP_Y + 0.5 * scale,
        tz + (rand() - 0.5) * 0.16 * scale
      );
      tuft.castShadow = true;
      group.add(tuft);
    } else {
      // Crisp tiered pine / cypress conifer
      const trunk = new THREE.Mesh(
        new THREE.CylinderGeometry(0.028 * scale, 0.04 * scale, 0.18 * scale, 6),
        trunkMat
      );
      trunk.position.set(tx, TILE_TOP_Y + 0.09 * scale, tz);
      group.add(trunk);

      const tiers = palette.id === 'coastal' ? 2 : 3;
      for (let t = 0; t < tiers; t++) {
        const radius =
          (palette.id === 'coastal' ? 0.14 : 0.21) * scale * (1 - t * 0.24);
        const coneH =
          (palette.id === 'coastal' ? 0.42 : 0.26) * scale;
        const cone = new THREE.Mesh(
          new THREE.ConeGeometry(radius, coneH, 6),
          folMat
        );
        cone.position.set(tx, TILE_TOP_Y + (0.24 + t * 0.17) * scale, tz);
        cone.rotation.y = rand() * Math.PI;
        cone.castShadow = true;
        cone.receiveShadow = true;
        group.add(cone);
      }
    }
  }

  // Tiny mossy boulder
  const rock = new THREE.Mesh(
    new THREE.DodecahedronGeometry(0.12, 0),
    new THREE.MeshStandardMaterial({ color: palette.stone, roughness: 0.9 })
  );
  rock.scale.set(1.2, 0.65, 0.95);
  rock.position.set((rand() - 0.5) * 0.45, TILE_TOP_Y + 0.04, (rand() - 0.5) * 0.45);
  rock.castShadow = true;
  group.add(rock);

  return { group, smokePuffs: [] };
}

function buildStreamTile(
  palette: ThemePalette,
  seed: number,
  streamDirs: boolean[],
  hasCottageNeighbor: boolean
): BuiltTile {
  const group = new THREE.Group();
  const rand = seededRand(seed);

  // Slightly lower grassy bank plate around water channel
  group.add(makeHexTopBase(palette, palette.grassAlt, TILE_HEIGHT * 0.94));

  const waterMat = new THREE.MeshStandardMaterial({
    color: palette.streamWater,
    roughness: 0.14,
    metalness: 0.22,
  });
  const bankMat = new THREE.MeshStandardMaterial({
    color: palette.bank,
    roughness: 0.92,
  });

  const waterY = TILE_TOP_Y - 0.015;
  const connectedIndices: number[] = [];
  for (let i = 0; i < 6; i++) {
    if (streamDirs[i]) connectedIndices.push(i);
  }

  // Central spring pool
  const poolBank = new THREE.Mesh(
    new THREE.CylinderGeometry(0.45, 0.48, 0.07, 10),
    bankMat
  );
  poolBank.position.y = waterY - 0.012;
  poolBank.receiveShadow = true;
  group.add(poolBank);

  const pool = new THREE.Mesh(
    new THREE.CylinderGeometry(0.37, 0.37, 0.06, 12),
    waterMat
  );
  pool.position.y = waterY + 0.005;
  pool.receiveShadow = true;
  group.add(pool);

  // Route water arms smoothly toward every adjacent stream neighbor
  for (const dirIdx of connectedIndices) {
    const [dq, dr] = AXIAL_DIRS[dirIdx];
    const ang = dirAngle(dq, dr);
    const armLen = HEX_APOTHEM;
    const armGroup = new THREE.Group();
    armGroup.rotation.y = -ang;

    const b = new THREE.Mesh(
      new THREE.BoxGeometry(armLen, 0.065, 0.56),
      bankMat
    );
    b.position.set(armLen * 0.5, waterY - 0.01, 0);
    b.receiveShadow = true;
    armGroup.add(b);

    const w = new THREE.Mesh(
      new THREE.BoxGeometry(armLen + 0.04, 0.06, 0.4),
      waterMat
    );
    w.position.set(armLen * 0.5, waterY + 0.006, 0);
    w.receiveShadow = true;
    armGroup.add(w);

    group.add(armGroup);
  }

  // Smooth river pebbles & reeds near edges
  for (let i = 0; i < 3; i++) {
    const a = rand() * Math.PI * 2;
    const pebble = new THREE.Mesh(
      new THREE.SphereGeometry(0.055 + rand() * 0.035, 7, 5),
      new THREE.MeshStandardMaterial({ color: palette.stone, roughness: 0.78 })
    );
    pebble.scale.set(1.2, 0.55, 0.9);
    pebble.position.set(Math.cos(a) * 0.48, TILE_TOP_Y + 0.01, Math.sin(a) * 0.48);
    group.add(pebble);
  }

  // Charming arched wooden footbridge if next to a cottage tile!
  if (hasCottageNeighbor) {
    const bridgeMat = new THREE.MeshStandardMaterial({
      color: palette.wood,
      roughness: 0.84,
    });
    const bridgeGroup = new THREE.Group();
    if (connectedIndices.length > 0) {
      const [dq, dr] = AXIAL_DIRS[connectedIndices[0]];
      bridgeGroup.rotation.y = -dirAngle(dq, dr) + Math.PI * 0.5;
    } else {
      bridgeGroup.rotation.y = 0.4;
    }

    const plankCount = 7;
    for (let i = 0; i < plankCount; i++) {
      const t = i / (plankCount - 1) - 0.5;
      const archY = TILE_TOP_Y + 0.045 + Math.cos(t * Math.PI) * 0.075;
      const plank = new THREE.Mesh(
        new THREE.BoxGeometry(0.085, 0.025, 0.28),
        bridgeMat
      );
      plank.position.set(t * 0.64, archY, 0);
      plank.rotation.z = -Math.sin(t * Math.PI) * 0.28;
      plank.castShadow = true;
      bridgeGroup.add(plank);
    }

    // Mini bridge rail posts
    for (const side of [-1, 1]) {
      for (const end of [-0.28, 0, 0.28]) {
        const post = new THREE.Mesh(
          new THREE.BoxGeometry(0.03, 0.12, 0.03),
          bridgeMat
        );
        post.position.set(
          end,
          TILE_TOP_Y + 0.11 + (end === 0 ? 0.045 : 0),
          side * 0.13
        );
        bridgeGroup.add(post);
      }
      const railCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-0.28, TILE_TOP_Y + 0.17, side * 0.13),
        new THREE.Vector3(0, TILE_TOP_Y + 0.22, side * 0.13),
        new THREE.Vector3(0.28, TILE_TOP_Y + 0.17, side * 0.13),
      ]);
      const rail = new THREE.Mesh(
        new THREE.TubeGeometry(railCurve, 8, 0.015, 5, false),
        bridgeMat
      );
      bridgeGroup.add(rail);
    }

    group.add(bridgeGroup);
  } else if (connectedIndices.length === 0) {
    // Stepping stones across quiet spring pool
    const stepMat = new THREE.MeshStandardMaterial({
      color: palette.stone,
      roughness: 0.8,
    });
    for (let i = -1; i <= 1; i++) {
      const stone = new THREE.Mesh(
        new THREE.CylinderGeometry(0.075, 0.085, 0.045, 7),
        stepMat
      );
      stone.position.set(i * 0.16, waterY + 0.032, (i % 2) * 0.04);
      group.add(stone);
    }
  }

  // Tiny shoreline bush tuft
  const bushMat = new THREE.MeshStandardMaterial({
    color: palette.treePalette[palette.treePalette.length - 1],
    roughness: 0.9,
  });
  const bx = -0.45 + rand() * 0.25;
  const bz = 0.42 - rand() * 0.2;
  const bush = new THREE.Mesh(new THREE.IcosahedronGeometry(0.11, 0), bushMat);
  bush.position.set(bx, TILE_TOP_Y + 0.05, bz);
  bush.castShadow = true;
  group.add(bush);

  return { group, smokePuffs: [] };
}

function buildHouseMesh(
  palette: ThemePalette,
  w: number,
  h: number,
  d: number,
  useAlt: boolean
): { house: THREE.Group; chimneyTop: THREE.Vector3 } {
  const house = new THREE.Group();

  const wallMat = new THREE.MeshStandardMaterial({
    color: useAlt ? palette.wallAlt : palette.wall,
    roughness: 0.82,
    metalness: 0.02,
  });
  const roofMat = new THREE.MeshStandardMaterial({
    color: useAlt ? palette.roofAlt : palette.roof,
    roughness: palette.id === 'coastal' ? 0.55 : 0.78,
    metalness: 0.04,
  });
  const winMat = new THREE.MeshBasicMaterial({ color: palette.windowGlow });
  const doorMat = new THREE.MeshStandardMaterial({
    color: palette.id === 'coastal' ? palette.roof : palette.wood,
    roughness: 0.8,
  });

  const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
  body.position.y = h * 0.5;
  body.castShadow = true;
  body.receiveShadow = true;
  house.add(body);

  let chimneyTop = new THREE.Vector3(w * 0.22, h + 0.24, -d * 0.14);

  if (palette.id === 'coastal' && useAlt) {
    // Charming Santorini blue dome roof!
    const terrace = new THREE.Mesh(
      new THREE.BoxGeometry(w + 0.05, 0.05, d + 0.05),
      wallMat
    );
    terrace.position.y = h + 0.02;
    terrace.castShadow = true;
    house.add(terrace);

    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(Math.min(w, d) * 0.44, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.5),
      roofMat
    );
    dome.position.y = h + 0.03;
    dome.castShadow = true;
    house.add(dome);
    chimneyTop = new THREE.Vector3(w * 0.26, h + 0.16, -d * 0.2);
  } else {
    // Cozy pitched roof with slight overhang
    const roof = new THREE.Mesh(
      new THREE.ConeGeometry(Math.max(w, d) * 0.79, h * 0.82, 4),
      roofMat
    );
    roof.rotation.y = Math.PI * 0.25;
    roof.scale.set(1.06, 1.0, (d / w) * 1.06);
    roof.position.y = h + h * 0.41;
    roof.castShadow = true;
    roof.receiveShadow = true;
    house.add(roof);

    // Stone chimney
    const chimney = new THREE.Mesh(
      new THREE.BoxGeometry(0.075, 0.22, 0.075),
      new THREE.MeshStandardMaterial({ color: palette.stone, roughness: 0.88 })
    );
    chimney.position.set(w * 0.2, h + h * 0.56, -d * 0.14);
    chimney.castShadow = true;
    house.add(chimney);
    chimneyTop = new THREE.Vector3(w * 0.2, h + h * 0.69, -d * 0.14);
  }

  // Front wooden door
  const door = new THREE.Mesh(
    new THREE.BoxGeometry(w * 0.24, h * 0.46, 0.02),
    doorMat
  );
  door.position.set(0, h * 0.23, d * 0.5 + 0.006);
  house.add(door);

  // Tiny glowing amber windows
  const winGeom = new THREE.BoxGeometry(w * 0.2, h * 0.24, 0.02);
  const wFront = new THREE.Mesh(winGeom, winMat);
  wFront.position.set(-w * 0.26, h * 0.56, d * 0.5 + 0.007);
  house.add(wFront);

  const wSide = new THREE.Mesh(winGeom, winMat);
  wSide.rotation.y = Math.PI * 0.5;
  wSide.position.set(w * 0.5 + 0.007, h * 0.56, 0);
  house.add(wSide);

  const wBack = new THREE.Mesh(winGeom, winMat);
  wBack.position.set(w * 0.2, h * 0.56, -d * 0.5 - 0.007);
  house.add(wBack);

  return { house, chimneyTop };
}

function buildCottageTile(
  palette: ThemePalette,
  seed: number,
  adjacentCottages: number
): BuiltTile {
  const group = new THREE.Group();
  const smokePuffs: SmokePuff[] = [];
  const rand = seededRand(seed);

  group.add(makeHexTopBase(palette, palette.grass));

  // Warm stone cobblestone courtyard
  const pad = new THREE.Mesh(
    new THREE.CylinderGeometry(0.56, 0.6, 0.04, 7),
    new THREE.MeshStandardMaterial({ color: palette.stone, roughness: 0.9 })
  );
  pad.position.y = TILE_TOP_Y + 0.015;
  pad.receiveShadow = true;
  group.add(pad);

  // Main cozy cottage
  const main = buildHouseMesh(palette, 0.44, 0.34, 0.38, false);
  main.house.position.set(adjacentCottages > 0 ? -0.15 : 0, TILE_TOP_Y + 0.025, -0.04);
  main.house.rotation.y = (rand() - 0.5) * 0.7;
  group.add(main.house);

  // Subtle chimney smoke puffs (white/warm translucent spheres)
  const smokeMat = new THREE.MeshBasicMaterial({
    color: '#efeae4',
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });
  // Transform local chimney top by house Y rotation
  const cosR = Math.cos(main.house.rotation.y);
  const sinR = Math.sin(main.house.rotation.y);
  const cx = main.house.position.x + main.chimneyTop.x * cosR + main.chimneyTop.z * sinR;
  const cz = main.house.position.z - main.chimneyTop.x * sinR + main.chimneyTop.z * cosR;
  const cy = main.house.position.y + main.chimneyTop.y;

  for (let i = 0; i < 2; i++) {
    const puff = new THREE.Mesh(new THREE.SphereGeometry(0.055, 6, 5), smokeMat);
    puff.position.set(cx, cy + i * 0.14, cz);
    group.add(puff);
    smokePuffs.push({
      mesh: puff,
      baseX: cx,
      baseY: cy,
      baseZ: cz,
      phase: rand() * Math.PI * 2 + i * Math.PI,
    });
  }

  // Cluster density grows when adjacent to other cottages!
  if (adjacentCottages >= 1) {
    const annex = buildHouseMesh(palette, 0.29, 0.26, 0.27, true);
    annex.house.position.set(0.28, TILE_TOP_Y + 0.025, 0.18);
    annex.house.rotation.y = main.house.rotation.y + 0.9;
    group.add(annex.house);
  }

  if (adjacentCottages >= 2) {
    // Cozy glowing plaza lantern post
    const post = new THREE.Mesh(
      new THREE.CylinderGeometry(0.018, 0.022, 0.28, 5),
      new THREE.MeshStandardMaterial({ color: '#33363b', roughness: 0.6 })
    );
    post.position.set(0.05, TILE_TOP_Y + 0.16, 0.36);
    group.add(post);
    const bulb = new THREE.Mesh(
      new THREE.SphereGeometry(0.045, 7, 6),
      new THREE.MeshBasicMaterial({ color: palette.windowGlow })
    );
    bulb.position.set(0.05, TILE_TOP_Y + 0.31, 0.36);
    group.add(bulb);
  }

  // Tiny garden hedge / cypress accent
  const hedgeMat = new THREE.MeshStandardMaterial({
    color: palette.treePalette[palette.treePalette.length - 1],
    roughness: 0.92,
  });
  for (let i = 0; i < 3; i++) {
    const a = 2.1 + i * 0.65 + rand() * 0.2;
    const hMesh = new THREE.Mesh(new THREE.IcosahedronGeometry(0.095, 0), hedgeMat);
    hMesh.position.set(Math.cos(a) * 0.56, TILE_TOP_Y + 0.08, Math.sin(a) * 0.56);
    hMesh.castShadow = true;
    group.add(hMesh);
  }

  return { group, smokePuffs };
}

function buildTerraceTile(
  palette: ThemePalette,
  seed: number
): BuiltTile {
  const group = new THREE.Group();
  const rand = seededRand(seed);

  group.add(makeHexTopBase(palette, palette.terraceWall, TILE_HEIGHT * 0.88));

  const rot = Math.floor(rand() * 6) * (Math.PI / 3);
  const tierGroup = new THREE.Group();
  tierGroup.rotation.y = rot;

  const wallMat = new THREE.MeshStandardMaterial({
    color: palette.terraceWall,
    roughness: 0.9,
  });

  // 3 ascending contour terrace steps
  const tiers = [
    { r: 0.84, y: 0.06, x: 0, z: 0, h: 0.1 },
    { r: 0.64, y: 0.16, x: -0.1, z: -0.06, h: 0.11 },
    { r: 0.43, y: 0.27, x: -0.18, z: -0.12, h: 0.11 },
  ];

  tiers.forEach((t, idx) => {
    const riser = new THREE.Mesh(
      new THREE.CylinderGeometry(t.r, t.r * 1.03, t.h, 6),
      wallMat
    );
    riser.position.set(t.x, TILE_TOP_Y - 0.05 + t.y, t.z);
    riser.castShadow = true;
    riser.receiveShadow = true;
    tierGroup.add(riser);

    const cropMat = new THREE.MeshStandardMaterial({
      color: palette.terraceTops[idx % palette.terraceTops.length],
      roughness: palette.terraceWet ? 0.18 : 0.88,
      metalness: palette.terraceWet ? 0.22 : 0.02,
    });
    const top = new THREE.Mesh(
      new THREE.CylinderGeometry(t.r * 0.92, t.r * 0.94, 0.036, 6),
      cropMat
    );
    top.position.set(t.x, TILE_TOP_Y - 0.05 + t.y + t.h * 0.5 + 0.008, t.z);
    top.receiveShadow = true;
    tierGroup.add(top);

    // Subtle furrow strips
    const furrowMat = new THREE.MeshStandardMaterial({
      color: palette.terraceTops[(idx + 1) % palette.terraceTops.length],
      roughness: 0.92,
    });
    for (let f = -1; f <= 1; f++) {
      const strip = new THREE.Mesh(
        new THREE.BoxGeometry(t.r * 0.95, 0.025, 0.06),
        furrowMat
      );
      strip.position.set(
        t.x,
        TILE_TOP_Y - 0.05 + t.y + t.h * 0.5 + 0.028,
        t.z + f * 0.14
      );
      tierGroup.add(strip);
    }
  });

  // Charming hay bale (autumn/coastal) or tiny bamboo water marker (tropical)
  if (palette.terraceWet) {
    const marker = new THREE.Mesh(
      new THREE.CylinderGeometry(0.02, 0.025, 0.22, 6),
      new THREE.MeshStandardMaterial({ color: '#6b5c3b', roughness: 0.85 })
    );
    marker.position.set(0.38, TILE_TOP_Y + 0.14, 0.26);
    tierGroup.add(marker);
  } else {
    const hayMat = new THREE.MeshStandardMaterial({
      color: '#d9ae52',
      roughness: 0.94,
    });
    const bale = new THREE.Mesh(
      new THREE.CylinderGeometry(0.075, 0.075, 0.13, 8),
      hayMat
    );
    bale.rotation.z = Math.PI * 0.5;
    bale.position.set(0.34, TILE_TOP_Y + 0.13, 0.34);
    bale.castShadow = true;
    tierGroup.add(bale);
  }

  group.add(tierGroup);
  return { group, smokePuffs: [] };
}

function buildWindmillTile(
  palette: ThemePalette,
  seed: number
): BuiltTile {
  const group = new THREE.Group();
  const rand = seededRand(seed);

  group.add(makeHexTopBase(palette, palette.grass));

  // Stone courtyard foundation pad
  const pad = new THREE.Mesh(
    new THREE.CylinderGeometry(0.5, 0.56, 0.055, 8),
    new THREE.MeshStandardMaterial({ color: palette.stone, roughness: 0.9 })
  );
  pad.position.y = TILE_TOP_Y + 0.025;
  pad.receiveShadow = true;
  group.add(pad);

  const towerGroup = new THREE.Group();
  towerGroup.position.set(0, TILE_TOP_Y + 0.04, 0);
  towerGroup.rotation.y = (rand() - 0.5) * 0.85;
  group.add(towerGroup);

  const wallMat = new THREE.MeshStandardMaterial({
    color: palette.wall,
    roughness: 0.84,
    metalness: 0.02,
  });
  const plinthMat = new THREE.MeshStandardMaterial({
    color: palette.stoneDark,
    roughness: 0.9,
  });
  const roofMat = new THREE.MeshStandardMaterial({
    color: palette.roof,
    roughness: palette.id === 'coastal' ? 0.55 : 0.78,
    metalness: 0.04,
  });
  const woodMat = new THREE.MeshStandardMaterial({
    color: palette.wood,
    roughness: 0.82,
  });
  const sailMat = new THREE.MeshStandardMaterial({
    color: '#faf3e3',
    roughness: 0.76,
    side: THREE.DoubleSide,
  });

  // Tapered cream/stone windmill tower
  const plinth = new THREE.Mesh(
    new THREE.CylinderGeometry(0.285, 0.315, 0.16, 8),
    plinthMat
  );
  plinth.position.y = 0.08;
  plinth.castShadow = true;
  plinth.receiveShadow = true;
  towerGroup.add(plinth);

  const tower = new THREE.Mesh(
    new THREE.CylinderGeometry(0.185, 0.275, 0.72, 8),
    wallMat
  );
  tower.position.y = 0.5;
  tower.castShadow = true;
  tower.receiveShadow = true;
  towerGroup.add(tower);

  // Subtle wooden balcony collar ring
  const collar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.215, 0.21, 0.045, 8),
    woodMat
  );
  collar.position.y = 0.84;
  towerGroup.add(collar);

  // Conical pitched cap
  const cap = new THREE.Mesh(
    new THREE.ConeGeometry(0.245, 0.29, 8),
    roofMat
  );
  cap.position.y = 1.0;
  cap.castShadow = true;
  cap.receiveShadow = true;
  towerGroup.add(cap);

  // Tiny door & glowing window
  const door = new THREE.Mesh(
    new THREE.BoxGeometry(0.11, 0.2, 0.02),
    woodMat
  );
  door.position.set(0, 0.12, 0.275);
  towerGroup.add(door);

  const win = new THREE.Mesh(
    new THREE.BoxGeometry(0.085, 0.095, 0.02),
    new THREE.MeshBasicMaterial({ color: palette.windowGlow })
  );
  win.position.set(0, 0.48, 0.22);
  towerGroup.add(win);

  // Front hub & rotating 4-blade wooden/sailcloth rotor
  const hubAxle = new THREE.Mesh(
    new THREE.CylinderGeometry(0.036, 0.036, 0.13, 8),
    woodMat
  );
  hubAxle.rotation.x = Math.PI * 0.5;
  hubAxle.position.set(0, 0.76, 0.21);
  towerGroup.add(hubAxle);

  const rotor = new THREE.Group();
  rotor.userData.rotor = true;
  rotor.position.set(0, 0.76, 0.275);
  towerGroup.add(rotor);

  const hubCap = new THREE.Mesh(
    new THREE.CylinderGeometry(0.048, 0.055, 0.045, 8),
    roofMat
  );
  hubCap.rotation.x = Math.PI * 0.5;
  rotor.add(hubCap);

  for (let i = 0; i < 4; i++) {
    const bladeWrap = new THREE.Group();
    bladeWrap.rotation.z = (i * Math.PI) / 2 + 0.3;

    const spar = new THREE.Mesh(
      new THREE.BoxGeometry(0.032, 0.58, 0.022),
      woodMat
    );
    spar.position.y = 0.29;
    spar.castShadow = true;
    bladeWrap.add(spar);

    const sail = new THREE.Mesh(
      new THREE.BoxGeometry(0.145, 0.44, 0.01),
      sailMat
    );
    sail.position.set(0.078, 0.33, 0.008);
    sail.rotation.y = 0.18;
    sail.castShadow = true;
    bladeWrap.add(sail);

    rotor.add(bladeWrap);
  }

  // Tiny wheat/hay accent bush beside the tower
  const hayMat = new THREE.MeshStandardMaterial({
    color: palette.terraceTops[0],
    roughness: 0.92,
  });
  for (let i = 0; i < 2; i++) {
    const tuft = new THREE.Mesh(
      new THREE.DodecahedronGeometry(0.095 + i * 0.02, 0),
      hayMat
    );
    tuft.scale.set(1.2, 0.78, 1.0);
    tuft.position.set(-0.38 + i * 0.74, TILE_TOP_Y + 0.08, 0.2 - i * 0.38);
    tuft.castShadow = true;
    group.add(tuft);
  }

  return { group, smokePuffs: [], rotors: [rotor] };
}

function buildFireflyTile(
  palette: ThemePalette,
  seed: number
): BuiltTile {
  const group = new THREE.Group();
  const rand = seededRand(seed);

  group.add(makeHexTopBase(palette, palette.grassAlt));

  const stoneMat = new THREE.MeshStandardMaterial({
    color: palette.stone,
    roughness: 0.88,
    metalness: 0.03,
  });
  const stoneDarkMat = new THREE.MeshStandardMaterial({
    color: palette.stoneDark,
    roughness: 0.92,
  });
  const mossMat = new THREE.MeshStandardMaterial({
    color: palette.treePalette[palette.treePalette.length - 1],
    roughness: 0.94,
  });

  // Mossy stepping dais
  const dais = new THREE.Mesh(
    new THREE.CylinderGeometry(0.46, 0.52, 0.06, 6),
    stoneDarkMat
  );
  dais.position.y = TILE_TOP_Y + 0.025;
  dais.receiveShadow = true;
  group.add(dais);

  // Stone lantern shrine pedestal & column
  const pedestal = new THREE.Mesh(
    new THREE.CylinderGeometry(0.22, 0.27, 0.14, 6),
    stoneMat
  );
  pedestal.position.y = TILE_TOP_Y + 0.12;
  pedestal.castShadow = true;
  pedestal.receiveShadow = true;
  group.add(pedestal);

  const column = new THREE.Mesh(
    new THREE.CylinderGeometry(0.11, 0.14, 0.24, 6),
    stoneMat
  );
  column.position.y = TILE_TOP_Y + 0.29;
  column.castShadow = true;
  group.add(column);

  // Middle platform
  const midPlate = new THREE.Mesh(
    new THREE.CylinderGeometry(0.26, 0.2, 0.06, 6),
    stoneMat
  );
  midPlate.position.y = TILE_TOP_Y + 0.43;
  midPlate.castShadow = true;
  group.add(midPlate);

  // 4 corner shrine pillars framing glowing amber core
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
    const pillar = new THREE.Mesh(
      new THREE.BoxGeometry(0.04, 0.2, 0.04),
      stoneMat
    );
    pillar.position.set(Math.cos(a) * 0.145, TILE_TOP_Y + 0.55, Math.sin(a) * 0.145);
    pillar.castShadow = true;
    group.add(pillar);
  }

  // Warm glowing amber core (toneMapped: false)
  const coreMat = new THREE.MeshBasicMaterial({
    color: '#ffcf6b',
    toneMapped: false,
  });
  const core = new THREE.Mesh(
    new THREE.CylinderGeometry(0.095, 0.095, 0.16, 6),
    coreMat
  );
  core.position.y = TILE_TOP_Y + 0.55;
  group.add(core);

  // Broad pagoda roof with moss tuft
  const roof = new THREE.Mesh(
    new THREE.ConeGeometry(0.36, 0.19, 6),
    stoneMat
  );
  roof.position.y = TILE_TOP_Y + 0.72;
  roof.castShadow = true;
  roof.receiveShadow = true;
  group.add(roof);

  const finial = new THREE.Mesh(
    new THREE.SphereGeometry(0.055, 8, 6),
    stoneDarkMat
  );
  finial.position.y = TILE_TOP_Y + 0.84;
  group.add(finial);

  const mossCap = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.11, 0),
    mossMat
  );
  mossCap.scale.set(1.3, 0.38, 1.0);
  mossCap.position.set(-0.14, TILE_TOP_Y + 0.71, 0.1);
  group.add(mossCap);

  // Lush mossy shrubs around shrine base
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.4 + rand() * 0.35;
    const shrub = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.09 + rand() * 0.04, 0),
      mossMat
    );
    shrub.scale.set(1.15, 0.75, 1.1);
    shrub.position.set(
      Math.cos(a) * 0.48,
      TILE_TOP_Y + 0.06,
      Math.sin(a) * 0.48
    );
    shrub.castShadow = true;
    group.add(shrub);
  }

  // 4 tiny orbiting glowing golden firefly orbs
  const fireflyMat = new THREE.MeshBasicMaterial({
    color: '#ffe88a',
    toneMapped: false,
  });
  const fireflyGeom = new THREE.SphereGeometry(0.036, 7, 6);
  const fireflies: FireflyOrb[] = [];
  for (let i = 0; i < 4; i++) {
    const orb = new THREE.Mesh(fireflyGeom, fireflyMat);
    const radius = 0.36 + (i % 2) * 0.16;
    const baseY = TILE_TOP_Y + 0.42 + (i % 3) * 0.16;
    const phase = (i / 4) * Math.PI * 2 + rand() * 0.5;
    orb.position.set(Math.cos(phase) * radius, baseY, Math.sin(phase) * radius);
    group.add(orb);
    fireflies.push({
      mesh: orb,
      radius,
      baseY,
      speed: (i % 2 === 0 ? 1 : -0.82) * (0.95 + rand() * 0.45),
      phase,
    });
  }

  return { group, smokePuffs: [], fireflies };
}

function buildIslandUnderside(palette: ThemePalette): THREE.Group {
  const group = new THREE.Group();

  const rockMat = new THREE.MeshStandardMaterial({
    color: palette.cliffMain,
    roughness: 0.92,
    metalness: 0.04,
    flatShading: true,
  });
  const darkRockMat = new THREE.MeshStandardMaterial({
    color: palette.cliffDark,
    roughness: 0.95,
    flatShading: true,
  });

  // Broad tapered main stone crag beneath the 37-hex disc
  const mainCrag = new THREE.Mesh(
    new THREE.ConeGeometry(5.65, 2.55, 6),
    rockMat
  );
  mainCrag.rotation.x = Math.PI;
  mainCrag.rotation.y = Math.PI / 6;
  mainCrag.position.y = -1.42;
  mainCrag.castShadow = true;
  mainCrag.receiveShadow = true;
  group.add(mainCrag);

  // Secondary jagged hanging rock spurs for charming storybook silhouette
  const spurs = [
    { x: -2.8, z: -1.4, r: 1.55, h: 1.9, y: -1.08 },
    { x: 2.6, z: -1.6, r: 1.4, h: 1.65, y: -0.96 },
    { x: 0.3, z: 2.9, r: 1.65, h: 2.05, y: -1.14 },
    { x: -2.2, z: 2.1, r: 1.25, h: 1.45, y: -0.88 },
    { x: 2.9, z: 1.7, r: 1.35, h: 1.5, y: -0.92 },
    { x: 0.0, z: -3.1, r: 1.5, h: 1.75, y: -1.0 },
  ];
  for (const s of spurs) {
    const spur = new THREE.Mesh(
      new THREE.ConeGeometry(s.r, s.h, 5),
      darkRockMat
    );
    spur.rotation.x = Math.PI;
    spur.rotation.z = (s.x > 0 ? 1 : -1) * 0.06;
    spur.position.set(s.x, s.y, s.z);
    group.add(spur);
  }

  return group;
}

const WATER_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const WATER_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uDeep;
  uniform vec3 uShallow;
  uniform vec3 uSunColor;
  uniform vec3 uFoamColor;
  uniform vec3 uFogColor;
  uniform vec3 uSunDir;

  varying vec3 vWorldPos;
  varying vec2 vUv;

  void main() {
    vec2 p = vWorldPos.xz;
    float r = length(p);

    // Subtle multi-directional ripples
    float w1 = sin(p.x * 0.95 + uTime * 0.9) * cos(p.y * 0.85 - uTime * 0.65);
    float w2 = sin((p.x * 0.7 - p.y * 0.65) * 1.4 + uTime * 1.15) * 0.5;
    float w3 = sin(r * 2.2 - uTime * 1.3) * exp(-max(0.0, r - 5.2) * 0.25) * 0.55;
    float wave = (w1 + w2 + w3) * 0.5;

    vec3 N = normalize(vec3(
      cos(p.x * 0.95 + uTime * 0.9) * 0.055 + cos(r * 2.2 - uTime * 1.3) * 0.04,
      1.0,
      sin(p.y * 0.85 - uTime * 0.65) * 0.055 + sin(r * 2.2 - uTime * 1.3) * 0.04
    ));

    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 H = normalize(normalize(uSunDir) + V);
    float fresnel = pow(1.0 - max(0.0, dot(N, V)), 3.0);
    float spec = pow(max(0.0, dot(N, H)), 72.0) * 0.9;

    // Soft pastel sea gradient + gentle wave crest tint
    float nearIsland = 1.0 - smoothstep(4.2, 13.5, r);
    vec3 col = mix(uDeep, uShallow, nearIsland * 0.65 + wave * 0.14 + fresnel * 0.35);

    // Soft contact shadow directly under floating island
    float islandShadow = smoothstep(2.4, 6.2, r);
    col *= mix(0.62, 1.0, islandShadow);

    // Concentric subtle ripple foam rings drifting outward
    float ring1 = smoothstep(0.09, 0.0, abs(fract(r * 0.18 - uTime * 0.06) - 0.5) - 0.42);
    float ringMask = smoothstep(3.8, 5.2, r) * (1.0 - smoothstep(5.5, 9.8, r));
    col = mix(col, uFoamColor, ring1 * ringMask * 0.22);

    col += uSunColor * spec;

    // Smoothly blend distant water into horizon fog
    float fogFactor = smoothstep(14.0, 38.0, r);
    col = mix(col, uFogColor, fogFactor);

    gl_FragColor = vec4(col, 1.0);
  }
`;

const SWEEP_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SWEEP_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec2 vUv;
  void main() {
    // vUv.x = radial (0 center -> 1 tip), vUv.y = angular (0 trailing -> 1 leading edge)
    float radial = smoothstep(0.02, 0.14, vUv.x) * (1.0 - smoothstep(0.84, 1.0, vUv.x));
    float leadEdge = smoothstep(0.92, 1.0, vUv.y);
    float trail = pow(clamp(vUv.y, 0.0, 1.0), 3.2) * 0.42;
    float alpha = (trail + leadEdge * 0.72) * radial * uOpacity;
    gl_FragColor = vec4(uColor * (1.0 + leadEdge * 0.4), alpha);
  }
`;

interface SlotData {
  q: number;
  r: number;
  key: string;
  x: number;
  z: number;
  ring: number;
  angle: number;
  lastNoteTime: number;
  type: TileType | null;
  seed: number;
  slotGroup: THREE.Group;
  socketBase: THREE.Mesh;
  socketCap: THREE.Mesh;
  hitMesh: THREE.Mesh;
  contentGroup: THREE.Group;
  smokePuffs: SmokePuff[];
  rotors: THREE.Object3D[];
  fireflies: FireflyOrb[];
  beatPulse: number;
  // Spring-damped placement drop animation
  animY: number;
  animVelY: number;
  animScale: number;
  animVelScale: number;
  animDelay: number;
}

const SUNNY_BEAT_PRESET: ReadonlyArray<readonly [number, number, TileType]> = [
  // 14 joyful tiles: cottages, forests, streams, terraces, 2 windmills, 2 firefly shrines
  [0, 0, 'cottage'],
  [1, 0, 'stream'],
  [0, 1, 'stream'],
  [-1, 1, 'terrace'],
  [-1, 0, 'forest'],
  [0, -1, 'forest'],
  [1, -1, 'terrace'],
  [2, -1, 'windmill'],
  [-2, 1, 'windmill'],
  [2, 0, 'cottage'],
  [-2, 0, 'firefly'],
  [1, 1, 'firefly'],
  [0, -2, 'cottage'],
  [-1, 2, 'forest'],
];

const LOFI_BEAT_PRESET: ReadonlyArray<readonly [number, number, TileType]> = [
  // 12 chill rainy-night lo-fi tiles: heavy on firefly chords, windmills & streams
  [0, 0, 'firefly'],
  [1, 0, 'stream'],
  [0, 1, 'stream'],
  [-1, 1, 'stream'],
  [-1, 0, 'firefly'],
  [0, -1, 'windmill'],
  [1, -1, 'firefly'],
  [2, -1, 'windmill'],
  [-2, 1, 'windmill'],
  [1, 1, 'cottage'],
  [-2, 2, 'firefly'],
  [0, -2, 'forest'],
];

export const HexIslandScene = forwardRef<SceneHandle, SceneProps>(
  function HexIslandScene({ values, paused, muted, onCanvasThemeChange }, ref) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const [catToast, setCatToast] = useState<string | null>(null);
    const catToastTimerRef = useRef<number | null>(null);

    const stateRef = useRef<{
      paused: boolean;
      muted: boolean;
      tileType: TileSelection;
      theme: ThemeId;
      musicBox: boolean;
      bpm: number;
    }>({
      paused,
      muted,
      tileType: parseTileType(values.tileType),
      theme: parseTheme(values.theme),
      musicBox: Boolean(values.musicBox),
      bpm: parseBpm(values.bpm),
    });

    const apiRef = useRef<{
      reset: () => void;
      setPaused: (p: boolean) => void;
      setMuted: (m: boolean) => void;
      captureFrame: () => string | null;
      triggerAction: (key: string) => void;
      exportState: () => string | null;
      importState: (encoded: string) => void;
      syncParams: () => void;
    } | null>(null);

    useEffect(() => {
      onCanvasThemeChange?.('dark');
    }, [onCanvasThemeChange]);

    useEffect(() => {
      stateRef.current.tileType = parseTileType(values.tileType);
      stateRef.current.theme = parseTheme(values.theme);
      stateRef.current.musicBox = Boolean(values.musicBox);
      stateRef.current.bpm = parseBpm(values.bpm);
      apiRef.current?.syncParams();
    }, [values.tileType, values.theme, values.musicBox, values.bpm]);

    useEffect(() => {
      stateRef.current.paused = paused;
      apiRef.current?.setPaused(paused);
    }, [paused]);

    useEffect(() => {
      stateRef.current.muted = muted;
      apiRef.current?.setMuted(muted);
    }, [muted]);

    useImperativeHandle(ref, () => ({
      reset: () => apiRef.current?.reset(),
      setPaused: (p: boolean) => apiRef.current?.setPaused(p),
      setMuted: (m: boolean) => apiRef.current?.setMuted(m),
      captureFrame: () => apiRef.current?.captureFrame() ?? null,
      triggerAction: (key: string) => apiRef.current?.triggerAction(key),
      exportState: () => apiRef.current?.exportState() ?? null,
      importState: (encoded: string) => apiRef.current?.importState(encoded),
    }));

    useEffect(() => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;

      const sound = new DioramaSound();
      sound.setMuted(stateRef.current.muted);

      const renderer = createDioramaRenderer(canvas, { exposure: 1.08 });
      const scene = new THREE.Scene();

      const camera = new THREE.PerspectiveCamera(36, 1.6, 0.1, 120);
      camera.position.set(0.2, 10.6, 13.8);

      const controls = new OrbitControls(camera, canvas);
      controls.enableDamping = true;
      controls.dampingFactor = 0.065;
      controls.enablePan = false;
      controls.target.set(0, 0.1, 0);
      controls.minDistance = 7.2;
      controls.maxDistance = 26;
      controls.maxPolarAngle = Math.PI * 0.45;
      controls.minPolarAngle = 0.22;
      controls.update();

      // Lighting rig
      const hemiLight = new THREE.HemisphereLight('#d4c3b4', '#3d332c', 0.85);
      scene.add(hemiLight);

      const sunLight = new THREE.DirectionalLight('#ffd8a3', 2.35);
      sunLight.position.set(9.5, 13.5, 8.2);
      sunLight.castShadow = true;
      sunLight.shadow.mapSize.set(1024, 1024);
      sunLight.shadow.camera.near = 3;
      sunLight.shadow.camera.far = 38;
      sunLight.shadow.camera.left = -9.5;
      sunLight.shadow.camera.right = 9.5;
      sunLight.shadow.camera.top = 9.5;
      sunLight.shadow.camera.bottom = -9.5;
      sunLight.shadow.bias = -0.0007;
      scene.add(sunLight);

      const rimLight = new THREE.DirectionalLight('#84a2bf', 0.65);
      rimLight.position.set(-9, 6, -10);
      scene.add(rimLight);

      const activePalette = () => THEMES[stateRef.current.theme];

      // Reflective Pastel Water Sea
      const waterUniforms = {
        uTime: { value: 0 },
        uDeep: { value: new THREE.Color(activePalette().waterDeep) },
        uShallow: { value: new THREE.Color(activePalette().waterShallow) },
        uSunColor: { value: new THREE.Color(activePalette().waterSun) },
        uFoamColor: { value: new THREE.Color(activePalette().waterFoam) },
        uFogColor: { value: new THREE.Color(activePalette().fogHex) },
        uSunDir: { value: sunLight.position.clone().normalize() },
      };
      const waterPlane = new THREE.Mesh(
        new THREE.CircleGeometry(42, 64),
        new THREE.ShaderMaterial({
          vertexShader: WATER_VERT,
          fragmentShader: WATER_FRAG,
          uniforms: waterUniforms,
        })
      );
      waterPlane.rotation.x = -Math.PI / 2;
      waterPlane.position.y = -2.25;
      scene.add(waterPlane);

      // Floating island group (gently bobs!)
      const islandGroup = new THREE.Group();
      scene.add(islandGroup);

      let undersideGroup = buildIslandUnderside(activePalette());
      islandGroup.add(undersideGroup);

      // === Build 37 Axial Hex Slots (radius 3) ===
      const slots = new Map<string, SlotData>();
      const hitMeshes: THREE.Mesh[] = [];
      let autoIndex = 0;
      let placedCount = 0;

      const socketBaseGeom = new THREE.CylinderGeometry(HEX_RADIUS * 0.99, HEX_RADIUS * 0.92, 0.36, 6);
      const socketCapGeom = new THREE.CylinderGeometry(HEX_INNER * 0.95, HEX_INNER * 0.97, 0.08, 6);
      const hitGeom = new THREE.CylinderGeometry(HEX_RADIUS * 0.99, HEX_RADIUS * 0.99, 0.25, 6);

      const socketBaseMat = new THREE.MeshStandardMaterial({
        color: activePalette().slotBase,
        roughness: 0.9,
      });
      const socketCapMat = new THREE.MeshStandardMaterial({
        color: activePalette().slotEmptyTop,
        roughness: 0.88,
      });
      const hitMat = new THREE.MeshBasicMaterial({ visible: false });

      let seedCounter = 1;
      for (let q = -ISLAND_RADIUS; q <= ISLAND_RADIUS; q++) {
        for (let r = -ISLAND_RADIUS; r <= ISLAND_RADIUS; r++) {
          if (Math.abs(q + r) > ISLAND_RADIUS) continue;
          const key = axialKey(q, r);
          const { x, z } = axialToWorld(q, r);
          const slotGroup = new THREE.Group();
          slotGroup.position.set(x, 0, z);

          const socketBase = new THREE.Mesh(socketBaseGeom, socketBaseMat);
          socketBase.position.y = -0.18;
          socketBase.castShadow = true;
          socketBase.receiveShadow = true;
          slotGroup.add(socketBase);

          const socketCap = new THREE.Mesh(socketCapGeom, socketCapMat);
          socketCap.position.y = 0.04;
          socketCap.receiveShadow = true;
          slotGroup.add(socketCap);

          const hitMesh = new THREE.Mesh(hitGeom, hitMat);
          hitMesh.position.y = 0.18;
          hitMesh.userData.hexKey = key;
          slotGroup.add(hitMesh);
          hitMeshes.push(hitMesh);

          const contentGroup = new THREE.Group();
          slotGroup.add(contentGroup);

          islandGroup.add(slotGroup);

          const isCenter = q === 0 && r === 0;
          slots.set(key, {
            q,
            r,
            key,
            x,
            z,
            ring: hexRingIndex(q, r),
            angle: isCenter ? 0 : normalizeAngle2Pi(Math.atan2(z, x)),
            lastNoteTime: -10,
            type: null,
            seed: seedCounter++ * 13.7 + q * 3.1 + r * 5.7,
            slotGroup,
            socketBase,
            socketCap,
            hitMesh,
            contentGroup,
            smokePuffs: [],
            rotors: [],
            fireflies: [],
            beatPulse: 0,
            animY: 0,
            animVelY: 0,
            animScale: 1,
            animVelScale: 0,
            animDelay: 0,
          });
        }
      }

      // === Floating Lily Pads & Lotus Blossoms ===
      const lilyGroup = new THREE.Group();
      const lilyPadMat = new THREE.MeshStandardMaterial({
        color: activePalette().lilyPad,
        roughness: 0.72,
      });
      const lotusMat = new THREE.MeshStandardMaterial({
        color: activePalette().lotus,
        roughness: 0.6,
      });
      const lilyData: Array<{ mesh: THREE.Group; phase: number; baseY: number }> = [];
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2 + (i % 3) * 0.18;
        const rad = 6.9 + (i % 4) * 1.15;
        const padWrap = new THREE.Group();
        const pad = new THREE.Mesh(
          new THREE.CylinderGeometry(0.28 + (i % 3) * 0.07, 0.28, 0.03, 9, 1, false, 0.25, Math.PI * 1.85),
          lilyPadMat
        );
        padWrap.add(pad);

        if (i % 3 === 0) {
          const flower = new THREE.Mesh(
            new THREE.ConeGeometry(0.11, 0.12, 6),
            lotusMat
          );
          flower.rotation.x = Math.PI;
          flower.position.y = 0.07;
          padWrap.add(flower);
        }

        const baseY = -2.21;
        padWrap.position.set(Math.cos(a) * rad, baseY, Math.sin(a) * rad);
        padWrap.rotation.y = a + 1.2;
        lilyGroup.add(padWrap);
        lilyData.push({ mesh: padWrap, phase: i * 1.3, baseY });
      }
      scene.add(lilyGroup);

      // === 3 Tiny Circling Seabirds ===
      const birdMat = new THREE.MeshBasicMaterial({
        color: activePalette().birdColor,
        side: THREE.DoubleSide,
      });
      const birds: Array<{
        wrap: THREE.Group;
        wingL: THREE.Mesh;
        wingR: THREE.Mesh;
        radius: number;
        height: number;
        speed: number;
        offset: number;
      }> = [];
      const wingGeom = new THREE.BufferGeometry();
      wingGeom.setAttribute(
        'position',
        new THREE.BufferAttribute(
          new Float32Array([0, 0, -0.06, 0.28, 0.02, 0.06, 0, 0, 0.08]),
          3
        )
      );
      for (let i = 0; i < 3; i++) {
        const wrap = new THREE.Group();
        const wingL = new THREE.Mesh(wingGeom, birdMat);
        wingL.scale.x = -1;
        const wingR = new THREE.Mesh(wingGeom, birdMat);
        wrap.add(wingL, wingR);
        scene.add(wrap);
        birds.push({
          wrap,
          wingL,
          wingR,
          radius: 5.2 + i * 1.15,
          height: 3.1 + i * 0.65,
          speed: 0.26 + i * 0.055,
          offset: i * 2.1,
        });
      }

      // === Magnetic Hex Hover Cursor ===
      const cursorShape = new THREE.RingGeometry(HEX_RADIUS * 0.88, HEX_RADIUS * 1.02, 6);
      const cursorMat = new THREE.MeshBasicMaterial({
        color: activePalette().cursorColor,
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const cursorMesh = new THREE.Mesh(cursorShape, cursorMat);
      cursorMesh.rotation.x = -Math.PI / 2;
      // Rotate ring so pointy vertices align with CylinderGeometry(r,r,h,6)
      cursorMesh.rotation.z = Math.PI / 6;
      cursorMesh.visible = false;
      islandGroup.add(cursorMesh);

      // === Music Box Golden Radial Light Sweep Needle ===
      const SWEEP_RADIUS = 6.25;
      const SWEEP_Y = TILE_TOP_Y + 0.62;
      const sweepGroup = new THREE.Group();
      sweepGroup.position.y = SWEEP_Y;
      sweepGroup.visible = stateRef.current.musicBox;
      islandGroup.add(sweepGroup);

      // Trailing translucent golden fan wedge along +X (angle 0 -> trailing behind)
      const wedgeSegs = 22;
      const wedgeArc = 0.56;
      const wedgePos: number[] = [];
      const wedgeUv: number[] = [];
      const wedgeIdx: number[] = [];
      for (let i = 0; i <= wedgeSegs; i++) {
        const v = i / wedgeSegs; // 0 trailing edge -> 1 leading edge
        const a = -(1 - v) * wedgeArc;
        const cosA = Math.cos(a);
        const sinA = Math.sin(a);
        wedgePos.push(0.22 * cosA, 0, 0.22 * sinA);
        wedgeUv.push(0, v);
        wedgePos.push(SWEEP_RADIUS * cosA, 0, SWEEP_RADIUS * sinA);
        wedgeUv.push(1, v);
        if (i < wedgeSegs) {
          const base = i * 2;
          wedgeIdx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
        }
      }
      const wedgeGeom = new THREE.BufferGeometry();
      wedgeGeom.setAttribute('position', new THREE.Float32BufferAttribute(wedgePos, 3));
      wedgeGeom.setAttribute('uv', new THREE.Float32BufferAttribute(wedgeUv, 2));
      wedgeGeom.setIndex(wedgeIdx);
      const sweepUniforms = {
        uColor: { value: new THREE.Color('#ffd87a') },
        uOpacity: { value: 0 },
      };
      const wedgeMat = new THREE.ShaderMaterial({
        vertexShader: SWEEP_VERT,
        fragmentShader: SWEEP_FRAG,
        uniforms: sweepUniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const wedgeMesh = new THREE.Mesh(wedgeGeom, wedgeMat);
      sweepGroup.add(wedgeMesh);

      // Crisp leading golden ray arm
      const needleMat = new THREE.MeshBasicMaterial({
        color: '#ffe8a8',
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const needleArm = new THREE.Mesh(
        new THREE.BoxGeometry(SWEEP_RADIUS - 0.15, 0.024, 0.042),
        needleMat
      );
      needleArm.position.set(SWEEP_RADIUS * 0.5 + 0.08, 0.015, 0);
      sweepGroup.add(needleArm);

      const needlePivot = new THREE.Mesh(
        new THREE.SphereGeometry(0.11, 10, 8),
        needleMat
      );
      needlePivot.position.set(0, 0.02, 0);
      sweepGroup.add(needlePivot);

      const needleTip = new THREE.Mesh(
        new THREE.SphereGeometry(0.085, 8, 6),
        needleMat
      );
      needleTip.position.set(SWEEP_RADIUS, 0.015, 0);
      sweepGroup.add(needleTip);

      // Outer faint brass-gold compass halo ring when music box is active
      const haloMat = new THREE.MeshBasicMaterial({
        color: '#f5cb6e',
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const haloRing = new THREE.Mesh(
        new THREE.RingGeometry(SWEEP_RADIUS - 0.05, SWEEP_RADIUS + 0.03, 72),
        haloMat
      );
      haloRing.rotation.x = -Math.PI / 2;
      haloRing.position.y = SWEEP_Y - 0.02;
      haloRing.visible = false;
      islandGroup.add(haloRing);

      // Small pool of expanding golden glow pulses triggered when sweep crosses a tile
      interface TilePulse {
        mesh: THREE.Mesh;
        mat: THREE.MeshBasicMaterial;
        age: number;
        active: boolean;
      }
      const pulseGeom = new THREE.RingGeometry(HEX_RADIUS * 0.62, HEX_RADIUS * 0.92, 6);
      const pulsePool: TilePulse[] = [];
      for (let i = 0; i < 14; i++) {
        const mat = new THREE.MeshBasicMaterial({
          color: '#ffe08a',
          transparent: true,
          opacity: 0,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        const mesh = new THREE.Mesh(pulseGeom, mat);
        mesh.rotation.x = -Math.PI / 2;
        mesh.rotation.z = Math.PI / 6;
        mesh.visible = false;
        islandGroup.add(mesh);
        pulsePool.push({ mesh, mat, age: 0, active: false });
      }
      let nextPulseIdx = 0;
      const spawnTilePulse = (slot: SlotData) => {
        const p = pulsePool[nextPulseIdx % pulsePool.length];
        nextPulseIdx++;
        p.active = true;
        p.age = 0;
        p.mesh.visible = true;
        p.mesh.position.set(slot.x, TILE_TOP_Y + 0.1, slot.z);
        p.mesh.scale.setScalar(0.82);
        if (slot.type === 'windmill') {
          p.mat.color.set('#ffb87a');
        } else if (slot.type === 'firefly') {
          p.mat.color.set('#fff0a8');
        } else if (slot.type === 'stream') {
          p.mat.color.set('#8ce8ff');
        } else {
          p.mat.color.set('#ffe08a');
        }
        p.mat.opacity = 0.92;
      };

      // === Wandering Orange Cat perched cleanly on the center tile ===
      const miniCat = createMiniOrangeCat(0.82);
      miniCat.group.rotation.y = 0.28;
      miniCat.group.visible = getCatHostScene() === 'hex-island';
      islandGroup.add(miniCat.group);

      let catLeaving = false;
      let catLeaveTimer: number | null = null;
      const unsubscribeCat = subscribeCatHost((host) => {
        const shouldShow = host === 'hex-island';
        miniCat.group.visible = shouldShow;
        if (!shouldShow) {
          catLeaving = false;
        }
        if (stateRef.current.paused) renderFrame();
      });

      // === Up to 3 Tiny Islanders anchored on placed 'cottage' or 'forest' hexes ===
      interface IslanderSlot {
        id: string;
        handle: MiniPersonHandle;
        anchorKey: string | null;
        localX: number;
        localY: number;
        localZ: number;
        baseYaw: number;
      }
      const islanders: IslanderSlot[] = [
        {
          id: 'island-gardener',
          handle: createMiniPerson({
            id: 'island-gardener',
            pose: 'stand-shop',
            scale: 0.35,
            outfitColor: '#d96b4f',
            pantsColor: '#3f4a56',
            hairColor: '#38271e',
            hairStyle: 'bob',
            hat: 'straw-hat',
            hatColor: '#e8cc8e',
            emoteColor: '#ffd478',
          }),
          anchorKey: null,
          localX: 0,
          localY: TILE_TOP_Y,
          localZ: 0,
          baseYaw: 0.45,
        },
        {
          id: 'island-explorer',
          handle: createMiniPerson({
            id: 'island-explorer',
            pose: 'walk',
            scale: 0.36,
            outfitColor: '#3f7ea6',
            pantsColor: '#333c47',
            hairColor: '#261e1a',
            hairStyle: 'short',
            scarfColor: '#f2e0ba',
            prop: 'flag',
            emoteColor: '#8ce6b8',
          }),
          anchorKey: null,
          localX: 0,
          localY: TILE_TOP_Y,
          localZ: 0,
          baseYaw: -0.5,
        },
        {
          id: 'island-baker',
          handle: createMiniPerson({
            id: 'island-baker',
            pose: 'stand-station',
            scale: 0.34,
            outfitColor: '#e8b648',
            pantsColor: '#5c4636',
            hairColor: '#4d3222',
            hairStyle: 'ponytail',
            apronColor: '#f5efe2',
            emoteColor: '#ff96a8',
          }),
          anchorKey: null,
          localX: 0,
          localY: TILE_TOP_Y,
          localZ: 0,
          baseYaw: 0.25,
        },
      ];
      for (const isl of islanders) {
        isl.handle.group.visible = false;
        isl.handle.group.rotation.y = isl.baseYaw;
        islandGroup.add(isl.handle.group);
      }

      const reanchorIslanders = () => {
        const cottageSlots: SlotData[] = [];
        const forestSlots: SlotData[] = [];
        for (const slot of slots.values()) {
          if (slot.type === 'cottage') cottageSlots.push(slot);
          else if (slot.type === 'forest') forestSlots.push(slot);
        }
        // Prefer outer ring cottages/forests slightly before (0,0) so the orange cat keeps center stage
        const sortSlots = (arr: SlotData[]) =>
          arr.sort((a, b) => {
            const aCenter = a.q === 0 && a.r === 0 ? 1 : 0;
            const bCenter = b.q === 0 && b.r === 0 ? 1 : 0;
            if (aCenter !== bCenter) return aCenter - bCenter;
            return a.key.localeCompare(b.key);
          });
        sortSlots(cottageSlots);
        sortSlots(forestSlots);

        const pickedSlots = [...cottageSlots, ...forestSlots].slice(0, islanders.length);
        for (let i = 0; i < islanders.length; i++) {
          const isl = islanders[i];
          const slot = pickedSlots[i];
          if (!slot) {
            isl.anchorKey = null;
            isl.handle.group.visible = false;
            continue;
          }
          isl.anchorKey = slot.key;
          if (slot.type === 'cottage') {
            let adjCottages = 0;
            for (const [dq, dr] of AXIAL_DIRS) {
              if (slots.get(axialKey(slot.q + dq, slot.r + dr))?.type === 'cottage') {
                adjCottages++;
              }
            }
            const isCenter = slot.q === 0 && slot.r === 0;
            if (isCenter) {
              isl.localX = 0.34;
              isl.localZ = 0.32;
            } else if (adjCottages >= 2) {
              isl.localX = -0.34;
              isl.localZ = 0.28;
            } else if (adjCottages === 1) {
              isl.localX = -0.26;
              isl.localZ = 0.32;
            } else {
              isl.localX = 0.26;
              isl.localZ = 0.32;
            }
            isl.localY = TILE_TOP_Y + 0.035; // exact cobblestone courtyard top
          } else {
            // Clearing near front edge of forest hex
            isl.localX = 0.0;
            isl.localZ = 0.56;
            isl.localY = TILE_TOP_Y;
          }
          isl.handle.group.position.set(
            slot.x + isl.localX,
            isl.localY + slot.animY,
            slot.z + isl.localZ
          );
          isl.handle.group.rotation.y = isl.baseYaw + Math.sin(slot.seed) * 0.4;
          isl.handle.group.visible = slot.animDelay <= 0;
        }
      };

      const updateCatPerch = () => {
        const centerSlot = slots.get('0,0');
        if (!centerSlot) return;
        let adjCottages = 0;
        if (centerSlot.type === 'cottage') {
          for (const [dq, dr] of AXIAL_DIRS) {
            const nb = slots.get(axialKey(dq, dr));
            if (nb?.type === 'cottage') adjCottages++;
          }
        }
        let cx = -0.1;
        let cy = 0.08;
        let cz = 0.34;
        if (centerSlot.type === 'cottage') {
          cx = adjCottages >= 2 ? -0.19 : -0.12;
          cy = TILE_TOP_Y + 0.036;
          cz = adjCottages >= 2 ? 0.35 : 0.38;
        } else if (centerSlot.type === 'terrace') {
          cx = 0.08;
          cy = TILE_TOP_Y + 0.17;
          cz = 0.28;
        } else if (centerSlot.type === 'stream') {
          cx = 0.0;
          cy = TILE_TOP_Y + 0.06;
          cz = 0.0;
        } else if (centerSlot.type === 'forest') {
          cx = 0.0;
          cy = TILE_TOP_Y + 0.015;
          cz = 0.42;
        } else if (centerSlot.type === 'windmill') {
          cx = -0.3;
          cy = TILE_TOP_Y + 0.05;
          cz = 0.44;
        } else if (centerSlot.type === 'firefly') {
          cx = -0.22;
          cy = TILE_TOP_Y + 0.05;
          cz = 0.46;
        }
        miniCat.group.position.set(cx, cy + centerSlot.animY, cz);
      };

      // === Tile Rebuild & Neighbor Auto-Tiling ===
      const rebuildTile = (slot: SlotData, withSpring = false, delay = 0) => {
        disposeGroupContents(slot.contentGroup);
        slot.smokePuffs = [];
        slot.rotors = [];
        slot.fireflies = [];
        slot.beatPulse = 0;

        if (!slot.type) {
          slot.socketCap.visible = true;
          slot.contentGroup.position.y = 0;
          slot.contentGroup.scale.setScalar(1);
          return;
        }
        slot.socketCap.visible = false;

        const palette = activePalette();
        let built: BuiltTile;

        if (slot.type === 'forest') {
          built = buildForestTile(palette, slot.seed);
        } else if (slot.type === 'terrace') {
          built = buildTerraceTile(palette, slot.seed);
        } else if (slot.type === 'windmill') {
          built = buildWindmillTile(palette, slot.seed);
        } else if (slot.type === 'firefly') {
          built = buildFireflyTile(palette, slot.seed);
        } else if (slot.type === 'stream') {
          const streamDirs: boolean[] = [];
          let hasCottage = false;
          for (const [dq, dr] of AXIAL_DIRS) {
            const nb = slots.get(axialKey(slot.q + dq, slot.r + dr));
            streamDirs.push(nb?.type === 'stream');
            if (nb?.type === 'cottage') hasCottage = true;
          }
          built = buildStreamTile(palette, slot.seed, streamDirs, hasCottage);
        } else {
          let adjCottages = 0;
          for (const [dq, dr] of AXIAL_DIRS) {
            const nb = slots.get(axialKey(slot.q + dq, slot.r + dr));
            if (nb?.type === 'cottage') adjCottages++;
          }
          built = buildCottageTile(palette, slot.seed, adjCottages);
        }

        slot.contentGroup.add(built.group);
        slot.smokePuffs = built.smokePuffs;
        slot.rotors = built.rotors ?? [];
        slot.fireflies = built.fireflies ?? [];

        if (withSpring) {
          slot.animDelay = delay;
          slot.animY = 0.85;
          slot.animVelY = 0;
          slot.animScale = 0.35;
          slot.animVelScale = 0;
          slot.contentGroup.position.y = delay > 0 ? 1.6 : 0.85;
          slot.contentGroup.scale.setScalar(delay > 0 ? 0.001 : 0.35);
        } else {
          slot.animDelay = 0;
          slot.animY = 0;
          slot.animVelY = 0;
          slot.animScale = 1;
          slot.animVelScale = 0;
          slot.contentGroup.position.y = 0;
          slot.contentGroup.scale.setScalar(1);
        }
      };

      const refreshNeighbors = (slot: SlotData) => {
        for (const [dq, dr] of AXIAL_DIRS) {
          const nb = slots.get(axialKey(slot.q + dq, slot.r + dr));
          if (nb && (nb.type === 'stream' || nb.type === 'cottage')) {
            rebuildTile(nb, false);
          }
        }
      };

      const seedStarterVillage = () => {
        for (const slot of slots.values()) {
          slot.type = null;
        }
        const starters: Array<[number, number, TileType]> = [
          [0, 0, 'cottage'],
          [1, 0, 'stream'],
          [0, 1, 'stream'],
          [-1, 1, 'terrace'],
          [-1, 0, 'forest'],
          [0, -1, 'forest'],
          [1, -1, 'terrace'],
        ];
        for (const [q, r, t] of starters) {
          const slot = slots.get(axialKey(q, r));
          if (slot) slot.type = t;
        }
        for (const slot of slots.values()) {
          rebuildTile(slot, false);
        }
      };

      const applyTheme = () => {
        const p = activePalette();
        if (scene.background instanceof THREE.Texture) {
          scene.background.dispose();
        }
        scene.background = createGradientBackdropTexture(p.skyTop, p.skyBottom, p.skyMid);
        scene.fog = new THREE.Fog(p.fogHex, 18, 42);

        sunLight.color.set(p.sunHex);
        sunLight.intensity = p.sunIntensity;
        hemiLight.color.set(p.hemiSky);
        hemiLight.groundColor.set(p.hemiGround);
        rimLight.color.set(p.rimHex);

        waterUniforms.uDeep.value.set(p.waterDeep);
        waterUniforms.uShallow.value.set(p.waterShallow);
        waterUniforms.uSunColor.value.set(p.waterSun);
        waterUniforms.uFoamColor.value.set(p.waterFoam);
        waterUniforms.uFogColor.value.set(p.fogHex);

        socketBaseMat.color.set(p.slotBase);
        socketCapMat.color.set(p.slotEmptyTop);
        lilyPadMat.color.set(p.lilyPad);
        lotusMat.color.set(p.lotus);
        birdMat.color.set(p.birdColor);
        cursorMat.color.set(p.cursorColor);

        // Rebuild floating cliff underside
        islandGroup.remove(undersideGroup);
        disposeGroupContents(undersideGroup);
        undersideGroup = buildIslandUnderside(p);
        islandGroup.add(undersideGroup);

        // Restyle all existing tiles cleanly
        for (const slot of slots.values()) {
          rebuildTile(slot, false);
        }
      };

      const saveState = () => {
        persistIslandState(stateRef.current.theme, slots);
      };

      const restoreFromSaved = (saved: SavedHexIsland | null): boolean => {
        if (!saved?.tiles) return false;
        for (const slot of slots.values()) {
          slot.type = null;
        }
        for (const [key, tileType] of Object.entries(saved.tiles)) {
          const slot = slots.get(key);
          if (slot) slot.type = tileType;
        }
        for (const slot of slots.values()) {
          rebuildTile(slot, false);
        }
        return true;
      };

      const savedState = loadSavedIsland();
      if (savedState?.theme) {
        stateRef.current.theme = savedState.theme;
      }

      applyTheme();
      if (!restoreFromSaved(savedState)) {
        seedStarterVillage();
      }

      const loadPreset = (
        preset: ReadonlyArray<readonly [number, number, TileType]>
      ) => {
        for (const slot of slots.values()) {
          slot.type = null;
        }
        for (const [q, r, t] of preset) {
          const slot = slots.get(axialKey(q, r));
          if (slot) slot.type = t;
        }
        const populated: SlotData[] = [];
        for (const slot of slots.values()) {
          if (slot.type) populated.push(slot);
          else rebuildTile(slot, false);
        }
        populated.sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
        populated.forEach((slot, idx) => {
          rebuildTile(slot, true, idx * 0.042);
        });
        updateCatPerch();
        reanchorIslanders();
        sound.playWarmChord(0);
        saveState();
      };

      const clearAllTiles = () => {
        for (const slot of slots.values()) {
          slot.type = null;
          rebuildTile(slot, false);
        }
        autoIndex = 0;
        updateCatPerch();
        reanchorIslanders();
        sound.playWoodPop(0);
        saveState();
        if (stateRef.current.paused) renderFrame();
      };

      // === Fill Random Action ===
      const fillRandomEmpty = () => {
        const empties: SlotData[] = [];
        for (const slot of slots.values()) {
          if (!slot.type) empties.push(slot);
        }
        if (empties.length === 0) return;

        // Sort radially outward for lovely ripple-cascade drop
        empties.sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));

        const types: TileType[] = [
          'forest',
          'terrace',
          'cottage',
          'stream',
          'windmill',
          'firefly',
        ];
        for (const slot of empties) {
          // Slightly favor matching a neighbor for cohesive cozy biomes
          const nbTypes: TileType[] = [];
          for (const [dq, dr] of AXIAL_DIRS) {
            const nb = slots.get(axialKey(slot.q + dq, slot.r + dr));
            if (nb?.type) nbTypes.push(nb.type);
          }
          let pick: TileType;
          if (nbTypes.length > 0 && Math.random() < 0.48) {
            pick = nbTypes[Math.floor(Math.random() * nbTypes.length)];
          } else {
            const r = Math.random();
            if (r < 0.25) pick = 'forest';
            else if (r < 0.47) pick = 'terrace';
            else if (r < 0.65) pick = 'cottage';
            else if (r < 0.78) pick = 'stream';
            else if (r < 0.9) pick = 'windmill';
            else pick = types[Math.floor(Math.random() * types.length)];
          }
          slot.type = pick;
        }

        empties.forEach((slot, idx) => {
          rebuildTile(slot, true, idx * 0.032);
        });
        // Refresh neighbors so stream arms & footbridges link seamlessly
        for (const slot of slots.values()) {
          if (!empties.includes(slot) && (slot.type === 'stream' || slot.type === 'cottage')) {
            rebuildTile(slot, false);
          }
        }
        sound.playPentatonicChime(placedCount++);
        reanchorIslanders();
        saveState();
      };

      // === Raycasting & Click/Right-Click Interaction ===
      const raycaster = new THREE.Raycaster();
      const pointerNDC = new THREE.Vector2();
      let hoveredSlot: SlotData | null = null;
      let downX = 0;
      let downY = 0;
      let downButton = -1;

      const pickSlot = (clientX: number, clientY: number): SlotData | null => {
        const rect = canvas.getBoundingClientRect();
        pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointerNDC, camera);
        const hits = raycaster.intersectObjects(hitMeshes, false);
        if (hits.length === 0) return null;
        const key = hits[0].object.userData.hexKey as string | undefined;
        return key ? slots.get(key) ?? null : null;
      };

      const pickIslanderIndex = (clientX: number, clientY: number): number => {
        const rect = canvas.getBoundingClientRect();
        pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointerNDC, camera);
        const targets = islanders
          .filter((isl) => isl.handle.group.visible)
          .map((isl) => isl.handle.group);
        if (targets.length === 0) return -1;
        const hits = raycaster.intersectObjects(targets, true);
        if (hits.length === 0) return -1;
        const obj = hits[0].object;
        if (obj.userData?.interactive !== 'mini-person') return -1;
        const pid = obj.userData.personId as string | undefined;
        return islanders.findIndex((isl) => isl.id === pid);
      };

      const pickCat = (clientX: number, clientY: number): boolean => {
        if (!miniCat.group.visible) return false;
        const rect = canvas.getBoundingClientRect();
        pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointerNDC, camera);
        const hits = raycaster.intersectObject(miniCat.group, true);
        return hits.length > 0;
      };

      const onPointerMove = (e: PointerEvent) => {
        if (pickIslanderIndex(e.clientX, e.clientY) >= 0 || pickCat(e.clientX, e.clientY)) {
          hoveredSlot = null;
          cursorMesh.visible = false;
          canvas.style.cursor = 'pointer';
          return;
        }
        const slot = pickSlot(e.clientX, e.clientY);
        hoveredSlot = slot;
        if (slot) {
          cursorMesh.visible = true;
          cursorMesh.position.set(
            slot.x,
            (slot.type ? TILE_TOP_Y + 0.045 : 0.1) + 0.02,
            slot.z
          );
          canvas.style.cursor = 'pointer';
        } else {
          cursorMesh.visible = false;
          canvas.style.cursor = 'grab';
        }
      };

      const onPointerDown = (e: PointerEvent) => {
        downX = e.clientX;
        downY = e.clientY;
        downButton = e.button;
      };

      const onPointerUp = (e: PointerEvent) => {
        if (e.button !== downButton) return;
        const moveDist = Math.hypot(e.clientX - downX, e.clientY - downY);
        downButton = -1;
        if (moveDist > 6) return; // user was orbiting camera

        if (e.button === 0) {
          const islIdx = pickIslanderIndex(e.clientX, e.clientY);
          if (islIdx >= 0) {
            islanders[islIdx].handle.triggerReact();
            sound.playPersonGreet(islIdx);
            return;
          }
        }

        if (e.button === 0 && !catLeaving && pickCat(e.clientX, e.clientY)) {
          catLeaving = true;
          sound.playCatMeow();
          miniCat.triggerHappy();
          setCatToast('小橘猫伸了个懒腰，溜回南洋茶室了');
          if (catToastTimerRef.current !== null) {
            window.clearTimeout(catToastTimerRef.current);
          }
          catToastTimerRef.current = window.setTimeout(() => {
            setCatToast(null);
            catToastTimerRef.current = null;
          }, 2800);
          if (catLeaveTimer !== null) {
            window.clearTimeout(catLeaveTimer);
          }
          catLeaveTimer = window.setTimeout(() => {
            catLeaveTimer = null;
            sendCatHome();
          }, 450);
          return;
        }

        const slot = pickSlot(e.clientX, e.clientY);
        if (!slot) return;

        if (e.button === 0) {
          // Left-click: place or replace tile with spring-drop animation
          const sel = stateRef.current.tileType;
          let nextType: TileType;
          if (sel === 'auto') {
            nextType = AUTO_CYCLE[autoIndex % AUTO_CYCLE.length];
            autoIndex++;
          } else {
            nextType = sel;
          }
          slot.type = nextType;
          rebuildTile(slot, true, 0);
          refreshNeighbors(slot);
          reanchorIslanders();
          placedCount++;
          sound.playPentatonicChime(slot.q + slot.r + placedCount);
          cursorMesh.position.y = TILE_TOP_Y + 0.065;
          saveState();
        } else if (e.button === 2) {
          // Right-click: clear tile back to empty slot
          if (slot.type !== null) {
            slot.type = null;
            rebuildTile(slot, false);
            refreshNeighbors(slot);
            reanchorIslanders();
            sound.playWoodPop(slot.q - slot.r);
            cursorMesh.position.y = 0.12;
            saveState();
          }
        }
      };

      const onContextMenu = (e: MouseEvent) => {
        e.preventDefault();
      };

      const onPointerLeave = () => {
        hoveredSlot = null;
        cursorMesh.visible = false;
      };

      canvas.addEventListener('pointermove', onPointerMove);
      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('pointerup', onPointerUp);
      canvas.addEventListener('pointerleave', onPointerLeave);
      canvas.addEventListener('contextmenu', onContextMenu);

      // === Animation Loop ===
      let rafId = 0;
      let lastTime = performance.now();
      let elapsed = 0;
      let prevTheme: ThemeId = stateRef.current.theme;
      let sweepAngle = 0;
      let sweepOpacity = stateRef.current.musicBox ? 1 : 0;

      const renderFrame = () => {
        renderer.render(scene, camera);
      };

      const animate = (now: number) => {
        if (stateRef.current.paused) {
          rafId = 0;
          return;
        }
        rafId = requestAnimationFrame(animate);

        const dt = Math.min(0.033, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;
        elapsed += dt;

        // Gentle island levitation
        islandGroup.position.y = Math.sin(elapsed * 0.72) * 0.085;
        islandGroup.rotation.z = Math.sin(elapsed * 0.42) * 0.008;

        // Music Box golden sweep needle
        const targetSweep = stateRef.current.musicBox ? 1 : 0;
        sweepOpacity += (targetSweep - sweepOpacity) * Math.min(1, dt * 6.5);
        const showSweep = sweepOpacity > 0.01;
        sweepGroup.visible = showSweep;
        haloRing.visible = showSweep;
        if (showSweep) {
          sweepUniforms.uOpacity.value = sweepOpacity * 0.62;
          needleMat.opacity = sweepOpacity * 0.78;
          haloMat.opacity = sweepOpacity * 0.16;

          const prevAngle = sweepAngle;
          const omega = (stateRef.current.bpm / 60) * ((Math.PI * 2) / 8);
          const barDuration = (8 * 60) / stateRef.current.bpm;
          sweepAngle = normalizeAngle2Pi(sweepAngle + omega * dt);
          // Match world XZ angle atan2(z, x) for local +X needle rotated around Y
          sweepGroup.rotation.y = -sweepAngle;

          if (stateRef.current.musicBox) {
            let notesPlayedThisTick = 0;
            const cooldown = Math.max(0.85, barDuration * 0.4);
            for (const slot of slots.values()) {
              if (!slot.type) continue;
              if (
                angleCrossedForward(prevAngle, sweepAngle, slot.angle) &&
                elapsed - slot.lastNoteTime > cooldown
              ) {
                slot.lastNoteTime = elapsed;
                // Lively beat pulse bounce + golden ring halo pulse
                slot.beatPulse = 1.0;
                slot.animVelY = Math.max(slot.animVelY, 2.2);
                slot.animVelScale = Math.max(slot.animVelScale, 1.35);
                spawnTilePulse(slot);
                // Any islander standing on this hex waves/dances gently to the melody!
                for (const isl of islanders) {
                  if (isl.anchorKey === slot.key && isl.handle.group.visible) {
                    isl.handle.triggerGesture();
                  }
                }
                if (notesPlayedThisTick < 3) {
                  if (slot.type === 'windmill') {
                    sound.playLoFiDrum(hexRingIndex(slot.q, slot.r) % 2 === 0 ? 'kick' : 'rim');
                  } else if (slot.type === 'firefly') {
                    sound.playWarmChord(slot.ring + Math.abs(slot.q));
                  } else {
                    sound.playMusicBoxNote(slot.type, slot.ring);
                  }
                  notesPlayedThisTick++;
                }
              }
            }
          }
        }

        // Expanding golden glow ring pulses
        for (const p of pulsePool) {
          if (!p.active) continue;
          p.age += dt;
          const t = p.age / 0.85;
          if (t >= 1) {
            p.active = false;
            p.mesh.visible = false;
          } else {
            p.mesh.scale.setScalar(0.88 + t * 0.48);
            p.mesh.position.y = TILE_TOP_Y + 0.09 + t * 0.34;
            p.mat.opacity = (1 - t) * (1 - t) * 0.72;
          }
        }

        // Wandering orange cat perch & idle/happy animation
        updateCatPerch();
        if (miniCat.group.visible) {
          miniCat.update(dt, elapsed);
        }

        // Sync tiny islanders with tile spring bounce & update idle/wave/react animation
        for (const isl of islanders) {
          if (!isl.anchorKey) continue;
          const slot = slots.get(isl.anchorKey);
          if (!slot || (slot.type !== 'cottage' && slot.type !== 'forest')) {
            isl.handle.group.visible = false;
            continue;
          }
          const visible = slot.animDelay <= 0;
          isl.handle.group.visible = visible;
          if (visible) {
            isl.handle.group.position.set(
              slot.x + isl.localX,
              isl.localY + slot.animY,
              slot.z + isl.localZ
            );
            isl.handle.update(dt, elapsed);
          }
        }

        // Spring-damped tile drop animations + beat pulse + windmill rotors + fireflies + cottage smoke
        for (const slot of slots.values()) {
          const hadPulse = slot.beatPulse > 0;
          if (hadPulse) {
            slot.beatPulse = Math.max(0, slot.beatPulse - dt / 0.35);
          }
          const pulseEase = slot.beatPulse * slot.beatPulse;

          if (slot.animDelay > 0) {
            slot.animDelay -= dt;
            if (slot.animDelay <= 0) {
              slot.animDelay = 0;
              slot.contentGroup.position.y = slot.animY;
              slot.contentGroup.scale.setScalar(slot.animScale);
            }
          } else if (
            Math.abs(slot.animY) > 0.002 ||
            Math.abs(slot.animVelY) > 0.002 ||
            Math.abs(slot.animScale - 1) > 0.002 ||
            Math.abs(slot.animVelScale) > 0.002 ||
            hadPulse
          ) {
            const k = 195;
            const c = 15.5;
            const ay = -k * slot.animY - c * slot.animVelY;
            slot.animVelY += ay * dt;
            slot.animY += slot.animVelY * dt;

            const ks = 220;
            const cs = 14.5;
            const aS = -ks * (slot.animScale - 1) - cs * slot.animVelScale;
            slot.animVelScale += aS * dt;
            slot.animScale += slot.animVelScale * dt;

            slot.contentGroup.position.y = slot.animY + pulseEase * 0.085;
            const baseScale = Math.max(0.01, slot.animScale);
            const sxz = baseScale * (1 + pulseEase * 0.045);
            const sy = baseScale * (1 + pulseEase * 0.14);
            slot.contentGroup.scale.set(sxz, sy, sxz);
          }

          // Smoothly spin windmill rotors (slightly brisker on beat pulse)
          if (slot.rotors.length > 0) {
            const rotorSpeed = 1.6 + pulseEase * 3.8;
            for (const rotor of slot.rotors) {
              rotor.rotation.z -= dt * rotorSpeed;
            }
          }

          // Gently orbit glowing firefly orbs around stone lantern shrine
          if (slot.fireflies.length > 0) {
            for (const orb of slot.fireflies) {
              const a = elapsed * orb.speed + orb.phase;
              const r = orb.radius + pulseEase * 0.1;
              orb.mesh.position.set(
                Math.cos(a) * r,
                orb.baseY + Math.sin(elapsed * 2.4 + orb.phase) * 0.075 + pulseEase * 0.09,
                Math.sin(a) * r
              );
              const orbScale = 0.85 + Math.sin(elapsed * 5.2 + orb.phase) * 0.22 + pulseEase * 0.48;
              orb.mesh.scale.setScalar(orbScale);
            }
          }

          // Gentle rising chimney smoke puffs
          for (const puff of slot.smokePuffs) {
            const cycle = ((elapsed * 0.52 + puff.phase) % (Math.PI * 2)) / (Math.PI * 2);
            puff.mesh.position.y = puff.baseY + cycle * 0.46;
            puff.mesh.position.x = puff.baseX + Math.sin(elapsed * 1.4 + puff.phase) * 0.05;
            puff.mesh.position.z = puff.baseZ + Math.cos(elapsed * 1.1 + puff.phase) * 0.04;
            const s = 0.65 + cycle * 1.15;
            puff.mesh.scale.setScalar(s);
          }
        }

        // Soft pulsing magnetic hover cursor
        if (hoveredSlot && cursorMesh.visible) {
          const pulse = 1.0 + Math.sin(elapsed * 5.2) * 0.032;
          cursorMesh.scale.setScalar(pulse);
        }

        // Lily pads bobbing gently
        for (const l of lilyData) {
          l.mesh.position.y = l.baseY + Math.sin(elapsed * 1.1 + l.phase) * 0.025;
        }

        // Circling seabirds overhead
        for (const b of birds) {
          const a = elapsed * b.speed + b.offset;
          const x = Math.cos(a) * b.radius;
          const z = Math.sin(a * 0.92) * (b.radius * 0.85);
          const y = b.height + Math.sin(a * 2.0) * 0.25;
          const vx = -Math.sin(a) * b.radius;
          const vz = 0.92 * Math.cos(a * 0.92) * (b.radius * 0.85);
          b.wrap.position.set(x, y, z);
          b.wrap.rotation.y = Math.atan2(vx, vz);
          const flap = Math.sin(elapsed * 5.4 + b.offset * 3.0) * 0.45;
          b.wingL.rotation.z = flap;
          b.wingR.rotation.z = -flap;
        }

        waterUniforms.uTime.value = elapsed;
        controls.update();
        renderFrame();
      };

      const startLoop = () => {
        if (!rafId && !stateRef.current.paused) {
          lastTime = performance.now();
          rafId = requestAnimationFrame(animate);
        }
      };

      const stopLoop = () => {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      };

      const exportState = (): string | null => {
        try {
          const tiles: Record<string, TileType> = {};
          for (const [key, slot] of slots.entries()) {
            if (slot.type) tiles[key] = slot.type;
          }
          return encodeBase64Url(
            JSON.stringify({ theme: stateRef.current.theme, tiles })
          );
        } catch {
          return null;
        }
      };

      const importState = (encoded: string): void => {
        try {
          const raw = decodeBase64Url(encoded);
          const parsed: unknown = JSON.parse(raw);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
          const obj = parsed as Record<string, unknown>;
          if (
            obj.theme === 'autumn' ||
            obj.theme === 'coastal' ||
            obj.theme === 'tropical'
          ) {
            stateRef.current.theme = obj.theme;
            prevTheme = obj.theme;
          }
          if (obj.tiles && typeof obj.tiles === 'object' && !Array.isArray(obj.tiles)) {
            for (const slot of slots.values()) {
              slot.type = null;
            }
            const tilesRecord = obj.tiles as Record<string, unknown>;
            for (const [k, v] of Object.entries(tilesRecord)) {
              const slot = slots.get(k);
              if (slot && isValidTileType(v)) {
                slot.type = v;
              }
            }
          }
          applyTheme();
          updateCatPerch();
          reanchorIslanders();
          saveState();
          renderFrame();
        } catch {
          // Ignore malformed share payloads safely
        }
      };

      const syncParams = () => {
        if (stateRef.current.theme !== prevTheme) {
          prevTheme = stateRef.current.theme;
          applyTheme();
          saveState();
          sound.playSwitchClick();
          if (stateRef.current.paused) renderFrame();
        }
        if (stateRef.current.musicBox) {
          sweepGroup.visible = true;
          haloRing.visible = true;
          startLoop();
        } else if (stateRef.current.paused) {
          renderFrame();
        }
      };

      const triggerReset = () => {
        autoIndex = 0;
        seedStarterVillage();
        updateCatPerch();
        reanchorIslanders();
        saveState();
        camera.position.set(0.2, 10.6, 13.8);
        controls.target.set(0, 0.1, 0);
        controls.update();
        renderFrame();
      };

      apiRef.current = {
        reset: triggerReset,
        setPaused: (p: boolean) => {
          stateRef.current.paused = p;
          if (p) stopLoop();
          else startLoop();
        },
        setMuted: (m: boolean) => {
          stateRef.current.muted = m;
          sound.setMuted(m);
        },
        captureFrame: () => captureRendererFrame(renderer, scene, camera),
        triggerAction: (key: string) => {
          if (key === 'fillRandom') {
            fillRandomEmpty();
            startLoop();
          } else if (key === 'loadSunnyBeat') {
            loadPreset(SUNNY_BEAT_PRESET);
            startLoop();
          } else if (key === 'loadLofiBeat') {
            loadPreset(LOFI_BEAT_PRESET);
            startLoop();
          } else if (key === 'clearIsland') {
            clearAllTiles();
          }
        },
        exportState,
        importState,
        syncParams,
      };

      // Responsive ResizeObserver
      const resize = () => {
        const w = container.clientWidth || 1;
        const h = container.clientHeight || 1;
        resizeDioramaRenderer(renderer, camera, w, h);
        if (stateRef.current.paused) renderFrame();
      };
      resize();
      const observer = new ResizeObserver(resize);
      observer.observe(container);

      updateCatPerch();
      reanchorIslanders();
      renderFrame();
      if (!stateRef.current.paused) startLoop();

      return () => {
        stopLoop();
        unsubscribeCat();
        if (catLeaveTimer !== null) {
          window.clearTimeout(catLeaveTimer);
          catLeaveTimer = null;
        }
        if (catToastTimerRef.current !== null) {
          window.clearTimeout(catToastTimerRef.current);
          catToastTimerRef.current = null;
        }
        observer.disconnect();
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointerup', onPointerUp);
        canvas.removeEventListener('pointerleave', onPointerLeave);
        canvas.removeEventListener('contextmenu', onContextMenu);
        controls.dispose();
        sound.dispose();
        apiRef.current = null;
        disposeThreeScene(scene, renderer);
      };
    }, []);

    return (
      <div
        ref={containerRef}
        className="relative h-full w-full overflow-hidden select-none"
        style={{ touchAction: 'none' }}
      >
        <canvas ref={canvasRef} className="block h-full w-full" />
        {catToast && (
          <div className="pointer-events-none absolute bottom-5 left-1/2 -translate-x-1/2 rounded-full border border-amber-200/25 bg-stone-950/75 px-4 py-1.5 text-xs tracking-wide text-amber-100/95 shadow-lg backdrop-blur-md">
            {catToast}
          </div>
        )}
      </div>
    );
  }
);

export default HexIslandScene;
