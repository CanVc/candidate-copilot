import { attemptTiming, beforeCutoff, startAttemptTimer, type AttemptTiming, type AttemptTimer } from '../shared/attempt-timing.ts';
import type { ProcessingAvailability } from '../ports/ProcessingAvailability.ts';
import { assertContextResetResult } from '../shared/professional-intent.ts';
import { contextFallbackLanguage, maskLateAnswers, resolveConversationContext } from './conversation-context.ts';
import type { Clock } from '../ports/Clock.ts';
import type { ConversationStore } from '../ports/ConversationStore.ts';
import type { ConversationProcessor } from '../ports/ConversationProcessor.ts';
import type { ResourceCatalog } from '../ports/ResourceCatalog.ts';
import { admissionLimits, AdmissionRejected, assertNotClosed, isClosingReason, normalizeSubmission, sameIdentity, type AdmissionLimits } from '../shared/conversation-admission.ts';
import { completeResult, controlledFailure, type ConversationResult } from '../shared/conversation-result.ts';
import { ConversationUnavailable } from '../shared/conversation.ts';
import { admitConversationQuestion } from './conversation-admission.ts';
import { authenticateConversation, CONVERSATION_RETENTION_MS } from './conversations.ts';

// 'obtain' is the explicit « Obtenir la réponse » gesture for one exact envelope:
// saved result → replay; same request live → request_in_progress; interrupted →
// recover; never admitted → admit. A refusal of a never-admitted request closes
// it, so the original POST can never be admitted afterwards (request_closed).
export async function submitConversationQuestion(
  store: ConversationStore, catalog: ResourceCatalog, clock: Clock, processor: ConversationProcessor | undefined,
  conversationId: string, authorization: string | undefined, body: unknown, limits: Partial<AdmissionLimits> = {},
  availability?: ProcessingAvailability, timingOverrides: Partial<AttemptTiming> = {}, timer: AttemptTimer = startAttemptTimer,
  action: 'submit' | 'obtain' = 'submit',
): Promise<ConversationResult> {
  const tokenHash = await authenticateConversation(store, clock, conversationId, authorization);
  try {
    return await submitOnce(store, catalog, clock, processor, conversationId, tokenHash, authorization, body, limits, availability, timingOverrides, timer, action);
  } catch (error) {
    if (action !== 'obtain' || !(error instanceof AdmissionRejected) || !isClosingReason(error.code)) throw error;
    const { requestId, identity } = normalizeSubmission(body);
    let closure;
    try { closure = await store.close({ conversationId, sessionTokenHash: tokenHash, requestId, reason: error.code }); }
    catch (closeError) {
      if (closeError instanceof ConversationUnavailable) throw closeError;
      throw new AdmissionRejected('result_unavailable');
    }
    if (closure.kind === 'closed') {
      throw new AdmissionRejected('request_closed', undefined, closure.reason === 'provider_unavailable' ? error.resumeAt : undefined, closure.reason);
    }
    // Admitted first: report its saved state, never recover it automatically.
    const state = await store.readAdmissionState(conversationId, tokenHash, new Date(clock.now().getTime() - CONVERSATION_RETENTION_MS).toISOString())
      .catch(() => { throw new AdmissionRejected('result_unavailable'); });
    if (!state) throw new ConversationUnavailable();
    const saved = state.messages.find(m => m.requestId === requestId);
    if (saved && !sameIdentity(saved.submissionIdentity, identity)) throw new AdmissionRejected('request_conflict');
    if (saved?.result) return saved.result;
    if (state.lease?.requestId === requestId && state.lease.until > clock.now().getTime()) throw new AdmissionRejected('request_in_progress');
    throw error;
  }
}

