/**
 * Schema version this deploy expects.
 *
 * Mirror of the newest file in `shared/migrations/` (filename order). The live
 * database records every applied file in `public.schema_migrations`; the health
 * endpoint reports the highest one and the operator console warns when it does
 * not match this constant. Bump this line in the same commit that adds a
 * migration file.
 */
export const EXPECTED_SCHEMA_VERSION = '2026-12-03T23-59-player-pass-gift-coupons.sql'

/** Result of reading `public.schema_version()` for the operator console. */
export interface SchemaHealth {
  /** Highest applied migration file, or null when it could not be read. */
  version: string | null
  /** The file this deploy expects. */
  expected: string
  /** True only when the database is exactly at the expected version. */
  ok: boolean
  /** Why the version is unknown, when it is: null on a successful read. */
  reason: 'not_configured' | 'read_failed' | null
}
