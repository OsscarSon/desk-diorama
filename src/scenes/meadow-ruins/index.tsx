import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { createNoise2D } from 'simplex-noise';
import type { SceneHandle, SceneProps } from '../../types/scene';
import {
  captureRendererFrame,
  createDioramaRenderer,
  createGradientBackdropTexture,
  createGrainTexture,
  disposeThreeScene,
  getRealTimeLightingSlot,
  resizeDioramaRenderer,
} from '../../utils/threeHelpers';
import { DioramaSound } from '../../utils/sound';
import { createPBRMaterialMaps } from '../../utils/pbrTextures';
import { createMiniPerson } from '../../utils/miniPeople';
import {
  createMiniOrangeCat,
  getCatHostScene,
  sendCatHome,
  subscribeCatHost,
} from '../../utils/wanderingCat';

type MeadowMode = 'draw-wall' | 'plant' | 'orbit';
type MeadowLighting = 'morning' | 'golden' | 'night';

interface MeadowSettings {
  mode: MeadowMode;
  lighting: MeadowLighting;
  wallHeight: number;
}

interface PopInItem {
  obj: THREE.Object3D;
  targetScale: THREE.Vector3;
  age: number;
  duration: number;
}

interface SheepState {
  group: THREE.Group;
  headGroup: THREE.Group;
  legs: THREE.Mesh[];
  x: number;
  z: number;
  angle: number;
  targetX: number;
  targetZ: number;
  pauseTimer: number;
  walkPhase: number;
  speed: number;
  grazing: boolean;
  scale: number;
  popAge: number;
}

interface HangingLantern {
  pivot: THREE.Group;
  light: THREE.PointLight;
  flameMat: THREE.MeshBasicMaterial;
  phase: number;
}

interface StrokeState {
  active: boolean;
  points: THREE.Vector3[];
  totalLength: number;
  previewGroup: THREE.Group;
}

function createSeededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function createGrassBladeGeometry(): THREE.BufferGeometry {
  const segs = 4;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const height = 0.29;
  const baseWidth = 0.032;

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const w = baseWidth * (1 - t * 0.92);
    const y = t * height;
    const bendZ = t * t * 0.06;
    positions.push(-w, y, bendZ, w, y, bendZ);
    uvs.push(0, t, 1, t);
    if (i < segs) {
      const idx = i * 2;
      indices.push(idx, idx + 1, idx + 2, idx + 1, idx + 3, idx + 2);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function createSoftGlowTexture(innerRgba: string, outerRgba: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, innerRgba);
  grad.addColorStop(1, outerRgba);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function parseSettings(values: SceneProps['values'], globalRealTime?: boolean): MeadowSettings {
  const modeRaw = values.mode;
  const mode: MeadowMode =
    modeRaw === 'draw-wall' || modeRaw === 'plant' || modeRaw === 'orbit' ? modeRaw : 'orbit';

  let lighting: MeadowLighting;
  if (globalRealTime) {
    const slot = getRealTimeLightingSlot();
    lighting = slot === 'morning' ? 'morning' : slot === 'night' ? 'night' : 'golden';
  } else {
    const lightRaw = values.lighting;
    lighting =
      lightRaw === 'morning' || lightRaw === 'golden' || lightRaw === 'night' ? lightRaw : 'golden';
  }

  const wallHeightRaw = typeof values.wallHeight === 'number' ? values.wallHeight : 1.2;
  const wallHeight = Math.max(0.6, Math.min(2.0, wallHeightRaw));

  return { mode, lighting, wallHeight };
}

const MeadowRuinsScene = forwardRef<SceneHandle, SceneProps>(
  ({ values, paused, muted, globalRealTime, onCanvasThemeChange }, ref) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    const settingsRef = useRef<MeadowSettings>(parseSettings(values, globalRealTime));
    const pausedRef = useRef<boolean>(paused);
    const mutedRef = useRef<boolean>(muted);
    const soundRef = useRef<DioramaSound | null>(null);
    const [catToast, setCatToast] = useState<string | null>(null);
    const toastTimerRef = useRef<number | null>(null);
    const mountedRef = useRef<boolean>(true);

    const showCatToast = (msg: string) => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (mountedRef.current) setCatToast(msg);
      toastTimerRef.current = window.setTimeout(() => {
        toastTimerRef.current = null;
        if (mountedRef.current) setCatToast(null);
      }, 3200);
    };

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
        if (toastTimerRef.current !== null) {
          window.clearTimeout(toastTimerRef.current);
          toastTimerRef.current = null;
        }
      };
    }, []);

    const sceneApiRef = useRef<{
      reset: () => void;
      setPaused: (p: boolean) => void;
      setMuted: (m: boolean) => void;
      captureFrame: () => string | null;
      triggerAction: (key: string) => void;
      applyModeAndLighting: () => void;
    } | null>(null);

    useEffect(() => {
      onCanvasThemeChange?.('dark');
    }, [onCanvasThemeChange]);

    useEffect(() => {
      settingsRef.current = parseSettings(values, globalRealTime);
      sceneApiRef.current?.applyModeAndLighting();
    }, [values, globalRealTime]);

    useEffect(() => {
      pausedRef.current = paused;
      sceneApiRef.current?.setPaused(paused);
    }, [paused]);

    useEffect(() => {
      mutedRef.current = muted;
      soundRef.current?.setMuted(muted);
    }, [muted]);

    useImperativeHandle(ref, () => ({
      reset: () => sceneApiRef.current?.reset(),
      setPaused: (p: boolean) => sceneApiRef.current?.setPaused(p),
      setMuted: (m: boolean) => sceneApiRef.current?.setMuted(m),
      captureFrame: () => sceneApiRef.current?.captureFrame() ?? null,
      triggerAction: (key: string) => sceneApiRef.current?.triggerAction(key),
    }));

    useEffect(() => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;

      const sound = new DioramaSound();
      sound.setMuted(mutedRef.current);
      soundRef.current = sound;

      const renderer = createDioramaRenderer(canvas, { alpha: false, shadows: true, exposure: 1.06 });
      const scene = new THREE.Scene();
      const backdropTextures: Record<MeadowLighting, THREE.CanvasTexture> = {
        morning: createGradientBackdropTexture('#89b2d4', '#eef3f5', '#c8dce8'),
        golden: createGradientBackdropTexture('#3a3346', '#e0a978', '#8c6966'),
        night: createGradientBackdropTexture('#0c1222', '#263452', '#172138'),
      };
      scene.background = backdropTextures[settingsRef.current.lighting];
      scene.fog = new THREE.FogExp2('#8c6966', 0.024);

      const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 90);
      const defaultCamPos = new THREE.Vector3(7.4, 5.2, 8.2);
      const defaultTarget = new THREE.Vector3(0, 0.55, 0);
      camera.position.copy(defaultCamPos);

      const controls = new OrbitControls(camera, canvas);
      controls.target.copy(defaultTarget);
      controls.enableDamping = true;
      controls.dampingFactor = 0.06;
      controls.minDistance = 4.2;
      controls.maxDistance = 19.0;
      controls.maxPolarAngle = Math.PI * 0.58;
      controls.minPolarAngle = 0.15;
      controls.enablePan = false;
      controls.update();

      const onContextMenu = (e: MouseEvent) => e.preventDefault();
      canvas.addEventListener('contextmenu', onContextMenu);

      // Lighting rig
      const hemiLight = new THREE.HemisphereLight('#ffe0be', '#3e4a35', 0.85);
      scene.add(hemiLight);

      const sunLight = new THREE.DirectionalLight('#ffc980', 2.4);
      sunLight.position.set(8.2, 6.4, 4.8);
      sunLight.castShadow = true;
      sunLight.shadow.mapSize.set(1024, 1024);
      sunLight.shadow.camera.near = 1;
      sunLight.shadow.camera.far = 28;
      sunLight.shadow.camera.left = -6.2;
      sunLight.shadow.camera.right = 6.2;
      sunLight.shadow.camera.top = 6.2;
      sunLight.shadow.camera.bottom = -6.2;
      sunLight.shadow.bias = -0.0005;
      sunLight.shadow.normalBias = 0.03;
      scene.add(sunLight);

      const rimLight = new THREE.DirectionalLight('#8ca4cf', 0.72);
      rimLight.position.set(-7.2, 4.2, -6.5);
      scene.add(rimLight);

      // Deterministic noise & random
      const islandRadius = 4.55;
      const rand = createSeededRandom(7355608);
      const noise2D = createNoise2D(createSeededRandom(140919));

      const getTerrainHeight = (x: number, z: number): number => {
        const r = Math.hypot(x, z);
        const edgeFade = Math.max(0, Math.min(1, 1 - Math.pow(r / islandRadius, 3.2)));
        const n1 = noise2D(x * 0.24, z * 0.24) * 0.55;
        const n2 = noise2D(x * 0.58 + 12, z * 0.58 - 7) * 0.16;
        // Gentle knoll behind center for starter ruin arch
        const hill = 0.42 * Math.exp(-((x + 0.35) ** 2 + (z + 0.85) ** 2) / 5.2);
        return (n1 + n2 + hill) * edgeFade;
      };

      // Shared procedural textures & materials
      const meadowTex = createGrainTexture(256, '#6e8644', 18);
      meadowTex.repeat.set(4, 4);
      const cobbleMaps = createPBRMaterialMaps('stone-cobble', { repeatX: 2, repeatY: 2 });
      const mossCapMat = new THREE.MeshStandardMaterial({ color: '#5c7f36', roughness: 0.94 });
      const stonePalette = ['#9a968c', '#8b877e', '#aaa498', '#7d7a72', '#958d82'];
      const stoneMats = stonePalette.map(
        (c) =>
          new THREE.MeshStandardMaterial({
            map: cobbleMaps.map,
            normalMap: cobbleMaps.normalMap,
            normalScale: new THREE.Vector2(0.85, 0.85),
            roughnessMap: cobbleMaps.roughnessMap,
            color: c,
            roughness: 1.0,
            metalness: 0.02,
          })
      );
      const ironMat = new THREE.MeshStandardMaterial({ color: '#2b2b2e', roughness: 0.52, metalness: 0.72 });
      const ivyMat = new THREE.MeshStandardMaterial({ color: '#426a33', roughness: 0.86, side: THREE.DoubleSide });
      const pineDarkMat = new THREE.MeshStandardMaterial({ color: '#2f5437', roughness: 0.86 });
      const pineMidMat = new THREE.MeshStandardMaterial({ color: '#3c6841', roughness: 0.84 });
      const birchBarkMat = new THREE.MeshStandardMaterial({ color: '#e5ddd0', roughness: 0.88 });
      const birchLeafGoldMat = new THREE.MeshStandardMaterial({ color: '#d9a441', roughness: 0.78 });
      const birchLeafOliveMat = new THREE.MeshStandardMaterial({ color: '#b59a3e', roughness: 0.8 });
      const darkTrunkMat = new THREE.MeshStandardMaterial({ color: '#5e4430', roughness: 0.92 });
      const woolMat = new THREE.MeshStandardMaterial({ color: '#f3eee4', roughness: 0.96 });
      const sheepFaceMat = new THREE.MeshStandardMaterial({ color: '#3b3733', roughness: 0.82 });

      // Island terrain mesh (top surface)
      const rings = 20;
      const segs = 56;
      const tPos: number[] = [0, getTerrainHeight(0, 0), 0];
      const tUv: number[] = [0.5, 0.5];
      const tCol: number[] = [];
      const grassLow = new THREE.Color('#4f6b30');
      const grassMid = new THREE.Color('#708a42');
      const grassHigh = new THREE.Color('#8c9e4c');
      const tmpColor = new THREE.Color();

      const setGrassColor = (y: number, r: number) => {
        const norm = Math.max(0, Math.min(1, (y + 0.15) / 0.85));
        if (norm < 0.5) tmpColor.lerpColors(grassLow, grassMid, norm * 2);
        else tmpColor.lerpColors(grassMid, grassHigh, (norm - 0.5) * 2);
        // Slightly mossier olive rim
        const edge = Math.max(0, (r - (islandRadius - 0.55)) / 0.55);
        tmpColor.lerp(grassLow, edge * 0.45);
        tCol.push(tmpColor.r, tmpColor.g, tmpColor.b);
      };

      setGrassColor(getTerrainHeight(0, 0), 0);
      for (let ri = 1; ri <= rings; ri++) {
        const rad = (ri / rings) * islandRadius;
        for (let ai = 0; ai < segs; ai++) {
          const theta = (ai / segs) * Math.PI * 2;
          const x = Math.cos(theta) * rad;
          const z = Math.sin(theta) * rad;
          const y = getTerrainHeight(x, z);
          tPos.push(x, y, z);
          tUv.push(0.5 + x / (islandRadius * 2), 0.5 + z / (islandRadius * 2));
          setGrassColor(y, rad);
        }
      }

      const tIdx: number[] = [];
      for (let ai = 0; ai < segs; ai++) {
        const next = (ai + 1) % segs;
        tIdx.push(0, 1 + next, 1 + ai);
      }
      for (let ri = 1; ri < rings; ri++) {
        const r0 = 1 + (ri - 1) * segs;
        const r1 = 1 + ri * segs;
        for (let ai = 0; ai < segs; ai++) {
          const next = (ai + 1) % segs;
          tIdx.push(r0 + ai, r0 + next, r1 + next);
          tIdx.push(r0 + ai, r1 + next, r1 + ai);
        }
      }

      const terrainGeom = new THREE.BufferGeometry();
      terrainGeom.setAttribute('position', new THREE.Float32BufferAttribute(tPos, 3));
      terrainGeom.setAttribute('uv', new THREE.Float32BufferAttribute(tUv, 2));
      terrainGeom.setAttribute('color', new THREE.Float32BufferAttribute(tCol, 3));
      terrainGeom.setIndex(tIdx);
      terrainGeom.computeVertexNormals();

      const terrainMesh = new THREE.Mesh(
        terrainGeom,
        new THREE.MeshStandardMaterial({
          map: meadowTex,
          vertexColors: true,
          roughness: 0.94,
          metalness: 0.0,
        })
      );
      terrainMesh.receiveShadow = true;
      terrainMesh.castShadow = true;
      scene.add(terrainMesh);

      // Smooth rocky cliffside floating-island underside
      const cliffRings = 7;
      const cPos: number[] = [];
      const cCol: number[] = [];
      const dirtColor = new THREE.Color('#6b5239');
      const rockMid = new THREE.Color('#68635b');
      const rockDeep = new THREE.Color('#474540');

      for (let ci = 0; ci <= cliffRings; ci++) {
        const t = ci / cliffRings;
        const baseR = islandRadius * (ci === 0 ? 1.0 : Math.pow(1 - t, 0.72));
        const baseY = ci === 0 ? 0.0 : -Math.pow(t, 0.85) * 2.55;
        for (let ai = 0; ai < segs; ai++) {
          const theta = (ai / segs) * Math.PI * 2;
          const crag = ci === 0 || ci === cliffRings ? 0 : noise2D(Math.cos(theta) * 2.4 + ci, Math.sin(theta) * 2.4) * 0.28;
          const r = Math.max(0.01, baseR + crag);
          const x = Math.cos(theta) * r;
          const z = Math.sin(theta) * r;
          const y = ci === 0 ? getTerrainHeight(x, z) - 0.01 : baseY + crag * 0.22;
          cPos.push(x, y, z);

          if (t < 0.24) tmpColor.lerpColors(dirtColor, rockMid, t / 0.24);
          else tmpColor.lerpColors(rockMid, rockDeep, (t - 0.24) / 0.76);
          cCol.push(tmpColor.r, tmpColor.g, tmpColor.b);
        }
      }

      const cIdx: number[] = [];
      for (let ci = 0; ci < cliffRings; ci++) {
        const r0 = ci * segs;
        const r1 = (ci + 1) * segs;
        for (let ai = 0; ai < segs; ai++) {
          const next = (ai + 1) % segs;
          cIdx.push(r0 + ai, r0 + next, r1 + next);
          cIdx.push(r0 + ai, r1 + next, r1 + ai);
        }
      }

      const cliffGeom = new THREE.BufferGeometry();
      cliffGeom.setAttribute('position', new THREE.Float32BufferAttribute(cPos, 3));
      cliffGeom.setAttribute('color', new THREE.Float32BufferAttribute(cCol, 3));
      cliffGeom.setIndex(cIdx);
      cliffGeom.computeVertexNormals();

      const cliffMesh = new THREE.Mesh(
        cliffGeom,
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.92,
          flatShading: true,
        })
      );
      cliffMesh.castShadow = true;
      cliffGeom.computeBoundingSphere();
      scene.add(cliffMesh);

      // Mossy cobblestone rim ring around island perimeter
      const rimStoneGeom = new THREE.DodecahedronGeometry(0.24, 0);
      const rimCount = 58;
      const rimStones = new THREE.InstancedMesh(rimStoneGeom, stoneMats[1], rimCount);
      rimStones.receiveShadow = true;
      rimStones.castShadow = true;
      const dummy = new THREE.Object3D();
      for (let i = 0; i < rimCount; i++) {
        const a = (i / rimCount) * Math.PI * 2 + (rand() - 0.5) * 0.04;
        const r = islandRadius - 0.08 + (rand() - 0.5) * 0.09;
        const rx = Math.cos(a) * r;
        const rz = Math.sin(a) * r;
        dummy.position.set(rx, getTerrainHeight(rx, rz) - 0.02, rz);
        dummy.rotation.set(rand() * 0.4, a + rand() * 0.5, rand() * 0.4);
        dummy.scale.set(1.25 + rand() * 0.5, 0.55 + rand() * 0.35, 0.85 + rand() * 0.4);
        dummy.updateMatrix();
        rimStones.setMatrixAt(i, dummy.matrix);
        rimStones.setColorAt(i, new THREE.Color(stonePalette[i % stonePalette.length]));
      }
      rimStones.instanceMatrix.needsUpdate = true;
      if (rimStones.instanceColor) rimStones.instanceColor.needsUpdate = true;
      scene.add(rimStones);

      // InstancedMesh of 720 gently swaying grass blades with custom ShaderMaterial wind
      const bladeCount = 720;
      const bladeGeom = createGrassBladeGeometry();
      const grassUniforms = {
        uTime: { value: 0 },
        uWind: { value: 1.0 },
        uLightColor: { value: new THREE.Color('#ffd392') },
        uAmbientColor: { value: new THREE.Color('#6a7b4f') },
      };
      const grassMat = new THREE.ShaderMaterial({
        uniforms: grassUniforms,
        side: THREE.DoubleSide,
        vertexShader: /* glsl */ `
          uniform float uTime;
          uniform float uWind;
          varying vec2 vUv;
          varying vec3 vColor;
          void main() {
            vUv = uv;
            vColor = instanceColor;
            vec3 pos = position;
            vec4 origin = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
            float phase = origin.x * 1.15 + origin.z * 0.95;
            float gust = sin(uTime * 1.7 + phase) * 0.065 + sin(uTime * 2.9 + phase * 1.8) * 0.024;
            pos.x += gust * uv.y * uv.y * uWind;
            pos.z += gust * 0.55 * uv.y * uv.y * uWind;
            vec4 worldPos = instanceMatrix * vec4(pos, 1.0);
            gl_Position = projectionMatrix * viewMatrix * worldPos;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uLightColor;
          uniform vec3 uAmbientColor;
          varying vec2 vUv;
          varying vec3 vColor;
          void main() {
            vec3 shade = mix(uAmbientColor * 0.72, uLightColor * 1.08, vUv.y * 0.8 + 0.12);
            gl_FragColor = vec4(vColor * shade, 1.0);
          }
        `,
      });
      const grassMesh = new THREE.InstancedMesh(bladeGeom, grassMat, bladeCount);
      const bladePalette = ['#5e8234', '#72943f', '#4e6f2c', '#85a149', '#678939'];
      for (let i = 0; i < bladeCount; i++) {
        const r = Math.sqrt(rand()) * (islandRadius - 0.36);
        const a = rand() * Math.PI * 2;
        const gx = Math.cos(a) * r;
        const gz = Math.sin(a) * r;
        dummy.position.set(gx, getTerrainHeight(gx, gz) - 0.02, gz);
        dummy.rotation.set((rand() - 0.5) * 0.25, rand() * Math.PI * 2, (rand() - 0.5) * 0.25);
        const sc = 0.65 + rand() * 1.15;
        dummy.scale.set(0.85 + rand() * 0.4, sc, 1);
        dummy.updateMatrix();
        grassMesh.setMatrixAt(i, dummy.matrix);
        grassMesh.setColorAt(i, new THREE.Color(bladePalette[i % bladePalette.length]));
      }
      grassMesh.instanceMatrix.needsUpdate = true;
      if (grassMesh.instanceColor) grassMesh.instanceColor.needsUpdate = true;
      scene.add(grassMesh);

      // Groups for starter & user-created content
      const popInItems: PopInItem[] = [];
      const lanterns: HangingLantern[] = [];
      const foliageGroup = new THREE.Group();
      const userWallsGroup = new THREE.Group();
      const sheepGroupRoot = new THREE.Group();
      scene.add(foliageGroup, userWallsGroup, sheepGroupRoot);

      const flowerColors = ['#f6d658', '#f5f2ea', '#b29ee0', '#eab4c4'];

      const spawnWildflowerCluster = (cx: number, cz: number, count = 6, animate = false) => {
        const group = new THREE.Group();
        const baseY = getTerrainHeight(cx, cz);
        group.position.set(cx, baseY, cz);
        const stemMat = new THREE.MeshStandardMaterial({ color: '#4d7332', roughness: 0.9 });
        const centerMat = new THREE.MeshStandardMaterial({ color: '#e5a938', roughness: 0.7 });

        for (let i = 0; i < count; i++) {
          const ox = (rand() - 0.5) * 0.55;
          const oz = (rand() - 0.5) * 0.55;
          const dy = getTerrainHeight(cx + ox, cz + oz) - baseY;
          const h = 0.14 + rand() * 0.12;
          const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.01, h, 5), stemMat);
          stem.position.set(ox, dy + h / 2, oz);
          group.add(stem);

          const col = flowerColors[Math.floor(rand() * flowerColors.length)];
          const bloom = new THREE.Mesh(
            new THREE.SphereGeometry(0.045 + rand() * 0.015, 7, 6),
            new THREE.MeshStandardMaterial({ color: col, roughness: 0.65 })
          );
          bloom.position.set(ox, dy + h, oz);
          bloom.scale.y = 0.6;
          group.add(bloom);

          if (col === '#f5f2ea') {
            const dot = new THREE.Mesh(new THREE.SphereGeometry(0.02, 6, 6), centerMat);
            dot.position.set(ox, dy + h + 0.015, oz);
            group.add(dot);
          }
        }
        foliageGroup.add(group);
        if (animate) {
          const target = group.scale.clone();
          group.scale.set(0.01, 0.01, 0.01);
          popInItems.push({ obj: group, targetScale: target, age: 0, duration: 0.42 });
        }
      };

      const spawnTree = (x: number, z: number, kind: 'pine' | 'birch', scale = 1.0, animate = false) => {
        const tree = new THREE.Group();
        tree.position.set(x, getTerrainHeight(x, z) - 0.04, z);
        tree.rotation.y = rand() * Math.PI * 2;
        tree.scale.setScalar(scale);

        if (kind === 'pine') {
          const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.12, 0.72, 7), darkTrunkMat);
          trunk.position.y = 0.36;
          trunk.castShadow = true;
          tree.add(trunk);

          const tiers = [
            { y: 0.92, r: 0.68, h: 0.88, m: pineDarkMat },
            { y: 1.48, r: 0.54, h: 0.82, m: pineMidMat },
            { y: 2.0, r: 0.38, h: 0.72, m: pineDarkMat },
          ];
          for (const t of tiers) {
            const cone = new THREE.Mesh(new THREE.ConeGeometry(t.r, t.h, 8), t.m);
            cone.position.y = t.y;
            cone.castShadow = true;
            cone.receiveShadow = true;
            tree.add(cone);
          }
        } else {
          // Golden birch tree
          const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.082, 1.32, 7), birchBarkMat);
          trunk.position.y = 0.66;
          trunk.rotation.z = (rand() - 0.5) * 0.08;
          trunk.castShadow = true;
          tree.add(trunk);

          // Tiny dark horizontal birch bark flecks
          const fleckMat = new THREE.MeshStandardMaterial({ color: '#423b34', roughness: 0.9 });
          for (let i = 0; i < 4; i++) {
            const fleck = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.024, 0.04), fleckMat);
            fleck.position.set(0, 0.32 + i * 0.24, 0.048);
            fleck.rotation.y = i * 1.4;
            tree.add(fleck);
          }

          const puffs: Array<[number, number, number, number]> = [
            [0, 1.56, 0, 0.54],
            [-0.28, 1.34, 0.14, 0.36],
            [0.26, 1.38, -0.14, 0.38],
            [0.08, 1.88, 0.12, 0.34],
            [-0.14, 1.72, -0.18, 0.32],
          ];
          puffs.forEach(([px, py, pz, pr], idx) => {
            const puff = new THREE.Mesh(
              new THREE.IcosahedronGeometry(pr, 1),
              idx % 2 === 0 ? birchLeafGoldMat : birchLeafOliveMat
            );
            puff.position.set(px, py, pz);
            puff.scale.y = 0.85;
            puff.castShadow = true;
            puff.receiveShadow = true;
            tree.add(puff);
          });
        }

        foliageGroup.add(tree);
        if (animate) {
          const target = tree.scale.clone();
          tree.scale.set(0.01, 0.01, 0.01);
          popInItems.push({ obj: tree, targetScale: target, age: 0, duration: 0.48 });
        }
      };

      const createHangingLantern = (parent: THREE.Object3D, pos: THREE.Vector3, phase: number) => {
        const pivot = new THREE.Group();
        pivot.position.copy(pos);
        parent.add(pivot);

        const chain = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.24, 6), ironMat);
        chain.position.y = -0.12;
        pivot.add(chain);

        const roof = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.08, 6), ironMat);
        roof.position.y = -0.26;
        pivot.add(roof);

        const flameMat = new THREE.MeshBasicMaterial({ color: '#ffdfa0' });
        const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.056, 0.15, 6), flameMat);
        glass.position.y = -0.36;
        pivot.add(glass);

        const base = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.06, 0.035, 6), ironMat);
        base.position.y = -0.45;
        pivot.add(base);

        const light = new THREE.PointLight('#ffb75e', 1.9, 5.2, 1.5);
        light.position.y = -0.36;
        pivot.add(light);

        lanterns.push({ pivot, light, flameMat, phase });
      };

      // Build starter mossy stone ruin arch right in the heart of the meadow!
      const starterRuin = new THREE.Group();
      scene.add(starterRuin);

      const buildStoneArch = (
        targetGroup: THREE.Group,
        center: THREE.Vector3,
        rotY: number,
        spanHalf: number,
        archHeight: number,
        includeLantern: boolean,
        animate = false
      ) => {
        const arch = new THREE.Group();
        arch.position.set(center.x, getTerrainHeight(center.x, center.z) - 0.06, center.z);
        arch.rotation.y = rotY;

        const blockDepth = 0.44;
        const pillarW = 0.38;
        const courses = Math.max(3, Math.round(archHeight / 0.26));
        const courseH = archHeight / courses;

        // Left & right stepped pillars
        for (const side of [-1, 1]) {
          for (let c = 0; c < courses; c++) {
            const w = pillarW + (rand() - 0.5) * 0.06;
            const d = blockDepth + (rand() - 0.5) * 0.05;
            const block = new THREE.Mesh(
              new THREE.BoxGeometry(w, courseH * 0.94, d),
              stoneMats[(c + (side > 0 ? 1 : 0)) % stoneMats.length]
            );
            block.position.set(
              side * spanHalf + (rand() - 0.5) * 0.03,
              c * courseH + courseH / 2,
              (rand() - 0.5) * 0.03
            );
            block.castShadow = true;
            block.receiveShadow = true;
            arch.add(block);
          }
        }

        // Curved voussoir archway stones
        const voussoirs = 9;
        for (let i = 0; i < voussoirs; i++) {
          const t = i / (voussoirs - 1);
          const angle = Math.PI * (1 - t);
          const isKeystone = i === Math.floor(voussoirs / 2);
          const vx = Math.cos(angle) * spanHalf;
          const vy = archHeight + Math.sin(angle) * (spanHalf * 0.88);
          const vw = isKeystone ? 0.26 : 0.22;
          const vh = isKeystone ? 0.34 : 0.27;
          const vBlock = new THREE.Mesh(
            new THREE.BoxGeometry(vw, vh, blockDepth + (isKeystone ? 0.05 : 0)),
            stoneMats[i % stoneMats.length]
          );
          vBlock.position.set(vx, vy, 0);
          vBlock.rotation.z = angle - Math.PI / 2;
          vBlock.castShadow = true;
          vBlock.receiveShadow = true;
          arch.add(vBlock);

          // Mossy cap cushions on top shoulder stones
          if (i >= 1 && i <= voussoirs - 2 && rand() < 0.72) {
            const moss = new THREE.Mesh(new THREE.SphereGeometry(0.16, 7, 6), mossCapMat);
            moss.position.set(vx, vy + 0.14, (rand() - 0.5) * 0.08);
            moss.scale.set(1.15, 0.42, 0.95);
            arch.add(moss);
          }
        }

        // Draping ivy vines on shoulder
        for (let v = 0; v < 5; v++) {
          const side = v < 3 ? -1 : 1;
          const len = 0.42 + rand() * 0.58;
          const ivy = new THREE.Mesh(new THREE.BoxGeometry(0.08, len, 0.06), ivyMat);
          ivy.position.set(
            side * (spanHalf - 0.16 + rand() * 0.32),
            archHeight + spanHalf * 0.42 - len / 2,
            blockDepth / 2 + 0.02
          );
          ivy.rotation.z = (rand() - 0.5) * 0.16;
          arch.add(ivy);
        }

        if (includeLantern) {
          createHangingLantern(
            arch,
            new THREE.Vector3(0, archHeight + spanHalf * 0.72, 0),
            rand() * Math.PI * 2
          );
        }

        targetGroup.add(arch);
        if (animate) {
          const target = arch.scale.clone();
          arch.scale.set(0.01, 0.01, 0.01);
          popInItems.push({ obj: arch, targetScale: target, age: 0, duration: 0.42 });
        }
      };

      // Compose starter ruin arch + flanking broken wall stubs
      buildStoneArch(starterRuin, new THREE.Vector3(-0.35, 0, -0.78), 0.28, 0.88, 1.08, true, false);
      // Flanking stepped ruined wing blocks
      const addWingBlocks = (startX: number, startZ: number, dirX: number, dirZ: number, heights: number[]) => {
        heights.forEach((h, idx) => {
          const wx = startX + dirX * idx * 0.36;
          const wz = startZ + dirZ * idx * 0.36;
          const by = getTerrainHeight(wx, wz) - 0.04;
          const wBlock = new THREE.Mesh(
            new THREE.BoxGeometry(0.36, h, 0.38),
            stoneMats[idx % stoneMats.length]
          );
          wBlock.position.set(wx, by + h / 2, wz);
          wBlock.rotation.y = 0.28 + (rand() - 0.5) * 0.12;
          wBlock.castShadow = true;
          wBlock.receiveShadow = true;
          starterRuin.add(wBlock);

          if (rand() < 0.75) {
            const moss = new THREE.Mesh(new THREE.SphereGeometry(0.16, 7, 6), mossCapMat);
            moss.position.set(wx, by + h + 0.01, wz);
            moss.scale.set(1.15, 0.38, 0.95);
            starterRuin.add(moss);
          }
        });
      };
      addWingBlocks(-1.42, -0.46, -0.94, 0.26, [0.92, 0.66, 0.42]);
      addWingBlocks(0.72, -1.08, 0.94, -0.26, [0.82, 0.52, 0.32]);

      // Visiting wandering orange tabby cat gently perched near the starter mossy stone arch
      const wanderingCat = createMiniOrangeCat(0.95);
      const catX = 0.36;
      const catZ = -0.25;
      wanderingCat.group.position.set(catX, getTerrainHeight(catX, catZ) - 0.01, catZ);
      wanderingCat.group.rotation.y = -0.28;
      wanderingCat.group.visible = getCatHostScene() === 'meadow-ruins';
      scene.add(wanderingCat.group);

      // Handcrafted starter trees framing the arch without obscuring front view
      const starterTrees: Array<[number, number, 'pine' | 'birch', number]> = [
        [-2.75, -1.55, 'pine', 1.12],
        [-2.15, -2.55, 'birch', 0.95],
        [-3.25, -0.15, 'birch', 0.88],
        [2.45, -1.95, 'pine', 1.04],
        [3.15, -0.68, 'birch', 1.02],
        [1.95, -2.85, 'pine', 0.86],
        [-0.35, -3.15, 'birch', 0.96],
      ];
      for (const [tx, tz, kind, sc] of starterTrees) {
        spawnTree(tx, tz, kind, sc, false);
      }

      // Starter pastel wildflower clusters across meadow
      const flowerSpots: Array<[number, number]> = [
        [-1.35, 1.35],
        [1.42, 1.12],
        [0.45, 2.15],
        [-2.15, 1.85],
        [2.55, 1.68],
        [0.25, -1.85],
        [-1.85, -1.22],
        [1.62, -0.55],
      ];
      for (const [fx, fz] of flowerSpots) {
        spawnWildflowerCluster(fx, fz, 7, false);
      }

      // Wandering fluffy white sheep!
      const sheepList: SheepState[] = [];
      const spawnSheep = (x?: number, z?: number, animate = true) => {
        if (sheepList.length >= 12) return;
        const anglePos = rand() * Math.PI * 2;
        const dist = 0.8 + rand() * 2.2;
        const sx = x ?? Math.cos(anglePos) * dist;
        const sz = z ?? Math.sin(anglePos) * dist;

        const group = new THREE.Group();
        const scale = 0.88 + rand() * 0.22;
        group.position.set(sx, getTerrainHeight(sx, sz), sz);

        // Fluffy body wool puffs
        const puffCoords: Array<[number, number, number, number]> = [
          [0, 0.29, 0, 0.19],
          [0.11, 0.30, 0.05, 0.14],
          [-0.10, 0.28, -0.06, 0.15],
          [0.02, 0.36, -0.02, 0.13],
          [-0.02, 0.28, 0.11, 0.13],
        ];
        for (const [px, py, pz, pr] of puffCoords) {
          const p = new THREE.Mesh(new THREE.IcosahedronGeometry(pr, 1), woolMat);
          p.position.set(px, py, pz);
          p.castShadow = true;
          p.receiveShadow = true;
          group.add(p);
        }

        // Little tail tuft
        const tail = new THREE.Mesh(new THREE.SphereGeometry(0.065, 7, 6), woolMat);
        tail.position.set(0, 0.29, -0.21);
        group.add(tail);

        // Head group (pivots down smoothly when grazing!)
        const headGroup = new THREE.Group();
        headGroup.position.set(0, 0.33, 0.19);
        const snout = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.13, 0.18), sheepFaceMat);
        snout.position.set(0, -0.01, 0.08);
        snout.castShadow = true;
        headGroup.add(snout);
        const woolCap = new THREE.Mesh(new THREE.SphereGeometry(0.095, 8, 6), woolMat);
        woolCap.position.set(0, 0.06, 0.03);
        headGroup.add(woolCap);
        const earL = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.04, 0.05), sheepFaceMat);
        earL.position.set(-0.09, 0.02, 0.05);
        earL.rotation.z = 0.4;
        headGroup.add(earL);
        const earR = earL.clone();
        earR.position.x = 0.09;
        earR.rotation.z = -0.4;
        headGroup.add(earR);
        group.add(headGroup);

        // 4 stubby legs
        const legs: THREE.Mesh[] = [];
        const legOffsets: Array<[number, number]> = [
          [-0.085, 0.10],
          [0.085, 0.10],
          [-0.085, -0.10],
          [0.085, -0.10],
        ];
        for (const [lx, lz] of legOffsets) {
          const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.024, 0.20, 6), sheepFaceMat);
          leg.position.set(lx, 0.10, lz);
          leg.castShadow = true;
          group.add(leg);
          legs.push(leg);
        }

        if (animate) {
          group.scale.set(0.01, 0.01, 0.01);
        } else {
          group.scale.setScalar(scale);
        }
        sheepGroupRoot.add(group);

        sheepList.push({
          group,
          headGroup,
          legs,
          x: sx,
          z: sz,
          angle: rand() * Math.PI * 2,
          targetX: sx,
          targetZ: sz,
          pauseTimer: 0.4 + rand() * 2.2,
          walkPhase: rand() * Math.PI * 2,
          speed: 0.34 + rand() * 0.2,
          grazing: rand() < 0.45,
          scale,
          popAge: animate ? 0 : 1,
        });
      };

      // Starter 3 adorable sheep
      spawnSheep(-0.82, 0.92, false);
      spawnSheep(1.05, 0.48, false);
      spawnSheep(0.18, 1.85, false);

      // 2 charming miniature figurines grounded via exact getTerrainHeight(x, z)
      const meadowPainter = createMiniPerson({
        id: 'meadow-painter',
        label: 'Meadow Painter',
        pose: 'paint',
        scale: 0.92,
        hat: 'straw-hat',
        outfitColor: '#e6d8be',
        pantsColor: '#586d80',
        prop: 'easel',
      });
      const painterX = -2.05;
      const painterZ = 0.72;
      meadowPainter.group.position.set(painterX, getTerrainHeight(painterX, painterZ), painterZ);
      meadowPainter.group.rotation.y = Math.atan2(-0.35 - painterX, -0.78 - painterZ);
      scene.add(meadowPainter.group);

      const shepherdGirl = createMiniPerson({
        id: 'shepherd-girl',
        label: 'Shepherd Girl',
        pose: 'walk',
        scale: 0.9,
        outfitColor: '#d97a6b',
        hairStyle: 'ponytail',
        scarfColor: '#f5e8cc',
      });
      const shepherdCenterX = 0.25;
      const shepherdCenterZ = 1.55;
      const shepherdRadius = 1.05;
      const sgStartX = shepherdCenterX + shepherdRadius;
      const sgStartZ = shepherdCenterZ;
      shepherdGirl.group.position.set(sgStartX, getTerrainHeight(sgStartX, sgStartZ), sgStartZ);
      shepherdGirl.group.rotation.y = 0;
      scene.add(shepherdGirl.group);

      const meadowPeople = [meadowPainter, shepherdGirl];
      const meadowPeopleIds = ['meadow-painter', 'shepherd-girl'];

      // Night stars & floating fireflies
      const starCount = 140;
      const starPos = new Float32Array(starCount * 3);
      for (let i = 0; i < starCount; i++) {
        const theta = rand() * Math.PI * 2;
        const phi = 0.18 + rand() * 1.1;
        const rad = 22 + rand() * 10;
        starPos[i * 3] = Math.sin(phi) * Math.cos(theta) * rad;
        starPos[i * 3 + 1] = Math.cos(phi) * rad + 2;
        starPos[i * 3 + 2] = Math.sin(phi) * Math.sin(theta) * rad;
      }
      const starGeom = new THREE.BufferGeometry();
      starGeom.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
      const starMat = new THREE.PointsMaterial({
        color: '#eef4ff',
        size: 0.22,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      scene.add(new THREE.Points(starGeom, starMat));

      const fireflyCount = 22;
      const fireflyPos = new Float32Array(fireflyCount * 3);
      const fireflyData = Array.from({ length: fireflyCount }, () => ({
        angle: rand() * Math.PI * 2,
        radius: 0.6 + rand() * 3.1,
        baseY: 0.65 + rand() * 1.45,
        speed: (0.12 + rand() * 0.22) * (rand() < 0.5 ? 1 : -1),
        phase: rand() * Math.PI * 2,
      }));
      const fireflyGeom = new THREE.BufferGeometry();
      fireflyGeom.setAttribute('position', new THREE.BufferAttribute(fireflyPos, 3));
      const fireflyTex = createSoftGlowTexture('rgba(255, 232, 130, 1)', 'rgba(255, 198, 70, 0)');
      const fireflyMat = new THREE.PointsMaterial({
        map: fireflyTex,
        size: 0.26,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      scene.add(new THREE.Points(fireflyGeom, fireflyMat));

      // Wall drawing state
      const stroke: StrokeState = {
        active: false,
        points: [],
        totalLength: 0,
        previewGroup: new THREE.Group(),
      };
      scene.add(stroke.previewGroup);

      const buildCobblestoneWall = (points: THREE.Vector3[], totalLen: number, heightScale: number) => {
        if (points.length < 2) return;
        const wallGroup = new THREE.Group();
        const formArch = totalLen > 2.2 && points.length >= 6;
        const midIdx = Math.floor(points.length / 2);
        const archSkipRange = formArch ? 2 : 0;

        for (let i = 0; i < points.length; i++) {
          const p = points[i];
          const prev = points[Math.max(0, i - 1)];
          const next = points[Math.min(points.length - 1, i + 1)];
          const tx = next.x - prev.x;
          const tz = next.z - prev.z;
          const rotY = Math.atan2(tx, tz);

          if (formArch && Math.abs(i - midIdx) < archSkipRange) {
            continue;
          }

          const by = getTerrainHeight(p.x, p.z) - 0.04;
          const h = (0.58 + rand() * 0.22) * heightScale;
          const courses = Math.max(2, Math.round(h / 0.24));
          const ch = h / courses;

          for (let c = 0; c < courses; c++) {
            const b = new THREE.Mesh(
              new THREE.BoxGeometry(0.32 + (rand() - 0.5) * 0.05, ch * 0.94, 0.36 + (rand() - 0.5) * 0.05),
              stoneMats[(i + c) % stoneMats.length]
            );
            b.position.set(p.x, by + c * ch + ch / 2, p.z);
            b.rotation.y = rotY + (rand() - 0.5) * 0.1;
            b.castShadow = true;
            b.receiveShadow = true;
            wallGroup.add(b);
          }

          if (rand() < 0.7) {
            const moss = new THREE.Mesh(new THREE.SphereGeometry(0.15, 7, 6), mossCapMat);
            moss.position.set(p.x, by + h + 0.02, p.z);
            moss.scale.set(1.15, 0.36, 1.0);
            wallGroup.add(moss);
          }
        }

        if (formArch) {
          const pMid = points[midIdx];
          const pA = points[Math.max(0, midIdx - archSkipRange)];
          const pB = points[Math.min(points.length - 1, midIdx + archSkipRange)];
          const dirAngle = Math.atan2(pB.z - pA.z, pB.x - pA.x);
          const spanHalf = Math.min(0.95, Math.max(0.62, pA.distanceTo(pB) * 0.52));
          buildStoneArch(
            wallGroup,
            new THREE.Vector3(pMid.x, 0, pMid.z),
            -dirAngle,
            spanHalf,
            0.78 * heightScale,
            totalLen > 3.2,
            true
          );
        }

        // Keep GPU load modest
        if (userWallsGroup.children.length >= 16) {
          const oldest = userWallsGroup.children[0];
          userWallsGroup.remove(oldest);
        }

        userWallsGroup.add(wallGroup);
        popInItems.push({
          obj: wallGroup,
          targetScale: new THREE.Vector3(1, 1, 1),
          age: 0,
          duration: 0.35,
        });
        wallGroup.scale.set(1, 0.05, 1);
        sound.playStoneTap();
      };

      const addPreviewStone = (pt: THREE.Vector3) => {
        const preview = new THREE.Mesh(
          new THREE.BoxGeometry(0.30, 0.42 * settingsRef.current.wallHeight, 0.32),
          stoneMats[stroke.points.length % stoneMats.length]
        );
        preview.position.set(pt.x, getTerrainHeight(pt.x, pt.z) + 0.21 * settingsRef.current.wallHeight, pt.z);
        preview.castShadow = true;
        stroke.previewGroup.add(preview);
      };

      const clearPreview = () => {
        while (stroke.previewGroup.children.length > 0) {
          const ch = stroke.previewGroup.children[0];
          stroke.previewGroup.remove(ch);
          if (ch instanceof THREE.Mesh) ch.geometry.dispose();
        }
      };

      // Lighting targets
      const lightingTargets: Record<
        MeadowLighting,
        {
          fogColor: THREE.Color;
          fogDensity: number;
          hemiSky: THREE.Color;
          hemiGround: THREE.Color;
          hemiInt: number;
          sunColor: THREE.Color;
          sunInt: number;
          sunPos: THREE.Vector3;
          rimColor: THREE.Color;
          rimInt: number;
          exposure: number;
          lanternInt: number;
          starOp: number;
          grassLight: THREE.Color;
          grassAmb: THREE.Color;
        }
      > = {
        morning: {
          fogColor: new THREE.Color('#c8dce8'),
          fogDensity: 0.02,
          hemiSky: new THREE.Color('#e8f4ff'),
          hemiGround: new THREE.Color('#5a6b48'),
          hemiInt: 1.05,
          sunColor: new THREE.Color('#fff5e0'),
          sunInt: 2.25,
          sunPos: new THREE.Vector3(6.5, 9.5, 5.2),
          rimColor: new THREE.Color('#a4c6e8'),
          rimInt: 0.65,
          exposure: 1.06,
          lanternInt: 0.25,
          starOp: 0,
          grassLight: new THREE.Color('#fff6db'),
          grassAmb: new THREE.Color('#7a9464'),
        },
        golden: {
          fogColor: new THREE.Color('#8c6966'),
          fogDensity: 0.022,
          hemiSky: new THREE.Color('#ffe0be'),
          hemiGround: new THREE.Color('#3e4a35'),
          hemiInt: 0.85,
          sunColor: new THREE.Color('#ffc980'),
          sunInt: 2.45,
          sunPos: new THREE.Vector3(8.2, 5.8, 4.4),
          rimColor: new THREE.Color('#8ca4cf'),
          rimInt: 0.72,
          exposure: 1.06,
          lanternInt: 1.85,
          starOp: 0,
          grassLight: new THREE.Color('#ffd392'),
          grassAmb: new THREE.Color('#6a7b4f'),
        },
        night: {
          fogColor: new THREE.Color('#172138'),
          fogDensity: 0.026,
          hemiSky: new THREE.Color('#4a6294'),
          hemiGround: new THREE.Color('#1d241f'),
          hemiInt: 0.56,
          sunColor: new THREE.Color('#8ea9d9'),
          sunInt: 0.95,
          sunPos: new THREE.Vector3(-6.2, 8.8, -5.0),
          rimColor: new THREE.Color('#6b88bd'),
          rimInt: 0.85,
          exposure: 0.98,
          lanternInt: 3.4,
          starOp: 0.92,
          grassLight: new THREE.Color('#8aa4d4'),
          grassAmb: new THREE.Color('#32423d'),
        },
      };

      const applyModeAndLighting = () => {
        const s = settingsRef.current;
        scene.background = backdropTextures[s.lighting];

        // Configure OrbitControls so RIGHT-drag ALWAYS orbits in every mode!
        if (s.mode === 'orbit') {
          controls.mouseButtons = {
            LEFT: THREE.MOUSE.ROTATE,
            MIDDLE: THREE.MOUSE.DOLLY,
            RIGHT: THREE.MOUSE.ROTATE,
          };
          canvas.style.cursor = 'grab';
        } else {
          controls.mouseButtons = {
            LEFT: null as unknown as THREE.MOUSE,
            MIDDLE: THREE.MOUSE.DOLLY,
            RIGHT: THREE.MOUSE.ROTATE,
          };
          canvas.style.cursor = s.mode === 'draw-wall' ? 'crosshair' : 'cell';
        }
      };
      applyModeAndLighting();

      // Pointer interactions
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      let downX = 0;
      let downY = 0;

      const getTerrainHit = (e: PointerEvent): THREE.Vector3 | null => {
        const rect = canvas.getBoundingClientRect();
        pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const hits = raycaster.intersectObject(terrainMesh, false);
        if (hits.length === 0) return null;
        const pt = hits[0].point;
        if (Math.hypot(pt.x, pt.z) > islandRadius - 0.38) return null;
        return pt;
      };

      const hitWanderingCat = (e: PointerEvent): boolean => {
        if (!wanderingCat.group.visible) return false;
        const rect = canvas.getBoundingClientRect();
        pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        return raycaster.intersectObject(wanderingCat.group, true).length > 0;
      };

      const findHitMiniPerson = (e: PointerEvent): number => {
        const rect = canvas.getBoundingClientRect();
        pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const hits = raycaster.intersectObjects(
          meadowPeople.map((p) => p.group),
          true
        );
        if (hits.length > 0 && hits[0].object.userData.interactive === 'mini-person') {
          return meadowPeopleIds.indexOf(hits[0].object.userData.personId as string);
        }
        return -1;
      };

      const onPointerDown = (e: PointerEvent) => {
        downX = e.clientX;
        downY = e.clientY;
        if (e.button !== 0) return;
        if (hitWanderingCat(e)) return;
        if (findHitMiniPerson(e) >= 0) return;

        if (settingsRef.current.mode === 'draw-wall') {
          const hit = getTerrainHit(e);
          if (hit) {
            stroke.active = true;
            stroke.points = [hit.clone()];
            stroke.totalLength = 0;
            clearPreview();
            addPreviewStone(hit);
          }
        }
      };

      const onPointerMove = (e: PointerEvent) => {
        if (!stroke.active || settingsRef.current.mode !== 'draw-wall') return;
        const hit = getTerrainHit(e);
        if (!hit) return;
        const last = stroke.points[stroke.points.length - 1];
        const dist = hit.distanceTo(last);
        if (dist >= 0.34) {
          stroke.points.push(hit.clone());
          stroke.totalLength += dist;
          addPreviewStone(hit);
          sound.playStoneTap();
        }
      };

      const onPointerUp = (e: PointerEvent) => {
        if (e.button !== 0) return;

        if (!stroke.active && Math.hypot(e.clientX - downX, e.clientY - downY) <= 7) {
          if (hitWanderingCat(e)) {
            wanderingCat.triggerHappy();
            sound.playCatMeow();
            sendCatHome();
            showCatToast('小橘猫伸了个懒腰，溜回南洋茶室了');
            return;
          }
          const hitPersonIdx = findHitMiniPerson(e);
          if (hitPersonIdx >= 0) {
            meadowPeople[hitPersonIdx].triggerReact();
            sound.playPersonGreet(hitPersonIdx);
            return;
          }
        }

        if (stroke.active) {
          stroke.active = false;
          const pts = [...stroke.points];
          const len = stroke.totalLength;
          clearPreview();
          if (pts.length >= 2) {
            buildCobblestoneWall(pts, len, settingsRef.current.wallHeight);
          }
          stroke.points = [];
          stroke.totalLength = 0;
          return;
        }

        if (settingsRef.current.mode === 'plant') {
          if (Math.hypot(e.clientX - downX, e.clientY - downY) > 7) return;
          const hit = getTerrainHit(e);
          if (hit) {
            if (rand() < 0.62) {
              spawnWildflowerCluster(hit.x, hit.z, 7 + Math.floor(rand() * 4), true);
            } else {
              spawnTree(
                hit.x,
                hit.z,
                rand() < 0.52 ? 'pine' : 'birch',
                0.68 + rand() * 0.48,
                true
              );
            }
            sound.playWoodPop(Math.floor(rand() * 8));
          }
        }
      };

      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('pointermove', onPointerMove);
      canvas.addEventListener('pointerup', onPointerUp);

      // Resize observer
      const handleResize = () => {
        resizeDioramaRenderer(renderer, camera, container.clientWidth, container.clientHeight);
      };
      handleResize();
      const resizeObserver = new ResizeObserver(handleResize);
      resizeObserver.observe(container);

      const unsubscribeCat = subscribeCatHost((host) => {
        wanderingCat.group.visible = host === 'meadow-ruins';
        if (pausedRef.current) renderer.render(scene, camera);
      });

      // Animation loop
      let rafId = 0;
      let lastTime = performance.now();
      let simTime = 0;

      const renderFrame = (dt: number) => {
        simTime += dt;
        if (wanderingCat.group.visible) {
          wanderingCat.update(dt, simTime);
        }
        // Gently wander the Shepherd Girl around the sunny meadow near the sheep
        const walkAngle = simTime * 0.34;
        const sgX = shepherdCenterX + Math.cos(walkAngle) * shepherdRadius;
        const sgZ = shepherdCenterZ + Math.sin(walkAngle) * shepherdRadius;
        shepherdGirl.group.position.set(sgX, getTerrainHeight(sgX, sgZ), sgZ);
        shepherdGirl.group.rotation.y = Math.atan2(-Math.sin(walkAngle), Math.cos(walkAngle));
        for (const p of meadowPeople) {
          p.update(dt, simTime);
        }
        const s = settingsRef.current;
        const lt = lightingTargets[s.lighting];
        const k = 1 - Math.exp(-dt * 3.0);

        // Smooth lighting & fog
        hemiLight.color.lerp(lt.hemiSky, k);
        hemiLight.groundColor.lerp(lt.hemiGround, k);
        hemiLight.intensity += (lt.hemiInt - hemiLight.intensity) * k;
        sunLight.color.lerp(lt.sunColor, k);
        sunLight.intensity += (lt.sunInt - sunLight.intensity) * k;
        sunLight.position.lerp(lt.sunPos, k);
        rimLight.color.lerp(lt.rimColor, k);
        rimLight.intensity += (lt.rimInt - rimLight.intensity) * k;
        renderer.toneMappingExposure += (lt.exposure - renderer.toneMappingExposure) * k;
        if (scene.fog instanceof THREE.FogExp2) {
          scene.fog.color.lerp(lt.fogColor, k);
          scene.fog.density += (lt.fogDensity - scene.fog.density) * k;
        }
        starMat.opacity += (lt.starOp - starMat.opacity) * k;
        fireflyMat.opacity += ((s.lighting === 'night' ? 0.92 : s.lighting === 'golden' ? 0.22 : 0) - fireflyMat.opacity) * k;

        // Grass wind shader uniforms
        grassUniforms.uTime.value = simTime;
        grassUniforms.uLightColor.value.lerp(lt.grassLight, k);
        grassUniforms.uAmbientColor.value.lerp(lt.grassAmb, k);

        // Gently swinging hanging lanterns with subtle flicker
        for (const l of lanterns) {
          l.pivot.rotation.z = Math.sin(simTime * 1.4 + l.phase) * 0.08;
          l.pivot.rotation.x = Math.cos(simTime * 1.05 + l.phase) * 0.05;
          const flicker = 0.92 + Math.sin(simTime * 7.2 + l.phase) * 0.08;
          l.light.intensity += (lt.lanternInt * flicker - l.light.intensity) * k;
        }

        // Fireflies drift over meadow
        if (fireflyMat.opacity > 0.01) {
          const attr = fireflyGeom.getAttribute('position') as THREE.BufferAttribute;
          const arr = attr.array as Float32Array;
          for (let i = 0; i < fireflyCount; i++) {
            const f = fireflyData[i];
            const a = f.angle + simTime * f.speed;
            arr[i * 3] = Math.cos(a) * f.radius;
            arr[i * 3 + 1] = f.baseY + Math.sin(simTime * 1.3 + f.phase) * 0.22;
            arr[i * 3 + 2] = Math.sin(a) * f.radius;
          }
          attr.needsUpdate = true;
        }

        // Pop-in spring animations
        for (let i = popInItems.length - 1; i >= 0; i--) {
          const item = popInItems[i];
          item.age += dt;
          const t = Math.min(1, item.age / item.duration);
          const overshoot = 1 + Math.sin(t * Math.PI) * 0.14 * (1 - t);
          const ease = 1 - Math.pow(1 - t, 3);
          item.obj.scale.set(
            item.targetScale.x * ease * overshoot,
            item.targetScale.y * ease * overshoot,
            item.targetScale.z * ease * overshoot
          );
          if (t >= 1) {
            item.obj.scale.copy(item.targetScale);
            popInItems.splice(i, 1);
          }
        }

        // Wandering fluffy sheep AI & cute bobbing gait
        for (const sh of sheepList) {
          if (sh.popAge < 1) {
            sh.popAge = Math.min(1, sh.popAge + dt * 2.4);
            const ease = 1 - Math.pow(1 - sh.popAge, 3);
            sh.group.scale.setScalar(sh.scale * ease);
          }

          if (sh.pauseTimer > 0) {
            sh.pauseTimer -= dt;
            const targetPitch = sh.grazing ? 0.56 + Math.sin(simTime * 3.2 + sh.walkPhase) * 0.08 : 0;
            sh.headGroup.rotation.x += (targetPitch - sh.headGroup.rotation.x) * (1 - Math.exp(-dt * 4));
            for (const leg of sh.legs) leg.rotation.x *= 0.85;
            if (sh.pauseTimer <= 0) {
              const a = rand() * Math.PI * 2;
              const r = 0.5 + rand() * 2.8;
              sh.targetX = Math.cos(a) * r;
              sh.targetZ = Math.sin(a) * r;
              sh.grazing = false;
            }
          } else {
            const dx = sh.targetX - sh.x;
            const dz = sh.targetZ - sh.z;
            const dist = Math.hypot(dx, dz);
            if (dist < 0.18) {
              sh.pauseTimer = 1.6 + rand() * 3.2;
              sh.grazing = rand() < 0.65;
            } else {
              const desiredAngle = Math.atan2(dx, dz);
              let diff = desiredAngle - sh.angle;
              while (diff > Math.PI) diff -= Math.PI * 2;
              while (diff < -Math.PI) diff += Math.PI * 2;
              sh.angle += diff * Math.min(1, dt * 3.2);
              sh.x += Math.sin(sh.angle) * sh.speed * dt;
              sh.z += Math.cos(sh.angle) * sh.speed * dt;
              sh.walkPhase += dt * 7.5;
              const bob = Math.abs(Math.sin(sh.walkPhase)) * 0.025;
              sh.group.position.set(sh.x, getTerrainHeight(sh.x, sh.z) + bob, sh.z);
              sh.group.rotation.y = sh.angle;
              sh.headGroup.rotation.x += (0 - sh.headGroup.rotation.x) * (1 - Math.exp(-dt * 5));
              sh.legs[0].rotation.x = Math.sin(sh.walkPhase) * 0.38;
              sh.legs[3].rotation.x = Math.sin(sh.walkPhase) * 0.38;
              sh.legs[1].rotation.x = -Math.sin(sh.walkPhase) * 0.38;
              sh.legs[2].rotation.x = -Math.sin(sh.walkPhase) * 0.38;
            }
          }
        }

        controls.update();
        renderer.render(scene, camera);
      };

      const tick = (now: number) => {
        if (pausedRef.current) {
          rafId = 0;
          return;
        }
        const dt = Math.min(0.033, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;
        renderFrame(dt);
        rafId = requestAnimationFrame(tick);
      };

      const startLoop = () => {
        if (rafId === 0 && !pausedRef.current) {
          lastTime = performance.now();
          rafId = requestAnimationFrame(tick);
        }
      };

      const stopLoop = () => {
        if (rafId !== 0) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      };

      renderFrame(0.016);
      if (!pausedRef.current) {
        startLoop();
      }

      sceneApiRef.current = {
        reset: () => {
          camera.position.copy(defaultCamPos);
          controls.target.copy(defaultTarget);
          controls.update();
          while (userWallsGroup.children.length > 0) {
            userWallsGroup.remove(userWallsGroup.children[0]);
          }
          clearPreview();
          renderFrame(0.016);
        },
        setPaused: (p: boolean) => {
          pausedRef.current = p;
          if (p) stopLoop();
          else startLoop();
        },
        setMuted: (m: boolean) => {
          mutedRef.current = m;
          sound.setMuted(m);
        },
        captureFrame: () => captureRendererFrame(renderer, scene, camera),
        triggerAction: (key: string) => {
          if (key === 'addSheep' && sheepList.length < 12) {
            spawnSheep(undefined, undefined, true);
            sound.playWoodPop(sheepList.length % 8);
          }
        },
        applyModeAndLighting,
      };

      return () => {
        stopLoop();
        unsubscribeCat();
        sceneApiRef.current = null;
        canvas.removeEventListener('contextmenu', onContextMenu);
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerup', onPointerUp);
        resizeObserver.disconnect();
        controls.dispose();
        sound.dispose();
        soundRef.current = null;
        scene.background = null;
        Object.values(backdropTextures).forEach((t) => t.dispose());
        cobbleMaps.dispose();
        disposeThreeScene(scene, renderer);
      };
    }, []);

    return (
      <div ref={containerRef} className="relative h-full w-full overflow-hidden">
        <canvas ref={canvasRef} className="block h-full w-full" />
        {catToast && (
          <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border border-amber-200/20 bg-black/60 px-3.5 py-1.5 text-xs tracking-wide text-amber-100/95 shadow-lg backdrop-blur-md">
            {catToast}
          </div>
        )}
      </div>
    );
  }
);

MeadowRuinsScene.displayName = 'MeadowRuinsScene';

export default MeadowRuinsScene;
