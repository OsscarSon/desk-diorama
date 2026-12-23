import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { RefreshCw } from 'lucide-react';
import type { SceneHandle, SceneProps } from '../../types/scene';
import { DioramaSound } from '../../utils/sound';
import { FluidSimulation, type FluidConfig } from './FluidSimulation';
import { getFluidPalette } from './palettes';

function parseConfig(values: SceneProps['values']): FluidConfig {
  return {
    palette: typeof values.palette === 'string' ? values.palette : 'deep-sea',
    dissipation:
      typeof values.dissipation === 'number' ? values.dissipation : 0.65,
    curl: typeof values.curl === 'number' ? values.curl : 28,
    splatRadius:
      typeof values.splatRadius === 'number' ? values.splatRadius : 0.26,
  };
}

const BLOW_POINTER_ID = 9101;
const BLOW_START_THRESHOLD = 0.11;
const BLOW_STOP_THRESHOLD = 0.072;

const BOAT_BEST_STORAGE_KEY = 'desk-diorama:fluid-boat-best';
const GATE_CAPTURE_RADIUS = 0.058;
const BOAT_MARGIN = 0.06;
const MAX_WAKE_POINTS = 26;

interface BlowEmitterState {
  active: boolean;
  smoothedEnergy: number;
  arcIndex: number;
  arcProgress: number;
  lastEnergy: number;
}

interface WakePoint {
  x: number;
  y: number;
  life: number;
  maxLife: number;
  radius: number;
}

interface BoatState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  wake: WakePoint[];
  wakeAccum: number;
}

interface GateState {
  x: number;
  y: number;
  angle: number;
  spawnT: number;
  pulsePhase: number;
}

interface WhirlpoolState {
  x: number;
  y: number;
  radius: number;
  spin: number;
  dir: 1 | -1;
  cooldown: number;
  alpha: number;
}

interface BurstRing {
  x: number;
  y: number;
  life: number;
  maxLife: number;
  maxRadius: number;
}

