import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

export interface DioramaComposerOptions {
  strength?: number;
  radius?: number;
  threshold?: number;
}

export interface DioramaComposerHandle {
  composer: EffectComposer;
  bloomPass: UnrealBloomPass;
  resize: (width: number, height: number) => void;
  render: () => void;
  captureFrame: () => string | null;
  dispose: () => void;
}

/**
 * Create a lightweight half-resolution selective bloom EffectComposer tuned for Intel iGPUs.
 * - Uses HalfFloat render target (falls back to UnsignedByteType if unsupported)
 * - Caps composer DPR at 1.25 so bloom stays silky smooth on integrated graphics
 * - Includes OutputPass so ACESFilmicToneMapping + sRGB output remain accurate
 */
export function createDioramaComposer(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  options: DioramaComposerOptions = {}
): DioramaComposerHandle {
  const { strength = 0.28, radius = 0.42, threshold = 0.88 } = options;

  const size = new THREE.Vector2();
  renderer.getSize(size);
  const w = Math.max(2, Math.floor(size.x || 1280));
  const h = Math.max(2, Math.floor(size.y || 720));

  const dpr = Math.min(window.devicePixelRatio || 1, 1.25);

  const gl = renderer.getContext();
  const isWebGL2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
  const hasHalfFloatExt =
    isWebGL2
      ? !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float')
      : !!gl.getExtension('EXT_color_buffer_half_float');

  const rt = new THREE.WebGLRenderTarget(
    Math.max(2, Math.floor(w * dpr)),
    Math.max(2, Math.floor(h * dpr)),
    {
      type: hasHalfFloatExt ? THREE.HalfFloatType : THREE.UnsignedByteType,
      samples: 0,
    }
  );

  const composer = new EffectComposer(renderer, rt);
  composer.setPixelRatio(dpr);
  composer.setSize(w, h);

  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(Math.max(2, Math.floor(w * 0.5)), Math.max(2, Math.floor(h * 0.5))),
    strength,
    radius,
    threshold
  );
  composer.addPass(bloomPass);

  const outputPass = new OutputPass();
  composer.addPass(outputPass);

  let disposed = false;

  return {
    composer,
    bloomPass,
    resize(width: number, height: number) {
      if (disposed) return;
      const rw = Math.max(2, Math.floor(width));
      const rh = Math.max(2, Math.floor(height));
      const nextDpr = Math.min(window.devicePixelRatio || 1, 1.25);
      composer.setPixelRatio(nextDpr);
      composer.setSize(rw, rh);
      bloomPass.resolution.set(
        Math.max(2, Math.floor(rw * 0.5)),
        Math.max(2, Math.floor(rh * 0.5))
      );
    },
    render() {
      if (disposed) return;
      composer.render();
    },
    captureFrame() {
      if (disposed) return null;
      try {
        composer.render();
        return renderer.domElement.toDataURL('image/png');
      } catch {
        return null;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        bloomPass.dispose();
        outputPass.dispose();
        composer.renderTarget1?.dispose();
        composer.renderTarget2?.dispose();
        rt.dispose();
        composer.dispose();
      } catch {
        // ignore partial dispose errors
      }
    },
  };
}
