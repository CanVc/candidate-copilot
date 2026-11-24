import { beforeCutoff, DEFAULT_ATTEMPT_TIMING, startAttemptTimer } from '../../src/shared/attempt-timing';
import type { CreatedConversation } from '../../src/shared/conversation';
import { coherentHistory, completedTurns, type Attempt, type Block, type ReceivedTurn, type Rejection, type Submission, type TranscriptRow, type Recovery } from './composer-state';
import { countQuestionCharacters, type CatalogIdentity, type SubmittedScope } from '../../src/shared/conversation-admission';
import { validateConversationResult, type ConversationResult } from '../../src/shared/conversation-result';
import { fullRevision, jcs, publicString, stringSet } from '../../src/shared/public-catalog';
import { isHealthResponse } from '../../src/shared/health';
import { messageTransportWaitMs } from './message-transport';

const path = '/api/conversations';
const clock = { now: () => new Date() };
// Use elapsed milliseconds throughout verification. The Date adapter only
// supplies the numeric clock expected by beforeCutoff; it is not a civil date.
export const verificationNow = () => Math.floor(performance.now());
const verificationClock = { now: () => new Date(verificationNow()) };
const shortWait = 4500;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function credentials(value: unknown): value is CreatedConversation {
  return object(value) && Object.keys(value).length === 2 && typeof value.conversationId === 'string' &&
    uuid.test(value.conversationId) && typeof value.sessionToken === 'string' && /^[0-9a-f]{64}$/.test(value.sessionToken);
}
async function json(url: string, init: RequestInit, lifecycle: AbortSignal, wait = shortWait, verificationEnd?: number) {
  // A stalled body counts against the same deadline as headers. Do not follow
  // redirects or let a late creation receipt release the suggested question.
  const readClock = verificationEnd === undefined ? clock : verificationClock;
  const end = Math.min(readClock.now().getTime() + wait, verificationEnd ?? Infinity);
  return beforeCutoff(readClock, startAttemptTimer, end, async ({ signal }) => {
    const options = { ...init, mode: 'same-origin', redirect: 'error', credentials: 'omit', cache: 'no-store', signal } as const;
    const response = await fetch(url, options);
    return { status: response.status, headers: response.headers, body: await response.json() as unknown };
  }, lifecycle);
}
type OpeningSlot = { current: AbortController | null };
export function endOpening(slot: OpeningSlot) {
  const owner = slot.current;
  slot.current = null;
  owner?.abort();
}
// Cancellation bounds the wait; only the current owner may apply its receipt.
export async function receiveOpening<T>(slot: OpeningSlot, owner: AbortController, receipt: Promise<T>, apply: (value: T) => void | Promise<void>) {
  const value = await receipt;
  if (slot.current === owner && !owner.signal.aborted) await apply(value);
}
type Creation = { kind: 'created'; access: CreatedConversation } | { kind: 'limited'; resume: string } | { kind: 'uncertain' } | { kind: 'rejected' };
export async function createEntry(signal: AbortSignal): Promise<Creation> {
  try {
    const { status, headers, body } = await json(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, signal);
    if (status === 201 && credentials(body)) return { kind: 'created', access: body };
    if (object(body) && ((status === 403 && body.error === 'creation_origin_rejected') ||
        (status === 415 && body.error === 'creation_content_type_rejected') ||
        (status === 400 && body.error === 'creation_body_rejected') ||
        (status === 413 && body.error === 'creation_body_too_large'))) return { kind: 'rejected' };
    const retry = headers.get('Retry-After');
    if (status === 429 && object(body) && body.error === 'rate_limited' && retry) {
      const date = new Date(retry);
      if (Number.isFinite(date.getTime()) && date.toUTCString() === retry) return { kind: 'limited', resume: date.toISOString() };
    }
  } catch { /* Creation may already have committed. */ }
  return { kind: 'uncertain' };
}
const auth = (access: CreatedConversation) => ({ Authorization: `Bearer ${access.sessionToken}` });
function exact(value: Record<string, unknown>, keys: string[]) {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function validDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
function processor(value: Record<string, unknown>, keys: string[]): Block | null {
  if (exact(value, keys)) return { kind: 'processor' };
  if (exact(value, [...keys, 'resumeAt']) && validDate(value.resumeAt)) return { kind: 'processor', resumeAt: value.resumeAt };
  return null;
}
const denied = (status: number, body: unknown) => status === 401 && object(body) && exact(body, ['error']) && body.error === 'conversation_unavailable';
function globalScope(value: unknown): value is SubmittedScope {
  return object(value) && exact(value, ['version', 'mode', 'catalogRevision', 'catalogHash', 'resources', 'eligibleDocumentIds']) &&
    value.version === 1 && value.mode === 'global_public' && !!fullRevision(value.catalogRevision) &&
    typeof value.catalogHash === 'string' && /^[a-f0-9]{64}$/.test(value.catalogHash) &&
    Array.isArray(value.resources) && !value.resources.length && Array.isArray(value.eligibleDocumentIds) &&
    value.eligibleDocumentIds.length > 0 && jcs(stringSet(value.eligibleDocumentIds)) === jcs(value.eligibleDocumentIds);
}
function suffixRow(value: unknown): TranscriptRow {
  const keys = ['messageId', 'requestId', 'question', 'createdAt', 'submittedScope', 'status'];
  if (!object(value) || !exact(value, value.status === 'completed' ? [...keys, 'result'] : keys) ||
      !validDate(value.createdAt) || !globalScope(value.submittedScope)) throw new Error('Invalid transcript row');
  const row = { createdAt: value.createdAt, requestId: publicString(value.requestId), messageId: publicString(value.messageId), question: publicString(value.question),
    submittedScope: value.submittedScope };
  if (value.status === 'interrupted' || value.status === 'in_progress') return { ...row, status: value.status };
  if (value.status !== 'completed') throw new Error('Invalid transcript status');
  const result = value.result as ConversationResult;
  validateConversationResult(result);
  if (result.requestId !== row.requestId || result.messageId !== row.messageId || jcs(result.submittedScope) !== jcs(row.submittedScope)) {
    throw new Error('Inconsistent transcript result');
  }
  return { ...row, status: value.status, result };
}
function idleAuthority(admission: Record<string, unknown>, count: number): Block | { kind: 'ready' } | null {
  if (admission.available === true && exact(admission, ['available'])) return { kind: 'ready' };
  if (admission.available !== false) return null;
  if (admission.reason === 'processing_unavailable') return processor(admission, ['available', 'reason']);
  if (!exact(admission, ['available', 'reason'])) return null;
  if (admission.reason === 'scope_unavailable') return { kind: 'scope' };
  if (admission.reason === 'turn_limit_reached' && count > 0) return { kind: 'limit' };
  return null;
}
type ReadAuthority = Block | { kind: 'ready' };
type AdmissionRead = { authority: ReadAuthority; confirmedTurns?: ReceivedTurn[]; observed?: TranscriptRow[]; refusalEvidence?: never } |
  { authority: { kind: 'unverified'; refusalContradicted: true }; refusalEvidence: TranscriptRow[]; confirmedTurns?: never; observed?: never };
const unverified = { authority: { kind: 'unverified' } } as const;

// A transcript is ordered by message ordinal, not acquisition time. With explicit
// recovery a single live owner may precede a later interrupted or terminal row.
async function projection(access: CreatedConversation, turns: readonly ReceivedTurn[], observed: readonly TranscriptRow[], signal: AbortSignal, catalogs: readonly CatalogIdentity[], deadline?: number) {
  const { status, body } = await json(`${path}/${access.conversationId}`, { headers: auth(access) }, signal, shortWait, deadline);
  if (denied(status, body)) return 'access';
  if (status !== 200 || !object(body) || !exact(body, ['conversationId', 'transcript', 'admission', 'processing']) ||
      body.conversationId !== access.conversationId || !Array.isArray(body.transcript) || !object(body.processing) || !object(body.admission)) return null;
  const rows = body.transcript.map(suffixRow), { processing, admission } = body;
  if (!coherentHistory([], rows) || rows.some(row => !agreesWithCatalogs(row.submittedScope, catalogs))) return null;
  const active = rows.filter(r => r.status === 'in_progress');
  const authority = processing.status === 'idle' && exact(processing, ['status']) && !active.length ? idleAuthority(admission, rows.length) :
    active.length === 1 && processing.status === 'in_progress' && exact(processing, ['status', 'requestId']) &&
    processing.requestId === active[0]!.requestId && admission.available === false && admission.reason === 'conversation_busy' &&
    exact(admission, ['available', 'reason']) ? { kind: 'busy' } as const : null;
  if (!authority) return null;
  for (const [i, old] of observed.entries()) {
    const row = rows[i];
    if (!row || row.requestId !== old.requestId || row.messageId !== old.messageId || row.question !== old.question || row.createdAt !== old.createdAt ||
        jcs(old.submittedScope) !== jcs(row.submittedScope) || (old.result && (!row.result || jcs(old.result) !== jcs(row.result)))) return null;
  }
  // Locally received direct POSTs extend the previously observed prefix.
  const positions = new Map(observed.map((row, i) => [row.requestId, i]));
  let known = observed.length;
  const confirmedTurns: ReceivedTurn[] = [];
  for (const turn of turns) {
    const row = rows[positions.get(turn.result.requestId) ?? known++];
    if (!row?.result || row.question !== turn.question || (turn.createdAt !== undefined && row.createdAt !== turn.createdAt) || jcs(row.result) !== jcs(turn.result)) return null;
    confirmedTurns.push(turn.createdAt === undefined ? { ...turn, createdAt: row.createdAt } : turn);
  }
  return { authority, rows, known, confirmedTurns };
}
// Direct admission reads treat a coherent but unknown suffix as evidence only.
export async function readAdmission(access: CreatedConversation, turns: readonly ReceivedTurn[], signal: AbortSignal, { fresh, refused, observed = [], catalogs = [] }: { fresh?: boolean; refused?: Attempt; observed?: TranscriptRow[]; catalogs?: readonly CatalogIdentity[] } = {}): Promise<AdmissionRead> {
  try {
    const view = await projection(access, turns, observed, signal, catalogs);
    if (view === 'access') return { authority: { kind: 'access' } };
    if (!view || (fresh && view.rows.length)) return unverified;
    const { authority, confirmedTurns } = view, suffix = view.rows.slice(view.known);
    if (!suffix.length) return observed.length ? { authority, observed: view.rows, confirmedTurns: completedTurns(view.rows) } : { authority, confirmedTurns };
    // A coherent suffix is evidence, never local history or permission to send.
    const disputed = suffix.find(row => row.requestId === refused?.body.requestId);
    if (disputed && refused) {
      const { question, selection } = refused.body;
      if (refused.conversationId === access.conversationId && disputed.question === question &&
          disputed.submittedScope.catalogRevision === selection.catalogRevision && disputed.submittedScope.catalogHash === selection.catalogHash) {
        return { authority: { kind: 'unverified', refusalContradicted: true }, refusalEvidence: view.rows };
      }
      return unverified;
    }
    return authority.kind === 'ready' ? unverified : { authority, confirmedTurns };
  } catch { /* No authority to enable another send. */ }
  return unverified;
}
export async function initialScope(access: CreatedConversation, signal: AbortSignal): Promise<CatalogIdentity | Block> {
  const { authority: admission } = await readAdmission(access, [], signal, { fresh: true });
  if (admission.kind !== 'ready') return admission;
  return currentCatalog(signal);
}
async function currentCatalog(signal: AbortSignal, deadline?: number): Promise<CatalogIdentity | Block> {
  try {
    const health = await json('/api/health', {}, signal, shortWait, deadline);
    if (health.status === 200 && isHealthResponse(health.body)) {
      const { catalogRevision, catalogHash } = health.body;
      return { catalogRevision, catalogHash };
    }
    if (health.status === 503 && object(health.body) && exact(health.body, ['status']) && health.body.status === 'unavailable') return { kind: 'scope' };
  } catch { /* No verified global scope. */ }
  return { kind: 'unverified' };
}
type Verified = { kind: 'access' } |
  { kind: 'unavailable'; comparisonRows?: TranscriptRow[]; catalog?: CatalogIdentity } |
  { kind: 'verified'; rows: TranscriptRow[]; authority: ReadAuthority; recovery: Recovery | null; catalog?: CatalogIdentity };
export type ComparisonEvidence = { rows: TranscriptRow[] } | { catalog: CatalogIdentity };
async function originalProjection(access: CreatedConversation, attempt: Attempt, turns: readonly ReceivedTurn[], observed: readonly TranscriptRow[], signal: AbortSignal, catalogs: readonly CatalogIdentity[], deadline: number, receipt?: ReceivedTurn) {
  if (access.conversationId !== attempt.conversationId || signal.aborted || verificationNow() >= deadline) return null;
  const view = await projection(access, turns, observed, signal, catalogs, deadline);
  if (signal.aborted || verificationNow() >= deadline) return null;
  if (!view || view === 'access') return view;
  const row = view.rows.find(row => row.requestId === attempt.body.requestId);
  if (row && !matchesCapture(row, attempt)) return null;
  // A POST receipt has no ordinal; a conflicting projection cannot extend the prefix.
  if (receipt && (!row?.result || row.question !== receipt.question || jcs(row.result) !== jcs(receipt.result))) return null;
  return { ...view, row };
}

export async function verifyAttempt(access: CreatedConversation, attempt: Attempt, turns: readonly ReceivedTurn[], observed: readonly TranscriptRow[], signal: AbortSignal, receipt?: ReceivedTurn, catalogs: readonly CatalogIdentity[] = [], deadline = Infinity, onComparison?: (evidence: ComparisonEvidence) => void): Promise<Verified> {
  let comparisonRows: TranscriptRow[] | undefined, catalog: CatalogIdentity | undefined;
  const unavailable = (): Verified => ({ kind: 'unavailable', ...(comparisonRows && { comparisonRows }), ...(catalog && { catalog }) });
  try {
    const { selection } = attempt.body;
    const read = async (prefix: readonly TranscriptRow[], attestations: readonly CatalogIdentity[]) => {
      const view = await originalProjection(access, attempt, turns, prefix, signal, attestations, deadline, receipt);
      if (signal.aborted || verificationNow() >= deadline) return null;
      if (!view || view === 'access') return view;
      comparisonRows = view.rows;
      // Keep evidence at validation time, independent of whether the gesture
      // can use the eventual projection as authority.
      onComparison?.({ rows: comparisonRows });
      return view;
    };
    const view = await read(observed, catalogs);
    if (view === 'access') return { kind: 'access' };
    if (!view) return unavailable();
    const { rows, authority, row } = view;
    if (row || authority.kind !== 'ready') return { kind: 'verified', rows, authority, recovery: knownRecovery(row, authority) };

    const health = await currentCatalog(signal, deadline);
    if (signal.aborted || verificationNow() >= deadline) return unavailable();
    if ('kind' in health) return health.kind === 'scope' ? { kind: 'verified', rows, authority: health, recovery: { kind: 'blocked' } } : unavailable();
    if (!agreesWithCatalogs(health, [...catalogs, selection, ...rows.map(r => r.submittedScope)])) return unavailable();
    catalog = health;
    onComparison?.({ catalog });
    if (catalog.catalogHash === selection.catalogHash) {
      return { kind: 'verified', rows, authority, recovery: { kind: 'absent' }, catalog };
    }
    // Old-catalog admission can have happened after the first GET. Recheck the
    // intact prefix before inferring stale absence. If admitted, classify the
    // original using the same rules as on the first GET; neither read writes.
    const latest = await read(rows, [...catalogs, catalog]);
    if (latest === 'access') return { kind: 'access' };
    if (!latest) return unavailable();
    return { kind: 'verified', rows: latest.rows, authority: latest.authority, catalog,
      recovery: !latest.row && latest.authority.kind === 'ready' ? { kind: 'stale', catalog } : knownRecovery(latest.row, latest.authority) };
  } catch { return unavailable(); }
}
export const abandonmentDeadline = () => verificationNow() + shortWait;

// Consent authorizes one authenticated GET, not health, a recovery POST or a
// reservation. Only a coherent snapshot with no original and no live owner
// permits abandonment; normal admission authority still applies afterwards.
export async function revalidateAbandonment(access: CreatedConversation, attempt: Attempt, turns: readonly ReceivedTurn[], observed: readonly TranscriptRow[], signal: AbortSignal, catalogs: readonly CatalogIdentity[], deadline: number): Promise<Verified> {
  try {
    const view = await originalProjection(access, attempt, turns, observed, signal, catalogs, deadline);
    if (signal.aborted || verificationNow() >= deadline) return { kind: 'unavailable' };
    if (view === 'access') return { kind: 'access' };
    if (view) {
      const { rows, authority, row } = view;
      const recovery = !row && authority.kind !== 'busy' ? { kind: 'absent' } as const : knownRecovery(row, authority);
      return { kind: 'verified', rows, authority, recovery };
    }
  } catch { /* Keep the original on an unverifiable read. */ }
  return { kind: 'unavailable' };
}

function matchesCapture(row: TranscriptRow, { body }: Attempt) {
  return row.requestId === body.requestId && row.question === body.question &&
    row.submittedScope.catalogHash === body.selection.catalogHash && row.submittedScope.catalogRevision === body.selection.catalogRevision;
}
function knownRecovery(row: TranscriptRow | undefined, authority: ReadAuthority): Recovery | null {
  if (row?.result) return null;
  if (authority.kind === 'busy') return { kind: row?.status === 'in_progress' ? 'active' : 'blocked' };
  return { kind: row && (authority.kind === 'ready' || authority.kind === 'limit') ? 'interrupted' : 'blocked' };
}
// One 39 s budget, starting with the gesture, irrespective of how many
// preliminary reads it takes to find the active row. Not the POST receipt budget.
const observationDelay = DEFAULT_ATTEMPT_TIMING.attemptMs;
export const verificationDeadline = () => verificationNow() + observationDelay + 2 * shortWait;
export const finalReadDeadline = (activationDeadline: number, observedAt: number) =>
  Math.min(activationDeadline, observedAt + observationDelay + shortWait);

// One detached observation, never a scheduler for writes. Leave time for
// a read after the full delay, and check the cutoff even after a late wake.
export async function finalObservation(signal: AbortSignal, owns: () => boolean, read: (signal: AbortSignal) => Promise<Verified>, observedAt: number, deadline: number): Promise<Verified> {
  const readAt = observedAt + observationDelay;
  if (!owns() || readAt >= deadline) return { kind: 'unavailable' };
  try {
    return await beforeCutoff(verificationClock, startAttemptTimer, deadline, async controls => {
      const wait = readAt - verificationNow();
      if (wait > 0) await new Promise<void>(resolve => {
        const finish = () => { cancel(); controls.signal.removeEventListener('abort', finish); resolve(); };
        const cancel = startAttemptTimer(finish, wait);
        controls.signal.addEventListener('abort', finish, { once: true });
      });
      controls.check();
      if (!owns()) return { kind: 'unavailable' } as const;
      return read(controls.signal);
    }, signal);
  } catch { return { kind: 'unavailable' }; }
}
function agreesWithCatalogs(candidate: CatalogIdentity, attested: readonly CatalogIdentity[]) {
  return attested.every(known => known.catalogHash !== candidate.catalogHash || known.catalogRevision === candidate.catalogRevision);
}
function rejection(status: number, body: Record<string, unknown>, { selection: submitted, question }: Attempt['body'], confirmedScopes: readonly CatalogIdentity[]): Rejection | null {
  const error = body.error;
  if (!object(error) || !publicString(error.message) || error.retryable !== false || error.retryMode !== 'none') return null;
  const keys = ['code', 'message', 'retryable', 'retryMode'];
  if (status === 409 && error.code === 'catalog_stale' && exact(error, keys) &&
      exact(body, ['requestId', 'error', 'catalogRevision', 'catalogHash']) && typeof body.catalogRevision === 'string' &&
      (body.catalogRevision !== submitted.catalogRevision || body.catalogHash !== submitted.catalogHash) &&
      /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(body.catalogRevision) && typeof body.catalogHash === 'string' && /^[a-f0-9]{64}$/.test(body.catalogHash)) {
    // A claimed selection alone is not a confirmed publication.
    return agreesWithCatalogs({ catalogHash: body.catalogHash, catalogRevision: body.catalogRevision }, confirmedScopes) ? { kind: 'stale' } : null;
  }
  if (!exact(body, ['requestId', 'error'])) return null;
  if (status === 503 && error.code === 'provider_unavailable') return processor(error, keys);
  if (!exact(error, keys)) return null;
  if (status === 409 && error.code === 'scope_unavailable') return { kind: 'scope' };
  if (status === 409 && error.code === 'conversation_busy') return { kind: 'busy' };
  if (status === 429 && error.code === 'turn_limit_reached') return { kind: 'limit' };
  // A claimed direct question is nonblank and valid. Every configured length limit is at least one code point.
  if (status === 400 && error.code === 'invalid_request' && countQuestionCharacters(question) > 1) return { kind: 'invalid' };
  // invalid_scope and invalid_retry cannot describe this frozen direct-global envelope.
  return null;
}
export async function submitAttempt(access: CreatedConversation, attempt: Attempt, turns: readonly ReceivedTurn[], signal: AbortSignal, action: 'direct' | 'submit' | 'recover' = 'direct', observed: readonly TranscriptRow[] = [], catalogs: readonly CatalogIdentity[] = []): Promise<Submission> {
  const unknown = { kind: 'unknown' } as const;
  if (access.conversationId !== attempt.conversationId) return unknown;
  const { requestId, question, selection } = attempt.body;
  try {
    const { status, body } = await json(`${path}/${attempt.conversationId}/messages`, {
      method: 'POST', headers: { ...auth(access), 'Content-Type': 'application/json', ...(action === 'direct' ? {} : { 'X-Submission-Action': action }) }, body: JSON.stringify(attempt.body),
    }, signal, messageTransportWaitMs());
    // Access may have expired during finalization, after admission.
    if (denied(status, body)) return { kind: 'unknown', accessLost: true };
    if (!object(body) || body.requestId !== requestId) return unknown;
    if (status === 200) {
      const result = body as unknown as ConversationResult;
      validateConversationResult(result);
      if (result.submittedScope.catalogRevision !== selection.catalogRevision || result.submittedScope.catalogHash !== selection.catalogHash) return unknown;
      return { kind: 'saved', turn: { question, result } };
    }
    if (action !== 'direct' && status === 409 && exact(body, ['requestId', 'error']) && object(body.error) &&
        exact(body.error, ['code', 'message', 'retryable', 'retryMode']) && publicString(body.error.message) &&
        body.error.retryable === false && body.error.retryMode === 'none' && (body.error.code === 'request_conflict' || body.error.code === 'request_in_progress')) {
      // The authenticated read attested the immutable global identity we just sent.
      if (body.error.code === 'request_conflict' && action === 'recover' &&
          observed.some(row => row.status === 'interrupted' && matchesCapture(row, attempt))) return unknown;
      return { kind: 'conditionalDenial', reason: { kind: body.error.code === 'request_conflict' ? 'conflict' : 'inProgress' } };
    }
    const reason = rejection(status, body, attempt.body, [...catalogs, ...turns.map(t => t.result.submittedScope), ...observed.map(r => r.submittedScope)]);
    // An attested recovery of an admitted row cannot be refused as a first admission.
    if (reason && !(action === 'recover' && (reason.kind === 'stale' || reason.kind === 'limit' || reason.kind === 'invalid'))) return { kind: 'rejected', reason };
  } catch { /* A lost receipt is not a recorded failure. */ }
  return unknown;
}
