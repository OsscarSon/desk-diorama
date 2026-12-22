import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { RefreshCw } from 'lucide-react';
import type { SceneHandle, SceneProps } from '../../types/scene';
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

interface BlowEmitterState {
  active: boolean;
  smoothedEnergy: number;
  arcIndex: number;
  arcProgress: number;
  lastEnergy: number;
}

const FluidCanvasScene = forwardRef<SceneHandle, SceneProps>(
  function FluidCanvasScene({ values, paused, onCanvasThemeChange }, ref) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const simRef = useRef<FluidSimulation | null>(null);
    const rafRef = useRef<number | null>(null);
    const lastTimeRef = useRef<number>(0);
    const manualPausedRef = useRef<boolean>(false);
    const propPausedRef = useRef<boolean>(paused);
    const latestConfigRef = useRef<FluidConfig>(parseConfig(values));
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [retryToken, setRetryToken] = useState(0);
    const [micStatus, setMicStatus] = useState<'off' | 'active' | 'denied'>('off');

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
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    };

    // Sync control values & canvas theme
    useEffect(() => {
      const next = parseConfig(values);
      latestConfigRef.current = next;
      const palette = getFluidPalette(next.palette);
      onCanvasThemeChange?.(palette.canvasTheme);
      simRef.current?.updateConfig(next);
    }, [values, onCanvasThemeChange]);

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
        },
        setPaused(nextPaused: boolean) {
          manualPausedRef.current = nextPaused;
          if (nextPaused) {
            stopLoop();
          } else {
            startLoop();
          }
        },
        setMuted() {
          // Stage 1 fluid-canvas is silent by design
        },
        captureFrame() {
          return simRef.current?.captureFrame() ?? null;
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
