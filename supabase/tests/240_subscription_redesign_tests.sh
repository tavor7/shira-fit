#!/usr/bin/env bash
# Subscription redesign (migration 20261203100000): billing day and transitional periods (D1, R1, R4), previews equal the
# applied result and leave nothing behind (D2, D5), correcting the latest change (D6, R3, R6), one account balance and
# payment linking (D3, D4, R2), duplicate warning (D9). Drives the real RPCs. SCRATCH/LOCAL DATABASES ONLY.
. "$(dirname "$0")/lib_subscription_harness.sh"

# Bill any period already due (the harness does not run the daily job), and give sessions a regular price.
billed() { su -c "select public.generate_due_subscription_charges()" >/dev/null; }
su -c "insert into public.session_capacity_pricing (max_participants, price_ils, is_kickbox, effective_from) select 8, 50, false, date '2020-01-01' where not exists (select 1 from public.session_capacity_pricing where max_participants = 8 and not is_kickbox)" >/dev/null
num() { su -c "select ($1)::numeric"; }
dom() { su -c "select extract(day from date '$1')::int"; }
period_net() { su -c "select coalesce(sum(c.amount_ils),0) from public.subscription_charges c join public.subscription_billing_periods bp on bp.id=c.billing_period_id where bp.subscription_id='$1' and bp.period_start='$2'"; }
rowcounts() { su -c "select (select count(*) from public.subscription_charges)||'/'||(select count(*) from public.subscription_registration_coverage)||'/'||(select count(*) from public.subscription_versions)||'/'||(select count(*) from public.subscription_impact_events)||'/'||(select count(*) from public.user_activity_events)||'/'||(select count(*) from public.session_registrations where status='active')||'/'||(select count(*) from public.athlete_account_payments)"; }

echo "== Billing-day helpers: month ends, February, leap years"
expect "next 31 after Jan 30" "2027-01-31" "$(su -c "select public.subscription_next_anchor_after(31::smallint, '2027-01-30')")"
expect "next 31 after Jan 31 is Feb 28" "2027-02-28" "$(su -c "select public.subscription_next_anchor_after(31::smallint, '2027-01-31')")"
expect "next 29 after Jan 29 in a leap year" "2028-02-29" "$(su -c "select public.subscription_next_anchor_after(29::smallint, '2028-01-29')")"
expect "next 30 after Feb 28 (clamped) is Mar 30" "2027-03-30" "$(su -c "select public.subscription_next_anchor_after(30::smallint, '2027-02-28')")"
expect "regular period has no nominal length" "" "$(su -c "select public._subscription_period_nominal_days(29::smallint, '2026-11-29', '2026-12-29')")"
expect "short period Dec 29 -> Jan 1 is charged against 31 days" "31" "$(su -c "select public._subscription_period_nominal_days(1::smallint, '2026-12-29', '2027-01-01')")"
expect "first period Dec 2 -> Dec 20 against Nov 20 -> Dec 20" "30" "$(su -c "select public._subscription_period_nominal_days(20::smallint, '2026-12-02', '2026-12-20')")"

echo "== Create with a billing day other than the start day: a pro-rated first period, then the chosen day"
mkuser athlete; A=$U
START=$(d -5); ANCH=$(su -c "select extract(day from (date '$TODAY' + 10))::int")
R=$(api "$M" "select public.create_subscription('$A', false, 300, '$START', null, $ANCH::smallint, jsonb_build_array(jsonb_build_object('tier','group','weekly_limit',2)))::text;")
SUB=$(jf "$R" subscription_id)
END1=$(su -c "select public.subscription_next_anchor_after($ANCH::smallint, '$START')")
NOM=$(su -c "select public._subscription_period_nominal_days($ANCH::smallint, '$START', '$END1')")
expect "first period ends on the chosen billing day" "$END1" "$(su -c "select raw_period_end from public.subscription_billing_periods where subscription_id='$SUB'")"
expect "first charge is its share of a full cycle" "$(num "round(300.0 * (date '$END1' - date '$START') / $NOM, 2)")" "$(charges "$SUB")"
expect "next charge on the billing day" "$END1" "$(su -c "select public.subscription_effective_next_billing_date('$SUB')")"

