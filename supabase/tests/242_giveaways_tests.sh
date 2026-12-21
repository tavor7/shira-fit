#!/usr/bin/env bash
# Giveaways (migration 20261221120000): manager-only access, validation, the one-time idempotent draw, result
# immutability, delete, uniform randomness, concurrent draws and the "it's time" announcer. Drives the real RPCs over
# an `authenticator` connection. SCRATCH/LOCAL DATABASES ONLY.
. "$(dirname "$0")/lib_subscription_harness.sh"

mkuser athlete; ATH=$U
M2=""; mkuser manager; M2=$U

names() { # count [prefix] -> jsonb array of {name}
  su -c "select jsonb_agg(jsonb_build_object('name', '${2:-P}' || g)) from generate_series(1, $1) g"
}
save() { # actor json-participants [scheduled_at sql] [id] [version] -> R
  local sched=${3:-null} id=${4:-null} ver=${5:-null}
  [ "$id" != null ] && id="'$id'"
  R=$(api "$1" "select public.giveaway_save($id, $ver, 'Winter Giveaway', 'One month', 'en', '{}'::jsonb, $sched, '$2'::jsonb)::text;" | tail -1)
}
draw() { api "$1" "select public.conduct_giveaway_draw('$2')::text;" | tail -1; }

echo "== Access: only managers read or change giveaways"
save "$M" "$(names 5)"; contains "manager creates" '"ok": true' "$R"; G=$(jf "$R" id)
for who in "$ATH" "$CO"; do
  expect "non-manager sees no giveaways" "0" "$(api "$who" "select count(*) from public.giveaways;" | tail -1)"
  expect "non-manager sees no entries" "0" "$(api "$who" "select count(*) from public.giveaway_participants;" | tail -1)"
  contains "non-manager cannot create" '"forbidden"' "$(api "$who" "select public.giveaway_save(null, null, 't', 'p', 'en', '{}', null, '[]')::text;")"
  contains "non-manager cannot draw" '"forbidden"' "$(draw "$who" "$G")"
  contains "non-manager cannot delete" '"forbidden"' "$(api "$who" "select public.giveaway_delete('$G')::text;")"
  contains "non-manager cannot reschedule" '"forbidden"' "$(api "$who" "select public.giveaway_reschedule('$G', null)::text;")"
done
contains "anon cannot read" 'permission denied' "$(api_as anon "" "select count(*) from public.giveaways;")"
contains "anon cannot draw" 'permission denied' "$(api_as anon "" "select public.conduct_giveaway_draw('$G');")"
expect "second manager sees it" "1" "$(api "$M2" "select count(*) from public.giveaways where id='$G';" | tail -1)"
contains "no direct insert, even for a manager" 'permission denied' "$(api "$M" "insert into public.giveaway_participants (giveaway_id, display_name, position) values ('$G','x',99);")"
contains "no direct update" 'permission denied' "$(api "$M" "update public.giveaways set title='x' where id='$G';")"
contains "no direct delete" 'permission denied' "$(api "$M" "delete from public.giveaways where id='$G';")"
contains "internal picker is not callable" 'permission denied' "$(api "$M" "select public._giveaway_random_index(5);")"
contains "announcer is not callable" 'permission denied' "$(api "$M" "select public._giveaways_announce_due();")"
contains "server clock" '20' "$(api "$M" "select public.giveaway_server_now();" | tail -1)"

echo "== Validation"
save "$M" '[{"name":"Noa Levi"},{"name":" noa  levi "}]'; contains "same name twice is a duplicate" 'duplicate_participant' "$R"
save "$M" '[{"name":"Noa Levi","tag":"Tue"},{"name":"Noa Levi","tag":"Thu"}]'; contains "same name with different tags is fine" '"ok": true' "$R"
save "$M" '[{"name":"נועה לוי"},{"name":"נֹועָה לוי"}]'; contains "Hebrew vowel marks do not make a new name" 'duplicate_participant' "$R"
save "$M" "$(names 1001)"; contains "more than 1,000 entries refused" 'too_many_participants' "$R"
save "$M" "$(names 1000)"; contains "1,000 entries accepted" '"ok": true' "$R"; BIG=$(jf "$R" id)
BEFORE=$(su -c "select count(*) from public.giveaways")
save "$M" '[{"name":""}]'; contains "blank name refused" 'invalid_participants' "$R"
save "$M" '[{"tag":"x"}]'; contains "missing name refused" 'invalid_participants' "$R"
LONG=$(printf 'x%.0s' $(seq 1 81))
save "$M" "[{\"name\":\"$LONG\"}]"; contains "81-char name refused" 'invalid_participants' "$R"
expect "refused saves left nothing behind" "$BEFORE" "$(su -c "select count(*) from public.giveaways")"
c() { api "$M" "select public.giveaway_save(null, null, 't', 'p', 'he', '$1'::jsonb, null, '[]')::text;" | tail -1; }
contains "unknown content key refused" 'invalid_content' "$(c '{"nope":{"text":"x"}}')"
contains "hiding a required field refused" 'invalid_content' "$(c '{"intro_title":{"hidden":true}}')"
contains "hiding an optional field accepted" '"ok": true' "$(c '{"closing_message":{"hidden":true}}')"
contains "over-length text refused" 'invalid_content' "$(c "{\"winner_headline\":{\"text\":\"$(printf 'y%.0s' $(seq 1 41))\"}}")"
contains "blank custom text refused" 'invalid_content' "$(c '{"winner_headline":{"text":"   "}}')"
contains "custom Hebrew text accepted" '"ok": true' "$(c '{"winner_headline":{"text":"והזוכה בהגרלה"},"intro_title":{"text":null}}')"

