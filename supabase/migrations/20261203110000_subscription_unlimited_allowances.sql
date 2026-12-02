-- Unlimited weekly sessions per tier (owner decision D8). The explicit flag (subscription_version_allowances.unlimited,
-- added in 20261203100000) is the only representation; weekly_limit stays 0 on an unlimited tier. Every reader of
-- allowances honours it: coverage (reconcile, entitlement, booking/waitlist via subscription_reserve_or_reject), weekly
-- usage and utilization, monitoring, and the manager and athlete views. Usage is still counted.
-- A screen opened before this release cannot see the flag; edit_subscription_version refuses its save on an unlimited
-- subscription (client_update_required) rather than silently dropping the flag.

alter type public.subscription_effective_context_result add attribute is_unlimited boolean;

-- Same rule as the numeric limit (subscription_effective_weekly_limit): the week takes the last eligible day's terms.
create or replace function public._subscription_week_is_unlimited(p_payee_id uuid, p_payee_is_manual boolean, p_tier public.subscription_tier, p_week_start date)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_ctx public.subscription_effective_context_result;
  v_last boolean := false;
  d date;
begin
  for d in select generate_series(p_week_start, p_week_start + 5, interval '1 day')::date loop
    v_ctx := public.subscription_effective_context(p_payee_id, p_payee_is_manual, d, p_tier);
    if v_ctx.in_window and not v_ctx.is_frozen then
      v_last := coalesce(v_ctx.is_unlimited, false);
    end if;
  end loop;
  return v_last;
end;
$$;
revoke all on function public._subscription_week_is_unlimited(uuid, boolean, public.subscription_tier, date) from public, anon, authenticated;
grant execute on function public._subscription_week_is_unlimited(uuid, boolean, public.subscription_tier, date) to service_role;

CREATE OR REPLACE FUNCTION public.subscription_effective_context(p_payee_id uuid, p_payee_is_manual boolean, p_session_date date, p_tier subscription_tier)
 RETURNS subscription_effective_context_result
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sub_id uuid;
  v_version_id uuid;
  v_frozen boolean := false;
  v_limit int;
  v_unlimited boolean := false;
  v_result public.subscription_effective_context_result;
begin
  select s.id, v.id
  into v_sub_id, v_version_id
  from public.subscriptions s
  join public.subscription_versions v
    on v.subscription_id = s.id
   and v.effective_from <= p_session_date
   and (v.effective_to is null or v.effective_to > p_session_date)
  where s.payee_id = p_payee_id
    and s.payee_is_manual = p_payee_is_manual
    and s.deleted_at is null
    and v.plan_start_date <= p_session_date
    and (v.plan_end_date is null or public.subscription_shifted_date(s.id, v.plan_end_date) >= p_session_date)
    and (v.stopped_effective_date is null or v.stopped_effective_date > p_session_date)
  order by v.effective_from desc
  limit 1;

  v_result.subscription_id := v_sub_id;
  v_result.version_id := v_version_id;
  v_result.in_window := v_sub_id is not null;

  if v_sub_id is not null then
    v_frozen := exists (
      select 1
      from public.subscription_freezes f
      where f.subscription_id = v_sub_id
        and f.cancelled_at is null
        and p_session_date between f.freeze_from and f.freeze_until
    );

    select a.weekly_limit, a.unlimited into v_limit, v_unlimited
    from public.subscription_version_allowances a
    where a.version_id = v_version_id and a.tier = p_tier;
  end if;

  v_result.is_frozen := v_frozen;
  v_result.weekly_limit := v_limit;
  v_result.is_unlimited := coalesce(v_unlimited, false);
  return v_result;
end;
$function$

;

CREATE OR REPLACE FUNCTION public._subscription_session_entitlement(p_payee_id uuid, p_payee_is_manual boolean, p_tier subscription_tier, p_week_start date, p_session_date date)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_ctx public.subscription_effective_context_result;
  v_day public.subscription_effective_context_result;
  v_limit int;
  v_eligible int := 0;
  d date;
begin
  v_ctx := public.subscription_effective_context(p_payee_id, p_payee_is_manual, p_session_date, p_tier);
  -- An unlimited tier has no entitlement cap (null).
  if v_ctx.subscription_id is not null and v_ctx.in_window and coalesce(v_ctx.is_unlimited, false) then
    return null;
  end if;
  v_limit := coalesce(v_ctx.weekly_limit, 0);
  if v_ctx.subscription_id is null or not v_ctx.in_window or v_limit <= 0 then
    return 0;
  end if;
  for d in select generate_series(p_week_start, p_week_start + 5, interval '1 day')::date loop
    if d > p_session_date then
      v_eligible := v_eligible + 1;
    else
      v_day := public.subscription_effective_context(p_payee_id, p_payee_is_manual, d, p_tier);
      if v_day.in_window and not v_day.is_frozen then
        v_eligible := v_eligible + 1;
      end if;
    end if;
  end loop;
  return ceil(v_limit * v_eligible / 6.0)::int;
end;
$function$

;

CREATE OR REPLACE FUNCTION public.subscription_reconcile_week(p_subscription_id uuid, p_week_start date, p_tier subscription_tier)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_payee_id uuid;
  v_payee_is_manual boolean;
  v_limit int;
  v_unlimited boolean;
  v_covered_count int := 0;
  v_ctx public.subscription_effective_context_result;
  v_covered boolean;
  v_reason public.subscription_non_coverage_reason;
  v_released_from_covered boolean;
  v_today date := public._studio_today_date();
  -- Set only by _subscription_cover_backdated_sessions, for the subscription it is starting.
  v_backdated_sub uuid := nullif(current_setting('shirafit.subscription_backdated_start', true), '')::uuid;
  r record;
