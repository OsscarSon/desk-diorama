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
  disposeThreeScene,
  resizeDioramaRenderer,
} from '../../utils/threeHelpers';

type FlowPreset = 'trade-winds' | 'great-circles' | 'ocean-currents';

const GLOBE_RADIUS = 2.6;
const MAX_PARTICLES = 3600;
const DEFAULT_CAM_POS = new THREE.Vector3(0.4, 2.5, 9.5);
const DEFAULT_CAM_TARGET = new THREE.Vector3(0, 0, 0);

// Exact match to THREE.SphereGeometry UV parameterization
function latLonToVec3(latDeg: number, lonDeg: number, r: number, out = new THREE.Vector3()): THREE.Vector3 {
  const u = (lonDeg + 180) / 360;
  const phi = u * Math.PI * 2;
  const theta = ((90 - latDeg) * Math.PI) / 180;
  const sinT = Math.sin(theta);
  out.set(
    -r * Math.cos(phi) * sinT,
    r * Math.cos(theta),
    r * Math.sin(phi) * sinT
  );
  return out;
}

// Simplified recognizable continent polygons in [lon, lat] degrees
const CONTINENTS: Array<Array<[number, number]>> = [
  // North America
  [
    [-168, 66], [-152, 70], [-134, 69], [-122, 68], [-98, 69], [-82, 65],
    [-66, 58], [-55, 51], [-66, 44], [-74, 40], [-81, 31], [-80, 25],
    [-84, 30], [-94, 29], [-97, 22], [-90, 21], [-87, 17], [-83, 10],
    [-78, 8], [-82, 12], [-93, 15], [-105, 20], [-110, 27], [-116, 32],
    [-124, 41], [-126, 49], [-136, 57], [-150, 60], [-164, 56], [-168, 66],
  ],
  // Greenland
  [
    [-52, 60], [-42, 60], [-30, 68], [-20, 76], [-26, 82], [-50, 82],
    [-68, 76], [-56, 68], [-52, 60],
  ],
  // South America
  [
    [-78, 9], [-72, 12], [-61, 10], [-50, 2], [-39, -3], [-35, -8],
    [-39, -15], [-43, -23], [-52, -33], [-60, -39], [-66, -48], [-68, -55],
    [-74, -52], [-73, -40], [-71, -28], [-71, -18], [-80, -6], [-80, 2],
    [-78, 9],
  ],
  // Europe
  [
    [-9, 37], [-9, 43], [-2, 43], [-4, 48], [3, 51], [8, 55],
    [12, 56], [10, 59], [5, 62], [12, 66], [20, 70], [31, 69],
    [42, 66], [54, 68], [58, 56], [42, 46], [30, 46], [26, 40],
    [19, 40], [16, 38], [10, 44], [5, 43], [-2, 36], [-9, 37],
  ],
  // Africa
  [
    [-17, 15], [-16, 21], [-11, 28], [-6, 36], [10, 37], [12, 33],
    [25, 32], [33, 31], [40, 20], [44, 12], [51, 11], [48, 2],
    [41, -4], [40, -14], [35, -24], [27, -33], [18, -34], [14, -22],
    [12, -8], [8, 4], [-2, 5], [-10, 6], [-17, 15],
  ],
  // Madagascar
  [
    [44, -24], [47, -25], [50, -15], [48, -13], [44, -20], [44, -24],
  ],
  // Asia
  [
    [27, 41], [35, 42], [43, 46], [58, 56], [54, 68], [72, 72],
    [98, 74], [124, 72], [150, 70], [174, 66], [162, 58], [154, 52],
    [140, 52], [134, 42], [128, 35], [122, 38], [122, 31], [116, 22],
    [108, 20], [109, 12], [103, 2], [100, 14], [96, 17], [90, 22],
    [82, 16], [77, 8], [72, 19], [66, 25], [56, 26], [58, 20],
    [48, 12], [42, 16], [35, 29], [27, 36], [27, 41],
  ],
  // Japan
  [
    [130, 32], [135, 34], [141, 36], [144, 43], [141, 44], [137, 37], [130, 32],
  ],
  // Indonesia hint
  [
    [96, 4], [106, -6], [118, -8], [120, -6], [108, -3], [98, 2], [96, 4],
  ],
  // Australia
  [
    [114, -22], [123, -16], [132, -12], [138, -14], [142, -11], [146, -18],
    [153, -27], [150, -37], [140, -38], [132, -33], [119, -35], [114, -30],
    [114, -22],
  ],
  // New Zealand
  [
    [167, -46], [171, -43], [174, -40], [178, -37], [175, -35], [172, -40], [167, -46],
  ],
  // UK
  [
    [-6, 50], [1, 51], [0, 56], [-5, 58], [-6, 50],
  ],
  // Antarctica
  [
    [-180, -72], [-150, -75], [-115, -73], [-80, -72], [-60, -65], [-35, -74],
    [0, -70], [40, -68], [85, -67], [130, -67], [165, -72], [180, -72],
    [180, -90], [-180, -90], [-180, -72],
  ],
];

