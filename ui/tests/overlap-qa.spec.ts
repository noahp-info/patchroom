import { expect, test, type Page } from '@playwright/test';
import { openWithDm, seedChat } from './helpers';
import { boxFindings, expectNoOverlap, overlapFindings, ringFindings } from './qa';

/*
 * Overlap QA (CLAUDE.md, "UI work: overlap rule"). Every main surface at the minimum window,
 * a narrow split with the side pane open, and 1440, in light and dark:
 * nothing draws over anything else, text never clips silently, nothing scrolls sideways, and
 * outlined boxes keep ring room, and no outline sits inside another in one visual group
 * (`boxFindings`, the box rule). Every overlay is opened with the side pane up, and the native
 * viewer must step aside for it (snapshot, hide) and come back (reveal) when it closes.
 */

const SIZES = [
  { name: 'minimum window', width: 880, height: 600, pane: false },
  { name: 'narrow split', width: 1100, height: 760, pane: true },
  { name: 'minimum with pane', width: 880, height: 600, pane: true },
  { name: 'wide', width: 1440, height: 900, pane: true },
] as const;
const SCHEMES = ['light', 'dark'] as const;
const URL_A = 'https://claude.ai/artifact/CxWsf7LuBBuLJ791ZWKR1T';

async function setup(page: Page, width: number, height: number): Promise<string> {
  await page.setViewportSize({ width, height });
  const id = await openWithDm(page, 'mock', 'chat');
  const base = await page.evaluate(() => window.__PR_MOCK__!.synthetic());
  const now = Date.now();
  await seedChat(page, id, [
    ...base,
    {
      key: 'qa1',
      ts: now,
      kind: 'tool',
      toolUseId: 'tu-qa1',
      name: 'Write',
      input: { file_path: '/private/tmp/patchroom-qa/a-long-file-name-for-the-tool-row.md' },
      state: 'done',
      result: { text: 'ok', isError: false, truncated: false },
    },
    {
      key: 'qa2',
      ts: now,
      kind: 'tool',
      toolUseId: 'tu-qa2',
      name: 'Bash',
      input: { command: 'pnpm -C ui build && pnpm -C ui lint' },
      state: 'done',
      result: { text: 'ok', isError: false, truncated: false },
    },
    { key: 'qa3', ts: now, kind: 'assistant', text: `Published it: ${URL_A}` },
  ]);
  await page.evaluate(async (sid) => {
    const m = window.__PR_MOCK__!;
    m.setTitle(sid, 'Refactor billing pipeline and reconcile ledgers');
    // A model bundle, so the model chip and its picker are on screen (test data only).
    await window.__PR_STORE__!.setPrefs({
      models: {
        bundles: [
          {
            id: 'daily',
            name: 'Daily',
            emoji: '\u2600\uFE0F',
            entries: [
              { id: 'opus', tool: 'claude-code', model: 'claude-opus-5-5' },
              { id: 'fable', tool: 'claude-code', model: 'claude-fable-5-1' },
              { id: 'sonnet', tool: 'claude-code', model: 'claude-sonnet-4-6' },
              { id: 'custom', tool: 'claude-code', model: 'claude-opus-4-8[1m]' },
            ],
            defaultEntry: 'opus',
          },
        ],
        defaultBundle: 'daily',
        perFolder: {},
        perSection: {},
        perSession: {},
        labels: {},
        groupLabels: { cloud: '\u2601\uFE0F {name}', local: '\u{1F4BB} {name}' },
        seen: ['claude-opus-5-5'],
        offered: ['claude-sonnet-5-5', 'claude-opus-5-5'],
      },
    });
    m.setStatus(sid, 'idle');
    m.setStatusline(sid, '', {
      model: 'Opus 5.5',
      modelId: 'claude-opus-5-5',
      contextPct: 41,
      cost: 1.82,
      mode: 'acceptEdits',
      branch: 'feat/a-rather-long-branch-name',
    });
  }, id);
  await expect(page.getByTestId('model-chip')).toBeVisible();
  return id;
}