begin
  select payee_id, payee_is_manual into v_payee_id, v_payee_is_manual
  from public.subscriptions
  where id = p_subscription_id;

  if not found then
    return;
  end if;

  perform pg_advisory_xact_lock(public.subscription_lock_key(v_payee_id, v_payee_is_manual, p_week_start, p_tier));

  v_limit := public.subscription_effective_weekly_limit(v_payee_id, v_payee_is_manual, p_tier, p_week_start);
  v_unlimited := public._subscription_week_is_unlimited(v_payee_id, v_payee_is_manual, p_tier, p_week_start);

  for r in
    select g.*, ts.session_date, public._session_has_ended(ts) as ended, h.held, b.backdated,
           coalesce(cov.released_from_covered, false) as released_from_covered,
           cov.id as coverage_id, cov.subscription_id as was_subscription_id,
           exists (select 1 from public.subscription_deletion_corrections k
                   where k.coverage_id = cov.id and k.status in ('pending', 'awaiting_accounting', 'kept_covered')) as correction_hold, cov.covered as was_covered, cov.non_coverage_reason as was_reason,
           public._subscription_slot_state(g.status, g.attended, g.charge_no_show, g.charged_cancellation, public._session_has_ended(ts)) as state
    from (
      select reg.id as registration_id, null::uuid as manual_row_id, reg.session_id, reg.registered_at as created_at,
             reg.status, reg.attended, reg.charge_no_show,
             exists (select 1 from public.cancellations c
                     where c.session_id = reg.session_id and c.user_id = reg.user_id and c.charged_full_price is true) as charged_cancellation,
             coalesce(reg.amount_paid, 0) + coalesce((select sum(c.penalty_collected_ils) from public.cancellations c
                     where c.session_id = reg.session_id and c.user_id = reg.user_id), 0) as collected
      from public.session_registrations reg
      where not v_payee_is_manual and reg.user_id = v_payee_id
      union all
      select null, m.id, m.session_id, m.added_at, null, m.attended, m.charge_no_show, false, coalesce(m.amount_paid, 0)
      from public.session_manual_participants m
      where v_payee_is_manual and m.manual_participant_id = v_payee_id
    ) g
    join public.training_sessions ts on ts.id = g.session_id
    left join public.subscription_registration_coverage cov
      on cov.registration_id = g.registration_id or cov.manual_participant_id = g.manual_row_id
    cross join lateral (
      -- Held a covered slot, and the session is over (or began on an earlier date and is crossing midnight).
      select (coalesce(cov.covered, false) or coalesce(cov.released_from_covered, false))
             and (public._session_has_ended(ts) or ts.session_date < v_today)
             and public._subscription_slot_state(g.status, g.attended, g.charge_no_show, g.charged_cancellation, public._session_has_ended(ts))
                 in ('attended', 'penalty', 'unmarked', 'reserved') as held
    ) h
    cross join lateral (
      -- Starting this subscription from a past date: a session that already took place and was never decided, and that
      -- occupied a slot.
      select coalesce(v_backdated_sub = p_subscription_id, false)
             and cov.id is null
             and public._session_has_ended(ts)
             and public._subscription_slot_state(g.status, g.attended, g.charge_no_show, g.charged_cancellation, true)
                 in ('attended', 'penalty', 'unmarked') as backdated
    ) b
    where ts.session_date between p_week_start and p_week_start + 6
      and public.subscription_tier_for_capacity(ts.max_participants) = p_tier
    -- Completed sessions count first, by date, so what is left for future bookings does not depend on booking order.
    order by case when h.held or b.backdated then 0 else 1 end,
             case when h.held or b.backdated then ts.session_date end,
             case when h.held or b.backdated then ts.start_time end,
             g.created_at asc, coalesce(g.registration_id, g.manual_row_id) asc
  loop
    -- A cancelled booking holds nothing and is left as recorded.
    continue when r.state = 'cancelled';
    -- History stays as it is: coverage is never created for a session that already ended, except once when a subscription
    -- starts from a past date.
    continue when r.coverage_id is null and r.ended and not r.backdated;
    -- A receipt-locked session awaiting a decision or accounting review, or kept by a decision, changes only through that workflow.
    continue when r.correction_hold;

    v_ctx := public.subscription_effective_context(v_payee_id, v_payee_is_manual, r.session_date, p_tier);
    v_released_from_covered := false;
    -- Before the start date (or after an end) a past session is simply left as it was, with no row.
    continue when r.backdated and (v_ctx.subscription_id is null or not v_ctx.in_window);

    if r.was_reason = 'subscription_deleted' and (r.ended or v_ctx.subscription_id is null) then
      -- Deleting a subscription moved this session to regular price; attendance edits must not undo that.
      v_covered := false;
      v_reason := 'subscription_deleted';
    elsif r.state = 'released' then
      v_covered := false;
      v_reason := 'no_show_released';
      v_released_from_covered := coalesce(r.was_covered, false) or r.released_from_covered;
    elsif r.held and r.ended and (exists (
      select 1 from public.subscription_versions sv
      where sv.subscription_id = r.was_subscription_id and sv.stopped_effective_date = r.session_date
    ) or exists (
      select 1 from public.subscription_freezes f
      where f.subscription_id = r.was_subscription_id and f.cancelled_at is null and f.freeze_from = r.session_date
    ) or exists (
      select 1 from public.subscription_versions sv
      where sv.subscription_id = r.was_subscription_id and sv.version_no > 1 and sv.effective_from = r.session_date
    )) then
      -- A session on the day a stop, freeze or edit takes effect that had already taken place stays as it was. Had the change
      -- come first, the reconcile it ran would already have taken the coverage away.
      v_covered := true;
      v_reason := null;
      v_covered_count := v_covered_count + 1;
    elsif v_ctx.subscription_id is null or not v_ctx.in_window then
      v_covered := false;
      v_reason := case when r.was_reason = 'subscription_ended' then 'subscription_ended'::public.subscription_non_coverage_reason
                       else 'not_subscribed'::public.subscription_non_coverage_reason end;
    elsif v_ctx.is_frozen then
      v_covered := false;
      v_reason := 'frozen';
    elsif coalesce(v_ctx.weekly_limit, 0) <= 0 and not coalesce(v_ctx.is_unlimited, false) then
      v_covered := false;
      v_reason := 'tier_not_included';
    elsif coalesce(r.was_covered, false) is false and r.was_reason = 'allowance_exceeded' and r.state = 'penalty' then
      -- A penalty charged at the regular price stays that way: another booking being cancelled does not make it free.
      v_covered := false;
      v_reason := 'allowance_exceeded';
    elsif r.backdated and r.collected > 0 then
      -- Paid at the regular price before the subscription was set up: it stays paid, not turned into a silent credit.
      v_covered := false;
      v_reason := 'paid_at_regular_price';
    elsif r.backdated and coalesce(v_covered_count < public._subscription_session_entitlement(v_payee_id, v_payee_is_manual, p_tier, p_week_start, r.session_date), true) then
      v_covered := true;
      v_reason := null;
      v_covered_count := v_covered_count + 1;
    elsif r.backdated then
      v_covered := false;
      v_reason := 'allowance_exceeded';
    elsif r.held and coalesce(v_covered_count < public._subscription_session_entitlement(v_payee_id, v_payee_is_manual, p_tier, p_week_start, r.session_date), true) then
      -- Valid coverage on a completed session: a change that took effect after it does not take this away.
      v_covered := true;
      v_reason := null;
      v_covered_count := v_covered_count + 1;
    elsif not v_unlimited and v_covered_count >= v_limit then
      v_covered := false;
      v_reason := 'allowance_exceeded';
    elsif coalesce(r.was_covered, false) is false and r.collected > 0 then
      -- Money was already taken for this session at the regular price. A slot freeing up later must not silently turn
      -- that into an unexplained credit.
      v_covered := false;
      v_reason := 'paid_at_regular_price';
    else
      v_covered := true;
      v_reason := null;
      v_covered_count := v_covered_count + 1;
    end if;

    if r.registration_id is not null then
      insert into public.subscription_registration_coverage(
        subscription_id, version_id, registration_id, manual_participant_id,
        session_date, week_start, tier, covered, non_coverage_reason, released_from_covered, decided_at, decided_by
      )
      values (
        coalesce(v_ctx.subscription_id, p_subscription_id), v_ctx.version_id, r.registration_id, null,
        r.session_date, p_week_start, p_tier,
        v_covered, v_reason, v_released_from_covered, now(), 'reconcile'
      )
      on conflict (registration_id) where registration_id is not null do update set
        subscription_id = excluded.subscription_id,
        version_id = excluded.version_id,
        session_date = excluded.session_date,
        week_start = excluded.week_start,
        tier = excluded.tier,
        covered = excluded.covered,
        non_coverage_reason = excluded.non_coverage_reason,
        released_from_covered = excluded.released_from_covered,
        decided_at = now(),
        decided_by = 'reconcile'
      where (public.subscription_registration_coverage.subscription_id, public.subscription_registration_coverage.version_id,
             public.subscription_registration_coverage.session_date, public.subscription_registration_coverage.week_start,
             public.subscription_registration_coverage.tier, public.subscription_registration_coverage.covered,
             public.subscription_registration_coverage.non_coverage_reason,
             public.subscription_registration_coverage.released_from_covered)
        is distinct from
            (excluded.subscription_id, excluded.version_id, excluded.session_date, excluded.week_start, excluded.tier,
             excluded.covered, excluded.non_coverage_reason, excluded.released_from_covered);
    else
      insert into public.subscription_registration_coverage(
        subscription_id, version_id, registration_id, manual_participant_id,
        session_date, week_start, tier, covered, non_coverage_reason, released_from_covered, decided_at, decided_by
      )
      values (
        coalesce(v_ctx.subscription_id, p_subscription_id), v_ctx.version_id, null, r.manual_row_id,
        r.session_date, p_week_start, p_tier,
        v_covered, v_reason, v_released_from_covered, now(), 'reconcile'
      )
      on conflict (manual_participant_id) where manual_participant_id is not null do update set
        subscription_id = excluded.subscription_id,
        version_id = excluded.version_id,
        session_date = excluded.session_date,
        week_start = excluded.week_start,
        tier = excluded.tier,
        covered = excluded.covered,
        non_coverage_reason = excluded.non_coverage_reason,
        released_from_covered = excluded.released_from_covered,
        decided_at = now(),
        decided_by = 'reconcile'
      where (public.subscription_registration_coverage.subscription_id, public.subscription_registration_coverage.version_id,
             public.subscription_registration_coverage.session_date, public.subscription_registration_coverage.week_start,
             public.subscription_registration_coverage.tier, public.subscription_registration_coverage.covered,
             public.subscription_registration_coverage.non_coverage_reason,
             public.subscription_registration_coverage.released_from_covered)
        is distinct from
            (excluded.subscription_id, excluded.version_id, excluded.session_date, excluded.week_start, excluded.tier,
             excluded.covered, excluded.non_coverage_reason, excluded.released_from_covered);
    end if;
  end loop;
end;
$function$

;

CREATE OR REPLACE FUNCTION public.subscription_reserve_or_reject(p_payee_id uuid, p_payee_is_manual boolean, p_session_id uuid, p_accept_extra boolean DEFAULT false)
 RETURNS subscription_reserve_decision
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sess public.training_sessions%rowtype;
  v_tier public.subscription_tier;
  v_week_start date;
  v_ctx public.subscription_effective_context_result;
  v_lock_key bigint;
  v_covered_count int;
  v_effective_limit int;
  v_result public.subscription_reserve_decision;
begin
  select * into v_sess from public.training_sessions where id = p_session_id;
  if not found then
    raise exception 'session_not_found';
  end if;

  v_tier := public.subscription_tier_for_capacity(v_sess.max_participants);
  v_week_start := v_sess.session_date - extract(dow from v_sess.session_date)::int;

  -- Server side of the mandatory subscription-terms screen: an athlete who must accept the terms cannot register
  -- THEMSELVES (bypassing the screen through the API). Staff additions, cron roster copies, coverage and billing are
  -- unaffected - terms acceptance controls app access, never the subscription's financial lifecycle.
  if not p_payee_is_manual and auth.uid() is not null and auth.uid() = p_payee_id
     and public._subscription_terms_required_for_user(p_payee_id) then
    raise exception 'subscription_terms_required'
      using errcode = 'P0001', hint = 'Accept the subscription terms in the app first.';
  end if;

  v_lock_key := public.subscription_lock_key(p_payee_id, p_payee_is_manual, v_week_start, v_tier);
  perform pg_advisory_xact_lock(v_lock_key);

  v_ctx := public.subscription_effective_context(p_payee_id, p_payee_is_manual, v_sess.session_date, v_tier);

  v_result.tier := v_tier;
  v_result.week_start := v_week_start;

  if v_ctx.subscription_id is null or not v_ctx.in_window then
    v_result.outcome := 'not_subscribed';
    v_result.ok := true;
    v_result.subscription_id := null;
    v_result.version_id := null;
    v_result.covered := null;
    v_result.non_coverage_reason := null;
    return v_result;
  end if;

  v_result.subscription_id := v_ctx.subscription_id;
  v_result.version_id := v_ctx.version_id;

  if v_ctx.is_frozen then
    -- Session-date freeze eligibility is unchanged: a session ON a frozen date is never covered,
    -- regardless of the week's effective allowance.
    v_result.outcome := 'frozen';
    v_result.non_coverage_reason := 'frozen';
  elsif coalesce(v_ctx.weekly_limit, 0) <= 0 and not coalesce(v_ctx.is_unlimited, false) then
    v_result.outcome := 'tier_not_included';
    v_result.non_coverage_reason := 'tier_not_included';
  else
    v_effective_limit := public.subscription_effective_weekly_limit(p_payee_id, p_payee_is_manual, v_tier, v_week_start);

    select count(*) into v_covered_count
    from public._subscription_week_slots(v_week_start, p_payee_id, p_payee_is_manual) sl
    where sl.tier = v_tier and sl.covered and sl.occupies;

    if v_covered_count < v_effective_limit or public._subscription_week_is_unlimited(p_payee_id, p_payee_is_manual, v_tier, v_week_start) then
      v_result.outcome := 'covered';
      v_result.non_coverage_reason := null;
    else
      v_result.outcome := 'allowance_exceeded';
      v_result.non_coverage_reason := 'allowance_exceeded';
    end if;
  end if;

  if v_result.outcome = 'covered' then
    v_result.covered := true;
    v_result.ok := true;
  else
    v_result.covered := false;
    v_result.ok := coalesce(p_accept_extra, false);
  end if;

  return v_result;
