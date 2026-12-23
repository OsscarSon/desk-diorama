import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { SceneHandle, SceneProps } from '../../types/scene';
import {
  captureRendererFrame,
  createDioramaRenderer,
  createGradientBackdropTexture,
  createGrainTexture,
  disposeThreeScene,
  resizeDioramaRenderer,
} from '../../utils/threeHelpers';
import { createPBRMaterialMaps } from '../../utils/pbrTextures';
import { createMiniPerson } from '../../utils/miniPeople';
import { DioramaSound } from '../../utils/sound';

type SurfaceMode = 'sand' | 'water';
type RakeProngs = '1' | '3' | '5';
type ToolMode = 'rake' | 'move-stone';
type SeasonMode = 'none' | 'sakura' | 'snow';
type GuidePattern = 'none' | 'rings' | 'waves' | 'yinyang';

interface RakeStrokeSegment {
  x0: number;
  y0: number; // world z coordinate
  x1: number;
  y1: number; // world z coordinate
  prongs: number;
}

const MAX_RECORDED_STROKES = 1800;
const MAX_SHARED_STROKES = 320;
const REPLAY_DURATION_SEC = 6.8;

function encodeBase64Url(str: string): string {
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64Url(encoded: string): string {
  let b64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) b64 += '=';
  return atob(b64);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function buildDefaultZenChoreography(
  obstacles: ReadonlyArray<Obstacle>
): RakeStrokeSegment[] {
  const segs: RakeStrokeSegment[] = [];

  // 1. Serene horizontal sweeping waves from back to front
  const rows = 5;
  const xStart = -HALF_W + 0.55;
  const xEnd = HALF_W - 0.55;
  const steps = 28;
  for (let r = 0; r < rows; r++) {
    const zBase = -HALF_D + 0.95 + (r / (rows - 1)) * (TRAY_D - 1.9);
    const reverse = r % 2 === 1;
    let prevX: number | null = null;
    let prevZ: number | null = null;
    for (let s = 0; s <= steps; s++) {
      const t = reverse ? 1 - s / steps : s / steps;
      const x = xStart + (xEnd - xStart) * t;
      const z = zBase + Math.sin(x * 0.55 + r * 0.4) * 0.24;
      if (minObstacleDist(x, z, obstacles) < 0.34) {
        prevX = null;
        prevZ = null;
        continue;
      }
      if (prevX !== null && prevZ !== null) {
        segs.push({ x0: prevX, y0: prevZ, x1: x, y1: z, prongs: 5 });
      }
      prevX = x;
      prevZ = z;
    }
  }

  // 2. Graceful concentric zen rings orbiting each main rock island & lantern
  const rings: Array<{ cx: number; cz: number; radii: number[] }> = [
    { cx: obstacles[0].x + 0.2, cz: obstacles[0].z + 0.22, radii: [1.55, 2.08] },
    { cx: obstacles[3].x + 0.25, cz: obstacles[3].z - 0.12, radii: [1.28, 1.76] },
    { cx: obstacles[5].x, cz: obstacles[5].z, radii: [1.2, 1.66] },
  ];
  for (const ring of rings) {
    for (const rad of ring.radii) {
      const arcSteps = 32;
      let prevX: number | null = null;
      let prevZ: number | null = null;
      for (let i = 0; i <= arcSteps; i++) {
        const a = (i / arcSteps) * Math.PI * 2;
        const x = ring.cx + Math.cos(a) * rad;
        const z = ring.cz + Math.sin(a) * rad;
        const inBounds =
          Math.abs(x) < HALF_W - 0.22 && Math.abs(z) < HALF_D - 0.22;
        if (!inBounds || minObstacleDist(x, z, obstacles) < 0.16) {
          prevX = null;
          prevZ = null;
          continue;
        }
        if (prevX !== null && prevZ !== null) {
          segs.push({ x0: prevX, y0: prevZ, x1: x, y1: z, prongs: 3 });
        }
        prevX = x;
        prevZ = z;
      }
    }
  }

  return segs;
}

const TRAY_W = 11.2;
const TRAY_D = 7.6;
const HALF_W = TRAY_W * 0.5;
const HALF_D = TRAY_D * 0.5;
const WALL_THICK = 0.46;
const WALL_HEIGHT = 0.72;
const SAND_BASE_Y = 0.36;

// Nearly exact square texels: 11.2 / 7.6 = 1.4737 ≈ 224 / 152 = 1.4737
const GRID_W = 224;
const GRID_H = 152;
const CELL_COUNT = GRID_W * GRID_H;
const HEIGHT_SCALE = 0.145;

interface Obstacle {
  x: number;
  z: number;
  rx: number;
  rz: number;
  angle: number;
}

const DEFAULT_OBSTACLES: ReadonlyArray<Obstacle> = [
  // Main standing rock (left-center island)
  { x: -2.25, z: -0.65, rx: 0.78, rz: 0.62, angle: 0.25 },
  // Companion leaning rock
  { x: -1.35, z: -0.25, rx: 0.55, rz: 0.46, angle: -0.4 },
  // Low foreground accent stone
  { x: -2.65, z: 0.32, rx: 0.44, rz: 0.38, angle: 0.7 },
  // Right-foreground stone pair
  { x: 1.95, z: 1.15, rx: 0.66, rz: 0.5, angle: -0.28 },
  { x: 2.75, z: 0.85, rx: 0.42, rz: 0.36, angle: 0.5 },
  // Yukimi-dōrō stone lantern footprint (right-rear)
  { x: 2.55, z: -1.35, rx: 0.76, rz: 0.76, angle: 0 },
];

function obstacleSignedDist(x: number, z: number, obs: Obstacle): number {
  const dx = x - obs.x;
  const dz = z - obs.z;
  const c = Math.cos(-obs.angle);
  const s = Math.sin(-obs.angle);
  const lx = (dx * c - dz * s) / obs.rx;
  const lz = (dx * s + dz * c) / obs.rz;
  return Math.sqrt(lx * lx + lz * lz) - 1.0;
}

function minObstacleDist(
  x: number,
  z: number,
  obstacles: ReadonlyArray<Obstacle>
): number {
  let d = Infinity;
  for (let i = 0; i < obstacles.length; i++) {
    const od = obstacleSignedDist(x, z, obstacles[i]);
    if (od < d) d = od;
  }
  return d;
}

function computeSunDir(deg: number, target: THREE.Vector3): THREE.Vector3 {
  const elev = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(deg, 15, 70));
  const azimuth = THREE.MathUtils.degToRad(-42);
  const cosE = Math.cos(elev);
  target.set(
    Math.sin(azimuth) * cosE,
    Math.sin(elev),
    Math.cos(azimuth) * cosE
  );
  return target.normalize();
}

function parseSurfaceMode(v: unknown): SurfaceMode {
  return v === 'water' ? 'water' : 'sand';
}

function parseRakeProngs(v: unknown): RakeProngs {
  if (v === '1' || v === '3' || v === '5') return v;
  return '5';
}

function parseSunAngle(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) {
    return THREE.MathUtils.clamp(v, 15, 70);
  }
  return 28;
}

function parseToolMode(v: unknown): ToolMode {
  return v === 'move-stone' ? 'move-stone' : 'rake';
}

function parseSeason(v: unknown): SeasonMode {
  if (v === 'none' || v === 'sakura' || v === 'snow') return v;
  return 'sakura';
}

function parseGuidePattern(v: unknown): GuidePattern {
  if (v === 'rings' || v === 'waves' || v === 'yinyang' || v === 'none') {
    return v;
  }
  return 'none';
}

/**
 * Generates a delicate 512x512 translucent warm-gold dashed guide texture
 * mapped precisely to the 3D tray dimensions (TRAY_W x TRAY_D).
 */
