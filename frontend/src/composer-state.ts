import { countQuestionCharacters, DEFAULT_ADMISSION_LIMITS, type AdmittedMessage, type CatalogIdentity, type SubmittedScope } from '../../src/shared/conversation-admission';
import { excerptContentCheck, isRetryableFailure, parseLineLocation, type ConversationResult, type SourceExcerpt } from '../../src/shared/conversation-result';
import { jcs, stringSet, validUnicode, type PublicResource } from '../../src/shared/public-catalog';

// The browser's whole conversation state. The server decides the fate of every
// request; the browser only displays what it was told. At most one request is
// pending, and only « Obtenir la réponse » can establish an unknown fate.
// 'projects': a chosen project is not in the current catalog; the whole question was refused.
export type Block = { kind: 'unverified' | 'access' | 'scope' | 'stale' | 'projects' | 'busy' | 'limit' } | { kind: 'processor'; resumeAt?: string };
export type Authority = Block | { kind: 'ready' | 'checking' | 'identityUnavailable' };
// Why the service did not admit a request. 'invalidRetry' only describes a retry.
export type Rejection = Block | { kind: 'invalid' } | { kind: 'invalidRetry' };
export type DirectAttempt = Readonly<{
  conversationId: string; revision: number;
  // Names shown while the question waits, in the order of its resourceIds. Never sent.
  projects?: readonly ChosenProject[];
  body: Readonly<{ requestId: string; question: string; selection: Readonly<CatalogIdentity & { resourceIds: readonly string[] }> }>;
}>;
// The projects of one verified public catalog, and those chosen for the next questions.
export type ChosenProject = Readonly<Pick<PublicResource, 'resourceId' | 'name'>>;
export type ProjectCatalog = Readonly<{ catalogHash: string; projects: ReadonlyArray<Pick<PublicResource, 'resourceId' | 'name' | 'description'>> }>;
export type RetryAttempt = Readonly<{
  conversationId: string;
  body: Readonly<{ requestId: string; retryOfRequestId: string }>;
  question: string;
  scope: SubmittedScope;
}>;
export type Attempt = DirectAttempt | RetryAttempt;
export const isRetry = (attempt: Attempt): attempt is RetryAttempt => 'question' in attempt;
// The projects a question was sent with: its recorded scope as soon as the server gave it,
// until then what was captured with it. Never the current choice or catalog.
export const questionProjects = (attempt: Attempt | null, row?: Pick<TranscriptRow, 'submittedScope'>): readonly ChosenProject[] =>
  row ? row.submittedScope.resources : !attempt ? [] : isRetry(attempt) ? attempt.scope.resources : attempt.projects ?? [];
export const capturedQuestion = (attempt: Attempt) => isRetry(attempt) ? attempt.question : attempt.body.question;
export function matchesAttemptResult(attempt: Attempt, result: Pick<ConversationResult, 'requestId' | 'retryOfRequestId' | 'submittedScope'>) {
  if (result.requestId !== attempt.body.requestId) return false;
  if (isRetry(attempt)) return result.retryOfRequestId === attempt.body.retryOfRequestId && jcs(result.submittedScope) === jcs(attempt.scope);
  const { selection } = attempt.body;
  return result.retryOfRequestId === undefined && result.submittedScope.catalogHash === selection.catalogHash && result.submittedScope.catalogRevision === selection.catalogRevision &&
    jcs(result.submittedScope.resources.map(r => r.resourceId)) === jcs(stringSet([...selection.resourceIds]));
}
export type ReceivedTurn = { question: string; result: ConversationResult; readonly createdAt?: string };
// A row of the canonical transcript. createdAt is absent only on a POST result
// whose position no read has confirmed yet.
export type TranscriptRow = { requestId: string; messageId: string; question: string; createdAt?: string; submittedScope: SubmittedScope; retryOfRequestId?: string } & (
  { status: 'completed'; result: ConversationResult } | { status: 'interrupted' | 'in_progress'; result?: never });
