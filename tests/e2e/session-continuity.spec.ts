import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Page } from '@playwright/test';
import { expect, test } from './local-fixture';
import { counts, fixtureDb, free, start, status, url } from './portfolio-entry-local';

const field = (page: Page) => page.getByRole('textbox'), send = (page: Page) => page.getByRole('button', { name: 'Envoyer' });
const stored = (page: Page) => page.evaluate(() => Object.fromEntries(Object.entries(sessionStorage))) as Promise<Record<string, string>>;
function countPosts(page: Page) {
  const seen = { creations: 0, messages: 0 };
  page.on('request', r => { if (r.method() === 'POST') { if (r.url().endsWith('/messages')) seen.messages++; else seen.creations++; } });
  return seen;
}
async function openWithAnswer(page: Page, question = 'Question fictive ?') {
  await page.goto(url); await free(page).click(); await field(page).fill(question); await send(page).click();
  await expect(page.locator('.answer-turn')).toHaveCount(1); await expect(send(page)).toBeDisabled(); // Empty draft.
}

test('a reload continues the conversation: transcript from the server, draft from the tab, nothing sent, no answer or token leaked into storage or address', async ({ local, page }) => {
  await start(local); const posts = countPosts(page);
  await openWithAnswer(page);
  const answer = await page.locator('.answer-passage > p').innerText();
  await field(page).fill('Brouillon <b>fictif</b>\nsur deux lignes');
  for (let i = 0; i < 2; i++) {
    await page.reload();
    await expect(page.locator('.answer-passage > p')).toHaveText(answer); await expect(page.locator('.sent-question')).toHaveText('Question fictive ?');
    await expect(field(page)).toHaveValue('Brouillon <b>fictif</b>\nsur deux lignes'); await expect(send(page)).toBeEnabled();
  }
  const storage = JSON.stringify(await stored(page));
  expect(storage).not.toContain(answer.slice(0, 20)); expect(storage).not.toContain('Question fictive');
  expect(page.url()).toBe(`${url}#conversation-locale`);
  expect(await page.evaluate(() => (globalThis as unknown as { localStorage: { length: number } }).localStorage.length)).toBe(0);
  expect(posts).toEqual({ creations: 1, messages: 1 }); await counts(local, 1, 1);
  await send(page).click(); await expect(page.locator('.answer-turn')).toHaveCount(2); await counts(local, 1, 2);
});

test('sends stay blocked until the reloaded conversation is read; a failed read offers « Vérifier à nouveau »', async ({ local, page }) => {
  await start(local); const posts = countPosts(page);
  await openWithAnswer(page); await field(page).fill('Brouillon');
  let release!: () => void; const hold = new Promise<void>(r => { release = r; });
  await page.route('**/api/conversations/*', async route => { await hold; await route.abort(); }, { times: 1 });
  await page.reload();
  await expect(status(page)).toContainText('Reprise de cette conversation'); await expect(field(page)).toHaveValue('Brouillon');
  await expect(field(page)).toBeEditable({ timeout: 1500 }); await field(page).fill('Brouillon corrigé', { timeout: 500 }); await expect(send(page)).toBeDisabled(); release();
  await expect(status(page)).toContainText('Impossible de vérifier'); await expect(send(page)).toBeDisabled();
  await page.getByRole('button', { name: 'Vérifier à nouveau' }).click();
  await expect(page.locator('.answer-turn')).toHaveCount(1); await expect(send(page)).toBeEnabled(); await expect(field(page)).toHaveValue('Brouillon corrigé');
  expect(posts).toEqual({ creations: 1, messages: 1 });
});

