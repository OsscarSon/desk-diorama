import { ArrowLeft, Compass, Layers, Wrench } from 'lucide-react';
import { DEFAULT_SCENE_ID, SCENE_CATEGORIES } from '../scenes/registry';
import type { SceneEntry } from '../types/scene';

interface PlaceholderSceneProps {
  scene: SceneEntry;
  sidebarOpen: boolean;
  onSelectScene: (id: string) => void;
}

export function PlaceholderScene({
  scene,
  sidebarOpen,
  onSelectScene,
}: PlaceholderSceneProps) {
  const category = SCENE_CATEGORIES.find((c) => c.id === scene.category);

  return (
    <div
      className={`relative flex h-full w-full items-center justify-center overflow-hidden bg-[#101012] px-6 py-12 text-zinc-100 transition-[padding] duration-200 ${
        sidebarOpen ? 'md:pl-[268px]' : ''
      }`}
    >
      {/* Subtle tabletop grid background */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.16]"
        style={{
          backgroundImage:
            'radial-gradient(circle at 50% 42%, rgba(148,163,184,0.22) 0%, transparent 55%), linear-gradient(to right, rgba(255,255,255,0.06) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.06) 1px, transparent 1px)',
          backgroundSize: '100% 100%, 40px 40px, 40px 40px',
        }}
      />

      <div className="relative z-10 w-full max-w-lg rounded-3xl border border-white/10 bg-[#171618]/80 p-7 shadow-2xl backdrop-blur-xl sm:p-8">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full border border-white/12 bg-white/6 px-2.5 py-0.5 text-[11px] font-medium text-zinc-300">
            {category?.label ?? scene.category}
          </span>
          <span className="rounded-full bg-amber-400/12 px-2.5 py-0.5 text-[11px] font-medium text-amber-300/90 ring-1 ring-amber-400/20">
            待制作
          </span>
        </div>

        <h2 className="mt-4 text-2xl font-semibold tracking-tight text-white">
          {scene.name}
        </h2>
        <p className="mt-1 font-mono text-xs text-zinc-500">
          {scene.subtitle} · #{scene.id}
        </p>

        <p className="mt-4 text-sm leading-relaxed text-zinc-300">
          {scene.description}
        </p>

        <div className="mt-5 space-y-3 rounded-2xl border border-white/8 bg-white/[0.03] p-4 text-xs leading-relaxed text-zinc-400">
          <div className="flex items-start gap-2.5">
            <Compass className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400" />
            <div>
              <span className="font-medium text-zinc-200">交互构想：</span>
              {scene.interactionNote}
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <Layers className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400" />
            <div>
              <span className="font-medium text-zinc-200">技术思路：</span>
              {scene.techNote}
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <Wrench className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400" />
            <div>
              <span className="font-medium text-zinc-200">当前状态：</span>
              已按插拔式规范在 <code className="font-mono text-zinc-300">registry.ts</code> 注册占位，将在后续阶段独立挂载实现。
            </div>
          </div>
        </div>

        <div className="mt-6 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => onSelectScene(DEFAULT_SCENE_ID)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-100 px-4 py-2 text-xs font-medium text-zinc-900 transition hover:bg-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回实时流体画布
          </button>
        </div>
      </div>
    </div>
  );
}