// What the browser knows about its pending request. sending: its POST is in
// flight. waiting: the server reported it in progress. unknown: nothing has
// established its fate; only « Obtenir la réponse » can.
export type Phase = 'sending' | 'waiting' | 'unknown';
export type Submission =
  | { kind: 'saved'; turn: ReceivedTurn }
  // Never admitted, and the server guarantees it never will be.
  | { kind: 'rejected'; reason: Rejection }
  // Admitted earlier; recovering it was refused now.
  | { kind: 'held'; reason: Rejection }
  | { kind: 'inProgress' }
  | { kind: 'unknown'; accessLost?: true };
export type Notice = { kind: 'recorded'; requestId: string } | { kind: 'refused'; requestId: string; reason: Rejection } | { kind: 'lostUnknown' };
export interface ComposerState {
  authority: Authority;
  text: string;
  revision: number;
  // Only for the next questions, in the order chosen. Kept after a send, until removed.
  selected: readonly ChosenProject[];
  catalog: ProjectCatalog | null;
  rows: TranscriptRow[];
  pending: Attempt | null;
  phase: Phase;
  rejected: { attempt: DirectAttempt; reason: Rejection } | null;
  lastRejection: { restoredAtRevision: number | null } | null;
  refusedLength: number | null;
  notice: Notice | null;
  // After a reload, until the first successful read: the transcript has not been
  // read back yet, so nothing can be sent, not even « Obtenir la réponse ».
  unread: boolean;
}
export type View = { rows: TranscriptRow[]; authority: Block | { kind: 'ready' } };
export type Refused = { attempt: DirectAttempt; previousRefusedLength: number | null };

export const emptyComposer = (text = ''): ComposerState => ({ authority: { kind: 'checking' }, text, revision: 0, selected: [], catalog: null, rows: [],
  pending: null, phase: 'sending', rejected: null, lastRejection: null, refusedLength: null, notice: null, unread: false });
// The same tab after a reload: only what it kept, whose fate the server must first tell.
export const restoredComposer = ({ pending, rejected, text, revision, refusedLength, selected }: Pick<ComposerState, 'pending' | 'rejected' | 'text' | 'revision' | 'refusedLength' | 'selected'>): ComposerState =>
  ({ ...emptyComposer(text), pending, phase: 'unknown', rejected, revision, refusedLength, selected, unread: true });
// The same live page, brought back after its requests were abandoned.
export const resumedComposer = (state: ComposerState): ComposerState => ({ ...state, phase: state.pending ? 'unknown' : state.phase, authority: { kind: 'checking' } });
export const editDraft = (state: ComposerState, text: string): ComposerState => ({ ...state, text, revision: state.revision + 1 });
// One project at a time. The draft, its revision and every sent question stay as they are.
export const removeProject = (state: ComposerState, resourceId: string): ComposerState => ({ ...state, selected: state.selected.filter(project => project.resourceId !== resourceId) });
export const toggleProject = (state: ComposerState, { resourceId, name }: ChosenProject): ComposerState =>
  state.selected.some(project => project.resourceId === resourceId) ? removeProject(state, resourceId) : { ...state, selected: [...state.selected, { resourceId, name }] };
export function inputProblem({ text, refusedLength }: Pick<ComposerState, 'text' | 'refusedLength'>, required = true) {
  const length = countQuestionCharacters(text);
  if (length > DEFAULT_ADMISSION_LIMITS.maxQuestionCharacters) return 'Raccourcissez la question avant l’envoi.';
  if (refusedLength !== null && length >= refusedLength) return `Le service a refusé une question de ${refusedLength} caractères. Raccourcissez votre question.`;
  if (!validUnicode(text)) return 'Remplacez les caractères non valides avant l’envoi.';
  return required && !text.trim() ? 'Saisissez une question avant l’envoi.' : null;
}
// A newly read catalog renames the projects chosen for the next questions. It never
// removes, replaces or adds one, and never touches a sent question.
export const withCatalog = (state: ComposerState, catalog: ProjectCatalog | null): ComposerState => ({ ...state, catalog,
  selected: state.selected.map(project => ({ resourceId: project.resourceId, name: catalog?.projects.find(p => p.resourceId === project.resourceId)?.name ?? project.name })) });
