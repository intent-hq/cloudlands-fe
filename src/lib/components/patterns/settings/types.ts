import type { ComponentProps, Snippet } from 'svelte';
import type { Switch } from '$lib/components/ui/switch';

export type SettingsTab =
  | 'display'
  | 'app-behavior'
  | 'agent-behavior'
  | 'providers'
  | 'connections'
  | 'devices'
  | 'mobile'
  | 'collaboration'
  | 'setup'
  | 'storage'
  | 'advanced'
  | 'input'
  | 'passkeys'
  | 'token-savings'
  | 'performance'
  | 'specialists';

export type SettingKind =
  'switch' | 'select' | 'input' | 'number' | 'path' | 'keybinding' | 'action' | 'custom';

export type Resolvable<T> = T | (() => T);

export interface SettingStore<T> {
  subscribe(run: (value: T) => void): () => void;
  set(value: T): void;
}

interface BaseSetting<K extends SettingKind> {
  kind: K;
  id: string;
  label: string;
  class?: string;
  description?: string;
  /** Extra detail shown behind an info tooltip next to the description. */
  info?: string;
  when?: () => boolean;
  disabled?: Resolvable<boolean>;
  busy?: Resolvable<boolean>;
  error?: Resolvable<string | undefined>;
  status?: Resolvable<string | undefined>;
  statusTone?: 'info' | 'subtle';
  danger?: boolean;
  experimental?: boolean;
  /** Regular-weight label, for a lone row whose section title already names it. */
  plainLabel?: boolean;
  featureCode?: string;
}

interface ValueSetting<T> {
  get?: () => T;
  set?: (value: T) => void | Promise<void>;
  store?: SettingStore<T>;
}

export interface SwitchSetting extends BaseSetting<'switch'>, ValueSetting<boolean> {
  size?: ComponentProps<typeof Switch>['size'];
}

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectSetting extends BaseSetting<'select'>, ValueSetting<string> {
  options: SelectOption[];
  placeholder?: string;
}

export interface InputSetting extends BaseSetting<'input'>, ValueSetting<string> {
  placeholder?: string;
  inputType?: 'text' | 'email' | 'password' | 'url';
  onBlur?: () => void;
}

export interface NumberSetting extends BaseSetting<'number'>, ValueSetting<number> {
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  onBlur?: () => void;
}

export interface PathSetting extends BaseSetting<'path'>, ValueSetting<string> {
  placeholder?: string;
  readonly?: boolean;
  onBlur?: () => void;
}

export interface KeybindingSetting extends BaseSetting<'keybinding'>, ValueSetting<string> {
  placeholder?: string;
  readonly?: boolean;
  onKeydown?: (event: KeyboardEvent) => void;
}

export interface ActionSetting extends BaseSetting<'action'> {
  get?: never;
  set?: never;
  store?: never;
  actionLabel: string;
  action: () => void | Promise<void>;
  variant?: 'default' | 'primary' | 'secondary' | 'outline' | 'ghost' | 'destructive';
}

export interface CustomSetting extends BaseSetting<'custom'> {
  layout?: 'default' | 'full-width';
}

export type SettingEntry =
  | SwitchSetting
  | SelectSetting
  | InputSetting
  | NumberSetting
  | PathSetting
  | KeybindingSetting
  | ActionSetting
  | CustomSetting;

export interface SettingsSectionSchema {
  id: string;
  title: string;
  description?: string;
  /** Show the rows in a bordered well, as the Remote settings pages do. */
  well?: boolean;
  when?: () => boolean;
  entries: SettingEntry[];
}

export interface SettingsSchema {
  sections: SettingsSectionSchema[];
}

export interface SettingsControlContext {
  entry: SettingEntry;
  controlId: string;
  labelId: string;
  descriptionId?: string;
  errorId?: string;
  disabled: boolean;
  busy: boolean;
}

export type SettingsCustomControls = Record<string, Snippet<[SettingsControlContext]>>;
export type SettingsDescriptionSnippets = Record<string, Snippet>;