test('a reload while a question never reached the service keeps that exact question; only ↻ sends it, once', async ({ local, page }) => {
  await start(local); const posts = countPosts(page);
  await page.goto(url); await free(page).click(); await field(page).fill('  Question perdue ?  '); await expect(send(page)).toBeEnabled();
  let reached!: () => void; const pending = new Promise<void>(r => { reached = r; });
  await page.route('**/messages', () => { reached(); }, { times: 1 }); // Never answered, never delivered.
  await send(page).click(); await pending; await field(page).fill('Brouillon suivant');
  await page.reload();
  await expect(status(page)).toContainText('Résultat inconnu'); await expect(page.locator('.pending-turn')).toHaveCount(1);
  expect(await page.locator('.pending-turn .sent-question').textContent()).toBe('  Question perdue ?  ');
  await expect(send(page)).toBeDisabled(); await counts(local, 1, 0); expect(posts.messages).toBe(1);
  await page.getByRole('button', { name: 'Obtenir la réponse' }).click();
  await expect(page.locator('.answer-turn')).toHaveCount(1); await expect(page.locator('.pending-turn')).toHaveCount(0);
  expect(await page.locator('.answer-turn .sent-question').textContent()).toBe('  Question perdue ?  ');
  await expect(field(page)).toHaveValue('Brouillon suivant'); await counts(local, 1, 1); expect(posts.messages).toBe(2);
});

test('a saved result whose receipt was lost is read back once by a reload', async ({ local, page }) => {
  await start(local); const posts = countPosts(page);
  await page.goto(url); await free(page).click(); await field(page).fill('Question fictive ?'); await expect(send(page)).toBeEnabled();
  await page.route('**/messages', async route => { await route.fetch(); await route.abort(); });
  await send(page).click(); await field(page).fill('Brouillon'); await expect(status(page)).toContainText('Résultat inconnu');
  await page.reload();
  await expect(page.locator('.answer-turn')).toHaveCount(1); await expect(page.locator('.pending-turn')).toHaveCount(0);
  await expect(field(page)).toHaveValue('Brouillon'); await expect(send(page)).toBeEnabled();
  expect(posts.messages).toBe(1); await counts(local, 1, 1);
});

test('a reload while the question is processing shows it once and receives its answer without another POST', async ({ local, page }) => {
  await start(local, 'slow'); const posts = countPosts(page);
  await page.goto(url); await free(page).click(); await field(page).fill('Question lente ?'); await expect(send(page)).toBeEnabled();
  await send(page).click(); await field(page).fill('Brouillon'); await page.waitForTimeout(700);
  await page.reload();
  await expect(page.locator('.sent-question')).toHaveCount(1); await expect(page.locator('.waiting')).toBeVisible(); await expect(send(page)).toBeDisabled();
  await expect(page.locator('.answer-turn')).toHaveCount(1, { timeout: 12_000 }); await expect(page.locator('.sent-question')).toHaveCount(1);
  await expect(field(page)).toHaveValue('Brouillon'); await expect(send(page)).toBeEnabled();
  expect(posts.messages).toBe(1); await counts(local, 1, 1);
});

test('a question reported as not admitted survives the reload beside the draft; if the service did record it, the transcript wins', async ({ local, page }) => {
  await start(local);
  await page.goto(url); await free(page).click(); await field(page).fill('Question refusée'); await expect(send(page)).toBeEnabled();
  let release!: () => void, record = false; const hold = new Promise<void>(r => { release = r; });
  await page.route('**/messages', async route => {
    if (record) await route.fetch(); else await hold;
    await route.fulfill({ status: 409, json: { requestId: route.request().postDataJSON().requestId, error: { code: 'conversation_busy', message: 'Démo', retryable: false, retryMode: 'none' } } });
  });
  await send(page).click(); await field(page).fill('Brouillon plus récent'); release();
  await expect(page.locator('.rejected')).toContainText('Question refusée');
  await page.reload();
  await expect(page.locator('.rejected')).toContainText('Question refusée'); await expect(field(page)).toHaveValue('Brouillon plus récent'); await expect(page.locator('.answer-turn, .pending-turn')).toHaveCount(0);
  // The next refusal is false: the service recorded the question. After a reload, only its recorded turn remains.
  record = true; await page.getByRole('button', { name: /^Écarter l’essai précédent/ }).click(); await field(page).fill('Encore un brouillon');
  await expect(page.locator('.rejected, .answer-turn').first()).toBeVisible();
  await page.reload();
  await expect(page.locator('.answer-turn .sent-question')).toHaveText('Brouillon plus récent'); await expect(page.locator('.rejected')).toHaveCount(0);
  await expect(field(page)).toHaveValue('Encore un brouillon'); await counts(local, 1, 1);
});

