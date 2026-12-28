import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { catalogPreimage, normalizeCatalog } from '../../src/shared/public-catalog';
import { expect, test } from './local-fixture';
import { counts, fixtureDb, free, start, status, url } from './portfolio-entry-local';

const field = (page: Page) => page.getByRole('textbox'), send = (page: Page) => page.getByRole('button', { name: 'Envoyer' });
const library = (page: Page) => page.getByRole('dialog', { name: 'Ressources' }), open = (page: Page) => page.getByRole('button', { name: '+ Ressources' });
const tokens = (page: Page) => page.getByRole('list', { name: 'Projets choisis pour la prochaine question' });
const names = { collections: 'Fiction — Régie des collections', reserves: 'Fiction — Repérage en réserve', loans: 'Fiction — Prototype de suivi des prêts' };
const choice = (page: Page, name: string) => library(page).getByRole('button', { name: `Choisir ${name}` });
const ids = { [names.collections]: '7e8b6d54-a9cf-48f1-b89b-aaca94014999', [names.reserves]: '6154bf83-9880-410d-b129-a1be6930640e', [names.loans]: '20bfc3e1-83e7-4a90-bb0e-1a1a6d4cfade' };
async function enter(page: Page) { await page.goto(url); await free(page).click(); await expect(status(page)).toContainText('Aucune question envoyée'); }

