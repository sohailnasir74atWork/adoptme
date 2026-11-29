#!/usr/bin/env bash
#
# Apply supabase/066_mod_tools_steps.sql (warn / delete / ban_request
# actions, mod_steps_for_user, ban_requests + RPCs, mod_leaderboard with
# warn / delete / no-reason counts) to the LINKED Supabase project in one
# transaction, then check it. Needs 029/030/038/039/046 (applied).
# Tested first: node scripts/mod-tools/test066.mjs
# The RTDB rules in database.rules.json are a separate step (see the
# feature log): deploy them only after mods are on the new build.
#
#   ./scripts/mod-tools/apply066.sh           # apply, then check
#   ./scripts/mod-tools/apply066.sh --check   # read-only check
#
# Run from a checkout linked to kvtbtzhtcaanhjblyick (supabase/.temp/project-ref).
# Uses the Supabase CLI login (Keychain); ~/.supabase/access-token is stale.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
SQL_FILE="$ROOT/supabase/066_mod_tools_steps.sql"
CLI=(npx --yes supabase@2.120.0)
[ -s "$SQL_FILE" ] || { echo "✖ $SQL_FILE not found." >&2; exit 1; }
[ -s "$ROOT/supabase/.temp/project-ref" ] || { echo "✖ project not linked (supabase/.temp/project-ref)." >&2; exit 1; }
cd "$ROOT"

if [ "${1:-}" != "--check" ]; then
  TMP="$(mktemp -t apply066).sql"
  { echo 'begin;'; cat "$SQL_FILE"; echo 'commit;'; } > "$TMP"
  "${CLI[@]}" db query --linked -f "$TMP"
  rm -f "$TMP"
  echo "✔ applied"
fi

CHECK="$(mktemp -t check066).sql"
cat > "$CHECK" <<'SQL'
select
  (select count(*) from pg_proc where proname in
     ('mod_steps_for_user', 'ban_request_create', 'ban_requests_admin_list', 'ban_request_decide',
      'ban_requests_mine', 'ban_requests_is_admin')) as new_functions,                              -- 6
  (select count(*) from pg_tables where tablename = 'ban_requests') as tables,                       -- 1
  (select count(*) from information_schema.columns
    where table_name = 'mod_actions' and column_name = 'item_count') as item_count_col,              -- 1
  (select pg_get_constraintdef(oid) like '%warn%' from pg_constraint
    where conname = 'mod_actions_action_check') as warn_allowed,                                     -- true
  (select count(*) from information_schema.columns
    where table_name = 'mod_actions' and column_name = 'target_email' and is_nullable = 'YES') as email_nullable, -- 1
  (select count(*) from pg_policies where tablename = 'ban_requests') as policies,                   -- 3
  has_function_privilege('anon', 'public.ban_request_create(text,text,text,text,text[],text)', 'execute') as anon_create; -- false
SQL
"${CLI[@]}" db query --linked -f "$CHECK"
rm -f "$CHECK"