end;
$function$

;

CREATE OR REPLACE FUNCTION public._subscription_week_usage(p_subscription_id uuid, p_payee_id uuid, p_payee_is_manual boolean, p_week_start date, p_tiers subscription_tier[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with counted as (
    select * from public._subscription_week_slots(p_week_start, p_payee_id, p_payee_is_manual)
  ),
  rows as (
    select
      t.tier,
      coalesce((
        select max(ctx.weekly_limit)
        from generate_series(p_week_start, p_week_start + 5, interval '1 day') d,
             lateral public.subscription_effective_context(p_payee_id, p_payee_is_manual, d::date, t.tier) ctx
        where ctx.in_window
      ), 0) as configured_weekly_limit,
      public._subscription_week_reported_limit(p_payee_id, p_payee_is_manual, t.tier, p_week_start) as effective_weekly_limit,
      (select count(*) from counted c where c.tier = t.tier and c.covered and c.occupies) as used,
      (select count(*) from counted c where c.tier = t.tier and c.covered and c.slot_state = 'attended') as attended,
      (select count(*) from counted c where c.tier = t.tier and c.covered and c.slot_state = 'penalty') as penalty,
      (select count(*) from counted c where c.tier = t.tier and c.covered and c.slot_state = 'unmarked') as unmarked,
      (select count(*) from counted c where c.tier = t.tier and c.covered and c.slot_state = 'reserved') as reserved,
      (select count(*) from counted c where c.tier = t.tier and c.slot_state = 'released') as released,
      (select count(*) from counted c where c.tier = t.tier and not c.covered and c.occupies
         and c.non_coverage_reason in ('allowance_exceeded', 'frozen', 'tier_not_included', 'paid_at_regular_price')) as extra,
      t.ord
    from unnest(p_tiers) with ordinality as t(tier, ord)
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'tier', r.tier,
      'configured_weekly_limit', r.configured_weekly_limit,
      'effective_weekly_limit', r.effective_weekly_limit,
      'used', r.used,
      'attended', r.attended,
      'penalty', r.penalty,
      'unmarked', r.unmarked,
      'reserved', r.reserved,
      'released', r.released,
      'extra', r.extra,
      'unlimited', public._subscription_week_is_unlimited(p_payee_id, p_payee_is_manual, r.tier, p_week_start)
    ) order by r.ord
  ), '[]'::jsonb)
  from rows r
  where r.configured_weekly_limit > 0 or r.effective_weekly_limit > 0 or r.used > 0 or r.extra > 0 or r.released > 0
     or public._subscription_week_is_unlimited(p_payee_id, p_payee_is_manual, r.tier, p_week_start);
$function$

;

CREATE OR REPLACE FUNCTION public._subscription_integrity_check()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_today date := public._studio_today_date();
  v_week date := v_today - extract(dow from v_today)::int;
  v_overdue int;
  v_over int;
begin
  select count(*) into v_overdue
  from public.subscriptions s
  join lateral public._subscription_next_charge(s.id) nc on true
  join public.subscription_versions v on v.subscription_id = s.id and v.effective_to is null
  where s.deleted_at is null and nc.charge_date <= v_today and v.plan_start_date <= v_today;

  select coalesce(sum(case when coalesce((u->>'unlimited')::boolean, false) then 0
    else greatest((u->>'used')::int - (u->>'effective_weekly_limit')::int, 0) end), 0) into v_over
  from (select distinct payee_id, payee_is_manual from public.subscriptions where deleted_at is null) p
  cross join lateral jsonb_array_elements(public._subscription_week_usage(
    null, p.payee_id, p.payee_is_manual, v_week,
    (select array_agg(t order by t) from unnest(enum_range(null::public.subscription_tier)) t))) u;

  if v_overdue > 0 then
    perform public._report_system_error(
      p_source := 'trusted', p_subsystem := 'subscriptions', p_operation := 'integrity_check',
      p_error_class := 'overdue_charge', p_message := v_overdue || ' subscription(s) have a due charge that was not posted',
      p_severity := 'error', p_entities := jsonb_build_object('count', v_overdue),
      p_fingerprint_key := 'subscription_overdue_charge');
  end if;
  if v_over > 0 then
    perform public._report_system_error(
      p_source := 'trusted', p_subsystem := 'subscriptions', p_operation := 'integrity_check',
      p_error_class := 'over_allocation', p_message := v_over || ' covered session(s) above the effective allowance this week',
      p_severity := 'warning', p_entities := jsonb_build_object('count', v_over, 'week_start', v_week),
      p_fingerprint_key := 'subscription_over_allocation');
  end if;
  return jsonb_build_object('overdue_charges', v_overdue, 'over_allocated_sessions', v_over);
end;
$function$

;

CREATE OR REPLACE FUNCTION public.manager_subscription_week_utilization(p_week_start date)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_today date := public._studio_today_date();
  v_week date;
  v_tiers public.subscription_tier[];
  v_rows jsonb;
begin
  if v_uid is null or not public.is_manager(v_uid) then
    return json_build_object('ok', false, 'error', 'forbidden');
  end if;
  if p_week_start is null then
    return json_build_object('ok', false, 'error', 'invalid_week');
  end if;
  v_week := p_week_start - extract(dow from p_week_start)::int;
  select array_agg(t order by t) into v_tiers from unnest(enum_range(null::public.subscription_tier)) t;

  select coalesce(jsonb_agg(jsonb_build_object(
      'payee_id', p.payee_id, 'payee_is_manual', p.payee_is_manual, 'payee_display_name', p.name,
      'subscription_id', p.subscription_id, 'tier', u->>'tier',
      'unlimited', coalesce((u->>'unlimited')::boolean, false),
      'available', case when coalesce((u->>'unlimited')::boolean, false) then (u->>'used')::int else (u->>'effective_weekly_limit')::int end,
      'occupied', (u->>'used')::int,
      'attended', (u->>'attended')::int, 'penalty', (u->>'penalty')::int,
      'unmarked', (u->>'unmarked')::int, 'reserved', (u->>'reserved')::int,
      'released', (u->>'released')::int, 'extra', (u->>'extra')::int,
      'remaining', case when coalesce((u->>'unlimited')::boolean, false) then 0 else greatest((u->>'effective_weekly_limit')::int - (u->>'used')::int, 0) end,
      'over', case when coalesce((u->>'unlimited')::boolean, false) then 0 else greatest((u->>'used')::int - (u->>'effective_weekly_limit')::int, 0) end
    ) order by p.name), '[]'::jsonb)
  into v_rows
  from (
    select distinct on (s.payee_id, s.payee_is_manual)
      s.payee_id, s.payee_is_manual, s.id as subscription_id,
      coalesce(case when not s.payee_is_manual then pr.full_name else mp.full_name end, '(unknown)') as name
    from public.subscriptions s
    left join public.profiles pr on not s.payee_is_manual and pr.user_id = s.payee_id
    left join public.manual_participants mp on s.payee_is_manual and mp.id = s.payee_id
    where s.deleted_at is null
    order by s.payee_id, s.payee_is_manual, s.created_at desc
  ) p
  cross join lateral jsonb_array_elements(public._subscription_week_usage(null, p.payee_id, p.payee_is_manual, v_week, v_tiers)) u;

  return (
    select jsonb_build_object(
      'ok', true,
      'week_start', v_week,
      'week_end', v_week + 6,
      'mode', case when v_week + 6 < v_today then 'closed' when v_week > v_today then 'future' else 'current' end,
      'available', coalesce(sum((r->>'available')::int), 0),
      'used', coalesce(sum((r->>'attended')::int + (r->>'penalty')::int), 0),
      'attended', coalesce(sum((r->>'attended')::int), 0),
      'penalty', coalesce(sum((r->>'penalty')::int), 0),
      'unmarked', coalesce(sum((r->>'unmarked')::int), 0),
      'reserved', coalesce(sum((r->>'reserved')::int), 0),
      'remaining', coalesce(sum((r->>'remaining')::int), 0),
      'over_allocated', coalesce(sum((r->>'over')::int), 0),
      'released', coalesce(sum((r->>'released')::int), 0),
      'extra_regular_price', coalesce(sum((r->>'extra')::int), 0),
      'rows', v_rows
    )::json
    from jsonb_array_elements(v_rows) r
  );