echo "== Billing-day change inside the current period (the Yuval case, 29 -> 1 style)"
mkuser athlete; A=$U
START=$(d -40); mksub "$A" "$START" 2 360; billed
PSTART=$(su -c "select period_start from public.subscription_billing_periods where subscription_id='$SUB' and period_start <= '$TODAY' and '$TODAY' < period_end")
PEND=$(su -c "select period_end from public.subscription_billing_periods where subscription_id='$SUB' and period_start = '$PSTART'")
SW=$(d -1); NEWD=$(dom "$SW")
[ "$SW" \> "$PSTART" ] || SW=$(d 1)
NEWD=$(dom "$SW")
R=$(api "$M" "select public.change_subscription_billing_day('$SUB', $NEWD::smallint, '$SW', true)::text;")
contains "applied" '"applied"' "$R"
expect "current period charged by its share" "$(num "round(360.0 * (date '$SW' - date '$PSTART') / (date '$PEND' - date '$PSTART'), 2)")" "$(period_net "$SUB" "$PSTART")"
expect "a new period starts on the switch date" "1" "$(su -c "select count(*) from public.subscription_billing_periods where subscription_id='$SUB' and period_start='$SW'")"
expect "no overlapping periods" "0" "$(su -c "select count(*) from public.subscription_billing_periods a join public.subscription_billing_periods b on a.subscription_id=b.subscription_id and a.id<>b.id and daterange(a.raw_period_start,a.raw_period_end) && daterange(b.raw_period_start,b.raw_period_end) where a.subscription_id='$SUB'")"
expect "audit event kept the old day" "$(dom "$START")" "$(su -c "select details->>'anchor_day_before' from public.subscription_impact_events where subscription_id='$SUB' and action_type='billing_day'")"

echo "== Billing-day change to after the current period: a short pro-rated period, then the new day"
mkuser athlete; A=$U
mksub "$A" "$(d -35)" 2 360; billed
PEND=$(su -c "select period_end from public.subscription_billing_periods where subscription_id='$SUB' and period_start <= '$TODAY' and '$TODAY' < period_end")
SW=$(su -c "select (date '$PEND' + 3)::date"); NEWD=$(dom "$SW")
R=$(api "$M" "select public.change_subscription_billing_day('$SUB', $NEWD::smallint, '$SW', true)::text;")
contains "applied" '"applied"' "$R"
expect "next charge is still at the current period's end" "$PEND" "$(su -c "select public.subscription_effective_next_billing_date('$SUB')")"
expect "that short period ends on the switch date" "$SW" "$(su -c "select raw_end from public._subscription_next_charge('$SUB')")"
expect "and costs 3 days of a full cycle" "$(num "round(360.0 * 3 / public._subscription_period_nominal_days($NEWD::smallint, '$PEND', '$SW'), 2)")" \
  "$(su -c "select (public._subscription_preview_snapshot('$SUB', '$A', false)->'next_charge'->>'amount')::numeric")"

