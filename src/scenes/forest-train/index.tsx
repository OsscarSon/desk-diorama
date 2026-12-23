import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { createNoise2D } from 'simplex-noise';
import type { SceneHandle, SceneProps } from '../../types/scene';
import {
  createDioramaRenderer,
  createGradientBackdropTexture,
  createGrainTexture,
  createSignTexture,
  disposeThreeScene,
  getRealTimeLightingSlot,
  resizeDioramaRenderer,
} from '../../utils/threeHelpers';
import { createDioramaComposer } from '../../utils/postFX';
import { createPBRMaterialMaps } from '../../utils/pbrTextures';
import { createMiniPerson, type MiniPersonHandle } from '../../utils/miniPeople';
import { DioramaSound } from '../../utils/sound';
import {
  createMiniOrangeCat,
  getCatHostScene,
  sendCatHome,
  subscribeCatHost,
} from '../../utils/wanderingCat';

type LightingMode = 'day' | 'dusk' | 'night';
type TrackLoop = 'outer' | 'inner';
type StopId = 'west' | 'east' | 'north';

interface TrainSettings {
  lighting: LightingMode;
  trackLoop: TrackLoop;
  trainSpeed: number;
  dispatchMode: boolean;
}

interface StopDef {
  id: StopId;
  label: string;
  loop: TrackLoop;
  pickupPos: THREE.Vector3;
  beaconGroup: THREE.Group;
  beaconMat: THREE.MeshBasicMaterial;
  beaconHaloMat: THREE.MeshBasicMaterial;
  beaconBaseY: number;
  passenger: MiniPersonHandle;
  active: boolean;
  boardingTimer: number;
  cooldown: number;
}

const DELIVERED_STORAGE_KEY = 'desk-diorama:train-delivered';
const MAX_ACTIVE_ORDERS = 2;
const STOP_LABELS: Record<StopId, string> = {
  west: '山谷小站',
  east: '东岸溪畔台',
  north: '北坡木屋站',
};

function loadDeliveredCount(): number {
  if (typeof window === 'undefined') return 0;
  try {
    const raw = window.localStorage.getItem(DELIVERED_STORAGE_KEY);
    if (!raw) return 0;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function saveDeliveredCount(count: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DELIVERED_STORAGE_KEY, String(count));
  } catch {
    // ignore storage errors
  }
}

function computeValleyLevel(delivered: number): number {
  return Math.min(5, 1 + Math.floor(delivered / 4));
}

interface TrainUnit {
  group: THREE.Group;
  wheels: THREE.Object3D[];
  rods: THREE.Object3D[];
  loop: TrackLoop;
  dist: number;
  offsetFromLead: number;
  isLocomotive: boolean;
}

interface SteamPuff {
  mesh: THREE.Mesh;
  mat: THREE.MeshLambertMaterial;
  vel: THREE.Vector3;
  age: number;
  life: number;
  baseScale: number;
  active: boolean;
}

interface ChimneyPuff {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  life: number;
  driftX: number;
  driftZ: number;
}

interface FireflyItem {
  angle: number;
  radius: number;
  baseY: number;
  speed: number;
  phase: number;
}

const TRACK_Y = 0.34;
const PLINTH_RADIUS = 6.52;
const TERRAIN_RADIUS = 6.18;
const RAIL_GAUGE = 0.34;

function createSeededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function createSoftGlowTexture(innerRgba: string, outerRgba: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  grad.addColorStop(0, innerRgba);
  grad.addColorStop(0.45, outerRgba);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Signed distance from a point (x, z) to a polyline of 2D samples.
 */
function distToSamples(x: number, z: number, samples: THREE.Vector3[]): number {
  let minSq = Infinity;
  for (let i = 0; i < samples.length; i++) {
    const dx = x - samples[i].x;
    const dz = z - samples[i].z;
    const dSq = dx * dx + dz * dz;
    if (dSq < minSq) minSq = dSq;
  }
  return Math.sqrt(minSq);
}

/**
 * Mountain brook centerline flowing from northeast valley under the wooden trestle bridge
 * and exiting toward the southeast rim of the walnut plinth.
 */
function createBrookCurve(): THREE.CatmullRomCurve3 {
  return new THREE.CatmullRomCurve3(
    [
      new THREE.Vector3(1.15, -0.1, -1.95),
      new THREE.Vector3(2.15, -0.1, -0.75),
      new THREE.Vector3(2.85, -0.1, 0.25),
      new THREE.Vector3(3.85, -0.1, 1.35),
      new THREE.Vector3(4.55, -0.1, 2.25),
      new THREE.Vector3(5.65, -0.1, 3.35),
    ],
    false,
    'catmullrom',
    0.5
  );
}

/**
 * Dual connected closed track splines.
 * Both splines share an exact tangent segment at the front switch zone:
 * point (0.0, TRACK_Y, 3.85) heading toward +X (counter-clockwise around plinth).
 */
function createTrackLoops(): {
  outerCurve: THREE.CatmullRomCurve3;
  innerCurve: THREE.CatmullRomCurve3;
} {
  // Outer Forest Loop (passes station on west, trestle bridge on southeast)
  const outerPoints = [
    new THREE.Vector3(-0.7, TRACK_Y, 3.85),
    new THREE.Vector3(0.0, TRACK_Y, 3.85),
    new THREE.Vector3(0.7, TRACK_Y, 3.85),
    new THREE.Vector3(2.25, TRACK_Y, 3.62),
    new THREE.Vector3(3.85, TRACK_Y, 2.55),
    new THREE.Vector3(4.78, TRACK_Y, 0.92),
    new THREE.Vector3(4.75, TRACK_Y, -1.12),
    new THREE.Vector3(3.65, TRACK_Y, -3.12),
    new THREE.Vector3(1.55, TRACK_Y, -4.38),
    new THREE.Vector3(-1.1, TRACK_Y, -4.58),
    new THREE.Vector3(-3.45, TRACK_Y, -3.45),
    new THREE.Vector3(-4.85, TRACK_Y, -1.25),
    new THREE.Vector3(-4.82, TRACK_Y, 1.08),
    new THREE.Vector3(-3.58, TRACK_Y, 2.95),
    new THREE.Vector3(-1.95, TRACK_Y, 3.74),
  ];

  // Inner Tunnel Loop (diverges gently inward at front switch, enters mossy stone tunnel on north)
  const innerPoints = [
    new THREE.Vector3(-0.7, TRACK_Y, 3.85),
    new THREE.Vector3(0.0, TRACK_Y, 3.85),
    new THREE.Vector3(0.7, TRACK_Y, 3.85),
    new THREE.Vector3(1.92, TRACK_Y, 3.42),
    new THREE.Vector3(2.98, TRACK_Y, 2.15),
    new THREE.Vector3(3.26, TRACK_Y, 0.25),
    new THREE.Vector3(2.85, TRACK_Y, -1.55),
    new THREE.Vector3(1.65, TRACK_Y, -2.72),
    new THREE.Vector3(0.0, TRACK_Y, -3.02),
    new THREE.Vector3(-1.68, TRACK_Y, -2.68),
    new THREE.Vector3(-2.92, TRACK_Y, -1.35),
    new THREE.Vector3(-3.16, TRACK_Y, 0.65),
    new THREE.Vector3(-2.68, TRACK_Y, 2.45),
    new THREE.Vector3(-1.72, TRACK_Y, 3.55),
  ];

  const outerCurve = new THREE.CatmullRomCurve3(outerPoints, true, 'centripetal', 0.5);
  const innerCurve = new THREE.CatmullRomCurve3(innerPoints, true, 'centripetal', 0.5);
  return { outerCurve, innerCurve };
}

/**
 * Find normalized parameter u on a closed curve closest to a target point (used to pin frog at u=0).
 */
function buildArcReindexedCurve(curve: THREE.CatmullRomCurve3, frogTarget: THREE.Vector3): THREE.CatmullRomCurve3 {
  const sampleCount = 240;
  let bestIdx = 0;
  let bestDist = Infinity;
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < sampleCount; i++) {
    const u = i / sampleCount;
    const p = curve.getPointAt(u);
    pts.push(p);
    const d = p.distanceToSquared(frogTarget);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  const rotated: THREE.Vector3[] = [];
  const step = 4;
  for (let i = 0; i < sampleCount; i += step) {
    rotated.push(pts[(bestIdx + i) % sampleCount]);
  }
  const reindexed = new THREE.CatmullRomCurve3(rotated, true, 'centripetal', 0.5);
  reindexed.arcLengthDivisions = 400;
  return reindexed;
}

/**
 * Build gravel ballast bed + wooden sleepers + twin brushed steel rails along a closed curve.
 */
function buildTrackMeshes(
  curve: THREE.CatmullRomCurve3,
  sleeperMat: THREE.Material,
  railMat: THREE.Material,
  ballastMat: THREE.Material,
  skipBridgeRange?: [number, number]
): THREE.Group {
  const group = new THREE.Group();
  const totalLen = curve.getLength();
  const sleeperSpacing = 0.21;
  const sleeperCount = Math.floor(totalLen / sleeperSpacing);

  // Wooden sleepers via InstancedMesh
  const sleeperGeom = new THREE.BoxGeometry(0.62, 0.055, 0.095);
  const sleeperInst = new THREE.InstancedMesh(sleeperGeom, sleeperMat, sleeperCount);
  sleeperInst.receiveShadow = true;
  sleeperInst.castShadow = true;

  const dummy = new THREE.Object3D();
  const pt = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3();
  const rotMat = new THREE.Matrix4();

  for (let i = 0; i < sleeperCount; i++) {
    const u = i / sleeperCount;
    curve.getPointAt(u, pt);
    curve.getTangentAt(u, tan);
    tan.y = 0;
    tan.normalize();
    right.crossVectors(tan, up).normalize();
    rotMat.makeBasis(right, up, tan);
    dummy.position.set(pt.x, TRACK_Y - 0.045, pt.z);
    dummy.quaternion.setFromRotationMatrix(rotMat);
    dummy.updateMatrix();
    sleeperInst.setMatrixAt(i, dummy.matrix);
  }
  sleeperInst.instanceMatrix.needsUpdate = true;
  group.add(sleeperInst);

  // Twin steel rails using smooth Ribbon Extrusion / TubeGeometry along offset polylines
  const railSamples = 200;
  const leftPts: THREE.Vector3[] = [];
  const rightPts: THREE.Vector3[] = [];
  const ballastPositions: number[] = [];
  const ballastIndices: number[] = [];

  for (let i = 0; i < railSamples; i++) {
    const u = i / railSamples;
    curve.getPointAt(u, pt);
    curve.getTangentAt(u, tan);
    tan.y = 0;
    tan.normalize();
    right.crossVectors(tan, up).normalize();

    leftPts.push(pt.clone().addScaledVector(right, -RAIL_GAUGE * 0.5).setY(TRACK_Y));
    rightPts.push(pt.clone().addScaledVector(right, RAIL_GAUGE * 0.5).setY(TRACK_Y));

    const inBridge =
      skipBridgeRange !== undefined && u >= skipBridgeRange[0] && u <= skipBridgeRange[1];
    const bw = inBridge ? 0.01 : 0.44;
    const by = TRACK_Y - 0.068;
    const pL = pt.clone().addScaledVector(right, -bw);
    const pR = pt.clone().addScaledVector(right, bw);
    ballastPositions.push(pL.x, by, pL.z, pR.x, by, pR.z);
  }

  for (let i = 0; i < railSamples; i++) {
    const next = (i + 1) % railSamples;
    const a = i * 2;
    const b = a + 1;
    const c = next * 2;
    const d = c + 1;
    ballastIndices.push(a, c, b, b, c, d);
  }

  const ballastGeom = new THREE.BufferGeometry();
  ballastGeom.setAttribute('position', new THREE.Float32BufferAttribute(ballastPositions, 3));
  ballastGeom.setIndex(ballastIndices);
  ballastGeom.computeVertexNormals();
  const ballastMesh = new THREE.Mesh(ballastGeom, ballastMat);
  ballastMesh.receiveShadow = true;
  group.add(ballastMesh);

  const leftCurve = new THREE.CatmullRomCurve3(leftPts, true);
  const rightCurve = new THREE.CatmullRomCurve3(rightPts, true);

  const leftRail = new THREE.Mesh(new THREE.TubeGeometry(leftCurve, 220, 0.022, 6, true), railMat);
  const rightRail = new THREE.Mesh(new THREE.TubeGeometry(rightCurve, 220, 0.022, 6, true), railMat);
  leftRail.castShadow = true;
  rightRail.castShadow = true;
  group.add(leftRail, rightRail);

  return group;
}

/**
 * Create a spoked miniature wheel with brass rim and steel hub.
 */
function createSpokedWheel(
  radius: number,
  width: number,
  tireMat: THREE.Material,
  centerMat: THREE.Material,
  brassMat: THREE.Material
): THREE.Group {
  const wheel = new THREE.Group();
  const tire = new THREE.Mesh(new THREE.TorusGeometry(radius, width * 0.36, 8, 20), tireMat);
  tire.rotation.y = Math.PI / 2;
  tire.castShadow = true;
  wheel.add(tire);

  const disc = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.84, radius * 0.84, width * 0.45, 16),
    centerMat
  );
  disc.rotation.z = Math.PI / 2;
  wheel.add(disc);

  // Subtle spokes bar so rotation is visibly crisp
  const spoke = new THREE.Mesh(new THREE.BoxGeometry(width * 0.58, radius * 1.55, radius * 0.16), brassMat);
  const spoke2 = spoke.clone();
  spoke2.rotation.x = Math.PI / 2;
  wheel.add(spoke, spoke2);

  const hub = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.24, radius * 0.24, width * 0.72, 10), brassMat);
  hub.rotation.z = Math.PI / 2;
  wheel.add(hub);

  return wheel;
}

/**
 * Build the vintage emerald-and-brass steam locomotive facing +Z locally.
 */
