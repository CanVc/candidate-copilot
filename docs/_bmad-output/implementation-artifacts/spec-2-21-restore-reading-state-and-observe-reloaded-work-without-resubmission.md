---
title: 'Restore reading state and observe reloaded work without resubmission'
type: 'feature'
created: '2026-12-28'
status: 'done'
route: 'owner-delegated (2026-12-28)'
baseline_commit: '8becd8e'
---

## Intent

After a reload, the visitor finds the same place in the reading and in the draft, and a question still processing is observed, never sent again. Source: `epics.md` Story 2.21, Runtime Contracts §5. Built on 2.20 and on the 2.19 rule that the server decides the fate of a request.

## Rules

1. The kept value (version 2) also holds a view: guide open or closed, first visible question or passage with its offset, caret, selection and scroll of the draft, focused control, open sources (question, passage, file, unfolded rows, scroll). Identifiers and positions only, never a text. It is written with every state change and once more when the page leaves; a reload is accepted only if that departure ran (2.20).
2. The draft, its caret and the guide come back at once. The reading position, sources and focus come back once, after the transcript has been read and laid out. If that read fails, they wait for the next successful one, and another reload keeps them.
3. Missing references: a missing passage falls back to its question, a missing question leaves the pane where it is, missing sources stay closed. Never a jump to the end.
4. Nothing takes the focus the visitor already placed: a reopened side panel gives it back, a modal sheet stays closed. An unreadable view is forgotten without losing the conversation.
5. A question the server reports in progress is observed with the existing single read path: one read every 3 s, none after 45 s, and a failed read now ends the observation.
6. « Vérifier à nouveau » (read only) is offered while the reloaded conversation has not been read. Once it has been read, a question whose observation ended offers only ↻ « Obtenir la réponse »: the server replays, reports in progress (a new bounded observation) or recovers. This applies the owner's 2026-11-26 decision (one button, the server decides) in place of the older wording of AC3, which asked for a second, read-only button there.

## Code Map

- `frontend/src/reading-view.ts` (kept references and validation), `frontend/src/reading-position.ts` (capture and restoration), `frontend/src/session-capsule.ts`, `frontend/src/{PortfolioEntry,AnswerTurn}.tsx`
- `tests/bootstrap/{session-capsule,composer-invariants}.test.ts`, `tests/e2e/session-continuity.spec.ts`

## Review

Round 1 (separate session): one blocking finding, reproduced and fixed by rule 4 (reopened sources took the focus of the draft, later typing was lost); three minor ones fixed (invalid view losing the conversation, focus on another question's control, controls without a name). Round 2: no blocking finding.

## Verification

On 2026-12-28, on the committed candidate: typecheck and build passed, 45 workstation checks, Vitest 1219 passed. Full Playwright suite: 163 of 164 passed; the remaining one, a 5 s duration bound of the diagnostic page, exceeded it, then passed 3 of 3 alone. Corrected during 2.22: the cause was not the load but the test's own measure. Inside the page the deadline fired after 4.5 s in 15 runs of 15, while the workstation's wall clock, used by the test, jumped by 0.7 s, on top of a coarse polling. The test now uses a monotonic clock and a finer polling, with the same 5 s bound. Simulated processing only.
