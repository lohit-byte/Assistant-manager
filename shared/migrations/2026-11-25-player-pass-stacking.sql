-- 2026-11-25 — Player Pass stacking.
--
-- A Player Pass bought before the current one ends must stack on top of it
-- (value-prorated into days of the newly purchased plan), never overlap it.
-- The grants are written by the payment webhooks with the service role, so the
-- only missing piece at the database level is "one active paid pass per
-- player": the partial unique index below makes two concurrent grants retry
-- and stack instead of inserting two overlapping passes.
--
-- The grant code retires the old rows before inserting the new one. This
-- migration first merges any overlapping active passes that already exist:
-- the row with the latest expiry is extended by the remaining days of the
-- other rows (so no paid time is lost) and the rest are retired.

WITH active_paid AS (
    SELECT id,
           discord_id,
           expires_at,
           ROW_NUMBER() OVER (
               PARTITION BY discord_id
               -- A yearly row is kept as the canonical one so a cheaper daily
               -- rate is never converted into fewer monthly days.
               ORDER BY (kind = 'player_yearly') DESC,
                        COALESCE(expires_at, 'infinity'::timestamptz) DESC,
                        id DESC
           ) AS rank
      FROM public.player_passes
     WHERE status = 'active'
       AND kind IN ('player_monthly', 'player_yearly')
       AND (external_ref IS NULL OR external_ref NOT LIKE 'trial:%')
       -- A group with a lifetime row (expires_at IS NULL) is left untouched:
       -- merging dated rows into it would silently drop their paid time.
       AND discord_id NOT IN (
           SELECT l.discord_id FROM public.player_passes l
            WHERE l.status = 'active'
              AND l.kind IN ('player_monthly', 'player_yearly')
              AND l.expires_at IS NULL
              AND (l.external_ref IS NULL OR l.external_ref NOT LIKE 'trial:%')
       )
)
UPDATE public.player_passes AS p
   SET expires_at = NOW() + make_interval(secs => m.remaining_seconds)
  FROM (
      SELECT a.id,
             a.rank,
             SUM(GREATEST(EXTRACT(EPOCH FROM (COALESCE(a.expires_at, NOW()) - NOW())), 0))
                 OVER (PARTITION BY a.discord_id) AS remaining_seconds
        FROM active_paid a
  ) AS m
 WHERE p.id = m.id
   AND m.rank = 1
   AND p.expires_at IS NOT NULL
   AND m.remaining_seconds > 0;

WITH active_paid AS (
    SELECT id,
           ROW_NUMBER() OVER (
               PARTITION BY discord_id
               -- A yearly row is kept as the canonical one so a cheaper daily
               -- rate is never converted into fewer monthly days.
               ORDER BY (kind = 'player_yearly') DESC,
                        COALESCE(expires_at, 'infinity'::timestamptz) DESC,
                        id DESC
           ) AS rank
      FROM public.player_passes
     WHERE status = 'active'
       AND kind IN ('player_monthly', 'player_yearly')
       AND (external_ref IS NULL OR external_ref NOT LIKE 'trial:%')
)
UPDATE public.player_passes AS p
   SET status = 'expired'
  FROM active_paid AS a
 WHERE p.id = a.id
   AND a.rank > 1
   AND p.status = 'active';

CREATE UNIQUE INDEX IF NOT EXISTS player_passes_one_active_paid
    ON public.player_passes (discord_id)
    WHERE status = 'active'
      AND kind IN ('player_monthly', 'player_yearly')
      AND (external_ref IS NULL OR external_ref NOT LIKE 'trial:%');

COMMENT ON INDEX public.player_passes_one_active_paid IS
    'One active paid Player Pass per player; a new purchase stacks by value-proration. Trial rows are excluded.';
