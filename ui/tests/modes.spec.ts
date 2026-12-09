import { expect, test, type Page } from '@playwright/test';
import { openChat, openSeeded, watchErrors } from './helpers';

/**
 * Permission modes: the mode chip's picker (Shift+Tab one checked step at a time, only while
 * idle), Shift+Tab in the composer, the first-time hint, and the starting mode in Settings with
 * its bypass confirm. The mock cycles modes in Claude Code's verified order: default, accept
 * edits, plan, (bypass), auto.
 */

const chip = (page: Page) => page.getByTestId('mode-chip');
const picker = (page: Page) => page.getByRole('dialog', { name: 'Permission mode' });
const cycles = (page: Page) => page.evaluate(() => window.__PR_MOCK__!.modeCycles.length);
const setMode = (page: Page, id: string, mode: string) =>
  page.evaluate(([sid, m]) => window.__PR_MOCK__!.setStatusline(sid, '', { mode: m }), [id, mode]);

async function idleChat(page: Page, mode?: string): Promise<string> {
  const id = await openChat(page, []);
  await page.evaluate((sid) => window.__PR_MOCK__!.setStatus(sid, 'idle'), id);
  if (mode) await setMode(page, id, mode);
  return id;
}

test.describe('mode picker', () => {
  test('always shows; "default" when Claude reports nothing', async ({ page }) => {
    const errs = watchErrors(page);
    const id = await idleChat(page);
    await expect(chip(page)).toHaveText('default');
    await setMode(page, id, 'acceptEdits');
    await expect(chip(page)).toHaveText('accept edits');
    // The TUI's "manual" is the default mode.
    await setMode(page, id, 'manual');
    await expect(chip(page)).toHaveText('default');
    expect(errs).toEqual([]);
  });

  test('lists the four modes, marks the current one, and hides bypass', async ({ page }) => {
    await idleChat(page, 'plan');
    await chip(page).click();
    const opts = picker(page).getByRole('listbox').getByRole('option');
    await expect(opts).toHaveCount(4);
    await expect(opts.locator('.mpick__name')).toHaveText([
      'Default',
      'Accept edits',
      'Plan',
      'Auto',
    ]);
    await expect(picker(page).getByRole('option', { selected: true })).toContainText('Plan');
    await expect(picker(page).getByRole('option', { name: /Bypass/ })).toHaveCount(0);
  });

  test('bypass is offered only when the session was launched to allow it', async ({ page }) => {
    await openSeeded(page, [{ id: 'a', name: 'alpha' }]);
    await page.evaluate(async () => {
      const m = window.__PR_MOCK__!;
      m.addSession({ id: 'b', cwd: '/work/beta', name: 'beta', bypassAllowed: true });
      await window.__PR_STORE__!.refresh();
      window.__PR_STORE__!.openDm('b');
    });
    await chip(page).click();
    await expect(picker(page).getByRole('option', { name: /Bypass permissions/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__PR_STORE__!.openDm('a'));
    await chip(page).click();
    await expect(picker(page).getByRole('option', { name: /Bypass/ })).toHaveCount(0);
  });

  test('a far mode takes several checked Shift+Tab steps', async ({ page }) => {
    const id = await idleChat(page, 'default');
    await chip(page).click();
    await picker(page).getByRole('option', { name: /Auto/ }).click();
    await expect(chip(page)).toHaveText('auto');
    // default -> accept edits -> plan -> auto: three keys, one at a time.
    expect(await cycles(page)).toBe(3);
    expect(await page.evaluate(() => window.__PR_MOCK__!.modeCycles)).toEqual([id, id, id]);
    await expect(page.getByTestId('mopick-switch')).toHaveCount(0);
    // From auto the cycle wraps: one key back to default.
    await picker(page)
      .getByRole('option', { name: /Default/ })
      .click();
    await expect(chip(page)).toHaveText('default');
    expect(await cycles(page)).toBe(4);
  });

  test('bypass sits between plan and auto in a session that allows it', async ({ page }) => {
    await openSeeded(page, []);
    await page.evaluate(async () => {
      const m = window.__PR_MOCK__!;
      m.addSession({ id: 'b', cwd: '/work/beta', name: 'beta', bypassAllowed: true });
      await window.__PR_STORE__!.refresh();
      window.__PR_STORE__!.openDm('b');
      m.setStatusline('b', '', { mode: 'plan' });
    });
    await chip(page).click();
    await picker(page).getByRole('option', { name: /Auto/ }).click();
    await expect(chip(page)).toHaveText('auto');
    expect(await cycles(page)).toBe(2);
  });

  test('stops with a clear message when Claude reports another mode', async ({ page }) => {
    await idleChat(page, 'default');
    // This Claude skips plan: accept edits goes straight to auto.
    await page.evaluate(() => (window.__PR_MOCK__!.modeCycle = { acceptEdits: 'auto' }));
    await chip(page).click();
    await picker(page).getByRole('option', { name: /Plan/ }).click();
    await expect(page.getByTestId('mopick-switch')).toHaveText(
      'Expected Plan after Shift+Tab, but Claude reports Auto. Stopped there.',
    );
    await expect(page.getByTestId('mopick-switch')).toHaveAttribute('role', 'alert');
    await expect(chip(page)).toHaveAttribute('data-state', 'error');
    await expect(chip(page)).toHaveText('auto');
    // Two keys, then nothing more.
    await page.waitForTimeout(300);
    expect(await cycles(page)).toBe(2);
  });

  test('stops when a key changes nothing', async ({ page }) => {
    test.setTimeout(20_000);
    await idleChat(page, 'default');
    await page.evaluate(() => (window.__PR_MOCK__!.modeCycle = 'stuck'));
    await chip(page).click();
    await picker(page).getByRole('option', { name: /Plan/ }).click();
    await expect(page.getByTestId('mopick-switch')).toContainText('Shift+Tab 1 of 2');
    await expect(page.getByTestId('mopick-switch')).toHaveText(
      'Claude did not report a new mode after Shift+Tab. It still reports Default.',
      { timeout: 6000 },
    );
    expect(await cycles(page)).toBe(1);
  });

  test('the picker stays on screen when its error line appears', async ({ page }) => {
    await page.setViewportSize({ width: 880, height: 600 });
    await idleChat(page, 'plan');
    await page.evaluate(() => (window.__PR_MOCK__!.modeCycle = { plan: 'default' }));
    await chip(page).click();
    await picker(page).getByRole('option', { name: /Auto/ }).click();
    await expect(page.getByTestId('mopick-switch')).toHaveAttribute('role', 'alert');
    // It grew by the error line and moved up: its bottom keeps the 8px window margin.
    await expect
      .poll(async () => {
        const b = (await picker(page).boundingBox())!;
        return b.y + b.height;
      })
      .toBeLessThanOrEqual(593);
  });

  test('never switches while Claude is busy', async ({ page }) => {
    const id = await idleChat(page, 'default');
    await page.evaluate((sid) => window.__PR_MOCK__!.setStatus(sid, 'busy'), id);
    await chip(page).click();
    await expect(page.getByTestId('mopick-busy')).toHaveText(
      'Switch when Claude is idle. A switch never interrupts a turn.',
    );
    await expect(picker(page).getByRole('option', { name: /Plan/ })).toBeDisabled();
    // The store refuses too, whoever asks.
    await page.evaluate((sid) => window.__PR_STORE__!.switchMode(sid, 'plan'), id);
    await expect(page.getByTestId('mopick-switch')).toHaveText(
      'Claude is working. Switch modes when it is idle.',
    );
    expect(await cycles(page)).toBe(0);
  });

  test('a turn that starts mid-switch stops it', async ({ page }) => {
    const id = await idleChat(page, 'default');
    // The first key lands, then Claude starts working before the second.
    await page.evaluate((sid) => {
      const m = window.__PR_MOCK__!;
      const first = m.modeCycles.length;
      const t = window.setInterval(() => {
        if (m.modeCycles.length > first) {
          m.setStatus(sid, 'busy');
          window.clearInterval(t);
        }
      }, 5);
    }, id);
    await chip(page).click();
    await picker(page).getByRole('option', { name: /Auto/ }).click();
    await expect(page.getByTestId('mopick-switch')).toContainText('Claude started working');
    expect(await cycles(page)).toBe(1);
  });

  test('the first switch shows the starting-mode hint once', async ({ page }) => {
    await idleChat(page, 'default');
    await chip(page).click();
    await picker(page)
      .getByRole('option', { name: /Accept edits/ })
      .click();
    await expect(chip(page)).toHaveText('accept edits');
    await page.keyboard.press('Escape');
    const hint = page.locator('.hint');
    await expect(hint).toContainText('Pick the mode new sessions start in');
    await hint.getByRole('button', { name: 'Starting mode' }).click();
    await expect(page.getByTestId('prefs-permissions')).toBeVisible();
    expect(await page.evaluate(() => window.__PR_MOCK__!.prefs().hints?.seen)).toContain(
      'mode.start',
    );
  });

  test('"Starting mode" in the picker opens Settings > Permissions', async ({ page }) => {
    await idleChat(page);
    await chip(page).click();
    await page.getByTestId('mopick-settings').click();
    await expect(page.getByTestId('prefs-permissions')).toBeVisible();
  });
});

test.describe('Shift+Tab in the composer', () => {
  test('cycles the mode and keeps focus in the box', async ({ page }) => {
    const id = await idleChat(page, 'default');
    const box = page.getByTestId('composer-input');
    await box.click();
    await box.fill('draft stays');
    await page.keyboard.press('Shift+Tab');
    await expect(chip(page)).toHaveText('accept edits');
    await expect(box).toBeFocused();
    await expect(box).toHaveValue('draft stays');
    await expect(box).toHaveAttribute('aria-keyshortcuts', 'Shift+Tab');
    // As in the terminal: it works mid-turn too.
    await page.evaluate((sid) => window.__PR_MOCK__!.setStatus(sid, 'busy'), id);
    await page.keyboard.press('Shift+Tab');
    await expect(chip(page)).toHaveText('plan');
    expect(await cycles(page)).toBe(2);
  });

  test('Tab still moves focus on', async ({ page }) => {
    await idleChat(page);
    const box = page.getByTestId('composer-input');
    await box.click();
    await page.keyboard.press('Tab');
    await expect(box).not.toBeFocused();
    expect(await cycles(page)).toBe(0);
  });

  test('with a terminal dialog up, Shift+Tab moves focus back as usual', async ({ page }) => {
    const id = await idleChat(page);
    await page.evaluate((sid) => window.__PR_MOCK__!.setTerminalDialog(sid, true), id);
    const box = page.getByTestId('composer-input');
    await box.click();
    await expect(box).not.toHaveAttribute('aria-keyshortcuts', 'Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(box).not.toBeFocused();
    expect(await cycles(page)).toBe(0);
  });
});

test.describe('starting mode', () => {
  async function openPermissions(page: Page) {
    await page.evaluate(() => window.__PR_STORE__!.openPrefs({ tab: 'permissions' }));
    await expect(page.getByTestId('prefs-permissions')).toBeVisible();
  }

  test('no setting: no flag', async ({ page }) => {
    await idleChat(page);
    const args = await page.evaluate(() => window.__PR_MOCK__!.creates.at(-1)!);
    expect(args.permissionMode).toBeUndefined();
  });

  test('the default launches with --permission-mode; section and folder override it', async ({
    page,
  }) => {
    await openSeeded(page, [], { sections: [{ id: 'sec-a', name: 'Experiments' }] });
    await page.evaluate(() =>
      window.__PR_MOCK__!.addSection({ id: 'sec-f', name: 'site', folder: '/work/site' }),
    );
    await page.evaluate(() => window.__PR_STORE__!.refresh());
    await openPermissions(page);
    await page.getByTestId('pm-default').selectOption('plan');
    await expect(page.getByTestId('pm-default-why')).toHaveText(
      'Plan: Reads and plans. Changes nothing.',
    );
    await page.getByLabel('Starting mode for Experiments').selectOption('acceptEdits');
    await page.getByLabel('Starting mode for site').selectOption('auto');
    await expect
      .poll(() => page.evaluate(() => window.__PR_MOCK__!.prefs().permissionModes))
      .toEqual({
        default: 'plan',
        perFolder: { '/work/site': 'auto' },
        perSection: { 'sec-a': 'acceptEdits' },
      });
    await page.keyboard.press('Escape');
    const launch = (cwd: string, section: string | null) =>
      page.evaluate(
        async ([c, s]) => {
          await window.__PR_STORE__!.create(c, 'x', s);
          return window.__PR_MOCK__!.creates.at(-1)!.permissionMode;
        },
        [cwd, section] as const,
      );
    expect(await launch('/work/other', null)).toBe('plan');
    expect(await launch('/work/other', 'sec-a')).toBe('acceptEdits');
    expect(await launch('/work/site/app', null)).toBe('auto');
    // The new session reports the mode it launched in.
    await expect(chip(page)).toHaveText('auto');
  });

  test('bypass as a starting mode asks first; Cancel keeps the old choice', async ({ page }) => {
    const errs = watchErrors(page);
    await openSeeded(page, [], { sections: [{ id: 'sec-a', name: 'Sandbox' }] });
    await openPermissions(page);
    await page.getByTestId('pm-default').selectOption('bypassPermissions');
    const dlg = page.getByTestId('pm-bypass-confirm');
    await expect(dlg).toBeVisible();
    await expect(dlg).toContainText('Every new session would run every tool without asking');
    await expect(dlg).toContainText('sandbox with no internet access');
    // Cancel is the default button.
    await expect(page.getByTestId('pm-bypass-cancel')).toBeFocused();
    await page.getByTestId('pm-bypass-cancel').click();
    await expect(dlg).toHaveCount(0);
    await expect(page.getByTestId('pm-default')).toHaveValue('');
    expect(await page.evaluate(() => window.__PR_MOCK__!.prefs().permissionModes?.default)).toBe(
      undefined,
    );
    // Esc cancels too, and leaves Settings open.
    await page.getByLabel('Starting mode for Sandbox').selectOption('bypassPermissions');
    await expect(dlg).toBeVisible();
    await expect(dlg).toContainText('Every new session in Sandbox');
    await page.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);
    await expect(page.getByTestId('prefs-permissions')).toBeVisible();
    // Confirm saves it, and a session there launches with it and can cycle to bypass.
    await page.getByLabel('Starting mode for Sandbox').selectOption('bypassPermissions');
    await page.getByTestId('pm-bypass-ok').click();
    await expect
      .poll(() => page.evaluate(() => window.__PR_MOCK__!.prefs().permissionModes?.perSection))
      .toEqual({ 'sec-a': 'bypassPermissions' });
    await page.keyboard.press('Escape');
    const mode = await page.evaluate(async () => {
      await window.__PR_STORE__!.create('/work/box', 'box', 'sec-a');
      return window.__PR_MOCK__!.creates.at(-1)!.permissionMode;
    });
    expect(mode).toBe('bypassPermissions');
    await expect(chip(page)).toHaveText('bypass permissions');
    await chip(page).click();
    await expect(picker(page).getByRole('option', { name: /Bypass/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(errs).toEqual([]);
  });

  test('Settings search finds the starting mode', async ({ page }) => {
    await openSeeded(page, []);
    await page.evaluate(() => window.__PR_STORE__!.openPrefs({ tab: 'themes' }));
    await page.getByTestId('prefs-search').fill('permission mode');
    await expect(page.getByTestId('prefs-results')).toContainText('Starting permission mode');
  });
});
