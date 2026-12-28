---
title: 'Show immutable historical scope independently of next-turn edits'
type: 'feature'
created: '2026-12-28'
status: 'done'
route: 'owner-delegated (2026-12-28)'
baseline_commit: 'c4d1fd2'
---

## Intent

Each sent question shows the projects it was sent with, while the next one is being prepared. Source: `epics.md` Story 3.5.

## Rules

1. **One source.** `questionProjects` returns the scope recorded by the server as soon as a row exists; until then, the names captured with the question. Never the current choice or the current catalog.
2. **Order.** Both follow the recorded order (project identifiers), so the projects keep their places when the server's answer arrives. A name can still change then, if the project was renamed between the choice and the send: the recorded name wins.
3. **Place.** Inside the answer, right before its text; before that, in the waiting or interrupted question. No button. They wrap, so all stay in view, whereas the next question's projects stay in one scrolling row.
4. **A question about every document shows nothing**: no label, no empty band.
5. Captured names are never sent. The tab keeps them with the pending question (capsule version 4).
6. These projects are not citations: a visible « Projet(s) : » label precedes them, and sources keep their own labels and grouping by document.

## Verification

- Playwright, full suite in 6 isolated shards, `--global-timeout=0`: 190/190. Vitest: 1247. Typecheck and build: OK.
- Chromium only, simulated processing.

## Review

- Round 1, separate session (also covering the last small changes of Story 3.4): PASS, 5 minor. Fixed: visible label that tells projects from cited files; overlapping controls on a phone held sideways (new test from 320 to 844 px wide); a list left on « Chargement… » when the catalog changes while it is being read.
- Round 2: PASS, 1 minor (no test of that last case), handled in Story 3.7.
