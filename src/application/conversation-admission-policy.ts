import { AdmissionRejected, countQuestionCharacters, type AdmissionLimits, type AdmissionState, type SubmittedScope } from '../shared/conversation-admission.ts';
import type { PublicPublication } from '../ports/ResourceCatalog.ts';
import { resolveRetryOrigin } from './conversation-context.ts';

export function checkQuestionLength(question: string, limits: AdmissionLimits) {
  if (!question.trim() || countQuestionCharacters(question) > limits.maxQuestionCharacters) throw new AdmissionRejected('invalid_request');
}

export function checkTurnLimit(state: AdmissionState, limits: AdmissionLimits) {
  if (state.messages.length >= limits.maxMessages) throw new AdmissionRejected('turn_limit_reached');
}

export function checkNewRetry(state: AdmissionState, requestId: string, retryOfRequestId: string, limits: AdmissionLimits) {
  const origin = resolveRetryOrigin(state, requestId, retryOfRequestId);
  if (!origin) throw new AdmissionRejected('invalid_retry');
  checkQuestionLength(origin.question, limits);
  checkTurnLimit(state, limits);
  return origin;
}

export function checkFrozenScope(scope: SubmittedScope | undefined, publication: PublicPublication | null | undefined) {
  if (!publication) throw new AdmissionRejected('scope_unavailable');
  if (scope?.eligibleDocumentIds.some(id => !publication.catalog.documents.some(d => d.documentId === id))) {
    throw new AdmissionRejected('scope_unavailable');
  }
  if (scope?.resources.some(({ resourceId, documentIds }) => {
    const current = publication.catalog.resources.find(r => r.resourceId === resourceId);
    return !current || documentIds.some(id => !current.documentIds.includes(id));
  })) throw new AdmissionRejected('scope_unavailable');
  if (!publication.catalog.documents.length) throw new AdmissionRejected('scope_unavailable');
  return publication;
}
