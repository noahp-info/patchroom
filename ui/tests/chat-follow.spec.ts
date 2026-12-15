import { expect, test, type Page } from '@playwright/test';
import { openChat } from './helpers';

/**
 * Following the newest message. Only the person's own input pauses it: content that grows,
 * rows that remeasure or a viewport that resizes never do. Sending from the composer jumps to
 * the latest unless Settings says "Stay where I am".
 */

type Win = Window & { __sawJump?: boolean };

const log = (page: Page, testId = 'chat-log') => page.getByTestId(testId);
const pill = (page: Page) => page.getByTestId('autoscroll').first();
const gap = (page: Page, testId = 'chat-log') =>
  log(page, testId).evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);

/** Record whether the Jump to latest pill ever renders from now on. */
async function watchJumpPill(page: Page) {
  await page.evaluate(() => {
    const w = window as Win;
    w.__sawJump = false;
    const check = () => {
      if (document.querySelector('[data-testid="jump-latest"]')) w.__sawJump = true;
    };
    new MutationObserver(check).observe(document.body, { subtree: true, childList: true });
  });
}
const sawJump = (page: Page) => page.evaluate(() => (window as Win).__sawJump);

/**
 * Push a row (or a new version of one), and the moment React has placed it, grow it by `px`
 * without a React render: an image decoding, a code block highlighting, a widget opening. The
 * pin that placed the row has a scroll event in flight, and it lands after the growth.
 */
async function pushThenGrow(
  page: Page,
  sid: string,
  item: { key: string; text: string; parentToolUseId?: string },
  px: number,
  testId = 'chat-log',
) {
  await page.evaluate(
    ({ sid, item, px, testId }) =>
      new Promise<void>((resolve) => {
        const root = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
        const grow = () => {
          const row = root.querySelector<HTMLElement>(`.msg[data-key="${item.key}"]`);
          const tail = item.text.split('\n').filter(Boolean).pop()!;
          if (!row || !row.textContent?.includes(tail)) return false;
          row.style.paddingBottom = `${px}px`;
          return true;
        };
        const mo = new MutationObserver(() => {
          if (grow()) {
            mo.disconnect();
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          }
        });
        mo.observe(root, { subtree: true, childList: true, characterData: true });
        // A paused log may not render a row below the view: then there is nothing to grow.
        setTimeout(() => {
          mo.disconnect();
          resolve();
        }, 1500);
        window.__PR_MOCK__!.pushItems(sid, [
          { key: item.key, ts: Date.now(), kind: 'assistant', text: item.text, ...item },
        ] as never);
      }),
    { sid, item, px, testId },
  );
}

const lines = (n: number, tag = 'Line') =>
  Array.from({ length: n }, (_, i) => `${tag} ${i + 1}`).join('\n\n');

async function wheelUp(page: Page, testId = 'chat-log') {
  const box = (await log(page, testId).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -900);
}

async function setAfterSend(page: Page, afterSend: 'latest' | 'stay') {
  await page.evaluate(
    (v) => window.__PR_STORE__!.setPrefs({ chat: { autoScroll: true, afterSend: v } }),
    afterSend,
  );
}

/** Mark hints seen, so the scroll-pause hint does not hold the one hint slot. */
async function seenHints(page: Page, ids: string[]) {
  await page.evaluate((seen) => window.__PR_STORE__!.setPrefs({ hints: { seen } }), ids);
}

async function send(page: Page, text: string) {
  const box = page.getByTestId('composer-input');
  await box.fill(text);
  await box.press('Enter');
}

