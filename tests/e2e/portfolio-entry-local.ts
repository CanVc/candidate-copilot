import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import type { Page } from '@playwright/test';
import { expect, type LocalFixture } from './local-fixture';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const url = 'http://127.0.0.1:5173/';
export const fixtureDb = (local: LocalFixture, action: string) => local.completed(local.startCommand(process.execPath, ['tests/e2e/portfolio-entry-db.mjs', action]));
export async function start(local: LocalFixture, simulated: boolean | 'middle' | 'failed' | 'short' | 'shortMiddle' | 'interrupted' | 'slow' | 'retry' = true, published: boolean | 'projects' = true) {
  for (const file of ['tests/e2e/portfolio-entry-db.mjs', 'tests/e2e/portfolio-entry-worker.ts', 'tests/fixtures/project-descriptors',
    ...['build.ts', 'chunk.ts', 'markdown-blocks.ts', 'policy.json', 'publish.ts', 'validate.ts'].map(name => `tools/public-content/${name}`),
    ...['mission-regie-collections.md', 'projet-prototype-prets.md', 'projet-reperage-reserves.md'].map(name => `content/public/${name}`)]) {
    cpSync(join(root, file), join(local.project, file), { recursive: true });
  }
  if (simulated) {
    const entry = 'tests/e2e/portfolio-entry-runtime.ts';
    writeFileSync(join(local.project, entry), `export { ${simulated === true ? 'default' : `${simulated} as default`} } from './portfolio-entry-worker.ts';`);
    const config = join(local.project, 'wrangler.jsonc');
    writeFileSync(config, readFileSync(config, 'utf8').replace('src/worker/index.ts', entry));
  }
  await local.completed(local.startCommand(process.execPath, ['scripts/local-d1.mjs', 'init']));
  if (published) await fixtureDb(local, published === 'projects' ? 'seed-projects' : 'seed');
  await local.ready(local.start('dev:worker'), `${url.replace('5173', '8787')}api/health`);
  await local.ready(local.start('dev:frontend'), url);
}
export async function counts(local: LocalFixture, conversations: number, messages: number) {
  const output = await fixtureDb(local, 'counts');
  expect(JSON.parse(output.trim().split('\n').at(-1)!)).toEqual({ conversations, creations: conversations, messages, answers: messages });
}
export const free = (page: Page) => page.getByRole('button', { name: /^Entrée libre/ });
export const status = (page: Page) => page.getByRole('status');
