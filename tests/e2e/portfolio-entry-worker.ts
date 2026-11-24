import { SyntheticConversationProcessor } from '../../src/adapters/simulated/conversation-processor.ts';
import type { ConversationProcessor } from '../../src/ports/ConversationProcessor.ts';
import { createWorker } from '../../src/worker/index.ts';

// Only the disposable browser fixture selects this composition. Same API,
// admission limits, origin policy and persistence as the default Worker.
export default createWorker(undefined, undefined, { processor: catalog => new SyntheticConversationProcessor(catalog, 'clarification') });

// Exercise a real invalid_request at a positive configured server limit below the UI default.
export const short = createWorker(undefined, undefined, { limits: { maxQuestionCharacters: 20 }, processor: catalog => new SyntheticConversationProcessor(catalog, 'clarification') });
export const failed = createWorker(undefined, undefined, { processor: catalog => new SyntheticConversationProcessor(catalog, 'failed') });
// Lower cap makes post-terminal server authority observable in a two-turn fixture.
const middleWorker = (limits: { maxMessages?: number; maxQuestionCharacters?: number }) => createWorker(undefined, undefined, { limits, processor: catalog => ({
  async process(message) {
    const publication = await catalog.readSnapshot();
    const section = message.question === '  Un deuxième passage ?  ' ? 'État du projet et usages réels' :
      message.question === '  Un passage antérieur ?  ' ? 'Ma contribution et le périmètre réalisé' : 'Solution et choix importants';
    const chunk = publication?.chunks.find(c => c.sourcePath.endsWith('/projet-prototype-prets.md') && c.sectionTitle === section);
    if (!chunk) throw new Error('Missing fixed public middle chunk');
    return { draft: { status: 'answered', language: 'fr', blocks: [{ kind: 'paragraph', text: `Démonstration fictive : ${section}.`, sourceIds: ['S1'] }] },
      sources: [{ responseLocalId: 'S1', chunk: { ...chunk, rank: 0 } }] };
  },
}) });
export const middle = middleWorker({ maxMessages: 2 });
export const shortMiddle = middleWorker({ maxQuestionCharacters: 20 });

// Cross the lease and finalization deadline on the first simulated execution.
// Subsequent executions are real acquisitions on the same disposable D1.
let offset = 0;
export const interrupted = createWorker({ now: () => new Date(Date.now() + offset) }, undefined, {
  limits: { maxMessages: 2 }, processor: () => ({ async process(message, context) {
    if (!offset) offset = 41_000;
    else await new Promise(resolve => setTimeout(resolve, 3000));
    if (message.question === 'Autre question fictive') return { failure: 'processing_unavailable', language: 'fr' };
    return { draft: { status: 'clarification', language: 'fr', blocks: [{ kind: 'clarification', sourceIds: [],
      text: `Simulation fictive : ${context.contextAvailable ? context.precedingMessages.length : 'indisponible'} précédent(s).` }] }, sources: [] };
  } }),
});

// Leave enough real time for the browser to observe the live D1 owner.
export const slow = createWorker(undefined, undefined, { processor: catalog => ({ async process(message) {
  await new Promise(resolve => setTimeout(resolve, 4000));
  return new SyntheticConversationProcessor(catalog, 'clarification').process(message);
} }) });

// The first fictional attempt is observable while live, then expires without
// finalizing. Later deliberate submissions still use the real admission path.
let detachedOffset = 0;
export const detachedInterrupted = createWorker({ now: () => new Date(Date.now() + detachedOffset) }, undefined, { processor: catalog => ({ async process(message) {
  if (!detachedOffset) { await new Promise(resolve => setTimeout(resolve, 4000)); detachedOffset = 41_000; }
  return new SyntheticConversationProcessor(catalog, 'clarification').process(message);
} }) });

// Only the three at-cap witnesses load this composition. Both the app and D1
// receive the request's scenario clock; nothing is carried to another isolate.
export function explicitRecoveryAtCap(epoch: number, missingOnRecover: boolean) {
  return {
    fetch(...args: Parameters<typeof interrupted.fetch>) {
      const [request] = args;
      const conversationRequest = new URL(request.url).pathname.startsWith('/api/conversations/');
      const tick = request.headers.get('X-Fixture-At-Cap-Time');
      if (conversationRequest && (tick === null || !/^\d+$/.test(tick) || !Number.isSafeInteger(Number(tick)))) {
        return new Response('Missing or invalid at-cap scenario time', { status: 400 });
      }
      let now = conversationRequest ? Number(tick) : epoch;
      const action = request.headers.get('X-Submission-Action');
      const recovery = action === 'recover';
      const processor = (): ConversationProcessor => ({ async process(message, context) {
        if (now === epoch) {
          // Cross the real application cutoff and lease on this attempt only.
          now += 41_000;
        } else {
          // Historical local window to observe the live D1 owner; not a barrier.
          await new Promise(resolve => setTimeout(resolve, 3000));
        }
        if (message.question === 'Autre question fictive') return { failure: 'processing_unavailable', language: 'fr' };
        return { draft: { status: 'clarification', language: 'fr', blocks: [{ kind: 'clarification', sourceIds: [],
          text: `Simulation fictive : ${context.contextAvailable ? context.precedingMessages.length : 'indisponible'} précédent(s).` }] }, sources: [] };
      } });
      const app = createWorker({ now: () => new Date(now) }, undefined, {
        limits: { maxMessages: 2 }, ...(missingOnRecover && recovery ? {} : { processor }),
      });
      return app.fetch(...args);
    },
  };
}

// Model a composition change after a composed instance confirmed readiness.
// The driver-only query lets the test compare ordinary POSTs on the same instance.
const uncomposed = createWorker();
export const conditionalMissingProcessor = {
  fetch(...args: Parameters<typeof slow.fetch>) {
    const request = args[0];
    const useUncomposed = request.method === 'POST' && (request.headers.get('X-Submission-Action') === 'submit' ||
      new URL(request.url).searchParams.has('fiction-uncomposed'));
    return (useUncomposed ? uncomposed : slow).fetch(...args);
  },
};