async function openPane(page: Page): Promise<void> {
  await page.evaluate((u) => window.__PR_STORE__!.openLink(u, { target: 'patchroom' }), URL_A);
  await expect(page.getByTestId('viewer-title')).toHaveText('Page at claude.ai');
}

const viewerLog = (page: Page) => page.evaluate(() => [...window.__PR_MOCK__!.viewer]);

/** With the pane open, an overlay freezes the viewer, then it comes back once it closes. */
async function expectViewerStepsAside(page: Page, from: number): Promise<number> {
  await expect
    .poll(async () => (await viewerLog(page)).slice(from).join(' '))
    .toMatch(/snapshot.*hide/);
  await expect(page.getByTestId('viewer-still')).toBeVisible();
  return (await viewerLog(page)).length;
}
async function expectViewerBack(page: Page, from: number): Promise<void> {
  await expect.poll(async () => (await viewerLog(page)).slice(from).join(' ')).toMatch(/reveal/);
  await expect(page.getByTestId('viewer-still')).toHaveCount(0);
}

for (const scheme of SCHEMES) {
  for (const size of SIZES) {
    test(`overlap QA: ${size.name} ${size.width}px, ${scheme}`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.emulateMedia({ colorScheme: scheme });
      await setup(page, size.width, size.height);
      const where = (s: string) => `${s} @ ${size.name} ${scheme}`;
      const check = async (s: string, scope?: string) => {
        expect(await overlapFindings(page, { scope }), where(s)).toEqual([]);
        expect(await boxFindings(page, scope ?? '.pr-app'), where(`${s} boxes`)).toEqual([]);
      };

      if (size.pane) await openPane(page);

      // A message sent while Claude is busy: the queued bubble below the live turn.
      const sid = await page.evaluate(() => window.__PR_MOCK__!.sessions()[0].id);
      await page.evaluate((x) => window.__PR_MOCK__!.setStatus(x, 'busy'), sid);
      await page.getByTestId('composer-input').fill('then run the full test suite please');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('queued-msg')).toBeVisible();
      await check('queued bubble');
      await page.evaluate((x) => {
        const m = window.__PR_MOCK__!;
        m.dequeue(x);
        m.setStatus(x, 'idle');
      }, sid);
      await expect(page.getByTestId('queued-msg')).toHaveCount(0);

      // Sidebar, header, chat, composer, status strip and pane, together.
      await check('main screen');
      expect(await ringFindings(page, '.side'), where('sidebar rings')).toEqual([]);

      // Dictation: the Listening pill and live words in the box, then a denied notice.
      const say = (ev: Record<string, unknown>) =>
        page.evaluate((e) => window.__PR_MOCK__!.dictate(e as never), ev);
      await page.getByTestId('dictate-btn').click();
      await say({ type: 'ready' });
      await say({
        type: 'partial',
        text: 'refactor the ledger reconcile job so each account runs on its own and the public API stays stable',
      });
      await expect(page.getByTestId('dictate-btn')).toHaveAttribute('data-phase', 'listening');
      await check('dictation listening');
      await page.keyboard.press('Escape');
      await say({ type: 'ended', reason: 'stopped' });
      // The first run with words offers its settings once, above the status strip.
      await expect(page.locator('[data-hint="dictation.settings"]')).toBeVisible();
      await check('dictation first-use hint');
      await page.getByRole('button', { name: 'Dismiss hint' }).click();
      await page.getByTestId('composer-input').fill('');
      await page.getByTestId('dictate-btn').click();
      await say({
        type: 'error',
        code: 'on_device_unavailable',
        language: 'Chinese, Traditional (Hong Kong)',
      });
      await say({ type: 'ended', reason: 'error' });
      await expect(page.getByTestId('dictation-notice')).toBeVisible();
      await check('dictation unavailable notice');
      await page.getByTestId('dictation-dismiss').click();

      // The composer history hint above the strip, the sound-hooks hint with its copy line, and
      // the send-jump hint above the log's bottom edge.
      for (const h of ['composer.history', 'sounds.hooks', 'send.jump'] as const) {
        await page.evaluate((x) => window.__PR_STORE__!.showHint(x), h);
        await expect(page.locator(`[data-hint="${h}"]`)).toBeVisible();
        await check(`${h} hint`);
        await page.getByRole('button', { name: 'Dismiss hint' }).click();
      }

      // The hover bar of a named row and of a continuation row (the tool rows).
      const named = page.locator('.msg.head[data-key]').first();
      await named.hover();
      await check('hover bar on a named row');
      const cont = page.locator('.msg.cont[data-key="qa2"]');
      await cont.scrollIntoViewIfNeeded();
      await cont.hover();
      await check('hover bar on a tool row');
      // Its actions open as a popover from the gutter.
      await cont.getByRole('button', { name: 'Message actions' }).click();
      const pop = page.getByRole('toolbar', { name: 'Message actions' }).last();
      await expect(pop).toBeVisible();
      await check('hover popover', '.hbar-pop');
      await page.keyboard.press('Escape');

      // Ask cards in their newer states: a permission that moved to the terminal after its
      // wait (explanation plus button), and a question and a plan that reached the permission
      // path as plain permission prompts (shown as their own cards, answered in the terminal).
      await page.evaluate((x) => {
        const m = window.__PR_MOCK__!;
        m.emitPrompt(x, {
          promptId: 'qa-moved',
          kind: 'permission',
          toolName: 'Bash',
          toolInput: { command: 'pnpm -C ui build && pnpm -C ui lint && cargo test --workspace' },
        });
        m.resolvePrompt(x, 'qa-moved', 'timeout');
        m.emitPrompt(x, {
          promptId: 'qa-rawq',
          kind: 'permission',
          toolName: 'AskUserQuestion',
          toolInput: {
            questions: [
              {
                question: 'Which of the two migration strategies should the ledger reconcile use?',
                header: 'Strategy',
                multiSelect: false,
                options: [{ label: 'Online' }, { label: 'Offline' }],
              },
            ],
          },
        });
        m.emitPrompt(x, {
          promptId: 'qa-rawp',
          kind: 'permission',
          toolName: 'ExitPlanMode',
          toolInput: { plan: '## Plan\n\n1. Split the ledger job\n2. Reconcile per account\n' },
        });
      }, sid);
      const moved = page.locator('[data-moved="terminal"]');
      await expect(moved).toBeVisible();
      await moved.scrollIntoViewIfNeeded();
      await check('ask card moved to the terminal');
      const rawPlan = page.locator('.ask[data-kind="plan"][data-state="pending"]');
      await rawPlan.scrollIntoViewIfNeeded();
      await expect(page.locator('.ask[data-kind="question"][data-state="pending"]')).toBeVisible();
      await check('question and plan cards answered in the terminal');
      expect(await ringFindings(page, '.chat .ask'), where('ask card rings')).toEqual([]);
      await page.evaluate((x) => {
        const m = window.__PR_MOCK__!;
        m.resolvePrompt(x, 'qa-rawq', 'interrupt');
        m.resolvePrompt(x, 'qa-rawp', 'interrupt');
      }, sid);

      // The send gate: a pending send card (long channel, long message, a file), its confirm
      // and edit stages, and an allowlist send's record.
      await page.evaluate((x) => {
        const m = window.__PR_MOCK__!;
        const destination = {
          provider: 'slack' as const,
          workspace: 'acme-engineering-and-platform-operations',
          channel: 'release-coordination-for-the-ledger-reconcile-migration',
        };
        const send = {
          action: 'reply' as const,
          destination,
          thread: '1733700000.123456',
          text: 'Ledger reconcile **passed** on staging. Each account now runs on its own, and the public API is unchanged. Shipping at 5pm unless someone objects in this thread.',
          textField: 'text',
          attachments: [
            '/Users/alex/code/atlas/reports/ledger-reconcile-staging-run-2026-12-08.txt',
          ],
          session: { id: x, name: 'atlas: ledger reconcile per account' },
          dontAsk: false,
        };
        m.emitPrompt(x, {
          promptId: 'qa-send-auto',
          kind: 'send',
          toolName: 'mcp__plugin_slack_slack__slack_send_message',
          toolInput: {},
          send: {
            ...send,
            auto: { scope: 'folder', target: '/Users/alex/code/atlas', destination },
          },
        });
        m.resolvePrompt(x, 'qa-send-auto', 'chat');
        m.emitPrompt(x, {
          promptId: 'qa-send',
          kind: 'send',
          toolName: 'mcp__plugin_slack_slack__slack_reply_to_thread',
          toolInput: {},
          send,
        });
      }, sid);
      const sendCard = page.locator('.ask[data-kind="send"][data-state="pending"]');
      await sendCard.scrollIntoViewIfNeeded();
      await check('send card');
      expect(await ringFindings(page, '.chat .send-ask'), where('send card rings')).toEqual([]);
      // Another hint may hold the one slot: clear it, then show this one (forced, not once).
      await page.evaluate(() => {
        const st = window.__PR_STORE__!;
        st.dismissHint();
        st.showHint('messaging.gate', null, false);
      });
      await expect(page.locator('[data-hint="messaging.gate"]')).toBeVisible();
      await check('send gate first-use hint');
      await page.getByRole('button', { name: 'Dismiss hint' }).click();
      await sendCard.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(sendCard).toHaveAttribute('data-stage', 'confirm');
      await check('send card confirm');
      await sendCard.getByRole('button', { name: 'Back' }).click();
      await sendCard.getByRole('button', { name: 'Edit' }).click();
      await expect(sendCard).toHaveAttribute('data-stage', 'edit');
      await check('send card edit');
      const autoCard = page.locator('.ask[data-kind="send"][data-state="resolved"]');
      await autoCard.scrollIntoViewIfNeeded();
      await check('send card sent by a rule');
      await page.evaluate((x) => window.__PR_MOCK__!.resolvePrompt(x, 'qa-send', 'interrupt'), sid);
      // The tall cards push the named rows out of the log's window: go back to the top.
      await page.getByTestId('chat-log').evaluate((el) => {
        el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
        el.scrollTo({ top: 0 });
      });
      await expect(page.locator('.msg.head[data-key]').first()).toBeAttached();

      // A chat draft and the switch to the terminal: first the one-time hint (carry off), then
      // the "Draft moved" note (carry on), each over the terminal view.
      const box = page.getByTestId('composer-input');
      await box.fill('refactor the ledger reconcile job and keep the public API stable');
      await page.keyboard.press('Meta+j');
      await expect(page.getByTestId('hint')).toContainText('Your draft stayed in chat');
      await check('draft hint over the terminal');
      await page.getByTestId('hint').getByRole('button', { name: 'Turn on' }).click();
      await page.keyboard.press('Meta+j');
      await page.keyboard.press('Meta+j');
      await expect(page.getByTestId('term-toast')).toBeVisible();
      await check('draft moved note over the terminal');
      await page.keyboard.press('Meta+j');
      await expect(page.getByTestId('view-label')).toHaveText('Chat');

      // The status bar menu with a module's options open, and the suggest row.
      await page.getByTestId('strip-customize').click();
      const sbm = page.getByRole('dialog', { name: 'Customize status bar' });
      await expect(sbm).toBeVisible();
      await sbm.getByTestId('sbe-options-context').click();
      await expect(sbm.getByTestId('sbe-opts-context')).toBeVisible();
      await sbm.getByTestId('sbe-suggest').scrollIntoViewIfNeeded();
      await check('status bar options and suggest', '.sbmenu');
      expect(await ringFindings(page, '.sbmenu'), where('status bar menu rings')).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(sbm).toHaveCount(0);

      // History: hundreds of sessions grouped, a search, and the in-place mirror confirm.
      await page.evaluate(() => window.__PR_MOCK__!.setHistoryFixture(300));
      await page.getByTestId('nav-history').click();
      const hist = page.getByTestId('history');
      await expect(page.getByTestId('history-count')).toContainText('300 sessions');
      await check('History by folder');
      expect(await ringFindings(page, '.history'), where('History rings')).toEqual([]);
      for (const g of ['Date', 'Model', 'Branch', 'Folder']) {
        await hist.getByRole('button', { name: g, exact: true }).click();
        await check(`History by ${g.toLowerCase()}`);
      }
      await page.getByTestId('history-filter').fill('p95');
      const liveRow = hist.locator('.hrow-wrap', { hasText: 'Live elsewhere' }).first();
      await liveRow.locator('.hrow').click();
      await expect(liveRow.getByRole('group', { name: 'Confirm open' })).toBeVisible();
      await check('History mirror confirm');
      await liveRow.getByRole('button', { name: 'Cancel' }).click();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(hist).toHaveCount(0);

      if (!size.pane) return;

      // Every overlay draws over the pane: the native viewer steps aside for each.
      let mark = (await viewerLog(page)).length;

      // Settings, every section. Sounds shows the note on your own sound hooks (fixture hooks:
      // one wrapper script, one inline command), found again when the section opens.
      await page.evaluate(() => {
        window.__PR_MOCK__!.soundHooks.push(
          {
            event: 'Stop',
            command: '$HOME/.claude/sounds/play.sh stop',
            source: 'user',
            script: '$HOME/.claude/sounds/play.sh',
            guarded: false,
          },
          {
            event: 'Notification',
            command: 'afplay /System/Library/Sounds/Glass.aiff -v 0.4',
            source: 'project',
            guarded: false,
          },
        );
      });
      await page.keyboard.press('Meta+,');
      const dlg = page.getByRole('dialog', { name: 'Settings' });
      await expect(dlg).toBeVisible();
      mark = await expectViewerStepsAside(page, mark);
      for (const t of await dlg
        .getByRole('navigation', { name: 'Settings sections' })
        .getByRole('button')
        .allTextContents()) {
        await dlg
          .getByRole('navigation', { name: 'Settings sections' })
          .getByRole('button', { name: t, exact: true })
          .click();
        await check(`Settings > ${t}`, '.prefs');
        expect(await ringFindings(page, '.prefs__main'), where(`Settings > ${t} rings`)).toEqual(
          [],
        );
      }
      // Labs with the send gate on: found servers, gated tools, a rule and a skip-confirm entry.
      await page.evaluate(() => {
        const m = window.__PR_MOCK__!;
        m.messagingScan.servers = [
          {
            name: 'slack@claude-plugins-official',
            provider: 'slack',
            source: 'plugin',
            path: '/Users/alex/.claude/plugins/slack/.mcp.json',
            prefix: 'mcp__plugin_slack_slack__',
            gated: ['mcp__plugin_slack_slack__slack_send_message'],
          },
          {
            name: 'discord-community-and-release-announcements',
            provider: 'discord',
            source: 'project',
            path: '/Users/alex/code/atlas/.mcp.json',
            prefix: 'mcp__discord-community-and-release-announcements__',
            gated: ['mcp__discord-community-and-release-announcements__send_message'],
          },
        ];
      });
      await dlg
        .getByRole('navigation', { name: 'Settings sections' })
        .getByRole('button', { name: 'Labs', exact: true })
        .click();
      await dlg.getByTestId('labs-sendgate').check();
      await expect(dlg.getByTestId('labs-servers')).toBeVisible();
      await dlg.getByRole('radio', { name: 'Folder' }).check();
      await dlg.getByTestId('labs-allow-folder').fill('/Users/alex/code/atlas');
      await dlg.getByTestId('labs-allow-channel').fill('release-coordination-for-the-ledger');
      await dlg.getByTestId('labs-allow-add').click();
      await expect(dlg.getByTestId('labs-allow')).toBeVisible();
      await check('Settings > Labs, gate on', '.prefs');
      expect(await ringFindings(page, '.prefs__main'), where('Labs rings')).toEqual([]);
      await dlg.getByTestId('labs-sendgate').uncheck();

      // The bypass confirm over Settings > Permissions.
      await dlg
        .getByRole('navigation', { name: 'Settings sections' })
        .getByRole('button', { name: 'Permissions', exact: true })
        .click();
      await dlg.getByTestId('pm-default').selectOption('bypassPermissions');
      await expect(page.getByTestId('pm-bypass-confirm')).toBeVisible();
      await check('bypass confirm', '.pm-confirm');
      await page.getByTestId('pm-bypass-cancel').click();
      await expect(page.getByTestId('pm-bypass-confirm')).toHaveCount(0);
      // Settings search: results, then a chosen row with its flash ring.
      await page.keyboard.press('Meta+f');
      await page.keyboard.type('font');
      await expect(dlg.getByTestId('prefs-results')).toBeVisible();
      await check('Settings search results', '.prefs');
      expect(await ringFindings(page, '.prefs__side'), where('search rings')).toEqual([]);
      await dlg.locator('.pres').first().click();
      await expect(dlg.getByTestId('pf-flash')).toBeVisible();
      await check('Settings search flash', '.prefs');
      // A font picker over Settings.
      await dlg.getByTestId('font-family-chat').click();
      await expect(page.locator('.floating.flist')).toBeVisible();
      await check('font picker', '.floating.flist');
      expect(await ringFindings(page, '.floating.flist'), where('font picker rings')).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(page.locator('.floating.flist')).toHaveCount(0);
      // Esc clears the search, the next closes Settings.
      await page.keyboard.press('Escape');
      await expect(dlg.getByTestId('prefs-search')).toHaveValue('');
      await page.keyboard.press('Escape');
      await expect(dlg).toHaveCount(0);
      await expectViewerBack(page, mark);
      mark = (await viewerLog(page)).length;

      // Cmd+K.
      await page.keyboard.press('Meta+k');
      await expect(page.locator('.qs, [role="dialog"]').first()).toBeVisible();
      mark = await expectViewerStepsAside(page, mark);
      await check('quick switcher');
      // A query that finds a first message, with the closing search row.
      await page.keyboard.type('webhook');
      await expect(page.locator('[data-search-row]')).toBeVisible();
      await check('quick switcher with a query');
      await page.keyboard.press('Escape');
      await expectViewerBack(page, mark);
      mark = (await viewerLog(page)).length;

      // Search.
      await page.keyboard.press('Meta+Shift+f');
      mark = await expectViewerStepsAside(page, mark);
      await check('search');
      await page.keyboard.press('Escape');
      await expectViewerBack(page, mark);
      mark = (await viewerLog(page)).length;

      // A menu (the sidebar's + menu) and a picker (the reaction picker).
      await page.getByRole('button', { name: 'Create new' }).click();
      await expect(page.getByRole('menu')).toBeVisible();
      mark = await expectViewerStepsAside(page, mark);
      await check('new menu', '.floating');
      expect(await ringFindings(page, '.floating'), where('menu rings')).toEqual([]);
      await page.keyboard.press('Escape');
      await expectViewerBack(page, mark);
      mark = (await viewerLog(page)).length;

      await named.hover();
      await named.getByRole('button', { name: 'React' }).click();
      const picker = page.locator('.floating.picker');
      await expect(picker).toBeVisible();
      mark = await expectViewerStepsAside(page, mark);
      await check('emoji picker', '.floating.picker');
      expect(await ringFindings(page, '.floating.picker'), where('picker rings')).toEqual([]);
      await page.keyboard.press('Escape');
      await expectViewerBack(page, mark);
      mark = (await viewerLog(page)).length;

      // The model picker on the status strip.
      await page.getByTestId('model-chip').click();
      await expect(page.locator('.floating.mpick')).toBeVisible();
      mark = await expectViewerStepsAside(page, mark);
      await check('model picker', '.floating.mpick');
      expect(await ringFindings(page, '.floating.mpick'), where('model picker rings')).toEqual([]);
      await page.keyboard.press('Escape');
      await expectViewerBack(page, mark);
      mark = (await viewerLog(page)).length;

      // The permission mode picker, then a switch Claude disagreed with (its error note).
      await page.getByTestId('mode-chip').click();
      const modes = page.locator('.floating.mopick');
      await expect(modes).toBeVisible();
      mark = await expectViewerStepsAside(page, mark);
      await check('mode picker', '.floating.mopick');
      expect(await ringFindings(page, '.floating.mopick'), where('mode picker rings')).toEqual([]);
      await page.evaluate(() => (window.__PR_MOCK__!.modeCycle = { plan: 'default' }));
      await modes.getByRole('option', { name: /Auto/ }).click();
      await expect(page.getByTestId('mopick-switch')).toHaveAttribute('role', 'alert');
      await check('mode picker error', '.floating.mopick');
      await check('mode chip error', '.strip');
      await page.keyboard.press('Escape');
      await page.evaluate(() => (window.__PR_MOCK__!.modeCycle = 'cycle'));
      await expectViewerBack(page, mark);
      mark = (await viewerLog(page)).length;

      // Rename a session: the emoji picker with its Apple or Noto style choice.
      await page.locator('.side [data-dm]').first().click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Rename...' }).click();
      await check('session rename row', '.side');
      await page.getByTestId('sec-emoji-btn').click();
      const flavors = page.locator('.floating.picker');
      await expect(flavors.getByTestId('emoji-flavor-noto')).toBeVisible();
      mark = await expectViewerStepsAside(page, mark);
      await check('emoji picker with styles', '.floating.picker');
      expect(await ringFindings(page, '.floating.picker'), where('style picker rings')).toEqual([]);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expectViewerBack(page, mark);
      mark = (await viewerLog(page)).length;

      // A session's own chat font, from its sidebar menu.
      await page.locator('.side [data-dm]').first().click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Chat font...' }).click();
      await expect(page.locator('.floating.cfont')).toBeVisible();
      mark = await expectViewerStepsAside(page, mark);
      await check('chat font popover', '.floating.cfont');
      expect(await ringFindings(page, '.floating.cfont'), where('chat font rings')).toEqual([]);
      await page.keyboard.press('Escape');
      await expectViewerBack(page, mark);
      mark = (await viewerLog(page)).length;

      // Restart Patchroom while a session works: the dialog over the pane.
      await page.evaluate(() => {
        const m = window.__PR_MOCK__!;
        m.setStatus(m.sessions()[0].id, 'busy');
        m.menuRestart();
      });
      await expect(page.getByTestId('restart-dialog')).toBeVisible();
      mark = await expectViewerStepsAside(page, mark);
      await check('restart dialog', '.restart');
      expect(await ringFindings(page, '.restart'), where('restart rings')).toEqual([]);
      await page.getByTestId('restart-dialog').getByRole('button', { name: 'Cancel' }).click();
      await expectViewerBack(page, mark);
      await page.evaluate(() => {
        const m = window.__PR_MOCK__!;
        m.setStatus(m.sessions()[0].id, 'idle');
      });
      mark = (await viewerLog(page)).length;

      // The screenshot overlay: drag a box that covers part of the pane, then the note box.
      await page.getByTestId('shot-btn').click();
      const shot = page.getByTestId('shot');
      await expect(shot).toBeVisible();
      mark = await expectViewerStepsAside(page, mark);
      const vp = (await page.getByTestId('viewer').boundingBox())!;
      await page.mouse.move(vp.x - 120, vp.y + 80);
      await page.mouse.down();
      await page.mouse.move(vp.x + 80, vp.y + 220, { steps: 4 });
      await page.mouse.up();
      await expect(page.getByTestId('shot-note')).toBeVisible();
      await check('screenshot note', '.shot');
      await page.keyboard.press('Escape');
      await expect(shot).toHaveCount(0);
      await expectViewerBack(page, mark);

      // The pane's sign-in line, the hint line: in flow, no overlap.
      await page.evaluate(
        (u) => window.__PR_MOCK__!.viewerAccount(false, u),
        await page.evaluate(() => window.__PR_STORE__!.getSnapshot().viewer!.url),
      );
      await expect(page.getByTestId('viewer-signin')).toBeVisible();
      await page.getByTestId('viewer-browser').click();
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(page.getByTestId('hint')).toBeVisible();
      await expectNoOverlap(page);
    });
  }
}
