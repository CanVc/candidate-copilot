---
title: 'Preserve same-tab continuity without cross-visit identity'
type: 'feature'
created: '2026-12-28'
status: 'done'
route: 'owner-delegated (2026-12-28)'
baseline_commit: '1bdf492d7adf9853e89b94a506fb5fb4e90f8afe'
---

## Intent

Reloading the active tab continues the conversation; any other arrival starts fresh. Source: `epics.md` Story 2.20, Runtime Contracts §5. Reading position, guide, cursor and the source viewer after a reload belong to 2.21.

## Rules

1. The tab keeps one versioned value in `sessionStorage`: access, the exact pending request, one not-admitted question, the draft and its revision, the last refused length. Never the transcript, an answer or an excerpt. It is written synchronously on every state change, therefore before any POST.
2. Two independent signals are required to use it: the browser reports a `reload`, **and** the previous document recorded its departure (wall-clock time) no earlier than 10 s before this navigation began. The mark is consumed on arrival. Every other arrival erases everything and shows the entry.
3. After a reload nothing can be sent, not even with ↻, until the authenticated transcript has been read. That first read installs the server's transcript as a whole; the pending question appears once. A failed read offers « Vérifier à nouveau ».
4. A question kept as not admitted but found on the server becomes its recorded turn; the draft stays.
5. If a write fails, the older copy is removed (it would restore a state without its pending request) and the page says that a reload cannot continue. A reload then starts from an explicit entry. No durable fallback.
6. A live page brought back by the browser (BFCache) continues, unless another visit replaced its conversation in the tab.
7. A new conversation, lost access or an invalid value erases everything kept.

## Lifecycle evidence (Chromium 1248, real tab and session commands)

| Arrival | Reported type | Departure mark | Result |
| --- | --- | --- | --- |
| Reload (browser, script) | `reload` | after the navigation began | continues |
| Reload after a failed reload (service down) | `navigate` | present | fresh (known limit) |
| Same address opened again after leaving | `navigate` | present | fresh |
| Duplicated tab | `back_forward` | none | fresh |
| Closed then reopened tab | `back_forward` | before the navigation began | fresh |
| Session restored after closing the browser | `back_forward` | none | fresh |
| Tab opened by this page (storage copied) | `navigate` | none | fresh |
| New visit in the same tab | `navigate` | present | fresh |
| Back to a live page | no new document | — | continues, or fresh if replaced |

Limits: reloading while the service is unreachable loses the draft and the access, because Chromium reports the next successful reload like a new visit and no signal separates the two safely (deferred, for BC). Only Chromium is installed here; Firefox and Safari remain to be checked before launch. A tab discarded by the browser to save memory, or a crash, leaves no mark and starts fresh. The application opens no new tab, so no `noopener` is needed today.

## Code Map

- `frontend/src/session-capsule.ts` (kept value, arrival, departure), `frontend/src/composer-state.ts` (`unread`, `restoredComposer`, `resumedComposer`, `adoptTranscript`), `frontend/src/PortfolioEntry.tsx`
- `tests/bootstrap/session-capsule.test.ts`, `tests/bootstrap/composer-invariants.test.ts` (random reloads), `tests/e2e/session-continuity.spec.ts`

## Verification

On 2026-12-28, on the committed candidate: typecheck and build passed, 45 workstation checks, Vitest 1217 passed, full Playwright suite 158 passed (eight network-isolated shards). Simulated processing only.

## Review

Round 1 (separate session): the departure mark used a clock that lags in a page left open (conversation lost on reload after about 7 minutes here): fixed with wall-clock time. A reload after a service outage is taken for a new visit: round 2 showed that the attempted rule could reopen an old conversation in a new visit, so it was removed and the limit recorded. Three minor findings fixed: field read-only during the first read after a reload, a replaced live page erasing the newer conversation, refused length forgotten. Round 3: no blocking finding left.