for (const mode of ['blocked', 'full'] as const) test(`${mode} storage: the conversation works, says a reload cannot continue it, and a reload starts from an explicit entry`, async ({ local, page }) => {
  await start(local);
  await page.addInitScript(kind => {
    if (kind === 'blocked') Object.defineProperty(globalThis, 'sessionStorage', { get() { throw new Error('denied'); } });
    else Object.getPrototypeOf(sessionStorage).setItem = () => { throw new Error('quota'); };
  }, mode);
  await openWithAnswer(page); await expect(page.getByText(/ne permet pas de garder cette conversation/)).toBeVisible();
  await expect(page.locator('.conversation-id')).toBeVisible(); await expect(page.getByText(/Cet onglet garde/)).toHaveCount(0);
  await page.reload(); await expect(page.getByText(/ne reprend pas un accès/)).toBeVisible(); await expect(page.locator('.answer-turn')).toHaveCount(0);
  await counts(local, 1, 1);
  await page.getByRole('button', { name: /nouvelle conversation vide/ }).click(); await expect(field(page)).toHaveValue(''); await expect(field(page)).toBeEditable(); await counts(local, 2, 1);
});

test('a corrupt capsule restores nothing; losing access forgets everything kept', async ({ local, page }) => {
  await start(local); await openWithAnswer(page); await field(page).fill('Brouillon');
  await page.evaluate(() => (globalThis as unknown as EventTarget).addEventListener('pagehide', () => { // After the page's own last write.
    const key = 'candidate-copilot.conversation', value = JSON.parse(sessionStorage.getItem(key)!); value.version = 0; sessionStorage.setItem(key, JSON.stringify(value));
  }));
  await page.reload(); await expect(page.getByText(/ne reprend pas un accès/)).toBeVisible(); expect(await stored(page)).toEqual({});
  await page.getByRole('button', { name: /nouvelle conversation vide/ }).click(); await expect(field(page)).toHaveValue(''); await field(page).fill('Autre brouillon');
  await page.route('**/api/conversations/*', route => route.fulfill({ status: 401, json: { error: 'conversation_unavailable' } }));
  await page.reload(); await expect(status(page)).toContainText('n’est plus accessible'); await expect(field(page)).toHaveValue(''); expect(await stored(page)).toEqual({});
  await page.getByRole('link', { name: /Retour à l’entrée/ }).click(); await expect(free(page)).toBeVisible(); await counts(local, 2, 1);
});

