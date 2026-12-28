import { expect, it, vi } from 'vitest';
import { canVerify, claim, claimRecovery, claimRetry, completedTurns, editDraft, emptyComposer, mergeRead, observationEnded, resolveRejected, retryBlock, settle, type Attempt, type ComposerState, type DirectAttempt, type ReceivedTurn, type TranscriptRow, questionProjects, removeProject, selectionProblem, toggleProject, withCatalog } from '../../frontend/src/composer-state';
import { DEFAULT_ADMISSION_LIMITS, type SubmittedScope } from '../../src/shared/conversation-admission';
import { completeResult, controlledFailure, validateConversationResult } from '../../src/shared/conversation-result';
const ready = (text: string): ComposerState => ({ ...emptyComposer(text), authority: { kind: 'ready' } });
const scope = { catalogHash: 'a'.repeat(64), catalogRevision: 'b'.repeat(40) };
// claim only ever captures a direct question.
const send = (state: ComposerState) => claim(state, 'one', scope) as ComposerState & { pending: DirectAttempt | null };
const rowOf = ({ question, result }: ReceivedTurn): TranscriptRow => ({ requestId: result.requestId, messageId: result.messageId, question,
  submittedScope: result.submittedScope, ...(result.retryOfRequestId !== undefined && { retryOfRequestId: result.retryOfRequestId }), status: 'completed', result });
const rejection = { kind: 'rejected', reason: { kind: 'invalid' } } as const;
const saved = (attempt: DirectAttempt) => ({ kind: 'saved', turn: { question: attempt.body.question, result: controlledFailure({ requestId: attempt.body.requestId,
  messageId: crypto.randomUUID(), submittedScope: { version: 1, mode: 'global_public', ...scope, resources: [], eligibleDocumentIds: ['doc'] } }, 'processing_unavailable') } } as const);

it('keeps the entire invalid draft, captures once only when admissible', () => {
  for (const text of ['   ', 'a'.repeat(1001), '\uD800']) {
    const state = ready(text); expect(send(state)).toBe(state);
  }
  for (const kind of ['checking', 'busy', 'processor', 'stale', 'limit', 'scope', 'unverified', 'access'] as const) {
    const state = { ...ready('ok'), authority: { kind } }; expect(send(state)).toBe(state);
  }
  const state = ready('  Question 😀\n '), sent = send(state), attempt = sent.pending!;
  expect(attempt).toMatchObject({ conversationId: 'one', revision: 0, body: { question: state.text, selection: { ...scope, resourceIds: [] } } });
  expect(sent.text).toBe(''); expect(send(sent)).toBe(sent); expect(attempt.body.requestId).toBeTruthy();
  expect(Object.isFrozen(attempt.body.selection.resourceIds)).toBe(true);
});
const projects = ['b', 'a'].map(id => ({ resourceId: id, name: `Projet ${id}` }));
const scopeOf = (ids: string[], docs = ids.map(id => `doc-${id}`)): SubmittedScope => ids.length ? { version: 1, mode: 'selected_resources', ...scope,
  resources: ids.map(id => ({ resourceId: id, name: `Projet ${id}`, documentIds: [`doc-${id}`] })), eligibleDocumentIds: docs } : { version: 1, mode: 'global_public', ...scope, resources: [], eligibleDocumentIds: docs };
