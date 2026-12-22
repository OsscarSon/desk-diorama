import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type LazyExoticComponent,
} from 'react';
import { Eye } from 'lucide-react';
import { ControlBar } from './components/ControlBar';
import { OverviewModal } from './components/OverviewModal';
import { PlaceholderScene } from './components/PlaceholderScene';
import { SceneErrorBoundary } from './components/SceneErrorBoundary';
import { Sidebar } from './components/Sidebar';
import { usePageVisibility } from './hooks/usePageVisibility';
import { DEFAULT_SCENE_ID, getSceneById, SCENES } from './scenes/registry';
import { composeVintagePostcard } from './utils/postcard';
import type {
  CanvasTheme,
  SceneComponent,
  SceneControlValues,
  SceneEntry,
  SceneHandle,
} from './types/scene';

const lazySceneCache = new Map<string, LazyExoticComponent<SceneComponent>>();

function getLazyScene(entry: SceneEntry): LazyExoticComponent<SceneComponent> | null {
  if (!entry.loader) return null;
  let cached = lazySceneCache.get(entry.id);
  if (!cached) {
    cached = lazy(entry.loader);
    lazySceneCache.set(entry.id, cached);
  }
  return cached;
}

function parseHash(): { sceneId: string; shareState: string | null } {
  if (typeof window === 'undefined') {
    return { sceneId: DEFAULT_SCENE_ID, shareState: null };
  }
  const raw = window.location.hash.replace(/^#/, '').trim();
  if (!raw) return { sceneId: DEFAULT_SCENE_ID, shareState: null };
  const [idPart, queryPart] = raw.split('?');
  const sceneId = getSceneById(idPart) ? idPart : DEFAULT_SCENE_ID;
  let shareState: string | null = null;
  if (queryPart) {
    const params = new URLSearchParams(queryPart);
    shareState = params.get('s');
  }
  return { sceneId, shareState };
}

function isWallpaperParam(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('wallpaper') === '1';
}

function buildInitialValuesMap(): Record<string, SceneControlValues> {
  const map: Record<string, SceneControlValues> = {};
  for (const scene of SCENES) {
    map[scene.id] = { ...scene.defaultValues };
  }
  return map;
}

function getInitialSidebarOpen(): boolean {
  if (typeof window === 'undefined') return true;
  return window.innerWidth >= 768;
}

export default function App() {
  const initialHash = useMemo(() => parseHash(), []);
  const [activeSceneId, setActiveSceneId] = useState<string>(initialHash.sceneId);
  const [pendingShareState, setPendingShareState] = useState<string | null>(
    initialHash.shareState
  );
  const [valuesByScene, setValuesByScene] = useState<Record<string, SceneControlValues>>(
    buildInitialValuesMap
  );
  const [muted, setMuted] = useState<boolean>(true);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(getInitialSidebarOpen);
  const [overviewOpen, setOverviewOpen] = useState<boolean>(false);
  const [canvasTheme, setCanvasTheme] = useState<CanvasTheme>('dark');
  const [globalRealTime, setGlobalRealTime] = useState<boolean>(false);
  const [autoTour, setAutoTour] = useState<boolean>(false);
  const [wallpaperMode, setWallpaperMode] = useState<boolean>(isWallpaperParam);
  const [toast, setToast] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const sceneRef = useRef<SceneHandle | null>(null);
  const isPageVisible = usePageVisibility();

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const activeScene = useMemo<SceneEntry>(() => {
    return getSceneById(activeSceneId) ?? getSceneById(DEFAULT_SCENE_ID)!;
  }, [activeSceneId]);

  const activeValues = valuesByScene[activeScene.id] ?? activeScene.defaultValues;

  const ActiveLazyComponent = useMemo(() => {
    if (activeScene.status !== 'ready') return null;
    return getLazyScene(activeScene);
  }, [activeScene]);

  useEffect(() => {
    if (activeScene.status !== 'ready') {
      setCanvasTheme('dark');
    }
  }, [activeScene.id, activeScene.status]);

  // Apply URL share state once the mounted scene ref is ready
  useEffect(() => {
    if (!pendingShareState) return;
    const timer = window.setTimeout(() => {
      if (sceneRef.current?.importState) {
        try {
          sceneRef.current.importState(pendingShareState);
          showToast('已载入分享的箱庭布局');
        } catch {
          showToast('分享链接数据无效');
        }
        setPendingShareState(null);
      }
    }, 450);
    return () => window.clearTimeout(timer);
  }, [activeScene.id, pendingShareState, showToast]);

  // Sync URL hash cleanly (preserve share query only while pending)
  useEffect(() => {
    if (pendingShareState) return;
    const expectedHash = `#${activeScene.id}`;
    if (window.location.hash !== expectedHash) {
      window.history.replaceState(null, '', expectedHash);
    }
  }, [activeScene.id, pendingShareState]);

  useEffect(() => {
    const handleHashChange = () => {
      const parsed = parseHash();
      setActiveSceneId(parsed.sceneId);
      setPendingShareState(parsed.shareState);
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  // Auto-tour mode: smoothly cycle across all scenes every 25s
  useEffect(() => {
    if (!autoTour || !isPageVisible) return;
    const id = window.setInterval(() => {
      setActiveSceneId((curr) => {
        const idx = SCENES.findIndex((s) => s.id === curr);
        const next = SCENES[(idx + 1) % SCENES.length];
        return next.id;
      });
    }, 25000);
    return () => window.clearInterval(id);
  }, [autoTour, isPageVisible]);

  useEffect(() => {
    let wasDesktop = window.innerWidth >= 768;
    const handleResize = () => {
      const isDesktop = window.innerWidth >= 768;
      if (wasDesktop && !isDesktop) setSidebarOpen(false);
      wasDesktop = isDesktop;
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Keyboard shortcuts: B sidebar, H wallpaper hide, Esc close modal / exit wallpaper
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;

      if (e.key === 'Escape') {
        if (overviewOpen) {
          setOverviewOpen(false);
        } else if (wallpaperMode) {
          setWallpaperMode(false);
        }
        return;
      }

      if (isTyping || e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === 'b' || e.key === 'B') {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      } else if (e.key === 'h' || e.key === 'H') {
        e.preventDefault();
        setWallpaperMode((v) => {
          const next = !v;
          showToast(next ? '已进入壁纸隐身模式（按 H 恢复界面）' : '已恢复界面');
          return next;
        });
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [overviewOpen, wallpaperMode, showToast]);

  useEffect(() => {
    sceneRef.current?.setMuted(muted);
  }, [muted, activeScene.id]);

  const handleSelectScene = useCallback((id: string) => {
    if (!getSceneById(id)) return;
    setAutoTour(false);
    setPendingShareState(null);
    setActiveSceneId(id);
  }, []);

  const handleChangeValue = useCallback(
    (key: string, value: number | string | boolean) => {
      setValuesByScene((prev) => ({
        ...prev,
        [activeScene.id]: {
          ...(prev[activeScene.id] ?? activeScene.defaultValues),
          [key]: value,
        },
      }));
    },
    [activeScene.id, activeScene.defaultValues]
  );

  const handleTriggerAction = useCallback((key: string) => {
    sceneRef.current?.triggerAction?.(key);
  }, []);

  const handleReset = useCallback(() => {
    sceneRef.current?.reset();
  }, []);

  const handleToggleMute = useCallback(() => {
    setMuted((prev) => !prev);
  }, []);

  const downloadDataUrl = (url: string, filename: string) => {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleCapture = useCallback((): boolean => {
    const dataUrl = sceneRef.current?.captureFrame();
    if (!dataUrl) return false;
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    downloadDataUrl(dataUrl, `desk-diorama-${activeScene.id}-${timestamp}.png`);
    return true;
  }, [activeScene.id]);

  const handleCapturePostcard = useCallback(async () => {
    const frame = sceneRef.current?.captureFrame();
    if (!frame) return;
    try {
      const postcardUrl = await composeVintagePostcard(
        frame,
        activeScene.name,
        activeScene.subtitle
      );
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 10);
      downloadDataUrl(
        postcardUrl,
        `desk-diorama-postcard-${activeScene.id}-${timestamp}.png`
      );
      showToast('已生成并保存复古明信片');
    } catch {
      showToast('明信片生成失败，请重试');
    }
  }, [activeScene.id, activeScene.name, activeScene.subtitle, showToast]);

  const handleShareLink = useCallback(async () => {
    const encoded = sceneRef.current?.exportState?.() ?? null;
    const base = `${window.location.origin}${window.location.pathname}`;
    const url = encoded
      ? `${base}#${activeScene.id}?s=${encodeURIComponent(encoded)}`
      : `${base}#${activeScene.id}`;
    try {
      await navigator.clipboard.writeText(url);
      showToast(encoded ? '已复制当前布局分享链接' : '已复制当前场景直达链接');
    } catch {
      showToast('无法自动复制，请从地址栏分享');
    }
  }, [activeScene.id, showToast]);

  const isLight = canvasTheme === 'light';

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#0e0e10]">
      <main className="h-full w-full overflow-hidden">
        <SceneErrorBoundary key={activeScene.id} sceneName={activeScene.name}>
          {activeScene.status === 'ready' && ActiveLazyComponent ? (
            <Suspense
              fallback={
                <div className="flex h-full w-full items-center justify-center bg-[#0a0c10] text-xs tracking-wide text-zinc-500">
                  正在载入「{activeScene.name}」...
                </div>
              }
            >
              <ActiveLazyComponent
                key={activeScene.id}
                ref={sceneRef}
                values={activeValues}
                paused={!isPageVisible}
                muted={muted}
                globalRealTime={globalRealTime}
                onCanvasThemeChange={setCanvasTheme}
              />
            </Suspense>
          ) : (
            <PlaceholderScene
              scene={activeScene}
              sidebarOpen={sidebarOpen}
              onSelectScene={handleSelectScene}
            />
          )}
        </SceneErrorBoundary>
      </main>

      {/* Chrome hidden in wallpaper mode (hover corner button appears gently to restore) */}
      {!wallpaperMode ? (
        <>
          <Sidebar
            open={sidebarOpen}
            activeSceneId={activeScene.id}
            canvasTheme={canvasTheme}
            globalRealTime={globalRealTime}
            autoTour={autoTour}
            onToggleOpen={() => setSidebarOpen((v) => !v)}
            onCloseMobile={() => setSidebarOpen(false)}
            onSelectScene={handleSelectScene}
            onOpenOverview={() => setOverviewOpen(true)}
            onToggleRealTime={() => {
              setGlobalRealTime((v) => {
                showToast(!v ? '已开启：跟随真实时间变天' : '已关闭全局实时天色');
                return !v;
              });
            }}
            onToggleAutoTour={() => {
              setAutoTour((v) => {
                showToast(!v ? '夜间巡游已开启（每 25 秒切换场景）' : '已停止夜间巡游');
                return !v;
              });
            }}
            onEnterWallpaper={() => {
              setWallpaperMode(true);
              showToast('已进入壁纸隐身模式（按 H 恢复界面）');
            }}
          />

          <ControlBar
            scene={activeScene}
            values={activeValues}
            muted={muted}
            canvasTheme={canvasTheme}
            onChangeValue={handleChangeValue}
            onTriggerAction={handleTriggerAction}
            onToggleMute={handleToggleMute}
            onReset={handleReset}
            onCapture={handleCapture}
            onCapturePostcard={handleCapturePostcard}
            onShareLink={handleShareLink}
          />

          <OverviewModal
            open={overviewOpen}
            activeSceneId={activeScene.id}
            canvasTheme={canvasTheme}
            onClose={() => setOverviewOpen(false)}
            onSelectScene={handleSelectScene}
          />
        </>
      ) : (
        <button
          type="button"
          onClick={() => setWallpaperMode(false)}
          title="恢复界面 (H)"
          aria-label="恢复界面"
          className="fixed right-4 bottom-4 z-40 flex h-9 items-center gap-1.5 rounded-full border border-white/15 bg-black/45 px-3 text-[11px] text-zinc-200 opacity-15 backdrop-blur-md transition duration-200 hover:opacity-100"
        >
          <Eye className="h-3.5 w-3.5" />
          恢复界面
        </button>
      )}

      {/* Subtle top-center notification toast */}
      {toast && (
        <div
          className={`pointer-events-none fixed top-4 left-1/2 z-50 -translate-x-1/2 rounded-full border px-4 py-1.5 text-[11.5px] shadow-lg backdrop-blur-xl transition ${
            isLight
              ? 'border-stone-900/15 bg-[#f7f3ea]/92 text-stone-900'
              : 'border-white/12 bg-[#141312]/88 text-zinc-100'
          }`}
        >
          {toast}
        </div>
      )}
    </div>
  );
}