function createGuidePatternTexture(
  pattern: Exclude<GuidePattern, 'none'>,
  obstacles: ReadonlyArray<Obstacle>
): THREE.CanvasTexture {
  const SIZE = 512;
  const c = document.createElement('canvas');
  c.width = SIZE;
  c.height = SIZE;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, SIZE, SIZE);

  const cxOf = (wx: number) => ((wx + HALF_W) / TRAY_W) * SIZE;
  const cyOf = (wz: number) => ((wz + HALF_D) / TRAY_D) * SIZE;
  const rxOf = (wr: number) => (wr / TRAY_W) * SIZE;
  const ryOf = (wr: number) => (wr / TRAY_D) * SIZE;

  ctx.save();
  ctx.strokeStyle = 'rgba(244, 206, 120, 0.96)';
  ctx.fillStyle = 'rgba(244, 206, 120, 0.9)';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.shadowColor = 'rgba(255, 212, 124, 0.55)';
  ctx.shadowBlur = 5;

  if (pattern === 'rings') {
    // 2 straight outer border rake lanes
    ctx.lineWidth = 2.0;
    ctx.setLineDash([10, 9]);
    for (const inset of [0.38, 0.72]) {
      const x0 = cxOf(-HALF_W + inset);
      const y0 = cyOf(-HALF_D + inset);
      const w = rxOf(TRAY_W - inset * 2);
      const h = ryOf(TRAY_D - inset * 2);
      ctx.beginPath();
      ctx.roundRect(x0, y0, w, h, 14);
      ctx.stroke();
    }

    // Concentric Zen circles wrapping around each stone cluster & lantern
    const leftCluster = {
      x: (obstacles[0].x + obstacles[1].x + obstacles[2].x) / 3,
      z: (obstacles[0].z + obstacles[1].z + obstacles[2].z) / 3,
      radii: [1.45, 1.9, 2.35],
    };
    const rightCluster = {
      x: (obstacles[3].x + obstacles[4].x) / 2,
      z: (obstacles[3].z + obstacles[4].z) / 2,
      radii: [1.14, 1.56, 1.98],
    };
    const lanternCluster = {
      x: obstacles[5].x,
      z: obstacles[5].z,
      radii: [1.08, 1.5, 1.92],
    };

    const clusters = [leftCluster, rightCluster, lanternCluster];
    for (const cl of clusters) {
      const cx = cxOf(cl.x);
      const cy = cyOf(cl.z);
      cl.radii.forEach((rad, idx) => {
        ctx.lineWidth = idx === 0 ? 2.8 : 2.1;
        ctx.setLineDash(idx % 2 === 0 ? [9, 8] : [5, 8]);
        ctx.beginPath();
        ctx.ellipse(cx, cy, rxOf(rad), ryOf(rad), 0, 0, Math.PI * 2);
        ctx.stroke();
      });
    }

    // Subtle soft cutouts inside stone footprints so lines hug rather than cross rocks
    ctx.globalCompositeOperation = 'destination-out';
    ctx.shadowBlur = 0;
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(0,0,0,1)';
    for (const obs of obstacles) {
      ctx.save();
      ctx.translate(cxOf(obs.x), cyOf(obs.z));
      ctx.rotate(obs.angle);
      ctx.beginPath();
      ctx.ellipse(0, 0, rxOf(obs.rx * 1.05), ryOf(obs.rz * 1.05), 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  } else if (pattern === 'waves') {
    // Subtle inset frame border
    ctx.lineWidth = 1.6;
    ctx.setLineDash([8, 10]);
    ctx.strokeRect(cxOf(-HALF_W + 0.34), cyOf(-HALF_D + 0.34), rxOf(TRAY_W - 0.68), ryOf(TRAY_D - 0.68));

    // Rhythmic parallel horizontal sine waves flowing gracefully across tray
    const rows = 9;
    const steps = 96;
    for (let r = 0; r < rows; r++) {
      const zBase = -HALF_D + 0.72 + (r / (rows - 1)) * (TRAY_D - 1.44);
      const amp = 0.28 + Math.sin(r * 0.7) * 0.06;
      const phase = r * 0.42;
      ctx.lineWidth = r % 2 === 0 ? 2.6 : 1.9;
      ctx.setLineDash(r % 2 === 0 ? [12, 8] : [6, 9]);
      ctx.lineDashOffset = r * 6;
      ctx.beginPath();
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const wx = -HALF_W + 0.48 + t * (TRAY_W - 0.96);
        const wz =
          zBase +
          Math.sin(wx * 0.78 + phase) * amp +
          Math.sin(wx * 1.56 + phase * 0.5) * 0.045;
        const px = cxOf(wx);
        const py = cyOf(wz);
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
  } else {
    // Balanced sweeping S-curve twin-spiral Yin-Yang contours (world-space circular)
    const R = 3.0;
    const halfR = R * 0.5;
    const ox = cxOf(0);
    const oy = cyOf(0);

    // Subtle flanking horizontal rake lines guiding toward the center circle
    ctx.lineWidth = 1.6;
    ctx.setLineDash([7, 10]);
    for (const zLine of [-2.4, -1.2, 0, 1.2, 2.4]) {
      ctx.beginPath();
      ctx.moveTo(cxOf(-HALF_W + 0.35), cyOf(zLine));
      ctx.lineTo(cxOf(-Math.sqrt(Math.max(0, (R + 0.45) ** 2 - zLine ** 2)) - 0.2), cyOf(zLine));
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(cxOf(Math.sqrt(Math.max(0, (R + 0.45) ** 2 - zLine ** 2)) + 0.2), cyOf(zLine));
      ctx.lineTo(cxOf(HALF_W - 0.35), cyOf(zLine));
      ctx.stroke();
    }

    // Outer double halo rings
    ctx.lineWidth = 2.8;
    ctx.setLineDash([12, 8]);
    ctx.beginPath();
    ctx.ellipse(ox, oy, rxOf(R), ryOf(R), 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.lineWidth = 1.7;
    ctx.setLineDash([6, 9]);
    ctx.beginPath();
    ctx.ellipse(ox, oy, rxOf(R + 0.36), ryOf(R + 0.36), 0, 0, Math.PI * 2);
    ctx.stroke();

    // Sweeping central S-curve formed by two tangent semicircles in world space
    ctx.lineWidth = 2.9;
    ctx.setLineDash([11, 7]);
    ctx.beginPath();
    const sSteps = 48;
    for (let i = 0; i <= sSteps; i++) {
      const a = -Math.PI * 0.5 + (i / sSteps) * Math.PI;
      const wx = Math.cos(a) * halfR;
      const wz = -halfR + Math.sin(a) * halfR;
      if (i === 0) ctx.moveTo(cxOf(wx), cyOf(wz));
      else ctx.lineTo(cxOf(wx), cyOf(wz));
    }
    for (let i = 0; i <= sSteps; i++) {
      const a = -Math.PI * 0.5 - (i / sSteps) * Math.PI;
      const wx = Math.cos(a) * halfR;
      const wz = halfR + Math.sin(a) * halfR;
      ctx.lineTo(cxOf(wx), cyOf(wz));
    }
    ctx.stroke();

    // Twin delicate inner spirals + eye rings
    const drawSpiralEye = (centerZ: number, dir: 1 | -1) => {
      ctx.lineWidth = 2.1;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      const turns = 1.65;
      const spSteps = 64;
      for (let i = 0; i <= spSteps; i++) {
        const t = i / spSteps;
        const a = t * turns * Math.PI * 2 * dir + (dir > 0 ? 0 : Math.PI);
        const rad = 0.24 + t * 0.88;
        const wx = Math.cos(a) * rad;
        const wz = centerZ + Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(cxOf(wx), cyOf(wz));
        else ctx.lineTo(cxOf(wx), cyOf(wz));
      }
      ctx.stroke();

      // Inner small eye ring & dot
      ctx.lineWidth = 2.4;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.ellipse(cxOf(0), cyOf(centerZ), rxOf(0.36), ryOf(0.36), 0, 0, Math.PI * 2);
      ctx.stroke();

      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.ellipse(cxOf(0), cyOf(centerZ), rxOf(0.09), ryOf(0.09), 0, 0, Math.PI * 2);
      ctx.fill();
    };

    drawSpiralEye(-halfR, 1);
    drawSpiralEye(halfR, -1);
  }

  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function packHeightToTexture(
  height: Float32Array,
  aoMask: Uint8Array,
  texData: Uint8Array,
  texture: THREE.DataTexture,
  isWater: boolean
): void {
  const invRange = isWater ? 1.0 / 0.55 : 1.0;
  for (let i = 0; i < CELL_COUNT; i++) {
    const norm = Math.max(0, Math.min(1, height[i] * invRange * 0.5 + 0.5));
    const q = Math.max(0, Math.min(65535, Math.round(norm * 65535)));
    const idx = i * 4;
    texData[idx] = (q >> 8) & 0xff;
    texData[idx + 1] = q & 0xff;
    texData[idx + 2] = aoMask[i];
    texData[idx + 3] = 255;
  }
  texture.needsUpdate = true;
}

function buildObstacleMasks(
  aoMask: Uint8Array,
  solidMask: Uint8Array,
  obstacles: ReadonlyArray<Obstacle>,
  liftedIndex = -1
): void {
  for (let j = 0; j < GRID_H; j++) {
    // j = 0 maps to uv.y = 0 -> world z = +HALF_D (PlaneGeometry rotated -PI/2 on X)
    const z = (0.5 - (j + 0.5) / GRID_H) * TRAY_D;
    for (let i = 0; i < GRID_W; i++) {
      const x = ((i + 0.5) / GRID_W - 0.5) * TRAY_W;
      const idx = j * GRID_W + i;
      let solid = 0;
      let obsAO = 1;
      for (let k = 0; k < obstacles.length; k++) {
        const od = obstacleSignedDist(x, z, obstacles[k]);
        if (k === liftedIndex) {
          // Soft hovering shadow halo while stone/lantern is lifted
          const hoverAO = od < 0 ? 0.68 : Math.min(1, 0.68 + od * 0.65);
          if (hoverAO < obsAO) obsAO = hoverAO;
        } else {
          if (od < -0.04) solid = 1;
          const groundedAO = od < 0 ? 0.35 : Math.min(1, 0.35 + od * 0.95);
          if (groundedAO < obsAO) obsAO = groundedAO;
        }
      }
      solidMask[idx] = solid;

      // Subtle edge vignette at tray frame
      const edgeX = Math.min(HALF_W - Math.abs(x), HALF_W) / 0.85;
      const edgeZ = Math.min(HALF_D - Math.abs(z), HALF_D) / 0.85;
      const edgeAO = Math.min(1, 0.72 + Math.min(edgeX, edgeZ) * 0.28);
      aoMask[idx] = Math.round(Math.min(1, obsAO * edgeAO) * 255);
    }
  }
}

/**
 * Classic pre-raked karesansui pattern:
 * serene sweeping horizontal lines flowing around concentric rings
 * radiating outward from the rock cluster and Yukimi-dōrō lantern.
 */
function fillZenDefaultPattern(
  height: Float32Array,
  obstacles: ReadonlyArray<Obstacle>
): void {
  for (let j = 0; j < GRID_H; j++) {
    // j = 0 maps to uv.y = 0 -> world z = +HALF_D
    const z = (0.5 - (j + 0.5) / GRID_H) * TRAY_D;
    for (let i = 0; i < GRID_W; i++) {
      const x = ((i + 0.5) / GRID_W - 0.5) * TRAY_W;
      const idx = j * GRID_W + i;

      // Flow warp gently bending lines around rock clusters
      const dLeft = Math.hypot((x + 2.05) * 0.88, (z + 0.25) * 1.12);
      const dRight = Math.hypot((x - 2.3) * 0.92, (z - 1.0) * 1.15);
      const dLantern = Math.hypot((x - 2.55) * 1.0, (z + 1.35) * 1.0);

      // Gentle ocean-like horizontal ripples across the whole garden
      const flowWarp =
        Math.sin(x * 0.42 + 0.35) * 0.16 +
        Math.cos(x * 0.78 - z * 0.25) * 0.06;
      const baseWave = Math.sin((z + flowWarp) * 14.5) * 0.52;

      // Concentric rings around the main triad, foreground stones, and lantern
      const ringLeft = Math.sin(dLeft * 15.8) * 0.74;
      const ringRight = Math.sin(dRight * 15.8) * 0.72;
      const ringLantern = Math.sin(dLantern * 15.8) * 0.74;

      const wLeft = 1.0 - THREE.MathUtils.smoothstep(dLeft, 1.35, 2.55);
      const wRight = 1.0 - THREE.MathUtils.smoothstep(dRight, 1.15, 2.05);
      const wLantern = 1.0 - THREE.MathUtils.smoothstep(dLantern, 1.15, 2.05);

      let h = baseWave;
      h = THREE.MathUtils.lerp(h, ringLeft, wLeft);
      h = THREE.MathUtils.lerp(h, ringRight, wRight * 0.9);
      h = THREE.MathUtils.lerp(h, ringLantern, wLantern);

      // Slightly flatten directly under rocks and lantern base
      const od = minObstacleDist(x, z, obstacles);
      const obsFade = THREE.MathUtils.smoothstep(od, -0.05, 0.22);
      h *= obsFade;

      // Gently taper right against wooden tray walls
      const wallX = THREE.MathUtils.smoothstep(HALF_W - Math.abs(x), 0.0, 0.22);
      const wallZ = THREE.MathUtils.smoothstep(HALF_D - Math.abs(z), 0.0, 0.22);
      h *= 0.2 + 0.8 * Math.min(wallX, wallZ);

      // Shape slightly sharper ridges like real triangular bamboo rake tines
      const ridge = Math.sign(h) * Math.pow(Math.abs(h), 0.88);
      height[idx] = THREE.MathUtils.clamp(ridge * 0.78, -1, 1);
    }
  }
}

function createRockMesh(
  seed: number,
  rx: number,
  ry: number,
  rz: number,
  mossStrength = 0.65
): THREE.Mesh {
  const geom = new THREE.IcosahedronGeometry(1, 2);
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();

  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n1 = Math.sin(v.x * 3.1 + seed) * Math.cos(v.z * 2.7 - seed * 0.7);
    const n2 = Math.cos(v.y * 4.3 + v.x * 2.2 + seed * 1.4) * 0.45;
    const n3 = Math.sin(v.z * 5.1 - v.y * 3.3 + seed * 0.3) * 0.2;
    const disp = 1.0 + (n1 * 0.14 + n2 * 0.12 + n3 * 0.08);
    v.multiplyScalar(disp);

    // Subtle faceted flat ledges on top & flattened stable base
    if (v.y < -0.35) {
      v.y = -0.35 + (v.y + 0.35) * 0.22;
    }
    if (v.y > 0.62) {
      v.y = 0.62 + (v.y - 0.62) * 0.58;
    }
    pos.setXYZ(i, v.x * rx, v.y * ry, v.z * rz);
  }
  geom.computeVertexNormals();

  // Vertex colors: dark wet blue-slate granite + subtle lichen + soft moss on top
  const norm = geom.attributes.normal as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const cGranite = new THREE.Color('#34393e');
  const cLight = new THREE.Color('#565c62');
  const cMoss = new THREE.Color('#4d6238');
  const cTemp = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const ny = norm.getY(i);
    const px = pos.getX(i);
    const pz = pos.getZ(i);
    const speckle = 0.5 + 0.5 * Math.sin(px * 9.3 + pz * 11.7 + seed * 2.1);
    cTemp.copy(cGranite).lerp(cLight, speckle * 0.42);

    const mossNoise = 0.5 + 0.5 * Math.sin(px * 6.5 - pz * 5.2 + seed);
    const mossMask =
      THREE.MathUtils.smoothstep(ny, 0.42, 0.85) *
      THREE.MathUtils.smoothstep(mossNoise, 0.28, 0.78) *
      mossStrength;
    cTemp.lerp(cMoss, mossMask);

    colors[i * 3] = cTemp.r;
    colors[i * 3 + 1] = cTemp.g;
    colors[i * 3 + 2] = cTemp.b;
  }
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.88,
    metalness: 0.04,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function createYukimiLantern(): {
  group: THREE.Group;
  flameLight: THREE.PointLight;
  flameMesh: THREE.Mesh;
} {
  const group = new THREE.Group();

  const stoneTex = createGrainTexture(128, '#959188', 20);
  const stoneMat = new THREE.MeshStandardMaterial({
    map: stoneTex,
    roughness: 0.9,
    metalness: 0.03,
  });
  const mossCapMat = new THREE.MeshStandardMaterial({
    color: '#5a6a44',
    roughness: 0.94,
    metalness: 0.02,
  });

  // 3 curved arched legs
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.35;
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(Math.cos(a) * 0.52, -0.05, Math.sin(a) * 0.52),
      new THREE.Vector3(Math.cos(a) * 0.44, 0.22, Math.sin(a) * 0.44),
      new THREE.Vector3(Math.cos(a) * 0.28, 0.42, Math.sin(a) * 0.28),
      new THREE.Vector3(Math.cos(a) * 0.14, 0.48, Math.sin(a) * 0.14),
    ]);
    const leg = new THREE.Mesh(new THREE.TubeGeometry(curve, 12, 0.075, 8, false), stoneMat);
    leg.castShadow = true;
    leg.receiveShadow = true;
    group.add(leg);
  }

  // Hexagonal middle platform (chūdai)
  const platform = new THREE.Mesh(
    new THREE.CylinderGeometry(0.46, 0.36, 0.13, 6),
    stoneMat
  );
  platform.position.y = 0.51;
  platform.castShadow = true;
  platform.receiveShadow = true;
  group.add(platform);

  // Firebox floor & ring
  const fireboxBase = new THREE.Mesh(
    new THREE.CylinderGeometry(0.32, 0.34, 0.06, 6),
    stoneMat
  );
  fireboxBase.position.y = 0.6;
  fireboxBase.castShadow = true;
  group.add(fireboxBase);

  // 6 carved firebox pillars
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    const pillar = new THREE.Mesh(
      new THREE.BoxGeometry(0.055, 0.32, 0.055),
      stoneMat
    );
    pillar.position.set(Math.cos(a) * 0.24, 0.78, Math.sin(a) * 0.24);
    pillar.rotation.y = -a;
    pillar.castShadow = true;
    group.add(pillar);
  }

  // Warm shoji paper inner glow core
  const flameMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(0.17, 0.17, 0.26, 6),
    new THREE.MeshBasicMaterial({
      color: '#ffbe6b',
      transparent: true,
      opacity: 0.92,
    })
  );
  flameMesh.position.y = 0.77;
  group.add(flameMesh);

  // Inner flickering warm light
  const flameLight = new THREE.PointLight('#ff9d42', 2.6, 5.2, 1.8);
  flameLight.position.set(0, 0.8, 0);
  group.add(flameLight);

  // Broad sweeping hexagonal pagoda roof (kasa)
  const roofProfile = [
    new THREE.Vector2(0.01, 0.36),
    new THREE.Vector2(0.14, 0.33),
    new THREE.Vector2(0.34, 0.23),
    new THREE.Vector2(0.58, 0.11),
    new THREE.Vector2(0.76, 0.05),
    new THREE.Vector2(0.84, 0.07),
    new THREE.Vector2(0.81, 0.01),
    new THREE.Vector2(0.68, -0.02),
    new THREE.Vector2(0.28, -0.02),
    new THREE.Vector2(0.01, 0.0),
  ];
  const roofGeom = new THREE.LatheGeometry(roofProfile, 6);
  roofGeom.computeVertexNormals();
  const roof = new THREE.Mesh(roofGeom, stoneMat);
  roof.position.y = 0.95;
  roof.castShadow = true;
  roof.receiveShadow = true;
  group.add(roof);

  // Subtle moss tuft on roof slope
  const mossPatch = new THREE.Mesh(
    new THREE.SphereGeometry(0.18, 10, 8),
    mossCapMat
  );
  mossPatch.scale.set(1.5, 0.22, 1.0);
  mossPatch.position.set(-0.34, 1.12, 0.19);
  mossPatch.rotation.z = 0.42;
  group.add(mossPatch);

  // Lotus finial (hōju)
  const finialBase = new THREE.Mesh(
    new THREE.CylinderGeometry(0.13, 0.16, 0.07, 6),
    stoneMat
  );
  finialBase.position.y = 1.32;
  group.add(finialBase);

  const finialBulb = new THREE.Mesh(
    new THREE.SphereGeometry(0.095, 10, 8),
    stoneMat
  );
  finialBulb.scale.set(1, 1.25, 1);
  finialBulb.position.y = 1.43;
  finialBulb.castShadow = true;
  group.add(finialBulb);

  const finialTip = new THREE.Mesh(
    new THREE.ConeGeometry(0.045, 0.12, 8),
    stoneMat
  );
  finialTip.position.y = 1.56;
  group.add(finialTip);

  return { group, flameLight, flameMesh };
}