test('keyboard: projects change one by one beside an untouched draft; the question carries exactly the chosen ones', async ({ local, page }) => {
  await start(local, true, 'projects'); await page.setViewportSize({ width: 1600, height: 800 });
  const posts: Array<{ question: string; selection: { resourceIds: string[] } }> = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/messages')) posts.push(request.postDataJSON()); });
  await enter(page); await expect(tokens(page)).toHaveCount(0);
  await field(page).fill('Un brouillon'); const before = await page.locator('.reading-pane').boundingBox();
  await open(page).focus(); await page.keyboard.press('Enter');
  await expect(library(page).getByRole('heading', { level: 3 })).toHaveText([names.loans, names.collections, names.reserves]);
  await expect(library(page)).toContainText('jamais mis en service'); await expect(page.locator('dialog:modal')).toHaveCount(0);
  expect(await page.locator('.reading-pane').boundingBox()).toEqual(before); // Nothing moves.
  for (const name of [names.reserves, names.loans]) { await choice(page, name).focus(); await page.keyboard.press('Space'); await expect(choice(page, name)).toBeFocused(); await expect(choice(page, name)).toHaveAttribute('aria-pressed', 'true'); }
  await expect(tokens(page).getByRole('listitem')).toHaveText([`${names.reserves}−`, `${names.loans}−`]);
  await choice(page, names.reserves).press('Enter'); await expect(tokens(page).getByRole('listitem')).toHaveText([`${names.loans}−`]); await choice(page, names.reserves).press('Enter');
  await expect(library(page)).toBeVisible(); await expect(field(page)).toHaveValue('Un brouillon'); expect(posts).toEqual([]);
  await page.keyboard.press('Escape'); await expect(library(page)).toHaveCount(0); await expect(open(page)).toBeFocused();
  await send(page).click(); await expect(page.locator('.answer-turn')).toHaveCount(1); await expect(tokens(page).getByRole('listitem')).toHaveCount(2); // Kept after the send.
  await expect(field(page)).toHaveValue('');
  await tokens(page).getByRole('button', { name: `Retirer ${names.loans}` }).press('Enter'); await expect(tokens(page).getByRole('button', { name: `Retirer ${names.reserves}` })).toBeFocused();
  await page.keyboard.press('Enter'); await expect(tokens(page)).toHaveCount(0); await expect(field(page)).toBeFocused();
  await page.keyboard.type('Une question générale ?'); await expect(send(page)).toBeEnabled(); await send(page).click(); await expect(page.locator('.answer-turn')).toHaveCount(2);
  expect(posts.map(({ question, selection }) => [question, selection.resourceIds])).toEqual([['Un brouillon', [ids[names.loans], ids[names.reserves]].sort()], ['Une question générale ?', []]]);
  await counts(local, 1, 2);
});
test('touch: every chosen project stays reachable in one scrolling row; a reload keeps them and their questions', async ({ local, page: base }) => {
  await start(local, true, 'projects');
  const page = await (await base.context().browser()!.newContext({ viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true })).newPage();
  await enter(page); await open(page).tap(); await expect(page.locator('dialog:modal')).toHaveCount(1);
  for (const name of Object.values(names)) await choice(page, name).tap();
  await library(page).getByRole('button', { name: 'Fermer' }).tap(); await expect(tokens(page).getByRole('listitem')).toHaveCount(3);
  const tops = await tokens(page).getByRole('listitem').evaluateAll(items => items.map(item => (item as unknown as { offsetTop: number }).offsetTop)); expect(new Set(tops).size).toBe(1);
  await field(page).fill('Une question ?'); await send(page).tap(); await expect(page.locator('.answer-turn')).toHaveCount(1);
  await page.reload(); await expect(page.locator('.answer-turn')).toHaveCount(1); await expect(tokens(page).getByRole('listitem')).toHaveText(Object.values(names).map(name => `${name}−`));
  for (const name of [names.loans, names.collections]) await tokens(page).getByRole('button', { name: `Retirer ${name}` }).tap();
  await expect(tokens(page).getByRole('listitem')).toHaveText([`${names.reserves}−`]);
  await page.context().close();
});
test('the list of projects says when it is empty or cannot be read, and loads again on request', async ({ local, page }) => {
  await start(local, true, 'projects'); await enter(page);
  await page.route('**/assets/resources-catalog.*', route => route.fulfill({ json: { catalogHash: 'x', payload: {} } }));
  await open(page).click(); await expect(library(page)).toContainText('n’a pas pu être chargée'); await expect(library(page).getByRole('button', { name: /^Choisir/ })).toHaveCount(0);
  await page.unroute('**/assets/resources-catalog.*'); await library(page).getByRole('button', { name: 'Charger à nouveau' }).press('Enter');
  await expect(library(page).getByRole('button', { name: /^Choisir/ })).toHaveCount(3); await expect(library(page).getByRole('region')).toBeFocused();
});
test('a catalog changed while projects are chosen: after « Vérifier à nouveau », an explicit send really leaves, under the new catalog', async ({ local, page }) => {
  await start(local, true, 'projects'); await enter(page); await open(page).click(); await choice(page, names.loans).click(); await page.keyboard.press('Escape');
  const hashes: string[] = []; page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/messages')) hashes.push(request.postDataJSON().selection.catalogHash); });
  await fixtureDb(local, 'replace-renamed-projects');
  await field(page).fill('Une question ?'); await send(page).click(); await expect(page.locator('.send-hint')).toHaveText('Catalogue modifié'); await expect(field(page)).toHaveValue('Une question ?');
  // Editing while the check is running changes nothing to what it establishes.
  let release!: () => void; const hold = new Promise<void>(r => { release = r; });
  await page.route('**/api/conversations/*', async route => { await hold; await route.continue(); });
  const reading = page.waitForRequest('**/api/conversations/*'); // The catalog identity has been read by then.
  await page.getByRole('button', { name: 'Vérifier à nouveau' }).click(); await reading; await field(page).fill('Une question modifiée ?'); release();
  await expect(send(page)).toBeEnabled(); await expect(tokens(page).getByRole('listitem')).toHaveCount(1); expect(hashes).toHaveLength(1);
  await send(page).click(); await expect(page.locator('.answer-turn')).toHaveCount(1); expect(new Set(hashes).size).toBe(2); await counts(local, 1, 1);
});
const past = (page: Page, turn: number) => page.locator('[data-turn]').nth(turn).getByRole('list', { name: 'Projets de cette question' });
test('each question keeps the projects it was sent with, whatever is chosen, renamed or reloaded afterwards', async ({ local, page }) => {
  await start(local, 'slow', 'projects'); await page.setViewportSize({ width: 360, height: 640 }); await enter(page);
  await open(page).click(); await choice(page, names.reserves).click(); await choice(page, names.collections).click(); await page.keyboard.press('Escape');
  const posts: unknown[] = []; page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/messages')) posts.push(request.postDataJSON()); });
  await field(page).fill('Une question ?'); await send(page).click(); await expect(page.locator('.waiting')).toBeVisible();
  const both = [names.reserves, names.collections]; // The recorded order: identifiers, not presses.
  await expect(past(page, 0).getByRole('listitem')).toHaveText(both); await expect(past(page, 0).getByRole('button')).toHaveCount(0);
  // The next question is prepared meanwhile; nothing of it reaches the one waiting.
  await field(page).fill('La suivante'); await tokens(page).getByRole('button', { name: `Retirer ${names.collections}` }).click(); await expect(send(page)).toBeDisabled();
  await expect(past(page, 0).getByRole('listitem')).toHaveText(both);
  await page.reload(); await expect(past(page, 0).getByRole('listitem')).toHaveText(both); // Also while it is still being processed.
  await expect(page.locator('.answer-turn')).toHaveCount(1, { timeout: 15_000 }); await expect(past(page, 0).getByRole('listitem')).toHaveText(both);
  await expect(page.locator('.saved-answer .question-projects + .answer-passage')).toHaveCount(1); // Inside the answer, right before its text.
  await expect(field(page)).toHaveValue('La suivante'); await expect(tokens(page).getByRole('listitem')).toHaveText([`${names.reserves}−`]);
  const tops = await past(page, 0).getByRole('listitem').evaluateAll(items => items.map(item => (item as unknown as { offsetTop: number }).offsetTop)); expect(tops[1]).toBeGreaterThan(tops[0]!); // Wrapped, all in view.
  await tokens(page).getByRole('button').click(); await expect(send(page)).toBeEnabled(); await send(page).click(); await expect(page.locator('.waiting')).toBeVisible();
  await expect(past(page, 1)).toHaveCount(0); await expect(page.locator('.answer-turn')).toHaveCount(2, { timeout: 15_000 }); await expect(past(page, 1)).toHaveCount(0); expect(posts).toHaveLength(2);
  await fixtureDb(local, 'replace-renamed-projects'); await page.reload(); await expect(page.locator('.answer-turn')).toHaveCount(2); await expect(past(page, 0).getByRole('listitem')).toHaveText(both);
});
test('« Réessayer » and ↻ keep the failed question’s projects while others are chosen; a withdrawn project refuses the retry', async ({ local, page }) => {
  await start(local, 'retry', 'projects'); await enter(page); const question = 'Une question exemple ?';
  const posts: Array<Record<string, unknown>> = []; page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/messages')) posts.push(request.postDataJSON()); });
  await open(page).click(); await choice(page, names.reserves).click(); await page.keyboard.press('Escape');
  await field(page).fill(question); await send(page).click(); const retry = page.getByRole('button', { name: `Réessayer : ${question}` }); await expect(retry).toHaveAttribute('aria-disabled', 'false');
  await open(page).click(); await choice(page, names.reserves).click(); await choice(page, names.loans).click(); await page.keyboard.press('Escape'); await field(page).fill('La suivante');
  await fixtureDb(local, 'replace-renamed-projects');
  await page.route('**/messages', async route => { expect((await route.fetch()).status()).toBe(200); await route.abort(); }, { times: 1 });
  await retry.click(); await expect(status(page)).toContainText('Résultat inconnu'); await expect(past(page, 1).getByRole('listitem')).toHaveText([names.reserves]);
  await page.reload(); await expect(page.locator('.answer-turn')).toHaveCount(2); // Its result had been recorded.
  for (const turn of [0, 1]) await expect(past(page, turn).getByRole('listitem')).toHaveText([names.reserves]);
  await expect(field(page)).toHaveValue('La suivante'); await expect(tokens(page).getByRole('button')).toHaveCount(1);
  // Never received this time: ↻ sends the same retry, still without any scope of its own.
  await page.route('**/messages', route => route.abort(), { times: 1 }); await expect(retry.first()).toHaveAttribute('aria-disabled', 'false'); await retry.first().click();
  await page.getByRole('button', { name: 'Obtenir la réponse' }).click(); await expect(page.locator('.answer-turn')).toHaveCount(3); await expect(past(page, 2).getByRole('listitem')).toHaveText([names.reserves]);
  expect(posts.slice(1)).toEqual([0, 1, 2].map(() => ({ requestId: expect.any(String), retryOfRequestId: posts[0]!.requestId }))); expect(posts[3]).toEqual(posts[2]);
  await fixtureDb(local, 'replace-fewer-projects'); await expect(retry.first()).toHaveAttribute('aria-disabled', 'false'); await retry.first().click();
  await expect(page.locator('.turn-notice')).toHaveText('Le réessai n’a pas été envoyé. Les documents ou projets de cette question ne sont plus disponibles.');
  await expect(page.locator('.answer-turn')).toHaveCount(3); await expect(field(page)).toHaveValue('La suivante'); await counts(local, 1, 3);
});
test('a withdrawn project stays visible and blocks the send until it is removed; a renamed one takes its new name', async ({ local, page }) => {
  await start(local, true, 'projects'); await enter(page); const posts: Array<{ selection: { resourceIds: string[] } }> = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/messages')) posts.push(request.postDataJSON()); });
  await open(page).click(); await choice(page, names.reserves).click(); await choice(page, names.loans).click(); await page.keyboard.press('Escape');
  await fixtureDb(local, 'replace-fewer-projects'); await field(page).fill('Une question ?'); await send(page).click(); await expect(page.locator('.send-hint')).toHaveText('Catalogue modifié');
  // A check that reads the new identity but not the conversation leaves nothing half known: the next one completes it.
  await page.route('**/api/conversations/*', route => route.abort(), { times: 1 }); await page.getByRole('button', { name: 'Vérifier à nouveau' }).click(); await expect(page.locator('.send-hint')).toHaveText('Envoi non vérifié');
  await page.getByRole('button', { name: 'Vérifier à nouveau' }).click();
  await expect(tokens(page).getByRole('listitem')).toHaveText([`Indisponible : ${names.reserves}−`, `${names.loans}−`]);
  await expect(page.locator('#project-guidance')).toHaveText('Un projet choisi n’est plus proposé. Retirez-le avant l’envoi.'); await expect(send(page)).toBeDisabled(); await expect(field(page)).toHaveValue('Une question ?'); expect(posts).toHaveLength(1);
  await page.reload(); await expect(page.locator('#project-guidance')).not.toBeEmpty(); await expect(send(page)).toBeDisabled(); await expect(tokens(page).getByRole('listitem')).toHaveCount(2); // Not forgotten by a reload either.
  await tokens(page).getByRole('button', { name: `Retirer ${names.reserves}` }).click(); await expect(page.locator('#project-guidance')).toBeEmpty();
  await send(page).click(); await expect(page.locator('.answer-turn')).toHaveCount(1); expect(posts.map(p => p.selection.resourceIds)).toEqual([[ids[names.loans], ids[names.reserves]].sort(), [ids[names.loans]]]);
  await fixtureDb(local, 'replace-renamed-projects'); await page.reload(); await expect(tokens(page).getByRole('listitem')).toHaveText([`${names.loans.replace('Fiction', 'Renommé')}−`]); await expect(past(page, 0).getByRole('listitem')).toHaveText([names.loans]);
});
test('a list being read while the catalog changes gives way to the new one', async ({ local, page }) => {
  await start(local, true, 'projects'); await page.setViewportSize({ width: 1600, height: 800 }); await enter(page);
  let release!: () => void, held = 0; const hold = new Promise<void>(r => { release = r; });
  await page.route('**/assets/resources-catalog.*', async route => { if (held++) await route.continue(); else { const response = await route.fetch(); await hold; await route.fulfill({ response }); } });
  await open(page).click(); await expect(library(page)).toContainText('Chargement des projets'); await expect.poll(() => held).toBe(1);
  await fixtureDb(local, 'replace-renamed-projects'); await field(page).fill('Une question ?'); await send(page).click(); await page.getByRole('button', { name: 'Vérifier à nouveau' }).click(); await expect(send(page)).toBeEnabled();
  release(); await expect(library(page).getByRole('heading', { level: 3 }).first()).toContainText('Renommé');
});
test('a reload keeps the projects’ order and position; a new visit, a lost access or unreadable storage keeps none', async ({ local, page }) => {
  await start(local, true, 'projects'); await page.setViewportSize({ width: 360, height: 640 }); await enter(page); await open(page).click();
  const order = [names.reserves, names.loans, names.collections]; for (const name of order) await choice(page, name).click(); await page.keyboard.press('Escape');
  const row = tokens(page), left = () => row.evaluate(node => Math.round((node as unknown as { scrollLeft: number }).scrollLeft)); await row.evaluate(node => { (node as unknown as { scrollLeft: number }).scrollLeft = 120; });
  await page.reload(); await expect(send(page)).toBeDisabled(); await expect(row.getByRole('listitem')).toHaveText(order.map(name => `${name}−`)); expect(await left()).toBe(120); await expect(status(page)).toContainText('Aucune question envoyée'); expect(await left()).toBe(120);
  const kept = await page.evaluate('Object.values(sessionStorage).join()') as string; expect(kept).toContain(ids[names.loans]); expect(kept).not.toContain('jamais mis en service'); // Names only, never the list.
  await page.route('**/api/conversations/*', route => route.fulfill({ status: 401, json: { error: 'conversation_unavailable' } })); await page.reload(); await expect(status(page)).toContainText('n’est plus accessible'); await expect(row).toHaveCount(0);
  await page.unroute('**/api/conversations/*'); await enter(page); await expect(row).toHaveCount(0);
  await open(page).click(); await choice(page, names.loans).click(); await page.keyboard.press('Escape'); await expect(row).toHaveCount(1); await enter(page); await expect(row).toHaveCount(0);
  await page.addInitScript('Storage.prototype.setItem = () => { throw new Error("denied"); }'); await enter(page); await open(page).click(); await choice(page, names.loans).click(); await expect(row).toHaveCount(1); await expect(page.getByText('Ce navigateur ne permet pas de garder')).toBeVisible();
  await page.reload(); await expect(page.locator('.composer')).toHaveCount(0); await expect(row).toHaveCount(0);
});
test('a question refused while the draft and the projects changed gives its text back only on request, and never the projects', async ({ local, page }) => {
  await start(local, true, 'projects'); await enter(page); await open(page).click(); await choice(page, names.reserves).click(); await page.keyboard.press('Escape');
  await fixtureDb(local, 'replace-renamed-projects'); let release!: () => void; const hold = new Promise<void>(r => { release = r; });
  await page.route('**/messages', async route => { await hold; await route.continue(); }, { times: 1 });
  await field(page).fill('Première ?'); await send(page).click(); await field(page).fill('Autre'); await tokens(page).getByRole('button').click(); await open(page).click(); await choice(page, names.loans).click(); await page.keyboard.press('Escape'); release();
  await expect(page.locator('.rejected')).toContainText('Première ?'); await expect(page.locator('[data-turn]')).toHaveCount(0); await expect(field(page)).toHaveValue('Autre'); await expect(tokens(page).getByRole('listitem')).toHaveText([`${names.loans}−`]);
  await page.reload(); await expect(page.locator('.rejected')).toContainText('Première ?'); await field(page).fill(''); await page.getByRole('button', { name: 'Restaurer la question' }).click();
  await expect(field(page)).toHaveValue('Première ?'); await expect(tokens(page).getByRole('button', { name: /^Retirer/ })).toHaveCount(1); await expect(tokens(page)).toContainText('Prototype');
});
for (const { width, height, mobile } of [{ width: 1600, height: 800, mobile: false }, { width: 900, height: 700, mobile: false }, { width: 360, height: 360, mobile: true }]) {
  test(`forty projects, all chosen, at ${width}×${height}: each stays reachable and removable, and the draft keeps its place`, async ({ local, page: base }) => {
    await start(local, true, 'projects'); // The real service; only the announced list is replaced, and nothing is sent.
    const page = await (await base.context().browser()!.newContext({ viewport: { width, height }, ...(mobile && { hasTouch: true, isMobile: true }) })).newPage();
    const catalogRevision = 'e'.repeat(40), resources = Array.from({ length: 40 }, (_, i) => ({ resourceId: `p${String(i).padStart(2, '0')}`, name: `${String(i).padStart(2, '0')} ${i % 5 ? 'Projet fictif' : 'Projet fictif au nom particulièrement long '.repeat(3).trim()}`, description: 'Description fictive.', documentIds: ['d'] }));
    const payload = normalizeCatalog({ version: 1, catalogRevision, resources, documents: [{ documentId: 'd', sourcePath: 'content/public/d.md' }] }), catalogHash = createHash('sha256').update(catalogPreimage(payload)).digest('hex');
    await page.route('**/api/health', route => route.fulfill({ json: { status: 'ok', catalogRevision, catalogHash, catalogAssetPath: `/assets/resources-catalog.${catalogHash}.json` } }));
    await page.route('**/assets/resources-catalog.*', route => route.fulfill({ json: { catalogHash, payload } }));
    await enter(page); await field(page).fill('Un brouillon'); const pane = page.locator('.reading-pane'), before = await pane.boundingBox();
    await open(page).press('Enter'); const choices = library(page).getByRole('button', { name: /^Choisir/ }); await expect(choices).toHaveCount(40); await expect(page.locator('dialog:modal')).toHaveCount(width === 1600 ? 0 : 1);
    expect(await pane.boundingBox()).toEqual(before);
    for (let i = 0; i < 40; i++) await choices.nth(i).press('Space');
    await page.keyboard.press('Escape'); await expect(tokens(page).getByRole('listitem')).toHaveCount(40); await expect(field(page)).toHaveValue('Un brouillon');
    const row = (await tokens(page).boundingBox())!, removes = tokens(page).getByRole('button', { name: /^Retirer/ });
    await removes.first().focus();
    for (let i = 0; i < 40; i++) { // The keyboard alone brings every one into view, in one row.
      await expect(removes.nth(i)).toBeFocused(); const box = (await removes.nth(i).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(row.x - 1); expect(box.x + box.width).toBeLessThanOrEqual(row.x + row.width + 1); expect(Math.abs(box.y - (row.y + 4))).toBeLessThan(8);
      await page.keyboard.press('Tab');
    }
    await expect(field(page)).toBeFocused(); await expect(send(page)).toBeInViewport();
    if (mobile) await removes.nth(39).tap(); else await removes.nth(39).click();
    await expect(removes).toHaveCount(39); await removes.first().focus(); for (let left = 38; left >= 0; left--) { await page.keyboard.press('Enter'); await expect(removes).toHaveCount(left); }
    await expect(tokens(page)).toHaveCount(0); await expect(field(page)).toBeFocused(); await expect(field(page)).toHaveValue('Un brouillon'); await counts(local, 1, 0); await page.context().close();
  });
}
test('sources and projects share one place: opening one closes the other', async ({ local, page }) => {
  await start(local, 'middle', true); await page.setViewportSize({ width: 1600, height: 800 }); await enter(page);
  await field(page).fill('Un passage ?'); await send(page).click(); await page.locator('.file-token').click();
  const sources = page.getByRole('dialog', { name: 'Sources du passage' }); await expect(sources).toBeVisible();
  await open(page).click(); await expect(library(page)).toContainText('Aucun projet n’est proposé'); await expect(sources).toHaveCount(0);
  await page.locator('.file-token').click(); await expect(sources).toBeVisible(); await expect(library(page)).toHaveCount(0);
});
