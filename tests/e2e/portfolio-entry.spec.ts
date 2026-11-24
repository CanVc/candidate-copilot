import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import type { Page } from '@playwright/test';
import { assembleValidatedArtifacts } from '../../tools/public-content/build';
import type { PublicChunk, PublicSearchArtifacts } from '../../src/shared/public-evidence';
import { chunkDocument } from '../../tools/public-content/chunk';
import { test, expect, type LocalFixture } from './local-fixture';
import { validateConversationResult, type ConversationResult, type SourceExcerpt } from '../../src/shared/conversation-result';
import type { ConversationView, CreatedConversation } from '../../src/shared/conversation';

const root = fileURLToPath(new URL('../../', import.meta.url));
const url = 'http://127.0.0.1:5173/';
const fixtureDb = (local: LocalFixture, action: string) => local.completed(local.startCommand(process.execPath, ['tests/e2e/portfolio-entry-db.mjs', action]));
const atCapEpoch = 1_795_533_510_000;
type AtCapComposition = { missingOnRecover: boolean };
async function start(local: LocalFixture, simulated: boolean | 'middle' | 'failed' | 'short' | 'shortMiddle' | 'interrupted' | 'slow' | 'detachedInterrupted' | 'conditionalMissingProcessor' | AtCapComposition = true, published = true) {
  for (const file of ['tests/e2e/portfolio-entry-db.mjs', 'tests/e2e/portfolio-entry-worker.ts',
    ...['build.ts', 'chunk.ts', 'markdown-blocks.ts', 'policy.json', 'publish.ts', 'validate.ts'].map(name => `tools/public-content/${name}`),
    ...['mission-regie-collections.md', 'projet-prototype-prets.md', 'projet-reperage-reserves.md'].map(name => `content/public/${name}`)]) {
    cpSync(join(root, file), join(local.project, file), { recursive: true });
  }
  if (simulated) {
    const entry = 'tests/e2e/portfolio-entry-runtime.ts';
    writeFileSync(join(local.project, entry), typeof simulated === 'object'
      ? `import { explicitRecoveryAtCap } from './portfolio-entry-worker.ts';\nexport default explicitRecoveryAtCap(${atCapEpoch}, ${simulated.missingOnRecover});`
      : `export { ${simulated === true ? 'default' : `${simulated} as default`} } from './portfolio-entry-worker.ts';`);
    const config = join(local.project, 'wrangler.jsonc');
    writeFileSync(config, readFileSync(config, 'utf8').replace('src/worker/index.ts', entry));
  }
  await local.completed(local.startCommand(process.execPath, ['scripts/local-d1.mjs', 'init']));
  if (published) await fixtureDb(local, 'seed');
  await local.ready(local.start('dev:worker'), `${url.replace('5173', '8787')}api/health`);
  await local.ready(local.start('dev:frontend'), url);
}
async function counts(local: LocalFixture, conversations: number, messages: number) {
  const output = await fixtureDb(local, 'counts');
  expect(JSON.parse(output.trim().split('\n').at(-1)!)).toEqual({ conversations, creations: conversations, messages, answers: messages });
}
const free = (page: Page) => page.getByRole('button', { name: /^Entrée libre/ });
const status = (page: Page) => page.getByRole('status');
function countCaptures(page: Page) {
  return page.evaluateHandle(() => {
    const uuid = crypto.randomUUID; let calls = 0;
    crypto.randomUUID = () => { calls++; return uuid.call(crypto); };
    return () => calls;
  });
}
async function composerControlsFit(page: Page) {
  const form = page.locator('.composer'), bounds = (await form.boundingBox())!;
  const height = page.viewportSize()!.height;
  const { left, innerWidth, top, innerHeight } = await form.evaluate(el => {
    const form = el as unknown as { clientLeft: number; clientWidth: number; clientTop: number; clientHeight: number };
    return { left: form.clientLeft, innerWidth: form.clientWidth, top: form.clientTop, innerHeight: form.clientHeight };
  });
  const reading = (await page.locator('.reading-pane').boundingBox())!;
  expect(reading.height).toBeGreaterThan(height * .30);
  expect(bounds.y).toBeGreaterThanOrEqual(reading.y + reading.height);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(height);
  for (const control of [form.getByRole('textbox'), form.locator('#count'), ...await form.getByRole('button').all(), ...await form.locator('#input-guidance').all()]) {
    const box = (await control.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(bounds.x + left);
    expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + left + innerWidth + 0.5);
    expect(box.y).toBeGreaterThanOrEqual(bounds.y + top);
    expect(box.y + box.height, `${control}: ${JSON.stringify({ box, bounds, innerHeight })}`).toBeLessThanOrEqual(bounds.y + top + innerHeight + 0.5);
  }
}
async function canonical(page: Page, creation: CreatedConversation, expectedQuestion: string, receipt: ConversationResult) {
  const response = await page.request.get(`${url}api/conversations/${creation.conversationId}`, { maxRedirects: 0, headers: { Authorization: `Bearer ${creation.sessionToken}` } });
  expect(response.status()).toBe(200);
  const view = await response.json() as ConversationView;
  expect(view.transcript.length).toBe(1);
  const [turn] = view.transcript;
  expect(turn?.question).toBe(expectedQuestion);
  expect(turn?.status).toBe('completed');
  expect(turn?.submittedScope.mode).toBe('global_public');
  expect(turn?.submittedScope.eligibleDocumentIds.length).toBe(3);
  expect(turn?.result?.status).toBe(receipt.status);
  expect(turn?.result).toEqual(receipt);
}

const focusAnchor = (row: ReturnType<Page['locator']>) => row.locator('..');
async function expectVisibleRecoveryFocus(row: ReturnType<Page['locator']>) {
  const anchor = focusAnchor(row);
  await expect(anchor).toBeFocused();
  await expect(anchor).toBeInViewport();
  expect(await anchor.evaluate(el => {
    const node = el as unknown as { matches: (selector: string) => boolean; ownerDocument: { defaultView: {
      getComputedStyle: (element: unknown) => { clipPath: string; outlineStyle: string; outlineWidth: string };
    } } };
    const style = node.ownerDocument.defaultView.getComputedStyle(el);
    return node.matches(':focus-visible') && style.clipPath === 'none' && style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
  })).toBe(true);
}
const readingTop = (page: Page) => page.locator('.reading-pane').evaluate(el => (el as unknown as { scrollTop: number }).scrollTop);

// The counters below begin after explicit empty entry and its scope reads.
for (const scenario of ['late terminal', 'absent', 'interleaved admission', 'stale absent', 'catalog disagreement', 'stale with interposed result', 'malformed health', 'health vs conditional 409', 'access loss', 'second cut'] as const) test(`manual verification: ${scenario}`, async ({ local, page }) => {
  await start(local);
  if (scenario === 'stale absent') await page.route('**/api/health', async route => {
    // Project only the earlier client catalog. Verification reads the real current identity.
    const response = await route.fetch(), hash = 'a'.repeat(64);
    return route.fulfill({ response, json: { ...await response.json(), catalogHash: hash, catalogAssetPath: `/assets/resources-catalog.${hash}.json` } });
  }, { times: 1 });
  await page.goto(url);
  const creation = page.waitForResponse(r => r.status() === 201); await free(page).click();
  const access = await (await creation).json() as CreatedConversation, path = `${url}api/conversations/${access.conversationId}`;
  const auth = { Authorization: `Bearer ${access.sessionToken}` };
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer', exact: true });
  const verify = page.getByRole('button', { name: 'Obtenir la réponse', exact: true });
  const original = '  Essai fictif ?  ', draft = 'Mon prochain brouillon';
  await expect(field).toBeEditable(); await field.fill(original); await expect(send).toBeEnabled();
  const captures = await countCaptures(page);
  let reads = 0, health = 0, creations = 0, release!: () => void, committed!: () => void;
  const hold = new Promise<void>(r => { release = r; }), ready = new Promise<void>(r => { committed = r; });
  let releasePost!: () => void, releaseRead!: () => void, postSeen!: () => void;
  const waitingPost = new Promise<void>(r => { postSeen = r; });
  const holdPost = new Promise<void>(r => { releasePost = r; }), holdRead = new Promise<void>(r => { releaseRead = r; });
  const interleaved = 'Question fictive admise entre les deux requêtes';
  let middle: ConversationResult | undefined, interposed: ConversationView | undefined;
  const changedCatalog = { catalogRevision: 'b'.repeat(40), catalogHash: 'a'.repeat(64) };
  const verificationOrder: string[] = [];
  const bodies: string[] = [], actions: Array<string | undefined> = [];
  await page.route('**/messages', async route => {
    bodies.push(route.request().postData()!); actions.push(route.request().headers()['x-submission-action']);
    if (bodies.length > 1) {
      if (scenario === 'health vs conditional 409') {
        const { requestId, selection } = route.request().postDataJSON();
        return route.fulfill({ status: 409, json: { requestId, catalogHash: selection.catalogHash, catalogRevision: 'c'.repeat(40),
          error: { code: 'catalog_stale', message: 'Catalogue fictif', retryable: false, retryMode: 'none' } } });
      }
      if (scenario === 'absent' || scenario === 'interleaved admission') { postSeen(); await holdPost; }
      if (scenario === 'interleaved admission') {
        const earlier = await page.request.post(`${path}/messages`, { headers: auth, data: { ...route.request().postDataJSON(), requestId: 'fiction-interleaved', question: interleaved } });
        expect(earlier.status()).toBe(200); middle = await earlier.json() as ConversationResult;
      }
      if (scenario !== 'second cut') return route.continue();
      const receipt = await route.fetch(); expect(receipt.status()).toBe(200);
      return route.fulfill({ status: 502, body: '' });
    }
    if (scenario === 'late terminal') {
      const receipt = await route.fetch(); expect(receipt.status()).toBe(200); committed(); await hold;
      return route.fulfill({ response: receipt });
    }
    committed(); return route.fulfill({ status: 502, body: 'Réponse indisponible' });
  });
  await page.route('**/api/conversations/*', async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    reads++; verificationOrder.push('transcript');
    if ((scenario === 'interleaved admission' || scenario === 'stale with interposed result') && reads === 2) await holdRead;
    if (scenario === 'access loss' && reads === 1) return route.fulfill({ status: 503, body: '' });
    if (scenario === 'access loss' && reads === 2) return route.fulfill({ status: 401, json: { error: 'conversation_unavailable' } });
    return route.continue();
  });
  await page.route('**/api/health', async route => {
    health++; verificationOrder.push('health');
    if (scenario === 'malformed health') return route.fulfill({ status: 503, json: { status: 'unavailable', extra: true } });
    if (scenario === 'stale with interposed result') {
      // Project only health B; the driver's intervening terminal is real under A.
      const result = await page.request.post(`${path}/messages`, { headers: { ...auth, 'Content-Type': 'application/json' }, data: bodies[0]! });
      expect(result.status()).toBe(200); middle = await result.json() as ConversationResult;
      interposed = await (await page.request.get(path, { headers: auth })).json() as ConversationView;
      expect(interposed.admission).toEqual({ available: true });
      expect(interposed.transcript.map(row => row.status)).toEqual(['completed']);
      return route.fulfill({ json: { status: 'ok', ...changedCatalog,
        catalogAssetPath: `/assets/resources-catalog.${changedCatalog.catalogHash}.json` } });
    }
    if (scenario !== 'catalog disagreement') return route.continue();
    const response = await route.fetch(), body = await response.json();
    const catalogRevision = 'c'.repeat(40); expect(body.catalogRevision).not.toBe(catalogRevision);
    return route.fulfill({ response, json: { ...body, catalogRevision } });
  });
  page.on('request', req => { if (req.method() === 'POST' && req.url().endsWith('/api/conversations')) creations++; });
  if (scenario === 'late terminal') {
    await page.clock.install();
    // This receiver ignores cancellation, so we can witness the late 200 in the browser,
    // not merely its commit on the other side of a cancelled fetch.
    await page.evaluate(() => { AbortController.prototype.abort = () => {}; });
  }
  await send.click(); await ready; await field.fill(draft);
  try {
    if (scenario === 'late terminal') {
      await expect(verify).toHaveCount(0); await expect(page.locator('.pending-turn .waiting')).toBeVisible();
      await page.clock.fastForward(46_000);
    }
    const row = page.locator('.pending-turn').filter({ hasText: original.trim() });
    await expect(row.getByRole('button', { name: 'Obtenir la réponse' })).toHaveText('↻');
    await expect(verify).toHaveCount(1); await expect(page.locator('.composer').getByRole('button', { name: 'Obtenir la réponse' })).toHaveCount(0);
    expect({ reads, health, posts: bodies.length }).toEqual({ reads: 0, health: 0, posts: 1 });
    await counts(local, 1, scenario === 'late terminal' ? 1 : 0);
    await verify.scrollIntoViewIfNeeded();
    const beforeActivation = await readingTop(page);
    if (scenario === 'absent') await verify.dblclick();
    else {
      await verify.focus();
      if (scenario === 'stale absent') await page.keyboard.down('Enter');
      else await verify.press('Enter');
    }
    if (scenario === 'access loss') {
      await expect(status(page)).toContainText('Impossible de vérifier'); await expect(send).toBeDisabled(); await expect(field).toHaveValue(draft);
      await expect(verify).toBeFocused(); await verify.press('Enter'); await expect(status(page)).toContainText('pas accessible');
      await expect(page.getByRole('link', { name: /Retour à l’entrée sans créer/ })).toBeFocused(); await expect(field).toHaveValue(''); await expect(page.locator('.pending-turn')).toHaveCount(0);
      expect({ reads, health, posts: bodies.length, creations }).toEqual({ reads: 2, health: 0, posts: 1, creations: 0 });
      await page.getByRole('link', { name: /Retour à l’entrée sans créer/ }).click(); expect(creations).toBe(0); await free(page).click();
      await expect(status(page)).toContainText('Aucune question envoyée'); await expect(field).toHaveValue(''); expect(creations).toBe(1); expect(bodies.length).toBe(1); await counts(local, 2, 0); return;
    }
    if (scenario === 'second cut') {
      await expect.poll(() => bodies.length).toBe(2); await expect(verify).toBeVisible(); await expect(send).toBeDisabled();
      await expect(status(page)).toContainText('Le résultat de l’envoi effectué après votre demande n’est pas confirmé');
      await expect(status(page)).not.toContainText('Aucun nouvel envoi');
      await counts(local, 1, 1); expect(bodies[1]).toBe(bodies[0]); expect({ reads, health }).toEqual({ reads: 1, health: 1 });
      await verify.click(); await expect(page.locator('.answer-turn')).toHaveCount(1); await expect(verify).toHaveCount(0);
      expect({ reads, health, posts: bodies.length }).toEqual({ reads: 2, health: 1, posts: 2 });
    } else if (scenario === 'absent' || scenario === 'interleaved admission') {
      await waitingPost;
      await expect(row.locator('.waiting')).toBeVisible(); await expect(verify).toHaveCount(0); await expect(send).toBeDisabled();
      await expect(field).toHaveValue(draft); expect(bodies[1]).toBe(bodies[0]); expect(actions).toEqual([undefined, 'submit']);
      if (scenario === 'interleaved admission') {
        await expectVisibleRecoveryFocus(row);
        expect(await readingTop(page)).toBeLessThanOrEqual(beforeActivation);
      }
      expect({ reads, health, posts: bodies.length }).toEqual({ reads: 1, health: 1, posts: 2 });
      await counts(local, 1, 0); releasePost();
      if (scenario === 'interleaved admission') {
        await expect.poll(() => reads).toBe(2);
        await expect(status(page)).toContainText('Vérification de la place');
        await expect(page.locator('.answer-turn')).toHaveCount(0); await expect(send).toBeDisabled();
        const inspection = await page.request.get(path, { headers: auth }); expect(inspection.status()).toBe(200);
        const { transcript } = await inspection.json() as ConversationView;
        expect(transcript.map(r => r.question)).toEqual([interleaved, original]); expect(transcript[0]!.result).toEqual(middle);
        expect(transcript[1]!.requestId).toBe(JSON.parse(bodies[0]!).requestId); expect(transcript[1]!.status).toBe('completed');
        await expectVisibleRecoveryFocus(row); await field.focus();
        releaseRead();
        await expect(page.locator('.answer-turn .sent-question')).toHaveCount(2);
        expect(await page.locator('.answer-turn .sent-question').allTextContents()).toEqual([interleaved, original]);
        await expect(field).toBeFocused();
      } else await expect(page.locator('.answer-turn')).toHaveCount(1);
      await expect(send).toBeEnabled(); await expect(verify).toHaveCount(0);
      expect({ reads, health, posts: bodies.length, creations }).toEqual({ reads: 2, health: 1, posts: 2, creations: 0 });
      await counts(local, 1, scenario === 'absent' ? 1 : 2);
    } else if (scenario === 'stale with interposed result') {
      await expect.poll(() => reads).toBe(2);
      await expect(send).toBeDisabled(); await expect(field).toHaveValue(draft);
      await expect(page.locator('.answer-turn')).toHaveCount(0);
      releaseRead();
      await expect(page.locator('.answer-turn .sent-question')).toHaveText(original.trim());
      await expect(page.locator('.answer-turn h2')).toBeFocused();
      await canonical(page, access, original, middle!);
      await expect(page.getByRole('button', { name: /Confirmer l’abandon/ })).toHaveCount(0);
      await expect(verify).toHaveCount(0); await expect(page.locator('.waiting')).toHaveCount(0);
      expect(verificationOrder).toEqual(['transcript', 'health', 'transcript']);
      expect({ posts: bodies.length, creations }).toEqual({ posts: 1, creations: 0 });
      expect(await captures.evaluate(count => count())).toBe(1); await expect(field).toHaveValue(draft);
      await expect(send).toBeEnabled();
      const refusal = page.waitForResponse(r => r.url() === `${path}/messages`);
      await send.click();
      const receipt = await refusal;
      // The real Worker still has A: the witnessed B is not a reservation.
      expect(receipt.status()).toBe(409);
      const fresh = JSON.parse(bodies[1]!), old = JSON.parse(bodies[0]!);
      expect(fresh.requestId).not.toBe(old.requestId);
      expect(bodies[1]).toBe(JSON.stringify({ requestId: fresh.requestId, question: draft, selection: { ...changedCatalog, resourceIds: [] } }));
      expect(actions).toEqual([undefined, undefined]);
      expect(await receipt.json()).toMatchObject({ requestId: fresh.requestId,
        catalogRevision: old.selection.catalogRevision, catalogHash: old.selection.catalogHash, error: { code: 'catalog_stale' } });
      await expect(field).toHaveValue(draft); await expect(send).toBeDisabled(); await expect(verify).toHaveCount(0);
      expect(await captures.evaluate(count => count())).toBe(2);
      expect({ reads, health, posts: bodies.length, creations }).toEqual({ reads: 2, health: 1, posts: 2, creations: 0 });
      expect(await (await page.request.get(path, { headers: auth })).json()).toEqual(interposed);
      await counts(local, 1, 1);
      return;
    } else if (scenario === 'catalog disagreement' || scenario === 'malformed health' || scenario === 'health vs conditional 409') {
      await expect(status(page)).toContainText(scenario === 'health vs conditional 409' ? 'après votre demande n’est pas confirmé' : 'Impossible de vérifier le résultat');
      await expect(page.getByRole('button', { name: /Confirmer l’abandon/ })).toHaveCount(0);
      await expect(verify).toBeVisible(); await expect(send).toBeDisabled();
      await expect(verify).toBeFocused();
      expect({ reads, health, posts: bodies.length, creations }).toEqual({ reads: 1, health: 1, posts: scenario === 'health vs conditional 409' ? 2 : 1, creations: 0 });
      if (scenario === 'health vs conditional 409') expect(bodies[1]).toBe(bodies[0]);
      await counts(local, 1, 0);
    } else if (scenario === 'stale absent') {
      const abandon = page.getByRole('button', { name: /Confirmer l’abandon/ }); await expect(abandon).toBeVisible(); await expect(send).toBeDisabled();
      await expect(abandon).toBeFocused();
      await page.keyboard.down('Enter'); await page.keyboard.down('Enter'); await page.keyboard.up('Enter');
      await expect(abandon).toBeFocused(); await expect(send).toBeDisabled(); await expect(field).toHaveValue(draft);
      expect(await page.locator('.sent-question').allTextContents()).toEqual([original]);
      expect({ reads, health, posts: bodies.length, creations }).toEqual({ reads: 2, health: 1, posts: 1, creations: 0 });
      expect(await captures.evaluate(count => count())).toBe(1); await counts(local, 1, 0);
      await page.keyboard.press('Enter'); await expect(send).toBeEnabled();
      await expect(status(page)).toHaveText('Envoi abandonné. Aucune nouvelle question envoyée.'); await expect(page.locator('.pending-turn')).toHaveCount(0);
      expect({ reads, health, posts: bodies.length, creations }).toEqual({ reads: 3, health: 1, posts: 1, creations: 0 });
      expect(verificationOrder).toEqual(['transcript', 'health', 'transcript', 'transcript']); await counts(local, 1, 0);
      expect(await captures.evaluate(count => count())).toBe(1); await expect(field).toHaveValue(draft);
      await send.click(); await expect(page.locator('.answer-turn')).toHaveCount(1); await field.fill('Suite'); await expect(send).toBeEnabled();
      const [old, fresh] = bodies.map(body => JSON.parse(body)); expect(fresh.requestId).not.toBe(old.requestId); expect(fresh.question).toBe(draft);
      expect(fresh.selection.catalogHash).not.toBe(old.selection.catalogHash); expect(await captures.evaluate(count => count())).toBe(2);
      expect({ reads, health, posts: bodies.length }).toEqual({ reads: 4, health: 1, posts: 2 }); await counts(local, 1, 1); return;
    } else {
      await expect(page.locator('.answer-turn')).toHaveCount(1);
      const lateReceipt = page.waitForResponse(r => r.url().endsWith('/messages') && r.status() === 200);
      release(); const late = await (await lateReceipt).json() as ConversationResult; expect(late.requestId).toBe(JSON.parse(bodies[0]!).requestId);
      await expect(page.locator('.answer-turn')).toHaveCount(1); await expect(send).toBeEnabled(); await expect(page.locator('.pending-turn')).toHaveCount(0);
      expect(await page.locator('.sent-question').textContent()).toBe(original); expect({ reads, health, posts: bodies.length }).toEqual({ reads: 1, health: 0, posts: 1 }); await counts(local, 1, 1);
    }
    expect(await captures.evaluate(count => count())).toBe(1); await expect(field).toHaveValue(draft);
  } finally {
    release(); releasePost(); releaseRead();
    if (scenario === 'stale absent') await page.keyboard.up('Enter');
  }
});

