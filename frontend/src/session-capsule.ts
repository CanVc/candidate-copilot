import { credentials, exact, object, submittedScope, validDate } from './entry-transport';
import { jcs, publicString, stringSet } from '../../src/shared/public-catalog';
import type { Attempt, ChosenProject, ComposerState, DirectAttempt, Rejection } from './composer-state';
import { isReadingView, type ReadingView } from './reading-view';
import type { CreatedConversation } from '../../src/shared/conversation';

// What this tab keeps so that a reload continues its conversation: access, the
// exact pending request, one rejected question, the draft, the projects chosen for
// the next questions and where the visitor was reading (references only). Never an answer,
// an excerpt or the transcript: those are read again from the server.
export type Capsule = Pick<ComposerState, 'pending' | 'rejected' | 'text' | 'revision' | 'refusedLength' | 'selected'> & { access: CreatedConversation; view: ReadingView | null };
const version = 4;
const capsuleKey = 'candidate-copilot.conversation', departureKey = 'candidate-copilot.departure';

const hex = (value: unknown, length: RegExp): value is string => typeof value === 'string' && length.test(value);
const identifier = (value: unknown): value is string => { try { return !!publicString(value); } catch { return false; } };
const integer = (value: unknown, least: number): value is number => Number.isSafeInteger(value) && (value as number) >= least;
// Canonical, as claimed: anything else would not match the recorded question.
const projectIds = (value: unknown): value is string[] => { try { return Array.isArray(value) && jcs(stringSet(value)) === jcs(value); } catch { return false; } };
const chosenProjects = (value: unknown): value is ChosenProject[] => Array.isArray(value) &&
  value.every(project => object(project) && exact(project, ['resourceId', 'name']) && identifier(project.resourceId) && identifier(project.name)) &&
  new Set(value.map(project => project.resourceId)).size === value.length;
function decodeAttempt(value: unknown, conversationId: string): Attempt | null {
  if (!object(value) || value.conversationId !== conversationId || !object(value.body) || !identifier(value.body.requestId)) return null;
  const { body } = value, requestId = value.body.requestId;
  if (exact(value, ['conversationId', 'body', 'question', 'scope'])) {
    if (!exact(body, ['requestId', 'retryOfRequestId']) || !identifier(body.retryOfRequestId) || typeof value.question !== 'string' || !submittedScope(value.scope)) return null;
    return { conversationId, body: { requestId, retryOfRequestId: body.retryOfRequestId }, question: value.question, scope: value.scope };
  }
  const { selection } = body;
  const { projects } = value;
  if (!exact(value, ['conversationId', 'revision', 'body', ...(projects === undefined ? [] : ['projects'])]) || !integer(value.revision, -1) || !exact(body, ['requestId', 'question', 'selection']) ||
      typeof body.question !== 'string' || !object(selection) || !exact(selection, ['catalogRevision', 'catalogHash', 'resourceIds']) ||
      !hex(selection.catalogRevision, /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/) || !hex(selection.catalogHash, /^[a-f0-9]{64}$/) ||
      !projectIds(selection.resourceIds) || (projects !== undefined && !chosenProjects(projects)) ||
      jcs(projects?.map(project => project.resourceId) ?? []) !== jcs(selection.resourceIds)) return null;
  return { conversationId, revision: value.revision, ...(projects && { projects }), body: { requestId, question: body.question,
    selection: { catalogRevision: selection.catalogRevision, catalogHash: selection.catalogHash, resourceIds: selection.resourceIds } } };
}
const reasons: ReadonlyArray<unknown> = ['unverified', 'access', 'scope', 'stale', 'projects', 'busy', 'limit', 'processor', 'invalid'] satisfies Rejection['kind'][];
function decodeRejected(value: unknown, conversationId: string): { attempt: DirectAttempt; reason: Rejection } | null {
  if (!object(value) || !exact(value, ['attempt', 'reason']) || !object(value.reason) || !reasons.includes(value.reason.kind)) return null;
  const { reason } = value, attempt = decodeAttempt(value.attempt, conversationId);
  if (!attempt || 'question' in attempt) return null;
  if (!exact(reason, ['kind']) && !(reason.kind === 'processor' && exact(reason, ['kind', 'resumeAt']) && validDate(reason.resumeAt))) return null;
  return { attempt, reason: reason as Rejection };
}
export function encodeCapsule({ access, pending, rejected, text, revision, refusedLength, selected, view }: Capsule): string {
  return JSON.stringify({ version, access, pending, rejected, text, revision, refusedLength, selected, view });
}
// Anything unexpected in the conversation's state invalidates it all: never a partial one.
export function decodeCapsule(raw: string | null): Capsule | null {
  let value: unknown;
  try { value = JSON.parse(raw ?? 'null'); } catch { return null; }
  if (!object(value) || !exact(value, ['version', 'access', 'pending', 'rejected', 'text', 'revision', 'refusedLength', 'selected', 'view']) || value.version !== version ||
      !credentials(value.access) || typeof value.text !== 'string' || !integer(value.revision, 0) || (value.refusedLength !== null && !integer(value.refusedLength, 1)) || !chosenProjects(value.selected)) return null;
  const { access, text, revision, refusedLength, selected, view } = value;
  const pending = value.pending === null ? null : decodeAttempt(value.pending, access.conversationId);
  const rejected = value.rejected === null ? null : decodeRejected(value.rejected, access.conversationId);
  if ((value.pending !== null && !pending) || (value.rejected !== null && !rejected)) return null;
  return { access, pending, rejected, text, revision, refusedLength, selected, view: isReadingView(view) ? view : null }; // Losing the place never loses the conversation.
}

