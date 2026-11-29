-- A subscription created with a start date in the past never covered the sessions between that date and the day it was
-- created: subscription_reconcile_week does not create coverage for a session that already ended, and creating a
-- subscription only evaluated future bookings. Those sessions stayed at regular price although the month they fall in was
-- billed. Live cases: Yuval Fuchs (start 29 Oct, created that evening after the 18:00 session) and Dina gerzon (start
-- 25 Oct, created 26 Oct; her 28 Oct booking predates the 4 Nov fix for existing future bookings).
--
-- Owner decision (2026-11-29), narrowing the 2026-11-03 "never reaches back into history" rule for this one case: when a
-- subscription starts (create, reactivate, start-date correction), the sessions from its start date that already took place
-- and were never decided are evaluated once, with the normal rules: completed sessions first by date, the week's
-- entitlement, frozen days and tiers. A session already paid at the regular price stays paid (no silent credit). Every
-- other part of the rule is unchanged: a stop, freeze or edit still never reprices a completed session, and ordinary
-- reconciles still never create coverage for an ended session.
--
-- The one-time pass at the end applies this to existing subscriptions. Checked against production on 2026-11-29 it decides
-- exactly three sessions (Dina 25 Oct and 28 Oct, Yuval 29 Oct; all unpaid, inside their billed plan month) and changes
-- no existing coverage row; it aborts if it would change one.

-- ---------------------------------------------------------------------------
-- 1. subscription_reconcile_week: the production body (20261104120000) plus the backdated-start exception.
-- ---------------------------------------------------------------------------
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
    elsif coalesce(v_ctx.weekly_limit, 0) <= 0 then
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
    elsif r.backdated and v_covered_count < public._subscription_session_entitlement(v_payee_id, v_payee_is_manual, p_tier, p_week_start, r.session_date) then
      v_covered := true;
      v_reason := null;
      v_covered_count := v_covered_count + 1;
    elsif r.backdated then
      v_covered := false;
      v_reason := 'allowance_exceeded';
    elsif r.held and v_covered_count < public._subscription_session_entitlement(v_payee_id, v_payee_is_manual, p_tier, p_week_start, r.session_date) then
      -- Valid coverage on a completed session: a change that took effect after it does not take this away.
      v_covered := true;
      v_reason := null;
      v_covered_count := v_covered_count + 1;
    elsif v_covered_count >= v_limit then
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
$function$;

-- ---------------------------------------------------------------------------
-- 2. The backdated-start pass: every week, from the start date until now, holding an undecided session that already
--    took place is reconciled once with the exception switched on for this subscription only.
-- ---------------------------------------------------------------------------
create or replace function public._subscription_cover_backdated_sessions(p_subscription_id uuid)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payee uuid;
  v_manual boolean;
  v_start date;
  v_weeks int := 0;
  r record;
begin
  select s.payee_id, s.payee_is_manual, v.plan_start_date into v_payee, v_manual, v_start
  from public.subscriptions s
  join public.subscription_versions v on v.subscription_id = s.id and v.effective_to is null
  where s.id = p_subscription_id and s.deleted_at is null;
  if not found then
    return 0;
  end if;

  perform set_config('shirafit.subscription_backdated_start', p_subscription_id::text, true);
  for r in
    select distinct ts.session_date - extract(dow from ts.session_date)::int as week_start,
           public.subscription_tier_for_capacity(ts.max_participants) as tier
    from public.training_sessions ts
    where ts.session_date >= v_start
      and public._session_has_ended(ts)
      and (
        (not v_manual and exists (
          select 1 from public.session_registrations reg
          where reg.session_id = ts.id and reg.user_id = v_payee
            and not exists (select 1 from public.subscription_registration_coverage c where c.registration_id = reg.id)))
        or (v_manual and exists (
          select 1 from public.session_manual_participants m
          where m.session_id = ts.id and m.manual_participant_id = v_payee
            and not exists (select 1 from public.subscription_registration_coverage c where c.manual_participant_id = m.id)))
      )
  loop
    perform public.subscription_reconcile_week(p_subscription_id, r.week_start, r.tier);
    v_weeks := v_weeks + 1;
  end loop;
  perform set_config('shirafit.subscription_backdated_start', '', true);
  return v_weeks;
