import type { ForwardRefExoticComponent, RefAttributes } from 'react';

export type SceneCategoryId = 'micro-world' | 'relax' | 'visual-art';

export type CanvasTheme = 'dark' | 'light';

export interface SceneCategory {
  id: SceneCategoryId;
  label: string;
  description: string;
}

export interface SliderControlSchema {
  type: 'slider';
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
  precision?: number;
}

export interface SelectOption {
  value: string;
  label: string;
  swatches?: string[];
}

export interface SelectControlSchema {
  type: 'select';
  key: string;
  label: string;
  options: SelectOption[];
}

export interface ToggleControlSchema {
  type: 'toggle';
  key: string;
  label: string;
}

export interface ActionControlSchema {
  type: 'action';
  key: string;
  label: string;
}

export type ControlSchema =
  | SliderControlSchema
  | SelectControlSchema
  | ToggleControlSchema
  | ActionControlSchema;

export type SceneControlValues = Record<string, number | string | boolean>;

export interface SceneHandle {
  reset: () => void;
  setPaused: (paused: boolean) => void;
  setMuted: (muted: boolean) => void;
  captureFrame: () => string | null;
  triggerAction?: (key: string) => void;
  exportState?: () => string | null;
  importState?: (encoded: string) => void;
}

export interface SceneProps {
  values: SceneControlValues;
  paused: boolean;
  muted: boolean;
  globalRealTime?: boolean;
  onCanvasThemeChange?: (theme: CanvasTheme) => void;
}

export type SceneComponent = ForwardRefExoticComponent<
  SceneProps & RefAttributes<SceneHandle>
>;

export interface SceneEntry {
  id: string;
  name: string;
  subtitle: string;
  category: SceneCategoryId;
  groupId: string;
  groupLabel: string;
  status: 'ready' | 'planned';
  hasAudio: boolean;
  featured?: boolean;
  badge?: string;
  description: string;
  interactionNote: string;
  techNote: string;
  controls: ControlSchema[];
  defaultValues: SceneControlValues;
  loader?: () => Promise<{ default: SceneComponent }>;
}
