import { expect, it } from 'vitest';
import { canSend, canVerify, claim, claimRecovery, claimRetry, editDraft, emptyComposer, inputProblem, isRetry, mergeRead, observationEnded, restoredComposer, settle,
  type Attempt, type ComposerState, type Rejection, type Submission, type TranscriptRow } from '../../frontend/src/composer-state';
import { completeResult, controlledFailure, isRetryableFailure, type ConversationResult } from '../../src/shared/conversation-result';
import type { AdmittedMessage, SubmittedScope } from '../../src/shared/conversation-admission';
import { decodeCapsule, encodeCapsule } from '../../frontend/src/session-capsule';
import { jcs } from '../../src/shared/public-catalog';

// Random interleavings of visitor gestures, lost or delayed POSTs and reads,
// server processing and interruptions, against a model of the real server
// (submit/obtain semantics, closure, leases, cap, catalog, processor outage).
// Each step checks the invariants that review rounds kept finding by hand:
//   1. one gesture sends at most one POST;
//   2. « Obtenir la réponse » and « Réessayer » never send or change the draft;
//   3. a displayed result never disappears or changes;
//   4. nothing is left waiting without a way forward, and once the network and
//      the service recover, the visitor's own gestures lead to a successful send;
//   5. a request the visitor was told was refused is never admitted afterwards;
//   6. only requests this page sent are displayed, and a row it never sent never permits a send
//      (a reload adopts the server's transcript as a whole);
//   7. a reload sends nothing and loses neither the draft nor the pending question.
const conversationId = '11111111-1111-4111-8111-111111111111';
const scopeOf = (n: number): SubmittedScope => ({ version: 1, mode: 'global_public', catalogRevision: String(n).repeat(40),
  catalogHash: String(n + 1).repeat(64), resources: [], eligibleDocumentIds: ['doc'] });
const identityOf = (n: number) => { const { catalogRevision, catalogHash } = scopeOf(n); return { catalogRevision, catalogHash }; };
type Answer = { ok: ConversationResult } | { error: string; reason?: string } | { admitted: true };

function prng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

