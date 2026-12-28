---
title: 'Complete global-conversation copy and accessibility evidence'
type: 'feature'
created: '2026-12-28'
status: 'done'
route: 'owner-delegated (2026-12-28)'
baseline_commit: '07f1093'
---

## Intent

Make the complete global conversation understandable and operable, measure what is really rendered, and assemble the evidence and open decisions of Epic 2. Source: `epics.md` Story 2.22.

## Changes

- The conversation shows its identifier, and says that the tab keeps the draft, an unconfirmed question and the access for a reload only. That second sentence is absent when the browser refuses the storage.
- Lost access uses the contract's sentence: « Cette conversation n’est plus accessible. Vous pouvez en démarrer une nouvelle. »
- Escape pressed while writing closes the side panel and leaves the visitor in the draft (P1 noted in 2.17).
- Links have a target of at least 24 px.

## Measured evidence (Chromium, `tests/e2e/accessibility.spec.ts`)

At 1280 px, 1600 px (sources in the side panel), 320×640 px, 320×200 px (a 1280×800 screen at 400 % zoom) and with text at 200 %, for the entry, empty conversation, too long draft, answer, sources, waiting, refused question, recorded failure, unknown result, question limit, conversation unreadable after a reload, lost access and creation limit:

| Check | Bound |
| --- | --- |
| Contrast of every visible text, disabled controls included | 4.5:1 (3:1 for large text) |
| Text size | 12 px |
| Buttons, links, guide and draft | 24 × 24 px |
| Accessible name of buttons, links, field, dialogs, regions, exchanges | present |
| Horizontal overflow of the page, reading pane, draft area and sources | none |
| Identifiers, references, heading order, single title, running animation | valid, none running |

Another test proves that the audit detects each kind of fault in the table (the accessible name on a button). The whole path is also run with the keyboard alone (order, visible focus, return of focus), and the announcements of waiting, result, failure and unknown result are read from the single live region. Touch, bounded draft area with a keyboard-sized viewport and dialog focus are covered by `portfolio-entry`, `passage-viewer` and `session-continuity`.

**A10:** muted `#68716c` on paper `#f3f0e8` measures about 4.4:1, under the 4.5:1 bound, but no rendered text uses this pair: muted text only appears on warm white. The audit fails if that changes. The palette is unchanged.

**Not measured by the audit:** contrast of borders (the draft field's border is pale), the diagnostic page, an uncertain creation, answers citing several files, access lost while reading. The reviewer measured these once, except the uncertain creation, and found no fault. No web font is loaded: sizes are those of the fallback fonts.

This is not a certification, and none of it replaces a person using a real screen reader, phone or on-screen keyboard.

## Epic 2 acceptance record

The local, simulated global conversation is complete. It is **not** authorized for recruiters before Epics 4 and 5. No critical finding is waived. Still open, for BC:

| Story | What is missing | Who |
| --- | --- | --- |
| 2.6 | Evidence on the hosted service, and cleanup with a very large backlog (`sprint-status.yaml`, `deferred-work.md`). | Before launch |
| 2.12 AC1/AC5 | One successful real answer from the provider. The single pilot made one classifier attempt and got no answer. A new call needs an explicit authorization. | BC |
| 2.13 AC4 (A08) | Decide on an extra limit once real usage of interrupted and recovered questions is measured. | BC |
| 2.14 AC1–AC4 | Human judgment of real answers: understanding, support, languages, refusals. | BC, after 2.12 |
| 2.15 | Name, role and place to display (« non renseigné » today), approval of the French texts. | BC |
| 2.16, 2.17, 2.22 | Reading on a real phone, on-screen keyboard and screen reader; approval of the texts, including the new sentences above. | BC |
| 2.20 | Firefox and Safari; choice for a reload during a service outage (`deferred-work.md`). | BC / before launch |
| 2.21 AC3 | Confirm the single ↻ after an exhausted observation. | BC |

## Review

Round 1 (separate session): no blocking finding. Six minor ones; fixed: contradictory sentence with blocked storage, one 22 px target at low height, audit sizes and fault detection, evidence limits, acceptance record.

The full suite then found that Escape no longer returned to the citation from controls other than the draft; the rule is now limited to the draft. Round 2 (read only): no blocking finding.

## Verification

On 2026-12-28, on the committed candidate: typecheck and build passed, Vitest 1219 passed. Full Playwright suite (8 parallel parts): 178 of 179 passed. The remaining one, a database upgrade script unrelated to this story, reached its 25 s limit under that parallel load; alone it takes 9.5 s and passed 3 of 3. Simulated processing only, Chromium only.
