import type { Page } from '@playwright/test';
import { expect, test } from './local-fixture';
import { fixtureDb, free, start, status, url } from './portfolio-entry-local';

// Measures what is actually rendered: colours, sizes, names and overflow. It is
// evidence for the owner's review, not an accessibility certification.
const field = (page: Page) => page.getByRole('textbox'), send = (page: Page) => page.getByRole('button', { name: /^(Envoyer|Écarter l’essai précédent et envoyer)$/ });
async function measure(page: Page) {
  // The page's own types are only available inside the browser.
  const problems = await page.evaluate(`(() => {
    const found = [], parse = value => (value.match(/[\\d.]+/g) ?? []).map(Number);
    const channel = c => { c /= 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; };
    const luminance = ([r, g, b]) => .2126 * channel(r) + .7152 * channel(g) + .0722 * channel(b);
    const ratio = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
    const background = node => { for (let n = node; n; n = n.parentElement) { const [r, g, b, a = 1] = parse(getComputedStyle(n).backgroundColor); if (a === 1) return [r, g, b]; if (a > 0) throw new Error('translucent background'); } return [255, 255, 255]; };
    const visible = n => n.getClientRects().length > 0 && getComputedStyle(n).visibility === 'visible' && !n.closest('.visually-hidden');
    const label = n => n.tagName.toLowerCase() + '.' + n.className + ' « ' + n.textContent.trim().slice(0, 40) + ' »';
    const modal = document.querySelector('dialog:modal'), all = Array.from((modal ?? document.body).querySelectorAll('*'));
    for (const n of all.filter(visible)) {
      const own = Array.from(n.childNodes).some(c => c.nodeType === 3 && c.textContent.trim()) || (n.tagName === 'TEXTAREA' && n.value);
      if (own) {
        const style = getComputedStyle(n), size = parseFloat(style.fontSize), large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
        const value = ratio(parse(style.color), background(n));
        if (value < (large ? 3 : 4.5)) found.push('contrast ' + value.toFixed(2) + ' ' + label(n));
        if (size < 12) found.push('text ' + size + 'px ' + label(n));
      }
      if (n.matches('button, a[href], summary, textarea')) {
        const box = n.getBoundingClientRect();
        if (box.width < 24 || box.height < 24) found.push('target ' + box.width.toFixed(1) + '×' + box.height.toFixed(1) + ' ' + label(n));
      }
    }
    for (const n of [document.documentElement, ...document.querySelectorAll('.reading-pane, .composer, dialog[open], .viewer-files')]) if (n.scrollWidth > n.clientWidth + 1) found.push('horizontal overflow ' + n.className + ' ' + n.scrollWidth + '>' + n.clientWidth);
    const ids = Array.from(document.querySelectorAll('[id]'), n => n.id); if (new Set(ids).size !== ids.length) found.push('duplicate id');
    for (const n of document.querySelectorAll('[aria-describedby], [aria-labelledby], [aria-controls]')) for (const name of ['aria-describedby', 'aria-labelledby', 'aria-controls'])
      for (const id of (n.getAttribute(name) ?? '').split(' ').filter(Boolean)) if (!document.getElementById(id)) found.push(name + ' without target ' + label(n));
    let level = 0; for (const n of Array.from(document.querySelectorAll('h1,h2,h3,h4')).filter(visible)) { const next = Number(n.tagName[1]); if (next > level + 1) found.push('heading skips to ' + label(n)); level = next; }
    if (document.querySelectorAll('h1').length !== 1) found.push('not exactly one h1');
    if (document.getAnimations().length) found.push('running animation');
    return found;
  })()`) as string[];
  const session = await page.context().newCDPSession(page);
  const { nodes } = await session.send('Accessibility.getFullAXTree'); await session.detach();
  for (const node of nodes) if (!node.ignored && ['button', 'link', 'textbox', 'dialog', 'region', 'article', 'DisclosureTriangle'].includes(String(node.role?.value)) && !String(node.name?.value ?? '').trim()) problems.push(`no accessible name: ${String(node.role?.value)}`);
  return problems;
}
const audit = async (page: Page, state: string) => expect.soft(await measure(page), state).toEqual([]);
const sizes = [{ name: 'desktop 1280', width: 1280, height: 800, text: 100 }, { name: 'wide 1600 (side panel)', width: 1600, height: 800, text: 100 },
  { name: 'narrow 320', width: 320, height: 640, text: 100 }, { name: '1280×800 at 400 % zoom (320×200)', width: 320, height: 200, text: 100 }, { name: 'text 200 %', width: 1280, height: 800, text: 200 }];