for (const atCap of [false, true]) test(`stale recheck recovers the admitted original in one gesture (${atCap ? 'at the real cap' : 'ready'})`, async ({ local, page }) => {
  await start(local, 'interrupted'); await page.goto(url);
  const creation = page.waitForResponse(r => r.status() === 201); await free(page).click();
  const access = await (await creation).json() as CreatedConversation, path = `${url}api/conversations/${access.conversationId}`;
  const auth = { Authorization: `Bearer ${access.sessionToken}` };
  const inspect = async () => {
    const response = await page.request.get(path, { headers: auth }); expect(response.status()).toBe(200);
    return await response.json() as ConversationView;
  };
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer', exact: true });
  const verify = page.getByRole('button', { name: 'Obtenir la réponse', exact: true });
  const abandon = page.getByRole('button', { name: /Confirmer l’abandon/ });
  const original = '  Question fictive d’origine  ', draft = '  Brouillon suivant  ', later = 'Question fictive du driver';
  await field.fill(original); await expect(send).toBeEnabled();
  await page.clock.install(); const captures = await countCaptures(page);
  const catalogB = { catalogRevision: 'b'.repeat(40), catalogHash: 'a'.repeat(64) };
  const traffic: string[] = [], bodies: string[] = [], actions: (string | undefined)[] = [], views: ConversationView[] = [];
  let creates = 0, driverPosts = 0, receipt: ConversationResult | undefined;
  let releaseRead!: () => void, releasePost!: () => void;
  const holdRead = new Promise<void>(resolve => { releaseRead = resolve; });
  const holdPost = new Promise<void>(resolve => { releasePost = resolve; });
  let leaseBeforeRead: Awaited<ReturnType<typeof leaseRows>> | undefined;
  page.on('request', req => { if (req.method() === 'POST' && req.url().endsWith('/api/conversations')) creates++; });
  await page.route(`${path}/messages`, async route => {
    traffic.push('POST'); bodies.push(route.request().postData()!); actions.push(route.request().headers()['x-submission-action']);
    if (bodies.length === 1) return route.fulfill({ status: 502, body: '' }); // Not forwarded.
    expect(bodies).toEqual([bodies[0], bodies[0]]); expect(actions).toEqual([undefined, 'recover']);
    expect(route.request().headers().authorization).toBe(auth.Authorization);
    await holdPost;
    const response = await route.fetch(); expect(response.status()).toBe(200);
    receipt = await response.json() as ConversationResult;
    return route.fulfill({ response });
  });
  await page.route(path, async route => {
    traffic.push('transcript'); expect(route.request().method()).toBe('GET');
    expect(route.request().headers().authorization).toBe(auth.Authorization);
    const response = await route.fetch(); expect(response.status()).toBe(200);
    views.push(await response.json() as ConversationView);
    if (views.length === 2) await holdRead;
    return route.fulfill({ response });
  });
  await page.route('**/api/health', async route => {
    traffic.push('health'); expect(route.request().method()).toBe('GET');
    expect(views[0]).toMatchObject({ transcript: [], processing: { status: 'idle' }, admission: { available: true } });
    const capture = JSON.parse(bodies[0]!);
    expect(capture.selection.catalogHash).not.toBe(catalogB.catalogHash);
    expect(capture.selection.catalogRevision).not.toBe(catalogB.catalogRevision);
    // This is a driver write, not a visitor POST or an effect of either Worker GET.
    const headers = { ...auth, 'Content-Type': 'application/json' };
    driverPosts++;
    const admitted = await page.request.post(`${path}/messages`, { headers, data: bodies[0]! });
    expect(admitted.status()).toBe(503);
    expect(await admitted.json()).toMatchObject({ requestId: capture.requestId, error: { code: 'result_unavailable' } });
    if (atCap) {
      driverPosts++;
      const following = await page.request.post(`${path}/messages`, { headers, data: { ...capture, requestId: 'stale-recheck-driver', question: later } });
      expect(following.status()).toBe(200);
    }
    leaseBeforeRead = await leaseRows(local);
    // Only this health response projects B; all Worker transcripts/results and D1 remain under A.
    return route.fulfill({ json: { status: 'ok', ...catalogB, catalogAssetPath: `/assets/resources-catalog.${catalogB.catalogHash}.json` } });
  });
  try {
    await send.click(); await expect(verify).toBeVisible(); await field.fill(draft);
    await verify.click();
    await expect.poll(() => views.length).toBe(2);
    const capture = JSON.parse(bodies[0]!), second = views[1]!, first = second.transcript[0]!;
    expect(second.processing).toEqual({ status: 'idle' });
    expect(second.admission).toEqual(atCap ? { available: false, reason: 'turn_limit_reached' } : { available: true });
    expect(second.transcript.map(row => row.status)).toEqual(atCap ? ['interrupted', 'completed'] : ['interrupted']);
    expect(first).toMatchObject({ requestId: capture.requestId, question: original, submittedScope: {
      catalogRevision: capture.selection.catalogRevision, catalogHash: capture.selection.catalogHash,
    } });
    expect(leaseBeforeRead?.map(row => row.request_id)).toEqual(atCap ? [] : [first.requestId]);
    expect(await leaseRows(local)).toEqual(leaseBeforeRead);
    expect(traffic).toEqual(['POST', 'transcript', 'health', 'transcript']);
    await expect(abandon).toHaveCount(0); await expect(send).toBeDisabled();
    await expect(page.locator('.sent-question').first()).toHaveText(original.trim());
    releaseRead();
    await expect(page.locator('.pending-turn .waiting')).toBeVisible(); await expect(verify).toHaveCount(0); await expect(abandon).toHaveCount(0);
    await expect(send).toBeDisabled(); await expect(field).toHaveValue(draft);
    expect(traffic).toEqual(['POST', 'transcript', 'health', 'transcript', 'POST']);
    expect(JSON.parse((await fixtureDb(local, 'counts')).trim().split('\n').at(-1)!)).toEqual({
      conversations: 1, creations: 1, messages: atCap ? 2 : 1, answers: atCap ? 1 : 0,
    });
    releasePost();
    await expect(page.locator('.answer-turn .sent-question')).toHaveCount(atCap ? 2 : 1);
    const final = views[2]!;
    expect(receipt).toMatchObject({ requestId: first.requestId, messageId: first.messageId, submittedScope: first.submittedScope });
    expect(final.transcript).toEqual([{ ...first, status: 'completed', result: receipt }, ...second.transcript.slice(1)]);
    expect(await inspect()).toEqual(final);
    expect(await page.locator('.answer-turn .sent-question').allTextContents()).toEqual(atCap ? [original, later] : [original]);
    await expect(page.locator('.answer-turn h2').first()).toHaveAttribute('id', `answer-${first.requestId}`);
    await counts(local, 1, atCap ? 2 : 1);
    await expect(verify).toHaveCount(0); await expect(abandon).toHaveCount(0); await expect(page.locator('.waiting')).toHaveCount(0);
    if (atCap) await expect(send).toBeDisabled(); else await expect(send).toBeEnabled();
    await expect(field).toHaveValue(draft);
    await page.clock.fastForward(65_000);
    expect(traffic).toEqual(['POST', 'transcript', 'health', 'transcript', 'POST', 'transcript']);
    expect({ captures: await captures.evaluate(count => count()), creates, driverPosts }).toEqual({ captures: 1, creates: 0, driverPosts: atCap ? 2 : 1 });
  } finally { releaseRead(); releasePost(); }
});

// A genuine interrupted row can be comparison evidence before being displayable.
// Only the second transcript and the health responses are projected here.
test('a failed health read retains the validated prefix without importing it', async ({ local, page }) => {
  await start(local, 'interrupted'); await page.goto(url);
  const created = page.waitForResponse(r => r.status() === 201); await free(page).click();
  const access = await (await created).json() as CreatedConversation, path = `${url}api/conversations/${access.conversationId}`;
  const auth = { Authorization: `Bearer ${access.sessionToken}` };
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer', exact: true });
  const verify = page.getByRole('button', { name: 'Obtenir la réponse' });
  const other = 'Un autre message fictif';
  let reads = 0, health = 0, posts = 0;
  await expect(field).toBeEditable(); await field.fill('Original');
  await page.route(`${path}/messages`, async route => {
    expect(++posts).toBe(1);
    const driver = await page.request.post(`${path}/messages`, { headers: auth,
      data: { ...route.request().postDataJSON(), requestId: 'fiction-prefix', question: other } });
    expect(driver.status()).toBe(503);
    return route.fulfill({ status: 502, body: '' });
  });
  await page.route(path, async route => {
    const response = await route.fetch(), view = await response.json() as ConversationView;
    expect(view.transcript.map(r => r.status)).toEqual(['interrupted']);
    return ++reads === 2 ? route.fulfill({ response, json: { ...view, transcript: [] } }) : route.fulfill({ response });
  });
  await page.route('**/api/health', route => ++health === 1
    ? route.fulfill({ status: 503, body: '' }) : route.fulfill({ status: 503, json: { status: 'unavailable' } }));
  await send.click(); await expect(verify).toBeVisible(); await field.fill('Brouillon');
  for (const read of [1, 2]) {
    await verify.click(); await expect.poll(() => reads).toBe(read);
    await expect(status(page)).toHaveText('Impossible de vérifier le résultat.'); await expect(verify).toBeVisible();
    await expect(page.locator('.sent-question')).toHaveText(['Original']); await expect(send).toBeDisabled();
    expect({ health, posts }).toEqual({ health: 1, posts: 1 });
  }
  await verify.click(); await expect(status(page)).toContainText('documents publics ne sont pas disponibles');
  await expect(page.locator('.sent-question')).toHaveText([other, 'Original']);
  await expect(verify).toHaveCount(0); await expect(send).toBeDisabled(); await expect(field).toHaveValue('Brouillon');
  expect({ reads, health, posts }).toEqual({ reads: 3, health: 2, posts: 1 });
  const saved = await (await page.request.get(path, { headers: auth })).json() as ConversationView;
  expect(saved.transcript.map(r => r.requestId)).toEqual(['fiction-prefix']);
  expect(JSON.parse((await fixtureDb(local, 'counts')).trim().split('\n').at(-1)!)).toMatchObject({ messages: 1, answers: 0 });
});

for (const blockedRead of ['health', 'recheck'] as const) test(`expired verification retains only the admitted prefix (${blockedRead})`, async ({ local, page }) => {
  await start(local); await page.goto(url);
  const created = page.waitForResponse(r => r.status() === 201); await free(page).click();
  const access = await (await created).json() as CreatedConversation, path = `${url}api/conversations/${access.conversationId}`;
  const auth = { Authorization: `Bearer ${access.sessionToken}` };
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer', exact: true });
  const verify = page.getByRole('button', { name: 'Obtenir la réponse' });
  const original = '  Question originale fictive  ', draft = '  Brouillon suivant  ', prefix = 'Autre question fictive du pilote';
  await field.fill(original); await expect(send).toBeEnabled();
  await page.clock.install(); const captures = await countCaptures(page);
  const traffic: string[] = [], posts: string[] = [], views: ConversationView[] = [];
  let creations = 0;
  page.on('request', req => { if (req.method() === 'POST' && req.url().endsWith('/api/conversations')) creations++; });
  await page.route(`${path}/messages`, async route => {
    traffic.push('POST'); posts.push(route.request().postData()!);
    expect(posts).toHaveLength(1); expect(route.request().headers()['x-submission-action']).toBeUndefined();
    return route.fulfill({ status: 502, body: '' }); // The visitor POST never reaches D1.
  });
  await send.click(); await expect(verify).toBeVisible(); await field.fill(draft);
  const capture = JSON.parse(posts[0]!);
  expect(capture.question).toBe(original);
  const driver = await page.request.post(`${path}/messages`, { headers: auth, data: { ...capture, requestId: 'fiction-expiry-prefix', question: prefix } });
  expect(driver.status()).toBe(200); const result = await driver.json() as ConversationResult;
  const persisted = await witnessRows(local, 'messages');
  expect(persisted).toMatchObject([{ id: result.messageId, request_id: result.requestId, ordinal: 1, question: prefix }]);
  const expectedReads = blockedRead === 'health' ? 1 : 2;
  const catalog = { catalogHash: 'a'.repeat(64), catalogRevision: 'b'.repeat(40) };
  await page.route('**/api/health', async route => {
    traffic.push('health'); expect(route.request().method()).toBe('GET');
    if (blockedRead === 'health') return route.continue();
    return route.fulfill({ json: { status: 'ok', ...catalog, catalogAssetPath: `/assets/resources-catalog.${catalog.catalogHash}.json` } });
  });
  await page.route(path, async route => {
    traffic.push('transcript'); expect(route.request().method()).toBe('GET');
    expect(route.request().headers().authorization).toBe(auth.Authorization);
    const response = await route.fetch(); expect(response.status()).toBe(200);
    const view = await response.json() as ConversationView;
    expect(view).toMatchObject({ transcript: [{ question: prefix, requestId: result.requestId, status: 'completed', result }],
      processing: { status: 'idle' }, admission: { available: true } });
    views.push(view);
    // Only the later gesture sees an incomplete projection; D1 never loses the row.
    return views.length > expectedReads ? route.fulfill({ response, json: { ...view, transcript: [] } }) : route.fulfill({ response });
  });
  const held = await page.evaluateHandle(({ path, blockedRead }) => {
    const fetch = globalThis.fetch.bind(globalThis);
    let reads = 0, waiting = false, delivered = false;
    let release!: () => void;
    const gate = new Promise<void>(done => { release = done; });
    globalThis.fetch = async (input, init) => {
      const response = await fetch(input, init);
      const target = new URL(String(input), path).href;
      if (!(blockedRead === 'health' ? target.endsWith('/api/health') : target === path && ++reads === 2)) return response;
      const body = await response.json();
      // A receiver already holding the body may resume after the signal expires.
      response.json = async <T>() => { waiting = true; await gate; delivered = true; return body as T; };
      return response;
    };
    return { waiting: () => waiting, delivered: () => delivered, release };
  }, { path, blockedRead });
  const unresolved = async () => {
    await expect(status(page)).toHaveText('Impossible de vérifier le résultat.');
    await expect(verify).toBeFocused(); await expect(send).toBeDisabled();
    await expect(field).toHaveValue(draft); await expect(page.locator('.answer-turn')).toHaveCount(0);
    expect(await page.locator('.sent-question').allTextContents()).toEqual([original]);
    expect(await captures.evaluate(count => count())).toBe(1);
  };
  try {
    await verify.focus(); await page.keyboard.press('Enter');
    await expect.poll(() => held.evaluate(h => h.waiting())).toBe(true);
    const sequence = ['POST', 'transcript', 'health', ...(blockedRead === 'recheck' ? ['transcript'] : [])];
    expect(traffic).toEqual(sequence);
    await expect(verify).toHaveCount(0);
    await page.clock.fastForward(39_000); await unresolved();
    await held.evaluate(h => h.release()); await expect.poll(() => held.evaluate(h => h.delivered())).toBe(true);
    await page.keyboard.press('Enter'); await expect.poll(() => views.length).toBe(expectedReads + 1); await unresolved();
    expect(traffic).toEqual([...sequence, 'transcript']); expect(creations).toBe(0);
    expect(await witnessRows(local, 'messages')).toEqual(persisted); await counts(local, 1, 1);
  } finally { await held.evaluate(h => h.release()); }
});

test('timely health survives expiry only for comparison, without a row attesting B', async ({ local, page }) => {
  await start(local); await page.goto(url);
  const created = page.waitForResponse(r => r.status() === 201); await free(page).click();
  const access = await (await created).json() as CreatedConversation, path = `${url}api/conversations/${access.conversationId}`;
  const auth = { Authorization: `Bearer ${access.sessionToken}` };
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer', exact: true });
  const verify = page.getByRole('button', { name: 'Obtenir la réponse' }), abandon = page.getByRole('button', { name: /Confirmer l’abandon/ });
  const original = '  Question originale fictive  ', draft = 'Brouillon indépendant';
  await field.fill(original); await expect(send).toBeEnabled();
  await page.clock.install(); const captures = await countCaptures(page);
  const traffic: string[] = [], posts: string[] = [];
  let reads = 0, health = 0;
  page.on('request', req => { if (req.method() === 'POST' && req.url().endsWith('/api/conversations')) traffic.push('CREATE'); });
  await page.route(`${path}/messages`, route => {
    traffic.push('POST'); posts.push(route.request().postData()!);
    return posts.length === 1 ? route.fulfill({ status: 502 }) : route.continue();
  });
  await page.route('**/api/health', route => {
    traffic.push('health');
    const catalogHash = 'a'.repeat(64), catalogRevision = (++health === 1 ? 'b' : 'c').repeat(40);
    return route.fulfill({ json: { status: 'ok', catalogHash, catalogRevision, catalogAssetPath: `/assets/resources-catalog.${catalogHash}.json` } });
  });
  await page.route(path, async route => {
    traffic.push('transcript'); expect(route.request().method()).toBe('GET');
    expect(route.request().headers().authorization).toBe(auth.Authorization);
    const response = await route.fetch(); expect(response.status()).toBe(200);
    if (++reads <= 3) expect((await response.json() as ConversationView).transcript).toEqual([]);
    return route.fulfill({ response });
  });
  const held = await page.evaluateHandle(path => {
    const fetch = globalThis.fetch.bind(globalThis);
    let reads = 0, waiting = false, delivered = false;
    let release!: () => void;
    const gate = new Promise<void>(done => { release = done; });
    globalThis.fetch = async (input, init) => {
      const response = await fetch(input, init);
      if (new URL(String(input), path).href !== path || ++reads !== 2) return response;
      const body = await response.json();
      response.json = async <T>() => { waiting = true; await gate; delivered = true; return body as T; };
      return response;
    };
    return { waiting: () => waiting, delivered: () => delivered, release };
  }, path);
  try {
    await send.click(); await expect(verify).toBeVisible(); await field.fill(draft);
    await verify.press('Enter'); await expect.poll(() => held.evaluate(h => h.waiting())).toBe(true);
    await page.clock.fastForward(39_000);
    await expect(status(page)).toContainText('Impossible de vérifier'); await expect(verify).toBeFocused();
    await held.evaluate(h => h.release()); await expect.poll(() => held.evaluate(h => h.delivered())).toBe(true);
    await verify.press('Enter'); await expect.poll(() => health).toBe(2);
    await expect(status(page)).toContainText('Impossible de vérifier'); await expect(verify).toBeFocused();
    await expect(abandon).toHaveCount(0); await expect(send).toBeDisabled(); await expect(field).toHaveValue(draft);
    expect(await page.locator('.sent-question').allTextContents()).toEqual([original]);
    const sequence = ['POST', 'transcript', 'health', 'transcript', 'transcript', 'health'];
    expect(traffic).toEqual(sequence); expect(await captures.evaluate(count => count())).toBe(1);
    expect(await witnessRows(local, 'messages')).toEqual([]); await counts(local, 1, 0);

    // The pilot now admits the original under real A. Reading its terminal
    // releases the draft, which must still send under A, not either projection B.
    const capture = JSON.parse(posts[0]!);
    expect(capture.selection.catalogHash).not.toBe('a'.repeat(64));
    const pilot = await page.request.post(`${path}/messages`, { headers: { ...auth, 'Content-Type': 'application/json' }, data: posts[0]! });
    expect(pilot.status()).toBe(200); await counts(local, 1, 1);
    await verify.press('Enter'); await expect(send).toBeEnabled(); await expect(page.locator('.answer-turn')).toHaveCount(1);
    await send.click(); await expect(page.locator('.answer-turn')).toHaveCount(2);
    await expect(status(page)).toContainText('enregistré un résultat');
    expect(JSON.parse(posts[1]!)).toMatchObject({ question: draft, selection: capture.selection });
    expect(JSON.parse(posts[1]!).requestId).not.toBe(capture.requestId);
    expect(traffic).toEqual([...sequence, 'transcript', 'POST', 'transcript']);
    expect(await captures.evaluate(count => count())).toBe(2); await counts(local, 1, 2);
  } finally { await held.evaluate(h => h.release()); }
});

for (const admitted of ['terminal', 'interrupted'] as const) test(`abandonment click reads the pilot-admitted ${admitted} original without writing`, async ({ local, page }) => {
  await start(local, admitted === 'terminal' ? true : 'detachedInterrupted'); await page.goto(url);
  const created = page.waitForResponse(r => r.status() === 201); await free(page).click();
  const access = await (await created).json() as CreatedConversation, path = `${url}api/conversations/${access.conversationId}`;
  const auth = { Authorization: `Bearer ${access.sessionToken}` };
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer', exact: true });
  const verify = page.getByRole('button', { name: 'Obtenir la réponse' }), abandon = page.getByRole('button', { name: /Confirmer l’abandon/ });
  const original = '  Question originale fictive  ', draft = 'Brouillon indépendant';
  await field.fill(original); await expect(send).toBeEnabled();
  await page.clock.install(); const captures = await countCaptures(page);
  const traffic: string[] = [], posts: string[] = [], snapshots: ConversationView[] = [];
  let release!: () => void;
  const held = new Promise<void>(done => { release = done; });
  page.on('request', req => { if (req.method() === 'POST' && req.url().endsWith('/api/conversations')) traffic.push('CREATE'); });
  await page.route(`${path}/messages`, route => {
    traffic.push('POST'); posts.push(route.request().postData()!);
    expect(route.request().headers()['x-submission-action']).toBeUndefined();
    return route.fulfill({ status: 502 }); // No visitor POST reaches D1.
  });
  const catalogB = { catalogHash: 'a'.repeat(64), catalogRevision: 'b'.repeat(40) };
  await page.route('**/api/health', route => {
    traffic.push('health');
    // Only this health projection differs. No publication/rollback operation.
    return route.fulfill({ json: { status: 'ok', ...catalogB, catalogAssetPath: `/assets/resources-catalog.${catalogB.catalogHash}.json` } });
  });
  await page.route(path, async route => {
    traffic.push('transcript'); expect(route.request().method()).toBe('GET');
    expect(route.request().headers().authorization).toBe(auth.Authorization);
    const response = await route.fetch(); expect(response.status()).toBe(200);
    snapshots.push(await response.json() as ConversationView);
    if (snapshots.length === 3) await held;
    return route.fulfill({ response });
  });
  try {
    await send.click(); await expect(verify).toBeVisible(); await field.fill(draft);
    await verify.click(); await expect(abandon).toBeVisible(); await expect(send).toBeDisabled();
    const proposal = ['POST', 'transcript', 'health', 'transcript'];
    expect(traffic).toEqual(proposal); expect(snapshots.map(v => v.transcript)).toEqual([[], []]);
    await counts(local, 1, 0);
    const capture = JSON.parse(posts[0]!);
    expect(capture.selection.catalogHash).not.toBe(catalogB.catalogHash);
    // A separate authenticated pilot action really admits the original after the
    // proposal, while the disposable Worker still uses A. No visitor gesture yet.
    const pilot = await page.request.post(`${path}/messages`, { headers: { ...auth, 'Content-Type': 'application/json' }, data: posts[0]! });
    expect(pilot.status()).toBe(admitted === 'terminal' ? 200 : 503);
    const persisted = await witnessRows(local, 'messages');
    expect(persisted).toMatchObject([{ request_id: capture.requestId, ordinal: 1, question: original }]);
    const inspect = async () => (await (await page.request.get(path, { headers: auth })).json()) as ConversationView;
    const before = await inspect();
    expect(before.transcript).toMatchObject([{ requestId: capture.requestId, question: original, status: admitted === 'terminal' ? 'completed' : 'interrupted',
      submittedScope: { catalogHash: capture.selection.catalogHash, catalogRevision: capture.selection.catalogRevision } }]);
    expect(traffic).toEqual(proposal); await expect(abandon).toBeVisible();
    await abandon.click(); await expect.poll(() => snapshots.length).toBe(3);
    await expect(abandon).toHaveCount(0); await expect(verify).toHaveCount(0); await expect(send).toBeDisabled();
    await expect(status(page)).toContainText('en lecture seule'); await expect(page.locator('.answer-turn')).toHaveCount(0);
    await expect(field).toHaveValue(draft); expect(await captures.evaluate(count => count())).toBe(1);
    expect(snapshots[2]).toEqual(before); release();
    if (admitted === 'terminal') {
      await expect(page.locator('.answer-turn .sent-question')).toHaveText(original.trim());
      await expect(page.locator('.answer-turn h2')).toBeFocused(); await expect(send).toBeEnabled();
      await counts(local, 1, 1);
    } else {
      await expect(status(page)).toContainText('son traitement a été interrompu');
      await expect(page.locator('.composer .send-hint')).toHaveText('Traitement interrompu');
      await expect(verify).toBeFocused(); await expect(send).toBeDisabled();
      expect(JSON.parse((await fixtureDb(local, 'counts')).trim().split('\n').at(-1)!)).toMatchObject({ messages: 1, answers: 0 });
    }
    await expect(status(page)).not.toContainText('Envoi abandonné'); await expect(field).toHaveValue(draft);
    await page.clock.fastForward(65_000);
    expect(traffic).toEqual([...proposal, 'transcript']); expect(await captures.evaluate(count => count())).toBe(1);
    expect(await witnessRows(local, 'messages')).toEqual(persisted); expect(await inspect()).toEqual(before);
  } finally { release(); }
});