class Server {
  messages = new Map<string, { message: AdmittedMessage; status: 'in_progress' | 'interrupted' | 'completed'; result?: ConversationResult }>();
  order: string[] = [];
  closed = new Map<string, string>();
  lease: string | null = null;
  catalog = 1; published = true; processorUp = true; cap = 6; clock = 0;
  handle(attempt: Attempt, action: 'submit' | 'obtain'): Answer {
    const id = attempt.body.requestId, saved = this.messages.get(id);
    if (this.closed.has(id)) return { error: 'request_closed', reason: this.closed.get(id)! };
    if (saved?.status === 'completed') return { ok: saved.result! };
    if (this.lease === id) return { error: 'request_in_progress' };
    const refuse = (code: string): Answer => {
      if (action !== 'obtain' || saved) return { error: code };
      this.closed.set(id, code); return { error: 'request_closed', reason: code };
    };
    if (this.lease) return refuse('conversation_busy');
    if (!this.processorUp) return action === 'obtain' ? refuse('provider_unavailable') : { error: 'result_unavailable' };
    if (saved) {
      if (action !== 'obtain') return { error: 'result_unavailable' };
      if (!this.published) return refuse('scope_unavailable');
      saved.status = 'in_progress'; this.lease = id; return { admitted: true };
    }
    if (this.order.length >= this.cap) return refuse('turn_limit_reached');
    let submittedScope: SubmittedScope, question: string;
    if (isRetry(attempt)) {
      const origin = this.messages.get(attempt.body.retryOfRequestId);
      if (origin?.status !== 'completed' || !isRetryableFailure(origin.result)) return refuse('invalid_retry');
      if (!this.published) return refuse('scope_unavailable');
      ({ submittedScope, question } = origin.message);
    } else {
      if (!this.published) return refuse('scope_unavailable');
      if (attempt.body.selection.catalogRevision !== scopeOf(this.catalog).catalogRevision) return refuse('catalog_stale');
      submittedScope = scopeOf(this.catalog); question = attempt.body.question;
    }
    const messageId = `m-${id}`;
    const submissionIdentity = isRetry(attempt) ? { kind: 'retry' as const, retryOfRequestId: attempt.body.retryOfRequestId }
      : { kind: 'direct' as const, question, resourceIds: [] as [], catalogRevision: submittedScope.catalogRevision, catalogHash: submittedScope.catalogHash };
    const message: AdmittedMessage = { messageId, requestId: id, question, submittedScope, submissionIdentity, contextAnchorMessageId: messageId,
      createdAt: new Date(Date.UTC(2026, 10, 26) + ++this.clock * 1000).toISOString() };
    this.messages.set(id, { message, status: 'in_progress' }); this.order.push(id); this.lease = id;
    return { admitted: true };
  }
  finish(id: string, outcome: 'answer' | 'failure' | 'interrupt'): Answer {
    const entry = this.messages.get(id)!;
    this.lease = null;
    if (outcome === 'interrupt') { entry.status = 'interrupted'; return { error: 'result_unavailable' }; }
    const { message } = entry;
    entry.result = outcome === 'failure' ? controlledFailure({ ...message, ...(message.submissionIdentity.kind === 'retry' && { retryOfRequestId: message.submissionIdentity.retryOfRequestId }) }, 'processing_unavailable', 'fr')
      : completeResult(message, { status: 'clarification', language: 'fr', blocks: [{ kind: 'clarification', text: `Précision fictive ${id} ?`, sourceIds: [] }] }, []);
    entry.status = 'completed';
    return { ok: entry.result };
  }
  view() {
    const rows = this.order.map((id): TranscriptRow => {
      const { message, status, result } = this.messages.get(id)!;
      const base = { requestId: id, messageId: message.messageId, question: message.question, createdAt: message.createdAt, submittedScope: message.submittedScope,
        ...(message.submissionIdentity.kind === 'retry' && { retryOfRequestId: message.submissionIdentity.retryOfRequestId }) };
      return status === 'completed' ? { ...base, status, result: result! } : { ...base, status };
    });
    const authority = this.lease ? { kind: 'busy' as const } : this.order.length >= this.cap ? { kind: 'limit' as const }
      : !this.processorUp ? { kind: 'processor' as const } : !this.published ? { kind: 'scope' as const } : { kind: 'ready' as const };
    return { rows, authority };
  }
}

const reasonOf = (code: string | undefined): Rejection => ({ catalog_stale: { kind: 'stale' }, scope_unavailable: { kind: 'scope' }, conversation_busy: { kind: 'busy' },
  turn_limit_reached: { kind: 'limit' }, provider_unavailable: { kind: 'processor' }, invalid_retry: { kind: 'invalidRetry' }, invalid_request: { kind: 'invalid' } } as Record<string, Rejection>)[code ?? ''] ?? { kind: 'unverified' };
// What entry-transport reports for each server answer (its parsing is unit-tested separately).
function toSubmission(answer: Answer | 'lost', attempt: Attempt, action: 'submit' | 'obtain'): Submission {
  if (answer === 'lost' || 'admitted' in answer) return { kind: 'unknown' };
  if ('ok' in answer) return { kind: 'saved', turn: { question: isRetry(attempt) ? attempt.question : attempt.body.question, result: answer.ok } };
  const { error, reason } = answer;
  if (error === 'result_unavailable') return { kind: 'unknown' };
  if (error === 'request_closed') return { kind: 'rejected', reason: reasonOf(reason) };
  if (error === 'request_in_progress') return action === 'obtain' ? { kind: 'inProgress' } : { kind: 'unknown' };
  return action === 'obtain' ? { kind: 'held', reason: reasonOf(error) } : { kind: 'rejected', reason: reasonOf(error) };
}

