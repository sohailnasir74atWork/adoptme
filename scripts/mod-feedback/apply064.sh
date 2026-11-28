#!/usr/bin/env bash
#
# Apply supabase/064_mod_feedback_v2.sql (fair mod feedback: thanks,
# approval-gated thank-you notes, private star ratings, month summary) to the
# LINKED Supabase project in one transaction, then check it.
# Needs 063b_mod_feedback.sql already applied (it is, on kvtbtzhtcaanhjblyick).
# Tested first: node scripts/mod-feedback/test064.mjs
#
#   ./scripts/mod-feedback/apply064.sh           # apply, then check
#   ./scripts/mod-feedback/apply064.sh --check   # read-only check
#
# Run from a checkout linked to kvtbtzhtcaanhjblyick (supabase/.temp/project-ref).
# Uses the Supabase CLI login (Keychain); ~/.supabase/access-token is stale.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
SQL_FILE="$ROOT/supabase/064_mod_feedback_v2.sql"
CLI=(npx --yes supabase@2.120.0)
[ -s "$SQL_FILE" ] || { echo "✖ $SQL_FILE not found." >&2; exit 1; }
[ -s "$ROOT/supabase/.temp/project-ref" ] || { echo "✖ project not linked (supabase/.temp/project-ref)." >&2; exit 1; }
cd "$ROOT"

if [ "${1:-}" != "--check" ]; then
  TMP="$(mktemp -t apply064).sql"
  { echo 'begin;'; cat "$SQL_FILE"; echo 'commit;'; } > "$TMP"
  "${CLI[@]}" db query --linked -f "$TMP"
  rm -f "$TMP"
  echo "✔ applied"
fi

CHECK="$(mktemp -t check064).sql"
cat > "$CHECK" <<'SQL'
select
  (select count(*) from pg_proc where proname in
     ('mod_feedback_thank', 'mod_feedback_rate', 'mod_feedback_my_month')) as new_functions,       -- 3
  (select count(*) from pg_tables where tablename = 'mod_feedback_thanks') as thanks_table,          -- 1
  (select count(*) from information_schema.columns
    where table_name = 'mod_feedback' and column_name in ('stars', 'appeal', 'blanket')) as new_cols, -- 3
  (select count(*) from pg_trigger where tgname = 'mod_feedback_thanks_restat') as triggers,         -- 1
  (select count(*) from cron.job where jobname = 'mod-feedback-ratings-retention') as cron_jobs,     -- 1
  (select count(*) from pg_proc where proname like 'mod_feedback_%'
      and has_function_privilege('anon', oid, 'execute')) as anon_functions,                         -- 2 (summary, list)
  has_table_privilege('authenticated', 'public.mod_feedback_thanks', 'select') as table_open,       -- false
  (select count(*) from public.mod_feedback where kind = 'public' and status = 'visible'
      and reviewed_at is null) as unreviewed_visible;                                                -- 0
SQL
"${CLI[@]}" db query --linked -f "$CHECK"
rm -f "$CHECK"
