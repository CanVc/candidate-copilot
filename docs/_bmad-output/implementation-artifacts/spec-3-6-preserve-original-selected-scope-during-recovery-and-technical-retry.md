---
title: 'Preserve original selected scope during recovery and technical retry'
type: 'feature'
created: '2026-12-28'
status: 'done'
route: 'owner-delegated (2026-12-28)'
baseline_commit: 'ddef912'
---

## Intent

« Réessayer » and « Obtenir la réponse » always concern the original question: its text, its projects, its context. Source: `epics.md` Story 3.6.

## Rules

1. **The server copies.** A retry names its origin only; the browser sends no text, project or catalog. The server copies the question, names, project definitions, documents, catalog identity and root context (2.18 and 3.2, unchanged).
2. **Nothing current enters the scope or the evidence.** Neither the projects chosen since, nor renamed or enlarged projects, nor topics asked in between. A retry of a retry goes back to the same root. The current label of an original project may still help interpretation, next to its recorded name (Story 3.3).
3. **All or nothing.** An original project, link or document withdrawn since refuses the retry before it is counted, without a smaller or wider scope. A saved result needs no publication.
4. **The refusal says what it concerns**: « Les documents ou projets de cette question ne sont plus disponibles. » It previously announced that the public documents were unavailable, which would be wrong for a single withdrawn project. (Only change to the product in this story; the rest is evidence.)

The actual-model cases of the last criterion belong to BC, with Story 3.8.

## Verification

- Playwright, full suite in 6 isolated shards, `--global-timeout=0`: 191/191. Vitest: 1247. Typecheck and build: OK.
- After the review, one existing server test was completed (retry admitted, interrupted, then resumed after a republication; distinct text for the topic asked in between). It alone was rerun: passed. No source changed.
- Chromium only, simulated processing.

## Review

Round 1, separate session: PASS, 4 minor. Evidence completed and rule 2 clarified. The refusal text during a simultaneous republication: see `deferred-work.md`.