test.describe('following the latest message', () => {
  test('a reply that grows by more than 100 px in one frame stays pinned', async ({ page }) => {
    const id = await openChat(page);
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2);
    await watchJumpPill(page);
    await pushThenGrow(page, id, { key: 'grow-1', text: lines(3, 'Streaming') }, 160);
    await page.waitForTimeout(150);
    await expect(pill(page)).toHaveAttribute('data-state', 'on');
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2);
    expect(await sawJump(page)).toBe(false);
  });

  test('many fast growths keep following', async ({ page }) => {
    const id = await openChat(page);
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2);
    await watchJumpPill(page);
    for (let i = 1; i <= 12; i++) {
      // The same reply streams longer, and a fresh tool row lands and opens under it.
      await pushThenGrow(page, id, { key: 'stream', text: lines(i * 2, 'Chunk') }, 40 + i * 12);
      await pushThenGrow(page, id, { key: `tool-${i}`, text: `Output ${i}\n\n${lines(2)}` }, 120);
    }
    await page.waitForTimeout(150);
    await expect(pill(page)).toHaveAttribute('data-state', 'on');
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2);
    expect(await sawJump(page)).toBe(false);
  });

  test('a wheel up pauses, growth then leaves the view alone, and scrolling down resumes', async ({
    page,
  }) => {
    const id = await openChat(page);
    await seenHints(page, ['scroll.paused']);
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2);
    await wheelUp(page);
    await expect(pill(page)).toHaveAttribute('data-state', 'paused');
    const top0 = await log(page).evaluate((el) => el.scrollTop);
    await pushThenGrow(page, id, { key: 'while-paused', text: lines(4) }, 200);
    await page.waitForTimeout(150);
    expect(Math.abs((await log(page).evaluate((el) => el.scrollTop)) - top0)).toBeLessThan(3);
    await expect(pill(page)).toHaveAttribute('data-state', 'paused');
    // Back down to the bottom by wheel: following resumes.
    for (let i = 0; i < 12 && (await gap(page)) > 2; i++) await page.mouse.wheel(0, 2000);
    await expect(pill(page)).toHaveAttribute('data-state', 'on');
    await pushThenGrow(page, id, { key: 'after-resume', text: lines(4) }, 150);
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2);
  });

  test('a shrinking viewport right after a pin does not pause', async ({ page }) => {
    // The working row and the status strip grow under the log just as a reply lands.
    const id = await openChat(page);
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2);
    await watchJumpPill(page);
    await page.evaluate(
      (sid) =>
        new Promise<void>((resolve) => {
          const root = document.querySelector<HTMLElement>('[data-testid="chat-log"]')!;
          const mo = new MutationObserver(() => {
            if (!root.querySelector('.msg[data-key="squeeze"]')) return;
            mo.disconnect();
            root.style.maxHeight = `${root.clientHeight - 120}px`;
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          });
          mo.observe(root, { subtree: true, childList: true });
          window.__PR_MOCK__!.pushItems(sid, [
            { key: 'squeeze', ts: Date.now(), kind: 'assistant', text: 'A reply lands.' },
          ]);
        }),
      id,
    );
    await page.waitForTimeout(150);
    await expect(pill(page)).toHaveAttribute('data-state', 'on');
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2);
    expect(await sawJump(page)).toBe(false);
  });

  test('a thread pane keeps following through growth', async ({ page }) => {
    const id = await openChat(page);
    const kids = Array.from({ length: 14 }, (_, i) => ({
      key: `kid-${i}`,
      ts: Date.now(),
      kind: 'assistant',
      text: `Finding ${i}\n\n${lines(3)}`,
      parentToolUseId: 'tu-sub',
    }));
    await page.evaluate(
      ({ sid, kids }) => {
        window.__PR_MOCK__!.pushItems(sid, kids as never);
        window.__PR_STORE__!.openThread({ sessionId: sid, toolUseId: 'tu-sub', title: 'race' });
      },
      { sid: id, kids },
    );
    const thread = 'thread-log';
    await expect(page.getByTestId('thread-pane')).toBeVisible();
    await expect.poll(() => gap(page, thread)).toBeLessThanOrEqual(2);
    for (let i = 0; i < 4; i++) {
      await pushThenGrow(
        page,
        id,
        { key: `kid-new-${i}`, text: `New finding ${i}`, parentToolUseId: 'tu-sub' },
        160,
        thread,
      );
    }
    await page.waitForTimeout(150);
    const tpill = page.getByTestId('thread-pane').getByTestId('autoscroll');
    await expect(tpill).toHaveAttribute('data-state', 'on');
    await expect.poll(() => gap(page, thread)).toBeLessThanOrEqual(2);
    // A wheel up in the thread pauses it; the main log keeps following.
    await wheelUp(page, thread);
    await expect(tpill).toHaveAttribute('data-state', 'paused');
    const mainPill = page.locator(
      '.logcol:has([data-testid="chat-log"]) [data-testid="autoscroll"]',
    );
    await expect(mainPill).toHaveAttribute('data-state', 'on');
  });
});

test.describe('after I send a message', () => {
  test('default: sending while paused jumps to the latest and follows again', async ({ page }) => {
    await openChat(page);
    await seenHints(page, ['scroll.paused']);
    await wheelUp(page);
    await expect(pill(page)).toHaveAttribute('data-state', 'paused');
    await send(page, 'hello from below');
    await expect(pill(page)).toHaveAttribute('data-state', 'on');
    await expect(page.locator('.msg', { hasText: 'hello from below' })).toBeInViewport();
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2);
  });

  test('"Stay where I am" leaves a paused view where it is', async ({ page }) => {
    await openChat(page);
    await seenHints(page, ['scroll.paused']);
    await setAfterSend(page, 'stay');
    await wheelUp(page);
    await expect(pill(page)).toHaveAttribute('data-state', 'paused');
    const top0 = await log(page).evaluate((el) => el.scrollTop);
    await send(page, 'stay put');
    await page.waitForTimeout(300);
    await expect(pill(page)).toHaveAttribute('data-state', 'paused');
    expect(Math.abs((await log(page).evaluate((el) => el.scrollTop)) - top0)).toBeLessThan(3);
    await expect(page.locator('[data-hint="send.jump"]')).toHaveCount(0);
  });

  test('sending from an old page loads the latest and lands on the new message', async ({
    page,
  }) => {
    const many = Array.from({ length: 700 }, (_, i) => ({
      key: `m-${i}`,
      ts: Date.now() - (700 - i) * 30_000,
      kind: 'assistant',
      text: `Message ${i}`,
    }));
    const id = await openChat(page, many);
    await seenHints(page, ['scroll.paused']);
    await page.evaluate((sid) => window.__PR_STORE__!.chat(sid).openAt('m-5'), id);
    await expect(page.locator('.msg[data-key="m-5"]')).toBeVisible();
    await expect(page.getByTestId('jump-latest')).toHaveText(/Back to latest messages/);
    await send(page, 'sent from the past');
    await expect(page.locator('.msg', { hasText: 'sent from the past' })).toBeInViewport();
    await expect(pill(page)).toHaveAttribute('data-state', 'on');
    await expect(page.getByTestId('jump-latest')).toHaveCount(0);
  });
});

