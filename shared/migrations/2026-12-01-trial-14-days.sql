-- Trial length moved from 7 to 14 days (product policy, 2026-12-01).
-- New rows default to +14 days; existing trials keep their stored expiry.
ALTER TABLE guilds
  ALTER COLUMN trial_ends_at SET DEFAULT (NOW() + INTERVAL '14 days');
