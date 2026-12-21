import { describe, expect, it, vi } from 'vitest';
import { submitConversationQuestion } from '../../src/application/conversation-results.ts';
import { hashSessionToken } from '../../src/application/conversations.ts';
import { AdmissionRejected, type AdmissionState, type AdmittedMessage, type ClosingReason } from '../../src/shared/conversation-admission.ts';
import type { ConversationStore } from '../../src/ports/ConversationStore.ts';
import type { ConversationProcessor } from '../../src/ports/ConversationProcessor.ts';
import type { PublicPublication } from '../../src/ports/ResourceCatalog.ts';
import { validateConversationResult } from '../../src/shared/conversation-result.ts';

// « Obtenir la réponse » (X-Submission-Action: obtain) at the service boundary:
// the server alone decides replay, wait, recovery or first admission, and a
// refused never-admitted request is closed so it can never be admitted later.
const id = '11111111-1111-4111-8111-111111111111', token = 'a'.repeat(64), revision = 'b'.repeat(40), hash = 'c'.repeat(64);
const publication: PublicPublication = { catalogRevision: revision, catalogHash: hash, catalogAssetPath: `/assets/resources-catalog.${hash}.json`,
  catalog: { version: 1, catalogRevision: revision, resources: [], documents: [{ documentId: 'doc', sourcePath: 'content/public/doc.md' }] }, documents: [], chunks: [] };
const envelope = (requestId = 'request', catalogRevision = revision) => ({ requestId, question: 'Question fictive ?', selection: { resourceIds: [], catalogRevision, catalogHash: hash } });

async function fixture() {
  const state: AdmissionState = { messages: [], lease: null };
  const closed = new Map<string, ClosingReason>();
  let now = Date.parse('2026-01-01T00:00:00.000Z');
  const clock = { now: () => new Date(now) };
  const tokenHash = await hashSessionToken(token);
  const catalog = { readSnapshot: vi.fn(async (): Promise<PublicPublication | null> => structuredClone(publication)) };
  const store = {
    create: vi.fn(), cleanupCreationLimits: vi.fn(), dailyCreationKey: vi.fn(),
    findAuthenticated: vi.fn(async (conversationId: string, hashed: string) => conversationId === id && hashed === tokenHash ? { conversationId: id } : null),
    readAdmissionState: vi.fn(async (): Promise<AdmissionState> => ({ ...structuredClone(state), closed: [...closed].map(([requestId, reason]) => ({ requestId, reason })) })),
    admit: vi.fn<ConversationStore['admit']>(async (command) => {
      if (closed.has(command.requestId)) throw new AdmissionRejected('request_closed', undefined, undefined, closed.get(command.requestId));
      const saved = state.messages.find(m => m.requestId === command.requestId);
      if (saved && !command.recover) return { status: 'interrupted', message: saved };
      if (!saved && command.recover) throw new AdmissionRejected('invalid_request');
      const message: AdmittedMessage = saved ?? { messageId: command.messageId, requestId: command.requestId, question: 'Question fictive ?',
        createdAt: clock.now().toISOString(), contextAnchorMessageId: command.messageId, submissionIdentity: command.identity, rootResultCutoff: 0,
        submittedScope: { version: 1, mode: 'global_public', catalogRevision: revision, catalogHash: hash, resources: [], eligibleDocumentIds: ['doc'] } };
      if (!saved) state.messages.push(message);
      state.lease = { requestId: command.requestId, attemptId: command.attemptId, until: now + command.limits.leaseMilliseconds };
      return { status: saved ? 'recovered' : 'admitted', message, lease: state.lease };
    }),
    finalize: vi.fn<ConversationStore['finalize']>(async (command) => {
      validateConversationResult(command.result);
      state.messages.find(m => m.requestId === command.requestId)!.result = structuredClone(command.result);
      state.lease = null;
      return structuredClone(command.result);
    }),
    close: vi.fn<ConversationStore['close']>(async ({ requestId, reason }) => {
      if (state.messages.some(m => m.requestId === requestId)) return { kind: 'present' };
      if (!closed.has(requestId)) closed.set(requestId, reason);
      return { kind: 'closed', reason: closed.get(requestId)! };
    }),
  } satisfies ConversationStore;
  const processor = { process: vi.fn<ConversationProcessor['process']>(async () => ({ draft: { status: 'clarification', language: 'fr',
    blocks: [{ kind: 'clarification', text: 'Précision fictive ?', sourceIds: [] }] }, sources: [] })) };
  // null composes no processor (an explicit undefined would select the default one).
  const call = (body: unknown, action: 'submit' | 'obtain' = 'obtain', processing: ConversationProcessor | null = processor) =>
    submitConversationQuestion(store, catalog, clock, processing ?? undefined, id, `Bearer ${token}`, body, {}, undefined, {}, undefined, action);
  const interrupt = () => { now += 41_000; state.lease = null; };
  return { state, closed, store, catalog, processor, call, interrupt, advance: (ms: number) => { now += ms; } };
}

