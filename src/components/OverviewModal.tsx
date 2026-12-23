import { ArrowUpRight, Sparkles, X } from 'lucide-react';
import { SCENE_CATEGORIES, SCENES } from '../scenes/registry';
import type { CanvasTheme } from '../types/scene';

interface OverviewModalProps {
  open: boolean;
  activeSceneId: string;
  canvasTheme: CanvasTheme;
  onClose: () => void;
  onSelectScene: (id: string) => void;
}

export function OverviewModal({
  open,
  activeSceneId,
  canvasTheme,
  onClose,
  onSelectScene,
}: OverviewModalProps) {
  if (!open) return null;

  const isLight = canvasTheme === 'light';
  const readyCount = SCENES.filter((s) => s.status === 'ready').length;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="全部场景总览"
      onClick={onClose}
      className={`fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-md sm:p-6 ${
        isLight ? 'bg-stone-900/25' : 'bg-black/65'
      }`}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`flex max-h-[86vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border shadow-2xl ${
          isLight
            ? 'border-stone-900/15 bg-[#f7f3ea]/96 text-stone-900'
            : 'border-white/12 bg-[#161514]/94 text-zinc-100'
        }`}
      >
        {/* Header */}
        <div
          className={`flex items-center justify-between gap-4 border-b px-5 py-4 ${
            isLight ? 'border-stone-900/10' : 'border-white/10'
          }`}
        >
          <div>
            <h2 className="text-base font-semibold tracking-tight">
              全部场景总览
            </h2>
            <p
              className={`mt-0.5 text-xs ${
                isLight ? 'text-stone-600' : 'text-zinc-400'
              }`}
            >
              {readyCount === SCENES.length
                ? `共 ${SCENES.length} 个桌面微景观与视觉玩具，已全部上线，点击卡片即可切换体验。`
                : `共 ${SCENES.length} 个桌面微景观与视觉玩具，当前已上线 ${readyCount} 个，其余将在后续阶段逐个补齐。`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭总览"
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition ${
              isLight
                ? 'text-stone-600 hover:bg-stone-900/10 hover:text-stone-950'
                : 'text-zinc-400 hover:bg-white/10 hover:text-white'
            }`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Grouped cards */}
        <div
          className={`flex-1 space-y-6 overflow-y-auto px-5 py-5 ${
            isLight ? 'diorama-scroll-light' : 'diorama-scroll'
          }`}
        >
          {SCENE_CATEGORIES.map((category) => {
            const items = SCENES.filter((s) => s.category === category.id);
            return (
              <section key={category.id}>
                <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="text-xs font-semibold tracking-wider uppercase opacity-90">
                    {category.label}
                  </h3>
                  <span
                    className={`text-[11px] ${
                      isLight ? 'text-stone-500' : 'text-zinc-500'
                    }`}
                  >
                    {category.description}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {items.map((scene) => {
                    const isActive = scene.id === activeSceneId;
                    const isReady = scene.status === 'ready';

                    return (
                      <button
                        key={scene.id}
                        type="button"
                        onClick={() => {
                          onSelectScene(scene.id);
                          onClose();
                        }}
                        className={`group flex flex-col rounded-xl border p-3.5 text-left transition ${
                          isActive
                            ? isLight
                              ? 'border-stone-900 bg-stone-900 text-stone-50 shadow-md'
                              : 'border-sky-400/50 bg-sky-400/10 text-white shadow-md'
                            : isReady
                              ? isLight
                                ? 'border-stone-900/18 bg-white/80 text-stone-900 hover:border-stone-900/35 hover:bg-white'
                                : 'border-white/14 bg-white/6 text-zinc-100 hover:border-white/25 hover:bg-white/10'
                              : isLight
                                ? 'border-stone-900/10 bg-stone-900/[0.03] text-stone-700 hover:border-stone-900/20 hover:bg-stone-900/[0.06]'
                                : 'border-white/8 bg-white/[0.025] text-zinc-400 hover:border-white/15 hover:bg-white/[0.05]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              {isReady && (
                                <Sparkles
                                  className={`h-3.5 w-3.5 shrink-0 ${
                                    isActive
                                      ? isLight
                                        ? 'text-amber-200'
                                        : 'text-sky-300'
                                      : isLight
                                        ? 'text-stone-700'
                                        : 'text-sky-400'
                                  }`}
                                />
                              )}
                              <span className="truncate text-[13px] font-medium">
                                {scene.name}
                              </span>
                              {scene.badge && (
                                <span
                                  className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-medium leading-none ${
                                    isActive
                                      ? isLight
                                        ? 'bg-amber-300/25 text-amber-100'
                                        : 'bg-amber-300/20 text-amber-200'
                                      : isLight
                                        ? 'bg-amber-500/15 text-amber-800'
                                        : 'bg-amber-400/15 text-amber-200'
                                  }`}
                                >
                                  {scene.badge}
                                </span>
                              )}
                            </div>
                            <span
                              className={`mt-0.5 block font-mono text-[10px] ${
                                isActive
                                  ? isLight
                                    ? 'text-stone-300'
                                    : 'text-sky-200/80'
                                  : isLight
                                    ? 'text-stone-500'
                                    : 'text-zinc-500'
                              }`}
                            >
                              {scene.groupLabel} · {scene.id}
                            </span>
                          </div>

                          <span
                            className={`inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                              isReady
                                ? isActive
                                  ? isLight
                                    ? 'bg-white/16 text-stone-100'
                                    : 'bg-sky-400/20 text-sky-200'
                                  : isLight
                                    ? 'bg-stone-900/10 text-stone-800'
                                    : 'bg-sky-400/15 text-sky-300'
                                : isActive
                                  ? isLight
                                    ? 'bg-white/16 text-stone-200'
                                    : 'bg-white/12 text-zinc-200'
                                  : isLight
                                    ? 'bg-stone-900/6 text-stone-500'
                                    : 'bg-white/6 text-zinc-500'
                            }`}
                          >
                            {isReady ? '已上线' : '待制作'}
                            {isReady && (
                              <ArrowUpRight className="h-2.5 w-2.5" />
                            )}
                          </span>
                        </div>

                        <p
                          className={`mt-2 line-clamp-2 text-[11.5px] leading-relaxed ${
                            isActive
                              ? isLight
                                ? 'text-stone-200'
                                : 'text-zinc-200'
                              : isLight
                                ? 'text-stone-600'
                                : 'text-zinc-400'
                          }`}
                        >
                          {scene.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
