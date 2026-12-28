import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertLocalD1Target } from './local-d1-target.mjs';
import { assembleValidatedArtifacts } from '../tools/public-content/build.ts';

// Local demo: fictional projects, simulated answers, its own database. Never
// touches .wrangler/state and never calls a provider.
const root = fileURLToPath(new URL('../', import.meta.url)), state = join(root, '.wrangler/demo');
const bin = name => join(root, 'node_modules/.bin', name);
const [action = 'start', ...extra] = process.argv.slice(2);
const inUse = port => new Promise(resolve => {
  const socket = connect(port, '127.0.0.1');
  socket.once('connect', () => { socket.destroy(); resolve(true); }).once('error', () => resolve(false));
});

async function publish(change) {
  const read = path => readFileSync(join(root, path), 'utf8');
  const documents = ['mission-regie-collections.md', 'projet-prototype-prets.md', 'projet-reperage-reserves.md']
    .map(name => ({ path: `content/public/${name}`, bytes: Buffer.from(read(`content/public/${name}`)) }));
  const projects = ['regie-collections.md', 'suivi-prets.md', 'reperage-reserves.md'].filter(name => change !== 'retirer' || name !== 'reperage-reserves.md')
    // The drafts are marked reviewed for this throwaway database only.
    .map(name => ({ path: `content/public/resources/${name}`, bytes: Buffer.from(read(`tests/fixtures/project-descriptors/${name}`)
      .replace('resource_name: "Fiction', change === 'renommer' ? 'resource_name: "Renommé' : '$&')
      .replace('reviewed_by: ""', 'reviewed_by: "DEMO"').replace('reviewed_at: ""', 'reviewed_at: "2026-12-28T12:00:00Z"')) }));
  // As in a real publication, changed content has another revision: the page rejects two versions of a passage under one.
  const revision = createHash('sha1').update(JSON.stringify([...documents, ...projects].map(({ path, bytes }) => [path, bytes.toString('utf8')]))).digest('hex');
  const bundle = assembleValidatedArtifacts([...documents, ...projects], revision), name = `assets/resources-catalog.${bundle.catalogHash}.json`;
  const { resources } = JSON.parse(bundle.files[name]).payload, search = JSON.parse(bundle.files[`search-artifacts.${bundle.searchHash}.json`]);
  const asset = join(root, 'dist/public-content', bundle.catalogHash, name);
  if (!existsSync(asset)) { mkdirSync(dirname(asset), { recursive: true }); writeFileSync(asset, bundle.files[name]); }
  const { getPlatformProxy } = await import('wrangler');
  const proxy = await getPlatformProxy({ configPath: join(root, 'wrangler.jsonc'), remoteBindings: false, envFiles: ['/dev/null'], persist: { path: join(state, 'v3') } });
  try {
    const db = proxy.env.DB, row = (table, ...values) => db.prepare(`INSERT INTO ${table} VALUES (${values.map(() => '?').join()})`).bind(...values);
    await db.batch([
      ...['active_publication', 'public_chunks_fts', 'public_chunks', 'public_resource_documents', 'public_resources', 'public_documents'].map(table => db.prepare(`DELETE FROM ${table}`)),
      ...search.documents.map(d => row('public_documents', d.documentId, d.sourcePath, JSON.stringify(d), search.chunks.filter(c => c.documentId === d.documentId).length)),
      ...search.chunks.flatMap(c => [row('public_chunks', c.chunkId, c.documentId, c.ordinal, JSON.stringify(c)), row('public_chunks_fts (chunk_id,text)', c.chunkId, c.text)]),
      ...resources.flatMap(r => [row('public_resources', r.resourceId, r.name, r.description), ...r.documentIds.map(id => row('public_resource_documents', r.resourceId, id))]),
      row('active_publication', 1, revision, bundle.catalogHash, new Date().toISOString()),
    ]);
  } finally { await proxy.dispose(); }
}

try {
  if (!['start', 'retirer', 'renommer', 'initial'].includes(action) || extra.length) throw new Error('Utilisation : npm run demo, puis dans un autre terminal npm run demo -- retirer | renommer | initial');
  await assertLocalD1Target(root);
  if (action !== 'start') {
    if (!existsSync(state) || !await inUse(8787)) throw new Error('Lancez d’abord la démo avec : npm run demo');
    await publish(action);
    console.log({ retirer: 'Le projet « Repérage en réserve » n’est plus proposé.', renommer: 'Les projets commencent maintenant par « Renommé ».', initial: 'Les trois projets d’origine sont rétablis.' }[action]);
  } else {
    for (const port of [8787, 5173]) if (await inUse(port)) throw new Error(`Le port ${port} est déjà utilisé. Arrêtez l’application déjà lancée (Ctrl+C dans son terminal), puis recommencez.`);
    rmSync(state, { recursive: true, force: true }); // Only this script writes there; every demo starts clean.
    const local = ['--config', 'wrangler.jsonc', '--env-file', '/dev/null', '--persist-to', '.wrangler/demo'];
    const migrated = spawnSync(bin('wrangler'), ['d1', 'migrations', 'apply', 'candidate-copilot-local', '--local', ...local], { cwd: root, encoding: 'utf8' });
    if (migrated.status !== 0) throw new Error(`La base de démo n’a pas pu être créée.\n${migrated.stdout}${migrated.stderr}`);
    await publish('initial');
    const children = [
      spawn(bin('wrangler'), ['dev', 'tools/demo/worker.ts', '--local', ...local, '--ip', '127.0.0.1', '--port', '8787', '--inspector-ip', '127.0.0.1', '--var', 'CONVERSATION_CREATION_LIMIT:1000'], { cwd: root, detached: true, stdio: ['ignore', 'inherit', 'inherit'] }),
      spawn(bin('vite'), [], { cwd: root, detached: true, stdio: ['ignore', 'inherit', 'inherit'] }),
    ];
    let stopping = false;
    const signal = name => { for (const { pid } of children) try { process.kill(-pid, name); } catch { /* Already gone. */ } };
    const stop = code => {
      if (stopping) return;
      stopping = true; process.exitCode = code; signal('SIGTERM');
      setTimeout(() => { signal('SIGKILL'); process.exit(code); }, 4000).unref();
    };
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => stop(0));
    for (const child of children) child.once('error', () => stop(1)).once('exit', () => stop(1));
    while (!stopping && !(await inUse(8787) && await inUse(5173))) await new Promise(resolve => setTimeout(resolve, 200));
    if (!stopping) console.log('\nDémo prête : http://127.0.0.1:5173/ (réponses simulées, Ctrl+C pour arrêter)\n');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
