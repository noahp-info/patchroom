import { expect, test, type Page } from '@playwright/test';
import { openChat, watchErrors } from './helpers';
import { openPrefs, tab } from './prefs-helpers';

// The send gate (Settings > Labs): a card in chat for every Slack or Discord send.

type Answer = { id: string; promptId: string; answer: unknown };

const answers = (page: Page): Promise<Answer[]> =>
  page.evaluate(() => window.__PR_MOCK__!.answers as Answer[]);

async function sendPrompt(
  page: Page,
  sid: string,
  card: Partial<{ dontAsk: boolean; text: string; auto: boolean; channel: string }> = {},
) {
  await page.evaluate(
    ({ sid, card }) => {
      const destination = {
        provider: 'slack' as const,
        workspace: 'acme',
        channel: card.channel ?? 'bots',
      };
      window.__PR_MOCK__!.emitPrompt(sid, {
        promptId: 'p-send',
        kind: 'send',
        toolName: 'mcp__plugin_slack_slack__slack_send_message',
        toolInput: { channel_id: destination.channel, text: card.text ?? 'Build is **green**.' },
        toolUseId: 'tu-send',
        send: {
          action: 'send',
          destination,
          text: card.text ?? 'Build is **green**.',
          textField: 'text',
          attachments: ['/Users/alex/code/atlas/report.txt'],
          session: { id: sid, name: 'atlas' },
          dontAsk: card.dontAsk ?? false,
          ...(card.auto ? { auto: { scope: 'session' as const, target: sid, destination } } : {}),
        },
      });
    },
    { sid, card },
  );
}

const card = (page: Page) => page.locator('.ask[data-kind="send"]');

test.describe('send card', () => {
  test('shows where it goes and needs Send, then a confirm', async ({ page }) => {
    const errs = watchErrors(page);
    const id = await openChat(page, []);
    await sendPrompt(page, id);
    const ask = card(page);
    await expect(ask).toBeVisible();
    await expect(ask).toContainText('Claude wants to post in Slack');
    await expect(ask.locator('.send-meta')).toContainText('#bots');
    await expect(ask.locator('.send-meta')).toContainText('acme');
    await expect(ask.locator('.send-meta')).toContainText('atlas');
    await expect(ask.locator('.send-msg strong')).toHaveText('green');
    await expect(ask.locator('.send-files')).toContainText('report.txt');
    await expect(ask.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0);

    await ask.getByRole('button', { name: 'Send', exact: true }).click();
    expect(await answers(page)).toEqual([]);
    await expect(ask).toContainText('Send to #bots in Slack now?');
    await ask.getByRole('button', { name: 'Yes, send' }).click();
    expect(await answers(page)).toEqual([{ id, promptId: 'p-send', answer: { kind: 'send' } }]);
    await expect(ask).toHaveAttribute('data-state', 'resolved');
    await expect(ask.locator('.ask-done')).toHaveText('Sent');
    expect(errs).toEqual([]);
  });

  test('Edit replaces the text Claude wrote', async ({ page }) => {
    const id = await openChat(page, []);
    await sendPrompt(page, id);
    const ask = card(page);
    await ask.getByRole('button', { name: 'Edit' }).click();
    await ask.getByLabel('Message').fill('Build is green. Shipping at 5.');
    await ask.getByRole('button', { name: 'Send', exact: true }).click();
    await ask.getByRole('button', { name: 'Yes, send' }).click();
    expect(await answers(page)).toEqual([
      {
        id,
        promptId: 'p-send',
        answer: { kind: 'send', text: 'Build is green. Shipping at 5.' },
      },
    ]);
    await expect(ask.locator('.ask-done')).toHaveText('Sent with your edit');
    await expect(ask.locator('.send-msg')).toContainText('Shipping at 5.');
  });

  test('Deny sends the reason to Claude', async ({ page }) => {
    const id = await openChat(page, []);
    await sendPrompt(page, id);
    const ask = card(page);
    await ask.getByRole('button', { name: 'Deny' }).click();
    await ask.getByLabel('Reason for Claude (optional)').fill('wrong channel');
    await ask.getByRole('button', { name: "Don't send" }).click();
    expect(await answers(page)).toEqual([
      { id, promptId: 'p-send', answer: { kind: 'deny', message: 'wrong channel' } },
    ]);
    await expect(ask.locator('.ask-done')).toHaveText('Not sent');
  });

  test("Don't ask next time saves the destination; the click stays", async ({ page }) => {
    const id = await openChat(page, []);
    await sendPrompt(page, id);
    const ask = card(page);
    await ask.getByRole('button', { name: 'Send', exact: true }).click();
    await ask.getByLabel("Don't ask next time for #bots").check();
    await ask.getByRole('button', { name: 'Yes, send' }).click();
    await expect
      .poll(() => page.evaluate(() => window.__PR_MOCK__!.prefs().messaging?.dontAsk))
      .toEqual([{ provider: 'slack', workspace: 'acme', channel: 'bots' }]);
  });

  test('a dontAsk card sends on one click with no confirm', async ({ page }) => {
    const id = await openChat(page, []);
    await sendPrompt(page, id, { dontAsk: true });
    const ask = card(page);
    await ask.getByRole('button', { name: 'Send', exact: true }).click();
    expect(await answers(page)).toEqual([{ id, promptId: 'p-send', answer: { kind: 'send' } }]);
  });

  test('the first card shows the Labs hint once', async ({ page }) => {
    const id = await openChat(page, []);
    await sendPrompt(page, id);
    const hint = page.locator('[data-hint="messaging.gate"]');
    await expect(hint).toContainText('Settings > Labs');
    await expect(hint.getByRole('button', { name: 'Open Labs settings' })).toBeVisible();
  });
});

