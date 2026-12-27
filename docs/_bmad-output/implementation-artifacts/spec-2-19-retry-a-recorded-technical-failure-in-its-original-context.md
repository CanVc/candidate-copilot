---
title: 'Retry a recorded technical failure in its original context'
type: 'feature'
created: '2026-11-25'
status: 'done'
route: 'owner-directed rework (2026-11-26)'
baseline_commit: 'fe945adfe414b4d69ac8ec404194912fa98f2cf0'
---

<frozen-after-approval reason="human-owned intent">

## Intent

Let a recruiter explicitly retry a recorded recoverable technical failure from that question, without submitting or altering the next draft. The retry is a new turn, interpreted as the original question was, not as a follow-up to a later topic. Source: `epics.md` Story 2.19 and Runtime Contracts §§1, 4–5.

## Boundaries & Constraints

Authenticated global conversation only. Preserve original text, immutable scope, earlier failed turns, draft and rejected draft. Count only new admission; do not queue, automatically resend, widen scope or probe quota. Preserve 2.18’s single manual same-ID recovery gesture. No session/reload implementation, Resource selector, live provider, deployment or business sign-off.

</frozen-after-approval>

## Owner decisions

- **2026-11-25 (kept):** a retry's context is frozen at the first non-retry root's admission, by server order. Only answers already saved at that cutoff contribute; missing required context asks for clarification.
- **2026-11-26 (replaces the 2026-11-25 decisions on uncertain retries and catalog observation):** the server decides the fate of every request. « Obtenir la réponse » sends one POST with `X-Submission-Action: obtain`; the server replays, reports in progress, recovers or admits. If it refuses a never-admitted request on that action, it closes it (`request_closed`) and nothing can admit it afterwards. There is no browser-side abandonment, no retry eligibility read and no catalog observation through `/api/health`: « Réessayer » stays available when nothing is pending and the server rechecks it on activation. This also revises 2.18 (single server decision instead of read-then-POST); see `epics.md` and Runtime Contracts.

## Invariants (tested on random interleavings)

1. One gesture sends at most one POST.
2. « Obtenir la réponse » and « Réessayer » never send or change the draft.
3. A displayed result never disappears or changes.
4. Nothing waits without a way forward: a sending request has its POST in flight, a waiting one is observed (one read every 3 s, none after 45 s), an unknown one offers ↻, and every block that can lift (failed read, other request in progress, processing or documents unavailable, catalog changed) offers « Vérifier à nouveau ». Only a reached question limit is final. Once the network and the service recover, the visitor's own gestures lead to an answered new question.
5. A request the visitor was told was not admitted is never admitted afterwards.
6. A row this page never sent is evidence only: never displayed, never permission to send.

## Design

- **Server.** Retry admission copies the origin's exact question and frozen scope (`0008`). `obtain` decides recovery or admission from its own read (`conversation-admission.ts`). Closure is one D1 transaction that closes only a never-admitted request, and admission refuses closed ids atomically (`0009`, `D1ConversationStore.close`/`admit`). A refused recovery of an admitted request keeps its ordinary refusal.
- **Catalog reads.** Only a confirmed refusal closes: a failed or invalid publication read returns `result_unavailable` (`readProcessingSnapshot`). A closed request id answers `request_closed` before any other check (`AdmissionState.closed`).
- **Browser.** `composer-state.ts` holds 10 fields: authority, draft text and revision, canonical rows, at most one pending attempt with its phase (`sending` | `waiting` | `unknown`), the 2.17 refused-draft fields and one notice. Every read goes through `mergeRead`: known rows must reappear unchanged and in order, a completed row never regresses, and only the pending request may extend them. `PortfolioEntry.tsx` has one read path, never overlaps a write with a read, and observes any request that a read or a POST reports in progress. Its session keeps the catalog identity for new direct questions; a stale or unavailable report clears it, and the next read (first read, « Vérifier à nouveau ») loads the current one before « Envoyer » is enabled (AR11). A failed first read keeps the conversation and offers « Vérifier à nouveau ».

## Code Map

- `migrations/0008_conversation_retries.sql`, `migrations/0009_conversation_closed_requests.sql`
- `src/application/conversation-{admission,admission-policy,context,results}.ts`, `src/application/conversations.ts`, `src/adapters/d1/conversations.ts`, `src/ports/ConversationStore.ts`, `src/shared/conversation{,-admission,-result}.ts`, `src/worker/index.ts`
- `frontend/src/{composer-state,entry-transport}.ts`, `frontend/src/{PortfolioEntry,AnswerTurn}.tsx`
- `docs/guide-utilisateur.md`, Runtime Contracts « Unknown POST outcome » and HTTP outcomes

## Verification

`npm run typecheck`, `npm test` (including `tests/bootstrap/composer-invariants.test.ts` and `conversation-obtain.test.ts`), `npm run build`, and the local Playwright suites `portfolio-entry`, `conversations`, `d1` and passage viewing, with simulated processing only. On 2026-12-27, on commit `119e0ad`: typecheck and build passed, Vitest 1204 passed, full Playwright suite 145 passed (five network-isolated shards). BC then accepted the tests and closed 2.18 and 2.19 the same day.

## History

2026-11-26, after the commit `fcd1b4e`: an outside review found three dead ends (failed first read, stale catalog, processing unavailable after its resume time), a closure on a failed catalog read, a late closed POST answered `catalog_stale`, a contradictory read installing a row and observation reads past 45 s. All were fixed with the rules above; the random-interleaving test now ends each run by restoring the network and the service and requires an answered new question (or a reached limit).


Six BMAD review rounds and two rounds outside BMAD did not converge (2026-11-25/26): almost every blocking finding came from browser-side tracking of in-flight requests. The owner then approved this rework. The previous spec with its full triage log and the last candidate are archived in `/home/cabail/.local/state/candidate-copilot/2-19-candidate-2026-11-26/`.