echo "== Repeated billing-day changes in one period: no overlaps, gaps or duplicate charges, proration stays right"
check_chain() { # sub -> "overlaps|gaps|periods_without_one_charge|orphan_reversals"
  su -c "select
    (select count(*) from public.subscription_billing_periods a join public.subscription_billing_periods b on a.subscription_id=b.subscription_id and a.id<>b.id and daterange(a.raw_period_start,a.raw_period_end) && daterange(b.raw_period_start,b.raw_period_end) where a.subscription_id='$1')
    ||'|'||(select count(*) from (select raw_period_start, lag(raw_period_end) over (order by raw_period_start) prev_end from public.subscription_billing_periods where subscription_id='$1') x where prev_end is not null and prev_end <> raw_period_start)
    ||'|'||(select count(*) from public.subscription_billing_periods bp where bp.subscription_id='$1' and (select count(*) from public.subscription_charges c where c.billing_period_id=bp.id and c.charge_type<>'reversal' and not exists (select 1 from public.subscription_charges r where r.reverses=c.id)) <> 1)
    ||'|'||(select count(*) from public.subscription_charges c where c.subscription_id='$1' and c.charge_type='reversal' and not exists (select 1 from public.subscription_charges x where x.id=c.reverses))";
}
mkuser athlete; A=$U
mksub "$A" "$(d -40)" 2 360; billed
P0=$(su -c "select period_start from public.subscription_billing_periods where subscription_id='$SUB' and period_start <= '$TODAY' and '$TODAY' < period_end")
P0END=$(su -c "select period_end from public.subscription_billing_periods where subscription_id='$SUB' and period_start='$P0'")
D1=$(d 3); D2=$(d 1); D3=$(d 10)
contains "first change (switch in 3 days)" '"applied"' "$(api "$M" "select public.change_subscription_billing_day('$SUB', $(dom "$D1")::smallint, '$D1', true)::text;")"
contains "second change (switch earlier, in 1 day)" '"applied"' "$(api "$M" "select public.change_subscription_billing_day('$SUB', $(dom "$D2")::smallint, '$D2', true)::text;")"
expect "chain intact after two changes" "0|0|0|0" "$(check_chain "$SUB")"
expect "period charged by its share of the ORIGINAL cycle" "$(num "round(360.0 * (date '$D2' - date '$P0') / (date '$P0END' - date '$P0'), 2)")" "$(period_net "$SUB" "$P0")"
contains "third change (switch after the shortened period)" '"applied"' "$(api "$M" "select public.change_subscription_billing_day('$SUB', $(dom "$D3")::smallint, '$D3', true)::text;")"
expect "chain intact after three changes" "0|0|0|0" "$(check_chain "$SUB")"
expect "next period runs from the shortened end to the new day" "$D2|$D3" "$(su -c "select raw_start||'|'||raw_end from public._subscription_next_charge('$SUB')")"
expect "and is charged by days of a full cycle" "$(num "round(360.0 * (date '$D3' - date '$D2') / public._subscription_period_nominal_days($(dom "$D3")::smallint, '$D2', '$D3'), 2)")" \
  "$(su -c "select (public._subscription_preview_snapshot('$SUB', '$A', false)->'next_charge'->>'amount')::numeric")"
mkuser athlete; A=$U
mksub "$A" "$(d -40)" 2 360; billed
E1=$(d -1); E2=$TODAY
contains "change switching yesterday (period created now)" '"applied"' "$(api "$M" "select public.change_subscription_billing_day('$SUB', $(dom "$E1")::smallint, '$E1', true)::text;")"
contains "second change switching today" '"applied"' "$(api "$M" "select public.change_subscription_billing_day('$SUB', $(dom "$E2")::smallint, '$E2', true)::text;")"
expect "chain intact" "0|0|0|0" "$(check_chain "$SUB")"
expect "the one-day period costs one day of its cycle" "$(num "round(360.0 / (date '$(su -c "select public.subscription_next_anchor_after($(dom "$E1")::smallint, '$E1')")' - date '$E1'), 2)")" "$(period_net "$SUB" "$E1")"
expect "today starts a full period" "360.00" "$(period_net "$SUB" "$E2")"
expect "one subscription row per billing period start" "0" "$(su -c "select count(*) from (select raw_period_start from public.subscription_billing_periods where subscription_id='$SUB' group by 1 having count(*)>1) x")"

echo "== Billing-day change blocked inside a freeze (R4) and outside the allowed range"
mkuser athlete; A=$U
mksub "$A" "$(d -35)" 2 360; billed
api "$M" "select public.freeze_subscription('$SUB', '$(d 1)', '$(d 6)', true);" >/dev/null
SW=$(d 3)
contains "inside a freeze" "switch_date_in_freeze" "$(api "$M" "select public.change_subscription_billing_day('$SUB', $(dom "$SW")::smallint, '$SW', true)::text;")"
SW=$(d 70)
contains "too far ahead" "switch_date_out_of_range" "$(api "$M" "select public.change_subscription_billing_day('$SUB', $(dom "$SW")::smallint, '$SW', true)::text;")"

