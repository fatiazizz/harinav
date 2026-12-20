-- 004: Persistent daily usage counters for paid provider calls (cost control, AR-16).
-- One row per billing category per UTC day. Incremented atomically, so concurrent
-- requests cannot exceed the cap; survives server restarts. Contains no user data.

CREATE TABLE provider_usage_daily (
  sku         TEXT NOT NULL CHECK (char_length(sku) <= 60),
  usage_day   DATE NOT NULL,
  call_count  INTEGER NOT NULL DEFAULT 0 CHECK (call_count >= 0),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (sku, usage_day)
);