// Real Chromium lifecycle, driven through the browser's own tab and session commands.
test('only a reload or a live return continues; duplicated, reopened, restored, opened and new visits start fresh', async ({ local }) => {
  test.setTimeout(60_000);
  await start(local);
  const extension = join(local.directory, 'extension'), profile = join(local.directory, 'profile');
  mkdirSync(extension); writeFileSync(join(extension, 'worker.js'), '');
  writeFileSync(join(extension, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'tabs', version: '1', permissions: ['tabs', 'sessions'], background: { service_worker: 'worker.js' } }));
  const open = (args: string[] = []) => chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true, env: local.browserEnvironment(),
    ignoreDefaultArgs: ['--disable-extensions', '--disable-back-forward-cache'], args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, ...args] });
  const fresh = async (page: Page) => {
    await expect(free(page)).toBeVisible(); await expect(page.locator('.answer-turn, .pending-turn')).toHaveCount(0);
    expect(await stored(page)).toEqual({}); expect(page.url()).toBe(url);
  };
  let context = await open();
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    // The extension API is only typed inside the browser.
    const command = (code: string) => worker.evaluate(source => (0, eval)(source) as Promise<unknown>, code);
    const page = await context.newPage(); await openWithAnswer(page); await field(page).fill('Brouillon');
    const continues = async () => { await expect(page.locator('.answer-turn')).toHaveCount(1); await expect(field(page)).toHaveValue('Brouillon'); await expect(send(page)).toBeEnabled(); };
    await page.reload(); await continues();
    await page.evaluate(() => (globalThis as unknown as { location: { reload(): void } }).location.reload()); await continues();

    let next = context.waitForEvent('page');
    await command(`chrome.tabs.query({ url: '${url}*' }).then(tabs => chrome.tabs.duplicate(tabs[0].id)).then(() => null)`);
    let tab = await next; await fresh(tab); await tab.reload(); await fresh(tab);
    // Reopening a closed tab that held its own conversation.
    await free(tab).click(); await field(tab).fill('Onglet fermé'); await expect(send(tab)).toBeEnabled(); await tab.close();
    next = context.waitForEvent('page'); await command('chrome.sessions.restore().then(() => null)'); tab = await next; await fresh(tab); await tab.close();
    // A tab opened by this page receives a copy of its storage.
    next = context.waitForEvent('page'); await page.evaluate(address => { (globalThis as unknown as { open(url: string): void }).open(address); }, `${url}#conversation-locale`);
    tab = await next; await fresh(tab); await tab.close();
    await continues(); await page.reload(); await continues(); // The original tab never lost anything.

    // The technical page does not end the visit while the browser keeps the page alive.
    const back = () => page.evaluate(() => { (globalThis as unknown as { history: { back(): void } }).history.back(); }); // goBack() waits for a load that a live page never repeats.
    await page.evaluate(() => { (globalThis as unknown as { alive: boolean }).alive = true; });
    await page.goto(`${url}?diagnostic`); await back(); await continues();
    expect(await page.evaluate(() => (globalThis as unknown as { alive?: boolean }).alive)).toBe(true); // Really the same live page.
    await page.reload(); await continues();
    // A new visit in the same tab replaces the conversation, even for the live page behind it.
    await page.goto(url); await fresh(page); await back(); await fresh(page);

    await openWithAnswer(page); await field(page).fill('Avant fermeture'); await context.close();
    context = await open(['--restore-last-session']);
    await expect.poll(() => context.pages().filter(p => p.url().startsWith(url)).length).toBeGreaterThan(0);
    for (const restored of context.pages().filter(p => p.url().startsWith(url))) await fresh(restored);
  } finally { await context.close(); }
});

test('the conversation’s own address opened again from the previous page is a new visit', async ({ local, page }) => {
  await start(local); await page.goto(`${url}?diagnostic`);
  await openWithAnswer(page); await field(page).fill('Ancien brouillon');
  await page.goBack(); await page.goto(`${url}#conversation-locale`); // Replaces the next history entry.
  await expect(free(page)).toBeVisible(); await expect(page.locator('.answer-turn')).toHaveCount(0); expect(await stored(page)).toEqual({});
});

test('a live page whose conversation was replaced starts fresh and leaves the newer conversation alone', async ({ local, page }) => {
  await start(local); await openWithAnswer(page); await field(page).fill('Brouillon');
  const newer = await page.evaluate(() => {
    const key = 'candidate-copilot.conversation', target = globalThis as unknown as EventTarget;
    target.dispatchEvent(new Event('pagehide'));
    const value = JSON.parse(sessionStorage.getItem(key)!); value.access.conversationId = crypto.randomUUID(); value.pending = null; value.rejected = null;
    const raw = JSON.stringify(value); sessionStorage.setItem(key, raw);
    target.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    return raw;
  });
  await expect(free(page)).toBeVisible(); await expect(page.locator('.answer-turn')).toHaveCount(0);
  expect(await stored(page)).toEqual({ 'candidate-copilot.conversation': newer });
});

