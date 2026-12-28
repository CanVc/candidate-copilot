import { cpSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test, type LocalFixture } from './local-fixture';
import { free, root, url } from './portfolio-entry-local';

async function open(local: LocalFixture, page: Page) {
  for (const file of ['scripts/demo.mjs', 'tools/demo', 'tools/public-content', 'tests/fixtures/project-descriptors',
    ...['mission-regie-collections.md', 'projet-prototype-prets.md', 'projet-reperage-reserves.md'].map(name => `content/public/${name}`)]) cpSync(join(root, file), join(local.project, file), { recursive: true });
  const demo = local.startCommand('npm', ['run', 'demo']);
  await local.ready(demo, 'http://127.0.0.1:8787/api/health'); await local.ready(demo, url);
  await page.goto(url); await free(page).click();
  const turns = page.locator('.answer-turn'), send = page.getByRole('button', { name: 'Envoyer' });
  return { turns, send, ask: async (question: string) => { await page.getByRole('textbox').fill(question); await send.click(); } };
}
const change = (local: LocalFixture, action: string) => local.completed(local.startCommand('npm', ['run', 'demo', '--', action]));

test('the demo command: cited simulated answers within the chosen projects, a retry, a withdrawn project', async ({ local, page }) => {
  const { turns, send, ask } = await open(local, page);
  await page.getByRole('button', { name: '+ Ressources' }).click(); await page.getByRole('button', { name: 'Choisir Fiction — Repérage en réserve' }).click(); await page.keyboard.press('Escape');
  await ask('Quels objets dans les réserves ?'); await expect(turns).toHaveCount(1);
  await expect(turns.first()).toContainText('Réponse simulée, sans modèle'); await expect(turns.first()).toContainText('Repérage'); await expect(turns.first()).not.toContainText('Prototype');
  await ask('Une panne ?'); await expect(turns).toHaveCount(2); await expect(turns.nth(1)).toContainText('indisponible');
  await page.getByRole('button', { name: /Réessayer/ }).click(); await expect(turns).toHaveCount(3); await expect(turns.nth(2)).toContainText('Réponse simulée');
  await change(local, 'retirer');
  await ask('Et maintenant ?'); await page.getByRole('button', { name: 'Vérifier à nouveau' }).click(); await expect(page.getByText('Indisponible :')).toBeVisible(); await expect(send).toBeDisabled();
  // A second demo refuses to start beside the first, and leaves it alone.
  const second = local.startCommand('npm', ['run', 'demo']); await expect(async () => { expect(second.exited).toBe(true); }).toPass(); expect(second.code).not.toBe(0); expect(second.output).toContain('déjà utilisé');
  await expect((await page.request.get('http://127.0.0.1:8787/api/health')).ok()).toBe(true);
});

test('the conversation continues across every simulated republication, citing the same passages', async ({ local, page }) => {
  const { turns, ask } = await open(local, page), question = 'Quels objets dans les réserves ?';
  await ask(question); await expect(turns).toHaveCount(1);
  let count = 1;
  for (const action of ['renommer', 'initial', 'retirer']) {
    await change(local, action); await ask(question); await page.getByRole('button', { name: 'Vérifier à nouveau' }).click();
    await ask(question); await expect(turns).toHaveCount(++count); await expect(turns.last()).toContainText('Réponse simulée, sans modèle');
  }
  await page.reload(); await expect(turns).toHaveCount(4);
});