echo "== Editing and version check"
V=$(su -c "select version from public.giveaways where id='$G'")
save "$M" "$(names 6)" null "$G" "$V"; contains "edit with current version" '"ok": true' "$R"
save "$M" "$(names 7)" null "$G" "$V"; contains "stale version refused" 'version_conflict' "$R"
expect "entries replaced" "6" "$(su -c "select count(*) from public.giveaway_participants where giveaway_id='$G'")"

echo "== Draw"
save "$M" "$(names 1)"; ONE=$(jf "$R" id)
contains "one entry cannot be drawn" 'not_enough_participants' "$(draw "$M" "$ONE")"
R1=$(draw "$M" "$G"); contains "draw succeeds" '"already_drawn": false' "$R1"
W1=$(jf "$R1" draw,winner_participant_id)
R2=$(draw "$M2" "$G"); contains "second call returns the saved result" '"already_drawn": true' "$R2"
expect "same winner" "$W1" "$(jf "$R2" draw,winner_participant_id)"
expect "one draw row" "1" "$(su -c "select count(*) from public.giveaway_draws where giveaway_id='$G'")"
expect "giveaway completed" "completed" "$(su -c "select status from public.giveaways where id='$G'")"
expect "winner is one of the entries" "1" "$(su -c "select count(*) from public.giveaway_participants where giveaway_id='$G' and id='$W1'")"
expect "frozen entries match" "6" "$(su -c "select jsonb_array_length(entries) from public.giveaway_draws where giveaway_id='$G'")"
expect "winner index points at the winner" "$W1" "$(su -c "select entries -> winner_index ->> 'id' from public.giveaway_draws where giveaway_id='$G'")"
V=$(su -c "select version from public.giveaways where id='$G'")
save "$M" "$(names 6)" null "$G" "$V"; contains "entries locked after the draw" 'not_editable' "$R"
contains "schedule locked after the draw" 'not_editable' "$(api "$M" "select public.giveaway_reschedule('$G', now())::text;")"
contains "cannot cancel a drawn giveaway" 'already_drawn' "$(api "$M" "select public.giveaway_set_cancelled('$G', true)::text;")"
contains "copy can still change" '"ok": true' "$(api "$M" "select public.giveaway_update_content('$G', $V, 'he', '{\"congrats_message\":{\"text\":\"מזל טוב\"}}')::text;")"
expect "and the result did not" "$W1" "$(jf "$(draw "$M" "$G")" draw,winner_participant_id)"
contains "draw row cannot be updated" 'giveaway_draw_immutable' "$(su -c "update public.giveaway_draws set winner_index=0 where giveaway_id='$G'" 2>&1)"
contains "draw row cannot be deleted alone" 'giveaway_draw_immutable' "$(su -c "delete from public.giveaway_draws where giveaway_id='$G'" 2>&1)"
R=$(draw "$M" "$BIG"); contains "1,000-entry draw" '"entries_count": 1000' "$R"

echo "== Cancel, restore, delete"
save "$M" "$(names 3)"; CG=$(jf "$R" id)
contains "cancel" '"cancelled"' "$(api "$M" "select public.giveaway_set_cancelled('$CG', true)::text;")"
contains "cancelled cannot be drawn" '"cancelled"' "$(draw "$M" "$CG")"
contains "restore" '"scheduled"' "$(api "$M" "select public.giveaway_set_cancelled('$CG', false)::text;")"
contains "delete completed giveaway" '"ok": true' "$(api "$M" "select public.giveaway_delete('$G')::text;")"
expect "giveaway, entries and draw gone" "0|0|0" "$(su -c "select (select count(*) from public.giveaways where id='$G') || '|' || (select count(*) from public.giveaway_participants where giveaway_id='$G') || '|' || (select count(*) from public.giveaway_draws where giveaway_id='$G')")"
contains "deleting again" 'not_found' "$(api "$M" "select public.giveaway_delete('$G')::text;")"
contains "drawing a deleted giveaway" 'not_found' "$(draw "$M" "$G")"

