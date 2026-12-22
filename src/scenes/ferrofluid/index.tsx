import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { SceneHandle, SceneProps } from '../../types/scene';
import {
  captureRendererFrame,
  createDioramaRenderer,
  createSoftStudioEnv,
  disposeThreeScene,
  resizeDioramaRenderer,
} from '../../utils/threeHelpers';
import { DioramaSound } from '../../utils/sound';

type FinishId = 'obsidian' | 'bismuth' | 'mercury';

function isFinishId(v: unknown): v is FinishId {
  return v === 'obsidian' || v === 'bismuth' || v === 'mercury';
}

interface FinishParams {
  baseColor: THREE.Color;
  specColor: THREE.Color;
  fresnelTint: THREE.Color;
  iridescence: number;
  metalness: number;
  roughness: number;
  haloColor: THREE.Color;
}

const FINISHES: Record<FinishId, FinishParams> = {
  obsidian: {
    baseColor: new THREE.Color('#07080b'),
    specColor: new THREE.Color('#eef4ff'),
    fresnelTint: new THREE.Color('#6a8bb5'),
    iridescence: 0.14,
    metalness: 0.94,
    roughness: 0.08,
    haloColor: new THREE.Color('#74b9ff'),
  },
  bismuth: {
    baseColor: new THREE.Color('#0e0b16'),
    specColor: new THREE.Color('#fff5e6'),
    fresnelTint: new THREE.Color('#c07aff'),
    iridescence: 1.0,
    metalness: 0.96,
    roughness: 0.09,
    haloColor: new THREE.Color('#c084fc'),
  },
  mercury: {
    baseColor: new THREE.Color('#c8cdd4'),
    specColor: new THREE.Color('#ffffff'),
    fresnelTint: new THREE.Color('#dce8f5'),
    iridescence: 0.08,
    metalness: 0.98,
    roughness: 0.06,
    haloColor: new THREE.Color('#e2e8f0'),
  },
};

const POOL_RADIUS = 2.04;
const POOL_RINGS = 44; // 1 + 3*44*45 = 5,941 vertices, isotropic hex triangulation

/**
 * Build a uniform isotropic concentric triangular disc (~5,941 vertices)
 * with zero polar pinching at the center so Rosensweig spike cones stay razor-sharp.
 */
