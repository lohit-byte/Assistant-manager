#!/usr/bin/env bash
# Apply shared/migrations/*.sql in filename order, recording each applied file in
# public.schema_migrations. This replaces hand-pasting files into the Supabase
# SQL editor and makes "one missed file" impossible to miss silently.
#
# Usage:
#   shared/apply-migrations.sh            # apply every file not yet in the ledger
#   shared/apply-migrations.sh --dry-run  # print what would be applied
#   shared/apply-migrations.sh --bootstrap # mark all existing files applied
#                                         # (one-time for a database migrated by hand)
#
# The connection string comes from $DATABASE_URL or the repo .env
# (`DATABASE_URl` legacy spelling). It is never printed.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIGRATIONS_DIR="$REPO_ROOT/shared/migrations"

dburl="${DATABASE_URL:-}"
if [ -z "$dburl" ] && [ -f "$REPO_ROOT/.env" ]; then
  dburl="$(cd "$REPO_ROOT" && set -a && . ./.env && set +a && printf '%s' "${DATABASE_URl:-${DATABASE_URL:-}}")"
fi
if [ -z "$dburl" ]; then
  echo "FAIL  no database URL (set DATABASE_URL or repo .env)" >&2
  exit 1
fi

# Direct db.<ref>.supabase.co connections time out from some networks; the pooler
# is reachable. Rewrite the URL like the ship-check script does.
dburl="$(DBURL="$dburl" python3 - <<'PY'
import os, urllib.parse as u
raw = os.environ.get("DBURL", "")
p = u.urlsplit(raw)
host = p.hostname or ""
if host.startswith("db.") and host.endswith(".supabase.co"):
    ref = host.split(".")[1]
    user = p.username or "postgres"
    if "." not in user:
        user = user + "." + ref
    netloc = f"{u.quote(user, safe='')}:{u.quote(p.password or '', safe='')}@aws-0-ap-northeast-1.pooler.supabase.com:5432"
    raw = u.urlunsplit((p.scheme or "postgresql", netloc, p.path, p.query, p.fragment))
print(raw)
PY
)"

psqlq() { psql "$dburl" -v ON_ERROR_STOP=1 -tA "$@"; }

mode="apply"
case "${1:-}" in
  --dry-run) mode="dry-run" ;;
  --bootstrap) mode="bootstrap" ;;
  "") ;;
  *) echo "usage: $0 [--dry-run|--bootstrap]" >&2; exit 2 ;;
esac

psqlq -c "CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);" >/dev/null

mapfile -t files < <(cd "$MIGRATIONS_DIR" && ls -1 *.sql | sort)
if [ "${#files[@]}" -eq 0 ]; then
  echo "nothing to do: no migration files"
  exit 0
fi

if [ "$mode" = "bootstrap" ]; then
  for f in "${files[@]}"; do
    psqlq -c "INSERT INTO public.schema_migrations (version) VALUES ('$f') ON CONFLICT DO NOTHING;" >/dev/null
  done
  echo "PASS  bootstrapped ledger with ${#files[@]} file(s)"
  exit 0
fi

pending=0
for f in "${files[@]}"; do
  applied="$(psqlq -c "SELECT 1 FROM public.schema_migrations WHERE version = '$f';")"
  if [ -n "$applied" ]; then
    continue
  fi
  pending=$((pending + 1))
  echo "pending: $f"
done

if [ "$pending" -eq 0 ]; then
  echo "PASS  schema up to date ($(psqlq -c 'SELECT public.schema_version();'))"
  exit 0
fi

if [ "$mode" = "dry-run" ]; then
  echo "dry run: $pending file(s) pending"
  exit 0
fi

for f in "${files[@]}"; do
  applied="$(psqlq -c "SELECT 1 FROM public.schema_migrations WHERE version = '$f';")"
  [ -n "$applied" ] && continue
  echo "applying: $f"
  psql "$dburl" -v ON_ERROR_STOP=1 -q -f "$MIGRATIONS_DIR/$f"
  psqlq -c "INSERT INTO public.schema_migrations (version) VALUES ('$f') ON CONFLICT DO NOTHING;" >/dev/null
  echo "applied:  $f"
done
echo "PASS  schema now at $(psqlq -c 'SELECT public.schema_version();')"