it('changes one project at a time, for the next question only, without touching the draft', () => {
  const start = ready('Brouillon'), chosen = projects.reduce(toggleProject, start);
  expect(chosen).toEqual({ ...start, selected: projects });
  expect(toggleProject(chosen, projects[0]!)).toEqual({ ...start, selected: [projects[1]] }); expect(removeProject(chosen, 'unknown')).toEqual(chosen);
  const sent = send(chosen), body = sent.pending!.body;
  expect(body.selection.resourceIds).toEqual(['a', 'b']); expect(Object.isFrozen(body.selection.resourceIds)).toBe(true); expect(sent.selected).toEqual(projects);
  const cleared = { ...sent, ...removeProject(removeProject(sent, 'a'), 'b'), pending: sent.pending };
  expect(cleared.pending).toBe(sent.pending); expect(cleared.pending!.body.selection.resourceIds).toEqual(['a', 'b']);
  const next = send({ ...editDraft(cleared, 'Suite'), pending: null }); expect(next.pending!.body.selection.resourceIds).toEqual([]);
});
it('a new catalog renames chosen projects and blocks missing ones, without dropping, replacing or widening anything', () => {
  const listed = (...entries: Array<[string, string]>) => ({ catalogHash: 'c'.repeat(64), projects: entries.map(([resourceId, name]) => ({ resourceId, name, description: 'x' })) });
  const chosen = projects.reduce(toggleProject, ready('Question')), sent = send(chosen);
  const renamed = withCatalog(sent, listed(['a', 'Nouveau A'], ['b', 'Projet b'], ['c', 'Projet c']));
  expect(renamed.selected).toEqual([{ resourceId: 'b', name: 'Projet b' }, { resourceId: 'a', name: 'Nouveau A' }]); expect(renamed.pending).toBe(sent.pending); expect(selectionProblem(renamed)).toBeNull();
  const missing = withCatalog(chosen, listed(['b', 'Projet b']));
  expect(missing.selected).toEqual(projects); expect(missing).toMatchObject({ text: 'Question', revision: chosen.revision }); expect(selectionProblem(missing)).toContain('Un projet choisi'); expect(send(missing)).toBe(missing);
  expect(selectionProblem(withCatalog(chosen, listed()))).toContain('2 projets');
  expect(send(removeProject(missing, 'a')).pending!.body.selection.resourceIds).toEqual(['b']);
  expect(send(withCatalog(chosen, null)).pending).not.toBeNull(); // Unread list: the server decides.
});
it('shows a question with its captured projects, then only with its recorded ones', () => {
  const sent = send(projects.reduce(toggleProject, ready('Question'))), attempt = sent.pending!;
  expect(questionProjects(attempt)).toEqual([projects[1], projects[0]]);
  const saved = scopeOf(['a', 'b']); saved.resources[0]!.name = 'Nom enregistré'; const row: TranscriptRow = { requestId: attempt.body.requestId, messageId: 'm', question: 'Question', createdAt: '2026-12-28T10:00:00.000Z', submittedScope: saved, status: 'interrupted' };
  expect(questionProjects(attempt, row).map(p => p.name)).toEqual(['Nom enregistré', 'Projet b']);
  const recovering = claimRecovery({ ...ready(''), rows: [row] }, 'one', row.requestId);
  expect(questionProjects(recovering.pending).map(p => p.name)).toEqual(['Nom enregistré', 'Projet b']); expect(recovering.pending).toMatchObject({ body: { selection: { resourceIds: ['a', 'b'] } } });
  expect(questionProjects(send(ready('Globale')).pending)).toEqual([]); expect(send(ready('Globale')).pending).not.toHaveProperty('projects');
});
it('settles a question only with a result limited to exactly its own projects', () => {
  const sent = send(projects.reduce(toggleProject, ready('Question'))), attempt = sent.pending!;
  const receipt = (submittedScope: SubmittedScope) => ({ kind: 'saved', turn: { question: 'Question', result: controlledFailure({ requestId: attempt.body.requestId, messageId: 'm', submittedScope }, 'processing_unavailable') } } as const);
  for (const other of [scopeOf([], ['doc-a', 'doc-b']), scopeOf(['a'])]) expect(settle(sent, attempt, receipt(other)).phase).toBe('unknown');
  expect(settle(sent, attempt, receipt(scopeOf(['a', 'b'])))).toMatchObject({ pending: null, selected: projects, notice: { kind: 'recorded' } });
});
it('one catalog keeps one definition of its projects and documents across questions', () => {
  const row = (id: string, submittedScope: SubmittedScope): TranscriptRow => ({ requestId: id, messageId: id, question: id, createdAt: '2026-12-28T10:00:00.000Z', submittedScope, status: 'interrupted' });
  const read = (...scopes: SubmittedScope[]) => mergeRead({ ...ready(''), unread: true }, { rows: scopes.map((s, i) => row(`r${i}`, s)), authority: { kind: 'ready' } }).authority.kind;
  const all = scopeOf([], ['doc-a', 'doc-b']), a = scopeOf(['a']), renamed = { ...a, resources: [{ ...a.resources[0]!, name: 'Autre' }] };
  expect(read(a, all, scopeOf(['b']), scopeOf(['a', 'b']), all)).toBe('ready');
  for (const scopes of [[a, renamed], [a, scopeOf([], ['doc-b'])], [scopeOf([], ['doc-b']), a], [all, scopeOf([], ['doc-a'])]]) expect(read(...scopes)).toBe('unverified');
  expect(read(a, { ...renamed, catalogHash: 'c'.repeat(64) })).toBe('ready');
});
it('unknown freezes only the pending request and cannot transition on late receipts', () => {
  const sent = send(ready('one')), later = editDraft(sent, 'two'), unknown = settle(later, sent.pending!, { kind: 'unknown' });
  expect(unknown.pending).toBe(sent.pending); expect(unknown.text).toBe('two'); expect(send(unknown)).toBe(unknown);
  expect(settle(unknown, sent.pending!, rejection)).toBe(unknown); expect(settle(unknown, sent.pending!, saved(sent.pending!))).toBe(unknown);
});
it('only the matching attempt can finish; admission comes from the server even at the default cap', () => {
  const sent = send(ready('one')), attempt = sent.pending!, receipt = saved(attempt);
  const later = editDraft(sent, 'two');
  expect(settle(later, send(ready('else')).pending!, receipt)).toBe(later);
  expect(settle(later, attempt, saved(send(ready('else')).pending!))).toBe(later);
  const done = settle(later, attempt, receipt);
  expect(done).toMatchObject({ authority: { kind: 'checking' }, pending: null, text: later.text, revision: later.revision });
  expect(completedTurns(done.rows)).toEqual([receipt.turn]);
  expect(send(done)).toBe(done);
  const other = claim(ready('two'), 'different', scope); expect(settle(other, attempt, receipt)).toBe(other);
  const history = Array.from({ length: DEFAULT_ADMISSION_LIMITS.maxMessages - 1 }, (_, i) => saved(send(ready(`Earlier ${i}`)).pending!).turn);
  const cap = settle({ ...later, rows: history.map(rowOf) }, attempt, receipt);
  expect(cap.rows).toHaveLength(DEFAULT_ADMISSION_LIMITS.maxMessages);
  expect(cap.authority.kind).toBe('checking'); expect(send(cap)).toBe(cap);
  expect(send({ ...cap, authority: { kind: 'ready' } }).pending?.body.question).toBe(later.text);
  const blocked = { ...cap, authority: { kind: 'limit' } } as const; expect(send(blocked)).toBe(blocked);
});
it.each(['messageId', 'answerId'] as const)('treats a reused %s on a fresh request as unknown', field => {
  const first = send(ready('First')), receipt = saved(first.pending!);
  const confirmed = settle(first, first.pending!, receipt);
  const second = send(editDraft({ ...confirmed, authority: { kind: 'ready' } }, 'Second')), attempt = second.pending!;
  const reply = saved(attempt);
  expect(reply.turn.result.requestId).not.toBe(receipt.turn.result.requestId);
  reply.turn.result[field] = receipt.turn.result[field];
  const later = editDraft(second, 'Unsent draft'), unknown = settle(later, attempt, reply);
  expect(unknown).toEqual({ ...later, phase: 'unknown' });
  expect(completedTurns(unknown.rows)).toEqual([receipt.turn]); expect(unknown.pending).toBe(attempt); expect(send(unknown)).toBe(unknown);
});
it('restores an untouched revision but never silently restores after edit-then-clear', () => {
  const sent = send(ready('original')), a = sent.pending!;
  const restored = settle(sent, a, rejection); expect(send(restored)).toBe(restored);
  const amended = editDraft(restored, 'amended'); expect(send(amended)).toBe(amended);
  const independent = send({ ...amended, authority: { kind: 'ready' } });
  expect(independent.pending?.body.question).toBe('amended');
  const done = settle(independent, independent.pending!, saved(independent.pending!));
  const originalAgain = editDraft({ ...done, authority: { kind: 'ready' } }, a.body.question);
  expect(send(originalAgain)).toBe(originalAgain);
  expect(restored).toMatchObject({ pending: null, text: 'original', rejected: null });
  const cleared = editDraft(editDraft(sent, 'other'), ''), refused = settle(cleared, a, rejection);
  expect(refused).toMatchObject({ text: '', revision: 2, pending: null, rejected: { attempt: a, reason: rejection.reason }, rows: [] });
  expect(resolveRejected(refused, a, 'restore')).toMatchObject({ text: 'original', revision: 3, rejected: null });
  const newer = editDraft(refused, 'new'); expect(resolveRejected(newer, a, 'restore')).toBe(newer);
  expect(resolveRejected(newer, a, 'discard')).toMatchObject({ text: 'new', rejected: null });
  const replacement = send({ ...newer, authority: { kind: 'ready' } }); expect(replacement.pending?.body.question).toBe('new'); expect(replacement.rejected).toBe(null);
  expect(resolveRejected(replacement, a, 'discard')).toBe(replacement);
  const lastInvalid = settle(replacement, replacement.pending!, rejection);
  const previous = editDraft({ ...lastInvalid, authority: { kind: 'ready' } }, a.body.question);
  expect(send(previous)).toBe(previous); // The shorter refusal tightens, never loosens, the session bound.
  expect(send(ready(a.body.question)).pending?.body.question).toBe(a.body.question);
});

