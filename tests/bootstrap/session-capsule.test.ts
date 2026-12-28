import { afterEach, expect, it, vi } from 'vitest';
import { claimRecovery, emptyComposer, canVerify, mergeRead, restoredComposer, type Attempt, type DirectAttempt, type TranscriptRow } from '../../frontend/src/composer-state';
import { continuesTab, decodeCapsule, encodeCapsule, type Capsule } from '../../frontend/src/session-capsule';
import type { ReadingView } from '../../frontend/src/reading-view';
import type { SubmittedScope } from '../../src/shared/conversation-admission';

const conversationId = '11111111-1111-4111-8111-111111111111', id = '22222222-2222-4222-8222-222222222222', other = '33333333-3333-4333-8333-333333333333';
const access = { conversationId, sessionToken: 'c'.repeat(64) };
const identity = { catalogRevision: 'b'.repeat(40), catalogHash: 'a'.repeat(64) };
const scope: SubmittedScope = { version: 1, mode: 'global_public', ...identity, resources: [], eligibleDocumentIds: ['doc'] };
const direct: DirectAttempt = { conversationId, revision: 3, body: { requestId: id, question: '  <b>Question</b> 😀 ', selection: { ...identity, resourceIds: [] } } };
const retry: Attempt = { conversationId, body: { requestId: id, retryOfRequestId: other }, question: 'Question', scope };
const capsule = (over: Partial<Capsule> = {}): Capsule => ({ access, pending: null, rejected: null, text: 'Brouillon', revision: 4, refusedLength: null, selected: [], view: null, ...over });
const selected = [{ resourceId: 'b', name: 'Projet B' }, { resourceId: 'a', name: 'Projet A' }];
const focused: DirectAttempt = { ...direct, body: { ...direct.body, selection: { ...identity, resourceIds: ['a', 'b'] } }, projects: [selected[1]!, selected[0]!] };
const view: ReadingView = { guide: false, top: 12.5, anchor: { turn: id, block: 'b1', offset: -40.25 }, caret: { start: 1, end: 2, top: 0 }, focus: { control: 'retry', turn: id },
  sources: { turn: id, block: 'b1', file: '["doc"]', expanded: ['["doc"]'], top: 3 }, projects: 42.5 };
const row = (over: Partial<TranscriptRow> = {}) => ({ requestId: id, messageId: 'm1', question: direct.body.question, createdAt: '2026-12-28T10:00:00.000Z', submittedScope: scope, status: 'in_progress', ...over }) as TranscriptRow;