echo "== Preview equals apply and leaves nothing behind (price change mid-period)"
mkuser athlete; A=$U
mksub "$A" "$(d -33)" 2 360; billed
CH="{\"kind\":\"terms\",\"effective_from\":\"$TODAY\",\"price\":510,\"allowances\":[{\"tier\":\"group\",\"weekly_limit\":3}]}"
BEFORE=$(rowcounts)
P=$(api "$M" "select public.preview_subscription_change('$SUB', '$CH'::jsonb)::text;")
expect "preview leaves no rows behind" "$BEFORE" "$(rowcounts)"
TOKEN=$(jf "$P" token)
PREV_AFTER=$(su -c "select ((('$P'::jsonb)->'periods')->0->>'after')::numeric")
R=$(api "$M" "select public.apply_subscription_change('$SUB', '$CH'::jsonb, '$TOKEN')::text;")
contains "applied" '"applied"' "$R"
PSTART=$(su -c "select ((('$P'::jsonb)->'periods')->0->>'start')")
expect "applied charge equals the preview" "$PREV_AFTER" "$(period_net "$SUB" "$PSTART")"
R=$(api "$M" "select public.apply_subscription_change('$SUB', '$CH'::jsonb, '$TOKEN')::text;")
contains "repeat after a lost response changes nothing" '"no_change"' "$R"
CH2="{\"kind\":\"terms\",\"effective_from\":\"$TODAY\",\"price\":520}"
P2=$(api "$M" "select public.preview_subscription_change('$SUB', '$CH2'::jsonb)::text;")
api "$M" "select public.edit_subscription_version('$SUB', '$TODAY', 530, null, true, null, true);" >/dev/null
contains "a change in between makes the preview stale" "preview_stale" "$(api "$M" "select public.apply_subscription_change('$SUB', '$CH2'::jsonb, '$(jf "$P2" token)')::text;")"

echo "== Yuval: upgrade from the period start covers one waiting extra session; bookings untouched"
mkuser athlete; A=$U
mksub "$A" "$(d -33)" 2 360; billed
PSTART=$(su -c "select period_start from public.subscription_billing_periods where subscription_id='$SUB' and period_start <= '$TODAY' and '$TODAY' < period_end")
mksession "$(d 1)"; register "$A" "$SX"; R1=$REG
mksession "$(d 2)"; register "$A" "$SX"; R2=$REG
mksession "$(d 3)"; register "$A" "$SX" ; R3=$REG
WEEK_EXTRAS=$(su -c "select count(*) from public.subscription_registration_coverage where subscription_id='$SUB' and not covered and non_coverage_reason='allowance_exceeded'")
CH="{\"kind\":\"terms\",\"effective_from\":\"$PSTART\",\"price\":510,\"allowances\":[{\"tier\":\"group\",\"weekly_limit\":3}]}"
ACTIVE_BEFORE=$(su -c "select count(*) from public.session_registrations where user_id='$A' and status='active'")
P=$(api "$M" "select public.preview_subscription_change('$SUB', '$CH'::jsonb)::text;")
expect "whole period at the new price" "510.00" "$(su -c "select ((('$P'::jsonb)->'periods')->0->>'after')::numeric")"
R=$(api "$M" "select public.apply_subscription_change('$SUB', '$CH'::jsonb, '$(jf "$P" token)')::text;")
contains "applied" '"applied"' "$R"
expect "no booking cancelled" "$ACTIVE_BEFORE" "$(su -c "select count(*) from public.session_registrations where user_id='$A' and status='active'")"
if [ "$WEEK_EXTRAS" -gt 0 ]; then
  expect "one fewer extra session" "$((WEEK_EXTRAS-1))" "$(su -c "select count(*) from public.subscription_registration_coverage where subscription_id='$SUB' and not covered and non_coverage_reason='allowance_exceeded'")"
fi

