#!/usr/bin/env bash
# Giveaway audience (migration 20261222120000): home countdown and push audience per giveaway, the everyone-readable
# giveaway_home_countdowns() and the announcer's recipients. Replaces invoke_send_web_push_edge with a logging stub to
# see who would be notified. SCRATCH/LOCAL DATABASES ONLY.
. "$(dirname "$0")/lib_subscription_harness.sh"

mkuser athlete; ATH=$U
mkuser athlete; PEND=$U; su -c "update public.profiles set approval_status='pending' where user_id='$PEND'" >/dev/null
mkuser athlete; GONE=$U; su -c "update public.profiles set disabled_at=now() where user_id='$GONE'" >/dev/null

PARTS='[{"name":"Dana"},{"name":"Noa"},{"name":"Maya"}]'
save() { # actor scheduled_at-sql home notify [id version] -> R
  local id=${5:-null} ver=${6:-null}
  [ "$id" != null ] && id="'$id'"
  R=$(api "$1" "select public.giveaway_save($id, $ver, 'Summer Giveaway', 'Free month', 'en', '{\"countdown_subtitle\":{\"text\":\"Who wins?\"},\"congrats_message\":{\"text\":\"Secret until the reveal\"}}'::jsonb, $2, '$PARTS'::jsonb, $3, $4)::text;" | tail -1)
}
homes() { api "$1" "select public.giveaway_home_countdowns()::text;" | tail -1; }

echo "== Saving the audience"
save "$M" "now() + interval '2 days'" null null; DEF=$(jf "$R" id)
expect "defaults: home none, notify managers" "none|managers" "$(su -c "select home_audience || '|' || notify_audience from public.giveaways where id='$DEF'")"
save "$M" "now() + interval '1 day'" "'everyone'" "'everyone'"; PUB=$(jf "$R" id)
expect "everyone stored" "everyone|everyone" "$(su -c "select home_audience || '|' || notify_audience from public.giveaways where id='$PUB'")"
save "$M" "now() + interval '1 day'" null null "$PUB" 1
expect "null keeps the stored audience on update" "everyone|everyone" "$(su -c "select home_audience || '|' || notify_audience from public.giveaways where id='$PUB'")"
save "$M" "now() + interval '1 day'" "'all'" null; contains "bad home audience refused" '"invalid_details"' "$R"
save "$M" "now() + interval '1 day'" null "'athletes'"; contains "bad notify audience refused" '"invalid_details"' "$R"
contains "8-argument call (app before this release) still works" '"ok": true' \
  "$(api "$M" "select public.giveaway_save(null, null, 't', 'p', 'en', '{}'::jsonb, null, '$PARTS'::jsonb)::text;")"
save "$ATH" "now() + interval '1 day'" "'everyone'" "'everyone'"; contains "athlete still cannot save" '"forbidden"' "$R"

echo "== Home countdowns"
H=$(homes "$ATH")
contains "athlete sees the everyone giveaway" "$PUB" "$H"
case "$H" in *"$DEF"*) fail "home none must stay hidden";; *) ok "home none stays hidden";; esac
contains "countdown copy is included" 'Who wins?' "$H"
case "$H" in *Secret*|*Dana*|*participant*|*winner*) fail "only countdown data may leak: $H";; *) ok "no participants, reveal copy or result";; esac
contains "coach sees it" "$PUB" "$(homes "$CO")"
contains "manager sees it" "$PUB" "$(homes "$M")"
contains "pending athlete refused" '"forbidden"' "$(homes "$PEND")"
contains "disabled user refused" '"forbidden"' "$(homes "$GONE")"
contains "anon cannot call" 'permission denied' "$(api_as anon "" "select public.giveaway_home_countdowns();")"
expect "athlete still cannot read the table" "0" "$(api "$ATH" "select count(*) from public.giveaways;" | tail -1)"
save "$M" "null" "'everyone'" null; NOW=$(jf "$R" id)
case "$(homes "$ATH")" in *"$NOW"*) fail "unscheduled giveaway has no countdown";; *) ok "unscheduled giveaway is not shown";; esac
save "$M" "now() - interval '7 hours'" "'everyone'" null; STALE=$(jf "$R" id)
case "$(homes "$ATH")" in *"$STALE"*) fail "6h+ past should be gone";; *) ok "gone 6 hours after its time";; esac
api "$M" "select public.giveaway_set_cancelled('$PUB', true);" >/dev/null
case "$(homes "$ATH")" in *"$PUB"*) fail "cancelled should be gone";; *) ok "gone once cancelled";; esac
api "$M" "select public.giveaway_set_cancelled('$PUB', false);" >/dev/null
api "$M" "select public.conduct_giveaway_draw('$PUB');" >/dev/null
case "$(homes "$ATH")" in *"$PUB"*) fail "drawn should be gone";; *) ok "gone once drawn";; esac

echo "== Announcer recipients"
su -c "update public.giveaways set due_notified_at = now() where due_notified_at is null" >/dev/null
su -c "create table if not exists public._t_push_log (user_id uuid, data jsonb);
  create or replace function public.invoke_send_web_push_edge(p_user_id uuid, p_title text, p_body text, p_data jsonb default '{}'::jsonb)
  returns void language sql as \$\$ insert into public._t_push_log values (p_user_id, p_data) \$\$;" >/dev/null
EXPECT_ALL=$(su -c "select count(*) from public.profiles where disabled_at is null and (role = 'manager' or (role in ('athlete','coach') and approval_status = 'approved'))")
EXPECT_MGR=$(su -c "select count(*) from public.profiles where disabled_at is null and role = 'manager'")

save "$M" "now() - interval '1 minute'" null "'everyone'"; E=$(jf "$R" id)
expect "announced" "1" "$(su -c "select public._giveaways_announce_due()")"
expect "everyone: every approved active user once" "$EXPECT_ALL" "$(su -c "select count(distinct user_id) from public._t_push_log where data->>'giveaway_id'='$E'")"
expect "pending athlete not notified" "0" "$(su -c "select count(*) from public._t_push_log where user_id='$PEND'")"
expect "disabled athlete not notified" "0" "$(su -c "select count(*) from public._t_push_log where user_id='$GONE'")"
expect "athlete push opens the read-only countdown" "/giveaway/$E" "$(su -c "select data->>'url' from public._t_push_log where user_id='$ATH'")"
expect "manager push opens the giveaway" "/manager/giveaways/$E" "$(su -c "select data->>'url' from public._t_push_log where user_id='$M'")"

su -c "truncate public._t_push_log" >/dev/null
save "$M" "now() - interval '1 minute'" null null; MG=$(jf "$R" id)
expect "announced" "1" "$(su -c "select public._giveaways_announce_due()")"
expect "managers only: managers" "$EXPECT_MGR" "$(su -c "select count(distinct user_id) from public._t_push_log where data->>'giveaway_id'='$MG'")"
expect "managers only: no athlete or coach" "0" "$(su -c "select count(*) from public._t_push_log l join public.profiles p using (user_id) where p.role <> 'manager'")"
su -c "drop table public._t_push_log" >/dev/null

finish