function createBonsaiPine(seed: number, archSign: 1 | -1): {
  group: THREE.Group;
  canopyGroup: THREE.Group;
} {
  const group = new THREE.Group();
  const canopyGroup = new THREE.Group();
  group.add(canopyGroup);

  const barkMat = new THREE.MeshStandardMaterial({
    color: '#4c3829',
    roughness: 0.94,
    metalness: 0.02,
  });

  const potMat = new THREE.MeshStandardMaterial({
    color: '#2c3035',
    roughness: 0.72,
    metalness: 0.1,
  });

  const mossMat = new THREE.MeshStandardMaterial({
    color: '#486035',
    roughness: 0.95,
  });

  // Low dark ceramic plinth pot beside the tray corner
  const pot = new THREE.Mesh(
    new THREE.CylinderGeometry(0.88, 0.74, 0.42, 16),
    potMat
  );
  pot.position.y = 0.21;
  pot.castShadow = true;
  pot.receiveShadow = true;
  group.add(pot);

  const rim = new THREE.Mesh(
    new THREE.TorusGeometry(0.86, 0.055, 8, 24),
    potMat
  );
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 0.42;
  group.add(rim);

  const soilMound = new THREE.Mesh(
    new THREE.SphereGeometry(0.81, 14, 8),
    mossMat
  );
  soilMound.scale.set(1, 0.22, 1);
  soilMound.position.y = 0.39;
  soilMound.receiveShadow = true;
  group.add(soilMound);

  // Gnarled arching primary trunk
  const trunkCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.38, 0),
    new THREE.Vector3(archSign * 0.22, 0.95, archSign * 0.08),
    new THREE.Vector3(archSign * 0.85, 1.52, archSign * 0.35),
    new THREE.Vector3(archSign * 1.48, 1.92, archSign * 0.72),
    new THREE.Vector3(archSign * 2.02, 2.24, archSign * 0.94),
  ]);
  const trunk = new THREE.Mesh(
    new THREE.TubeGeometry(trunkCurve, 22, 0.145, 9, false),
    barkMat
  );
  trunk.castShadow = true;
  trunk.receiveShadow = true;
  group.add(trunk);

  // Secondary graceful branches
  const branches: Array<{ pts: THREE.Vector3[]; rad: number }> = [
    {
      pts: [
        new THREE.Vector3(archSign * 0.72, 1.42, archSign * 0.28),
        new THREE.Vector3(archSign * 0.48, 1.78, -archSign * 0.12),
        new THREE.Vector3(archSign * 0.22, 2.05, -archSign * 0.42),
      ],
      rad: 0.075,
    },
    {
      pts: [
        new THREE.Vector3(archSign * 1.32, 1.8, archSign * 0.62),
        new THREE.Vector3(archSign * 1.62, 1.72, archSign * 1.18),
        new THREE.Vector3(archSign * 1.95, 1.88, archSign * 1.42),
      ],
      rad: 0.068,
    },
    {
      pts: [
        new THREE.Vector3(archSign * 1.62, 2.02, archSign * 0.78),
        new THREE.Vector3(archSign * 1.42, 2.38, archSign * 0.56),
        new THREE.Vector3(archSign * 1.25, 2.66, archSign * 0.42),
      ],
      rad: 0.06,
    },
  ];

  for (const b of branches) {
    const bMesh = new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(b.pts), 12, b.rad, 7, false),
      barkMat
    );
    bMesh.castShadow = true;
    group.add(bMesh);
  }

  // Layered cloud-pruned emerald/olive pine needle pads
  const needlePalette = ['#2d4c32', '#3a5d3b', '#496c40', '#243d29'];
  const padSpecs = [
    { x: archSign * 2.06, y: 2.34, z: archSign * 0.96, sx: 0.68, sy: 0.23, sz: 0.56 },
    { x: archSign * 1.68, y: 2.24, z: archSign * 0.78, sx: 0.52, sy: 0.2, sz: 0.44 },
    { x: archSign * 1.24, y: 2.74, z: archSign * 0.42, sx: 0.56, sy: 0.21, sz: 0.48 },
    { x: archSign * 1.96, y: 1.96, z: archSign * 1.42, sx: 0.5, sy: 0.18, sz: 0.42 },
    { x: archSign * 0.24, y: 2.12, z: -archSign * 0.42, sx: 0.54, sy: 0.2, sz: 0.45 },
    { x: archSign * 0.78, y: 1.92, z: archSign * 0.08, sx: 0.42, sy: 0.17, sz: 0.36 },
  ];

  padSpecs.forEach((p, idx) => {
    const baseColor = needlePalette[(idx + seed) % needlePalette.length];
    const padMat = new THREE.MeshStandardMaterial({
      color: baseColor,
      roughness: 0.92,
      metalness: 0.02,
    });
    const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 2), padMat);
    puff.scale.set(p.sx, p.sy, p.sz);
    puff.position.set(p.x, p.y, p.z);
    puff.castShadow = true;
    puff.receiveShadow = true;
    canopyGroup.add(puff);

    // Subtle secondary needle tier
    const subMat = new THREE.MeshStandardMaterial({
      color: needlePalette[(idx + seed + 1) % needlePalette.length],
      roughness: 0.9,
      metalness: 0.02,
    });
    const sub = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), subMat);
    sub.scale.set(p.sx * 0.68, p.sy * 0.85, p.sz * 0.68);
    sub.position.set(p.x + archSign * 0.08, p.y + p.sy * 0.55, p.z - 0.05);
    sub.castShadow = true;
    canopyGroup.add(sub);
  });

  return { group, canopyGroup };
}

function createSoftMoteTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 32;
  c.height = 32;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(16, 16, 1, 16, 16, 15);
  grad.addColorStop(0, 'rgba(255, 248, 232, 0.95)');
  grad.addColorStop(0.45, 'rgba(255, 242, 214, 0.42)');
  grad.addColorStop(1, 'rgba(255, 242, 214, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 32, 32);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

function createSakuraPetalGeometry(): THREE.BufferGeometry {
  // Delicate slightly cupped, notched cherry-blossom petal ellipse
  const shape = new THREE.Shape();
  shape.moveTo(0, -0.095);
  shape.bezierCurveTo(0.068, -0.078, 0.088, 0.015, 0.042, 0.076);
  shape.bezierCurveTo(0.022, 0.092, 0.01, 0.082, 0, 0.056);
  shape.bezierCurveTo(-0.01, 0.082, -0.022, 0.092, -0.042, 0.076);
  shape.bezierCurveTo(-0.088, 0.015, -0.068, -0.078, 0, -0.095);

  const geom = new THREE.ShapeGeometry(shape, 5);
  const pos = geom.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    // Gentle organic cup & curl along tip
    const zCurl = (px * px) * 5.2 - (py * py) * 1.8;
    pos.setZ(i, zCurl);
  }
  geom.computeVertexNormals();
  return geom;
}

function createSnowflakeGeometry(): THREE.BufferGeometry {
  // Crisp miniature 6-pointed star flake silhouette
  const shape = new THREE.Shape();
  const points = 12;
  const outer = 0.075;
  const inner = 0.032;
  for (let i = 0; i < points; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (i / points) * Math.PI * 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  return new THREE.ShapeGeometry(shape, 1);
}

interface DraggableProp {
  index: number;
  kind: 'rock' | 'lantern';
  object: THREE.Object3D;
  pickTargets: THREE.Object3D[];
  baseY: number;
  curYOffset: number;
  targetX: number;
  targetZ: number;
  defaultX: number;
  defaultZ: number;
  clearanceR: number;
}

interface SeasonParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  spinX: number;
  spinY: number;
  spinZ: number;
  swayPhase: number;
  baseScale: number;
  floating: boolean;
  floatAge: number;
  floatLife: number;
  rippleDone: boolean;
}

const SURFACE_VERT = /* glsl */ `
  uniform sampler2D uHeightTex;
  uniform vec2 uGridSize;
  uniform float uHeightScale;
  uniform float uIsWater;

  varying vec2 vUv;
  varying vec3 vWorldPos;

  float decode16(vec2 rg) {
    return (rg.r * 255.0 * 256.0 + rg.g * 255.0) / 65535.0;
  }

  float sampleHeightBilinear(vec2 uv) {
    vec2 p = clamp(uv, 0.0, 1.0) * uGridSize - 0.5;
    vec2 f = fract(p);
    vec2 base = (floor(p) + 0.5) / uGridSize;
    vec2 stepUv = 1.0 / uGridSize;

    float h00 = decode16(texture2D(uHeightTex, clamp(base, 0.0, 1.0)).rg);
    float h10 = decode16(texture2D(uHeightTex, clamp(base + vec2(stepUv.x, 0.0), 0.0, 1.0)).rg);
    float h01 = decode16(texture2D(uHeightTex, clamp(base + vec2(0.0, stepUv.y), 0.0, 1.0)).rg);
    float h11 = decode16(texture2D(uHeightTex, clamp(base + stepUv, 0.0, 1.0)).rg);

    float h0 = mix(h00, h10, f.x);
    float h1 = mix(h01, h11, f.x);
    return mix(h0, h1, f.y) * 2.0 - 1.0;
  }

  void main() {
    vUv = uv;
    float h = sampleHeightBilinear(uv);
    float dispScale = mix(uHeightScale, uHeightScale * 0.65, uIsWater);
    vec3 pos = position;
    pos.z += h * dispScale;

    vec4 worldPosition = modelMatrix * vec4(pos, 1.0);
    vWorldPos = worldPosition.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const SURFACE_FRAG = /* glsl */ `
  uniform sampler2D uHeightTex;
  uniform vec2 uGridSize;
  uniform vec2 uTraySize;
  uniform float uHeightScale;
  uniform vec3 uSunDir;
  uniform vec3 uLanternPos;
  uniform float uLanternIntensity;
  uniform float uIsWater;
  uniform float uTime;
  uniform sampler2D uQuartzTex;

  varying vec2 vUv;
  varying vec3 vWorldPos;

  float decode16(vec2 rg) {
    return (rg.r * 255.0 * 256.0 + rg.g * 255.0) / 65535.0;
  }

  float sampleHeightBilinear(vec2 uv) {
    vec2 p = clamp(uv, 0.0, 1.0) * uGridSize - 0.5;
    vec2 f = fract(p);
    vec2 base = (floor(p) + 0.5) / uGridSize;
    vec2 stepUv = 1.0 / uGridSize;

    float h00 = decode16(texture2D(uHeightTex, clamp(base, 0.0, 1.0)).rg);
    float h10 = decode16(texture2D(uHeightTex, clamp(base + vec2(stepUv.x, 0.0), 0.0, 1.0)).rg);
    float h01 = decode16(texture2D(uHeightTex, clamp(base + vec2(0.0, stepUv.y), 0.0, 1.0)).rg);
    float h11 = decode16(texture2D(uHeightTex, clamp(base + stepUv, 0.0, 1.0)).rg);

    float h0 = mix(h00, h10, f.x);
    float h1 = mix(h01, h11, f.x);
    return mix(h0, h1, f.y) * 2.0 - 1.0;
  }

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float sandShadow(vec2 uv, float h0, vec3 sunDir) {
    float slope = sunDir.y / max(0.08, length(sunDir.xz));
    // PlaneGeometry rotated -PI/2 on X maps +uv.y toward -Z
    vec2 sunXZ = normalize(sunDir.xz);
    vec2 stepDir = vec2(sunXZ.x, -sunXZ.y) / uTraySize;
    float shade = 1.0;
    for (int i = 1; i <= 8; i++) {
      float fi = float(i);
      float dist = fi * 0.068;
      vec2 suv = uv + stepDir * dist;
      if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) break;
      float sh = sampleHeightBilinear(suv);
      float rayH = h0 + (slope * dist) / uHeightScale;
      float diff = sh - rayH;
      if (diff > 0.02) {
        shade = min(shade, 1.0 - smoothstep(0.02, 0.34, diff) * 0.62);
      }
    }
    return shade;
  }

  void main() {
    vec2 texel = 1.0 / uGridSize;
    vec2 uvFlip = vec2(vUv.x, 1.0 - vUv.y);
    float hC = sampleHeightBilinear(vUv);
    float hL = sampleHeightBilinear(vUv - vec2(texel.x, 0.0));
    float hR = sampleHeightBilinear(vUv + vec2(texel.x, 0.0));
    float hD = sampleHeightBilinear(vUv - vec2(0.0, texel.y));
    float hU = sampleHeightBilinear(vUv + vec2(0.0, texel.y));

    float obsAO = texture2D(uHeightTex, vUv).b;
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 sunDir = normalize(uSunDir);

    // Subtle Yukimi-dōrō warm lantern falloff
    vec3 lVec = uLanternPos - vWorldPos;
    float lDist = length(lVec);
    vec3 lDir = lVec / max(0.001, lDist);
    float lAtten = uLanternIntensity / (1.0 + lDist * lDist * 0.38);

    if (uIsWater < 0.5) {
      // === DRY KARESANSUI SAND ===
      float worldDx = uTraySize.x / uGridSize.x * 2.0;
      float worldDz = uTraySize.y / uGridSize.y * 2.0;
      float dhdx = (hR - hL) * uHeightScale * 1.18 / worldDx;
      // PlaneGeometry is rotated -PI/2 on X, so +uv.y maps toward -Z in world space
      float dhdz = -(hU - hD) * uHeightScale * 1.18 / worldDz;
      vec3 N = normalize(vec3(-dhdx, 1.0, -dhdz));

      // Gentle ambient occlusion in troughs and near rock bases
      float curvature = clamp((hL + hR + hD + hU) * 0.25 - hC, -0.5, 0.5);
      float troughAO = clamp(0.84 + hC * 0.14 - curvature * 0.55, 0.56, 1.06);
      float ao = troughAO * mix(0.62, 1.0, obsAO);

      // Raking sunlight + self-shadowing across rake ridges
      float ndl = max(0.0, dot(N, sunDir));
      float hShadow = sandShadow(vUv, hC, sunDir);
      float direct = ndl * hShadow;

      // Micro-quartz sparkle grain enhanced with procedural quartz-sand roughness map
      vec2 grainCoord = floor(uvFlip * vec2(740.0, 500.0));
      float grain = hash12(grainCoord);
      float sparkleNoise = hash12(grainCoord * 1.37 + 19.3);
      float qRough = texture2D(uQuartzTex, uvFlip * vec2(4.5, 3.0)).r;
      float qGlint = smoothstep(0.45, 0.14, qRough);
      vec3 H = normalize(sunDir + V);
      float ndh = max(0.0, dot(N, H));
      float microSparkle =
        (smoothstep(0.962, 0.998, sparkleNoise) * 0.52 + qGlint * 0.34) *
        pow(ndh, 14.0) *
        hShadow;

      vec3 sandLit = vec3(0.925, 0.892, 0.835);
      vec3 sandBase = vec3(0.835, 0.798, 0.738) + (grain - 0.5) * 0.032;
      vec3 sandShadow = vec3(0.425, 0.405, 0.382);

      // Subtle cool sky hemisphere fill + warm sun bounce
      float hemi = N.y * 0.5 + 0.5;
      vec3 ambient = mix(vec3(0.18, 0.18, 0.20), vec3(0.38, 0.40, 0.43), hemi) * ao;

      vec3 color = mix(sandShadow, sandLit, smoothstep(0.0, 0.92, direct)) * 0.68;
      color += sandBase * ambient * 0.88;
      color += vec3(1.0, 0.95, 0.86) * microSparkle;

      // Warm amber glow from Yukimi-dōrō lantern on sand ridges
      float lNdl = max(0.0, dot(N, lDir)) * 0.8 + 0.2;
      color += vec3(1.0, 0.62, 0.28) * lAtten * lNdl * 0.42;

      gl_FragColor = vec4(color, 1.0);
    } else {
      // === SERENE JADE-TEAL REFLECTING WATER POOL ===
      float worldDx = uTraySize.x / uGridSize.x * 2.0;
      float worldDz = uTraySize.y / uGridSize.y * 2.0;
      float dhdx = (hR - hL) * uHeightScale * 2.6 / worldDx;
      float dhdz = -(hU - hD) * uHeightScale * 2.6 / worldDz;
      vec3 N = normalize(vec3(-dhdx, 1.0, -dhdz));

      // Shimmering underwater caustics driven by dual ripples + wave slope convergence
      vec2 cp = vWorldPos.xz * 1.65 + N.xz * 1.35;
      float c1 = sin(cp.x * 2.7 + uTime * 0.9 + sin(cp.y * 2.1 - uTime * 0.7));
      float c2 = sin(cp.y * 3.1 - uTime * 0.8 + cos(cp.x * 2.4 + uTime * 0.65));
      float causticPattern = pow(max(0.0, (c1 + c2) * 0.5), 3.0);
      float convergence = clamp(((hL + hR + hD + hU) * 0.25 - hC) * 4.5, 0.0, 1.0);
      float caustic = clamp(causticPattern * 0.55 + convergence * 0.85, 0.0, 1.25);

      // Deep jade-teal floor tinted slightly lighter near tray edges & rocks
      float edgeDist = min(
        min(vUv.x, 1.0 - vUv.x) * uTraySize.x,
        min(vUv.y, 1.0 - vUv.y) * uTraySize.y
      );
      float shallow = (1.0 - smoothstep(0.0, 0.9, edgeDist)) * 0.55 + (1.0 - obsAO) * 0.7;
      vec3 deepJade = vec3(0.055, 0.215, 0.235);
      vec3 shallowJade = vec3(0.165, 0.425, 0.415);
      vec3 waterBody = mix(deepJade, shallowJade, clamp(shallow, 0.0, 1.0));
      waterBody *= mix(0.68, 1.0, obsAO);

      // Underwater sandy pebbles caustics shimmer
      waterBody += vec3(0.32, 0.68, 0.64) * caustic * 0.34 * obsAO;

      // Fresnel sky reflection
      float fresnel = pow(1.0 - max(0.0, dot(N, V)), 3.2);
      vec3 skyRefl = mix(vec3(0.18, 0.29, 0.34), vec3(0.55, 0.68, 0.74), clamp(N.y * 0.8 + 0.2, 0.0, 1.0));

      // Crisp warm sun specular highlight
      vec3 H = normalize(sunDir + V);
      float spec = pow(max(0.0, dot(N, H)), 110.0) * 1.45;
      float softSpec = pow(max(0.0, dot(N, H)), 24.0) * 0.24;

      // Soft meniscus highlight hugging rocks & walls
      float meniscus = smoothstep(0.45, 0.82, 1.0 - obsAO) * (0.28 + 0.14 * sin(uTime * 1.4 + vWorldPos.x * 3.0));

      vec3 color = mix(waterBody, skyRefl, fresnel * 0.62 + 0.08);
      color += vec3(1.0, 0.94, 0.82) * (spec + softSpec);
      color += vec3(0.62, 0.82, 0.80) * meniscus * 0.28;

      // Warm golden lantern reflection on water ripples
      vec3 lH = normalize(lDir + V);
      float lSpec = pow(max(0.0, dot(N, lH)), 42.0) * lAtten * 0.95;
      color += vec3(1.0, 0.66, 0.28) * (lSpec + lAtten * 0.18);

      gl_FragColor = vec4(color, 1.0);
    }
  }