test('the page the browser kept alive resumes an interrupted wait without sending anything', async ({ local, page }) => {
  await start(local, 'slow'); const posts = countPosts(page);
  await page.goto(url); await free(page).click(); await field(page).fill('Question lente ?'); await expect(send(page)).toBeEnabled();
  await send(page).click(); await field(page).fill('Brouillon'); await page.waitForTimeout(700);
  await page.evaluate(() => {
    const target = globalThis as unknown as EventTarget;
    target.dispatchEvent(new Event('pagehide')); target.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  });
  await expect(page.locator('.answer-turn')).toHaveCount(1, { timeout: 12_000 }); await expect(field(page)).toHaveValue('Brouillon'); await expect(send(page)).toBeEnabled();
  expect(posts.messages).toBe(1); await fixtureDb(local, 'counts');
});

const paneTop = (page: Page, selector: string) => page.locator(selector).evaluate(el => {
  const node = el as unknown as { getBoundingClientRect(): { top: number }; closest(s: string): { getBoundingClientRect(): { top: number } } };
  return node.getBoundingClientRect().top - node.closest('.reading-pane').getBoundingClientRect().top;
});
const scrollPane = (page: Page, top: number) => page.locator('.reading-pane').evaluate((el, value) => { (el as unknown as { scrollTop: number }).scrollTop = value; }, top);
const paneScroll = (page: Page) => page.locator('.reading-pane').evaluate(el => (el as unknown as { scrollTop: number }).scrollTop);
async function twoAnswers(page: Page) {
  await openWithAnswer(page, 'Un passage ?'); await field(page).fill('  Un deuxième passage ?  '); await send(page).click(); await expect(page.locator('.answer-turn')).toHaveCount(2);
}

test('a reload while editing restores the guide, the reading position, the caret and the scrolled draft', async ({ local, page }) => {
  await start(local, 'shortMiddle'); await page.setViewportSize({ width: 900, height: 560 });
  await page.goto(url); await free(page).click(); await field(page).fill('Un passage ?'); await send(page).click(); await expect(page.locator('.answer-turn')).toHaveCount(1);
  await page.locator('details.guide summary').click();
  await field(page).fill('Ligne de brouillon\n'.repeat(30));
  await field(page).evaluate(el => { const area = el as unknown as { setSelectionRange(a: number, b: number): void; scrollTop: number; focus(): void }; area.focus(); area.setSelectionRange(25, 31); area.scrollTop = 60; });
  await scrollPane(page, 240); const before = await paneTop(page, '.answer-turn'), scroll = await paneScroll(page); expect(scroll).toBe(240);
  for (let i = 0; i < 2; i++) {
    await page.reload(); await expect(page.locator('.answer-turn')).toHaveCount(1);
    await expect.poll(() => paneScroll(page)).toBe(scroll); expect(Math.abs(await paneTop(page, '.answer-turn') - before)).toBeLessThan(1);
    await expect(page.locator('details.guide')).not.toHaveAttribute('open'); await expect(field(page)).toBeFocused();
    expect(await field(page).evaluate(el => { const area = el as unknown as { selectionStart: number; selectionEnd: number; scrollTop: number }; return [area.selectionStart, area.selectionEnd, area.scrollTop]; })).toEqual([25, 31, 60]);
  }
});