echo "== End with future bookings: the preview keeps them, the chosen 'remove' cancels them"
mkuser athlete; A=$U
mksub "$A" "$(d -10)" 2 360
mksession "$(d 4)"; register "$A" "$SX"; RF=$REG
CH="{\"kind\":\"end\",\"stop_date\":\"$(d 2)\",\"future_action\":\"remove\"}"
P=$(api "$M" "select public.preview_subscription_change('$SUB', '$CH'::jsonb)::text;")
expect "preview lists the booking" "1" "$(su -c "select jsonb_array_length(('$P'::jsonb)->'future_registrations')")"
expect "preview did not cancel it" "active" "$(su -c "select status from public.session_registrations where id='$RF'")"
R=$(api "$M" "select public.apply_subscription_change('$SUB', '$CH'::jsonb, '$(jf "$P" token)')::text;")
contains "applied" '"applied"' "$R"
expect "apply cancelled it" "cancelled" "$(su -c "select status from public.session_registrations where id='$RF'")"

echo "== Correct the latest change (Yuli): a change saved one day late is moved to the period start"
mkuser athlete; A=$U
mksub "$A" "$(d -32)" 2 360; billed
PSTART=$(su -c "select period_start from public.subscription_billing_periods where subscription_id='$SUB' and period_start <= '$TODAY' and '$TODAY' < period_end")
LATE=$(su -c "select (date '$PSTART' + 1)::date")
api "$M" "select public.edit_subscription_version('$SUB', '$LATE', 190, null, true, null, true);" >/dev/null
CH="{\"kind\":\"correct_last\",\"effective_from\":\"$PSTART\"}"
P=$(api "$M" "select public.preview_subscription_change('$SUB', '$CH'::jsonb)::text;")
R=$(api "$M" "select public.apply_subscription_change('$SUB', '$CH'::jsonb, '$(jf "$P" token)')::text;")
contains "applied" '"applied"' "$R"
expect "the period costs exactly the new price" "190.00" "$(period_net "$SUB" "$PSTART")"
expect "no overlapping versions" "0" "$(su -c "select count(*) from public.subscription_versions a join public.subscription_versions b on a.subscription_id=b.subscription_id and a.id<b.id and daterange(a.effective_from, coalesce(a.effective_to,'infinity')) && daterange(b.effective_from, coalesce(b.effective_to,'infinity')) where a.subscription_id='$SUB'")"
expect "audit keeps before and after" "$LATE|$PSTART" "$(su -c "select (details->'before'->>'effective_from')||'|'||(details->'after'->>'effective_from') from public.subscription_impact_events where subscription_id='$SUB' and action_type='correct_last'")"
expect "charges only appended (reversal + new)" "0" "$(su -c "select count(*) from public.subscription_charges c where subscription_id='$SUB' and charge_type='reversal' and not exists (select 1 from public.subscription_charges x where x.id=c.reverses)")"
contains "repeat is a no-op" "no_change" "$(api "$M" "select public.correct_last_subscription_change('$SUB', '$PSTART', null, null, true)::text;")"

echo "== Correction outside the current/previous period is blocked"
mkuser athlete; A=$U
mksub "$A" "$(d -120)" 2 360; billed
api "$M" "select public.edit_subscription_version('$SUB', '$(d -80)', 400, null, true, null, true);" >/dev/null
contains "window passed" "correction_window_passed" "$(api "$M" "select public.correct_last_subscription_change('$SUB', '$(d -81)', null, null, true)::text;")"

