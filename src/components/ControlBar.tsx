import { useEffect, useState } from 'react';
import {
  Camera,
  Check,
  Mail,
  Maximize2,
  Minimize2,
  RotateCcw,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  CanvasTheme,
  ControlSchema,
  SceneControlValues,
  SceneEntry,
} from '../types/scene';

interface ControlBarProps {
  scene: SceneEntry;
  values: SceneControlValues;
  muted: boolean;
  canvasTheme: CanvasTheme;
  onChangeValue: (key: string, value: number | string | boolean) => void;
  onTriggerAction: (key: string) => void;
  onToggleMute: () => void;
  onReset: () => void;
  onCapture: () => boolean;
  onCapturePostcard: () => void;
  onShareLink: () => void;
}

export function ControlBar({
  scene,
  values,
  muted,
  canvasTheme,
  onChangeValue,
  onTriggerAction,
  onToggleMute,
  onReset,
  onCapture,
  onCapturePostcard,
  onShareLink,
}: ControlBarProps) {
  const [panelOpen, setPanelOpen] = useState(false);
  const [justCaptured, setJustCaptured] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const isLight = canvasTheme === 'light';
  const isReady = scene.status === 'ready';
  const hasControls = scene.controls.length > 0;

  useEffect(() => {
    setPanelOpen(false);
  }, [scene.id]);

  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFsChange);
    };
  }, []);

  const handleToggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // ignore if fullscreen API is blocked
    }
  };

  const handleCaptureClick = () => {
    if (!isReady) return;
    const ok = onCapture();
    if (ok) {
      setJustCaptured(true);
      window.setTimeout(() => setJustCaptured(false), 1400);
    }
  };

  const surfaceClass = isLight
    ? 'bg-[#f7f3ea]/88 border-stone-900/15 text-stone-900 shadow-[0_10px_32px_rgba(28,25,23,0.14)]'
    : 'bg-[#141312]/78 border-white/10 text-zinc-100 shadow-[0_10px_32px_rgba(0,0,0,0.45)]';

  const dividerClass = isLight ? 'border-stone-900/10' : 'border-white/10';
  const mutedTextClass = isLight ? 'text-stone-600' : 'text-zinc-400';

  const getBtnClass = (active: boolean, disabled = false) => {
    if (disabled) {
      return isLight
        ? 'text-stone-400 cursor-not-allowed opacity-60'
        : 'text-zinc-600 cursor-not-allowed opacity-60';
    }
    if (active) {
      return isLight
        ? 'bg-stone-900 text-stone-50 shadow-sm'
        : 'bg-white/16 text-white shadow-sm';
    }
    return isLight
      ? 'text-stone-700 hover:bg-stone-900/10 hover:text-stone-950'
      : 'text-zinc-300 hover:bg-white/10 hover:text-white';
  };

  const renderControl = (ctrl: ControlSchema) => {
    if (ctrl.type === 'select') {
      const currentValue = String(values[ctrl.key] ?? '');
      return (
        <div key={ctrl.key} className="space-y-1.5">
          <div className={`text-[11px] font-medium ${mutedTextClass}`}>
            {ctrl.label}
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {ctrl.options.map((opt) => {
              const selected = currentValue === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onChangeValue(ctrl.key, opt.value)}
                  className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left text-[11.5px] transition ${
                    selected
                      ? isLight
                        ? 'border-stone-900 bg-stone-900 text-stone-50'
                        : 'border-white/25 bg-white/16 text-white'
                      : isLight
                        ? 'border-stone-900/12 bg-stone-900/[0.03] text-stone-800 hover:bg-stone-900/[0.07]'
                        : 'border-white/8 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09]'
                  }`}
                >
                  {opt.swatches && opt.swatches.length > 0 && (
                    <span className="flex shrink-0 -space-x-1">
                      {opt.swatches.slice(0, 3).map((hex) => (
                        <span
                          key={hex}
                          className="h-2.5 w-2.5 rounded-full ring-1 ring-black/20"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </span>
                  )}
                  <span className="truncate font-medium">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      );
    }

    if (ctrl.type === 'slider') {
      const raw = values[ctrl.key];
      const numVal = typeof raw === 'number' ? raw : ctrl.min;
      const pct = Math.max(
        0,
        Math.min(100, ((numVal - ctrl.min) / (ctrl.max - ctrl.min)) * 100)
      );
      const trackBg = isLight
        ? `linear-gradient(to right, #1c1917 0%, #1c1917 ${pct}%, rgba(28,25,23,0.16) ${pct}%, rgba(28,25,23,0.16) 100%)`
        : `linear-gradient(to right, #e4e4e7 0%, #e4e4e7 ${pct}%, rgba(255,255,255,0.16) ${pct}%, rgba(255,255,255,0.16) 100%)`;

      return (
        <div key={ctrl.key} className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <label htmlFor={`ctrl-${ctrl.key}`} className={`font-medium ${mutedTextClass}`}>
              {ctrl.label}
            </label>
            <span className="font-mono text-[11px] tabular-nums opacity-90">
              {numVal.toFixed(ctrl.precision ?? 2)}
              {ctrl.unit ?? ''}
            </span>
          </div>
          <input
            id={`ctrl-${ctrl.key}`}
            type="range"
            min={ctrl.min}
            max={ctrl.max}
            step={ctrl.step}
            value={numVal}
            onChange={(e) => onChangeValue(ctrl.key, Number(e.target.value))}
            className="diorama-range"
            style={
              {
                background: trackBg,
                '--range-thumb': isLight ? '#1c1917' : '#f4f4f5',
                '--range-thumb-border': isLight
                  ? 'rgba(247,243,234,0.9)'
                  : 'rgba(20,19,18,0.65)',
              } as React.CSSProperties
            }
          />
        </div>
      );
    }

    if (ctrl.type === 'toggle') {
      const checked = Boolean(values[ctrl.key]);
      return (
        <div key={ctrl.key} className="flex items-center justify-between">
          <span className={`text-[11.5px] font-medium ${mutedTextClass}`}>
            {ctrl.label}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={checked}
            onClick={() => onChangeValue(ctrl.key, !checked)}
            className={`relative h-5 w-9 rounded-full transition ${
              checked
                ? isLight
                  ? 'bg-stone-900'
                  : 'bg-sky-400'
                : isLight
                  ? 'bg-stone-900/18'
                  : 'bg-white/15'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0 h-4 w-4 rounded-full transition-transform ${
                checked ? 'translate-x-[18px]' : 'translate-x-0.5'
              } ${isLight ? 'bg-[#f7f3ea]' : 'bg-white'}`}
            />
          </button>
        </div>
      );
    }

    return (
      <button
        key={ctrl.key}
        type="button"
        onClick={() => onTriggerAction(ctrl.key)}
        className={`flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11.5px] font-medium transition active:scale-[0.98] ${
          ctrl.key === 'detonate'
            ? isLight
              ? 'border-amber-700/30 bg-amber-700 text-amber-50 hover:bg-amber-800'
              : 'border-amber-400/35 bg-amber-500/22 text-amber-100 hover:bg-amber-500/32'
            : isLight
              ? 'border-stone-900/18 bg-stone-900 text-stone-50 hover:bg-stone-800'
              : 'border-white/14 bg-white/12 text-zinc-100 hover:bg-white/20'
        }`}
      >
        <Sparkles className="h-3.5 w-3.5" />
        {ctrl.label}
      </button>
    );
  };

  return (
    <div className="fixed right-4 bottom-4 z-30 flex flex-col items-end gap-2.5">
      {panelOpen && (
        <div
          role="region"
          aria-label="场景参数设置"
          className={`flex max-h-[calc(100vh-100px)] w-[276px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-2xl border backdrop-blur-xl transition ${surfaceClass}`}
        >
          <div
            className={`flex items-center justify-between gap-2 border-b px-3.5 py-2.5 ${dividerClass}`}
          >
            <div className="min-w-0">
              <div className="truncate text-[12px] font-semibold">
                {scene.name}
              </div>
              <div className={`text-[10px] ${mutedTextClass}`}>
                {scene.groupLabel}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={onShareLink}
                title="复制分享链接"
                aria-label="复制分享链接"
                className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${getBtnClass(false)}`}
              >
                <Share2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={onCapturePostcard}
                disabled={!isReady}
                title="导出复古明信片"
                aria-label="导出复古明信片"
                className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${getBtnClass(false, !isReady)}`}
              >
                <Mail className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={handleToggleFullscreen}
                title={isFullscreen ? '退出全屏' : '进入全屏'}
                aria-label={isFullscreen ? '退出全屏' : '进入全屏'}
                className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${getBtnClass(isFullscreen)}`}
              >
                {isFullscreen ? (
                  <Minimize2 className="h-3.5 w-3.5" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>

          <div
            className={`space-y-3 overflow-y-auto p-3.5 ${
              isLight ? 'diorama-scroll-light' : 'diorama-scroll'
            }`}
          >
            {hasControls ? (
              scene.controls.map(renderControl)
            ) : (
              <p className={`text-[11.5px] leading-relaxed ${mutedTextClass}`}>
                该场景尚在规划中。
              </p>
            )}
          </div>
        </div>
      )}

      {/* Main minimal floating control bar (strictly 4 icon buttons) */}
      <div
        className={`flex items-center gap-1 rounded-2xl border p-1.5 backdrop-blur-xl transition ${surfaceClass}`}
      >
        <button
          type="button"
          onClick={() => setPanelOpen((v) => !v)}
          title="参数设置"
          aria-label="参数设置"
          aria-expanded={panelOpen}
          className={`flex h-9 w-9 items-center justify-center rounded-xl transition ${getBtnClass(panelOpen)}`}
        >
          <SlidersHorizontal className="h-[17px] w-[17px]" />
        </button>

        <button
          type="button"
          onClick={scene.hasAudio ? onToggleMute : undefined}
          disabled={!scene.hasAudio}
          title={!scene.hasAudio ? '当前场景无音效' : muted ? '开启音效' : '静音'}
          aria-label={!scene.hasAudio ? '当前场景无音效' : muted ? '开启音效' : '静音'}
          className={`flex h-9 w-9 items-center justify-center rounded-xl transition ${getBtnClass(
            scene.hasAudio && !muted,
            !scene.hasAudio
          )}`}
        >
          {muted || !scene.hasAudio ? (
            <VolumeX className="h-[17px] w-[17px]" />
          ) : (
            <Volume2 className="h-[17px] w-[17px]" />
          )}
        </button>

        <button
          type="button"
          onClick={isReady ? onReset : undefined}
          disabled={!isReady}
          title={isReady ? '重置画面' : '占位场景无需重置'}
          aria-label="重置画面"
          className={`flex h-9 w-9 items-center justify-center rounded-xl transition ${getBtnClass(false, !isReady)}`}
        >
          <RotateCcw className="h-[17px] w-[17px]" />
        </button>

        <button
          type="button"
          onClick={isReady ? handleCaptureClick : undefined}
          disabled={!isReady}
          title={!isReady ? '占位场景不支持截图' : justCaptured ? '已保存截图' : '截图导出 PNG'}
          aria-label="截图导出"
          className={`flex h-9 w-9 items-center justify-center rounded-xl transition ${getBtnClass(justCaptured, !isReady)}`}
        >
          {justCaptured ? (
            <Check className="h-[17px] w-[17px]" />
          ) : (
            <Camera className="h-[17px] w-[17px]" />
          )}
        </button>
      </div>
    </div>
  );
}