// Known only from a read catalog; without one, the server alone decides.
export const isUnavailable = ({ catalog }: Pick<ComposerState, 'catalog'>, resourceId: string) => !!catalog && !catalog.projects.some(project => project.resourceId === resourceId);
export function selectionProblem(state: Pick<ComposerState, 'catalog' | 'selected'>) {
  const missing = state.selected.filter(project => isUnavailable(state, project.resourceId)).length;
  return !missing ? null : missing === 1 ? 'Un projet choisi n’est plus proposé. Retirez-le avant l’envoi.' : `${missing} projets choisis ne sont plus proposés. Retirez-les avant l’envoi.`;
}
export const canSend = (state: ComposerState) => state.authority.kind === 'ready' && !state.pending && !inputProblem(state) && !selectionProblem(state);
export const waiting = (state: Pick<ComposerState, 'pending' | 'phase'>) => !!state.pending && state.phase !== 'unknown';
// Every block that can lift offers « Vérifier à nouveau » (a read, never a send).
// Only a reached question limit and a lost access are final. A pending question is
// recovered by « Obtenir la réponse » instead, once the transcript has been read.
const liftable: ReadonlyArray<Authority['kind']> = ['busy', 'unverified', 'processor', 'scope', 'stale', 'projects'];
export const canVerify = (state: Pick<ComposerState, 'pending' | 'authority' | 'unread'>) => (!state.pending || state.unread) && liftable.includes(state.authority.kind);
export const completedTurns = (rows: readonly TranscriptRow[]): ReceivedTurn[] =>
  rows.flatMap(row => row.result ? [{ question: row.question, ...(row.createdAt !== undefined && { createdAt: row.createdAt }), result: row.result }] : []);
const matchesRow = (attempt: Attempt, row: TranscriptRow) => row.question === capturedQuestion(attempt) && matchesAttemptResult(attempt, row);

