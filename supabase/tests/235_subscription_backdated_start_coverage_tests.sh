#!/usr/bin/env bash
# A subscription started from a past date decides the sessions from that date that already took place (owner decision
# 2026-11-29, migration 20261129200000). Drives the real RPCs. SCRATCH/LOCAL DATABASES ONLY (commits fixtures).
. "$(dirname "$0")/lib_subscription_harness.sh"

past() { su -c "select (date '$(lastsun "$1")' + $2)::date"; }   # weeks back, day (0=Sun..6=Sat)

echo "== Partial first week (start on a past Thursday): the start-date session is covered, the rest of the week is over quota"
mkuser athlete; A=$U
mksession "$(past 1 1)"; S0=$SX; past_reg "$A" "$S0" true; R0=$REG     # Monday, before the start
mksession "$(past 1 4)"; S1=$SX; past_reg "$A" "$S1" true; R1=$REG     # Thursday, the start date
mksession "$(past 1 5)"; S2=$SX; past_reg "$A" "$S2" true; R2=$REG     # Friday
mksub "$A" "$(past 1 4)" 2                                            # Thu+Fri => 1 that week
expect "session before the start date has no decision" "none" "$(cov "$R0")"
expect "start-date session covered" "true:" "$(cov "$R1")"
expect "second session that week over quota" "false:allowance_exceeded" "$(cov "$R2")"
expect "first month billed once" "360.00" "$(charges "$SUB")"

echo "== Full past weeks: allowance per week, completed sessions by date, paid stays paid, unpenalized no-show left alone"
mkuser athlete; A=$U
mksession "$(past 2 3)"; S3=$SX; past_reg "$A" "$S3" true; R3=$REG     # Wednesday, booked first
mksession "$(past 2 1)"; S1=$SX; past_reg "$A" "$S1" true; R1=$REG     # Monday
mksession "$(past 2 2)"; S2=$SX; past_reg "$A" "$S2" true; R2=$REG     # Tuesday
mksession "$(past 1 1)"; SP=$SX; past_reg "$A" "$SP" true; RP=$REG
su -c "update public.session_registrations set amount_paid=50, payment_method='cash' where id='$RP'" >/dev/null
mksession "$(past 1 2)"; SN=$SX; past_reg "$A" "$SN" false; RN=$REG    # no-show, not charged
mksession "$(wk 1 1)"; SF=$SX; register "$A" "$SF"; RF=$REG             # a future booking made before the subscription
mksub "$A" "$(lastsun 2)" 2
expect "Monday covered (earliest first)" "true:" "$(cov "$R1")"
expect "Tuesday covered" "true:" "$(cov "$R2")"
expect "Wednesday over quota although booked first" "false:allowance_exceeded" "$(cov "$R3")"
expect "session paid at regular price stays paid" "false:paid_at_regular_price" "$(cov "$RP")"
expect "unpenalized no-show gets no decision" "none" "$(cov "$RN")"
expect "existing future booking still evaluated" "true:" "$(cov "$RF")"

echo "== Only once, at the start: an ordinary reconcile still leaves an undecided past session alone"
mksession "$(past 1 3)"; SL=$SX; past_reg "$A" "$SL" true; RL=$REG
su -c "select public.subscription_reconcile_week('$SUB','$(lastsun 1)','group')" >/dev/null
mark "$RL" true
expect "past session added later is left without a decision" "none" "$(cov "$RL")"
BEFORE=$(su -c "select count(*) from public.subscription_registration_coverage where subscription_id='$SUB'")
su -c "select public._subscription_cover_backdated_sessions('$SUB')" >/dev/null
expect "pass is idempotent for decided weeks (only the new session is added)" "$((BEFORE+1))" "$(su -c "select count(*) from public.subscription_registration_coverage where subscription_id='$SUB'")"
expect "Monday still covered after a rerun" "true:" "$(cov "$R1")"
expect "the setting is cleared within the same transaction" "|cleared" "$(su -c "begin; select public._subscription_cover_backdated_sessions('$SUB'); select coalesce(current_setting('shirafit.subscription_backdated_start', true), '') || '|cleared'; commit;" | tail -n 1)"

echo "== Correcting a not-yet-billed start into the past covers the past session (no future bookings)"
mkuser athlete; A=$U; mksub "$A" "$(wk 2 0)" 2
mksession "$(past 1 1)"; S=$SX; past_reg "$A" "$S" true; RC=$REG
expect "outside the plan before the correction" "none" "$(cov "$RC")"
R=$(api "$M" "select public.correct_subscription_start_date('$SUB','$(lastsun 1)')::text;")
expect "correction applied" "true" "$(jf "$R" ok)"
expect "past session now covered" "true:" "$(cov "$RC")"

echo "== Correcting into the past with future bookings: the preview lists the newly decided session, apply covers it"
mkuser athlete; A=$U; mksub "$A" "$(wk 1 0)" 2
mksession "$(wk 1 1)"; S=$SX; register "$A" "$S"; RF=$REG
mksession "$(past 1 1)"; S=$SX; past_reg "$A" "$S" true; RC=$REG
R=$(api "$M" "select public.correct_subscription_start_date_with_future_registrations('$SUB','$(lastsun 1)',false)::text;")
expect "preview" "preview" "$(jf "$R" action)"
contains "preview lists the past session" "$RC" "$R"
expect "preview changed nothing" "none" "$(cov "$RC")"
R=$(api "$M" "select public.correct_subscription_start_date_with_future_registrations('$SUB','$(lastsun 1)',true)::text;")
expect "applied" "applied" "$(jf "$R" action)"
expect "past session covered" "true:" "$(cov "$RC")"
expect "future booking still covered" "true:" "$(cov "$RF")"

echo "== Internal function is not callable by clients"
expect "authenticated cannot execute" "f" "$(su -c "select has_function_privilege('authenticated','public._subscription_cover_backdated_sessions(uuid)','execute')")"

finish