end;
$function$

;

CREATE OR REPLACE FUNCTION public.get_subscription_detail(p_subscription_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_sub public.subscriptions%rowtype;
  v_versions jsonb;
  v_freezes jsonb;
  v_periods jsonb;
begin
  if v_uid is null or not public.is_manager(v_uid) then
    return json_build_object('ok', false, 'error', 'forbidden');
  end if;

  select * into v_sub from public.subscriptions where id = p_subscription_id;
  if not found then
    return json_build_object('ok', false, 'error', 'subscription_not_found');
  end if;

  select coalesce(jsonb_agg(to_jsonb(v) - 'created_by' || jsonb_build_object(
    'display_status', public.subscription_version_display_status(v.id, public._studio_today_date()),
    'effective_plan_end_date', public.subscription_effective_plan_end_date(v.id),
    'allowances', (
      select coalesce(jsonb_object_agg(a.tier::text, a.weekly_limit), '{}'::jsonb)
      from public.subscription_version_allowances a where a.version_id = v.id
    ),
    'unlimited_tiers', (
      select coalesce(jsonb_agg(a.tier::text order by a.tier), '[]'::jsonb)
      from public.subscription_version_allowances a where a.version_id = v.id and a.unlimited
    )
  ) order by v.version_no), '[]'::jsonb)
  into v_versions
  from public.subscription_versions v
  where v.subscription_id = p_subscription_id;

  select coalesce(jsonb_agg(to_jsonb(f) order by f.freeze_from), '[]'::jsonb)
  into v_freezes
  from public.subscription_freezes f
  where f.subscription_id = p_subscription_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'period_id', bp.id,
    'period_start', bp.period_start,
    'period_end', bp.period_end,
    'raw_period_start', bp.raw_period_start,
    'raw_period_end', bp.raw_period_end,
    'frozen_days_applied', bp.frozen_days_applied,
    'charges', (
      select coalesce(jsonb_agg(to_jsonb(c) order by c.created_at), '[]'::jsonb)
      from public.subscription_charges c where c.billing_period_id = bp.id
    )
  ) order by bp.raw_period_start), '[]'::jsonb)
  into v_periods
  from public.subscription_billing_periods bp
  where bp.subscription_id = p_subscription_id;

  return json_build_object(
    'ok', true,
    'subscription', to_jsonb(v_sub),
    'versions', v_versions,
    'freezes', v_freezes,
    'billing_periods', v_periods,
    'next_billing_date', public.subscription_effective_next_billing_date(p_subscription_id)
  );
end;
$function$

;

CREATE OR REPLACE FUNCTION public.get_my_subscription()
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_sub public.subscriptions%rowtype;
  v_version public.subscription_versions%rowtype;
  v_today date := public._studio_today_date();
  v_week_start date := v_today - extract(dow from v_today)::int;
  v_next_week_start date := v_week_start + 7;
  v_next_billing_date date;
  v_effective_plan_end_date date;
  v_current_freeze jsonb;
  v_upcoming_freeze jsonb;
  v_allowances jsonb;
  v_tiers public.subscription_tier[];
  v_usage jsonb;
  v_this_extra jsonb;
  v_next_usage jsonb;
  v_is_scheduled boolean;
begin
  if v_uid is null then
    return json_build_object('ok', false, 'error', 'not_authenticated');
  end if;

  -- The running subscription if there is one, else the next one to start.
  select s.* into v_sub
  from public.subscriptions s
  join public.subscription_versions cv on cv.subscription_id = s.id and cv.effective_to is null
  where s.payee_id = v_uid
    and s.payee_is_manual = false
    and s.deleted_at is null
    and public.subscription_version_display_status(cv.id, v_today) not in ('stopped', 'completed')
  order by (public.subscription_version_display_status(cv.id, v_today) = 'scheduled') asc, cv.plan_start_date asc
  limit 1;

  if not found then
    return json_build_object('ok', true, 'has_subscription', false);
  end if;

  select v.* into v_version
  from public.subscription_versions v
  where v.subscription_id = v_sub.id and v.effective_to is null
  limit 1;

  if not found then
    return json_build_object('ok', true, 'has_subscription', false);
  end if;

  v_is_scheduled := public.subscription_version_display_status(v_version.id, v_today) = 'scheduled';

  v_next_billing_date := public.subscription_effective_next_billing_date(v_sub.id);
  v_effective_plan_end_date := public.subscription_effective_plan_end_date(v_version.id);

  select to_jsonb(f) - 'id' - 'subscription_id' - 'created_by' - 'created_at' - 'cancelled_at'
  into v_current_freeze
  from public.subscription_freezes f
  where f.subscription_id = v_sub.id
    and f.cancelled_at is null
    and v_today between f.freeze_from and f.freeze_until
  limit 1;

  select to_jsonb(f) - 'id' - 'subscription_id' - 'created_by' - 'created_at' - 'cancelled_at'
  into v_upcoming_freeze
  from public.subscription_freezes f
  where f.subscription_id = v_sub.id
    and f.cancelled_at is null
    and f.freeze_from > v_today
  order by f.freeze_from asc
  limit 1;

  select coalesce(jsonb_object_agg(a.tier::text, a.weekly_limit), '{}'::jsonb)
  into v_allowances
  from public.subscription_version_allowances a
  where a.version_id = v_version.id and (a.weekly_limit > 0 or a.unlimited);

  -- This week: unchanged rows (current version's included tiers), each with `extra` added.
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'tier', a.tier,
      'configured_weekly_limit', a.weekly_limit,
      'unlimited', a.unlimited,
      'effective_weekly_limit', public._subscription_week_reported_limit(v_sub.payee_id, false, a.tier, v_week_start),
      'used', (
        select count(*)
        from public._subscription_week_slots(v_week_start, v_sub.payee_id, false) sl
        where sl.tier = a.tier and sl.covered and sl.occupies
      )
    )
    order by a.tier
  ), '[]'::jsonb)
  into v_usage
  from public.subscription_version_allowances a
  where a.version_id = v_version.id and (a.weekly_limit > 0 or a.unlimited)
    -- Before a subscription starts, this week has no allowance to report. Not "0 of 0, used up".
    and (not v_is_scheduled or a.unlimited or public.subscription_effective_weekly_limit(v_sub.payee_id, false, a.tier, v_week_start) > 0);

  select array_agg(t order by t) into v_tiers from unnest(enum_range(null::public.subscription_tier)) t;
  v_this_extra := public._subscription_week_usage(v_sub.id, v_sub.payee_id, false, v_week_start, v_tiers);
  select coalesce(jsonb_agg(
    u.row || jsonb_build_object('extra', coalesce((
      select (e->>'extra')::int from jsonb_array_elements(v_this_extra) e where e->>'tier' = u.row->>'tier'
    ), 0))
    order by u.ord
  ), '[]'::jsonb)
  into v_usage
  from jsonb_array_elements(v_usage) with ordinality as u(row, ord);

  v_next_usage := public._subscription_week_usage(v_sub.id, v_sub.payee_id, false, v_next_week_start, v_tiers);

  return json_build_object(
    'ok', true,
    'has_subscription', true,
    'is_frozen', v_current_freeze is not null,
    'is_scheduled', v_is_scheduled,
    'monthly_price_ils', v_version.monthly_price_ils,
    'plan_start_date', v_version.plan_start_date,
    'plan_end_date', v_version.plan_end_date,
    'effective_plan_end_date', v_effective_plan_end_date,
    'has_no_end_date', v_version.has_no_end_date,
    'next_billing_date', v_next_billing_date,
    'current_freeze', v_current_freeze,
    'upcoming_freeze', v_upcoming_freeze,
    'week_start', v_week_start,
    'allowances', v_allowances,
    'unlimited_tiers', (select coalesce(jsonb_agg(a.tier::text order by a.tier), '[]'::jsonb) from public.subscription_version_allowances a where a.version_id = v_version.id and a.unlimited),
    'weekly_usage', v_usage,
    'next_week', jsonb_build_object(
      'week_start', v_next_week_start,
      'week_end', v_next_week_start + 6,
      'usage', v_next_usage
    ) || public._subscription_week_days(v_sub.payee_id, false, v_next_week_start)
  );
end;
$function$

;

CREATE OR REPLACE FUNCTION public.edit_subscription_version(p_subscription_id uuid, p_effective_from date, p_new_price numeric DEFAULT NULL::numeric, p_new_plan_end_date date DEFAULT NULL::date, p_clear_end_date boolean DEFAULT false, p_new_allowances jsonb DEFAULT NULL::jsonb, p_confirmed boolean DEFAULT false)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_current public.subscription_versions%rowtype;
  v_impact jsonb;
  v_new_version_id uuid;
  v_new_plan_end_date date;
  v_has_history boolean;
  v_rows int;
  r record;
  v_res json;
  v_current_allowances_map jsonb;
  v_new_allowances_map jsonb;
  v_actually_changed boolean;