function capture(state: ComposerState, attempt: Attempt): ComposerState {
  return { ...state, pending: attempt, phase: 'sending', notice: null };
}
function newRequestId() {
  try { return crypto.randomUUID(); } catch { return null; }
}
export function claim(state: ComposerState, conversationId: string, scope: CatalogIdentity): ComposerState {
  if (!canSend(state)) return state;
  const requestId = newRequestId();
  if (!requestId) return { ...state, authority: { kind: 'identityUnavailable' }, lastRejection: null };
  const resourceIds = Object.freeze(stringSet(state.selected.map(project => project.resourceId))), selection = Object.freeze({ ...scope, resourceIds });
  const projects = Object.freeze(resourceIds.map(id => state.selected.find(project => project.resourceId === id)!));
  const body = Object.freeze({ requestId, question: state.text, selection });
  return { ...capture(state, Object.freeze({ conversationId, revision: state.revision, body, ...(projects.length && { projects }) })), text: '', rejected: null, lastRejection: null };
}
// Why « Réessayer » cannot be activated now, or null. The server rechecks it on activation.
export function retryBlock(state: ComposerState, turn: ReceivedTurn): 'pending' | 'invalid' | Authority['kind'] | null {
  if (state.pending) return 'pending';
  const { kind } = state.authority;
  // The next questions' catalog and projects do not concern a retry, which reuses the original scope.
  if (kind !== 'ready' && kind !== 'stale' && kind !== 'projects') return kind;
  return countQuestionCharacters(turn.question) > DEFAULT_ADMISSION_LIMITS.maxQuestionCharacters ? 'invalid' : null;
}
export function claimRetry(state: ComposerState, conversationId: string, retryOfRequestId: string): ComposerState {
  const origin = state.rows.find(row => row.requestId === retryOfRequestId);
  if (!origin?.result || !isRetryableFailure(origin.result) || retryBlock(state, { question: origin.question, result: origin.result })) return state;
  const requestId = newRequestId();
  if (!requestId) return { ...state, authority: { kind: 'identityUnavailable' } };
  return capture(state, Object.freeze({ conversationId, body: Object.freeze({ requestId, retryOfRequestId }), question: origin.question, scope: origin.result.submittedScope }));
}
// « Obtenir la réponse »: the pending request whose fate is unknown, or an
// interrupted row when nothing is pending. One activation, one POST.
export function claimRecovery(state: ComposerState, conversationId: string, requestId: string): ComposerState {
  if (state.authority.kind === 'access' || state.unread) return state;
  const { pending } = state;
  if (pending) return pending.body.requestId === requestId && state.phase === 'unknown' ? { ...state, phase: 'sending', notice: null } : state;
  const row = state.rows.find(r => r.requestId === requestId);
  return row?.status === 'interrupted' ? capture(state, recordedAttempt(conversationId, row)) : state;
}
// The exact recorded envelope of an admitted row. A direct question keeps its
// text and the catalog it was admitted under; it is never restored into the draft.
function recordedAttempt(conversationId: string, row: TranscriptRow): Attempt {
  if (row.retryOfRequestId !== undefined) {
    return Object.freeze({ conversationId, body: Object.freeze({ requestId: row.requestId, retryOfRequestId: row.retryOfRequestId }), question: row.question, scope: row.submittedScope });
  }
  const { catalogRevision, catalogHash, resources } = row.submittedScope;
  const selection = Object.freeze({ catalogRevision, catalogHash, resourceIds: Object.freeze(resources.map(r => r.resourceId)) });
  const projects = Object.freeze(resources.map(({ resourceId, name }) => ({ resourceId, name })));
  return Object.freeze({ conversationId, revision: -1, ...(projects.length && { projects }), body: Object.freeze({ requestId: row.requestId, question: row.question, selection }) });
}
// Only the owner of the POST in flight settles it.
export function settle(state: ComposerState, attempt: Attempt, outcome: Submission): ComposerState {
  if (state.pending !== attempt || state.phase !== 'sending') return state;
  switch (outcome.kind) {
    case 'unknown': return { ...state, phase: 'unknown', ...(outcome.accessLost && { authority: { kind: 'access' } }) };
    case 'inProgress': return { ...state, phase: 'waiting' };
    // Its row is admitted: the next read installs it as interrupted.
    case 'held': return { ...state, phase: 'unknown', authority: { kind: 'checking' }, notice: { kind: 'refused', requestId: attempt.body.requestId, reason: outcome.reason } };
    case 'saved': return placeResult(state, attempt, outcome.turn);
    case 'rejected': return refuse(state, attempt, outcome.reason);
  }
}
function placeResult(state: ComposerState, attempt: Attempt, { question, result }: ReceivedTurn): ComposerState {
  if (result.requestId !== attempt.body.requestId || question !== capturedQuestion(attempt)) return state; // Not this attempt's receipt.
  const unknown = { ...state, phase: 'unknown' as const };
  if (!matchesAttemptResult(attempt, result)) return unknown;
  const index = state.rows.findIndex(row => row.requestId === result.requestId), prior = state.rows[index];
  if (prior && (prior.messageId !== result.messageId || prior.status === 'completed')) return unknown;
  const row: TranscriptRow = { requestId: result.requestId, messageId: result.messageId, question, submittedScope: result.submittedScope,
    ...(prior?.createdAt !== undefined && { createdAt: prior.createdAt }), ...(result.retryOfRequestId !== undefined && { retryOfRequestId: result.retryOfRequestId }),
    status: 'completed', result };
  // An interrupted row keeps its position; a new result goes last, unconfirmed until read.
  const rows = prior ? state.rows.map((r, i) => i === index ? row : r) : [...state.rows, row];
  if (!coherentHistory([], rows)) return unknown;
  return { ...state, rows, pending: null, authority: { kind: 'checking' }, notice: { kind: 'recorded', requestId: result.requestId } };
}
function refuse(state: ComposerState, attempt: Attempt, reason: Rejection): ComposerState {
  if (isRetry(attempt)) {
    // A retry refusal is reported under its origin. Only a conversation-wide reason gates direct sends.
    const wide = reason.kind === 'busy' || reason.kind === 'limit' || reason.kind === 'processor';
    return { ...state, pending: null, authority: wide ? reason : { kind: 'checking' }, notice: { kind: 'refused', requestId: attempt.body.retryOfRequestId, reason } };
  }
  if (reason.kind === 'invalidRetry') return { ...state, phase: 'unknown' }; // Cannot describe a direct question.
  const unchanged = state.revision === attempt.revision;
  return { ...state, pending: null, authority: reason.kind === 'invalid' ? { kind: 'checking' } : reason,
    refusedLength: reason.kind === 'invalid' ? countQuestionCharacters(attempt.body.question) : state.refusedLength,
    lastRejection: { restoredAtRevision: unchanged ? state.revision : null }, ...(unchanged ? { text: attempt.body.question } : { rejected: { attempt, reason } }) };
}
const sameRow = (old: TranscriptRow, row: TranscriptRow) => old.requestId === row.requestId && old.messageId === row.messageId &&
  old.question === row.question && old.retryOfRequestId === row.retryOfRequestId && jcs(old.submittedScope) === jcs(row.submittedScope) &&
  (old.createdAt === undefined || old.createdAt === row.createdAt) &&
  (old.status !== 'completed' || (row.status === 'completed' && jcs(row.result) === jcs(old.result)));
