import type { PrefsTabId } from './prefsModule';

/**
 * First-time hints (DESIGN.md, First-time hints). Each feature that has a setting a person may
 * not find ships one entry here. A hint shows once, ever, at most one at a time, never blocks
 * and always offers the setting it mentions.
 */
export interface HintDef {
  /** Short and plain: what the person might want, and where it lives. `{name}` style slots. */
  text: string;
  /**
   * The button that opens the setting the hint names: a Settings section, and optionally one
   * row in it (a registry id from `components/prefs/registry.ts`) to scroll to and flash.
   */
  action: { label: string; tab: PrefsTabId; setting?: string };
  /** Extra answers before the settings button, handled by the store (`hintChoice`). */
  choices?: { label: string; choice: string }[];
  /**
   * Where it sits, always in flow: under the conversation header (default), above the status
   * strip next to the model chip, above the message log's bottom edge, or at the top of a
   * Settings section (shown by that section, not the app store), or at the top of the panel
   * view that shows it (History).
   */
  place?: HintPlace;
  /** A line to copy (a shell guard), shown in code with a Copy button. */
  code?: string;
}

/**
 * The guard a Claude Code hook can start with to stay quiet in Patchroom sessions. Patchroom
 * sets `PATCHROOM_SESSION` in every session's environment; other terminals do not have it.
 */
export const HOOK_GUARD = '[ -n "$PATCHROOM_SESSION" ] && exit 0';

export type HintPlace = 'header' | 'strip' | 'log' | 'settings' | 'panel';

export const HINTS = {
  'links.browser': {
    text: 'Want links to always open in your browser? Change it in Settings > Links.',
    action: { label: 'Open Links settings', tab: 'links' },
  },
  'models.bundles': {
    text: 'Switch models from the model chip. Make a bundle of the models you use in Settings > Models.',
    action: { label: 'Open Models settings', tab: 'models' },
    place: 'strip',
  },
  'mode.start': {
    text: 'Switch modes from the mode chip, or Shift+Tab in the composer. Pick the mode new sessions start in under Settings > Permissions.',
    action: { label: 'Starting mode', tab: 'permissions', setting: 'permissions.default' },
    place: 'strip',
  },
  'models.newer': {
    text: '{newer} is out, newer than {model} in your bundle. Swap it in?',
    action: { label: 'Models settings', tab: 'models' },
    choices: [
      { label: 'Swap', choice: 'swap' },
      { label: 'Keep', choice: 'keep' },
    ],
    place: 'strip',
  },
  'models.label': {
    text: 'New model: {model}. Give it a label of its own in Settings > Models.',
    action: { label: 'Set its label', tab: 'models' },
    place: 'strip',
  },
  'scroll.paused': {
    text: 'Auto-scroll paused while you read. Jump to latest, or scroll to the bottom, to turn it back on.',
    action: { label: 'Chat settings', tab: 'themes' },
    place: 'log',
  },
  'send.jump': {
    text: 'Sending took you to the latest message. You can stay where you are instead.',
    action: { label: 'Change this', tab: 'themes', setting: 'themes.aftersend' },
    place: 'log',
  },
  'emoji.flavor': {
    text: 'Each emoji can be Apple or Noto. Pick how emoji look in chat in Settings > Themes.',
    action: { label: 'Open Themes settings', tab: 'themes' },
  },
  'fonts.themes': {
    text: 'New: choose the font and size for the UI, chat, code, sidebar and status bar.',
    action: { label: 'Show fonts', tab: 'themes', setting: 'themes.fonts' },
    place: 'settings',
  },
  'draft.carry': {
    text: 'Your draft stayed in chat. Patchroom can type it into the terminal when you switch.',
    action: { label: 'Chat settings', tab: 'themes', setting: 'themes.carrydraft' },
    choices: [{ label: 'Turn on', choice: 'carry-on' }],
  },
  'messaging.gate': {
    text: 'Claude asks before it posts to Slack or Discord. To let one session post to one channel without asking, add a rule in Settings > Labs.',
    action: { label: 'Open Labs settings', tab: 'labs', setting: 'labs.allow' },
  },
  'dictation.settings': {
    text: 'Dictation runs on this Mac. Pick its language, shortcut and silence timeout in Settings > Dictation.',
    action: { label: 'Dictation settings', tab: 'dictation' },
    place: 'strip',
  },
  'history.group': {
    text: 'History groups every session by folder, date, model or branch, and remembers your pick. Set the default in Settings > History.',
    action: { label: 'Open History settings', tab: 'history', setting: 'history.group' },
    place: 'panel',
  },
  'composer.history': {
    text: 'Press \u2191 to bring back a previous message.',
    action: { label: 'Composer settings', tab: 'themes', setting: 'themes.uphistory' },
    place: 'strip',
  },
  'sounds.hooks': {
    text: 'Your Claude Code hooks also play sounds here, so you may hear both. To silence a hook in Patchroom only, start it with this line:',
    action: { label: 'Sounds settings', tab: 'sounds', setting: 'sounds.hooks' },
    code: HOOK_GUARD,
  },
  restart: {
    text: 'Patchroom restarted and reopened {count}. Turn on update checks in Settings > Updates.',
    action: { label: 'Open Updates settings', tab: 'updates' },
  },
} satisfies Record<string, HintDef>;

export type HintId = keyof typeof HINTS;

/** The hint text with its `{slot}`s filled. */
export function hintText(id: HintId, vars: Record<string, string> | null | undefined): string {
  return HINTS[id].text.replace(/\{(\w+)\}/g, (_, k: string) => vars?.[k] ?? '');
}

export const hintPlace = (id: HintId): HintPlace => (HINTS[id] as HintDef).place ?? 'header';
