import type { CanvasTheme } from '../../types/scene';

export interface RGB {
  r: number;
  g: number;
  b: number;
}

export interface FluidPalette {
  id: string;
  label: string;
  canvasTheme: CanvasTheme;
  background: RGB;
  colors: RGB[];
  dyeIntensity: number;
  inkStrength: number;
}

export const FLUID_PALETTES: Record<string, FluidPalette> = {
  'deep-sea': {
    id: 'deep-sea',
    label: '深海蓝青',
    canvasTheme: 'dark',
    background: { r: 0.025, g: 0.038, b: 0.06 },
    colors: [
      { r: 0.06, g: 0.62, b: 0.88 }, // cerulean
      { r: 0.08, g: 0.78, b: 0.72 }, // teal
      { r: 0.25, g: 0.42, b: 0.92 }, // deep cobalt
      { r: 0.18, g: 0.82, b: 0.92 }, // aqua mist
      { r: 0.34, g: 0.28, b: 0.82 }, // twilight indigo
    ],
    dyeIntensity: 1.0,
    inkStrength: 1.0,
  },
  'sunset-gold': {
    id: 'sunset-gold',
    label: '晚霞暖金',
    canvasTheme: 'dark',
    background: { r: 0.055, g: 0.032, b: 0.03 },
    colors: [
      { r: 0.96, g: 0.46, b: 0.16 }, // tangerine
      { r: 0.96, g: 0.72, b: 0.22 }, // warm gold
      { r: 0.88, g: 0.24, b: 0.32 }, // crimson dusk
      { r: 0.98, g: 0.56, b: 0.42 }, // coral
      { r: 0.62, g: 0.22, b: 0.48 }, // plum twilight
    ],
    dyeIntensity: 1.0,
    inkStrength: 1.0,
  },
  'neon-ink': {
    id: 'neon-ink',
    label: '霓虹彩墨',
    canvasTheme: 'dark',
    background: { r: 0.03, g: 0.028, b: 0.045 },
    colors: [
      { r: 0.94, g: 0.24, b: 0.62 }, // magenta
      { r: 0.48, g: 0.32, b: 0.98 }, // violet
      { r: 0.08, g: 0.82, b: 0.94 }, // cyan
      { r: 0.32, g: 0.92, b: 0.66 }, // mint
      { r: 0.98, g: 0.66, b: 0.2 }, // amber spark
    ],
    dyeIntensity: 1.08,
    inkStrength: 1.0,
  },
  'sumi-ink': {
    id: 'sumi-ink',
    label: '水墨黑白',
    canvasTheme: 'light',
    background: { r: 0.937, g: 0.918, b: 0.878 }, // warm xuan paper #efeae0
    // In light/absorption mode, colors represent ink optical absorption (higher = darker ink)
    colors: [
      { r: 0.95, g: 0.93, b: 0.88 }, // pine soot charcoal (slight warm-cool depth)
      { r: 0.88, g: 0.84, b: 0.74 }, // diluted indigo-ink
      { r: 0.92, g: 0.9, b: 0.86 }, // deep sumi
      { r: 0.72, g: 0.7, b: 0.64 }, // pale tea-ink wash
      { r: 0.86, g: 0.88, b: 0.9 }, // warm iron-gall slate
    ],
    dyeIntensity: 1.15,
    inkStrength: 2.35,
  },
};

export function getFluidPalette(id: string): FluidPalette {
  return FLUID_PALETTES[id] ?? FLUID_PALETTES['deep-sea'];
}

export function samplePaletteColor(palette: FluidPalette, t: number): RGB {
  const { colors } = palette;
  const count = colors.length;
  if (count === 0) return { r: 1, g: 1, b: 1 };
  const wrapped = ((t % 1) + 1) % 1;
  const scaled = wrapped * count;
  const i0 = Math.floor(scaled) % count;
  const i1 = (i0 + 1) % count;
  const frac = scaled - Math.floor(scaled);
  const c0 = colors[i0];
  const c1 = colors[i1];
  const smooth = frac * frac * (3 - 2 * frac);
  return {
    r: c0.r + (c1.r - c0.r) * smooth,
    g: c0.g + (c1.g - c0.g) * smooth,
    b: c0.b + (c1.b - c0.b) * smooth,
  };
}