// Every conversation read goes through here. A read must contain every known
// row unchanged and in order; a completed row never regresses. A row this page
// never sent is evidence, never local history or permission to send.
export function mergeRead(state: ComposerState, view: View, refused?: Refused): ComposerState {
  const unverified: ComposerState = { ...state, authority: { kind: 'unverified' } };
  if (state.unread) return adoptTranscript(state, view, unverified);
  const known = state.rows, { rows } = view;
  if (rows.length < known.length || !known.every((old, i) => sameRow(old, rows[i]!)) || !coherentHistory([], rows)) return unverified;
  const suffix = rows.slice(known.length);
  const disputed = refused && suffix.find(row => row.requestId === refused.attempt.body.requestId);
  if (refused && disputed) {
    // The read contradicts the refusal: the request's fate is unknown again.
    if (!matchesRow(refused.attempt, disputed)) return unverified;
    const text = state.revision === refused.attempt.revision ? '' : state.text;
    return { ...unverified, text, pending: refused.attempt, phase: 'unknown', rejected: null, lastRejection: null, refusedLength: refused.previousRefusedLength };
  }
  const { pending } = state, own = suffix.filter(row => row.requestId === pending?.body.requestId);
  // A row under this page's pending identifier that is not its request is never installed.
  if (pending && own.some(row => !matchesRow(pending, row))) return unverified;
  if (own.length < suffix.length) {
    // Confirm only the validated known prefix.
    return reconcilePending({ ...state, rows: rows.slice(0, known.length), authority: view.authority.kind === 'ready' ? { kind: 'unverified' } : view.authority });
  }
  return reconcilePending({ ...state, rows, authority: view.authority });
}
// First read after a reload: the server's transcript is the conversation. A question
// kept as not admitted but found there was admitted after all; the draft stays.
function adoptTranscript(state: ComposerState, { rows, authority }: View, unverified: ComposerState): ComposerState {
  const { pending, rejected } = state;
  const kept = (attempt: Attempt | undefined | null) => attempt && rows.find(row => row.requestId === attempt.body.requestId);
  const own = kept(pending), admitted = kept(rejected?.attempt);
  if (!coherentHistory([], rows) || (own && !matchesRow(pending!, own)) || (admitted && !matchesRow(rejected!.attempt, admitted))) return unverified;
  return reconcilePending({ ...state, unread: false, rows, authority, rejected: admitted ? null : rejected });
}
function reconcilePending(state: ComposerState): ComposerState {
  const { pending } = state;
  const row = pending && state.rows.find(r => r.requestId === pending.body.requestId);
  if (!pending || !row) return state;
  if (!matchesRow(pending, row)) return { ...state, authority: { kind: 'unverified' } };
  if (row.status === 'completed') return { ...state, pending: null, notice: { kind: 'recorded', requestId: row.requestId } };
  if (state.phase === 'sending') return state; // Its own POST decides.
  // An interrupted row offers « Obtenir la réponse » itself.
  return row.status === 'in_progress' ? { ...state, phase: 'waiting' } : { ...state, pending: null };
}
// A bounded observation ended without settling the request.
export const observationEnded = (state: ComposerState): ComposerState => waiting(state) && state.phase === 'waiting' ? { ...state, phase: 'unknown' } : state;
export const clearAccess = (state: ComposerState): ComposerState =>
  ({ ...emptyComposer(), authority: { kind: 'access' }, notice: state.pending ? { kind: 'lostUnknown' } : null });
