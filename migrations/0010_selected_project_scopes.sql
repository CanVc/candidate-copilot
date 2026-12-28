-- A question may now be restricted to selected projects. Only the submitted_scope
-- CHECK changes; SQLite cannot alter it, so the dependent graph is rebuilt together
-- as in 0008: dropping the old parent first would cascade away evidence and leases.
CREATE TABLE messages_scope_upgrade (
  id TEXT PRIMARY KEY NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL CHECK (length(request_id) > 0),
  ordinal INTEGER NOT NULL CHECK (ordinal > 0),
  question TEXT NOT NULL,
  created_at TEXT NOT NULL,
  context_anchor_message_id TEXT NOT NULL,
  submission_identity TEXT NOT NULL CHECK (json_valid(submission_identity) AND (
    (json_extract(submission_identity, '$.kind') IS 'direct' AND context_anchor_message_id = id)
    OR (json_extract(submission_identity, '$.kind') IS 'retry' AND context_anchor_message_id <> id
      AND json_type(submission_identity, '$.retryOfRequestId') IS 'text'
      AND length(json_extract(submission_identity, '$.retryOfRequestId')) > 0
      AND json_extract(submission_identity, '$.retryOfRequestId') <> request_id))),
  submitted_scope TEXT NOT NULL CHECK (json_valid(submitted_scope)
    AND json_extract(submitted_scope, '$.version') IS 1
    AND json_type(submitted_scope, '$.resources') IS 'array'
    AND ((json_extract(submitted_scope, '$.mode') IS 'global_public' AND json_array_length(submitted_scope, '$.resources') = 0)
      OR (json_extract(submitted_scope, '$.mode') IS 'selected_resources' AND json_array_length(submitted_scope, '$.resources') > 0))
    AND json_type(submitted_scope, '$.eligibleDocumentIds') IS 'array'
    AND json_array_length(submitted_scope, '$.eligibleDocumentIds') > 0),
  root_result_cutoff INTEGER CHECK (root_result_cutoff >= 0),
  UNIQUE (conversation_id, request_id),
  UNIQUE (conversation_id, ordinal)
);
CREATE TABLE conversation_processing_leases_scope_upgrade (
  conversation_id TEXT PRIMARY KEY NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL CHECK (length(attempt_id) > 0 AND attempt_id <> request_id),
  processing_until INTEGER NOT NULL,
  FOREIGN KEY (conversation_id, request_id) REFERENCES messages_scope_upgrade(conversation_id, request_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE answers_scope_upgrade (
  id TEXT PRIMARY KEY NOT NULL,
  message_id TEXT NOT NULL UNIQUE REFERENCES messages_scope_upgrade(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('answered', 'partial', 'clarification', 'refused', 'failed')),
  language TEXT NOT NULL,
  error_json TEXT CHECK (error_json IS NULL OR json_valid(error_json)),
  created_at TEXT NOT NULL,
  context_reset INTEGER NOT NULL DEFAULT 0 CHECK (context_reset IN (0, 1) AND (context_reset = 0 OR status = 'clarification')),
  result_sequence INTEGER NOT NULL DEFAULT 0 CHECK (result_sequence >= 0),
  CHECK (((status = 'failed' AND error_json IS NOT NULL
    AND json_type(error_json, '$.message') = 'text' AND length(json_extract(error_json, '$.message')) > 0
    AND json_extract(error_json, '$.code') IN ('scope_unavailable', 'invalid_result', 'processing_unavailable')
    AND json_type(error_json, '$.retryable') IN ('true', 'false')
    AND ((json_extract(error_json, '$.retryable') = 1 AND json_extract(error_json, '$.retryMode') = 'new_request')
      OR (json_extract(error_json, '$.retryable') = 0 AND json_extract(error_json, '$.retryMode') = 'none'))
    AND (json_extract(error_json, '$.code') <> 'scope_unavailable' OR json_extract(error_json, '$.retryable') = 0))
    OR (status <> 'failed' AND error_json IS NULL)) IS 1)
);
CREATE TABLE answer_blocks_scope_upgrade (
  id TEXT PRIMARY KEY NOT NULL,
  answer_id TEXT NOT NULL REFERENCES answers_scope_upgrade(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL CHECK (sequence >= 0),
  kind TEXT NOT NULL CHECK (kind IN ('paragraph', 'summary', 'limitation', 'refusal', 'transition', 'clarification', 'error')),
  text TEXT NOT NULL CHECK (length(text) > 0),
  UNIQUE (answer_id, sequence),
  UNIQUE (answer_id, id)
);
CREATE TABLE source_excerpts_scope_upgrade (
  id TEXT PRIMARY KEY NOT NULL,
  answer_id TEXT NOT NULL REFERENCES answers_scope_upgrade(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL CHECK (sequence >= 0),
  response_local_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  source_chunk_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  source_title TEXT NOT NULL,
  section_title TEXT,
  source_path TEXT NOT NULL CHECK (source_path LIKE 'content/public/%.md'),
  source_revision TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  location TEXT NOT NULL,
  UNIQUE (answer_id, sequence),
  UNIQUE (answer_id, response_local_id),
  UNIQUE (answer_id, id)
);
CREATE TABLE answer_block_sources_scope_upgrade (
  answer_id TEXT NOT NULL,
  answer_block_id TEXT NOT NULL,
  source_excerpt_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence >= 0),
  PRIMARY KEY (answer_block_id, source_excerpt_id),
  UNIQUE (answer_block_id, sequence),
  FOREIGN KEY (answer_id, answer_block_id) REFERENCES answer_blocks_scope_upgrade(answer_id, id) ON DELETE CASCADE,
  FOREIGN KEY (answer_id, source_excerpt_id) REFERENCES source_excerpts_scope_upgrade(answer_id, id) ON DELETE CASCADE
);

INSERT INTO messages_scope_upgrade SELECT * FROM messages;
INSERT INTO conversation_processing_leases_scope_upgrade SELECT * FROM conversation_processing_leases;
INSERT INTO answers_scope_upgrade SELECT * FROM answers;
INSERT INTO answer_blocks_scope_upgrade SELECT * FROM answer_blocks;
INSERT INTO source_excerpts_scope_upgrade SELECT * FROM source_excerpts;
INSERT INTO answer_block_sources_scope_upgrade SELECT * FROM answer_block_sources;

DROP TABLE answer_block_sources;
DROP TABLE source_excerpts;
DROP TABLE answer_blocks;
DROP TABLE answers;
DROP TABLE conversation_processing_leases;
DROP TABLE messages;

ALTER TABLE messages_scope_upgrade RENAME TO messages;
ALTER TABLE conversation_processing_leases_scope_upgrade RENAME TO conversation_processing_leases;
ALTER TABLE answers_scope_upgrade RENAME TO answers;
ALTER TABLE answer_blocks_scope_upgrade RENAME TO answer_blocks;
ALTER TABLE source_excerpts_scope_upgrade RENAME TO source_excerpts;
ALTER TABLE answer_block_sources_scope_upgrade RENAME TO answer_block_sources;

CREATE INDEX answer_block_sources_by_answer ON answer_block_sources(answer_id, source_excerpt_id);
CREATE TRIGGER messages_immutable BEFORE UPDATE ON messages
BEGIN SELECT RAISE(ABORT, 'Immutable admitted message'); END;

-- Persist the immediate origin in submission_identity and its inherited root in
-- context_anchor_message_id. Earlier same-thread links cannot form a cycle.
CREATE TRIGGER messages_retry_origin BEFORE INSERT ON messages
WHEN json_extract(NEW.submission_identity, '$.kind') = 'retry' AND NOT EXISTS (
  SELECT 1 FROM messages origin JOIN answers a ON a.message_id = origin.id
  WHERE origin.conversation_id = NEW.conversation_id
    AND origin.request_id = json_extract(NEW.submission_identity, '$.retryOfRequestId')
    AND origin.ordinal < NEW.ordinal AND a.status = 'failed'
    AND json_type(a.error_json, '$.retryable') = 'true'
    AND json_extract(a.error_json, '$.retryMode') = 'new_request'
    AND origin.question = NEW.question AND origin.submitted_scope = NEW.submitted_scope
    AND origin.context_anchor_message_id = NEW.context_anchor_message_id
    AND origin.root_result_cutoff IS NEW.root_result_cutoff
)
BEGIN SELECT RAISE(ABORT, 'Invalid retry origin'); END;