function run(seed: number, steps: number) {
  const random = prng(seed), pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
  const server = new Server();
  let state: ComposerState = { ...emptyComposer(), authority: { kind: 'ready' } };
  // The catalog the page sends new direct questions under (PortfolioEntry's session
  // scope): cleared when the server reports it stale or unavailable, read again
  // before the next conversation read, and required for « Envoyer ».
  let scope: number | null = server.catalog;
  const access = { conversationId, sessionToken: 'a'.repeat(64) };
  let reloads = 0, resumed = 0;
  const forgetStaleScope = () => { if (state.authority.kind === 'stale' || state.authority.kind === 'scope') scope = null; };
  let rescoped = 0;
  // Reads in flight: served (snapshot taken) at one step, received at a later one.
  const reads: Array<{ snapshot?: ReturnType<Server['view']>; catalogFailed?: boolean }> = [];
  let observing = false;
  // A POST the browser stopped waiting for, still able to reach the server later.
  const ghosts: Array<{ attempt: Attempt; action: 'submit' | 'obtain' }> = [];
  const posts: Array<{ attempt: Attempt; action: 'submit' | 'obtain'; stage: 'network' | 'server' | 'answered'; answer?: Answer | 'lost' | undefined; gone?: boolean }> = [];
  const displayed = new Map<string, string>();
  const refusedForever = new Set<string>();
  const sentQuestions = new Set<string>();
  const foreignIds = new Set<string>();
  const trace: string[] = [];
  const fail = (message: string) => { throw new Error(`seed ${seed}: ${message}\n${trace.slice(-25).join('\n')}`); };
  const gesture = (name: string, next: ComposerState, action: 'submit' | 'obtain') => {
    const before = state;
    if (next === before) return;
    if (name !== 'send' && next.text !== before.text) fail(`${name} changed the draft`);
    state = next;
    if (next.pending && next.pending !== before.pending || (next.pending === before.pending && before.phase === 'unknown' && next.phase === 'sending')) {
      posts.push({ attempt: next.pending!, action, stage: 'network' });
      if (name === 'send' && !isRetry(next.pending!)) sentQuestions.add(next.pending!.body.question);
    }
  };
  const afterSettle = (attempt: Attempt, outcome: Submission) => {
    if (outcome.kind === 'rejected' && state.pending === null) refusedForever.add(attempt.body.requestId);
    forgetStaleScope();
    if (state.authority.kind === 'checking') reads.push({});
    if (state.pending === attempt && state.phase === 'waiting') observing = true;
  };
  const respond = (post: typeof posts[number]) => {
    const outcome = toSubmission(post.answer!, post.attempt, post.action);
    post.answer = undefined;
    const before = state;
    state = settle(state, post.attempt, outcome);
    if (state !== before) afterSettle(post.attempt, outcome);
  };
  const deliver = (post: typeof posts[number], loss: number) => {
    const answer = server.handle(post.attempt, post.action);
    if ('admitted' in answer) post.stage = 'server'; else { post.stage = 'answered'; post.answer = random() < loss ? 'lost' : answer; }
  };
  const process = (outcome: 'answer' | 'failure' | 'interrupt', loss: number) => {
    const id = server.lease!, answer = server.finish(id, outcome);
    for (const post of posts.filter(p => p.stage === 'server' && p.attempt.body.requestId === id)) { post.stage = 'answered'; post.answer = post.gone ? undefined : random() < loss ? 'lost' : answer; }
  };
  // Without a catalog the page reads it first; it is kept even if the conversation read then fails.
  const serve = (read: typeof reads[number], loss: number) => {
    if (scope === null) { if (random() < loss) read.catalogFailed = true; else { scope = server.catalog; rescoped++; } }
    read.snapshot = server.view();
  };
  const receive = (read: typeof reads[number], loss: number) => {
    reads.splice(reads.indexOf(read), 1);
    // A lost read leaves the send unverified. Refusal contradictions are unit-tested.
    const lost = random() < loss, unread = state.unread;
    state = lost ? { ...state, authority: { kind: 'unverified' } } : mergeRead(state, read.snapshot!);
    // The first read after a reload takes the whole transcript, whoever wrote it.
    if (unread && !state.unread) for (const row of state.rows) foreignIds.delete(row.requestId);
    // « Envoyer » needs a catalog: readiness without one is not readiness.
    if (state.authority.kind === 'ready' && scope === null) state = { ...state, authority: { kind: 'unverified' } };
    forgetStaleScope();
    if (!lost && read.snapshot!.rows.some(row => foreignIds.has(row.requestId)) && state.authority.kind === 'ready') fail('a foreign row permitted a send');
    // A failed read ends the observation: ↻ takes over.
    if (observing && lost) { state = observationEnded(state); observing = false; }
    if (state.pending && state.phase === 'waiting') observing = true; // The page observes after every read.
  };
  // Checked after every step, including the recovery below.
  const check = (name: string, postsBefore: number) => {
      // 1. One gesture, at most one POST.
      if (posts.length - postsBefore > 1) fail(`${name} sent ${posts.length - postsBefore} POSTs`);
      // 2. Direct POSTs only ever carry a question the visitor sent; recoveries reuse exact envelopes.
      for (const post of posts.slice(postsBefore)) {
        if (post.action === 'obtain' && posts.findIndex(p => p.attempt.body.requestId === post.attempt.body.requestId && p.action === 'submit') < 0 &&
            !server.messages.has(post.attempt.body.requestId)) fail('« Obtenir la réponse » invented a request');
        if (!isRetry(post.attempt) && post.action === 'submit' && !sentQuestions.has(post.attempt.body.question)) fail('a gesture sent text the visitor did not send');
      }
      // 3. A displayed result never disappears or changes.
      for (const row of state.rows) if (row.result) {
        const seen = displayed.get(row.requestId), now = jcs(row.result);
        if (seen !== undefined && seen !== now) fail(`result ${row.requestId} changed`);
        displayed.set(row.requestId, now);
      }
      // After a reload, the transcript is displayed again once read.
      if (!state.unread) for (const id of displayed.keys()) if (!state.rows.some(row => row.requestId === id && row.result)) fail(`result ${id} disappeared`);
      // Every displayed row exists on the server with the same identity.
      for (const row of state.rows) if (server.messages.get(row.requestId)?.message.messageId !== row.messageId) fail(`row ${row.requestId} is not on the server`);
      // 4. Nothing waits without a way forward.
      const inFlight = (attempt: Attempt) => posts.some(p => p.attempt === attempt && (!p.gone && (p.stage !== 'answered' || p.answer !== undefined)));
      if (state.pending && state.phase === 'sending' && !inFlight(state.pending)) fail('sending with no POST in flight');
      if (state.pending && state.phase === 'waiting' && !observing) fail('waiting with no observation');
      if (!state.pending && state.authority.kind === 'checking' && !reads.length) fail('checking with no read in flight');
      if (state.pending && state.phase === 'unknown' && !(state.unread && (reads.length || canVerify(state))) && !claimRecovery(state, conversationId, state.pending.body.requestId).pending) fail('unknown with no « Obtenir la réponse »');
      if (!state.pending && state.authority.kind === 'ready' && !inputProblem({ ...state, text: 'Question ?' }) && state.text === 'Question ?' && !canSend(state)) fail('ready but cannot send');
      if (state.authority.kind === 'ready' && scope === null) fail('ready without a catalog to send under');
      if (!state.pending && !canVerify(state) && !['ready', 'checking', 'limit'].includes(state.authority.kind)) fail(`${state.authority.kind} with no way forward`);
      // 6. A row this page never sent is evidence only.
      for (const row of state.rows) if (foreignIds.has(row.requestId)) fail(`foreign row ${row.requestId} displayed`);
      // 5. Refused means never admitted, now or later.
      for (const id of refusedForever) if (server.messages.has(id)) fail(`refused request ${id} was admitted`);
      if (new Set(server.order).size !== server.order.length) fail('duplicate admission');
  };
  for (let step = 0; step < steps; step++) {
    const pendingPost = posts.filter(p => p.stage !== 'answered');
    const actions: Array<[string, () => void]> = [];
    const postsBefore = posts.length;
    actions.push(['edit', () => { state = editDraft(state, pick(['Question A ?', 'Question B ?', '', 'Autre brouillon'])); }]);
    if (canSend(state) && scope !== null) actions.push(['send', () => gesture('send', claim(state, conversationId, identityOf(scope!)), 'submit')]);
    const failed = state.rows.filter(row => row.result && isRetryableFailure(row.result));
    if (failed.length) actions.push(['retry', () => gesture('retry', claimRetry(state, conversationId, pick(failed).requestId), 'submit')]);
    const obtainable = state.unread ? [] : state.pending ? (state.phase === 'unknown' ? [state.pending.body.requestId] : []) : state.rows.filter(r => r.status === 'interrupted').map(r => r.requestId);
    if (obtainable.length && !reads.length) actions.push(['obtain', () => gesture('obtain', claimRecovery(state, conversationId, pick(obtainable)), 'obtain')]);
    if (canVerify(state) && !reads.length) actions.push(['verify', () => { reads.push({}); }]);
    const inNetwork = pendingPost.filter(p => p.stage === 'network');
    if (inNetwork.length) actions.push(['deliver', () => deliver(pick(inNetwork), .2)], ['drop', () => { const post = pick(inNetwork); post.stage = 'answered'; post.answer = 'lost'; }],
    ['timeout', () => { const post = pick(inNetwork); post.stage = 'answered'; post.answer = 'lost'; ghosts.push({ attempt: post.attempt, action: post.action }); }]);
    if (ghosts.length) actions.push(['late delivery', () => {
      const ghost = ghosts.splice(Math.floor(random() * ghosts.length), 1)[0]!;
      server.handle(ghost.attempt, ghost.action); // Nobody receives its answer.
    }]);
    if (server.lease) actions.push(['process', () => process(pick(['answer', 'failure', 'interrupt'] as const), .2)]);
    const answered = posts.filter(p => p.stage === 'answered' && p.answer !== undefined);
    if (answered.length) actions.push(['respond', () => respond(pick(answered))]);
    const unserved = reads.filter(read => !read.snapshot), served = reads.filter(read => read.snapshot);
    if (unserved.length) actions.push(['serve read', () => serve(pick(unserved), .15)]);
    if (served.length) actions.push(['read', () => receive(pick(served), .15)]);
    // Beyond the page's own serialization, a stray read may run at any time.
    if (random() < .1) actions.push(['stray read', () => { reads.push({}); }]);
    if (observing && state.phase === 'waiting' && !reads.length) actions.push(['poll', () => { reads.push({}); }], ['observation ends', () => { state = observationEnded(state); observing = false; }]);
    if (random() < .05) actions.push(['catalog', () => { server.catalog++; }]);
    if (random() < .03) actions.push(['publication', () => { server.published = !server.published; }]);
    // Another writer on the same conversation (not a supported flow, but never trusted).
    if (random() < .03) actions.push(['foreign writer', () => {
      const id = `foreign-${step}`, foreign = { conversationId, revision: 0, body: { requestId: id, question: 'Question étrangère', selection: { ...scopeOf(server.catalog), resourceIds: [] as [] } } };
      foreignIds.add(id); server.handle(foreign, 'submit');
    }]);
    // The page is reloaded: its requests are abandoned (some still reach the server), its reads forgotten.
    if (random() < .06) actions.push(['reload', () => {
      for (const post of posts) {
        if (post.stage === 'network' && random() < .5) ghosts.push({ attempt: post.attempt, action: post.action });
        if (post.stage !== 'server') post.stage = 'answered';
        post.answer = undefined; post.gone = true;
      }
      const before = state, kept = decodeCapsule(encodeCapsule({ access, view: null, ...state }));
      if (!kept) return fail('the kept state is not readable');
      state = restoredComposer(kept); scope = null; observing = false; reads.splice(0); reads.push({}); reloads++;
      if (state.pending) resumed++;
      if (state.text !== before.text || jcs(state.pending) !== jcs(before.pending) || jcs(state.rejected) !== jcs(before.rejected)) fail('the reload lost something');
    }]);
    actions.push(['processor', () => { server.processorUp = random() < .8; }]);
    const [name, act] = pick(actions);
    trace.push(`${step} ${name} → pending=${state.pending?.body.requestId.slice(0, 6) ?? '-'}:${state.phase} authority=${state.authority.kind} rows=${state.rows.map(r => r.status[0]).join('')}`);
    act();
    if (observing && !(state.pending && state.phase === 'waiting')) observing = false;
    trace[trace.length - 1] += ` ⇒ pending=${state.pending?.body.requestId.slice(0, 6) ?? '-'}:${state.phase} authority=${state.authority.kind}`;

    check(name, postsBefore);
  }
  // The network heals and the service recovers. Using only what the page offers
  // (receipts, reads, observation, ↻, « Vérifier à nouveau », then « Envoyer »),
  // the visitor gets a new question answered, unless the question limit is reached.
  server.processorUp = true; server.published = true;
  for (const ghost of ghosts.splice(0)) server.handle(ghost.attempt, ghost.action);
  let final: string | null = null, recovery = 0;
  for (; recovery < 80; recovery++) {
    const postsBefore = posts.length;
    if (final && state.rows.some(row => row.requestId === final && row.result)) break;
    const network = posts.find(p => p.stage === 'network'), answered = posts.find(p => p.stage === 'answered' && p.answer !== undefined);
    if (server.lease) process('answer', 0);
    else if (network) deliver(network, 0);
    else if (answered) respond(answered);
    else if (reads.length) { const read = reads[0]!; if (!read.snapshot) serve(read, 0); receive(read, 0); }
    else if (state.pending && state.phase === 'waiting') { observing = true; reads.push({}); }
    else if (state.pending && state.phase === 'unknown' && !state.unread) gesture('obtain', claimRecovery(state, conversationId, state.pending.body.requestId), 'obtain');
    else if (canVerify(state)) reads.push({});
    else if (!state.pending && scope !== null && canSend(editDraft(state, 'Question finale ?'))) {
      state = editDraft(state, 'Question finale ?');
      gesture('send', claim(state, conversationId, identityOf(scope)), 'submit');
      final = state.pending!.body.requestId;
    } else break;
    trace.push(`recovery ${recovery} → pending=${state.pending?.body.requestId.slice(0, 6) ?? '-'}:${state.phase} authority=${state.authority.kind}`);
    if (observing && !(state.pending && state.phase === 'waiting')) observing = false;
    check('recovery', postsBefore);
  }
  const answeredFinal = !!final && state.rows.some(row => row.requestId === final && row.result);
  const foreignBlock = state.authority.kind === 'unverified' && server.order.some(id => foreignIds.has(id));
  if (!answeredFinal && state.authority.kind !== 'limit' && !foreignBlock) fail(`no way forward after recovery: pending=${state.pending ? state.phase : '-'} authority=${state.authority.kind}`);
  return { posts: posts.length, obtains: posts.filter(p => p.action === 'obtain').length, retries: posts.filter(p => isRetry(p.attempt)).length,
    closures: server.closed.size, recovered: posts.filter(p => p.action === 'obtain' && server.messages.get(p.attempt.body.requestId)?.status === 'completed').length,
    results: displayed.size, admitted: server.order.length, rescoped, finals: answeredFinal ? 1 : 0, limits: answeredFinal ? 0 : 1, reloads, resumed };
}

it('holds the conversation invariants over random interleavings of gestures, network losses, reads and server outcomes', () => {
  const total = { posts: 0, obtains: 0, retries: 0, closures: 0, recovered: 0, results: 0, admitted: 0, rescoped: 0, finals: 0, limits: 0, reloads: 0, resumed: 0 };
  for (let seed = 1; seed <= 1500; seed++) {
    const summary = run(seed, 120);
    for (const key of Object.keys(total) as Array<keyof typeof total>) total[key] += summary[key];
  }
  // The generator really exercises sends, recoveries, retries and closures
  // (about half of what seeds 1–1500 produce today).
  expect(total.posts).toBeGreaterThan(5000); expect(total.obtains).toBeGreaterThan(3000); expect(total.retries).toBeGreaterThan(800);
  expect(total.closures).toBeGreaterThan(300); expect(total.results).toBeGreaterThan(900);
  // Blocks were lifted by reading the current catalog, and most runs end with a new answered question.
  expect(total.rescoped).toBeGreaterThan(300); expect(total.finals).toBeGreaterThan(total.limits);
  expect(total.reloads).toBeGreaterThan(1500); expect(total.resumed).toBeGreaterThan(500);
});
