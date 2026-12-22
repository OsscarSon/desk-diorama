import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { SceneHandle, SceneProps } from '../../types/scene';
import {
  captureRendererFrame,
  createDioramaRenderer,
  createGradientBackdropTexture,
  createSignTexture,
  createWoodTexture,
  disposeThreeScene,
  resizeDioramaRenderer,
} from '../../utils/threeHelpers';
import { DioramaSound } from '../../utils/sound';

type WeatherState = 'clear' | 'cloudy' | 'storm' | 'frost';
type BacklightMode = 'amber' | 'moonlight' | 'aurora';

interface StormGlassSettings {
  weather: WeatherState;
  temperature: number;
  backlight: BacklightMode;
}

function mapWmoToStormGlass(code: number, tempC: number): { weather: WeatherState; label: string } {
  if (tempC <= 2 || code === 56 || code === 57 || code === 66 || code === 67 || code === 71 || code === 73 || code === 75 || code === 77 || code === 85 || code === 86) {
    return { weather: 'frost', label: '霜冻结晶' };
  }
  if ((code >= 51 && code <= 65) || (code >= 80 && code <= 82) || code >= 95) {
    return { weather: 'storm', label: '风雨羽晶' };
  }
  if (code === 2 || code === 3 || code === 45 || code === 48) {
    return { weather: 'cloudy', label: '多云星雪' };
  }
  return { weather: 'clear', label: '晴空澄澈' };
}

interface CrystalLayerData {
  count: number;
  mesh: THREE.InstancedMesh;
  curPos: Float32Array;
  vel: Float32Array;
  curRot: Float32Array;
  curScale: Float32Array;
  seedPhase: Float32Array;
  branchIdx: Uint8Array;
  heightNorm: Float32Array;
  radialNorm: Float32Array;
  angleBase: Float32Array;
  spinSpeed: Float32Array;
}

const GLASS_BOTTOM_Y = 0.86;
const GLASS_TOP_Y = 4.9;
const MENISCUS_Y = 3.92;
const WALL_THICKNESS = 0.088;

function createSeededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Exact 19th-century Admiral FitzRoy teardrop outer silhouette radius at world height y.
 */
function getTeardropRadius(y: number): number {
  const t = THREE.MathUtils.clamp((y - GLASS_BOTTOM_Y) / (GLASS_TOP_Y - GLASS_BOTTOM_Y), 0, 1);
  if (t <= 0.0001) return 0.0;
  if (t < 0.24) {
    // Smooth bulbous curved bowl bottom
    const k = t / 0.24;
    return 1.24 * Math.sin(k * (Math.PI / 2)) ** 0.72;
  }
  // Graceful S-curve taper rising toward slender neck peak
  const k = (t - 0.24) / 0.76;
  const smooth = 1 - k * k * (3 - 2 * k);
  const waist = Math.sin(k * Math.PI) * 0.06;
  return THREE.MathUtils.lerp(0.145, 1.24, smooth) + waist * (1 - k * 0.5);
}

function getInnerRadius(y: number): number {
  return Math.max(0.06, getTeardropRadius(y) - WALL_THICKNESS);
}

/**
 * Bake a lightweight procedural studio PMREM environment for crisp brass & glass reflections.
 */
function createStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x090c12);

  const panelGeom = new THREE.PlaneGeometry(6, 10);
  const keyPanel = new THREE.Mesh(
    panelGeom,
    new THREE.MeshBasicMaterial({ color: 0xfff0d8, side: THREE.DoubleSide })
  );
  keyPanel.position.set(-7, 4.5, 4);
  keyPanel.lookAt(0, 2.5, 0);
  envScene.add(keyPanel);

  const rimPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(5, 9),
    new THREE.MeshBasicMaterial({ color: 0xaedcff, side: THREE.DoubleSide })
  );
  rimPanel.position.set(7.5, 4, -2);
  rimPanel.lookAt(0, 2.5, 0);
  envScene.add(rimPanel);

  const topRing = new THREE.Mesh(
    new THREE.RingGeometry(1.5, 3.2, 24),
    new THREE.MeshBasicMaterial({ color: 0xdceeff, side: THREE.DoubleSide })
  );
  topRing.rotation.x = Math.PI / 2;
  topRing.position.set(0, 9, 0);
  envScene.add(topRing);

  const warmBounce = new THREE.Mesh(
    new THREE.PlaneGeometry(8, 3),
    new THREE.MeshBasicMaterial({ color: 0x5c422c, side: THREE.DoubleSide })
  );
  warmBounce.position.set(0, 1.5, 7);
  warmBounce.lookAt(0, 2.2, 0);
  envScene.add(warmBounce);

  const target = pmrem.fromScene(envScene, 0.04);
  panelGeom.dispose();
  topRing.geometry.dispose();
  warmBounce.geometry.dispose();
  rimPanel.geometry.dispose();
  envScene.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (m.material instanceof THREE.Material) m.material.dispose();
  });
  pmrem.dispose();
  return target.texture;
}

/**
 * Radial studio backlight halo texture.
 */