interface WorldHub {
  name: string;
  lat: number;
  lon: number;
}

const WORLD_HUBS: WorldHub[] = [
  { name: 'Tokyo', lat: 35.68, lon: 139.69 },
  { name: 'Shanghai', lat: 31.23, lon: 121.47 },
  { name: 'Singapore', lat: 1.35, lon: 103.82 },
  { name: 'Hong Kong', lat: 22.32, lon: 114.17 },
  { name: 'Seoul', lat: 37.56, lon: 126.97 },
  { name: 'Mumbai', lat: 19.07, lon: 72.88 },
  { name: 'Dubai', lat: 25.2, lon: 55.27 },
  { name: 'London', lat: 51.51, lon: -0.13 },
  { name: 'Paris', lat: 48.86, lon: 2.35 },
  { name: 'Frankfurt', lat: 50.11, lon: 8.68 },
  { name: 'Cairo', lat: 30.04, lon: 31.24 },
  { name: 'Cape Town', lat: -33.92, lon: 18.42 },
  { name: 'New York', lat: 40.71, lon: -74.01 },
  { name: 'Toronto', lat: 43.65, lon: -79.38 },
  { name: 'San Francisco', lat: 37.77, lon: -122.42 },
  { name: 'Los Angeles', lat: 34.05, lon: -118.24 },
  { name: 'São Paulo', lat: -23.55, lon: -46.63 },
  { name: 'Sydney', lat: -33.87, lon: 151.21 },
];

// 36 elegant global great-circle route pairs
const ROUTE_PAIRS: Array<[number, number]> = [
  [0, 14], [0, 1], [0, 2], [0, 7], [0, 17], [0, 4],
  [1, 14], [1, 7], [1, 2], [1, 6], [1, 17], [1, 9],
  [2, 17], [2, 6], [2, 7], [2, 5], [2, 3], [3, 15],
  [3, 7], [4, 15], [5, 6], [5, 7], [6, 7], [6, 10],
  [6, 11], [6, 17], [7, 12], [7, 13], [7, 11], [7, 16],
  [8, 12], [8, 16], [9, 12], [10, 11], [12, 16], [12, 14],
];

