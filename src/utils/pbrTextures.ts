import * as THREE from 'three';

export type PBRPreset =
  | 'walnut'
  | 'brushed-brass'
  | 'stone-cobble'
  | 'plaster-stucco'
  | 'ceramic-glaze'
  | 'quartz-sand';

export interface PBRMapOptions {
  repeatX?: number;
  repeatY?: number;
  tintHex?: string;
}

export interface PBRMapSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  dispose: () => void;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hexToRgb(hex: string): [number, number, number] {
  const c = new THREE.Color(hex);
  return [Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)];
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/** Smooth tileable value noise helper (period P) */
function makeTileNoise(period: number, seed: number) {
  const rng = mulberry32(seed);
  const grid = new Float32Array(period * period);
  for (let i = 0; i < grid.length; i++) grid[i] = rng();
  return (u: number, v: number): number => {
    const x = ((u * period) % period + period) % period;
    const y = ((v * period) % period + period) % period;
    const x0 = Math.floor(x) % period;
    const y0 = Math.floor(y) % period;
    const x1 = (x0 + 1) % period;
    const y1 = (y0 + 1) % period;
    const fx = x - Math.floor(x);
    const fy = y - Math.floor(y);
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const a = grid[y0 * period + x0];
    const b = grid[y0 * period + x1];
    const c = grid[y1 * period + x0];
    const d = grid[y1 * period + x1];
    const ab = a + (b - a) * sx;
    const cd = c + (d - c) * sx;
    return ab + (cd - ab) * sy;
  };
}

