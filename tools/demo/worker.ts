import { createWorker } from '../../src/worker/index.ts';

// Local demo only (scripts/demo.mjs). The real search, API and storage; the
// answers are assembled from the passages found, never written by a model.
const common = new Set('alors avec avez avoir cette comment dans depuis elle elles est-ce etes êtes fait faire leur leurs mais nous parle parlez parler peux peut pour pourquoi quand quel quelle quelles quels quoi sans sont sous sur tout tous très votre vous vraiment'.split(' '));

export default createWorker(undefined, undefined, { processor: (_catalog, retriever) => ({
  async process(message, context) {
    const question = message.question.toLocaleLowerCase('fr'), language = 'fr';
    const has = (word: string) => question.split(/[^\p{L}]+/u).includes(word);
    await new Promise(resolve => setTimeout(resolve, has('lent') ? 12_000 : 2500));
    if (has('panne') && message.submissionIdentity.kind === 'direct') return { failure: 'processing_unavailable', language };
    if (has('précision')) return { draft: { status: 'clarification', language, blocks: [{ kind: 'clarification', sourceIds: [], text: 'Réponse simulée. Pouvez-vous préciser votre question ?' }] }, sources: [] };
    const searchTerms = [...new Set(question.match(/[\p{L}\p{N}]{4,}/gu) ?? [])].filter(term => !common.has(term) && term.length <= 64).slice(0, 32);
    const { chunks } = await retriever.retrieveForGeneration({ resolvedQuestion: message.question, searchTerms, eligibleDocumentIds: message.submittedScope.eligibleDocumentIds }, context);
    const sources = chunks.slice(0, 3).map((chunk, i) => ({ responseLocalId: `S${i + 1}`, chunk }));
    if (!sources.length) return { draft: { status: 'partial', language, blocks: [{ kind: 'limitation', sourceIds: [], text: 'Réponse simulée. Aucun passage trouvé dans les documents de cette question.' }] }, sources: [] };
    return { draft: { status: 'answered', language, blocks: [
      { kind: 'transition', sourceIds: [], text: 'Réponse simulée, sans modèle : voici les passages trouvés avec les mots de votre question.' },
      ...sources.map(({ responseLocalId, chunk }) => ({ kind: 'paragraph', sourceIds: [responseLocalId], text: `${chunk.sourceTitle}${chunk.sectionTitle ? `, « ${chunk.sectionTitle} »` : ''}.` })),
    ] }, sources };
  },
}) });
