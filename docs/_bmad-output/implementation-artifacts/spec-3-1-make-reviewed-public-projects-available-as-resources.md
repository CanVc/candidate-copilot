---
title: 'Make reviewed public projects available as resources'
type: 'feature'
created: '2026-12-28'
status: 'in-review'
route: 'owner-delegated (2026-12-28)'
baseline_commit: 'de55b86'
---

## Intent

Let BC publish reviewed project descriptors with explicit document maps and stable identities. Source: `epics.md` Story 3.1; `RUNTIME-CONTRACTS.md` §2.

## Already delivered by 2.2 and 2.3, reused as is

Descriptor schema, overlaps, duplicate/empty/dangling/private maps and missing review refused, descriptors as evidence only when mapped, atomic activation, content-addressed catalog without a count cap.

## Added

- **An identity never comes back.** Certifying a commit reads the first-parent history of `content/public/`: a `document_id` or `resource_id` absent from any earlier version cannot return (`ID_REUSED`). Renaming, moving and editing keep it. Only a version where every file declares its own identities, without duplicates, can prove a removal: a mistake that the tool refuses, once corrected, condemns nothing. An identity replaced by another valid one, then restored, stays refused. An identity added and removed only on a merged side branch is not seen; the project has no merge. A truncated history is refused (`HISTORY_INCOMPLETE`).
- **Three draft descriptors**, `tests/fixtures/project-descriptors/`, one per approved fictional sheet. They feed the tests of Epic 3 and are proposals for BC. They are not in `content/public/` and carry no review signature, so a plain copy is refused.
- A test shows that publishing projects and renaming documents leaves saved answers and sources identical.

Restoring a project deleted by mistake therefore needs new identities: the contract forbids reuse without exception.

## Open for BC (OPEN-1)

Choose the projects, names, descriptions and attached documents. **AC1 is not met until then**, and the local application shows no project. To accept the drafts: copy them to `content/public/resources/`, fill `reviewed_by` and `reviewed_at`, replace the draft warning, commit, build, activate.

## Review

Round 1 (separate session): one blocking finding, reproduced and fixed by a rule (a corrected frontmatter mistake condemned the identity); five minor ones, fixed or recorded above. Round 2: the same rule extended to a duplicate identity (blocking, reproduced, fixed). Round 3: no finding.

## Verification

On 2026-12-28: typecheck and build passed, full Playwright suite 178 of 178. The round 2 correction (one line in the validator) came after that run: Vitest 1235 passed and the publication and retrieval browser tests passed again on the committed candidate.
