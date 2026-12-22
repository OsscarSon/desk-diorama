import * as THREE from 'three';

export interface DioramaRendererOptions {
  alpha?: boolean;
  shadows?: boolean;
  exposure?: number;
}

/**
 * Create a Three.js WebGLRenderer tuned for lightweight Intel integrated GPUs.
 * - DPR capped at 1.5
 * - preserveDrawingBuffer: false (captureFrame forces a synchronous render)
 * - ACESFilmicToneMapping + sRGB color output
 */
export function createDioramaRenderer(
  canvas: HTMLCanvasElement,
  options: DioramaRendererOptions = {}
): THREE.WebGLRenderer {
  const { alpha = false, shadows = true, exposure = 1.08 } = options;

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha,
    powerPreference: 'default',
    preserveDrawingBuffer: false,
  });

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = exposure;

  if (shadows) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  }

  return renderer;
}

/**
 * Resize renderer and perspective/orthographic camera to match container size.
 */
export function resizeDioramaRenderer(
  renderer: THREE.WebGLRenderer,
  camera: THREE.Camera,
  width: number,
  height: number,
  orthoFrustumSize?: number
): void {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  renderer.setPixelRatio(dpr);
  renderer.setSize(w, h, false);

  const aspect = w / h;
  if (camera instanceof THREE.PerspectiveCamera) {
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
  } else if (camera instanceof THREE.OrthographicCamera) {
    const frustum = orthoFrustumSize ?? 12;
    camera.left = (-frustum * aspect) / 2;
    camera.right = (frustum * aspect) / 2;
    camera.top = frustum / 2;
    camera.bottom = -frustum / 2;
    camera.updateProjectionMatrix();
  }
}

/**
 * Force one synchronous frame render and export PNG data URL.
 */
export function captureRendererFrame(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera
): string | null {
  try {
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL('image/png');
  } catch {
    return null;
  }
}

const TEXTURE_MAP_KEYS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'bumpMap',
  'emissiveMap',
  'aoMap',
  'alphaMap',
  'envMap',
  'specularMap',
] as const;

function disposeMaterial(material: THREE.Material): void {
  const record = material as unknown as Record<string, unknown>;
  for (const key of TEXTURE_MAP_KEYS) {
    const value = record[key];
    if (value instanceof THREE.Texture) {
      value.dispose();
    }
  }
  material.dispose();
}

/**
 * Thoroughly dispose all Three.js geometries, materials, textures, and renderer state.
 * Intentionally does NOT call forceContextLoss() to avoid Chromium CONTEXT_LOST_WEBGL
 * warnings during React StrictMode double-mount and normal scene switching.
 */
export function disposeThreeScene(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer
): void {
  const disposedGeoms = new Set<THREE.BufferGeometry>();
  const disposedMats = new Set<THREE.Material>();

  scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry && mesh.geometry instanceof THREE.BufferGeometry) {
      if (!disposedGeoms.has(mesh.geometry)) {
        disposedGeoms.add(mesh.geometry);
        mesh.geometry.dispose();
      }
    }
    if (mesh.material) {
      if (Array.isArray(mesh.material)) {
        for (const m of mesh.material) {
          if (m && !disposedMats.has(m)) {
            disposedMats.add(m);
            disposeMaterial(m);
          }
        }
      } else if (!disposedMats.has(mesh.material)) {
        disposedMats.add(mesh.material);
        disposeMaterial(mesh.material);
      }
    }
  });

  if (scene.background instanceof THREE.Texture) {
    scene.background.dispose();
  }
  if (scene.environment instanceof THREE.Texture) {
    scene.environment.dispose();
  }

  scene.clear();
  renderer.renderLists.dispose();
  renderer.dispose();

  const canvas = renderer.domElement;
  if (canvas) {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Create a smooth vertical gradient CanvasTexture for studio or sky backdrops.
 */
export function createGradientBackdropTexture(
  topHex: string,
  bottomHex: string,
  midHex?: string
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, topHex);
  if (midHex) {
    grad.addColorStop(0.55, midHex);
  }
  grad.addColorStop(1, bottomHex);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 16, 256);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Create a subtle procedural grain texture for plaster, sand, stone, or matte paper.
 */
export function createGrainTexture(
  size = 128,
  baseHex = '#e6dfd3',
  variance = 18
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, size, size);

  const img = ctx.getImageData(0, 0, size, size);
  const data = img.data;
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < data.length; i += 4) {
    const delta = (rand() - 0.5) * 2 * variance;
    data[i] = Math.max(0, Math.min(255, data[i] + delta));
    data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + delta));
    data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + delta * 0.92));
  }
  ctx.putImageData(img, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Create a warm procedural wood grain CanvasTexture.
 */
export function createWoodTexture(
  size = 256,
  baseHex = '#8c6239',
  grainHex = '#5d3d20'
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = grainHex;
  let seed = 4201;
  const rand = () => {
    seed = (seed * 48271) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < 64; i++) {
    const y = (i / 64) * size + (rand() - 0.5) * 4;
    ctx.globalAlpha = 0.08 + rand() * 0.16;
    ctx.lineWidth = 1 + rand() * 2.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    for (let x = 0; x <= size; x += 16) {
      const wave = Math.sin(x * 0.025 + i * 0.4) * (2 + rand() * 1.5);
      ctx.lineTo(x, y + wave);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Create a crisp retro signage texture (for shop fronts, labels, or dials).
 */
export function createSignTexture(
  text: string,
  bgHex: string,
  textHex: string,
  borderHex?: string,
  width = 256,
  height = 96
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = bgHex;
  ctx.fillRect(0, 0, width, height);

  if (borderHex) {
    ctx.strokeStyle = borderHex;
    ctx.lineWidth = 6;
    ctx.strokeRect(5, 5, width - 10, height - 10);
    ctx.lineWidth = 2;
    ctx.strokeRect(12, 12, width - 24, height - 24);
  }

  ctx.fillStyle = textHex;
  const fontSize = Math.min(height * 0.48, (width * 0.78) / Math.max(1, text.length));
  ctx.font = `600 ${Math.floor(fontSize)}px "PingFang SC", "Microsoft YaHei", "Noto Serif SC", serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, width / 2, height / 2 + 2);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}
