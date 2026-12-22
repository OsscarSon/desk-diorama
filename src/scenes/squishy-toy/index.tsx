import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { SceneHandle, SceneProps } from '../../types/scene';
import {
  captureRendererFrame,
  createDioramaRenderer,
  createGradientBackdropTexture,
  createSoftStudioEnv,
  disposeThreeScene,
  resizeDioramaRenderer,
} from '../../utils/threeHelpers';
import { createPBRMaterialMaps, type PBRMapSet } from '../../utils/pbrTextures';
import { DioramaSound } from '../../utils/sound';

type SquishyShape = 'pudding' | 'mochi' | 'paw' | 'jelly';

interface ParsedValues {
  shape: SquishyShape;
  softness: number;
  slowRise: boolean;
}

function parseValues(values: SceneProps['values']): ParsedValues {
  const rawShape = values.shape;
  const shape: SquishyShape =
    rawShape === 'pudding' ||
    rawShape === 'mochi' ||
    rawShape === 'paw' ||
    rawShape === 'jelly'
      ? rawShape
      : 'pudding';
  const softness =
    typeof values.softness === 'number'
      ? Math.max(0.2, Math.min(1.0, values.softness))
      : 0.65;
  const slowRise = typeof values.slowRise === 'boolean' ? values.slowRise : false;
  return { shape, softness, slowRise };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Follower mesh coupled to a SoftBodyEngine via precomputed nearest-3 vertex weights.
 * Zero allocation per frame.
 */
interface FollowerBinding {
  geometry: THREE.BufferGeometry;
  restLocal: Float32Array;
  vertIndices: Int32Array; // 3 per follower vertex
  vertWeights: Float32Array; // 3 per follower vertex
}

/**
 * Rigid surface ornament (eyes, cheeks, strawberry, cherry, mint leaf, bubbles)
 * anchored to a patch of vertices on the soft body so it bobs, dips & tilts organically.
 */
interface SurfaceAnchor {
  object: THREE.Object3D;
  restPos: THREE.Vector3;
  restQuat: THREE.Quaternion;
  restScale: THREE.Vector3;
  indices: Int32Array;
  weights: Float32Array;
  tangentIdxA: number;
  tangentIdxB: number;
  restTangent: THREE.Vector3;
  isInternalBubble?: boolean;
  bubblePhase?: number;
}

interface SoftBodyConfig {
  maxHeight: number;
  baseY: number;
  bulgeFactor: number;
  laplacianFactor: number;
  floorY: number;
}

class SoftBodyEngine {
  public readonly geometry: THREE.BufferGeometry;
  public readonly count: number;
  public readonly rest: Float32Array;
  public readonly curr: Float32Array;
  public readonly vel: Float32Array;
  private readonly disp: Float32Array;
  private readonly lapBuf: Float32Array;
  public readonly anchor: Float32Array;
  private readonly nbrOffsets: Int32Array;
  private readonly nbrIndices: Int32Array;
  private readonly config: SoftBodyConfig;

  public readonly followers: FollowerBinding[] = [];
  public readonly anchors: SurfaceAnchor[] = [];

  // Reusable scratch vectors (zero per-frame GC)
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpQ = new THREE.Quaternion();
  private readonly identityQ = new THREE.Quaternion();

  constructor(geometry: THREE.BufferGeometry, config: SoftBodyConfig) {
    this.geometry = geometry;
    this.config = config;

    const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
    this.count = pos.count;
    this.rest = new Float32Array(pos.array as Float32Array);
    this.curr = new Float32Array(this.rest);
    this.vel = new Float32Array(this.count * 3);
    this.disp = new Float32Array(this.count * 3);
    this.lapBuf = new Float32Array(this.count * 3);
    this.anchor = new Float32Array(this.count);

    for (let i = 0; i < this.count; i++) {
      const y = this.rest[i * 3 + 1];
      const normH = clamp((y - config.baseY) / Math.max(0.01, config.maxHeight), 0, 1);
      // Firmly grounded at base, smoothly free toward top
      this.anchor[i] = smoothstep(0.02, 0.24, normH);
    }

    // Build deduplicated spatial adjacency list so seam vertices stay glued together!
    const keyMap = new Map<string, number>();
    const groupOfVert = new Int32Array(this.count);
    const groups: number[][] = [];
    const quant = 200; // 0.005 unit weld tolerance

    for (let i = 0; i < this.count; i++) {
      const qx = Math.round(this.rest[i * 3] * quant);
      const qy = Math.round(this.rest[i * 3 + 1] * quant);
      const qz = Math.round(this.rest[i * 3 + 2] * quant);
      const key = `${qx},${qy},${qz}`;
      let g = keyMap.get(key);
      if (g === undefined) {
        g = groups.length;
        keyMap.set(key, g);
        groups.push([]);
      }
      groups[g].push(i);
      groupOfVert[i] = g;
    }

    const adjSets: Set<number>[] = Array.from({ length: this.count }, () => new Set<number>());
    const index = geometry.getIndex();
    const triCount = index ? index.count : this.count;
    const getIdx = (k: number) => (index ? index.getX(k) : k);

    for (let t = 0; t < triCount; t += 3) {
      const a = getIdx(t);
      const b = getIdx(t + 1);
      const c = getIdx(t + 2);
      const ga = groupOfVert[a];
      const gb = groupOfVert[b];
      const gc = groupOfVert[c];

      const repA = groups[ga][0];
      const repB = groups[gb][0];
      const repC = groups[gc][0];

      adjSets[repA].add(repB).add(repC);
      adjSets[repB].add(repA).add(repC);
      adjSets[repC].add(repA).add(repB);
    }

    // Copy representative neighbor sets to seam duplicates so every vertex in a welded group
    // shares identical welded neighbors (plus links to its seam mates)
    for (let g = 0; g < groups.length; g++) {
      const members = groups[g];
      if (members.length <= 1) continue;
      const rep = members[0];
      const repSet = adjSets[rep];
      for (let m = 1; m < members.length; m++) {
        const idx = members[m];
        repSet.forEach((n) => adjSets[idx].add(n));
        adjSets[idx].add(rep);
      }
    }

    const offsets = new Int32Array(this.count + 1);
    let total = 0;
    for (let i = 0; i < this.count; i++) {
      adjSets[i].delete(i);
      offsets[i] = total;
      total += adjSets[i].size;
    }
    offsets[this.count] = total;

    const indices = new Int32Array(total);
    let ptr = 0;
    for (let i = 0; i < this.count; i++) {
      adjSets[i].forEach((n) => {
        indices[ptr++] = n;
      });
    }
    this.nbrOffsets = offsets;
    this.nbrIndices = indices;
  }

  public addFollowerGeometry(geometry: THREE.BufferGeometry): void {
    const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
    const fCount = pos.count;
    const restLocal = new Float32Array(pos.array as Float32Array);
    const vertIndices = new Int32Array(fCount * 3);
    const vertWeights = new Float32Array(fCount * 3);

    for (let i = 0; i < fCount; i++) {
      const px = restLocal[i * 3];
      const py = restLocal[i * 3 + 1];
      const pz = restLocal[i * 3 + 2];

      let i0 = 0;
      let i1 = 0;
      let i2 = 0;
      let d0 = Infinity;
      let d1 = Infinity;
      let d2 = Infinity;

      for (let j = 0; j < this.count; j++) {
        const dx = this.rest[j * 3] - px;
        const dy = this.rest[j * 3 + 1] - py;
        const dz = this.rest[j * 3 + 2] - pz;
        const d2v = dx * dx + dy * dy + dz * dz;
        if (d2v < d0) {
          d2 = d1;
          i2 = i1;
          d1 = d0;
          i1 = i0;
          d0 = d2v;
          i0 = j;
        } else if (d2v < d1) {
          d2 = d1;
          i2 = i1;
          d1 = d2v;
          i1 = j;
        } else if (d2v < d2) {
          d2 = d2v;
          i2 = j;
        }
      }

      const eps = 0.002;
      const w0 = 1 / (Math.sqrt(d0) + eps);
      const w1 = 1 / (Math.sqrt(d1) + eps);
      const w2 = 1 / (Math.sqrt(d2) + eps);
      const wSum = w0 + w1 + w2;

      vertIndices[i * 3] = i0;
      vertIndices[i * 3 + 1] = i1;
      vertIndices[i * 3 + 2] = i2;
      vertWeights[i * 3] = w0 / wSum;
      vertWeights[i * 3 + 1] = w1 / wSum;
      vertWeights[i * 3 + 2] = w2 / wSum;
    }

    this.followers.push({ geometry, restLocal, vertIndices, vertWeights });
  }

  public addSurfaceAnchor(
    object: THREE.Object3D,
    options?: { isInternalBubble?: boolean; bubblePhase?: number }
  ): void {
    const px = object.position.x;
    const py = object.position.y;
    const pz = object.position.z;

    const k = 4;
    const indices = new Int32Array(k);
    const dists = new Float32Array(k);
    dists.fill(Infinity);

    for (let j = 0; j < this.count; j++) {
      const dx = this.rest[j * 3] - px;
      const dy = this.rest[j * 3 + 1] - py;
      const dz = this.rest[j * 3 + 2] - pz;
      const d2 = dx * dx + dy * dy + dz * dz;
      for (let s = 0; s < k; s++) {
        if (d2 < dists[s]) {
          for (let r = k - 1; r > s; r--) {
            dists[r] = dists[r - 1];
            indices[r] = indices[r - 1];
          }
          dists[s] = d2;
          indices[s] = j;
          break;
        }
      }
    }

    const weights = new Float32Array(k);
    let wSum = 0;
    const eps = 0.04;
    for (let s = 0; s < k; s++) {
      const w = 1 / (Math.sqrt(dists[s]) + eps);
      weights[s] = w;
      wSum += w;
    }
    for (let s = 0; s < k; s++) {
      weights[s] /= wSum;
    }

    // Pick two horizontally separated nearby vertices for subtle surface tilt tracking
    let tangentIdxA = indices[0];
    let tangentIdxB = indices[1];
    let bestSep = 0;
    for (let j = 0; j < this.count; j++) {
      const dy = Math.abs(this.rest[j * 3 + 1] - py);
      if (dy > 0.35) continue;
      const dx = this.rest[j * 3] - px;
      const dz = this.rest[j * 3 + 2] - pz;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d > 0.2 && d < 0.65 && d > bestSep) {
        bestSep = d;
        tangentIdxB = j;
      }
    }

    const restTangent = new THREE.Vector3(
      this.rest[tangentIdxB * 3] - this.rest[tangentIdxA * 3],
      this.rest[tangentIdxB * 3 + 1] - this.rest[tangentIdxA * 3 + 1],
      this.rest[tangentIdxB * 3 + 2] - this.rest[tangentIdxA * 3 + 2]
    );
    if (restTangent.lengthSq() < 1e-5) {
      restTangent.set(1, 0, 0);
    } else {
      restTangent.normalize();
    }

    this.anchors.push({
      object,
      restPos: object.position.clone(),
      restQuat: object.quaternion.clone(),
      restScale: object.scale.clone(),
      indices,
      weights,
      tangentIdxA,
      tangentIdxB,
      restTangent,
      isInternalBubble: options?.isInternalBubble,
      bubblePhase: options?.bubblePhase,
    });
  }

  public applyPokeImpulse(
    localPoint: THREE.Vector3,
    localForce: THREE.Vector3,
    radius: number
  ): void {
    const invR2 = 1 / Math.max(0.04, radius * radius);
    for (let i = 0; i < this.count; i++) {
      const wAnchor = this.anchor[i];
      if (wAnchor <= 0.001) continue;
      const ix = i * 3;
      const dx = this.curr[ix] - localPoint.x;
      const dy = this.curr[ix + 1] - localPoint.y;
      const dz = this.curr[ix + 2] - localPoint.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      const falloff = Math.exp(-d2 * invR2) * wAnchor;
      if (falloff < 0.01) continue;

      this.vel[ix] += localForce.x * falloff;
      this.vel[ix + 1] += localForce.y * falloff;
      this.vel[ix + 2] += localForce.z * falloff;
    }
  }

  public applyPalmSquish(strength: number, swayX: number, swayZ: number): void {
    const { baseY, maxHeight } = this.config;
    for (let i = 0; i < this.count; i++) {
      const wAnchor = this.anchor[i];
      if (wAnchor <= 0.001) continue;
      const ix = i * 3;
      const rx = this.rest[ix];
      const ry = this.rest[ix + 1];
      const rz = this.rest[ix + 2];
      const normH = clamp((ry - baseY) / Math.max(0.01, maxHeight), 0, 1);
      const midBulge = Math.sin(normH * Math.PI);
      const horizLen = Math.sqrt(rx * rx + rz * rz) + 1e-4;
      const nx = rx / horizLen;
      const nz = rz / horizLen;

      // Top compressed down, middle bulges outward, tiny playful side sway
      this.vel[ix] += (nx * midBulge * strength * 0.58 + swayX * normH) * wAnchor;
      this.vel[ix + 1] += -normH * strength * wAnchor;
      this.vel[ix + 2] += (nz * midBulge * strength * 0.58 + swayZ * normH) * wAnchor;
    }
  }

  public step(
    dt: number,
    softness: number,
    slowRise: boolean,
    elapsed: number,
    grabActive: boolean,
    grabRestCenter: THREE.Vector3,
    grabOffset: THREE.Vector3,
    grabRadius: number,
    grabInward: THREE.Vector3,
    grabDentDepth: number
  ): void {
    const subSteps = 2;
    const h = dt / subSteps;

    // Physics parameters tuned for tactile contrast between jiggly pudding & memory foam
    const kSpring = slowRise ? lerp(24, 6.2, softness) : lerp(290, 118, softness);
    const damping = slowRise ? lerp(11.5, 6.8, softness) : lerp(7.2, 3.1, softness);
    const kLap = slowRise ? lerp(95, 52, softness) : lerp(135, 92, softness);
    const maxDisp = 1.05;
    const invGrabR2 = 1 / Math.max(0.05, grabRadius * grabRadius);
    const { baseY, maxHeight, bulgeFactor, floorY } = this.config;

    for (let s = 0; s < subSteps; s++) {
      // 1. Compute displacement field & weighted vertical compression for volume-preserving bulge
      let weightedDy = 0;
      let weightSum = 0;
      for (let i = 0; i < this.count; i++) {
        const ix = i * 3;
        const dx = this.curr[ix] - this.rest[ix];
        const dy = this.curr[ix + 1] - this.rest[ix + 1];
        const dz = this.curr[ix + 2] - this.rest[ix + 2];
        this.disp[ix] = dx;
        this.disp[ix + 1] = dy;
        this.disp[ix + 2] = dz;

        const w = this.anchor[i];
        weightedDy += dy * w;
        weightSum += w;
      }

      const avgDy = weightSum > 0 ? weightedDy / weightSum : 0;
      // Only bulge outward significantly on compression; gentle pinch on stretch
      const bulgeScale = clamp(-avgDy * bulgeFactor, -0.22, 0.42);

      // 2. Compute Laplacian displacement average per vertex
      for (let i = 0; i < this.count; i++) {
        const start = this.nbrOffsets[i];
        const end = this.nbrOffsets[i + 1];
        const deg = end - start;
        const ix = i * 3;
        if (deg === 0) {
          this.lapBuf[ix] = this.disp[ix];
          this.lapBuf[ix + 1] = this.disp[ix + 1];
          this.lapBuf[ix + 2] = this.disp[ix + 2];
          continue;
        }
        let sx = 0;
        let sy = 0;
        let sz = 0;
        for (let e = start; e < end; e++) {
          const n3 = this.nbrIndices[e] * 3;
          sx += this.disp[n3];
          sy += this.disp[n3 + 1];
          sz += this.disp[n3 + 2];
        }
        const invDeg = 1 / deg;
        this.lapBuf[ix] = sx * invDeg;
        this.lapBuf[ix + 1] = sy * invDeg;
        this.lapBuf[ix + 2] = sz * invDeg;
      }

      // 3. Semi-implicit Euler integration
      const dampFactor = Math.exp(-damping * h);

      for (let i = 0; i < this.count; i++) {
        const ix = i * 3;
        const wAnchor = this.anchor[i];
        if (wAnchor <= 0.001) {
          this.curr[ix] = this.rest[ix];
          this.curr[ix + 1] = this.rest[ix + 1];
          this.curr[ix + 2] = this.rest[ix + 2];
          this.vel[ix] = 0;
          this.vel[ix + 1] = 0;
          this.vel[ix + 2] = 0;
          continue;
        }

        const rx = this.rest[ix];
        const ry = this.rest[ix + 1];
        const rz = this.rest[ix + 2];
        const normH = clamp((ry - baseY) / Math.max(0.01, maxHeight), 0, 1);

        // Volume-preserving radial target expansion
        const midProfile = Math.sin(normH * Math.PI);
        const radLen = Math.sqrt(rx * rx + rz * rz) + 1e-4;
        const targetX = rx + (rx / radLen) * bulgeScale * midProfile;
        const targetY = ry;
        const targetZ = rz + (rz / radLen) * bulgeScale * midProfile;

        const fx =
          (targetX - this.curr[ix]) * kSpring +
          (this.lapBuf[ix] - this.disp[ix]) * kLap;
        const fy =
          (targetY - this.curr[ix + 1]) * kSpring +
          (this.lapBuf[ix + 1] - this.disp[ix + 1]) * kLap;
        const fz =
          (targetZ - this.curr[ix + 2]) * kSpring +
          (this.lapBuf[ix + 2] - this.disp[ix + 2]) * kLap;

        let vx = (this.vel[ix] + fx * h) * dampFactor;
        let vy = (this.vel[ix + 1] + fy * h) * dampFactor;
        let vz = (this.vel[ix + 2] + fz * h) * dampFactor;

        let cx = this.curr[ix] + vx * h;
        let cy = this.curr[ix + 1] + vy * h;
        let cz = this.curr[ix + 2] + vz * h;

        // Live finger poke & drag pull
        if (grabActive) {
          const gdx = rx - grabRestCenter.x;
          const gdy = ry - grabRestCenter.y;
          const gdz = rz - grabRestCenter.z;
          const gd2 = gdx * gdx + gdy * gdy + gdz * gdz;
          const gFall = Math.exp(-gd2 * invGrabR2) * wAnchor;
          if (gFall > 0.015) {
            const gTargetX =
              rx + grabInward.x * grabDentDepth * gFall + grabOffset.x * gFall * 0.72;
            const gTargetY =
              ry + grabInward.y * grabDentDepth * gFall + grabOffset.y * gFall * 0.72;
            const gTargetZ =
              rz + grabInward.z * grabDentDepth * gFall + grabOffset.z * gFall * 0.72;
            const blend = clamp(gFall * (slowRise ? 0.65 : 0.48), 0, 0.72);
            cx = lerp(cx, gTargetX, blend);
            cy = lerp(cy, gTargetY, blend);
            cz = lerp(cz, gTargetZ, blend);
            if (slowRise) {
              // Memory foam damps velocity directly under finger so dent lingers!
              vx *= 1 - blend * 0.65;
              vy *= 1 - blend * 0.65;
              vz *= 1 - blend * 0.65;
            }
          }
        }

        // Clamp max excursion for unbreakable playful stability
        const ox = cx - rx;
        const oy = cy - ry;
        const oz = cz - rz;
        const len = Math.sqrt(ox * ox + oy * oy + oz * oz);
        if (len > maxDisp) {
          const inv = maxDisp / len;
          cx = rx + ox * inv;
          cy = ry + oy * inv;
          cz = rz + oz * inv;
        }

        // Soft floor collision so toy never clips through its plate
        if (cy < floorY) {
          cy = floorY;
          if (vy < 0) vy *= -0.18;
        }

        this.curr[ix] = cx;
        this.curr[ix + 1] = cy;
        this.curr[ix + 2] = cz;
        this.vel[ix] = vx;
        this.vel[ix + 1] = vy;
        this.vel[ix + 2] = vz;
      }
    }

    // Push updated positions back to BufferGeometry
    const posAttr = this.geometry.getAttribute('position') as THREE.BufferAttribute;
    (posAttr.array as Float32Array).set(this.curr);
    posAttr.needsUpdate = true;
    this.geometry.computeVertexNormals();

    // Update follower geometries (caramel glaze cap, glossy inner jelly skin, etc.)
    for (let f = 0; f < this.followers.length; f++) {
      const fl = this.followers[f];
      const fPos = fl.geometry.getAttribute('position') as THREE.BufferAttribute;
      const out = fPos.array as Float32Array;
      const n = fPos.count;

      for (let i = 0; i < n; i++) {
        const i3 = i * 3;
        const v0 = fl.vertIndices[i3] * 3;
        const v1 = fl.vertIndices[i3 + 1] * 3;
        const v2 = fl.vertIndices[i3 + 2] * 3;
        const w0 = fl.vertWeights[i3];
        const w1 = fl.vertWeights[i3 + 1];
        const w2 = fl.vertWeights[i3 + 2];

        const ddx =
          (this.curr[v0] - this.rest[v0]) * w0 +
          (this.curr[v1] - this.rest[v1]) * w1 +
          (this.curr[v2] - this.rest[v2]) * w2;
        const ddy =
          (this.curr[v0 + 1] - this.rest[v0 + 1]) * w0 +
          (this.curr[v1 + 1] - this.rest[v1 + 1]) * w1 +
          (this.curr[v2 + 1] - this.rest[v2 + 1]) * w2;
        const ddz =
          (this.curr[v0 + 2] - this.rest[v0 + 2]) * w0 +
          (this.curr[v1 + 2] - this.rest[v1 + 2]) * w1 +
          (this.curr[v2 + 2] - this.rest[v2 + 2]) * w2;

        out[i3] = fl.restLocal[i3] + ddx;
        out[i3 + 1] = fl.restLocal[i3 + 1] + ddy;
        out[i3 + 2] = fl.restLocal[i3 + 2] + ddz;
      }
      fPos.needsUpdate = true;
      fl.geometry.computeVertexNormals();
    }

    // Update rigid cute surface ornaments (strawberry, cherry, eyes, cheeks, toe beans, bubbles)
    for (let a = 0; a < this.anchors.length; a++) {
      const anc = this.anchors[a];
      let ddx = 0;
      let ddy = 0;
      let ddz = 0;
      for (let s = 0; s < anc.indices.length; s++) {
        const v3 = anc.indices[s] * 3;
        const w = anc.weights[s];
        ddx += (this.curr[v3] - this.rest[v3]) * w;
        ddy += (this.curr[v3 + 1] - this.rest[v3 + 1]) * w;
        ddz += (this.curr[v3 + 2] - this.rest[v3 + 2]) * w;
      }

      if (anc.isInternalBubble) {
        const ph = anc.bubblePhase ?? 0;
        const driftY = Math.sin(elapsed * 1.15 + ph) * 0.025;
        const driftX = Math.cos(elapsed * 0.8 + ph * 1.3) * 0.014;
        anc.object.position.set(
          anc.restPos.x + ddx * 0.65 + driftX,
          anc.restPos.y + ddy * 0.65 + driftY,
          anc.restPos.z + ddz * 0.65
        );
      } else {
        anc.object.position.set(
          anc.restPos.x + ddx,
          anc.restPos.y + ddy,
          anc.restPos.z + ddz
        );

        const ta = anc.tangentIdxA * 3;
        const tb = anc.tangentIdxB * 3;
        this.tmpA.set(
          this.curr[tb] - this.curr[ta],
          this.curr[tb + 1] - this.curr[ta + 1],
          this.curr[tb + 2] - this.curr[ta + 2]
        );
        if (this.tmpA.lengthSq() > 1e-4) {
          this.tmpA.normalize();
          this.tmpQ.setFromUnitVectors(anc.restTangent, this.tmpA);
          anc.object.quaternion
            .copy(this.tmpQ)
            .slerp(this.identityQ, 0.38)
            .multiply(anc.restQuat);
        }
      }
    }
  }

  public reset(): void {
    this.curr.set(this.rest);
    this.vel.fill(0);
    this.disp.fill(0);
    this.step(0.016, 0.65, false, 0, false, this.tmpA.set(0, 0, 0), this.tmpB.set(0, 0, 0), 0.5, this.tmpA, 0);
  }
}

