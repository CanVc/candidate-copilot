# Epic 2 Context: Explore BC's Documented Work Through a Reliable Evidence-Backed Conversation

<!-- Compiled from planning artifacts. Edit freely. Regenerate with compile-epic-context if planning docs change. -->

## Goal

Let recruiters anonymously explore BC’s documented work through questions and follow-ups, with public document eligibility frozen for each turn. Make factual passages inspectable, clarify ambiguity, acknowledge gaps, and recover interruptions without losing newer drafts. This epic delivers the global conversation for controlled development and evaluation, not recruiter launch.

## Stories

- Story 2.0: Define and Pilot the Content-Authoring Workflow
- Story 2.1: Prepare an Explicitly Public Knowledge Base
- Story 2.2: Build Reproducible Public Catalog and Search Artifacts
- Story 2.3: Activate a Coherent Local Public Publication
- Story 2.4: Find and Evaluate Public Evidence with Scoped Lexical Search
- Story 2.5: Start and Read an Isolated Anonymous Conversation
- Story 2.6: Enforce Fair and Private Conversation-Creation Limits
- Story 2.7: Admit One Immutable Global Question at a Time
- Story 2.8: Commit Complete Results Atomically and Replay Them Faithfully
- Story 2.9: Resolve Professional Intent, Boundaries and Clarification
- Story 2.10: Preserve Bounded Follow-Up and Clarification Context
- Story 2.11: Generate and Validate Answers Against Eligible Evidence
- Story 2.12: Integrate a Replaceable Real Provider with Safe Free-Quota Behavior
- Story 2.13: Bound Processing and Expose Honest Failure Outcomes
- Story 2.14: Evaluate Actual Global-Scope Answers Before UI Completion
- Story 2.15: Enter a French Portfolio Conversation with Optional Guidance
- Story 2.16: Read Answers and Inspect Passage-Local Source Excerpts
- Story 2.17: Compose the Next Question Without Altering the Sent One
- Story 2.18: Verify Unknown Outcomes and Recover the Original Submission Manually
- Story 2.19: Retry a Recorded Technical Failure in Its Original Context
- Story 2.20: Preserve Same-Tab Continuity Without Cross-Visit Identity
- Story 2.21: Restore Reading State and Observe Reloaded Work Without Resubmission
- Story 2.22: Complete Global-Conversation Copy and Accessibility Evidence

## Requirements & Constraints

- BC’s factual/comprehension approval of the three private pilots did not authorize publication. Keep private preparation out of Git and runtime; remote processing needs BC consent. The three approved fictional development copies need no new interviews or advance coverage gate. Keep fiction and non-attribution to BC explicit in standalone chunks and excerpts.
- Follow the requested or current question language; excerpts stay original. Clarify material ambiguity before search, redirect judgments to eligible professional facts, and refuse sensitive personal questions, commitments and rule bypasses. State limited support without guessing or widening scope.
- Warn against pasting secrets or sensitive data before free text; don’t automatically scan, block or mask visitor input. Test both model payloads with fictional inputs: no app-added credentials, private sources, unnecessary identifiers or unrelated personal data.
- Configurable limits: 1,000 characters (shared counting, no truncation), 20 admitted turns, 10 creations per trusted IP per UTC day. Use an atomic, short-lived pseudonymous counter, not linked to conversations; preserve existing access.

## Technical Decisions

- Derive artifacts from exact committed public Markdown with stable IDs, genuine review metadata and known UTC timestamps. Verify the content-addressed catalog before atomically replacing D1’s publication and index. Health, admission and retrieval share that authority.
- Core owns policy; D1 owns runtime state. Accept only same-origin browser JSON creation; reject invalid origin or contradictory Fetch Metadata before mutation/quota use. Authenticate before lookup using opaque tokens (hash at rest), not the visible UUID. Use no-store responses and neutral access failures. Retention ends at creation plus 90 × 24 hours.
- Atomically admit exact question/identity, count, scope and one fenced lease; no queue. Reject stale catalogs for new direct sends. Global has no Resource tokens but freezes **all active public document IDs**, not a wildcard. Later additions never enter scope; withdrawal fails closed at retrieval and factual finalization. Membership freezes, text does not. Saved replay ignores live publication and adds no turn or call, even at cap.
- Classify once with scoped public terms and bounded server history (initially 3,000 tokens, pending clarification first); neither supplies evidence. Refusal/clarification skip retrieval. Apply the allowlist **before** lexical FTS ranking; no Web/private fallback. Validate blocks, language tags and citations; save trusted excerpt text and actual cited provenance, never model metadata.
- Atomically commit the unique result, blocks, citation graph, outcome metadata and lease release under ownership/retention guards. POST/GET/replay agree. Initial budget: 30 seconds total, classifier ceiling 5 and about 2 reserved for finalization; lease 40, browser wait 45. No streaming, auto-retry, repair, failover or paid overage. Default to simulation; opt into Workers AI evaluation and verify actual quota/reset/billing.

## UX & Interaction Patterns

- French UI, approved warm-paper style. Show authorship, purpose, storage/BC review and actual simulation/provider path. Offer two or three suggestions (submit once) and free entry (no send). Keep mobile identity visible and *Quelques repères* initially open and collapsible. No contact CTA or mandatory context. Uncertain creation requires explicit fresh entry, possibly another allowance, without carrying suggested intent.
- Keep the bounded bottom composer editable during generic waiting; block competing sends. For an unknown result or a confirmed interruption, one question-local ↻ sends one POST of the exact same-ID envelope with the « obtain » action; the server replays, reports in progress (bounded reads, no POST), recovers, admits, or closes a refused never-admitted request so it can never be admitted later. Only recorded retryable failures get *Réessayer*: a new turn on admission, copying original text/scope. Both preserve original root context and newer edits.
- Group passage-local excerpts by distinct file: desktop tokens, mobile count control. Use non-displacing margin panel or bottom sheet; restore focus and reading position. Verify real keyboard, touch, screen-reader, contrast, reflow and keyboard-open geometry.
- Keep session-only credentials, immutable pending submission, one definitive rejection, separate draft and view references, never a transcript cache. Reconcile with authenticated state before sending. Reload-only observation: nonoverlapping reads every ~3 seconds for up to 45 seconds; its manual recheck is read-only. Prove reload versus copied/restored/new tabs; storage failure means volatile UI with notice.

## Cross-Story Dependencies

- Epic 1 supplies the local stack. Public copying precedes build, activation and retrieval evaluation. Before UI completion, human-review real-model interpretation, support, completeness, refusals and language separately from retrieval recall and deterministic tests. Measure recovery usage before adding limits.
- Epic 3 adds project selection; Epic 4 completes privacy/retention; Epic 5 verifies zero-cost release. BC must replace fiction with approved real evidence before launch evaluation. Critical failures block recruiter sharing.