it.each([{}, { randomUUID: () => { throw new Error(); } }])('an unavailable request identity blocks before capture', crypto => {
  vi.stubGlobal('crypto', crypto);
  try {
    const state = ready('  Garder ce texte  '), blocked = send(state);
    expect(blocked).toEqual({ ...state, authority: { kind: 'identityUnavailable' } }); expect(send(blocked)).toBe(blocked);
  } finally { vi.unstubAllGlobals(); }
});

it.each([
  { ids: ['b', 'a'], coherent: true }, { ids: ['a'], coherent: false }, { ids: ['a', 'c'], coherent: false },
])('checks document membership across receipts for one catalog: $ids', ({ ids, coherent }) => {
  const first = send(ready('First')), receipt = saved(first.pending!);
  receipt.turn.result.submittedScope.eligibleDocumentIds = ['a', 'b'];
  const confirmed = settle(first, first.pending!, receipt);
  const second = send(editDraft({ ...confirmed, authority: { kind: 'ready' } }, 'Second')), attempt = second.pending!;
  const later = editDraft(second, 'Unsent'), reply = saved(attempt);
  reply.turn.result.submittedScope.eligibleDocumentIds = ids;
  const observed = settle(later, attempt, reply);
  if (coherent) expect(completedTurns(observed.rows)).toEqual([receipt.turn, reply.turn]);
  else { expect(observed).toEqual({ ...later, phase: 'unknown' }); expect(send(observed)).toBe(observed); }
});