/** Compute tangent-space normal map canvas via Sobel gradient from a normalized [0..1] heightfield */
function buildNormalCanvas(height: Float32Array, size: number, strength: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  const hAt = (x: number, y: number) => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return height[wy * size + wx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = hAt(x - 1, y - 1);
      const t = hAt(x, y - 1);
      const tr = hAt(x + 1, y - 1);
      const l = hAt(x - 1, y);
      const r = hAt(x + 1, y);
      const bl = hAt(x - 1, y + 1);
      const b = hAt(x, y + 1);
      const br = hAt(x + 1, y + 1);

      const dX = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dY = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const dZ = 1.0;
      const invLen = 1 / Math.sqrt(dX * dX + dY * dY + dZ * dZ);

      const idx = (y * size + x) * 4;
      d[idx] = clamp255((-dX * invLen * 0.5 + 0.5) * 255);
      d[idx + 1] = clamp255((-dY * invLen * 0.5 + 0.5) * 255);
      d[idx + 2] = clamp255((dZ * invLen * 0.5 + 0.5) * 255);
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Deterministic procedural 256×256 multi-map PBR generator (albedo + Sobel normalMap + roughnessMap).
 * Zero external fetches, instant load, crisp directional micro-surface highlights.
 */
export function createPBRMaterialMaps(
  preset: PBRPreset,
  options: PBRMapOptions = {}
): PBRMapSet {
  const SIZE = 256;
  const repeatX = options.repeatX ?? 1;
  const repeatY = options.repeatY ?? 1;

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = SIZE;
  albedoCanvas.height = SIZE;
  const aCtx = albedoCanvas.getContext('2d')!;
  const aImg = aCtx.createImageData(SIZE, SIZE);
  const aData = aImg.data;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = SIZE;
  roughCanvas.height = SIZE;
  const rCtx = roughCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(SIZE, SIZE);
  const rData = rImg.data;

  const height = new Float32Array(SIZE * SIZE);
  let normalStrength = 2.0;

  const n4 = makeTileNoise(4, 101);
  const n8 = makeTileNoise(8, 202);
  const n16 = makeTileNoise(16, 303);
  const n32 = makeTileNoise(32, 404);
  const n64 = makeTileNoise(64, 505);

  const tintRgb = options.tintHex ? hexToRgb(options.tintHex) : null;

  for (let y = 0; y < SIZE; y++) {
    const v = y / SIZE;
    for (let x = 0; x < SIZE; x++) {
      const u = x / SIZE;
      const i = y * SIZE + x;
      const idx = i * 4;

      let r = 128;
      let g = 128;
      let b = 128;
      let h = 0.5;
      let rough = 0.5;

      if (preset === 'walnut') {
        normalStrength = 2.2;
        const warp = n4(u, v) * 0.12 + n8(u, v) * 0.04;
        const ring = Math.sin((v * 14 + warp * 8) * Math.PI * 2) * 0.5 + 0.5;
        const fineGrain = n64(u * 0.5, v * 4.0) * 0.5 + n32(u * 0.5, v * 2.5) * 0.5;
        const pore = fineGrain < 0.24 ? (0.24 - fineGrain) * 2.1 : 0;
        const tone = ring * 0.6 + fineGrain * 0.4 - pore * 0.35;

        r = 56 + tone * 46;
        g = 36 + tone * 30;
        b = 24 + tone * 19;
        h = Math.max(0, Math.min(1, 0.5 + (ring - 0.5) * 0.28 + (fineGrain - 0.5) * 0.35 - pore * 0.5));
        rough = 0.44 + (1 - ring) * 0.16 + pore * 0.28;
      } else if (preset === 'brushed-brass') {
        normalStrength = 1.6;
        const streak = n64(u * 0.15, v * 6.0) * 0.6 + n32(u * 0.2, v * 4.0) * 0.4;
        const micro = n16(u, v) * 0.25;
        const patina = Math.max(0, n8(u, v) - 0.55) * 0.45;
        const tone = 0.72 + (streak - 0.5) * 0.28 + (micro - 0.12) * 0.18 - patina * 0.22;

        r = 212 * tone;
        g = 172 * tone;
        b = 98 * tone;
        h = Math.max(0, Math.min(1, 0.5 + (streak - 0.5) * 0.55 + (micro - 0.12) * 0.15));
        rough = 0.22 + (1 - streak) * 0.18 + patina * 0.35;
      } else if (preset === 'stone-cobble') {
        normalStrength = 3.6;
        const gx = u * 4;
        const gy = v * 4;
        const row = Math.floor(gy);
        const offsetX = row % 2 === 0 ? 0 : 0.5;
        const fx = ((gx + offsetX) % 1 + 1) % 1;
        const fy = ((gy % 1) + 1) % 1;
        const warp = (n16(u, v) - 0.5) * 0.08;
        const dx = Math.min(fx, 1 - fx) + warp;
        const dy = Math.min(fy, 1 - fy) + warp * 0.8;
        const edge = Math.min(dx, dy);
        const mortar = edge < 0.08 ? 1 - Math.max(0, edge) / 0.08 : 0;
        const grain = n32(u, v) * 0.5 + n64(u, v) * 0.35 + n8(u, v) * 0.15;
        const cellTint = n4(Math.floor(gx + offsetX) * 0.25, row * 0.25) * 0.24 - 0.12;
        const moss = mortar > 0.35 ? Math.max(0, n16(u + 0.3, v + 0.7) - 0.48) * 1.4 : 0;

        const base = (0.48 + grain * 0.28 + cellTint) * (1 - mortar * 0.42);
        r = 128 * base - moss * 22;
        g = 126 * base + moss * 34;
        b = 118 * base - moss * 30;
        h = Math.max(0, Math.min(1, (1 - mortar * 0.78) * (0.65 + grain * 0.35)));
        rough = 0.68 + grain * 0.22 + mortar * 0.14;
      } else if (preset === 'plaster-stucco') {
        normalStrength = 2.0;
        const macro = n8(u, v);
        const med = n16(u, v);
        const fine = n64(u, v);
        const pock = fine < 0.18 ? (0.18 - fine) * 2.0 : 0;
        const val = 0.84 + (macro - 0.5) * 0.12 + (med - 0.5) * 0.08 - pock * 0.14;

        r = 236 * val;
        g = 228 * val;
        b = 212 * val;
        h = Math.max(0, Math.min(1, 0.5 + (macro - 0.5) * 0.28 + (med - 0.5) * 0.26 + (fine - 0.5) * 0.22 - pock * 0.4));
        rough = 0.78 + (1 - macro) * 0.14 + pock * 0.12;
      } else if (preset === 'ceramic-glaze') {
        normalStrength = 1.1;
        const wave = n8(u, v) * 0.6 + n16(u, v) * 0.4;
        const speck = n64(u, v) > 0.92 ? 1 : 0;
        const val = 0.94 + (wave - 0.5) * 0.08 - speck * 0.16;

        r = 247 * val;
        g = 240 * val;
        b = 228 * val;
        h = Math.max(0, Math.min(1, 0.5 + (wave - 0.5) * 0.22 - speck * 0.12));
        rough = 0.12 + (1 - wave) * 0.1 + speck * 0.35;
      } else {
        // quartz-sand
        normalStrength = 2.5;
        const sparkle = n64(u, v);
        const med = n32(u, v);
        const ridge = Math.sin(v * Math.PI * 12 + n8(u, v) * 2.4) * 0.5 + 0.5;
        const glint = sparkle > 0.945 ? 0.35 : 0;
        const tone = 0.8 + (med - 0.5) * 0.16 + (ridge - 0.5) * 0.12 + glint;

        r = 226 * tone;
        g = 218 * tone;
        b = 200 * tone;
        h = Math.max(0, Math.min(1, ridge * 0.45 + med * 0.35 + sparkle * 0.2));
        rough = sparkle > 0.945 ? 0.14 : 0.78 + (1 - med) * 0.16;
      }

      if (tintRgb) {
        r = (r * tintRgb[0]) / 255;
        g = (g * tintRgb[1]) / 255;
        b = (b * tintRgb[2]) / 255;
      }

      height[i] = h;
      aData[idx] = clamp255(r);
      aData[idx + 1] = clamp255(g);
      aData[idx + 2] = clamp255(b);
      aData[idx + 3] = 255;

      const rv = clamp255(rough * 255);
      rData[idx] = rv;
      rData[idx + 1] = rv;
      rData[idx + 2] = rv;
      rData[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  const normalCanvas = buildNormalCanvas(height, SIZE, normalStrength);

  const configureTex = (tex: THREE.CanvasTexture, isColor: boolean) => {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.anisotropy = 4;
    tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  const map = configureTex(new THREE.CanvasTexture(albedoCanvas), true);
  const normalMap = configureTex(new THREE.CanvasTexture(normalCanvas), false);
  const roughnessMap = configureTex(new THREE.CanvasTexture(roughCanvas), false);

  return {
    map,
    normalMap,
    roughnessMap,
    dispose() {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
    },
  };
}
