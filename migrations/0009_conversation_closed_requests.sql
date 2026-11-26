-- A request the service refused to admit on an explicit « Obtenir la réponse »
-- is closed: the same requestId can never be admitted afterwards, so a delayed
-- original POST cannot land after the visitor was told it was not sent.
-- Only never-admitted requests are closed; parent deletion cascades the row.
CREATE TABLE conversation_closed_requests (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL CHECK (length(request_id) > 0),
  reason TEXT NOT NULL CHECK (reason IN ('invalid_request', 'invalid_scope', 'invalid_retry', 'catalog_stale',
    'scope_unavailable', 'turn_limit_reached', 'provider_unavailable', 'conversation_busy')),
  closed_at TEXT NOT NULL,
  PRIMARY KEY (conversation_id, request_id)
);