it.each(['intact', 'new citation label', 'block', 'excerpt ID', 'text', 'documentId', 'sourcePath',
  'sourceTitle', 'sectionTitle', 'location', 'new revision', 'new chunk', 'new chunk and hash', 'new section and hash', 'different context and section', 'different context', 'changed primary with context', 'partial overlap', 'partial overlap CRLF', 'missing final LF', 'partial context over primary', 'new excerpt and hash', 'new revision and hash', 'revised text under same hash',
  'different chunk and document under same hash', 'updated chunk', 'changed hash only', 'updated in new revision', 'reassigned chunk',
  'new chunk moved file', 'new chunk changed title', 'path reassigned', 'other file same title', 'renamed in new revision',
  'after EOF', 'after EOF in another document', 'after EOF in another revision'])(
  'checks persisted IDs and hash-bound fields separately from reusable passage identities: %s', variant => {
  const reply = (attempt: DirectAttempt) => {
    const { messageId, requestId, submittedScope } = saved(attempt).turn.result;
    submittedScope.eligibleDocumentIds = ['doc', 'other'];
    const result = completeResult({ ...attempt.body, messageId, requestId, submittedScope, createdAt: '2026-11-25T13:33:00.000Z',
      contextAnchorMessageId: messageId, submissionIdentity: { kind: 'direct', question: attempt.body.question, resourceIds: [], ...scope } },
    { status: 'answered', language: 'fr', blocks: [{ kind: 'paragraph', text: 'Exemple fictif.', sourceIds: ['S1'] }] },
    [{ responseLocalId: 'S1', chunk: { chunkId: 'chunk', documentId: 'doc', sourcePath: 'content/public/fiction.md', sourceRevision: scope.catalogRevision,
      contentHash: 'c'.repeat(64), text: 'Extrait fictif.\nSans rapport avec BC.', sourceTitle: 'Fiction', sectionTitle: null, location: 'lines:11-12', rank: 0 } }]);
    return { kind: 'saved', turn: { question: attempt.body.question, result } } as const;
  };
  const first = send(ready('Premier')), one = reply(first.pending!), confirmed = settle(first, first.pending!, one);
  const second = send(editDraft({ ...confirmed, authority: { kind: 'ready' } }, 'Second')), a = second.pending!, two = reply(a);
  const previous = one.turn.result, result = two.turn.result;
  const source = result.sourceExcerpts[0]!;
  const original = structuredClone(one.turn);
  expect(source.sourceExcerptId).not.toBe(previous.sourceExcerpts[0]!.sourceExcerptId);
  switch (variant) {
    case 'changed primary with context': case 'partial overlap': case 'partial overlap CRLF': case 'missing final LF': case 'partial context over primary':
      source.sourceChunkId = 'other-chunk'; source.contentHash = 'e'.repeat(64);
      if (variant === 'changed primary with context') {
        source.location += ';context:7-7'; source.excerpt = 'Contexte fictif.\n' + source.excerpt + ' Variante.';
      } else if (variant === 'partial context over primary') {
        source.location = 'lines:20-20;context:10-11'; source.excerpt = 'Autre ligne.\nVariante.\nPlus loin.';
      } else {
        source.location = 'lines:10-11';
        const ending = variant === 'partial overlap CRLF' ? '\r\n' : variant === 'missing final LF' ? '' : '\n';
        source.excerpt = 'Autre ligne.\nExtrait fictif.' + ending;
      }
      break;
    case 'after EOF': case 'after EOF in another document': case 'after EOF in another revision':
      source.location = 'lines:13-14'; source.sourceChunkId = 'later'; source.contentHash = 'e'.repeat(64);
      if (variant === 'after EOF in another document') { source.documentId = 'other'; source.sourcePath = 'content/public/other.md'; }
      if (variant === 'after EOF in another revision') source.sourceRevision = 'd'.repeat(40);
      break;
    case 'new revision': source.sourceRevision = 'd'.repeat(40); break;
    case 'revised text under same hash': source.sourceRevision = 'd'.repeat(40); source.excerpt += ' Variante.'; break;
    case 'new chunk': source.sourceChunkId = 'other-chunk'; break;
    case 'new chunk and hash': case 'new section and hash': case 'different context and section': case 'different context': case 'new excerpt and hash': case 'new revision and hash':
      source.sourceChunkId = 'other-chunk'; source.contentHash = 'e'.repeat(64);
      if (variant === 'new excerpt and hash') source.excerpt += ' Variante.';
      if (variant === 'different context' || variant === 'different context and section') {
        source.location += ';context:7-7'; source.excerpt = '> Contexte fictif.\n' + source.excerpt;
      }
      if (variant === 'new section and hash' || variant === 'different context and section') source.sectionTitle = 'Autre section';
      if (variant === 'new revision and hash') source.sourceRevision = 'd'.repeat(40);
      break;
    case 'different chunk and document under same hash': source.sourceChunkId = 'other-chunk'; source.documentId = 'other'; break;
    case 'new chunk moved file': case 'new chunk changed title': case 'path reassigned': case 'other file same title':
      source.sourceChunkId = 'other-chunk'; source.contentHash = 'e'.repeat(64);
      if (variant === 'new chunk moved file' || variant === 'other file same title') source.sourcePath = 'content/public/other.md';
      if (variant === 'new chunk changed title') source.sourceTitle += ' modifié';
      if (variant === 'path reassigned' || variant === 'other file same title') source.documentId = 'other';
      break;
    case 'renamed in new revision':
      source.sourceRevision = 'd'.repeat(40); source.sourcePath = 'content/public/renamed.md'; source.sourceTitle += ' modifié';
      source.contentHash = 'e'.repeat(64); break;
    case 'changed hash only': source.contentHash = 'e'.repeat(64); break;
    case 'updated in new revision': source.sourceRevision = 'd'.repeat(40); source.contentHash = 'e'.repeat(64); source.excerpt += ' Mise à jour.'; break;
    case 'updated chunk': source.contentHash = 'e'.repeat(64); source.excerpt += ' Mise à jour.'; break;
    case 'reassigned chunk': source.contentHash = 'e'.repeat(64); source.documentId = 'other'; break;
    case 'block': result.blocks[0]!.blockId = previous.blocks[0]!.blockId; break;
    case 'excerpt ID': source.sourceExcerptId = previous.sourceExcerpts[0]!.sourceExcerptId; break;
    case 'text': source.excerpt += ' Autre texte.'; break;
    case 'documentId': source.documentId = 'other'; break;
    case 'sourcePath': source.sourcePath = 'content/public/other.md'; break;
    case 'sourceTitle': source.sourceTitle = 'Autre titre'; break;
    case 'sectionTitle': source.sectionTitle = 'Section fictive'; break;
    case 'location': source.location = 'lines:5-6'; break;
    case 'new citation label': source.responseLocalId = 'S2'; result.blocks[0]!.sourceIds = ['S2']; break;
  }
  validateConversationResult(result); // Each receipt is canonical in isolation.
  const edited = editDraft(second, 'Brouillon'), observed = settle(edited, a, two);
  expect(completedTurns(observed.rows)[0]).toEqual(original);
  if (['intact', 'new citation label', 'new revision', 'new chunk', 'different context', 'partial overlap', 'new revision and hash', 'updated in new revision', 'other file same title', 'renamed in new revision', 'after EOF in another document', 'after EOF in another revision'].includes(variant)) { expect(observed).toMatchObject({ pending: null, text: edited.text }); expect(completedTurns(observed.rows)).toEqual([one.turn, two.turn]); }
  else { expect(observed).toEqual({ ...edited, phase: 'unknown' }); expect(send(observed)).toBe(observed); }
});