it.each([['empty', capsule({ text: '' })], ['direct', capsule({ pending: direct })], ['retry', capsule({ pending: retry })],
  ['chosen projects', capsule({ selected, pending: focused })], ['view', capsule({ view })], ['rejected', capsule({ rejected: { attempt: direct, reason: { kind: 'processor', resumeAt: '2026-12-29T00:00:00.000Z' } } })]])('round-trips a %s capsule exactly', (_, value) => {
  expect(decodeCapsule(encodeCapsule(value))).toEqual(value);
});
it('keeps no transcript, result or notice, whatever else the state holds', () => {
  const whole = { access, view: null, ...emptyComposer('x'), rows: [row()] };
  const raw = encodeCapsule(whole);
  expect(Object.keys(JSON.parse(raw)).sort()).toEqual(['access', 'pending', 'refusedLength', 'rejected', 'revision', 'selected', 'text', 'version', 'view']);
});
it('rejects a whole capsule on any malformed, foreign or other-version part', () => {
  const base = JSON.parse(encodeCapsule(capsule({ pending: direct }))) as Record<string, unknown>;
  for (const raw of [null, '', '{', '[]', '"x"', ...[
    { version: 3 }, { extra: 1 }, { text: 1 }, { revision: -1 }, { revision: 1.5 }, { refusedLength: 0 },  { refusedLength: '3' }, { access: { ...access, sessionToken: 'x' } }, { access: { ...access, conversationId: other } },
    { pending: { ...direct, conversationId: other } }, { pending: { ...direct, body: { ...direct.body, requestId: '' } } }, { pending: { ...direct, answer: 'x' } },
    { pending: { ...direct, body: { ...direct.body, selection: { ...identity, resourceIds: ['b', 'a'] } } } }, { pending: { ...direct, body: { ...direct.body, selection: { ...identity, resourceIds: [1] } } } },
    { pending: { ...focused, projects: selected } }, { pending: { ...focused, projects: undefined } }, { pending: { ...direct, projects: selected } }, { pending: { ...direct, projects: null } },
    { selected: undefined }, { selected: ['a'] }, { selected: [{ resourceId: 'a' }] }, { selected: [selected[0], selected[0]] }, { selected: [{ ...selected[0], description: 'x' }] }, { pending: undefined },
    { pending: { ...retry, scope: { ...scope, mode: 'selected' } } }, { rejected: { attempt: retry, reason: { kind: 'busy' } } }, { rejected: { attempt: direct, reason: { kind: 'other' } } },
  ].map(over => JSON.stringify({ ...base, ...over }))]) expect(decodeCapsule(raw), String(raw)).toBeNull();
});
it('an unreadable view is forgotten without losing the conversation', () => {
  const base = JSON.parse(encodeCapsule(capsule({ pending: direct, view }))) as Record<string, unknown>;
  for (const broken of [undefined, {}, { ...view, excerpt: 'x' }, { ...view, top: -1 }, { ...view, projects: -1 }, { ...view, projects: ['a'] }, { ...view, sources: { ...view.sources, text: 'x' } }, { ...view, caret: null }]) {
    expect(decodeCapsule(JSON.stringify({ ...base, view: broken ?? 0 }))).toEqual(capsule({ pending: direct }));
  }
});
it('continues only a reload whose previous document left after the navigation began', () => {
  const start = 1_800_000_000_000;
  expect(continuesTab('reload', String(start + 5), start)).toBe(true);
  expect(continuesTab('reload', String(start - 3000), start)).toBe(true); // Reloaded again before this code ran.
  expect(continuesTab('reload', null, start)).toBe(false); // A live tab was copied.
  expect(continuesTab('reload', String(start - 60_000), start)).toBe(false); // The tab had been closed.
  for (const type of ['navigate', 'back_forward', 'prerender', undefined]) expect(continuesTab(type, String(start + 5), start)).toBe(false);
  for (const mark of ['', 'NaN', 'Infinity', '1e99', '-1']) expect(continuesTab('reload', mark, start)).toBe(false);
});
it('sends nothing after a reload until the transcript is read; a failed read offers « Vérifier à nouveau »', () => {
  const state = restoredComposer(capsule({ pending: direct }));
  expect(state).toMatchObject({ phase: 'unknown', unread: true, text: 'Brouillon', authority: { kind: 'checking' } });
  expect(claimRecovery(state, conversationId, id)).toBe(state); expect(canVerify(state)).toBe(false);
  expect(canVerify({ ...state, authority: { kind: 'unverified' } })).toBe(true);
  const absent = mergeRead(state, { rows: [], authority: { kind: 'ready' } });
  expect(absent).toMatchObject({ unread: false, pending: direct, phase: 'unknown' }); expect(canVerify(absent)).toBe(false);
  expect(claimRecovery(absent, conversationId, id).phase).toBe('sending');
  expect(mergeRead(state, { rows: [row()], authority: { kind: 'busy' } })).toMatchObject({ phase: 'waiting', rows: [row()], text: 'Brouillon' });
  expect(mergeRead(state, { rows: [row({ status: 'interrupted' })], authority: { kind: 'ready' } })).toMatchObject({ pending: null, text: 'Brouillon' });
  expect(mergeRead(state, { rows: [row({ question: 'Autre' })], authority: { kind: 'busy' } })).toMatchObject({ unread: true, rows: [], authority: { kind: 'unverified' } });
});
it('a question kept as not admitted but found on the server becomes canonical, once, without touching the draft', () => {
  const state = restoredComposer(capsule({ rejected: { attempt: direct, reason: { kind: 'busy' } } }));
  expect(mergeRead(state, { rows: [], authority: { kind: 'ready' } }).rejected).toEqual(state.rejected);
  expect(mergeRead(state, { rows: [row()], authority: { kind: 'busy' } })).toMatchObject({ rejected: null, rows: [row()], text: 'Brouillon', revision: 4 });
});

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.resetModules(); });
async function open(type: string, entries: Record<string, string>, fail: { set?: boolean } = {}) {
  const store = new Map(Object.entries(entries)), timeOrigin = 1_800_000_000_000;
  vi.stubGlobal('performance', { timeOrigin, now: () => 50, getEntriesByType: () => [{ type }] });
  vi.spyOn(Date, 'now').mockReturnValue(timeOrigin + 50);
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, removeItem: (k: string) => { store.delete(k); },
    setItem: (k: string, v: string) => { if (fail.set) throw new Error('quota'); store.set(k, v); } });
  return { store, ...await import('../../frontend/src/session-capsule') };
}
const kept = (departure = '1800000000005') => ({ 'candidate-copilot.conversation': encodeCapsule(capsule()), 'candidate-copilot.departure': departure });
it('consumes the departure mark once and forgets everything on a new visit', async () => {
  const reload = await open('reload', kept());
  expect(reload.arrive()).toEqual({ capsule: capsule(), reloaded: true }); expect(reload.arrive().capsule).toEqual(capsule());
  expect([...reload.store.keys()]).toEqual(['candidate-copilot.conversation']);
  vi.resetModules();
  for (const type of ['navigate', 'back_forward']) {
    const visit = await open(type, kept()); expect(visit.arrive()).toEqual({ capsule: null, reloaded: false }); expect(visit.store.size).toBe(0); vi.resetModules();
  }
});
it('a failed write drops the older copy, so that a reload never restores a state without its pending request', async () => {
  const fail = { set: false }, tab = await open('reload', kept(), fail); tab.arrive();
  expect(tab.saveCapsule(capsule())).toBe(true); fail.set = true;
  expect(tab.saveCapsule(capsule({ pending: direct }))).toBe(false); fail.set = false; tab.markDeparture();
  expect(tab.store.size).toBe(0);
  expect(tab.saveCapsule(capsule({ pending: direct }))).toBe(true); tab.markDeparture(); expect(tab.store.size).toBe(2);
  expect(tab.stillCurrent(conversationId)).toBe(true); expect(tab.store.size).toBe(1);
  tab.store.clear(); expect(tab.stillCurrent(conversationId)).toBe(false);
});
it('a long-open page still continues: its monotonic clock may be minutes behind', async () => {
  const tab = await open('reload', {}); tab.arrive();
  const wall = 1_800_000_600_000; vi.spyOn(Date, 'now').mockReturnValue(wall); // performance.now() still reads 50 ms.
  tab.saveCapsule(capsule()); tab.markDeparture();
  expect(tab.store.get('candidate-copilot.departure')).toBe(String(wall));
});
it('starts fresh when storage is blocked altogether', async () => {
  const tab = await open('reload', {});
  vi.stubGlobal('sessionStorage', undefined);
  expect(tab.arrive()).toEqual({ capsule: null, reloaded: true }); expect(tab.saveCapsule(capsule())).toBe(false);
  expect(() => { tab.markDeparture(); tab.clearCapsule(); }).not.toThrow(); expect(tab.stillCurrent(conversationId)).toBe(true);
});