echo "== Account summary adds up to the authoritative balance; a family counts once"
mkuser athlete; A=$U; mkuser athlete; B=$U
mksub "$A" "$(d -20)" 2 360
mksession "$(d -30)"; past_reg "$A" "$SX" true                                       # session debt before the subscription
su -c "insert into public.athlete_account_payments(payee_id, payee_is_manual, amount_ils, payment_method, paid_at) values ('$A', false, 100, 'cash', '$TODAY'), ('$A', false, 20, 'discount', '$TODAY')" >/dev/null
S=$(api "$M" "select public.manager_account_summary('$A', false)::text;")
expect "balance equals the existing one" "$(su -c "select public._payment_account_balance(public._payment_account_key('$A', false))")" "$(su -c "select (('$S'::jsonb)->>'balance')::numeric(12,2)")"
expect "breakdown adds up" "$(su -c "select (('$S'::jsonb)->>'balance')::numeric")" \
  "$(su -c "select (m->>'subscription_charges')::numeric + (m->>'session_charges')::numeric - (m->>'discounts')::numeric - (m->>'payments_linked')::numeric - (m->>'payments_general')::numeric - (m->>'payments_at_session')::numeric from jsonb_array_elements(('$S'::jsonb)->'members') m")"
FAM=$(su -c "insert into public.athlete_families(name) values ('t-fam') returning id" | head -1)
su -c "insert into public.athlete_family_members(family_id, user_id) values ('$FAM','$A'),('$FAM','$B')" >/dev/null
S=$(api "$M" "select public.manager_account_summary('$B', false)::text;")
expect "family member sees the family balance" "$(su -c "select public._payment_account_balance('family:$FAM')")" "$(su -c "select (('$S'::jsonb)->>'balance')::numeric(12,2)")"
expect "two members listed" "2" "$(su -c "select jsonb_array_length(('$S'::jsonb)->'members')")"

echo "== Payment linking (R2): automatic only when unambiguous"
mkuser athlete; A=$U
mksub "$A" "$(d -5)" 2 360
R=$(api "$M" "select public.record_account_payment_v2('$A', false, 200, 'cash', null, null, null, 'auto', gen_random_uuid())::text;")
expect "clean account: linked automatically" "auto_unambiguous" "$(jf "$R" link_reason)"
R=$(api "$M" "select public.record_account_payment_v2('$A', false, 50, 'discount', null, null, null, 'auto', null)::text;")
expect "discount never linked" "general" "$(jf "$R" link_reason)"
R=$(api "$M" "select public.record_account_payment_v2('$A', false, 50, 'cash', null, null, null, 'auto', null)::text;")
expect "after a general row exists: general" "general" "$(jf "$R" link_reason)"
mkuser athlete; A=$U
mksub "$A" "$(d -5)" 2 360
mksession "$(d -40)"; past_reg "$A" "$SX" true
R=$(api "$M" "select public.record_account_payment_v2('$A', false, 100, 'cash', null, null, null, 'auto', null)::text;")
expect "session debt present: general" "general" "$(jf "$R" link_reason)"
R=$(api "$M" "select public.record_account_payment_v2('$A', false, 100, 'cash', null, null, null, '$SUB', null)::text;")
expect "explicit link honoured" "explicit" "$(jf "$R" link_reason)"
RQ=$(su -c "select gen_random_uuid()")
R1=$(api "$M" "select public.record_account_payment_v2('$A', false, 70, 'cash', null, null, null, 'none', '$RQ')::text;")
R2=$(api "$M" "select public.record_account_payment_v2('$A', false, 70, 'cash', null, null, null, 'none', '$RQ')::text;")
expect "retry returns the same payment" "$(jf "$R1" payment_id)" "$(jf "$R2" payment_id)"
mkuser athlete; C=$U; mksub "$C" "$(d -5)" 2 360
FAM2=$(su -c "insert into public.athlete_families(name) values ('t-fam2') returning id" | head -1)
su -c "insert into public.athlete_family_members(family_id, user_id) values ('$FAM2','$C')" >/dev/null
R=$(api "$M" "select public.record_account_payment_v2('$C', false, 100, 'cash', null, null, null, 'auto', null)::text;")
expect "family member: general" "general" "$(jf "$R" link_reason)"

echo "== Duplicate warning"
mkuser athlete; A=$U
PH=$(su -c "select phone from public.profiles where user_id='$A'")
MPD=$(su -c "insert into public.manual_participants(full_name, phone, gender) values ('someone else', '$PH', 'female') returning id" | head -1)
R=$(api "$M" "select public.manager_potential_duplicate_payees('$MPD', true)::text;")
contains "phone match found" '"phone_match": true' "$R"