export function resolveRejected(state: ComposerState, attempt: DirectAttempt, action: 'restore' | 'discard'): ComposerState {
  if (state.rejected?.attempt !== attempt || (action === 'restore' && state.text !== '')) return state;
  return { ...(action === 'restore' ? editDraft(state, attempt.body.question) : state), rejected: null };
}
type HistoryRow = Pick<AdmittedMessage, 'requestId' | 'messageId' | 'question' | 'submittedScope' | 'result'> & { retryOfRequestId?: string };
// Stronger than historical decoding: only a producer-consistent copy can settle
// a direct POST or make an appended GET row evidence against a refusal.
function receiptLineCheck() {
  type DocumentLines = { copies: Map<number, string>; primaryTitles: Map<number, string | null>; highest: number; eof: number | null };
  const documents = new Map<string, DocumentLines>();
  return ({ location, sourceRevision, documentId, sectionTitle, excerpt }: SourceExcerpt) => {
    if (!location.startsWith('lines:')) return true;
    const lines = parseLineLocation(location);
    if (!lines) return false;
    const { primary, context } = lines;
    let previousEnd = 0;
    for (const { start, end } of context) {
      if (start <= previousEnd || end >= primary.start) return false;
      previousEnd = end;
    }
    const doc = JSON.stringify([sourceRevision, documentId]);
    let observed = documents.get(doc);
    if (!observed) {
      observed = { copies: new Map(), primaryTitles: new Map(), highest: 0, eof: null };
      documents.set(doc, observed);
    }
    const { copies, primaryTitles } = observed;
    // The producer copies context first, then the primary passage. Advance by
    // actual text, retaining each LF (and any CR), never by a claimed extent.
    const ranges = [...context, primary];
    let range = 0, line = ranges[0]!.start;
    for (let start = 0; start < excerpt.length;) {
      if (range === ranges.length) return false;
      const lf = excerpt.indexOf('\n', start), end = lf < 0 ? excerpt.length : lf + 1;
      const copy = excerpt.slice(start, end), previous = copies.get(line);
      if (previous !== undefined && previous !== copy) return false;
      // An unterminated copy is the last physical line, in either observation order.
      if ((observed.eof !== null && line > observed.eof) || (lf < 0 && line < observed.highest)) return false;
      if (lf < 0) observed.eof = line;
      observed.highest = Math.max(observed.highest, line);
      copies.set(line, copy);
      if (range === context.length) {
        if (primaryTitles.has(line) && primaryTitles.get(line) !== sectionTitle) return false;
        primaryTitles.set(line, sectionTitle);
      }
      start = end;
      if (line < ranges[range]!.end) line++;
      else line = ranges[++range]?.start ?? 0;
    }
    return range === ranges.length;
  };
}
// Each persisted table has its own ID namespace. Citation labels belong to one
// answer; document and chunk identities can legitimately recur across answers.
export function coherentHistory(turns: readonly ReceivedTurn[], appended: readonly HistoryRow[]): boolean {
  const requests = new Set<string>(), messages = new Set<string>(), answers = new Set<string>();
  const blocks = new Set<string>(), excerpts = new Set<string>();
  const acceptContent = excerptContentCheck(), acceptLines = receiptLineCheck();
  const documentByChunk = new Map<string, string>();
  // A revision pins the source file, but not its citation labels or excerpt row IDs.
  const hashByRevisionChunk = new Map<string, string>(), fileByRevisionDocument = new Map<string, SourceExcerpt>();
  const documentByRevisionPath = new Map<string, string>();
  const prior = new Map<string, HistoryRow>();
  // One catalog has one revision, one document list and one definition of each project.
  const catalogs = new Map<string, { revision: string; all: Set<string> | null; seen: Set<string>; projects: Map<string, string> }>();
  function fresh(ids: Set<string>, id: string) {
    if (ids.has(id)) return false;
    ids.add(id); return true;
  }
  function accept(row: HistoryRow) {
    const { requestId, messageId, submittedScope, result, retryOfRequestId } = row;
    if (retryOfRequestId !== undefined) {
      const origin = prior.get(retryOfRequestId);
      if (!origin || !isRetryableFailure(origin.result) || origin.question !== row.question || jcs(origin.submittedScope) !== jcs(submittedScope)) return false;
    }
    prior.set(requestId, row);
    if (!fresh(requests, requestId) || !fresh(messages, messageId)) return false;
    const { catalogRevision, catalogHash, eligibleDocumentIds, mode, resources } = submittedScope;
    const known = catalogs.get(catalogHash) ?? { revision: catalogRevision, all: null, seen: new Set<string>(), projects: new Map<string, string>() };
    catalogs.set(catalogHash, known);
    for (const id of eligibleDocumentIds) known.seen.add(id);
    if (mode === 'global_public') known.all ??= new Set(eligibleDocumentIds);
    if (known.revision !== catalogRevision || (known.all && (known.seen.size !== known.all.size || (mode === 'global_public' && known.all.size !== eligibleDocumentIds.length)))) return false;
    for (const project of resources) {
      const definition = jcs(project);
      if ((known.projects.get(project.resourceId) ?? definition) !== definition) return false;
      known.projects.set(project.resourceId, definition);
    }
    return !result || (fresh(answers, result.answerId) && result.blocks.every(b => fresh(blocks, b.blockId)) &&
      result.sourceExcerpts.every(source => {
        if (!fresh(excerpts, source.sourceExcerptId)) return false;
        const owner = documentByChunk.get(source.sourceChunkId);
        if (owner !== undefined && owner !== source.documentId) return false;
        documentByChunk.set(source.sourceChunkId, source.documentId);
        // Revisions are hex, so the first colon unambiguously separates the key parts.
        const atRevision = (id: string) => `${source.sourceRevision}:${id}`;
        const chunk = atRevision(source.sourceChunkId), doc = atRevision(source.documentId), path = atRevision(source.sourcePath);
        const hash = hashByRevisionChunk.get(chunk), file = fileByRevisionDocument.get(doc), pathOwner = documentByRevisionPath.get(path);
        if ((hash !== undefined && hash !== source.contentHash) || (file && (file.sourcePath !== source.sourcePath || file.sourceTitle !== source.sourceTitle)) ||
            (pathOwner !== undefined && pathOwner !== source.documentId)) return false;
        hashByRevisionChunk.set(chunk, source.contentHash); fileByRevisionDocument.set(doc, source); documentByRevisionPath.set(path, source.documentId);
        return acceptLines(source) && acceptContent(source);
      }));
  }
  return turns.every(({ question, result }) => accept({ ...result, question, result })) && appended.every(accept);
}