// The model added for « Obtenir la réponse » and « Réessayer »: the server
// decides each request's fate; reads are merged strictly; one request is pending.
const submittedScope: SubmittedScope = { version: 1, mode: 'global_public', ...scope, resources: [], eligibleDocumentIds: ['doc'] };
const createdAt = (i: number) => new Date(Date.parse('2026-11-25T13:30:00.000Z') + i * 1000).toISOString();
const view = (rows: TranscriptRow[], authority: { kind: 'ready' | 'busy' | 'limit' } = { kind: 'ready' }) => ({ rows, authority });
const rowFor = (attempt: DirectAttempt, status: 'in_progress' | 'interrupted', i = 0): TranscriptRow =>
  ({ requestId: attempt.body.requestId, messageId: `m-${attempt.body.requestId}`, question: attempt.body.question, createdAt: createdAt(i), submittedScope, status });
function confirmedTurns(...questions: string[]) {
  let state = ready('');
  for (const [i, question] of questions.entries()) {
    const sent = send(editDraft({ ...state, authority: { kind: 'ready' } }, question)), done = settle(sent, sent.pending!, saved(sent.pending!));
    state = mergeRead(done, view(done.rows.map((row, j) => ({ ...row, createdAt: row.createdAt ?? createdAt(i + j) }))));
  }
  return state;
}

