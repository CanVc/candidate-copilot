import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertLocalD1Target } from '../../scripts/local-d1-target.mjs';
import { assembleValidatedArtifacts } from '../../tools/public-content/build.ts';

const root = process.cwd();
// LocalFixture creates a fresh mkdtemp parent, sibling HOME and TMPDIR, and
// launches this *copied* helper with a per-command scope. Never probe the
// checkout's config or .wrangler state to decide whether it is a fixture.
const parent = dirname(root);
if (basename(root) !== 'project' || !/^candidate-copilot-smoke-[a-zA-Z0-9]{6}$/.test(basename(parent)) ||
    process.env.HOME !== join(parent, 'home') || process.env.TMPDIR !== join(parent, 'settings/tmp') ||
    !/^[a-f0-9-]{36}$/.test(process.env.CANDIDATE_COPILOT_SMOKE_SCOPE ?? '') ||
    fileURLToPath(import.meta.url) !== join(root, 'tests/e2e/portfolio-entry-db.mjs') || realpathSync(root) !== root) {
  throw new Error('Disposable entry fixture required');
}
for (const part of ['wrangler.jsonc', '.wrangler', '.wrangler/state', '.wrangler/state/v3']) {
  const path = join(root, part);
  if (existsSync(path) && realpathSync(path) !== path) throw new Error('Unexpected fixture path');
}
const configPath = await assertLocalD1Target(root);
const { getPlatformProxy } = await import('wrangler');
const proxy = await getPlatformProxy({ configPath, remoteBindings: false, envFiles: ['/dev/null'], persist: { path: join(root, '.wrangler/state/v3') } });
try {
  const db = proxy.env.DB;
  if (process.argv[2] === 'counts') {
    console.log(JSON.stringify(await db.prepare(`SELECT (SELECT count(*) FROM conversations) AS conversations,
      (SELECT coalesce(sum(creations),0) FROM conversation_creation_counters) AS creations,
      (SELECT count(*) FROM messages) AS messages, (SELECT count(*) FROM answers) AS answers`).first()));
  } else if (process.argv[2] === 'remove-publication') {
    await db.batch(['active_publication', 'public_chunks_fts', 'public_chunks', 'public_documents'].map(table => db.prepare(`DELETE FROM ${table}`)));
  } else if (['seed', 'seed-projects', 'replace-full', 'replace-withdrawn', 'replace-projects', 'replace-renamed-projects', 'replace-fewer-projects'].includes(process.argv[2])) {
    // Exactly these approved fictional development copies, never a content directory walk.
    const revision = '4323afe312f43b6b87a014abee062e03e12f6022';
    const pinned = {
      'mission-regie-collections.md': '62dc67fcd7f288d58a6851dba1e07d447b00e0f7381d375b92ff07e7219522ea',
      'projet-prototype-prets.md': '945a1f3d2d853205085fec7f6246bd1a415b3c09e9b3b65913e4fcba35f01e2a',
      'projet-reperage-reserves.md': '18dd57a7dc4eeeb8c1c86d22122125068f859dfb04d117b7ffac3c2d3ae10121',
    };
    const entries = Object.entries(pinned).filter(([name]) => process.argv[2] !== 'replace-withdrawn' || name !== 'projet-reperage-reserves.md');
    const bundle = assembleValidatedArtifacts(entries.map(([name, hash]) => {
      const path = `content/public/${name}`, bytes = readFileSync(join(root, path));
      if (createHash('sha256').update(bytes).digest('hex') !== hash) throw new Error('Unexpected public fixture');
      // The republication also renames every sheet: saved sources must keep their former title.
      return { path, bytes: process.argv[2] === 'replace-projects' ? Buffer.from(bytes.toString('utf8').replace('title: "Fiction', 'title: "Renommé')) : bytes };
    }).concat(!process.argv[2].endsWith('-projects') ? [] :
      // Draft descriptors for tests only, never a reviewed publication.
      readdirSync(join(root, 'tests/fixtures/project-descriptors')).filter(name => process.argv[2] !== 'replace-fewer-projects' || name !== 'reperage-reserves.md').map(name => ({ path: `content/public/resources/${name}`,
        bytes: Buffer.from(readFileSync(join(root, 'tests/fixtures/project-descriptors', name), 'utf8')
          .replace('resource_name: "Fiction', process.argv[2] === 'replace-renamed-projects' ? 'resource_name: "Renommé' : '$&').replace('reviewed_by: ""', 'reviewed_by: "TEST"').replace('reviewed_at: ""', 'reviewed_at: "2026-12-28T12:00:00Z"')) }))), revision);
    const asset = join(root, 'dist/public-content', bundle.catalogHash, `assets/resources-catalog.${bundle.catalogHash}.json`);
    mkdirSync(dirname(asset), { recursive: true }); writeFileSync(asset, bundle.files[`assets/resources-catalog.${bundle.catalogHash}.json`]);
    const { resources } = JSON.parse(bundle.files[`assets/resources-catalog.${bundle.catalogHash}.json`]).payload;
    const search = JSON.parse(bundle.files[`search-artifacts.${bundle.searchHash}.json`]);
    await db.batch([
      ...(process.argv[2].startsWith('seed') ? [] : ['active_publication', 'public_chunks_fts', 'public_chunks', 'public_resource_documents', 'public_resources', 'public_documents'].map(table => db.prepare(`DELETE FROM ${table}`))),
      ...search.documents.map(d => db.prepare('INSERT INTO public_documents VALUES (?,?,?,?)').bind(d.documentId, d.sourcePath,
        JSON.stringify(d), search.chunks.filter(c => c.documentId === d.documentId).length)),
      ...search.chunks.flatMap(c => [db.prepare('INSERT INTO public_chunks VALUES (?,?,?,?)').bind(c.chunkId,c.documentId,c.ordinal,JSON.stringify(c)),
        db.prepare('INSERT INTO public_chunks_fts (chunk_id,text) VALUES (?,?)').bind(c.chunkId,c.text)]),
      ...resources.flatMap(r => [db.prepare('INSERT INTO public_resources VALUES (?,?,?)').bind(r.resourceId, r.name, r.description),
        ...r.documentIds.map(id => db.prepare('INSERT INTO public_resource_documents VALUES (?,?)').bind(r.resourceId, id))]),
      db.prepare('INSERT INTO active_publication VALUES (1,?,?,?)').bind(revision, bundle.catalogHash, new Date().toISOString()),
    ]);
  } else throw new Error('Unknown fixture action');
} finally { await proxy.dispose(); }
