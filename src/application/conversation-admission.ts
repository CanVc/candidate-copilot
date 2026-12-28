import { confirmedProcessingOutage, type ProcessingAvailability } from '../ports/ProcessingAvailability.ts';
import type { Clock } from '../ports/Clock.ts';
import type { ConversationStore } from '../ports/ConversationStore.ts';
import type { ResourceCatalog } from '../ports/ResourceCatalog.ts';
import { ConversationUnavailable } from '../shared/conversation.ts';
import { AdmissionRejected, admissionLimits, assertNotClosed, freezeScope, normalizeSubmission, sameIdentity, type AdmissionLimits, type AdmissionOutcome, type AdmittedMessage, type SubmittedScope } from '../shared/conversation-admission.ts';
import { checkFrozenScope, checkNewRetry, checkQuestionLength, checkTurnLimit } from './conversation-admission-policy.ts';
import { authenticateConversation, CONVERSATION_RETENTION_MS } from './conversations.ts';

// Internal service only: acquisition is not a canonical HTTP result. Recovery
// requires an explicit caller action, never a read or an automatic retry.
// 'obtain' is « Obtenir la réponse »: recover the saved request, else submit it.
export async function admitConversationQuestion(
  store: ConversationStore, catalog: ResourceCatalog, clock: Clock,
  conversationId: string, authorization: string | undefined, body: unknown,
  action: 'submit' | 'recover' | 'obtain', configuration: Partial<AdmissionLimits> = {},
  availability?: ProcessingAvailability,
  observeReceipt: (admit: (check?: () => void) => Promise<AdmissionOutcome>) => Promise<AdmissionOutcome> = admit => admit(),
): Promise<AdmissionOutcome> {
  const tokenHash = await authenticateConversation(store, clock, conversationId, authorization);
  try {
    const limits = admissionLimits(configuration);
    const { requestId, identity } = normalizeSubmission(body);
    const readSavedState = async () => {
      const createdAfter = new Date(clock.now().getTime() - CONVERSATION_RETENTION_MS).toISOString();
      const state = await store.readAdmissionState(conversationId, tokenHash, createdAfter);
      if (!state) throw new ConversationUnavailable();
      assertNotClosed(state, requestId);
      const saved = state.messages.find((message) => message.requestId === requestId);
      if (saved && !sameIdentity(saved.submissionIdentity, identity)) throw new AdmissionRejected('request_conflict');
      if (!saved?.result && state.lease && state.lease.until > clock.now().getTime()) throw new AdmissionRejected(state.lease.requestId === requestId ? 'request_in_progress' : 'conversation_busy');
      return { state, saved };
    };
    const rejectAfterLookup = async (rejection: AdmissionRejected): Promise<AdmissionOutcome> => {
      // A competing admission may have committed during the publication read.
      // Recheck saved precedence once; never retry processing or remap its scope.
      const { state, saved } = await readSavedState();
      if (saved?.result) return { status: 'completed', message: saved };
      if (saved && action === 'submit') return { status: 'interrupted', message: saved };
      if (rejection.code === 'provider_unavailable' && !saved && state.messages.length >= limits.maxMessages) throw new AdmissionRejected('turn_limit_reached');
      throw rejection;
    };
    const { state, saved } = await readSavedState();
    if (saved?.result) return { status: 'completed', message: saved };
    const recover = action === 'recover' || (action === 'obtain' && !!saved);
    if (saved && !recover) return { status: 'interrupted', message: saved };
    let origin: AdmittedMessage | undefined;
    if (!saved) {
      if (action === 'recover') throw new AdmissionRejected('invalid_request');
      if (identity.kind === 'retry') origin = checkNewRetry(state, requestId, identity.retryOfRequestId, limits);
      else {
        checkQuestionLength(identity.question, limits);
        checkTurnLimit(state, limits);
      }
    }
    // A failed or invalid publication read proves nothing: never a refusal that closes.
    const read = catalog.readProcessingSnapshot ? await catalog.readProcessingSnapshot()
      : await catalog.readSnapshot().then(publication => publication ? { kind: 'available' as const, publication } : { kind: 'unavailable' as const });
    if (read.kind === 'dependency_failure') return await rejectAfterLookup(new AdmissionRejected('result_unavailable'));
    const snapshot = read.kind === 'available' ? read.publication : null;
    const currentCatalog = snapshot && { catalogRevision: snapshot.catalogRevision, catalogHash: snapshot.catalogHash };
    const frozenScope = (saved ?? origin)?.submittedScope;
    let publication;
    try { publication = checkFrozenScope(frozenScope, snapshot); }
    catch (error) {
      if (!(error instanceof AdmissionRejected)) throw error;
      return await rejectAfterLookup(error);
    }
    if (!frozenScope && identity.kind === 'direct' && (identity.catalogRevision !== publication.catalogRevision || identity.catalogHash !== publication.catalogHash)) {
      return await rejectAfterLookup(new AdmissionRejected('catalog_stale', currentCatalog ?? undefined));
    }
    let scope: SubmittedScope | undefined;
    if (!frozenScope && identity.kind === 'direct') {
      try { scope = freezeScope(publication, identity.resourceIds); }
      catch (error) {
        if (!(error instanceof AdmissionRejected)) throw error;
        return await rejectAfterLookup(error);
      }
    }
    const outage = confirmedProcessingOutage(availability, clock.now().getTime());
    if (outage) return await rejectAfterLookup(new AdmissionRejected('provider_unavailable', undefined, outage.resumeAt));
    return await observeReceipt(check => store.admit({ conversationId, sessionTokenHash: tokenHash, requestId, identity,
      messageId: crypto.randomUUID(), attemptId: crypto.randomUUID(), recover, limits, publication, ...(scope && { scope }),
      ...(origin && { retryOriginMessageId: origin.messageId }) }, check));
  } catch (error) {
    if (error instanceof ConversationUnavailable || error instanceof AdmissionRejected) throw error;
    throw new AdmissionRejected('result_unavailable');
  }
}
