---
title: 'Admit exact immutable selected-project scopes'
type: 'feature'
created: '2026-12-28'
status: 'done'
route: 'owner-delegated (2026-12-28)'
baseline_commit: '496a8e1'
---

## Intent

Restrict a question to exactly the chosen projects, frozen with the question. Source: `epics.md` Story 3.2; `RUNTIME-CONTRACTS.md` §1 and §3. Server only: the page cannot select a project before 3.4.

## Rules

1. **One construction.** `freezeScope` builds the scope from the validated publication, once, for a new direct question. The browser only sends project ids and the catalog identity.
2. **Whole or nothing.** An unknown project refuses the question (`invalid_scope`). No id is dropped and no selection falls back to global. An empty selection freezes the whole public registry.
3. **Set identity.** Order and duplicates do not matter, case does. The same request id with another set conflicts, before the catalog is read.
4. **Same transaction.** The mutation admits only if the active publication is exactly the one that built the scope. Message, scope, count and lease commit together.
5. **Frozen.** Renames and additions change nothing. If an original project, one of its original documents or that link is gone, recovery is refused as `scope_unavailable`, by the service and again by the mutation. The same condition guards factual finalization.
6. **One validator.** `validateSubmittedScope` checks every stored result, both modes.

Interpretation also receives the chosen names, and only the chosen projects from the catalog. Its tests, and the retrieval and finalization tests with a selection, belong to 3.3.

## Data

Migration `0010_selected_project_scopes.sql` only widens the scope check of `messages`; the dependent tables are rebuilt with it, as in 0008. Existing local databases need `npm run db:init`. Without it, global questions still work.

## Review

Round 1 (separate session): no blocking finding. Three minor ones: the message for a malformed selection was reworded; long project names that crowd out interpretation go to 3.3; the page must learn to read selected scopes before 3.4 lets it send one.

## Verification

On 2026-12-28: typecheck and build passed, Vitest 1237 passed, full Playwright suite 178 of 178. Only the wording of one server message changed after that run; its browserless check was rerun. Simulated processing only.
