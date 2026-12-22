import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { SceneHandle, SceneProps } from '../../types/scene';
import {
  captureRendererFrame,
  createDioramaRenderer,
  createGradientBackdropTexture,
  createGrainTexture,
  createSoftStudioEnv,
  createWoodTexture,
  disposeThreeScene,
  resizeDioramaRenderer,
} from '../../utils/threeHelpers';
import { DioramaSound } from '../../utils/sound';

type MaterialTheme = 'brass-pearl' | 'chrome-neon' | 'obsidian-gold';

interface ThemePreset {
  bgTop: string;
  bgMid: string;
  bgBottom: string;
  fogColor: number;
  deskColor: number;
  baseWoodTint: number;
  frameColor: number;
  frameMetalness: number;
  frameRoughness: number;
  accentColor: number;
  accentMetalness: number;
  accentRoughness: number;
  wireColor: number;
  wireOpacity: number;
  plateBg: string;
  plateInk: string;
  plateSub: string;
  plateAccent: string;
  keyColor: number;
  keyIntensity: number;
  rimColor: number;
  rimIntensity: number;
  exposure: number;
  trailOpacity: number;
}

const THEME_PRESETS: Record<MaterialTheme, ThemePreset> = {
  'brass-pearl': {
    bgTop: '#1f1a15',
    bgMid: '#181410',
    bgBottom: '#0f0c09',
    fogColor: 0x16120f,
    deskColor: 0x1e1a16,
    baseWoodTint: 0x9b7252,
    frameColor: 0xd9b16b,
    frameMetalness: 0.9,
    frameRoughness: 0.28,
    accentColor: 0xc2934b,
    accentMetalness: 0.92,
    accentRoughness: 0.24,
    wireColor: 0xd8c8a8,
    wireOpacity: 0.56,
    plateBg: '#2b2017',
    plateInk: '#e3c07d',
    plateSub: '#a68854',
    plateAccent: '#d9b16b',
    keyColor: 0xfff0d6,
    keyIntensity: 2.35,
    rimColor: 0x94b8de,
    rimIntensity: 1.05,
    exposure: 1.12,
    trailOpacity: 0.52,
  },
  'chrome-neon': {
    bgTop: '#0e141f',
    bgMid: '#0c111a',
    bgBottom: '#070a10',
    fogColor: 0x0b1019,
    deskColor: 0x141821,
    baseWoodTint: 0x5c6473,
    frameColor: 0xd8e0ea,
    frameMetalness: 0.96,
    frameRoughness: 0.18,
    accentColor: 0x8ea0b8,
    accentMetalness: 0.92,
    accentRoughness: 0.22,
    wireColor: 0xaad4ff,
    wireOpacity: 0.6,
    plateBg: '#111722',
    plateInk: '#7ce8ff',
    plateSub: '#5e7699',
    plateAccent: '#b08aff',
    keyColor: 0xe6f2ff,
    keyIntensity: 2.4,
    rimColor: 0x8d6bff,
    rimIntensity: 1.45,
    exposure: 1.14,
    trailOpacity: 0.78,
  },
  'obsidian-gold': {
    bgTop: '#171514',
    bgMid: '#110f0f',
    bgBottom: '#090808',
    fogColor: 0x100f0f,
    deskColor: 0x151414,
    baseWoodTint: 0x4b433e,
    frameColor: 0x26262a,
    frameMetalness: 0.62,
    frameRoughness: 0.42,
    accentColor: 0xf4c453,
    accentMetalness: 0.98,
    accentRoughness: 0.14,
    wireColor: 0xe8be62,
    wireOpacity: 0.58,
    plateBg: '#141313',
    plateInk: '#f4c453',
    plateSub: '#8e7438',
    plateAccent: '#ffdc7d',
    keyColor: 0xffe9c2,
    keyIntensity: 2.55,
    rimColor: 0xf0b858,
    rimIntensity: 1.25,
    exposure: 1.15,
    trailOpacity: 0.64,
  },
};

const BOB_COUNT = 15;
const TRAIL_POINTS = 48;
const MAX_ANGLE = 0.44; // ~25.2 deg release amplitude
const BEAM_Y = 4.66;
const BASE_TOP_Y = 0.21;
const ARCH_X = 4.28;
const BOB_SPAN = 7.42;
const BOB_RADIUS = 0.205;
const V_ANCHOR_HALF_X = 0.145;

// Exact classic pendulum wave periods: T_i = 60 / (51 + i), full cycle = 60.0s
const PERIODS: number[] = Array.from({ length: BOB_COUNT }, (_, i) => 60 / (51 + i));
const OMEGAS: number[] = PERIODS.map((T) => (Math.PI * 2) / T);
// Visually accurate length ratio L ∝ T^2 (longest at i=0, shortest at i=14)
const REF_PERIOD = PERIODS[0];
const MAX_LEN = 3.72;
const LENGTHS: number[] = PERIODS.map((T) => MAX_LEN * Math.pow(T / REF_PERIOD, 2));
const BOB_X: number[] = Array.from(
  { length: BOB_COUNT },
  (_, i) => -BOB_SPAN * 0.5 + (i / (BOB_COUNT - 1)) * BOB_SPAN
);