describe('« Obtenir la réponse » on one exact envelope', () => {
  it('admits a never-received request once, then replays its saved result without processing again', async () => {
    const f = await fixture();
    const first = await f.call(envelope());
    expect(first.requestId).toBe('request');
    expect(f.store.admit).toHaveBeenCalledOnce(); expect(vi.mocked(f.store.admit).mock.calls[0]![0].recover).toBe(false);
    expect(await f.call(envelope())).toEqual(first);
    expect(f.store.admit).toHaveBeenCalledOnce(); expect(f.processor.process).toHaveBeenCalledOnce();
    expect(f.store.close).not.toHaveBeenCalled();
  });

  it('reports a live request as in progress without closing or admitting', async () => {
    const f = await fixture();
    f.state.lease = { requestId: 'request', attemptId: 'attempt', until: Date.parse('2026-01-01T00:00:30.000Z') };
    f.state.messages.push({ messageId: 'm', requestId: 'request', question: 'Question fictive ?', createdAt: '2026-01-01T00:00:00.000Z', contextAnchorMessageId: 'm',
      submissionIdentity: { kind: 'direct', question: 'Question fictive ?', resourceIds: [], catalogRevision: revision, catalogHash: hash },
      submittedScope: { version: 1, mode: 'global_public', catalogRevision: revision, catalogHash: hash, resources: [], eligibleDocumentIds: ['doc'] } });
    await expect(f.call(envelope())).rejects.toMatchObject({ code: 'request_in_progress' });
    expect(f.store.admit).not.toHaveBeenCalled(); expect(f.store.close).not.toHaveBeenCalled();
  });

  it('recovers an interrupted request in place, while a plain resubmission never does', async () => {
    const f = await fixture();
    f.processor.process.mockImplementationOnce(async () => new Promise(() => {}));
    const lost = f.call(envelope(), 'submit');
    await vi.waitFor(() => expect(f.store.admit).toHaveBeenCalledOnce());
    f.interrupt(); void lost.catch(() => {});
    await expect(f.call(envelope(), 'submit')).rejects.toMatchObject({ code: 'result_unavailable' });
    const recovered = await f.call(envelope());
    expect(vi.mocked(f.store.admit).mock.calls.at(-1)![0].recover).toBe(true);
    expect(f.state.messages).toHaveLength(1); expect(recovered.messageId).toBe(f.state.messages[0]!.messageId);
    expect(f.store.close).not.toHaveBeenCalled();
  });

  it.each([
    ['catalog_stale', () => envelope('request', 'd'.repeat(40)), true],
    ['provider_unavailable', () => envelope(), false],
  ] as const)('closes a refused never-received request (%s); the original can never be admitted afterwards', async (reason, body, processing) => {
    const f = await fixture();
    const refusal = f.call(body(), 'obtain', processing ? f.processor : null);
    await expect(refusal).rejects.toMatchObject({ code: 'request_closed', closedReason: reason });
    expect(f.closed.get('request')).toBe(reason);
    // Even once the cause disappears, the same request stays closed: replays answer request_closed.
    await expect(f.call(envelope())).rejects.toMatchObject({ code: 'request_closed', closedReason: reason });
    await expect(f.call(envelope(), 'submit')).rejects.toMatchObject({ code: 'request_closed' });
    // The late original POST itself, still stale, learns that it is closed before any other check.
    await expect(f.call(body(), 'submit')).rejects.toMatchObject({ code: 'request_closed', closedReason: reason });
    expect(f.state.messages).toHaveLength(0); expect(f.processor.process).not.toHaveBeenCalled();
  });

  it('never closes on a failed or invalid publication read: the outcome stays unknown and ↻ can be used again', async () => {
    const f = await fixture();
    const failing = { readSnapshot: vi.fn(), readProcessingSnapshot: vi.fn(async () => ({ kind: 'dependency_failure' as const })) };
    const call = () => submitConversationQuestion(f.store, failing, { now: () => new Date('2026-01-01T00:00:00.000Z') }, f.processor, id, `Bearer ${token}`, envelope(), {}, undefined, {}, undefined, 'obtain');
    await expect(call()).rejects.toMatchObject({ code: 'result_unavailable' });
    expect(f.store.close).not.toHaveBeenCalled(); expect(f.closed.size).toBe(0);
    // Once the publication reads again, the same ↻ admits the original.
    failing.readProcessingSnapshot.mockResolvedValue({ kind: 'available', publication: structuredClone(publication) } as never);
    await expect(call()).resolves.toMatchObject({ requestId: 'request' });
    expect(f.state.messages).toHaveLength(1);
  });

  it('closes on a confirmed missing publication', async () => {
    const f = await fixture();
    const missing = { readSnapshot: vi.fn(), readProcessingSnapshot: vi.fn(async () => ({ kind: 'unavailable' as const })) };
    await expect(submitConversationQuestion(f.store, missing, { now: () => new Date('2026-01-01T00:00:00.000Z') }, f.processor, id, `Bearer ${token}`, envelope(), {}, undefined, {}, undefined, 'obtain'))
      .rejects.toMatchObject({ code: 'request_closed', closedReason: 'scope_unavailable' });
  });

  it('never closes an admitted request: a refused recovery keeps its own reason', async () => {
    const f = await fixture();
    f.processor.process.mockImplementationOnce(async () => new Promise(() => {}));
    void f.call(envelope(), 'submit').catch(() => {});
    await vi.waitFor(() => expect(f.store.admit).toHaveBeenCalledOnce());
    f.interrupt();
    f.catalog.readSnapshot.mockResolvedValue({ ...structuredClone(publication), catalog: { ...publication.catalog, documents: [{ documentId: 'other', sourcePath: 'content/public/other.md' }] } });
    await expect(f.call(envelope())).rejects.toMatchObject({ code: 'scope_unavailable' });
    expect(f.store.close).toHaveBeenCalledOnce(); expect(f.closed.size).toBe(0);
  });

  it('answers from saved state when the original is admitted between the refusal and the closure', async () => {
    const f = await fixture();
    const saved = await f.call(envelope('other'), 'submit');
    vi.mocked(f.store.close).mockImplementationOnce(async () => {
      f.state.messages.find(m => m.requestId === 'other')!.requestId = 'request';
      return { kind: 'present' };
    });
    await expect(f.call(envelope(), 'obtain', null)).resolves.toMatchObject({ messageId: saved.messageId });
    expect(f.closed.size).toBe(0);
  });

  it('keeps the outcome unknown when the closure cannot be recorded, and a plain refusal never closes', async () => {
    const f = await fixture();
    vi.mocked(f.store.close).mockRejectedValueOnce(new Error('D1 unavailable'));
    await expect(f.call(envelope(), 'obtain', null)).rejects.toMatchObject({ code: 'result_unavailable' });
    await expect(f.call(envelope('request', 'd'.repeat(40)), 'submit')).rejects.toMatchObject({ code: 'catalog_stale' });
    expect(f.closed.size).toBe(0);
  });
});