test('abandonment consent reports a real competing owner admitted after the proposal', async ({ local, page }) => {
  await start(local, 'slow'); await page.goto(url);
  const created = page.waitForResponse(r => r.status() === 201); await free(page).click();
  const access = await (await created).json() as CreatedConversation, path = `${url}api/conversations/${access.conversationId}`;
  const auth = { Authorization: `Bearer ${access.sessionToken}` };
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer', exact: true });
  const verify = page.getByRole('button', { name: 'Obtenir la réponse' }), abandon = page.getByRole('button', { name: /Confirmer l’abandon/ });
  const original = 'Original fictif absent', draft = 'Brouillon indépendant', rival = 'Question fictive du pilote';
  await field.fill(original); await expect(send).toBeEnabled();
  await page.clock.install(); const captures = await countCaptures(page);
  const traffic: string[] = [], posts: string[] = [], views: ConversationView[] = [];
  page.on('request', req => { if (req.method() === 'POST' && req.url().endsWith('/api/conversations')) traffic.push('CREATE'); });
  await page.route(`${path}/messages`, route => {
    traffic.push('POST'); posts.push(route.request().postData()!);
    return route.fulfill({ status: 502 }); // Visitor original is never forwarded.
  });
  await page.route('**/api/health', route => {
    traffic.push('health'); const hash = 'a'.repeat(64);
    // Project stale absence without changing the real D1 catalog.
    return route.fulfill({ json: { status: 'ok', catalogHash: hash, catalogRevision: 'b'.repeat(40), catalogAssetPath: `/assets/resources-catalog.${hash}.json` } });
  });
  await page.route(path, async route => {
    traffic.push('GET'); expect(route.request().method()).toBe('GET'); expect(route.request().headers().authorization).toBe(auth.Authorization);
    const response = await route.fetch(); expect(response.status()).toBe(200); views.push(await response.json() as ConversationView);
    return route.fulfill({ response });
  });
  await send.click(); await expect(verify).toBeVisible(); await field.fill(draft);
  await verify.click(); await expect(abandon).toBeVisible();
  expect(views.map(view => view.transcript)).toEqual([[], []]);
  const pilotId = 'fiction-consent-owner';
  const pilot = page.request.post(`${path}/messages`, { headers: auth, data: { ...JSON.parse(posts[0]!), requestId: pilotId, question: rival } });
  const read = async () => (await (await page.request.get(path, { headers: auth })).json()) as ConversationView;
  await expect.poll(async () => (await read()).processing).toEqual({ status: 'in_progress', requestId: pilotId });
  await abandon.click();
  await expect(status(page)).toContainText('Une autre question est en cours');
  await expect(status(page)).not.toContainText(/Impossible de vérifier|Envoi abandonné/);
  expect(views[2]).toMatchObject({ processing: { status: 'in_progress', requestId: pilotId }, admission: { available: false, reason: 'conversation_busy' },
    transcript: [{ requestId: pilotId, question: rival, status: 'in_progress' }] });
  await expect(send).toBeDisabled(); await expect(verify).toHaveCount(0); await expect(abandon).toHaveCount(0);
  await expect(page.locator('.waiting')).toHaveCount(0);
  expect(await page.locator('.sent-question').allTextContents()).toEqual([rival, original]);
  await expect(field).toHaveValue(draft);
  await page.clock.fastForward(65_000);
  expect(traffic).toEqual(['POST', 'GET', 'health', 'GET', 'GET']); expect(await captures.evaluate(count => count())).toBe(1);
  expect((await pilot).status()).toBe(200); await counts(local, 1, 1);
  expect(await witnessRows(local, 'messages')).toMatchObject([{ request_id: pilotId, ordinal: 1, question: rival }]);
});

test('held Enter does not reactivate the focused recovery button until released', async ({ local, page }) => {
  await start(local); await page.goto(url);
  const created = page.waitForResponse(r => r.status() === 201); await free(page).click();
  const access = await (await created).json() as CreatedConversation, path = `${url}api/conversations/${access.conversationId}`;
  const auth = { Authorization: `Bearer ${access.sessionToken}` };
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer', exact: true });
  const verify = page.getByRole('button', { name: 'Obtenir la réponse' });
  const original = '  Question fictive au clavier  ', draft = 'Brouillon à conserver';
  await field.fill(original); await expect(send).toBeEnabled();
  const captures = await countCaptures(page);
  const traffic: string[] = [], posts: string[] = [], actions: (string | undefined)[] = [];
  let reads = 0, creates = 0, receipt: ConversationResult | undefined;
  page.on('request', req => { if (req.method() === 'POST' && req.url().endsWith('/api/conversations')) creates++; });
  await page.route(`${path}/messages`, async route => {
    traffic.push('POST'); posts.push(route.request().postData()!); actions.push(route.request().headers()['x-submission-action']);
    if (posts.length === 1) return route.fulfill({ status: 502, body: '' });
    expect(posts).toEqual([posts[0], posts[0]]); expect(actions).toEqual([undefined, 'submit']);
    const response = await route.fetch(); expect(response.status()).toBe(200);
    receipt = await response.json() as ConversationResult; return route.fulfill({ response });
  });
  await page.route(path, route => {
    traffic.push('transcript'); expect(route.request().method()).toBe('GET');
    expect(route.request().headers().authorization).toBe(auth.Authorization);
    return ++reads === 1 ? route.fulfill({ status: 503, body: '' }) : route.continue();
  });
  await page.route('**/api/health', route => { traffic.push('health'); return route.continue(); });
  const keys = await page.evaluateHandle(() => {
    const keys: { trusted: boolean; repeat: boolean; prevented: boolean }[] = [];
    const browser = globalThis as unknown as { addEventListener(type: 'keydown', listener: (event: {
      key: string; isTrusted: boolean; repeat: boolean; defaultPrevented: boolean;
    }) => void): void };
    browser.addEventListener('keydown', event => {
      if (event.key === 'Enter') keys.push({ trusted: event.isTrusted, repeat: event.repeat, prevented: event.defaultPrevented });
    });
    return keys;
  });
  await send.click(); await expect(verify).toBeVisible(); await field.fill(draft);
  await verify.focus(); await page.keyboard.down('Enter');
  try {
    await expect(status(page)).toHaveText('Impossible de vérifier le résultat.'); await expect(verify).toBeFocused();
    await page.keyboard.down('Enter'); await page.keyboard.down('Enter');
    expect(await keys.jsonValue()).toEqual([
      { trusted: true, repeat: false, prevented: false }, { trusted: true, repeat: true, prevented: true }, { trusted: true, repeat: true, prevented: true },
    ]);
    expect(traffic).toEqual(['POST', 'transcript']); await counts(local, 1, 0);
    await expect(verify).toBeFocused(); await expect(send).toBeDisabled(); await expect(field).toHaveValue(draft);
  } finally { await page.keyboard.up('Enter'); }
  expect(traffic).toEqual(['POST', 'transcript']);
  await page.keyboard.press('Enter');
  await expect(page.locator('.answer-turn h2')).toBeFocused(); await expect(verify).toHaveCount(0); await expect(send).toBeEnabled();
  expect(traffic).toEqual(['POST', 'transcript', 'transcript', 'health', 'POST', 'transcript']);
  expect(await keys.evaluate(keys => keys.at(-1))).toEqual({ trusted: true, repeat: false, prevented: false });
  expect({ captures: await captures.evaluate(count => count()), creates }).toEqual({ captures: 1, creates: 0 });
  await expect(field).toHaveValue(draft); await canonical(page, access, original, receipt!); await counts(local, 1, 1);
});

test('a saved conditional receipt survives unreadable and divergent confirmation without a second write', async ({ local, page }) => {
  await start(local); await page.goto(url);
  const created = page.waitForResponse(r => r.status() === 201); await free(page).click();
  const access = await (await created).json() as CreatedConversation, path = `${url}api/conversations/${access.conversationId}`;
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer', exact: true });
  const verify = page.getByRole('button', { name: 'Obtenir la réponse' });
  await expect(field).toBeEditable(); await field.fill('  Reçu fictif  ');
  let reads = 0, health = 0, receipt: ConversationResult | undefined;
  const posts: string[] = [];
  page.on('request', req => { if (req.url().endsWith('/api/health')) health++; });
  await page.route(`${path}/messages`, async route => {
    posts.push(route.request().postData()!);
    if (posts.length === 1) return route.fulfill({ status: 502, body: '' });
    expect(posts.length).toBe(2); expect(posts[1]).toBe(posts[0]);
    const response = await route.fetch(); expect(response.status()).toBe(200); receipt = await response.json() as ConversationResult;
    return route.fulfill({ response });
  });
  await page.route(path, async route => {
    reads++;
    if (reads === 2) return route.fulfill({ status: 503, body: '' });
    if (reads !== 3) return route.continue();
    const response = await route.fetch(), view = await response.json() as ConversationView, [row] = view.transcript;
    expect(row?.result).toEqual(receipt);
    return route.fulfill({ response, json: { ...view, transcript: [{ ...row, result: { ...receipt, answerId: 'fiction-divergent' } }] } });
  });
  await send.click(); await expect(verify).toBeVisible(); await field.fill('Un brouillon à conserver');
  for (const read of [2, 3]) {
    await verify.click(); await expect.poll(() => reads).toBe(read);
    await expect(status(page)).toContainText('après votre demande n’est pas confirmé'); await expect(verify).toBeVisible();
    await expect(page.locator('.answer-turn')).toHaveCount(0); await expect(send).toBeDisabled();
    expect({ health, posts: posts.length }).toEqual({ health: 1, posts: 2 });
  }
  await verify.click(); await expect(page.locator('.answer-turn')).toHaveCount(1);
  await expect(send).toBeEnabled(); await expect(verify).toHaveCount(0); await expect(field).toHaveValue('Un brouillon à conserver');
  expect({ reads, health, posts: posts.length }).toEqual({ reads: 4, health: 1, posts: 2 });
  await canonical(page, access, '  Reçu fictif  ', receipt!); await counts(local, 1, 1);
});

for (const settlement of ['terminal', 'interrupted ready', 'terminal on second gesture'] as const) test(`stale recheck finds the active original before detached ${settlement}`, async ({ local, page }) => {
  const interrupted = settlement === 'interrupted ready', secondGesture = settlement === 'terminal on second gesture';
  await start(local, interrupted ? 'detachedInterrupted' : 'slow'); await page.goto(url);
  const creation = page.waitForResponse(r => r.status() === 201); await free(page).click();
  const access = await (await creation).json() as CreatedConversation, path = `${url}api/conversations/${access.conversationId}`;
  const auth = { Authorization: `Bearer ${access.sessionToken}` };
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer', exact: true });
  const verify = page.getByRole('button', { name: 'Obtenir la réponse', exact: true });
  const question = '  Question fictive  ', draft = '  Brouillon suivant  ';
  await field.fill(question); await expect(send).toBeEnabled();
  await page.clock.install(); const captures = await countCaptures(page);
  const catalogB = { catalogRevision: 'b'.repeat(40), catalogHash: 'a'.repeat(64) };
  const reads: string[] = [], bodies: string[] = [], markers: (string | undefined)[] = [], snapshots: ConversationView[] = [];
  let creates = 0, driverPosts = 0, committed!: Promise<number>;
  const inspect = async () => (await (await page.request.get(path, { headers: auth })).json()) as ConversationView;
  page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/api/conversations')) creates++; });
  await page.route(`${path}/messages`, async route => {
    bodies.push(route.request().postData()!); markers.push(route.request().headers()['x-submission-action']);
    if (bodies.length === 1) return route.fulfill({ status: 502, body: '' });
    return route.continue();
  });
  await page.route(path, async route => {
    reads.push('transcript'); expect(route.request().headers().authorization).toBe(auth.Authorization);
    if (secondGesture && reads.length === 4) return route.fulfill({ status: 200, contentType: 'application/json', body: '{' });
    const response = await route.fetch(); expect(response.status()).toBe(200);
    snapshots.push(await response.json() as ConversationView);
    return route.fulfill({ response });
  });
  await page.route('**/api/health', async route => {
    reads.push('health'); expect(snapshots[0]?.transcript).toEqual([]);
    // Driver only: admission really happens under A between the GETs.
    driverPosts++;
    committed = page.request.post(`${path}/messages`, { headers: { ...auth, 'Content-Type': 'application/json' }, data: bodies[0]! }).then(r => r.status());
    await expect.poll(async () => (await inspect()).processing.status).toBe('in_progress');
    // B is projected; the disposable Worker/D1 publication remains A.
    return route.fulfill({ json: { status: 'ok', ...catalogB, catalogAssetPath: `/assets/resources-catalog.${catalogB.catalogHash}.json` } });
  });
  await send.click(); await expect(verify).toBeVisible(); await field.fill(draft);
  await verify.press('Enter');
  await expect(page.locator('.pending-turn .waiting')).toBeVisible(); await expect(verify).toHaveCount(0); await expect(send).toBeDisabled();
  const original = JSON.parse(bodies[0]!);
  const active = snapshots[1]?.transcript[0];
  expect(active).toMatchObject({ status: 'in_progress', requestId: original.requestId, question, submittedScope: {
    catalogHash: original.selection.catalogHash, catalogRevision: original.selection.catalogRevision,
  } });
  expect(reads).toEqual(['transcript', 'health', 'transcript']);
  expect(await committed).toBe(interrupted ? 503 : 200);
  await page.clock.fastForward(30_000);
  const settledReads = ['transcript', 'health', 'transcript', 'transcript'];
  if (secondGesture) {
    await expect(status(page)).toContainText('Impossible de vérifier le résultat');
    await expect(verify).toBeVisible(); await expect(verify).toBeFocused(); await expect(send).toBeDisabled();
    await expect(page.locator('.waiting, .answer-turn')).toHaveCount(0); await expect(field).toHaveValue(draft);
    await page.clock.fastForward(65_000);
    expect(reads).toEqual(settledReads);
    expect({ posts: bodies.length, creates, captures: await captures.evaluate(count => count()) }).toEqual({ posts: 1, creates: 0, captures: 1 });
    await verify.press('Enter');
    settledReads.push('transcript');
    await expect(page.locator('.answer-turn h2')).toBeFocused();
  }
  await expect(send).toBeEnabled(); await expect(field).toHaveValue(draft);
  await expect(page.locator('.waiting')).toHaveCount(0); await expect(verify).toHaveCount(0);
  if (interrupted) await expect(page.locator('.pending-turn')).toContainText('Traitement interrompu');
  else await expect(page.locator('.answer-turn .sent-question')).toHaveText(question.trim());
  const settled = snapshots[2]!;
  expect(settled.admission).toEqual({ available: true }); expect(settled.transcript).toHaveLength(1);
  expect(settled.transcript[0]).toEqual({ ...active, status: interrupted ? 'interrupted' : 'completed',
    ...(!interrupted && { result: (await inspect()).transcript[0]!.result }) });
  await page.clock.fastForward(65_000);
  expect(reads).toEqual(settledReads);
  expect({ posts: bodies.length, driverPosts, creates, captures: await captures.evaluate(count => count()) }).toEqual({ posts: 1, driverPosts: 1, creates: 0, captures: 1 });
  expect(await inspect()).toEqual(settled);

  const refusal = page.waitForResponse(r => r.url() === `${path}/messages`);
  await send.click();
  const receipt = await refusal, fresh = JSON.parse(bodies[1]!);
  expect(fresh.requestId).not.toBe(original.requestId);
  expect(bodies[1]).toBe(JSON.stringify({ requestId: fresh.requestId, question: draft, selection: { ...catalogB, resourceIds: [] } }));
  expect(markers).toEqual([undefined, undefined]);
  expect(receipt.status()).toBe(409);
  expect(await receipt.json()).toMatchObject({ requestId: fresh.requestId, catalogRevision: original.selection.catalogRevision,
    catalogHash: original.selection.catalogHash, error: { code: 'catalog_stale' } });
  await expect(field).toHaveValue(draft); await expect(send).toBeDisabled(); await expect(verify).toHaveCount(0);
  expect(reads).toEqual(settledReads);
  expect({ posts: bodies.length, driverPosts, creates, captures: await captures.evaluate(count => count()) }).toEqual({ posts: 2, driverPosts: 1, creates: 0, captures: 2 });
  expect(await inspect()).toEqual(settled);
  expect(JSON.parse((await fixtureDb(local, 'counts')).trim().split('\n').at(-1)!)).toEqual({ conversations: 1, creations: 1, messages: 1, answers: interrupted ? 0 : 1 });
});

for (const final of ['terminal', 'unreadable', 'still active', 'interrupted ready', 'interrupted at cap', 'interrupted then contradictory direct 409'] as const) test(`detached original: one gesture and one final transcript (${final})`, async ({ local, page }) => {
  const conflict = final === 'interrupted then contradictory direct 409';
  const interrupted = final === 'interrupted ready' || final === 'interrupted at cap' || conflict;
  await start(local, interrupted ? 'detachedInterrupted' : 'slow'); await page.goto(url);
  const creation = page.waitForResponse(r => r.status() === 201); await free(page).click();
  const access = await (await creation).json() as CreatedConversation, path = `${url}api/conversations/${access.conversationId}`;
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer', exact: true });
  const verify = page.getByRole('button', { name: 'Obtenir la réponse' });
  await expect(field).toBeEditable(); await field.fill('  Question fictive  '); await expect(send).toBeEnabled();
  await page.clock.install(); const captures = await countCaptures(page);
  let reads = 0, posts = 0, health = 0, creates = 0, committed!: Promise<number>;
  const bodies: string[] = [], markers: (string | undefined)[] = [];
  page.on('request', r => { if (r.url().endsWith('/api/health')) health++; if (r.method() === 'POST' && r.url().endsWith('/api/conversations')) creates++; });
  await page.route('**/messages', async route => {
    bodies.push(route.request().postData()!); markers.push(route.request().headers()['x-submission-action']);
    if (++posts > 1) {
      if (!conflict) return route.continue();
      const { requestId, question, selection } = route.request().postDataJSON(); expect(question).toBe('Suite');
      expect(route.request().headers()['x-submission-action']).toBeUndefined();
      return route.fulfill({ status: 409, json: { requestId, catalogHash: selection.catalogHash, catalogRevision: 'c'.repeat(40),
        error: { code: 'catalog_stale', message: 'Catalogue fictif', retryable: false, retryMode: 'none' } } });
    }
    committed = route.fetch().then(r => r.status());
    // Wait for actual D1 admission, then discard the receiver, not the Worker operation.
    await expect.poll(async () => (await (await page.request.get(path, { headers: { Authorization: `Bearer ${access.sessionToken}` } })).json() as ConversationView).processing.status).toBe('in_progress');
    return route.fulfill({ status: 502, body: '' });
  });
  await page.route(path, async route => {
    reads++; expect(route.request().headers().authorization === `Bearer ${access.sessionToken}`).toBe(true);
    if (reads === 2 && final === 'unreadable') return route.fulfill({ status: 502, body: '' });
    if (reads === 2 && interrupted) {
      const response = await route.fetch(); const view = await response.json() as ConversationView;
      expect(view.transcript.map(r => r.status)).toEqual(['interrupted']); expect(view.admission).toEqual({ available: true });
      if (final === 'interrupted at cap') return route.fulfill({ response, json: { ...view, admission: { available: false, reason: 'turn_limit_reached' } } });
      return route.fulfill({ response });
    }
    return route.continue();
  });
  await send.click(); await expect(verify).toBeVisible(); await field.fill('Suite');
  await verify.scrollIntoViewIfNeeded(); await verify.focus();
  const top = await readingTop(page);
  await verify.press('Enter');
  await expect(page.locator('.pending-turn .waiting')).toBeVisible(); await expect(verify).toHaveCount(0); await expect(send).toBeDisabled();
  if (final === 'terminal' || final === 'unreadable') {
    await expectVisibleRecoveryFocus(page.locator('.pending-turn'));
    expect(await readingTop(page)).toBeLessThanOrEqual(top);
    if (final === 'unreadable') await field.focus();
  }
  expect({ reads, posts }).toEqual({ reads: 1, posts: 1 });
  if (final !== 'still active') expect(await committed).toBe(interrupted ? 503 : 200);
  await page.clock.fastForward(30_000);
  if (interrupted) {
    await expect(page.locator('.pending-turn')).toContainText('Traitement interrompu');
    if (final === 'interrupted ready' || conflict) { await expect(send).toBeEnabled(); await expect(verify).toHaveCount(0); }
    // BC decision (2026-11-24): at the cap ↻ is the only way forward, offered as
    // a new gesture; the final read itself still issues no POST.
    else { await expect(verify).toBeVisible(); await expect(send).toBeDisabled(); await expect(status(page)).toContainText('limite de questions');
      await expect(page.locator('.composer .send-hint')).toHaveText('Traitement interrompu'); }
  } else if (final === 'terminal') { await expect(page.locator('.answer-turn')).toHaveCount(1); await expect(send).toBeEnabled(); await expect(verify).toHaveCount(0); }
  else { await expect(status(page)).toContainText(final === 'unreadable' ? 'Impossible de vérifier' : 'Dernière information : traitement en cours'); await expect(verify).toBeVisible(); await expect(send).toBeDisabled(); }
  await expect(page.locator('.waiting')).toHaveCount(0); await expect(field).toHaveValue('Suite');
  if (final === 'terminal') await expect(page.locator('.answer-turn h2')).toBeFocused();
  if (final === 'unreadable') await expect(field).toBeFocused();
  await page.clock.fastForward(65_000); expect({ reads, posts, creates, health }).toEqual({ reads: 2, posts: 1, creates: 0, health: 0 });
  expect(await captures.evaluate(count => count())).toBe(1); expect(await committed).toBe(interrupted ? 503 : 200);
  if (interrupted) {
    const persisted = JSON.parse((await fixtureDb(local, 'counts')).trim().split('\n').at(-1)!);
    expect(persisted).toEqual({ conversations: 1, creations: 1, messages: 1, answers: 0 });
    if (final === 'interrupted ready') {
      // A separate composer gesture sends the edited draft, never the interrupted envelope.
      await send.click(); await expect(page.locator('.answer-turn .sent-question')).toHaveText('Suite');
      expect({ posts, creates, health }).toEqual({ posts: 2, creates: 0, health: 0 });
      expect(await captures.evaluate(count => count())).toBe(2);
      const saved = await (await page.request.get(path, { headers: { Authorization: `Bearer ${access.sessionToken}` } })).json() as ConversationView;
      expect(saved.transcript.map(r => [r.question, r.status])).toEqual([['  Question fictive  ', 'interrupted'], ['Suite', 'completed']]);
      await field.fill('Brouillon suivant'); await expect(send).toBeEnabled();
    } else if (final === 'interrupted at cap') {
      // The separate ↻ gesture recovers the unchanged original envelope, never the draft.
      await verify.press('Enter');
      await expect(page.locator('.answer-turn .sent-question')).toHaveText('Question fictive');
      await expect(verify).toHaveCount(0); await expect(page.locator('.waiting')).toHaveCount(0); await expect(field).toHaveValue('Suite');
      expect({ posts, creates, health }).toEqual({ posts: 2, creates: 0, health: 0 });
      expect(bodies[1]).toBe(bodies[0]); expect(markers).toEqual([undefined, 'recover']);
      expect(await captures.evaluate(count => count())).toBe(1);
      expect(JSON.parse((await fixtureDb(local, 'counts')).trim().split('\n').at(-1)!)).toEqual({ conversations: 1, creations: 1, messages: 1, answers: 1 });
    } else if (conflict) {
      await send.click(); await expect(verify).toBeVisible(); await expect(status(page)).toContainText('Résultat inconnu');
      await field.fill('Brouillon suivant'); await expect(send).toBeDisabled(); await expect(field).toHaveValue('Brouillon suivant');
      expect({ reads, posts, creates, health }).toEqual({ reads: 2, posts: 2, creates: 0, health: 0 });
      expect(await captures.evaluate(count => count())).toBe(2);
      expect(JSON.parse((await fixtureDb(local, 'counts')).trim().split('\n').at(-1)!)).toMatchObject({ messages: 1, answers: 0 });
    }
  } else await counts(local, 1, 1);
});

