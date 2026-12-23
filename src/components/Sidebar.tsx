import { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Compass,
  EyeOff,
  Gamepad2,
  LayoutGrid,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
  SunMoon,
} from 'lucide-react';
import { SCENE_CATEGORIES, SCENES } from '../scenes/registry';
import type { CanvasTheme, SceneEntry } from '../types/scene';

interface SidebarProps {
  open: boolean;
  activeSceneId: string;
  canvasTheme: CanvasTheme;
  globalRealTime: boolean;
  autoTour: boolean;
  onToggleOpen: () => void;
  onCloseMobile: () => void;
  onSelectScene: (id: string) => void;
  onOpenOverview: () => void;
  onToggleRealTime: () => void;
  onToggleAutoTour: () => void;
  onEnterWallpaper: () => void;
}

interface BranchGroup {
  groupId: string;
  groupLabel: string;
  items: SceneEntry[];
}

export function Sidebar({
  open,
  activeSceneId,
  canvasTheme,
  globalRealTime,
  autoTour,
  onToggleOpen,
  onCloseMobile,
  onSelectScene,
  onOpenOverview,
  onToggleRealTime,
  onToggleAutoTour,
  onEnterWallpaper,
}: SidebarProps) {
  const isLight = canvasTheme === 'light';

  const activeGroupId = useMemo(
    () => SCENES.find((s) => s.id === activeSceneId)?.groupId ?? '',
    [activeSceneId]
  );

  const featuredScenes = useMemo(() => SCENES.filter((s) => s.featured), []);
  const archiveScenes = useMemo(() => SCENES.filter((s) => !s.featured), []);
  const isActiveArchive = useMemo(
    () => archiveScenes.some((s) => s.id === activeSceneId),
    [archiveScenes, activeSceneId]
  );

  // Archive drawer defaults collapsed when an arcade scene is active so nav stays super clean!
  const [archiveOpen, setArchiveOpen] = useState<boolean>(isActiveArchive);
  // Track collapsed branch groups inside the archive drawer
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  // Auto-expand the archive & branch containing the newly selected archive scene
  useEffect(() => {
    if (isActiveArchive) {
      setArchiveOpen(true);
    }
    if (!activeGroupId) return;
    setCollapsedGroups((prev) => {
      if (!prev[activeGroupId]) return prev;
      return { ...prev, [activeGroupId]: false };
    });
  }, [activeGroupId, isActiveArchive]);

  const toggleGroup = (groupId: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const surfaceClass = isLight
    ? 'bg-[#f7f3ea]/88 border-stone-900/15 text-stone-900 shadow-[0_12px_36px_rgba(28,25,23,0.14)]'
    : 'bg-[#141312]/78 border-white/10 text-zinc-100 shadow-[0_12px_36px_rgba(0,0,0,0.44)]';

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

      {open && (
        <div
          onClick={onCloseMobile}
          aria-hidden="true"
          className={`fixed inset-0 z-30 backdrop-blur-[2px] md:hidden ${
            isLight ? 'bg-stone-900/20' : 'bg-black/50'
          }`}
        />
      )}

      <aside
        aria-label="场景导航"
        className={`fixed top-3 bottom-3 left-3 z-40 flex w-[238px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-2xl border backdrop-blur-xl transition-all duration-200 ease-out ${surfaceClass} ${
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

        {/* Two-tier playable-first navigation */}
        <nav
          className={`flex-1 overflow-y-auto px-2.5 py-2.5 ${
            isLight ? 'diorama-scroll-light' : 'diorama-scroll'
          }`}
        >
          <div className="space-y-3.5">
            {/* Tier 1: Core Replayable Arcade */}
            <section>
              <div
                className={`mb-1.5 flex items-center gap-1.5 px-2 text-[10.5px] font-semibold tracking-wider ${
                  isLight ? 'text-amber-700' : 'text-amber-300/90'
                }`}
              >
                <Gamepad2 className="h-3 w-3 shrink-0" />
                <span>核心游乐场 · 可反复玩</span>
              </div>

              <ul className="space-y-1">
                {featuredScenes.map((scene) => {
                  const isActive = scene.id === activeSceneId;
                  const itemClass = isActive
                    ? isLight
                      ? 'bg-stone-900 text-stone-50 shadow-sm'
                      : 'bg-gradient-to-r from-amber-400/22 to-white/10 text-white shadow-sm ring-1 ring-amber-300/35'
                    : isLight
                      ? 'bg-stone-900/4 text-stone-800 hover:bg-stone-900/9'
                      : 'bg-white/4 text-zinc-100 hover:bg-white/10';

                  const badgeClass = isActive
                    ? isLight
                      ? 'bg-amber-300/25 text-amber-100'
                      : 'bg-amber-300/20 text-amber-200 ring-1 ring-amber-300/30'
                    : isLight
                      ? 'bg-stone-900/10 text-stone-600'
                      : 'bg-white/10 text-zinc-300';

                  return (
                    <li key={scene.id}>
                      <button
                        type="button"
                        onClick={() => handleSceneClick(scene)}
                        className={`group flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[12px] transition ${itemClass}`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <Sparkles
                            className={`h-3.5 w-3.5 shrink-0 ${
                              isActive
                                ? isLight
                                  ? 'text-amber-200'
                                  : 'text-amber-300'
                                : isLight
                                  ? 'text-amber-600/80'
                                  : 'text-amber-300/75'
                            }`}
                          />
                          <span className="truncate font-medium">{scene.name}</span>
                        </span>
                        {scene.badge && (
                          <span
                            className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-medium leading-none ${badgeClass}`}
                          >
                            {scene.badge}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>

            {/* Tier 2: Collapsible Archive Gallery */}
            <section className={`border-t pt-2.5 ${dividerClass}`}>
              <button
                type="button"
                onClick={() => setArchiveOpen((v) => !v)}
                className={`flex w-full items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 text-left text-[11px] font-semibold tracking-wide transition ${
                  isLight
                    ? 'text-stone-600 hover:bg-stone-900/6 hover:text-stone-900'
                    : 'text-zinc-400 hover:bg-white/6 hover:text-zinc-200'
                }`}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {archiveOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-75" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-75" />
                  )}
                  <Archive className="h-3 w-3 shrink-0 opacity-75" />
                  <span className="truncate">微缩展馆收藏 · {archiveScenes.length} 景</span>
                </span>
              </button>

              {archiveOpen && (
                <div className="mt-2 space-y-3">
                  {SCENE_CATEGORIES.map((category) => {
                    const catScenes = archiveScenes.filter((s) => s.category === category.id);
                    if (catScenes.length === 0) return null;
                    const groups: BranchGroup[] = [];
                    const seen = new Map<string, BranchGroup>();
                    for (const s of catScenes) {
                      let g = seen.get(s.groupId);
                      if (!g) {
                        g = { groupId: s.groupId, groupLabel: s.groupLabel, items: [] };
                        seen.set(s.groupId, g);
                        groups.push(g);
                      }
                      g.items.push(s);
                    }

                    return (
                      <div key={category.id}>
                        <div
                          className={`mb-1 px-2 text-[10px] font-semibold tracking-wider ${
                            isLight ? 'text-stone-500' : 'text-zinc-500'
                          }`}
                        >
                          {category.label}
                        </div>

                        <div className="space-y-1">
                          {groups.map((group) => {
                            const isCollapsed = Boolean(collapsedGroups[group.groupId]);
                            const hasActive = group.items.some((s) => s.id === activeSceneId);

                            return (
                              <div key={group.groupId}>
                                <button
                                  type="button"
                                  onClick={() => toggleGroup(group.groupId)}
                                  className={`flex w-full items-center justify-between gap-1.5 rounded-lg px-2 py-1 text-left text-[11px] font-medium transition ${
                                    hasActive
                                      ? isLight
                                        ? 'text-stone-900'
                                        : 'text-zinc-100'
                                      : isLight
                                        ? 'text-stone-600 hover:bg-stone-900/6 hover:text-stone-900'
                                        : 'text-zinc-400 hover:bg-white/6 hover:text-zinc-200'
                                  }`}
                                >
                                  <span className="flex min-w-0 items-center gap-1">
                                    {isCollapsed ? (
                                      <ChevronRight className="h-3 w-3 shrink-0 opacity-70" />
                                    ) : (
                                      <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
                                    )}
                                    <span className="truncate">{group.groupLabel}</span>
                                  </span>
                                  <span className="font-mono text-[10px] opacity-50">
                                    {group.items.length}
                                  </span>
                                </button>

                                {!isCollapsed && (
                                  <ul
                                    className={`mt-0.5 ml-3 space-y-0.5 border-l pl-2 ${
                                      isLight ? 'border-stone-900/12' : 'border-white/10'
                                    }`}
                                  >
                                    {group.items.map((scene) => {
                                      const isActive = scene.id === activeSceneId;
                                      const isReady = scene.status === 'ready';

                                      const itemClass = isActive
                                        ? isLight
                                          ? 'bg-stone-900 text-stone-50 shadow-sm'
                                          : 'bg-white/14 text-white shadow-sm ring-1 ring-white/15'
                                        : isReady
                                          ? isLight
                                            ? 'text-stone-800 hover:bg-stone-900/8'
                                            : 'text-zinc-200 hover:bg-white/8'
                                          : isLight
                                            ? 'text-stone-400 hover:bg-stone-900/5'
                                            : 'text-zinc-500 hover:bg-white/5';

                                      return (
                                        <li key={scene.id}>
                                          <button
                                            type="button"
                                            onClick={() => handleSceneClick(scene)}
                                            className={`group flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] transition ${itemClass}`}
                                          >
                                            <Sparkles
                                              className={`h-3 w-3 shrink-0 ${
                                                isActive
                                                  ? isLight
                                                    ? 'text-amber-200'
                                                    : 'text-sky-300'
                                                  : isLight
                                                    ? 'text-stone-500'
                                                    : 'text-sky-400/75'
                                              }`}
                                            />
                                            <span className="truncate font-medium">
                                              {scene.name}
                                            </span>
                                          </button>
                                        </li>
                                      );
                                    })}
                                  </ul>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </nav>

        {/* Global mode footer: real-time sky, auto-tour, wallpaper hide */}
        <div className={`border-t px-2.5 py-2 ${dividerClass}`}>
          <div className="grid grid-cols-3 gap-1">
            <button
              type="button"
              onClick={onToggleRealTime}
              title="跟随真实时间变天"
              className={`flex flex-col items-center justify-center gap-0.5 rounded-lg py-1.5 text-[10px] transition ${
                globalRealTime
                  ? isLight
                    ? 'bg-stone-900 text-amber-200'
                    : 'bg-amber-400/20 text-amber-200 ring-1 ring-amber-400/30'
                  : isLight
                    ? 'text-stone-600 hover:bg-stone-900/8'
                    : 'text-zinc-400 hover:bg-white/8 hover:text-zinc-100'
              }`}
            >
              <SunMoon className="h-3.5 w-3.5" />
              <span>实时天色</span>
            </button>

            <button
              type="button"
              onClick={onToggleAutoTour}
              title="夜间巡游（自动轮换场景）"
              className={`flex flex-col items-center justify-center gap-0.5 rounded-lg py-1.5 text-[10px] transition ${
                autoTour
                  ? isLight
                    ? 'bg-stone-900 text-sky-200'
                    : 'bg-sky-400/20 text-sky-200 ring-1 ring-sky-400/30'
                  : isLight
                    ? 'text-stone-600 hover:bg-stone-900/8'
                    : 'text-zinc-400 hover:bg-white/8 hover:text-zinc-100'
              }`}
            >
              <Compass className="h-3.5 w-3.5" />
              <span>夜间巡游</span>
            </button>

            <button
              type="button"
              onClick={onEnterWallpaper}
              title="隐身壁纸模式 (快捷键 H)"
              className={`flex flex-col items-center justify-center gap-0.5 rounded-lg py-1.5 text-[10px] transition ${
                isLight
                  ? 'text-stone-600 hover:bg-stone-900/8'
                  : 'text-zinc-400 hover:bg-white/8 hover:text-zinc-100'
              }`}
            >
              <EyeOff className="h-3.5 w-3.5" />
              <span>壁纸 H</span>
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