echo "== Uniformity (chi-square, p = 0.001)"
chi() { # n samples critical
  su -c "with s as (select public._giveaway_random_index($1) i from generate_series(1, $2)),
    c as (select g, (select count(*) from s where i = g) k from generate_series(0, $1 - 1) g)
    select case when (select count(*) from s where i < 0 or i >= $1) = 0
      and sum((k - $2::numeric / $1) ^ 2 / ($2::numeric / $1)) < $3 then 'uniform' else 'BIASED ' || sum((k - $2::numeric / $1) ^ 2 / ($2::numeric / $1)) end from c"
}
expect "n=2, 200k picks" "uniform" "$(chi 2 200000 10.83)"
expect "n=7, 200k picks" "uniform" "$(chi 7 200000 22.46)"
expect "n=1000, 200k picks" "uniform" "$(chi 1000 200000 1150)"
# End to end through the RPC: 900 real draws of a 3-entry giveaway.
E2E=$(api "$M" "do \$\$ declare n int; r jsonb; begin
  create temp table w(wi int) on commit drop;
  for n in 1..900 loop
    r := public.giveaway_save(null, null, 'u', 'p', 'en', '{}', null, '[{\"name\":\"a\"},{\"name\":\"b\"},{\"name\":\"c\"}]');
    insert into w select (public.conduct_giveaway_draw((r->>'id')::uuid) -> 'draw' ->> 'winner_index')::int;
    perform public.giveaway_delete((r->>'id')::uuid);
  end loop;
  raise notice 'E2E %', (select string_agg(k::text, ',' order by wi) from (select wi, count(*) k from w group by wi) x);
  raise notice 'CHI %', (select sum((k - 300.0) ^ 2 / 300.0) from (select count(*) k from w group by wi) x);
end \$\$;")
contains "every entry won sometimes" "E2E " "$E2E"
CHI=$(printf '%s' "$E2E" | sed -n 's/.*CHI \([0-9.]*\).*/\1/p')
expect "RPC draws uniform (chi2 < 13.82, df 2)" "t" "$(su -c "select $CHI < 13.82 and $(printf '%s' "$E2E" | sed -n 's/.*E2E \([0-9,]*\).*/\1/p' | tr ',' '\n' | wc -l) = 3")"

echo "== Concurrent draws get one result"
save "$M" "$(names 50)"; CC=$(jf "$R" id)
# Hold the giveaway row so both draws queue on the lock, then release.
( printf "begin; select 1 from public.giveaways where id='%s' for update; select pg_sleep(2); commit;\n" "$CC" | $PSQL -qAt >/dev/null ) &
LOCKER=$!
sleep 0.5
OUT1=$(mktemp); OUT2=$(mktemp)
( draw "$M" "$CC" >"$OUT1" ) & P1=$!
( draw "$M2" "$CC" >"$OUT2" ) & P2=$!
wait $P1 $P2 $LOCKER
A=$(cat "$OUT1"); B=$(cat "$OUT2"); rm -f "$OUT1" "$OUT2"
expect "both callers got the same winner" "$(jf "$A" draw,winner_participant_id)" "$(jf "$B" draw,winner_participant_id)"
expect "exactly one was the new draw" "1" "$(printf '%s\n%s\n' "$A" "$B" | grep -c '"already_drawn": false')"
expect "one draw row" "1" "$(su -c "select count(*) from public.giveaway_draws where giveaway_id='$CC'")"

echo "== It's-time announcer"
su -c "update public.giveaways set due_notified_at = now() where due_notified_at is null" >/dev/null
save "$M" "$(names 3)" "now() - interval '1 minute'"; DUE=$(jf "$R" id)
save "$M" "$(names 3)" "now() + interval '1 hour'"; LATER=$(jf "$R" id)
save "$M" "$(names 3)" "now() - interval '2 hours'"; OLD=$(jf "$R" id)
save "$M" "$(names 3)" "now() - interval '1 minute'"; CXL=$(jf "$R" id)
api "$M" "select public.giveaway_set_cancelled('$CXL', true);" >/dev/null
save "$M" "$(names 3)" "now() - interval '1 minute'"; DEL=$(jf "$R" id)
api "$M" "select public.giveaway_delete('$DEL');" >/dev/null
expect "announces only the due one" "1" "$(su -c "select public._giveaways_announce_due()")"
expect "due one marked" "t" "$(su -c "select due_notified_at is not null from public.giveaways where id='$DUE'")"
expect "long-past one marked, not announced" "t" "$(su -c "select due_notified_at is not null from public.giveaways where id='$OLD'")"
expect "future one untouched" "t" "$(su -c "select due_notified_at is null from public.giveaways where id='$LATER'")"
expect "cancelled one untouched" "t" "$(su -c "select due_notified_at is null from public.giveaways where id='$CXL'")"
expect "never twice" "0" "$(su -c "select public._giveaways_announce_due()")"
contains "reschedule the announced one" '"ok": true' "$(api "$M" "select public.giveaway_reschedule('$DUE', now() + interval '2 hours')::text;")"
expect "new time is pending again" "t" "$(su -c "select due_notified_at is null from public.giveaways where id='$DUE'")"
expect "not announced before its new time" "0" "$(su -c "select public._giveaways_announce_due()")"
api "$M" "select public.giveaway_reschedule('$LATER', now() - interval '10 seconds');" >/dev/null
expect "moved earlier, announced now" "1" "$(su -c "select public._giveaways_announce_due()")"
expect "notification default copy (en)" "Winter Giveaway is ready to draw." "$(su -c "select public._giveaway_notification_text(g, 'notification_body') from public.giveaways g where id='$LATER'")"
expect "custom copy with placeholders" "Draw: Winter Giveaway / One month" "$(su -c "select public._giveaway_notification_text(g, 'notification_title') from (select (jsonb_populate_record(g, jsonb_build_object('content', '{\"notification_title\":{\"text\":\"Draw: {title} / {prize}\"}}'::jsonb))) g from public.giveaways g where id='$LATER') x")"
echo "== Notifications: restore, edits and deletion"
# Cancelled before its time, restored before its time: announced once at the time.
save "$M" "$(names 3)" "now() + interval '1 hour'"; RST=$(jf "$R" id)
api "$M" "select public.giveaway_set_cancelled('$RST', true);" >/dev/null
api "$M" "select public.giveaway_set_cancelled('$RST', false);" >/dev/null
su -c "update public.giveaways set scheduled_at = now() - interval '5 seconds' where id='$RST'" >/dev/null
expect "restored giveaway is announced at its time" "1" "$(su -c "select public._giveaways_announce_due()")"
expect "and only once" "0" "$(su -c "select public._giveaways_announce_due()")"
# Cancelled after its announcement, then restored: no second notification.
api "$M" "select public.giveaway_set_cancelled('$RST', true);" >/dev/null
api "$M" "select public.giveaway_set_cancelled('$RST', false);" >/dev/null
expect "restore after the announcement does not notify again" "0" "$(su -c "select public._giveaways_announce_due()")"
# Editing text or entries (same time) keeps the announcement state; saving the same time again too.
V=$(su -c "select version from public.giveaways where id='$RST'")
SCHED=$(su -c "select scheduled_at from public.giveaways where id='$RST'")
save "$M" "$(names 4)" "'$SCHED'::timestamptz" "$RST" "$V"; contains "edit with the same time" '"ok": true' "$R"
expect "edit does not re-arm the notification" "t" "$(su -c "select due_notified_at is not null from public.giveaways where id='$RST'")"
contains "reschedule to the same time" '"ok": true' "$(api "$M" "select public.giveaway_reschedule('$RST', '$SCHED'::timestamptz)::text;")"
expect "same time does not re-arm the notification" "t" "$(su -c "select due_notified_at is not null from public.giveaways where id='$RST'")"
contains "content-only update" '"ok": true' "$(api "$M" "select public.giveaway_update_content('$RST', $(su -c "select version from public.giveaways where id='$RST'"), 'en', '{}')::text;")"
expect "content update does not re-arm the notification" "0" "$(su -c "select public._giveaways_announce_due()")"
# Due, then deleted before the job ran: nothing is announced.
save "$M" "$(names 3)" "now() - interval '1 minute'"; GONE=$(jf "$R" id)
api "$M" "select public.giveaway_delete('$GONE');" >/dev/null
expect "deleted before the job: nothing announced" "0" "$(su -c "select public._giveaways_announce_due()")"
# Available-now giveaways are never announced.
save "$M" "$(names 3)"; NOW_G=$(jf "$R" id)
expect "available-now giveaway never announced" "0" "$(su -c "select public._giveaways_announce_due()")"
expect "and never marked" "t" "$(su -c "select due_notified_at is null from public.giveaways where id='$NOW_G'")"
# Removed stage-label fields are refused, kept marketing fields accepted.
for k in intro_eyebrow participants_label countdown_caption draw_caption; do
  contains "removed field $k refused" 'invalid_content' "$(api "$M" "select public.giveaway_save(null, null, 't', 'p', 'he', '{\"$k\":{\"text\":\"x\"}}'::jsonb, null, '[]')::text;" | tail -1)"
done
expect "cron job registered" "1" "$(su -c "select count(*) from cron.job where jobname='giveaways-announce-due'")"

finish
