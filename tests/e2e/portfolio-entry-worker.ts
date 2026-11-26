import { SyntheticConversationProcessor } from '../../src/adapters/simulated/conversation-processor.ts';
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

// A recorded retryable failure for questions mentioning « exemple »; every other
// question, and every retry, gets an ordinary simulated clarification.
export const retry = createWorker(undefined, undefined, { processor: () => ({ async process(message, context) {
  if (message.submissionIdentity.kind === 'direct' && message.question.includes('exemple')) return { failure: 'processing_unavailable', language: 'fr' };
  return { draft: { status: 'clarification', language: 'fr', blocks: [{ kind: 'clarification', sourceIds: [],
    text: `Simulation : ${context.contextAvailable ? context.precedingMessages.length : 'indisponible'} précédent(s).` }] }, sources: [] };
} }) });
