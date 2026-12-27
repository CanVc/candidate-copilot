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
  await page.reload(); await expect(page.getByText(/ne reprend pas un accès/)).toBeVisible(); await expect(page.locator('.answer-turn')).toHaveCount(0);
  await counts(local, 1, 1);
  await page.getByRole('button', { name: /nouvelle conversation vide/ }).click(); await expect(field(page)).toHaveValue(''); await expect(field(page)).toBeEditable(); await counts(local, 2, 1);
});

test('a corrupt capsule restores nothing; losing access forgets everything kept', async ({ local, page }) => {
  await start(local); await openWithAnswer(page); await field(page).fill('Brouillon');
  await page.evaluate(() => { const key = 'candidate-copilot.conversation'; const value = JSON.parse(sessionStorage.getItem(key)!); value.version = 0; sessionStorage.setItem(key, JSON.stringify(value)); });
  await page.reload(); await expect(page.getByText(/ne reprend pas un accès/)).toBeVisible(); expect(await stored(page)).toEqual({});
  await page.getByRole('button', { name: /nouvelle conversation vide/ }).click(); await expect(field(page)).toHaveValue(''); await field(page).fill('Autre brouillon');
  await page.route('**/api/conversations/*', route => route.fulfill({ status: 401, json: { error: 'conversation_unavailable' } }));
  await page.reload(); await expect(status(page)).toContainText('n’est pas accessible'); await expect(field(page)).toHaveValue(''); expect(await stored(page)).toEqual({});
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