function createHaloTexture(innerColor: string, midColor: string, outerColor: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(256, 256, 12, 256, 256, 252);
  grad.addColorStop(0, innerColor);
  grad.addColorStop(0.36, midColor);
  grad.addColorStop(0.7, outerColor);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Build a delicate 3-blade crossed snowflake star geometry (zero runtime merges).
 */
function createStarFlakeGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const len = 0.068;
  const w = 0.017;

  const pushTri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => {
    const ab = new THREE.Vector3().subVectors(b, a);
    const ac = new THREE.Vector3().subVectors(c, a);
    const n = new THREE.Vector3().crossVectors(ab, ac).normalize();
    positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    normals.push(n.x, n.y, n.z, n.x, n.y, n.z, n.x, n.y, n.z);
  };

  for (let i = 0; i < 3; i++) {
    const ang = (i * Math.PI) / 3;
    const dx = Math.cos(ang);
    const dy = Math.sin(ang);
    const px = -dy * w;
    const py = dx * w;

    const tip1 = new THREE.Vector3(dx * len, dy * len, 0);
    const tip2 = new THREE.Vector3(-dx * len, -dy * len, 0);
    const sideA = new THREE.Vector3(px, py, 0.008);
    const sideB = new THREE.Vector3(-px, -py, -0.008);

    pushTri(tip1, sideA, sideB);
    pushTri(tip2, sideB, sideA);
    pushTri(tip1, sideB, sideA);
    pushTri(tip2, sideA, sideB);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return geom;
}

/**
 * Slender elongated frost needle crystal geometry.
 */
function createNeedleGeometry(): THREE.BufferGeometry {
  const geom = new THREE.OctahedronGeometry(0.022, 0);
  geom.scale(0.62, 5.2, 0.62);
  geom.computeVertexNormals();
  return geom;
}

function initCrystalLayer(
  count: number,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  rand: () => number,
  branchCount: number
): CrystalLayerData {
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.frustumCulled = false;

  const curPos = new Float32Array(count * 3);
  const vel = new Float32Array(count * 3);
  const curRot = new Float32Array(count * 3);
  const curScale = new Float32Array(count);
  const seedPhase = new Float32Array(count);
  const branchIdx = new Uint8Array(count);
  const heightNorm = new Float32Array(count);
  const radialNorm = new Float32Array(count);
  const angleBase = new Float32Array(count);
  const spinSpeed = new Float32Array(count);

  const color = new THREE.Color();
  for (let i = 0; i < count; i++) {
    const h = Math.pow(rand(), 1.15);
    const rN = Math.pow(rand(), 0.72);
    const ang = rand() * Math.PI * 2;
    const y = THREE.MathUtils.lerp(GLASS_BOTTOM_Y + 0.14, MENISCUS_Y - 0.16, h);
    const rMax = Math.max(0.08, getInnerRadius(y) - 0.06);
    const r = rN * rMax;

    curPos[i * 3] = Math.cos(ang) * r;
    curPos[i * 3 + 1] = y;
    curPos[i * 3 + 2] = Math.sin(ang) * r;

    curRot[i * 3] = rand() * Math.PI * 2;
    curRot[i * 3 + 1] = rand() * Math.PI * 2;
    curRot[i * 3 + 2] = rand() * Math.PI * 2;

    curScale[i] = 0.7 + rand() * 0.65;
    seedPhase[i] = rand() * Math.PI * 2;
    branchIdx[i] = i % branchCount;
    heightNorm[i] = h;
    radialNorm[i] = rN;
    angleBase[i] = ang;
    spinSpeed[i] = (rand() - 0.5) * 1.4;

    // Subtle pearlescent ice-white tint variation
    color.setHSL(0.55 + (rand() - 0.5) * 0.05, 0.16 + rand() * 0.14, 0.88 + rand() * 0.12);
    mesh.setColorAt(i, color);
  }
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

  return {
    count,
    mesh,
    curPos,
    vel,
    curRot,
    curScale,
    seedPhase,
    branchIdx,
    heightNorm,
    radialNorm,
    angleBase,
    spinSpeed,
  };
}

const StormGlassScene = forwardRef<SceneHandle, SceneProps>(
  ({ values, paused, muted, onCanvasThemeChange }, ref) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    const settingsRef = useRef<StormGlassSettings>({
      weather: (values.weather as WeatherState) ?? 'storm',
      temperature: typeof values.temperature === 'number' ? values.temperature : 8,
      backlight: (values.backlight as BacklightMode) ?? 'moonlight',
    });

    const pausedRef = useRef<boolean>(paused);
    const mutedRef = useRef<boolean>(muted);
    const soundRef = useRef<DioramaSound | null>(null);

    const [liveStatus, setLiveStatus] = useState<string | null>(null);
    const liveStatusTimerRef = useRef<number | null>(null);
    const weatherAbortRef = useRef<AbortController | null>(null);
    const mountedRef = useRef<boolean>(true);
    const triggerActionFnRef = useRef<((key: string) => void) | null>(null);
    const resetFnRef = useRef<(() => void) | null>(null);
    const captureFnRef = useRef<(() => string | null) | null>(null);
    const setPausedFnRef = useRef<((next: boolean) => void) | null>(null);
    const applyBacklightFnRef = useRef<((mode: BacklightMode) => void) | null>(null);
    const renderOnceFnRef = useRef<(() => void) | null>(null);
    const injectShakeFnRef = useRef<((strength?: number, dirX?: number) => void) | null>(null);

    const scheduleStatusClear = (delayMs: number) => {
      if (liveStatusTimerRef.current !== null) {
        window.clearTimeout(liveStatusTimerRef.current);
      }
      liveStatusTimerRef.current = window.setTimeout(() => {
        liveStatusTimerRef.current = null;
        if (mountedRef.current) setLiveStatus(null);
      }, delayMs);
    };

    const syncLiveWeather = async () => {
      weatherAbortRef.current?.abort();
      const controller = new AbortController();
      weatherAbortRef.current = controller;
      if (liveStatusTimerRef.current !== null) {
        window.clearTimeout(liveStatusTimerRef.current);
        liveStatusTimerRef.current = null;
      }
      if (mountedRef.current) setLiveStatus('正在定位实时气象…');

      const coords = await new Promise<{ lat: number; lon: number }>((resolve) => {
        const fallback = { lat: 3.139, lon: 101.687 };
        if (typeof navigator === 'undefined' || !navigator.geolocation) {
          resolve(fallback);
          return;
        }
        let settled = false;
        const finish = (pos: { lat: number; lon: number }) => {
          if (settled) return;
          settled = true;
          resolve(pos);
        };
        const timer = window.setTimeout(() => finish(fallback), 4100);
        try {
          navigator.geolocation.getCurrentPosition(
            (p) => {
              window.clearTimeout(timer);
              finish({ lat: p.coords.latitude, lon: p.coords.longitude });
            },
            () => {
              window.clearTimeout(timer);
              finish(fallback);
            },
            { timeout: 4000, maximumAge: 60000 }
          );
        } catch {
          window.clearTimeout(timer);
          finish(fallback);
        }
      });

      if (controller.signal.aborted || !mountedRef.current) return;

      try {
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat.toFixed(3)}&longitude=${coords.lon.toFixed(3)}&current=temperature_2m,weather_code`;
        const resp = await fetch(url, { signal: controller.signal });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = (await resp.json()) as {
          current?: { temperature_2m?: number; weather_code?: number };
        };
        const tempRaw = data.current?.temperature_2m;
        const codeRaw = data.current?.weather_code;
        if (typeof tempRaw !== 'number' || typeof codeRaw !== 'number') {
          throw new Error('Invalid weather payload');
        }
        if (controller.signal.aborted || !mountedRef.current) return;

        const tempRounded = Math.round(tempRaw);
        const mapped = mapWmoToStormGlass(codeRaw, tempRaw);
        settingsRef.current = {
          ...settingsRef.current,
          weather: mapped.weather,
          temperature: tempRounded,
        };
        injectShakeFnRef.current?.(0.55, 1);
        renderOnceFnRef.current?.();
        setLiveStatus(`实时气象 · ${tempRounded}°C · ${mapped.label}`);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!mountedRef.current) return;
        setLiveStatus('实时气象暂不可用（离线或请求受限）');
        scheduleStatusClear(4200);
      }
    };

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
        weatherAbortRef.current?.abort();
        weatherAbortRef.current = null;
        if (liveStatusTimerRef.current !== null) {
          window.clearTimeout(liveStatusTimerRef.current);
          liveStatusTimerRef.current = null;
        }
      };
    }, []);

    useEffect(() => {
      onCanvasThemeChange?.('dark');
    }, [onCanvasThemeChange]);

    useEffect(() => {
      const nextWeather = (values.weather as WeatherState) || 'storm';
      const nextTemp = typeof values.temperature === 'number' ? values.temperature : 8;
      const nextBacklight = (values.backlight as BacklightMode) || 'moonlight';

      const prevBacklight = settingsRef.current.backlight;
      settingsRef.current = {
        weather: nextWeather,
        temperature: nextTemp,
        backlight: nextBacklight,
      };
      if (prevBacklight !== nextBacklight) {
        applyBacklightFnRef.current?.(nextBacklight);
      }
    }, [values.weather, values.temperature, values.backlight]);

    useEffect(() => {
      pausedRef.current = paused;
      setPausedFnRef.current?.(paused);
    }, [paused]);

    useEffect(() => {
      mutedRef.current = muted;
      soundRef.current?.setMuted(muted);
    }, [muted]);

    useImperativeHandle(ref, () => ({
      reset: () => resetFnRef.current?.(),
      setPaused: (next: boolean) => {
        pausedRef.current = next;
        setPausedFnRef.current?.(next);
      },
      setMuted: (next: boolean) => {
        mutedRef.current = next;
        soundRef.current?.setMuted(next);
      },
      captureFrame: () => captureFnRef.current?.() ?? null,
      triggerAction: (key: string) => {
        if (key === 'syncLiveWeather') {
          void syncLiveWeather();
          return;
        }
        triggerActionFnRef.current?.(key);
      },
    }));

    useEffect(() => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;

      const sound = new DioramaSound();
      sound.setMuted(mutedRef.current);
      soundRef.current = sound;

      const renderer = createDioramaRenderer(canvas, { shadows: true, exposure: 1.12 });
      const scene = new THREE.Scene();

      // Procedural PMREM reflections for gleaming brass & hand-blown glass
      const studioEnv = createStudioEnvironment(renderer);
      scene.environment = studioEnv;

      const bgTex = createGradientBackdropTexture('#0c111b', '#05070c', '#101827');
      scene.background = bgTex;

      const camera = new THREE.PerspectiveCamera(
        38,
        Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
        0.1,
        80
      );
      const defaultCamPos = new THREE.Vector3(0.0, 3.05, 9.8);
      const defaultTarget = new THREE.Vector3(0.0, 2.55, 0.0);
      camera.position.copy(defaultCamPos);

      const controls = new OrbitControls(camera, canvas);
      controls.enableDamping = true;
      controls.dampingFactor = 0.06;
      controls.minDistance = 4.5;
      controls.maxDistance = 15.0;
      controls.maxPolarAngle = Math.PI * 0.505;
      controls.minPolarAngle = 0.18;
      controls.target.copy(defaultTarget);
      controls.update();

      resizeDioramaRenderer(renderer, camera, container.clientWidth, container.clientHeight);

      // Lighting rig
      const hemi = new THREE.HemisphereLight(0xaad2f5, 0x2a1f18, 0.52);
      scene.add(hemi);

      const keyLight = new THREE.DirectionalLight(0xfff0d8, 2.25);
      keyLight.position.set(-5.5, 7.2, 6.2);
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 1;
      keyLight.shadow.camera.far = 22;
      keyLight.shadow.camera.left = -4.5;
      keyLight.shadow.camera.right = 4.5;
      keyLight.shadow.camera.top = 6.5;
      keyLight.shadow.camera.bottom = -2.0;
      keyLight.shadow.bias = -0.0005;
      scene.add(keyLight);

      const rimLight = new THREE.DirectionalLight(0x88ccff, 1.35);
      rimLight.position.set(5.2, 5.2, -4.5);
      scene.add(rimLight);

      const backSpot = new THREE.PointLight(0x8cd2f8, 6.5, 11.5);
      backSpot.position.set(0, 2.65, -2.1);
      scene.add(backSpot);

      const innerCrystalLight = new THREE.PointLight(0xbbe8ff, 3.0, 5.0);
      innerCrystalLight.position.set(0, 2.1, 0.4);
      scene.add(innerCrystalLight);

      // ---- 1. Dark Polished Study Surface ----
      const deskTex = createWoodTexture(256, '#231914', '#140d0a');
      deskTex.repeat.set(4, 4);
      const deskMat = new THREE.MeshStandardMaterial({
        map: deskTex,
        roughness: 0.48,
        metalness: 0.08,
      });
      const deskPlane = new THREE.Mesh(new THREE.CircleGeometry(14, 64), deskMat);
      deskPlane.rotation.x = -Math.PI / 2;
      deskPlane.receiveShadow = true;
      scene.add(deskPlane);

      // Soft studio radial backlight halo behind bottle (always faces camera gently)
      const haloTextures: Record<BacklightMode, THREE.CanvasTexture> = {
        amber: createHaloTexture(
          'rgba(255, 204, 112, 0.56)',
          'rgba(220, 118, 42, 0.24)',
          'rgba(88, 36, 12, 0.08)'
        ),
        moonlight: createHaloTexture(
          'rgba(165, 224, 255, 0.50)',
          'rgba(78, 138, 204, 0.22)',
          'rgba(18, 40, 74, 0.08)'
        ),
        aurora: createHaloTexture(
          'rgba(110, 245, 212, 0.46)',
          'rgba(78, 112, 232, 0.24)',
          'rgba(22, 32, 76, 0.08)'
        ),
      };

      const haloMat = new THREE.MeshBasicMaterial({
        map: haloTextures[settingsRef.current.backlight],
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const haloPlane = new THREE.Mesh(new THREE.PlaneGeometry(11.5, 11.5), haloMat);
      haloPlane.position.set(0, 2.85, -3.1);
      scene.add(haloPlane);

      // ---- 2. Turned Dark Oak & Brushed Brass Pedestal ----
      const oakTex = createWoodTexture(256, '#382215', '#1d1009');
      const oakMat = new THREE.MeshStandardMaterial({
        map: oakTex,
        roughness: 0.42,
        metalness: 0.08,
      });
      const brassMat = new THREE.MeshStandardMaterial({
        color: 0xd9b05c,
        roughness: 0.24,
        metalness: 0.92,
        envMapIntensity: 1.45,
      });
      const darkBrassMat = new THREE.MeshStandardMaterial({
        color: 0xa67e36,
        roughness: 0.34,
        metalness: 0.88,
      });

      const pedProfile = [
        new THREE.Vector2(0, 0.0),
        new THREE.Vector2(1.56, 0.0),
        new THREE.Vector2(1.58, 0.06),
        new THREE.Vector2(1.48, 0.14),
        new THREE.Vector2(1.46, 0.22),
        new THREE.Vector2(1.32, 0.32),
        new THREE.Vector2(1.16, 0.48),
        new THREE.Vector2(1.22, 0.68),
        new THREE.Vector2(1.18, 0.86),
        new THREE.Vector2(0.92, 0.98),
        new THREE.Vector2(0.76, 0.88),
        new THREE.Vector2(0.0, 0.82),
      ];
      const pedestal = new THREE.Mesh(new THREE.LatheGeometry(pedProfile, 64), oakMat);
      pedestal.castShadow = true;
      pedestal.receiveShadow = true;
      scene.add(pedestal);

      // 3 Engraved Brushed Brass Collar Rings around the pedestal
      const ringSpecs: Array<{ y: number; r: number; tube: number; mat: THREE.Material }> = [
        { y: 0.17, r: 1.47, tube: 0.022, mat: brassMat },
        { y: 0.56, r: 1.18, tube: 0.019, mat: darkBrassMat },
        { y: 0.91, r: 1.07, tube: 0.026, mat: brassMat },
      ];
      for (const spec of ringSpecs) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(spec.r, spec.tube, 12, 64), spec.mat);
        ring.rotation.x = Math.PI / 2;
        ring.position.y = spec.y;
        ring.castShadow = true;
        scene.add(ring);
      }

      // Tiny curved brass nameplate plaque on pedestal front
      const plaqueTex = createSignTexture('风暴瓶 · 1859', '#9c7530', '#1d1206', '#e6c57a', 256, 72);
      const plaqueMat = new THREE.MeshStandardMaterial({
        map: plaqueTex,
        roughness: 0.3,
        metalness: 0.72,
      });
      const plaqueGeom = new THREE.CylinderGeometry(1.228, 1.228, 0.22, 24, 1, true, -0.34, 0.68);
      const plaque = new THREE.Mesh(plaqueGeom, plaqueMat);
      plaque.position.y = 0.72;
      scene.add(plaque);

      // ---- 3. Pivoting Glass Vessel Group (subtly rocks on shake!) ----
      const bottlePivot = new THREE.Group();
      bottlePivot.position.set(0, 0.86, 0);
      scene.add(bottlePivot);

      const bottleGroup = new THREE.Group();
      bottleGroup.position.set(0, -0.86, 0);
      bottlePivot.add(bottleGroup);

      // Build inner liquid tint volume + curved meniscus surface
      const liquidUniforms = {
        uColor: { value: new THREE.Color(0x9bd7f5) },
        uTime: { value: 0 },
        uRipple: { value: 0 },
      };

      const meniscusPts: THREE.Vector2[] = [];
      const menR = getInnerRadius(MENISCUS_Y);
      for (let i = 0; i <= 18; i++) {
        const f = i / 18;
        const r = f * menR;
        // Concave capillary meniscus curve rising lightly at glass edge
        const y = MENISCUS_Y + Math.pow(f, 3.2) * 0.065;
        meniscusPts.push(new THREE.Vector2(r, y));
      }
      const meniscusMat = new THREE.ShaderMaterial({
        uniforms: liquidUniforms,
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false,
        vertexShader: /* glsl */ `
          varying vec2 vPosXZ;
          uniform float uTime;
          uniform float uRipple;
          void main() {
            vec3 p = position;
            float r = length(p.xz);
            float wave = sin(r * 10.0 - uTime * 6.0) * 0.025 + sin(p.x * 5.0 + uTime * 4.2) * 0.015;
            p.y += wave * uRipple;
            vPosXZ = p.xz;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec2 vPosXZ;
          uniform vec3 uColor;
          void main() {
            float r = length(vPosXZ);
            float edge = smoothstep(0.18, 0.62, r);
            vec3 col = mix(uColor * 0.72, vec3(0.95, 0.98, 1.0), edge * 0.72);
            gl_FragColor = vec4(col, 0.28 + edge * 0.42);
          }
        `,
      });
      const meniscusMesh = new THREE.Mesh(new THREE.LatheGeometry(meniscusPts, 48), meniscusMat);
      bottleGroup.add(meniscusMesh);

      // Subtle inner optical liquid volume core
      const liquidProfile: THREE.Vector2[] = [];
      for (let i = 0; i <= 34; i++) {
        const y = THREE.MathUtils.lerp(GLASS_BOTTOM_Y + 0.08, MENISCUS_Y + 0.02, i / 34);
        liquidProfile.push(new THREE.Vector2(getInnerRadius(y) * 0.985, y));
      }
      const liquidVolumeMat = new THREE.MeshBasicMaterial({
        color: 0x62a8d4,
        transparent: true,
        opacity: 0.075,
        depthWrite: false,
      });
      const liquidVolume = new THREE.Mesh(new THREE.LatheGeometry(liquidProfile, 48), liquidVolumeMat);
      bottleGroup.add(liquidVolume);

      // ---- 4. 1,020 Instanced Procedural Camphor Crystals (Zero GC!) ----
      const rand = createSeededRandom(1859);
      const needleGeom = createNeedleGeometry();
      const flakeGeom = createStarFlakeGeometry();
      const diamondGeom = new THREE.OctahedronGeometry(0.036, 0);

      const crystalMat = new THREE.MeshStandardMaterial({
        color: 0xf4f9ff,
        emissive: 0x6da6d4,
        emissiveIntensity: 0.28,
        roughness: 0.16,
        metalness: 0.12,
        flatShading: true,
      });

      const flakeMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: 0x82b8e0,
        emissiveIntensity: 0.34,
        roughness: 0.22,
        metalness: 0.08,
        side: THREE.DoubleSide,
      });

      const diamondMat = new THREE.MeshStandardMaterial({
        color: 0xeef6ff,
        emissive: 0x5c96c2,
        emissiveIntensity: 0.24,
        roughness: 0.08,
        metalness: 0.35,
        flatShading: true,
      });

      const PLUME_COUNT = 7;
      const needleLayer = initCrystalLayer(520, needleGeom, crystalMat, rand, PLUME_COUNT);
      const flakeLayer = initCrystalLayer(280, flakeGeom, flakeMat, rand, PLUME_COUNT);
      const diamondLayer = initCrystalLayer(220, diamondGeom, diamondMat, rand, PLUME_COUNT);
      const allLayers = [needleLayer, flakeLayer, diamondLayer];

      bottleGroup.add(needleLayer.mesh, flakeLayer.mesh, diamondLayer.mesh);

      // ---- 5. Hand-Blown Teardrop Glass Bottle + Fresnel Rim Shader ----
      const outerProfile: THREE.Vector2[] = [];
      for (let i = 0; i <= 56; i++) {
        const y = THREE.MathUtils.lerp(GLASS_BOTTOM_Y, GLASS_TOP_Y, i / 56);
        outerProfile.push(new THREE.Vector2(getTeardropRadius(y), y));
      }
      const glassGeom = new THREE.LatheGeometry(outerProfile, 64);

      const glassMat = new THREE.MeshPhysicalMaterial({
        color: 0xeaf6ff,
        roughness: 0.06,
        metalness: 0.04,
        clearcoat: 1.0,
        clearcoatRoughness: 0.05,
        envMapIntensity: 1.75,
        transparent: true,
        opacity: 0.19,
        depthWrite: false,
      });
      const glassMesh = new THREE.Mesh(glassGeom, glassMat);
      glassMesh.renderOrder = 3;
      bottleGroup.add(glassMesh);

      const fresnelUniforms = {
        uRimColor: { value: new THREE.Color(0xbce8ff) },
        uIntensity: { value: 0.72 },
      };
      const fresnelMat = new THREE.ShaderMaterial({
        uniforms: fresnelUniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: /* glsl */ `
          varying vec3 vNormalView;
          varying vec3 vViewPos;
          void main() {
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            vViewPos = -mv.xyz;
            vNormalView = normalize(normalMatrix * normal);
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec3 vNormalView;
          varying vec3 vViewPos;
          uniform vec3 uRimColor;
          uniform float uIntensity;
          void main() {
            vec3 n = normalize(vNormalView);
            vec3 v = normalize(vViewPos);
            float ndv = abs(dot(n, v));
            float rim = pow(1.0 - ndv, 3.1);
            float specStrip = pow(max(0.0, 1.0 - abs(n.x + 0.58) * 3.8), 6.0) * 0.55;
            float specRight = pow(max(0.0, 1.0 - abs(n.x - 0.66) * 4.5), 7.0) * 0.35;
            float alpha = (rim * 0.88 + specStrip + specRight) * uIntensity;
            gl_FragColor = vec4(mix(uRimColor, vec3(1.0), specStrip * 0.8), clamp(alpha, 0.0, 0.92));
          }
        `,
      });
      const fresnelShell = new THREE.Mesh(glassGeom, fresnelMat);
      fresnelShell.scale.setScalar(1.003);
      fresnelShell.renderOrder = 4;
      bottleGroup.add(fresnelShell);

      // Sealed Brass-Capped Cork & Teardrop Finial at the Peak
      const corkMat = new THREE.MeshStandardMaterial({ color: 0x8b623d, roughness: 0.9 });
      const neckCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.168, 0.188, 0.14, 24), brassMat);
      neckCollar.position.y = GLASS_TOP_Y + 0.01;
      const corkCap = new THREE.Mesh(new THREE.CylinderGeometry(0.132, 0.142, 0.16, 20), corkMat);
      corkCap.position.y = GLASS_TOP_Y + 0.13;
      const brassCap = new THREE.Mesh(new THREE.CylinderGeometry(0.155, 0.162, 0.1, 24), brassMat);
      brassCap.position.y = GLASS_TOP_Y + 0.22;
      const finialStem = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.072, 0.14, 16), brassMat);
      finialStem.position.y = GLASS_TOP_Y + 0.31;
      const finialBead = new THREE.Mesh(new THREE.SphereGeometry(0.088, 20, 16), brassMat);
      finialBead.scale.set(0.9, 1.38, 0.9);
      finialBead.position.y = GLASS_TOP_Y + 0.44;
      bottleGroup.add(neckCollar, corkCap, brassCap, finialStem, finialBead);

      // Invisible hit volume for smooth shake dragging on the bottle
      const bottleHitMesh = new THREE.Mesh(glassGeom, new THREE.MeshBasicMaterial({ visible: false }));
      bottleGroup.add(bottleHitMesh);

      // Ambient floating dust motes near halo
      const moteCount = 34;
      const motePos = new Float32Array(moteCount * 3);
      for (let i = 0; i < moteCount; i++) {
        motePos[i * 3] = (rand() - 0.5) * 7.5;
        motePos[i * 3 + 1] = 0.6 + rand() * 5.0;
        motePos[i * 3 + 2] = -2.2 + (rand() - 0.5) * 2.5;
      }
      const moteGeom = new THREE.BufferGeometry();
      moteGeom.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
      const moteMat = new THREE.PointsMaterial({
        color: 0xdff2ff,
        size: 0.055,
        transparent: true,
        opacity: 0.36,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const motes = new THREE.Points(moteGeom, moteMat);
      scene.add(motes);

      // Backlight theme controller
      const applyBacklight = (mode: BacklightMode) => {
        haloMat.map = haloTextures[mode];
        haloMat.needsUpdate = true;
        if (mode === 'amber') {
          backSpot.color.setHex(0xffb554);
          backSpot.intensity = 8.0;
          innerCrystalLight.color.setHex(0xffdfa6);
          innerCrystalLight.intensity = 3.2;
          rimLight.color.setHex(0xffba75);
          fresnelUniforms.uRimColor.value.setHex(0xffe0ad);
          liquidUniforms.uColor.value.setHex(0xf2ba72);
          liquidVolumeMat.color.setHex(0xd99242);
          crystalMat.emissive.setHex(0xc48742);
          flakeMat.emissive.setHex(0xd69c54);
          diamondMat.emissive.setHex(0xb87630);
          moteMat.color.setHex(0xffe4b8);
        } else if (mode === 'aurora') {
          backSpot.color.setHex(0x5eead4);
          backSpot.intensity = 7.4;
          innerCrystalLight.color.setHex(0x9be5f5);
          innerCrystalLight.intensity = 3.4;
          rimLight.color.setHex(0x818cf8);
          fresnelUniforms.uRimColor.value.setHex(0x8af5df);
          liquidUniforms.uColor.value.setHex(0x52d6c8);
          liquidVolumeMat.color.setHex(0x3b8ea8);
          crystalMat.emissive.setHex(0x419ba8);
          flakeMat.emissive.setHex(0x5ca0cc);
          diamondMat.emissive.setHex(0x5288ba);
          moteMat.color.setHex(0x9ff7e5);
        } else {
          backSpot.color.setHex(0x8cd2f8);
          backSpot.intensity = 7.2;
          innerCrystalLight.color.setHex(0xc2e9ff);
          innerCrystalLight.intensity = 3.2;
          rimLight.color.setHex(0x96d2ff);
          fresnelUniforms.uRimColor.value.setHex(0xbfe8ff);
          liquidUniforms.uColor.value.setHex(0x8cc9f0);
          liquidVolumeMat.color.setHex(0x5d9fc9);
          crystalMat.emissive.setHex(0x5d96c4);
          flakeMat.emissive.setHex(0x78b0de);
          diamondMat.emissive.setHex(0x4d82b0);
          moteMat.color.setHex(0xd8f0ff);
        }
      };
      applyBacklight(settingsRef.current.backlight);

      // Interactive Shake / Vortex physics state
      let vortexEnergy = 0;
      let shakeTiltX = 0;
      let shakeTiltZ = 0;
      let shakeVelX = 0;
      let shakeVelZ = 0;
      let lastShakeSoundAt = 0;

      const injectShake = (strength = 1.0, dirX = 1.0) => {
        vortexEnergy = Math.min(1.25, vortexEnergy + strength * 0.95);
        shakeVelZ -= dirX * strength * 0.72;
        shakeVelX += (rand() - 0.5) * strength * 0.35;
        const now = performance.now();
        if (!mutedRef.current && now - lastShakeSoundAt > 350) {
          lastShakeSoundAt = now;
          sound.playGlassChime();
        }
      };

      // Raycast dragging on glass bottle to swirl!
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      let draggingBottle = false;
      let prevPX = 0;
      let prevPY = 0;

      const onPointerDown = (e: PointerEvent) => {
        const rect = canvas.getBoundingClientRect();
        pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const hits = raycaster.intersectObject(bottleHitMesh, false);
        if (hits.length > 0) {
          draggingBottle = true;
          prevPX = e.clientX;
          prevPY = e.clientY;
        }
      };

      const onPointerMove = (e: PointerEvent) => {
        if (!draggingBottle) return;
        const dx = e.clientX - prevPX;
        const dy = e.clientY - prevPY;
        prevPX = e.clientX;
        prevPY = e.clientY;
        const speed = Math.hypot(dx, dy);
        if (speed > 12) {
          injectShake(Math.min(0.45, speed * 0.015), Math.sign(dx) || 1);
        }
      };

      const onPointerUp = () => {
        draggingBottle = false;
      };

      canvas.addEventListener('pointerdown', onPointerDown);
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);

      // Zero-GC reusable matrix math temporaries
      const dummyPos = new THREE.Vector3();
      const dummyQuat = new THREE.Quaternion();
      const dummyEuler = new THREE.Euler();
      const dummyScale = new THREE.Vector3();
      const dummyMat = new THREE.Matrix4();

      const updateCrystalFormation = (dt: number, elapsed: number) => {
        const { weather, temperature } = settingsRef.current;
        // 0.0 at 30°C (warm) -> 1.0 at -5°C (freezing)
        const coldFactor = THREE.MathUtils.clamp((30 - temperature) / 35, 0, 1);

        // Soft vortex decay over ~6 seconds
        vortexEnergy *= Math.exp(-dt * 0.46);
        if (vortexEnergy < 0.002) vortexEnergy = 0;

        for (let lIdx = 0; lIdx < allLayers.length; lIdx++) {
          const layer = allLayers[lIdx];
          const isNeedle = lIdx === 0;
          const isFlake = lIdx === 1;

          for (let i = 0; i < layer.count; i++) {
            const idx3 = i * 3;
            const h = layer.heightNorm[i];
            const rN = layer.radialNorm[i];
            const phase = layer.seedPhase[i];
            const branch = layer.branchIdx[i];
            const baseAng = layer.angleBase[i];

            let tx = 0;
            let ty = GLASS_BOTTOM_Y + 0.14;
            let tz = 0;
            let tScale = 1.0;
            let tRotX = layer.curRot[idx3] + layer.spinSpeed[i] * dt * 0.35;
            let tRotY = layer.curRot[idx3 + 1] + layer.spinSpeed[i] * dt * 0.28;
            let tRotZ = layer.curRot[idx3 + 2];

            if (weather === 'clear') {
              // Compact serene sparkling bed along curved lower bowl
              const maxH = 0.46 + coldFactor * 0.28;
              ty = GLASS_BOTTOM_Y + 0.11 + h * h * maxH;
              const maxR = Math.max(0.08, getInnerRadius(ty) - 0.075);
              const r = rN * maxR * (isFlake ? 0.85 : 0.96);
              tx = Math.cos(baseAng) * r;
              tz = Math.sin(baseAng) * r;
              // Occasional lazy sunlit mote drifting slightly higher
              if (isFlake && h > 0.88) {
                ty = GLASS_BOTTOM_Y + 0.8 + Math.sin(elapsed * 0.35 + phase) * 0.45 + coldFactor * 0.6;
                tScale = 0.32;
              } else {
                tScale = (isNeedle ? 0.68 : 0.72) + coldFactor * 0.35;
              }
            } else if (weather === 'cloudy') {
              // Dreamy mid-column drifting star-flake clusters in gentle convection currents
              const riseSpan = 1.65 + coldFactor * 0.75;
              const cycle = (h + elapsed * 0.025 + Math.sin(phase) * 0.1) % 1;
              ty = GLASS_BOTTOM_Y + 0.22 + cycle * riseSpan;
              const maxR = Math.max(0.08, getInnerRadius(ty) - 0.1);
              const swirlAng = baseAng + elapsed * (0.09 + (1 - rN) * 0.08) + Math.sin(cycle * Math.PI * 2 + phase) * 0.25;
              const r = (isFlake ? 0.18 + rN * 0.72 : 0.12 + rN * 0.82) * maxR;
              tx = Math.cos(swirlAng) * r;
              tz = Math.sin(swirlAng) * r;
              tScale = (isFlake ? 0.95 : 0.74) * (0.76 + coldFactor * 0.48);
            } else if (weather === 'storm') {
              // Iconic tall branching fern-like feathery plumes hugging curved inner walls!
              const plumeAng = (branch / PLUME_COUNT) * Math.PI * 2 + h * 0.72 + Math.sin(elapsed * 0.25 + branch) * 0.03;
              const plumeTop = 2.0 + coldFactor * 0.98;
              ty = GLASS_BOTTOM_Y + 0.14 + Math.pow(h, 0.82) * plumeTop;
              const maxR = Math.max(0.08, getInnerRadius(ty) - 0.08);
              // Feather fan spreading sideways from each plume spine
              const fanOffset = (rN - 0.35) * 0.34 * (1 - h * 0.45);
              const radialBias = (isNeedle ? 0.42 + rN * 0.56 : 0.22 + rN * 0.72);
              const ang = plumeAng + fanOffset + Math.sin(h * 14 + phase) * 0.12;
              const r = Math.min(maxR, maxR * radialBias);
              tx = Math.cos(ang) * r;
              tz = Math.sin(ang) * r;
              // Orient frost needles diagonally outward like feathery fern fronds!
              if (isNeedle) {
                tRotX = Math.sin(ang) * 0.75;
                tRotY = -ang;
                tRotZ = Math.cos(ang) * 0.75 + (rN - 0.5) * 0.5;
              }
              tScale = (isNeedle ? 1.18 : 0.95) * (0.72 + coldFactor * 0.52);
            } else {
              // 'frost': Dense sparkling dendritic ice-fern forest filling up to the meniscus!
              const topSpan = (MENISCUS_Y - GLASS_BOTTOM_Y - 0.22) * (0.78 + coldFactor * 0.22);
              ty = GLASS_BOTTOM_Y + 0.14 + h * topSpan;
              const maxR = Math.max(0.08, getInnerRadius(ty) - 0.065);
              const branchAng = (branch / PLUME_COUNT) * Math.PI * 2 + h * 1.15;
              const spread = isNeedle ? 0.28 + rN * 0.7 : 0.12 + rN * 0.86;
              const ang = branchAng + (rN - 0.5) * 0.95 + Math.sin(h * 18.0 + phase) * 0.18;
              const r = maxR * spread;
              tx = Math.cos(ang) * r;
              tz = Math.sin(ang) * r;
              if (isNeedle) {
                tRotX = Math.sin(ang) * 0.85;
                tRotY = -ang;
                tRotZ = Math.cos(ang) * 0.85;
              }
              tScale = (isNeedle ? 1.28 : 1.12) * (0.82 + coldFactor * 0.48);
            }

            // Soft continuous relaxation toward target formation position
            let cx = layer.curPos[idx3];
            let cy = layer.curPos[idx3 + 1];
            let cz = layer.curPos[idx3 + 2];

            const pullStrength = (1 - Math.min(0.88, vortexEnergy * 0.86)) * (weather === 'clear' ? 2.1 : 1.45);
            cx = THREE.MathUtils.lerp(cx, tx, Math.min(1, dt * pullStrength));
            cy = THREE.MathUtils.lerp(cy, ty, Math.min(1, dt * pullStrength));
            cz = THREE.MathUtils.lerp(cz, tz, Math.min(1, dt * pullStrength));

            // Rotational snowglobe vortex impulse when shaken!
            if (vortexEnergy > 0.005) {
              const rHoriz = Math.hypot(cx, cz) + 0.001;
              const tangX = -cz / rHoriz;
              const tangZ = cx / rHoriz;
              const swirl = vortexEnergy * (3.6 + (1 - h) * 1.8) * dt;
              cx += tangX * swirl;
              cz += tangZ * swirl;
              cy += vortexEnergy * (Math.sin(phase + elapsed * 3.0) * 1.35 + (1 - h) * 1.8) * dt;

              tRotX += vortexEnergy * 4.5 * dt;
              tRotY += vortexEnergy * 5.2 * dt;
            }

            // Strictly clamp crystal coordinates INSIDE curved teardrop glass walls & below meniscus!
            cy = THREE.MathUtils.clamp(cy, GLASS_BOTTOM_Y + 0.1, MENISCUS_Y - 0.08);
            const rMaxSafe = Math.max(0.05, getInnerRadius(cy) - 0.065);
            const rCur = Math.hypot(cx, cz);
            if (rCur > rMaxSafe) {
              const s = rMaxSafe / rCur;
              cx *= s;
              cz *= s;
            }

            layer.curPos[idx3] = cx;
            layer.curPos[idx3 + 1] = cy;
            layer.curPos[idx3 + 2] = cz;

            layer.curRot[idx3] = tRotX;
            layer.curRot[idx3 + 1] = tRotY;
            layer.curRot[idx3 + 2] = tRotZ;

            layer.curScale[i] = THREE.MathUtils.lerp(layer.curScale[i], tScale, Math.min(1, dt * 3.2));

            dummyPos.set(cx, cy, cz);
            dummyEuler.set(tRotX, tRotY, tRotZ);
            dummyQuat.setFromEuler(dummyEuler);
            dummyScale.setScalar(layer.curScale[i]);
            dummyMat.compose(dummyPos, dummyQuat, dummyScale);
            layer.mesh.setMatrixAt(i, dummyMat);
          }

          layer.mesh.instanceMatrix.needsUpdate = true;
        }
      };

      // Animation loop
      let rafId = 0;
      let lastTime = performance.now();
      let elapsed = 0;
      let isDisposed = false;

      const renderFrame = () => {
        // Keep studio backlight halo gently centered behind bottle relative to camera
        haloPlane.quaternion.copy(camera.quaternion);
        renderer.render(scene, camera);
      };

      const animate = (now: number) => {
        if (isDisposed || pausedRef.current) {
          rafId = 0;
          return;
        }
        const dt = Math.min(0.033, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;
        elapsed += dt;

        controls.update();

        // Damped rocking spring on glass vessel when shaken
        const springK = 28;
        const damping = 5.4;
        shakeVelX += (-springK * shakeTiltX - damping * shakeVelX) * dt;
        shakeVelZ += (-springK * shakeTiltZ - damping * shakeVelZ) * dt;
        shakeTiltX += shakeVelX * dt;
        shakeTiltZ += shakeVelZ * dt;
        bottlePivot.rotation.x = THREE.MathUtils.clamp(shakeTiltX, -0.09, 0.09);
        bottlePivot.rotation.z = THREE.MathUtils.clamp(shakeTiltZ, -0.09, 0.09);

        // Animate liquid meniscus ripples
        liquidUniforms.uTime.value = elapsed;
        liquidUniforms.uRipple.value = 0.08 + vortexEnergy * 1.45;

        // Subtle aurora shimmer hue drift
        if (settingsRef.current.backlight === 'aurora') {
          const shift = Math.sin(elapsed * 0.45) * 0.08;
          backSpot.color.setHSL(0.49 + shift, 0.72, 0.62);
          fresnelUniforms.uRimColor.value.setHSL(0.48 + shift * 1.2, 0.85, 0.74);
        }

        // Gentle breathing halo pulse
        const haloPulse = 1 + Math.sin(elapsed * 0.8) * 0.03 + vortexEnergy * 0.08;
        haloPlane.scale.setScalar(haloPulse);

        // Slow drifting ambient dust motes
        motes.rotation.y = elapsed * 0.025;

        updateCrystalFormation(dt, elapsed);
        renderFrame();
        rafId = requestAnimationFrame(animate);
      };

      const startLoop = () => {
        if (isDisposed || pausedRef.current || rafId !== 0) return;
        lastTime = performance.now();
        rafId = requestAnimationFrame(animate);
      };

      const stopLoop = () => {
        if (rafId !== 0) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      };

      // Pre-settle crystals nicely for crisp first frame
      for (let w = 0; w < 24; w++) {
        updateCrystalFormation(0.08, w * 0.08);
      }
      renderFrame();
      startLoop();

      applyBacklightFnRef.current = (mode: BacklightMode) => {
        applyBacklight(mode);
        if (pausedRef.current) renderFrame();
      };

      triggerActionFnRef.current = (key: string) => {
        if (key === 'shakeBottle') {
          injectShake(1.0, rand() > 0.5 ? 1 : -1);
        }
      };
      injectShakeFnRef.current = (strength = 0.55, dirX = 1) => {
        injectShake(strength, dirX);
      };
      renderOnceFnRef.current = () => {
        if (pausedRef.current) renderFrame();
      };

      resetFnRef.current = () => {
        camera.position.copy(defaultCamPos);
        controls.target.copy(defaultTarget);
        controls.update();
        vortexEnergy = 0;
        shakeTiltX = 0;
        shakeTiltZ = 0;
        shakeVelX = 0;
        shakeVelZ = 0;
        for (let w = 0; w < 18; w++) {
          updateCrystalFormation(0.08, elapsed + w * 0.05);
        }
        renderFrame();
      };

      captureFnRef.current = () => captureRendererFrame(renderer, scene, camera);

      setPausedFnRef.current = (next: boolean) => {
        if (next) {
          stopLoop();
          renderFrame();
        } else {
          startLoop();
        }
      };

      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const { width, height } = entry.contentRect;
          if (width > 0 && height > 0) {
            resizeDioramaRenderer(renderer, camera, width, height);
            if (pausedRef.current) renderFrame();
          }
        }
      });
      ro.observe(container);

      return () => {
        isDisposed = true;
        stopLoop();
        ro.disconnect();
        canvas.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        controls.dispose();
        bgTex.dispose();
        studioEnv.dispose();
        Object.values(haloTextures).forEach((tex) => tex.dispose());
        sound.dispose();
        soundRef.current = null;
        applyBacklightFnRef.current = null;
        triggerActionFnRef.current = null;
        injectShakeFnRef.current = null;
        renderOnceFnRef.current = null;
        resetFnRef.current = null;
        captureFnRef.current = null;
        setPausedFnRef.current = null;
        disposeThreeScene(scene, renderer);
      };
    }, []);

    return (
      <div ref={containerRef} className="relative h-full w-full overflow-hidden">
        <canvas ref={canvasRef} className="block h-full w-full cursor-grab active:cursor-grabbing" />
        {liveStatus && (
          <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border border-white/15 bg-black/55 px-3.5 py-1.5 text-xs tracking-wide text-slate-100/90 shadow-lg backdrop-blur-md">
            {liveStatus}
          </div>
        )}
      </div>
    );
  }
);

StormGlassScene.displayName = 'StormGlassScene';

export default StormGlassScene;