function createLocomotive(
  windowMat: THREE.MeshStandardMaterial,
  headlampMat: THREE.Material,
  headlampConeMat: THREE.MeshBasicMaterial,
  headlampLight: THREE.PointLight
): { group: THREE.Group; wheels: THREE.Object3D[]; rods: THREE.Object3D[]; stackTip: THREE.Object3D } {
  const group = new THREE.Group();
  const wheels: THREE.Object3D[] = [];
  const rods: THREE.Object3D[] = [];

  const emeraldMat = new THREE.MeshStandardMaterial({
    color: 0x1e5641,
    roughness: 0.38,
    metalness: 0.25,
  });
  const ironMat = new THREE.MeshStandardMaterial({
    color: 0x26282d,
    roughness: 0.48,
    metalness: 0.65,
  });
  const brassMat = new THREE.MeshStandardMaterial({
    color: 0xd9a84e,
    roughness: 0.28,
    metalness: 0.86,
  });
  const redMat = new THREE.MeshStandardMaterial({
    color: 0x9e3229,
    roughness: 0.48,
    metalness: 0.18,
  });
  const woodMat = new THREE.MeshStandardMaterial({
    color: 0x4e3221,
    roughness: 0.78,
    metalness: 0.05,
  });

  // Chassis frame
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.12, 1.38), ironMat);
  chassis.position.set(0, 0.17, 0.0);
  chassis.castShadow = true;
  group.add(chassis);

  // Red buffer beams front & rear
  const frontBuffer = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.11, 0.08), redMat);
  frontBuffer.position.set(0, 0.16, 0.71);
  const rearBuffer = frontBuffer.clone();
  rearBuffer.position.z = -0.7;
  group.add(frontBuffer, rearBuffer);

  // Angled cowcatcher (front pilot)
  const pilotGeom = new THREE.ConeGeometry(0.27, 0.26, 4);
  const pilot = new THREE.Mesh(pilotGeom, ironMat);
  pilot.rotation.x = Math.PI / 2;
  pilot.rotation.y = Math.PI / 4;
  pilot.scale.set(1.0, 1.0, 0.55);
  pilot.position.set(0, 0.1, 0.82);
  pilot.castShadow = true;
  group.add(pilot);

  // Boiler barrel (emerald)
  const boiler = new THREE.Mesh(new THREE.CylinderGeometry(0.215, 0.215, 0.82, 18), emeraldMat);
  boiler.rotation.x = Math.PI / 2;
  boiler.position.set(0, 0.41, 0.18);
  boiler.castShadow = true;
  group.add(boiler);

  // Brass boiler bands
  for (const bz of [-0.04, 0.2, 0.4]) {
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.219, 0.012, 8, 20), brassMat);
    band.position.set(0, 0.41, bz);
    group.add(band);
  }

  // Blackened smokebox front
  const smokebox = new THREE.Mesh(new THREE.CylinderGeometry(0.222, 0.222, 0.24, 18), ironMat);
  smokebox.rotation.x = Math.PI / 2;
  smokebox.position.set(0, 0.41, 0.54);
  smokebox.castShadow = true;
  group.add(smokebox);

  const smokeDoor = new THREE.Mesh(new THREE.SphereGeometry(0.19, 14, 10), ironMat);
  smokeDoor.scale.set(1, 1, 0.25);
  smokeDoor.position.set(0, 0.41, 0.66);
  group.add(smokeDoor);

  // Running boards
  for (const side of [-1, 1]) {
    const board = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.03, 0.84), redMat);
    board.position.set(side * 0.255, 0.25, 0.22);
    group.add(board);

    const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.72, 6), brassMat);
    rail.rotation.x = Math.PI / 2;
    rail.position.set(side * 0.24, 0.47, 0.18);
    group.add(rail);
  }

  // Flared smokestack
  const stackBase = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.078, 0.24, 12), ironMat);
  stackBase.position.set(0, 0.7, 0.53);
  stackBase.castShadow = true;
  group.add(stackBase);

  const stackRim = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.066, 0.11, 14), brassMat);
  stackRim.position.set(0, 0.84, 0.53);
  stackRim.castShadow = true;
  group.add(stackRim);

  const stackTip = new THREE.Object3D();
  stackTip.position.set(0, 0.92, 0.53);
  group.add(stackTip);

  // Brass steam dome & sand dome
  const steamDome = new THREE.Mesh(new THREE.CylinderGeometry(0.088, 0.095, 0.16, 14), brassMat);
  steamDome.position.set(0, 0.64, 0.18);
  const steamCap = new THREE.Mesh(new THREE.SphereGeometry(0.088, 14, 10), brassMat);
  steamCap.position.set(0, 0.72, 0.18);
  steamDome.castShadow = true;
  group.add(steamDome, steamCap);

  const whistle = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.12, 8), brassMat);
  whistle.position.set(0.07, 0.67, -0.05);
  group.add(whistle);

  // Cozy Engineer Cab
  const cabBody = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.54, 0.48), emeraldMat);
  cabBody.position.set(0, 0.5, -0.42);
  cabBody.castShadow = true;
  group.add(cabBody);

  // Glowing cab windows (sides + front)
  for (const side of [-1, 1]) {
    const sideWin = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.2), windowMat);
    sideWin.position.set(side * 0.273, 0.57, -0.42);
    sideWin.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    group.add(sideWin);
  }
  const frontWin = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.16), windowMat);
  frontWin.position.set(0, 0.6, -0.178);
  group.add(frontWin);

  // Rounded overhanging cab roof
  const cabRoof = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.06, 0.58), woodMat);
  cabRoof.position.set(0, 0.79, -0.42);
  cabRoof.castShadow = true;
  group.add(cabRoof);
  const roofTrim = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.025, 0.6), brassMat);
  roofTrim.position.set(0, 0.76, -0.42);
  group.add(roofTrim);

  // Front Golden Headlamp housing + glowing lens + volumetric light cone
  const lampHousing = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.082, 0.12, 12), brassMat);
  lampHousing.rotation.x = Math.PI / 2;
  lampHousing.position.set(0, 0.65, 0.65);
  group.add(lampHousing);

  const lampLens = new THREE.Mesh(new THREE.CircleGeometry(0.062, 12), headlampMat);
  lampLens.position.set(0, 0.65, 0.715);
  group.add(lampLens);

  const coneGeom = new THREE.ConeGeometry(0.75, 2.9, 18, 1, true);
  coneGeom.translate(0, -1.45, 0);
  coneGeom.rotateX(-Math.PI / 2);
  const cone = new THREE.Mesh(coneGeom, headlampConeMat);
  cone.position.set(0, 0.61, 0.72);
  cone.rotation.x = 0.15;
  group.add(cone);

  headlampLight.position.set(0, 0.62, 0.92);
  group.add(headlampLight);

  // Rotating Spoked Wheels (3 axles)
  const wheelZ = [-0.42, 0.02, 0.44];
  for (let i = 0; i < wheelZ.length; i++) {
    const r = i === 2 ? 0.105 : 0.14;
    for (const side of [-1, 1]) {
      const w = createSpokedWheel(r, 0.055, ironMat, redMat, brassMat);
      w.position.set(side * 0.225, r, wheelZ[i]);
      group.add(w);
      wheels.push(w);
    }
  }

  // Side coupling rods
  for (const side of [-1, 1]) {
    const rod = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.032, 0.56), brassMat);
    rod.position.set(side * 0.27, 0.14, -0.2);
    group.add(rod);
    rods.push(rod);
  }

  return { group, wheels, rods, stackTip };
}

/**
 * Build matching coal tender car.
 */
function createCoalTender(): { group: THREE.Group; wheels: THREE.Object3D[] } {
  const group = new THREE.Group();
  const wheels: THREE.Object3D[] = [];

  const emeraldMat = new THREE.MeshStandardMaterial({ color: 0x1e5641, roughness: 0.4, metalness: 0.22 });
  const ironMat = new THREE.MeshStandardMaterial({ color: 0x26282d, roughness: 0.5, metalness: 0.65 });
  const brassMat = new THREE.MeshStandardMaterial({ color: 0xd9a84e, roughness: 0.3, metalness: 0.85 });
  const coalMat = new THREE.MeshStandardMaterial({ color: 0x1b1c20, roughness: 0.92, metalness: 0.08 });

  const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.1, 0.92), ironMat);
  chassis.position.set(0, 0.16, 0);
  chassis.castShadow = true;
  group.add(chassis);

  const body = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.34, 0.86), emeraldMat);
  body.position.set(0, 0.36, 0);
  body.castShadow = true;
  group.add(body);

  const trim = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.035, 0.88), brassMat);
  trim.position.set(0, 0.52, 0);
  group.add(trim);

  // Heaped coal pile
  const rand = createSeededRandom(901);
  for (let i = 0; i < 16; i++) {
    const lump = new THREE.Mesh(new THREE.DodecahedronGeometry(0.08 + rand() * 0.05, 0), coalMat);
    lump.position.set((rand() - 0.5) * 0.34, 0.52 + rand() * 0.11, (rand() - 0.5) * 0.62);
    lump.rotation.set(rand() * Math.PI, rand() * Math.PI, 0);
    lump.castShadow = true;
    group.add(lump);
  }

  for (const wz of [-0.26, 0.26]) {
    for (const side of [-1, 1]) {
      const w = createSpokedWheel(0.11, 0.048, ironMat, ironMat, brassMat);
      w.position.set(side * 0.22, 0.11, wz);
      group.add(w);
      wheels.push(w);
    }
  }

  return { group, wheels };
}

/**
 * Build cozy wooden passenger carriage with glowing interior windows.
 */
function createPassengerCar(windowMat: THREE.MeshStandardMaterial): {
  group: THREE.Group;
  wheels: THREE.Object3D[];
} {
  const group = new THREE.Group();
  const wheels: THREE.Object3D[] = [];

  const mahoganyMat = new THREE.MeshStandardMaterial({ color: 0x7a3b2a, roughness: 0.56, metalness: 0.08 });
  const creamMat = new THREE.MeshStandardMaterial({ color: 0xe6d3b3, roughness: 0.65, metalness: 0.04 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x3b3532, roughness: 0.78, metalness: 0.12 });
  const ironMat = new THREE.MeshStandardMaterial({ color: 0x26282d, roughness: 0.5, metalness: 0.65 });
  const brassMat = new THREE.MeshStandardMaterial({ color: 0xd9a84e, roughness: 0.3, metalness: 0.85 });

  const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.1, 1.3), ironMat);
  chassis.position.set(0, 0.16, 0);
  chassis.castShadow = true;
  group.add(chassis);

  const lowerBody = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.22, 1.06), mahoganyMat);
  lowerBody.position.set(0, 0.31, 0);
  lowerBody.castShadow = true;
  group.add(lowerBody);

  const upperBody = new THREE.Mesh(new THREE.BoxGeometry(0.51, 0.24, 1.06), creamMat);
  upperBody.position.set(0, 0.54, 0);
  upperBody.castShadow = true;
  group.add(upperBody);

  const belt = new THREE.Mesh(new THREE.BoxGeometry(0.535, 0.03, 1.08), brassMat);
  belt.position.set(0, 0.42, 0);
  group.add(belt);

  // Warm glowing side windows (4 per side)
  for (const side of [-1, 1]) {
    for (const wz of [-0.36, -0.12, 0.12, 0.36]) {
      const pane = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.15), windowMat);
      pane.position.set(side * 0.258, 0.54, wz);
      pane.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      group.add(pane);
    }
  }

  // Arched clerestory roof
  const roof = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.075, 1.24), roofMat);
  roof.position.set(0, 0.695, 0);
  roof.castShadow = true;
  group.add(roof);

  const clerestory = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.06, 0.92), roofMat);
  clerestory.position.set(0, 0.755, 0);
  clerestory.castShadow = true;
  group.add(clerestory);

  // End platform railings
  for (const ez of [-0.6, 0.6]) {
    const postL = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.24, 6), brassMat);
    postL.position.set(-0.2, 0.33, ez);
    const postR = postL.clone();
    postR.position.x = 0.2;
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.02, 0.02), brassMat);
    bar.position.set(0, 0.44, ez);
    group.add(postL, postR, bar);
  }

  for (const wz of [-0.42, 0.42]) {
    for (const side of [-1, 1]) {
      const w = createSpokedWheel(0.11, 0.048, ironMat, ironMat, brassMat);
      w.position.set(side * 0.22, 0.11, wz);
      group.add(w);
      wheels.push(w);
    }
  }

  return { group, wheels };
}

/**
 * Stylized tiered alpine pine tree.
 */
function createPineTree(height: number, hueShift: number, rand: () => number): THREE.Group {
  const tree = new THREE.Group();
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5c3d28, roughness: 0.92 });
  const trunk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.045 * height, 0.075 * height, 0.34 * height, 7),
    trunkMat
  );
  trunk.position.y = 0.17 * height;
  trunk.castShadow = true;
  trunk.receiveShadow = true;
  tree.add(trunk);

  const tiers = 4;
  const baseColor = new THREE.Color().setHSL(0.35 + hueShift * 0.045, 0.42, 0.25 + rand() * 0.08);
  for (let i = 0; i < tiers; i++) {
    const t = i / (tiers - 1);
    const coneR = (0.42 - t * 0.19) * height;
    const coneH = (0.42 - t * 0.06) * height;
    const mat = new THREE.MeshStandardMaterial({
      color: baseColor.clone().offsetHSL(0.01 * i, 0, 0.028 * i),
      roughness: 0.88,
      flatShading: true,
    });
    const cone = new THREE.Mesh(new THREE.ConeGeometry(coneR, coneH, 7), mat);
    cone.position.y = (0.36 + i * 0.22) * height;
    cone.rotation.y = rand() * Math.PI * 2;
    cone.castShadow = true;
    cone.receiveShadow = true;
    tree.add(cone);
  }
  return tree;
}

/**
 * Build an arched masonry tunnel portal aligned cleanly to the inner track entry/exit.
 */
function createStonePortal(stoneMat: THREE.Material, darkMat: THREE.Material): THREE.Group {
  const portal = new THREE.Group();
  const shape = new THREE.Shape();
  const outerW = 0.92;
  const outerH = 1.48;
  const archR = 0.52;
  const archCenterY = 0.58;

  shape.moveTo(-outerW, -0.2);
  shape.lineTo(outerW, -0.2);
  shape.lineTo(outerW, outerH - 0.18);
  shape.quadraticCurveTo(outerW, outerH + 0.08, outerW - 0.24, outerH + 0.08);
  shape.lineTo(-outerW + 0.24, outerH + 0.08);
  shape.quadraticCurveTo(-outerW, outerH + 0.08, -outerW, outerH - 0.18);
  shape.closePath();

  const hole = new THREE.Path();
  hole.moveTo(-archR, -0.2);
  hole.lineTo(-archR, archCenterY);
  hole.absarc(0, archCenterY, archR, Math.PI, 0, true);
  hole.lineTo(archR, -0.2);
  hole.closePath();
  shape.holes.push(hole);

  const wallGeom = new THREE.ExtrudeGeometry(shape, {
    depth: 0.34,
    bevelEnabled: true,
    bevelThickness: 0.04,
    bevelSize: 0.04,
    bevelSegments: 2,
  });
  wallGeom.translate(0, 0, -0.17);
  const wall = new THREE.Mesh(wallGeom, stoneMat);
  wall.castShadow = true;
  wall.receiveShadow = true;
  portal.add(wall);

  // Decorative voussoir arch stones
  const voussoirMat = new THREE.MeshStandardMaterial({
    color: 0x8d8980,
    roughness: 0.92,
    flatShading: true,
  });
  const count = 9;
  for (let i = 0; i < count; i++) {
    const ang = (i / (count - 1)) * Math.PI;
    const vx = Math.cos(ang) * (archR + 0.09);
    const vy = archCenterY + Math.sin(ang) * (archR + 0.09);
    const stone = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.19, 0.44), voussoirMat);
    stone.position.set(vx, vy, 0);
    stone.rotation.z = ang - Math.PI / 2;
    stone.castShadow = true;
    portal.add(stone);
  }

  // Dark inner recess rim behind portal to evoke deep tunnel shadow
  const shadowArch = new THREE.Mesh(
    new THREE.RingGeometry(archR - 0.01, archR + 0.08, 18, 1, 0, Math.PI),
    darkMat
  );
  shadowArch.position.set(0, archCenterY, -0.18);
  portal.add(shadowArch);

  return portal;
}