function createEarthCanvasTexture(): THREE.CanvasTexture {
  const W = 1024;
  const H = 512;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  // Deep midnight ocean gradient
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, '#071321');
  grad.addColorStop(0.25, '#050c17');
  grad.addColorStop(0.5, '#06111f');
  grad.addColorStop(0.75, '#050c17');
  grad.addColorStop(1, '#071424');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Subtle lat/lon graticule lines
  ctx.lineWidth = 1;
  for (let lat = -60; lat <= 60; lat += 30) {
    const y = ((90 - lat) / 180) * H;
    ctx.strokeStyle = lat === 0 ? 'rgba(62, 180, 212, 0.22)' : 'rgba(62, 140, 185, 0.1)';
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  for (let lon = -180; lon <= 180; lon += 30) {
    const x = ((lon + 180) / 360) * W;
    ctx.strokeStyle = lon === 0 ? 'rgba(62, 180, 212, 0.18)' : 'rgba(62, 140, 185, 0.08)';
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }

  const tracePoly = (poly: Array<[number, number]>) => {
    ctx.beginPath();
    for (let i = 0; i < poly.length; i++) {
      const [lon, lat] = poly[i];
      const x = ((lon + 180) / 360) * W;
      const y = ((90 - lat) / 180) * H;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  };

  // Faint slate land fills
  for (const poly of CONTINENTS) {
    tracePoly(poly);
    ctx.fillStyle = '#0f2033';
    ctx.fill();
  }

  // Outer soft glowing coastline halo
  ctx.lineJoin = 'round';
  for (const poly of CONTINENTS) {
    tracePoly(poly);
    ctx.strokeStyle = 'rgba(42, 212, 232, 0.22)';
    ctx.lineWidth = 4.5;
    ctx.stroke();
  }

  // Crisp glowing teal-blue coastlines
  for (const poly of CONTINENTS) {
    tracePoly(poly);
    ctx.strokeStyle = 'rgba(84, 224, 245, 0.72)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// Analytical planetary wind field (Hadley / Ferrel / Polar + Rossby waves + cyclones)
function sampleTradeWind(latRad: number, lonRad: number, t: number): [number, number] {
  const latDeg = (latRad * 180) / Math.PI;
  const absLat = Math.abs(latDeg);

  // Zonal flow (east-west): easterlies near equator, strong westerlies mid-latitudes, polar easterlies
  let u = 0;
  if (absLat < 30) {
    u = -1.15 * Math.cos(((absLat - 10) / 35) * Math.PI * 0.5);
  } else if (absLat < 62) {
    u = 1.65 * Math.sin(((absLat - 30) / 32) * Math.PI);
  } else {
    u = -0.85 * Math.sin(((absLat - 62) / 28) * Math.PI);
  }

  // Rossby wave perturbation
  const rossby = Math.sin(lonRad * 4.0 - t * 0.18 + latRad * 2.2) * 0.65;
  let v = Math.sin(latRad * 3.0) * -0.18 + rossby * Math.cos(latRad);

  // Swirling cyclone eddies
  const eddies: Array<[number, number, number, number]> = [
    [0.52, -0.75 + t * 0.04, 1.0, 0.34],
    [-0.45, 1.35 - t * 0.03, -1.0, 0.38],
    [0.68, 2.25 + t * 0.025, 1.0, 0.32],
    [-0.72, -1.9 - t * 0.02, -1.0, 0.42],
  ];
  for (const [eLat, eLon, dir, rad] of eddies) {
    let dLon = lonRad - eLon;
    if (dLon > Math.PI) dLon -= Math.PI * 2;
    if (dLon < -Math.PI) dLon += Math.PI * 2;
    const dLat = latRad - eLat;
    const d2 = dLon * dLon + dLat * dLat;
    if (d2 < rad * rad * 2.4) {
      const w = Math.exp(-d2 / (rad * rad * 0.65)) * 1.45 * dir;
      u += -dLat * w * 2.8;
      v += dLon * w * 2.8;
    }
  }

  return [u, v];
}

// Analytical ocean circulation (subtropical gyres, equatorial currents & Antarctic circumpolar)
function sampleOceanCurrent(latRad: number, lonRad: number, t: number): [number, number] {
  const latDeg = (latRad * 180) / Math.PI;
  let u = 0;
  let v = 0;

  // Antarctic circumpolar flow
  if (latDeg < -44) {
    u = 1.55 + Math.sin(lonRad * 3.0 + t * 0.12) * 0.25;
    v = Math.sin(lonRad * 5.0) * 0.22;
    return [u, v];
  }

  // Equatorial westward drift
  if (Math.abs(latDeg) < 12) {
    u = -1.25 * Math.cos((latDeg / 12) * Math.PI * 0.5);
    v = Math.sin(lonRad * 3.0 - t * 0.15) * 0.15;
    return [u, v];
  }

  // 5 major subtropical gyre centers [latRad, lonRad, sign, strength]
  const gyres: Array<[number, number, number, number]> = [
    [0.52, -0.78, -1, 1.35], // North Atlantic
    [0.54, 2.75, -1, 1.4],   // North Pacific
    [-0.48, -0.35, 1, 1.2],  // South Atlantic
    [-0.5, 1.45, 1, 1.15],   // Indian Ocean
    [-0.52, -2.35, 1, 1.35], // South Pacific
  ];
  for (const [gLat, gLon, dir, str] of gyres) {
    let dLon = lonRad - gLon;
    if (dLon > Math.PI) dLon -= Math.PI * 2;
    if (dLon < -Math.PI) dLon += Math.PI * 2;
    const dLat = (latRad - gLat) * 1.3;
    const d2 = dLon * dLon + dLat * dLat;
    const f = Math.exp(-d2 / 0.55) * str * dir;
    u += dLat * f * 2.1;
    v += -dLon * f * 2.1;
  }

  return [u, v];
}

// Color ramp from deep cerulean -> aqua -> seafoam -> soft amber (wind) or indigo -> teal -> mint (ocean)
function writeFlowColor(
  speedNorm: number,
  preset: FlowPreset,
  out: [number, number, number]
): void {
  const s = Math.max(0, Math.min(1, speedNorm));
  if (preset === 'ocean-currents') {
    if (s < 0.45) {
      const k = s / 0.45;
      out[0] = 0.14 + k * 0.04;
      out[1] = 0.24 + k * 0.46;
      out[2] = 0.85 + k * 0.12;
    } else {
      const k = (s - 0.45) / 0.55;
      out[0] = 0.18 + k * 0.34;
      out[1] = 0.7 + k * 0.28;
      out[2] = 0.97 - k * 0.14;
    }
  } else {
    if (s < 0.38) {
      const k = s / 0.38;
      out[0] = 0.12 + k * 0.1;
      out[1] = 0.45 + k * 0.38;
      out[2] = 0.95 - k * 0.05;
    } else if (s < 0.74) {
      const k = (s - 0.38) / 0.36;
      out[0] = 0.22 + k * 0.32;
      out[1] = 0.83 + k * 0.12;
      out[2] = 0.9 - k * 0.25;
    } else {
      const k = (s - 0.74) / 0.26;
      out[0] = 0.54 + k * 0.44;
      out[1] = 0.95 - k * 0.14;
      out[2] = 0.65 - k * 0.36;
    }
  }
}

const FlowGlobe = forwardRef<SceneHandle, SceneProps>(
  function FlowGlobe({ values, paused, muted, onCanvasThemeChange }, ref) {
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);

    const stateRef = useRef({
      preset: (
        values.preset === 'great-circles' || values.preset === 'ocean-currents'
          ? values.preset
          : 'trade-winds'
      ) as FlowPreset,
      flowSpeed: typeof values.flowSpeed === 'number' ? values.flowSpeed : 1.0,
      density: typeof values.density === 'number' ? values.density : 0.85,
      autoSpin: typeof values.autoSpin === 'boolean' ? values.autoSpin : true,
      paused,
      muted,
    });

    const resetFnRef = useRef<(() => void) | null>(null);
    const captureFnRef = useRef<(() => string | null) | null>(null);
    const kickLoopRef = useRef<(() => void) | null>(null);

    useEffect(() => {
      onCanvasThemeChange?.('dark');
    }, [onCanvasThemeChange]);

    useEffect(() => {
      stateRef.current.preset =
        values.preset === 'great-circles' || values.preset === 'ocean-currents'
          ? values.preset
          : 'trade-winds';
      stateRef.current.flowSpeed = typeof values.flowSpeed === 'number' ? values.flowSpeed : 1.0;
      stateRef.current.density = typeof values.density === 'number' ? values.density : 0.85;
      stateRef.current.autoSpin = typeof values.autoSpin === 'boolean' ? values.autoSpin : true;
    }, [values.preset, values.flowSpeed, values.density, values.autoSpin]);

    useEffect(() => {
      stateRef.current.paused = paused;
      if (!paused) kickLoopRef.current?.();
    }, [paused]);

    useEffect(() => {
      stateRef.current.muted = muted;
    }, [muted]);

    useImperativeHandle(ref, () => ({
      reset: () => resetFnRef.current?.(),
      setPaused: (p: boolean) => {
        stateRef.current.paused = p;
        if (!p) kickLoopRef.current?.();
      },
      setMuted: (m: boolean) => {
        stateRef.current.muted = m;
      },
      captureFrame: () => captureFnRef.current?.() ?? null,
    }));

    useEffect(() => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;

      const renderer = createDioramaRenderer(canvas, {
        alpha: false,
        shadows: false,
        exposure: 1.15,
      });

      const scene = new THREE.Scene();
      scene.background = new THREE.Color('#05070d');

      const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 120);
      camera.position.copy(DEFAULT_CAM_POS);

      const controls = new OrbitControls(camera, canvas);
      controls.enableDamping = true;
      controls.dampingFactor = 0.06;
      controls.target.copy(DEFAULT_CAM_TARGET);
      controls.minDistance = 3.85;
      controls.maxDistance = 14;
      controls.enablePan = false;
      controls.update();

      // Subtle lighting
      const hemi = new THREE.HemisphereLight('#8cc8f5', '#081224', 0.9);
      scene.add(hemi);
      const keyLight = new THREE.DirectionalLight('#b5e4ff', 1.4);
      keyLight.position.set(8, 6, 8);
      scene.add(keyLight);

      // === Cosmic Starfield Points ===
      const STAR_COUNT = 950;
      const starPositions = new Float32Array(STAR_COUNT * 3);
      let sSeed = 7717;
      const sRand = () => {
        sSeed = (sSeed * 48271) % 2147483647;
        return (sSeed - 1) / 2147483646;
      };
      for (let i = 0; i < STAR_COUNT; i++) {
        const r = 18 + sRand() * 28;
        const th = Math.acos(2 * sRand() - 1);
        const ph = sRand() * Math.PI * 2;
        starPositions[i * 3] = r * Math.sin(th) * Math.cos(ph);
        starPositions[i * 3 + 1] = r * Math.cos(th);
        starPositions[i * 3 + 2] = r * Math.sin(th) * Math.sin(ph);
      }
      const starGeo = new THREE.BufferGeometry();
      starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
      const starMat = new THREE.PointsMaterial({
        color: '#9fc8ff',
        size: 0.09,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      });
      const stars = new THREE.Points(starGeo, starMat);
      scene.add(stars);

      const globeGroup = new THREE.Group();
      scene.add(globeGroup);

      // === Stylized Dark Earth Sphere ===
      const earthTex = createEarthCanvasTexture();
      const earthMat = new THREE.MeshStandardMaterial({
        map: earthTex,
        emissiveMap: earthTex,
        emissive: '#3ac8e0',
        emissiveIntensity: 0.38,
        roughness: 0.85,
        metalness: 0.12,
      });
      const earthMesh = new THREE.Mesh(
        new THREE.SphereGeometry(GLOBE_RADIUS, 72, 48),
        earthMat
      );
      globeGroup.add(earthMesh);

      // Inner Fresnel front atmospheric rim sheen
      const rimFrontMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: `
          varying vec3 vNormal;
          varying vec3 vView;
          void main() {
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            vNormal = normalize(normalMatrix * normal);
            vView = normalize(-mv.xyz);
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: `
          varying vec3 vNormal;
          varying vec3 vView;
          void main() {
            float rim = pow(clamp(1.0 - max(dot(vNormal, vView), 0.0), 0.0, 1.0), 3.4);
            vec3 col = mix(vec3(0.08, 0.45, 0.92), vec3(0.32, 0.92, 0.98), rim);
            gl_FragColor = vec4(col, rim * 0.65);
          }
        `,
      });
      const rimFront = new THREE.Mesh(
        new THREE.SphereGeometry(GLOBE_RADIUS * 1.008, 56, 40),
        rimFrontMat
      );
      globeGroup.add(rimFront);

      // Outer atmospheric back-side corona halo
      const haloMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.BackSide,
        vertexShader: `
          varying vec3 vNormal;
          varying vec3 vView;
          void main() {
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            vNormal = normalize(normalMatrix * normal);
            vView = normalize(-mv.xyz);
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: `
          varying vec3 vNormal;
          varying vec3 vView;
          void main() {
            float intensity = pow(clamp(0.72 + dot(vNormal, vView), 0.0, 1.0), 3.0);
            gl_FragColor = vec4(0.14, 0.62, 0.98, intensity * 0.52);
          }
        `,
      });
      const halo = new THREE.Mesh(
        new THREE.SphereGeometry(GLOBE_RADIUS * 1.18, 48, 36),
        haloMat
      );
      globeGroup.add(halo);

      // === 3,600 Animated Spherical Flow Streamline Particles (LineSegments) ===
      const pLat = new Float32Array(MAX_PARTICLES);
      const pLon = new Float32Array(MAX_PARTICLES);
      const pAge = new Float32Array(MAX_PARTICLES);
      const pMaxAge = new Float32Array(MAX_PARTICLES);

      const linePos = new Float32Array(MAX_PARTICLES * 2 * 3);
      const lineCol = new Float32Array(MAX_PARTICLES * 2 * 3);

      let pSeed = 20261;
      const pRand = () => {
        pSeed = (pSeed * 16807) % 2147483647;
        return (pSeed - 1) / 2147483646;
      };

      const respawnParticle = (i: number) => {
        // Uniform area distribution on sphere
        const z = 2 * pRand() - 1;
        const lat = Math.asin(Math.max(-0.98, Math.min(0.98, z)));
        const lon = (pRand() * 2 - 1) * Math.PI;
        pLat[i] = lat;
        pLon[i] = lon;
        pAge[i] = 0;
        pMaxAge[i] = 1.6 + pRand() * 2.8;
      };

      for (let i = 0; i < MAX_PARTICLES; i++) {
        respawnParticle(i);
        pAge[i] = pRand() * pMaxAge[i];
      }

      const flowGeo = new THREE.BufferGeometry();
      flowGeo.setAttribute('position', new THREE.BufferAttribute(linePos, 3));
      flowGeo.setAttribute('color', new THREE.BufferAttribute(lineCol, 3));
      const flowMat = new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const flowLines = new THREE.LineSegments(flowGeo, flowMat);
      globeGroup.add(flowLines);

      // === Great-Circle Routes Group (18 world hubs + 36 elevated slerp arcs + light pulses) ===
      const routesGroup = new THREE.Group();
      globeGroup.add(routesGroup);

      // Hub glowing beacons
      const hubPositions = WORLD_HUBS.map((h) =>
        latLonToVec3(h.lat, h.lon, GLOBE_RADIUS * 1.008)
      );
      const hubGeo = new THREE.BufferGeometry().setFromPoints(hubPositions);
      const hubMat = new THREE.PointsMaterial({
        color: '#ffe08f',
        size: 0.11,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const hubPoints = new THREE.Points(hubGeo, hubMat);
      routesGroup.add(hubPoints);

      // Precompute 36 elevated great-circle curves
      const ARC_SAMPLES = 48;
      const arcCurves: THREE.Vector3[][] = [];
      const arcLineMat = new THREE.LineBasicMaterial({
        color: '#2dd4e8',
        transparent: true,
        opacity: 0.28,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const tmpA = new THREE.Vector3();
      const tmpB = new THREE.Vector3();
      for (const [iA, iB] of ROUTE_PAIRS) {
        tmpA.copy(hubPositions[iA]).normalize();
        tmpB.copy(hubPositions[iB]).normalize();
        const dot = Math.max(-1, Math.min(1, tmpA.dot(tmpB)));
        const angle = Math.acos(dot);
        const sinAngle = Math.sin(angle);
        const peakLift = 0.14 + (angle / Math.PI) * 0.72;
        const pts: THREE.Vector3[] = [];
        for (let s = 0; s <= ARC_SAMPLES; s++) {
          const u = s / ARC_SAMPLES;
          const p = new THREE.Vector3();
          if (sinAngle < 0.001) {
            p.copy(tmpA).lerp(tmpB, u).normalize();
          } else {
            const wA = Math.sin((1 - u) * angle) / sinAngle;
            const wB = Math.sin(u * angle) / sinAngle;
            p.set(
              tmpA.x * wA + tmpB.x * wB,
              tmpA.y * wA + tmpB.y * wB,
              tmpA.z * wA + tmpB.z * wB
            ).normalize();
          }
          const r = GLOBE_RADIUS * 1.008 + Math.sin(u * Math.PI) * peakLift;
          p.multiplyScalar(r);
          pts.push(p);
        }
        arcCurves.push(pts);
        const geo = new THREE.BufferGeometry().setFromPoints(pts);
        routesGroup.add(new THREE.Line(geo, arcLineMat));
      }

      // Traveling luminous pulses gliding along each great-circle arc (3 pulses per arc)
      const PULSES_PER_ARC = 3;
      const TOTAL_PULSES = arcCurves.length * PULSES_PER_ARC;
      const pulsePos = new Float32Array(TOTAL_PULSES * 2 * 3);
      const pulseCol = new Float32Array(TOTAL_PULSES * 2 * 3);
      const pulsePhase = new Float32Array(TOTAL_PULSES);
      const pulseSpeed = new Float32Array(TOTAL_PULSES);
      for (let i = 0; i < TOTAL_PULSES; i++) {
        pulsePhase[i] = pRand();
        pulseSpeed[i] = 0.18 + pRand() * 0.16;
      }
      const pulseGeo = new THREE.BufferGeometry();
      pulseGeo.setAttribute('position', new THREE.BufferAttribute(pulsePos, 3));
      pulseGeo.setAttribute('color', new THREE.BufferAttribute(pulseCol, 3));
      const pulseMat = new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.98,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const pulseLines = new THREE.LineSegments(pulseGeo, pulseMat);
      routesGroup.add(pulseLines);

      const tmpHead = new THREE.Vector3();
      const tmpTail = new THREE.Vector3();
      const tmpRgb: [number, number, number] = [0, 0, 0];

      const handleResize = () => {
        resizeDioramaRenderer(renderer, camera, container.clientWidth, container.clientHeight);
      };
      const resizeObserver = new ResizeObserver(handleResize);
      resizeObserver.observe(container);
      window.addEventListener('resize', handleResize);
      handleResize();

      // Rotate globe slightly so Asia/Pacific/Europe/Americas look dramatic on entry
      globeGroup.rotation.y = 2.45;
      globeGroup.rotation.x = 0.12;

      let rafId = 0;
      let lastTime = performance.now();
      let simTime = 0;
      let disposed = false;

      const stepFrame = (dt: number) => {
        const { preset, flowSpeed, density, autoSpin } = stateRef.current;
        simTime += dt * flowSpeed;

        if (autoSpin) {
          globeGroup.rotation.y += dt * 0.09;
        }
        stars.rotation.y += dt * 0.008;

        const isRoutes = preset === 'great-circles';
        routesGroup.visible = isRoutes;

        // Keep delicate ambient particle wisps behind great-circle arcs so scene always feels alive
        const activeCount = Math.floor(MAX_PARTICLES * density);
        const posAttr = flowGeo.getAttribute('position') as THREE.BufferAttribute;
        const colAttr = flowGeo.getAttribute('color') as THREE.BufferAttribute;
        const pArr = posAttr.array as Float32Array;
        const cArr = colAttr.array as Float32Array;
        const fieldScale = isRoutes ? 0.25 : 0.92;
        const rStream = GLOBE_RADIUS * 1.016;

        for (let i = 0; i < activeCount; i++) {
          pAge[i] += dt * flowSpeed;
          if (pAge[i] >= pMaxAge[i]) {
            respawnParticle(i);
          }

          const lat = pLat[i];
          const lon = pLon[i];
          const [u, v] =
            preset === 'ocean-currents'
              ? sampleOceanCurrent(lat, lon, simTime)
              : sampleTradeWind(lat, lon, simTime);

          const speed = Math.hypot(u, v);
          const cosLat = Math.max(0.22, Math.cos(lat));
          const stepDt = dt * 0.18 * flowSpeed;

          let nLat = lat + v * stepDt;
          let nLon = lon + (u / cosLat) * stepDt;
          if (nLat > 1.48 || nLat < -1.48) {
            respawnParticle(i);
            nLat = pLat[i];
            nLon = pLon[i];
          }
          if (nLon > Math.PI) nLon -= Math.PI * 2;
          if (nLon < -Math.PI) nLon += Math.PI * 2;
          pLat[i] = nLat;
          pLon[i] = nLon;

          // Velocity-proportional arc length so streamlines always read as sweeping ribbons
          const trailScale = 0.085 * (0.65 + 0.35 * Math.min(2.0, flowSpeed));
          const tailLat = Math.max(-1.52, Math.min(1.52, nLat - v * trailScale));
          const tailLon = nLon - (u / cosLat) * trailScale;

          latLonToVec3((nLat * 180) / Math.PI, (nLon * 180) / Math.PI, rStream, tmpHead);
          latLonToVec3((tailLat * 180) / Math.PI, (tailLon * 180) / Math.PI, rStream, tmpTail);

          const b = i * 6;
          // Tail vertex
          pArr[b] = tmpTail.x;
          pArr[b + 1] = tmpTail.y;
          pArr[b + 2] = tmpTail.z;
          // Head vertex
          pArr[b + 3] = tmpHead.x;
          pArr[b + 4] = tmpHead.y;
          pArr[b + 5] = tmpHead.z;

          const life = pAge[i] / pMaxAge[i];
          const fade = Math.sin(life * Math.PI) * fieldScale;
          writeFlowColor(speed / 2.2, preset, tmpRgb);

          // Dim tail -> bright head
          cArr[b] = tmpRgb[0] * fade * 0.08;
          cArr[b + 1] = tmpRgb[1] * fade * 0.08;
          cArr[b + 2] = tmpRgb[2] * fade * 0.08;

          cArr[b + 3] = tmpRgb[0] * fade;
          cArr[b + 4] = tmpRgb[1] * fade;
          cArr[b + 5] = tmpRgb[2] * fade;
        }
        flowGeo.setDrawRange(0, activeCount * 2);
        posAttr.needsUpdate = true;
        colAttr.needsUpdate = true;

        // Animate traveling light pulses along great-circle arcs
        if (isRoutes) {
          const pPosAttr = pulseGeo.getAttribute('position') as THREE.BufferAttribute;
          const pColAttr = pulseGeo.getAttribute('color') as THREE.BufferAttribute;
          const pp = pPosAttr.array as Float32Array;
          const pc = pColAttr.array as Float32Array;
          const activePulses = Math.floor(TOTAL_PULSES * Math.max(0.35, density));

          for (let i = 0; i < activePulses; i++) {
            const arcIdx = Math.floor(i / PULSES_PER_ARC);
            const curve = arcCurves[arcIdx];
            pulsePhase[i] = (pulsePhase[i] + dt * pulseSpeed[i] * flowSpeed) % 1;
            const uHead = pulsePhase[i];
            const uTail = Math.max(0, uHead - 0.14);

            const idxH = Math.min(ARC_SAMPLES, Math.floor(uHead * ARC_SAMPLES));
            const idxT = Math.min(ARC_SAMPLES, Math.floor(uTail * ARC_SAMPLES));
            const hPt = curve[idxH];
            const tPt = curve[idxT];
            const b = i * 6;
            pp[b] = tPt.x;
            pp[b + 1] = tPt.y;
            pp[b + 2] = tPt.z;
            pp[b + 3] = hPt.x;
            pp[b + 4] = hPt.y;
            pp[b + 5] = hPt.z;

            const env = Math.sin(uHead * Math.PI);
            // Warm gold-amber tail -> luminous white-cyan head
            pc[b] = 0.95 * env * 0.15;
            pc[b + 1] = 0.65 * env * 0.15;
            pc[b + 2] = 0.25 * env * 0.15;
            pc[b + 3] = 0.98 * env;
            pc[b + 4] = 0.94 * env;
            pc[b + 5] = 0.72 * env;
          }
          pulseGeo.setDrawRange(0, activePulses * 2);
          pPosAttr.needsUpdate = true;
          pColAttr.needsUpdate = true;
        }

        controls.update();
        renderer.render(scene, camera);
      };

      const renderLoop = (now: number) => {
        rafId = 0;
        if (disposed || stateRef.current.paused) return;
        const dt = Math.min(0.033, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;
        stepFrame(dt);
        rafId = requestAnimationFrame(renderLoop);
      };

      const kickLoop = () => {
        if (disposed || stateRef.current.paused || rafId !== 0) return;
        lastTime = performance.now();
        rafId = requestAnimationFrame(renderLoop);
      };
      kickLoopRef.current = kickLoop;

      // Pre-warm streamlines so first frame is immediately rich
      for (let w = 0; w < 6; w++) {
        stepFrame(0.016);
      }
      if (!stateRef.current.paused) {
        kickLoop();
      }

      resetFnRef.current = () => {
        camera.position.copy(DEFAULT_CAM_POS);
        controls.target.copy(DEFAULT_CAM_TARGET);
        controls.update();
        globeGroup.rotation.set(0.12, 2.45, 0);
        stepFrame(0.016);
      };

      captureFnRef.current = () => captureRendererFrame(renderer, scene, camera);

      return () => {
        disposed = true;
        if (rafId !== 0) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        resizeObserver.disconnect();
        window.removeEventListener('resize', handleResize);
        controls.dispose();
        earthTex.dispose();
        disposeThreeScene(scene, renderer);
      };
    }, []);

    return (
      <div ref={containerRef} className="relative h-full w-full overflow-hidden">
        <canvas ref={canvasRef} className="block h-full w-full outline-none" />
      </div>
    );
  }
);

export default FlowGlobe;
