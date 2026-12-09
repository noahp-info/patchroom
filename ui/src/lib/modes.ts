import type { PermissionMode, PermissionModePrefs, Prefs, StatusChips } from '../ipc';

/**
 * Claude Code permission modes. Shift+Tab cycles them in this order (verified live against
 * Claude Code 2.1.340): default, accept edits, plan, bypass (only when the session was launched
 * with a bypass flag), auto, then default again.
 */
export const MODE_CYCLE: readonly PermissionMode[] = [
  'default',
  'acceptEdits',
  'plan',
  'bypassPermissions',
  'auto',
];

export interface ModeDef {
  id: PermissionMode;
  label: string;
  /** One line under the label in the picker and in Settings. */
  hint: string;
}

/** The picker's order. Bypass shows only where the session allows it. */
export const MODES: readonly ModeDef[] = [
  { id: 'default', label: 'Default', hint: 'Asks before edits and commands' },
  { id: 'acceptEdits', label: 'Accept edits', hint: 'Edits files without asking' },
  { id: 'plan', label: 'Plan', hint: 'Reads and plans. Changes nothing' },
  { id: 'auto', label: 'Auto', hint: 'Claude decides what is safe to run' },
  { id: 'bypassPermissions', label: 'Bypass permissions', hint: 'Skips every permission check' },
];

export const BYPASS: PermissionMode = 'bypassPermissions';

const KNOWN = new Set<string>(MODE_CYCLE);

/** A mode name as Claude reports it, in the ids above. The TUI's "manual" is `default`. */
export function normalizeMode(m: string | null | undefined): PermissionMode | undefined {
  if (!m) return undefined;
  if (m === 'manual') return 'default';
  return KNOWN.has(m) ? (m as PermissionMode) : undefined;
}

/** The mode the chip shows: the reported one, else `default`. */
export function modeOf(chips: StatusChips | null | undefined): string {
  const m = chips?.mode;
  if (!m) return 'default';
  return normalizeMode(m) ?? m;
}

export const modeLabel = (m: string): string => MODES.find((d) => d.id === m)?.label ?? m;

/** The mode one Shift+Tab after `from`. Unknown modes have no next. */
export function nextMode(from: string, bypass: boolean): PermissionMode | undefined {
  const cycle = MODE_CYCLE.filter((m) => bypass || m !== BYPASS);
  const i = cycle.indexOf(from as PermissionMode);
  return i < 0 ? undefined : cycle[(i + 1) % cycle.length];
}

/** The modes Shift+Tab passes through from `from` to `to`, `to` last. Null when unreachable. */
export function modePath(from: string, to: string, bypass: boolean): PermissionMode[] | null {
  const out: PermissionMode[] = [];
  let at: string = from;
  for (let i = 0; i < MODE_CYCLE.length; i++) {
    if (at === to) return out;
    const n = nextMode(at, bypass);
    if (!n) return null;
    out.push(n);
    at = n;
  }
  return at === to ? out : null;
}

export const EMPTY_MODES: PermissionModePrefs = { perFolder: {}, perSection: {} };

export function modesOf(prefs: Pick<Prefs, 'permissionModes'> | null | undefined) {
  const p = prefs?.permissionModes;
  return {
    default: p?.default ?? null,
    perFolder: p?.perFolder ?? {},
    perSection: p?.perSection ?? {},
  };
}

export type ModeSource = 'section' | 'folder' | 'default';

/**
 * The mode a new session starts in: its section's, then the deepest folder that holds its cwd,
 * then the default. Undefined: no flag, Claude Code's own default applies.
 */
export function startingMode(
  prefs: Pick<Prefs, 'permissionModes'> | null | undefined,
  scope: { sectionId?: string | null; cwd?: string | null },
): { mode: PermissionMode; source: ModeSource } | undefined {
  const m = modesOf(prefs);
  const pick = (v: string | null | undefined, source: ModeSource) => {
    const mode = normalizeMode(v);
    return mode ? { mode, source } : undefined;
  };
  const folder = scope.cwd
    ? Object.keys(m.perFolder)
        .filter((f) => scope.cwd === f || scope.cwd!.startsWith(`${f.replace(/\/+$/, '')}/`))
        .sort((a, b) => b.length - a.length)[0]
    : undefined;
  return (
    pick(scope.sectionId ? m.perSection[scope.sectionId] : null, 'section') ??
    pick(folder ? m.perFolder[folder] : null, 'folder') ??
    pick(m.default, 'default')
  );
}