test.describe('Settings > Labs', () => {
  test('the gate is off by default and shows nothing else', async ({ page }) => {
    await openPrefs(page, 'msgservers=1');
    await tab(page, 'Labs');
    await expect(page.getByTestId('labs-sendgate')).not.toBeChecked();
    await expect(page.getByTestId('labs-servers')).toHaveCount(0);
    await expect(page.getByTestId('labs-allow-add')).toHaveCount(0);
  });

  test('turning it on lists found servers and starts with an empty allowlist', async ({ page }) => {
    await openPrefs(page, 'msgservers=1&dms=2');
    await tab(page, 'Labs');
    await page.getByTestId('labs-sendgate').check();
    const servers = page.getByTestId('labs-servers');
    await expect(servers.locator('li')).toHaveCount(2);
    await expect(servers).toContainText('slack@claude-plugins-official');
    await expect(page.getByText('Patchroom never changes these files')).toBeVisible();
    await expect(page.getByTestId('labs-allow')).toHaveCount(0);
    await expect(page.getByTestId('labs-dontask-empty')).toBeVisible();
    const m = await page.evaluate(() => window.__PR_PREFS__.store.getPrefs().messaging);
    expect(m?.gate).toBe(true);
    expect(m?.allow).toEqual([]);
  });

  test('a folder rule needs an absolute folder and a channel', async ({ page }) => {
    await openPrefs(page, 'msgservers=1');
    await tab(page, 'Labs');
    await page.getByTestId('labs-sendgate').check();
    await page.getByRole('radio', { name: 'Folder' }).check();
    const add = page.getByTestId('labs-allow-add');
    await page.getByTestId('labs-allow-folder').fill('code/atlas');
    await page.getByTestId('labs-allow-channel').fill('#bots');
    await expect(add).toBeDisabled();
    await page.getByTestId('labs-allow-folder').fill('/Users/alex/code/atlas');
    await add.click();
    await expect(page.getByTestId('labs-allow')).toContainText(
      'Sessions in /Users/alex/code/atlas → #bots in Slack',
    );
  });

  test('a custom tool must start with mcp__', async ({ page }) => {
    await openPrefs(page, 'msgservers=1');
    await tab(page, 'Labs');
    await page.getByTestId('labs-sendgate').check();
    const field = page.getByTestId('labs-tool-field');
    await field.fill('slack_post');
    await field.press('Enter');
    await expect(page.getByTestId('labs-extra')).toHaveCount(0);
    await field.fill('mcp__teams__post_*');
    await field.press('Enter');
    await expect(page.getByTestId('labs-extra')).toContainText('mcp__teams__post_*');
  });
});