for (const { name, width, height, text } of sizes) {
  const size = async (page: Page) => {
    await page.emulateMedia({ reducedMotion: 'reduce' }); await page.setViewportSize({ width, height });
    if (text !== 100) await page.addInitScript(value => { (globalThis as unknown as EventTarget).addEventListener('DOMContentLoaded', () => { (globalThis as unknown as { document: { documentElement: { style: { fontSize: string } } } }).document.documentElement.style.fontSize = `${value}%`; }); }, text);
  };
  test(`${name}: entry, answers, sources and a refused question are readable, named, reachable and never overflow`, async ({ local, page }) => {
    await start(local, 'middle'); await size(page); await page.goto(url); await expect(free(page)).toBeVisible();
    expect(await page.evaluate('getComputedStyle(document.documentElement).fontSize')).toBe(`${16 * text / 100}px`); await audit(page, 'entry');
    await free(page).click(); await expect(status(page)).toContainText('Aucune question envoyée'); await audit(page, 'empty conversation');
    await expect(page.locator('.conversation-id')).toHaveText(/^[0-9a-f-]{36}$/);
    await field(page).fill('motsanscoupure'.repeat(80)); await audit(page, 'too long draft');
    await field(page).fill('Un passage ?'); await send(page).click(); await expect(page.locator('.answer-turn')).toHaveCount(1); await audit(page, 'answer');
    await page.locator('.citations button:visible').first().click(); await expect(page.getByRole('dialog')).toBeVisible(); await audit(page, 'sources');
    await expect(page.locator('dialog:modal')).toHaveCount(width === 1600 ? 0 : 1);
    await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toHaveCount(0);
    let release!: () => void; const hold = new Promise<void>(r => { release = r; });
    await page.route('**/messages', async route => { await hold; await route.fulfill({ status: 409, json: { requestId: route.request().postDataJSON().requestId, error: { code: 'conversation_busy', message: 'Démo', retryable: false, retryMode: 'none' } } }); });
    await field(page).fill('Question en attente'); await send(page).click(); await expect(page.locator('.waiting')).toBeVisible(); await audit(page, 'waiting');
    await field(page).fill('Brouillon'); release(); await expect(page.locator('.rejected')).toBeVisible(); await audit(page, 'refused question');
  });
  test(`${name}: projects and their tokens are readable, named, reachable and never overflow`, async ({ local, page }) => {
    await start(local, true, 'projects'); await size(page); await page.goto(url); await free(page).click(); await expect(status(page)).toContainText('Aucune question envoyée');
    await page.getByRole('button', { name: '+ Ressources' }).click(); const library = page.getByRole('dialog', { name: 'Ressources' });
    await expect(library.getByRole('button', { name: /^Choisir/ })).toHaveCount(3); await audit(page, 'projects');
    for (const choice of await library.getByRole('button', { name: /^Choisir/ }).all()) await choice.click(); await audit(page, 'all projects chosen');
    await page.keyboard.press('Escape'); await field(page).fill('Une question ?'); await expect(page.locator('.token-row li')).toHaveCount(3); await audit(page, 'tokens');
    await send(page).click(); await expect(page.locator('.saved-answer .question-projects li')).toHaveCount(3); await audit(page, 'projects of a sent question');
    await fixtureDb(local, 'replace-fewer-projects'); await page.reload(); await expect(page.locator('.token-row [data-unavailable]')).toHaveCount(1); await audit(page, 'unavailable project');
  });
  test(`${name}: failure, retry, unknown result, limit and lost access are readable, named, reachable and never overflow`, async ({ local, page }) => {
    await start(local, 'retry'); await size(page); await page.goto(url); await free(page).click();
    await field(page).fill('Un exemple ?'); await expect(send(page)).toBeEnabled(); await send(page).click(); await expect(page.locator('.turn-retry button')).toBeVisible(); await audit(page, 'recorded failure');
    await page.route('**/messages', route => route.abort());
    await field(page).fill('Question perdue ?'); await expect(send(page)).toBeEnabled(); await send(page).click(); await expect(page.getByRole('button', { name: 'Obtenir la réponse' })).toBeVisible(); await audit(page, 'unknown result');
    await page.unroute('**/messages'); await page.getByRole('button', { name: 'Obtenir la réponse' }).click(); await expect(page.locator('.answer-turn')).toHaveCount(2);
    await page.route('**/api/conversations/*', async route => { const response = await route.fetch(); await route.fulfill({ response, json: { ...await response.json(), admission: { available: false, reason: 'turn_limit_reached' } } }); });
    await page.reload(); await expect(status(page)).toContainText('limite de questions'); await audit(page, 'question limit');
    await page.unroute('**/api/conversations/*'); await page.route('**/api/conversations/*', route => route.abort());
    await page.reload(); await expect(page.getByRole('button', { name: 'Vérifier à nouveau' })).toBeVisible(); await audit(page, 'unreadable after reload');
    await page.unroute('**/api/conversations/*'); await page.route('**/api/conversations/*', route => route.fulfill({ status: 401, json: { error: 'conversation_unavailable' } }));
    await page.reload(); await expect(status(page)).toContainText('n’est plus accessible'); await expect(page.locator('.conversation-id')).toHaveCount(0); await audit(page, 'lost access');
    await page.getByRole('link', { name: /Retour à l’entrée/ }).click();
    await page.route('**/api/conversations', route => route.fulfill({ status: 429, json: { error: 'rate_limited' }, headers: { 'Retry-After': 'Sun, 03 Jan 2027 00:00:00 GMT' } }));
    await free(page).click(); await expect(page.locator('time')).toBeVisible(); await audit(page, 'creation limit');
  });
}

