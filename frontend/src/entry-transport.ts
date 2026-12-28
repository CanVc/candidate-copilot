import { beforeCutoff, startAttemptTimer } from '../../src/shared/attempt-timing';
import type { CreatedConversation } from '../../src/shared/conversation';
import { capturedQuestion, isRetry, matchesAttemptResult, type Attempt, type Block, type ProjectCatalog, type Rejection, type Submission, type TranscriptRow, type View } from './composer-state';
import { countQuestionCharacters, validateSubmittedScope, type CatalogIdentity, type SubmittedScope } from '../../src/shared/conversation-admission';
import { validateConversationResult, type ConversationResult } from '../../src/shared/conversation-result';
import { catalogAssetPath, jcs, normalizeCatalog, publicString } from '../../src/shared/public-catalog';
import { isHealthResponse } from '../../src/shared/health';
import { messageTransportWaitMs } from './message-transport';

const path = '/api/conversations';
const clock = { now: () => new Date() };
const shortWait = 4500;
// While the server reports a request in progress: one read every 3 s, for at most 45 s.
export const observationIntervalMs = 3000;
export const observationWindowMs = 45_000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function credentials(value: unknown): value is CreatedConversation {
  return object(value) && Object.keys(value).length === 2 && typeof value.conversationId === 'string' &&
    uuid.test(value.conversationId) && typeof value.sessionToken === 'string' && /^[0-9a-f]{64}$/.test(value.sessionToken);
}
async function json(url: string, init: RequestInit, lifecycle: AbortSignal, wait = shortWait) {
  // A stalled body counts against the same deadline as headers. Do not follow
  // redirects or let a late creation receipt release the suggested question.
  return beforeCutoff(clock, startAttemptTimer, Date.now() + wait, async ({ signal }) => {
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
export function exact(value: Record<string, unknown>, keys: string[]) {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
export function validDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
function processor(value: Record<string, unknown>, keys: string[]): Block | null {
  if (exact(value, keys)) return { kind: 'processor' };
  if (exact(value, [...keys, 'resumeAt']) && validDate(value.resumeAt)) return { kind: 'processor', resumeAt: value.resumeAt };
  return null;
}
const denied = (status: number, body: unknown) => status === 401 && object(body) && exact(body, ['error']) && body.error === 'conversation_unavailable';
export function submittedScope(value: unknown): value is SubmittedScope {
  try { validateSubmittedScope(value); return true; } catch { return false; }
}
function transcriptRow(value: unknown): TranscriptRow {
  const keys = ['messageId', 'requestId', 'question', 'createdAt', 'submittedScope', 'status'];
  if (!object(value)) throw new Error('Invalid transcript row');
  const retryOfRequestId = Object.hasOwn(value, 'retryOfRequestId') ? publicString(value.retryOfRequestId) : undefined;
  if (!exact(value, [...keys, ...(value.status === 'completed' ? ['result'] : []), ...(retryOfRequestId === undefined ? [] : ['retryOfRequestId'])]) ||
      !validDate(value.createdAt) || !submittedScope(value.submittedScope)) throw new Error('Invalid transcript row');
  const row = { createdAt: value.createdAt, requestId: publicString(value.requestId), messageId: publicString(value.messageId), question: publicString(value.question),
    submittedScope: value.submittedScope, ...(retryOfRequestId === undefined ? {} : { retryOfRequestId }) };
  if (value.status === 'interrupted' || value.status === 'in_progress') return { ...row, status: value.status };
  if (value.status !== 'completed') throw new Error('Invalid transcript status');
  const result = value.result as ConversationResult;
  validateConversationResult(result);
  if (result.requestId !== row.requestId || result.messageId !== row.messageId || result.retryOfRequestId !== row.retryOfRequestId || jcs(result.submittedScope) !== jcs(row.submittedScope)) {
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
export type ConversationRead = { kind: 'access' } | { kind: 'unavailable' } | ({ kind: 'view' } & View);
// The single conversation read: one bounded, side-effect-free GET. The caller
// merges it into its state (mergeRead); a read never authorizes a POST by itself.
export async function readConversation(access: CreatedConversation, signal: AbortSignal): Promise<ConversationRead> {
  const unavailable = { kind: 'unavailable' } as const;
  try {
    const { status, body } = await json(`${path}/${access.conversationId}`, { headers: auth(access) }, signal);
    if (denied(status, body)) return { kind: 'access' };
    if (status !== 200 || !object(body) || !exact(body, ['conversationId', 'transcript', 'admission', 'processing']) ||
        body.conversationId !== access.conversationId || !Array.isArray(body.transcript) || !object(body.processing) || !object(body.admission)) return unavailable;
    const { processing, admission, transcript } = body;
    const rows = transcript.map(transcriptRow);
    const active = rows.filter(row => row.status === 'in_progress');
    const idle = processing.status === 'idle' && exact(processing, ['status']);
    const authority = idle && active.length === 0 ? idleAuthority(admission, rows.length) :
      active.length === 1 && processing.status === 'in_progress' && exact(processing, ['status', 'requestId']) &&
      processing.requestId === active[0]!.requestId && admission.available === false && admission.reason === 'conversation_busy' &&
      exact(admission, ['available', 'reason']) ? { kind: 'busy' } as const : null;
    return authority ? { kind: 'view', rows, authority } : unavailable;
  } catch { /* No authority to enable another send. */ }
  return unavailable;
}
// The current public catalog identity a new direct question is sent under.
// An unauthenticated read with no business effect.
export async function currentCatalog(signal: AbortSignal): Promise<CatalogIdentity | Block> {
  try {
    const health = await json('/api/health', {}, signal);
    if (health.status === 200 && isHealthResponse(health.body)) {
      const { catalogRevision, catalogHash } = health.body;
      return { catalogRevision, catalogHash };
    }
    if (health.status === 503 && object(health.body) && health.body.status === 'unavailable') return { kind: 'scope' };
  } catch { /* No verified global scope. */ }
  return { kind: 'unverified' };
}
// The announced immutable list of projects: used only if its content has the announced
// identity. Null when it cannot be read or trusted.
export async function readProjects({ catalogRevision, catalogHash }: CatalogIdentity, signal: AbortSignal): Promise<ProjectCatalog | null> {
  try {
    const { status, body } = await json(catalogAssetPath(catalogHash), {}, signal);
    if (status !== 200 || !object(body) || !exact(body, ['catalogHash', 'payload']) || body.catalogHash !== catalogHash) return null;
    const payload = normalizeCatalog(body.payload), digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(jcs(payload)));
    if (payload.catalogRevision !== catalogRevision || Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('') !== catalogHash) return null;
    return { catalogHash, projects: payload.resources.map(({ resourceId, name, description }) => ({ resourceId, name, description })).sort((a, b) => a.name.localeCompare(b.name, 'fr')) };
  } catch { return null; }
}
const errorKeys = ['code', 'message', 'retryable', 'retryMode'];
// A refusal of a never-admitted request. Unrecognized shapes are not receipts.
function admissionRefusal(status: number, code: unknown, error: Record<string, unknown>, attempt: Attempt, keys = errorKeys): Rejection | null {
  if (status === 503 && code === 'provider_unavailable') return processor(error, keys);
  if (!exact(error, keys)) return null;
  if (status === 409 && code === 'scope_unavailable') return { kind: 'scope' };
  if (status === 409 && code === 'conversation_busy') return { kind: 'busy' };
  if (status === 429 && code === 'turn_limit_reached') return { kind: 'limit' };
  // A claimed question is nonblank and valid. Every configured length limit is at least one code point.
  if (status === 400 && code === 'invalid_request' && countQuestionCharacters(capturedQuestion(attempt)) > 1) return { kind: 'invalid' };
  if (status === 400 && code === 'invalid_retry' && isRetry(attempt)) return { kind: 'invalidRetry' };
  // Only an envelope naming projects can name an unknown one.
  if (status === 400 && code === 'invalid_scope' && !isRetry(attempt) && attempt.body.selection.resourceIds.length) return { kind: 'projects' };
  return null;
}
const closedStatus: Record<string, number> = { provider_unavailable: 503, scope_unavailable: 409, conversation_busy: 409, turn_limit_reached: 429,
  invalid_request: 400, invalid_retry: 400, catalog_stale: 409, invalid_scope: 400 };
function directStale(body: Record<string, unknown>, error: Record<string, unknown>, attempt: Attempt, known: readonly TranscriptRow[]): Rejection | null {
  if (isRetry(attempt) || !exact(error, errorKeys) || !exact(body, ['requestId', 'error', 'catalogRevision', 'catalogHash'])) return null;
  const submitted = attempt.body.selection, { catalogRevision, catalogHash } = body;
  if (typeof catalogRevision !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(catalogRevision) ||
      typeof catalogHash !== 'string' || !/^[a-f0-9]{64}$/.test(catalogHash) ||
      (catalogRevision === submitted.catalogRevision && catalogHash === submitted.catalogHash)) return null;
  // A claimed selection alone is not a confirmed publication. A saved scope is.
  const conflict = known.some(({ submittedScope }) => submittedScope.catalogHash === catalogHash && submittedScope.catalogRevision !== catalogRevision);
  return conflict ? null : { kind: 'stale' };
}
function refusal(status: number, body: Record<string, unknown>, attempt: Attempt, action: 'submit' | 'obtain', known: readonly TranscriptRow[]): Submission | null {
  const error = body.error;
  if (!object(error) || !publicString(error.message) || error.retryable !== false || error.retryMode !== 'none') return null;
  if (action === 'submit') {
    const reason = status === 409 && error.code === 'catalog_stale' ? directStale(body, error, attempt, known)
      : exact(body, ['requestId', 'error']) ? admissionRefusal(status, error.code, error, attempt) : null;
    return reason && { kind: 'rejected', reason };
  }
  if (!exact(body, ['requestId', 'error'])) return null;
  if (status === 409 && error.code === 'request_in_progress' && exact(error, errorKeys)) return { kind: 'inProgress' };
  // This identifier belongs to another body: this request can never be admitted under it.
  if (status === 409 && error.code === 'request_conflict' && exact(error, errorKeys)) return { kind: 'rejected', reason: { kind: 'unverified' } };
  if (status === 409 && error.code === 'request_closed' && typeof error.reason === 'string') {
    // Closed by the server: never admitted, and it never will be, whatever the reason.
    const keys = [...errorKeys, 'reason'], reason = error.reason;
    const known = reason === 'catalog_stale' ? (isRetry(attempt) || !exact(error, keys) ? null : { kind: 'stale' } as const)
      : admissionRefusal(closedStatus[reason] ?? 0, reason, error, attempt, keys);
    return { kind: 'rejected', reason: known ?? { kind: 'unverified' } };
  }
  // Any other refusal of « Obtenir la réponse » concerns a request admitted earlier.
  const reason = admissionRefusal(status, error.code, error, attempt);
  return reason && { kind: 'held', reason };
}
// 'submit' sends a new request once. 'obtain' is « Obtenir la réponse »: the
// server replays, reports in progress, recovers, admits or closes this exact envelope.
export async function submitAttempt(access: CreatedConversation, attempt: Attempt, signal: AbortSignal, action: 'submit' | 'obtain', known: readonly TranscriptRow[]): Promise<Submission> {
  const unknown = { kind: 'unknown' } as const;
  if (access.conversationId !== attempt.conversationId) return unknown;
  try {
    const { status, body } = await json(`${path}/${attempt.conversationId}/messages`, {
      method: 'POST', headers: { ...auth(access), 'Content-Type': 'application/json', ...(action === 'obtain' && { 'X-Submission-Action': 'obtain' }) },
      body: JSON.stringify(attempt.body),
    }, signal, messageTransportWaitMs());
    // Access may have expired during finalization, after admission.
    if (denied(status, body)) return { kind: 'unknown', accessLost: true };
    if (!object(body) || body.requestId !== attempt.body.requestId) return unknown;
    if (status === 200) {
      const result = body as unknown as ConversationResult;
      validateConversationResult(result);
      if (!matchesAttemptResult(attempt, result)) return unknown;
      return { kind: 'saved', turn: { question: capturedQuestion(attempt), result } };
    }
    return refusal(status, body, attempt, action, known) ?? unknown;
  } catch { /* A lost receipt is not a recorded failure. */ }
  return unknown;
}
