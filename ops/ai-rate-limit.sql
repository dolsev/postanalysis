CREATE TABLE IF NOT EXISTS ai_api_requests (
  ip_key TEXT NOT NULL,
  occurred_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS ai_api_requests_by_ip ON ai_api_requests (ip_key, occurred_at);
CREATE INDEX IF NOT EXISTS ai_api_requests_by_time ON ai_api_requests (occurred_at);

CREATE TRIGGER IF NOT EXISTS ai_api_requests_expire
AFTER INSERT ON ai_api_requests
BEGIN
  DELETE FROM ai_api_requests WHERE rowid IN (
    SELECT rowid FROM ai_api_requests WHERE occurred_at <= unixepoch() - 600
    ORDER BY occurred_at LIMIT 32
  );
END;
