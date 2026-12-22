import { LayoutGrid, PanelLeftClose, PanelLeftOpen, Sparkles } from 'lucide-react';
import { SCENE_CATEGORIES, SCENES } from '../scenes/registry';
import type { CanvasTheme, SceneEntry } from '../types/scene';

interface SidebarProps {
  open: boolean;
  activeSceneId: string;
  canvasTheme: CanvasTheme;
  onToggleOpen: () => void;
  onCloseMobile: () => void;
  onSelectScene: (id: string) => void;
  onOpenOverview: () => void;
}

export function Sidebar({
  open,
  activeSceneId,
  canvasTheme,
  onToggleOpen,
  onCloseMobile,
  onSelectScene,
  onOpenOverview,
}: SidebarProps) {
  const isLight = canvasTheme === 'light';

  const surfaceClass = isLight
    ? 'bg-[#f7f3ea]/88 border-stone-900/15 text-stone-900 shadow-[0_12px_36px_rgba(28,25,23,0.14)]'
    : 'bg-[#141312]/76 border-white/10 text-zinc-100 shadow-[0_12px_36px_rgba(0,0,0,0.42)]';

  const mutedTextClass = isLight ? 'text-stone-600' : 'text-zinc-400';
  const dividerClass = isLight ? 'border-stone-900/10' : 'border-white/10';
  const iconButtonClass = isLight
    ? 'text-stone-700 hover:bg-stone-900/10 hover:text-stone-950'
    : 'text-zinc-300 hover:bg-white/10 hover:text-white';

  const handleSceneClick = (scene: SceneEntry) => {
    onSelectScene(scene.id);
    if (window.innerWidth < 768) {
      onCloseMobile();
    }
  };

  const readyCount = SCENES.filter((s) => s.status === 'ready').length;

  return (
    <>
      {/* Collapsed floating toggle button (top-left) */}
      {!open && (
        <button
          type="button"
          onClick={onToggleOpen}
          title="展开侧边栏 (B)"
          aria-label="展开侧边栏"
          className={`fixed top-3.5 left-3.5 z-30 flex h-10 w-10 items-center justify-center rounded-xl border backdrop-blur-xl transition duration-200 ${surfaceClass} ${iconButtonClass}`}
        >
          <PanelLeftOpen className="h-[18px] w-[18px]" />
        </button>
      )}

      {/* Mobile backdrop when drawer is open */}
      {open && (
        <div
          onClick={onCloseMobile}
          aria-hidden="true"
          className={`fixed inset-0 z-30 backdrop-blur-[2px] md:hidden ${
            isLight ? 'bg-stone-900/20' : 'bg-black/50'
          }`}
        />
      )}

      {/* Floating sidebar panel */}
      <aside
        aria-label="场景导航"
        className={`fixed top-3 bottom-3 left-3 z-40 flex w-[232px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-2xl border backdrop-blur-xl transition-all duration-200 ease-out ${surfaceClass} ${
          open
            ? 'translate-x-0 opacity-100 pointer-events-auto'
            : '-translate-x-[calc(100%+20px)] opacity-0 pointer-events-none'
        }`}
      >
        {/* Header */}
        <div className={`flex items-start justify-between gap-2 border-b px-3.5 pt-3.5 pb-3 ${dividerClass}`}>
          <div className="min-w-0">
            <h1 className="truncate text-[13.5px] font-semibold tracking-tight">
              桌面微景观与视觉展馆
            </h1>
            <div className={`mt-0.5 flex items-center gap-1.5 text-[11px] ${mutedTextClass}`}>
              <span className="font-mono tracking-wide opacity-90">desk-diorama</span>
              <span className="opacity-45">·</span>
              <span>
                {readyCount}/{SCENES.length}
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={onOpenOverview}
              title="全部场景总览"
              aria-label="全部场景总览"
              className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${iconButtonClass}`}
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onToggleOpen}
              title="收起侧边栏 (B)"
              aria-label="收起侧边栏"
              className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${iconButtonClass}`}
            >
              <PanelLeftClose className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Category list */}
        <nav
          className={`flex-1 overflow-y-auto px-2.5 py-3 ${
            isLight ? 'diorama-scroll-light' : 'diorama-scroll'
          }`}
        >
          <div className="space-y-4">
            {SCENE_CATEGORIES.map((category) => {
              const items = SCENES.filter((s) => s.category === category.id);
              return (
                <section key={category.id}>
                  <div
                    className={`mb-1.5 px-2 text-[11px] font-medium tracking-wider ${
                      isLight ? 'text-stone-500' : 'text-zinc-400/90'
                    }`}
                  >
                    {category.label}
                  </div>
                  <ul className="space-y-0.5">
                    {items.map((scene) => {
                      const isActive = scene.id === activeSceneId;
                      const isReady = scene.status === 'ready';

                      let itemClass = '';
                      if (isActive) {
                        itemClass = isLight
                          ? 'bg-stone-900 text-stone-50 shadow-sm'
                          : 'bg-white/14 text-white shadow-sm ring-1 ring-white/15';
                      } else if (isReady) {
                        itemClass = isLight
                          ? 'text-stone-900 hover:bg-stone-900/8'
                          : 'text-zinc-100 hover:bg-white/8';
                      } else {
                        itemClass = isLight
                          ? 'text-stone-500 hover:bg-stone-900/6 hover:text-stone-700'
                          : 'text-zinc-500 hover:bg-white/6 hover:text-zinc-300';
                      }

                      return (
                        <li key={scene.id}>
                          <button
                            type="button"
                            onClick={() => handleSceneClick(scene)}
                            className={`group flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] transition ${itemClass}`}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              {isReady ? (
                                <Sparkles
                                  className={`h-3.5 w-3.5 shrink-0 ${
                                    isActive
                                      ? isLight
                                        ? 'text-amber-200'
                                        : 'text-sky-300'
                                      : isLight
                                        ? 'text-stone-700'
                                        : 'text-sky-400/90'
                                  }`}
                                />
                              ) : (
                                <span
                                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                    isActive
                                      ? isLight
                                        ? 'bg-stone-300'
                                        : 'bg-zinc-300'
                                      : isLight
                                        ? 'bg-stone-400/70'
                                        : 'bg-zinc-600'
                                  }`}
                                />
                              )}
                              <span
                                className={`truncate ${
                                  isReady ? 'font-medium' : 'font-normal'
                                }`}
                              >
                                {scene.name}
                              </span>
                            </span>

                            {!isReady && (
                              <span
                                className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] leading-none ${
                                  isActive
                                    ? isLight
                                      ? 'bg-white/18 text-stone-200'
                                      : 'bg-white/12 text-zinc-200'
                                    : isLight
                                      ? 'bg-stone-900/6 text-stone-500'
                                      : 'bg-white/5 text-zinc-500'
                                }`}
                              >
                                待制作
                              </span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>
        </nav>

        {/* Subtle footer hint */}
        <div
          className={`flex items-center justify-between border-t px-3.5 py-2.5 text-[11px] ${dividerClass} ${mutedTextClass}`}
        >
          <span>快捷键</span>
          <span className="flex items-center gap-1.5">
            <kbd
              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] leading-none ${
                isLight
                  ? 'border-stone-900/15 bg-stone-900/5 text-stone-700'
                  : 'border-white/12 bg-white/8 text-zinc-300'
              }`}
            >
              B
            </kbd>
            <span>收起侧栏</span>
          </span>
        </div>
      </aside>
    </>
  );
}