end;
$$;

revoke all on function public._subscription_cover_backdated_sessions(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Starting a subscription (create, reactivate, start-date correction) runs the backdated pass first, then evaluates
--    existing future bookings as before. Production body (20261104101000) plus the first call.
-- ---------------------------------------------------------------------------
create or replace function public._subscription_cover_existing_future_registrations(p_subscription_id uuid)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payee uuid;
  v_manual boolean;
  v_count int;
  r record;
begin
  select payee_id, payee_is_manual into v_payee, v_manual from public.subscriptions where id = p_subscription_id;

  -- Sessions from a start date in the past come first: once decided they count before future bookings in their week.
  perform public._subscription_cover_backdated_sessions(p_subscription_id);

  for r in
    select distinct ts.session_date - extract(dow from ts.session_date)::int as week_start,
           public.subscription_tier_for_capacity(ts.max_participants) as tier
    from public.training_sessions ts
    where not public._session_has_ended(ts)
      and (
        (not v_manual and exists (select 1 from public.session_registrations reg where reg.session_id = ts.id and reg.user_id = v_payee and reg.status = 'active'))
        or (v_manual and exists (select 1 from public.session_manual_participants m where m.session_id = ts.id and m.manual_participant_id = v_payee))
      )
  loop
    perform public.subscription_reconcile_week(p_subscription_id, r.week_start, r.tier);
  end loop;

  select count(*) into v_count from public.subscription_registration_coverage c
  where c.subscription_id = p_subscription_id and c.covered;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. correct_subscription_start_date_with_future_registrations moves the start of a not-yet-billed subscription, possibly
--    into the past: it runs the backdated pass too, and its preview now also lists sessions decided for the first time.
--    Production body (20261031170919) otherwise.
-- ---------------------------------------------------------------------------
create or replace function public.correct_subscription_start_date_with_future_registrations(
  p_subscription_id uuid,
  p_new_start_date date,
  p_confirmed boolean default false
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_current public.subscription_versions%rowtype;
  v_has_financial_history boolean;
  v_has_completed_or_past_activity boolean;
  v_old_anchor_matched_default boolean;
  v_new_anchor smallint;
  v_count int := 0;
  v_items jsonb := '[]'::jsonb;
  r record;
  v_after public.subscription_registration_coverage%rowtype;
begin
  if v_uid is null or not public.is_manager(v_uid) then
    return json_build_object('ok', false, 'error', 'forbidden');
  end if;
  if p_new_start_date is null then
    return json_build_object('ok', false, 'error', 'invalid_start_date');
  end if;

  perform pg_advisory_xact_lock(public.subscription_admin_lock_key(p_subscription_id));

  select * into v_current from public.subscription_versions
  where subscription_id = p_subscription_id and effective_to is null;
  if not found then
    return json_build_object('ok', false, 'error', 'no_current_version');
  end if;

  if v_current.plan_end_date is not null and v_current.plan_end_date < p_new_start_date then
    return json_build_object('ok', false, 'error', 'invalid_date_range');
  end if;

  if v_current.version_no <> 1 or v_current.superseded_by is not null then
    return json_build_object('ok', false, 'error', 'has_history', 'reason', 'edited_version');
  end if;

  select exists (
    select 1 from public.subscription_freezes where subscription_id = p_subscription_id
    union all
    select 1 from public.subscription_billing_periods where subscription_id = p_subscription_id
    union all
    select 1 from public.subscription_charges where subscription_id = p_subscription_id
    union all
    select 1 from public.athlete_account_payments where source_subscription_id = p_subscription_id
  ) into v_has_financial_history;

  if v_has_financial_history then
    return json_build_object('ok', false, 'error', 'has_history', 'reason', 'financial_activity');
  end if;

  select exists (
    select 1
    from public.subscription_registration_coverage cov
    left join public.session_registrations reg on reg.id = cov.registration_id
    left join public.session_manual_participants m on m.id = cov.manual_participant_id
    join public.training_sessions ts on ts.id = coalesce(reg.session_id, m.session_id)
    where cov.subscription_id = p_subscription_id
      and (
        public._session_has_ended(ts)
        or (reg.id is not null and (reg.attended is not null or reg.status <> 'active'))
        or (m.id is not null and m.attended is not null)
      )
  ) into v_has_completed_or_past_activity;

  if v_has_completed_or_past_activity then
    return json_build_object('ok', false, 'error', 'has_history', 'reason', 'completed_or_past_activity');
  end if;

  v_old_anchor_matched_default := v_current.anchor_day = extract(day from v_current.plan_start_date)::smallint;
  v_new_anchor := case when v_old_anchor_matched_default
    then extract(day from p_new_start_date)::smallint
    else v_current.anchor_day
  end;

  create temporary table if not exists _start_date_correction_before (
    coverage_id uuid primary key,
    covered boolean not null,
    non_coverage_reason public.subscription_non_coverage_reason
  ) on commit drop;
  delete from _start_date_correction_before where coverage_id is not null;

  insert into _start_date_correction_before (coverage_id, covered, non_coverage_reason)
  select id, covered, non_coverage_reason
  from public.subscription_registration_coverage
  where subscription_id = p_subscription_id;

  begin
    update public.subscription_versions
    set plan_start_date = p_new_start_date,
        effective_from = p_new_start_date,
        anchor_day = v_new_anchor
    where id = v_current.id;

    for r in
      select distinct tier, week_start
      from public.subscription_registration_coverage
      where subscription_id = p_subscription_id
    loop
      perform public.subscription_reconcile_week(p_subscription_id, r.week_start, r.tier);
    end loop;
    -- A start moved into the past also decides the sessions it now includes that already took place.
    perform public._subscription_cover_backdated_sessions(p_subscription_id);

    for v_after in
      select cov.*
      from public.subscription_registration_coverage cov
      left join _start_date_correction_before b on b.coverage_id = cov.id
      where cov.subscription_id = p_subscription_id
        and (b.coverage_id is null
             or cov.covered is distinct from b.covered or cov.non_coverage_reason is distinct from b.non_coverage_reason)
    loop
      v_count := v_count + 1;
      v_items := v_items || jsonb_build_object(
        'registration_id', v_after.registration_id,
        'manual_participant_id', v_after.manual_participant_id,
        'session_date', v_after.session_date,
        'week_start', v_after.week_start,
        'tier', v_after.tier,
        'new_covered', v_after.covered,
        'new_non_coverage_reason', v_after.non_coverage_reason
      );
    end loop;

    if not p_confirmed then
      raise exception using errcode = 'ZZ002', message = 'start_date_correction_preview_rollback';
    end if;
  exception
    when sqlstate 'ZZ002' then
      return json_build_object(
        'ok', true, 'action', 'preview', 'count', v_count, 'items', v_items, 'new_anchor_day', v_new_anchor
      );
  end;

  return json_build_object(
    'ok', true, 'action', 'applied', 'count', v_count, 'items', v_items,
    'plan_start_date', p_new_start_date, 'anchor_day', v_new_anchor
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. One-time pass for existing subscriptions. It may only add decisions for sessions that never had one; if it would
--    change any existing coverage row the whole migration is rolled back.
-- ---------------------------------------------------------------------------
do $$
declare
  v_sub uuid;
  v_changed int;
  v_added int;
begin
  create temporary table _backdated_before on commit drop as
    select id, subscription_id, version_id, session_date, week_start, tier, covered, non_coverage_reason, released_from_covered
    from public.subscription_registration_coverage;

  for v_sub in select id from public.subscriptions where deleted_at is null order by created_at loop
    perform public._subscription_cover_backdated_sessions(v_sub);
  end loop;

  select count(*) into v_changed
  from public.subscription_registration_coverage c
  join _backdated_before b on b.id = c.id
  where (c.subscription_id, c.version_id, c.session_date, c.week_start, c.tier, c.covered, c.non_coverage_reason, c.released_from_covered)
        is distinct from
        (b.subscription_id, b.version_id, b.session_date, b.week_start, b.tier, b.covered, b.non_coverage_reason, b.released_from_covered);
  if v_changed > 0 then
    raise exception 'backdated-start pass would change % existing coverage row(s); aborting', v_changed;
  end if;

  select count(*) into v_added
  from public.subscription_registration_coverage c
  where not exists (select 1 from _backdated_before b where b.id = c.id);
  raise notice 'backdated-start pass: % session(s) decided, no existing decision changed', v_added;
end;
$$;
