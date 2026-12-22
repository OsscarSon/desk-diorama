import * as THREE from 'three';

export const CAT_HOME_SCENE = 'voxel-street';
export const CAT_VISITABLE_SCENES = [
  'cutaway-room',
  'meadow-ruins',
  'forest-train',
  'hex-island',
] as const;

const CAT_STORAGE_KEY = 'desk-diorama:cat-host-v1';
const listeners = new Set<(host: string) => void>();

function pickInitialHost(): string {
  try {
    const saved = window.sessionStorage.getItem(CAT_STORAGE_KEY);
    if (saved) return saved;
  } catch {
    // ignore storage errors
  }
  // 55% chance she is already out exploring on a fresh visit for delightful surprise!
  const visit =
    Math.random() < 0.55
      ? CAT_VISITABLE_SCENES[Math.floor(Math.random() * CAT_VISITABLE_SCENES.length)]
      : CAT_HOME_SCENE;
  try {
    window.sessionStorage.setItem(CAT_STORAGE_KEY, visit);
  } catch {
    // ignore
  }
  return visit;
}

let currentHost: string =
  typeof window !== 'undefined' ? pickInitialHost() : CAT_HOME_SCENE;

export function getCatHostScene(): string {
  return currentHost;
}

function setHost(next: string): void {
  if (next === currentHost) return;
  currentHost = next;
  try {
    window.sessionStorage.setItem(CAT_STORAGE_KEY, next);
  } catch {
    // ignore
  }
  for (const cb of listeners) {
    cb(next);
  }
}

export function sendCatHome(): void {
  setHost(CAT_HOME_SCENE);
}

export function roamCatToRandomScene(): void {
  const next =
    CAT_VISITABLE_SCENES[Math.floor(Math.random() * CAT_VISITABLE_SCENES.length)];
  setHost(next);
}

export function subscribeCatHost(cb: (host: string) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export interface MiniOrangeCatHandle {
  group: THREE.Group;
  tail: THREE.Group;
  triggerHappy: () => void;
  update: (dt: number, elapsed: number) => void;
}

/**
 * Reusable adorable low-poly orange tabby cat that can visit any scene.
 * Tagged with userData.interactive = 'wandering-cat' for easy raycasting.
 */
export function createMiniOrangeCat(scale = 1): MiniOrangeCatHandle {
  const group = new THREE.Group();
  group.scale.setScalar(scale);

  const orangeMat = new THREE.MeshStandardMaterial({
    color: '#de833c',
    roughness: 0.78,
    metalness: 0.02,
  });
  const stripeMat = new THREE.MeshStandardMaterial({
    color: '#a8521f',
    roughness: 0.82,
  });
  const creamMat = new THREE.MeshStandardMaterial({
    color: '#f4e8d6',
    roughness: 0.78,
  });
  const pinkMat = new THREE.MeshStandardMaterial({
    color: '#e69ea2',
    roughness: 0.65,
  });
  const eyeMat = new THREE.MeshStandardMaterial({
    color: '#1b1614',
    roughness: 0.15,
    metalness: 0.1,
  });

  const bodyPivot = new THREE.Group();
  group.add(bodyPivot);

  // Haunches & seated body
  const haunch = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.19, 0.28), orangeMat);
  haunch.position.set(0, 0.1, -0.02);
  haunch.castShadow = true;
  bodyPivot.add(haunch);

  const chest = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.15, 0.11), creamMat);
  chest.position.set(0, 0.095, 0.095);
  bodyPivot.add(chest);

  // Dorsal stripes
  for (let i = 0; i < 3; i++) {
    const s = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.035, 0.032), stripeMat);
    s.position.set(0, 0.185, -0.09 + i * 0.065);
    bodyPivot.add(s);
  }

  // Front paws
  const pawL = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.05, 0.09), creamMat);
  pawL.position.set(-0.06, 0.025, 0.12);
  const pawR = pawL.clone();
  pawR.position.x = 0.06;
  bodyPivot.add(pawL, pawR);

  // Head
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.25, 0.075);
  bodyPivot.add(headGroup);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.19, 0.2), orangeMat);
  head.castShadow = true;
  headGroup.add(head);

  const muzzle = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.075, 0.06), creamMat);
  muzzle.position.set(0, -0.04, 0.1);
  headGroup.add(muzzle);

  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.024, 0.02), pinkMat);
  nose.position.set(0, -0.02, 0.13);
  headGroup.add(nose);

  const eyeL = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.034, 0.02), eyeMat);
  eyeL.position.set(-0.05, 0.02, 0.102);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.05;
  headGroup.add(eyeL, eyeR);

  // Ears
  const earGeo = new THREE.ConeGeometry(0.045, 0.085, 4);
  const earL = new THREE.Mesh(earGeo, orangeMat);
  earL.position.set(-0.07, 0.12, 0.01);
  earL.rotation.set(0.1, Math.PI / 4, 0.22);
  const earR = new THREE.Mesh(earGeo, orangeMat);
  earR.position.set(0.07, 0.12, 0.01);
  earR.rotation.set(0.1, Math.PI / 4, -0.22);
  headGroup.add(earL, earR);

  // Tail pivot
  const tail = new THREE.Group();
  tail.position.set(0, 0.09, -0.15);
  bodyPivot.add(tail);

  const tailSeg1 = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.18, 0.05), orangeMat);
  tailSeg1.position.set(0, 0.08, -0.04);
  tailSeg1.rotation.x = -0.35;
  tail.add(tailSeg1);

  const tailTip = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.11, 0.046), creamMat);
  tailTip.position.set(0, 0.19, -0.075);
  tailTip.rotation.x = 0.25;
  tail.add(tailTip);

  // Invisible generous click collider
  const hitBox = new THREE.Mesh(
    new THREE.BoxGeometry(0.45, 0.52, 0.52),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hitBox.position.set(0, 0.22, 0);
  hitBox.userData.interactive = 'wandering-cat';
  group.add(hitBox);

  group.traverse((o) => {
    if (o !== hitBox) {
      o.userData.interactive = 'wandering-cat';
    }
  });

  let happyTimer = 0;

  return {
    group,
    tail,
    triggerHappy() {
      happyTimer = 1.0;
    },
    update(dt: number, elapsed: number) {
      if (happyTimer > 0) {
        happyTimer = Math.max(0, happyTimer - dt * 1.45);
        const hop = Math.sin((1 - happyTimer) * Math.PI);
        bodyPivot.position.y = hop * 0.14;
        bodyPivot.scale.set(1 - hop * 0.08, 1 + hop * 0.12, 1 - hop * 0.06);
        headGroup.rotation.x = -hop * 0.22;
        tail.rotation.z = Math.sin(elapsed * 18) * 0.55;
      } else {
        bodyPivot.position.y = 0;
        const breathe = 1 + Math.sin(elapsed * 2.2) * 0.025;
        bodyPivot.scale.set(1, breathe, 1);
        headGroup.rotation.x = Math.sin(elapsed * 1.1) * 0.06;
        headGroup.rotation.y = Math.sin(elapsed * 0.65) * 0.16;
        tail.rotation.z = Math.sin(elapsed * 3.1) * 0.34;
      }
    },
  };
}
