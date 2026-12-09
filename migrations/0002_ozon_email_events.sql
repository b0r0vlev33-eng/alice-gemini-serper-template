CREATE TABLE IF NOT EXISTS ozon_email_events (
  message_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  order_ref TEXT,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  notified_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_ozon_email_events_pending
  ON ozon_email_events(notified_at, received_at);
