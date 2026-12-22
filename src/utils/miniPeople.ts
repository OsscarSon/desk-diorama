import * as THREE from 'three';

export type MiniPersonPose =
  | 'walk'
  | 'sit-read'
  | 'sit-chill'
  | 'stand-shop'
  | 'stand-station'
  | 'paint'
  | 'meditate';

export type MiniPersonHairStyle = 'bob' | 'bun' | 'short' | 'ponytail';
export type MiniPersonHat = 'none' | 'straw-hat' | 'peaked-cap' | 'beret';
export type MiniPersonProp =
  | 'none'
  | 'umbrella'
  | 'lantern'
  | 'flag'
  | 'easel'
  | 'coffee'
  | 'suitcase';

export interface MiniPersonConfig {
  id: string;
  label?: string;
  pose: MiniPersonPose;
  scale?: number;
  skinColor?: string;
  outfitColor?: string;
  pantsColor?: string;
  hairColor?: string;
  hairStyle?: MiniPersonHairStyle;
  hat?: MiniPersonHat;
  hatColor?: string;
  scarfColor?: string;
  apronColor?: string;
  glasses?: boolean;
  prop?: MiniPersonProp;
  secondaryProp?: MiniPersonProp;
  umbrellaColor?: string;
  umbrellaOpen?: boolean;
  emoteColor?: string;
}

export interface MiniPersonHandle {
  group: THREE.Group;
  setUmbrellaOpen: (open: boolean) => void;
  triggerReact: () => void;
  triggerGesture: () => void;
  update: (dt: number, elapsed: number) => void;
}

function makeMat(color: string, roughness = 0.72, metalness = 0.04) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

/**
 * Create a charming N-scale architectural diorama figurine.
 * Feet rest strictly at local y = 0.0 (seated poses place hips cleanly around y = 0.16).
 * Tagged with userData.interactive = 'mini-person' and userData.personId for raycasting.
 */
