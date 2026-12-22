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
        const dt = (now - lastTimeRef.current) / 1000;
        lastTimeRef.current = now;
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
      </div>
    );
  }
);

export default FluidCanvasScene;