function readBestBoatStreak(): number {
  try {
    const raw = window.localStorage.getItem(BOAT_BEST_STORAGE_KEY);
    if (!raw) return 0;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function saveBestBoatStreak(best: number): void {
  try {
    window.localStorage.setItem(BOAT_BEST_STORAGE_KEY, String(best));
  } catch {
    // ignore storage quota/privacy failures
  }
}

function createInitialBoat(): BoatState {
  return {
    x: 0.3,
    y: 0.52,
    vx: 0,
    vy: 0,
    angle: -0.2,
    wake: [],
    wakeAccum: 0,
  };
}

function spawnNextGate(fromX: number, fromY: number): GateState {
  const isDesktop = typeof window !== 'undefined' ? window.innerWidth >= 768 : true;
  const minX = isDesktop ? 0.24 : 0.14;
  const maxX = 0.89;
  const minY = 0.19;
  const maxY = 0.84;

  let chosenX = 0.66;
  let chosenY = 0.44;
  let found = false;

  for (let attempt = 0; attempt < 40; attempt++) {
    const dist = 0.28 + Math.random() * 0.27;
    const theta = Math.random() * Math.PI * 2;
    const cx = fromX + Math.cos(theta) * dist;
    const cy = fromY + Math.sin(theta) * dist * 0.85;
    if (cx >= minX && cx <= maxX && cy >= minY && cy <= maxY) {
      const actualDist = Math.hypot(cx - fromX, cy - fromY);
      if (actualDist >= 0.28 && actualDist <= 0.55) {
        chosenX = cx;
        chosenY = cy;
        found = true;
        break;
      }
    }
  }

  if (!found) {
    // Safe fallback opposite side of the canvas, clear of sidebar
    chosenX = fromX > 0.56 ? Math.max(minX, 0.32) : Math.min(maxX, 0.78);
    chosenY = fromY > 0.5 ? Math.max(minY, 0.3) : Math.min(maxY, 0.72);
  }

  // Orient gate posts roughly perpendicular to the approach direction
  const approachAngle = Math.atan2(chosenY - fromY, chosenX - fromX);
  return {
    x: chosenX,
    y: chosenY,
    angle: approachAngle + Math.PI * 0.5,
    spawnT: 0,
    pulsePhase: Math.random() * Math.PI * 2,
  };
}

function spawnWhirlpool(
  boatX: number,
  boatY: number,
  gateX: number,
  gateY: number
): WhirlpoolState {
  const isDesktop = typeof window !== 'undefined' ? window.innerWidth >= 768 : true;
  const minX = isDesktop ? 0.28 : 0.18;
  const maxX = 0.85;
  const minY = 0.22;
  const maxY = 0.82;

  // Prefer near the lane between boat and gate, offset slightly for fun curving
  const midX = (boatX + gateX) * 0.5;
  const midY = (boatY + gateY) * 0.5;
  let wx = midX;
  let wy = midY;

  for (let i = 0; i < 24; i++) {
    const spread = i < 10 ? 0.12 : 0.26;
    const cx = Math.max(minX, Math.min(maxX, midX + (Math.random() * 2 - 1) * spread));
    const cy = Math.max(minY, Math.min(maxY, midY + (Math.random() * 2 - 1) * spread));
    if (
      Math.hypot(cx - boatX, cy - boatY) >= 0.17 &&
      Math.hypot(cx - gateX, cy - gateY) >= 0.17
    ) {
      wx = cx;
      wy = cy;
      break;
    }
  }

  return {
    x: wx,
    y: wy,
    radius: 0.088,
    spin: 0,
    dir: Math.random() > 0.5 ? 1 : -1,
    cooldown: 0,
    alpha: 0,
  };
}

function lerpAngle(current: number, target: number, factor: number): number {
  let diff = target - current;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * factor;
}

const FluidCanvasScene = forwardRef<SceneHandle, SceneProps>(
  function FluidCanvasScene({ values, paused, muted, onCanvasThemeChange }, ref) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const simRef = useRef<FluidSimulation | null>(null);
    const soundRef = useRef<DioramaSound | null>(null);
    const rafRef = useRef<number | null>(null);
    const lastTimeRef = useRef<number>(0);
    const manualPausedRef = useRef<boolean>(false);
    const propPausedRef = useRef<boolean>(paused);
    const latestConfigRef = useRef<FluidConfig>(parseConfig(values));
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [retryToken, setRetryToken] = useState(0);
    const [micStatus, setMicStatus] = useState<'off' | 'active' | 'denied'>('off');

    const boatGameEnabled = Boolean(values.boatGame);
    const latestBoatGameRef = useRef<boolean>(boatGameEnabled);
    const latestPaletteRef = useRef<string>(
      typeof values.palette === 'string' ? values.palette : 'deep-sea'
    );
    const latestIsLightRef = useRef<boolean>(
      getFluidPalette(latestPaletteRef.current).canvasTheme === 'light'
    );

    const [boatStreak, setBoatStreak] = useState(0);
    const [boatBest, setBoatBest] = useState<number>(() =>
      typeof window !== 'undefined' ? readBestBoatStreak() : 0
    );
    const boatStreakRef = useRef(0);
    const boatBestRef = useRef(boatBest);
    const boatRef = useRef<BoatState>(createInitialBoat());
    const gateRef = useRef<GateState>(spawnNextGate(0.3, 0.52));
    const whirlpoolRef = useRef<WhirlpoolState | null>(null);
    const burstsRef = useRef<BurstRing[]>([]);
    const gameTimeRef = useRef(0);

    const micStreamRef = useRef<MediaStream | null>(null);
    const micAudioCtxRef = useRef<AudioContext | null>(null);
    const micAnalyserRef = useRef<AnalyserNode | null>(null);
    const micBinsRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
    const blowStateRef = useRef<BlowEmitterState>({
      active: false,
      smoothedEnergy: 0,
      arcIndex: 0,
      arcProgress: 0,
      lastEnergy: 0,
    });

    const micBlowEnabled = Boolean(values.micBlow);

    const ensureSound = () => {
      if (!soundRef.current) {
        soundRef.current = new DioramaSound();
      }
      return soundRef.current;
    };

    const resetBoatGame = () => {
      const nextBoat = createInitialBoat();
      boatRef.current = nextBoat;
      gateRef.current = spawnNextGate(nextBoat.x, nextBoat.y);
      whirlpoolRef.current = null;
      burstsRef.current = [];
      boatStreakRef.current = 0;
      setBoatStreak(0);
    };

    const resizeOverlayCanvas = () => {
      const overlay = overlayCanvasRef.current;
      if (!overlay) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(overlay.clientWidth * dpr));
      const h = Math.max(1, Math.floor(overlay.clientHeight * dpr));
      if (overlay.width !== w || overlay.height !== h) {
        overlay.width = w;
        overlay.height = h;
      }
    };

    const renderBoatOverlay = () => {
      const overlay = overlayCanvasRef.current;
      if (!overlay || !latestBoatGameRef.current) return;
      resizeOverlayCanvas();
      const ctx = overlay.getContext('2d');
      if (!ctx) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = overlay.width / dpr;
      const height = overlay.height / dpr;
      if (width <= 0 || height <= 0) return;

      const minDim = Math.min(width, height);
      const isLight = latestIsLightRef.current;
      const t = gameTimeRef.current;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // 1. Optional gentle whirlpool obstacle (appears after streak >= 3)
      const wp = whirlpoolRef.current;
      if (wp && wp.alpha > 0.01) {
        const wx = wp.x * width;
        const wy = wp.y * height;
        const wr = wp.radius * minDim;
        ctx.save();
        ctx.translate(wx, wy);
        ctx.globalAlpha = wp.alpha;

        const coreGrad = ctx.createRadialGradient(0, 0, wr * 0.06, 0, 0, wr);
        if (isLight) {
          coreGrad.addColorStop(0, 'rgba(54, 70, 88, 0.24)');
          coreGrad.addColorStop(0.55, 'rgba(80, 96, 114, 0.08)');
          coreGrad.addColorStop(1, 'rgba(80, 96, 114, 0)');
        } else {
          coreGrad.addColorStop(0, 'rgba(56, 189, 248, 0.22)');
          coreGrad.addColorStop(0.55, 'rgba(129, 140, 248, 0.1)');
          coreGrad.addColorStop(1, 'rgba(129, 140, 248, 0)');
        }
        ctx.fillStyle = coreGrad;
        ctx.beginPath();
        ctx.arc(0, 0, wr, 0, Math.PI * 2);
        ctx.fill();

        for (let ring = 0; ring < 3; ring++) {
          const rr = wr * (0.3 + ring * 0.26);
          const rot = wp.spin * (1.4 - ring * 0.28) + ring * 1.1;
          ctx.strokeStyle = isLight
            ? `rgba(48, 60, 74, ${0.42 - ring * 0.09})`
            : `rgba(125, 211, 252, ${0.48 - ring * 0.11})`;
          ctx.lineWidth = ring === 0 ? 1.8 : 1.3;
          ctx.lineCap = 'round';
          for (let arc = 0; arc < 2; arc++) {
            const start = rot + arc * Math.PI;
            ctx.beginPath();
            ctx.arc(0, 0, rr, start, start + Math.PI * 0.62);
            ctx.stroke();
          }
        }
        ctx.restore();
      }

      // 2. Capture ripple bursts
      for (const b of burstsRef.current) {
        const p = 1 - b.life / b.maxLife;
        const bx = b.x * width;
        const by = b.y * height;
        const br = b.maxRadius * minDim * (0.32 + p * 0.95);
        ctx.save();
        ctx.globalAlpha = Math.max(0, (1 - p) * 0.9);
        ctx.strokeStyle = isLight ? '#c83c2d' : '#fde68a';
        ctx.lineWidth = 2.6 * (1 - p * 0.6);
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // 3. Lantern Gate target
      const gate = gateRef.current;
      const gx = gate.x * width;
      const gy = gate.y * height;
      const gateScale = 0.2 + 0.8 * (1 - Math.pow(1 - Math.min(1, gate.spawnT), 3));
      const gateRadius = GATE_CAPTURE_RADIUS * minDim * gateScale;
      const halfSpan = gateRadius * 0.92;
      const pulse = 0.5 + 0.5 * Math.sin(gate.pulsePhase);

      ctx.save();
      ctx.translate(gx, gy);

      // Soft rotating pulse halo
      const haloGrad = ctx.createRadialGradient(
        0,
        0,
        gateRadius * 0.15,
        0,
        0,
        gateRadius * 1.48
      );
      if (isLight) {
        haloGrad.addColorStop(0, `rgba(200, 60, 45, ${0.14 + pulse * 0.08})`);
        haloGrad.addColorStop(0.65, `rgba(200, 60, 45, ${0.06 + pulse * 0.04})`);
        haloGrad.addColorStop(1, 'rgba(200, 60, 45, 0)');
      } else {
        haloGrad.addColorStop(0, `rgba(253, 224, 71, ${0.18 + pulse * 0.1})`);
        haloGrad.addColorStop(0.6, `rgba(56, 189, 248, ${0.1 + pulse * 0.06})`);
        haloGrad.addColorStop(1, 'rgba(56, 189, 248, 0)');
      }
      ctx.fillStyle = haloGrad;
      ctx.beginPath();
      ctx.arc(0, 0, gateRadius * 1.48, 0, Math.PI * 2);
      ctx.fill();

      // Rotating dashed outer halo ring
      ctx.save();
      ctx.rotate(t * 0.55);
      ctx.setLineDash([6, 8]);
      ctx.strokeStyle = isLight
        ? `rgba(180, 52, 38, ${0.38 + pulse * 0.18})`
        : `rgba(253, 230, 138, ${0.36 + pulse * 0.2})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(0, 0, gateRadius * (1.02 + pulse * 0.08), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Rotate into gate local space for buoy posts + shimmering arc
      ctx.rotate(gate.angle);
      ctx.save();
      ctx.setLineDash([5, 5]);
      ctx.lineDashOffset = -t * 18;
      ctx.strokeStyle = isLight
        ? 'rgba(200, 60, 45, 0.78)'
        : 'rgba(254, 240, 138, 0.85)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-halfSpan, 0);
      ctx.quadraticCurveTo(0, -gateRadius * 0.55, halfSpan, 0);
      ctx.stroke();
      ctx.restore();

      // Subtle mirror dashed lower guide arc
      ctx.save();
      ctx.setLineDash([3, 7]);
      ctx.lineDashOffset = t * 14;
      ctx.strokeStyle = isLight
        ? 'rgba(44, 39, 35, 0.22)'
        : 'rgba(125, 211, 252, 0.32)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(-halfSpan, 0);
      ctx.quadraticCurveTo(0, gateRadius * 0.42, halfSpan, 0);
      ctx.stroke();
      ctx.restore();

      // Two glowing floating buoy posts
      for (const side of [-1, 1]) {
        const px = side * halfSpan;
        ctx.save();
        ctx.translate(px, 0);

        const buoyGlow = ctx.createRadialGradient(0, 0, 1, 0, 0, 16);
        if (isLight) {
          buoyGlow.addColorStop(0, 'rgba(200, 60, 45, 0.6)');
          buoyGlow.addColorStop(1, 'rgba(200, 60, 45, 0)');
        } else {
          buoyGlow.addColorStop(0, 'rgba(253, 224, 71, 0.9)');
          buoyGlow.addColorStop(0.5, 'rgba(56, 189, 248, 0.35)');
          buoyGlow.addColorStop(1, 'rgba(56, 189, 248, 0)');
        }
        ctx.fillStyle = buoyGlow;
        ctx.beginPath();
        ctx.arc(0, 0, 16, 0, Math.PI * 2);
        ctx.fill();

        // Outer ring
        ctx.strokeStyle = isLight ? '#2c2723' : 'rgba(255, 255, 255, 0.85)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(0, 0, 6.2, 0, Math.PI * 2);
        ctx.stroke();

        // Inner lantern core
        ctx.fillStyle = isLight ? '#c83c2d' : '#fef08a';
        ctx.beginPath();
        ctx.arc(0, 0, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      ctx.restore();

      // 4. Boat wake ripple dots
      const boat = boatRef.current;
      for (const pt of boat.wake) {
        const ratio = Math.max(0, pt.life / pt.maxLife);
        const rx = pt.x * width;
        const ry = pt.y * height;
        const r = pt.radius * (1.25 - ratio * 0.45);
        ctx.save();
        ctx.globalAlpha = ratio * (isLight ? 0.38 : 0.46);
        ctx.fillStyle = isLight ? '#4a433d' : '#bae6fd';
        ctx.beginPath();
        ctx.arc(rx, ry, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 5. Glowing origami paper boat
      const bx = boat.x * width;
      const by = boat.y * height;
      const boatSize = Math.max(18, Math.min(28, minDim * 0.036));
      const bob = Math.sin(t * 3.1) * 1.1;

      ctx.save();
      ctx.translate(bx, by + bob);
      ctx.rotate(boat.angle);

      // Ambient water halo beneath the paper boat
      const boatGlow = ctx.createRadialGradient(
        0,
        0,
        boatSize * 0.1,
        0,
        0,
        boatSize * 1.75
      );
      if (isLight) {
        boatGlow.addColorStop(0, 'rgba(200, 60, 45, 0.14)');
        boatGlow.addColorStop(0.6, 'rgba(44, 39, 35, 0.06)');
        boatGlow.addColorStop(1, 'rgba(44, 39, 35, 0)');
      } else {
        boatGlow.addColorStop(0, 'rgba(255, 250, 235, 0.32)');
        boatGlow.addColorStop(0.55, 'rgba(125, 211, 252, 0.12)');
        boatGlow.addColorStop(1, 'rgba(125, 211, 252, 0)');
      }
      ctx.fillStyle = boatGlow;
      ctx.beginPath();
      ctx.arc(0, 0, boatSize * 1.75, 0, Math.PI * 2);
      ctx.fill();

      // Subtle hull shadow on water surface
      ctx.save();
      ctx.translate(2.2, 4.2);
      ctx.fillStyle = isLight ? 'rgba(35, 29, 25, 0.22)' : 'rgba(2, 6, 23, 0.42)';
      ctx.beginPath();
      ctx.moveTo(boatSize * 1.12, 0);
      ctx.quadraticCurveTo(boatSize * 0.2, boatSize * 0.56, -boatSize * 0.96, boatSize * 0.12);
      ctx.lineTo(-boatSize * 1.04, 0);
      ctx.lineTo(-boatSize * 0.96, -boatSize * 0.12);
      ctx.quadraticCurveTo(boatSize * 0.2, -boatSize * 0.56, boatSize * 1.12, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // Soft drop glow for dark canvas
      if (!isLight) {
        ctx.shadowColor = 'rgba(255, 250, 230, 0.65)';
        ctx.shadowBlur = 10;
      }

      // Hull lower/starboard facet (shaded ivory / warm parchment)
      ctx.fillStyle = isLight ? '#e8dfd1' : '#dbe7f2';
      ctx.beginPath();
      ctx.moveTo(boatSize * 1.12, 0);
      ctx.quadraticCurveTo(boatSize * 0.2, boatSize * 0.58, -boatSize * 0.96, boatSize * 0.14);
      ctx.lineTo(-boatSize * 1.04, 0);
      ctx.closePath();
      ctx.fill();

      // Hull upper/port facet (crisp bright ivory)
      ctx.fillStyle = isLight ? '#fffdf8' : '#fffdf7';
      ctx.beginPath();
      ctx.moveTo(boatSize * 1.12, 0);
      ctx.quadraticCurveTo(boatSize * 0.2, -boatSize * 0.58, -boatSize * 0.96, -boatSize * 0.14);
      ctx.lineTo(-boatSize * 1.04, 0);
      ctx.closePath();
      ctx.fill();

      ctx.shadowBlur = 0;

      // Hull outline
      ctx.strokeStyle = isLight ? '#2c2723' : 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = isLight ? 1.5 : 1.1;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(boatSize * 1.12, 0);
      ctx.quadraticCurveTo(boatSize * 0.2, boatSize * 0.58, -boatSize * 0.96, boatSize * 0.14);
      ctx.lineTo(-boatSize * 1.04, 0);
      ctx.lineTo(-boatSize * 0.96, -boatSize * 0.14);
      ctx.quadraticCurveTo(boatSize * 0.2, -boatSize * 0.58, boatSize * 1.12, 0);
      ctx.closePath();
      ctx.stroke();

      // Inner hull cavity crease shadow
      ctx.fillStyle = isLight ? 'rgba(62, 54, 48, 0.14)' : 'rgba(15, 23, 42, 0.18)';
      ctx.beginPath();
      ctx.moveTo(boatSize * 0.62, 0);
      ctx.lineTo(0, boatSize * 0.28);
      ctx.lineTo(-boatSize * 0.68, 0);
      ctx.lineTo(0, -boatSize * 0.28);
      ctx.closePath();
      ctx.fill();

      // Raised origami center triangle sail (left bright / right shaded)
      ctx.fillStyle = isLight ? '#ffffff' : '#ffffff';
      ctx.beginPath();
      ctx.moveTo(boatSize * 0.24, -boatSize * 0.44);
      ctx.lineTo(boatSize * 0.08, 0);
      ctx.lineTo(-boatSize * 0.48, -boatSize * 0.06);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = isLight ? '#dfd4c4' : '#cbd5e1';
      ctx.beginPath();
      ctx.moveTo(boatSize * 0.24, -boatSize * 0.44);
      ctx.lineTo(boatSize * 0.54, 0);
      ctx.lineTo(boatSize * 0.08, 0);
      ctx.closePath();
      ctx.fill();

      // Origami crease line + sail edge
      ctx.strokeStyle = isLight ? '#2c2723' : 'rgba(148, 163, 184, 0.85)';
      ctx.lineWidth = isLight ? 1.1 : 0.9;
      ctx.beginPath();
      ctx.moveTo(boatSize * 1.06, 0);
      ctx.lineTo(-boatSize * 0.98, 0);
      ctx.moveTo(boatSize * 0.24, -boatSize * 0.44);
      ctx.lineTo(boatSize * 0.08, 0);
      ctx.lineTo(-boatSize * 0.48, -boatSize * 0.06);
      ctx.closePath();
      ctx.stroke();

      // Tiny vermilion/gold bow lantern jewel
      ctx.fillStyle = isLight ? '#c83c2d' : '#fde047';
      ctx.beginPath();
      ctx.arc(boatSize * 0.82, 0, 2.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
      ctx.restore();
    };

    const stepBoatGame = (dt: number) => {
      if (!latestBoatGameRef.current) return;
      const sim = simRef.current;
      if (!sim) return;

      gameTimeRef.current += dt;
      const boat = boatRef.current;
      const gate = gateRef.current;
      gate.spawnT = Math.min(1, gate.spawnT + dt * 2.8);
      gate.pulsePhase += dt * 2.7;

      // Sample fluid flow in screen coordinates (positive vy = down)
      const flow = sim.sampleVelocity(boat.x, boat.y);
      const accel = 4.6;
      boat.vx += (flow.vx - boat.vx) * Math.min(1, dt * accel);
      boat.vy += (flow.vy - boat.vy) * Math.min(1, dt * accel);

      // Gentle water drag so the boat glides calmly after a swipe
      const drag = Math.exp(-dt * 1.15);
      boat.vx *= drag;
      boat.vy *= drag;

      // Optional gentle whirlpool obstacle after streak >= 3 (tangential playful nudge)
      const wp = whirlpoolRef.current;
      if (wp) {
        wp.spin += dt * 2.3 * wp.dir;
        wp.alpha = Math.min(1, wp.alpha + dt * 1.8);
        if (wp.cooldown > 0) wp.cooldown -= dt;

        const dx = boat.x - wp.x;
        const dy = boat.y - wp.y;
        const dist = Math.hypot(dx, dy);
        if (dist < wp.radius * 1.25 && dist > 0.002) {
          const proximity = 1 - dist / (wp.radius * 1.25);
          const nx = dx / dist;
          const ny = dy / dist;
          // Tangential swirl + gentle outward cushion so boat never gets stuck
          const tx = -ny * wp.dir;
          const ty = nx * wp.dir;
          const swirlPush = (0.42 + proximity * 0.55) * dt;
          const cushionPush = proximity * 0.28 * dt;
          boat.vx += tx * swirlPush + nx * cushionPush;
          boat.vy += ty * swirlPush + ny * cushionPush;

          if (wp.cooldown <= 0 && proximity > 0.3) {
            ensureSound().playWaterPlop();
            wp.cooldown = 0.6;
          }
        }
      }

      // Clamp max velocity for pleasant tactile control
      const speed = Math.hypot(boat.vx, boat.vy);
      const maxSpeed = 0.72;
      if (speed > maxSpeed) {
        const s = maxSpeed / speed;
        boat.vx *= s;
        boat.vy *= s;
      }

      boat.x += boat.vx * dt;
      boat.y += boat.vy * dt;

      // Soft cushion bounce off viewport margins (0.06..0.94)
      const maxMargin = 1 - BOAT_MARGIN;
      if (boat.x < BOAT_MARGIN) {
        boat.x = BOAT_MARGIN;
        boat.vx = Math.abs(boat.vx) * 0.55 + 0.02;
      } else if (boat.x > maxMargin) {
        boat.x = maxMargin;
        boat.vx = -Math.abs(boat.vx) * 0.55 - 0.02;
      }
      if (boat.y < BOAT_MARGIN) {
        boat.y = BOAT_MARGIN;
        boat.vy = Math.abs(boat.vy) * 0.55 + 0.02;
      } else if (boat.y > maxMargin) {
        boat.y = maxMargin;
        boat.vy = -Math.abs(boat.vy) * 0.55 - 0.02;
      }

      // Smoothly steer bow heading along travel direction when moving
      if (speed > 0.025) {
        const targetAngle = Math.atan2(boat.vy, boat.vx);
        boat.angle = lerpAngle(boat.angle, targetAngle, Math.min(1, dt * 8.5));
      }

      // Emit fading wake ripple dots behind the stern
      boat.wakeAccum += dt * (0.8 + speed * 14);
      if (boat.wakeAccum >= 0.085) {
        boat.wakeAccum = 0;
        if (speed > 0.02 || boat.wake.length === 0) {
          const sternDist = 0.014;
          boat.wake.push({
            x: boat.x - Math.cos(boat.angle) * sternDist,
            y: boat.y - Math.sin(boat.angle) * sternDist,
            life: 0.72,
            maxLife: 0.72,
            radius: 2.4 + Math.min(3.2, speed * 5.2),
          });
          if (boat.wake.length > MAX_WAKE_POINTS) {
            boat.wake.shift();
          }
        }
      }

      for (let i = boat.wake.length - 1; i >= 0; i--) {
        boat.wake[i].life -= dt;
        if (boat.wake[i].life <= 0) {
          boat.wake.splice(i, 1);
        }
      }

      for (let i = burstsRef.current.length - 1; i >= 0; i--) {
        burstsRef.current[i].life -= dt;
        if (burstsRef.current[i].life <= 0) {
          burstsRef.current.splice(i, 1);
        }
      }

      // Gate capture check
      const distToGate = Math.hypot(boat.x - gate.x, boat.y - gate.y);
      if (distToGate <= GATE_CAPTURE_RADIUS) {
        sim.triggerBurstAt(gate.x, gate.y);
        burstsRef.current.push({
          x: gate.x,
          y: gate.y,
          life: 0.62,
          maxLife: 0.62,
          maxRadius: GATE_CAPTURE_RADIUS * 2.1,
        });

        const nextStreak = boatStreakRef.current + 1;
        boatStreakRef.current = nextStreak;
        setBoatStreak(nextStreak);
        ensureSound().playPentatonicChime(nextStreak);

        if (nextStreak > boatBestRef.current) {
          boatBestRef.current = nextStreak;
          setBoatBest(nextStreak);
          saveBestBoatStreak(nextStreak);
        }

        const nextGate = spawnNextGate(boat.x, boat.y);
        gateRef.current = nextGate;

        if (nextStreak >= 3) {
          whirlpoolRef.current = spawnWhirlpool(
            boat.x,
            boat.y,
            nextGate.x,
            nextGate.y
          );
        } else {
          whirlpoolRef.current = null;
        }
      }

      renderBoatOverlay();
    };

    const releaseBlowPointer = () => {
      const state = blowStateRef.current;
      if (state.active) {
        simRef.current?.pointerUp(BLOW_POINTER_ID);
        state.active = false;
        state.arcProgress = 0;
      }
      state.smoothedEnergy = 0;
      state.lastEnergy = 0;
    };

    const stopMicResources = () => {
      releaseBlowPointer();
      micAnalyserRef.current = null;
      micBinsRef.current = null;
      if (micStreamRef.current) {
        for (const track of micStreamRef.current.getTracks()) {
          track.stop();
        }
        micStreamRef.current = null;
      }
      if (micAudioCtxRef.current) {
        micAudioCtxRef.current.close().catch(() => {});
        micAudioCtxRef.current = null;
      }
    };

    const computeArcPoint = (
      arcIndex: number,
      t: number,
      energy: number,
      rect: DOMRect
    ): { clientX: number; clientY: number } => {
      // 4 alternating sweeping edge arcs curving smoothly inward toward the center
      const side = arcIndex % 4;
      const sway = Math.sin(t * Math.PI * 2.4 + arcIndex * 1.1) * (0.08 + energy * 0.06);
      const u = Math.min(1, Math.max(0, t));
      const ease = u * (2 - u); // smooth ease-out toward center
      let nx = 0.5;
      let ny = 0.5;
      if (side === 0) {
        // Left edge arc sweeping right-inward
        nx = 0.04 + ease * 0.58;
        ny = 0.28 + ease * 0.26 + sway;
      } else if (side === 1) {
        // Right edge arc sweeping left-inward
        nx = 0.96 - ease * 0.58;
        ny = 0.72 - ease * 0.26 + sway;
      } else if (side === 2) {
        // Top edge arc sweeping down-inward
        nx = 0.3 + ease * 0.28 + sway;
        ny = 0.06 + ease * 0.56;
      } else {
        // Bottom edge arc sweeping up-inward
        nx = 0.7 - ease * 0.28 + sway;
        ny = 0.94 - ease * 0.56;
      }
      nx = Math.min(0.97, Math.max(0.03, nx));
      ny = Math.min(0.97, Math.max(0.03, ny));
      return {
        clientX: rect.left + nx * rect.width,
        clientY: rect.top + ny * rect.height,
      };
    };

    const stepMicBlow = (dt: number) => {
      const analyser = micAnalyserRef.current;
      const bins = micBinsRef.current;
      const sim = simRef.current;
      const canvas = canvasRef.current;
      if (!analyser || !bins || !sim || !canvas) return;

      analyser.getByteFrequencyData(bins);
      // Measure low/mid breath turbulence smoothly (bins 1..28)
      const endBin = Math.min(bins.length, 29);
      let sum = 0;
      for (let i = 1; i < endBin; i++) {
        sum += bins[i];
      }
      const rawEnergy = sum / Math.max(1, endBin - 1) / 255;
      const b = blowStateRef.current;
      const attack = rawEnergy > b.smoothedEnergy ? 14 : 6.5;
      b.smoothedEnergy += (rawEnergy - b.smoothedEnergy) * Math.min(1, dt * attack);
      b.lastEnergy = b.smoothedEnergy;

      if (!b.active && b.smoothedEnergy > BLOW_START_THRESHOLD) {
        const rect = canvas.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          b.active = true;
          b.arcProgress = 0;
          const pt = computeArcPoint(b.arcIndex, 0, b.smoothedEnergy, rect);
          sim.pointerDown(BLOW_POINTER_ID, pt.clientX, pt.clientY);
        }
      } else if (b.active) {
        if (b.smoothedEnergy < BLOW_STOP_THRESHOLD) {
          sim.pointerUp(BLOW_POINTER_ID);
          b.active = false;
          b.arcProgress = 0;
          b.arcIndex = (b.arcIndex + 1) % 4;
        } else {
          const rect = canvas.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            const speed = 0.65 + Math.min(1.6, b.smoothedEnergy * 2.2);
            b.arcProgress += dt * speed;
            if (b.arcProgress >= 1) {
              sim.pointerUp(BLOW_POINTER_ID);
              b.arcIndex = (b.arcIndex + 1) % 4;
              b.arcProgress = 0;
              const startPt = computeArcPoint(b.arcIndex, 0, b.smoothedEnergy, rect);
              sim.pointerDown(BLOW_POINTER_ID, startPt.clientX, startPt.clientY);
            } else {
              const pt = computeArcPoint(
                b.arcIndex,
                b.arcProgress,
                b.smoothedEnergy,
                rect
              );
              sim.pointerMove(BLOW_POINTER_ID, pt.clientX, pt.clientY);
            }
          }
        }
      }
    };

    const stopLoop = () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };

    const startLoop = () => {
      if (rafRef.current !== null) return;
      if (manualPausedRef.current || propPausedRef.current) return;
      if (!simRef.current) return;
      lastTimeRef.current = performance.now();
      const tick = (now: number) => {
        const sim = simRef.current;
        if (!sim || manualPausedRef.current || propPausedRef.current) {
          rafRef.current = null;
          return;
        }
        const dt = Math.min(0.033, Math.max(0.001, (now - lastTimeRef.current) / 1000));
        lastTimeRef.current = now;
        stepMicBlow(dt);
        sim.step(dt);
        stepBoatGame(dt);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    };

    // Sync control values & canvas theme
    useEffect(() => {
      const next = parseConfig(values);
      latestConfigRef.current = next;
      latestPaletteRef.current = next.palette;
      const palette = getFluidPalette(next.palette);
      latestIsLightRef.current = palette.canvasTheme === 'light';
      onCanvasThemeChange?.(palette.canvasTheme);
      simRef.current?.updateConfig(next);
      if (latestBoatGameRef.current) {
        renderBoatOverlay();
      }
    }, [values, onCanvasThemeChange]);

    // Sync mute state into DioramaSound
    useEffect(() => {
      if (soundRef.current) {
        soundRef.current.setMuted(muted);
      } else if (!muted) {
        ensureSound().setMuted(false);
      }
    }, [muted]);

    // Dispose DioramaSound cleanly on unmount
    useEffect(() => {
      return () => {
        soundRef.current?.dispose();
        soundRef.current = null;
      };
    }, []);

    // Sync boatGame toggle & perform immediate initial draw when enabled
    useEffect(() => {
      latestBoatGameRef.current = boatGameEnabled;
      if (boatGameEnabled) {
        resizeOverlayCanvas();
        renderBoatOverlay();
      }
    }, [boatGameEnabled]);

    // Strictly request microphone ONLY when micBlow === true; stop immediately on OFF/unmount
    useEffect(() => {
      if (!micBlowEnabled) {
        stopMicResources();
        setMicStatus('off');
        return;
      }

      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        setMicStatus('denied');
        return;
      }

      let cancelled = false;
      const startMic = async () => {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          if (cancelled) {
            for (const track of stream.getTracks()) track.stop();
            return;
          }

          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext?: typeof AudioContext })
              .webkitAudioContext;
          if (!AudioCtx) {
            for (const track of stream.getTracks()) track.stop();
            setMicStatus('denied');
            return;
          }

          const ctx = new AudioCtx();
          if (ctx.state === 'suspended') {
            ctx.resume().catch(() => {});
          }
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          analyser.smoothingTimeConstant = 0.65;
          source.connect(analyser);

          micStreamRef.current = stream;
          micAudioCtxRef.current = ctx;
          micAnalyserRef.current = analyser;
          micBinsRef.current = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
          setMicStatus('active');
        } catch {
          if (!cancelled) {
            stopMicResources();
            setMicStatus('denied');
          }
        }
      };

      void startMic();

      return () => {
        cancelled = true;
        stopMicResources();
      };
    }, [micBlowEnabled]);

    // Sync external pause state (e.g. tab hidden)
    useEffect(() => {
      propPausedRef.current = paused;
      if (paused) {
        stopLoop();
      } else {
        startLoop();
      }
    }, [paused]);

    useImperativeHandle(
      ref,
      () => ({
        reset() {
          simRef.current?.reset();
          resetBoatGame();
          if (latestBoatGameRef.current) {
            renderBoatOverlay();
          }
        },
        setPaused(nextPaused: boolean) {
          manualPausedRef.current = nextPaused;
          if (nextPaused) {
            stopLoop();
          } else {
            startLoop();
          }
        },
        setMuted(nextMuted: boolean) {
          ensureSound().setMuted(nextMuted);
        },
        captureFrame() {
          const sim = simRef.current;
          if (!sim) return null;
          if (!latestBoatGameRef.current) {
            return sim.captureFrame();
          }
          const webglCanvas = canvasRef.current;
          const overlayCanvas = overlayCanvasRef.current;
          if (!webglCanvas || !overlayCanvas) {
            return sim.captureFrame();
          }
          sim.render();
          renderBoatOverlay();
          try {
            const out = document.createElement('canvas');
            out.width = webglCanvas.width;
            out.height = webglCanvas.height;
            const ctx = out.getContext('2d');
            if (!ctx) return sim.captureFrame();
            ctx.drawImage(webglCanvas, 0, 0, out.width, out.height);
            ctx.drawImage(overlayCanvas, 0, 0, out.width, out.height);
            return out.toDataURL('image/png');
          } catch {
            return sim.captureFrame();
          }
        },
        triggerAction(key: string) {
          if (key === 'randomSplat') {
            simRef.current?.randomSplats(6);
            // If paused, render once so the impulse shows immediately
            if (manualPausedRef.current || propPausedRef.current) {
              simRef.current?.render();
            }
          }
        },
      }),
      []
    );

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      setErrorMessage(null);

      let sim: FluidSimulation | null = null;
      try {
        sim = new FluidSimulation(canvas, latestConfigRef.current);
        simRef.current = sim;
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'WebGL 初始化失败，请重试。';
        setErrorMessage(message);
        return;
      }

      const handlePointerDown = (e: PointerEvent) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          // ignore if capture is unavailable
        }
        sim?.pointerDown(e.pointerId, e.clientX, e.clientY);
      };

      const handlePointerMove = (e: PointerEvent) => {
        sim?.pointerMove(e.pointerId, e.clientX, e.clientY);
      };

      const handlePointerUp = (e: PointerEvent) => {
        sim?.pointerUp(e.pointerId);
      };

      const handleResize = () => {
        sim?.resize(false);
        if (latestBoatGameRef.current) {
          resizeOverlayCanvas();
          renderBoatOverlay();
        }
        if (manualPausedRef.current || propPausedRef.current) {
          sim?.render();
        }
      };

      const handleContextLost = (e: Event) => {
        e.preventDefault();
        stopLoop();
        setErrorMessage('WebGL 渲染上下文已丢失，请点击重试恢复画布。');
      };

      const handleContextRestored = () => {
        setErrorMessage(null);
        setRetryToken((n) => n + 1);
      };

      canvas.addEventListener('pointerdown', handlePointerDown);
      canvas.addEventListener('pointermove', handlePointerMove);
      canvas.addEventListener('pointerup', handlePointerUp);
      canvas.addEventListener('pointercancel', handlePointerUp);
      canvas.addEventListener('pointerleave', handlePointerUp);
      canvas.addEventListener('webglcontextlost', handleContextLost);
      canvas.addEventListener('webglcontextrestored', handleContextRestored);
      window.addEventListener('resize', handleResize);

      startLoop();

      return () => {
        stopLoop();
        canvas.removeEventListener('pointerdown', handlePointerDown);
        canvas.removeEventListener('pointermove', handlePointerMove);
        canvas.removeEventListener('pointerup', handlePointerUp);
        canvas.removeEventListener('pointercancel', handlePointerUp);
        canvas.removeEventListener('pointerleave', handlePointerUp);
        canvas.removeEventListener('webglcontextlost', handleContextLost);
        canvas.removeEventListener('webglcontextrestored', handleContextRestored);
        window.removeEventListener('resize', handleResize);
        sim?.dispose();
        simRef.current = null;
      };
    }, [retryToken]);

    const currentPalette = getFluidPalette(
      typeof values.palette === 'string' ? values.palette : 'deep-sea'
    );
    const isLight = currentPalette.canvasTheme === 'light';

    if (errorMessage) {
      return (
        <div
          className={`flex h-full w-full items-center justify-center p-6 ${
            isLight
              ? 'bg-[#efeae0] text-stone-800'
              : 'bg-[#0e0e10] text-zinc-200'
          }`}
        >
          <div
            className={`max-w-sm rounded-2xl border p-6 text-center backdrop-blur-md ${
              isLight
                ? 'border-stone-900/15 bg-white/75'
                : 'border-white/10 bg-zinc-900/80'
            }`}
          >
            <p className="text-sm font-medium">{errorMessage}</p>
            <button
              type="button"
              onClick={() => setRetryToken((n) => n + 1)}
              className={`mt-4 inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium transition ${
                isLight
                  ? 'bg-stone-900 text-stone-50 hover:bg-stone-800'
                  : 'bg-zinc-100 text-zinc-900 hover:bg-white'
              }`}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重新初始化画布
            </button>
          </div>
        </div>
      );
    }

    return (
      <div
        className={`relative h-full w-full overflow-hidden ${
          isLight ? 'bg-[#efeae0]' : 'bg-[#06090f]'
        }`}
      >
        <canvas
          ref={canvasRef}
          className="block h-full w-full cursor-crosshair touch-none select-none"
          aria-label="实时流体模拟画布，可拖动或划动产生彩色墨水漩涡"
        />
        {boatGameEnabled && (
          <canvas
            ref={overlayCanvasRef}
            className="pointer-events-none absolute inset-0 h-full w-full"
            aria-hidden="true"
          />
        )}
        {boatGameEnabled && (
          <div
            className={`pointer-events-none absolute left-1/2 top-4 flex -translate-x-1/2 flex-col items-center rounded-2xl border px-4 py-1.5 text-center shadow-lg backdrop-blur-md ${
              isLight
                ? 'border-stone-900/15 bg-white/75 text-stone-800'
                : 'border-white/15 bg-zinc-950/70 text-zinc-100/95'
            }`}
          >
            <div className="text-xs font-medium tracking-wide">
              纸船引航 · 连穿 {boatStreak} · 最佳 {boatBest}
            </div>
            <div
              className={`mt-0.5 text-[10px] tracking-wide ${
                isLight ? 'text-stone-600' : 'text-zinc-300/80'
              }`}
            >
              在纸船后方划动流体，把小船推进光门
            </div>
          </div>
        )}
        {micStatus !== 'off' && (
          <div
            className={`pointer-events-none absolute bottom-5 left-1/2 -translate-x-1/2 rounded-full border px-4 py-1.5 text-xs tracking-wide shadow-lg backdrop-blur-md ${
              isLight
                ? 'border-stone-900/15 bg-white/75 text-stone-800'
                : 'border-white/15 bg-zinc-950/75 text-zinc-100/95'
            }`}
          >
            {micStatus === 'active'
              ? '麦克风吹墨中 · 对着麦克风轻吹'
              : '未授予麦克风权限'}
          </div>
        )}
      </div>
    );
  }
);

export default FluidCanvasScene;
