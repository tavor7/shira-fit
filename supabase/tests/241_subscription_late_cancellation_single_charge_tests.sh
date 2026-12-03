#!/usr/bin/env bash
# One late-cancellation charge per session per athlete (migration 20261203130000). Cancel late, re-register, cancel again
# used to leave two charged rows (the balance charged the session twice) while the athlete report, which read the session
# start in UTC, hid it and charged nothing. Drives the real RPCs. SCRATCH/LOCAL DATABASES ONLY.
. "$(dirname "$0")/lib_subscription_harness.sh"

su -c "insert into public.session_capacity_pricing (max_participants, price_ils, is_kickbox, effective_from) select 8, 50, false, date '2020-01-01' where not exists (select 1 from public.session_capacity_pricing where max_participants = 8 and not is_kickbox)" >/dev/null
charged() { su -c "select count(*) from public.cancellations where session_id='$1' and user_id='$2' and charged_full_price"; }
expected_in() { su -c "select coalesce((select expected_ils from public._period_merged_athlete_finance('$2', '$3') where pid='$1'), 0)"; }
hist() { # manager athlete date column
  api "$M" "select coalesce((select $4::text from public.participant_registration_history('$2', '$2', null, '$1', null) limit 1), 'none');" | tail -1
}
cancel() { api "$1" "select public.cancel_registration('$2', 'test')::text;"; }

echo "== Cancel late, re-register, cancel again: one charge, and the report shows it"
mkuser athlete; A=$U
# A session 6 hours from now in studio time, so both cancellations are late.
SD=$(su -c "select ((now() at time zone 'Asia/Jerusalem') + interval '6 hours')::date")
ST=$(su -c "select date_trunc('minute', (now() at time zone 'Asia/Jerusalem') + interval '6 hours')::time")
mksession "$SD" 8 "$ST"; S=$SX
register "$A" "$S"; contains "registered" '"ok" : true' "$R"
R=$(cancel "$A" "$S"); contains "first cancel is charged" '"charged_full_price" : true' "$R"
register "$A" "$S"; contains "re-registered" '"ok" : true' "$R"
R=$(cancel "$A" "$S"); contains "second cancel is late" '"late_cancellation" : true' "$R"
contains "but not charged again" '"charged_full_price" : false' "$R"
expect "two cancellation rows kept as history" "2" "$(su -c "select count(*) from public.cancellations where session_id='$S' and user_id='$A'")"
expect "exactly one charged" "1" "$(charged "$S" "$A")"
expect "balance charges the session once" "50.00" "$(expected_in "$A" "$SD" "$SD")"
expect "report row carries the charge" "true" "$(hist "$A" "$SD" x cancellation_charged)"
expect "report row is a late cancellation" "true" "$(hist "$A" "$SD" x cancellation_within_12h)"

echo "== The invariant holds against every writer"
UNCH=$(su -c "select id from public.cancellations where session_id='$S' and user_id='$A' and not charged_full_price")
R=$(api "$M" "select public.manager_set_cancellation_charge('$UNCH', true)::text;")
contains "manager cannot charge the second cancellation" 'already_charged' "$R"
expect "still one charged" "1" "$(charged "$S" "$A")"
CH=$(su -c "select id from public.cancellations where session_id='$S' and user_id='$A' and charged_full_price")
R=$(api "$M" "select public.manager_set_cancellation_charge('$CH', false)::text;"); contains "waive the charged one" '"ok" : true' "$R"
R=$(api "$M" "select public.manager_set_cancellation_charge('$UNCH', true)::text;"); contains "then charge the other" '"ok" : true' "$R"
expect "still one charged" "1" "$(charged "$S" "$A")"
expect "report follows the charged row" "$UNCH" "$(hist "$A" "$SD" x cancellation_id)"
R=$(su -c "insert into public.cancellations (session_id,user_id,reason,charged_full_price,penalty_collected_ils) values ('$S','$A','x',true,0)" 2>&1)
contains "a direct second charged insert is rejected" 'cancellations_one_charge_per_session_user' "$R"

echo "== The report uses studio time: 9h54m before a 09:30 session is late (UTC read it as 12h54m)"
mkuser athlete; A2=$U
PD=$(d -30)
mksession "$PD" 8 "09:30"; S2=$SX
su -c "insert into public.session_registrations (session_id,user_id,status) values ('$S2','$A2','cancelled');
  insert into public.cancellations (session_id,user_id,reason,charged_full_price,penalty_collected_ils,cancelled_at)
  values ('$S2','$A2','late',true,0, (('$PD'::date + time '09:30')::timestamp at time zone 'Asia/Jerusalem') - interval '9 hours 54 minutes')" >/dev/null
expect "row is shown" "true" "$(hist "$A2" "$PD" x cancellation_charged)"
expect "and flagged late" "true" "$(hist "$A2" "$PD" x cancellation_within_12h)"
expect "balance agrees" "50.00" "$(expected_in "$A2" "$PD" "$PD")"

echo "== A charged cancellation is never hidden from the report"
mkuser athlete; A3=$U
mksession "$PD" 8 "18:00"; S3=$SX
su -c "insert into public.session_registrations (session_id,user_id,status) values ('$S3','$A3','cancelled');
  insert into public.cancellations (session_id,user_id,reason,charged_full_price,penalty_collected_ils,cancelled_at)
  values ('$S3','$A3','early',true,0, (('$PD'::date + time '18:00')::timestamp at time zone 'Asia/Jerusalem') - interval '2 days')" >/dev/null
expect "early but charged: shown" "true" "$(hist "$A3" "$PD" x cancellation_charged)"
su -c "update public.cancellations set charged_full_price=false where session_id='$S3'" >/dev/null
expect "early and not charged: hidden as before" "none" "$(hist "$A3" "$PD" x cancellation_charged)"

finish