for (const width of [1600, 390]) test(`a reload while inspecting sources reopens them at ${width}px with their rows and focus, from the saved answer only`, async ({ local, page }) => {
  await start(local, 'middle'); await page.setViewportSize({ width, height: 700 }); const posts = countPosts(page);
  await twoAnswers(page);
  const citation = page.locator('.answer-turn').first().locator(width === 390 ? '.file-count' : '.file-token');
  await citation.click(); const viewer = page.getByRole('dialog', { name: 'Sources du passage' }); await expect(viewer).toBeVisible();
  const excerpt = await viewer.locator('blockquote').first().innerText(); await viewer.getByRole('button', { name: 'Fermer' }).focus();
  await viewer.locator('.viewer-files').evaluate(el => { (el as unknown as { scrollTop: number }).scrollTop = 40; });
  const pane = await paneScroll(page), rows = await viewer.locator('.viewer-files').evaluate(el => (el as unknown as { scrollTop: number }).scrollTop);
  await page.reload();
  await expect(viewer).toBeVisible(); await expect(viewer.locator('blockquote').first()).toHaveText(excerpt); await expect(viewer.getByRole('button', { name: 'Fermer' })).toBeFocused();
  await expect(page.locator('dialog:modal')).toHaveCount(width === 390 ? 1 : 0);
  expect(await viewer.locator('.viewer-files').evaluate(el => (el as unknown as { scrollTop: number }).scrollTop)).toBe(rows); expect(Math.abs(await paneScroll(page) - pane)).toBeLessThan(2);
  expect(JSON.stringify(await stored(page))).not.toContain(excerpt.slice(0, 40));
  await page.keyboard.press('Escape'); await expect(viewer).toHaveCount(0); await expect(citation).toBeFocused();
  await page.reload(); await expect(page.locator('.answer-turn')).toHaveCount(2); await expect(viewer).toHaveCount(0); await expect(citation).toBeFocused();
  expect(posts.messages).toBe(2);
});

test('references that no longer exist fall back to the question, never to the end or to a cached text', async ({ local, page }) => {
  await start(local, 'middle'); await page.setViewportSize({ width: 900, height: 500 }); await twoAnswers(page);
  const change = (change: string) => page.evaluate(source => {
    const target = globalThis as unknown as EventTarget;
    // After the page wrote its own view while leaving.
    target.addEventListener('pagehide', () => {
      const key = 'candidate-copilot.conversation', value = JSON.parse(sessionStorage.getItem(key)!), turn = value.view.anchor?.turn ?? '';
      if (source === 'block') { value.view.anchor = { turn: value.view.sources.turn, block: 'disparu', offset: 0 }; value.view.sources.block = 'disparu'; }
      else { value.view.anchor = { turn: `${turn}-disparu`, block: null, offset: 0 }; value.view.focus = { control: 'retry', turn: 'disparu' }; value.view.sources = null; }
      sessionStorage.setItem(key, JSON.stringify(value));
    });
  }, change);
  await page.locator('.answer-turn').first().locator('.file-token').click(); await expect(page.getByRole('dialog')).toBeVisible();
  await change('block'); await page.reload(); await expect(page.locator('.answer-turn')).toHaveCount(2);
  await expect(page.getByRole('dialog')).toHaveCount(0); await expect.poll(async () => Math.abs(await paneTop(page, '.turn-focus >> nth=0'))).toBeLessThan(2);
  await change('turn'); await page.reload(); await expect(page.locator('.answer-turn')).toHaveCount(2); await expect.poll(() => paneScroll(page)).toBe(0);
  expect(await page.evaluate(() => (globalThis as unknown as { document: { activeElement: { tagName: string } } }).document.activeElement.tagName)).toBe('BODY');
});