type LeaseRow = { request_id: string; attempt_id: string; processing_until: number };
type AtCapMessageRow = { id: string; request_id: string; ordinal: number; question: string; created_at: string;
  context_anchor_message_id: string; submission_identity: string; submitted_scope: string };
const witnessQueries = {
  leases: 'SELECT request_id, attempt_id, processing_until FROM conversation_processing_leases',
  messages: 'SELECT id, request_id, ordinal, question, created_at, context_anchor_message_id, submission_identity, submitted_scope FROM messages ORDER BY ordinal',
};
// Read real D1 rows, not an HTTP field. Only the LocalFixture child has the
// scoped HOME/config for this single disposable conversation.
async function witnessRows<K extends keyof typeof witnessQueries>(local: LocalFixture, query: K): Promise<{ leases: LeaseRow; messages: AtCapMessageRow }[K][]> {
  const output = await local.completed(local.startCommand(process.execPath, ['-e', `(async () => {
    const assert = require('node:assert/strict'), { dirname, basename, join } = require('node:path'), { realpathSync } = require('node:fs');
    const { assertLocalD1Target } = await import('./scripts/local-d1-target.mjs');
    const root = process.cwd(), parent = dirname(root);
    assert.equal(root, process.argv[1]); assert.equal(basename(root), 'project'); assert.match(basename(parent), /^candidate-copilot-smoke-[a-zA-Z0-9]{6}$/);
    assert.equal(process.env.HOME, join(parent, 'home')); assert.equal(process.env.TMPDIR, join(parent, 'settings/tmp'));
    assert.match(process.env.CANDIDATE_COPILOT_SMOKE_SCOPE, /^[a-f0-9-]{36}$/);
    const path = join(root, '.wrangler/state/v3'); assert.equal(realpathSync(path), path);
    const configPath = await assertLocalD1Target(root); assert.equal(realpathSync(configPath), configPath);
    const { getPlatformProxy } = await import('wrangler');
    const proxy = await getPlatformProxy({ configPath, remoteBindings: false, envFiles: ['/dev/null'], persist: { path } });
    try {
      const rows = await proxy.env.DB.prepare(${JSON.stringify(witnessQueries[query])}).all();
      console.log(JSON.stringify(rows.results));
    } finally { await proxy.dispose(); }
  })().catch(err => { console.error(err); process.exitCode = 1; });`, local.project]));
  return JSON.parse(output.trim().split('\n').at(-1)!);
}

const leaseRows = (local: LocalFixture) => witnessRows(local, 'leases');
async function leaseWitness(local: LocalFixture) {
  const rows = await leaseRows(local); expect(rows).toHaveLength(1); return rows[0]!;
}

for (const mode of ['active', 'completed', 'missing processor'] as const) test(`explicit recovery at cap: ${mode}, real decisions and D1 witnesses`, async ({ local, page }) => {
  const busy = mode === 'active', outage = mode === 'missing processor';
  const liveAt = atCapEpoch + 1_000, expiredAt = atCapEpoch + 42_000;
  const laterAt = expiredAt + 1_000, recoverAt = laterAt + 1_000;
  const timeHeader = 'X-Fixture-At-Cap-Time';
  let browserTime = atCapEpoch;
  await start(local, { missingOnRecover: outage });
  // Tag existing browser traffic (including the opening transcript), never
  // issue another browser request or change its action/body/receipt.
  await page.route(/\/api\/conversations\/[^/]+(?:\/messages)?$/, async route => route.continue({
    headers: { ...await route.request().allHeaders(), [timeHeader]: String(browserTime) },
  }));
  await page.goto(url);
  const creation = page.waitForResponse(r => r.status() === 201); await free(page).click(); const access = await (await creation).json() as CreatedConversation;
  const path = `${url}api/conversations/${access.conversationId}`, messages = `${path}/messages`;
  const auth = (time: number) => ({ Authorization: `Bearer ${access.sessionToken}`, [timeHeader]: String(time) });
  const read = async (purpose: string, time = browserTime) => {
    const response = await page.request.get(path, { headers: auth(time), maxRedirects: 0, maxRetries: 0 });
    console.log('At-cap driver GET:', purpose, time, response.status());
    expect(response.status(), purpose).toBe(200);
    return await response.json() as ConversationView;
  };
  const post = async (purpose: string, data: string, time: number, action?: 'recover') => {
    const response = await page.request.post(messages, { data, maxRedirects: 0, maxRetries: 0,
      headers: { ...auth(time), 'Content-Type': 'application/json', ...(action ? { 'X-Submission-Action': action } : {}) } });
    console.log('At-cap driver POST:', purpose, time, response.status());
    return response;
  };
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer', exact: true });
  const verify = page.getByRole('button', { name: 'Obtenir la réponse', exact: true });
  const original = '  Question initiale ?  ', draft = 'Texte plus récent';
  await expect(field).toBeEditable(); await field.fill(original); await expect(send).toBeEnabled();
  let gets = 0; const posts: Array<{ body: string; action: string | undefined }> = [];
  page.on('request', req => { if (req.method() === 'GET' && req.url() === path) gets++;
    if (req.method() === 'POST' && req.url() === messages) posts.push({ body: req.postData()!, action: req.headers()['x-submission-action'] }); });
  const captures = await countCaptures(page);
  const initialResponse = page.waitForResponse(r => r.url() === messages && r.request().method() === 'POST');
  await send.click(); await expect(verify).toBeVisible(); await field.fill(draft);
  const initial = await initialResponse;
  expect(initial.status()).toBe(503); expect((await initial.json()).error.code).toBe('result_unavailable');
  expect(posts.map(p => p.action)).toEqual([undefined]);
  const body = posts[0]!.body;
  const initialCounts = JSON.parse((await fixtureDb(local, 'counts')).trim().split('\n').at(-1)!);
  expect(initialCounts).toEqual({ conversations: 1, creations: 1, messages: 1, answers: 0 });
  const originalLease = await leaseWitness(local);
  expect(originalLease.processing_until).toBe(atCapEpoch + 40_000);
  expect(originalLease.attempt_id).not.toBe(originalLease.request_id);

  // After the initial request's private jump, inspect the unchanged D1 tuple
  // first on its live side, then on its expired side. These are driver calls.
  const active = await read('original lease live', liveAt);
  expect(active.processing).toEqual({ status: 'in_progress', requestId: originalLease.request_id });
  expect(active.transcript.map(r => r.status)).toEqual(['in_progress']);
  const duplicate = await post('ordinary original while live', body, liveAt);
  expect(duplicate.status()).toBe(409);
  expect(await duplicate.json()).toMatchObject({ requestId: originalLease.request_id, error: { code: 'request_in_progress' } });
  expect(await leaseWitness(local)).toEqual(originalLease);

  browserTime = expiredAt;
  const expired = await read('original lease expired'), first = expired.transcript[0]!;
  expect(expired.processing).toEqual({ status: 'idle' });
  expect(expired.transcript).toEqual([{ ...active.transcript[0], status: 'interrupted' }]);
  expect(first.question).toBe(original); expect(first.requestId).toBe(originalLease.request_id);
  expect(await leaseWitness(local)).toEqual(originalLease);
  const ordinary = await post('ordinary original after expiry', body, expiredAt);
  try {
    expect(ordinary.status()).toBe(503);
    expect(await ordinary.json()).toMatchObject({ requestId: first.requestId, error: { code: 'result_unavailable' } });
  } catch (failure) {
    // Record only evidence already available; no extra GET, POST or D1 read.
    const receipt = await ordinary.text().catch(() => '(unreadable)');
    console.error('Ordinary POST after interruption:', JSON.stringify({ status: ordinary.status(),
      body: receipt.replaceAll(access.sessionToken, '[redacted]'), liveAt, expiredAt, first, originalLease, initialCounts }));
    throw failure;
  }
  expect(await leaseWitness(local)).toEqual(originalLease);
  expect(JSON.parse((await fixtureDb(local, 'counts')).trim().split('\n').at(-1)!)).toEqual(initialCounts);
  const originalRows = await witnessRows(local, 'messages');
  expect(originalRows).toHaveLength(1);
  expect(originalRows[0]).toMatchObject({ id: first.messageId, request_id: first.requestId, ordinal: 1,
    question: original, created_at: new Date(atCapEpoch).toISOString(), context_anchor_message_id: first.messageId });
  expect(JSON.parse(originalRows[0]!.submitted_scope)).toEqual(first.submittedScope);
  console.log('At-cap same D1 lease live/expired:', JSON.stringify({ liveAt, expiredAt, originalLease }));

  const later = { ...JSON.parse(body), requestId: 'later-fictional-request', question: 'Autre question fictive' };
  browserTime = laterAt;
  const laterPost = post('admit later owner', JSON.stringify(later), laterAt);
  void laterPost.catch(() => {}); // Keep the rejection for await, even if a witness fails first.
  await expect.poll(async () => (await read('later owner live')).processing).toEqual({ status: 'in_progress', requestId: later.requestId });
  const laterLease = await leaseWitness(local);
  expect(laterLease.request_id).toBe(later.requestId); expect(laterLease.processing_until).toBe(laterAt + 40_000);
  if (busy) { await verify.click(); await expect(status(page)).toContainText('autre question'); await expect(verify).toHaveCount(0); await expect(page.locator('.waiting')).toHaveCount(0); }
  const competitor = await post('recover original against later owner', body, laterAt, 'recover');
  expect(competitor.status()).toBe(409);
  expect(await competitor.json()).toMatchObject({ requestId: first.requestId, error: { code: 'conversation_busy' } });
  expect(await leaseWitness(local)).toEqual(laterLease);
  expect(JSON.parse((await fixtureDb(local, 'counts')).trim().split('\n').at(-1)!)).toEqual({ ...initialCounts, messages: 2 });
  expect((await laterPost).status()).toBe(200);
  expect(await leaseRows(local)).toEqual([]);
  if (busy) {
    expect(gets).toBe(1); expect(posts.length).toBe(1); await expect(field).toHaveValue(draft); await expect(send).toBeDisabled(); await expect(verify).toHaveCount(0);
    return;
  }
  browserTime = recoverAt;
  const before = await read('at cap before visitor recovery'); expect(before.admission).toEqual({ available: false, reason: 'turn_limit_reached' });
  expect(before.transcript[0]).toEqual(first); expect(before.transcript[1]!.status).toBe('completed');
  const beforeRows = await witnessRows(local, 'messages');
  expect(beforeRows).toHaveLength(2); expect(beforeRows[0]).toEqual(originalRows[0]);
  expect(beforeRows[1]).toMatchObject({ ordinal: 2, request_id: later.requestId });
  if (outage) {
    expect(await leaseRows(local)).toEqual([]);
    const recoveryResponse = page.waitForResponse(r => r.url() === messages && r.request().method() === 'POST');
    await verify.click();
    const refusal = await recoveryResponse; expect(refusal.status()).toBe(503);
    expect(await refusal.json()).toMatchObject({ requestId: first.requestId, error: { code: 'provider_unavailable', retryable: false, retryMode: 'none' } });
    await expect(status(page)).toContainText('traitement local n’est pas disponible');
    await expect(verify).toHaveCount(0); await expect(send).toBeDisabled(); await expect(field).toHaveValue(draft);
    expect(posts.map(p => p.action)).toEqual([undefined, 'recover']); expect(posts[1]!.body).toBe(body);
    expect(gets).toBe(1); expect(await captures.evaluate(count => count())).toBe(1);
    expect(await leaseRows(local)).toEqual([]);
    expect(await witnessRows(local, 'messages')).toEqual(beforeRows);
    const replay = await post('saved later result without processor', JSON.stringify(later), recoverAt, 'recover');
    expect(replay.status()).toBe(200); expect(await replay.json()).toEqual(before.transcript[1]!.result);
    expect(await read('after refusal and replay')).toEqual(before); expect(await leaseRows(local)).toEqual([]);
    expect(JSON.parse((await fixtureDb(local, 'counts')).trim().split('\n').at(-1)!)).toEqual({ ...initialCounts, messages: 2, answers: 1 });
    return;
  }
  await verify.scrollIntoViewIfNeeded(); await verify.focus(); await verify.press('Enter');
  await expect(page.locator('.pending-turn .waiting')).toBeVisible(); await expect(verify).toHaveCount(0);
  await expectVisibleRecoveryFocus(page.locator('.pending-turn'));
  await expect.poll(async () => (await read('non-last recovery owns the lease')).transcript.map(r => r.status)).toEqual(['in_progress', 'completed']);
  const newLease = await leaseWitness(local); expect(newLease.request_id).toBe(first.requestId);
  expect(newLease.attempt_id).not.toBe(originalLease.attempt_id); expect(newLease.attempt_id).not.toBe(first.requestId);
  expect(newLease.processing_until).toBe(recoverAt + 40_000);
  expect(await witnessRows(local, 'messages')).toEqual(beforeRows);
  await expect(page.locator('.answer-turn')).toHaveCount(2); await expect(page.locator('.send-hint')).toHaveText('Limite atteinte');
  expect(before.transcript[1]!.result?.status).toBe('failed');
  await expect(status(page)).toContainText('enregistré un résultat simulé pour cette question');
  await expect(status(page)).not.toContainText('enregistré un échec');
  expect(gets).toBe(2); expect(posts.map(p => p.action)).toEqual([undefined, 'recover']); expect(posts[1]!.body).toBe(body); expect(await captures.evaluate(count => count())).toBe(1);
  const after = await read('after recovery finalization'), { result, status: final, ...immutable } = after.transcript[0]!;
  expect({ ...immutable, status: 'interrupted' }).toEqual(first); expect(final).toBe('completed'); expect(after.transcript[1]).toEqual(before.transcript[1]);
  expect(result?.blocks[0]?.text).toContain('0 précédent(s)'); expect(await page.locator('.answer-turn .sent-question').allTextContents()).toEqual([original, later.question]);
  const headings = page.locator('.answer-turn h2');
  await expect(headings.first()).toHaveAttribute('id', `answer-${first.requestId}`);
  await expect(headings.first()).toBeFocused(); await expect(headings.last()).not.toBeFocused();
  await expect(field).toHaveValue(draft); await counts(local, 1, 2);
  expect(await leaseRows(local)).toEqual([]);
  expect(await witnessRows(local, 'messages')).toEqual(beforeRows);
});

// Project only the explicitly named observations; driver requests and D1
// assertions use the real simulated Worker, outside the browser traffic counts.
for (const scenario of ['live owner 409', 'lost recovery receipt', 'dated read', 'dated refusal', 'provider unavailable', 'contradictory invalid_request', 'contradictory recovery conflict', 'catalog vs interrupted scope', 'first admission stale', 'first admission limit'] as const) {
  test(`conditional recovery: ${scenario}`, async ({ local, page }) => {
    await start(local, 'interrupted'); await page.goto(url);
    const creation = page.waitForResponse(r => r.status() === 201); await free(page).click();
    const access = await (await creation).json() as CreatedConversation, path = `${url}api/conversations/${access.conversationId}`;
    const auth = { Authorization: `Bearer ${access.sessionToken}` };
    const read = async () => (await (await page.request.get(path, { headers: auth })).json()) as ConversationView;
    const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer', exact: true });
    const verify = page.getByRole('button', { name: 'Obtenir la réponse', exact: true });
    const original = '  Question fictive à confirmer ?  ', draft = 'Brouillon distinct et conservé';
    const resumeAt = '2026-11-25T13:33:00.000Z', dated = { resumeAt };
    const absent = scenario === 'catalog vs interrupted scope';
    const firstOnly = scenario === 'first admission stale' || scenario === 'first admission limit';
    const captures = await countCaptures(page);
    await expect(field).toBeEditable(); await field.fill(original); await expect(send).toBeEnabled(); await page.clock.install();
    const posts: Array<{ body: string; action: string | undefined }> = [];
    let reads = 0, health = 0, creates = 0, driver: Promise<number> | undefined;
    page.on('request', r => { if (r.url().endsWith('/api/health')) health++; if (r.method() === 'POST' && r.url().endsWith('/api/conversations')) creates++; });
    await page.route(path, async route => {
      reads++; if (scenario !== 'dated read') return route.continue();
      const response = await route.fetch(), view = await response.json() as ConversationView;
      expect(view.transcript.map(r => r.status)).toEqual(['interrupted']);
      return route.fulfill({ response, json: { ...view, admission: { available: false, reason: 'processing_unavailable', ...dated } } });
    });
    await page.route(`${path}/messages`, async route => {
      const data = route.request().postDataJSON();
      posts.push({ body: route.request().postData()!, action: route.request().headers()['x-submission-action'] });
      if (posts.length === 1) {
        const first = absent ? await page.request.post(`${path}/messages`, { headers: auth,
          data: { ...data, requestId: 'fiction-interrupted', question: 'Une autre question fictive' } }) : await route.fetch();
        expect(first.status()).toBe(503);
        return route.fulfill({ status: 502, body: '' });
      }
      if (scenario === 'live owner 409') {
        driver = page.request.post(`${path}/messages`, { headers: { ...auth, 'X-Submission-Action': 'recover' }, data }).then(r => r.status());
        await expect.poll(async () => (await read()).processing.status).toBe('in_progress');
        const result = await route.fetch(); expect(result.status()).toBe(409); expect((await result.json()).error.code).toBe('request_in_progress');
        return route.fulfill({ response: result });
      }
      if (scenario === 'lost recovery receipt') {
        const result = await route.fetch(); expect(result.status()).toBe(200);
        return route.fulfill({ status: 502, body: '' });
      }
      if (scenario === 'contradictory recovery conflict') {
        // A receipt projection only; do not forward this recovery to D1.
        return route.fulfill({ status: 409, json: { requestId: data.requestId,
          error: { code: 'request_conflict', message: 'Conflit fictif', retryable: false, retryMode: 'none' } } });
      }
      if (absent) {
        const view = await read(), scope = view.transcript[0]!.submittedScope;
        expect(view.transcript.map(r => r.status)).toEqual(['interrupted']);
        return route.fulfill({ status: 409, json: { requestId: data.requestId, catalogHash: scope.catalogHash, catalogRevision: 'c'.repeat(40),
          error: { code: 'catalog_stale', message: 'Catalogue fictif', retryable: false, retryMode: 'none' } } });
      }
      if (firstOnly) {
        const stale = scenario === 'first admission stale';
        return route.fulfill({ status: stale ? 409 : 429, json: { requestId: data.requestId,
          ...(stale && { catalogRevision: 'c'.repeat(40), catalogHash: 'd'.repeat(64) }),
          error: { code: stale ? 'catalog_stale' : 'turn_limit_reached', message: 'Refus fictif de première admission', retryable: false, retryMode: 'none' } } });
      }
      const contradictory = scenario === 'contradictory invalid_request';
      return route.fulfill({ status: contradictory ? 400 : 503, json: { requestId: data.requestId,
        error: { code: contradictory ? 'invalid_request' : 'provider_unavailable', message: 'Traitement fictif', retryable: false, retryMode: 'none', ...(scenario === 'dated refusal' && dated) } } });
    });
    await send.click(); await expect(verify).toBeVisible(); await field.fill(draft);
    const before = await read(); expect(before.transcript.map(r => r.status)).toEqual(['interrupted']);
    const conflict = scenario === 'contradictory recovery conflict';
    const beforeConflict = conflict ? await witnessRows(local, 'messages') : null;
    if (conflict) expect(before.transcript[0]).toMatchObject({ requestId: JSON.parse(posts[0]!.body).requestId, question: original });
    await verify.click();
    if (scenario === 'live owner 409') await expect(status(page)).toContainText('a refusé la reprise : la question était déjà en traitement');
    else if (scenario === 'dated read' || scenario === 'dated refusal') {
      await expect(status(page)).toContainText('traitement local n’est pas disponible');
      await expect(status(page)).toContainText('25/11/2026 13:33:00 UTC');
    } else if (scenario === 'provider unavailable') {
      await expect(status(page)).toContainText('Le service a refusé de traiter cette tentative.');
    } else {
      await expect(status(page)).toContainText('Le résultat de l’envoi effectué après votre demande n’est pas confirmé');
      await expect(status(page)).not.toContainText('Aucun nouvel envoi');
    }
    await expect(page.locator('.waiting')).toHaveCount(0); await expect(field).toHaveValue(draft); await expect(send).toBeDisabled();
    await expect(verify).toHaveCount(absent || firstOnly || conflict || scenario === 'lost recovery receipt' || scenario === 'contradictory invalid_request' ? 1 : 0);
    await expect(page.locator('.pending-turn').filter({ hasText: original.trim() }).getByText('Traitement interrompu')).toHaveCount(scenario === 'dated read' ? 1 : 0);
    if (scenario.startsWith('dated')) await page.clock.setFixedTime(new Date(resumeAt));
    await page.clock.fastForward(65_000);
    const expectedPosts = scenario === 'dated read' ? 1 : 2;
    expect({ reads, health, creates, posts: posts.length }).toEqual({ reads: 1, health: absent ? 1 : 0, creates: 0, posts: expectedPosts });
    expect(posts.map(p => p.action)).toEqual(expectedPosts === 1 ? [undefined] : [undefined, absent ? 'submit' : 'recover']);
    if (expectedPosts === 2) expect(posts[1]!.body).toBe(posts[0]!.body);
    expect(await captures.evaluate(count => count())).toBe(1);
    if (driver) expect(await driver).toBe(200);
    const after = await read(); expect(after.transcript.map(r => r.requestId)).toEqual(before.transcript.map(r => r.requestId));
    const completed = scenario === 'live owner 409' || scenario === 'lost recovery receipt';
    expect(after.transcript[0]!.status).toBe(completed ? 'completed' : 'interrupted');
    if (firstOnly || conflict || scenario === 'contradictory invalid_request' || scenario === 'provider unavailable') expect(after).toEqual(before);
    if (beforeConflict) expect(await witnessRows(local, 'messages')).toEqual(beforeConflict);
    expect(JSON.parse((await fixtureDb(local, 'counts')).trim().split('\n').at(-1)!)).toEqual({ conversations: 1, creations: 1, messages: 1, answers: completed ? 1 : 0 });
  });
}