echo "== Authorization"
mkuser athlete; X=$U
contains "athlete cannot preview" "forbidden" "$(api "$X" "select public.preview_subscription_change('$SUB', '{\"kind\":\"terms\"}'::jsonb)::text;")"
contains "athlete cannot read a summary" "forbidden" "$(api "$X" "select public.manager_account_summary('$A', false)::text;")"
contains "athlete cannot record payments" "forbidden" "$(api "$X" "select public.record_account_payment_v2('$A', false, 1, 'cash')::text;")"
contains "internal helper closed to the app" "permission denied" "$(api "$M" "select public._subscription_apply_change('$SUB', '{}'::jsonb, true)::text;")"
contains "anon cannot apply" "permission denied" "$(api_as anon "" "select public.apply_subscription_change('$SUB', '{}'::jsonb, 'x')::text;")"


echo "== Unlimited weekly sessions (D8): no extras, usage still counted, mixed with a finite tier"
mkuser athlete; A=$U
R=$(api "$M" "select public.create_subscription('$A', false, 600, '$(d -3)', null, null, jsonb_build_array(jsonb_build_object('tier','group','weekly_limit',0,'unlimited',true), jsonb_build_object('tier','personal','weekly_limit',1)))::text;")
SUB=$(jf "$R" subscription_id)
expect "stored as the flag, weekly_limit 0" "true|0" "$(su -c "select unlimited||'|'||weekly_limit from public.subscription_version_allowances a join public.subscription_versions v on v.id=a.version_id where v.subscription_id='$SUB' and a.tier='group'")"
NS=$(su -c "select (date '$TODAY' + ((7 - extract(dow from date '$TODAY')::int) % 7) + 7)::date")
for i in 0 1 2 3 4; do mksession "$(su -c "select (date '$NS' + $i)::date")" 12; register "$A" "$SX"; done
expect "five group bookings in one week all covered" "0" "$(su -c "select count(*) from public.subscription_registration_coverage where subscription_id='$SUB' and not covered")"
U=$(api "$M" "select public.get_subscription_weekly_usage('$SUB', '$NS')::text;")
contains "usage reports unlimited" '"unlimited": true' "$U"
expect "usage still counts" "5" "$(su -c "select (x->>'used') from jsonb_array_elements(('$U'::jsonb)->'usage') x where x->>'tier'='group'")"
mksession "$(su -c "select (date '$NS' + 1)::date")" 1; register "$A" "$SX"; RP1=$REG
mksession "$(su -c "select (date '$NS' + 2)::date")" 1; register "$A" "$SX"; RP2=$REG
expect "finite personal tier still limited to 1" "true:|false:allowance_exceeded" "$(cov "$RP1")|$(cov "$RP2")"
contains "a screen without the flag cannot save" "client_update_required" "$(api "$M" "select public.edit_subscription_version('$SUB', '$TODAY', 600, null, true, jsonb_build_array(jsonb_build_object('tier','group','weekly_limit',0)), true)::text;")"
R=$(api "$M" "select public.edit_subscription_version('$SUB', '$(d 30)', 600, null, true, jsonb_build_array(jsonb_build_object('tier','group','weekly_limit',3,'unlimited',false)), true)::text;")
expect "unlimited -> 3 is a real change" "2" "$(su -c "select count(*) from public.subscription_versions where subscription_id='$SUB'")"
mkuser athlete; A=$U
mksub "$A" "$(d -3)" 2 360
R=$(api "$M" "select public.edit_subscription_version('$SUB', '$(d -3)', 700, null, true, jsonb_build_array(jsonb_build_object('tier','group','weekly_limit',0,'unlimited',true)), true)::text;")
contains "finite -> unlimited saved" '"ok" : true' "$R"
expect "now unlimited" "t" "$(su -c "select unlimited from public.subscription_version_allowances a join public.subscription_versions v on v.id=a.version_id where v.subscription_id='$SUB' and v.effective_to is null and a.tier='group'")"

finish