`;

export const ZenSandScene = forwardRef<SceneHandle, SceneProps>(
  function ZenSandScene({ values, paused, muted, onCanvasThemeChange }, ref) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const [statusText, setStatusText] = useState<string | null>(null);
    const statusTimerRef = useRef<number | null>(null);

    const stateRef = useRef<{
      paused: boolean;
      muted: boolean;
      surfaceMode: SurfaceMode;
      rakeProngs: RakeProngs;
      sunAngle: number;
      toolMode: ToolMode;
      season: SeasonMode;
      guidePattern: GuidePattern;
    }>({
      paused,
      muted,
      surfaceMode: parseSurfaceMode(values.surfaceMode),
      rakeProngs: parseRakeProngs(values.rakeProngs),
      sunAngle: parseSunAngle(values.sunAngle),
      toolMode: parseToolMode(values.toolMode),
      season: parseSeason(values.season),
      guidePattern: parseGuidePattern(values.guidePattern),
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
      stateRef.current.surfaceMode = parseSurfaceMode(values.surfaceMode);
      stateRef.current.rakeProngs = parseRakeProngs(values.rakeProngs);
      stateRef.current.sunAngle = parseSunAngle(values.sunAngle);
      stateRef.current.toolMode = parseToolMode(values.toolMode);
      stateRef.current.season = parseSeason(values.season);
      stateRef.current.guidePattern = parseGuidePattern(values.guidePattern);
      apiRef.current?.syncParams();
    }, [
      values.surfaceMode,
      values.rakeProngs,
      values.sunAngle,
      values.toolMode,
      values.season,
      values.guidePattern,
    ]);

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

      const renderer = createDioramaRenderer(canvas, { exposure: 1.06 });
      const scene = new THREE.Scene();
      scene.background = createGradientBackdropTexture('#1e2228', '#0d1014', '#161a20');
      scene.fog = new THREE.Fog('#12151a', 24, 48);

      const camera = new THREE.PerspectiveCamera(36, 1.6, 0.1, 100);
      camera.position.set(0.35, 9.6, 11.4);

      const controls = new OrbitControls(camera, canvas);
      controls.enableDamping = true;
      controls.dampingFactor = 0.065;
      controls.target.set(0, 0.35, 0.1);
      controls.minDistance = 6.2;
      controls.maxDistance = 24;
      controls.maxPolarAngle = Math.PI * 0.46;
      controls.minPolarAngle = 0.16;
      controls.update();

      // Lighting rig
      const hemiLight = new THREE.HemisphereLight('#c4d3e3', '#3d342b', 0.62);
      scene.add(hemiLight);

      const sunLight = new THREE.DirectionalLight('#fff1da', 2.45);
      sunLight.castShadow = true;
      sunLight.shadow.mapSize.set(1024, 1024);
      sunLight.shadow.camera.near = 2;
      sunLight.shadow.camera.far = 36;
      sunLight.shadow.camera.left = -9.5;
      sunLight.shadow.camera.right = 9.5;
      sunLight.shadow.camera.top = 9.5;
      sunLight.shadow.camera.bottom = -9.5;
      sunLight.shadow.bias = -0.0006;
      scene.add(sunLight);

      const rimLight = new THREE.DirectionalLight('#7ea1b8', 0.52);
      rimLight.position.set(8, 5, -9);
      scene.add(rimLight);

      const sunDir = new THREE.Vector3();
      const applySunAngle = () => {
        computeSunDir(stateRef.current.sunAngle, sunDir);
        sunLight.position.copy(sunDir).multiplyScalar(16);
      };
      applySunAngle();

      // Dark slate desk surface
      const deskTex = createGrainTexture(128, '#23272d', 12);
      deskTex.repeat.set(8, 8);
      const desk = new THREE.Mesh(
        new THREE.PlaneGeometry(58, 58),
        new THREE.MeshStandardMaterial({
          map: deskTex,
          roughness: 0.88,
          metalness: 0.08,
        })
      );
      desk.rotation.x = -Math.PI / 2;
      desk.position.y = 0;
      desk.receiveShadow = true;
      scene.add(desk);

      // Entire tray group (oscillates smoothly during shakeReset!)
      const trayGroup = new THREE.Group();
      scene.add(trayGroup);

      // Warm walnut wooden frame (PBR multi-map)
      const walnutMaps = createPBRMaterialMaps('walnut', { repeatX: 2, repeatY: 2 });
      const quartzMaps = createPBRMaterialMaps('quartz-sand', { repeatX: 1, repeatY: 1 });
      const woodMat = new THREE.MeshStandardMaterial({
        map: walnutMaps.map,
        normalMap: walnutMaps.normalMap,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughnessMap: walnutMaps.roughnessMap,
        roughness: 1.0,
        metalness: 0.04,
      });
      const woodDarkMat = new THREE.MeshStandardMaterial({
        color: '#3c2616',
        roughness: 0.72,
        metalness: 0.04,
      });
      const brassMat = new THREE.MeshStandardMaterial({
        color: '#c49b56',
        roughness: 0.32,
        metalness: 0.78,
      });

      // Solid bottom plinth
      const basePlinth = new THREE.Mesh(
        new THREE.BoxGeometry(
          TRAY_W + WALL_THICK * 2 + 0.04,
          0.22,
          TRAY_D + WALL_THICK * 2 + 0.04
        ),
        woodDarkMat
      );
      basePlinth.position.y = 0.11;
      basePlinth.castShadow = true;
      basePlinth.receiveShadow = true;
      trayGroup.add(basePlinth);

      // 4 perimeter wood walls
      const wallFBGeom = new THREE.BoxGeometry(
        TRAY_W + WALL_THICK * 2,
        WALL_HEIGHT,
        WALL_THICK
      );
      const wallLRGeom = new THREE.BoxGeometry(WALL_THICK, WALL_HEIGHT, TRAY_D);

      const wallBack = new THREE.Mesh(wallFBGeom, woodMat);
      wallBack.position.set(0, WALL_HEIGHT * 0.5, -HALF_D - WALL_THICK * 0.5);
      wallBack.castShadow = true;
      wallBack.receiveShadow = true;
      trayGroup.add(wallBack);

      const wallFront = new THREE.Mesh(wallFBGeom, woodMat);
      wallFront.position.set(0, WALL_HEIGHT * 0.5, HALF_D + WALL_THICK * 0.5);
      wallFront.castShadow = true;
      wallFront.receiveShadow = true;
      trayGroup.add(wallFront);

      const wallLeft = new THREE.Mesh(wallLRGeom, woodMat);
      wallLeft.position.set(-HALF_W - WALL_THICK * 0.5, WALL_HEIGHT * 0.5, 0);
      wallLeft.castShadow = true;
      wallLeft.receiveShadow = true;
      trayGroup.add(wallLeft);

      const wallRight = new THREE.Mesh(wallLRGeom, woodMat);
      wallRight.position.set(HALF_W + WALL_THICK * 0.5, WALL_HEIGHT * 0.5, 0);
      wallRight.castShadow = true;
      wallRight.receiveShadow = true;
      trayGroup.add(wallRight);

      // Subtle bevel top lip trim
      const lipMat = new THREE.MeshStandardMaterial({
        color: '#8f6340',
        roughness: 0.48,
        metalness: 0.06,
      });
      const lipFB = new THREE.BoxGeometry(
        TRAY_W + WALL_THICK * 2 + 0.04,
        0.045,
        WALL_THICK - 0.04
      );
      const lipLR = new THREE.BoxGeometry(
        WALL_THICK - 0.04,
        0.045,
        TRAY_D + 0.04
      );
      const lipPositions: Array<[THREE.BufferGeometry, number, number]> = [
        [lipFB, 0, -HALF_D - WALL_THICK * 0.5],
        [lipFB, 0, HALF_D + WALL_THICK * 0.5],
        [lipLR, -HALF_W - WALL_THICK * 0.5, 0],
        [lipLR, HALF_W + WALL_THICK * 0.5, 0],
      ];
      for (const [g, x, z] of lipPositions) {
        const lip = new THREE.Mesh(g, lipMat);
        lip.position.set(x, WALL_HEIGHT + 0.02, z);
        lip.castShadow = true;
        lip.receiveShadow = true;
        trayGroup.add(lip);
      }

      // 4 subtle brass corner clasp plates
      const claspGeom = new THREE.BoxGeometry(0.14, 0.24, 0.14);
      const corners: Array<[number, number]> = [
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1],
      ];
      for (const [sx, sz] of corners) {
        const clasp = new THREE.Mesh(claspGeom, brassMat);
        clasp.position.set(
          sx * (HALF_W + WALL_THICK - 0.02),
          WALL_HEIGHT - 0.22,
          sz * (HALF_D + WALL_THICK - 0.02)
        );
        clasp.castShadow = true;
        trayGroup.add(clasp);
      }

      // === Heightfield Simulation Arrays ===
      const obstacles: Obstacle[] = DEFAULT_OBSTACLES.map((o) => ({ ...o }));
      const sandHeight = new Float32Array(CELL_COUNT);
      const waveCurr = new Float32Array(CELL_COUNT);
      const wavePrev = new Float32Array(CELL_COUNT);
      const waveNext = new Float32Array(CELL_COUNT);
      const aoMask = new Uint8Array(CELL_COUNT);
      const solidMask = new Uint8Array(CELL_COUNT);
      const texData = new Uint8Array(CELL_COUNT * 4);

      buildObstacleMasks(aoMask, solidMask, obstacles);
      fillZenDefaultPattern(sandHeight, obstacles);

      const heightTex = new THREE.DataTexture(
        texData,
        GRID_W,
        GRID_H,
        THREE.RGBAFormat,
        THREE.UnsignedByteType
      );
      heightTex.colorSpace = THREE.NoColorSpace;
      heightTex.magFilter = THREE.NearestFilter;
      heightTex.minFilter = THREE.NearestFilter;
      heightTex.wrapS = THREE.ClampToEdgeWrapping;
      heightTex.wrapT = THREE.ClampToEdgeWrapping;
      heightTex.generateMipmaps = false;

      packHeightToTexture(
        sandHeight,
        aoMask,
        texData,
        heightTex,
        stateRef.current.surfaceMode === 'water'
      );

      // Heightfield surface mesh
      const surfaceGeom = new THREE.PlaneGeometry(TRAY_W, TRAY_D, 168, 114);
      const surfaceUniforms = {
        uHeightTex: { value: heightTex },
        uGridSize: { value: new THREE.Vector2(GRID_W, GRID_H) },
        uTraySize: { value: new THREE.Vector2(TRAY_W, TRAY_D) },
        uHeightScale: { value: HEIGHT_SCALE },
        uSunDir: { value: sunDir.clone() },
        uLanternPos: { value: new THREE.Vector3(2.55, SAND_BASE_Y + 0.8, -1.35) },
        uLanternIntensity: { value: 2.6 },
        uIsWater: { value: stateRef.current.surfaceMode === 'water' ? 1.0 : 0.0 },
        uTime: { value: 0 },
        uQuartzTex: { value: quartzMaps.roughnessMap },
      };

      const surfaceMat = new THREE.ShaderMaterial({
        vertexShader: SURFACE_VERT,
        fragmentShader: SURFACE_FRAG,
        uniforms: surfaceUniforms,
      });

      const surfaceMesh = new THREE.Mesh(surfaceGeom, surfaceMat);
      surfaceMesh.rotation.x = -Math.PI / 2;
      surfaceMesh.position.y = SAND_BASE_Y;
      trayGroup.add(surfaceMesh);

      // Meditative translucent warm-gold tracing guide plane (non-interactive, rakes right through)
      const guidePlaneGeom = new THREE.PlaneGeometry(TRAY_W, TRAY_D);
      const guidePlaneMat = new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0.36,
        depthWrite: false,
      });
      const guidePlane = new THREE.Mesh(guidePlaneGeom, guidePlaneMat);
      guidePlane.rotation.x = -Math.PI / 2;
      // Float just above sand ridges (SAND_BASE_Y + max ridge ~0.113) while staying far below stones & lantern
      guidePlane.position.y = SAND_BASE_Y + 0.12;
      guidePlane.visible = false;
      guidePlane.raycast = () => {};
      guidePlane.renderOrder = 2;
      trayGroup.add(guidePlane);

      let activeGuideTex: THREE.CanvasTexture | null = null;
      let renderedGuidePattern: GuidePattern = 'none';
      const rebuildGuideTexture = (force = false) => {
        const pattern = stateRef.current.guidePattern;
        const isWater = stateRef.current.surfaceMode === 'water';
        if (pattern === 'none' || isWater) {
          guidePlane.visible = false;
          if (pattern === 'none' && activeGuideTex) {
            guidePlaneMat.map = null;
            guidePlaneMat.needsUpdate = true;
            activeGuideTex.dispose();
            activeGuideTex = null;
            renderedGuidePattern = 'none';
          }
          return;
        }
        if (force || renderedGuidePattern !== pattern || !activeGuideTex) {
          const nextTex = createGuidePatternTexture(pattern, obstacles);
          if (activeGuideTex) {
            activeGuideTex.dispose();
          }
          activeGuideTex = nextTex;
          guidePlaneMat.map = nextTex;
          guidePlaneMat.needsUpdate = true;
          renderedGuidePattern = pattern;
        }
        guidePlane.visible = true;
      };
      rebuildGuideTexture(false);

      // Invisible flat raycast plane for silky pointer interaction
      const hitPlane = new THREE.Mesh(
        new THREE.PlaneGeometry(TRAY_W, TRAY_D),
        new THREE.MeshBasicMaterial({ visible: false })
      );
      hitPlane.rotation.x = -Math.PI / 2;
      hitPlane.position.y = SAND_BASE_Y;
      trayGroup.add(hitPlane);

      // === 5 Mossy Dark Granite Rocks ===
      const draggableProps: DraggableProp[] = [];
      const rockSpecs = [
        { x: -2.25, y: SAND_BASE_Y + 0.24, z: -0.65, rx: 0.72, ry: 0.92, rz: 0.54, rotY: 0.25, seed: 1.3, moss: 0.78 },
        { x: -1.35, y: SAND_BASE_Y + 0.14, z: -0.25, rx: 0.5, ry: 0.58, rz: 0.42, rotY: -0.4, seed: 3.7, moss: 0.65 },
        { x: -2.65, y: SAND_BASE_Y + 0.08, z: 0.32, rx: 0.4, ry: 0.34, rz: 0.34, rotY: 0.7, seed: 6.1, moss: 0.72 },
        { x: 1.95, y: SAND_BASE_Y + 0.14, z: 1.15, rx: 0.62, ry: 0.5, rz: 0.46, rotY: -0.28, seed: 8.4, moss: 0.68 },
        { x: 2.75, y: SAND_BASE_Y + 0.07, z: 0.85, rx: 0.38, ry: 0.3, rz: 0.32, rotY: 0.5, seed: 11.2, moss: 0.6 },
      ];
      rockSpecs.forEach((r, idx) => {
        const rock = createRockMesh(r.seed, r.rx, r.ry, r.rz, r.moss);
        rock.position.set(r.x, r.y, r.z);
        rock.rotation.y = r.rotY;
        rock.userData.propIndex = idx;
        trayGroup.add(rock);
        const obs = DEFAULT_OBSTACLES[idx];
        draggableProps.push({
          index: idx,
          kind: 'rock',
          object: rock,
          pickTargets: [rock],
          baseY: r.y,
          curYOffset: 0,
          targetX: r.x,
          targetZ: r.z,
          defaultX: r.x,
          defaultZ: r.z,
          clearanceR: Math.max(obs.rx, obs.rz),
        });
      });

      // === Yukimi-dōrō Stone Lantern ===
      const lantern = createYukimiLantern();
      const lanternBaseY = SAND_BASE_Y - 0.02;
      lantern.group.position.set(2.55, lanternBaseY, -1.35);
      lantern.group.rotation.y = -0.35;
      trayGroup.add(lantern.group);

      const lanternIdx = 5;
      const lanternTargets: THREE.Object3D[] = [];
      lantern.group.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.userData.propIndex = lanternIdx;
          lanternTargets.push(child);
        }
      });
      const lanternObs = DEFAULT_OBSTACLES[lanternIdx];
      draggableProps.push({
        index: lanternIdx,
        kind: 'lantern',
        object: lantern.group,
        pickTargets: lanternTargets,
        baseY: lanternBaseY,
        curYOffset: 0,
        targetX: lanternObs.x,
        targetZ: lanternObs.z,
        defaultX: lanternObs.x,
        defaultZ: lanternObs.z,
        clearanceR: Math.max(lanternObs.rx, lanternObs.rz),
      });

      const allPickTargets: THREE.Object3D[] = [];
      for (const p of draggableProps) {
        for (const t of p.pickTargets) allPickTargets.push(t);
      }

      // Subtle tactile ring highlighting hovered/dragged stone in move-stone mode
      const moveRingMat = new THREE.MeshBasicMaterial({
        color: '#f2d9a6',
        transparent: true,
        opacity: 0.68,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const moveRing = new THREE.Mesh(
        new THREE.RingGeometry(0.94, 1.08, 36),
        moveRingMat
      );
      moveRing.rotation.x = -Math.PI / 2;
      moveRing.position.y = SAND_BASE_Y + 0.04;
      moveRing.visible = false;
      trayGroup.add(moveRing);

      // === 2 Miniature Bonsai Pine Trees framing opposite corners ===
      const bonsaiLeft = createBonsaiPine(2, 1);
      bonsaiLeft.group.position.set(-HALF_W - 1.05, 0, -HALF_D - 0.72);
      bonsaiLeft.group.rotation.y = -0.18;
      scene.add(bonsaiLeft.group);

      const bonsaiRight = createBonsaiPine(5, -1);
      bonsaiRight.group.position.set(HALF_W + 1.12, 0, HALF_D + 0.48);
      bonsaiRight.group.rotation.y = 0.25;
      bonsaiRight.group.scale.setScalar(0.86);
      scene.add(bonsaiRight.group);

      // === Small Cedar Garden Step & Peaceful Zen Viewer (strictly outside back-left tray wall) ===
      const stepGroup = new THREE.Group();
      const stepX = -4.15;
      const stepZ = -HALF_D - WALL_THICK - 0.62; // clearly outside -4.26 rear wall and right of bonsai pot
      const stepH = 0.24;
      const cedarMat = new THREE.MeshStandardMaterial({
        color: '#8f6443',
        roughness: 0.72,
        metalness: 0.03,
      });
      const sleeperMat = new THREE.MeshStandardMaterial({
        color: '#4a3220',
        roughness: 0.84,
      });
      // Two dark support sleepers resting strictly at y = 0
      [-0.56, 0.56].forEach((sx) => {
        const sleeper = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.16, 0.82), sleeperMat);
        sleeper.position.set(sx, 0.08, 0);
        sleeper.castShadow = true;
        sleeper.receiveShadow = true;
        stepGroup.add(sleeper);
      });
      // Three spaced cedar deck slats forming top step at y = 0.24
      [-0.3, 0, 0.3].forEach((sz) => {
        const slat = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.08, 0.26), cedarMat);
        slat.position.set(0, 0.2, sz);
        slat.castShadow = true;
        slat.receiveShadow = true;
        stepGroup.add(slat);
      });
      // Soft folded linen meditation cushion (zabuton)
      const cushionH = 0.056;
      const cushion = new THREE.Mesh(
        new THREE.BoxGeometry(0.62, cushionH, 0.58),
        new THREE.MeshStandardMaterial({ color: '#566052', roughness: 0.92 })
      );
      cushion.position.set(0, stepH + cushionH * 0.5, 0.02);
      cushion.castShadow = true;
      cushion.receiveShadow = true;
      stepGroup.add(cushion);

      const zenViewer = createMiniPerson({
        id: 'zen-viewer',
        pose: 'meditate',
        scale: 1.05,
        outfitColor: '#7a8474',
        pantsColor: '#4c524b',
        scarfColor: '#d9ceb8',
        hairStyle: 'bun',
        hairColor: '#26201c',
        emoteColor: '#e8d8b0',
      });
      zenViewer.group.position.set(0, stepH + cushionH, 0.02);
      zenViewer.group.rotation.y = 0.36; // serenely facing inward across the rocks & lantern
      stepGroup.add(zenViewer.group);

      stepGroup.position.set(stepX, 0, stepZ);
      scene.add(stepGroup);

      // === Subtle Hover Bamboo Rake Indicator ===
      const rakeCursor = new THREE.Group();
      const rakeWoodMat = new THREE.MeshStandardMaterial({
        color: '#c9a678',
        roughness: 0.55,
        transparent: true,
        opacity: 0.72,
      });
      const rakeBar = new THREE.Mesh(
        new THREE.BoxGeometry(0.11, 0.075, 1.0),
        rakeWoodMat
      );
      rakeCursor.add(rakeBar);

      const prongMeshes: THREE.Mesh[] = [];
      const prongGeom = new THREE.ConeGeometry(0.032, 0.22, 6);
      for (let i = 0; i < 5; i++) {
        const p = new THREE.Mesh(prongGeom, rakeWoodMat);
        p.rotation.x = Math.PI;
        p.position.y = -0.11;
        rakeCursor.add(p);
        prongMeshes.push(p);
      }

      const waterRing = new THREE.Mesh(
        new THREE.RingGeometry(0.2, 0.26, 28),
        new THREE.MeshBasicMaterial({
          color: '#b7ebe6',
          transparent: true,
          opacity: 0.55,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      waterRing.rotation.x = -Math.PI / 2;
      waterRing.position.y = 0.04;
      waterRing.visible = false;
      rakeCursor.add(waterRing);

      rakeCursor.visible = false;
      scene.add(rakeCursor);

      const updateRakeCursorShape = () => {
        const isWater = stateRef.current.surfaceMode === 'water';
        rakeBar.visible = !isWater;
        waterRing.visible = isWater;
        if (isWater) {
          for (const pm of prongMeshes) pm.visible = false;
          return;
        }
        const count = Number(stateRef.current.rakeProngs);
        const spacing = 0.28;
        rakeBar.scale.z = Math.max(0.24, (count - 1) * spacing + 0.24);
        for (let i = 0; i < prongMeshes.length; i++) {
          const active = i < count;
          prongMeshes[i].visible = active;
          if (active) {
            prongMeshes[i].position.z = (i - (count - 1) * 0.5) * spacing;
          }
        }
      };
      updateRakeCursorShape();

      // === Floating Sunlit Dust / Snow Motes ===
      const MOTE_COUNT = 120;
      const motePos = new Float32Array(MOTE_COUNT * 3);
      const moteVel = new Float32Array(MOTE_COUNT * 3);
      const motePhase = new Float32Array(MOTE_COUNT);
      for (let i = 0; i < MOTE_COUNT; i++) {
        motePos[i * 3] = (Math.random() - 0.5) * 14.5;
        motePos[i * 3 + 1] = 0.8 + Math.random() * 6.2;
        motePos[i * 3 + 2] = (Math.random() - 0.5) * 10.5;
        moteVel[i * 3] = 0.08 + Math.random() * 0.14;
        moteVel[i * 3 + 1] = -0.05 - Math.random() * 0.08;
        moteVel[i * 3 + 2] = (Math.random() - 0.5) * 0.08;
        motePhase[i] = Math.random() * Math.PI * 2;
      }
      const moteGeom = new THREE.BufferGeometry();
      moteGeom.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
      const moteMat = new THREE.PointsMaterial({
        map: createSoftMoteTexture(),
        size: 0.14,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const motes = new THREE.Points(moteGeom, moteMat);
      scene.add(motes);

      // === Seasonal Falling Sakura Petals & Snowflakes (InstancedMesh) ===
      const SEASON_COUNT = 96;
      const sakuraGeom = createSakuraPetalGeometry();
      const sakuraMat = new THREE.MeshStandardMaterial({
        color: '#ffffff',
        roughness: 0.72,
        metalness: 0.0,
        emissive: '#4d2230',
        emissiveIntensity: 0.22,
        transparent: true,
        opacity: 0.92,
        side: THREE.DoubleSide,
      });
      const sakuraMesh = new THREE.InstancedMesh(sakuraGeom, sakuraMat, SEASON_COUNT);
      sakuraMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

      const snowGeom = createSnowflakeGeometry();
      const snowMat = new THREE.MeshBasicMaterial({
        color: '#f4f8ff',
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const snowMesh = new THREE.InstancedMesh(snowGeom, snowMat, SEASON_COUNT);
      snowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

      const petalPalette = [
        new THREE.Color('#f9cdd9'),
        new THREE.Color('#f5b2c7'),
        new THREE.Color('#fde2ea'),
        new THREE.Color('#f09bb7'),
      ];
      const seasonParticles: SeasonParticle[] = [];
      const respawnParticle = (p: SeasonParticle, randomHeight = false) => {
        p.x = (Math.random() - 0.5) * (TRAY_W + 2.6);
        p.y = randomHeight ? 0.85 + Math.random() * 5.8 : 5.6 + Math.random() * 2.2;
        p.z = (Math.random() - 0.5) * (TRAY_D + 2.4);
        p.vx = 0.16 + Math.random() * 0.2;
        p.vy = -(0.34 + Math.random() * 0.26);
        p.vz = (Math.random() - 0.5) * 0.16;
        p.rx = Math.random() * Math.PI * 2;
        p.ry = Math.random() * Math.PI * 2;
        p.rz = Math.random() * Math.PI * 2;
        p.spinX = (Math.random() - 0.5) * 2.2;
        p.spinY = (Math.random() - 0.5) * 1.9;
        p.spinZ = (Math.random() - 0.5) * 2.4;
        p.swayPhase = Math.random() * Math.PI * 2;
        p.baseScale = 0.72 + Math.random() * 0.62;
        p.floating = false;
        p.floatAge = 0;
        p.floatLife = 2.2 + Math.random() * 1.8;
        p.rippleDone = false;
      };

      for (let i = 0; i < SEASON_COUNT; i++) {
        const p: SeasonParticle = {
          x: 0,
          y: 0,
          z: 0,
          vx: 0,
          vy: 0,
          vz: 0,
          rx: 0,
          ry: 0,
          rz: 0,
          spinX: 0,
          spinY: 0,
          spinZ: 0,
          swayPhase: 0,
          baseScale: 1,
          floating: false,
          floatAge: 0,
          floatLife: 2.5,
          rippleDone: false,
        };
        respawnParticle(p, true);
        seasonParticles.push(p);
        sakuraMesh.setColorAt(i, petalPalette[i % petalPalette.length]);
      }
      if (sakuraMesh.instanceColor) {
        sakuraMesh.instanceColor.needsUpdate = true;
      }
      scene.add(sakuraMesh);
      scene.add(snowMesh);

      const dummyObj = new THREE.Object3D();
      const applySeasonVisibility = () => {
        const season = stateRef.current.season;
        sakuraMesh.visible = season === 'sakura';
        snowMesh.visible = season === 'snow';
        moteMat.opacity = season === 'none' ? 0.55 : season === 'sakura' ? 0.34 : 0.24;
      };

      const sampleWaveHeight = (wx: number, wz: number): number => {
        const gx = Math.max(
          1,
          Math.min(GRID_W - 2, Math.round(((wx + HALF_W) / TRAY_W) * GRID_W - 0.5))
        );
        const gz = Math.max(
          1,
          Math.min(GRID_H - 2, Math.round(((HALF_D - wz) / TRAY_D) * GRID_H - 0.5))
        );
        return waveCurr[gz * GRID_W + gx];
      };

      const updateSeasonMatrices = (
        dt: number,
        elapsedSec: number,
        advanceMotion: boolean
      ) => {
        const season = stateRef.current.season;
        if (season === 'none') return;
        const isSakura = season === 'sakura';
        const isWater = stateRef.current.surfaceMode === 'water';
        const activeMesh = isSakura ? sakuraMesh : snowMesh;
        const cellDx = (TRAY_W / GRID_W) * 2.0;
        const cellDz = (TRAY_D / GRID_H) * 2.0;

        for (let i = 0; i < SEASON_COUNT; i++) {
          const p = seasonParticles[i];
          if (advanceMotion) {
            if (!p.floating) {
              const speedFactor = isSakura ? 1.0 : 1.18;
              const swayAmp = isSakura ? 0.34 : 0.16;
              p.x +=
                (p.vx * 0.72 + Math.sin(elapsedSec * 1.15 + p.swayPhase) * swayAmp) *
                dt;
              p.z +=
                (p.vz + Math.cos(elapsedSec * 0.92 + p.swayPhase * 1.3) * swayAmp * 0.75) *
                dt;
              p.y += p.vy * speedFactor * dt;

              p.rx += p.spinX * (isSakura ? 1.0 : 0.45) * dt;
              p.ry += p.spinY * (isSakura ? 1.0 : 0.65) * dt;
              p.rz += p.spinZ * (isSakura ? 1.0 : 0.45) * dt;

              if (p.y <= SAND_BASE_Y + 0.04) {
                const inTray =
                  Math.abs(p.x) < HALF_W - 0.18 && Math.abs(p.z) < HALF_D - 0.18;
                if (
                  isWater &&
                  inTray &&
                  minObstacleDist(p.x, p.z, obstacles) > 0.14
                ) {
                  p.floating = true;
                  p.floatAge = 0;
                  p.vx *= 0.25;
                  p.vz *= 0.25;
                  p.rx = Math.PI * 0.5;
                  p.rz = 0;
                  p.y = SAND_BASE_Y + 0.025;
                  if (!p.rippleDone && i % 4 === 0) {
                    disturbWater(p.x, p.z, 0.032, 0.14);
                    p.rippleDone = true;
                  }
                } else {
                  respawnParticle(p, false);
                }
              }
            } else {
              // Floating on water: drift outward along local water-wave heightfield gradient!
              if (!isWater) {
                respawnParticle(p, false);
              } else {
                p.floatAge += dt;
                const gx = Math.max(
                  1,
                  Math.min(
                    GRID_W - 2,
                    Math.round(((p.x + HALF_W) / TRAY_W) * GRID_W - 0.5)
                  )
                );
                const gz = Math.max(
                  1,
                  Math.min(
                    GRID_H - 2,
                    Math.round(((HALF_D - p.z) / TRAY_D) * GRID_H - 0.5)
                  )
                );
                const idx = gz * GRID_W + gx;
                const dhdx = (waveCurr[idx + 1] - waveCurr[idx - 1]) / cellDx;
                // j increases toward -Z
                const dhdz =
                  -(waveCurr[idx + GRID_W] - waveCurr[idx - GRID_W]) / cellDz;

                // Drift downhill along ripples + gentle outward current away from garden center
                const rDist = Math.hypot(p.x, p.z) + 0.2;
                const outX = (p.x / rDist) * 0.045;
                const outZ = (p.z / rDist) * 0.045;
                p.vx += (-dhdx * 1.15 + outX) * dt;
                p.vz += (-dhdz * 1.15 + outZ) * dt;
                const drag = Math.pow(0.28, dt);
                p.vx *= drag;
                p.vz *= drag;
                p.x += p.vx * dt;
                p.z += p.vz * dt;
                p.ry += 0.22 * Math.sin(elapsedSec + p.swayPhase) * dt;

                // Keep gently inside wooden walls & clear of rocks
                const hitWall =
                  Math.abs(p.x) > HALF_W - 0.16 || Math.abs(p.z) > HALF_D - 0.16;
                if (
                  hitWall ||
                  minObstacleDist(p.x, p.z, obstacles) < 0.05 ||
                  p.floatAge >= p.floatLife
                ) {
                  respawnParticle(p, false);
                } else {
                  const wh = sampleWaveHeight(p.x, p.z);
                  p.y = SAND_BASE_Y + 0.028 + wh * HEIGHT_SCALE * 0.65;
                }
              }
            }
          }

          let scale = p.baseScale * (isSakura ? 1.0 : 0.9);
          if (p.floating) {
            const t = p.floatAge / p.floatLife;
            if (t > 0.62) {
              scale *= Math.max(0.01, 1.0 - (t - 0.62) / 0.38);
            }
            dummyObj.rotation.set(
              Math.PI * 0.5 + Math.sin(elapsedSec * 2.1 + p.swayPhase) * 0.06,
              p.ry,
              Math.cos(elapsedSec * 1.7 + p.swayPhase) * 0.06
            );
          } else {
            dummyObj.rotation.set(p.rx, p.ry, p.rz);
          }
          dummyObj.position.set(p.x, p.y, p.z);
          dummyObj.scale.setScalar(scale);
          dummyObj.updateMatrix();
          activeMesh.setMatrixAt(i, dummyObj.matrix);
        }
        activeMesh.instanceMatrix.needsUpdate = true;
      };
      applySeasonVisibility();
      updateSeasonMatrices(0, 0, false);

      // === Sand Raking & Water Ripple Math ===
      const recordedStrokes: RakeStrokeSegment[] = [];
      const pushRecordedStroke = (
        x0: number,
        y0: number,
        x1: number,
        y1: number,
        prongs: number
      ) => {
        recordedStrokes.push({ x0, y0, x1, y1, prongs });
        if (recordedStrokes.length > MAX_RECORDED_STROKES) {
          recordedStrokes.splice(0, recordedStrokes.length - MAX_RECORDED_STROKES);
        }
      };

      const setCursorProngVisual = (count: number) => {
        const clamped = count === 1 || count === 3 || count === 5 ? count : 5;
        const spacing = 0.28;
        rakeBar.scale.z = Math.max(0.24, (clamped - 1) * spacing + 0.24);
        for (let i = 0; i < prongMeshes.length; i++) {
          const active = i < clamped;
          prongMeshes[i].visible = active;
          if (active) {
            prongMeshes[i].position.z = (i - (clamped - 1) * 0.5) * spacing;
          }
        }
      };

      const stampRakeProng = (
        wx: number,
        wz: number,
        dirX: number,
        dirZ: number,
        prongsOverride?: number
      ) => {
        const count =
          prongsOverride === 1 || prongsOverride === 3 || prongsOverride === 5
            ? prongsOverride
            : Number(stateRef.current.rakeProngs);
        const spacing = 0.28;
        // Perpendicular unit vector
        const perpX = -dirZ;
        const perpZ = dirX;

        const rCut = 0.105;
        const rRidge = 0.155;
        const searchR = Math.ceil(((count - 1) * 0.5 * spacing + 0.34) * (GRID_W / TRAY_W));

        const cx = ((wx + HALF_W) / TRAY_W) * GRID_W;
        const cz = ((HALF_D - wz) / TRAY_D) * GRID_H;
        const iMin = Math.max(1, Math.floor(cx - searchR));
        const iMax = Math.min(GRID_W - 2, Math.ceil(cx + searchR));
        const jMin = Math.max(1, Math.floor(cz - searchR));
        const jMax = Math.min(GRID_H - 2, Math.ceil(cz + searchR));

        for (let j = jMin; j <= jMax; j++) {
          const z = (0.5 - (j + 0.5) / GRID_H) * TRAY_D;
          for (let i = iMin; i <= iMax; i++) {
            const x = ((i + 0.5) / GRID_W - 0.5) * TRAY_W;
            const idx = j * GRID_W + i;
            if (solidMask[idx]) continue;

            const dx = x - wx;
            const dz = z - wz;
            const along = dx * dirX + dz * dirZ;
            if (Math.abs(along) > 0.24) continue;

            const obsDist = minObstacleDist(x, z, obstacles);
            const obsFade = THREE.MathUtils.smoothstep(obsDist, 0.0, 0.22);
            if (obsFade <= 0.01) continue;

            const across = dx * perpX + dz * perpZ;
            const alongFade = Math.exp(-(along * along) / (2 * 0.09 * 0.09));

            let target = sandHeight[idx];
            let influence = 0;

            for (let p = 0; p < count; p++) {
              const offset = (p - (count - 1) * 0.5) * spacing;
              const d = Math.abs(across - offset);
              if (d > 0.28) continue;

              const groove = Math.exp(-(d * d) / (2 * rCut * rCut));
              const ridge =
                Math.exp(-((d - rRidge) * (d - rRidge)) / (2 * 0.068 * 0.068));

              const desired = -0.82 * groove + 0.62 * ridge;
              const w = Math.min(1, groove * 0.9 + ridge * 0.52) * alongFade * obsFade;
              if (w > influence) {
                influence = w;
                target = THREE.MathUtils.lerp(sandHeight[idx], desired, w * 0.72);
              }
            }

            if (influence > 0.01) {
              sandHeight[idx] = THREE.MathUtils.clamp(target, -1, 1);
            }
          }
        }
      };

      const disturbWater = (wx: number, wz: number, strength = 0.34, radius = 0.22) => {
        const cx = ((wx + HALF_W) / TRAY_W) * GRID_W;
        const cz = ((HALF_D - wz) / TRAY_D) * GRID_H;
        const sr = Math.ceil(radius * (GRID_W / TRAY_W)) + 1;
        const iMin = Math.max(1, Math.floor(cx - sr));
        const iMax = Math.min(GRID_W - 2, Math.ceil(cx + sr));
        const jMin = Math.max(1, Math.floor(cz - sr));
        const jMax = Math.min(GRID_H - 2, Math.ceil(cz + sr));

        for (let j = jMin; j <= jMax; j++) {
          const z = (0.5 - (j + 0.5) / GRID_H) * TRAY_D;
          for (let i = iMin; i <= iMax; i++) {
            const x = ((i + 0.5) / GRID_W - 0.5) * TRAY_W;
            const idx = j * GRID_W + i;
            if (solidMask[idx]) continue;
            const dist = Math.hypot(x - wx, z - wz);
            if (dist < radius) {
              const drop = Math.cos((dist / radius) * Math.PI * 0.5) * strength;
              waveCurr[idx] = THREE.MathUtils.clamp(waveCurr[idx] - drop, -0.5, 0.5);
            }
          }
        }
      };

      const stepWaterWave = () => {
        const damping = 0.985;
        for (let j = 1; j < GRID_H - 1; j++) {
          const row = j * GRID_W;
          for (let i = 1; i < GRID_W - 1; i++) {
            const idx = row + i;
            if (solidMask[idx]) {
              waveNext[idx] = 0;
              continue;
            }
            const val =
              (waveCurr[idx - 1] +
                waveCurr[idx + 1] +
                waveCurr[idx - GRID_W] +
                waveCurr[idx + GRID_W]) *
                0.5 -
              wavePrev[idx];
            waveNext[idx] = THREE.MathUtils.clamp(val * damping, -0.52, 0.52);
          }
        }
        // Swap buffers without allocation
        for (let i = 0; i < CELL_COUNT; i++) {
          wavePrev[i] = waveCurr[i];
          waveCurr[i] = waveNext[i];
        }
      };

      const stampFootprintDepression = (
        wx: number,
        wz: number,
        obs: Obstacle,
        depth = 0.58
      ) => {
        const boundR = Math.max(obs.rx, obs.rz) * 1.48;
        const sr = Math.ceil(boundR * (GRID_W / TRAY_W)) + 1;
        const cx = ((wx + HALF_W) / TRAY_W) * GRID_W;
        const cz = ((HALF_D - wz) / TRAY_D) * GRID_H;
        const iMin = Math.max(1, Math.floor(cx - sr));
        const iMax = Math.min(GRID_W - 2, Math.ceil(cx + sr));
        const jMin = Math.max(1, Math.floor(cz - sr));
        const jMax = Math.min(GRID_H - 2, Math.ceil(cz + sr));

        for (let j = jMin; j <= jMax; j++) {
          const z = (0.5 - (j + 0.5) / GRID_H) * TRAY_D;
          for (let i = iMin; i <= iMax; i++) {
            const x = ((i + 0.5) / GRID_W - 0.5) * TRAY_W;
            const idx = j * GRID_W + i;
            const dx = x - wx;
            const dz = z - wz;
            const c = Math.cos(-obs.angle);
            const s = Math.sin(-obs.angle);
            const lx = (dx * c - dz * s) / obs.rx;
            const lz = (dx * s + dz * c) / obs.rz;
            const d = Math.hypot(lx, lz);
            if (d < 1.0) {
              const t = 1.0 - d * d;
              const desired = -depth * (0.45 + 0.55 * t);
              sandHeight[idx] = THREE.MathUtils.lerp(
                sandHeight[idx],
                desired,
                0.78 * (0.55 + 0.45 * t)
              );
            } else if (d < 1.38) {
              // Subtle displaced rim where sand gently piles around the lifted footprint
              const u = (d - 1.0) / 0.38;
              const rim = Math.sin(u * Math.PI) * 0.36;
              sandHeight[idx] = THREE.MathUtils.clamp(
                sandHeight[idx] + rim * 0.42,
                -1,
                1
              );
            }
          }
        }
      };

      const clampPropPosition = (
        propIndex: number,
        rawX: number,
        rawZ: number
      ): { x: number; z: number } => {
        const self = draggableProps[propIndex];
        const margin = self.clearanceR + 0.14;
        let x = THREE.MathUtils.clamp(rawX, -HALF_W + margin, HALF_W - margin);
        let z = THREE.MathUtils.clamp(rawZ, -HALF_D + margin, HALF_D - margin);

        // Relax away from other rocks/lantern so props never interpenetrate
        for (let iter = 0; iter < 3; iter++) {
          for (let k = 0; k < draggableProps.length; k++) {
            if (k === propIndex) continue;
            const other = obstacles[k];
            const minSep = self.clearanceR + draggableProps[k].clearanceR + 0.08;
            const dx = x - other.x;
            const dz = z - other.z;
            const d = Math.hypot(dx, dz);
            if (d < minSep) {
              const push = minSep - d;
              if (d > 0.0001) {
                x += (dx / d) * push;
                z += (dz / d) * push;
              } else {
                x += minSep;
              }
            }
          }
          x = THREE.MathUtils.clamp(x, -HALF_W + margin, HALF_W - margin);
          z = THREE.MathUtils.clamp(z, -HALF_D + margin, HALF_D - margin);
        }
        return { x, z };
      };

      const updateMoveRing = (prop: DraggableProp | null) => {
        if (!prop || stateRef.current.toolMode !== 'move-stone') {
          moveRing.visible = false;
          return;
        }
        const obs = obstacles[prop.index];
        moveRing.visible = true;
        moveRing.position.set(prop.targetX, SAND_BASE_Y + 0.045, prop.targetZ);
        moveRing.scale.set(obs.rx * 1.18, obs.rz * 1.18, 1);
        moveRing.rotation.z = obs.angle;
        moveRingMat.opacity = draggingProp === prop ? 0.92 : 0.56;
      };

      const syncLanternUniformPos = () => {
        const lp = draggableProps[lanternIdx];
        surfaceUniforms.uLanternPos.value.set(
          lp.object.position.x,
          SAND_BASE_Y + 0.8 + lp.curYOffset,
          lp.object.position.z
        );
      };

      // === Pointer Interaction (left-drag rakes/ripples OR moves stones/lantern) ===
      const raycaster = new THREE.Raycaster();
      const pointerNDC = new THREE.Vector2();
      const trayMathPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -SAND_BASE_Y);
      let isInteracting = false;
      let draggingProp: DraggableProp | null = null;
      let hoveredProp: DraggableProp | null = null;
      let dragOffsetX = 0;
      let dragOffsetZ = 0;
      let lastDragMaskX = 0;
      let lastDragMaskZ = 0;
      let lastHit = new THREE.Vector3();
      let lastDir = new THREE.Vector2(1, 0);
      let hoverYaw = 0;
      let sandDirty = false;
      let lastSoundTime = 0;

      const hitTray = (clientX: number, clientY: number, out: THREE.Vector3): boolean => {
        const rect = canvas.getBoundingClientRect();
        pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointerNDC, camera);
        const hits = raycaster.intersectObject(hitPlane, false);
        if (hits.length > 0) {
          out.copy(hits[0].point);
          return true;
        }
        return false;
      };

      const hitTrayPlaneUnbounded = (
        clientX: number,
        clientY: number,
        out: THREE.Vector3
      ): boolean => {
        const rect = canvas.getBoundingClientRect();
        pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointerNDC, camera);
        return raycaster.ray.intersectPlane(trayMathPlane, out) !== null;
      };

      const pickProp = (clientX: number, clientY: number): DraggableProp | null => {
        const rect = canvas.getBoundingClientRect();
        pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointerNDC, camera);
        const hits = raycaster.intersectObjects(allPickTargets, false);
        if (hits.length > 0) {
          const pIdx = hits[0].object.userData.propIndex;
          if (typeof pIdx === 'number' && draggableProps[pIdx]) {
            return draggableProps[pIdx];
          }
        }
        // Forgiving footprint fallback
        if (raycaster.ray.intersectPlane(trayMathPlane, tmpHit)) {
          let best: DraggableProp | null = null;
          let bestDist = 0.22;
          for (let i = 0; i < obstacles.length; i++) {
            const od = obstacleSignedDist(tmpHit.x, tmpHit.z, obstacles[i]);
            if (od < bestDist) {
              bestDist = od;
              best = draggableProps[i];
            }
          }
          return best;
        }
        return null;
      };

      const updateCursorStyle = () => {
        if (stateRef.current.toolMode === 'move-stone') {
          if (draggingProp) canvas.style.cursor = 'grabbing';
          else if (hoveredProp) canvas.style.cursor = 'grab';
          else canvas.style.cursor = 'default';
        } else {
          canvas.style.cursor = 'crosshair';
        }
      };

      const tmpHit = new THREE.Vector3();

      const hitZenViewer = (clientX: number, clientY: number): boolean => {
        const rect = canvas.getBoundingClientRect();
        pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointerNDC, camera);
        const hits = raycaster.intersectObject(zenViewer.group, true);
        return hits.length > 0 && hits[0].object.userData?.interactive === 'mini-person';
      };

      const onPointerDown = (e: PointerEvent) => {
        if (e.button !== 0) return; // right/middle button orbits naturally

        if (hitZenViewer(e.clientX, e.clientY)) {
          zenViewer.triggerReact();
          sound.playPentatonicChime(2);
          return;
        }

        if (stateRef.current.toolMode === 'move-stone') {
          const prop = pickProp(e.clientX, e.clientY);
          if (!prop) return;
          if (!hitTrayPlaneUnbounded(e.clientX, e.clientY, tmpHit)) return;

          draggingProp = prop;
          hoveredProp = prop;
          controls.enabled = false;
          dragOffsetX = prop.targetX - tmpHit.x;
          dragOffsetZ = prop.targetZ - tmpHit.z;
          lastDragMaskX = prop.targetX;
          lastDragMaskZ = prop.targetZ;
          canvas.setPointerCapture?.(e.pointerId);

          // Leave a subtle depressed footprint where the stone was lifted from
          const obs = obstacles[prop.index];
          if (stateRef.current.surfaceMode === 'sand') {
            stampFootprintDepression(obs.x, obs.z, obs, 0.56);
            sandDirty = true;
          } else {
            disturbWater(obs.x, obs.z, 0.28, Math.max(obs.rx, obs.rz) * 0.72);
          }
          buildObstacleMasks(aoMask, solidMask, obstacles, prop.index);
          sandDirty = true;
          updateMoveRing(prop);
          updateCursorStyle();
          return;
        }

        if (!hitTray(e.clientX, e.clientY, tmpHit)) return;

        // Avoid blocking orbit when clicking directly on rocks/lantern
        if (minObstacleDist(tmpHit.x, tmpHit.z, obstacles) < 0.04) return;

        if (replayActive && !isRecordingVideo) {
          stopTimelapse();
        }

        isInteracting = true;
        controls.enabled = false;
        lastHit.copy(tmpHit);
        canvas.setPointerCapture?.(e.pointerId);

        if (stateRef.current.surfaceMode === 'water') {
          disturbWater(tmpHit.x, tmpHit.z, 0.36, 0.25);
          sound.playStoneTap();
        } else {
          stampRakeProng(tmpHit.x, tmpHit.z, lastDir.x, lastDir.y);
          sandDirty = true;
          sound.setSandRake(true, 0.45);
        }
      };

      const onPointerMove = (e: PointerEvent) => {
        if (stateRef.current.toolMode === 'move-stone') {
          rakeCursor.visible = false;
          if (draggingProp) {
            if (!hitTrayPlaneUnbounded(e.clientX, e.clientY, tmpHit)) return;
            const next = clampPropPosition(
              draggingProp.index,
              tmpHit.x + dragOffsetX,
              tmpHit.z + dragOffsetZ
            );
            const moved = Math.hypot(
              next.x - draggingProp.targetX,
              next.z - draggingProp.targetZ
            );
            draggingProp.targetX = next.x;
            draggingProp.targetZ = next.z;
            obstacles[draggingProp.index].x = next.x;
            obstacles[draggingProp.index].z = next.z;
            updateMoveRing(draggingProp);

            if (Math.hypot(next.x - lastDragMaskX, next.z - lastDragMaskZ) > 0.03) {
              buildObstacleMasks(aoMask, solidMask, obstacles, draggingProp.index);
              lastDragMaskX = next.x;
              lastDragMaskZ = next.z;
              sandDirty = true;
              if (stateRef.current.surfaceMode === 'water' && moved > 0.06) {
                disturbWater(next.x, next.z, 0.14, 0.26);
              }
            }
            if (stateRef.current.paused) {
              draggingProp.object.position.set(
                next.x,
                draggingProp.baseY + 0.2,
                next.z
              );
              if (draggingProp.kind === 'lantern') syncLanternUniformPos();
              packHeightToTexture(
                stateRef.current.surfaceMode === 'water' ? waveCurr : sandHeight,
                aoMask,
                texData,
                heightTex,
                stateRef.current.surfaceMode === 'water'
              );
              renderFrame();
            }
          } else {
            const p = pickProp(e.clientX, e.clientY);
            hoveredProp = p;
            updateMoveRing(p);
            updateCursorStyle();
            if (stateRef.current.paused) renderFrame();
          }
          return;
        }

        moveRing.visible = false;
        const inside = hitTray(e.clientX, e.clientY, tmpHit);
        if (inside && minObstacleDist(tmpHit.x, tmpHit.z, obstacles) > 0.04) {
          rakeCursor.visible = true;
          rakeCursor.position.set(
            tmpHit.x,
            SAND_BASE_Y + (isInteracting ? 0.09 : 0.24),
            tmpHit.z
          );
          rakeCursor.rotation.y = hoverYaw;
        } else {
          rakeCursor.visible = false;
        }

        if (!isInteracting || !inside) return;

        const dx = tmpHit.x - lastHit.x;
        const dz = tmpHit.z - lastHit.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 0.04) return;

        const nx = dx / dist;
        const nz = dz / dist;
        lastDir.set(nx, nz);
        hoverYaw = Math.atan2(-nz, nx);
        rakeCursor.rotation.y = hoverYaw;

        if (stateRef.current.surfaceMode === 'water') {
          const steps = Math.max(1, Math.min(8, Math.ceil(dist / 0.14)));
          for (let s = 1; s <= steps; s++) {
            const t = s / steps;
            disturbWater(lastHit.x + dx * t, lastHit.z + dz * t, 0.18, 0.22);
          }
          const now = performance.now();
          if (now - lastSoundTime > 260) {
            sound.playStoneTap();
            lastSoundTime = now;
          }
        } else {
          const prongs = Number(stateRef.current.rakeProngs);
          const steps = Math.max(1, Math.min(18, Math.ceil(dist / 0.065)));
          for (let s = 1; s <= steps; s++) {
            const t = s / steps;
            stampRakeProng(lastHit.x + dx * t, lastHit.z + dz * t, nx, nz, prongs);
          }
          pushRecordedStroke(lastHit.x, lastHit.z, tmpHit.x, tmpHit.z, prongs);
          sandDirty = true;
          sound.setSandRake(true, Math.min(1, dist * 4.2));
        }

        lastHit.copy(tmpHit);
      };

      const finishDraggingProp = () => {
        if (!draggingProp) return;
        const prop = draggingProp;
        const obs = obstacles[prop.index];
        draggingProp = null;
        controls.enabled = true;
        buildObstacleMasks(aoMask, solidMask, obstacles, -1);
        if (stateRef.current.surfaceMode === 'sand') {
          stampFootprintDepression(obs.x, obs.z, obs, 0.42);
        } else {
          disturbWater(obs.x, obs.z, 0.32, Math.max(obs.rx, obs.rz) * 0.78);
        }
        sandDirty = true;
        updateMoveRing(hoveredProp);
        updateCursorStyle();
        if (stateRef.current.guidePattern === 'rings') {
          rebuildGuideTexture(true);
        }
        sound.playStoneTap();
        if (stateRef.current.paused) {
          prop.curYOffset = 0;
          prop.object.position.set(prop.targetX, prop.baseY, prop.targetZ);
          if (prop.kind === 'lantern') syncLanternUniformPos();
          packHeightToTexture(
            stateRef.current.surfaceMode === 'water' ? waveCurr : sandHeight,
            aoMask,
            texData,
            heightTex,
            stateRef.current.surfaceMode === 'water'
          );
          renderFrame();
        }
      };

      const endPointer = (e: PointerEvent) => {
        if (draggingProp) {
          finishDraggingProp();
          try {
            canvas.releasePointerCapture?.(e.pointerId);
          } catch {
            // ignore if not captured
          }
          return;
        }
        if (!isInteracting) return;
        isInteracting = false;
        controls.enabled = true;
        sound.setSandRake(false, 0);
        try {
          canvas.releasePointerCapture?.(e.pointerId);
        } catch {
          // ignore if not captured
        }
      };

      const onPointerLeave = () => {
        rakeCursor.visible = false;
        if (!draggingProp) {
          hoveredProp = null;
          moveRing.visible = false;
        }
      };

      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('pointermove', onPointerMove);
      canvas.addEventListener('pointerup', endPointer);
      canvas.addEventListener('pointercancel', endPointer);
      canvas.addEventListener('pointerleave', onPointerLeave);

      // === Shake Reset Animation State ===
      let shakeActive = false;
      let shakeTime = 0;
      const SHAKE_DURATION = 0.95;

      // === Timelapse Replay & Video Export State ===
      let replayActive = false;
      let replayElapsed = 0;
      let replayIndex = 0;
      let replayList: RakeStrokeSegment[] = [];
      let replayOnComplete: (() => void) | null = null;
      let isRecordingVideo = false;
      let activeRecorder: MediaRecorder | null = null;
      let activeStream: MediaStream | null = null;
      let recordStopTimer: number | null = null;
      let unmounted = false;

      const showStatus = (msg: string | null, autoClearMs = 0) => {
        if (statusTimerRef.current !== null) {
          window.clearTimeout(statusTimerRef.current);
          statusTimerRef.current = null;
        }
        if (unmounted) return;
        setStatusText(msg);
        if (msg && autoClearMs > 0) {
          statusTimerRef.current = window.setTimeout(() => {
            statusTimerRef.current = null;
            if (!unmounted) setStatusText(null);
          }, autoClearMs);
        }
      };

      const stampStrokeSegment = (seg: RakeStrokeSegment) => {
        const dx = seg.x1 - seg.x0;
        const dz = seg.y1 - seg.y0;
        const dist = Math.hypot(dx, dz);
        if (dist < 0.005) return;
        const nx = dx / dist;
        const nz = dz / dist;
        const steps = Math.max(1, Math.min(18, Math.ceil(dist / 0.065)));
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          stampRakeProng(seg.x0 + dx * t, seg.y0 + dz * t, nx, nz, seg.prongs);
        }
      };

      const stopTimelapse = () => {
        replayActive = false;
        replayOnComplete = null;
        rakeCursor.visible = false;
        updateRakeCursorShape();
        sound.setSandRake(false, 0);
      };

      const cleanupRecorder = () => {
        if (recordStopTimer !== null) {
          window.clearTimeout(recordStopTimer);
          recordStopTimer = null;
        }
        if (activeRecorder && activeRecorder.state !== 'inactive') {
          try {
            activeRecorder.onstop = null;
            activeRecorder.stop();
          } catch {
            // ignore
          }
        }
        activeRecorder = null;
        if (activeStream) {
          for (const track of activeStream.getTracks()) {
            track.stop();
          }
          activeStream = null;
        }
        isRecordingVideo = false;
      };

      const startTimelapse = (onComplete?: () => void) => {
        shakeActive = false;
        trayGroup.position.set(0, 0, 0);
        trayGroup.rotation.z = 0;

        // Always show the dry zen sand surface while watching it rake itself
        surfaceUniforms.uIsWater.value = 0.0;
        sandHeight.fill(0);
        sandDirty = true;
        packHeightToTexture(sandHeight, aoMask, texData, heightTex, false);

        replayList =
          recordedStrokes.length > 0
            ? recordedStrokes.slice()
            : buildDefaultZenChoreography(obstacles);
        replayIndex = 0;
        replayElapsed = 0;
        replayActive = replayList.length > 0;
        replayOnComplete = onComplete ?? null;
        rakeBar.visible = true;
        waterRing.visible = false;
        if (!replayActive) {
          onComplete?.();
        } else {
          startLoop();
        }
      };

      const startVideoExport = () => {
        cleanupRecorder();
        if (
          typeof MediaRecorder === 'undefined' ||
          typeof canvas.captureStream !== 'function'
        ) {
          showStatus('浏览器不支持视频录制', 3200);
          return;
        }

        const candidates = [
          'video/webm;codecs=vp9',
          'video/webm;codecs=vp8',
          'video/webm',
        ];
        const mimeType =
          candidates.find((t) => {
            try {
              return MediaRecorder.isTypeSupported(t);
            } catch {
              return false;
            }
          }) ?? '';

        let stream: MediaStream;
        let recorder: MediaRecorder;
        try {
          stream = canvas.captureStream(30);
          recorder = mimeType
            ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 3500000 })
            : new MediaRecorder(stream);
        } catch {
          showStatus('浏览器不支持视频录制', 3200);
          return;
        }

        const chunks: Blob[] = [];
        activeStream = stream;
        activeRecorder = recorder;
        isRecordingVideo = true;
        showStatus('录制延时视频中...');

        recorder.ondataavailable = (ev: BlobEvent) => {
          if (ev.data && ev.data.size > 0) {
            chunks.push(ev.data);
          }
        };

        recorder.onerror = () => {
          cleanupRecorder();
          showStatus('浏览器不支持视频录制', 3200);
        };

        recorder.onstop = () => {
          const finalType = recorder.mimeType || 'video/webm';
          if (activeStream) {
            for (const track of activeStream.getTracks()) {
              track.stop();
            }
            activeStream = null;
          }
          activeRecorder = null;
          isRecordingVideo = false;
          if (!unmounted && chunks.length > 0) {
            const blob = new Blob(chunks, { type: finalType });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'desk-diorama-zen-sand-timelapse.webm';
            document.body.appendChild(a);
            a.click();
            a.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 1500);
          }
          showStatus(null);
        };

        try {
          recorder.start(100);
        } catch {
          cleanupRecorder();
          showStatus('浏览器不支持视频录制', 3200);
          return;
        }

        startTimelapse(() => {
          if (activeRecorder && activeRecorder.state !== 'inactive') {
            recordStopTimer = window.setTimeout(() => {
              recordStopTimer = null;
              if (activeRecorder && activeRecorder.state !== 'inactive') {
                activeRecorder.stop();
              }
            }, 450);
          }
        });
      };

      // === Animation Loop ===
      let rafId = 0;
      let lastTime = performance.now();
      let elapsed = 0;
      let dropTimer = 1.6;
      let prevMode: SurfaceMode = stateRef.current.surfaceMode;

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

        // Shake reset horizontal spring oscillation + sand leveling
        if (shakeActive) {
          shakeTime += dt;
          const p = Math.min(1, shakeTime / SHAKE_DURATION);
          const env = Math.exp(-p * 4.2) * (1 - p);
          trayGroup.position.x = Math.sin(shakeTime * 38) * 0.42 * env;
          trayGroup.position.z = Math.cos(shakeTime * 29) * 0.09 * env;
          trayGroup.rotation.z = Math.sin(shakeTime * 38) * 0.014 * env;

          if (stateRef.current.surfaceMode === 'sand') {
            const blend = 1 - Math.pow(0.04, dt);
            for (let i = 0; i < CELL_COUNT; i++) {
              sandHeight[i] *= 1 - blend * 0.85;
            }
            sandDirty = true;
          } else {
            // Slosh ripples cleanly in water mode
            if (p < 0.35) {
              disturbWater(
                (Math.random() - 0.5) * 6.5,
                (Math.random() - 0.5) * 4.2,
                0.16,
                0.35
              );
            }
          }

          if (p >= 1) {
            shakeActive = false;
            trayGroup.position.set(0, 0, 0);
            trayGroup.rotation.z = 0;
            if (stateRef.current.surfaceMode === 'sand') {
              sandHeight.fill(0);
              sandDirty = true;
            }
          }
        }

        // Timelapse replay playback
        if (replayActive) {
          replayElapsed += dt;
          const progress = Math.min(1, replayElapsed / REPLAY_DURATION_SEC);
          const targetIdx = Math.min(
            replayList.length,
            Math.floor(progress * replayList.length)
          );
          if (targetIdx > replayIndex) {
            let lastSeg: RakeStrokeSegment | null = null;
            for (let s = replayIndex; s < targetIdx; s++) {
              const seg = replayList[s];
              stampStrokeSegment(seg);
              lastSeg = seg;
            }
            replayIndex = targetIdx;
            sandDirty = true;
            if (lastSeg) {
              const dx = lastSeg.x1 - lastSeg.x0;
              const dz = lastSeg.y1 - lastSeg.y0;
              rakeCursor.visible = true;
              rakeBar.visible = true;
              waterRing.visible = false;
              setCursorProngVisual(lastSeg.prongs);
              rakeCursor.position.set(lastSeg.x1, SAND_BASE_Y + 0.14, lastSeg.y1);
              if (Math.hypot(dx, dz) > 0.004) {
                rakeCursor.rotation.y = Math.atan2(-dz, dx);
              }
              sound.setSandRake(true, 0.34);
            }
          }
          if (replayIndex >= replayList.length) {
            const done = replayOnComplete;
            stopTimelapse();
            done?.();
          }
        }

        // Update simulation & upload heightfield texture
        if (stateRef.current.surfaceMode === 'water' && !replayActive) {
          dropTimer -= dt;
          if (dropTimer <= 0) {
            dropTimer = 2.8 + Math.random() * 2.2;
            const rx = (Math.random() - 0.5) * (TRAY_W - 1.4);
            const rz = (Math.random() - 0.5) * (TRAY_D - 1.4);
            if (minObstacleDist(rx, rz, obstacles) > 0.35) {
              disturbWater(rx, rz, 0.28, 0.24);
            }
          }
          stepWaterWave();
          stepWaterWave();
          packHeightToTexture(waveCurr, aoMask, texData, heightTex, true);
        } else if (sandDirty) {
          packHeightToTexture(sandHeight, aoMask, texData, heightTex, false);
          sandDirty = false;
        }

        // Lantern gentle candle flicker
        const flicker =
          1.0 +
          Math.sin(elapsed * 5.2) * 0.08 +
          Math.sin(elapsed * 11.7 + 1.3) * 0.05;
        lantern.flameLight.intensity = 2.6 * flicker;
        surfaceUniforms.uLanternIntensity.value = 2.6 * flicker;
        const fm = lantern.flameMesh.material as THREE.MeshBasicMaterial;
        fm.opacity = 0.84 + 0.1 * flicker;

        // Bonsai gentle breeze sway
        bonsaiLeft.canopyGroup.rotation.z = Math.sin(elapsed * 0.85) * 0.012;
        bonsaiLeft.canopyGroup.rotation.x = Math.cos(elapsed * 0.65) * 0.008;
        bonsaiRight.canopyGroup.rotation.z = Math.sin(elapsed * 0.78 + 1.6) * 0.013;
        bonsaiRight.canopyGroup.rotation.x = Math.cos(elapsed * 0.58 + 0.9) * 0.009;

        // Peaceful Zen Viewer subtle breathing & click-react animation
        zenViewer.update(dt, elapsed);

        // Smooth lift & glide animation for draggable rocks & lantern
        const propEase = 1 - Math.pow(0.0005, dt);
        const yEase = 1 - Math.pow(0.0008, dt);
        for (let i = 0; i < draggableProps.length; i++) {
          const prop = draggableProps[i];
          const targetYOffset = draggingProp === prop ? 0.2 : 0;
          prop.curYOffset += (targetYOffset - prop.curYOffset) * yEase;
          prop.object.position.x += (prop.targetX - prop.object.position.x) * propEase;
          prop.object.position.z += (prop.targetZ - prop.object.position.z) * propEase;
          prop.object.position.y = prop.baseY + prop.curYOffset;
        }
        syncLanternUniformPos();

        // Update seasonal sakura petals / snowflakes
        updateSeasonMatrices(dt, elapsed, true);

        // Floating dust/snow motes
        const mp = moteGeom.attributes.position as THREE.BufferAttribute;
        for (let i = 0; i < MOTE_COUNT; i++) {
          const idx = i * 3;
          let x = mp.array[idx] + (moteVel[idx] + Math.sin(elapsed * 0.7 + motePhase[i]) * 0.06) * dt;
          let y = mp.array[idx + 1] + moteVel[idx + 1] * dt;
          let z = mp.array[idx + 2] + (moteVel[idx + 2] + Math.cos(elapsed * 0.55 + motePhase[i]) * 0.05) * dt;
          if (y < 0.5) {
            y = 6.8 + Math.random() * 0.8;
            x = (Math.random() - 0.5) * 14.5;
            z = (Math.random() - 0.5) * 10.5;
          }
          if (x > 7.5) x = -7.5;
          if (z > 5.5) z = -5.5;
          if (z < -5.5) z = 5.5;
          mp.array[idx] = x;
          mp.array[idx + 1] = y;
          mp.array[idx + 2] = z;
        }
        mp.needsUpdate = true;

        surfaceUniforms.uTime.value = elapsed;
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

      const syncParams = () => {
        applySunAngle();
        surfaceUniforms.uSunDir.value.copy(sunDir);

        const mode = stateRef.current.surfaceMode;
        surfaceUniforms.uIsWater.value = mode === 'water' ? 1.0 : 0.0;
        rebuildGuideTexture(false);
        updateRakeCursorShape();
        applySeasonVisibility();
        updateSeasonMatrices(0, elapsed, false);

        if (stateRef.current.toolMode !== 'move-stone' && draggingProp) {
          finishDraggingProp();
        }
        if (stateRef.current.toolMode === 'move-stone') {
          rakeCursor.visible = false;
          if (isInteracting) {
            isInteracting = false;
            controls.enabled = true;
            sound.setSandRake(false, 0);
          }
        } else {
          moveRing.visible = false;
          hoveredProp = null;
        }
        updateCursorStyle();

        if (mode !== prevMode) {
          prevMode = mode;
          if (mode === 'water') {
            waveCurr.fill(0);
            wavePrev.fill(0);
            waveNext.fill(0);
            // Seed two tranquil greeting ripples
            disturbWater(-0.2, 0.2, 0.34, 0.28);
            disturbWater(1.2, -0.4, 0.24, 0.24);
            packHeightToTexture(waveCurr, aoMask, texData, heightTex, true);
          } else {
            sandDirty = true;
            packHeightToTexture(sandHeight, aoMask, texData, heightTex, false);
          }
          sound.playSwitchClick();
        }
        if (stateRef.current.paused) renderFrame();
      };

      const exportState = (): string | null => {
        try {
          const recent = recordedStrokes
            .slice(-MAX_SHARED_STROKES)
            .map((s) => ({
              x0: round2(s.x0),
              y0: round2(s.y0),
              x1: round2(s.x1),
              y1: round2(s.y1),
              prongs: s.prongs,
            }));
          const payload = {
            surfaceMode: stateRef.current.surfaceMode,
            season: stateRef.current.season,
            obstacles: obstacles.map((o, id) => ({
              id,
              x: round2(o.x),
              z: round2(o.z),
            })),
            strokes: recent,
          };
          return encodeBase64Url(JSON.stringify(payload));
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

          if (obj.surfaceMode === 'sand' || obj.surfaceMode === 'water') {
            stateRef.current.surfaceMode = obj.surfaceMode;
            prevMode = obj.surfaceMode;
          }
          if (
            obj.season === 'none' ||
            obj.season === 'sakura' ||
            obj.season === 'snow'
          ) {
            stateRef.current.season = obj.season;
          }
          if (Array.isArray(obj.obstacles)) {
            for (const item of obj.obstacles) {
              if (!item || typeof item !== 'object') continue;
              const rec = item as Record<string, unknown>;
              const id = rec.id;
              const x = rec.x;
              const z = rec.z;
              if (
                typeof id === 'number' &&
                Number.isInteger(id) &&
                id >= 0 &&
                id < obstacles.length &&
                typeof x === 'number' &&
                Number.isFinite(x) &&
                typeof z === 'number' &&
                Number.isFinite(z)
              ) {
                const margin = draggableProps[id].clearanceR + 0.14;
                const cx = THREE.MathUtils.clamp(x, -HALF_W + margin, HALF_W - margin);
                const cz = THREE.MathUtils.clamp(z, -HALF_D + margin, HALF_D - margin);
                obstacles[id].x = cx;
                obstacles[id].z = cz;
                draggableProps[id].targetX = cx;
                draggableProps[id].targetZ = cz;
                draggableProps[id].object.position.set(
                  cx,
                  draggableProps[id].baseY,
                  cz
                );
              }
            }
          }

          syncLanternUniformPos();
          buildObstacleMasks(aoMask, solidMask, obstacles, -1);

          stopTimelapse();
          recordedStrokes.length = 0;
          if (Array.isArray(obj.strokes) && obj.strokes.length > 0) {
            sandHeight.fill(0);
            for (const s of obj.strokes) {
              if (!s || typeof s !== 'object') continue;
              const rec = s as Record<string, unknown>;
              const x0 = rec.x0;
              const y0 = rec.y0;
              const x1 = rec.x1;
              const y1 = rec.y1;
              const prongs =
                rec.prongs === 1 || rec.prongs === 3 || rec.prongs === 5
                  ? rec.prongs
                  : 5;
              if (
                typeof x0 === 'number' &&
                Number.isFinite(x0) &&
                typeof y0 === 'number' &&
                Number.isFinite(y0) &&
                typeof x1 === 'number' &&
                Number.isFinite(x1) &&
                typeof y1 === 'number' &&
                Number.isFinite(y1)
              ) {
                const seg: RakeStrokeSegment = {
                  x0: THREE.MathUtils.clamp(x0, -HALF_W, HALF_W),
                  y0: THREE.MathUtils.clamp(y0, -HALF_D, HALF_D),
                  x1: THREE.MathUtils.clamp(x1, -HALF_W, HALF_W),
                  y1: THREE.MathUtils.clamp(y1, -HALF_D, HALF_D),
                  prongs,
                };
                pushRecordedStroke(seg.x0, seg.y0, seg.x1, seg.y1, seg.prongs);
                stampStrokeSegment(seg);
              }
            }
          } else {
            fillZenDefaultPattern(sandHeight, obstacles);
          }

          applySeasonVisibility();
          updateSeasonMatrices(0, elapsed, false);
          updateRakeCursorShape();
          rebuildGuideTexture(stateRef.current.guidePattern === 'rings');
          const isWater = stateRef.current.surfaceMode === 'water';
          surfaceUniforms.uIsWater.value = isWater ? 1.0 : 0.0;
          packHeightToTexture(
            isWater ? waveCurr : sandHeight,
            aoMask,
            texData,
            heightTex,
            isWater
          );
          renderFrame();
        } catch {
          // Ignore malformed share payloads safely
        }
      };

      const triggerReset = () => {
        shakeActive = false;
        stopTimelapse();
        recordedStrokes.length = 0;
        draggingProp = null;
        hoveredProp = null;
        moveRing.visible = false;
        controls.enabled = true;
        trayGroup.position.set(0, 0, 0);
        trayGroup.rotation.z = 0;

        // Restore rocks and lantern to classic starting composition
        for (let i = 0; i < DEFAULT_OBSTACLES.length; i++) {
          obstacles[i].x = DEFAULT_OBSTACLES[i].x;
          obstacles[i].z = DEFAULT_OBSTACLES[i].z;
          const p = draggableProps[i];
          p.targetX = p.defaultX;
          p.targetZ = p.defaultZ;
          p.curYOffset = 0;
          p.object.position.set(p.defaultX, p.baseY, p.defaultZ);
        }
        syncLanternUniformPos();
        buildObstacleMasks(aoMask, solidMask, obstacles, -1);
        fillZenDefaultPattern(sandHeight, obstacles);
        rebuildGuideTexture(stateRef.current.guidePattern === 'rings');

        waveCurr.fill(0);
        wavePrev.fill(0);
        waveNext.fill(0);
        if (stateRef.current.surfaceMode === 'water') {
          disturbWater(0.0, 0.0, 0.32, 0.28);
          packHeightToTexture(waveCurr, aoMask, texData, heightTex, true);
        } else {
          packHeightToTexture(sandHeight, aoMask, texData, heightTex, false);
        }
        updateCursorStyle();
        camera.position.set(0.35, 9.6, 11.4);
        controls.target.set(0, 0.35, 0.1);
        controls.update();
        renderFrame();
      };

      const triggerAction = (key: string) => {
        if (key === 'shakeReset') {
          stopTimelapse();
          shakeActive = true;
          shakeTime = 0;
          sound.playMistSpray();
          startLoop();
        } else if (key === 'replayTimelapse') {
          startTimelapse();
        } else if (key === 'exportVideo') {
          startVideoExport();
        }
      };

      apiRef.current = {
        reset: triggerReset,
        setPaused: (p: boolean) => {
          stateRef.current.paused = p;
          if (p) {
            sound.setSandRake(false, 0);
            stopLoop();
          } else {
            startLoop();
          }
        },
        setMuted: (m: boolean) => {
          stateRef.current.muted = m;
          sound.setMuted(m);
        },
        captureFrame: () => captureRendererFrame(renderer, scene, camera),
        triggerAction,
        exportState,
        importState,
        syncParams,
      };

      // Responsive ResizeObserver
      let appliedPortraitAdjust = false;
      const resize = () => {
        const w = container.clientWidth || 1;
        const h = container.clientHeight || 1;
        const aspect = w / h;
        resizeDioramaRenderer(renderer, camera, w, h);
        if (aspect < 0.85 && !appliedPortraitAdjust) {
          appliedPortraitAdjust = true;
          const pull = Math.min(2.15, 1.08 / Math.max(0.42, aspect));
          camera.position.set(0.35, 11.2 * (0.7 + 0.3 * pull), 11.4 * pull);
          controls.maxDistance = 36;
          controls.update();
        } else if (aspect >= 0.85 && appliedPortraitAdjust) {
          appliedPortraitAdjust = false;
          camera.position.set(0.35, 9.6, 11.4);
          controls.maxDistance = 24;
          controls.update();
        }
        if (stateRef.current.paused) renderFrame();
      };
      resize();
      const observer = new ResizeObserver(resize);
      observer.observe(container);

      renderFrame();
      if (!stateRef.current.paused) startLoop();

      return () => {
        unmounted = true;
        stopLoop();
        stopTimelapse();
        cleanupRecorder();
        if (statusTimerRef.current !== null) {
          window.clearTimeout(statusTimerRef.current);
          statusTimerRef.current = null;
        }
        observer.disconnect();
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerup', endPointer);
        canvas.removeEventListener('pointercancel', endPointer);
        canvas.removeEventListener('pointerleave', onPointerLeave);
        controls.dispose();
        sound.dispose();
        apiRef.current = null;
        if (activeGuideTex) {
          activeGuideTex.dispose();
          activeGuideTex = null;
        }
        guidePlaneMat.map = null;
        walnutMaps.dispose();
        quartzMaps.dispose();
        disposeThreeScene(scene, renderer);
      };
    }, []);

    return (
      <div
        ref={containerRef}
        className="relative h-full w-full overflow-hidden select-none"
        style={{ touchAction: 'none' }}
      >
        <canvas ref={canvasRef} className="block h-full w-full cursor-crosshair" />
        {statusText && (
          <div className="pointer-events-none absolute bottom-5 left-1/2 -translate-x-1/2 rounded-full border border-stone-200/20 bg-stone-950/75 px-4 py-1.5 text-xs tracking-wide text-stone-100/95 shadow-lg backdrop-blur-md">
            {statusText}
          </div>
        )}
      </div>
    );
  }
);

export default ZenSandScene;