async function submitOnce(
  store: ConversationStore, catalog: ResourceCatalog, clock: Clock, processor: ConversationProcessor | undefined,
  conversationId: string, tokenHash: string, authorization: string | undefined, body: unknown, limits: Partial<AdmissionLimits>,
  availability: ProcessingAvailability | undefined, timingOverrides: Partial<AttemptTiming>, timer: AttemptTimer, action: 'submit' | 'obtain',
): Promise<ConversationResult> {
  try {
    const { requestId, identity } = normalizeSubmission(body);
    // Replay needs neither live publication nor configured processing, even at cap.
    const state = await store.readAdmissionState(conversationId, tokenHash, new Date(clock.now().getTime() - CONVERSATION_RETENTION_MS).toISOString());
    if (!state) throw new ConversationUnavailable();
    assertNotClosed(state, requestId);
    const saved = state.messages.find((m) => m.requestId === requestId);
    if (saved && !sameIdentity(saved.submissionIdentity, identity)) throw new AdmissionRejected('request_conflict');
    if (saved?.result) return saved.result;
    if (state.lease && state.lease.until > clock.now().getTime()) throw new AdmissionRejected(state.lease.requestId === requestId ? 'request_in_progress' : 'conversation_busy');
    // Saved replay, identity and live owners win over missing processing.
    if (!processor) throw new AdmissionRejected(action === 'obtain' ? 'provider_unavailable' : 'result_unavailable');
    const timing = attemptTiming(timingOverrides);
    const configuredLimits = admissionLimits(limits);
    const duration = Math.min(configuredLimits.leaseMilliseconds, timing.attemptMs);
    if (duration <= timing.finalizeReserveMs) throw new AdmissionRejected('result_unavailable');
    let localEnd = 0;
    const admission = await admitConversationQuestion(store, catalog, clock, conversationId, authorization, body,
      action, configuredLimits, availability,
      admit => {
        localEnd = clock.now().getTime() + duration;
        return beforeCutoff(clock, timer, localEnd, ({ check }) => admit(check));
      });
    if (admission.status === 'completed' && admission.message.result) return admission.message.result;
    // Only an explicit recovery action may acquire an existing row. Never turn a
    // repeated interrupted POST into an automatic processing restart.
    if (!('lease' in admission)) throw new AdmissionRejected('result_unavailable');
    const { message, lease } = admission;
    const acquiredAt = lease.until - configuredLimits.leaseMilliseconds;
    const totalEnd = Math.min(localEnd, acquiredAt + duration);
    const workEnd = totalEnd - timing.finalizeReserveMs;
    // Only a freshly admitted direct root can use the preflight prefix if
    // the post-acquisition read fails. Only cutoff-proven answers participate.
    let lastLanguage: string | undefined = admission.status === 'admitted' && !saved && identity.kind === 'direct' &&
        message.submissionIdentity.kind === 'direct' && message.contextAnchorMessageId === message.messageId
      ? contextFallbackLanguage({ precedingMessages: maskLateAnswers(state.messages, message.rootResultCutoff), contextAvailable: true })
      : undefined;
    let currentLanguage: string | undefined;
    let contextReset = false;
    let result: ConversationResult;
    try {
      result = await beforeCutoff(clock, timer, workEnd, async work => {
        // Admission can race another completed turn. Read authoritative context
        // after acquisition, anchored before this message, never later turns.
        const contextState = await store.readAdmissionState(conversationId, tokenHash, new Date(clock.now().getTime() - CONVERSATION_RETENTION_MS).toISOString(), work.check);
        work.check();
        if (!contextState) throw new ConversationUnavailable();
        const context = resolveConversationContext(contextState, message);
        lastLanguage = contextFallbackLanguage(context);
        work.check();
        const output = await processor.process(message, { ...context, ...work,
          classifiedLanguage: language => { work.check(); currentLanguage = language; },
          withinClassification: run => beforeCutoff(clock, timer, Math.min(workEnd, clock.now().getTime() + timing.classifierMs), run, work.signal) });
        work.check();
        try {
          const candidate = 'failure' in output ? controlledFailure(message, output.failure, output.language, lastLanguage)
            : completeResult(message, output.draft, output.sources);
          if ('draft' in output && output.contextReset === true) {
            assertContextResetResult(candidate);
            contextReset = true;
          }
          return candidate;
        } catch { return controlledFailure(message, 'invalid_result', output.language, lastLanguage); }
      });
    } catch {
      if (!(clock.now().getTime() < totalEnd)) throw new AdmissionRejected('result_unavailable');
      contextReset = false;
      result = controlledFailure(message, 'processing_unavailable', currentLanguage, lastLanguage);
    }
    // Persistence uncertainty is NOT a recorded failure. Never replace an
    // unconfirmed commit with a second answer or return an unchecked draft.
    try {
      return await beforeCutoff(clock, timer, totalEnd, ({ check }) => store.finalize({
        conversationId, sessionTokenHash: tokenHash, requestId, attemptId: lease.attemptId, result, contextReset,
        ...(lastLanguage === undefined ? {} : { previousLanguage: lastLanguage }),
      }, check));
    } catch (error) {
      if (error instanceof ConversationUnavailable) throw error;
      throw new AdmissionRejected('result_unavailable');
    }
  } catch (error) {
    if (error instanceof ConversationUnavailable || error instanceof AdmissionRejected) throw error;
    throw new AdmissionRejected('result_unavailable');
  }
}