test('an answer that arrives after a reload changes neither the draft, the caret nor the place being read; a failed read stops the observation', async ({ local, page }) => {
  await start(local, 'slow'); await page.setViewportSize({ width: 900, height: 500 }); const posts = countPosts(page);
  await page.goto(url); await free(page).click(); await field(page).fill('Première ?'); await expect(send(page)).toBeEnabled(); await send(page).click();
  await expect(page.locator('.answer-turn')).toHaveCount(1, { timeout: 8000 });
  await field(page).fill('Deuxième ?'); await expect(send(page)).toBeEnabled(); await send(page).click(); await page.waitForTimeout(500);
  await scrollPane(page, 60); await page.reload(); await expect(page.locator('.waiting')).toBeVisible();
  await field(page).fill('Brouillon en cours'); await field(page).press('Home'); await field(page).press('ArrowRight');
  await expect(page.locator('.answer-turn')).toHaveCount(2, { timeout: 12_000 });
  expect(await paneScroll(page)).toBe(60); await expect(field(page)).toBeFocused(); await expect(field(page)).toHaveValue('Brouillon en cours');
  expect(await field(page).evaluate(el => (el as unknown as { selectionStart: number }).selectionStart)).toBe(1);
  expect(posts.messages).toBe(2); await counts(local, 1, 2);
  // A third question is processing; the observation's next read fails.
  await field(page).fill('Troisième ?'); await expect(send(page)).toBeEnabled(); await send(page).click(); await page.waitForTimeout(500); await page.reload();
  await expect(page.locator('.waiting')).toBeVisible();
  let reads = 0; await page.route('**/api/conversations/*', route => { reads++; return route.abort(); });
  await expect(page.getByRole('button', { name: 'Obtenir la réponse' })).toBeVisible({ timeout: 8000 }); await page.waitForTimeout(3500); expect(reads).toBe(1);
  await page.unroute('**/api/conversations/*'); await page.getByRole('button', { name: 'Obtenir la réponse' }).click();
  await expect(page.locator('.answer-turn')).toHaveCount(3, { timeout: 8000 }); await counts(local, 1, 3);
});

test('sources reopened after a reload never take the focus of a visitor who is writing', async ({ local, page }) => {
  await start(local, 'middle'); await page.setViewportSize({ width: 1600, height: 700 });
  await openWithAnswer(page, 'Un passage ?'); const viewer = page.getByRole('dialog', { name: 'Sources du passage' });
  await page.locator('.file-token').click(); await expect(viewer).toBeVisible(); await field(page).click(); await page.keyboard.type('Bonjour');
  await page.reload(); await expect(viewer).toBeVisible(); await expect(field(page)).toBeFocused();
  await page.keyboard.type(' le monde'); await expect(field(page)).toHaveValue('Bonjour le monde');
  // On a small screen, the sheet that was open stays closed if the visitor started writing meanwhile.
  await page.setViewportSize({ width: 390, height: 700 }); await expect(page.locator('dialog:modal')).toHaveCount(1); await viewer.getByRole('button', { name: 'Fermer' }).focus();
  let release!: () => void; const hold = new Promise<void>(r => { release = r; });
  await page.route('**/api/conversations/*', async route => { await hold; await route.continue(); }, { times: 1 });
  await page.reload(); await field(page).click(); await page.keyboard.press('End'); await page.keyboard.type(' abc'); release();
  await expect(page.locator('.answer-turn')).toHaveCount(1); await page.keyboard.type(' def gh');
  await expect(field(page)).toHaveValue('Bonjour le monde abc def gh'); await expect(viewer).toHaveCount(0);
});

test('publishing projects and renaming documents changes neither the saved answers nor their sources', async ({ local, page }) => {
  await start(local, 'middle'); await openWithAnswer(page);
  let transcript: unknown[] | undefined;
  await page.route('**/api/conversations/*', async route => { const response = await route.fetch(); transcript = (await response.json() as { transcript: unknown[] }).transcript; await route.fulfill({ response }).catch(() => {}); });
  const reread = async () => { transcript = undefined; await page.reload(); await expect(page.locator('.answer-turn')).toHaveCount(1); return transcript; };
  const before = await reread(); expect(before).toHaveLength(1); expect(JSON.stringify(before)).toContain('sourceExcerptId');
  await fixtureDb(local, 'replace-projects');
  expect(await reread()).toEqual(before);
});