function normalizeTheme(raw: unknown): MaterialTheme {
  if (raw === 'chrome-neon' || raw === 'obsidian-gold') return raw;
  return 'brass-pearl';
}

function clampSpeed(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? raw : 1.0;
  return Math.max(0, Math.min(2.5, n));
}

function createInlaidPlateTexture(preset: ThemePreset): THREE.CanvasTexture {
  const w = 1024;
  const h = 384;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = preset.plateBg;
  ctx.fillRect(0, 0, w, h);

  // Subtle brushed horizontal lines
  ctx.strokeStyle = 'rgba(255,255,255,0.03)';
  ctx.lineWidth = 1;
  for (let y = 0; y < h; y += 3) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Outer engraved double border
  ctx.strokeStyle = preset.plateInk;
  ctx.globalAlpha = 0.72;
  ctx.lineWidth = 4;
  ctx.strokeRect(18, 18, w - 36, h - 36);
  ctx.lineWidth = 1.5;
  ctx.strokeRect(28, 28, w - 56, h - 56);
  ctx.globalAlpha = 1;

  // Center equilibrium reference rule (θ = 0)
  ctx.strokeStyle = preset.plateAccent;
  ctx.globalAlpha = 0.48;
  ctx.setLineDash([12, 8]);
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(64, h * 0.5);
  ctx.lineTo(w - 64, h * 0.5);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;

  // Amplitude sweep guideline arcs (front & back bounds)
  ctx.strokeStyle = preset.plateSub;
  ctx.globalAlpha = 0.35;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(74, h * 0.19);
  ctx.lineTo(w - 74, h * 0.19);
  ctx.moveTo(74, h * 0.81);
  ctx.lineTo(w - 74, h * 0.81);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // 15 alignment ruler ticks & indices matching exact bob X positions
  const plateWorldW = 8.2;
  for (let i = 0; i < BOB_COUNT; i++) {
    const u = 0.5 + BOB_X[i] / plateWorldW;
    const x = u * w;

    // Vertical guide tick
    ctx.strokeStyle = preset.plateSub;
    ctx.globalAlpha = 0.5;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, h * 0.2);
    ctx.lineTo(x, h * 0.8);
    ctx.stroke();

    // Small engraved dot on center line
    ctx.globalAlpha = 0.88;
    ctx.fillStyle = preset.plateInk;
    ctx.beginPath();
    ctx.arc(x, h * 0.5, 4.2, 0, Math.PI * 2);
    ctx.fill();

    // Index number along front edge
    ctx.font = '600 18px "Segoe UI", "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = preset.plateInk;
    ctx.globalAlpha = 0.78;
    ctx.fillText(String(i + 1), x, h - 48);

    // Subtle oscillation count along back edge
    ctx.font = '500 14px "Segoe UI", sans-serif';
    ctx.fillStyle = preset.plateSub;
    ctx.globalAlpha = 0.72;
    ctx.fillText(`${51 + i}`, x, 50);
  }
  ctx.globalAlpha = 1;

  // Minimal museum nameplate badge near bottom-left/right? Keep center super clean!
  ctx.font = '600 15px "Georgia", serif';
  ctx.fillStyle = preset.plateInk;
  ctx.globalAlpha = 0.65;
  ctx.textAlign = 'left';
  ctx.fillText('PENDULUM WAVE', 48, h - 48);
  ctx.textAlign = 'right';
  ctx.fillText('T = 60s', w - 48, h - 48);
  ctx.globalAlpha = 1;

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function createRoundedBoxGeometry(
  w: number,
  h: number,
  d: number,
  radius: number
): THREE.ExtrudeGeometry {
  const hw = w * 0.5 - radius;
  const hd = d * 0.5 - radius;
  const s = new THREE.Shape();
  s.moveTo(-hw, -hd - radius);
  s.lineTo(hw, -hd - radius);
  s.quadraticCurveTo(hw + radius, -hd - radius, hw + radius, -hd);
  s.lineTo(hw + radius, hd);
  s.quadraticCurveTo(hw + radius, hd + radius, hw, hd + radius);
  s.lineTo(-hw, hd + radius);
  s.quadraticCurveTo(-hw - radius, hd + radius, -hw - radius, hd);
  s.lineTo(-hw - radius, -hd);
  s.quadraticCurveTo(-hw - radius, -hd - radius, -hw, -hd - radius);

  const geo = new THREE.ExtrudeGeometry(s, {
    depth: h - 0.08,
    bevelEnabled: true,
    bevelThickness: 0.04,
    bevelSize: 0.045,
    bevelSegments: 3,
    curveSegments: 8,
  });
  geo.rotateX(-Math.PI / 2);
  geo.center();
  return geo;
}

function getNeonBobColor(i: number): THREE.Color {
  // Iridescent cyan -> sapphire -> violet -> magenta -> warm gold sweep
  const t = i / (BOB_COUNT - 1);
  const c = new THREE.Color();
  if (t < 0.35) {
    c.lerpColors(new THREE.Color('#3cf2ff'), new THREE.Color('#4a8eff'), t / 0.35);
  } else if (t < 0.7) {
    c.lerpColors(new THREE.Color('#4a8eff'), new THREE.Color('#c268ff'), (t - 0.35) / 0.35);
  } else {
    c.lerpColors(new THREE.Color('#c268ff'), new THREE.Color('#ffd361'), (t - 0.7) / 0.3);
  }
  return c;
}