begin
  if v_uid is null or not public.is_manager(v_uid) then
    return json_build_object('ok', false, 'error', 'forbidden');
  end if;
  if p_new_price is not null and p_new_price < 0 then
    return json_build_object('ok', false, 'error', 'invalid_price');
  end if;
  if p_effective_from is null then
    return json_build_object('ok', false, 'error', 'effective_from_required');
  end if;
  -- A screen from before unlimited allowances existed sends weekly_limit only; saving it would silently turn an unlimited
  -- tier into "not included".
  if p_new_allowances is not null
     and exists (select 1 from public.subscription_versions v join public.subscription_version_allowances a on a.version_id = v.id
                 where v.subscription_id = p_subscription_id and v.effective_to is null and a.unlimited)
     and not exists (select 1 from jsonb_array_elements(p_new_allowances) x where x ? 'unlimited') then
    return json_build_object('ok', false, 'error', 'client_update_required');
  end if;

  perform pg_advisory_xact_lock(public.subscription_admin_lock_key(p_subscription_id));

  select * into v_current from public.subscription_versions
  where subscription_id = p_subscription_id and effective_to is null;
  if not found then
    return json_build_object('ok', false, 'error', 'no_current_version');
  end if;

  -- Server-side impact recompute, always — never trust a client-supplied earlier preview, whether
  -- this is the first preview call or the confirmed application.
  v_impact := public.subscription_compute_impact(
    p_subscription_id, 'edit',
    null, null, null,
    p_effective_from, p_new_price, p_new_plan_end_date, p_clear_end_date, p_new_allowances
  );
  if not coalesce((v_impact->>'ok')::boolean, false) then
    return jsonb_build_object('ok', false, 'error', v_impact->>'error')::json;
  end if;

  if coalesce((v_impact->>'count')::int, 0) > 0 and not coalesce(p_confirmed, false) then
    return json_build_object('ok', true, 'action', 'preview', 'impact', v_impact);
  end if;

  v_new_plan_end_date := case when p_clear_end_date then null else coalesce(p_new_plan_end_date, v_current.plan_end_date) end;

  -- Whether this edit actually changes any subscription term, vs. just re-saving the form with the
  -- same price/end-date/allowances under a (possibly different) effective_from. Zero-weight tiers are
  -- normalized out of both sides before comparing allowances, matching how the UI itself treats "0
  -- per week" as "not included" (ManagerSubscriptionDetailScreen's allowances section filters the
  -- same way) -- so a resubmitted full 7-tier array with the same nonzero tiers is not a "change"
  -- just because it also spells out zeros the current version's rows happen to omit, or vice versa.
  select coalesce(jsonb_object_agg(tier::text, case when unlimited then to_jsonb('unlimited'::text) else to_jsonb(weekly_limit) end), '{}'::jsonb)
  into v_current_allowances_map
  from public.subscription_version_allowances
  where version_id = v_current.id and (weekly_limit <> 0 or unlimited);

  if p_new_allowances is not null then
    select coalesce(jsonb_object_agg((a->>'tier'), case when coalesce((a->>'unlimited')::boolean, false) then to_jsonb('unlimited'::text) else to_jsonb((a->>'weekly_limit')::int) end), '{}'::jsonb)
    into v_new_allowances_map
    from jsonb_array_elements(p_new_allowances) a
    where (a->>'weekly_limit')::int <> 0 or coalesce((a->>'unlimited')::boolean, false);
  end if;

  v_actually_changed :=
    (p_new_price is not null and p_new_price is distinct from v_current.monthly_price_ils)
    or (v_new_plan_end_date is distinct from v_current.plan_end_date)
    or (p_new_allowances is not null and v_new_allowances_map is distinct from v_current_allowances_map);

  -- Idempotency (fixed — pre-merge review round 2): the key MUST distinguish a true retry of the
  -- identical request from a genuinely distinct edit that happens to share a subscription/date.
  -- Hashing subscription+action+date ALONE (the original design) collapsed two different edits
  -- effective on the same date into one "operation" — e.g. price 300 then a later, deliberate
  -- price 350 correction for the same date would have been misread as a retry of the first and
  -- silently dropped. The key now incorporates every business-relevant field actually being
  -- changed (price, resulting plan_end_date, and the canonical text form of the allowances jsonb,
  -- which is stable/order-independent since Postgres normalizes jsonb on parse) so two payloads
  -- differing in ANY of those fields always produce different keys, while two calls with an
  -- identical payload converge to the same key (a true retry).
  declare
    v_source_id uuid := md5(
      p_subscription_id::text || '|edit|' || p_effective_from::text || '|' ||
      coalesce(p_new_price::text, 'null') || '|' ||
      coalesce(v_new_plan_end_date::text, 'null') || '|' ||
      coalesce(p_new_allowances::text, 'null')
    )::uuid;
  begin
    -- A true retry is the identical request with nothing left to change. The same payload after other edits is a real
    -- change, and needs its own ledger key.
    if exists (select 1 from public.subscription_impact_events where subscription_id = p_subscription_id
               and action_type = 'edit' and action_source_id = v_source_id and confirmed = true) then
      if not v_actually_changed then
        return json_build_object('ok', true, 'action', 'already_applied');
      end if;
      v_source_id := md5(v_source_id::text || '|' || (select count(*) from public.subscription_impact_events
                         where subscription_id = p_subscription_id and action_type = 'edit'))::uuid;
    end if;

    if p_effective_from < v_current.effective_from then
      return json_build_object('ok', false, 'error', 'effective_from_before_current_version');
    end if;

    if not v_actually_changed then
      -- Nothing about price, plan end date, or allowances is actually different — never close the
      -- current version or insert an identical-looking duplicate purely because the form was saved
      -- with a (possibly different) effective_from. The reconcile/billing-correction steps below
      -- still run against the unchanged current version and are no-ops (same amount -> 'unchanged',
      -- no charge rows written), so this path is a true no-op end to end.
      v_new_version_id := v_current.id;
    elsif p_effective_from = v_current.effective_from then
      -- Safety check (fixed — pre-merge review round 2): re-verified fresh against the live schema
      -- that the only two tables referencing subscription_versions.id are
      -- subscription_billing_periods.version_id and subscription_registration_coverage.version_id
      -- (subscription_version_allowances also references it, but every version has allowance rows
      -- immediately upon creation — that is configuration, not history, and is excluded here).
      select exists (
        select 1 from public.subscription_billing_periods where version_id = v_current.id
        union all
        select 1 from public.subscription_registration_coverage where version_id = v_current.id
      ) into v_has_history;

      if not v_has_history then
        -- Case (a): brand-new version, nothing depends on it yet — safe to update in place.
        update public.subscription_versions
        set monthly_price_ils = coalesce(p_new_price, v_current.monthly_price_ils),
            plan_end_date = v_new_plan_end_date
        where id = v_current.id;
        v_new_version_id := v_current.id;

        if p_new_allowances is not null then
          delete from public.subscription_version_allowances where version_id = v_current.id;
          insert into public.subscription_version_allowances (version_id, tier, weekly_limit, unlimited)
          select v_current.id, (a->>'tier')::public.subscription_tier,
            case when coalesce((a->>'unlimited')::boolean, false) then 0 else (a->>'weekly_limit')::int end,
            coalesce((a->>'unlimited')::boolean, false)
          from jsonb_array_elements(p_new_allowances) a;
        end if;
      else
        -- Case (b): history already exists against this exact version. Never mutate it in place —
        -- close it with effective_to = its OWN effective_from (a deliberate, explicitly-safe
        -- zero-width case; see 20260924146000's constraint-relaxation comment for the proof that a
        -- zero-width version can never match any real billing segment) and insert a genuinely new
        -- version at that same date. The original row's fields are never touched, preserving full
        -- auditability, while "from the beginning" semantics and correct corrections are honored
        -- via the normal reconcile/billing-correction steps below.
        update public.subscription_versions
        set effective_to = p_effective_from
        where id = v_current.id and effective_to is null;
        get diagnostics v_rows = row_count;
        if v_rows = 0 then
          return json_build_object('ok', false, 'error', 'concurrent_modification');
        end if;

        insert into public.subscription_versions (
          subscription_id, version_no, effective_from, monthly_price_ils, anchor_day,
          plan_start_date, plan_end_date, created_by
        ) values (
          p_subscription_id,
          (select coalesce(max(version_no), 0) + 1 from public.subscription_versions where subscription_id = p_subscription_id),
          p_effective_from,
          coalesce(p_new_price, v_current.monthly_price_ils),
          v_current.anchor_day,
          v_current.plan_start_date,
          v_new_plan_end_date,
          v_uid
        ) returning id into v_new_version_id;

        update public.subscription_versions set superseded_by = v_new_version_id where id = v_current.id;

        if p_new_allowances is not null then
          insert into public.subscription_version_allowances (version_id, tier, weekly_limit, unlimited)
          select v_new_version_id, (a->>'tier')::public.subscription_tier,
            case when coalesce((a->>'unlimited')::boolean, false) then 0 else (a->>'weekly_limit')::int end,
            coalesce((a->>'unlimited')::boolean, false)
          from jsonb_array_elements(p_new_allowances) a;
        else
          insert into public.subscription_version_allowances (version_id, tier, weekly_limit, unlimited)
          select v_new_version_id, tier, weekly_limit, unlimited
          from public.subscription_version_allowances where version_id = v_current.id;
        end if;
      end if;
    else
      update public.subscription_versions
      set effective_to = p_effective_from
      where id = v_current.id and effective_to is null;
      get diagnostics v_rows = row_count;
      if v_rows = 0 then
        return json_build_object('ok', false, 'error', 'concurrent_modification');
      end if;

      insert into public.subscription_versions (
        subscription_id, version_no, effective_from, monthly_price_ils, anchor_day,
        plan_start_date, plan_end_date, created_by
      ) values (
        p_subscription_id,
        (select coalesce(max(version_no), 0) + 1 from public.subscription_versions where subscription_id = p_subscription_id),
        p_effective_from,
        coalesce(p_new_price, v_current.monthly_price_ils),
        v_current.anchor_day,
        v_current.plan_start_date,
        v_new_plan_end_date,
        v_uid
      ) returning id into v_new_version_id;

      update public.subscription_versions set superseded_by = v_new_version_id where id = v_current.id;

      if p_new_allowances is not null then
        insert into public.subscription_version_allowances (version_id, tier, weekly_limit, unlimited)
        select v_new_version_id, (a->>'tier')::public.subscription_tier,
          case when coalesce((a->>'unlimited')::boolean, false) then 0 else (a->>'weekly_limit')::int end,
          coalesce((a->>'unlimited')::boolean, false)
        from jsonb_array_elements(p_new_allowances) a;
      else
        insert into public.subscription_version_allowances (version_id, tier, weekly_limit, unlimited)
        select v_new_version_id, tier, weekly_limit, unlimited
        from public.subscription_version_allowances where version_id = v_current.id;
      end if;
    end if;

    -- Reconcile every affected (tier, week_start) for real.
    for r in
      select distinct tier, week_start
      from public.subscription_registration_coverage
      where subscription_id = p_subscription_id
        and week_start >= (p_effective_from - extract(dow from p_effective_from)::int)
    loop
      perform public.subscription_reconcile_week(p_subscription_id, r.week_start, r.tier);
    end loop;

    -- Billing corrections for every existing billing period that overlaps the new version's
    -- effective window, through the Phase 3 correction engine, keyed to this edit's deterministic
    -- (now payload-inclusive) source_event_id (idempotent — a retry converges to
    -- 'unchanged'/'already_corrected').
    -- The engine takes RAW (unshifted) period bounds and adds the frozen days itself (20260928141108); passing the
    -- already-shifted effective dates made it shift twice, miss the existing row (unique on raw_period_start) and
    -- insert a duplicate billing period with a second full charge whenever the subscription had a freeze.
    for r in
      select bp.raw_period_start, bp.raw_period_end
      from public.subscription_billing_periods bp
      where bp.subscription_id = p_subscription_id
        and bp.period_end > p_effective_from
      order by bp.raw_period_start asc
    loop
      perform public.subscription_generate_or_correct_billing_period(
        p_subscription_id, v_new_version_id, r.raw_period_start, r.raw_period_end,
        v_source_id, 'edit_correction'
      );
    end loop;

    insert into public.subscription_impact_events (
      subscription_id, action_type, action_source_id, effective_date, confirmed, created_by
    ) values (
      p_subscription_id, 'edit', v_source_id, p_effective_from, true, v_uid
    )
    on conflict (subscription_id, action_type, action_source_id) do update set confirmed = true;

    if v_actually_changed then
      perform public._insert_activity_event(v_uid, 'subscription_edited', 'subscription', p_subscription_id::text,
        jsonb_build_object('effective_from', p_effective_from, 'version_id', v_new_version_id, 'new_price', p_new_price,
          'new_plan_end_date', v_new_plan_end_date, 'allowances_changed', p_new_allowances is not null));
    end if;

    return json_build_object('ok', true, 'action', 'applied', 'version_id', v_new_version_id, 'impact', v_impact);
  end;