function createIsotropicDiscGeometry(radius: number, rings: number): THREE.BufferGeometry {
  const positions: number[] = [0, 0, 0];
  const uvs: number[] = [0.5, 0.5];
  const ringStarts: number[] = [0];

  for (let r = 1; r <= rings; r++) {
    ringStarts.push(positions.length / 3);
    const count = 6 * r;
    const rad = (r / rings) * radius;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2;
      const x = Math.cos(angle) * rad;
      const z = Math.sin(angle) * rad;
      positions.push(x, 0, z);
      uvs.push(x / (radius * 2) + 0.5, z / (radius * 2) + 0.5);
    }
  }

  const indices: number[] = [];

  // Ring 0 -> Ring 1
  const r1Start = ringStarts[1];
  for (let i = 0; i < 6; i++) {
    const next = (i + 1) % 6;
    indices.push(0, r1Start + next, r1Start + i);
  }

  // Ring r -> Ring r+1
  for (let r = 1; r < rings; r++) {
    const innerStart = ringStarts[r];
    const outerStart = ringStarts[r + 1];
    const innerCount = 6 * r;
    const outerCount = 6 * (r + 1);

    for (let sector = 0; sector < 6; sector++) {
      for (let j = 0; j <= r; j++) {
        const oCurr = outerStart + ((sector * (r + 1) + j) % outerCount);
        const oNext = outerStart + ((sector * (r + 1) + j + 1) % outerCount);
        const iCurr = innerStart + ((sector * r + j) % innerCount);

        indices.push(iCurr, oNext, oCurr);

        if (j < r) {
          const iNext = innerStart + ((sector * r + j + 1) % innerCount);
          indices.push(iCurr, iNext, oNext);
        }
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Create a fine radial brushed-titanium CanvasTexture for the circular saucer dish.
 */
function createBrushedMetalTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#9aa0a8';
  ctx.fillRect(0, 0, size, size);

  let seed = 8821;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let y = 0; y < size; y++) {
    const shade = 132 + Math.floor((rand() - 0.5) * 44);
    ctx.fillStyle = `rgb(${shade},${shade + 2},${shade + 6})`;
    ctx.fillRect(0, y, size, 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 2);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Shared GLSL Rosensweig height field used in BOTH vertex shader (displacement)
 * and fragment shader (high-precision finite-difference normals).
 */
const FERRO_FIELD_GLSL = /* glsl */ `
float evalFerroField(vec2 p, out float outSpike, out float outEnergy) {
  float r = length(p);
  float rimNorm = clamp(r / uPoolRadius, 0.0, 1.0);
  // Meniscus smoothly hugs the circular dish edge
  float edgeMask = smoothstep(1.0, 0.72, rimNorm);

  vec2 toMag = p - uMagnetPos;
  float magDist = length(toMag);

  // Magnetic dipole envelope
  float mCore = exp(-magDist * magDist * 1.15);
  float mWide = exp(-magDist * magDist * 0.32);
  float mStrength = uMagnetStrength;

  // Gently compress lattice toward magnet center so spikes lean & cluster tightly
  vec2 q = p - toMag * (0.16 * mCore * min(1.5, mStrength));

  // Subtle slow fluid precession keeps spikes hypnotically breathing
  float aRot = uTime * 0.14;
  float ca = cos(aRot);
  float sa = sin(aRot);
  vec2 qr = mat2(ca, -sa, sa, ca) * q;

  // Hexagonal Rosensweig instability lattice (3 waves at 0, 60, 120 deg)
  float k = 6.35 * uSpikeDensity;
  vec2 d1 = vec2(1.0, 0.0);
  vec2 d2 = vec2(0.5, 0.8660254);
  vec2 d3 = vec2(-0.5, 0.8660254);

  float pShift = uTime * 0.85;
  float w1 = cos(dot(qr, d1) * k + sin(qr.y * 1.8 - pShift) * 0.28);
  float w2 = cos(dot(qr, d2) * k + sin(qr.x * 1.6 + pShift * 0.8) * 0.28);
  float w3 = cos(dot(qr, d3) * k - cos((qr.x - qr.y) * 1.5 - pShift * 0.9) * 0.28);

  // Normalize to [0, 1] and sharpen into iconic ferrofluid needle cones
  float hex = clamp((w1 + w2 + w3 + 3.0) / 6.0, 0.0, 1.0);
  float spikesSharp = pow(hex, 2.75);

  // Secondary concentric hexagonal ring right around the magnet pole
  float ringPhase = cos(magDist * (8.5 * uSpikeDensity) - uTime * 2.1);
  float poleCone = exp(-magDist * magDist * 5.2);
  float ringCrown = pow(max(0.0, ringPhase * 0.5 + 0.5), 2.1) * exp(-magDist * magDist * 1.55);

  // Combine dome bulge + sharp Rosensweig spike cones
  float mound = mCore * 0.24 * mStrength;
  float spikeAmp = (0.045 + mCore * 0.62 + mWide * 0.14) * mStrength;
  float h = mound + (spikesSharp * 0.82 + ringCrown * 0.28) * spikeAmp + poleCone * 0.22 * mStrength;

  // Ambient capillary ripples radiating from moving magnet
  float rippleFreq = 11.5;
  float moveRipple = sin(magDist * rippleFreq - uTime * 6.5) * exp(-magDist * 1.35) * (0.018 + 0.045 * uMagnetSpeed);
  float idleBreath = sin(r * 4.5 - uTime * 1.45) * 0.012;
  h += moveRipple + idleBreath;

  // Magnetic pulse burst: tall concentric crown wave radiating outward!
  float pulseWave = 0.0;
  if (uPulseTime < 2.6) {
    vec2 toPulse = p - uPulseCenter;
    float pd = length(toPulse);
    float waveFront = uPulseTime * 1.85;
    float ringBand = exp(-pow((pd - waveFront) * 2.7, 2.0));
    float env = exp(-uPulseTime * 1.25);
    float angle = atan(toPulse.y, toPulse.x);
    float crownTeeth = pow(max(0.0, cos(angle * floor(7.0 + uSpikeDensity * 4.0) + uPulseTime * 2.2) * 0.5 + 0.5), 1.9);
    float centerRebound = exp(-pd * pd * 3.8) * cos(uPulseTime * 9.5) * exp(-uPulseTime * 1.9) * 0.34;
    pulseWave = (ringBand * (0.22 + 0.65 * crownTeeth) + centerRebound) * env * mStrength;
    h += pulseWave;
  }

  // Slight outer edge drop-off meniscus curling into the titanium dish
  float meniscus = -smoothstep(0.84, 1.0, rimNorm) * 0.065;
  h = h * edgeMask + meniscus;

  outSpike = clamp((spikesSharp * (0.35 + mCore * 0.85) + abs(pulseWave) * 1.4) * mStrength, 0.0, 1.6);
  outEnergy = clamp(mCore * 0.85 + abs(pulseWave) * 1.8, 0.0, 1.4);
  return h;
}
`;

const FERRO_VERT = /* glsl */ `
uniform float uTime;
uniform float uPoolRadius;
uniform vec2 uMagnetPos;
uniform float uMagnetStrength;
uniform float uMagnetSpeed;
uniform float uSpikeDensity;
uniform float uPulseTime;
uniform vec2 uPulseCenter;

varying vec2 vPoolXZ;
varying vec3 vWorldPos;
varying float vHeight;
varying float vSpike;
varying float vEnergy;

${FERRO_FIELD_GLSL}

void main() {
  vec2 xz = position.xz;
  float spike, energy;
  float h = evalFerroField(xz, spike, energy);

  vec3 displaced = vec3(xz.x, position.y + h, xz.y);
  vec4 worldPos = modelMatrix * vec4(displaced, 1.0);

  vPoolXZ = xz;
  vWorldPos = worldPos.xyz;
  vHeight = h;
  vSpike = spike;
  vEnergy = energy;

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const FERRO_FRAG = /* glsl */ `
precision highp float;

uniform float uTime;
uniform float uPoolRadius;
uniform vec2 uMagnetPos;
uniform float uMagnetStrength;
uniform float uMagnetSpeed;
uniform float uSpikeDensity;
uniform float uPulseTime;
uniform vec2 uPulseCenter;

uniform vec3 uBaseColor;
uniform vec3 uSpecColor;
uniform vec3 uFresnelTint;
uniform float uIridescence;
uniform float uMetalness;
uniform float uRoughness;

varying vec2 vPoolXZ;
varying vec3 vWorldPos;
varying float vHeight;
varying float vSpike;
varying float vEnergy;

${FERRO_FIELD_GLSL}

// Thin-film rainbow iridescence palette (cosine spectrum tuned for bismuth sheen)
vec3 thinFilmRainbow(float t) {
  vec3 a = vec3(0.55, 0.48, 0.62);
  vec3 b = vec3(0.45, 0.48, 0.38);
  vec3 c = vec3(1.0, 1.0, 1.0);
  vec3 d = vec3(0.72, 0.38, 0.08);
  return a + b * cos(6.2831853 * (c * t + d));
}

// Analytical softbox studio environment matching createSoftStudioEnv('studio')
vec3 sampleStudioEnv(vec3 r, float rough) {
  float sharpness = mix(36.0, 7.0, clamp(rough, 0.02, 0.8));

  // Primary overhead studio softbox panel
  vec3 topDir = normalize(vec3(0.28, 0.92, 0.25));
  float topBox = pow(max(dot(r, topDir), 0.0), sharpness * 0.45) * 1.45;
  float topCrisp = smoothstep(0.86, 0.985, dot(r, topDir)) * (1.2 - rough);

  // Warm key softbox strip (front-left)
  vec3 keyDir = normalize(vec3(-0.74, 0.46, 0.48));
  float keyBox = pow(max(dot(r, keyDir), 0.0), sharpness * 0.55) * 1.25;
  float keyStrip = smoothstep(0.82, 0.96, dot(r, keyDir)) * 0.95;

  // Cool rim softbox strip (back-right)
  vec3 rimDir = normalize(vec3(0.72, 0.42, -0.55));
  float rimBox = pow(max(dot(r, rimDir), 0.0), sharpness * 0.5) * 1.35;
  float rimStrip = smoothstep(0.80, 0.96, dot(r, rimDir)) * 1.0;

  // Overhead circular ring light reflection for hypnotic specular rings on spike cones
  float ringElev = exp(-pow((r.y - 0.68) * 9.5, 2.0)) * 0.72;

  // Subtle horizon studio sweep band
  float horizon = exp(-pow(r.y * 4.2, 2.0)) * 0.28;

  vec3 col = vec3(0.028, 0.032, 0.042);
  col += vec3(0.96, 0.97, 1.0) * (topBox * 0.85 + topCrisp * 1.35 + ringElev * 0.85);
  col += vec3(1.0, 0.90, 0.76) * (keyBox * 0.72 + keyStrip * 0.95);
  col += vec3(0.68, 0.84, 1.0) * (rimBox * 0.78 + rimStrip * 0.98);
  col += vec3(0.28, 0.34, 0.46) * horizon;
  return col;
}

void main() {
  // High-precision finite-difference normal directly from analytical field
  float eps = 0.011;
  float sTmp, eTmp;
  float hL = evalFerroField(vPoolXZ - vec2(eps, 0.0), sTmp, eTmp);
  float hR = evalFerroField(vPoolXZ + vec2(eps, 0.0), sTmp, eTmp);
  float hD = evalFerroField(vPoolXZ - vec2(0.0, eps), sTmp, eTmp);
  float hU = evalFerroField(vPoolXZ + vec2(0.0, eps), sTmp, eTmp);

  vec3 N = normalize(vec3(hL - hR, 2.0 * eps, hD - hU));
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 R = reflect(-V, N);

  float ndotv = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = pow(1.0 - ndotv, 3.6);
  float fresnelTight = pow(1.0 - ndotv, 5.2);

  // Subtle ambient occlusion tucked in valleys between Rosensweig cones
  float valleyAO = smoothstep(-0.04, 0.24, vHeight + 0.04);
  valleyAO = mix(0.22, 1.0, valleyAO);

  // Studio environment reflection
  vec3 env = sampleStudioEnv(R, uRoughness);

  // Thin-film iridescent shift (violet -> teal -> gold) driven by angle & spike height
  float filmPhase = ndotv * 1.15 + vSpike * 0.38 + (R.y * 0.22) + uTime * 0.03;
  vec3 iridCol = thinFilmRainbow(filmPhase);

  // Base metallic liquid color
  vec3 base = uBaseColor;
  vec3 envTint = mix(vec3(1.0), base + vec3(0.18), uMetalness * 0.45);
  vec3 reflColor = env * mix(uSpecColor, envTint, 0.35);

  // Blend obsidian mirror gloss / bismuth rainbow / molten mercury chrome
  vec3 bodyDiffuse = base * (0.28 + 0.72 * valleyAO);
  vec3 col = mix(bodyDiffuse, reflColor, mix(0.42, 0.96, fresnel * 0.72 + uMetalness * 0.32));

  // Crisp glossy obsidian spike-tip specular highlights
  float tipHighlight = pow(max(dot(R, normalize(vec3(0.15, 0.96, 0.22))), 0.0), 42.0);
  col += uSpecColor * tipHighlight * (0.65 + vSpike * 0.85) * valleyAO;

  // Rim sheen
  vec3 rimCol = mix(uFresnelTint, iridCol, uIridescence);
  col += rimCol * (fresnel * (0.36 + 0.75 * uIridescence) + fresnelTight * 0.55) * (0.45 + 0.55 * env);

  // Stronger iridescent oil-slick sheen on bismuth finish across spike flanks
  if (uIridescence > 0.2) {
    float sheenMask = smoothstep(0.05, 0.85, 1.0 - ndotv) * (0.55 + 0.45 * valleyAO);
    col = mix(col, iridCol * (0.45 + 0.85 * env), sheenMask * uIridescence * 0.58);
  }

  // Subtle ambient energy glint along active pulse crown & magnet pole
  col += rimCol * vEnergy * 0.14 * fresnel;

  // Soft edge meniscus grounding right against dish wall
  float rNorm = length(vPoolXZ) / uPoolRadius;
  float edgeShadow = smoothstep(1.02, 0.86, rNorm);
  col *= 0.65 + 0.35 * edgeShadow;

  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

const FerrofluidScene = forwardRef<SceneHandle, SceneProps>(function FerrofluidScene(
  { values, paused, muted, onCanvasThemeChange },
  ref
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pausedRef = useRef(paused);
  const mutedRef = useRef(muted);
  const valuesRef = useRef(values);
  const soundRef = useRef<DioramaSound | null>(null);

  const engineRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    startLoop: () => void;
    stopLoop: () => void;
    resetState: () => void;
    triggerPulse: (x?: number, z?: number) => void;
  } | null>(null);

  useEffect(() => {
    onCanvasThemeChange?.('dark');
  }, [onCanvasThemeChange]);

  useEffect(() => {
    valuesRef.current = values;
  }, [values]);

  useEffect(() => {
    pausedRef.current = paused;
    const engine = engineRef.current;
    if (!engine) return;
    if (paused) {
      engine.stopLoop();
    } else {
      engine.startLoop();
    }
  }, [paused]);

  useEffect(() => {
    mutedRef.current = muted;
    soundRef.current?.setMuted(muted);
  }, [muted]);

  useImperativeHandle(
    ref,
    () => ({
      reset() {
        engineRef.current?.resetState();
      },
      setPaused(nextPaused: boolean) {
        pausedRef.current = nextPaused;
        const engine = engineRef.current;
        if (!engine) return;
        if (nextPaused) {
          engine.stopLoop();
        } else {
          engine.startLoop();
        }
      },
      setMuted(nextMuted: boolean) {
        mutedRef.current = nextMuted;
        soundRef.current?.setMuted(nextMuted);
      },
      captureFrame() {
        const engine = engineRef.current;
        if (!engine) return null;
        return captureRendererFrame(engine.renderer, engine.scene, engine.camera);
      },
      triggerAction(key: string) {
        if (key === 'magneticPulse') {
          engineRef.current?.triggerPulse();
        }
      },
    }),
    []
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const canvas = document.createElement('canvas');
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.touchAction = 'none';
    container.appendChild(canvas);

    const sound = new DioramaSound();
    sound.setMuted(mutedRef.current);
    soundRef.current = sound;

    const renderer = createDioramaRenderer(canvas, {
      alpha: false,
      shadows: true,
      exposure: 1.15,
    });

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#0e1015');
    scene.fog = new THREE.FogExp2('#0e1015', 0.048);

    const envTex = createSoftStudioEnv(renderer, 'studio');
    scene.environment = envTex;

    const camera = new THREE.PerspectiveCamera(38, 16 / 9, 0.1, 40);
    camera.position.set(0, 5.25, 6.45);

    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.minDistance = 3.1;
    controls.maxDistance = 12.0;
    controls.maxPolarAngle = Math.PI * 0.46;
    controls.minPolarAngle = 0.12;
    controls.target.set(-0.25, 0.08, 0);
    controls.enablePan = false;
    controls.update();

    // Crisp studio lighting for the brushed-titanium & glass dish
    const ambientLight = new THREE.AmbientLight('#8da2bd', 0.48);
    scene.add(ambientLight);

    const keyLight = new THREE.DirectionalLight('#fff6e8', 2.4);
    keyLight.position.set(-4.5, 6.8, 3.8);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 16;
    const sc = 3.4;
    keyLight.shadow.camera.left = -sc;
    keyLight.shadow.camera.right = sc;
    keyLight.shadow.camera.top = sc;
    keyLight.shadow.camera.bottom = -sc;
    keyLight.shadow.bias = -0.0005;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight('#9ec7ff', 1.55);
    rimLight.position.set(4.8, 3.6, -4.2);
    scene.add(rimLight);

    const topSpot = new THREE.PointLight('#eef4ff', 3.2, 12, 1.8);
    topSpot.position.set(0, 3.8, 0);
    scene.add(topSpot);

    // Matte dark studio tabletop plane beneath dish
    const tableGeo = new THREE.CircleGeometry(14, 64);
    tableGeo.rotateX(-Math.PI / 2);
    const tableMat = new THREE.MeshStandardMaterial({
      color: '#15181e',
      roughness: 0.86,
      metalness: 0.12,
    });
    const tableMesh = new THREE.Mesh(tableGeo, tableMat);
    tableMesh.position.y = -0.34;
    tableMesh.receiveShadow = true;
    scene.add(tableMesh);

    // Brushed-titanium shallow saucer dish (LatheGeometry)
    const brushedTex = createBrushedMetalTexture();
    const dishPoints = [
      new THREE.Vector2(0.0, -0.32),
      new THREE.Vector2(1.88, -0.32),
      new THREE.Vector2(1.98, -0.34), // recessed foot edge
      new THREE.Vector2(2.06, -0.30),
      new THREE.Vector2(2.38, -0.06), // sleek outer bevel
      new THREE.Vector2(2.47, 0.08),
      new THREE.Vector2(2.45, 0.18),  // upper lip
      new THREE.Vector2(2.31, 0.21),  // flat brushed bezel top
      new THREE.Vector2(2.14, 0.19),
      new THREE.Vector2(2.06, 0.11),  // inner glass collar seat
      new THREE.Vector2(2.04, -0.04), // inner bowl slope
      new THREE.Vector2(1.92, -0.14),
      new THREE.Vector2(0.0, -0.15),
    ];
    const dishGeo = new THREE.LatheGeometry(dishPoints, 84);
    const dishMat = new THREE.MeshStandardMaterial({
      color: '#adb5bf',
      map: brushedTex,
      roughness: 0.29,
      metalness: 0.88,
      envMapIntensity: 1.25,
    });
    const dishMesh = new THREE.Mesh(dishGeo, dishMat);
    dishMesh.castShadow = true;
    dishMesh.receiveShadow = true;
    scene.add(dishMesh);

    // Fine chamfered dark inner lip ring framing the ferrofluid edge
    const bezelGeo = new THREE.TorusGeometry(2.075, 0.022, 16, 84);
    bezelGeo.rotateX(Math.PI / 2);
    const bezelMat = new THREE.MeshStandardMaterial({
      color: '#252a32',
      roughness: 0.22,
      metalness: 0.92,
    });
    const bezelMesh = new THREE.Mesh(bezelGeo, bezelMat);
    bezelMesh.position.y = 0.065;
    scene.add(bezelMesh);

    // Sleek low-iron glass rim ring above the titanium saucer
    const glassRingGeo = new THREE.CylinderGeometry(2.12, 2.09, 0.22, 72, 1, true);
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: '#dcebf7',
      transparent: true,
      opacity: 0.24,
      roughness: 0.06,
      metalness: 0.1,
      reflectivity: 0.9,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const glassWall = new THREE.Mesh(glassRingGeo, glassMat);
    glassWall.position.y = 0.22;
    scene.add(glassWall);

    const glassLipGeo = new THREE.TorusGeometry(2.12, 0.024, 14, 84);
    glassLipGeo.rotateX(Math.PI / 2);
    const glassLipMat = new THREE.MeshPhysicalMaterial({
      color: '#f0f7ff',
      transparent: true,
      opacity: 0.45,
      roughness: 0.05,
      metalness: 0.15,
      clearcoat: 1.0,
    });
    const glassLip = new THREE.Mesh(glassLipGeo, glassLipMat);
    glassLip.position.y = 0.33;
    scene.add(glassLip);

    // High-resolution (~5,941 vertices) isotropic Ferrofluid pool
    const initFinishId: FinishId = isFinishId(valuesRef.current.finish)
      ? valuesRef.current.finish
      : 'obsidian';
    const initFinish = FINISHES[initFinishId];

    const currentFinish = {
      baseColor: initFinish.baseColor.clone(),
      specColor: initFinish.specColor.clone(),
      fresnelTint: initFinish.fresnelTint.clone(),
      haloColor: initFinish.haloColor.clone(),
      iridescence: initFinish.iridescence,
      metalness: initFinish.metalness,
      roughness: initFinish.roughness,
    };

    const uniforms: Record<string, THREE.IUniform> = {
      uTime: { value: 0 },
      uPoolRadius: { value: POOL_RADIUS },
      uMagnetPos: { value: new THREE.Vector2(0, 0) },
      uMagnetStrength: { value: Number(valuesRef.current.magnetStrength ?? 1.2) },
      uMagnetSpeed: { value: 0 },
      uSpikeDensity: { value: Number(valuesRef.current.spikeDensity ?? 1.1) },
      uPulseTime: { value: 10 },
      uPulseCenter: { value: new THREE.Vector2(0, 0) },
      uBaseColor: { value: currentFinish.baseColor },
      uSpecColor: { value: currentFinish.specColor },
      uFresnelTint: { value: currentFinish.fresnelTint },
      uIridescence: { value: currentFinish.iridescence },
      uMetalness: { value: currentFinish.metalness },
      uRoughness: { value: currentFinish.roughness },
    };

    const poolGeo = createIsotropicDiscGeometry(POOL_RADIUS, POOL_RINGS);
    const poolMat = new THREE.ShaderMaterial({
      vertexShader: FERRO_VERT,
      fragmentShader: FERRO_FRAG,
      uniforms,
    });
    const poolMesh = new THREE.Mesh(poolGeo, poolMat);
    poolMesh.position.y = 0.01;
    scene.add(poolMesh);

    // Subtle hovering neodymium magnet indicator halo above cursor
    const haloGroup = new THREE.Group();
    haloGroup.position.y = 0.92;
    const outerHaloGeo = new THREE.RingGeometry(0.28, 0.315, 48);
    outerHaloGeo.rotateX(-Math.PI / 2);
    const outerHaloMat = new THREE.MeshBasicMaterial({
      color: currentFinish.haloColor.clone(),
      transparent: true,
      opacity: 0.36,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const outerHalo = new THREE.Mesh(outerHaloGeo, outerHaloMat);
    haloGroup.add(outerHalo);

    const innerHaloGeo = new THREE.RingGeometry(0.08, 0.11, 32);
    innerHaloGeo.rotateX(-Math.PI / 2);
    const innerHaloMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const innerHalo = new THREE.Mesh(innerHaloGeo, innerHaloMat);
    haloGroup.add(innerHalo);

    // Soft downward magnetic field shimmer line
    const fieldGeo = new THREE.CylinderGeometry(0.08, 0.36, 0.85, 24, 1, true);
    const fieldMat = new THREE.MeshBasicMaterial({
      color: currentFinish.haloColor.clone(),
      transparent: true,
      opacity: 0.075,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const fieldCone = new THREE.Mesh(fieldGeo, fieldMat);
    fieldCone.position.y = -0.44;
    haloGroup.add(fieldCone);

    scene.add(haloGroup);

    // Raycaster onto horizontal pool plane (y = 0.08)
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    const dishPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.05);
    const hitPoint = new THREE.Vector3();

    const magnetState = {
      pos: new THREE.Vector2(0, 0),
      vel: new THREE.Vector2(0, 0),
      target: new THREE.Vector2(0, 0),
      hovering: false,
      hoverAlpha: 0,
      lastPulseAge: 10,
      pulseCenter: new THREE.Vector2(0, 0),
    };

    let simTime = 0;
    let lastNow = performance.now();
    let rafId: number | null = null;
    let pointerDownOnDish = false;
    let downX = 0;
    let downY = 0;

    const projectToDish = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      pointerNdc.x = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hit = raycaster.ray.intersectPlane(dishPlane, hitPoint);
      if (!hit) return { inside: false, x: 0, z: 0 };
      const r = Math.hypot(hitPoint.x, hitPoint.z);
      const clampedR = Math.min(r, POOL_RADIUS * 0.88);
      const scale = r > 1e-4 ? clampedR / r : 1;
      return {
        inside: r <= POOL_RADIUS * 1.12,
        x: hitPoint.x * scale,
        z: hitPoint.z * scale,
      };
    };

    const triggerPulse = (x?: number, z?: number) => {
      magnetState.lastPulseAge = 0;
      magnetState.pulseCenter.set(
        x !== undefined ? x : magnetState.pos.x,
        z !== undefined ? z : magnetState.pos.y
      );
      uniforms.uPulseTime.value = 0;
      (uniforms.uPulseCenter.value as THREE.Vector2).copy(magnetState.pulseCenter);
      if (!mutedRef.current) {
        sound.playMagneticSnap();
      }
    };

    const onPointerDownCapture = (e: PointerEvent) => {
      const info = projectToDish(e.clientX, e.clientY);
      downX = e.clientX;
      downY = e.clientY;
      pointerDownOnDish = e.button === 0 && info.inside;

      // Left-drag inside dish moves magnet freely; right-drag or outside-dish orbits cleanly
      if (e.button === 0 && info.inside) {
        controls.enableRotate = false;
        magnetState.hovering = true;
        magnetState.target.set(info.x, info.z);
      } else {
        controls.enableRotate = true;
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const info = projectToDish(e.clientX, e.clientY);
      if (info.inside) {
        magnetState.hovering = true;
        magnetState.target.set(info.x, info.z);
      } else if (!pointerDownOnDish) {
        magnetState.hovering = false;
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      controls.enableRotate = true;
      if (pointerDownOnDish && e.button === 0) {
        const moveDist = Math.hypot(e.clientX - downX, e.clientY - downY);
        if (moveDist < 12) {
          const info = projectToDish(e.clientX, e.clientY);
          triggerPulse(info.x, info.z);
        }
      }
      pointerDownOnDish = false;
    };

    const onPointerLeave = () => {
      controls.enableRotate = true;
      pointerDownOnDish = false;
      magnetState.hovering = false;
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    canvas.addEventListener('pointerdown', onPointerDownCapture, { capture: true });
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('contextmenu', onContextMenu);

    const updateSize = () => {
      const rect = container.getBoundingClientRect();
      resizeDioramaRenderer(renderer, camera, rect.width, rect.height);
      if (pausedRef.current) {
        renderer.render(scene, camera);
      }
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(container);

    const stepSimulation = (dt: number) => {
      simTime += dt;
      uniforms.uTime.value = simTime;

      const finishId: FinishId = isFinishId(valuesRef.current.finish)
        ? valuesRef.current.finish
        : 'obsidian';
      const targetFinish = FINISHES[finishId];
      const lerpAmt = 1 - Math.exp(-dt * 5.0);

      currentFinish.baseColor.lerp(targetFinish.baseColor, lerpAmt);
      currentFinish.specColor.lerp(targetFinish.specColor, lerpAmt);
      currentFinish.fresnelTint.lerp(targetFinish.fresnelTint, lerpAmt);
      currentFinish.haloColor.lerp(targetFinish.haloColor, lerpAmt);
      currentFinish.iridescence += (targetFinish.iridescence - currentFinish.iridescence) * lerpAmt;
      currentFinish.metalness += (targetFinish.metalness - currentFinish.metalness) * lerpAmt;
      currentFinish.roughness += (targetFinish.roughness - currentFinish.roughness) * lerpAmt;

      uniforms.uIridescence.value = currentFinish.iridescence;
      uniforms.uMetalness.value = currentFinish.metalness;
      uniforms.uRoughness.value = currentFinish.roughness;

      const magStrength = Math.max(0.4, Math.min(2.0, Number(valuesRef.current.magnetStrength ?? 1.2)));
      const spikeDensity = Math.max(0.5, Math.min(2.0, Number(valuesRef.current.spikeDensity ?? 1.1)));
      uniforms.uMagnetStrength.value = magStrength;
      uniforms.uSpikeDensity.value = spikeDensity;

      // Gentle autonomous figure-8 patrol when pointer isn't hovering
      if (!magnetState.hovering) {
        magnetState.target.set(
          Math.sin(simTime * 0.48) * 0.56,
          Math.sin(simTime * 0.96) * 0.34
        );
      }

      // Smooth spring-damper inertia following target magnet position
      const stiffness = magnetState.hovering ? 95 : 22;
      const damping = magnetState.hovering ? 12.5 : 6.5;
      const ax = (magnetState.target.x - magnetState.pos.x) * stiffness - magnetState.vel.x * damping;
      const ay = (magnetState.target.y - magnetState.pos.y) * stiffness - magnetState.vel.y * damping;
      magnetState.vel.x += ax * dt;
      magnetState.vel.y += ay * dt;
      magnetState.pos.x += magnetState.vel.x * dt;
      magnetState.pos.y += magnetState.vel.y * dt;

      const speed = Math.hypot(magnetState.vel.x, magnetState.vel.y);
      uniforms.uMagnetSpeed.value = Math.min(1.6, speed * 0.55);
      (uniforms.uMagnetPos.value as THREE.Vector2).copy(magnetState.pos);

      magnetState.lastPulseAge += dt;
      uniforms.uPulseTime.value = magnetState.lastPulseAge;

      // Update hovering neodymium magnet halo indicator
      const targetHover = magnetState.hovering ? 1.0 : 0.18;
      magnetState.hoverAlpha += (targetHover - magnetState.hoverAlpha) * (1 - Math.exp(-dt * 8));

      const pulseExpand = magnetState.lastPulseAge < 1.2
        ? 1.0 + Math.sin(magnetState.lastPulseAge * 8.0) * Math.exp(-magnetState.lastPulseAge * 3.0) * 0.38
        : 1.0;

      haloGroup.position.set(
        magnetState.pos.x,
        0.92 + Math.sin(simTime * 2.2) * 0.04,
        magnetState.pos.y
      );
      haloGroup.scale.setScalar(pulseExpand);
      outerHaloMat.color.copy(currentFinish.haloColor);
      outerHaloMat.opacity = 0.05 + magnetState.hoverAlpha * 0.36;
      innerHaloMat.opacity = 0.04 + magnetState.hoverAlpha * 0.28;
      fieldMat.color.copy(currentFinish.haloColor);
      fieldMat.opacity = 0.015 + magnetState.hoverAlpha * 0.085;

      // Subtle dish glow bounce from active magnetic finish
      topSpot.color.copy(currentFinish.specColor);
      controls.update();
    };

    const tick = (now: number) => {
      if (pausedRef.current) {
        rafId = null;
        return;
      }
      const rawDt = (now - lastNow) * 0.001;
      lastNow = now;
      const dt = Math.min(0.033, Math.max(0.001, rawDt));

      stepSimulation(dt);
      renderer.render(scene, camera);
      rafId = requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (rafId !== null || pausedRef.current) return;
      lastNow = performance.now();
      rafId = requestAnimationFrame(tick);
    };

    const stopLoop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const resetState = () => {
      camera.position.set(0, 4.45, 5.15);
      controls.target.set(0, 0.08, 0);
      controls.update();
      magnetState.pos.set(0, 0);
      magnetState.vel.set(0, 0);
      magnetState.target.set(0, 0);
      magnetState.lastPulseAge = 10;
      magnetState.hovering = false;
      simTime = 0;
      stepSimulation(0.016);
      renderer.render(scene, camera);
    };

    engineRef.current = {
      renderer,
      scene,
      camera,
      controls,
      startLoop,
      stopLoop,
      resetState,
      triggerPulse,
    };

    // Prime initial frame so thumbnails/captures work immediately even if paused
    stepSimulation(0.016);
    renderer.render(scene, camera);
    if (!pausedRef.current) {
      startLoop();
    }

    return () => {
      stopLoop();
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDownCapture, { capture: true });
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('contextmenu', onContextMenu);
      controls.dispose();
      sound.dispose();
      soundRef.current = null;
      disposeThreeScene(scene, renderer);
      if (canvas.parentElement === container) {
        container.removeChild(canvas);
      }
      engineRef.current = null;
    };
  }, []);

  return (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        backgroundColor: '#0e1015',
        overflow: 'hidden',
      }}
    />
  );
});

export default FerrofluidScene;