// A reload, and only a reload, continues the conversation. sessionStorage is also
// copied into duplicated, reopened, restored and opener-created tabs, so two
// independent signals are required:
//  - the browser reports a reload (reopened, restored and duplicated tabs report
//    back_forward in Chromium; opener-created tabs and new visits, navigate);
//  - the previous document recorded its own departure. A live tab that is being
//    duplicated has not, and a closed tab did so before this navigation began,
//    whereas a reloaded document only leaves once its replacement has started.
// The tolerance covers a second reload before the first one ran this code.
// Reloading while the service was unreachable leaves an error page, and Chromium
// then reports the successful reload as navigate. No signal separates it safely
// from a new visit replacing the next history entry: it starts fresh too.
const departureToleranceMs = 10_000;
export function continuesTab(type: string | undefined, departure: string | null, startedAt: number) {
  return type === 'reload' && departure !== null && /^\d+$/.test(departure) && Number(departure) >= startedAt - departureToleranceMs;
}
let stored = false; // The last write succeeded: a reload can rely on it.
export function clearCapsule() {
  stored = false;
  try { sessionStorage.removeItem(capsuleKey); } catch { /* Without a departure mark, it can never be used. */ }
}
// Synchronous, one key: written on every change and therefore before any POST.
export function saveCapsule(capsule: Capsule): boolean {
  try { sessionStorage.setItem(capsuleKey, encodeCapsule(capsule)); stored = true; }
  catch { clearCapsule(); } // An older copy would restore a state without its pending request.
  return stored;
}
// Wall-clock time: performance.now() falls behind it in a page left open or asleep.
export function markDeparture() {
  if (!stored) return;
  try { sessionStorage.setItem(departureKey, String(Date.now())); } catch { /* The reload will start fresh. */ }
}
let arrival: { capsule: Capsule | null; reloaded: boolean } | undefined;
// Once per document: the mark is consumed, and a new visit forgets everything.
export function arrive() {
  if (arrival) return arrival;
  arrival = { capsule: null, reloaded: false };
  try {
    const [navigation] = performance.getEntriesByType('navigation') as unknown as Array<{ type: string }>;
    arrival.reloaded = navigation?.type === 'reload';
    const departure = sessionStorage.getItem(departureKey);
    sessionStorage.removeItem(departureKey);
    if (continuesTab(navigation?.type, departure, Date.now() - performance.now())) arrival.capsule = decodeCapsule(sessionStorage.getItem(capsuleKey));
  } catch { /* Storage is unavailable: start fresh. */ }
  if (!arrival.capsule) clearCapsule();
  return arrival;
}
// This page no longer owns what the tab keeps: a newer visit does.
export function disownCapsule() { stored = false; }
// The browser brought this very page back (BFCache). Its conversation continues
// unless another visit replaced it in this tab meanwhile.
export function stillCurrent(conversationId: string) {
  if (!stored) return true; // Nothing was kept, so nothing could be replaced: the live page is the only owner.
  try {
    sessionStorage.removeItem(departureKey);
    return decodeCapsule(sessionStorage.getItem(capsuleKey))?.access.conversationId === conversationId;
  } catch { return true; }
}