end;
$function$

;

CREATE OR REPLACE FUNCTION public.subscription_compute_impact(p_subscription_id uuid, p_action_type subscription_impact_action_type, p_freeze_from date DEFAULT NULL::date, p_freeze_until date DEFAULT NULL::date, p_stop_date date DEFAULT NULL::date, p_new_effective_from date DEFAULT NULL::date, p_new_price numeric DEFAULT NULL::numeric, p_new_plan_end_date date DEFAULT NULL::date, p_clear_end_date boolean DEFAULT false, p_new_allowances jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_sub public.subscriptions%rowtype;
  v_current public.subscription_versions%rowtype;
  v_new_version_id uuid;
  v_freeze_id uuid;
  v_range_start date;
  v_items jsonb := '[]'::jsonb;
  v_count int := 0;
  v_has_history boolean;
  v_new_plan_end_date date;
  v_preview_next_billing_date date;
  v_preview_effective_plan_end_date date;
  r record;
  v_after public.subscription_registration_coverage%rowtype;
begin
  select * into v_sub from public.subscriptions where id = p_subscription_id and deleted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'subscription_not_found');
  end if;

  select * into v_current from public.subscription_versions
  where subscription_id = p_subscription_id and effective_to is null;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'no_current_version');
  end if;

  if p_action_type = 'freeze' then
    if p_freeze_from is null or p_freeze_until is null then
      return jsonb_build_object('ok', false, 'error', 'freeze_dates_required');
    end if;
    v_range_start := p_freeze_from;
  elsif p_action_type = 'stop' then
    if p_stop_date is null then
      return jsonb_build_object('ok', false, 'error', 'stop_date_required');
    end if;
    v_range_start := p_stop_date;
  elsif p_action_type = 'edit' then
    if p_new_effective_from is null then
      return jsonb_build_object('ok', false, 'error', 'effective_from_required');
    end if;
    v_range_start := p_new_effective_from;
  else
    return jsonb_build_object('ok', false, 'error', 'unsupported_action_type');
  end if;

  create temporary table if not exists _subscription_impact_before (
    coverage_id uuid primary key,
    covered boolean not null
  ) on commit drop;
  delete from _subscription_impact_before where coverage_id is not null;

  insert into _subscription_impact_before (coverage_id, covered)
  select id, covered from public.subscription_registration_coverage
  where subscription_id = p_subscription_id;

  begin
    if p_action_type = 'freeze' then
      insert into public.subscription_freezes (subscription_id, freeze_from, freeze_until)
      values (p_subscription_id, p_freeze_from, p_freeze_until)
      returning id into v_freeze_id;

    elsif p_action_type = 'stop' then
      update public.subscription_versions
      set stopped_effective_date = p_stop_date
      where id = v_current.id;

    elsif p_action_type = 'edit' then
      v_new_plan_end_date := case when p_clear_end_date then null else coalesce(p_new_plan_end_date, v_current.plan_end_date) end;

      if p_new_effective_from < v_current.effective_from then
        return jsonb_build_object('ok', false, 'error', 'effective_from_before_current_version');
      end if;

      if p_new_effective_from = v_current.effective_from then
        select exists (
          select 1 from public.subscription_billing_periods where version_id = v_current.id
          union all
          select 1 from public.subscription_registration_coverage where version_id = v_current.id
        ) into v_has_history;

        if not v_has_history then
          update public.subscription_versions
          set monthly_price_ils = coalesce(p_new_price, v_current.monthly_price_ils),
              plan_end_date = v_new_plan_end_date
          where id = v_current.id;
          v_new_version_id := v_current.id;

          if p_new_allowances is not null then
            delete from public.subscription_version_allowances where version_id = v_current.id;
            insert into public.subscription_version_allowances (version_id, tier, weekly_limit, unlimited)
            select v_current.id, (a->>'tier')::public.subscription_tier,
              case when coalesce((a->>'unlimited')::boolean, false) then 0 else (a->>'weekly_limit')::int end,
              coalesce((a->>'unlimited')::boolean, false)
            from jsonb_array_elements(p_new_allowances) a;
          end if;
        else
          update public.subscription_versions
          set effective_to = p_new_effective_from
          where id = v_current.id;

          insert into public.subscription_versions (
            subscription_id, version_no, effective_from, monthly_price_ils, anchor_day,
            plan_start_date, plan_end_date, created_by
          ) values (
            p_subscription_id,
            (select coalesce(max(version_no), 0) + 1 from public.subscription_versions where subscription_id = p_subscription_id),
            p_new_effective_from,
            coalesce(p_new_price, v_current.monthly_price_ils),
            v_current.anchor_day,
            v_current.plan_start_date,
            v_new_plan_end_date,
            v_current.created_by
          ) returning id into v_new_version_id;

          update public.subscription_versions set superseded_by = v_new_version_id where id = v_current.id;

          if p_new_allowances is not null then
            insert into public.subscription_version_allowances (version_id, tier, weekly_limit, unlimited)
            select v_new_version_id, (a->>'tier')::public.subscription_tier,
              case when coalesce((a->>'unlimited')::boolean, false) then 0 else (a->>'weekly_limit')::int end,
              coalesce((a->>'unlimited')::boolean, false)
            from jsonb_array_elements(p_new_allowances) a;
          else
            insert into public.subscription_version_allowances (version_id, tier, weekly_limit, unlimited)
            select v_new_version_id, tier, weekly_limit, unlimited
            from public.subscription_version_allowances where version_id = v_current.id;
          end if;
        end if;
      else
        update public.subscription_versions
        set effective_to = p_new_effective_from
        where id = v_current.id;

        insert into public.subscription_versions (
          subscription_id, version_no, effective_from, monthly_price_ils, anchor_day,
          plan_start_date, plan_end_date, created_by
        ) values (
          p_subscription_id,
          (select coalesce(max(version_no), 0) + 1 from public.subscription_versions where subscription_id = p_subscription_id),
          p_new_effective_from,
          coalesce(p_new_price, v_current.monthly_price_ils),
          v_current.anchor_day,
          v_current.plan_start_date,
          v_new_plan_end_date,
          v_current.created_by
        ) returning id into v_new_version_id;

        update public.subscription_versions set superseded_by = v_new_version_id where id = v_current.id;

        if p_new_allowances is not null then
          insert into public.subscription_version_allowances (version_id, tier, weekly_limit, unlimited)
          select v_new_version_id, (a->>'tier')::public.subscription_tier,
            case when coalesce((a->>'unlimited')::boolean, false) then 0 else (a->>'weekly_limit')::int end,
            coalesce((a->>'unlimited')::boolean, false)
          from jsonb_array_elements(p_new_allowances) a;
        else
          insert into public.subscription_version_allowances (version_id, tier, weekly_limit, unlimited)
          select v_new_version_id, tier, weekly_limit, unlimited
          from public.subscription_version_allowances where version_id = v_current.id;
        end if;
      end if;
    end if;

    for r in
      select distinct tier, week_start
      from public.subscription_registration_coverage
      where subscription_id = p_subscription_id
        and week_start >= (v_range_start - extract(dow from v_range_start)::int)
    loop
      perform public.subscription_reconcile_week(p_subscription_id, r.week_start, r.tier);
    end loop;

    if p_action_type = 'freeze' then
      -- Actually run the real billing-period correction inside this rolled-back block, so the
      -- preview's derived dates come from the exact same authoritative logic the real freeze will
      -- use -- never computed independently here.
      for r in
        select bp.raw_period_start, bp.raw_period_end
        from public.subscription_billing_periods bp
        where bp.subscription_id = p_subscription_id
          and bp.period_end >= p_freeze_from
      loop
        perform public.subscription_generate_or_correct_billing_period(
          p_subscription_id, v_current.id, r.raw_period_start, r.raw_period_end, v_freeze_id, 'freeze_credit'
        );
      end loop;

      v_preview_next_billing_date := public.subscription_effective_next_billing_date(p_subscription_id);
      v_preview_effective_plan_end_date := public.subscription_effective_plan_end_date(v_current.id);
    end if;

    for v_after in
      select cov.*
      from public.subscription_registration_coverage cov
      join _subscription_impact_before b on b.coverage_id = cov.id
      where cov.subscription_id = p_subscription_id
        and b.covered = true
        and cov.covered = false
    loop
      v_count := v_count + 1;
      v_items := v_items || jsonb_build_object(
        'registration_id', v_after.registration_id,
        'manual_participant_id', v_after.manual_participant_id,
        'session_date', v_after.session_date,
        'week_start', v_after.week_start,
        'tier', v_after.tier,
        'new_non_coverage_reason', v_after.non_coverage_reason
      );
    end loop;

    raise exception using errcode = 'ZZ001', message = 'subscription_impact_preview_rollback';
  exception
    when sqlstate 'ZZ001' then
      null;
    when exclusion_violation then
      return jsonb_build_object('ok', false, 'error', 'freeze_overlap');
  end;

  return jsonb_build_object(
    'ok', true,
    'count', v_count,
    'items', v_items,
    'current_monthly_price_ils', v_current.monthly_price_ils,
    'preview_next_billing_date', v_preview_next_billing_date,
    'preview_effective_plan_end_date', v_preview_effective_plan_end_date,
    'estimate_note',
      'count is exact (recomputed via the real subscription_reconcile_week algorithm under the ' ||
      'hypothetical state, then rolled back). A precise dollar figure is intentionally not ' ||
      'estimated here — the exact amount is determined by subscription_generate_or_correct_' ||
      'billing_period at confirm time, which segments real calendar days across real prices. For a ' ||
      'freeze specifically, preview_next_billing_date/preview_effective_plan_end_date are computed '||
      'by actually running that same correction logic inside this rolled-back preview.'
  );
