import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

/**
 * Deployment probe for the ship pipeline.
 *
 * Vercel exposes the deployed commit as `VERCEL_GIT_COMMIT_SHA`, so comparing
 * `commit` here with `git rev-parse HEAD` proves the push actually reached
 * production instead of just reaching GitHub.
 */
export function GET() {
  return NextResponse.json(
    {
      ok: true,
      commit: process.env.VERCEL_GIT_COMMIT_SHA ?? null,
      environment: process.env.VERCEL_ENV ?? 'local',
    },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } },
  )
}
