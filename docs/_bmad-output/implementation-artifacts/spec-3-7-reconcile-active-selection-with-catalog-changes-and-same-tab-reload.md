---
title: 'Reconcile active selection with catalog changes and same-tab reload'
type: 'feature'
created: '2026-12-28'
status: 'done'
route: 'owner-delegated (2026-12-28)'
baseline_commit: '6a694f2'
---

## Intent

A new publication or a reload never silently changes the next question. Source: `epics.md` Story 3.7.

## Rules

1. **Explicit renewal.** After « Catalogue modifié », nothing is sent again. « Vérifier à nouveau » reads the announced identity, then the verified list if projects are in use. The send that follows is a new press, under the new identity.
2. **One effect of a new list** (`withCatalog`): chosen projects take their new names. None is removed, replaced or added, and sent questions do not change.
3. **A project no longer offered stays visible**, marked « Indisponible », and blocks « Envoyer » until the visitor removes it. The text stays. Without a readable list, the server decides: it refuses the whole question for one unknown project.
4. **Reload.** The tab keeps the chosen projects (identifiers, names, order) and how far their row was scrolled, apart from the pending question. It keeps neither the list nor the descriptions. The catalog identity is not kept: it is read again before any send, which is stricter than restoring an old one.
5. **Refused question.** Its text comes back by itself only if the draft has not been edited; otherwise « Restaurer la question ». The projects chosen since are never changed back.
6. A new visit, an unreadable capsule, a lost access: no chosen project remains. Without storage, the choice lasts as long as the page.

## Verification

- Playwright, full suite in 6 isolated shards, `--global-timeout=0`: 195/195. Vitest: 1248. Typecheck and build: OK.
- Chromium only, simulated processing.

## Review

- Round 1, separate session: PASS, 4 minor. Fixed: the list was not read again after a check that had read the identity but not the conversation (the test fails without the fix); the block caused by a withdrawn project is announced; the storage test reloads. One recorded in `deferred-work.md`.
- Round 2: PASS.