it('installs a read that confirms the known rows; a row this page never sent is evidence, never history or permission', () => {
  const state = confirmedTurns('Premier');
  expect(state.rows[0]!.createdAt).toBe(createdAt(0)); expect(state.authority).toEqual({ kind: 'ready' });
  const foreign = { ...rowOf(saved(send(ready('Autre')).pending!).turn), createdAt: createdAt(1) };
  expect(mergeRead(state, view([...state.rows, foreign]))).toEqual({ ...state, authority: { kind: 'unverified' } });
  expect(mergeRead(state, view([...state.rows, foreign], { kind: 'limit' }))).toEqual({ ...state, authority: { kind: 'limit' } });
});

it('refuses a read that drops, reorders, retimes or regresses a known row', () => {
  const state = confirmedTurns('Premier', 'Second'), [a, b] = state.rows as [TranscriptRow, TranscriptRow];
  const unverified = { ...state, authority: { kind: 'unverified' } };
  for (const rows of [[], [a], [b, a], [a, { ...b, createdAt: createdAt(9) }], [a, { ...b, status: 'interrupted', result: undefined } as unknown as TranscriptRow],
    [a, { ...b, question: 'Autre' }], [a, { ...b, submittedScope: { ...submittedScope, catalogRevision: 'c'.repeat(40) } }]] as TranscriptRow[][]) {
    expect(mergeRead(state, view(rows))).toEqual(unverified);
  }
});