test('direct receipt after verified empty abandonment waits for its real second rank', async ({ local, page }) => {
  await start(local);
  // Only the opening catalog is projected. Verification and consent read real state.
  await page.route('**/api/health', async route => {
    const response = await route.fetch(), catalogHash = 'a'.repeat(64);
    return route.fulfill({ response, json: { ...await response.json(), catalogHash, catalogAssetPath: `/assets/resources-catalog.${catalogHash}.json` } });
  }, { times: 1 });
  await page.goto(url);
  const created = page.waitForResponse(r => r.status() === 201); await free(page).click();
  const access = await (await created).json() as CreatedConversation, path = `${url}api/conversations/${access.conversationId}`;
  const auth = { Authorization: `Bearer ${access.sessionToken}` };
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer', exact: true });
  const verify = page.getByRole('button', { name: 'Obtenir la réponse', exact: true });
  const abandon = page.getByRole('button', { name: /Confirmer l’abandon/ });
  const pending = page.locator('.pending-turn .sent-question'), answers = page.locator('.answer-turn .sent-question');
  const original = '  Question fictive abandonnée  ', visitor = '  Nouvelle question du visiteur  ',
    first = 'Premier tour fictif du pilote', draft = 'Brouillon ultérieur à conserver';
  await field.fill(original); await expect(send).toBeEnabled();
  const captures = await countCaptures(page);
  const traffic: string[] = [], pilotPosts: string[] = [], reads: ConversationView[] = [];
  const posts: { body: string; action: string | undefined }[] = [];
  let catalog!: { catalogHash: string; catalogRevision: string }, receipt: ConversationResult | undefined;
  let release!: () => void;
  const hold = new Promise<void>(done => { release = done; });
  const beforeConsent = ['POST', 'GET', 'health', 'GET'];
  const afterConsent = [...beforeConsent, 'GET'];
  const afterSend = [...afterConsent, 'POST', 'GET'];
  page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/api/conversations')) traffic.push('CREATE'); });
  await page.route('**/api/health', async route => {
    traffic.push('health');
    const response = await route.fetch(); expect(response.status()).toBe(200);
    const { catalogHash, catalogRevision } = await response.json(); catalog = { catalogHash, catalogRevision };
    return route.fulfill({ response });
  });
  await page.route(`${path}/messages`, async route => {
    traffic.push('POST');
    expect(route.request().headers().authorization).toBe(auth.Authorization);
    posts.push({ body: route.request().postData()!, action: route.request().headers()['x-submission-action'] });
    if (posts.length === 1) return route.fulfill({ status: 502, body: '' }); // Original never forwarded.
    expect(posts).toHaveLength(2);
    const response = await route.fetch(); expect(response.status()).toBe(200);
    receipt = await response.json() as ConversationResult;
    return route.fulfill({ response });
  });
  await page.route(path, async route => {
    traffic.push('GET');
    expect(route.request().method()).toBe('GET');
    expect(route.request().headers().authorization).toBe(auth.Authorization);
    const response = await route.fetch(); expect(response.status()).toBe(200);
    reads.push(await response.json() as ConversationView);
    if (reads.length === 4) await hold; // Hold the genuine placement response, not the receipt.
    return route.fulfill({ response });
  });
  try {
    await send.click(); await expect(verify).toBeVisible(); await field.fill(visitor);
    expect(await pending.textContent()).toBe(original);
    const abandoned = JSON.parse(posts[0]!.body);
    expect(abandoned.question).toBe(original);
    expect(await captures.evaluate(count => count())).toBe(1);
    await verify.press('Enter'); await expect(abandon).toBeVisible();
    expect(traffic).toEqual(beforeConsent);
    expect(abandoned.selection.catalogHash).not.toBe(catalog.catalogHash);
    await expect(send).toBeDisabled(); await expect(field).toHaveValue(visitor);
    await counts(local, 1, 0);

    await abandon.press('Enter'); await expect(status(page)).toHaveText('Envoi abandonné. Aucune nouvelle question envoyée.');
    await expect(send).toBeEnabled(); await expect(field).toBeFocused(); await expect(field).toHaveValue(visitor);
    await expect(pending).toHaveCount(0); await expect(answers).toHaveCount(0);
    expect(traffic).toEqual(afterConsent); expect(pilotPosts).toEqual([]);
    expect(reads.map(view => view.transcript)).toEqual([[], [], []]);
    expect(reads[2]?.admission).toEqual({ available: true });
    expect(await captures.evaluate(count => count())).toBe(1);
    await counts(local, 1, 0);

    const pilotId = 'fiction-first-after-abandonment';
    pilotPosts.push(pilotId);
    const result = await page.request.post(`${path}/messages`, { headers: auth, data: {
      requestId: pilotId, question: first, selection: { ...catalog, resourceIds: [] },
    } });
    expect(result.status()).toBe(200);
    const pilotReceipt = await result.json() as ConversationResult;
    const beforeSend = await witnessRows(local, 'messages');
    expect(beforeSend).toMatchObject([{ id: pilotReceipt.messageId, request_id: pilotId, ordinal: 1, question: first }]);
    await counts(local, 1, 1);
    expect(traffic).toEqual(afterConsent);
    expect(await captures.evaluate(count => count())).toBe(1);
    await expect(answers).toHaveCount(0); await expect(field).toHaveValue(visitor);

    await send.click(); await expect.poll(() => reads.length).toBe(4);
    await expect(status(page)).toContainText('Vérification de la place');
    await expect(answers).toHaveCount(0); expect(await pending.textContent()).toBe(visitor);
    await expect(verify).toHaveCount(0); await expect(send).toBeDisabled();
    const fresh = JSON.parse(posts[1]!.body);
    expect(fresh.requestId).not.toBe(abandoned.requestId); expect(fresh.requestId).not.toBe(pilotId);
    expect(fresh).toEqual({ requestId: fresh.requestId, question: visitor, selection: { ...catalog, resourceIds: [] } });
    expect(posts.map(post => post.action)).toEqual([undefined, undefined]);
    expect(pilotPosts).toEqual([pilotId]); expect(traffic).toEqual(afterSend);
    expect(await captures.evaluate(count => count())).toBe(2);
    expect(receipt?.requestId).toBe(fresh.requestId);
    const placement = reads[3]!;
    expect(placement.transcript.map(row => [row.requestId, row.question, row.status])).toEqual([
      [pilotId, first, 'completed'], [fresh.requestId, visitor, 'completed'],
    ]);
    expect(placement.transcript.map(row => row.result)).toEqual([pilotReceipt, receipt]);
    await field.fill(draft); await field.focus();
    release();

    await expect(answers).toHaveCount(2);
    expect(await answers.allTextContents()).toEqual([first, visitor]);
    await expect(pending).toHaveCount(0); await expect(verify).toHaveCount(0);
    await expect(field).toHaveValue(draft); await expect(field).toBeFocused(); await expect(send).toBeEnabled();
    const persisted = await witnessRows(local, 'messages');
    expect(persisted.slice(0, 1)).toEqual(beforeSend);
    expect(persisted.slice(1)).toMatchObject([{ id: receipt?.messageId, request_id: fresh.requestId, ordinal: 2, question: visitor }]);
    expect(persisted.some(row => row.request_id === abandoned.requestId)).toBe(false);
    await counts(local, 1, 2);
    expect(await answers.allTextContents()).toEqual([first, visitor]);
    expect(traffic).toEqual(afterSend); expect(await captures.evaluate(count => count())).toBe(2);
  } finally { release(); }
});

for (const placementLost of [false, true]) test(`direct receipt after recovery: real interposed admission (placement lost: ${placementLost})`, async ({ local, page }) => {
  await start(local, 'detachedInterrupted'); await page.goto(url);
  const created = page.waitForResponse(r => r.status() === 201); await free(page).click();
  const access = await (await created).json() as CreatedConversation, path = `${url}api/conversations/${access.conversationId}`;
  const auth = { Authorization: `Bearer ${access.sessionToken}` };
  const read = async () => (await (await page.request.get(path, { headers: auth })).json()) as ConversationView;
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer', exact: true });
  const verify = page.getByRole('button', { name: 'Obtenir la réponse' });
  const original = 'Première question fictive interrompue', earlier = 'Deuxième question du pilote',
    intervening = 'Question intercalée du pilote', direct = 'Nouvelle question du visiteur', draft = 'Brouillon suivant à conserver';
  const captures = await countCaptures(page);
  await field.fill(original); await expect(send).toBeEnabled();
  const traffic: string[] = [], posts: { body: string; action: string | undefined }[] = [];
  let reads = 0, release!: () => void;
  const hold = new Promise<void>(done => { release = done; });
  let receipt: ConversationResult | undefined, placement: ConversationView | undefined;
  page.on('request', r => { if (r.url().endsWith('/api/health')) traffic.push('health'); if (r.method() === 'POST' && r.url().endsWith('/api/conversations')) traffic.push('CREATE'); });
  const pilot = async (requestId: string, question: string) => {
    const response = await page.request.post(`${path}/messages`, { headers: auth, data: { ...JSON.parse(posts[0]!.body), requestId, question } });
    expect(response.status()).toBe(200);
    return await response.json() as ConversationResult;
  };
  await page.route(`${path}/messages`, async route => {
    traffic.push('POST'); posts.push({ body: route.request().postData()!, action: route.request().headers()['x-submission-action'] });
    if (posts.length === 3) await pilot('fiction-interposed', intervening);
    const response = await route.fetch();
    if (posts.length === 1) { expect(response.status()).toBe(503); return route.fulfill({ status: 502 }); }
    expect(response.status()).toBe(200);
    if (posts.length === 3) receipt = await response.json() as ConversationResult;
    return route.fulfill({ response });
  });
  await page.route(path, async route => {
    traffic.push('GET'); expect(route.request().method()).toBe('GET'); expect(route.request().headers().authorization).toBe(auth.Authorization);
    const placingDirect = ++reads === 3, response = await route.fetch(); expect(response.status()).toBe(200);
    if (placingDirect) {
      placement = await response.json() as ConversationView;
      await hold;
      if (placementLost) return route.fulfill({ status: 502, body: '' });
    }
    return route.fulfill({ response });
  });
  const questions = () => page.locator('.answer-turn .sent-question').allTextContents();
  try {
    await send.click(); await expect(verify).toBeVisible(); await field.fill(direct);
    const interrupted = (await read()).transcript[0]!; expect(interrupted.status).toBe('interrupted');
    const earlierReceipt = await pilot('fiction-before-recovery', earlier);
    const ranks = await witnessRows(local, 'messages'); expect(ranks.map(r => r.ordinal)).toEqual([1, 2]);
    await verify.click(); await expect(send).toBeEnabled(); await expect(page.locator('.answer-turn')).toHaveCount(2);
    expect(await questions()).toEqual([original, earlier]);
    const recovered = await read();
    const { result: recoveredResult, ...first } = recovered.transcript[0]!;
    expect(recoveredResult).toBeDefined(); expect(first.status).toBe('completed');
    expect({ ...first, status: 'interrupted' }).toEqual(interrupted);
    expect(recovered.transcript[1]?.result).toEqual(earlierReceipt);
    expect(await witnessRows(local, 'messages')).toEqual(ranks);
    expect(traffic).toEqual(['POST', 'GET', 'POST', 'GET']);
    await send.click(); await expect.poll(() => placement?.transcript.length).toBe(4);
    await expect(status(page)).toContainText('Vérification de la place');
    expect(await questions()).toEqual([original, earlier]);
    await expect(page.locator('.pending-turn .sent-question')).toHaveText(direct);
    await expect(verify).toHaveCount(0); await expect(send).toBeDisabled();
    await field.fill(draft);
    const reader = page.locator('.answer-turn h2').first(); await reader.focus();
    const top = await readingTop(page);
    expect(placement?.transcript.slice(0, 2)).toEqual(recovered.transcript);
    expect(placement?.transcript.map(row => row.question)).toEqual([original, earlier, intervening, direct]);
    expect(placement?.transcript[3]?.result).toEqual(receipt);
    release();
    if (placementLost) {
      await expect(status(page)).toContainText('La place du résultat dans la conversation n’est pas confirmée');
      await expect(verify).toBeVisible(); await expect(send).toBeDisabled();
      expect(await questions()).toEqual([original, earlier]);
      await expect(field).toHaveValue(draft); await expect(reader).toBeFocused(); expect(await readingTop(page)).toBe(top);
      expect(traffic).toEqual(['POST', 'GET', 'POST', 'GET', 'POST', 'GET']);
      // A pointer gesture can request one authenticated re-read; keep the reader focused.
      await verify.dispatchEvent('click');
    }
    await expect(page.locator('.answer-turn')).toHaveCount(4); await expect(send).toBeEnabled();
    expect(await questions()).toEqual([original, earlier, intervening, direct]);
    await expect(field).toHaveValue(draft); await expect(reader).toBeFocused(); expect(await readingTop(page)).toBe(top);
    await expect(verify).toHaveCount(0); await expect(page.locator('.pending-turn')).toHaveCount(0);
    expect(posts.map(post => post.action)).toEqual([undefined, 'recover', undefined]); expect(posts[1]?.body).toBe(posts[0]?.body);
    expect(JSON.parse(posts[2]!.body)).toMatchObject({ requestId: receipt?.requestId, question: direct });
    expect(await captures.evaluate(count => count())).toBe(2);
    expect(traffic).toEqual(['POST', 'GET', 'POST', 'GET', 'POST', 'GET', ...(placementLost ? ['GET'] : [])]);
    expect(await read()).toEqual(placement);
    const persisted = await witnessRows(local, 'messages');
    expect(persisted.slice(0, 2)).toEqual(ranks);
    expect(persisted.slice(2).map(row => [row.ordinal, row.request_id, row.question])).toEqual([[3, 'fiction-interposed', intervening], [4, receipt?.requestId, direct]]);
    await counts(local, 1, 4);
  } finally { release(); }
});

test('conditional first submission reaches a Worker without a processor; ordinary POST and saved replay keep precedence', async ({ local, page }) => {
  await start(local, 'conditionalMissingProcessor'); await page.goto(url);
  const creation = page.waitForResponse(r => r.status() === 201); await free(page).click();
  const access = await (await creation).json() as CreatedConversation, path = `${url}api/conversations/${access.conversationId}`;
  const auth = { Authorization: `Bearer ${access.sessionToken}` }, messages = `${path}/messages`;
  const read = async () => await (await page.request.get(path, { headers: auth })).json() as ConversationView;
  const ordinary = `${messages}?fiction-uncomposed`;
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer', exact: true });
  const verify = page.getByRole('button', { name: 'Obtenir la réponse', exact: true });
  const original = '  Question originale fictive  ', draft = 'Brouillon non envoyé';
  await expect(field).toBeEditable(); await field.fill(original); await expect(send).toBeEnabled();
  await page.clock.install(); const captures = await countCaptures(page);
  const traffic: string[] = [], bytes: string[] = [];
  page.on('request', r => { if (r.url() === path) traffic.push('read');
    if (r.url().endsWith('/api/health')) traffic.push('health');
    if (r.method() === 'POST' && r.url().endsWith('/api/conversations')) traffic.push('create'); });
  await page.route(messages, route => {
    traffic.push(route.request().headers()['x-submission-action'] ?? 'ordinary'); bytes.push(route.request().postData()!);
    return bytes.length === 1 ? route.fulfill({ status: 502, body: '' }) : route.continue();
  });
  await send.click(); await expect(verify).toBeVisible(); await field.fill(draft);
  const before = await read(); expect(before).toMatchObject({ transcript: [], processing: { status: 'idle' }, admission: { available: true } });
  expect(await leaseRows(local)).toEqual([]);
  const data = JSON.parse(bytes[0]!);
  for (const headers of [auth, { ...auth, 'X-Submission-Action': 'unrecognized' }]) {
    const refusal = await page.request.post(ordinary, { headers, data });
    expect(refusal.status()).toBe(503);
    expect(await refusal.json()).toMatchObject({ requestId: data.requestId, error: { code: 'result_unavailable', retryable: true, retryMode: 'same_request' } });
  }
  const receipt = page.waitForResponse(r => r.url() === messages);
  await verify.click();
  const refusal = await receipt; expect(refusal.status()).toBe(503);
  expect(await refusal.json()).toMatchObject({ requestId: data.requestId, error: { code: 'provider_unavailable', retryable: false, retryMode: 'none' } });
  await expect(status(page)).toContainText('traitement local n’est pas disponible');
  await expect(status(page)).toContainText('Le service a refusé de traiter cette tentative.');
  await expect(status(page)).not.toContainText('n’a pas été admise');
  await expect(verify).toHaveCount(0); await expect(send).toBeDisabled(); await expect(field).toHaveValue(draft);
  await expect(page.locator('.pending-turn .sent-question')).toHaveText(original.trim());
  await page.clock.fastForward(65_000);
  expect(traffic).toEqual(['ordinary', 'read', 'health', 'submit']);
  expect(bytes).toEqual([bytes[0], bytes[0]]); expect(await captures.evaluate(count => count())).toBe(1);
  expect(await read()).toEqual(before); expect(await leaseRows(local)).toEqual([]); await counts(local, 1, 0);

  // Driver requests alone now create a saved result, then exercise the same
  // uncomposed route. The marker cannot bypass access, identity or a live owner.
  const marked = { ...auth, 'X-Submission-Action': 'submit' };
  const denied = await page.request.post(messages, { headers: { 'X-Submission-Action': 'submit' }, data });
  expect(denied.status()).toBe(401);
  const driver = page.request.post(messages, { headers: auth, data });
  await expect.poll(async () => (await read()).processing.status).toBe('in_progress');
  const busy = await page.request.post(messages, { headers: marked, data });
  expect(busy.status()).toBe(409); expect((await busy.json()).error.code).toBe('request_in_progress');
  const saved = await driver; expect(saved.status()).toBe(200); const result = await saved.json();
  const canonical = await read();
  const conflict = await page.request.post(messages, { headers: marked, data: { ...data, question: 'Autre texte' } });
  expect(conflict.status()).toBe(409); expect((await conflict.json()).error.code).toBe('request_conflict');
  const replay = await page.request.post(messages, { headers: marked, data });
  expect(replay.status()).toBe(200); expect(await replay.json()).toEqual(result);
  expect(await read()).toEqual(canonical); expect(await leaseRows(local)).toEqual([]); await counts(local, 1, 1);
  expect(traffic).toEqual(['ordinary', 'read', 'health', 'submit']);
});

for (const target of ['older title', 'older citation', 'surviving link'] as const) test(`verification access loss after focus moves to ${target}`, async ({ local, page }) => {
  await start(local, 'middle'); await page.goto(url);
  const creation = page.waitForResponse(r => r.status() === 201); await free(page).click();
  const access = await (await creation).json() as CreatedConversation, path = `${url}api/conversations/${access.conversationId}`;
  const auth = { Authorization: `Bearer ${access.sessionToken}` };
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer', exact: true });
  const verify = page.getByRole('button', { name: 'Obtenir la réponse', exact: true });
  await expect(field).toBeEditable(); await field.fill('Un passage fictif'); await send.click();
  await expect(page.locator('.answer-turn')).toHaveCount(1);
  await field.fill('Question fictive sans reçu'); await expect(send).toBeEnabled();
  const before = await (await page.request.get(path, { headers: auth })).json();
  let posts = 0, reads = 0, release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(`${path}/messages`, route => { posts++; return route.fulfill({ status: 502, body: '' }); });
  await page.route(path, async route => {
    reads++; await held; return route.fulfill({ status: 401, json: { error: 'conversation_unavailable' } });
  });
  await send.click(); await expect(verify).toBeVisible(); await field.fill('Brouillon distinct');
  await verify.scrollIntoViewIfNeeded(); await verify.focus(); await verify.press('Enter');
  try {
    await expect.poll(() => reads).toBe(1);
    await expectVisibleRecoveryFocus(page.locator('.pending-turn'));
    const elsewhere = target === 'older title' ? page.locator('.answer-turn h2') : target === 'older citation' ? page.locator('.answer-turn .file-token') :
      page.getByRole('link', { name: 'Diagnostic technique local' });
    await elsewhere.focus(); await expect(elsewhere).toBeFocused();
    release();
    await expect(status(page)).toContainText('Cette conversation n’est pas accessible.');
    const back = page.getByRole('link', { name: /Retour à l’entrée sans créer/ });
    await expect(back).toBeVisible(); await expect(target === 'surviving link' ? elsewhere : back).toBeFocused();
    await expect(page.locator('.answer-turn, .pending-turn')).toHaveCount(0);
    await expect(field).toHaveValue(''); await expect(send).toBeDisabled();
    expect({ reads, posts }).toEqual({ reads: 1, posts: 1 });
    expect(await (await page.request.get(path, { headers: auth })).json()).toEqual(before); await counts(local, 1, 1);
  } finally { release(); }
});