end;
$function$

;

CREATE OR REPLACE FUNCTION public.reactivate_subscription(p_source_subscription_id uuid, p_start_date date, p_end_date date DEFAULT NULL::date)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_src_sub public.subscriptions%rowtype;
  v_src_version public.subscription_versions%rowtype;
  v_new_sub_id uuid;
  v_new_version_id uuid;
  -- The reactivation date is the new monthly anchor (owner decision): a new billing cycle starts that day, so no short
  -- period can carry a full monthly charge. The source's history stays on the source.
  v_anchor smallint := extract(day from p_start_date)::smallint;
begin
  if v_uid is null or not public.is_manager(v_uid) then
    return json_build_object('ok', false, 'error', 'forbidden');
  end if;
  if p_start_date is null then
    return json_build_object('ok', false, 'error', 'invalid_start_date');
  end if;
  if p_end_date is not null and p_end_date < p_start_date then
    return json_build_object('ok', false, 'error', 'invalid_date_range');
  end if;

  select * into v_src_sub from public.subscriptions where id = p_source_subscription_id;
  if not found then
    return json_build_object('ok', false, 'error', 'source_subscription_not_found');
  end if;

  -- Copy from whichever version is most representative of the source's settings: its most recent
  -- (highest version_no) version, regardless of that source subscription's own current tombstoned/
  -- stopped state — reactivate is explicitly meant to work from historical/stopped/tombstoned
  -- subscriptions.
  select * into v_src_version from public.subscription_versions
  where subscription_id = p_source_subscription_id
  order by version_no desc limit 1;
  if not found then
    return json_build_object('ok', false, 'error', 'source_has_no_version');
  end if;

  perform pg_advisory_xact_lock(public.subscription_payee_create_lock_key(v_src_sub.payee_id, v_src_sub.payee_is_manual));

  if exists (
    select 1 from public.subscriptions s
    join public.subscription_versions v on v.subscription_id = s.id and v.effective_to is null
    where s.payee_id = v_src_sub.payee_id
      and s.payee_is_manual = v_src_sub.payee_is_manual
      and s.deleted_at is null
      and public.subscription_version_display_status(v.id, p_start_date) not in ('stopped', 'completed')
  ) then
    return json_build_object('ok', false, 'error', 'conflicting_active_subscription');
  end if;

  insert into public.subscriptions (payee_id, payee_is_manual, created_by)
  values (v_src_sub.payee_id, v_src_sub.payee_is_manual, v_uid)
  returning id into v_new_sub_id;

  -- p_end_date (this call's own parameter) independently controls the new lineage's duration —
  -- has_no_end_date derives automatically (generated column); the source's own has_no_end_date is
  -- never copied, matching "Requires new start date and optional end date ... from caller".
  insert into public.subscription_versions (
    subscription_id, version_no, effective_from, monthly_price_ils, anchor_day,
    plan_start_date, plan_end_date, created_by
  ) values (
    v_new_sub_id, 1, p_start_date, v_src_version.monthly_price_ils, v_anchor,
    p_start_date, p_end_date, v_uid
  ) returning id into v_new_version_id;

  -- Copies price/allowances/plan settings only — never freezes, charges, coverage, or billing
  -- periods, which all stay with the original historical subscription (a brand-new subscriptions
  -- row means no FK from any of those tables could ever point at this new lineage anyway).
  insert into public.subscription_version_allowances (version_id, tier, weekly_limit, unlimited)
  select v_new_version_id, tier, weekly_limit, unlimited
  from public.subscription_version_allowances where version_id = v_src_version.id;

  if p_start_date <= public._studio_today_date() then
    perform public.subscription_generate_or_correct_billing_period(
      v_new_sub_id, v_new_version_id, p_start_date,
      public.subscription_next_anchor_date(v_anchor, p_start_date),
      null, null
    );
  end if;

  perform public._subscription_cover_existing_future_registrations(v_new_sub_id);

  perform public._insert_activity_event(v_uid, 'subscription_reactivated', 'subscription', v_new_sub_id::text,
    jsonb_build_object('source_subscription_id', p_source_subscription_id, 'start_date', p_start_date, 'end_date', p_end_date));

  return json_build_object('ok', true, 'subscription_id', v_new_sub_id, 'version_id', v_new_version_id);
end;
$function$

;

CREATE OR REPLACE FUNCTION public.create_subscription(p_payee_id uuid, p_payee_is_manual boolean, p_monthly_price_ils numeric, p_start_date date, p_end_date date DEFAULT NULL::date, p_anchor_day smallint DEFAULT NULL::smallint, p_allowances jsonb DEFAULT '[]'::jsonb, p_initial_payment_amount_ils numeric DEFAULT NULL::numeric, p_initial_payment_method text DEFAULT NULL::text, p_initial_payment_payer_name text DEFAULT NULL::text, p_initial_payment_note text DEFAULT NULL::text, p_initial_payment_client_request_id uuid DEFAULT NULL::uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_unl boolean;
  v_uid uuid := auth.uid();
  v_subscription_id uuid;
  v_version_id uuid;
  v_anchor smallint;
  v_conflict record;
  v_tier public.subscription_tier;
  v_seen_tiers public.subscription_tier[] := '{}';
  a jsonb;
  v_limit int;
  v_payment_id uuid;
  v_existing_payment_id uuid;
begin
  if v_uid is null or not public.is_manager(v_uid) then
    return json_build_object('ok', false, 'error', 'forbidden');
  end if;

  if p_monthly_price_ils is null or p_monthly_price_ils < 0 then
    return json_build_object('ok', false, 'error', 'invalid_price');
  end if;
  if p_start_date is null then
    return json_build_object('ok', false, 'error', 'invalid_start_date');
  end if;
  if p_end_date is not null and p_end_date < p_start_date then
    return json_build_object('ok', false, 'error', 'invalid_date_range');
  end if;
  if p_payee_id is null then
    return json_build_object('ok', false, 'error', 'invalid_payee');
  end if;

  -- Initial payment is optional, but if any amount is supplied it must be well-formed -- checked
  -- up front, before any insert, so a bad payment never leaves a subscription created without it
  -- (or worse, a half-created pair).
  if p_initial_payment_amount_ils is not null then
    if p_initial_payment_amount_ils <= 0 then
      return json_build_object('ok', false, 'error', 'invalid_initial_payment_amount');
    end if;
    if p_initial_payment_method is null or btrim(p_initial_payment_method) = '' then
      return json_build_object('ok', false, 'error', 'invalid_initial_payment_method');
    end if;
    -- Idempotency fast path for the whole create-with-payment call: if this exact client token
    -- already produced a payment, the subscription side already happened too (same transaction),
    -- so treat this as "already done" rather than creating a second subscription.
    if p_initial_payment_client_request_id is not null then
      select id into v_existing_payment_id
      from public.athlete_account_payments
      where client_request_id = p_initial_payment_client_request_id;
      if found then
        return json_build_object(
          'ok', true, 'subscription_id', (select source_subscription_id from public.athlete_account_payments where id = v_existing_payment_id),
          'payment_id', v_existing_payment_id, 'duplicate', true
        );
      end if;
    end if;
  end if;

  -- Exactly one valid payee identity, reusing the existing validation trigger
  -- (_validate_subscription_payee) at INSERT time below; here we only reject the obviously-wrong
  -- shape early (dual-payee XOR is inherent to the two-column model, not a two-nullable-column
  -- pattern, so there is nothing further to XOR-check at this layer).

  perform pg_advisory_xact_lock(public.subscription_payee_create_lock_key(p_payee_id, p_payee_is_manual));

  -- Conflicting-active-subscription-lineage rule (judgment call -- see migration header §2):
  -- reject if this payee already has a non-tombstoned subscription whose CURRENT version's
  -- display status as of p_start_date is not 'stopped'/'completed'.
  select s.id into v_conflict
  from public.subscriptions s
  join public.subscription_versions v on v.subscription_id = s.id and v.effective_to is null
  where s.payee_id = p_payee_id
    and s.payee_is_manual = coalesce(p_payee_is_manual, false)
    and s.deleted_at is null
    and public.subscription_version_display_status(v.id, p_start_date) not in ('stopped', 'completed')
  limit 1;

  if found then
    return json_build_object('ok', false, 'error', 'conflicting_active_subscription', 'subscription_id', v_conflict.id);
  end if;

  v_anchor := coalesce(p_anchor_day, extract(day from p_start_date)::smallint);
  if v_anchor < 1 or v_anchor > 31 then
    return json_build_object('ok', false, 'error', 'invalid_anchor_day');
  end if;

  insert into public.subscriptions (payee_id, payee_is_manual, created_by)
  values (p_payee_id, coalesce(p_payee_is_manual, false), v_uid)
  returning id into v_subscription_id;

  insert into public.subscription_versions (
    subscription_id, version_no, effective_from, monthly_price_ils, anchor_day,
    plan_start_date, plan_end_date, created_by
  ) values (
    v_subscription_id, 1, p_start_date, p_monthly_price_ils, v_anchor,
    p_start_date, p_end_date, v_uid
  ) returning id into v_version_id;

  -- Normalize allowances: exactly one row per subscription_tier, defaulting an unspecified tier to
  -- weekly_limit 0 (tier not included), validating each supplied entry is a real tier with a
  -- non-negative integer limit. Stored exactly as configured, regardless of duration/end-date --
  -- has_no_end_date (derived from p_end_date) never affects weekly_limit in any way.
  for v_tier in select unnest(enum_range(null::public.subscription_tier)) loop
    v_limit := 0;
    v_unl := false;
    for a in select * from jsonb_array_elements(coalesce(p_allowances, '[]'::jsonb)) loop
      if (a->>'tier')::public.subscription_tier = v_tier then
        v_limit := (a->>'weekly_limit')::int;
        v_unl := coalesce((a->>'unlimited')::boolean, false);
      end if;
    end loop;
    if v_limit is null or v_limit < 0 then
      return json_build_object('ok', false, 'error', 'invalid_allowance', 'tier', v_tier::text);
    end if;
    insert into public.subscription_version_allowances (version_id, tier, weekly_limit, unlimited)
    values (v_version_id, v_tier, case when v_unl then 0 else v_limit end, v_unl);
  end loop;

  -- Immediate first billing if the start date is today/past -- reuses the exact Phase 3 engine,
  -- the same call generate_due_subscription_charges makes for a subscription's first period. If
  -- p_start_date is in the future, this call's own guard (v_next_start > v_today check lives in
  -- the daily job, not here) is replicated inline: only bill immediately when due.
  if p_start_date <= public._studio_today_date() then
    perform public.subscription_generate_or_correct_billing_period(
      v_subscription_id, v_version_id, p_start_date,
      public.subscription_next_anchor_after(v_anchor, p_start_date),
      null, null
    );
  end if;

  -- Initial payment (3.1): recorded as an ordinary athlete_account_payments row tagged to this
  -- subscription, in the SAME transaction as the subscription itself (this is a single plpgsql
  -- function invocation -- there is no implicit commit between statements), so a failure here
  -- rolls back the subscription too rather than leaving it payment-less and ambiguous. No receipt
  -- is issued. Partial/overpayment amounts are both allowed -- no comparison to the monthly price
  -- is enforced server-side (the UI defaults the field to the monthly price, but the manager may
  -- change it either way).
  if p_initial_payment_amount_ils is not null then
    begin
      insert into public.athlete_account_payments (
        payee_id, payee_is_manual, amount_ils, payment_method, payer_name, note, paid_at,
        source_subscription_id, client_request_id
      ) values (
        p_payee_id, coalesce(p_payee_is_manual, false), p_initial_payment_amount_ils, p_initial_payment_method,
        p_initial_payment_payer_name, p_initial_payment_note, public._studio_today_date(),
        v_subscription_id, p_initial_payment_client_request_id
      )
      returning id into v_payment_id;
    exception when unique_violation then
      select id into v_payment_id
      from public.athlete_account_payments
      where client_request_id = p_initial_payment_client_request_id;
    end;
  end if;

  -- Bookings the person already holds for future sessions are evaluated now; ended sessions are never touched.
  perform public._subscription_cover_existing_future_registrations(v_subscription_id);

  perform public._insert_activity_event(v_uid, 'subscription_created', 'subscription', v_subscription_id::text,
    jsonb_build_object('payee_id', p_payee_id, 'payee_is_manual', coalesce(p_payee_is_manual, false),
      'monthly_price_ils', p_monthly_price_ils, 'start_date', p_start_date, 'end_date', p_end_date));

  return json_build_object(
    'ok', true, 'subscription_id', v_subscription_id, 'version_id', v_version_id,
    'payment_id', v_payment_id,
    'future_registrations_covered', (select count(*) from public.subscription_registration_coverage c
                                     where c.subscription_id = v_subscription_id and c.covered)
  );
end;
$function$

;

drop function if exists public.list_active_subscriptions();
CREATE OR REPLACE FUNCTION public.list_active_subscriptions()
 RETURNS TABLE(subscription_id uuid, payee_id uuid, payee_is_manual boolean, payee_display_name text, version_id uuid, display_status text, monthly_price_ils numeric, anchor_day smallint, plan_start_date date, plan_end_date date, effective_plan_end_date date, has_no_end_date boolean, next_billing_date date, is_frozen boolean, current_weekly_limits jsonb, unlimited_tiers jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.is_manager(v_uid) then
    return;
  end if;

  return query
  select
    s.id,
    s.payee_id,
    s.payee_is_manual,
    coalesce(
      case when not s.payee_is_manual then p.full_name else mp.full_name end,
      '(unknown)'
    ),
    v.id,
    public.subscription_version_display_status(v.id, public._studio_today_date()),
    v.monthly_price_ils,
    v.anchor_day,
    v.plan_start_date,
    v.plan_end_date,
    public.subscription_effective_plan_end_date(v.id),
    v.has_no_end_date,
    public.subscription_effective_next_billing_date(s.id),
    exists (
      select 1 from public.subscription_freezes f
      where f.subscription_id = s.id and f.cancelled_at is null
        and public._studio_today_date() between f.freeze_from and f.freeze_until
    ),
    coalesce((
      select jsonb_object_agg(a.tier::text, a.weekly_limit)
      from public.subscription_version_allowances a
      where a.version_id = v.id
    ), '{}'::jsonb),
    coalesce((
      select jsonb_agg(a.tier::text order by a.tier)
      from public.subscription_version_allowances a
      where a.version_id = v.id and a.unlimited
    ), '[]'::jsonb)
  from public.subscriptions s
  join public.subscription_versions v on v.subscription_id = s.id and v.effective_to is null
  left join public.profiles p on not s.payee_is_manual and p.user_id = s.payee_id
  left join public.manual_participants mp on s.payee_is_manual and mp.id = s.payee_id
  where s.deleted_at is null
    and public.subscription_version_display_status(v.id, public._studio_today_date()) not in ('stopped', 'completed')
  order by s.created_at desc;
end;
$function$

;
revoke all on function public.list_active_subscriptions() from public, anon;
grant execute on function public.list_active_subscriptions() to authenticated, service_role;
