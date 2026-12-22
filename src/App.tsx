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
import { ControlBar } from './components/ControlBar';
import { OverviewModal } from './components/OverviewModal';
import { PlaceholderScene } from './components/PlaceholderScene';
import { SceneErrorBoundary } from './components/SceneErrorBoundary';
import { Sidebar } from './components/Sidebar';
import { usePageVisibility } from './hooks/usePageVisibility';
import { DEFAULT_SCENE_ID, getSceneById, SCENES } from './scenes/registry';
import type {
  CanvasTheme,
  SceneComponent,
  SceneControlValues,
  SceneEntry,
  SceneHandle,
} from './types/scene';

// Cache lazy wrappers per scene id so React doesn't recreate them every render
const lazySceneCache = new Map<string, LazyExoticComponent<SceneComponent>>();

function getLazyScene(
  entry: SceneEntry
): LazyExoticComponent<SceneComponent> | null {
  if (!entry.loader) return null;
  let cached = lazySceneCache.get(entry.id);
  if (!cached) {
    cached = lazy(entry.loader);
    lazySceneCache.set(entry.id, cached);
  }
  return cached;
}

function readSceneIdFromHash(): string {
  if (typeof window === 'undefined') return DEFAULT_SCENE_ID;
  const raw = window.location.hash.replace(/^#/, '').trim();
  if (raw && getSceneById(raw)) {
    return raw;
  }
  return DEFAULT_SCENE_ID;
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
  const [activeSceneId, setActiveSceneId] = useState<string>(readSceneIdFromHash);
  const [valuesByScene, setValuesByScene] = useState<
    Record<string, SceneControlValues>
  >(buildInitialValuesMap);
  const [muted, setMuted] = useState<boolean>(true);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(getInitialSidebarOpen);
  const [overviewOpen, setOverviewOpen] = useState<boolean>(false);
  const [canvasTheme, setCanvasTheme] = useState<CanvasTheme>('dark');

  const sceneRef = useRef<SceneHandle | null>(null);
  const isPageVisible = usePageVisibility();

  const activeScene = useMemo<SceneEntry>(() => {
    return getSceneById(activeSceneId) ?? getSceneById(DEFAULT_SCENE_ID)!;
  }, [activeSceneId]);

  const activeValues = valuesByScene[activeScene.id] ?? activeScene.defaultValues;

  const ActiveLazyComponent = useMemo(() => {
    if (activeScene.status !== 'ready') return null;
    return getLazyScene(activeScene);
  }, [activeScene]);

  // Reset UI chrome theme to dark whenever leaving a ready scene
  useEffect(() => {
    if (activeScene.status !== 'ready') {
      setCanvasTheme('dark');
    }
  }, [activeScene.id, activeScene.status]);

  // Sync URL hash with current scene
  useEffect(() => {
    const expectedHash = `#${activeScene.id}`;
    if (window.location.hash !== expectedHash) {
      window.history.replaceState(null, '', expectedHash);
    }
  }, [activeScene.id]);

  // Listen for manual hash navigation
  useEffect(() => {
    const handleHashChange = () => {
      const nextId = readSceneIdFromHash();
      setActiveSceneId(nextId);
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => {
      window.removeEventListener('hashchange', handleHashChange);
    };
  }, []);

  // Auto-collapse drawer when resizing down to mobile viewport
  useEffect(() => {
    let wasDesktop = window.innerWidth >= 768;
    const handleResize = () => {
      const isDesktop = window.innerWidth >= 768;
      if (wasDesktop && !isDesktop) {
        setSidebarOpen(false);
      }
      wasDesktop = isDesktop;
    };
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  // Keyboard shortcuts: B toggles sidebar, Esc closes overview
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;

      if (e.key === 'Escape' && overviewOpen) {
        setOverviewOpen(false);
        return;
      }

      if (
        !isTyping &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (e.key === 'b' || e.key === 'B')
      ) {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [overviewOpen]);

  // Propagate mute changes to active scene handle
  useEffect(() => {
    sceneRef.current?.setMuted(muted);
  }, [muted, activeScene.id]);

  const handleSelectScene = useCallback((id: string) => {
    if (!getSceneById(id)) return;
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

  const handleCapture = useCallback((): boolean => {
    const dataUrl = sceneRef.current?.captureFrame();
    if (!dataUrl) return false;
    const timestamp = new Date()
      .toISOString()
      .replace(/[:.]/g, '-')
      .slice(0, 19);
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `desk-diorama-${activeScene.id}-${timestamp}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    return true;
  }, [activeScene.id]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#0e0e10]">
      {/* Active scene fills 100% viewport — strictly 1 scene mounted at a time */}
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

      {/* Left floating collapsible sidebar */}
      <Sidebar
        open={sidebarOpen}
        activeSceneId={activeScene.id}
        canvasTheme={canvasTheme}
        onToggleOpen={() => setSidebarOpen((v) => !v)}
        onCloseMobile={() => setSidebarOpen(false)}
        onSelectScene={handleSelectScene}
        onOpenOverview={() => setOverviewOpen(true)}
      />

      {/* Bottom-right minimal floating control bar */}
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
      />

      {/* Full overview grid modal */}
      <OverviewModal
        open={overviewOpen}
        activeSceneId={activeScene.id}
        canvasTheme={canvasTheme}
        onClose={() => setOverviewOpen(false)}
        onSelectScene={handleSelectScene}
      />
    </div>
  );
}
