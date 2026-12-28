---
title: 'Verify project-focused trust and interaction end to end'
type: 'feature'
created: '2026-12-28'
status: 'in-review' # technically complete; AC2–AC4 wait for BC
route: 'owner-delegated (2026-12-28)'
baseline_commit: 'e7b11e2'
---

## Intent

Gather the reproducible evidence of Epic 3, complete what was missing, and list what only BC can do. Source: `epics.md` Story 3.8.

## Added by this story

- Forty projects, all chosen, at 1600×800, 900×700 and 360×360 (touch): each one can be reached and removed with the keyboard, the conversation does not move, the draft stays.
- That test found a fault, fixed here: with the keyboard, the focused « Retirer » could stay partly outside the row. The row now brings it into view (keyboard only), and its focus ring is no longer clipped.

## Evidence (AC1, and the simulated part of AC3)

- `*.mjs` and `*.spec.ts`: a disposable local copy with a real local Worker, D1 and Chromium. `*.test.ts`: unit tests with simulated storage, catalog or browser.
- Model: none. Interpretation and generation are simulated; no real provider was called.
- Browser: Chrome for Testing 156.0.8078.4. Code: the commit that contains this file.
- Catalog of the browser tests: revision `4323afe312f43b6b87a014abee062e03e12f6022`, hash `55148b69babb9bb69963a21123f08a0a982c24ca91e73b08af8b8778e18ad88e` (three fictional documents and the three fictional drafts of `tests/fixtures/project-descriptors`, never published). The server scripts and the forty-project test use their own synthetic projects.

| Claim | Where |
| --- | --- |
| Stable, never reused project identifiers; descriptor validation; activation all or nothing | `public-artifacts.test.ts`, `publication.spec.ts` |
| Database upgrade (0010) and answers saved before it | `conversation-context-runtime.mjs`, `conversation-results-runtime.mjs` |
| Exact union of overlapping projects; unknown project refuses the whole question; frozen names and maps; publication races at admission and recovery | `conversation-admission-runtime.mjs` (« Selected projects »), `conversation-admission.test.ts` |
| Documents filtered before ranking, although better matches exist outside | `retrieval-runtime.mjs` |
| Interpretation, evidence and citations limited to the current question's projects, also after a change of projects, a clarification or a redirected judgment; nothing found is said within the scope | `answer-generation-runtime.mjs` (« Selected projects »), `professional-intent.test.ts` |
| Project, link or document lost before finalization: nothing factual saved; additions and renames ignored; replay without a publication | `answer-generation-runtime.mjs` |
| Retry, retry of a retry, interrupted retry: original projects and context | `answer-generation-runtime.mjs` (« Retry and recovery »), `project-selection.spec.ts` |
| Projects chosen one by one beside an untouched draft; the question carries exactly those; no automatic send | `project-selection.spec.ts` |
| Projects of a sent question unchanged while waiting, after an error, a reload, a rename; wrapped, whereas the next question's stay in one row | `project-selection.spec.ts` |
| Withdrawn or renamed project, unreadable list, reload, new visit, lost access, denied storage | `project-selection.spec.ts`, `session-capsule.test.ts` |
| Contrast, sizes, names, overflow, running animation, with the list, all projects chosen, a sent question's projects and an unavailable project, at five sizes | `accessibility.spec.ts` |

Reproduce: `npm test`, then `npx playwright test --global-timeout=0`.

## Epic 3 acceptance record

The mechanism is complete locally. It is **not** authorized for recruiters before Epics 4 and 5; nothing here is evidence of production readiness, privacy or deletion. No critical finding is waived. Still open, for BC:

| Criterion | What is missing |
| --- | --- |
| 3.1 AC1, 3.8 AC4 (OPEN-1) | Choose the projects, their names, descriptions and documents. Until then the list is empty in the local application. An identifier that was published and then removed can never be used again. |
| 3.6 AC4, 3.8 AC2 | Judge real answers to questions about projects (support, completeness, changes of projects, injection). Needs an authorized real provider and the still missing successful answer of Story 2.12. |
| 3.7 AC3 | Confirm a deviation: the tab does not keep the catalog identity with the chosen projects. It reads it again before any send, which is stricter. |
| 3.8 AC3 | A real phone with its keyboard, a real screen reader; Firefox and Safari. |
| 3.8 AC4 | Approve the French texts: « + Ressources », the explanation above the list, « Projet(s) : » before a sent question's projects, « Indisponible : », « Projet indisponible », « Catalogue modifié », « Aucun projet n’est proposé pour le moment… », « La liste des projets n’a pas pu être chargée. », « Charger à nouveau », « Un projet choisi n’est plus proposé. Vérifiez à nouveau, puis retirez-le ou remplacez-le. », « Un projet choisi n’est plus proposé. Retirez-le avant l’envoi. », « Les documents ou projets de cette question ne sont plus disponibles. » |

## Verification

On 2026-12-28, full Playwright suite in 6 isolated shards, `--global-timeout=0`: 198/198. Vitest: 1248. Typecheck and build: OK.

## Review

Round 1, separate session, covering this story and the joints between the stories of the epic: PASS, 4 minor, all about the accuracy of this record, corrected. No code changed after the full run.
