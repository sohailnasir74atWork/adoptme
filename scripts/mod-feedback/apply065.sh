#!/usr/bin/env bash
#
# Apply supabase/065_mod_rules.sql (Mod Rules acceptance, "Report this mod",
# mod concerns, mods blocked from the player form, 1-2 star ratings need a
# tag) to the LINKED Supabase project in one transaction, then check it.
# Needs 063b_mod_feedback.sql and 064_mod_feedback_v2.sql already applied.
# Tested first: node scripts/mod-feedback/test065.mjs
#
#   ./scripts/mod-feedback/apply065.sh           # apply, then check
#   ./scripts/mod-feedback/apply065.sh --check   # read-only check
#
# Run from a checkout linked to kvtbtzhtcaanhjblyick (supabase/.temp/project-ref).
# Uses the Supabase CLI login (Keychain); ~/.supabase/access-token is stale.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
SQL_FILE="$ROOT/supabase/065_mod_rules.sql"
CLI=(npx --yes supabase@2.120.0)
[ -s "$SQL_FILE" ] || { echo "✖ $SQL_FILE not found." >&2; exit 1; }
[ -s "$ROOT/supabase/.temp/project-ref" ] || { echo "✖ project not linked (supabase/.temp/project-ref)." >&2; exit 1; }
cd "$ROOT"

if [ "${1:-}" != "--check" ]; then
  TMP="$(mktemp -t apply065).sql"
  { echo 'begin;'; cat "$SQL_FILE"; echo 'commit;'; } > "$TMP"
  "${CLI[@]}" db query --linked -f "$TMP"
  rm -f "$TMP"
  echo "✔ applied"
fi

CHECK="$(mktemp -t check065).sql"
cat > "$CHECK" <<'SQL'
select
  (select count(*) from pg_proc where proname in
     ('mod_feedback_report', 'mod_rules_status', 'mod_rules_accept', 'mod_concern_submit',
      'mod_rules_admin_list', 'mod_concern_admin_list', 'mod_concern_admin_done')) as new_functions,   -- 7
  (select count(*) from pg_tables where tablename in ('mod_rules_accepts', 'mod_concerns')) as tables, -- 2
  (select count(*) from information_schema.columns
    where table_name = 'mod_feedback' and column_name = 'report') as report_col,                       -- 1
  (select count(*) from pg_proc where proname like 'mod_feedback_%'
      and has_function_privilege('anon', oid, 'execute')) as anon_functions,                           -- 2 (summary, list)
  has_table_privilege('authenticated', 'public.mod_concerns', 'select') as concerns_open,              -- false
  has_table_privilege('authenticated', 'public.mod_rules_accepts', 'select') as accepts_open,          -- false
  (public._mfb_rules() ->> 'rulesVersion') as rules_version;                                           -- 1
SQL
"${CLI[@]}" db query --linked -f "$CHECK"
rm -f "$CHECK"