it('a read settles the pending request: a result shows once, in progress waits, an interruption hands over to its row', () => {
  const sent = send(ready('  Question ?  ')), attempt = sent.pending! as DirectAttempt;
  const unknown = settle(editDraft(sent, 'Brouillon'), attempt, { kind: 'unknown' });
  expect(unknown).toMatchObject({ pending: attempt, phase: 'unknown', text: 'Brouillon' });
  // Its own POST in flight decides; a read never takes over a sending request.
  expect(mergeRead(sent, view([rowFor(attempt, 'in_progress')], { kind: 'busy' }))).toMatchObject({ pending: attempt, phase: 'sending' });
  const active = mergeRead(unknown, view([rowFor(attempt, 'in_progress')], { kind: 'busy' }));
  expect(active).toMatchObject({ pending: attempt, phase: 'waiting', authority: { kind: 'busy' }, text: 'Brouillon' });
  expect(observationEnded(active)).toMatchObject({ pending: attempt, phase: 'unknown' });
  const interrupted = mergeRead(active, view([rowFor(attempt, 'interrupted')]));
  expect(interrupted).toMatchObject({ pending: null, rows: [rowFor(attempt, 'interrupted')], authority: { kind: 'ready' } });
  const result = { ...saved(attempt).turn.result, messageId: `m-${attempt.body.requestId}` }, completed = { ...rowFor(attempt, 'in_progress'), status: 'completed', result } as TranscriptRow;
  const settled = mergeRead(active, view([completed]));
  expect(settled).toMatchObject({ pending: null, notice: { kind: 'recorded', requestId: attempt.body.requestId }, text: 'Brouillon' });
  expect(settled.rows).toEqual([completed]);
});

it('« Obtenir la réponse » claims one exact envelope once: the unknown pending request, else an interrupted row', () => {
  const sent = send(ready('Question')), attempt = sent.pending! as DirectAttempt;
  const unknown = settle(editDraft(sent, 'Brouillon'), attempt, { kind: 'unknown' });
  const claimed = claimRecovery(unknown, 'one', attempt.body.requestId);
  expect(claimed).toMatchObject({ pending: attempt, phase: 'sending', text: 'Brouillon' });
  expect(claimRecovery(claimed, 'one', attempt.body.requestId)).toBe(claimed);
  expect(claimRecovery(unknown, 'one', 'other')).toBe(unknown);
  expect(claimRecovery({ ...unknown, authority: { kind: 'access' } }, 'one', attempt.body.requestId).phase).toBe('unknown');
  expect(settle(claimed, attempt, { kind: 'inProgress' })).toMatchObject({ pending: attempt, phase: 'waiting' });
  // A recorded interruption is recovered with its recorded identity, never the draft.
  const row = rowFor(attempt, 'interrupted'), idle: ComposerState = { ...ready('Brouillon'), rows: [row] };
  const recovering = claimRecovery(idle, 'one', row.requestId);
  expect(recovering.pending).toEqual({ conversationId: 'one', revision: -1, body: { requestId: row.requestId, question: row.question, selection: { ...scope, resourceIds: [] } } });
  expect(recovering).toMatchObject({ phase: 'sending', text: 'Brouillon' });
  expect(claimRecovery(recovering, 'one', row.requestId)).toBe(recovering);
  expect(claimRecovery({ ...idle, rows: [rowFor(attempt, 'in_progress')] }, 'one', row.requestId).pending).toBe(null);
  // A refused recovery keeps the request pending until a read installs its row.
  const held = settle(recovering, recovering.pending!, { kind: 'held', reason: { kind: 'scope' } });
  expect(held).toMatchObject({ phase: 'unknown', authority: { kind: 'checking' }, notice: { kind: 'refused', requestId: row.requestId, reason: { kind: 'scope' } } });
  expect(mergeRead(held, view([row]))).toMatchObject({ pending: null, rows: [row], notice: { kind: 'refused', requestId: row.requestId } });
  const retryRow: TranscriptRow = { ...row, requestId: 'retry', messageId: 'retry-m', retryOfRequestId: 'origin' };
  expect(claimRecovery({ ...idle, rows: [retryRow] }, 'one', 'retry').pending).toEqual({ conversationId: 'one',
    body: { requestId: 'retry', retryOfRequestId: 'origin' }, question: row.question, scope: submittedScope });
});