for (const mobile of [false, true]) for (const freeEntry of [false, true]) {
  test(`${mobile ? 'touch' : 'keyboard'} ${freeEntry ? 'free entry' : 'suggestion'} — one deliberate turn in workerd/D1`, async ({ local, page: base }, info) => {
    await start(local);
    const context = await base.context().browser()!.newContext({ hasTouch: mobile, viewport: { width: mobile ? 320 : 1280, height: mobile ? 580 : 800 } });
    try {
      let external = 0, creates = 0, posts = 0;
      await context.route('**/*', route => {
        const req = route.request(), target = new URL(req.url());
        if (target.origin !== url.slice(0, -1)) { external++; return route.abort(); }
        if (req.method() === 'POST' && target.pathname === '/api/conversations') creates++;
        if (req.method() === 'POST' && target.pathname.endsWith('/messages')) posts++;
        return route.continue();
      });
      const page = await context.newPage();
      await page.goto(url);
      const card = page.getByRole('region', { name: /Par où/ });
      await expect(card.getByRole('button')).toHaveCount(3);
      await expect(card).toHaveCSS('background-color', 'rgb(251, 250, 246)');
      await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(243, 240, 232)');
      await expect(page.locator('body')).toHaveCSS('font-family', /Manrope/);
      if (mobile === freeEntry) await page.screenshot({ fullPage: true, path: info.outputPath('entry-landing.png') });
      const suggested = card.getByRole('button').first();
      await expect(suggested).toHaveCSS('font-family', /Newsreader/);
      const expected = freeEntry ? '  Quels choix décrit le projet fictif ?  ' : (await suggested.innerText());
      const message = page.waitForResponse(r => r.url().endsWith('/messages') && r.status() === 200);
      const receipt = page.waitForResponse(r => r.url() === `${url}api/conversations` && r.status() === 201);
      if (mobile) await (freeEntry ? free(page) : suggested).tap();
      else {
        await page.keyboard.press('Tab'); await expect(suggested).toBeFocused();
        await expect(suggested).toHaveCSS('outline-style', 'solid');
        await page.keyboard.press('Tab'); await expect(card.getByRole('button').nth(1)).toBeFocused();
        await page.keyboard.press('Tab'); await expect(free(page)).toBeFocused();
        if (!freeEntry) { await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Shift+Tab'); }
        await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
      }
      const access = await (await receipt).json() as CreatedConversation;
      const title = page.getByRole('heading', { name: 'BC — nom non renseigné' });
      await expect(title).toBeFocused();
      const guide = page.locator('details');
      await expect(guide).toHaveAttribute('open', '');
      await expect(guide).toContainText('clés API');
      await expect(guide).toHaveCSS('background-color', 'rgb(251, 250, 246)');
      await expect(page.getByText('Lieu non renseigné')).toBeVisible();
      await expect(page.getByText('Lieu non renseigné')).toHaveCSS('font-family', /DM Mono/);
      await expect(page.locator('header')).toHaveCSS('position', 'static');
      expect(await page.locator('html').evaluate(el => (el as unknown as { scrollWidth: number }).scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
      const identityBox = await page.locator('header').boundingBox();
      const guideBox = await guide.boundingBox();
      expect(identityBox!.y + identityBox!.height).toBeLessThanOrEqual(guideBox!.y);
      const summary = guide.locator('summary');
      if (mobile) await summary.tap();
      else { await page.keyboard.press('Tab'); await expect(summary).toBeFocused(); await page.keyboard.press('Space'); }
      await expect(guide).not.toHaveAttribute('open');
      if (mobile) await summary.tap(); else await page.keyboard.press('Enter');
      await expect(guide).toHaveAttribute('open', '');
      if (freeEntry) {
        await expect(status(page)).toContainText('Aucune question envoyée');
        await counts(local, 1, 0);
        await expect(page.getByLabel('Votre première question')).toHaveValue('');
        const field = page.getByLabel('Votre première question'), submit = page.getByRole('button', { name: 'Envoyer' });
        await field.fill('Une ligne'); const line = (await field.boundingBox())!.height;
        await field.fill('Une ligne\nDeux lignes\nTrois lignes'); const three = (await field.boundingBox())!.height;
        expect(three).toBeGreaterThan(line + 20);
        // Without intrinsic field sizing, the native three-row fallback remains usable.
        const fixed = await page.addStyleTag({ content: '.composer textarea { field-sizing: fixed; }' });
        await field.fill('Une ligne');
        expect((await field.boundingBox())!.height).toBeGreaterThan(line + 20);
        await fixed.evaluate(el => (el as unknown as { remove(): void }).remove());
        const boundary = '😀'.repeat(1000);
        await field.fill(boundary); await expect(page.locator('#count')).toHaveText('1000 / 1000 caractères'); await expect(submit).toBeEnabled();
        await field.fill(boundary + 'x'); await expect(page.locator('#count')).toHaveText('1001 / 1000 caractères'); await expect(submit).toBeDisabled();
        const long = 'Ligne fictive\n'.repeat(100);
        await field.fill(long); await expect(field).toHaveValue(long);
        await expect(submit).toBeDisabled(); await expect(page.locator('#input-guidance')).toContainText('Raccourcissez');
        const size = page.viewportSize()!;
        for (const height of [size.height, mobile ? 355 : 500]) {
          await page.setViewportSize({ width: size.width, height });
          await composerControlsFit(page);
          if (mobile && height === 355) await page.screenshot({ path: info.outputPath('long-fictional-draft-320x355.png') });
          expect(await field.evaluate(el => { const a = el as unknown as { scrollHeight: number; clientHeight: number }; return a.scrollHeight > a.clientHeight; })).toBe(true);
        }
        await page.setViewportSize(size); await page.locator('form').dispatchEvent('submit'); expect(posts).toBe(0);
        await field.fill(expected);
        if (mobile) await submit.tap(); else { await page.keyboard.press('Tab'); await expect(submit).toBeFocused(); await page.keyboard.press('Enter'); await expect(page.getByRole('textbox')).toBeFocused(); }
      }
      await expect(status(page)).toContainText('enregistré un résultat simulé');
      if (mobile === freeEntry) await page.screenshot({ fullPage: true, path: info.outputPath('entry-guide.png') });
      const saved = await (await message).json() as ConversationResult;
      expect(saved.status).toBe('clarification');
      await canonical(page, access, expected, saved);
      expect(await page.locator('.sent-question').textContent()).toBe(expected);
      await expect(page.locator('.answer-passage > p')).toHaveText(saved.blocks.map(b => b.text));
      await page.reload(); await expect(page.getByText(/ne reprend pas un accès/)).toBeVisible();
      await counts(local, 1, 1);
      expect({ external, creates, posts }).toEqual({ external: 0, creates: 1, posts: 1 });
    } finally { await context.close(); }
  });
}

test('lost 201 discards the suggestion; only an explicit empty creation can spend again', async ({ local, page }) => {
  await start(local);
  await page.route('**/api/conversations', async route => {
    expect((await route.fetch()).status()).toBe(201);
    await route.abort();
  }, { times: 1 });
  await page.goto(url);
  await page.locator('.suggestion').first().evaluate(el => { const button = el as unknown as { click(): void }; button.click(); button.click(); });
  await expect(page.getByText(/création a peut-être abouti/)).toBeVisible();
  await counts(local, 1, 0);
  await page.getByRole('button', { name: /nouvelle conversation vide/ }).click();
  await expect(status(page)).toContainText('Aucune question envoyée');
  await expect(page.getByRole('textbox')).toHaveValue('');
  await counts(local, 2, 0);
});

test('lost completed message result is unknown; reload never recovers or replays', async ({ local, page }) => {
  await start(local);
  await page.clock.install();
  let posts = 0, reads = 0;
  page.on('request', req => { if (req.method() === 'GET' && req.url().includes('/api/conversations/')) reads++; });
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/messages', async route => { posts++; expect((await route.fetch()).status()).toBe(200); await hold; await route.abort(); });
  await page.goto(url); const suggestion = page.locator('.suggestion').last(), question = await suggestion.innerText(); await suggestion.click();
  try { await expect(page.locator('.pending-turn')).toHaveCount(1); await page.getByRole('textbox').fill('Brouillon intact');
    expect(await page.locator('.pending-turn .sent-question').textContent()).toBe(question);
  } finally { release(); }
  await expect(status(page)).toContainText('Résultat inconnu');
  await expect(page.locator('.pending-turn')).toHaveCount(1); await expect(page.locator('.waiting')).toHaveCount(0);
  await expect(page.getByRole('textbox')).toHaveValue('Brouillon intact'); await expect(page.getByRole('button', { name: 'Envoyer' })).toBeDisabled();
  expect(await page.locator('.pending-turn .sent-question').textContent()).toBe(question);
  await page.getByRole('textbox').fill('Encore modifiable'); await expect(page.getByRole('textbox')).toHaveValue('Encore modifiable');
  expect(await page.locator('.pending-turn .sent-question').textContent()).toBe(question); await expect(page.getByRole('button', { name: 'Envoyer' })).toBeDisabled();
  await expect(page.locator('.send-hint')).toBeInViewport({ ratio: 1 });
  await page.locator('form').dispatchEvent('submit'); expect(reads).toBe(1);
  await page.clock.fastForward(65_000);
  await expect(page.getByRole('textbox')).toHaveValue('Encore modifiable');
  await expect(page.getByRole('button', { name: 'Envoyer' })).toBeDisabled();
  expect(await page.locator('.pending-turn .sent-question').textContent()).toBe(question);
  expect({ reads, posts }).toEqual({ reads: 1, posts: 1 });
  await expect(page.locator('.answer-turn')).toHaveCount(0);
  await page.reload(); await expect(page.getByText(/ne reprend pas un accès/)).toBeVisible();
  await counts(local, 1, 1); expect(posts).toBe(1);
});

test('default Worker: distinguish missing documents from missing processor, never simulate success', async ({ local, page }) => {
  await start(local, false, false);
  await page.goto(url); await page.locator('.suggestion').first().click();
  await expect(status(page)).toContainText('documents publics ne sont pas disponibles');
  await expect(status(page)).not.toContainText(/admise|restauré/);
  await fixtureDb(local, 'seed');
  await page.goto(`${url}?diagnostic`); await expect(status(page)).toHaveText('Worker disponible.');
  await page.getByRole('link', { name: 'Retour au portfolio' }).click(); await free(page).click();
  await expect(status(page)).toContainText('traitement local n’est pas disponible');
  await expect(status(page)).not.toContainText(/admise|restauré/);
  await expect(page.locator('.send-hint')).toHaveText('Traitement indisponible'); await expect(page.locator('.send-hint')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('textbox')).not.toBeEditable(); await expect(page.locator('#input-guidance')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Envoyer' })).toBeDisabled();
  await counts(local, 2, 0);
});

test('confirmed allowance shows UTC resume time, no scheduled action', async ({ local, page: base }) => {
  await local.ready(local.start('dev:frontend'), url);
  const page = await base.context().browser()!.newPage({ timezoneId: 'America/Los_Angeles' });
  try {
  let calls = 0;
  await page.route('**/api/conversations', route => { calls++; return route.fulfill({ status: 429, json: { error: 'rate_limited' }, headers: { 'Retry-After': 'Sun, 22 Nov 2026 00:00:00 GMT' } }); });
  await page.clock.install({ time: new Date('2026-11-21T23:59:59Z') });
  await page.goto(url); await free(page).click();
  await expect(page.locator('time')).toHaveAttribute('datetime', '2026-11-22T00:00:00.000Z');
  await expect(page.locator('time')).toHaveText(/22\/11\/2026\s+00:00:00 UTC/);
  await page.reload(); await expect(page.locator('time')).toHaveAttribute('datetime', '2026-11-22T00:00:00.000Z');
  await page.clock.runFor(3000);
  await page.getByRole('link', { name: /Retour à l’entrée/ }).click(); await expect(free(page)).toBeEnabled(); expect(calls).toBe(1);
  } finally { await page.close(); }
});

test('reload between committed creation and receipt discards the selected question', async ({ local, page }) => {
  await start(local);
  let committed!: () => void, release!: () => void;
  const received = new Promise<void>(resolve => { committed = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/conversations', async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    committed(); await hold;
    await route.fulfill({ response }).catch(() => { /* navigation cancelled the request */ });
  });
  await page.goto(url);
  await page.locator('.suggestion').first().click();
  try { await received; await page.reload(); } finally { release(); }
  await expect(page.getByText(/ne reprend pas un accès/)).toBeVisible();
  await counts(local, 1, 0);
});

test('nonempty initial transcript with admission available cannot release a suggestion', async ({ local, page }) => {
  await start(local);
  await page.route('**/api/conversations/*', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), transcript: [{ status: 'completed' }] } });
  });
  let posts = 0; page.on('request', r => { if (r.url().endsWith('/messages')) posts++; });
  await page.goto(url); await page.locator('.suggestion').first().click();
  await expect(status(page)).toContainText('Impossible de vérifier'); await counts(local, 1, 0); expect(posts).toBe(0);
});

test('history denial before creation is a known no-send, not an uncertain POST', async ({ local, page }) => {
  await local.ready(local.start('dev:frontend'), url);
  let posts = 0; page.on('request', r => { if (r.method() === 'POST') posts++; });
  await page.goto(url); await page.evaluate(() => { (globalThis as unknown as { history: { replaceState: () => void } }).history.replaceState = () => { throw new Error('denied'); }; });
  await free(page).click(); await expect(page.getByText(/n’a pas été créée/)).toBeVisible(); expect(posts).toBe(0);
});

test('stale publication identity is rejected, not updated and resubmitted', async ({ local, page }) => {
  await start(local);
  // Project a different publication, not inconsistent revisions for one hash.
  // The real Worker still owns admission and returns its actual identity.
  await page.route('**/api/health', async route => {
    const response = await route.fetch(), current = await response.json(), catalogHash = 'b'.repeat(64);
    expect(catalogHash).not.toBe(current.catalogHash);
    await route.fulfill({ response, json: { ...current, catalogHash, catalogRevision: 'b'.repeat(40), catalogAssetPath: `/assets/resources-catalog.${catalogHash}.json` } });
  });
  let posts = 0; page.on('request', req => { if (req.url().endsWith('/messages')) posts++; });
  await page.goto(url); const chosen = page.locator('.suggestion').first(), question = await chosen.innerText(); await chosen.click();
  await expect(status(page)).toContainText('catalogue a changé');
  await expect(page.locator('.send-hint')).toHaveText('Catalogue modifié'); await expect(page.locator('.send-hint')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('textbox')).toHaveValue(question);
  await expect(page.getByRole('button', { name: 'Envoyer' })).toBeDisabled(); await page.locator('form').dispatchEvent('submit');

  await expect(page.locator('.answer-turn')).toHaveCount(0);
  await counts(local, 1, 0); expect(posts).toBe(1);
});