export function createMiniPerson(config: MiniPersonConfig): MiniPersonHandle {
  const {
    id,
    pose,
    scale = 1,
    skinColor = '#f2cbb0',
    outfitColor = '#c95c48',
    pantsColor = '#3a4252',
    hairColor = '#2c221d',
    hairStyle = 'short',
    hat = 'none',
    hatColor = '#e2c58a',
    scarfColor,
    apronColor,
    glasses = false,
    prop = 'none',
    secondaryProp = 'none',
    umbrellaColor = '#d85f5f',
    umbrellaOpen = false,
    emoteColor = '#ff8a9e',
  } = config;

  const group = new THREE.Group();
  group.scale.setScalar(scale);

  const skinMat = makeMat(skinColor, 0.68, 0.02);
  const outfitMat = makeMat(outfitColor, 0.78, 0.02);
  const pantsMat = makeMat(pantsColor, 0.82, 0.02);
  const hairMat = makeMat(hairColor, 0.86, 0.02);
  const shoeMat = makeMat('#2b211d', 0.55, 0.08);
  const eyeMat = new THREE.MeshStandardMaterial({
    color: '#1b1614',
    roughness: 0.12,
    metalness: 0.1,
  });
  const blushMat = new THREE.MeshStandardMaterial({
    color: '#ef939a',
    roughness: 0.75,
    transparent: true,
    opacity: 0.7,
  });

  const bodyRoot = new THREE.Group();
  group.add(bodyRoot);

  const isSeated = pose === 'sit-read' || pose === 'sit-chill' || pose === 'meditate';

  // --- LEGS ---
  const leftLegPivot = new THREE.Group();
  const rightLegPivot = new THREE.Group();
  const hipY = isSeated ? 0.16 : 0.24;
  leftLegPivot.position.set(-0.052, hipY, 0);
  rightLegPivot.position.set(0.052, hipY, 0);
  bodyRoot.add(leftLegPivot, rightLegPivot);

  if (pose === 'meditate') {
    const legGeo = new THREE.CapsuleGeometry(0.044, 0.14, 5, 8);
    const lLeg = new THREE.Mesh(legGeo, pantsMat);
    lLeg.rotation.set(0, 0.4, Math.PI / 2);
    lLeg.position.set(-0.04, -0.11, 0.06);
    const rLeg = new THREE.Mesh(legGeo, pantsMat);
    rLeg.rotation.set(0, -0.4, Math.PI / 2);
    rLeg.position.set(0.04, -0.11, 0.06);
    leftLegPivot.add(lLeg);
    rightLegPivot.add(rLeg);
  } else if (isSeated) {
    // Thigh forward + shin dropping down so feet sit comfortably near y=0
    const thighGeo = new THREE.CapsuleGeometry(0.04, 0.12, 5, 8);
    thighGeo.rotateX(Math.PI / 2);
    const shinGeo = new THREE.CapsuleGeometry(0.036, 0.11, 5, 8);
    const shoeGeo = new THREE.BoxGeometry(0.072, 0.042, 0.105);

    [leftLegPivot, rightLegPivot].forEach((pivot) => {
      const thigh = new THREE.Mesh(thighGeo, pantsMat);
      thigh.position.set(0, 0.0, 0.08);
      thigh.castShadow = true;
      const shin = new THREE.Mesh(shinGeo, pantsMat);
      shin.position.set(0, -0.085, 0.14);
      shin.castShadow = true;
      const shoe = new THREE.Mesh(shoeGeo, shoeMat);
      shoe.position.set(0, -0.14, 0.16);
      pivot.add(thigh, shin, shoe);
    });
  } else {
    const legGeo = new THREE.CapsuleGeometry(0.038, 0.15, 5, 8);
    const shoeGeo = new THREE.BoxGeometry(0.072, 0.042, 0.108);
    [leftLegPivot, rightLegPivot].forEach((pivot) => {
      const leg = new THREE.Mesh(legGeo, pantsMat);
      leg.position.set(0, -0.115, 0);
      leg.castShadow = true;
      const shoe = new THREE.Mesh(shoeGeo, shoeMat);
      shoe.position.set(0, -0.219, 0.02);
      shoe.castShadow = true;
      pivot.add(leg, shoe);
    });
  }

  // --- TORSO ---
  const torsoPivot = new THREE.Group();
  torsoPivot.position.set(0, hipY, 0);
  bodyRoot.add(torsoPivot);

  const torso = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.105, 0.17, 6, 12),
    outfitMat
  );
  torso.scale.set(1.06, 1, 0.78);
  torso.position.set(0, 0.15, 0);
  torso.castShadow = true;
  torso.receiveShadow = true;
  torsoPivot.add(torso);

  if (apronColor) {
    const apronMat = makeMat(apronColor, 0.85, 0.02);
    const apron = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.24, 0.035), apronMat);
    apron.position.set(0, 0.11, 0.078);
    apron.castShadow = true;
    torsoPivot.add(apron);
  }

  if (scarfColor) {
    const scarfMat = makeMat(scarfColor, 0.88, 0.01);
    const scarf = new THREE.Mesh(new THREE.TorusGeometry(0.095, 0.028, 7, 16), scarfMat);
    scarf.rotation.x = Math.PI / 2;
    scarf.position.set(0, 0.275, 0.005);
    torsoPivot.add(scarf);
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.13, 0.022), scarfMat);
    tail.position.set(0.048, 0.2, 0.092);
    tail.rotation.z = -0.18;
    torsoPivot.add(tail);
  }

  // --- HEAD ---
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 0.36, 0.005);
  torsoPivot.add(headPivot);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.125, 16, 14), skinMat);
  head.scale.set(1.02, 0.96, 0.98);
  head.castShadow = true;
  head.receiveShadow = true;
  headPivot.add(head);

  // Cute bead eyes + rosy cheeks
  [-0.042, 0.042].forEach((ex) => {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.014, 8, 8), eyeMat);
    eye.position.set(ex, 0.01, 0.112);
    headPivot.add(eye);
  });
  [-0.066, 0.066].forEach((cx) => {
    const cheek = new THREE.Mesh(new THREE.SphereGeometry(0.018, 8, 6), blushMat);
    cheek.scale.set(1.2, 0.65, 0.45);
    cheek.position.set(cx, -0.022, 0.104);
    headPivot.add(cheek);
  });

  if (glasses) {
    const frameMat = new THREE.MeshStandardMaterial({
      color: '#3a2c22',
      roughness: 0.3,
      metalness: 0.75,
    });
    [-0.042, 0.042].forEach((gx) => {
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.028, 0.005, 6, 14), frameMat);
      rim.position.set(gx, 0.01, 0.118);
      headPivot.add(rim);
    });
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.006, 0.006), frameMat);
    bridge.position.set(0, 0.01, 0.118);
    headPivot.add(bridge);
  }

  // Hair styles
  const cap = new THREE.Mesh(
    new THREE.SphereGeometry(0.132, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.56),
    hairMat
  );
  cap.position.set(0, 0.012, -0.012);
  cap.rotation.x = -0.18;
  cap.castShadow = true;
  headPivot.add(cap);

  if (hairStyle === 'bob') {
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.15, 0.14), hairMat);
    back.position.set(0, -0.025, -0.055);
    headPivot.add(back);
  } else if (hairStyle === 'bun') {
    const bun = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 10), hairMat);
    bun.position.set(0, 0.095, -0.085);
    headPivot.add(bun);
  } else if (hairStyle === 'ponytail') {
    const tail = new THREE.Mesh(new THREE.CapsuleGeometry(0.032, 0.09, 5, 8), hairMat);
    tail.position.set(0, -0.02, -0.135);
    tail.rotation.x = 0.55;
    headPivot.add(tail);
  }

  // Headwear
  if (hat !== 'none') {
    const hMat = makeMat(hatColor, 0.72, 0.06);
    if (hat === 'straw-hat') {
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.24, 0.018, 20), hMat);
      brim.position.set(0, 0.095, 0);
      brim.castShadow = true;
      const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.125, 0.085, 16), hMat);
      crown.position.set(0, 0.14, 0);
      const ribbon = new THREE.Mesh(
        new THREE.TorusGeometry(0.122, 0.012, 6, 18),
        makeMat('#b84540', 0.7)
      );
      ribbon.rotation.x = Math.PI / 2;
      ribbon.position.set(0, 0.11, 0);
      headPivot.add(brim, crown, ribbon);
    } else if (hat === 'peaked-cap') {
      const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.132, 0.125, 0.075, 16), hMat);
      crown.position.set(0, 0.105, 0);
      crown.castShadow = true;
      const visor = new THREE.Mesh(
        new THREE.CylinderGeometry(0.135, 0.135, 0.016, 16, 1, false, -Math.PI * 0.42, Math.PI * 0.84),
        makeMat('#1d2430', 0.42, 0.18)
      );
      visor.position.set(0, 0.072, 0.045);
      visor.rotation.x = 0.12;
      const badge = new THREE.Mesh(
        new THREE.SphereGeometry(0.016, 8, 8),
        new THREE.MeshStandardMaterial({ color: '#e6b84c', metalness: 0.85, roughness: 0.25 })
      );
      badge.position.set(0, 0.105, 0.128);
      headPivot.add(crown, visor, badge);
    } else if (hat === 'beret') {
      const beret = new THREE.Mesh(new THREE.SphereGeometry(0.145, 14, 10), hMat);
      beret.scale.set(1.08, 0.34, 1.05);
      beret.position.set(-0.02, 0.118, -0.01);
      beret.rotation.z = 0.18;
      beret.castShadow = true;
      headPivot.add(beret);
    }
  }

  // --- ARMS ---
  const leftArmPivot = new THREE.Group();
  const rightArmPivot = new THREE.Group();
  leftArmPivot.position.set(-0.128, 0.23, 0);
  rightArmPivot.position.set(0.128, 0.23, 0);
  torsoPivot.add(leftArmPivot, rightArmPivot);

  const armGeo = new THREE.CapsuleGeometry(0.032, 0.14, 5, 8);
  const handGeo = new THREE.SphereGeometry(0.031, 8, 8);

  [leftArmPivot, rightArmPivot].forEach((pivot) => {
    const arm = new THREE.Mesh(armGeo, outfitMat);
    arm.position.set(0, -0.085, 0);
    arm.castShadow = true;
    const hand = new THREE.Mesh(handGeo, skinMat);
    hand.position.set(0, -0.17, 0);
    pivot.add(arm, hand);
  });

  // Base arm angles by pose
  if (pose === 'sit-read') {
    leftArmPivot.rotation.set(-0.95, 0, -0.2);
    rightArmPivot.rotation.set(-0.95, 0, 0.2);
    const book = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.022, 0.11), makeMat('#e8dfd1', 0.85));
    book.position.set(0, 0.12, 0.2);
    book.rotation.x = 0.35;
    torsoPivot.add(book);
  } else if (pose === 'meditate') {
    leftArmPivot.rotation.set(-0.65, 0.18, -0.18);
    rightArmPivot.rotation.set(-0.65, -0.18, 0.18);
  } else if (pose === 'paint') {
    rightArmPivot.rotation.set(-1.15, 0, 0.12);
    leftArmPivot.rotation.set(-0.55, 0, -0.2);
    const brush = new THREE.Mesh(
      new THREE.CylinderGeometry(0.008, 0.006, 0.14, 6),
      makeMat('#8f6132', 0.7)
    );
    brush.position.set(0, -0.18, 0.055);
    brush.rotation.x = Math.PI * 0.42;
    rightArmPivot.add(brush);
  }

  // --- PROPS ---
  let umbrellaOpenGroup: THREE.Group | null = null;
  let umbrellaClosedGroup: THREE.Group | null = null;
  let lanternBulbMat: THREE.MeshStandardMaterial | null = null;
  let flagPivot: THREE.Group | null = null;

  const attachProp = (p: MiniPersonProp, isSecondary: boolean) => {
    const handPivot = isSecondary ? leftArmPivot : rightArmPivot;
    if (p === 'umbrella') {
      const uMat = new THREE.MeshStandardMaterial({
        color: umbrellaColor,
        roughness: 0.45,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.92,
      });
      const shaftMat = makeMat('#3a2c24', 0.45, 0.35);

      umbrellaOpenGroup = new THREE.Group();
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.56, 6), shaftMat);
      pole.position.set(0, 0.22, 0.02);
      const canopy = new THREE.Mesh(
        new THREE.ConeGeometry(0.32, 0.14, 12, 1, true),
        uMat
      );
      canopy.position.set(0, 0.47, 0.02);
      canopy.castShadow = true;
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.018, 8, 8), shaftMat);
      tip.position.set(0, 0.55, 0.02);
      umbrellaOpenGroup.add(pole, canopy, tip);
      umbrellaOpenGroup.position.set(0.03, 0.2, 0.06);
      torsoPivot.add(umbrellaOpenGroup);

      umbrellaClosedGroup = new THREE.Group();
      const cCone = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.03, 0.34, 8), uMat);
      cCone.position.set(0, -0.15, 0.05);
      cCone.rotation.x = 0.25;
      umbrellaClosedGroup.add(cCone);
      handPivot.add(umbrellaClosedGroup);

      umbrellaOpenGroup.visible = umbrellaOpen;
      umbrellaClosedGroup.visible = !umbrellaOpen;
    } else if (p === 'lantern') {
      const brass = new THREE.MeshStandardMaterial({
        color: '#d4a24d',
        roughness: 0.28,
        metalness: 0.88,
      });
      lanternBulbMat = new THREE.MeshStandardMaterial({
        color: '#ffe8a8',
        emissive: '#ffb84a',
        emissiveIntensity: 2.2,
        roughness: 0.2,
        toneMapped: false,
      });
      const lg = new THREE.Group();
      lg.position.set(0, -0.22, 0.03);
      const capL = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.05, 0.025, 8), brass);
      capL.position.y = 0.045;
      const bulb = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.072, 8), lanternBulbMat);
      const baseL = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.042, 0.02, 8), brass);
      baseL.position.y = -0.042;
      lg.add(capL, bulb, baseL);
      handPivot.add(lg);
      handPivot.rotation.x = -0.65;
    } else if (p === 'flag') {
      flagPivot = new THREE.Group();
      flagPivot.position.set(0, -0.17, 0.02);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.26, 6), makeMat('#4b3826', 0.6));
      pole.position.y = 0.12;
      const cloth = new THREE.Mesh(
        new THREE.BoxGeometry(0.16, 0.1, 0.01),
        new THREE.MeshStandardMaterial({ color: '#39a068', roughness: 0.72 })
      );
      cloth.position.set(0.08, 0.19, 0);
      flagPivot.add(pole, cloth);
      handPivot.add(flagPivot);
      handPivot.rotation.x = -0.82;
    } else if (p === 'coffee') {
      const cup = new THREE.Mesh(
        new THREE.CylinderGeometry(0.036, 0.028, 0.062, 10),
        makeMat('#f5efe2', 0.25)
      );
      cup.position.set(0, -0.17, 0.045);
      cup.rotation.x = Math.PI * 0.45;
      const coffeeTop = new THREE.Mesh(
        new THREE.CircleGeometry(0.031, 10),
        makeMat('#4b2b18', 0.18)
      );
      coffeeTop.rotation.x = -Math.PI / 2;
      coffeeTop.position.set(0, 0.032, 0);
      cup.add(coffeeTop);
      handPivot.add(cup);
      handPivot.rotation.x = -0.78;
    } else if (p === 'suitcase') {
      const bag = new THREE.Group();
      bag.position.set(0.04, -0.22, 0.01);
      const bodyB = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.16, 0.2), makeMat('#8d4f2b', 0.68));
      const strap = new THREE.Mesh(new THREE.BoxGeometry(0.086, 0.164, 0.024), makeMat('#4e2a16', 0.5));
      strap.position.z = -0.05;
      const strap2 = strap.clone();
      strap2.position.z = 0.05;
      bag.add(bodyB, strap, strap2);
      handPivot.add(bag);
    } else if (p === 'easel') {
      // Positioned cleanly in front of painter so feet & easel legs both rest on y = 0
      const easel = new THREE.Group();
      easel.position.set(0, 0, 0.54);
      const wood = makeMat('#8b5f39', 0.78);
      [-0.14, 0.14].forEach((lx) => {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.68, 0.024), wood);
        leg.position.set(lx, 0.33, -0.04);
        leg.rotation.x = 0.18;
        leg.castShadow = true;
        easel.add(leg);
      });
      const backLeg = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.64, 0.024), wood);
      backLeg.position.set(0, 0.31, 0.14);
      backLeg.rotation.x = -0.3;
      easel.add(backLeg);
      const ledge = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.028, 0.06), wood);
      ledge.position.set(0, 0.36, -0.06);
      easel.add(ledge);

      // Tiny meadow painting canvas
      const pc = document.createElement('canvas');
      pc.width = 64;
      pc.height = 48;
      const pCtx = pc.getContext('2d')!;
      pCtx.fillStyle = '#9ccbe6';
      pCtx.fillRect(0, 0, 64, 28);
      pCtx.fillStyle = '#6da862';
      pCtx.fillRect(0, 26, 64, 22);
      pCtx.fillStyle = '#ffd978';
      pCtx.beginPath();
      pCtx.arc(48, 12, 6, 0, Math.PI * 2);
      pCtx.fill();
      pCtx.fillStyle = '#d4c9b8';
      pCtx.fillRect(14, 18, 18, 12);
      const pTex = new THREE.CanvasTexture(pc);
      pTex.colorSpace = THREE.SRGBColorSpace;

      const board = new THREE.Mesh(
        new THREE.BoxGeometry(0.34, 0.26, 0.02),
        [
          makeMat('#ebe4d6', 0.8),
          makeMat('#ebe4d6', 0.8),
          makeMat('#ebe4d6', 0.8),
          makeMat('#ebe4d6', 0.8),
          makeMat('#ebe4d6', 0.8),
          new THREE.MeshStandardMaterial({ map: pTex, roughness: 0.72 }),
        ]
      );
      board.position.set(0, 0.5, -0.04);
      board.rotation.x = 0.16;
      board.castShadow = true;
      easel.add(board);
      group.add(easel);
    }
  };

  attachProp(prop, false);
  if (secondaryProp !== 'none') attachProp(secondaryProp, true);

  // Floating cheerful emote star/heart sprite (visible only during triggerReact)
  const emoteMat = new THREE.MeshStandardMaterial({
    color: emoteColor,
    emissive: emoteColor,
    emissiveIntensity: 1.8,
    roughness: 0.25,
    transparent: true,
    opacity: 0,
    toneMapped: false,
  });
  const emoteMesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.055, 0), emoteMat);
  emoteMesh.visible = false;
  emoteMesh.position.set(0, 0.92, 0);
  group.add(emoteMesh);

  // Generous invisible click collider
  const hitCyl = new THREE.Mesh(
    new THREE.CylinderGeometry(0.28, 0.28, 0.95, 10),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hitCyl.position.set(0, 0.48, 0);
  hitCyl.userData.interactive = 'mini-person';
  hitCyl.userData.personId = id;
  group.add(hitCyl);

  group.traverse((obj) => {
    if (obj !== hitCyl) {
      obj.userData.interactive = 'mini-person';
      obj.userData.personId = id;
    }
  });

  let reactTimer = 0;
  let gestureTimer = 0;
  let isUmbrellaOpen = umbrellaOpen;
  const phase = (id.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0) % 17) * 0.4;

  const baseRightArmX = rightArmPivot.rotation.x;
  const baseLeftArmX = leftArmPivot.rotation.x;

  return {
    group,
    setUmbrellaOpen(open: boolean) {
      isUmbrellaOpen = open;
      if (umbrellaOpenGroup) umbrellaOpenGroup.visible = open;
      if (umbrellaClosedGroup) umbrellaClosedGroup.visible = !open;
    },
    triggerReact() {
      reactTimer = 1.2;
      emoteMesh.visible = true;
    },
    triggerGesture() {
      gestureTimer = 1.4;
    },
    update(dt: number, elapsed: number) {
      const t = elapsed + phase;

      // Subtle breathing bob
      const breathe = 1 + Math.sin(t * 2.1) * 0.022;
      torsoPivot.scale.set(1, breathe, 1);

      if (reactTimer > 0) {
        reactTimer = Math.max(0, reactTimer - dt);
        const p = 1 - reactTimer / 1.2;
        const hop = !isSeated ? Math.sin(Math.min(1, p * 2.4) * Math.PI) * 0.12 : 0;
        bodyRoot.position.y = hop;
        rightArmPivot.rotation.z = 0.8 + Math.sin(elapsed * 22) * 0.45;
        rightArmPivot.rotation.x = -2.2;
        headPivot.rotation.z = Math.sin(elapsed * 16) * 0.12;
        emoteMesh.position.y = 0.9 + p * 0.38;
        emoteMesh.rotation.y = elapsed * 4.2;
        emoteMat.opacity = Math.sin(p * Math.PI);
        if (reactTimer === 0) {
          emoteMesh.visible = false;
          emoteMat.opacity = 0;
          bodyRoot.position.y = 0;
          rightArmPivot.rotation.z = 0;
          rightArmPivot.rotation.x = baseRightArmX;
          headPivot.rotation.z = 0;
        }
      } else {
        bodyRoot.position.y = 0;
        headPivot.rotation.z = 0;

        if (pose === 'walk') {
          const swing = Math.sin(t * 5.2);
          leftLegPivot.rotation.x = swing * 0.42;
          rightLegPivot.rotation.x = -swing * 0.42;
          leftArmPivot.rotation.x = baseLeftArmX - swing * 0.32;
          if (!isUmbrellaOpen) {
            rightArmPivot.rotation.x = baseRightArmX + swing * 0.32;
          }
          bodyRoot.position.y = Math.abs(swing) * 0.018;
        } else if (pose === 'paint') {
          rightArmPivot.rotation.x = -1.15 + Math.sin(t * 3.8) * 0.22;
          rightArmPivot.rotation.z = Math.cos(t * 2.6) * 0.14;
          headPivot.rotation.x = Math.sin(t * 1.4) * 0.08 + 0.08;
        } else if (pose === 'sit-read') {
          headPivot.rotation.x = 0.18 + Math.sin(t * 0.9) * 0.04;
          headPivot.rotation.y = Math.sin(t * 0.55) * 0.14;
        } else if (pose === 'meditate') {
          headPivot.rotation.x = 0.06 + Math.sin(t * 1.1) * 0.03;
          torsoPivot.rotation.x = Math.sin(t * 1.1) * 0.02;
        } else {
          headPivot.rotation.y = Math.sin(t * 0.72) * 0.18;
          headPivot.rotation.x = Math.sin(t * 0.45) * 0.04;
        }

        if (gestureTimer > 0) {
          gestureTimer = Math.max(0, gestureTimer - dt);
          const wave = Math.sin(elapsed * 14);
          if (flagPivot) {
            flagPivot.rotation.z = wave * 0.55;
            rightArmPivot.rotation.x = -1.35;
          } else {
            rightArmPivot.rotation.x = -1.0 + wave * 0.35;
          }
          if (gestureTimer === 0) {
            if (flagPivot) flagPivot.rotation.z = 0;
            rightArmPivot.rotation.x = baseRightArmX;
          }
        }
      }

      if (lanternBulbMat) {
        lanternBulbMat.emissiveIntensity = 2.0 + Math.sin(t * 6.5) * 0.22;
      }
    },
  };
}