/**
 * Helper: apply smooth vertical vertex color gradient to a BufferGeometry.
 */
function applyVertexGradient(
  geometry: THREE.BufferGeometry,
  bottomHex: string,
  topHex: string,
  yMin: number,
  yMax: number,
  rimTintHex?: string
): void {
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
  const count = pos.count;
  const colors = new Float32Array(count * 3);
  const cBot = new THREE.Color(bottomHex);
  const cTop = new THREE.Color(topHex);
  const cRim = rimTintHex ? new THREE.Color(rimTintHex) : null;
  const cTmp = new THREE.Color();

  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const t = clamp((y - yMin) / Math.max(0.001, yMax - yMin), 0, 1);
    cTmp.copy(cBot).lerp(cTop, t);
    if (cRim) {
      const r = Math.sqrt(x * x + z * z);
      const rim = smoothstep(0.5, 1.35, r) * (1 - t * 0.5);
      cTmp.lerp(cRim, rim * 0.22);
    }
    colors[i * 3] = cTmp.r;
    colors[i * 3 + 1] = cTmp.g;
    colors[i * 3 + 2] = cTmp.b;
  }

  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

/**
 * Create a closed smooth UV-mapped surface of revolution with optional fluting or shaping.
 */
function createSculptedDomeGeometry(
  radialSegs: number,
  rings: number,
  profileFn: (t: number, theta: number) => { r: number; y: number }
): THREE.BufferGeometry {
  // t = 0 at bottom center, t = 1 at top center
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let j = 0; j <= rings; j++) {
    const t = j / rings;
    for (let i = 0; i <= radialSegs; i++) {
      const u = i / radialSegs;
      const theta = u * Math.PI * 2;
      const { r, y } = profileFn(t, theta);
      const rSafe = Math.max(0.001, r);
      const x = Math.cos(theta) * rSafe;
      const z = Math.sin(theta) * rSafe;
      positions.push(x, y, z);
      uvs.push(u, t);
    }
  }

  const row = radialSegs + 1;
  for (let j = 0; j < rings; j++) {
    for (let i = 0; i < radialSegs; i++) {
      const a = j * row + i;
      const b = a + 1;
      const c = (j + 1) * row + i;
      const d = c + 1;
      indices.push(a, c, b);
      indices.push(b, c, d);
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
 * Inject soft view-dependent warm Fresnel subsurface rim glow into gummy/custard/mochi toys.
 */
function applyGummyRimSSS(
  material: THREE.MeshPhysicalMaterial,
  rimColorHex: string,
  intensity: number,
  power: number
): void {
  const rimColor = new THREE.Color(rimColorHex);
  material.customProgramCacheKey = () => 'gummy-rim-sss-v1';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSssColor = { value: rimColor };
    shader.uniforms.uSssIntensity = { value: intensity };
    shader.uniforms.uSssPower = { value: power };
    shader.fragmentShader =
      `uniform vec3 uSssColor;\nuniform float uSssIntensity;\nuniform float uSssPower;\n` +
      shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        {
          vec3 sssViewDir = normalize( vViewPosition );
          vec3 sssN = normalize( normal );
          float sssFresnel = pow( clamp( 1.0 - max( dot( sssN, sssViewDir ), 0.0 ), 0.0, 1.0 ), uSssPower );
          float sssBackWrap = clamp( dot( sssN, normalize( vec3( -0.3, 0.72, -0.5 ) ) ) * 0.5 + 0.5, 0.35, 1.0 );
          totalEmissiveRadiance += uSssColor * ( sssFresnel * uSssIntensity * sssBackWrap );
        }`
      );
  };
  material.needsUpdate = true;
}

interface BuiltToy {
  group: THREE.Group;
  engine: SoftBodyEngine;
  hitMeshes: THREE.Object3D[];
  mapSets?: PBRMapSet[];
}

function buildPuddingToy(): BuiltToy {
  const group = new THREE.Group();
  const hitMeshes: THREE.Object3D[] = [];

  // 1. Scalloped cream ceramic saucer
  const saucerGeo = createSculptedDomeGeometry(48, 22, (t, theta) => {
    const scallop = Math.sin(theta * 14) * 0.04;
    if (t < 0.25) {
      const s = t / 0.25;
      return { r: s * 1.15, y: 0.0 };
    }
    if (t < 0.45) {
      const s = (t - 0.25) / 0.2;
      return { r: 1.15 + s * 0.15, y: 0.0 + s * 0.08 };
    }
    if (t < 0.72) {
      const s = (t - 0.45) / 0.27;
      return { r: 1.3 + s * (0.72 + scallop), y: 0.08 + Math.pow(Math.max(0, s), 1.35) * 0.26 };
    }
    if (t < 0.85) {
      const s = (t - 0.72) / 0.13;
      const rEdge = 2.02 + scallop;
      return { r: rEdge - s * 0.08, y: 0.34 + Math.sin(s * Math.PI) * 0.045 - s * 0.03 };
    }
    const s = (t - 0.85) / 0.15;
    return { r: lerp(1.94 + scallop, 0, s), y: lerp(0.31, 0.14, smoothstep(0, 0.55, s)) };
  });
  const saucerMaps = createPBRMaterialMaps('ceramic-glaze', { repeatX: 2, repeatY: 2 });
  const saucerMat = new THREE.MeshPhysicalMaterial({
    color: '#fff9f1',
    map: saucerMaps.map,
    normalMap: saucerMaps.normalMap,
    normalScale: new THREE.Vector2(0.28, 0.28),
    roughnessMap: saucerMaps.roughnessMap,
    roughness: 1.0,
    metalness: 0.0,
    clearcoat: 0.85,
    clearcoatRoughness: 0.12,
    envMapIntensity: 1.15,
  });
  const saucer = new THREE.Mesh(saucerGeo, saucerMat);
  saucer.castShadow = true;
  saucer.receiveShadow = true;
  group.add(saucer);

  // Subtle gold rim accent on saucer
  const rimPts: THREE.Vector3[] = [];
  for (let i = 0; i <= 96; i++) {
    const theta = (i / 96) * Math.PI * 2;
    const scallop = Math.sin(theta * 14) * 0.04;
    const r = 1.98 + scallop;
    rimPts.push(new THREE.Vector3(Math.cos(theta) * r, 0.365, Math.sin(theta) * r));
  }
  const rimCurve = new THREE.CatmullRomCurve3(rimPts, true);
  const rimGeo = new THREE.TubeGeometry(rimCurve, 96, 0.017, 6, true);
  const brassMat = new THREE.MeshStandardMaterial({
    color: '#d8ab5b',
    roughness: 0.28,
    metalness: 0.88,
    envMapIntensity: 1.4,
  });
  const saucerRim = new THREE.Mesh(rimGeo, brassMat);
  group.add(saucerRim);

  // Tiny brass dessert spoon resting on saucer edge
  const spoon = new THREE.Group();
  const handleGeo = new THREE.CapsuleGeometry(0.032, 1.02, 6, 12);
  handleGeo.rotateZ(Math.PI / 2);
  const handle = new THREE.Mesh(handleGeo, brassMat);
  handle.castShadow = true;
  spoon.add(handle);
  const bowlGeo = new THREE.SphereGeometry(0.18, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.56);
  bowlGeo.scale(1.38, 0.36, 0.92);
  bowlGeo.rotateX(Math.PI);
  const bowl = new THREE.Mesh(bowlGeo, brassMat);
  bowl.position.set(-0.62, 0.055, 0);
  bowl.castShadow = true;
  spoon.add(bowl);
  const finial = new THREE.Mesh(new THREE.SphereGeometry(0.052, 12, 10), brassMat);
  finial.position.set(0.55, 0.01, 0);
  spoon.add(finial);
  spoon.position.set(2.08, 0.055, 1.56);
  spoon.rotation.set(0.0, 0.62, 0.0);
  group.add(spoon);

  // 2. Fluted custard pudding body (primary soft-body mesh)
  const baseY = 0.145;
  const height = 1.42;
  const puddingGeo = createSculptedDomeGeometry(44, 28, (t, theta) => {
    const flute = Math.sin(theta * 14);
    if (t < 0.18) {
      // Bottom resting face
      const s = t / 0.18;
      return { r: s * 1.18, y: baseY };
    }
    if (t < 0.25) {
      // Soft rounded bottom fillet
      const s = (t - 0.18) / 0.07;
      const fluteAmt = s * 0.042;
      return {
        r: 1.18 + Math.sin(s * Math.PI * 0.5) * 0.09 + flute * fluteAmt,
        y: baseY + (1 - Math.cos(s * Math.PI * 0.5)) * 0.09,
      };
    }
    if (t < 0.80) {
      // Tapering fluted custard sides
      const s = (t - 0.25) / 0.55;
      const rBase = lerp(1.27, 0.92, Math.pow(Math.max(0, s), 0.92));
      const belly = Math.sin(s * Math.PI) * 0.035;
      const fluteAmt = lerp(0.042, 0.028, s);
      return { r: rBase + belly + flute * fluteAmt, y: baseY + 0.09 + s * (height - 0.25) };
    }
    if (t < 0.90) {
      // Rounded glossy custard shoulder
      const s = (t - 0.80) / 0.10;
      const rBase = lerp(0.92, 0.72, s);
      const fluteAmt = (1 - s) * 0.028;
      return {
        r: rBase + flute * fluteAmt,
        y: baseY + height - 0.16 + Math.sin(s * Math.PI * 0.5) * 0.16,
      };
    }
    // Gently pillowed top face
    const s = (t - 0.90) / 0.10;
    return {
      r: lerp(0.72, 0, s),
      y: baseY + height + Math.cos(s * Math.PI * 0.5) * 0.025,
    };
  });

  applyVertexGradient(puddingGeo, '#f2b84f', '#fce38a', baseY, baseY + height, '#e69b3a');

  const puddingMat = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    roughness: 0.24,
    metalness: 0.0,
    clearcoat: 0.65,
    clearcoatRoughness: 0.14,
    envMapIntensity: 1.15,
  });
  applyGummyRimSSS(puddingMat, '#ffb948', 0.34, 2.6);

  const puddingMesh = new THREE.Mesh(puddingGeo, puddingMat);
  puddingMesh.castShadow = true;
  puddingMesh.receiveShadow = true;
  group.add(puddingMesh);
  hitMeshes.push(puddingMesh);

  const engine = new SoftBodyEngine(puddingGeo, {
    baseY,
    maxHeight: height,
    bulgeFactor: 0.85,
    laplacianFactor: 1.0,
    floorY: baseY - 0.01,
  });

  // 3. Glossy amber caramel sauce cap with organic scalloped drips
  const caramelGeo = createSculptedDomeGeometry(44, 18, (t, theta) => {
    const flute = Math.sin(theta * 14);
    const dripWave =
      0.5 +
      0.32 * Math.sin(theta * 7 + 0.4) +
      0.18 * Math.sin(theta * 11 - 1.1);
    const dripLen = 0.16 + Math.pow(Math.max(0, dripWave), 1.8) * 0.42;

    if (t < 0.45) {
      // Draped dripping skirt hugging outside of custard
      const s = t / 0.45;
      const yTop = baseY + height - 0.04;
      const yBot = yTop - dripLen;
      const y = lerp(yBot, yTop, s);
      const normY = clamp((y - (baseY + 0.09)) / (height - 0.25), 0, 1);
      const rCustard =
        lerp(1.27, 0.92, Math.pow(Math.max(0, normY), 0.92)) +
        Math.sin(normY * Math.PI) * 0.035 +
        flute * lerp(0.042, 0.028, normY);
      // Thick bead thickness at the very bottom of each drip
      const bead = Math.sin(clamp(s, 0, 0.35) / 0.35 * Math.PI) * 0.028;
      return { r: rCustard + 0.022 + bead, y };
    }
    if (t < 0.65) {
      const s = (t - 0.45) / 0.2;
      const rBase = lerp(0.955, 0.72, s);
      return {
        r: rBase + flute * (1 - s) * 0.022,
        y: baseY + height - 0.04 + Math.sin(s * Math.PI * 0.5) * 0.092,
      };
    }
    const s = (t - 0.65) / 0.35;
    return {
      r: lerp(0.72, 0, s),
      y: baseY + height + 0.052 + Math.cos(s * Math.PI * 0.5) * 0.018,
    };
  });

  const caramelMat = new THREE.MeshPhysicalMaterial({
    color: '#5a1e04',
    emissive: '#3a1102',
    emissiveIntensity: 0.22,
    roughness: 0.06,
    metalness: 0.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    transparent: true,
    opacity: 0.94,
    envMapIntensity: 1.65,
  });

  const caramelMesh = new THREE.Mesh(caramelGeo, caramelMat);
  caramelMesh.castShadow = true;
  group.add(caramelMesh);
  hitMeshes.push(caramelMesh);
  engine.addFollowerGeometry(caramelGeo);

  // Subtle pooled caramel syrup ring on saucer base
  const poolGeo = new THREE.CylinderGeometry(1.36, 1.38, 0.016, 40);
  const poolMat = new THREE.MeshPhysicalMaterial({
    color: '#6e2806',
    roughness: 0.05,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    transparent: true,
    opacity: 0.68,
    envMapIntensity: 1.5,
  });
  const pool = new THREE.Mesh(poolGeo, poolMat);
  pool.position.y = 0.145;
  group.add(pool);

  // 4. Whipped cream rosette + glossy candied cherry crown (anchored!)
  const topper = new THREE.Group();
  const creamMat = new THREE.MeshPhysicalMaterial({
    color: '#fff9ef',
    roughness: 0.55,
    clearcoat: 0.2,
  });
  const rosettePts = [
    [0, 0.0, 0],
    [0.14, 0.02, 0],
    [-0.12, 0.02, 0.09],
    [-0.08, 0.02, -0.11],
    [0.08, 0.02, 0.11],
    [0.07, 0.02, -0.11],
  ];
  rosettePts.forEach(([px, py, pz], idx) => {
    const puff = new THREE.Mesh(
      new THREE.SphereGeometry(idx === 0 ? 0.17 : 0.11, 14, 12),
      creamMat
    );
    puff.scale.set(1, 0.78, 1);
    puff.position.set(px, py + 0.08, pz);
    puff.castShadow = true;
    topper.add(puff);
  });

  const cherryMat = new THREE.MeshPhysicalMaterial({
    color: '#cf1c2f',
    emissive: '#4d060e',
    emissiveIntensity: 0.2,
    roughness: 0.08,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.55,
  });
  const cherry = new THREE.Mesh(new THREE.SphereGeometry(0.165, 20, 16), cherryMat);
  cherry.position.set(0.02, 0.25, 0.01);
  cherry.scale.set(1.06, 0.96, 1.0);
  cherry.castShadow = true;
  topper.add(cherry);

  const stemCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.02, 0.37, 0.01),
    new THREE.Vector3(0.09, 0.52, -0.04),
    new THREE.Vector3(0.22, 0.62, -0.08),
  ]);
  const stemMat = new THREE.MeshStandardMaterial({ color: '#4d6b28', roughness: 0.55 });
  const stem = new THREE.Mesh(new THREE.TubeGeometry(stemCurve, 12, 0.016, 6, false), stemMat);
  topper.add(stem);

  topper.position.set(0, baseY + height + 0.045, 0);
  group.add(topper);
  engine.addSurfaceAnchor(topper);

  return { group, engine, hitMeshes, mapSets: [saucerMaps] };
}

function buildMochiToy(): BuiltToy {
  const group = new THREE.Group();
  const hitMeshes: THREE.Object3D[] = [];

  // 1. Stoneware tea plate + pleated cream parchment doily
  const plateGeo = createSculptedDomeGeometry(44, 16, (t) => {
    if (t < 0.5) {
      const s = t / 0.5;
      return { r: s * 1.62, y: 0.02 };
    }
    if (t < 0.8) {
      const s = (t - 0.5) / 0.3;
      return { r: 1.62 + s * 0.38, y: 0.02 + Math.pow(Math.max(0, s), 1.6) * 0.24 };
    }
    const s = (t - 0.8) / 0.2;
    return { r: lerp(2.0, 0, s), y: lerp(0.26, 0.13, smoothstep(0, 0.32, s)) };
  });
  const plateMat = new THREE.MeshPhysicalMaterial({
    color: '#342d2a',
    roughness: 0.42,
    metalness: 0.04,
    clearcoat: 0.35,
    clearcoatRoughness: 0.38,
    envMapIntensity: 0.9,
  });
  const plate = new THREE.Mesh(plateGeo, plateMat);
  plate.castShadow = true;
  plate.receiveShadow = true;
  group.add(plate);

  // Pleated cream paper doily
  const doilyGeo = new THREE.CylinderGeometry(1.48, 1.48, 0.018, 48);
  const dPos = doilyGeo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < dPos.count; i++) {
    const x = dPos.getX(i);
    const z = dPos.getZ(i);
    const r = Math.sqrt(x * x + z * z);
    if (r > 1.0) {
      const ang = Math.atan2(z, x);
      const scale = 1 + Math.sin(ang * 24) * 0.032;
      dPos.setX(i, x * scale);
      dPos.setZ(i, z * scale);
    }
  }
  doilyGeo.computeVertexNormals();
  const doily = new THREE.Mesh(
    doilyGeo,
    new THREE.MeshStandardMaterial({ color: '#f3ece0', roughness: 0.88 })
  );
  doily.position.y = 0.138;
  doily.receiveShadow = true;
  group.add(doily);

  // 2. Plump blush-pink powdery strawberry mochi bun (primary soft body)
  const baseY = 0.145;
  const height = 1.24;
  const mochiGeo = createSculptedDomeGeometry(44, 28, (t) => {
    if (t < 0.18) {
      const s = t / 0.18;
      return { r: s * 1.05, y: baseY };
    }
    const u = (t - 0.18) / 0.82; // 0 -> 1
    // Soft plump oblate mochi silhouette
    const ang = u * Math.PI;
    const r = Math.sin(ang) * 1.28 + Math.sin(u * Math.PI) * 0.09 * (1 - u);
    const y = baseY + Math.pow(Math.max(0, 1 - Math.cos(ang)), 0.96) * 0.5 * height;
    // Gently hug flat base
    return {
      r: u < 0.15 ? lerp(1.05, r, smoothstep(0, 0.15, u)) : Math.max(0, r),
      y,
    };
  });

  applyVertexGradient(mochiGeo, '#f2dfe5', '#fcc2d1', baseY, baseY + height, '#f7a5bb');

  const mochiMat = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    roughness: 0.62,
    metalness: 0.0,
    clearcoat: 0.12,
    clearcoatRoughness: 0.55,
    envMapIntensity: 0.9,
  });
  applyGummyRimSSS(mochiMat, '#ff9fb8', 0.24, 2.4);

  const mochiMesh = new THREE.Mesh(mochiGeo, mochiMat);
  mochiMesh.castShadow = true;
  mochiMesh.receiveShadow = true;
  group.add(mochiMesh);
  hitMeshes.push(mochiMesh);

  const engine = new SoftBodyEngine(mochiGeo, {
    baseY,
    maxHeight: height,
    bulgeFactor: 1.05,
    laplacianFactor: 1.0,
    floorY: baseY - 0.01,
  });

  // 3. Adorable glossy bead eyes, rosy cheeks & tiny smile (anchored!)
  const eyeMat = new THREE.MeshPhysicalMaterial({
    color: '#201818',
    roughness: 0.05,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
  });
  const sparkleMat = new THREE.MeshBasicMaterial({ color: '#ffffff' });
  const cheekMat = new THREE.MeshStandardMaterial({
    color: '#ff7d99',
    roughness: 0.85,
    transparent: true,
    opacity: 0.62,
  });

  [-1, 1].forEach((side) => {
    const eyeGroup = new THREE.Group();
    const bead = new THREE.Mesh(new THREE.SphereGeometry(0.082, 16, 14), eyeMat);
    bead.scale.set(1, 1.12, 0.72);
    eyeGroup.add(bead);
    const sparkle = new THREE.Mesh(new THREE.SphereGeometry(0.025, 8, 8), sparkleMat);
    sparkle.position.set(0.022, 0.032, 0.048);
    eyeGroup.add(sparkle);
    eyeGroup.position.set(side * 0.34, 0.88, 1.21);
    eyeGroup.rotation.y = side * 0.25;
    group.add(eyeGroup);
    engine.addSurfaceAnchor(eyeGroup);

    const cheek = new THREE.Mesh(new THREE.SphereGeometry(0.115, 14, 10), cheekMat);
    cheek.scale.set(1.28, 0.65, 0.36);
    cheek.position.set(side * 0.56, 0.74, 1.2);
    cheek.rotation.y = side * 0.42;
    group.add(cheek);
    engine.addSurfaceAnchor(cheek);
  });

  const smileCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.11, 0.76, 1.28),
    new THREE.Vector3(0.0, 0.71, 1.31),
    new THREE.Vector3(0.11, 0.76, 1.28),
  ]);
  const smileMat = new THREE.MeshStandardMaterial({ color: '#5c3138', roughness: 0.5 });
  const smile = new THREE.Mesh(new THREE.TubeGeometry(smileCurve, 12, 0.017, 6, false), smileMat);
  group.add(smile);
  engine.addSurfaceAnchor(smile);

  // 4. Glossy red strawberry crown with little green leaves (anchored!)
  const berryGroup = new THREE.Group();
  const berryGeo = createSculptedDomeGeometry(24, 16, (t) => {
    const r = Math.sin(t * Math.PI) * 0.36 * (0.65 + 0.55 * (1 - t));
    const y = (t - 0.1) * 0.56;
    return { r: Math.max(0, r), y };
  });
  const berryMat = new THREE.MeshPhysicalMaterial({
    color: '#d92638',
    emissive: '#4f0810',
    emissiveIntensity: 0.16,
    roughness: 0.14,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08,
    envMapIntensity: 1.35,
  });
  const berry = new THREE.Mesh(berryGeo, berryMat);
  berry.castShadow = true;
  berryGroup.add(berry);

  // Tiny golden strawberry seeds
  const seedMat = new THREE.MeshStandardMaterial({ color: '#f7d88b', roughness: 0.5 });
  const seedGeo = new THREE.SphereGeometry(0.018, 6, 6);
  for (let i = 0; i < 20; i++) {
    const phi = ((i % 7) / 7) * Math.PI * 2 + Math.floor(i / 7) * 0.45;
    const t = 0.25 + Math.floor(i / 7) * 0.22;
    const r = Math.sin(t * Math.PI) * 0.36 * (0.65 + 0.55 * (1 - t)) + 0.008;
    const seed = new THREE.Mesh(seedGeo, seedMat);
    seed.position.set(Math.cos(phi) * r, (t - 0.1) * 0.56, Math.sin(phi) * r);
    berryGroup.add(seed);
  }

  // Green calyx leaves
  const leafMat = new THREE.MeshStandardMaterial({
    color: '#4e9b47',
    roughness: 0.48,
    side: THREE.DoubleSide,
  });
  for (let i = 0; i < 5; i++) {
    const leafGeo = new THREE.SphereGeometry(0.14, 10, 8);
    leafGeo.scale(1.6, 0.2, 0.65);
    const leaf = new THREE.Mesh(leafGeo, leafMat);
    const a = (i / 5) * Math.PI * 2;
    leaf.position.set(Math.cos(a) * 0.13, 0.015, Math.sin(a) * 0.13);
    leaf.rotation.set(0.28, -a, -0.18);
    leaf.castShadow = true;
    berryGroup.add(leaf);
  }

  berryGroup.position.set(0.05, baseY + height - 0.05, -0.02);
  berryGroup.rotation.set(0.12, 0.2, -0.14);
  group.add(berryGroup);
  engine.addSurfaceAnchor(berryGroup);

  return { group, engine, hitMeshes };
}

function buildPawToy(): BuiltToy {
  const group = new THREE.Group();
  const hitMeshes: THREE.Object3D[] = [];

  // 1. Soft cream felt coaster mat with stitched rim
  const coasterGeo = new THREE.CylinderGeometry(2.05, 2.1, 0.12, 48);
  const coasterMat = new THREE.MeshStandardMaterial({
    color: '#e8ddd0',
    roughness: 0.92,
    metalness: 0.0,
  });
  const coaster = new THREE.Mesh(coasterGeo, coasterMat);
  coaster.position.y = 0.06;
  coaster.receiveShadow = true;
  coaster.castShadow = true;
  group.add(coaster);

  const stitchGeo = new THREE.TorusGeometry(1.86, 0.016, 6, 64);
  stitchGeo.rotateX(Math.PI / 2);
  const stitch = new THREE.Mesh(
    stitchGeo,
    new THREE.MeshStandardMaterial({ color: '#c4a892', roughness: 0.85 })
  );
  stitch.position.y = 0.122;
  group.add(stitch);

  // Cute tiny golden cat bell resting beside the coaster
  const bellGroup = new THREE.Group();
  const bellMat = new THREE.MeshStandardMaterial({
    color: '#e5b857',
    roughness: 0.22,
    metalness: 0.92,
    envMapIntensity: 1.5,
  });
  const bell = new THREE.Mesh(new THREE.SphereGeometry(0.18, 20, 16), bellMat);
  bell.castShadow = true;
  bellGroup.add(bell);
  const bellBand = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.018, 8, 24), bellMat);
  bellGroup.add(bellBand);
  bellGroup.position.set(1.55, 0.29, 1.15);
  bellGroup.rotation.set(0.3, -0.5, 0.2);
  group.add(bellGroup);

  // 2. Pillowy translucent white silicone cat paw base cushion (primary soft body)
  const baseY = 0.12;
  const height = 0.78;
  const pawGeo = createSculptedDomeGeometry(48, 24, (t, theta) => {
    // Organic plump scalloped paw outline
    const lobes =
      1.0 +
      0.08 * Math.cos(theta * 3 - Math.PI * 0.5) +
      0.055 * Math.sin(theta * 2) -
      0.05 * Math.cos(theta * 4);
    const stretchZ = 1.04;
    if (t < 0.2) {
      const s = t / 0.2;
      return { r: s * 1.18 * lobes, y: baseY };
    }
    const u = (t - 0.2) / 0.8;
    // Flat-topped pillowy silicone pad
    const profileR = Math.sin(Math.pow(Math.max(0, u), 0.76) * Math.PI);
    const baseBlend = u < 0.2 ? lerp(1.18, profileR * 1.48, smoothstep(0, 0.2, u)) : profileR * 1.48;
    const r = Math.max(0, baseBlend * lobes);
    const y = baseY + Math.pow(Math.max(0, Math.sin(u * Math.PI * 0.5)), 0.72) * height * (u > 0.65 ? 1.0 : 0.96 + 0.04 * stretchZ);
    return { r, y };
  });

  // Slightly oval front-back proportion
  const pPos = pawGeo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pPos.count; i++) {
    pPos.setZ(i, pPos.getZ(i) * 1.06);
  }
  pawGeo.computeVertexNormals();

  applyVertexGradient(pawGeo, '#efe6e0', '#fffaf6', baseY, baseY + height, '#ffdce6');

  const pawMat = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    roughness: 0.22,
    metalness: 0.0,
    clearcoat: 0.92,
    clearcoatRoughness: 0.14,
    envMapIntensity: 1.2,
  });
  applyGummyRimSSS(pawMat, '#ffcbd8', 0.28, 2.5);

  const pawMesh = new THREE.Mesh(pawGeo, pawMat);
  pawMesh.castShadow = true;
  pawMesh.receiveShadow = true;
  group.add(pawMesh);
  hitMeshes.push(pawMesh);

  const engine = new SoftBodyEngine(pawGeo, {
    baseY,
    maxHeight: height,
    bulgeFactor: 1.15,
    laplacianFactor: 1.0,
    floorY: baseY - 0.01,
  });

  // 3. Plump glossy translucent pink silicone toe beans + center heart cushion (anchored!)
  const beanMat = new THREE.MeshPhysicalMaterial({
    color: '#f58ca8',
    emissive: '#8f2d4b',
    emissiveIntensity: 0.16,
    roughness: 0.1,
    metalness: 0.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    transparent: true,
    opacity: 0.92,
    envMapIntensity: 1.55,
  });

  // Center heart-bean pad
  const heartGroup = new THREE.Group();
  const hCenter = new THREE.Mesh(new THREE.SphereGeometry(0.42, 22, 16), beanMat);
  hCenter.scale.set(1.22, 0.38, 0.94);
  hCenter.castShadow = true;
  heartGroup.add(hCenter);
  [-0.24, 0.24].forEach((ox) => {
    const lobe = new THREE.Mesh(new THREE.SphereGeometry(0.28, 18, 14), beanMat);
    lobe.scale.set(1.0, 0.38, 1.0);
    lobe.position.set(ox, 0.005, 0.19);
    lobe.castShadow = true;
    heartGroup.add(lobe);
  });
  heartGroup.position.set(0, baseY + height - 0.04, 0.3);
  group.add(heartGroup);
  hitMeshes.push(hCenter);
  engine.addSurfaceAnchor(heartGroup);

  // 4 cute toe beans fanned gently around the front
  const toeSpecs: ReadonlyArray<{ x: number; z: number; rx: number; rz: number; rotY: number }> = [
    { x: -0.68, z: -0.25, rx: 0.21, rz: 0.28, rotY: 0.42 },
    { x: -0.27, z: -0.58, rx: 0.22, rz: 0.30, rotY: 0.14 },
    { x: 0.27, z: -0.58, rx: 0.22, rz: 0.30, rotY: -0.14 },
    { x: 0.68, z: -0.25, rx: 0.21, rz: 0.28, rotY: -0.42 },
  ];

  toeSpecs.forEach((spec) => {
    const toeGeo = new THREE.SphereGeometry(1, 18, 14);
    const toe = new THREE.Mesh(toeGeo, beanMat);
    toe.scale.set(spec.rx, 0.13, spec.rz);
    toe.position.set(spec.x, baseY + height - 0.055, spec.z);
    toe.rotation.y = spec.rotY;
    toe.castShadow = true;
    group.add(toe);
    hitMeshes.push(toe);
    engine.addSurfaceAnchor(toe);
  });

  return { group, engine, hitMeshes };
}

function buildJellyToy(): BuiltToy {
  const group = new THREE.Group();
  const hitMeshes: THREE.Object3D[] = [];

  // 1. Chilled fluted glass dessert dish
  const dishGeo = createSculptedDomeGeometry(44, 16, (t) => {
    if (t < 0.42) {
      const s = t / 0.42;
      return { r: s * 1.48, y: 0.02 };
    }
    if (t < 0.78) {
      const s = (t - 0.42) / 0.36;
      return { r: 1.48 + s * 0.44, y: 0.02 + Math.pow(Math.max(0, s), 1.4) * 0.3 };
    }
    const s = (t - 0.78) / 0.22;
    return { r: lerp(1.92, 0, s), y: lerp(0.32, 0.13, smoothstep(0, 0.25, s)) };
  });
  const dishMat = new THREE.MeshPhysicalMaterial({
    color: '#dcebf2',
    roughness: 0.1,
    metalness: 0.02,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
    transparent: true,
    opacity: 0.52,
    envMapIntensity: 1.6,
  });
  const dish = new THREE.Mesh(dishGeo, dishMat);
  dish.castShadow = true;
  dish.receiveShadow = true;
  group.add(dish);

  // Soft glossy peach glow pool under the jelly
  const glowDisc = new THREE.Mesh(
    new THREE.CircleGeometry(1.18, 36),
    new THREE.MeshBasicMaterial({
      color: '#ff966e',
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
    })
  );
  glowDisc.rotation.x = -Math.PI / 2;
  glowDisc.position.y = 0.138;
  group.add(glowDisc);

  // 2. Rounded peach-coral translucent jelly cube (super-ellipsoid mapped from sphere!)
  const baseY = 0.14;
  const height = 1.42;
  const jellyGeo = new THREE.SphereGeometry(1, 36, 28);
  const jPos = jellyGeo.getAttribute('position') as THREE.BufferAttribute;
  const power = 0.52; // rounded pillowy cube exponent

  for (let i = 0; i < jPos.count; i++) {
    const x = jPos.getX(i);
    const y = jPos.getY(i);
    const z = jPos.getZ(i);
    const sx = Math.sign(x) * Math.pow(Math.abs(x), power) * 0.94;
    const sy = Math.sign(y) * Math.pow(Math.abs(y), power) * 0.5 * height;
    const sz = Math.sign(z) * Math.pow(Math.abs(z), power) * 0.94;
    // Slight appetizing trapezoid taper upward like a molded pudding cube
    const normY = clamp((sy + height * 0.5) / height, 0, 1);
    const taper = lerp(1.06, 0.88, normY);
    jPos.setXYZ(i, sx * taper, baseY + height * 0.5 + sy, sz * taper);
  }
  jellyGeo.computeVertexNormals();

  applyVertexGradient(jellyGeo, '#ff6e52', '#ffd1a6', baseY, baseY + height, '#ff916e');

  const jellyMat = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    emissive: '#ff6940',
    emissiveIntensity: 0.26,
    roughness: 0.06,
    metalness: 0.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    transparent: true,
    opacity: 0.84,
    envMapIntensity: 1.65,
  });
  applyGummyRimSSS(jellyMat, '#ff8d5c', 0.42, 2.2);

  const jellyMesh = new THREE.Mesh(jellyGeo, jellyMat);
  jellyMesh.castShadow = true;
  jellyMesh.receiveShadow = true;
  group.add(jellyMesh);
  hitMeshes.push(jellyMesh);

  const engine = new SoftBodyEngine(jellyGeo, {
    baseY,
    maxHeight: height,
    bulgeFactor: 1.12,
    laplacianFactor: 1.0,
    floorY: baseY - 0.01,
  });

  // 3. Soft glowing subsurface peach inner core (follower mesh so it wobbles inside!)
  const coreGeo = jellyGeo.clone();
  const cPos = coreGeo.getAttribute('position') as THREE.BufferAttribute;
  const centerY = baseY + height * 0.48;
  for (let i = 0; i < cPos.count; i++) {
    cPos.setXYZ(
      i,
      cPos.getX(i) * 0.62,
      centerY + (cPos.getY(i) - centerY) * 0.62,
      cPos.getZ(i) * 0.62
    );
  }
  coreGeo.computeVertexNormals();
  const coreMat = new THREE.MeshBasicMaterial({
    color: '#ffb07c',
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
  });
  const coreMesh = new THREE.Mesh(coreGeo, coreMat);
  group.add(coreMesh);
  engine.addFollowerGeometry(coreGeo);

  // 4. Internal suspended sparkling bubbles & tiny peach pulp flecks
  const bubbleMat = new THREE.MeshPhysicalMaterial({
    color: '#fff7ee',
    roughness: 0.05,
    clearcoat: 1.0,
    transparent: true,
    opacity: 0.62,
    envMapIntensity: 1.8,
  });
  const bubbleGeo = new THREE.SphereGeometry(1, 10, 8);
  const bubbleCoords: ReadonlyArray<[number, number, number, number]> = [
    [-0.36, 0.65, 0.22, 0.068],
    [0.28, 0.92, -0.18, 0.056],
    [-0.12, 1.14, 0.34, 0.044],
    [0.42, 0.56, 0.26, 0.05],
    [-0.45, 0.98, -0.28, 0.042],
    [0.08, 0.48, -0.35, 0.06],
    [0.18, 1.18, 0.08, 0.036],
    [-0.22, 0.78, -0.05, 0.072],
    [0.34, 0.78, 0.05, 0.034],
    [-0.06, 0.95, 0.45, 0.03],
    [0.02, 0.66, 0.38, 0.04],
    [-0.32, 0.46, -0.18, 0.035],
  ];
  bubbleCoords.forEach(([bx, by, bz, br], idx) => {
    const b = new THREE.Mesh(bubbleGeo, bubbleMat);
    b.scale.setScalar(br);
    b.position.set(bx, by, bz);
    group.add(b);
    engine.addSurfaceAnchor(b, { isInternalBubble: true, bubblePhase: idx * 1.17 });
  });

  // 5. Dainty glossy mint leaves resting on top
  const mintGroup = new THREE.Group();
  const mintMat = new THREE.MeshPhysicalMaterial({
    color: '#4ea35d',
    roughness: 0.36,
    clearcoat: 0.45,
    side: THREE.DoubleSide,
  });
  [
    { rotY: 0.4, tilt: 0.28, scale: 1.0 },
    { rotY: 2.3, tilt: 0.38, scale: 0.82 },
  ].forEach(({ rotY, tilt, scale }) => {
    const leafGeo = new THREE.SphereGeometry(0.24, 12, 8);
    leafGeo.scale(1.5, 0.14, 0.72);
    const leaf = new THREE.Mesh(leafGeo, mintMat);
    leaf.position.set(Math.cos(rotY) * 0.2 * scale, 0.05, Math.sin(rotY) * 0.2 * scale);
    leaf.rotation.set(tilt, -rotY, 0.12);
    leaf.scale.setScalar(scale);
    leaf.castShadow = true;
    mintGroup.add(leaf);
  });
  mintGroup.position.set(-0.08, baseY + height + 0.02, 0.05);
  group.add(mintGroup);
  engine.addSurfaceAnchor(mintGroup);

  return { group, engine, hitMeshes };
}

function buildToyByShape(shape: SquishyShape): BuiltToy {
  switch (shape) {
    case 'mochi':
      return buildMochiToy();
    case 'paw':
      return buildPawToy();
    case 'jelly':
      return buildJellyToy();
    case 'pudding':
    default:
      return buildPuddingToy();
  }
}

function disposeGroup(group: THREE.Group): void {
  const geoms = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  group.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (m.geometry && m.geometry instanceof THREE.BufferGeometry) {
      geoms.add(m.geometry);
    }
    if (m.material) {
      if (Array.isArray(m.material)) {
        m.material.forEach((mat) => mats.add(mat));
      } else {
        mats.add(m.material);
      }
    }
  });
  geoms.forEach((g) => g.dispose());
  mats.forEach((m) => m.dispose());
}

const SquishyToyScene = forwardRef<SceneHandle, SceneProps>(
  function SquishyToyScene({ values, paused, muted, onCanvasThemeChange }, ref) {
    const containerRef = useRef<HTMLDivElement | null>(null);

    const valuesRef = useRef<ParsedValues>(parseValues(values));
    const pausedRef = useRef<boolean>(paused);
    const manualPausedRef = useRef<boolean>(false);
    const mutedRef = useRef<boolean>(muted);

    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const sceneRef = useRef<THREE.Scene | null>(null);
    const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const controlsRef = useRef<OrbitControls | null>(null);
    const soundRef = useRef<DioramaSound | null>(null);
    const toyRef = useRef<BuiltToy | null>(null);
    const activeShapeRef = useRef<SquishyShape>(valuesRef.current.shape);
    const rafRef = useRef<number | null>(null);
    const lastTimeRef = useRef<number>(0);
    const elapsedRef = useRef<number>(0);
    const pokeCountRef = useRef<number>(0);

    // Grab state shared across handlers & loop (zero GC)
    const grabRef = useRef({
      active: false,
      pointerId: -1,
      restCenter: new THREE.Vector3(),
      inwardNormal: new THREE.Vector3(0, -1, 0),
      hitWorldStart: new THREE.Vector3(),
      offsetLocal: new THREE.Vector3(),
      dragPlane: new THREE.Plane(),
      lastWorldPoint: new THREE.Vector3(),
      dentDepth: 0.42,
      radius: 0.62,
    });

    const startLoopRef = useRef<() => void>(() => {});
    const renderOnceRef = useRef<() => void>(() => {});
    const swapShapeRef = useRef<(shape: SquishyShape) => void>(() => {});

    useEffect(() => {
      onCanvasThemeChange?.('dark');
    }, [onCanvasThemeChange]);

    useEffect(() => {
      const next = parseValues(values);
      const prevShape = valuesRef.current.shape;
      valuesRef.current = next;
      if (next.shape !== prevShape || next.shape !== activeShapeRef.current) {
        swapShapeRef.current(next.shape);
        renderOnceRef.current();
      }
    }, [values]);

    useEffect(() => {
      pausedRef.current = paused;
      if (paused) {
        if (rafRef.current !== null) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
      } else {
        startLoopRef.current();
      }
    }, [paused]);

    useEffect(() => {
      mutedRef.current = muted;
      soundRef.current?.setMuted(muted);
    }, [muted]);

    useImperativeHandle(ref, () => ({
      reset: () => {
        const toy = toyRef.current;
        if (toy) {
          toy.engine.reset();
        }
        const cam = cameraRef.current;
        const ctrl = controlsRef.current;
        if (cam && ctrl) {
          cam.position.set(0.55, 3.05, 4.9);
          ctrl.target.set(0, 0.72, 0);
          ctrl.update();
        }
        renderOnceRef.current();
      },
      setPaused: (p: boolean) => {
        manualPausedRef.current = p;
        if (p) {
          if (rafRef.current !== null) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
          }
        } else {
          startLoopRef.current();
        }
      },
      setMuted: (m: boolean) => {
        mutedRef.current = m;
        soundRef.current?.setMuted(m);
      },
      captureFrame: () => {
        const r = rendererRef.current;
        const s = sceneRef.current;
        const c = cameraRef.current;
        if (!r || !s || !c) return null;
        return captureRendererFrame(r, s, c);
      },
      triggerAction: (key: string) => {
        if (key === 'pokeBounce') {
          const toy = toyRef.current;
          if (!toy) return;
          pokeCountRef.current += 1;
          const swayAngle = pokeCountRef.current * 2.1;
          const { slowRise, softness } = valuesRef.current;
          const power = slowRise ? lerp(3.0, 4.4, softness) : lerp(5.4, 8.2, softness);
          toy.engine.applyPalmSquish(
            power,
            Math.cos(swayAngle) * power * 0.24,
            Math.sin(swayAngle) * power * 0.24
          );
          if (!mutedRef.current) {
            soundRef.current?.playSquish(0.95);
          }
          renderOnceRef.current();
        }
      },
    }));

    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;

      const canvas = document.createElement('canvas');
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.display = 'block';
      canvas.style.cursor = 'pointer';
      canvas.style.touchAction = 'none';
      container.appendChild(canvas);

      const renderer = createDioramaRenderer(canvas, { shadows: true, exposure: 1.12 });
      rendererRef.current = renderer;

      const initRect = container.getBoundingClientRect();
      const initW = Math.max(1, Math.floor(initRect.width));
      const initH = Math.max(1, Math.floor(initRect.height));
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      renderer.setSize(initW, initH, false);

      const scene = new THREE.Scene();
      scene.background = createGradientBackdropTexture('#2a221d', '#120e0c', '#1c1816');
      scene.environment = createSoftStudioEnv(renderer, 'warm');
      scene.fog = new THREE.FogExp2('#1c1816', 0.055);
      sceneRef.current = scene;

      const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 45);
      camera.position.set(0.55, 3.05, 4.9);
      cameraRef.current = camera;

      const controls = new OrbitControls(camera, canvas);
      controls.target.set(0, 0.72, 0);
      controls.enableDamping = true;
      controls.dampingFactor = 0.07;
      controls.enablePan = false;
      controls.minDistance = 2.9;
      controls.maxDistance = 8.6;
      controls.minPolarAngle = 0.28;
      controls.maxPolarAngle = Math.PI * 0.46;
      controls.update();
      controlsRef.current = controls;

      const sound = new DioramaSound();
      sound.setMuted(mutedRef.current);
      soundRef.current = sound;

      // Studio café lighting
      const hemi = new THREE.HemisphereLight('#fff2df', '#3b2b22', 0.78);
      scene.add(hemi);

      const keyLight = new THREE.DirectionalLight('#fff0d6', 2.05);
      keyLight.position.set(4.5, 6.8, 4.2);
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 1;
      keyLight.shadow.camera.far = 18;
      const sc = 4.2;
      keyLight.shadow.camera.left = -sc;
      keyLight.shadow.camera.right = sc;
      keyLight.shadow.camera.top = sc;
      keyLight.shadow.camera.bottom = -sc;
      keyLight.shadow.bias = -0.0008;
      keyLight.shadow.normalBias = 0.02;
      scene.add(keyLight);

      const rimLight = new THREE.DirectionalLight('#ffcf9e', 1.05);
      rimLight.position.set(-4.2, 3.4, -4.5);
      scene.add(rimLight);

      const fillLight = new THREE.PointLight('#ffd7b5', 1.6, 14, 1.8);
      fillLight.position.set(-3.2, 2.2, 3.8);
      scene.add(fillLight);

      // Warm dark walnut café tabletop (PBR multi-map)
      const walnutMaps = createPBRMaterialMaps('walnut', { repeatX: 3, repeatY: 3 });
      const tableMat = new THREE.MeshStandardMaterial({
        map: walnutMaps.map,
        normalMap: walnutMaps.normalMap,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughnessMap: walnutMaps.roughnessMap,
        roughness: 1.0,
        metalness: 0.05,
        envMapIntensity: 0.85,
      });
      const tableGeo = new THREE.CylinderGeometry(5.6, 5.75, 0.38, 64);
      const table = new THREE.Mesh(tableGeo, tableMat);
      table.position.y = -0.19;
      table.receiveShadow = true;
      scene.add(table);

      // Delicate warm brass trim ring embedded along tabletop rim
      const tableRimGeo = new THREE.TorusGeometry(5.59, 0.025, 8, 96);
      tableRimGeo.rotateX(Math.PI / 2);
      const tableRim = new THREE.Mesh(
        tableRimGeo,
        new THREE.MeshStandardMaterial({
          color: '#a88148',
          roughness: 0.36,
          metalness: 0.82,
        })
      );
      tableRim.position.y = 0.005;
      scene.add(tableRim);

      // Subtle floating warm dust motes for gentle living ambiance
      const moteCount = 42;
      const motePos = new Float32Array(moteCount * 3);
      const moteBase = new Float32Array(moteCount * 3);
      const motePhase = new Float32Array(moteCount);
      for (let i = 0; i < moteCount; i++) {
        const ang = (i / moteCount) * Math.PI * 2 + (i * 1.618);
        const rad = 1.6 + ((i * 37) % 100) / 100 * 3.0;
        const my = 0.4 + ((i * 53) % 100) / 100 * 3.2;
        const mx = Math.cos(ang) * rad;
        const mz = Math.sin(ang) * rad;
        motePos[i * 3] = mx;
        motePos[i * 3 + 1] = my;
        motePos[i * 3 + 2] = mz;
        moteBase[i * 3] = mx;
        moteBase[i * 3 + 1] = my;
        moteBase[i * 3 + 2] = mz;
        motePhase[i] = i * 0.73;
      }
      const moteGeo = new THREE.BufferGeometry();
      moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
      const moteMat = new THREE.PointsMaterial({
        color: '#ffe5be',
        size: 0.048,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
      });
      const motes = new THREE.Points(moteGeo, moteMat);
      scene.add(motes);

      // Toy holder group
      const toyRoot = new THREE.Group();
      scene.add(toyRoot);

      const mountToy = (shape: SquishyShape) => {
        if (toyRef.current) {
          toyRoot.remove(toyRef.current.group);
          toyRef.current.mapSets?.forEach((ms) => ms.dispose());
          disposeGroup(toyRef.current.group);
          toyRef.current = null;
        }
        const built = buildToyByShape(shape);
        toyRoot.add(built.group);
        toyRef.current = built;
        activeShapeRef.current = shape;
        // Subtle joyful arrival bounce!
        built.engine.applyPalmSquish(2.4, 0.35, -0.2);
      };

      swapShapeRef.current = mountToy;
      mountToy(valuesRef.current.shape);

      // Raycasting for tactile direct poke/pinch/drag
      const raycaster = new THREE.Raycaster();
      const ndc = new THREE.Vector2();
      const hitTemp = new THREE.Vector3();
      const camDir = new THREE.Vector3();

      const updateNdc = (ev: PointerEvent) => {
        const rect = canvas.getBoundingClientRect();
        ndc.x = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
        ndc.y = -((ev.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
      };

      const onPointerDown = (ev: PointerEvent) => {
        if (ev.button !== 0) return; // right/middle button always orbits
        const toy = toyRef.current;
        if (!toy) return;
        updateNdc(ev);
        raycaster.setFromCamera(ndc, camera);
        const hits = raycaster.intersectObjects(toy.hitMeshes, false);
        if (hits.length === 0) return;

        const hit = hits[0];
        const grab = grabRef.current;
        grab.active = true;
        grab.pointerId = ev.pointerId;
        grab.hitWorldStart.copy(hit.point);
        grab.lastWorldPoint.copy(hit.point);
        grab.restCenter.copy(hit.point);
        grab.offsetLocal.set(0, 0, 0);

        if (hit.face) {
          grab.inwardNormal
            .copy(hit.face.normal)
            .transformDirection(hit.object.matrixWorld)
            .negate()
            .normalize();
        } else {
          grab.inwardNormal.set(0, -1, 0);
        }

        // Camera-facing drag plane passing through hit point
        camera.getWorldDirection(camDir);
        grab.dragPlane.setFromNormalAndCoplanarPoint(camDir.clone().negate(), hit.point);

        controls.enabled = false;
        canvas.setPointerCapture(ev.pointerId);

        const { softness, slowRise } = valuesRef.current;
        grab.dentDepth = slowRise ? lerp(0.38, 0.56, softness) : lerp(0.28, 0.48, softness);
        grab.radius = slowRise ? 0.62 : 0.72;

        // Instant squishy poke impulse right at finger contact!
        const impulseForce = grab.inwardNormal
          .clone()
          .multiplyScalar(slowRise ? 3.2 : lerp(4.8, 7.6, softness));
        toy.engine.applyPokeImpulse(grab.restCenter, impulseForce, grab.radius);

        if (!mutedRef.current) {
          soundRef.current?.playSquish(0.75);
        }
      };

      const onPointerMove = (ev: PointerEvent) => {
        const grab = grabRef.current;
        if (!grab.active || ev.pointerId !== grab.pointerId) return;
        updateNdc(ev);
        raycaster.setFromCamera(ndc, camera);
        if (raycaster.ray.intersectPlane(grab.dragPlane, hitTemp)) {
          grab.offsetLocal.subVectors(hitTemp, grab.hitWorldStart);
          // Limit max stretch so toy feels pleasantly elastic and grounded
          if (grab.offsetLocal.length() > 1.05) {
            grab.offsetLocal.setLength(1.05);
          }
          const toy = toyRef.current;
          if (toy) {
            const deltaX = hitTemp.x - grab.lastWorldPoint.x;
            const deltaY = hitTemp.y - grab.lastWorldPoint.y;
            const deltaZ = hitTemp.z - grab.lastWorldPoint.z;
            const force = new THREE.Vector3(deltaX, deltaY, deltaZ).multiplyScalar(
              valuesRef.current.slowRise ? 14 : 26
            );
            toy.engine.applyPokeImpulse(grab.restCenter, force, grab.radius);
          }
          grab.lastWorldPoint.copy(hitTemp);
        }
      };

      const releaseGrab = (ev: PointerEvent) => {
        const grab = grabRef.current;
        if (!grab.active || ev.pointerId !== grab.pointerId) return;
        grab.active = false;
        grab.pointerId = -1;
        controls.enabled = true;
        try {
          canvas.releasePointerCapture(ev.pointerId);
        } catch {
          // ignore if already released
        }
        const toy = toyRef.current;
        if (toy) {
          const rebound = grab.inwardNormal
            .clone()
            .multiplyScalar(valuesRef.current.slowRise ? -0.45 : -2.2);
          toy.engine.applyPokeImpulse(grab.restCenter, rebound, grab.radius);
        }
      };

      canvas.addEventListener('pointerdown', onPointerDown);
      canvas.addEventListener('pointermove', onPointerMove);
      canvas.addEventListener('pointerup', releaseGrab);
      canvas.addEventListener('pointercancel', releaseGrab);

      const handleResize = () => {
        const rect = container.getBoundingClientRect();
        resizeDioramaRenderer(renderer, camera, rect.width, rect.height);
        renderer.render(scene, camera);
      };

      const ro = new ResizeObserver(handleResize);
      ro.observe(container);
      handleResize();

      const stepFrame = (dt: number) => {
        elapsedRef.current += dt;
        const t = elapsedRef.current;

        // Animate soft dust motes
        const mp = moteGeo.getAttribute('position') as THREE.BufferAttribute;
        for (let i = 0; i < moteCount; i++) {
          const ph = motePhase[i];
          mp.setXYZ(
            i,
            moteBase[i * 3] + Math.sin(t * 0.28 + ph) * 0.18,
            moteBase[i * 3 + 1] + Math.cos(t * 0.22 + ph * 1.3) * 0.16,
            moteBase[i * 3 + 2] + Math.sin(t * 0.24 + ph * 0.9) * 0.18
          );
        }
        mp.needsUpdate = true;

        const toy = toyRef.current;
        if (toy) {
          const grab = grabRef.current;
          toy.engine.step(
            dt,
            valuesRef.current.softness,
            valuesRef.current.slowRise,
            t,
            grab.active,
            grab.restCenter,
            grab.offsetLocal,
            grab.radius,
            grab.inwardNormal,
            grab.dentDepth
          );
        }

        controls.update();
        renderer.render(scene, camera);
      };

      renderOnceRef.current = () => {
        controls.update();
        renderer.render(scene, camera);
      };

      const tick = (now: number) => {
        if (pausedRef.current || manualPausedRef.current) {
          rafRef.current = null;
          return;
        }
        const rawDt = (now - lastTimeRef.current) / 1000;
        lastTimeRef.current = now;
        const dt = Math.min(0.033, Math.max(0.001, rawDt));
        stepFrame(dt);
        rafRef.current = requestAnimationFrame(tick);
      };

      const startLoop = () => {
        if (rafRef.current !== null) return;
        if (pausedRef.current || manualPausedRef.current) return;
        lastTimeRef.current = performance.now();
        rafRef.current = requestAnimationFrame(tick);
      };
      startLoopRef.current = startLoop;

      if (!pausedRef.current && !manualPausedRef.current) {
        startLoop();
      } else {
        renderer.render(scene, camera);
      }

      return () => {
        if (rafRef.current !== null) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        ro.disconnect();
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerup', releaseGrab);
        canvas.removeEventListener('pointercancel', releaseGrab);
        controls.dispose();
        sound.dispose();
        soundRef.current = null;
        if (toyRef.current) {
          toyRoot.remove(toyRef.current.group);
          toyRef.current.mapSets?.forEach((ms) => ms.dispose());
          disposeGroup(toyRef.current.group);
          toyRef.current = null;
        }
        walnutMaps.dispose();
        disposeThreeScene(scene, renderer);
        if (canvas.parentNode === container) {
          container.removeChild(canvas);
        }
        rendererRef.current = null;
        sceneRef.current = null;
        cameraRef.current = null;
        controlsRef.current = null;
      };
    }, []);

    return (
      <div
        ref={containerRef}
        className="relative h-full w-full overflow-hidden select-none touch-none"
      />
    );
  }
);

export default SquishyToyScene;