test('the whole path works with the keyboard alone, in reading order, with a visible focus', async ({ local, page }) => {
  await start(local, 'middle'); await page.setViewportSize({ width: 1600, height: 800 }); await page.goto(url); await expect(free(page)).toBeVisible();
  const active = () => page.evaluate(`(() => { const n = document.activeElement, s = getComputedStyle(n); return { tag: n.tagName, name: (n.getAttribute('aria-label') ?? n.textContent).trim().slice(0, 30), ring: s.outlineStyle === 'solid' && parseFloat(s.outlineWidth) >= 3 }; })()`) as Promise<{ tag: string; name: string; ring: boolean }>;
  const tab = async (times = 1) => { const seen = []; for (let i = 0; i < times; i++) { await page.keyboard.press('Tab'); const now = await active(); expect(now.ring, now.name).toBe(true); seen.push(now.name); } return seen; };
  await tab(3); await expect(free(page)).toBeFocused(); await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused(); await expect(field(page)).toBeEditable();
  expect((await tab(3)).map(name => name.slice(0, 16))).toEqual(['Quelques repères', 'Diagnostic techn', '']);
  await page.keyboard.type('Un passage ?'); await expect(send(page)).toBeEnabled(); expect(await tab(2)).toEqual(['+ Ressources', 'Envoyer']); await page.keyboard.press('Enter');
  await expect(page.locator('.answer-turn')).toHaveCount(1); await expect(field(page)).toBeFocused(); await expect(status(page)).toContainText('enregistré un résultat');
  await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Enter'); await expect(page.locator('.saved-answer h2')).toBeFocused();
  await tab(); await expect(page.locator('.file-token')).toBeFocused(); await page.keyboard.press('Enter');
  const viewer = page.getByRole('dialog', { name: 'Sources du passage' }); await expect(viewer.getByRole('button', { name: 'Fermer' })).toBeFocused();
  await page.keyboard.press('Escape'); await expect(page.locator('.file-token')).toBeFocused();
  // Escape while writing closes the side panel and leaves the visitor in the draft.
  await page.keyboard.press('Enter'); await expect(viewer).toBeVisible(); await field(page).focus(); await page.keyboard.type('Suite'); await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0); await expect(field(page)).toBeFocused(); await page.keyboard.type(' !'); await expect(field(page)).toHaveValue('Suite !');
});

test('waiting, result, failure and unknown outcomes are announced by one stable live region', async ({ local, page }) => {
  await start(local, 'retry'); await page.goto(url); await free(page).click(); await expect(status(page)).toContainText('Aucune question envoyée');
  await page.evaluate(`(() => { const live = document.querySelector('[role=status]'); globalThis.heard = []; new MutationObserver(() => globalThis.heard.push(live.textContent)).observe(live, { childList: true, characterData: true, subtree: true }); })()`);
  await field(page).fill('Une question ?'); await send(page).click(); await expect(page.locator('.answer-turn')).toHaveCount(1); await expect(status(page)).toContainText('enregistré un résultat');
  await field(page).fill('Un exemple ?'); await expect(send(page)).toBeEnabled(); await send(page).click(); await expect(page.locator('.answer-turn')).toHaveCount(2); await expect(status(page)).toContainText('échec de traitement');
  await page.route('**/messages', route => route.abort()); await field(page).fill('Perdue ?'); await expect(send(page)).toBeEnabled(); await send(page).click(); await expect(status(page)).toContainText('Résultat inconnu');
  const heard = (await page.evaluate('globalThis.heard') as string[]).join('\n');
  for (const text of ['En attente de confirmation', 'enregistré un résultat', 'échec de traitement', 'Résultat inconnu']) expect(heard).toContain(text);
});

test('the audit itself detects each kind of fault it looks for', async ({ local, page }) => {
  await start(local); await page.goto(url); await expect(free(page)).toBeVisible(); expect(await measure(page)).toEqual([]);
  await page.evaluate(`document.querySelector('main').insertAdjacentHTML('beforeend', '<p style="color:var(--muted)">Pâle sur papier</p><button style="width:10px;height:10px;padding:0"></button><div style="width:200vw">Large</div><p id="root" style="font-size:10px" aria-describedby="absent">Petit</p><h1>Second</h1><h4>Saut</h4>'); document.querySelector('h1').animate([{ opacity: 1 }, { opacity: .9 }], 60000)`);
  const found = (await measure(page)).join('\n');
  for (const text of ['contrast 4.4', 'target 10.0×10.0', 'no accessible name: button', 'horizontal overflow', 'text 10px', 'duplicate id', 'aria-describedby without target', 'heading skips', 'not exactly one h1', 'running animation']) expect(found).toContain(text);
});