function getBrassPearlBobColor(i: number): THREE.Color {
  const t = i / (BOB_COUNT - 1);
  return new THREE.Color().lerpColors(
    new THREE.Color('#fff4e1'),
    new THREE.Color('#f0c888'),
    t * 0.45
  );
}

interface PendulumTrail {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshBasicMaterial;
  posAttr: THREE.BufferAttribute;
  colAttr: THREE.BufferAttribute;
  historyX: Float32Array;
  historyY: Float32Array;
  historyZ: Float32Array;
  baseColor: THREE.Color;
}

const PendulumWaveScene = forwardRef<SceneHandle, SceneProps>(
  function PendulumWaveScene(
    { values, paused, muted, onCanvasThemeChange },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    const themeRef = useRef<MaterialTheme>(normalizeTheme(values.material));
    const speedRef = useRef<number>(clampSpeed(values.speed));
    const showTrailsRef = useRef<boolean>(values.showTrails !== false);
    const chimesRef = useRef<boolean>(values.chimes === true);
    const pausedRef = useRef<boolean>(paused);
    const mutedRef = useRef<boolean>(muted);

    const apiRef = useRef<{
      applyTheme: (t: MaterialTheme) => void;
      applyShowTrails: (v: boolean) => void;
      restartWave: () => void;
      reset: () => void;
      setPaused: (p: boolean) => void;
      setMuted: (m: boolean) => void;
      captureFrame: () => string | null;
    } | null>(null);

    useEffect(() => {
      onCanvasThemeChange?.('dark');
    }, [onCanvasThemeChange]);

    useEffect(() => {
      const t = normalizeTheme(values.material);
      themeRef.current = t;
      apiRef.current?.applyTheme(t);
    }, [values.material]);

    useEffect(() => {
      speedRef.current = clampSpeed(values.speed);
    }, [values.speed]);

    useEffect(() => {
      const st = values.showTrails !== false;
      showTrailsRef.current = st;
      apiRef.current?.applyShowTrails(st);
    }, [values.showTrails]);

    useEffect(() => {
      chimesRef.current = values.chimes === true;
    }, [values.chimes]);

    useEffect(() => {
      pausedRef.current = paused;
      apiRef.current?.setPaused(paused);
    }, [paused]);

    useEffect(() => {
      mutedRef.current = muted;
      apiRef.current?.setMuted(muted);
    }, [muted]);

    useImperativeHandle(
      ref,
      () => ({
        reset: () => apiRef.current?.reset(),
        setPaused: (p: boolean) => {
          pausedRef.current = p;
          apiRef.current?.setPaused(p);
        },
        setMuted: (m: boolean) => {
          mutedRef.current = m;
          apiRef.current?.setMuted(m);
        },
        captureFrame: () => apiRef.current?.captureFrame() ?? null,
        triggerAction: (key: string) => {
          if (key === 'restartWave') {
            apiRef.current?.restartWave();
          }
        },
      }),
      []
    );

    useEffect(() => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;

      const initTheme = THEME_PRESETS[themeRef.current];
      const renderer = createDioramaRenderer(canvas, {
        shadows: true,
        exposure: initTheme.exposure,
      });

      const scene = new THREE.Scene();
      scene.background = createGradientBackdropTexture(
        initTheme.bgTop,
        initTheme.bgBottom,
        initTheme.bgMid
      );
      scene.fog = new THREE.FogExp2(initTheme.fogColor, 0.022);

      const envTex = createSoftStudioEnv(renderer, 'warm');
      scene.environment = envTex;

      // Generous museum framing so the entire arch & walnut base clear any sidebar at 1280x720
      const camera = new THREE.PerspectiveCamera(35, 16 / 9, 0.2, 80);
      const defaultCamPos = new THREE.Vector3(6.2, 4.15, 13.0);
      const defaultTarget = new THREE.Vector3(0, 2.05, 0);
      camera.position.copy(defaultCamPos);

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.target.copy(defaultTarget);
      controls.enableDamping = true;
      controls.dampingFactor = 0.06;
      controls.minDistance = 6.2;
      controls.maxDistance = 24.0;
      controls.maxPolarAngle = Math.PI * 0.49;
      controls.minPolarAngle = 0.14;
      controls.update();

      const sound = new DioramaSound();
      sound.setMuted(mutedRef.current);

      // Studio lighting
      const hemi = new THREE.HemisphereLight(0xfff4e6, 0x26211c, 0.85);
      scene.add(hemi);

      const keyLight = new THREE.DirectionalLight(initTheme.keyColor, initTheme.keyIntensity);
      keyLight.position.set(7.5, 11.2, 8.8);
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 2;
      keyLight.shadow.camera.far = 30;
      keyLight.shadow.camera.left = -7.5;
      keyLight.shadow.camera.right = 7.5;
      keyLight.shadow.camera.top = 7.5;
      keyLight.shadow.camera.bottom = -4.5;
      keyLight.shadow.bias = -0.0004;
      scene.add(keyLight);

      const rimLight = new THREE.DirectionalLight(initTheme.rimColor, initTheme.rimIntensity);
      rimLight.position.set(-7.0, 5.5, -7.8);
      scene.add(rimLight);

      const fillLight = new THREE.PointLight(0xffe2be, 0.9, 18, 1.6);
      fillLight.position.set(0, 2.2, 6.2);
      scene.add(fillLight);

      // Studio desk plane beneath plinth
      const deskGrain = createGrainTexture(256, '#2a2623', 10);
      deskGrain.repeat.set(8, 8);
      const deskMat = new THREE.MeshStandardMaterial({
        map: deskGrain,
        color: initTheme.deskColor,
        roughness: 0.78,
        metalness: 0.08,
      });
      const deskMesh = new THREE.Mesh(
        new THREE.CircleGeometry(24, 64).rotateX(-Math.PI / 2),
        deskMat
      );
      deskMesh.position.y = -0.26;
      deskMesh.receiveShadow = true;
      scene.add(deskMesh);

      // Shared dynamic materials updated smoothly per theme
      const woodTex = createWoodTexture(512, '#6d472d', '#3e2515');
      woodTex.repeat.set(2.2, 1.0);
      const baseWoodMat = new THREE.MeshPhysicalMaterial({
        map: woodTex,
        color: initTheme.baseWoodTint,
        roughness: 0.36,
        metalness: 0.05,
        clearcoat: 0.42,
        clearcoatRoughness: 0.28,
      });

      const frameMat = new THREE.MeshStandardMaterial({
        color: initTheme.frameColor,
        metalness: initTheme.frameMetalness,
        roughness: initTheme.frameRoughness,
      });

      const accentMat = new THREE.MeshStandardMaterial({
        color: initTheme.accentColor,
        metalness: initTheme.accentMetalness,
        roughness: initTheme.accentRoughness,
      });

      // Dark felt footing pad beneath walnut plinth
      const feltMat = new THREE.MeshStandardMaterial({
        color: 0x161412,
        roughness: 0.96,
      });
      const feltPad = new THREE.Mesh(
        createRoundedBoxGeometry(9.32, 0.08, 3.16, 0.22),
        feltMat
      );
      feltPad.position.y = -0.22;
      scene.add(feltPad);

      // Beveled walnut wood base plinth
      const baseGeo = createRoundedBoxGeometry(9.6, 0.42, 3.42, 0.26);
      const baseMesh = new THREE.Mesh(baseGeo, baseWoodMat);
      baseMesh.position.y = 0.0;
      baseMesh.castShadow = true;
      baseMesh.receiveShadow = true;
      scene.add(baseMesh);

      // Thin metallic inlay border trim wrapping the deck perimeter
      const trimShape = new THREE.Shape();
      const tw = 8.42 * 0.5;
      const td = 2.66 * 0.5;
      trimShape.moveTo(-tw, -td);
      trimShape.lineTo(tw, -td);
      trimShape.lineTo(tw, td);
      trimShape.lineTo(-tw, td);
      trimShape.closePath();
      const trimHole = new THREE.Path();
      const hw = 8.2 * 0.5;
      const hd = 2.46 * 0.5;
      trimHole.moveTo(-hw, -hd);
      trimHole.lineTo(hw, -hd);
      trimHole.lineTo(hw, hd);
      trimHole.lineTo(-hw, hd);
      trimHole.closePath();
      trimShape.holes.push(trimHole);
      const trimGeo = new THREE.ExtrudeGeometry(trimShape, {
        depth: 0.025,
        bevelEnabled: false,
      });
      trimGeo.rotateX(-Math.PI / 2);
      const trimMesh = new THREE.Mesh(trimGeo, accentMat);
      trimMesh.position.y = BASE_TOP_Y - 0.005;
      trimMesh.receiveShadow = true;
      scene.add(trimMesh);

      // Engraved ruler scale plate inlaid inside the trim border
      let plateTex = createInlaidPlateTexture(initTheme);
      const plateMat = new THREE.MeshStandardMaterial({
        map: plateTex,
        roughness: 0.34,
        metalness: 0.38,
      });
      const plateMesh = new THREE.Mesh(new THREE.PlaneGeometry(8.2, 2.46), plateMat);
      plateMesh.rotation.x = -Math.PI / 2;
      plateMesh.position.y = BASE_TOP_Y + 0.012;
      plateMesh.receiveShadow = true;
      scene.add(plateMesh);

      // Twin graceful curved arched gantry rails supporting the overhead crossbeam
      const buildArchEndFrame = (sideSign: number) => {
        const grp = new THREE.Group();
        grp.position.x = sideSign * ARCH_X;

        // Sweeping symmetric arch rising from front/back base feet up to overhead crossbeam
        const archPts = [
          new THREE.Vector3(0, BASE_TOP_Y + 0.02, -1.16),
          new THREE.Vector3(0, 1.55, -1.04),
          new THREE.Vector3(0, 3.25, -0.78),
          new THREE.Vector3(0, 4.38, -0.36),
          new THREE.Vector3(0, BEAM_Y, 0),
          new THREE.Vector3(0, 4.38, 0.36),
          new THREE.Vector3(0, 3.25, 0.78),
          new THREE.Vector3(0, 1.55, 1.04),
          new THREE.Vector3(0, BASE_TOP_Y + 0.02, 1.16),
        ];
        const curve = new THREE.CatmullRomCurve3(archPts);
        const archMesh = new THREE.Mesh(
          new THREE.TubeGeometry(curve, 64, 0.095, 16, false),
          frameMat
        );
        archMesh.castShadow = true;
        archMesh.receiveShadow = true;
        grp.add(archMesh);

        // Inner delicate tension brace crossbar halfway up
        const brace = new THREE.Mesh(
          new THREE.CylinderGeometry(0.036, 0.036, 2.02, 12),
          accentMat
        );
        brace.rotation.x = Math.PI / 2;
        brace.position.set(0, 1.58, 0);
        brace.castShadow = true;
        grp.add(brace);

        // Center finial strut connecting mid-brace to apex
        const vert = new THREE.Mesh(
          new THREE.CylinderGeometry(0.028, 0.028, 0.14, 10),
          accentMat
        );
        vert.position.set(0, 1.58, 0);
        grp.add(vert);

        // Flanged circular mounting feet + 4 tiny hex bolts each
        for (const fz of [-1.16, 1.16]) {
          const flange = new THREE.Mesh(
            new THREE.CylinderGeometry(0.24, 0.28, 0.08, 24),
            accentMat
          );
          flange.position.set(0, BASE_TOP_Y + 0.04, fz);
          flange.castShadow = true;
          flange.receiveShadow = true;
          grp.add(flange);

          const collar = new THREE.Mesh(
            new THREE.CylinderGeometry(0.13, 0.17, 0.16, 20),
            frameMat
          );
          collar.position.set(0, BASE_TOP_Y + 0.14, fz);
          grp.add(collar);

          for (let b = 0; b < 4; b++) {
            const ba = (b / 4) * Math.PI * 2 + Math.PI * 0.25;
            const bolt = new THREE.Mesh(
              new THREE.CylinderGeometry(0.026, 0.026, 0.04, 6),
              frameMat
            );
            bolt.position.set(
              Math.cos(ba) * 0.19,
              BASE_TOP_Y + 0.095,
              fz + Math.sin(ba) * 0.19
            );
            grp.add(bolt);
          }
        }

        // Apex junction hub & decorative outer finial knob
        const hub = new THREE.Mesh(
          new THREE.CylinderGeometry(0.155, 0.155, 0.28, 24),
          accentMat
        );
        hub.rotation.z = Math.PI / 2;
        hub.position.set(0, BEAM_Y, 0);
        hub.castShadow = true;
        grp.add(hub);

        const capRing = new THREE.Mesh(
          new THREE.TorusGeometry(0.135, 0.028, 10, 24),
          frameMat
        );
        capRing.rotation.y = Math.PI / 2;
        capRing.position.set(sideSign * 0.14, BEAM_Y, 0);
        grp.add(capRing);

        const finial = new THREE.Mesh(
          new THREE.SphereGeometry(0.115, 18, 14),
          accentMat
        );
        finial.scale.set(1.25, 0.92, 0.92);
        finial.position.set(sideSign * 0.26, BEAM_Y, 0);
        grp.add(finial);

        return grp;
      };

      scene.add(buildArchEndFrame(-1));
      scene.add(buildArchEndFrame(1));

      // Sleek horizontal overhead crossbeam
      const crossbeam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.098, 0.098, ARCH_X * 2, 24),
        frameMat
      );
      crossbeam.rotation.z = Math.PI / 2;
      crossbeam.position.y = BEAM_Y;
      crossbeam.castShadow = true;
      crossbeam.receiveShadow = true;
      scene.add(crossbeam);

      // Secondary subtle back rail for sculpted depth
      const backRail = new THREE.Mesh(
        new THREE.CylinderGeometry(0.038, 0.038, ARCH_X * 2, 16),
        accentMat
      );
      backRail.rotation.z = Math.PI / 2;
      backRail.position.set(0, 1.58, -1.03);
      backRail.castShadow = true;
      scene.add(backRail);

      // 15 Pivot collars & hanging pendulum bobs
      const bobGeo = new THREE.SphereGeometry(BOB_RADIUS, 32, 24);
      const eyeletGeo = new THREE.CylinderGeometry(0.052, 0.068, 0.09, 14);
      const collarGeo = new THREE.CylinderGeometry(0.118, 0.118, 0.12, 18);
      collarGeo.rotateZ(Math.PI / 2);
      const pinGeo = new THREE.SphereGeometry(0.025, 8, 8);

      const bobMeshes: THREE.Mesh[] = [];
      const bobMaterials: THREE.MeshPhysicalMaterial[] = [];
      const trails: PendulumTrail[] = [];

      // Pre-allocated single LineSegments for all 30 V-suspension taut steel wires (zero GC!)
      const wirePositions = new Float32Array(BOB_COUNT * 2 * 2 * 3); // 15 bobs * 2 wires * 2 verts * 3 coords
      const wireGeo = new THREE.BufferGeometry();
      const wirePosAttr = new THREE.BufferAttribute(wirePositions, 3);
      wireGeo.setAttribute('position', wirePosAttr);
      const wireMat = new THREE.LineBasicMaterial({
        color: initTheme.wireColor,
        transparent: true,
        opacity: initTheme.wireOpacity,
      });
      const wireLines = new THREE.LineSegments(wireGeo, wireMat);
      wireLines.frustumCulled = false;
      scene.add(wireLines);

      // Pre-build triangle strip indices for tapered luminous ribbon trails
      const trailIndices: number[] = [];
      for (let s = 0; s < TRAIL_POINTS - 1; s++) {
        const a = s * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        trailIndices.push(a, c, b, b, c, d);
      }

      for (let i = 0; i < BOB_COUNT; i++) {
        const bx = BOB_X[i];

        // Overhead pivot collar & twin V-wire anchor pins
        const collar = new THREE.Mesh(collarGeo, accentMat);
        collar.position.set(bx, BEAM_Y, 0);
        scene.add(collar);

        const pinL = new THREE.Mesh(pinGeo, accentMat);
        pinL.position.set(bx - V_ANCHOR_HALF_X, BEAM_Y - 0.088, 0);
        const pinR = new THREE.Mesh(pinGeo, accentMat);
        pinR.position.set(bx + V_ANCHOR_HALF_X, BEAM_Y - 0.088, 0);
        scene.add(pinL, pinR);

        // Gleaming spherical bob
        const bMat = new THREE.MeshPhysicalMaterial({
          color: getBrassPearlBobColor(i),
          metalness: 0.25,
          roughness: 0.14,
          clearcoat: 1.0,
          clearcoatRoughness: 0.08,
          iridescence: 0.25,
          iridescenceIOR: 1.35,
          emissive: 0x000000,
          emissiveIntensity: 0.0,
        });
        const bob = new THREE.Mesh(bobGeo, bMat);
        bob.castShadow = true;
        bob.receiveShadow = true;
        scene.add(bob);

        const eye = new THREE.Mesh(eyeletGeo, accentMat);
        eye.position.y = BOB_RADIUS + 0.025;
        bob.add(eye);

        bobMeshes.push(bob);
        bobMaterials.push(bMat);

        // Zero-GC luminous fading ribbon trail
        const tGeo = new THREE.BufferGeometry();
        const tPos = new Float32Array(TRAIL_POINTS * 2 * 3);
        const tCol = new Float32Array(TRAIL_POINTS * 2 * 3);
        const posAttr = new THREE.BufferAttribute(tPos, 3);
        const colAttr = new THREE.BufferAttribute(tCol, 3);
        tGeo.setAttribute('position', posAttr);
        tGeo.setAttribute('color', colAttr);
        tGeo.setIndex(trailIndices);

        const tMat = new THREE.MeshBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity: initTheme.trailOpacity,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const tMesh = new THREE.Mesh(tGeo, tMat);
        tMesh.visible = showTrailsRef.current;
        tMesh.frustumCulled = false;
        tMesh.renderOrder = 3;
        scene.add(tMesh);

        trails.push({
          mesh: tMesh,
          geometry: tGeo,
          material: tMat,
          posAttr,
          colAttr,
          historyX: new Float32Array(TRAIL_POINTS),
          historyY: new Float32Array(TRAIL_POINTS),
          historyZ: new Float32Array(TRAIL_POINTS),
          baseColor: new THREE.Color('#ffdca0'),
        });
      }

      // Dynamic simulation state
      let simTime = 0;
      const prevAngles = new Float32Array(BOB_COUNT);
      const bobCooldowns = new Float32Array(BOB_COUNT);
      let globalChimeCooldown = 0;
      let trailsDirtyReset = true;

      const updateBobAppearance = (theme: MaterialTheme) => {
        const preset = THEME_PRESETS[theme];
        for (let i = 0; i < BOB_COUNT; i++) {
          const mat = bobMaterials[i];
          const trail = trails[i];
          if (theme === 'brass-pearl') {
            mat.color.copy(getBrassPearlBobColor(i));
            mat.metalness = 0.22;
            mat.roughness = 0.14;
            mat.clearcoat = 1.0;
            mat.iridescence = 0.25;
            mat.emissive.setHex(0x3a2810);
            mat.emissiveIntensity = 0.08;
            trail.baseColor.lerpColors(
              new THREE.Color('#ffe5b4'),
              new THREE.Color('#f4bc68'),
              i / (BOB_COUNT - 1)
            );
          } else if (theme === 'chrome-neon') {
            const nc = getNeonBobColor(i);
            mat.color.copy(nc);
            mat.metalness = 0.72;
            mat.roughness = 0.12;
            mat.clearcoat = 1.0;
            mat.iridescence = 0.85;
            mat.emissive.copy(nc);
            mat.emissiveIntensity = 0.34;
            trail.baseColor.copy(nc);
          } else {
            mat.color.setHex(0xf8cb5b);
            mat.metalness = 0.98;
            mat.roughness = 0.09;
            mat.clearcoat = 0.65;
            mat.iridescence = 0.0;
            mat.emissive.setHex(0x4a3108);
            mat.emissiveIntensity = 0.12;
            trail.baseColor.lerpColors(
              new THREE.Color('#ffdc7d'),
              new THREE.Color('#e8992e'),
              i / (BOB_COUNT - 1)
            );
          }
          trail.material.opacity = preset.trailOpacity;
        }
      };

      const applyTheme = (theme: MaterialTheme) => {
        const p = THEME_PRESETS[theme];
        if (scene.background instanceof THREE.Texture) {
          scene.background.dispose();
        }
        scene.background = createGradientBackdropTexture(p.bgTop, p.bgBottom, p.bgMid);
        if (scene.fog instanceof THREE.FogExp2) {
          scene.fog.color.setHex(p.fogColor);
        }
        deskMat.color.setHex(p.deskColor);
        baseWoodMat.color.setHex(p.baseWoodTint);
        frameMat.color.setHex(p.frameColor);
        frameMat.metalness = p.frameMetalness;
        frameMat.roughness = p.frameRoughness;
        accentMat.color.setHex(p.accentColor);
        accentMat.metalness = p.accentMetalness;
        accentMat.roughness = p.accentRoughness;
        wireMat.color.setHex(p.wireColor);
        wireMat.opacity = p.wireOpacity;
        keyLight.color.setHex(p.keyColor);
        keyLight.intensity = p.keyIntensity;
        rimLight.color.setHex(p.rimColor);
        rimLight.intensity = p.rimIntensity;
        renderer.toneMappingExposure = p.exposure;

        // Refresh inlaid scale plate texture
        const nextPlate = createInlaidPlateTexture(p);
        plateMat.map = nextPlate;
        plateMat.needsUpdate = true;
        plateTex.dispose();
        plateTex = nextPlate;

        updateBobAppearance(theme);
      };

      const applyShowTrails = (vis: boolean) => {
        for (let i = 0; i < BOB_COUNT; i++) {
          trails[i].mesh.visible = vis;
        }
      };

      // Helper to write current pendulum pose & optionally push trail sample
      const syncKinematics = (recordTrail: boolean) => {
        for (let i = 0; i < BOB_COUNT; i++) {
          const theta = MAX_ANGLE * Math.cos(OMEGAS[i] * simTime);
          const L = LENGTHS[i];
          const bx = BOB_X[i];
          const by = BEAM_Y - Math.cos(theta) * L;
          const bz = Math.sin(theta) * L;

          bobMeshes[i].position.set(bx, by, bz);
          bobMeshes[i].rotation.x = -theta;

          // Update V-suspension twin wires (anchor offset left/right in X to prevent twist)
          const topX1 = bx - V_ANCHOR_HALF_X;
          const topX2 = bx + V_ANCHOR_HALF_X;
          const topY = BEAM_Y - 0.088;
          const eyeY = by + Math.cos(theta) * (BOB_RADIUS + 0.055);
          const eyeZ = bz - Math.sin(theta) * (BOB_RADIUS + 0.055);

          const baseIdx = i * 12;
          wirePositions[baseIdx + 0] = topX1;
          wirePositions[baseIdx + 1] = topY;
          wirePositions[baseIdx + 2] = 0;
          wirePositions[baseIdx + 3] = bx;
          wirePositions[baseIdx + 4] = eyeY;
          wirePositions[baseIdx + 5] = eyeZ;

          wirePositions[baseIdx + 6] = topX2;
          wirePositions[baseIdx + 7] = topY;
          wirePositions[baseIdx + 8] = 0;
          wirePositions[baseIdx + 9] = bx;
          wirePositions[baseIdx + 10] = eyeY;
          wirePositions[baseIdx + 11] = eyeZ;

          // Update ribbon trail ring/shift buffer (zero GC!)
          const tr = trails[i];
          if (trailsDirtyReset) {
            for (let k = 0; k < TRAIL_POINTS; k++) {
              tr.historyX[k] = bx;
              tr.historyY[k] = by;
              tr.historyZ[k] = bz;
            }
          } else if (recordTrail) {
            for (let k = TRAIL_POINTS - 1; k > 0; k--) {
              tr.historyX[k] = tr.historyX[k - 1];
              tr.historyY[k] = tr.historyY[k - 1];
              tr.historyZ[k] = tr.historyZ[k - 1];
            }
            tr.historyX[0] = bx;
            tr.historyY[0] = by;
            tr.historyZ[0] = bz;
          }

          // Rebuild ribbon strip vertices & faded vertex colors
          const pArr = tr.posAttr.array as Float32Array;
          const cArr = tr.colAttr.array as Float32Array;
          const cr = tr.baseColor.r;
          const cg = tr.baseColor.g;
          const cb = tr.baseColor.b;
          for (let k = 0; k < TRAIL_POINTS; k++) {
            const frac = 1 - k / (TRAIL_POINTS - 1);
            const halfW = 0.012 + Math.pow(frac, 1.35) * 0.068;
            const px = tr.historyX[k];
            const py = tr.historyY[k];
            const pz = tr.historyZ[k];
            const vIdx = k * 6;
            pArr[vIdx + 0] = px - halfW;
            pArr[vIdx + 1] = py;
            pArr[vIdx + 2] = pz;
            pArr[vIdx + 3] = px + halfW;
            pArr[vIdx + 4] = py;
            pArr[vIdx + 5] = pz;

            const fade = Math.pow(frac, 1.9);
            cArr[vIdx + 0] = cr * fade;
            cArr[vIdx + 1] = cg * fade;
            cArr[vIdx + 2] = cb * fade;
            cArr[vIdx + 3] = cr * fade;
            cArr[vIdx + 4] = cg * fade;
            cArr[vIdx + 5] = cb * fade;
          }
          tr.posAttr.needsUpdate = true;
          tr.colAttr.needsUpdate = true;
        }
        wirePosAttr.needsUpdate = true;
        trailsDirtyReset = false;
      };

      const restartWave = () => {
        simTime = 0;
        for (let i = 0; i < BOB_COUNT; i++) {
          prevAngles[i] = MAX_ANGLE;
          bobCooldowns[i] = 0.25;
        }
        trailsDirtyReset = true;
        syncKinematics(false);
        if (!mutedRef.current) {
          sound.playGlassChime();
        }
        renderOnce();
      };

      // Initialize appearance & first frame (start slightly into the choreography ~6.8s so frame 0 immediately looks hypnotic!)
      updateBobAppearance(themeRef.current);
      simTime = 0;
      for (let i = 0; i < BOB_COUNT; i++) {
        prevAngles[i] = MAX_ANGLE * Math.cos(OMEGAS[i] * simTime);
      }

      // Pre-warm trail history cleanly across ~0.55s at an evocative wave moment
      const warmupStart = 12.6;
      trailsDirtyReset = true;
      simTime = warmupStart - 0.55;
      syncKinematics(false);
      const warmupSteps = TRAIL_POINTS;
      for (let s = 1; s <= warmupSteps; s++) {
        simTime = warmupStart - 0.55 + (s / warmupSteps) * 0.55;
        syncKinematics(true);
      }
      for (let i = 0; i < BOB_COUNT; i++) {
        prevAngles[i] = MAX_ANGLE * Math.cos(OMEGAS[i] * simTime);
      }

      // Resize handling
      const updateSize = () => {
        resizeDioramaRenderer(
          renderer,
          camera,
          container.clientWidth,
          container.clientHeight
        );
      };
      updateSize();
      const ro = new ResizeObserver(updateSize);
      ro.observe(container);

      let rafId = 0;
      let lastTs = 0;
      let trailTimer = 0;
      let disposed = false;

      const renderOnce = () => {
        controls.update();
        renderer.render(scene, camera);
      };

      const step = (dt: number) => {
        const effDt = dt * speedRef.current;
        globalChimeCooldown = Math.max(0, globalChimeCooldown - dt);
        for (let i = 0; i < BOB_COUNT; i++) {
          bobCooldowns[i] = Math.max(0, bobCooldowns[i] - dt);
        }

        if (effDt > 0) {
          simTime += effDt;
          // Wrap neatly at 60s full cycle so float precision stays crisp forever
          if (simTime >= 60.0) simTime -= 60.0;

          // Equilibrium crossing pentatonic chimes (when enabled & unmuted)
          if (chimesRef.current && !mutedRef.current) {
            for (let i = 0; i < BOB_COUNT; i++) {
              const theta = MAX_ANGLE * Math.cos(OMEGAS[i] * simTime);
              const prev = prevAngles[i];
              if (
                ((prev > 0 && theta <= 0) || (prev < 0 && theta >= 0)) &&
                bobCooldowns[i] <= 0 &&
                globalChimeCooldown <= 0
              ) {
                sound.playPentatonicChime(i % 8);
                bobCooldowns[i] = 0.4;
                globalChimeCooldown = 0.068;
              }
              prevAngles[i] = theta;
            }
          } else {
            for (let i = 0; i < BOB_COUNT; i++) {
              prevAngles[i] = MAX_ANGLE * Math.cos(OMEGAS[i] * simTime);
            }
          }

          trailTimer += dt;
          const pushSample = trailTimer >= 0.016;
          if (pushSample) trailTimer = 0;
          syncKinematics(pushSample);
        }
      };

      const animate = (ts: number) => {
        if (disposed || pausedRef.current) {
          rafId = 0;
          return;
        }
        const dt = lastTs === 0 ? 0.016 : Math.min(0.033, Math.max(0.001, (ts - lastTs) / 1000));
        lastTs = ts;
        step(dt);
        renderOnce();
        rafId = requestAnimationFrame(animate);
      };

      const startLoop = () => {
        if (disposed || rafId !== 0 || pausedRef.current) return;
        lastTs = 0;
        rafId = requestAnimationFrame(animate);
      };

      const stopLoop = () => {
        if (rafId !== 0) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      };

      const reset = () => {
        camera.position.copy(defaultCamPos);
        controls.target.copy(defaultTarget);
        controls.update();
        restartWave();
      };

      apiRef.current = {
        applyTheme,
        applyShowTrails,
        restartWave,
        reset,
        setPaused: (p: boolean) => {
          if (p) {
            stopLoop();
            renderOnce();
          } else {
            startLoop();
          }
        },
        setMuted: (m: boolean) => sound.setMuted(m),
        captureFrame: () => captureRendererFrame(renderer, scene, camera),
      };

      renderOnce();
      if (!pausedRef.current) startLoop();

      return () => {
        disposed = true;
        stopLoop();
        apiRef.current = null;
        ro.disconnect();
        controls.dispose();
        sound.dispose();
        disposeThreeScene(scene, renderer);
      };
    }, []);

    return (
      <div
        ref={containerRef}
        style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}
      >
        <canvas
          ref={canvasRef}
          style={{ display: 'block', width: '100%', height: '100%', cursor: 'grab' }}
        />
      </div>
    );
  }
);

export default PendulumWaveScene;