it('a read containing a refused request contradicts its refusal: the fate is unknown again and nothing is installed', () => {
  const sent = send(ready('Essai trop long')), a = sent.pending! as DirectAttempt;
  const refused = settle(editDraft(sent, 'Autre'), a, rejection);
  expect(refused).toMatchObject({ rejected: { attempt: a }, authority: { kind: 'checking' }, refusedLength: 15 });
  const contradicted = mergeRead(refused, view([rowFor(a, 'in_progress')], { kind: 'busy' }), { attempt: a, previousRefusedLength: null });
  expect(contradicted).toMatchObject({ pending: a, phase: 'unknown', rejected: null, lastRejection: null, refusedLength: null, text: 'Autre', authority: { kind: 'unverified' }, rows: [] });
  // Without the refusal context the same row is foreign evidence.
  expect(mergeRead(refused, view([rowFor(a, 'in_progress')], { kind: 'busy' }))).toEqual({ ...refused, authority: { kind: 'busy' } });
});

it('a row under the pending identifier that is not its request is never installed', () => {
  const sent = send(ready('Question')), attempt = sent.pending! as DirectAttempt;
  const unknown = settle(sent, attempt, { kind: 'unknown' });
  for (const altered of [{ question: 'Autre' }, { submittedScope: { ...submittedScope, catalogRevision: 'c'.repeat(40) } }, { retryOfRequestId: 'origin' }]) {
    expect(mergeRead(unknown, view([{ ...rowFor(attempt, 'interrupted'), ...altered }]))).toEqual({ ...unknown, authority: { kind: 'unverified' } });
  }
});

it('every block that can lift offers « Vérifier à nouveau »; only a reached limit and a lost access are final', () => {
  for (const kind of ['busy', 'unverified', 'processor', 'scope', 'stale'] as const) expect(canVerify({ ...ready(''), authority: { kind } })).toBe(true);
  for (const kind of ['ready', 'checking', 'limit', 'access', 'identityUnavailable'] as const) expect(canVerify({ ...ready(''), authority: { kind } })).toBe(false);
  expect(canVerify({ ...ready(''), authority: { kind: 'processor', resumeAt: '2026-11-26T00:00:00.000Z' } })).toBe(true);
  // A pending request has its own way forward (its POST, its observation or ↻).
  const sent = send(ready('Question'));
  expect(canVerify({ ...settle(sent, sent.pending!, { kind: 'unknown' }), authority: { kind: 'unverified' } })).toBe(false);
  // A stale refusal restores the text and offers it; the next read decides whether it can be sent.
  const stale = settle(sent, sent.pending!, { kind: 'rejected', reason: { kind: 'stale' } });
  expect(stale).toMatchObject({ pending: null, text: 'Question', authority: { kind: 'stale' } }); expect(canVerify(stale)).toBe(true);
  expect(mergeRead(stale, view([]))).toMatchObject({ authority: { kind: 'ready' }, text: 'Question' });
});

it('« Réessayer » claims a retryable failure without touching the draft; its refusal is reported under the origin', () => {
  const origin = saved(send(ready('Question échouée')).pending!).turn;
  const state: ComposerState = { ...ready('Brouillon'), rows: [{ ...rowOf(origin), createdAt: createdAt(0) }] };
  const retried = claimRetry(state, 'one', origin.result.requestId);
  expect(retried.pending).toMatchObject({ conversationId: 'one', body: { retryOfRequestId: origin.result.requestId }, question: origin.question, scope: origin.result.submittedScope });
  expect(retried).toMatchObject({ text: 'Brouillon', phase: 'sending' });
  expect(retryBlock(retried, origin)).toBe('pending'); expect(claimRetry(retried, 'one', origin.result.requestId)).toBe(retried);
  expect(retryBlock({ ...state, authority: { kind: 'stale' } }, origin)).toBe(null);
  expect(retryBlock({ ...state, authority: { kind: 'busy' } }, origin)).toBe('busy');
  const attempt = retried.pending!;
  expect(settle(retried, attempt, { kind: 'rejected', reason: { kind: 'scope' } })).toMatchObject({ pending: null, text: 'Brouillon',
    authority: { kind: 'checking' }, notice: { kind: 'refused', requestId: origin.result.requestId, reason: { kind: 'scope' } } });
  expect(settle(retried, attempt, { kind: 'rejected', reason: { kind: 'limit' } }).authority).toEqual({ kind: 'limit' });
  expect(settle(retried, attempt, { kind: 'unknown' })).toMatchObject({ pending: attempt, phase: 'unknown', text: 'Brouillon' });
  const notRetryable = { ...state, rows: [rowOf({ ...origin, result: { ...origin.result, error: { ...origin.result.error!, retryable: false } } })] };
  expect(claimRetry(notRetryable, 'one', origin.result.requestId)).toBe(notRetryable);
});
