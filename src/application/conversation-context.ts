import type { AdmittedMessage, AdmissionState } from '../shared/conversation-admission.ts';
import type { ConversationProcessingContext } from '../ports/ConversationProcessor.ts';
import type { ClassifyTurnRequest } from '../shared/professional-intent.ts';
import { intentText } from '../shared/professional-intent.ts';
import { jcs } from '../shared/public-catalog.ts';
import { isRetryableFailure, resultLanguage, retryProvenance } from '../shared/conversation-result.ts';

// Independent of the admission cap, including during recovery of a saved row.
const MAX_LINEAGE_TURNS = 20;

// State is the authenticated, ordinally ordered snapshot from ConversationStore.
function findRootIndex(state: AdmissionState, current: AdmittedMessage, maximumTurns: number): number {
  if (new Set(state.messages.map(m => m.messageId)).size !== state.messages.length ||
      new Set(state.messages.map(m => m.requestId)).size !== state.messages.length) return -1;
  let index = state.messages.findIndex(m => m.messageId === current.messageId);
  if (index < 0 || jcs(state.messages[index]!) !== jcs(current)) return -1;
  let node = current;
  for (let depth = 0; depth < maximumTurns; depth++) {
    if (node.submissionIdentity.kind === 'direct') return node.question === node.submissionIdentity.question &&
      node.contextAnchorMessageId === node.messageId ? index : -1;
    const originId = node.submissionIdentity.retryOfRequestId;
    const originIndex = state.messages.findIndex(m => m.requestId === originId);
    const origin = state.messages[originIndex];
    if (!origin || originIndex >= index || !retryableOrigin(origin) ||
        origin.question !== node.question || jcs(origin.submittedScope) !== jcs(node.submittedScope) ||
        origin.contextAnchorMessageId !== node.contextAnchorMessageId || origin.rootResultCutoff !== node.rootResultCutoff) return -1;
    node = origin; index = originIndex;
  }
  return -1;
}

export function resolveConversationContext(state: AdmissionState, current: AdmittedMessage): ConversationProcessingContext {
  const index = findRootIndex(state, current, MAX_LINEAGE_TURNS);
  if (index < 0) return { precedingMessages: [], contextAvailable: false };
  const { rootResultCutoff } = state.messages[index]!;
  return { precedingMessages: maskLateAnswers(state.messages.slice(0, index), rootResultCutoff), contextAvailable: true };
}

export function maskLateAnswers(messages: AdmittedMessage[], cutoff: number | undefined): AdmittedMessage[] {
  return messages.map(turn => {
    if (turn.result && cutoff !== undefined && turn.resultSequence !== undefined && turn.resultSequence <= cutoff) return turn;
    // Keep the question in place as an incomplete exchange: dropping it would
    // silently bind a follow-up to older content. No late answer metadata leaks.
    const { result: _result, contextReset: _reset, resultSequence: _sequence, ...missing } = turn;
    return missing;
  });
}

function retryableOrigin(origin: AdmittedMessage): boolean {
  const result = origin.result;
  return !!result && isRetryableFailure(result) && result.requestId === origin.requestId && result.messageId === origin.messageId &&
    result.retryOfRequestId === retryProvenance(origin.submissionIdentity).retryOfRequestId &&
    jcs(result.submittedScope) === jcs(origin.submittedScope);
}

export function resolveRetryOrigin(state: AdmissionState, requestId: string, retryOfRequestId: string): AdmittedMessage | undefined {
  const origin = state.messages.find(message => message.requestId === retryOfRequestId);
  if (requestId === retryOfRequestId || !origin || !retryableOrigin(origin) ||
      findRootIndex(state, origin, MAX_LINEAGE_TURNS - 1) < 0) return undefined;
  return origin;
}
export function contextFallbackLanguage(context: ConversationProcessingContext): 'en' | 'fr' {
  for (const message of [...context.precedingMessages].reverse()) {
    try {
      const language = resultLanguage(message.result?.language).split('-')[0];
      if (language === 'en' || language === 'fr') return language;
    } catch { /* No valid supported declaration in this exchange. */ }
  }
  return 'fr';
}
export function selectConversationExchanges(context: ConversationProcessingContext, textBound: number,
  fits: (history: ClassifyTurnRequest['conversationContext']) => boolean): ClassifyTurnRequest['conversationContext'] | null {
  if (!context.contextAvailable) return null;
  const turns = context.precedingMessages;
  if (!turns.length) {
    try { return fits([]) ? [] : null; } catch { return null; }
  }
  // The most recent pair is indispensable. Every trailing model clarification
  // belongs to the same pending chain, bridging failed replies: failure is not
  // resolution. Only successful resolution or trusted technical provenance cuts it.
  let firstRequired = turns.length - 1;
  const unresolved = (turn: AdmittedMessage) => !turn.result || turn.result.status === 'clarification' || turn.result?.status === 'failed';
  while (firstRequired > 0 && unresolved(turns[firstRequired]!) &&
    !turns[firstRequired]!.contextReset && unresolved(turns[firstRequired - 1]!)) firstRequired--;
  const exchange = (turn: AdmittedMessage): ClassifyTurnRequest['conversationContext'] => {
    if (!turn.result) throw new Error('Incomplete exchange');
    return [{ role: 'user', text: intentText(turn.question, textBound) },
      { role: 'assistant', text: intentText(turn.result.blocks.map((block) => block.text).join('\n'), textBound) }];
  };
  let history: ClassifyTurnRequest['conversationContext'];
  try { history = turns.slice(firstRequired).flatMap(exchange); if (!fits(history)) return null; }
  catch { return null; }
  if (turns.slice(firstRequired).some((turn) => turn.contextReset)) return history;
  for (let i = firstRequired - 1; i >= 0; i--) {
    try {
      const candidate = [...exchange(turns[i]!), ...history];
      if (!fits(candidate)) break;
      history = candidate;
    } catch { break; }
    if (turns[i]!.contextReset) break;
  }
  return history;
}