function resolveTrainLighting(raw: LightingMode, globalRealTime?: boolean): LightingMode {
  if (!globalRealTime) return raw;
  const slot = getRealTimeLightingSlot();
  if (slot === 'dusk') return 'dusk';
  if (slot === 'night') return 'night';
  return 'day';
}

const ForestTrainScene = forwardRef<SceneHandle, SceneProps>(
  ({ values, paused, muted, globalRealTime, onCanvasThemeChange }, ref) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    const settingsRef = useRef<TrainSettings>({
      lighting: resolveTrainLighting((values.lighting as LightingMode) ?? 'dusk', globalRealTime),
      trackLoop: (values.trackLoop as TrackLoop) ?? 'outer',
      trainSpeed: typeof values.trainSpeed === 'number' ? values.trainSpeed : 1.0,
      dispatchMode: values.dispatchMode !== false,
    });
    const pausedRef = useRef<boolean>(paused);
    const mutedRef = useRef<boolean>(muted);
    const soundRef = useRef<DioramaSound | null>(null);
    const [dispatchMode, setDispatchMode] = useState<boolean>(values.dispatchMode !== false);
    const [deliveredCount, setDeliveredCount] = useState<number>(() => loadDeliveredCount());
    const [activeStopIds, setActiveStopIds] = useState<StopId[]>(['east', 'north']);
    const [activeLoop, setActiveLoop] = useState<TrackLoop>(
      (values.trackLoop as TrackLoop) ?? 'outer'
    );
    const deliveredRef = useRef<number>(deliveredCount);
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

    const triggerActionFnRef = useRef<((key: string) => void) | null>(null);
    const resetFnRef = useRef<(() => void) | null>(null);
    const captureFnRef = useRef<(() => string | null) | null>(null);
    const setPausedFnRef = useRef<((next: boolean) => void) | null>(null);
    const applyLightingFnRef = useRef<((mode: LightingMode) => void) | null>(null);
    const applySwitchFnRef = useRef<((loop: TrackLoop, playSound: boolean) => void) | null>(null);
    const applyDispatchModeFnRef = useRef<((enabled: boolean) => void) | null>(null);

    useEffect(() => {
      onCanvasThemeChange?.('dark');
    }, [onCanvasThemeChange]);

    useEffect(() => {
      const nextLighting = resolveTrainLighting(
        (values.lighting as LightingMode) || 'dusk',
        globalRealTime
      );
      const nextLoop = (values.trackLoop as TrackLoop) || 'outer';
      const nextSpeed = typeof values.trainSpeed === 'number' ? values.trainSpeed : 1.0;
      const nextDispatch = values.dispatchMode !== false;

      const prevLighting = settingsRef.current.lighting;
      const prevLoop = settingsRef.current.trackLoop;
      const prevDispatch = settingsRef.current.dispatchMode;

      settingsRef.current = {
        lighting: nextLighting,
        trackLoop: nextLoop,
        trainSpeed: nextSpeed,
        dispatchMode: nextDispatch,
      };

      if (prevLighting !== nextLighting) {
        applyLightingFnRef.current?.(nextLighting);
      }
      if (prevLoop !== nextLoop) {
        applySwitchFnRef.current?.(nextLoop, false);
      }
      if (prevDispatch !== nextDispatch) {
        setDispatchMode(nextDispatch);
        applyDispatchModeFnRef.current?.(nextDispatch);
      }
    }, [values.lighting, values.trackLoop, values.trainSpeed, values.dispatchMode, globalRealTime]);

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
      triggerAction: (key: string) => triggerActionFnRef.current?.(key),
    }));

    useEffect(() => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;

      const sound = new DioramaSound();
      sound.setMuted(mutedRef.current);
      soundRef.current = sound;

      const renderer = createDioramaRenderer(canvas, { shadows: true, exposure: 1.08 });
      const scene = new THREE.Scene();

      const backdropTextures: Record<LightingMode, THREE.CanvasTexture> = {
        day: createGradientBackdropTexture('#6ca6d8', '#e7efe6', '#b7d7eb'),
        dusk: createGradientBackdropTexture('#182442', '#7d5348', '#2d3f64'),
        night: createGradientBackdropTexture('#090f20', '#18243d', '#0f1830'),
      };
      scene.background = backdropTextures[settingsRef.current.lighting];
      scene.fog = new THREE.FogExp2(0x28354f, 0.014);

      const camera = new THREE.PerspectiveCamera(
        39,
        Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
        0.1,
        120
      );
      const defaultCamPos = new THREE.Vector3(2.8, 9.2, 15.8);
      const defaultTarget = new THREE.Vector3(-0.45, 0.25, -0.15);
      camera.position.copy(defaultCamPos);

      const controls = new OrbitControls(camera, canvas);
      controls.enableDamping = true;
      controls.dampingFactor = 0.06;
      controls.minDistance = 6.2;
      controls.maxDistance = 26.0;
      controls.maxPolarAngle = Math.PI * 0.465;
      controls.minPolarAngle = 0.24;
      controls.target.copy(defaultTarget);
      controls.update();

      resizeDioramaRenderer(renderer, camera, container.clientWidth, container.clientHeight);
      const composer = createDioramaComposer(renderer, scene, camera, {
        strength: 0.25,
        radius: 0.42,
        threshold: 0.9,
      });

      // Lighting rig
      const hemiLight = new THREE.HemisphereLight(0xaec6f0, 0x3b4938, 0.65);
      scene.add(hemiLight);

      const sunLight = new THREE.DirectionalLight(0xffcb94, 2.1);
      sunLight.position.set(10, 9.5, 8);
      sunLight.castShadow = true;
      sunLight.shadow.mapSize.set(2048, 2048);
      sunLight.shadow.camera.near = 1;
      sunLight.shadow.camera.far = 36;
      sunLight.shadow.camera.left = -8.5;
      sunLight.shadow.camera.right = 8.5;
      sunLight.shadow.camera.top = 8.5;
      sunLight.shadow.camera.bottom = -8.5;
      sunLight.shadow.bias = -0.0005;
      scene.add(sunLight);

      const rimLight = new THREE.DirectionalLight(0x7aa4e6, 0.65);
      rimLight.position.set(-10, 6, -9);
      scene.add(rimLight);

      const dioramaRoot = new THREE.Group();
      scene.add(dioramaRoot);

      // Build dual track loops anchored to front frog (0.0, TRACK_Y, 3.85)
      const frogPoint = new THREE.Vector3(0.0, TRACK_Y, 3.85);
      const rawLoops = createTrackLoops();
      const outerCurve = buildArcReindexedCurve(rawLoops.outerCurve, frogPoint);
      const innerCurve = buildArcReindexedCurve(rawLoops.innerCurve, frogPoint);
      const outerLen = outerCurve.getLength();
      const innerLen = innerCurve.getLength();

      const outerSamples: THREE.Vector3[] = [];
      const innerSamples: THREE.Vector3[] = [];
      for (let i = 0; i < 160; i++) {
        outerSamples.push(outerCurve.getPointAt(i / 160));
        innerSamples.push(innerCurve.getPointAt(i / 160));
      }

      const brookCurve = createBrookCurve();
      const brookSamples: THREE.Vector3[] = [];
      for (let i = 0; i < 100; i++) {
        brookSamples.push(brookCurve.getPointAt(i / 99));
      }

      // Compute exact track anchor points & platform positions for all 3 stops
      const upRef = new THREE.Vector3(0, 1, 0);
      const stationPos = new THREE.Vector3(-4.02, TRACK_Y - 0.04, 0.82);
      let westStopU = 0.79;
      let bestWestDist = Infinity;
      for (let i = 0; i < 200; i++) {
        const u = i / 200;
        const p = outerCurve.getPointAt(u);
        const d = Math.hypot(p.x - stationPos.x, p.z - stationPos.z);
        if (d < bestWestDist) {
          bestWestDist = d;
          westStopU = u;
        }
      }
      const westTrackPt = outerCurve.getPointAt(westStopU);

      // 东岸溪畔台 (outer loop, eastern riverside bank past trestle bridge)
      const eastStopU = 0.24;
      const eastTrackPt = outerCurve.getPointAt(eastStopU);
      const eastTan = outerCurve.getTangentAt(eastStopU).setY(0).normalize();
      const eastRight = new THREE.Vector3().crossVectors(eastTan, upRef).normalize();
      const eastHaltPos = eastTrackPt.clone().addScaledVector(eastRight, -0.68).setY(TRACK_Y - 0.04);

      // 北坡木屋站 (inner loop, just outside west tunnel portal facing cabin slope)
      const northStopU = 0.66;
      const northTrackPt = innerCurve.getPointAt(northStopU);
      const northTan = innerCurve.getTangentAt(northStopU).setY(0).normalize();
      const northRight = new THREE.Vector3().crossVectors(northTan, upRef).normalize();
      const northHaltPos = northTrackPt.clone().addScaledVector(northRight, -0.66).setY(TRACK_Y - 0.04);

      // ---- 1. Bevelled Walnut Tabletop Plinth ----
      const walnutMaps = createPBRMaterialMaps('walnut', { repeatX: 3, repeatY: 3 });
      const plinthMat = new THREE.MeshStandardMaterial({
        map: walnutMaps.map,
        normalMap: walnutMaps.normalMap,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughnessMap: walnutMaps.roughnessMap,
        roughness: 1.0,
        metalness: 0.08,
      });
      const brassTrimMat = new THREE.MeshStandardMaterial({
        color: 0xd0a14c,
        roughness: 0.28,
        metalness: 0.85,
      });

      const plinthProfile = [
        new THREE.Vector2(0, -0.78),
        new THREE.Vector2(PLINTH_RADIUS - 0.58, -0.78),
        new THREE.Vector2(PLINTH_RADIUS - 0.42, -0.66),
        new THREE.Vector2(PLINTH_RADIUS - 0.28, -0.52),
        new THREE.Vector2(PLINTH_RADIUS - 0.14, -0.34),
        new THREE.Vector2(PLINTH_RADIUS, -0.14),
        new THREE.Vector2(PLINTH_RADIUS, -0.02),
        new THREE.Vector2(PLINTH_RADIUS - 0.06, 0.06),
        new THREE.Vector2(TERRAIN_RADIUS - 0.05, 0.06),
        new THREE.Vector2(TERRAIN_RADIUS - 0.05, -0.05),
        new THREE.Vector2(0, -0.05),
      ];
      const plinth = new THREE.Mesh(new THREE.LatheGeometry(plinthProfile, 72), plinthMat);
      plinth.receiveShadow = true;
      plinth.castShadow = true;
      dioramaRoot.add(plinth);

      // Decorative inlaid brass belt ring around walnut plinth
      const beltRing = new THREE.Mesh(new THREE.TorusGeometry(PLINTH_RADIUS - 0.03, 0.032, 10, 84), brassTrimMat);
      beltRing.rotation.x = Math.PI / 2;
      beltRing.position.y = -0.11;
      dioramaRoot.add(beltRing);

      // Soft grounding shadow halo beneath plinth
      const shadowTex = createSoftGlowTexture('rgba(4,6,12,0.58)', 'rgba(4,6,12,0.18)');
      const shadowDisc = new THREE.Mesh(
        new THREE.PlaneGeometry(16.2, 16.2),
        new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false })
      );
      shadowDisc.rotation.x = -Math.PI / 2;
      shadowDisc.position.y = -1.05;
      dioramaRoot.add(shadowDisc);

      // ---- 2. Undulating Emerald-Olive Hillside Terrain & Brook ----
      const rand = createSeededRandom(2026);
      const noise2D = createNoise2D(rand);

      const getTerrainY = (x: number, z: number): number => {
        const r = Math.hypot(x, z);
        const edgeFade = THREE.MathUtils.smoothstep(r, TERRAIN_RADIUS - 0.85, TERRAIN_RADIUS);
        const n1 = noise2D(x * 0.24, z * 0.24) * 0.22;
        const n2 = noise2D(x * 0.58 + 11, z * 0.58 - 7) * 0.08;
        let h = 0.22 + n1 + n2;

        // Gentle central meadow knoll for log cabin
        const cabinDist = Math.hypot(x + 0.55, z + 0.05);
        h += Math.exp(-cabinDist * cabinDist * 0.52) * 0.26;

        // Carve smooth flat beds strictly under BOTH tracks
        const dOuter = distToSamples(x, z, outerSamples);
        const dInner = distToSamples(x, z, innerSamples);
        const dTrack = Math.min(dOuter, dInner);
        if (dTrack < 0.78) {
          const t = THREE.MathUtils.smoothstep(dTrack, 0.42, 0.78);
          h = THREE.MathUtils.lerp(TRACK_Y - 0.085, h, t);
        }

        // Carve winding mountain brook gully through meadow & under trestle bridge
        const dBrook = distToSamples(x, z, brookSamples);
        if (dBrook < 0.95) {
          const bt = THREE.MathUtils.smoothstep(dBrook, 0.24, 0.95);
          h = THREE.MathUtils.lerp(-0.24, h, bt);
        }

        // Keep station platform pockets level
        const dStation = Math.hypot((x + 3.92) * 1.15, (z - 0.85) * 0.85);
        if (dStation < 0.88) {
          const st = THREE.MathUtils.smoothstep(dStation, 0.45, 0.88);
          h = THREE.MathUtils.lerp(TRACK_Y - 0.06, h, st);
        }
        const dEastHalt = Math.hypot(x - eastHaltPos.x, z - eastHaltPos.z);
        if (dEastHalt < 0.78) {
          const et = THREE.MathUtils.smoothstep(dEastHalt, 0.4, 0.78);
          h = THREE.MathUtils.lerp(TRACK_Y - 0.08, h, et);
        }
        const dNorthHalt = Math.hypot(x - northHaltPos.x, z - northHaltPos.z);
        if (dNorthHalt < 0.78) {
          const nt = THREE.MathUtils.smoothstep(dNorthHalt, 0.4, 0.78);
          h = THREE.MathUtils.lerp(TRACK_Y - 0.08, h, nt);
        }

        // Taper smoothly into walnut rim
        h = THREE.MathUtils.lerp(h, 0.02, edgeFade);
        return h;
      };

      const radialSegs = 46;
      const angularSegs = 96;
      const terrainPositions: number[] = [];
      const terrainColors: number[] = [];
      const terrainIndices: number[] = [];
      const tmpColor = new THREE.Color();

      terrainPositions.push(0, getTerrainY(0, 0), 0);
      terrainColors.push(0.28, 0.45, 0.23);

      for (let ri = 1; ri <= radialSegs; ri++) {
        const radius = (ri / radialSegs) * TERRAIN_RADIUS;
        for (let ai = 0; ai < angularSegs; ai++) {
          const ang = (ai / angularSegs) * Math.PI * 2;
          const x = Math.cos(ang) * radius;
          const z = Math.sin(ang) * radius;
          const y = getTerrainY(x, z);
          terrainPositions.push(x, y, z);

          const dBrook = distToSamples(x, z, brookSamples);
          const dTrack = Math.min(distToSamples(x, z, outerSamples), distToSamples(x, z, innerSamples));

          if (dBrook < 0.56) {
            // Wet pebble stream bed
            tmpColor.setHex(0x4b5c58).offsetHSL(0, 0, noise2D(x * 2, z * 2) * 0.04);
          } else if (dTrack < 0.55) {
            // Warm crushed granite track shoulder
            tmpColor.setHex(0x7c7462).offsetHSL(0, 0, noise2D(x * 1.4, z * 1.4) * 0.03);
          } else {
            // Emerald-olive alpine meadow
            const shade = noise2D(x * 0.45, z * 0.45) * 0.045;
            tmpColor.setHSL(0.255 + shade * 0.6, 0.38, 0.31 + Math.max(0, y - 0.15) * 0.12 + shade);
          }
          terrainColors.push(tmpColor.r, tmpColor.g, tmpColor.b);
        }
      }

      for (let ai = 0; ai < angularSegs; ai++) {
        const next = (ai + 1) % angularSegs;
        terrainIndices.push(0, 1 + next, 1 + ai);
      }
      for (let ri = 1; ri < radialSegs; ri++) {
        const ringA = 1 + (ri - 1) * angularSegs;
        const ringB = 1 + ri * angularSegs;
        for (let ai = 0; ai < angularSegs; ai++) {
          const next = (ai + 1) % angularSegs;
          const a = ringA + ai;
          const b = ringA + next;
          const c = ringB + ai;
          const d = ringB + next;
          terrainIndices.push(a, b, c, b, d, c);
        }
      }

      const terrainGeom = new THREE.BufferGeometry();
      terrainGeom.setAttribute('position', new THREE.Float32BufferAttribute(terrainPositions, 3));
      terrainGeom.setAttribute('color', new THREE.Float32BufferAttribute(terrainColors, 3));
      terrainGeom.setIndex(terrainIndices);
      terrainGeom.computeVertexNormals();

      const grassGrain = createGrainTexture(128, '#e8efe0', 18);
      grassGrain.repeat.set(6, 6);
      const terrainMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        map: grassGrain,
        roughness: 0.94,
        metalness: 0.0,
      });
      const terrainMesh = new THREE.Mesh(terrainGeom, terrainMat);
      terrainMesh.receiveShadow = true;
      terrainMesh.castShadow = true;
      dioramaRoot.add(terrainMesh);

      // Translucent shimmering mountain brook ribbon
      const brookSegs = 68;
      const brookHalfWidth = 0.42;
      const brookPos: number[] = [];
      const brookUvs: number[] = [];
      const brookIdx: number[] = [];
      const bPt = new THREE.Vector3();
      const bTan = new THREE.Vector3();
      const bRight = new THREE.Vector3();
      const upVec = new THREE.Vector3(0, 1, 0);

      for (let i = 0; i <= brookSegs; i++) {
        const u = i / brookSegs;
        brookCurve.getPointAt(u, bPt);
        brookCurve.getTangentAt(u, bTan);
        bTan.y = 0;
        bTan.normalize();
        bRight.crossVectors(bTan, upVec).normalize();
        const w = brookHalfWidth * (0.68 + u * 0.65);
        const y = 0.015;
        brookPos.push(
          bPt.x - bRight.x * w,
          y,
          bPt.z - bRight.z * w,
          bPt.x + bRight.x * w,
          y,
          bPt.z + bRight.z * w
        );
        brookUvs.push(0, u * 4, 1, u * 4);
        if (i < brookSegs) {
          const idx = i * 2;
          brookIdx.push(idx, idx + 2, idx + 1, idx + 1, idx + 2, idx + 3);
        }
      }

      const brookGeom = new THREE.BufferGeometry();
      brookGeom.setAttribute('position', new THREE.Float32BufferAttribute(brookPos, 3));
      brookGeom.setAttribute('uv', new THREE.Float32BufferAttribute(brookUvs, 2));
      brookGeom.setIndex(brookIdx);
      brookGeom.computeVertexNormals();

      const waterUniforms = { uTime: { value: 0 } };
      const brookMat = new THREE.ShaderMaterial({
        uniforms: waterUniforms,
        transparent: true,
        depthWrite: false,
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vWorldPos;
          uniform float uTime;
          void main() {
            vUv = uv;
            vec3 p = position;
            p.y += sin(uv.y * 12.0 - uTime * 2.4 + uv.x * 4.0) * 0.012;
            vec4 wp = modelMatrix * vec4(p, 1.0);
            vWorldPos = wp.xyz;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec2 vUv;
          uniform float uTime;
          void main() {
            float flow = sin(vUv.y * 18.0 - uTime * 3.1 + sin(vUv.x * 6.28) * 1.4) * 0.5 + 0.5;
            float edge = smoothstep(0.0, 0.22, vUv.x) * smoothstep(1.0, 0.78, vUv.x);
            float foam = smoothstep(0.84, 0.99, sin(vUv.y * 26.0 - uTime * 4.0 + vUv.x * 7.0) * 0.5 + 0.5);
            vec3 deep = vec3(0.11, 0.36, 0.44);
            vec3 shallow = vec3(0.28, 0.64, 0.72);
            vec3 col = mix(deep, shallow, flow * 0.75 + 0.15);
            col = mix(col, vec3(0.88, 0.96, 1.0), foam * 0.45 + (1.0 - edge) * 0.22);
            gl_FragColor = vec4(col, 0.8 * (0.55 + edge * 0.45));
          }
        `,
      });
      const brookMesh = new THREE.Mesh(brookGeom, brookMat);
      dioramaRoot.add(brookMesh);

      // Rocky spring headwater mound
      const rockMat = new THREE.MeshStandardMaterial({
        color: 0x6f726e,
        roughness: 0.92,
        flatShading: true,
      });
      const mossRockMat = new THREE.MeshStandardMaterial({
        color: 0x5c6d56,
        roughness: 0.95,
        flatShading: true,
      });

      // ---- 3. Dual Steel & Wooden Sleeper Track Loops ----
      const sleeperMat = new THREE.MeshStandardMaterial({ color: 0x543a24, roughness: 0.9 });
      const railMat = new THREE.MeshStandardMaterial({ color: 0xc2c8cf, roughness: 0.32, metalness: 0.88 });
      const ballastMat = new THREE.MeshStandardMaterial({ color: 0x736c60, roughness: 0.95 });

      // Locate outer bridge parameter range where outer track crosses brook
      let bridgeStartU = 0.08;
      let bridgeEndU = 0.17;
      let minBridgeDist = Infinity;
      let bridgeCenterU = 0.12;
      for (let i = 0; i < 200; i++) {
        const u = i / 200;
        const p = outerCurve.getPointAt(u);
        const d = distToSamples(p.x, p.z, brookSamples);
        if (d < minBridgeDist && p.x > 1.5 && p.z > 0.2) {
          minBridgeDist = d;
          bridgeCenterU = u;
        }
      }
      bridgeStartU = bridgeCenterU - 0.036;
      bridgeEndU = bridgeCenterU + 0.036;

      dioramaRoot.add(
        buildTrackMeshes(outerCurve, sleeperMat, railMat, ballastMat, [bridgeStartU, bridgeEndU])
      );
      dioramaRoot.add(buildTrackMeshes(innerCurve, sleeperMat, railMat, ballastMat));

      // ---- 4. Handcrafted Wooden Trestle Bridge over the Brook ----
      const timberMat = new THREE.MeshStandardMaterial({ color: 0x6a4326, roughness: 0.84 });
      const darkTimberMat = new THREE.MeshStandardMaterial({ color: 0x4b2f1a, roughness: 0.88 });
      const bridgeGroup = new THREE.Group();
      const bents = 6;
      for (let i = 0; i <= bents; i++) {
        const u = THREE.MathUtils.lerp(bridgeStartU, bridgeEndU, i / bents);
        const p = outerCurve.getPointAt(u);
        const t = outerCurve.getTangentAt(u).setY(0).normalize();
        const right = new THREE.Vector3().crossVectors(t, upVec).normalize();

        const bent = new THREE.Group();
        bent.position.set(p.x, TRACK_Y - 0.08, p.z);
        const basis = new THREE.Matrix4().makeBasis(right, upVec, t);
        bent.quaternion.setFromRotationMatrix(basis);

        // Cross cap beam under sleepers
        const cap = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.075, 0.095), darkTimberMat);
        cap.castShadow = true;
        bent.add(cap);

        // Battered timber legs descending cleanly into stream bed
        const legHeight = 0.56;
        for (const side of [-1, 1]) {
          const leg = new THREE.Mesh(new THREE.BoxGeometry(0.068, legHeight, 0.068), timberMat);
          leg.position.set(side * 0.28, -legHeight * 0.5, 0);
          leg.rotation.z = side * 0.14;
          leg.castShadow = true;
          bent.add(leg);
        }

        // Cross X-bracing
        const brace = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.036, 0.036), timberMat);
        brace.position.set(0, -0.25, 0);
        brace.rotation.z = 0.52;
        const brace2 = brace.clone();
        brace2.rotation.z = -0.52;
        bent.add(brace, brace2);

        bridgeGroup.add(bent);
      }

      // Bridge stringers & safety side guardrails
      const bridgeSegs = 22;
      for (let i = 0; i < bridgeSegs; i++) {
        const u0 = THREE.MathUtils.lerp(bridgeStartU, bridgeEndU, i / bridgeSegs);
        const u1 = THREE.MathUtils.lerp(bridgeStartU, bridgeEndU, (i + 1) / bridgeSegs);
        const p0 = outerCurve.getPointAt(u0);
        const p1 = outerCurve.getPointAt(u1);
        const mid = p0.clone().lerp(p1, 0.5);
        const dir = p1.clone().sub(p0);
        const len = dir.length() + 0.02;
        dir.y = 0;
        dir.normalize();
        const right = new THREE.Vector3().crossVectors(dir, upVec).normalize();

        for (const side of [-1, 1]) {
          const stringer = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.09, len), darkTimberMat);
          stringer.position.set(mid.x + right.x * side * 0.22, TRACK_Y - 0.085, mid.z + right.z * side * 0.22);
          stringer.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, upVec, dir));
          bridgeGroup.add(stringer);

          const guardrail = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, len), timberMat);
          guardrail.position.set(mid.x + right.x * side * 0.34, TRACK_Y + 0.14, mid.z + right.z * side * 0.34);
          guardrail.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, upVec, dir));
          bridgeGroup.add(guardrail);
        }
      }
      dioramaRoot.add(bridgeGroup);

      // ---- 5. Mossy Stone Railway Tunnel (Northern Ridge along Inner Loop) ----
      // Find northernmost span of innerCurve
      let tunnelEntryU = 0.42;
      let tunnelExitU = 0.61;
      let minInnerZ = Infinity;
      let peakU = 0.5;
      for (let i = 0; i < 200; i++) {
        const u = i / 200;
        const p = innerCurve.getPointAt(u);
        if (p.z < minInnerZ) {
          minInnerZ = p.z;
          peakU = u;
        }
      }
      tunnelEntryU = peakU - 0.085;
      tunnelExitU = peakU + 0.085;

      const tunnelGroup = new THREE.Group();
      const tunnelStoneMat = new THREE.MeshStandardMaterial({
        color: 0x76746e,
        roughness: 0.92,
        flatShading: true,
      });
      const tunnelDarkMat = new THREE.MeshBasicMaterial({ color: 0x0c0e12 });

      const entryPt = innerCurve.getPointAt(tunnelEntryU);
      const entryTan = innerCurve.getTangentAt(tunnelEntryU).setY(0).normalize();
      const entryPortal = createStonePortal(tunnelStoneMat, tunnelDarkMat);
      entryPortal.position.set(entryPt.x, TRACK_Y - 0.02, entryPt.z);
      entryPortal.lookAt(entryPt.clone().add(entryTan));
      tunnelGroup.add(entryPortal);

      const exitPt = innerCurve.getPointAt(tunnelExitU);
      const exitTan = innerCurve.getTangentAt(tunnelExitU).setY(0).normalize();
      const exitPortal = createStonePortal(tunnelStoneMat, tunnelDarkMat);
      exitPortal.position.set(exitPt.x, TRACK_Y - 0.02, exitPt.z);
      exitPortal.lookAt(exitPt.clone().sub(exitTan));
      tunnelGroup.add(exitPortal);

      // Sculpt hollow rock hill OVER the tunnel track so zero rock clips the passing train!
      const hillSegs = 12;
      const hillGrassMat = new THREE.MeshStandardMaterial({
        color: 0x3b5b2c,
        roughness: 0.95,
        flatShading: true,
      });
      for (let i = 0; i <= hillSegs; i++) {
        const frac = i / hillSegs;
        const u = THREE.MathUtils.lerp(tunnelEntryU, tunnelExitU, frac);
        const p = innerCurve.getPointAt(u);
        const tan = innerCurve.getTangentAt(u).setY(0).normalize();
        const right = new THREE.Vector3().crossVectors(tan, upVec).normalize();

        // Outer & inner side cliff boulders flanking the bore
        for (const side of [-1, 1]) {
          const rockH = 1.05 + Math.sin(frac * Math.PI) * 0.55;
          const b = new THREE.Mesh(
            new THREE.DodecahedronGeometry(0.68 + rand() * 0.14, 1),
            i % 2 === 0 ? rockMat : mossRockMat
          );
          b.scale.set(0.88, rockH * 0.92, 0.92);
          b.position.set(p.x + right.x * side * 1.04, TRACK_Y + 0.52, p.z + right.z * side * 1.04);
          b.rotation.set(rand() * 0.5, rand() * Math.PI, rand() * 0.3);
          b.castShadow = true;
          b.receiveShadow = true;
          tunnelGroup.add(b);
        }

        // Mossy grass cap arch spanning strictly above clearance height (y >= TRACK_Y + 1.25)
        const capW = 1.65 + Math.sin(frac * Math.PI) * 0.45;
        const capH = 0.65 + Math.sin(frac * Math.PI) * 0.5;
        const capRock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.75, 1), hillGrassMat);
        capRock.scale.set(capW * 0.72, capH * 0.62, 0.92);
        capRock.position.set(p.x, TRACK_Y + 1.48 + Math.sin(frac * Math.PI) * 0.18, p.z);
        capRock.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, upVec, tan));
        capRock.castShadow = true;
        capRock.receiveShadow = true;
        tunnelGroup.add(capRock);
      }

      // Inner dark tunnel liner shell to hide any seam gaps inside the mossy hill
      const linerCeilingGeom = new THREE.BoxGeometry(1.16, 0.14, 0.56);
      const linerWallGeom = new THREE.BoxGeometry(0.14, 0.72, 0.56);
      for (let i = 0; i < 10; i++) {
        const u = THREE.MathUtils.lerp(tunnelEntryU + 0.008, tunnelExitU - 0.008, i / 9);
        const p = innerCurve.getPointAt(u);
        const tan = innerCurve.getTangentAt(u).setY(0).normalize();
        const holder = new THREE.Group();
        holder.position.set(p.x, TRACK_Y + 0.56, p.z);
        holder.lookAt(p.clone().add(tan));

        const boxRoof = new THREE.Mesh(linerCeilingGeom, tunnelDarkMat);
        boxRoof.position.set(0, 0.56, 0);
        const wallL = new THREE.Mesh(linerWallGeom, tunnelDarkMat);
        wallL.position.set(-0.56, 0.2, 0);
        const wallR = new THREE.Mesh(linerWallGeom, tunnelDarkMat);
        wallR.position.set(0.56, 0.2, 0);
        holder.add(boxRoof, wallL, wallR);
        tunnelGroup.add(holder);
      }

      // Pine trees crowning the mossy tunnel ridge!
      for (let i = 0; i < 6; i++) {
        const frac = 0.14 + (i / 5) * 0.72;
        const u = THREE.MathUtils.lerp(tunnelEntryU, tunnelExitU, frac);
        const p = innerCurve.getPointAt(u);
        const tree = createPineTree(0.95 + rand() * 0.55, rand() - 0.5, rand);
        tree.position.set(p.x + (rand() - 0.5) * 0.8, TRACK_Y + 1.72 + Math.sin(frac * Math.PI) * 0.34, p.z + (rand() - 0.5) * 0.5);
        tunnelGroup.add(tree);
      }
      dioramaRoot.add(tunnelGroup);

      // ---- 6. Interactive Switch Stand Lever (道岔) at Front Junction ----
      const switchGroup = new THREE.Group();
      switchGroup.position.set(0.75, TRACK_Y - 0.04, 4.44);

      const switchBase = new THREE.Mesh(
        new THREE.BoxGeometry(0.32, 0.1, 0.32),
        new THREE.MeshStandardMaterial({ color: 0x3b3834, roughness: 0.7, metalness: 0.45 })
      );
      switchBase.position.y = 0.05;
      switchBase.castShadow = true;
      switchGroup.add(switchBase);

      const switchPost = new THREE.Mesh(
        new THREE.CylinderGeometry(0.032, 0.042, 0.56, 8),
        new THREE.MeshStandardMaterial({ color: 0x2a2c30, roughness: 0.55, metalness: 0.65 })
      );
      switchPost.position.y = 0.33;
      switchPost.castShadow = true;
      switchGroup.add(switchPost);

      const leverPivot = new THREE.Group();
      leverPivot.position.set(0, 0.12, 0);
      const leverArm = new THREE.Mesh(
        new THREE.CylinderGeometry(0.018, 0.018, 0.58, 6),
        new THREE.MeshStandardMaterial({ color: 0xc23b2b, roughness: 0.42, metalness: 0.25 })
      );
      leverArm.position.y = 0.29;
      const leverKnob = new THREE.Mesh(
        new THREE.SphereGeometry(0.068, 12, 10),
        new THREE.MeshStandardMaterial({ color: 0xd9a84e, roughness: 0.28, metalness: 0.85 })
      );
      leverKnob.position.y = 0.58;
      leverPivot.add(leverArm, leverKnob);
      switchGroup.add(leverPivot);

      const switchLanternMat = new THREE.MeshBasicMaterial({ color: 0x34d399 });
      const switchLantern = new THREE.Mesh(new THREE.OctahedronGeometry(0.088, 0), switchLanternMat);
      switchLantern.position.y = 0.68;
      switchGroup.add(switchLantern);

      const switchLight = new THREE.PointLight(0x34d399, 0.9, 2.2);
      switchLight.position.y = 0.72;
      switchGroup.add(switchLight);

      // Generous invisible hit sphere for easy clicking
      const switchHitMesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.55, 8, 8),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
      );
      switchHitMesh.position.y = 0.35;
      switchGroup.add(switchHitMesh);
      dioramaRoot.add(switchGroup);

      // Small animated point-blade indicator lying between frog rails
      const pointBlade = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.03, 0.035), brassTrimMat);
      pointBlade.position.set(0.35, TRACK_Y + 0.01, 3.85);
      dioramaRoot.add(pointBlade);

      // ---- 7. Timber Station Platform (山谷小站) ----
      const stationGroup = new THREE.Group();
      stationGroup.position.copy(stationPos);
      stationGroup.rotation.y = Math.PI / 2 - 0.08; // Parallel along west inner-outer pocket

      const platformMat = new THREE.MeshStandardMaterial({ color: 0x7b5638, roughness: 0.84 });
      const platform = new THREE.Mesh(new THREE.BoxGeometry(1.58, 0.14, 0.68), platformMat);
      platform.position.y = 0.07;
      platform.castShadow = true;
      platform.receiveShadow = true;
      stationGroup.add(platform);

      // Waiting shelter roof & posts
      for (const px of [-0.55, 0.55]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.042, 0.68, 8), darkTimberMat);
        post.position.set(px, 0.45, 0.16);
        post.castShadow = true;
        stationGroup.add(post);
      }
      const canopyRoof = new THREE.Mesh(
        new THREE.BoxGeometry(1.42, 0.06, 0.58),
        new THREE.MeshStandardMaterial({ color: 0x3b4e3e, roughness: 0.8, flatShading: true })
      );
      canopyRoof.position.set(0, 0.81, 0.08);
      canopyRoof.rotation.x = 0.18;
      canopyRoof.castShadow = true;
      stationGroup.add(canopyRoof);

      // Waiting bench
      const benchSeat = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.04, 0.18), timberMat);
      benchSeat.position.set(0, 0.25, 0.12);
      stationGroup.add(benchSeat);

      // Crisp Sign: 山谷小站
      const signTex = createSignTexture('山谷小站', '#2c3d32', '#f7e6c4', '#c99b4d', 256, 84);
      const signMat = new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.52 });
      const signBoard = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.28, 0.04), signMat);
      signBoard.position.set(0, 0.62, -0.02);
      signBoard.rotation.y = Math.PI; // Faces track / outer side
      const signBoardFront = signBoard.clone();
      signBoardFront.position.set(0, 0.96, 0.1);
      signBoardFront.rotation.y = 0; // Visible clearly from default camera!
      stationGroup.add(signBoard, signBoardFront);

      // Warm glowing station lamp
      const lampMat = new THREE.MeshStandardMaterial({
        color: 0xfff0c4,
        emissive: 0xffbe5c,
        emissiveIntensity: 2.1,
        roughness: 0.2,
        toneMapped: false,
      });
      const lampPost = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.03, 0.78, 8), new THREE.MeshStandardMaterial({ color: 0x26282d, metalness: 0.7 }));
      lampPost.position.set(-0.68, 0.48, -0.18);
      const lampBulb = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), lampMat);
      lampBulb.position.set(-0.68, 0.88, -0.18);
      const stationLight = new THREE.PointLight(0xffb85c, 1.8, 3.8);
      stationLight.position.set(-0.68, 0.92, -0.18);
      stationGroup.add(lampPost, lampBulb, stationLight);

      // 3 charming N-scale figurines grounded cleanly on 山谷小站 platform (y = 0.14)
      const stationScale = 0.72;
      const stationmaster = createMiniPerson({
        id: 'stationmaster',
        label: 'Stationmaster',
        pose: 'stand-station',
        scale: stationScale,
        outfitColor: '#253953',
        hat: 'peaked-cap',
        hatColor: '#1f2d40',
        prop: 'lantern',
        secondaryProp: 'flag',
      });
      stationmaster.group.position.set(-0.35, 0.14, -0.22);
      stationmaster.group.rotation.y = Math.PI + 0.12;
      stationGroup.add(stationmaster.group);

      const waitingPassenger = createMiniPerson({
        id: 'waiting-passenger',
        label: 'Waiting Passenger',
        pose: 'sit-chill',
        scale: stationScale,
        outfitColor: '#7a4f44',
        scarfColor: '#c9433d',
        hairStyle: 'bob',
      });
      // Bench seat top is y = 0.27; thigh underside sits at local y = 0.12 * scale
      waitingPassenger.group.position.set(-0.08, 0.27 - 0.12 * stationScale, 0.13);
      waitingPassenger.group.rotation.y = 0.08;
      stationGroup.add(waitingPassenger.group);

      const traveler = createMiniPerson({
        id: 'traveler',
        label: 'Traveler',
        pose: 'stand-station',
        scale: stationScale,
        outfitColor: '#5c7c68',
        hat: 'beret',
        hatColor: '#b8764a',
        prop: 'suitcase',
      });
      traveler.group.position.set(0.58, 0.14, -0.06);
      traveler.group.rotation.y = -0.35;
      stationGroup.add(traveler.group);

      const stationPeople = [stationmaster, waitingPassenger, traveler];
      const stationPeopleIds = ['stationmaster', 'waiting-passenger', 'traveler'];

      // Visiting wandering orange tabby cat waiting patiently on the 山谷小站 platform
      const wanderingCat = createMiniOrangeCat(0.9);
      wanderingCat.group.position.set(0.38, 0.14, -0.14);
      wanderingCat.group.rotation.y = 0.35;
      wanderingCat.group.visible = getCatHostScene() === 'forest-train';
      stationGroup.add(wanderingCat.group);

      dioramaRoot.add(stationGroup);

      // ---- 7b. Two New Charming Mini Halts (东岸溪畔台 & 北坡木屋站) & Dispatch Stops ----
      const haltLights: THREE.PointLight[] = [];
      const extraSignTextures: THREE.CanvasTexture[] = [];

      const createBeaconRing = (colorHex: number) => {
        const beaconGroup = new THREE.Group();
        const beaconMat = new THREE.MeshBasicMaterial({
          color: colorHex,
          transparent: true,
          opacity: 0.92,
          toneMapped: false,
        });
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.028, 8, 28), beaconMat);
        ring.rotation.x = Math.PI / 2;
        beaconGroup.add(ring);

        const beaconHaloMat = new THREE.MeshBasicMaterial({
          color: colorHex,
          transparent: true,
          opacity: 0.34,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          toneMapped: false,
        });
        const halo = new THREE.Mesh(new THREE.RingGeometry(0.16, 0.3, 28), beaconHaloMat);
        halo.rotation.x = Math.PI / 2;
        beaconGroup.add(halo);

        const dot = new THREE.Mesh(new THREE.OctahedronGeometry(0.068, 0), beaconMat);
        dot.position.y = 0.16;
        beaconGroup.add(dot);

        return { beaconGroup, beaconMat, beaconHaloMat };
      };

      const createMiniHalt = (
        label: string,
        signBg: string,
        signAccent: string,
        haltPos: THREE.Vector3,
        trackPt: THREE.Vector3
      ): THREE.Group => {
        const halt = new THREE.Group();
        halt.position.copy(haltPos);
        const towardTrack = new THREE.Vector3(trackPt.x - haltPos.x, 0, trackPt.z - haltPos.z).normalize();
        const xAxis = new THREE.Vector3().crossVectors(upVec, towardTrack).normalize();
        halt.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, upVec, towardTrack));

        // Compact timber dock deck (top strictly at local y = 0.14)
        const deck = new THREE.Mesh(new THREE.BoxGeometry(1.14, 0.14, 0.48), platformMat);
        deck.position.y = 0.07;
        deck.castShadow = true;
        deck.receiveShadow = true;
        halt.add(deck);

        // Timber fascia edge strip facing the track
        const edgeStrip = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.032, 0.04), darkTimberMat);
        edgeStrip.position.set(0, 0.125, 0.23);
        halt.add(edgeStrip);

        // Corner timber stilts grounding deck cleanly into slope
        for (const sx of [-0.46, 0.46]) {
          for (const sz of [-0.16, 0.16]) {
            const stilt = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.36, 0.065), darkTimberMat);
            stilt.position.set(sx, -0.14, sz);
            stilt.castShadow = true;
            halt.add(stilt);
          }
        }

        // Tiny timber shelter posts & pitched roof (set toward back edge away from rail)
        for (const px of [-0.34, 0.34]) {
          const post = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.034, 0.56, 7), darkTimberMat);
          post.position.set(px, 0.41, -0.12);
          post.castShadow = true;
          halt.add(post);
        }
        const roof = new THREE.Mesh(
          new THREE.BoxGeometry(0.86, 0.052, 0.42),
          new THREE.MeshStandardMaterial({ color: 0x3b5241, roughness: 0.82, flatShading: true })
        );
        roof.position.set(0, 0.71, -0.09);
        roof.rotation.x = -0.16;
        roof.castShadow = true;
        halt.add(roof);

        // Small wooden waiting bench
        const bench = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.036, 0.13), timberMat);
        bench.position.set(0.14, 0.23, -0.11);
        bench.castShadow = true;
        halt.add(bench);

        // Double-sided wooden signpost
        const haltSignTex = createSignTexture(label, signBg, '#f9ebd0', signAccent, 256, 76);
        extraSignTextures.push(haltSignTex);
        const haltSignMat = new THREE.MeshStandardMaterial({ map: haltSignTex, roughness: 0.5 });
        const signA = new THREE.Mesh(new THREE.BoxGeometry(0.74, 0.22, 0.032), haltSignMat);
        signA.position.set(0, 0.85, -0.09);
        const signB = signA.clone();
        signB.position.set(0, 0.58, -0.14);
        signB.rotation.y = Math.PI;
        halt.add(signA, signB);

        // Warm glowing lantern (toneMapped: false via shared lampMat)
        const lPost = new THREE.Mesh(
          new THREE.CylinderGeometry(0.018, 0.026, 0.66, 8),
          new THREE.MeshStandardMaterial({ color: 0x26282d, metalness: 0.7 })
        );
        lPost.position.set(0.46, 0.44, 0.11);
        const lBulb = new THREE.Mesh(new THREE.SphereGeometry(0.068, 10, 8), lampMat);
        lBulb.position.set(0.46, 0.79, 0.11);
        const hLight = new THREE.PointLight(0xffb85c, 1.5, 3.2);
        hLight.position.set(0.46, 0.82, 0.11);
        haltLights.push(hLight);
        halt.add(lPost, lBulb, hLight);

        dioramaRoot.add(halt);
        return halt;
      };

      const eastHaltGroup = createMiniHalt(
        '东岸溪畔台',
        '#2b4036',
        '#f59e0b',
        eastHaltPos,
        eastTrackPt
      );
      const northHaltGroup = createMiniHalt(
        '北坡木屋站',
        '#22354a',
        '#38bdf8',
        northHaltPos,
        northTrackPt
      );

      // Dispatch waiting passengers (strictly grounded on each stop's platform top local y = 0.14)
      const dispatchWestPassenger = createMiniPerson({
        id: 'dispatch-west',
        label: 'West Dispatch Passenger',
        pose: 'stand-station',
        scale: 0.72,
        outfitColor: '#e07a5f',
        scarfColor: '#f4c95d',
        hairStyle: 'ponytail',
        prop: 'suitcase',
      });
      dispatchWestPassenger.group.position.set(0.14, 0.14, -0.24);
      dispatchWestPassenger.group.rotation.y = Math.PI;
      stationGroup.add(dispatchWestPassenger.group);

      const dispatchEastPassenger = createMiniPerson({
        id: 'dispatch-east',
        label: 'East Dispatch Passenger',
        pose: 'stand-station',
        scale: 0.72,
        outfitColor: '#d9922b',
        hat: 'straw-hat',
        hatColor: '#ecd298',
        prop: 'lantern',
      });
      dispatchEastPassenger.group.position.set(-0.22, 0.14, 0.11);
      dispatchEastPassenger.group.rotation.y = 0;
      eastHaltGroup.add(dispatchEastPassenger.group);

      const dispatchNorthPassenger = createMiniPerson({
        id: 'dispatch-north',
        label: 'North Dispatch Passenger',
        pose: 'stand-station',
        scale: 0.72,
        outfitColor: '#4d8fc9',
        hat: 'beret',
        hatColor: '#f3ead8',
        prop: 'coffee',
      });
      dispatchNorthPassenger.group.position.set(-0.2, 0.14, 0.11);
      dispatchNorthPassenger.group.rotation.y = 0;
      northHaltGroup.add(dispatchNorthPassenger.group);

      const dispatchPeople = [dispatchWestPassenger, dispatchEastPassenger, dispatchNorthPassenger];
      const dispatchPeopleIds = ['dispatch-west', 'dispatch-east', 'dispatch-north'];

      // Glowing beacon rings: warm amber (#f59e0b) for outer loop, sky blue (#38bdf8) for inner loop
      const westBeacon = createBeaconRing(0xf59e0b);
      westBeacon.beaconGroup.position.set(0, 1.48, 0);
      stationGroup.add(westBeacon.beaconGroup);

      const eastBeacon = createBeaconRing(0xf59e0b);
      eastBeacon.beaconGroup.position.set(0, 1.38, 0);
      eastHaltGroup.add(eastBeacon.beaconGroup);

      const northBeacon = createBeaconRing(0x38bdf8);
      northBeacon.beaconGroup.position.set(0, 1.38, 0);
      northHaltGroup.add(northBeacon.beaconGroup);

      const stops: StopDef[] = [
        {
          id: 'west',
          label: STOP_LABELS.west,
          loop: 'outer',
          pickupPos: westTrackPt.clone(),
          beaconGroup: westBeacon.beaconGroup,
          beaconMat: westBeacon.beaconMat,
          beaconHaloMat: westBeacon.beaconHaloMat,
          beaconBaseY: 1.48,
          passenger: dispatchWestPassenger,
          active: false,
          boardingTimer: 0,
          cooldown: 0,
        },
        {
          id: 'east',
          label: STOP_LABELS.east,
          loop: 'outer',
          pickupPos: eastTrackPt.clone(),
          beaconGroup: eastBeacon.beaconGroup,
          beaconMat: eastBeacon.beaconMat,
          beaconHaloMat: eastBeacon.beaconHaloMat,
          beaconBaseY: 1.38,
          passenger: dispatchEastPassenger,
          active: true,
          boardingTimer: 0,
          cooldown: 0,
        },
        {
          id: 'north',
          label: STOP_LABELS.north,
          loop: 'inner',
          pickupPos: northTrackPt.clone(),
          beaconGroup: northBeacon.beaconGroup,
          beaconMat: northBeacon.beaconMat,
          beaconHaloMat: northBeacon.beaconHaloMat,
          beaconBaseY: 1.38,
          passenger: dispatchNorthPassenger,
          active: true,
          boardingTimer: 0,
          cooldown: 0,
        },
      ];

      const syncStopVisuals = () => {
        const enabled = settingsRef.current.dispatchMode;
        for (const s of stops) {
          s.beaconGroup.visible = enabled && s.active;
          s.passenger.group.visible = enabled && (s.active || s.boardingTimer > 0);
        }
      };
      syncStopVisuals();
      setActiveStopIds(stops.filter((s) => s.active).map((s) => s.id));

      // ---- 8. Cozy Log Cabin in Central Alpine Meadow ----
      const windowGlowMat = new THREE.MeshStandardMaterial({
        color: 0xffdf9e,
        emissive: 0xffaa44,
        emissiveIntensity: 1.9,
        roughness: 0.25,
        toneMapped: false,
      });

      const cabinGroup = new THREE.Group();
      const cabinY = getTerrainY(-0.55, -0.05) - 0.05;
      cabinGroup.position.set(-0.55, cabinY, -0.05);
      cabinGroup.rotation.y = 0.42;

      const cabinWallMat = new THREE.MeshStandardMaterial({ color: 0x805130, roughness: 0.86 });
      const cabinRoofMat = new THREE.MeshStandardMaterial({ color: 0x4d3629, roughness: 0.88, flatShading: true });
      const cabinBody = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.76, 1.05), cabinWallMat);
      cabinBody.position.y = 0.42;
      cabinBody.castShadow = true;
      cabinBody.receiveShadow = true;
      cabinGroup.add(cabinBody);

      // Stacked log eaves detail
      for (let i = 0; i < 4; i++) {
        for (const side of [-1, 1]) {
          const logEnd = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 1.5, 8), cabinWallMat);
          logEnd.rotation.z = Math.PI / 2;
          logEnd.position.set(0, 0.14 + i * 0.17, side * 0.51);
          cabinGroup.add(logEnd);
        }
      }

      // Pitched shingle roof
      const roofShape = new THREE.Shape();
      roofShape.moveTo(-0.74, 0);
      roofShape.lineTo(0.74, 0);
      roofShape.lineTo(0, 0.58);
      roofShape.closePath();
      const roofGeom = new THREE.ExtrudeGeometry(roofShape, { depth: 1.66, bevelEnabled: false });
      roofGeom.translate(0, 0, -0.83);
      roofGeom.rotateY(Math.PI / 2);
      const cabinRoof = new THREE.Mesh(roofGeom, cabinRoofMat);
      cabinRoof.position.y = 0.76;
      cabinRoof.castShadow = true;
      cabinRoof.receiveShadow = true;
      cabinGroup.add(cabinRoof);

      // Stone chimney
      const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.78, 0.24), rockMat);
      chimney.position.set(0.42, 1.08, -0.24);
      chimney.castShadow = true;
      cabinGroup.add(chimney);

      // Warm glowing windows & doorway
      const door = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.46, 0.05), darkTimberMat);
      door.position.set(-0.22, 0.27, 0.53);
      cabinGroup.add(door);

      const cWinFront = new THREE.Mesh(new THREE.PlaneGeometry(0.32, 0.26), windowGlowMat);
      cWinFront.position.set(0.26, 0.46, 0.532);
      const cWinSide = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.26), windowGlowMat);
      cWinSide.position.set(0.695, 0.46, 0.05);
      cWinSide.rotation.y = Math.PI / 2;
      const cWinBack = cWinFront.clone();
      cWinBack.position.set(-0.18, 0.46, -0.532);
      cWinBack.rotation.y = Math.PI;
      cabinGroup.add(cWinFront, cWinSide, cWinBack);

      const cabinLight = new THREE.PointLight(0xffaa44, 2.2, 4.6);
      cabinLight.position.set(0.28, 0.55, 0.95);
      cabinGroup.add(cabinLight);

      // Firewood stack beside cabin
      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < 3; col++) {
          const wood = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.34, 6), timberMat);
          wood.rotation.x = Math.PI / 2;
          wood.position.set(-0.82 + col * 0.095, 0.1 + row * 0.085, 0.1);
          cabinGroup.add(wood);
        }
      }
      dioramaRoot.add(cabinGroup);

      // Soft rising chimney smoke puffs (pooled)
      const chimneyPuffs: ChimneyPuff[] = [];
      const puffGeom = new THREE.SphereGeometry(0.14, 8, 8);
      for (let i = 0; i < 10; i++) {
        const mat = new THREE.MeshBasicMaterial({ color: 0xe6e4de, transparent: true, opacity: 0, depthWrite: false });
        const mesh = new THREE.Mesh(puffGeom, mat);
        dioramaRoot.add(mesh);
        chimneyPuffs.push({
          mesh,
          mat,
          age: (i / 10) * 4.5,
          life: 4.5,
          driftX: 0.18 + rand() * 0.12,
          driftZ: -0.06 + (rand() - 0.5) * 0.12,
        });
      }

      // ---- 9. Lush Tiered Pine Forest & Mossy Boulders (Clear of Tracks!) ----
      const placedTrees: THREE.Vector2[] = [];
      for (let attempt = 0; attempt < 360 && placedTrees.length < 44; attempt++) {
        const r = Math.sqrt(rand()) * (TERRAIN_RADIUS - 0.55);
        const ang = rand() * Math.PI * 2;
        const tx = Math.cos(ang) * r;
        const tz = Math.sin(ang) * r;

        if (distToSamples(tx, tz, outerSamples) < 0.82) continue;
        if (distToSamples(tx, tz, innerSamples) < 0.82) continue;
        if (distToSamples(tx, tz, brookSamples) < 0.72) continue;
        if (Math.hypot(tx + 0.55, tz + 0.05) < 1.55) continue; // Cabin clearing
        if (Math.hypot(tx + 4.02, tz - 0.82) < 1.35) continue; // Station clearing
        if (Math.hypot(tx - eastHaltPos.x, tz - eastHaltPos.z) < 1.25) continue; // East halt clearing
        if (Math.hypot(tx - northHaltPos.x, tz - northHaltPos.z) < 1.25) continue; // North halt clearing
        if (Math.hypot(tx - 0.75, tz - 4.44) < 0.95) continue; // Switch lever clearing
        if (tz < -1.8 && Math.abs(tx) < 2.2) continue; // Tunnel portal corridor (already crowned)

        let tooClose = false;
        for (const p of placedTrees) {
          if (Math.hypot(p.x - tx, p.y - tz) < 0.68) {
            tooClose = true;
            break;
          }
        }
        if (tooClose) continue;

        placedTrees.push(new THREE.Vector2(tx, tz));
        const treeHeight = 0.82 + rand() * 0.75;
        const pine = createPineTree(treeHeight, rand() - 0.5, rand);
        pine.position.set(tx, getTerrainY(tx, tz) - 0.04, tz);
        pine.rotation.z = (rand() - 0.5) * 0.05;
        dioramaRoot.add(pine);
      }

      // Mossy boulders & tiny wildflower speckles
      for (let i = 0; i < 24; i++) {
        const r = 0.7 + rand() * (TERRAIN_RADIUS - 1.2);
        const ang = rand() * Math.PI * 2;
        const bx = Math.cos(ang) * r;
        const bz = Math.sin(ang) * r;
        if (distToSamples(bx, bz, outerSamples) < 0.68) continue;
        if (distToSamples(bx, bz, innerSamples) < 0.68) continue;
        if (Math.hypot(bx + 0.55, bz + 0.05) < 1.15) continue;
        if (Math.hypot(bx - eastHaltPos.x, bz - eastHaltPos.z) < 1.1) continue;
        if (Math.hypot(bx - northHaltPos.x, bz - northHaltPos.z) < 1.1) continue;

        const boulder = new THREE.Mesh(
          new THREE.DodecahedronGeometry(0.14 + rand() * 0.16, 0),
          rand() > 0.4 ? rockMat : mossRockMat
        );
        boulder.scale.set(1.2, 0.72 + rand() * 0.28, 1.0);
        boulder.position.set(bx, getTerrainY(bx, bz) + 0.03, bz);
        boulder.rotation.set(rand() * 0.4, rand() * Math.PI, rand() * 0.3);
        boulder.castShadow = true;
        boulder.receiveShadow = true;
        dioramaRoot.add(boulder);
      }

      // Subtle glowing fireflies for dusk/night charm
      const fireflyCount = 26;
      const fireflyPositions = new Float32Array(fireflyCount * 3);
      const fireflies: FireflyItem[] = [];
      for (let i = 0; i < fireflyCount; i++) {
        const f: FireflyItem = {
          angle: rand() * Math.PI * 2,
          radius: 0.9 + rand() * 4.4,
          baseY: 0.65 + rand() * 1.45,
          speed: 0.12 + rand() * 0.22,
          phase: rand() * Math.PI * 2,
        };
        fireflies.push(f);
        fireflyPositions[i * 3] = Math.cos(f.angle) * f.radius;
        fireflyPositions[i * 3 + 1] = f.baseY;
        fireflyPositions[i * 3 + 2] = Math.sin(f.angle) * f.radius;
      }
      const fireflyGeom = new THREE.BufferGeometry();
      fireflyGeom.setAttribute('position', new THREE.BufferAttribute(fireflyPositions, 3));
      const fireflyTex = createSoftGlowTexture('rgba(255,244,160,1)', 'rgba(255,198,80,0.28)');
      const fireflyMat = new THREE.PointsMaterial({
        size: 0.28,
        map: fireflyTex,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const fireflyPoints = new THREE.Points(fireflyGeom, fireflyMat);
      dioramaRoot.add(fireflyPoints);

      // Valley prosperity twinkling golden fireflies (progressively unlocked as Lv.1 -> Lv.5)
      const MAX_PROSPERITY_FIREFLIES = 52;
      const prosperityPositions = new Float32Array(MAX_PROSPERITY_FIREFLIES * 3);
      const prosperityItems: FireflyItem[] = [];
      for (let i = 0; i < MAX_PROSPERITY_FIREFLIES; i++) {
        const f: FireflyItem = {
          angle: rand() * Math.PI * 2,
          radius: 0.75 + rand() * 4.85,
          baseY: 0.7 + rand() * 1.95,
          speed: 0.1 + rand() * 0.24,
          phase: rand() * Math.PI * 2,
        };
        prosperityItems.push(f);
        prosperityPositions[i * 3] = Math.cos(f.angle) * f.radius;
        prosperityPositions[i * 3 + 1] = f.baseY;
        prosperityPositions[i * 3 + 2] = Math.sin(f.angle) * f.radius;
      }
      const prosperityGeom = new THREE.BufferGeometry();
      prosperityGeom.setAttribute('position', new THREE.BufferAttribute(prosperityPositions, 3));
      const prosperityTex = createSoftGlowTexture('rgba(255,238,140,1)', 'rgba(245,158,11,0.34)');
      const prosperityMat = new THREE.PointsMaterial({
        size: 0.34,
        map: prosperityTex,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      });
      const prosperityPoints = new THREE.Points(prosperityGeom, prosperityMat);
      const updateProsperityDrawRange = (delivered: number) => {
        const lvl = computeValleyLevel(delivered);
        const visibleCount = Math.min(MAX_PROSPERITY_FIREFLIES, (lvl - 1) * 13);
        prosperityGeom.setDrawRange(0, visibleCount);
        const mode = settingsRef.current.lighting;
        if (mode === 'day') {
          prosperityMat.opacity = lvl > 1 ? 0.36 : 0.0;
        } else if (mode === 'dusk') {
          prosperityMat.opacity = 0.88;
        } else {
          prosperityMat.opacity = 1.0;
        }
      };
      updateProsperityDrawRange(deliveredRef.current);
      dioramaRoot.add(prosperityPoints);

      // ---- 10. Animated Steam Locomotive + Tender + 2 Passenger Cars ----
      const headlampMat = new THREE.MeshStandardMaterial({
        color: 0xfff3c4,
        emissive: 0xffd570,
        emissiveIntensity: 2.3,
        roughness: 0.15,
        toneMapped: false,
      });
      const headlampConeMat = new THREE.MeshBasicMaterial({
        color: 0xffd27a,
        transparent: true,
        opacity: 0.24,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const headlampLight = new THREE.PointLight(0xffd27a, 3.2, 6.2);

      const locoBuilt = createLocomotive(windowGlowMat, headlampMat, headlampConeMat, headlampLight);
      const tenderBuilt = createCoalTender();
      const car1Built = createPassengerCar(windowGlowMat);
      const car2Built = createPassengerCar(windowGlowMat);

      dioramaRoot.add(locoBuilt.group, tenderBuilt.group, car1Built.group, car2Built.group);

      // Start locomotive approaching the scenic wooden trestle bridge!
      const leadStart = outerLen * 0.068;
      const units: TrainUnit[] = [
        {
          group: locoBuilt.group,
          wheels: locoBuilt.wheels,
          rods: locoBuilt.rods,
          loop: 'outer',
          dist: leadStart,
          offsetFromLead: 0,
          isLocomotive: true,
        },
        {
          group: tenderBuilt.group,
          wheels: tenderBuilt.wheels,
          rods: [],
          loop: 'outer',
          dist: (leadStart - 1.24 + outerLen) % outerLen,
          offsetFromLead: 1.24,
          isLocomotive: false,
        },
        {
          group: car1Built.group,
          wheels: car1Built.wheels,
          rods: [],
          loop: 'outer',
          dist: (leadStart - 2.48 + outerLen) % outerLen,
          offsetFromLead: 2.48,
          isLocomotive: false,
        },
        {
          group: car2Built.group,
          wheels: car2Built.wheels,
          rods: [],
          loop: 'outer',
          dist: (leadStart - 3.9 + outerLen) % outerLen,
          offsetFromLead: 3.9,
          isLocomotive: false,
        },
      ];

      // Pooled soft white steam puffs (zero GC per frame)
      const steamPool: SteamPuff[] = [];
      const steamGeom = new THREE.IcosahedronGeometry(0.14, 1);
      for (let i = 0; i < 38; i++) {
        const mat = new THREE.MeshLambertMaterial({
          color: 0xf4f4f0,
          transparent: true,
          opacity: 0,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(steamGeom, mat);
        mesh.visible = false;
        dioramaRoot.add(mesh);
        steamPool.push({
          mesh,
          mat,
          vel: new THREE.Vector3(),
          age: 0,
          life: 1.8,
          baseScale: 0.65,
          active: false,
        });
      }

      let steamCursor = 0;
      const stackWorldPos = new THREE.Vector3();
      const spawnSteamPuff = (boostScale = 1.0, extraUp = 0) => {
        const p = steamPool[steamCursor];
        steamCursor = (steamCursor + 1) % steamPool.length;
        locoBuilt.stackTip.getWorldPosition(stackWorldPos);
        p.mesh.position.copy(stackWorldPos);
        p.mesh.visible = true;
        p.age = 0;
        p.life = 1.7 + rand() * 0.6;
        p.baseScale = (0.58 + rand() * 0.25) * boostScale;
        p.vel.set((rand() - 0.5) * 0.16, 0.72 + extraUp + rand() * 0.18, (rand() - 0.5) * 0.16);
        p.mat.opacity = 0.85;
        p.active = true;
      };

      // Lighting presets
      const applyLighting = (mode: LightingMode) => {
        scene.background = backdropTextures[mode];
        if (mode === 'day') {
          scene.fog = new THREE.FogExp2(0xd2e1e8, 0.011);
          hemiLight.color.setHex(0xd6ebff);
          hemiLight.groundColor.setHex(0x4b5c42);
          hemiLight.intensity = 1.08;
          sunLight.color.setHex(0xfff5e0);
          sunLight.intensity = 2.45;
          sunLight.position.set(11, 14, 9);
          rimLight.color.setHex(0x9bc7f0);
          rimLight.intensity = 0.55;
          windowGlowMat.emissiveIntensity = 0.35;
          lampMat.emissiveIntensity = 0.4;
          headlampMat.emissiveIntensity = 0.6;
          stationLight.intensity = 0.25;
          for (const hl of haltLights) hl.intensity = 0.2;
          cabinLight.intensity = 0.25;
          headlampLight.intensity = 0.4;
          headlampConeMat.opacity = 0.04;
          fireflyMat.opacity = 0.0;
          prosperityMat.opacity = computeValleyLevel(deliveredRef.current) > 1 ? 0.36 : 0.0;
          switchLight.intensity = 0.3;
          renderer.toneMappingExposure = 1.05;
        } else if (mode === 'dusk') {
          scene.fog = new THREE.FogExp2(0x2d3a54, 0.014);
          hemiLight.color.setHex(0x88a2d4);
          hemiLight.groundColor.setHex(0x3a2f2e);
          hemiLight.intensity = 0.72;
          sunLight.color.setHex(0xffb576);
          sunLight.intensity = 2.0;
          sunLight.position.set(12, 6.8, 7.5);
          rimLight.color.setHex(0x6b90e0);
          rimLight.intensity = 0.85;
          windowGlowMat.emissiveIntensity = 1.95;
          lampMat.emissiveIntensity = 2.0;
          headlampMat.emissiveIntensity = 2.3;
          stationLight.intensity = 2.0;
          for (const hl of haltLights) hl.intensity = 1.65;
          cabinLight.intensity = 2.4;
          headlampLight.intensity = 3.4;
          headlampConeMat.opacity = 0.25;
          fireflyMat.opacity = 0.78;
          prosperityMat.opacity = 0.88;
          switchLight.intensity = 0.95;
          renderer.toneMappingExposure = 1.1;
        } else {
          scene.fog = new THREE.FogExp2(0x0d1529, 0.018);
          hemiLight.color.setHex(0x3e598c);
          hemiLight.groundColor.setHex(0x161d29);
          hemiLight.intensity = 0.46;
          sunLight.color.setHex(0x9abbf0);
          sunLight.intensity = 0.98;
          sunLight.position.set(-8, 12, -6);
          rimLight.color.setHex(0x4b70b8);
          rimLight.intensity = 0.65;
          windowGlowMat.emissiveIntensity = 2.75;
          lampMat.emissiveIntensity = 2.55;
          headlampMat.emissiveIntensity = 2.6;
          stationLight.intensity = 3.2;
          for (const hl of haltLights) hl.intensity = 2.6;
          cabinLight.intensity = 3.4;
          headlampLight.intensity = 5.4;
          headlampConeMat.opacity = 0.4;
          fireflyMat.opacity = 1.0;
          prosperityMat.opacity = 1.0;
          switchLight.intensity = 1.45;
          renderer.toneMappingExposure = 1.14;
        }
      };

      let targetLoop: TrackLoop = settingsRef.current.trackLoop;
      let leverTargetRot = targetLoop === 'outer' ? -0.45 : 0.45;
      let leverCurRot = leverTargetRot;

      const applySwitch = (loop: TrackLoop, playSound: boolean) => {
        targetLoop = loop;
        settingsRef.current.trackLoop = loop;
        leverTargetRot = loop === 'outer' ? -0.45 : 0.45;
        const hex = loop === 'outer' ? 0x34d399 : 0xf97316;
        switchLanternMat.color.setHex(hex);
        switchLight.color.setHex(hex);
        if (mountedRef.current) {
          setActiveLoop((prev) => (prev === loop ? prev : loop));
        }
        if (playSound && !mutedRef.current) {
          sound.playSwitchClick();
        }
      };

      applyLighting(settingsRef.current.lighting);
      applySwitch(settingsRef.current.trackLoop, false);

      let whistleBurstTimer = 0;
      let whistleBurstCount = 0;
      let doubleWhistleTimer = 0;
      const triggerWhistle = () => {
        if (!mutedRef.current) {
          sound.playTrainWhistle();
        }
        whistleBurstCount = 3;
        whistleBurstTimer = 0;
      };
      const triggerDoubleWhistle = () => {
        triggerWhistle();
        whistleBurstCount = 5;
        doubleWhistleTimer = 0.34;
      };

      // Helper to pose each train unit strictly tangent on its assigned loop
      const tmpPos = new THREE.Vector3();
      const tmpTan = new THREE.Vector3();
      const tmpTarget = new THREE.Vector3();
      const positionUnits = (wheelAngle: number) => {
        for (const u of units) {
          const curve = u.loop === 'outer' ? outerCurve : innerCurve;
          const len = u.loop === 'outer' ? outerLen : innerLen;
          const norm = ((u.dist % len) + len) % len / len;
          curve.getPointAt(norm, tmpPos);
          curve.getTangentAt(norm, tmpTan);
          u.group.position.set(tmpPos.x, TRACK_Y + 0.015, tmpPos.z);
          tmpTarget.set(tmpPos.x + tmpTan.x, TRACK_Y + 0.015, tmpPos.z + tmpTan.z);
          u.group.lookAt(tmpTarget);

          for (const w of u.wheels) {
            w.rotation.x = wheelAngle;
          }
          if (u.rods.length > 0) {
            const oy = Math.sin(wheelAngle) * 0.04;
            const oz = Math.cos(wheelAngle) * 0.04;
            for (const r of u.rods) {
              r.position.y = 0.14 + oy;
              r.position.z = -0.2 + oz;
            }
          }
        }
      };

      // Raycasting interaction: click locomotive for whistle, click switch stand for turnout!
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      let downX = 0;
      let downY = 0;

      const onPointerDown = (e: PointerEvent) => {
        downX = e.clientX;
        downY = e.clientY;
      };

      const onPointerUp = (e: PointerEvent) => {
        if (Math.hypot(e.clientX - downX, e.clientY - downY) > 7) return;
        const rect = canvas.getBoundingClientRect();
        pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);

        const hitsCat = wanderingCat.group.visible
          ? raycaster.intersectObject(wanderingCat.group, true)
          : [];
        if (hitsCat.length > 0) {
          wanderingCat.triggerHappy();
          sound.playCatMeow();
          sendCatHome();
          showCatToast('小橘猫伸了个懒腰，溜回南洋茶室了');
          return;
        }

        const hitsPeople = raycaster.intersectObjects(
          stationPeople.map((p) => p.group),
          true
        );
        if (hitsPeople.length > 0) {
          const hitObj = hitsPeople[0].object;
          if (hitObj.userData.interactive === 'mini-person') {
            const pIdx = stationPeopleIds.indexOf(hitObj.userData.personId as string);
            if (pIdx >= 0) {
              stationPeople[pIdx].triggerReact();
              sound.playPersonGreet(pIdx);
              return;
            }
          }
        }

        const visibleDispatch = dispatchPeople.filter((p) => p.group.visible);
        if (visibleDispatch.length > 0) {
          const hitsDispatch = raycaster.intersectObjects(
            visibleDispatch.map((p) => p.group),
            true
          );
          if (hitsDispatch.length > 0) {
            const hitObj = hitsDispatch[0].object;
            if (hitObj.userData.interactive === 'mini-person') {
              const dIdx = dispatchPeopleIds.indexOf(hitObj.userData.personId as string);
              if (dIdx >= 0) {
                dispatchPeople[dIdx].triggerReact();
                sound.playPersonGreet(dIdx + 3);
                return;
              }
            }
          }
        }

        const hitsSwitch = raycaster.intersectObject(switchHitMesh, false);
        if (hitsSwitch.length > 0) {
          applySwitch(targetLoop === 'outer' ? 'inner' : 'outer', true);
          return;
        }

        const hitsLoco = raycaster.intersectObject(locoBuilt.group, true);
        if (hitsLoco.length > 0) {
          triggerWhistle();
        }
      };

      const onKeyDown = (e: KeyboardEvent) => {
        if (e.code !== 'Space') return;
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
        ) {
          return;
        }
        e.preventDefault();
        applySwitch(targetLoop === 'outer' ? 'inner' : 'outer', true);
      };

      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('pointerup', onPointerUp);
      window.addEventListener('keydown', onKeyDown);

      const unsubscribeCat = subscribeCatHost((host) => {
        wanderingCat.group.visible = host === 'forest-train';
        if (pausedRef.current) renderFrame();
      });

      // Animation loop (stops cleanly when paused)
      let rafId = 0;
      let lastTime = performance.now();
      let elapsed = 0;
      let wheelAngle = 0;
      let steamAccum = 0;
      let isDisposed = false;
      let stationmasterWaved = false;
      let dwellTimer = 0;
      let speedEase = 1.0;
      const pendingSpawns: number[] = [];

      const syncActiveStopIds = () => {
        if (mountedRef.current) {
          setActiveStopIds(stops.filter((s) => s.active).map((s) => s.id));
        }
      };

      const spawnNextOrder = () => {
        const currentActive = stops.filter((s) => s.active).length;
        if (currentActive >= MAX_ACTIVE_ORDERS) return;
        const preferred = stops.filter((s) => !s.active && s.cooldown <= 0.6);
        const candidates = preferred.length > 0 ? preferred : stops.filter((s) => !s.active);
        if (candidates.length === 0) return;
        const chosen = candidates[Math.floor(Math.random() * candidates.length)];
        chosen.active = true;
        chosen.boardingTimer = 0;
        syncStopVisuals();
        syncActiveStopIds();
      };

      const renderFrame = () => {
        composer.render();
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
        waterUniforms.uTime.value = elapsed;
        if (wanderingCat.group.visible) {
          wanderingCat.update(dt, elapsed);
        }
        for (const p of stationPeople) {
          p.update(dt, elapsed);
        }
        for (const s of stops) {
          if (s.cooldown > 0) s.cooldown = Math.max(0, s.cooldown - dt);
          if (s.boardingTimer > 0) {
            s.boardingTimer = Math.max(0, s.boardingTimer - dt);
            if (s.boardingTimer === 0 && !s.active) {
              s.passenger.group.visible = false;
            }
          }
          if (s.passenger.group.visible) {
            s.passenger.update(dt, elapsed);
          }
          if (s.beaconGroup.visible) {
            s.beaconGroup.position.y = s.beaconBaseY + Math.sin(elapsed * 2.9 + (s.id === 'north' ? 1.8 : 0)) * 0.085;
            s.beaconGroup.rotation.y = elapsed * 0.9;
            const pulse = 0.88 + Math.sin(elapsed * 3.8) * 0.14;
            s.beaconGroup.scale.setScalar(pulse);
            s.beaconHaloMat.opacity = 0.24 + (Math.sin(elapsed * 3.8) * 0.5 + 0.5) * 0.22;
          }
        }

        const locoNearStation = locoBuilt.group.position.distanceTo(stationPos) < 2.2;
        if (locoNearStation && !stationmasterWaved) {
          stationmaster.triggerGesture();
          stationmasterWaved = true;
        } else if (!locoNearStation) {
          stationmasterWaved = false;
        }

        // Smooth switch lever & rail point blade motion
        leverCurRot = THREE.MathUtils.lerp(leverCurRot, leverTargetRot, Math.min(1, dt * 10));
        leverPivot.rotation.z = leverCurRot;
        pointBlade.rotation.y = THREE.MathUtils.lerp(
          pointBlade.rotation.y,
          targetLoop === 'outer' ? 0.04 : 0.28,
          Math.min(1, dt * 10)
        );

        // Smooth dwell ease for station pickups
        if (dwellTimer > 0) {
          dwellTimer = Math.max(0, dwellTimer - dt);
          speedEase = THREE.MathUtils.lerp(speedEase, 0.0, Math.min(1, dt * 9.5));
        } else {
          speedEase = THREE.MathUtils.lerp(speedEase, 1.0, Math.min(1, dt * 4.5));
        }

        // Advance train smoothly along exact arc-length curves with frog switching
        const speedWorld = settingsRef.current.trainSpeed * 3.35 * speedEase;
        const ds = speedWorld * dt;
        wheelAngle += ds / 0.14;

        for (const u of units) {
          const curLen = u.loop === 'outer' ? outerLen : innerLen;
          u.dist += ds;
          if (u.dist >= curLen) {
            const overshoot = u.dist - curLen;
            u.loop = targetLoop;
            u.dist = overshoot;
          }
        }
        positionUnits(wheelAngle);

        // Dispatch Mode: pickup detection & 1.8s fresh order scheduler
        if (settingsRef.current.dispatchMode) {
          if (dwellTimer <= 0) {
            const locoPos = locoBuilt.group.position;
            const locoLoop = units[0].loop;
            for (const s of stops) {
              if (!s.active || s.cooldown > 0 || s.loop !== locoLoop) continue;
              if (locoPos.distanceTo(s.pickupPos) < 0.95) {
                s.active = false;
                s.boardingTimer = 0.72;
                s.cooldown = 4.2;
                s.passenger.triggerReact();
                if (s.id === 'west') {
                  stationmaster.triggerGesture();
                }
                dwellTimer = 0.78;
                triggerDoubleWhistle();
                const nextDelivered = deliveredRef.current + 1;
                deliveredRef.current = nextDelivered;
                saveDeliveredCount(nextDelivered);
                if (mountedRef.current) {
                  setDeliveredCount(nextDelivered);
                }
                if (!mutedRef.current) {
                  sound.playPentatonicChime(nextDelivered % 8);
                }
                updateProsperityDrawRange(nextDelivered);
                pendingSpawns.push(1.8);
                syncStopVisuals();
                syncActiveStopIds();
                break;
              }
            }
          }

          for (let i = pendingSpawns.length - 1; i >= 0; i--) {
            pendingSpawns[i] -= dt;
            if (pendingSpawns[i] <= 0) {
              pendingSpawns.splice(i, 1);
              spawnNextOrder();
            }
          }
        }

        // Gentle chugging steam puffs from smokestack
        if (speedWorld > 0.05) {
          steamAccum += dt * (0.6 + settingsRef.current.trainSpeed * speedEase * 2.1);
          if (steamAccum >= 1) {
            steamAccum -= 1;
            spawnSteamPuff(0.85 + Math.min(0.35, settingsRef.current.trainSpeed * 0.15));
          }
        } else {
          steamAccum += dt * 0.55;
          if (steamAccum >= 1) {
            steamAccum -= 1;
            spawnSteamPuff(0.75);
          }
        }

        // Second steam whistle blast for double pickup whistle
        if (doubleWhistleTimer > 0) {
          doubleWhistleTimer -= dt;
          if (doubleWhistleTimer <= 0) {
            if (!mutedRef.current) {
              sound.playTrainWhistle();
            }
            whistleBurstCount = Math.max(whistleBurstCount, 3);
            whistleBurstTimer = 0;
          }
        }

        // Whistle plume bursts!
        if (whistleBurstCount > 0) {
          whistleBurstTimer -= dt;
          if (whistleBurstTimer <= 0) {
            spawnSteamPuff(1.45, 0.55);
            whistleBurstCount--;
            whistleBurstTimer = 0.19;
          }
        }

        for (const p of steamPool) {
          if (!p.active) continue;
          p.age += dt;
          if (p.age >= p.life) {
            p.active = false;
            p.mesh.visible = false;
            continue;
          }
          const t = p.age / p.life;
          p.mesh.position.addScaledVector(p.vel, dt);
          p.vel.x += Math.sin(elapsed * 2 + p.age * 3) * dt * 0.08;
          const s = p.baseScale * (0.55 + t * 1.95);
          p.mesh.scale.setScalar(s);
          p.mat.opacity = Math.sin(Math.min(1, t * 4) * (Math.PI / 2)) * (1 - t) * 0.72;
        }

        // Cozy log cabin chimney smoke
        const cTopX = cabinGroup.position.x + Math.cos(cabinGroup.rotation.y) * 0.42 - Math.sin(cabinGroup.rotation.y) * 0.24;
        const cTopZ = cabinGroup.position.z - Math.sin(cabinGroup.rotation.y) * 0.42 - Math.cos(cabinGroup.rotation.y) * 0.24;
        for (const cp of chimneyPuffs) {
          cp.age += dt;
          if (cp.age >= cp.life) cp.age -= cp.life;
          const t = cp.age / cp.life;
          cp.mesh.position.set(
            cTopX + t * cp.driftX * 3.8 + Math.sin(elapsed + cp.age * 2) * 0.05,
            cabinY + 1.52 + t * 1.75,
            cTopZ + t * cp.driftZ * 3.8
          );
          cp.mesh.scale.setScalar(0.5 + t * 1.55);
          cp.mat.opacity = Math.sin(t * Math.PI) * 0.26;
        }

        // Soft drifting dusk/night fireflies
        const posAttr = fireflyGeom.getAttribute('position') as THREE.BufferAttribute;
        for (let i = 0; i < fireflies.length; i++) {
          const f = fireflies[i];
          f.angle += f.speed * dt;
          posAttr.setXYZ(
            i,
            Math.cos(f.angle) * f.radius,
            f.baseY + Math.sin(elapsed * 1.6 + f.phase) * 0.16,
            Math.sin(f.angle) * f.radius
          );
        }
        posAttr.needsUpdate = true;

        // Progressive twinkling golden valley prosperity fireflies
        const pVisibleCount = prosperityGeom.drawRange.count;
        if (pVisibleCount > 0) {
          const pAttr = prosperityGeom.getAttribute('position') as THREE.BufferAttribute;
          for (let i = 0; i < pVisibleCount; i++) {
            const f = prosperityItems[i];
            f.angle += f.speed * dt;
            pAttr.setXYZ(
              i,
              Math.cos(f.angle) * f.radius,
              f.baseY + Math.sin(elapsed * 2.1 + f.phase) * 0.22,
              Math.sin(f.angle) * f.radius
            );
          }
          pAttr.needsUpdate = true;
        }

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

      positionUnits(0);
      renderFrame();
      startLoop();

      applyLightingFnRef.current = (mode: LightingMode) => {
        applyLighting(mode);
        if (pausedRef.current) renderFrame();
      };

      applySwitchFnRef.current = (loop: TrackLoop, playSound: boolean) => {
        applySwitch(loop, playSound);
        if (pausedRef.current) renderFrame();
      };

      applyDispatchModeFnRef.current = () => {
        syncStopVisuals();
        if (pausedRef.current) renderFrame();
      };

      triggerActionFnRef.current = (key: string) => {
        if (key === 'whistle') {
          triggerWhistle();
        }
      };

      resetFnRef.current = () => {
        camera.position.copy(defaultCamPos);
        controls.target.copy(defaultTarget);
        controls.update();
        units[0].loop = 'outer';
        units[0].dist = leadStart;
        units[1].loop = 'outer';
        units[1].dist = (leadStart - 1.24 + outerLen) % outerLen;
        units[2].loop = 'outer';
        units[2].dist = (leadStart - 2.48 + outerLen) % outerLen;
        units[3].loop = 'outer';
        units[3].dist = (leadStart - 3.9 + outerLen) % outerLen;
        dwellTimer = 0;
        speedEase = 1.0;
        doubleWhistleTimer = 0;
        for (const s of stops) {
          s.cooldown = 0;
          s.boardingTimer = 0;
        }
        syncStopVisuals();
        applySwitch(settingsRef.current.trackLoop, false);
        positionUnits(0);
        renderFrame();
      };

      captureFnRef.current = () => composer.captureFrame();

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
            composer.resize(width, height);
            if (pausedRef.current) renderFrame();
          }
        }
      });
      ro.observe(container);

      return () => {
        isDisposed = true;
        unsubscribeCat();
        stopLoop();
        ro.disconnect();
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('keydown', onKeyDown);
        controls.dispose();
        Object.values(backdropTextures).forEach((tex) => tex.dispose());
        extraSignTextures.forEach((tex) => tex.dispose());
        fireflyTex.dispose();
        prosperityTex.dispose();
        shadowTex.dispose();
        walnutMaps.dispose();
        composer.dispose();
        sound.dispose();
        soundRef.current = null;
        applyLightingFnRef.current = null;
        applySwitchFnRef.current = null;
        applyDispatchModeFnRef.current = null;
        triggerActionFnRef.current = null;
        resetFnRef.current = null;
        captureFnRef.current = null;
        setPausedFnRef.current = null;
        disposeThreeScene(scene, renderer);
      };
    }, []);

    const valleyLevel = computeValleyLevel(deliveredCount);
    const activeStopLabelText =
      activeStopIds.length > 0
        ? activeStopIds.map((id) => STOP_LABELS[id]).join(' / ')
        : '下一班即将到达';

    return (
      <div ref={containerRef} className="relative h-full w-full overflow-hidden">
        <canvas ref={canvasRef} className="block h-full w-full cursor-grab active:cursor-grabbing" />
        {dispatchMode && (
          <div className="pointer-events-none absolute top-4 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full border border-white/15 bg-black/55 px-3.5 py-1.5 text-xs tracking-wide text-amber-50/95 shadow-lg backdrop-blur-md">
            <span className="whitespace-nowrap">
              铁道调度 · 已送达 {deliveredCount} 位 · 山谷 Lv.{valleyLevel} · 候车：{activeStopLabelText}（空格扳道岔）
            </span>
            <button
              type="button"
              onClick={() => applySwitchFnRef.current?.(activeLoop === 'outer' ? 'inner' : 'outer', true)}
              className={`pointer-events-auto cursor-pointer whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition ${
                activeLoop === 'outer'
                  ? 'border-emerald-300/40 bg-emerald-500/20 text-emerald-100 hover:bg-emerald-500/35'
                  : 'border-sky-300/40 bg-sky-500/20 text-sky-100 hover:bg-sky-500/35'
              }`}
              title="切换道岔（空格键）"
            >
              道岔：{activeLoop === 'outer' ? '外环' : '内环'}
            </button>
          </div>
        )}
        {catToast && (
          <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border border-amber-200/20 bg-black/60 px-3.5 py-1.5 text-xs tracking-wide text-amber-100/95 shadow-lg backdrop-blur-md">
            {catToast}
          </div>
        )}
      </div>
    );
  }
);

ForestTrainScene.displayName = 'ForestTrainScene';

export default ForestTrainScene;
