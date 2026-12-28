---
title: 'Enforce selected eligibility through retrieval and finalization'
type: 'feature'
created: '2026-12-28'
status: 'done'
route: 'owner-delegated (2026-12-28)'
baseline_commit: 'e71623c'
---

## Intent

Make the chosen projects a real boundary, from interpretation to the saved answer. Source: `epics.md` Story 3.3.

## Rules

1. **Filter before ranking.** Retrieval restricts SQL to the frozen documents before ordering, top-k and budget (2.4, unchanged). The core rejects any returned or cited document outside them (2.11, unchanged).
2. **Interpretation sees the scope only.** The catalog given to the classifier contains the eligible documents and, with a selection, the chosen projects only. The frozen names accompany it. A name that does not fit is left out; names never displace the necessary history nor block a question.
3. **Each question has its own scope.** After a selection change, evidence comes from the current question's scope, whatever the earlier ones were. History interprets, it never supplies evidence.
4. **Nothing found is said within the scope.** No wider search.
5. **All or nothing, one rule.** `scopeAvailable` serves admission, recovery and the start of processing: a missing original project, document or link stops the question. The same condition is checked in SQL in the finalization transaction. Additions and renames are ignored. Retrieval itself rechecks documents only: a project or link lost after preparation is refused at finalization for every factual result.
6. **History is independent.** Saved answers and their frozen names replay without any active publication.

## Verification

- Playwright, full suite in 6 isolated shards, `--global-timeout=0`: 178/178. Vitest: 1240. Typecheck and build: OK.
- After the review, two test cases were added (clarification then answer under another project; redirected judgment within a selection). Only the browser test containing them was rerun: passed. No source changed after the full run.
- Simulated classification and generation only. No real provider was called.

## Review

Round 1, separate session: PASS, no grave defect, 4 minor. Missing test cases added, rule 5 clarified, comment moved. Long names reducing the catalog given to interpretation: see `deferred-work.md`.