test.describe('send jump: first-time hint', () => {
  const hint = (page: Page) => page.locator('[data-hint="send.jump"]');

  test('shows once after a send that moved the view, and its button opens the setting', async ({
    page,
  }) => {
    await openChat(page, undefined, 'mock&grid=100x30&persist');
    await seenHints(page, ['scroll.paused']);
    await wheelUp(page);
    await expect(pill(page)).toHaveAttribute('data-state', 'paused');
    await send(page, 'first jump');
    await expect(hint(page)).toBeVisible();
    await expect(hint(page)).toContainText('latest message');
    await hint(page).getByRole('button', { name: 'Change this' }).click();
    const row = page.locator('[data-setting="themes.aftersend"]');
    await expect(row).toBeInViewport();
    await expect(row.getByRole('radio', { name: 'Jump to latest' })).toBeChecked();
    await page.keyboard.press('Escape');
    // Once ever: another jump on send shows nothing.
    await wheelUp(page);
    await send(page, 'second jump');
    await expect(pill(page)).toHaveAttribute('data-state', 'on');
    await page.waitForTimeout(300);
    await expect(hint(page)).toHaveCount(0);
  });

  test('waits for another hint to leave, then shows', async ({ page }) => {
    await openChat(page);
    await seenHints(page, ['scroll.paused']);
    await page.evaluate(() => window.__PR_STORE__!.showHint('links.browser'));
    await expect(page.locator('[data-hint="links.browser"]')).toBeVisible();
    await wheelUp(page);
    await expect(pill(page)).toHaveAttribute('data-state', 'paused');
    await send(page, 'jump while another hint is up');
    await expect(pill(page)).toHaveAttribute('data-state', 'on');
    await page.waitForTimeout(200);
    await expect(hint(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'Dismiss hint' }).click();
    await expect(hint(page)).toBeVisible();
  });

  test('never shows when sending did not move the view', async ({ page }) => {
    await openChat(page);
    await expect.poll(() => gap(page)).toBeLessThanOrEqual(2);
    await send(page, 'already at the bottom');
    await expect(page.locator('.msg', { hasText: 'already at the bottom' })).toBeVisible();
    await page.waitForTimeout(400);
    await expect(hint(page)).toHaveCount(0);
  });

  test('replaces the scroll-pause hint, and stays gone after dismiss and reload', async ({
    page,
  }) => {
    const id = await openChat(page, undefined, 'mock&grid=100x30&persist');
    await wheelUp(page);
    await expect(page.locator('[data-hint="scroll.paused"]')).toBeVisible();
    await send(page, 'jump now');
    await expect(hint(page)).toBeVisible();
    await expect(page.locator('[data-hint="scroll.paused"]')).toHaveCount(0);
    await hint(page).getByRole('button', { name: 'Dismiss hint' }).click();
    await expect(hint(page)).toHaveCount(0);
    await page.reload();
    await page.waitForFunction(() => !!window.__PR_STORE__?.getSnapshot().prefs);
    await page.evaluate((sid) => window.__PR_STORE__!.openDm(sid), id);
    await page.evaluate((sid) => window.__PR_STORE__!.setView(sid, 'chat'), id);
    await expect(log(page)).toBeVisible();
    // The mock's session ended with the page: resume it so the composer takes text.
    await page.getByRole('button', { name: 'Resume', exact: true }).first().click();
    await expect(page.getByTestId('composer-input')).toBeEnabled();
    await expect
      .poll(() => page.evaluate(() => window.__PR_STORE__!.getSnapshot().prefs?.hints?.seen))
      .toContain('send.jump');
    await wheelUp(page);
    await send(page, 'after reload');
    await expect(pill(page)).toHaveAttribute('data-state', 'on');
    await page.waitForTimeout(300);
    await expect(hint(page)).toHaveCount(0);
  });
});