test('rapid activations claim once; a delayed saved result preserves draft, focus and caret until lifecycle exit', async ({ local, page }) => {
  await start(local); await page.goto(url); await free(page).click();
  const field = page.getByLabel('Votre première question'); await expect(field).toBeEditable();
  let release!: () => void, received!: () => void;
  const hold = new Promise<void>(r => { release = r; }), ready = new Promise<void>(r => { received = r; });
  let posts = 0;
  await page.route('**/messages', async route => {
    posts++; const response = await route.fetch(); received(); await hold; await route.fulfill({ response });
  });
  const live = await status(page).elementHandle();
  await field.fill('Une question fictive ?'); await page.locator('form').evaluate(el => {
    for (let i = 0; i < 2; i++) (el as unknown as EventTarget).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  const draft = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer' });
  try {
    await ready; await expect(page.locator('.pending-turn')).toHaveCount(1); await expect(status(page)).toContainText('En attente');
    expect(await status(page).evaluate((node, original) => node === original, live)).toBe(true);
    await expect(page.locator('.assistant-badge')).toBeVisible(); await expect(page.locator('.waiting')).toBeVisible();
    await expect(page.locator('.waiting')).toContainText('•••');
    await expect(draft).toHaveValue(''); await draft.fill('Nouvelle question'); await expect(send).toBeDisabled();
    expect(await page.locator('.pending-turn .sent-question').textContent()).toBe('Une question fictive ?');
    await expect(page.locator('.send-hint')).toHaveText('En attente •••'); await expect(page.locator('.send-hint')).toBeInViewport({ ratio: 1 });
    await draft.press('Home'); await draft.press('ArrowRight');
    await page.locator('form').dispatchEvent('submit');
  } finally { release(); }
  await expect(send).toBeEnabled(); await expect(page.getByRole('heading', { name: 'Demande de précision' })).toBeVisible();
  await expect(draft).toBeFocused(); await expect(draft).toHaveValue('Nouvelle question');
  expect(await draft.evaluate(el => (el as unknown as { selectionStart: number }).selectionStart)).toBe(1);
  expect(await status(page).evaluate((node, original) => node === original, live)).toBe(true);
  await page.getByRole('button', { name: 'Lire le dernier résultat' }).click();
  await expect(page.getByRole('heading', { name: 'Demande de précision' })).toBeFocused();
  expect(posts).toBe(1);
  await page.goto(`${url}#autre`); await page.evaluate(() => (globalThis as unknown as { dispatchEvent(event: Event): boolean }).dispatchEvent(new Event('pagehide')));
  await expect(page.locator('.answer-turn')).toHaveCount(0);
  await page.getByRole('button', { name: /nouvelle conversation vide/ }).click();
  await expect(field).toBeEditable(); await expect(field).toHaveValue(''); await expect(page.locator('.answer-turn')).toHaveCount(0);
  await counts(local, 2, 1);
});

for (const mode of ['middle', 'failed'] as const) {
  test(`saved ${mode} receipt is rendered from real simulated workerd/D1`, async ({ local, page }) => {
    await start(local, mode);
    await page.goto(url);
    const creation = page.waitForResponse(r => r.url() === `${url}api/conversations` && r.status() === 201);
    const message = page.waitForResponse(r => r.url().endsWith('/messages') && r.status() === 200);
    const trigger = page.locator('.suggestion').first(), question = await trigger.innerText();
    await trigger.click();
    const access = await (await creation).json() as CreatedConversation, result = await (await message).json() as ConversationResult;
    await expect(page.locator('.answer-passage > p')).toHaveText(result.blocks.map(b => b.text));
    await counts(local, 1, 1);
    if (mode === 'failed') {
      expect(result.status).toBe('failed'); await expect(status(page)).toContainText('enregistré un échec');
      await expect(page.locator('.citations')).toHaveCount(0);
    } else {
      expect(result.status).toBe('answered');
      await fixtureDb(local, 'remove-publication');
      const [source] = result.sourceExcerpts;
      expect(source!.sectionTitle).toBe('Solution et choix importants');
      expect(source!.location).toContain(';context:');
      await page.getByRole('button', { name: source!.sourceTitle }).click();
      const viewer = page.getByRole('dialog');
      expect(await viewer.locator('blockquote').textContent()).toBe(source!.excerpt);
      await expect(viewer.locator('blockquote')).toContainText('inventé et sans rapport avec BC');
      await expect(viewer.getByRole('heading', { name: source!.sectionTitle! })).toBeVisible();
      for (const [label, value] of Object.entries({ Fichier: source!.sourcePath, Révision: source!.sourceRevision,
        Emplacement: source!.location, Document: source!.documentId, Fragment: source!.sourceChunkId, Empreinte: source!.contentHash })) {
        expect(await viewer.locator('dl div').filter({ has: page.getByText(label, { exact: true }) }).locator('dd').textContent()).toBe(value);
      }
    }
    await canonical(page, access, question, result);
  });
}

test('two simulated D1 turns: delayed completion leaves the earlier source open; server cap gates further work', async ({ local, page }) => {
  await start(local, 'middle'); await page.setViewportSize({ width: 1600, height: 735 });
  let reads = 0, posts = 0;
  page.on('request', req => { if (req.url().includes('/api/conversations/')) { if (req.method() === 'GET') reads++; else if (req.method() === 'POST') posts++; } });
  const receipt = () => page.waitForResponse(r => r.url().endsWith('/messages') && r.status() === 200).then(r => r.json() as Promise<ConversationResult>);
  const firstReceipt = receipt();
  await page.goto(url); await page.locator('.suggestion').first().click();
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer' });
  await expect(page.locator('.saved-answer')).toHaveCount(1); await field.fill('  Un deuxième passage ?  '); await expect(send).toBeEnabled();
  let received!: () => void, release!: () => void;
  const ready = new Promise<void>(r => { received = r; }), hold = new Promise<void>(r => { release = r; });
  await page.route('**/messages', async route => { const response = await route.fetch(); received(); await hold; await route.fulfill({ response }); });
  const secondReceipt = receipt();
  await send.click(); const viewer = page.getByRole('dialog');
  const reading = page.locator('.reading-pane');
  const passage = page.locator('.answer-passage > p').first();
  let anchor: number, passageTop: number;
  try {
    await ready; await field.fill('Suite non envoyée'); await page.locator('.file-token').first().click();
    await expect(viewer).toHaveClass(/margin-panel/); await viewer.getByRole('button', { name: 'Fermer' }).focus();
    await passage.evaluate(el => (el as unknown as { scrollIntoView(opts: {block: string}): void }).scrollIntoView({ block: 'center' }));
    await expect(passage).toBeInViewport({ ratio: 1 }); passageTop = (await passage.boundingBox())!.y;
    anchor = await reading.evaluate(el => (el as unknown as { scrollTop: number }).scrollTop);
    expect(anchor).toBeGreaterThan(0);
  } finally { release(); }
  await expect(status(page)).toContainText('limite de questions'); await expect(page.locator('.answer-turn')).toHaveCount(2);
  await expect(page.locator('.sent-question').last()).toHaveText('Un deuxième passage ?');
  expect(await page.locator('.sent-question').last().textContent()).toBe('  Un deuxième passage ?  ');
  await expect(field).toHaveValue('Suite non envoyée'); await expect(send).toBeDisabled();
  await expect(viewer.getByRole('button', { name: 'Fermer' })).toBeFocused();
  expect(await reading.evaluate(el => (el as unknown as { scrollTop: number }).scrollTop)).toBe(anchor);
  await expect(viewer.locator('blockquote')).toContainText('inventé et sans rapport avec BC');
  await expect(passage).toBeInViewport({ ratio: 1 }); expect((await passage.boundingBox())!.y).toBeCloseTo(passageTop, 0);
  await expect(page.locator('.send-hint')).toHaveText('Limite atteinte'); await expect(page.locator('.send-hint')).toBeInViewport({ ratio: 1 });
  await field.fill(' '.repeat(1001)); await expect(page.locator('#input-guidance')).toContainText('Raccourcissez');
  await field.fill(''); await expect(page.locator('#input-guidance')).toHaveCount(0); await expect(send).toBeDisabled();
  const [one, two] = await Promise.all([firstReceipt, secondReceipt]);
  expect(one.blocks[0]!.text).not.toBe(two.blocks[0]!.text);
  expect(one.sourceExcerpts[0]!.excerpt).not.toBe(two.sourceExcerpts[0]!.excerpt);
  await expect(page.locator('.answer-passage > p')).toHaveText([one.blocks[0]!.text, two.blocks[0]!.text]);
  expect(await viewer.locator('blockquote').textContent()).toBe(one.sourceExcerpts[0]!.excerpt);
  const first = page.locator('.file-token').first(), second = page.locator('.file-token').last();
  const firstId = await viewer.getAttribute('id'); expect(firstId).toBeTruthy(); await expect(first).toHaveAttribute('aria-controls', firstId!);
  await expect(second).not.toHaveAttribute('aria-controls');
  await second.click(); await expect(viewer).toHaveCount(1);
  expect(await viewer.locator('blockquote').textContent()).toBe(two.sourceExcerpts[0]!.excerpt);
  const secondId = await viewer.getAttribute('id'); expect(secondId).toBeTruthy(); expect(secondId).not.toBe(firstId);
  await expect(second).toHaveAttribute('aria-controls', secondId!); await expect(first).not.toHaveAttribute('aria-controls');
  await page.getByRole('button', { name: 'Lire le dernier résultat' }).click();
  await expect(page.locator('.saved-answer h2').last()).toBeFocused();
  await page.locator('form').dispatchEvent('submit'); expect({ reads, posts }).toEqual({ reads: 3, posts: 2 }); await counts(local, 1, 2);
});

test('controlled pre-admission refusals: unchanged, edited, edit-then-clear, explicit restore/discard', async ({ local, page }) => {
  await start(local); await page.goto(url); await free(page).click();
  let posts = 0, release!: () => void;
  await page.route('**/messages', async route => {
    posts++; const { requestId } = route.request().postDataJSON();
    await new Promise<void>(r => { release = r; });
    // Controlled response only: these POSTs never reach D1.
    await route.fulfill({ status: 400, json: { requestId, error: { code: 'invalid_request', retryMode: 'none', retryable: false, message: 'NON_PUBLIC' } } });
  });
  const field = page.getByRole('textbox');
  for (const [i, action] of ['untouched', 'restore', 'discard'].entries()) {
    const question = `Essai fictif ${'x'.repeat(3 - i)}`; // Each subsequent attempt is shorter.
    await field.fill(question); await page.getByRole('button', { name: 'Envoyer' }).click();
    await expect.poll(() => posts).toBe(i + 1);
    if (action !== 'untouched') { await field.fill('Autre texte'); if (action === 'restore') await field.fill(''); }
    release(); await expect(page.locator('.pending-turn')).toHaveCount(0); await expect(status(page)).toContainText('n’a pas été admise');
    await expect(page.locator('main')).not.toContainText('NON_PUBLIC'); await expect(page.locator('.sent-question')).toHaveCount(0);
    if (action === 'untouched') {
      await expect(field).toHaveAttribute('aria-invalid', 'true');
      await expect(page.getByRole('button', { name: 'Envoyer' })).toBeDisabled(); await page.locator('form').dispatchEvent('submit'); expect(posts).toBe(1);
    }
    if (action !== 'untouched') {
      await expect(status(page)).not.toContainText('restauré');
      expect(await page.locator('.rejected p').first().textContent()).toBe(question);
      await expect(field).toHaveValue(action === 'restore' ? '' : 'Autre texte');
      await expect(page.locator('.rejected')).toContainText(action === 'restore' ? 'champ vide' : 'videz d’abord');
    }
    if (action === 'restore') { await expect(field).toHaveValue(''); await page.getByRole('button', { name: 'Restaurer la question' }).click(); await expect(field).toBeFocused(); }
    if (action === 'discard') {
      await page.setViewportSize({ width: 320, height: 355 });
      const replacement = page.getByRole('button', { name: 'Écarter l’essai précédent et envoyer' });
      await expect(replacement).toBeEnabled();
      expect(await replacement.evaluate(el => {
        const b = el as unknown as { clientHeight: number }; return b.clientHeight;
      })).toBeGreaterThan(44); // At this width the replacement label wraps.
      await field.fill('Question longue\n'.repeat(100)); await expect(replacement).toBeDisabled(); await composerControlsFit(page);
      await field.fill('Autre texte'); await composerControlsFit(page);
      await expect(page.getByRole('button', { name: 'Restaurer la question' })).toBeDisabled();
      await page.getByRole('button', { name: 'Écarter la question non admise' }).click(); await expect(field).toBeFocused();
      await expect(status(page)).not.toContainText('Modifiez'); await expect(page.locator('.send-hint')).toHaveCount(0);
    }
    await expect(field).toHaveValue(action === 'discard' ? 'Autre texte' : question);
    await expect(page.locator('.rejected')).toHaveCount(0);
  }
  await counts(local, 1, 0); expect(posts).toBe(3);
});

for (const corrupt of ['history', 'malformed 401', 'missing timestamp', 'invalid timestamp']) test(`a saved failure is terminal, not authority: one bounded read and no send on ${corrupt}`, async ({ local, page }) => {
  await start(local, 'failed');
  let reads = 0, posts = 0, release!: () => void;
  page.on('request', req => { if (req.method() === 'POST' && req.url().endsWith('/messages')) posts++; });
  await page.route('**/api/conversations/*', async route => {
    const response = await route.fetch();
    if (++reads === 1) return route.fulfill({ response });
    await new Promise<void>(r => { release = r; });
    if (corrupt.endsWith('timestamp')) {
      const view = await response.json(); view.transcript[0].createdAt = corrupt === 'invalid timestamp' ? 'bad' : undefined;
      return route.fulfill({ response, json: view });
    }
    return corrupt === 'history' ? route.fulfill({ response, json: { ...await response.json(), transcript: [] } }) : route.fulfill({ status: 401, json: {} });
  });
  await page.goto(url); await page.locator('.suggestion').first().click();
  const send = page.getByRole('button', { name: 'Envoyer' });
  await expect(page.getByRole('heading', { name: 'Échec du traitement' })).toBeVisible();
  await expect.poll(() => reads).toBe(2);
  try {
    await page.getByRole('textbox').fill('Brouillon'); await expect(send).toBeDisabled();
    await page.locator('form').dispatchEvent('submit');
  } finally { release(); }
  await expect(status(page)).toContainText(/enregistré un échec.*Impossible de vérifier.*prochain envoi est bloqué/); await expect(send).toBeDisabled();
  await expect(page.locator('.send-hint')).toHaveText('Envoi non vérifié'); await expect(page.locator('.send-hint')).toBeInViewport({ ratio: 1 });
  await page.locator('form').dispatchEvent('submit'); await expect(page.locator('.answer-turn')).toHaveCount(1);
  await expect(page.getByRole('textbox')).toHaveValue('Brouillon'); await expect(page.locator('.waiting')).toHaveCount(0);
  await counts(local, 1, 1); expect({ posts, reads }).toEqual({ posts: 1, reads: 2 });
});

for (const denial of ['message', 'admission'] as const) test(`confirmed access loss on ${denial} clears earlier history and viewer`, async ({ local, page }) => {
  await start(local, 'middle'); await page.setViewportSize({ width: 1600, height: 735 });
  await page.goto(url); await page.locator('.suggestion').first().click();
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer' });
  await expect(page.locator('.saved-answer')).toHaveCount(1); await field.fill('Deuxième ?'); await expect(send).toBeEnabled();
  await page.locator('.file-token').first().click(); await expect(page.getByRole('dialog')).toHaveClass(/margin-panel/);
  let posts = 0; page.on('request', req => { if (req.url().endsWith('/messages')) posts++; });
  // Control only the denial. A message 401 does not establish whether finalization committed.
  let release!: () => void, intercepted!: () => void;
  const hold = new Promise<void>(r => { release = r; }), ready = new Promise<void>(r => { intercepted = r; });
  await page.route(denial === 'message' ? '**/messages' : '**/api/conversations/*', async route => {
    intercepted(); await hold; await route.fulfill({ status: 401, json: { error: 'conversation_unavailable' } });
  });
  await send.click();
  try {
    await ready; await field.fill('Suite privée non envoyée'); await expect(field).toHaveValue('Suite privée non envoyée');
    await expect(page.getByRole('dialog')).toBeVisible();
    if (denial === 'message') await page.getByRole('dialog').getByRole('button', { name: 'Fermer' }).focus();
    else await expect(field).toBeFocused();
  } finally { release(); }
  await expect(status(page)).toContainText('n’est pas accessible');
  await expect(denial === 'message' ? page.getByRole('link', { name: /Retour à l’entrée/ }) : field).toBeFocused();
  if (denial === 'message') await expect(status(page)).toContainText('Résultat inconnu');
  await expect(page.locator('.answer-turn, .rejected, .pending-turn, dialog, .read-latest')).toHaveCount(0);
  await expect(field).not.toBeEditable(); await expect(field).toHaveValue(''); await expect(page.locator('#input-guidance')).toHaveCount(0);
  await expect(send).toBeDisabled(); await page.locator('form').dispatchEvent('submit');
  const messages = denial === 'message' ? 1 : 2;
  await counts(local, 1, messages); expect(posts).toBe(1);
  await page.getByRole('link', { name: /Retour à l’entrée/ }).click(); await expect(free(page)).toBeEnabled(); await counts(local, 1, messages);
  await page.unroute(denial === 'message' ? '**/messages' : '**/api/conversations/*');
  await free(page).click(); await expect(field).toBeEditable(); await expect(field).toHaveValue('');
  await expect(page.locator('.answer-turn')).toHaveCount(0); await counts(local, 2, messages); expect(posts).toBe(1);
});

for (const previous of [false, true]) test(`an unavailable request identity reports only no-send (previous turn: ${previous})`, async ({ local, page }) => {
  await start(local); await page.goto(url);
  if (previous) {
    await page.locator('.suggestion').first().click(); await expect(status(page)).toContainText('enregistré un résultat simulé');
  } else await free(page).click();
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer' });
  await field.fill('À conserver'); await expect(send).toBeEnabled(); let posts = 0;
  page.on('request', req => { if (req.url().endsWith('/messages')) posts++; });
  await page.evaluate(() => { Object.defineProperty(crypto, 'randomUUID', { value: undefined }); });
  const reader = page.locator('.saved-answer h2');
  if (previous) { await reader.focus(); await page.locator('form').dispatchEvent('submit'); }
  else { await send.focus(); await page.keyboard.press('Enter'); }
  await expect(previous ? reader : field).toBeFocused(); await expect(status(page)).toHaveText('Impossible de créer l’identifiant de la question. Aucun envoi ; le brouillon est conservé.');
  await expect(send).toBeDisabled(); await page.locator('form').dispatchEvent('submit');
  await expect(page.locator('.answer-turn')).toHaveCount(previous ? 1 : 0); await counts(local, 1, previous ? 1 : 0);
  await expect(field).toHaveValue('À conserver'); await expect(page.locator('.pending-turn')).toHaveCount(0); expect(posts).toBe(0);
});

for (const [code, httpStatus, reason, timed] of [
  ['provider_unavailable', 503, 'traitement local n’est pas disponible', true],
  ['provider_unavailable', 503, 'traitement local n’est pas disponible', false],
  ['scope_unavailable', 409, 'documents publics ne sont pas disponibles', false],
  ['conversation_busy', 409, 'autre question est en cours', false],
  ['turn_limit_reached', 429, 'limite de questions', false],
] as const) test(`direct ${code} refusal restores untouched text without another send (known time: ${timed})`, async ({ local, page: base }) => {
  await start(local);
  const page = await base.context().browser()!.newPage({ timezoneId: 'America/Los_Angeles' });
  try {
    await page.clock.install({ time: new Date('2026-11-25T13:32:00Z') });
    let calls = 0;
    page.on('request', r => { if (new URL(r.url()).pathname.startsWith('/api/')) calls++; });
    // Controlled negative POST receipt; this request never reaches D1.
    await page.route('**/messages', route => route.fulfill({ status: httpStatus, json: { requestId: route.request().postDataJSON().requestId,
      error: { code, message: 'DEMO', retryable: false, retryMode: 'none', ...(timed ? { resumeAt: '2026-11-25T13:33:00.000Z' } : {}) } } }));
    await page.goto(url); await free(page).click();
    const draft = '  Une question sur le musée fictif ?  ', field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer' });
    await field.fill(draft); await send.click(); await expect(status(page)).toContainText(reason);
    await expect(status(page)).toContainText('La question n’a pas été admise. Son texte a été restauré dans le champ.');
    await expect(page.locator('.pending-turn, .rejected')).toHaveCount(0);
    if (timed) await expect(status(page)).toContainText(/25\/11\/2026\s+13:33:00 UTC/);
    else await expect(status(page)).not.toContainText(/UTC|Reprise/);
    await expect(field).toHaveValue(draft); await expect(send).toBeDisabled(); const before = calls;
    await field.fill('Autre question'); await field.fill(draft); // Same text, later edit revision.
    await expect(status(page)).toContainText('La question n’a pas été admise.');
    await expect(status(page)).not.toContainText('restauré');
    await page.clock.runFor(65_000); await expect(send).toBeDisabled(); await page.locator('form').dispatchEvent('submit');
    await counts(local, 1, 0); expect(calls).toBe(before);
  } finally { await page.close(); }
});

test('compact composer after a saved turn: discard the rejected attempt and send exactly the replacement', async ({ local, page }) => {
  await start(local); await page.goto(url); await page.locator('.suggestion').first().click();
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer' });
  await expect(page.locator('.answer-turn')).toHaveCount(1);
  const posted: string[] = []; page.on('request', req => { if (req.url().endsWith('/messages')) posted.push(req.postDataJSON().question); });
  let received!: () => void, release!: () => void;
  const ready = new Promise<void>(r => { received = r; }), hold = new Promise<void>(r => { release = r; });
  await page.route('**/messages', async route => {
    received(); await hold; await route.fulfill({ status: 400, json: { requestId: route.request().postDataJSON().requestId,
      error: { code: 'invalid_request', message: 'Démo', retryable: false, retryMode: 'none' } } });
  }, { times: 1 });
  const original = 'Essai fictif de refus de longueur. '.repeat(3);
  await field.fill(original); await send.click();
  const replacement = '  Nouveau brouillon fictif  ';
  try { await ready; await field.fill(replacement); } finally { release(); }
  const combined = page.getByRole('button', { name: 'Écarter l’essai précédent et envoyer' });
  await expect(combined).toBeEnabled(); await page.setViewportSize({ width: 320, height: 355 });
  await expect(page.locator('.read-latest')).toHaveCount(1);
  await field.fill('Question longue\n'.repeat(100)); await expect(combined).toBeDisabled(); await composerControlsFit(page);
  await field.fill(replacement); await composerControlsFit(page); await combined.click();
  await expect(page.locator('.rejected')).toHaveCount(0); await expect(page.locator('.answer-turn')).toHaveCount(2);
  expect(await page.locator('.answer-turn .sent-question').last().textContent()).toBe(replacement);
  expect(posted).toEqual([original, replacement]); await counts(local, 1, 2);
});

for (const late of ['message', 'admission', 'admission after invalid_request']) test(`old ${late} completion after explicit fresh creation cannot change the new session`, async ({ local, page }) => {
  await start(local); await page.goto(url); await free(page).click();
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer' });
  await field.fill('Ancienne question'); await expect(send).toBeEnabled();
  // Simulate a receiver which completes despite cancellation. Keep the UI mounted across pagehide.
  await page.evaluate(() => { AbortController.prototype.abort = () => {}; });
  let received!: () => void, release!: () => void;
  const ready = new Promise<void>(r => { received = r; }), hold = new Promise<void>(r => { release = r; });
  const response = page.waitForResponse(r => late === 'message' ? r.url().endsWith('/messages') : r.status() === 401);
  if (late === 'admission after invalid_request') await page.route('**/messages', route => route.fulfill({ status: 400,
    json: { requestId: route.request().postDataJSON().requestId, error: { code: 'invalid_request', message: 'Démo', retryable: false, retryMode: 'none' } } }), { times: 1 });
  await page.route(late === 'message' ? '**/messages' : '**/api/conversations/*', async route => {
    const receipt = await route.fetch(); received(); await hold;
    await (late === 'message' ? route.fulfill({ response: receipt }) : route.fulfill({ status: 401, json: { error: 'conversation_unavailable' } }));
  }, { times: 1 });
  await send.click();
  try {
    await ready; await page.evaluate(() => (globalThis as unknown as EventTarget).dispatchEvent(new Event('pagehide')));
    await page.getByRole('button', { name: /nouvelle conversation vide/ }).click();
    await expect(field).toBeEditable(); await field.fill('Nouveau brouillon'); await expect(send).toBeEnabled();
  } finally { release(); }
  await (await response).finished();
  await expect(status(page)).toContainText('Aucune question envoyée'); await expect(page.locator('.answer-turn, .pending-turn')).toHaveCount(0);
  await expect(field).toHaveValue('Nouveau brouillon'); await expect(send).toBeEnabled(); await counts(local, 2, late === 'admission after invalid_request' ? 0 : 1);
});

for (const refusal of ['invalid_scope', 'foreign invalid_request', 'single-code-point invalid_request']) test(`${refusal} is not a receipt for this direct-global attempt`, async ({ local, page }) => {
  await start(local); await page.clock.install();
  let reads = 0, posts = 0, release!: () => void;
  page.on('request', r => { if (r.method() === 'GET' && r.url().includes('/api/conversations/')) reads++; });
  await page.route('**/messages', async route => {
    posts++; await new Promise<void>(resolve => { release = resolve; });
    const foreign = refusal.startsWith('foreign');
    await route.fulfill({ status: 400, json: { requestId: foreign ? 'other-id' : route.request().postDataJSON().requestId,
      error: { code: refusal === 'invalid_scope' ? refusal : 'invalid_request', retryMode: 'none', retryable: false, message: 'Démo' } } });
  });
  await page.goto(url); await free(page).click(); const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer' });
  const original = refusal.startsWith('single-code-point') ? '😀' : '  Essai fictif  ', draft = refusal === 'invalid_scope' ? '' : 'Autre brouillon';
  await field.fill(original); await send.click();
  try { await expect.poll(() => posts).toBe(1); if (draft) await field.fill(draft); } finally { release(); }
  await expect(status(page)).toContainText('Résultat inconnu'); await page.locator('form').dispatchEvent('submit'); await page.clock.fastForward(65_000);
  expect(await page.locator('.pending-turn .sent-question').textContent()).toBe(original); await expect(field).toHaveValue(draft);
  await expect(send).toBeDisabled(); await expect(page.locator('.rejected')).toHaveCount(0);
  if (!draft) await expect(page.locator('#input-guidance')).toHaveCount(0);
  await counts(local, 1, 0); expect({ reads, posts }).toEqual({ reads: 1, posts: 1 });
});

// Test-side oracle only. Rebuild the seed's three named inputs, and compare both
// receipts to the saved selection and to bytes at the builder's physical ranges.
function fixtureSections(result: ConversationResult, earlier: boolean) {
  const inputs = ['mission-regie-collections', 'projet-prototype-prets', 'projet-reperage-reserves'].map(name => {
    const path = `content/public/${name}.md`; return { path, bytes: readFileSync(join(root, path)) };
  });
  const bundle = assembleValidatedArtifacts(inputs, result.submittedScope.catalogRevision);
  expect(bundle.catalogHash).toBe(result.submittedScope.catalogHash);
  const search: PublicSearchArtifacts = JSON.parse(bundle.files[`search-artifacts.${bundle.searchHash}.json`]!);
  const sheet = inputs[1]!, lines = sheet.bytes.toString('utf8').match(/[^\n]*\n|[^\n]+$/g)!;
  function section(title: string) {
    const chunk = search.chunks.find(c => c.sourcePath === sheet.path && c.sectionTitle === title)!;
    const physical = [...chunk.context, chunk.passage].flatMap(({ start, end }) => lines.slice(start - 1, end)).join('');
    expect(chunk.text).toBe(physical); expect(chunk.context).toEqual([{ start: 13, end: 13 }]);
    return chunk;
  }
  const first = section('Solution et choix importants'), second = section(earlier ? 'Ma contribution et le périmètre réalisé' : 'État du projet et usages réels');
  expect(first.location).toBe('lines:29-36;context:13-13');
  expect(second.location).toBe(earlier ? 'lines:21-28;context:13-13' : 'lines:37-42;context:13-13');
  expect(second.chunkId).not.toBe(first.chunkId); expect(second.contentHash).not.toBe(first.contentHash);
  expect(result.sourceExcerpts).toHaveLength(1); expect(result.sourceExcerpts[0]).toMatchObject(copiedFields(first));
  return second;
}
function copiedFields(chunk: PublicChunk) {
  return { documentId: chunk.documentId, sourceRevision: chunk.sourceRevision, sourceChunkId: chunk.chunkId,
    contentHash: chunk.contentHash, sourceTitle: chunk.sourceTitle, sourcePath: chunk.sourcePath,
    sectionTitle: chunk.sectionTitle, location: chunk.location, excerpt: chunk.text };
}
function contradictOpening(source: SourceExcerpt) {
  expect(source.excerpt.split('\n')[0]).toContain('SYNTHÉTIQUE');
  source.excerpt = source.excerpt.replace('SYNTHÉTIQUE', 'FICTIF');
}
// Synthetic consumer compatibility, not a passage partition emitted by this builder.
function overlappingTitle(first: SourceExcerpt, second: SourceExcerpt, same: boolean) {
  const [quote, shared] = first.excerpt.split('\n');
  expect(first.location).toBe('lines:29-36;context:13-13'); expect(shared).toBe('## Solution et choix importants');
  second.location = 'lines:28-29;context:13-13'; second.excerpt = `${quote}\n\n${shared}\n`;
  second.sectionTitle = same ? first.sectionTitle : null;
}
const lineSuffixes = ['valid-lines-suffix', 'reversed-lines-suffix', 'reversed-context-suffix', 'reordered-context-suffix',
  'overlapping-context-suffix', 'touching-passage-suffix', 'later-context-suffix', 'short-excerpt-suffix'];
for (const projection of ['ready', 'turn_limit_reached', 'completed-at-cap', 'completed-no-scope', 'completed-no-processor', 'processing_unavailable', 'same-request', 'same-request-card', 'same-request-reader', 'same-request-untouched', 'same-request-cleared', 'same-request-restored', 'suffix', 'malformed-suffix', 'revision-conflict-suffix', 'active-first-suffix', ...lineSuffixes, 'shared-quote-suffix', 'changed-quote-suffix', 'earlier-section-suffix', 'earlier-quote-conflict-suffix', 'unreadable']) test(`real length refusal settles text, not capacity: ${projection}`, async ({ local, page }) => {
  const pairedSections = ['shared-quote-suffix', 'changed-quote-suffix', 'earlier-section-suffix', 'earlier-quote-conflict-suffix'].includes(projection);
  const lineSuffix = lineSuffixes.includes(projection) || pairedSections;
  await start(local, pairedSections ? 'shortMiddle' : 'short'); if (lineSuffix) await page.clock.install(); await page.goto(url); await free(page).click();
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer' }), form = page.locator('form');
  await field.fill('Premier tour'); await send.click(); await field.fill('Préparer'); await expect(send).toBeEnabled();
  let reads = 0, posts = 0, releasePost!: () => void, releaseRead!: () => void;
  const postHold = new Promise<void>(r => { releasePost = r; }), readHold = new Promise<void>(r => { releaseRead = r; });
  const a = 'Q'.repeat(20) + '😀', sameLength = 'R'.repeat(21), b = ' ' + '😀'.repeat(18) + ' ';
  const contradiction = projection.startsWith('same-request') || projection === 'suffix' || projection === 'active-first-suffix' || projection === 'valid-lines-suffix' || projection === 'shared-quote-suffix' || projection === 'earlier-section-suffix', untouched = projection === 'same-request-untouched';
  const suffix = projection.endsWith('suffix');
  let refusedId = '';
  await page.route('**/messages', async route => {
    posts++; const response = await route.fetch();
    if (posts === 1) {
      refusedId = route.request().postDataJSON().requestId; expect(response.status()).toBe(400);
      expect(await response.json()).toMatchObject({ requestId: refusedId, error: { code: 'invalid_request' } }); await postHold;
    }
    await route.fulfill({ response });
  });
  await page.route('**/api/conversations/*', async route => {
    reads++; const response = await route.fetch(); await readHold;
    // POST and ready read are real. Only these alternative read projections are injected.
    if (projection === 'unreadable') return route.fulfill({ status: 200, body: '{' });
    if (projection.startsWith('completed-')) {
      const view = await response.json() as ConversationView;
      const prior = view.transcript[0]!, saved = prior.result!;
      expect(saved.status).toBe('clarification');
      const requestId = 'other-request', messageId = 'other-message';
      const result = { ...saved, requestId, messageId, answerId: 'other-answer',
        blocks: saved.blocks.map((block, i) => ({ ...block, blockId: `other-block-${i}` })) };
      const admission = projection === 'completed-no-processor' ? { available: false, reason: 'processing_unavailable', resumeAt: '2026-11-25T13:33:00.000Z' } :
        { available: false, reason: projection === 'completed-no-scope' ? 'scope_unavailable' : 'turn_limit_reached' };
      return route.fulfill({ response, json: { ...view, admission,
        transcript: [...view.transcript, { ...prior, requestId, messageId, question: 'Autre tour fictif', result }] } });
    }
    if (pairedSections) {
      const view = await response.json() as ConversationView;
      expect(view.transcript).toHaveLength(1);
      const prior = view.transcript[0]!, saved = prior.result!;
      const section = fixtureSections(saved, projection.startsWith('earlier-'));
      const second = { sourceExcerptId: 'fiction-excerpt', responseLocalId: 'S1', ...copiedFields(section) };
      if (projection === 'changed-quote-suffix' || projection === 'earlier-quote-conflict-suffix') contradictOpening(second);
      const result = { ...saved, requestId: refusedId, messageId: 'fiction', answerId: 'fiction-answer',
        blocks: [{ ...saved.blocks[0]!, blockId: 'fiction-block', text: `Démonstration fictive : ${section.sectionTitle}.` }], sourceExcerpts: [second] };
      validateConversationResult(result);
      return route.fulfill({ response, json: { ...view, transcript: [...view.transcript, { ...prior, requestId: refusedId,
        messageId: result.messageId, question: a, result }] } });
    }
    if (lineSuffix) {
      const view = await response.json() as ConversationView;
      const { createdAt, submittedScope } = view.transcript[0]!;
      // Build the positive copy with the publisher itself. Change only the field
      // under test in the browser's read, never the post-refusal D1 transcript.
      const documentId = submittedScope.eligibleDocumentIds[0]!, sourceTitle = 'Fiction', sourcePath = 'content/public/fiction.md';
      const chunk = chunkDocument({ documentId, sourceTitle, sourcePath, sourceRevision: submittedScope.catalogRevision,
        metadata: { document_id: documentId, title: sourceTitle, visibility: 'public', reviewed_by: 'Fixture', created_at: createdAt,
          modified_at: createdAt, reviewed_at: createdAt } },
      '---\ntitle: Fiction\n---\n> Sans rapport avec BC.\n# Repère\n> Exemple inventé.\n## Passage\nDémo fictive.').at(-1)!;
      expect(chunk.location).toBe('lines:7-8;context:4-4;context:6-6');
      const locations: Record<string, string> = {
        'reversed-lines-suffix': 'lines:8-7;context:4-4;context:6-6',
        'reversed-context-suffix': 'lines:7-8;context:5-4;context:6-6',
        'reordered-context-suffix': 'lines:7-8;context:6-6;context:4-4',
        'overlapping-context-suffix': 'lines:7-8;context:4-4;context:4-4',
        'touching-passage-suffix': 'lines:7-8;context:4-4;context:7-7',
        'later-context-suffix': 'lines:7-8;context:4-4;context:9-9',
      };
      const result: ConversationResult = { requestId: refusedId, messageId: 'fiction', answerId: 'fiction-answer', submittedScope,
        status: 'answered', language: 'fr', blocks: [{ blockId: 'fiction-block', text: 'Exemple fictif.', kind: 'paragraph', sourceIds: ['S1'] }],
        sourceExcerpts: [{ sourceExcerptId: 'fiction-excerpt', responseLocalId: 'S1', sourceChunkId: chunk.chunkId, documentId,
          sourceRevision: chunk.sourceRevision, contentHash: chunk.contentHash, sourcePath, sourceTitle, sectionTitle: chunk.sectionTitle,
          excerpt: projection === 'short-excerpt-suffix' ? 'Sans rapport avec BC.' : chunk.text, location: locations[projection] ?? chunk.location }] };
      return route.fulfill({ response, json: { ...view, transcript: [...view.transcript, { requestId: refusedId, messageId: result.messageId,
        question: a, createdAt, submittedScope, status: 'completed', result }] } });
    }
    if (suffix) {
      const view = await response.json() as ConversationView;
      const { createdAt, submittedScope } = view.transcript[0]!;
      const disputed = { createdAt, submittedScope, messageId: 'fiction', requestId: refusedId, question: a, status: 'interrupted' };
      const later = { ...disputed, messageId: 'fiction-2', requestId: 'fiction-later', question: 'Suite fictive', status: 'in_progress' };
      if (projection === 'revision-conflict-suffix') later.submittedScope = { ...submittedScope, catalogRevision: 'd'.repeat(40) };
      const rows = projection === 'active-first-suffix' ? [later, disputed] : [disputed, later];
      return route.fulfill({ response, json: { ...view, transcript: [...view.transcript, ...rows],
        processing: { status: 'in_progress', requestId: later.requestId },
        admission: projection === 'malformed-suffix' ? {} : { available: false, reason: 'conversation_busy' } } });
    }
    if (contradiction) {
      const view = await response.json() as ConversationView;
      const { createdAt, submittedScope } = view.transcript[0]!;
      return route.fulfill({ response, json: { ...view, transcript: [...view.transcript, { createdAt, submittedScope, messageId: 'fiction',
        requestId: refusedId, question: a, status: 'in_progress' }], processing: { status: 'in_progress', requestId: refusedId },
        admission: { available: false, reason: 'conversation_busy' } } });
    }
    if (projection === 'ready') return route.fulfill({ response });
    return route.fulfill({ response, json: { ...await response.json(), admission: { available: false, reason: projection } } });
  });
  await field.fill(a); await send.click(); try { if (!untouched) await field.fill(b); } finally { releasePost(); }
  const combined = page.getByRole('button', { name: 'Écarter l’essai précédent et envoyer' });
  const discard = page.getByRole('button', { name: 'Écarter la question non admise' }), reader = page.locator('.saved-answer h2');
  const pane = page.locator('.reading-pane');
  try {
    await expect.poll(() => reads).toBe(1); await expect(page.locator('.pending-turn')).toHaveCount(0);
    if (untouched) {
      await expect(page.locator('.rejected')).toHaveCount(0); await expect(field).toHaveValue(a); await expect(send).toBeDisabled();
    } else {
      expect(await page.locator('.rejected p').first().textContent()).toBe(a); await expect(field).toHaveValue(b); await expect(combined).toBeDisabled();
    }
    await form.dispatchEvent('submit'); expect(posts).toBe(1);
    if (suffix || ['same-request', 'same-request-card', 'same-request-reader', 'unreadable'].includes(projection)) await field.fill(sameLength);
    if (projection === 'same-request-cleared' || projection === 'same-request-restored') await field.fill('');
    if (projection === 'same-request-restored') {
      await page.getByRole('button', { name: 'Restaurer la question' }).click(); await expect(field).toHaveValue(a);
    }
    if (projection === 'same-request-card' || projection === 'same-request-reader') {
      const owner = projection === 'same-request-card' ? discard : reader;
      await owner.focus(); await expect(owner).toBeFocused();
      await pane.evaluate(el => { (el as unknown as {scrollTop: number}).scrollTop = 20; });
      expect(await pane.evaluate(el => (el as unknown as {scrollTop: number}).scrollTop)).toBe(20);
    }
  } finally { releaseRead(); }
  if (projection === 'ready') {
    await expect(combined).toBeEnabled();
    await expect(page.getByRole('region', { name: 'Question non admise' })).toContainText('Le service a refusé cette question en raison de sa longueur (21 caractères).');
    await expect(field).toHaveValue(b); await expect(field).toHaveAttribute('aria-invalid', 'false');
    await expect(page.locator('#input-guidance')).toHaveCount(0);
    for (const edit of [sameLength, sameLength + '!']) {
      await field.fill(edit); await expect(page.locator('#input-guidance')).toHaveText('Le service a refusé une question de 21 caractères. Raccourcissez votre question.');
      await expect(page.locator('#count')).toContainText(`${edit.length} / 1000 caractères`);
      await expect(combined).toBeDisabled(); await form.dispatchEvent('submit'); await expect(field).toHaveValue(edit);
      await expect(page.locator('.pending-turn')).toHaveCount(0); expect({ posts, reads }).toEqual({ posts: 1, reads: 1 });
    }
    await field.fill(b); await expect(combined).toBeEnabled(); await combined.click(); await expect(page.locator('.answer-turn')).toHaveCount(2);
    expect(await page.locator('.answer-turn .sent-question').last().textContent()).toBe(b);
    await field.fill('Troisième'); await expect(send).toBeEnabled(); await field.fill(a); await expect(send).toBeDisabled();
    await form.dispatchEvent('submit'); await expect(field).toHaveValue(a); await expect(page.locator('.pending-turn')).toHaveCount(0);
    await counts(local, 1, 2); expect({ posts, reads }).toEqual({ posts: 2, reads: 2 });
  } else if (contradiction || projection === 'unreadable' || suffix) {
    if (contradiction) {
      await expect(status(page)).toContainText('Résultat inconnu'); await expect(status(page)).not.toContainText(/admise|restauré/);
      await expect(page.locator('.rejected, #input-guidance')).toHaveCount(0); await expect(field).toHaveAttribute('aria-invalid', 'false');
      if (projection === 'same-request-card' || projection === 'same-request-reader') {
        await expect(projection === 'same-request-card' ? field : reader).toBeFocused();
        expect(await pane.evaluate(el => (el as unknown as {scrollTop: number}).scrollTop)).toBe(20);
      }
      if (projection === 'same-request') await expect(field).toBeFocused();
      await expect(page.locator('.pending-turn .sent-question')).toHaveText(a); await expect(send).toBeDisabled();
    } else {
      await expect(status(page)).toContainText('Impossible de vérifier'); await expect(status(page)).toContainText('pas été admise');
      await expect(page.locator('#input-guidance')).toContainText('Raccourcissez'); await expect(page.locator('.rejected')).toContainText(a);
      await expect(page.getByRole('button', { name: 'Écarter la question non admise' })).toBeEnabled(); await expect(combined).toBeDisabled();
    }
    const expected = projection === 'same-request-restored' ? a : untouched || projection === 'same-request-cleared' ? '' : sameLength;
    await expect(field).toHaveValue(expected); await field.fill('Bref');
    // Even a forced submit with a valid short draft must not capture a new ID.
    const captureCount = await countCaptures(page);
    await form.dispatchEvent('submit'); expect(await captureCount.evaluate(count => count())).toBe(0);
    if (lineSuffix) await page.clock.fastForward(65_000);
    await expect(field).toHaveValue('Bref');
    await expect(page.locator('.pending-turn')).toHaveCount(contradiction ? 1 : 0);
    await expect(page.locator('.answer-turn')).toHaveCount(1); await counts(local, 1, 1); expect({ posts, reads }).toEqual({ posts: 1, reads: 1 });
    if (projection === 'same-request') {
      // The prior projected row must not be imported, but its disappearance
      // from the real transcript cannot authorize a conditional ordinary POST.
      await page.unroute('**/api/conversations/*');
      let manualReads = 0, healthReads = 0;
      await page.route('**/api/conversations/*', route => { manualReads++; return route.continue(); });
      await page.route('**/api/health', route => { healthReads++; return route.continue(); });
      const verify = page.getByRole('button', { name: 'Obtenir la réponse' }); await verify.click();
      await expect(status(page)).toContainText('Impossible de vérifier'); await expect(verify).toBeVisible();
      await expect(send).toBeDisabled(); await expect(field).toHaveValue('Bref');
      await expect(page.locator('.answer-turn')).toHaveCount(1); await expect(page.getByText('Traitement interrompu')).toHaveCount(0);
      await counts(local, 1, 1); expect({ posts, manualReads, healthReads }).toEqual({ posts: 1, manualReads: 1, healthReads: 0 });
    }
  } else {
    const processor = projection === 'processing_unavailable' || projection === 'completed-no-processor';
    await expect(page.locator('.send-hint')).toHaveText(processor ? 'Traitement indisponible' : projection === 'completed-no-scope' ? 'Documents indisponibles' : 'Limite atteinte');
    if (projection === 'completed-no-processor') await expect(status(page)).toContainText(/25\/11\/2026\s+13:33:00 UTC/);
    await expect(status(page)).toContainText('pas été admise'); await expect(page.locator('.rejected')).toContainText(a);
    await expect(combined).toBeDisabled();
    const captures = await countCaptures(page);
    await form.dispatchEvent('submit'); expect(await captures.evaluate(count => count())).toBe(0);
    await expect(field).toHaveValue(b); await expect(page.locator('.pending-turn')).toHaveCount(0);
    await expect(page.locator('.answer-turn')).toHaveCount(1);
    await counts(local, 1, 1); expect({ posts, reads }).toEqual({ posts: 1, reads: 1 });
  }
});

for (const changed of [false, true]) test(`admission compares the first GET timestamp of an older local turn (changed: ${changed})`, async ({ local, page }) => {
  await start(local); await page.goto(url); await free(page).click();
  const field = page.getByRole('textbox'), send = page.getByRole('button', { name: 'Envoyer' });
  await expect(field).toBeEditable();
  const dates = ['2026-11-25T13:30:00.000Z', '2026-11-25T13:33:00.000Z'] as const;
  let reads = 0, posts = 0;
  page.on('request', r => { if (r.url().endsWith('/messages')) posts++; });
  await page.route('**/api/conversations/*', async route => {
    const response = await route.fetch(), view = await response.json() as ConversationView;
    expect(view.transcript).toHaveLength(++reads); expect(view.admission).toEqual({ available: true });
    view.transcript[0]!.createdAt = changed && reads === 2 ? dates[1] : dates[0];
    // The new row has no timestamp from its POST; its first GET value may differ from row 1.
    if (reads === 2) view.transcript[1]!.createdAt = '2026-11-25T13:35:00.000Z';
    await route.fulfill({ response, json: view });
  });
  await field.fill('Première question'); await send.click(); await field.fill('Deuxième question');
  await expect(send).toBeEnabled(); await send.click(); await field.fill('Brouillon suivant');
  await expect(page.locator('.answer-turn .sent-question')).toHaveText(['Première question', 'Deuxième question']);
  if (changed) {
    await expect(status(page)).toContainText('Impossible de vérifier'); await expect(send).toBeDisabled();
    const captures = await countCaptures(page);
    await page.locator('form').dispatchEvent('submit'); expect(await captures.evaluate(count => count())).toBe(0);
  } else await expect(send).toBeEnabled();
  await expect(field).toHaveValue('Brouillon suivant'); await expect(page.locator('.pending-turn')).toHaveCount(0);
  await counts(local, 1, 2); expect({ posts, reads }).toEqual({ posts: 2, reads: 2 });
});

for (const receipt of ['stale-conflict', 'stale-compatible', 'excerpt-conflict', 'duplicate-chunk', 'same-revision-chunk', 'same-revision-file', 'excerpt-reuse', 'twin-reuse', 'twin-hash-conflict', 'split-reuse', 'split-hash-conflict', 'split-section-conflict', 'split-excerpt-conflict', 'split-context', 'split-context-section-conflict', 'split-moved-section', 'split-moved-quote-conflict', 'split-earlier-section', 'split-earlier-quote-conflict', 'split-overlap-title', 'split-overlap-null'] as const) test(`second POST against a confirmed turn${/^(split-(?!moved|earlier)|twin-)/.test(receipt) ? ' (synthetic compatibility)' : ''}: ${receipt}`, async ({ local, page }) => {
  await start(local, 'middle'); await page.clock.install();
  const firstReceipt = page.waitForResponse(r => r.url().endsWith('/messages')).then(r => r.json() as Promise<ConversationResult>);
  await page.goto(url); const suggestion = page.locator('.suggestion').first(), firstQuestion = await suggestion.innerText(); await suggestion.click();
  const first = await firstReceipt, field = page.getByRole('textbox'), send = page.locator('.composer button').last();
  const movedSection = receipt.startsWith('split-moved-') || receipt.startsWith('split-earlier-') || receipt.startsWith('split-overlap-');
  const question = receipt.startsWith('split-earlier-') ? '  Un passage antérieur ?  ' : movedSection ? '  Un deuxième passage ?  ' : '  Reprendre ce passage ?  ', draft = 'Autre brouillon fictif';
  await field.fill(question); await expect(send).toBeEnabled();
  // Start counting after the first result and its normal authority read.
  const traffic: string[] = [];
  page.on('request', r => { if (r.url().includes('/api/')) traffic.push(r.method()); });
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const stale = receipt.startsWith('stale');
  if (receipt.startsWith('split-')) await page.setViewportSize({ width: 1600, height: 735 });
  await page.route('**/messages', async route => {
    await hold;
    if (stale) {
      const { catalogHash, catalogRevision } = first.submittedScope;
      const change = (s: string) => (s[0] === '0' ? '1' : '0') + s.slice(1);
      await route.fulfill({ status: 409, json: { requestId: route.request().postDataJSON().requestId,
        catalogHash: receipt === 'stale-compatible' ? change(catalogHash) : catalogHash,
        catalogRevision: receipt === 'stale-conflict' ? change(catalogRevision) : catalogRevision,
        error: { code: 'catalog_stale', message: 'Catalogue fictif', retryable: false, retryMode: 'none' } } });
    } else {
      const response = await route.fetch(), result = await response.json() as ConversationResult;
      const source = result.sourceExcerpts[0]!;
      expect(source.sourceExcerptId).not.toBe(first.sourceExcerpts[0]!.sourceExcerptId);
      if (movedSection) {
        expect(first.sourceExcerpts).toHaveLength(1); expect(result.sourceExcerpts).toHaveLength(1);
        expect(source.sectionTitle).not.toBe(first.sourceExcerpts[0]!.sectionTitle);
        expect(source).toMatchObject(copiedFields(fixtureSections(first, receipt.startsWith('split-earlier-'))));
        validateConversationResult(result);
        if (receipt === 'split-moved-section' || receipt === 'split-earlier-section') return route.fulfill({ response });
        if (receipt === 'split-moved-quote-conflict' || receipt === 'split-earlier-quote-conflict') contradictOpening(source);
        if (receipt.startsWith('split-overlap-')) overlappingTitle(first.sourceExcerpts[0]!, source, receipt === 'split-overlap-title');
        validateConversationResult(result);
        return route.fulfill({ response, json: result });
      }
      expect({ ...source, sourceExcerptId: first.sourceExcerpts[0]!.sourceExcerptId }).toEqual(first.sourceExcerpts[0]);
      if (receipt.startsWith('split-')) {
        // One excerpt per receipt: only the earlier turn can establish a contradiction.
        expect(first.sourceExcerpts).toHaveLength(1); expect(result.sourceExcerpts).toHaveLength(1);
        source.sourceChunkId += '-other';
        if (receipt !== 'split-reuse') source.contentHash = (source.contentHash[0] === '0' ? '1' : '0') + source.contentHash.slice(1);
        if (receipt === 'split-excerpt-conflict') source.excerpt = source.excerpt.replace('SYNTHÉTIQUE', 'FICTIF');
        if (receipt === 'split-context' || receipt === 'split-context-section-conflict') {
          expect(source.location).toBe('lines:29-36;context:13-13');
          source.location = 'lines:29-36;context:13-14';
          source.excerpt = source.excerpt.replace('\n', '\n> Contexte fictif supplémentaire.\n');
        }
        if (receipt === 'split-section-conflict' || receipt === 'split-context-section-conflict') source.sectionTitle = 'Autre section fictive';
        validateConversationResult(first); validateConversationResult(result);
      }
      if (receipt === 'duplicate-chunk') {
        const extra = { ...source, responseLocalId: 'S2', sourceExcerptId: 'other-excerpt',
          contentHash: 'f'.repeat(64), excerpt: 'Autre passage fictif, sans rapport avec BC.' };
        result.sourceExcerpts.push(extra); result.blocks[0]!.sourceIds.push(extra.responseLocalId);
      }
      if (receipt === 'twin-reuse' || receipt === 'twin-hash-conflict') {
        const twin = { ...source, responseLocalId: 'S2', sourceExcerptId: 'other-excerpt', sourceChunkId: 'other-chunk' };
        if (receipt === 'twin-hash-conflict') twin.contentHash = (source.contentHash[0] === '0' ? '1' : '0') + source.contentHash.slice(1);
        result.sourceExcerpts.push(twin); result.blocks[0]!.sourceIds.push(twin.responseLocalId);
      }
      if (receipt === 'same-revision-chunk') { source.contentHash = 'e'.repeat(64); source.excerpt = source.excerpt.replace('SYNTHÉTIQUE', 'FICTIF'); }
      if (receipt === 'same-revision-file') { source.sourceChunkId += '-other'; source.contentHash = 'e'.repeat(64); source.sourceTitle += ' modifié'; }
      if (receipt === 'excerpt-conflict') source.excerpt = source.excerpt.replace('SYNTHÉTIQUE', 'FICTIF');
      await route.fulfill({ response, json: result });
    }
  });
  await send.click();
  try { await expect(page.locator('.pending-turn .sent-question')).toHaveText(question.trim());
    expect(await page.locator('.pending-turn .sent-question').textContent()).toBe(question); await field.fill(draft); } finally { release(); }
  const changedButCoherent = receipt === 'twin-reuse' || receipt === 'split-reuse' || receipt === 'split-context' || receipt === 'split-overlap-title';
  const saved = receipt === 'excerpt-reuse' || receipt === 'split-moved-section' || receipt === 'split-earlier-section' || changedButCoherent, rejected = receipt === 'stale-compatible';
  await expect(status(page)).toContainText(changedButCoherent ? 'Impossible de vérifier' : saved ? 'limite de questions' : rejected ? 'catalogue a changé' : 'Résultat inconnu');
  await expect(send).toBeDisabled(); const captures = await countCaptures(page);
  await page.locator('form').dispatchEvent('submit'); await page.clock.fastForward(65_000);
  expect(await captures.evaluate(count => count())).toBe(0); await expect(field).toHaveValue(draft);
  if (saved) expect(await page.locator('.answer-turn .sent-question').last().textContent()).toBe(question);
  await expect(page.locator('.answer-turn')).toHaveCount(saved ? 2 : 1);
  expect(await page.locator('.answer-turn .sent-question').first().textContent()).toBe(firstQuestion);
  await expect(page.locator('.answer-passage > p').first()).toHaveText(first.blocks[0]!.text);
  await expect(page.locator('.rejected')).toHaveCount(rejected ? 1 : 0);
  if (!rejected) await expect(status(page)).not.toContainText(/admise|restauré/);
  if (saved || rejected) await expect(page.locator('.pending-turn')).toHaveCount(0);
  else expect(await page.locator('.pending-turn .sent-question').textContent()).toBe(question);
  await counts(local, 1, stale ? 1 : 2);
  if (receipt.startsWith('split-')) {
    await page.locator('.answer-turn .file-token').first().click();
    const viewer = page.getByRole('dialog'), original = first.sourceExcerpts[0]!;
    await expect(viewer.locator('h4')).toHaveText(original.sectionTitle!);
    expect(await viewer.locator('blockquote').textContent()).toBe(original.excerpt);
    await expect(viewer.locator('.meta')).toContainText(original.location);
  }
  expect(traffic).toEqual(saved ? ['POST', 'GET'] : ['POST']);
});
