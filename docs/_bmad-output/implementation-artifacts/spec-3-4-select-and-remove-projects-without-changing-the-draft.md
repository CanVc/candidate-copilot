---
title: 'Select and remove projects without changing the draft'
type: 'feature'
created: '2026-12-28'
status: 'done'
route: 'owner-delegated (2026-12-28)'
baseline_commit: 'a7b28b4'
---

## Intent

An optional list of projects, opened on demand, limits the next questions to the chosen ones. Source: `epics.md` Story 3.4.

## Rules

1. **One press, one project.** Adding or removing changes one project at once: no confirmation step, no limit, no duplicate. The list stays open. The draft, its revision and every sent question stay as they are.
2. **Kept after a send** until removed. Without a chosen project, the next question covers all public documents.
3. **The question carries exactly the chosen projects.** An answer limited to any other set never settles it. The server alone decides what those projects contain.
4. **Trusted list only.** The projects come from the announced public file, whose revision and SHA-256 are verified in the browser. Otherwise the list says it could not be loaded and offers « Charger à nouveau ». Questions without a project remain possible.
5. **One shared surface** with the sources (`Surface.tsx`): a panel in the free right margin, otherwise a modal bottom sheet. Opening one closes the other. The conversation never moves. Focus returns to « + Ressources »; Escape while writing stays in the draft.
6. **Chosen projects** appear above the draft in one scrolling row, never wrapped or counted as « +N ». A long name is shortened visually so that its neighbour stays in sight; its accessible name is complete. After a removal, focus goes to the next project, else the previous one, else the draft.
7. The tab keeps the chosen projects for a reload (capsule version 3; an older capsule starts fresh). Catalog changes and unavailable projects: Story 3.7.

« + Ressources » is the wording proposed in the UX documents; it awaits BC's approval, like the other texts.

## Verification

- Playwright, full suite in 6 isolated shards, `--global-timeout=0`: 188/188. Vitest: 1246. Typecheck and build: OK.
- Chromium only, simulated processing. The accessibility audit covers the list and the chosen projects at the five sizes. No real phone or screen reader.
- On a narrow and low screen (phone keyboard open), « + Ressources » shares the label's line, so that every control still fits.

## Review

- Round 1, separate session: BLOCK. With a project chosen, after a republication and « Vérifier à nouveau », « Envoyer » was active but did nothing. Rule: the catalog identity is forgotten only when a block arrives, never by an edit made under it. The browser test fails without the rule. 4 minor findings fixed.
- Round 2: PASS, 1 minor (a late failure erased a list already read), fixed.
- After round 2: that fix, and the small-screen layout found by the full suite. Both are submitted to the reviewer of Story 3.5.
