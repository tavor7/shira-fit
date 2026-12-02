-- Subscription management redesign, core (owner decisions D1–D7, D9, R1–R6). Additive: existing RPCs keep their
-- signatures and behaviour for clients that are still open; new screens use the new functions below.
--
--  * Billing periods follow on from each other and a transitional period is charged by its share of a full cycle (R1).
--    For every existing period the results are unchanged: each one already starts on its billing day and ends on the
--    next, so the new rules reproduce the same schedule and amounts.
--  * change_subscription_billing_day (D1, R4), correct_last_subscription_change (D6, R3, R6).
--  * preview_subscription_change / apply_subscription_change: every change is measured by running the real RPC and
--    rolling it back, and applied only if nothing changed in between (D2, D5).
--  * manager_account_summary (D3, D4), record_account_payment_v2 with strict automatic linking (R2),
--    manager_potential_duplicate_payees (D9).

alter table public.subscription_billing_periods
  add column if not exists nominal_days integer check (nominal_days is null or nominal_days > 0);
comment on column public.subscription_billing_periods.nominal_days is
  'Length of the full billing cycle a shortened period is charged against (null: the period is a full cycle).';
alter table public.subscription_impact_events add column if not exists details jsonb;
alter table public.subscriptions
  add column if not exists renewed_from_subscription_id uuid references public.subscriptions(id);
-- D8: a tier can be unlimited; weekly_limit stays 0 then (the flag is the only meaning, never a large number).
alter table public.subscription_version_allowances add column if not exists unlimited boolean not null default false;
alter table public.subscription_version_allowances
  add constraint subscription_version_allowances_unlimited_chk check (not unlimited or weekly_limit = 0);

-- ===================================================================================================================
-- Billing day helpers (D1, R1)
-- ===================================================================================================================

-- The first date strictly after p_from that falls on the billing day (clamped to the month's last day). For a date that
-- is itself on the billing day this equals subscription_next_anchor_date.
create or replace function public.subscription_next_anchor_after(p_anchor_day smallint, p_from date)
returns date
language sql
immutable
set search_path to 'public'
as $$
  select case when c1 > p_from then c1 else c2 end
  from (
    select
      make_date(extract(year from p_from)::int, extract(month from p_from)::int,
        least(p_anchor_day, extract(day from (date_trunc('month', p_from) + interval '1 month - 1 day'))::int)) as c1,
      make_date(extract(year from n)::int, extract(month from n)::int,
        least(p_anchor_day, extract(day from (n + interval '1 month - 1 day'))::int)) as c2
    from (select (date_trunc('month', p_from) + interval '1 month')::date as n) m
  ) x;
$$;

-- The billing-day occurrence in the month before p_date's month (the start of the full cycle that ends on p_date when
-- p_date is a billing day).
create or replace function public._subscription_prev_anchor(p_anchor_day smallint, p_date date)
returns date
language sql
immutable
set search_path to 'public'
as $$
  select make_date(extract(year from pm)::int, extract(month from pm)::int,
    least(p_anchor_day, extract(day from (pm + interval '1 month - 1 day'))::int))
  from (select (date_trunc('month', p_date) - interval '1 month')::date as pm) x;
$$;

-- Null for a regular period (it starts on the billing day). Otherwise the length of the full billing cycle that ends on
-- the period's end, so the period is charged in proportion to it (R1).
create or replace function public._subscription_period_nominal_days(p_anchor_day smallint, p_raw_start date, p_raw_end date)
returns integer
language sql
immutable
set search_path to 'public'
as $$
  select case
    when p_anchor_day is null or p_raw_start is null or p_raw_end is null then null
    when public.subscription_next_anchor_after(p_anchor_day, p_raw_start - 1) = p_raw_start then null
    else p_raw_end - public._subscription_prev_anchor(p_anchor_day, p_raw_end)
  end;
$$;

-- Inverse of subscription_shifted_date for a date outside every freeze: the unshifted date that shifts to p_date, or null.
create or replace function public._subscription_unshifted_date(p_subscription_id uuid, p_date date)
returns date
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_raw date;
begin
  if exists (select 1 from public.subscription_freezes f
             where f.subscription_id = p_subscription_id and f.cancelled_at is null
               and p_date between f.freeze_from and f.freeze_until) then
    return null;
  end if;
  select p_date - coalesce(sum(f.freeze_until - f.freeze_from + 1), 0)::int into v_raw
  from public.subscription_freezes f
  where f.subscription_id = p_subscription_id and f.cancelled_at is null and f.freeze_until < p_date;
  if public.subscription_shifted_date(p_subscription_id, v_raw) is distinct from p_date then
    return null;
  end if;
  return v_raw;
end;
$$;

-- A regular period divides by its own (non-frozen) days, exactly as before. A transitional period divides by the length
-- of a full cycle, so it costs its share of a month.
drop function if exists public.subscription_billing_period_amount(uuid, date, date);
create or replace function public.subscription_billing_period_amount(
  p_subscription_id uuid, p_period_start date, p_period_end date, p_nominal_days integer default null)
returns table(amount_ils numeric, is_full_recurring boolean)
language sql
stable
security definer
set search_path to 'public'
as $$
  with segs as (
    select * from public.subscription_billing_period_segments(p_subscription_id, p_period_start, p_period_end)
  ),
  totals as (
    select
      coalesce(sum(segment_days) filter (where not is_frozen), 0)::numeric as total_days,
      coalesce(sum(case when is_billable then monthly_price_ils * segment_days else 0 end), 0) as weighted_sum,
      count(*) filter (where not is_frozen) as seg_count,
      coalesce(bool_and(is_billable) filter (where not is_frozen), false) as all_billable
    from segs
  )
  select
    round(case when coalesce(p_nominal_days, total_days) > 0 then weighted_sum / coalesce(p_nominal_days, total_days) else 0 end, 2) as amount_ils,
    (seg_count = 1 and all_billable and p_nominal_days is null) as is_full_recurring
  from totals;
$$;

-- ===================================================================================================================
-- Change the billing day (D1, R1, R4)
-- ===================================================================================================================
create or replace function public.change_subscription_billing_day(
  p_subscription_id uuid, p_new_anchor_day smallint, p_switch_date date, p_confirmed boolean default false)
returns json
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  v_today date := public._studio_today_date();
  v_cur public.subscription_versions%rowtype;
  v_p public.subscription_billing_periods%rowtype;
  v_raw_switch date;
  v_max_switch date;
  v_freeze record;
  v_source uuid;
  v_nc record;
  v_guard int := 0;
begin
  if v_uid is null or not public.is_manager(v_uid) then
    return json_build_object('ok', false, 'error', 'forbidden');
  end if;
  if p_new_anchor_day is null or p_new_anchor_day < 1 or p_new_anchor_day > 31 then
    return json_build_object('ok', false, 'error', 'invalid_anchor_day');
  end if;
  if p_switch_date is null then
    return json_build_object('ok', false, 'error', 'switch_date_required');
  end if;

  perform pg_advisory_xact_lock(public.subscription_admin_lock_key(p_subscription_id));

  select v.* into v_cur
  from public.subscription_versions v join public.subscriptions s on s.id = v.subscription_id
  where v.subscription_id = p_subscription_id and v.effective_to is null and s.deleted_at is null;
  if not found then
    return json_build_object('ok', false, 'error', 'no_current_version');
  end if;
  if v_cur.stopped_effective_date is not null then
    return json_build_object('ok', false, 'error', 'subscription_ended');
  end if;
  if v_cur.effective_from > v_today then
    return json_build_object('ok', false, 'error', 'later_change_pending');
  end if;
  if p_new_anchor_day = v_cur.anchor_day then
    return json_build_object('ok', true, 'action', 'no_change');
  end if;

  -- The current billing period (freeze-adjusted dates).
  select * into v_p from public.subscription_billing_periods
  where subscription_id = p_subscription_id and period_start <= v_today and v_today < period_end;
  if not found then
    return json_build_object('ok', false, 'error', 'no_current_period');
  end if;

  -- The switch date must fall on the new billing day, after the current period's start and no later than the first
  -- billing day after the current period ends.
  if public.subscription_next_anchor_after(p_new_anchor_day, p_switch_date - 1) <> p_switch_date then
    return json_build_object('ok', false, 'error', 'switch_date_not_billing_day');
  end if;
  v_max_switch := public.subscription_next_anchor_after(p_new_anchor_day, v_p.period_end - 1);
  if p_switch_date <= v_p.period_start or p_switch_date > v_max_switch or p_switch_date < v_cur.effective_from then
    return json_build_object('ok', false, 'error', 'switch_date_out_of_range',
      'earliest', public.subscription_next_anchor_after(p_new_anchor_day, v_p.period_start), 'latest', v_max_switch);
  end if;
  if v_cur.plan_end_date is not null and p_switch_date > public.subscription_shifted_date(p_subscription_id, v_cur.plan_end_date) then
    return json_build_object('ok', false, 'error', 'switch_date_out_of_range');
  end if;

  -- R4: never inside a freeze.
  select f.freeze_from, f.freeze_until into v_freeze from public.subscription_freezes f
  where f.subscription_id = p_subscription_id and f.cancelled_at is null
    and p_switch_date between f.freeze_from and f.freeze_until
  limit 1;
  if found then
    return json_build_object('ok', false, 'error', 'switch_date_in_freeze',
      'freeze_from', v_freeze.freeze_from, 'freeze_until', v_freeze.freeze_until);
  end if;
  v_raw_switch := public._subscription_unshifted_date(p_subscription_id, p_switch_date);
  if v_raw_switch is null then
    return json_build_object('ok', false, 'error', 'switch_date_in_freeze');
  end if;

  if not coalesce(p_confirmed, false) then
    return json_build_object('ok', true, 'action', 'eligible');
  end if;

  v_source := md5(p_subscription_id::text || '|billing_day|' || p_new_anchor_day || '|' || p_switch_date
    || '|' || (select count(*) from public.subscription_impact_events where subscription_id = p_subscription_id))::uuid;

  -- Scheduling only: the billing day is not a term of the plan, so it changes on the current version (the audit event
  -- keeps the previous value).
  update public.subscription_versions set anchor_day = p_new_anchor_day where id = v_cur.id;

  if v_raw_switch < v_p.raw_period_end then
    -- The switch is inside the current period: it ends at the switch date and is charged by its share of its original
    -- full length; the next period starts on the switch date.
    update public.subscription_billing_periods
    set nominal_days = coalesce(nominal_days, raw_period_end - raw_period_start),
        raw_period_end = v_raw_switch,
        period_end = p_switch_date
    where id = v_p.id;
    perform public.subscription_generate_or_correct_billing_period(
      p_subscription_id, v_cur.id, v_p.raw_period_start, v_raw_switch, v_source, 'edit_correction');
  end if;
  -- Periods already due (the switch date may be today or earlier) are billed now; later ones by the daily job.
  loop
    v_guard := v_guard + 1;
    exit when v_guard > 3;
    select * into v_nc from public._subscription_next_charge(p_subscription_id);
    exit when not found or v_nc.charge_date > v_today;
    perform public.subscription_generate_or_correct_billing_period(
      p_subscription_id, v_cur.id, v_nc.raw_start, v_nc.raw_end, null, null);
  end loop;

  insert into public.subscription_impact_events (subscription_id, action_type, action_source_id, effective_date, confirmed, created_by, details)
  values (p_subscription_id, 'billing_day', v_source, p_switch_date, true, v_uid,
          jsonb_build_object('anchor_day_before', v_cur.anchor_day, 'anchor_day_after', p_new_anchor_day, 'switch_date', p_switch_date));
  perform public._insert_activity_event(v_uid, 'subscription_billing_day_changed', 'subscription', p_subscription_id::text,
    jsonb_build_object('from', v_cur.anchor_day, 'to', p_new_anchor_day, 'switch_date', p_switch_date));

  return json_build_object('ok', true, 'action', 'applied', 'next_billing_date', public.subscription_effective_next_billing_date(p_subscription_id));
end;
$$;

-- ===================================================================================================================
-- Correct the latest change (D6, R3, R6)
-- ===================================================================================================================
create or replace function public.correct_last_subscription_change(
  p_subscription_id uuid, p_new_effective_from date default null, p_new_price numeric default null,
  p_new_allowances jsonb default null, p_confirmed boolean default false)
returns json
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  v_today date := public._studio_today_date();
  v_l public.subscription_versions%rowtype;
  v_p public.subscription_versions%rowtype;
  v_cur public.subscription_billing_periods%rowtype;
  v_window date;
  v_new_from date;
  v_new_price numeric;
  v_before jsonb;
  v_after jsonb;
  v_from date;
  v_source uuid;
  v_cov_before jsonb;
  r record;
begin
  if v_uid is null or not public.is_manager(v_uid) then
    return json_build_object('ok', false, 'error', 'forbidden');
  end if;
  if p_new_price is not null and p_new_price < 0 then
    return json_build_object('ok', false, 'error', 'invalid_price');
  end if;

  perform pg_advisory_xact_lock(public.subscription_admin_lock_key(p_subscription_id));

  select v.* into v_l
  from public.subscription_versions v join public.subscriptions s on s.id = v.subscription_id
  where v.subscription_id = p_subscription_id and v.effective_to is null and s.deleted_at is null;
  if not found then
    return json_build_object('ok', false, 'error', 'no_current_version');
  end if;
  select * into v_p from public.subscription_versions where superseded_by = v_l.id;
  if v_l.version_no = 1 or not found then
    return json_build_object('ok', false, 'error', 'no_change_to_correct');
  end if;
  if v_l.stopped_effective_date is not null then
    return json_build_object('ok', false, 'error', 'subscription_ended');
  end if;

  -- Only within the current or the previous billing period (freeze-adjusted dates).
  select * into v_cur from public.subscription_billing_periods
  where subscription_id = p_subscription_id and period_start <= v_today and v_today < period_end;
  if not found then
    return json_build_object('ok', false, 'error', 'no_current_period');
  end if;
  select coalesce(max(period_start), v_cur.period_start) into v_window
  from public.subscription_billing_periods
  where subscription_id = p_subscription_id and period_start < v_cur.period_start;

  v_new_from := coalesce(p_new_effective_from, v_l.effective_from);
  v_new_price := coalesce(p_new_price, v_l.monthly_price_ils);
  if v_l.effective_from < v_window or v_new_from < v_window then
    return json_build_object('ok', false, 'error', 'correction_window_passed', 'earliest', v_window);
  end if;
  if v_new_from < v_p.effective_from then
    return json_build_object('ok', false, 'error', 'correction_before_previous_change', 'earliest', v_p.effective_from);
  end if;
  if v_new_from > coalesce(public.subscription_effective_next_billing_date(p_subscription_id), v_new_from) then
    return json_build_object('ok', false, 'error', 'correction_after_next_charge');
  end if;
  if exists (select 1 from public.subscription_freezes f where f.subscription_id = p_subscription_id and f.cancelled_at is null
             and f.freeze_until >= least(v_new_from, v_l.effective_from) and f.freeze_from <= greatest(v_new_from, v_l.effective_from)) then
    return json_build_object('ok', false, 'error', 'correction_overlaps_freeze');
  end if;

  v_before := jsonb_build_object('effective_from', v_l.effective_from, 'price', v_l.monthly_price_ils,
    'allowances', (select coalesce(jsonb_object_agg(tier, case when unlimited then to_jsonb('unlimited'::text) else to_jsonb(weekly_limit) end), '{}')
                     from public.subscription_version_allowances where version_id = v_l.id));
  v_after := jsonb_build_object('effective_from', v_new_from, 'price', v_new_price,
    'allowances', case when p_new_allowances is null then v_before->'allowances'
      else (select coalesce(jsonb_object_agg(t.tier::text, coalesce((
              select case when coalesce((a->>'unlimited')::boolean, false) then to_jsonb('unlimited'::text) else to_jsonb((a->>'weekly_limit')::int) end
              from jsonb_array_elements(p_new_allowances) a where a->>'tier' = t.tier::text limit 1), to_jsonb(0))), '{}')
            from unnest(enum_range(null::public.subscription_tier)) t(tier)) end);
  if v_before = v_after then
    return json_build_object('ok', true, 'action', 'no_change');
  end if;
  if exists (select 1 from jsonb_each_text(v_after->'allowances') e where case when e.value = 'unlimited' then false else e.value::int < 0 end) then
    return json_build_object('ok', false, 'error', 'invalid_allowance');
  end if;

  if not coalesce(p_confirmed, false) then
    return json_build_object('ok', true, 'action', 'eligible');
  end if;

  select coalesce(jsonb_object_agg(c.id::text, c.covered), '{}') into v_cov_before
  from public.subscription_registration_coverage c where c.subscription_id = p_subscription_id;

  v_source := md5(p_subscription_id::text || '|correct_last|' || v_l.id || '|' || v_after::text || '|'
    || (select count(*) from public.subscription_impact_events where subscription_id = p_subscription_id))::uuid;

  -- R6: the latest change is corrected in place; its before and after are kept in the audit event.
  update public.subscription_versions set effective_to = v_new_from where id = v_p.id;
  update public.subscription_versions set effective_from = v_new_from, monthly_price_ils = v_new_price where id = v_l.id;
  if p_new_allowances is not null then
    update public.subscription_version_allowances a
    set unlimited = (v_after->'allowances'->>a.tier::text) = 'unlimited',
        weekly_limit = case when (v_after->'allowances'->>a.tier::text) = 'unlimited' then 0 else (v_after->'allowances'->>a.tier::text)::int end
    where a.version_id = v_l.id;
  end if;

  v_from := least(v_new_from, v_l.effective_from);
  for r in
    select distinct tier, week_start from public.subscription_registration_coverage
    where subscription_id = p_subscription_id and week_start >= (v_from - extract(dow from v_from)::int)
  loop
    perform public.subscription_reconcile_week(p_subscription_id, r.week_start, r.tier);
  end loop;

  -- R3: a session with a receipt never changes coverage through a correction.
  if exists (
    select 1 from public.subscription_registration_coverage c
    where c.subscription_id = p_subscription_id
      and (v_cov_before->>c.id::text)::boolean is distinct from c.covered
      and ((c.registration_id is not null and public._payment_has_any_document('session_reg', c.registration_id))
        or (c.manual_participant_id is not null and public._payment_has_any_document('session_manual', c.manual_participant_id)))
  ) then
    raise exception 'correction_receipt_protected' using errcode = 'P0001';
  end if;

  for r in
    select bp.raw_period_start, bp.raw_period_end from public.subscription_billing_periods bp
    where bp.subscription_id = p_subscription_id and bp.period_end > v_from
    order by bp.raw_period_start
  loop
    perform public.subscription_generate_or_correct_billing_period(
      p_subscription_id, v_l.id, r.raw_period_start, r.raw_period_end, v_source, 'edit_correction');
  end loop;

  insert into public.subscription_impact_events (subscription_id, action_type, action_source_id, effective_date, confirmed, created_by, details)
  values (p_subscription_id, 'correct_last', v_source, v_new_from, true, v_uid, jsonb_build_object('before', v_before, 'after', v_after));
  perform public._insert_activity_event(v_uid, 'subscription_change_corrected', 'subscription', p_subscription_id::text,
    jsonb_build_object('before', v_before, 'after', v_after));

  return json_build_object('ok', true, 'action', 'applied');
exception
  when sqlstate 'P0001' then
    if sqlerrm = 'correction_receipt_protected' then
      return json_build_object('ok', false, 'error', 'correction_receipt_protected');
    end if;
    raise;
end;
$$;

-- ===================================================================================================================
-- Authoritative previews (D2, D5): run the real change, measure it, roll it back
-- ===================================================================================================================
create or replace function public._subscription_preview_snapshot(p_subscription_id uuid, p_payee_id uuid, p_payee_is_manual boolean)
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $$
  select jsonb_build_object(
    'terms', (
      select jsonb_build_object('effective_from', cv.effective_from, 'price', cv.monthly_price_ils, 'anchor_day', cv.anchor_day,
        'plan_start', cv.plan_start_date, 'plan_end', cv.plan_end_date, 'stopped', cv.stopped_effective_date,
        'allowances', (select coalesce(jsonb_object_agg(a.tier, case when a.unlimited then to_jsonb('unlimited'::text) else to_jsonb(a.weekly_limit) end)
                         filter (where a.weekly_limit > 0 or a.unlimited), '{}'::jsonb)
                       from public.subscription_version_allowances a where a.version_id = cv.id))
      from public.subscription_versions cv join public.subscriptions s on s.id = cv.subscription_id
      where cv.subscription_id = p_subscription_id and cv.effective_to is null and s.deleted_at is null),
    'deleted', exists (select 1 from public.subscriptions where id = p_subscription_id and deleted_at is not null),
    'freezes', (select coalesce(jsonb_agg(jsonb_build_object('from', f.freeze_from, 'until', f.freeze_until) order by f.freeze_from), '[]'::jsonb)
                from public.subscription_freezes f where f.subscription_id = p_subscription_id and f.cancelled_at is null),
    'periods', (
      select coalesce(jsonb_agg(jsonb_build_object('start', bp.period_start, 'end', bp.period_end,
               'net', (select coalesce(sum(c.amount_ils), 0) from public.subscription_charges c where c.billing_period_id = bp.id))
             order by bp.raw_period_start), '[]'::jsonb)
      from public.subscription_billing_periods bp where bp.subscription_id = p_subscription_id),
    'next_charge', (
      select jsonb_build_object('date', nc.charge_date, 'amount', (
        select a.amount_ils from public.subscription_billing_period_amount(
          p_subscription_id, nc.charge_date, public.subscription_shifted_date(p_subscription_id, nc.raw_end),
          public._subscription_period_nominal_days(
            (select anchor_day from public.subscription_versions where subscription_id = p_subscription_id and effective_to is null),
            nc.raw_start, nc.raw_end)) a))
      from public._subscription_next_charge(p_subscription_id) nc),
    'balance', public._payment_account_balance(public._payment_account_key(p_payee_id, p_payee_is_manual)),
    'coverage', (
      select coalesce(jsonb_object_agg(coalesce(c.registration_id, c.manual_participant_id)::text,
               jsonb_build_object('covered', c.covered, 'reason', c.non_coverage_reason)), '{}'::jsonb)
      from public.subscription_registration_coverage c join public.subscriptions s on s.id = c.subscription_id
      where s.payee_id = p_payee_id and s.payee_is_manual = p_payee_is_manual and s.deleted_at is null)
  );
$$;

-- Calls the existing, authoritative mutation for a change. p_preview: never cancels bookings (the end/delete preview keeps
-- them at regular price; bookings only become charges when attended, so the balance is the same either way).
create or replace function public._subscription_apply_change(p_subscription_id uuid, p_change jsonb, p_preview boolean)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_kind text := p_change->>'kind';
  v_future jsonb;
  v_action text;
  v_impact jsonb;
  v_res json;
  v_cutoff date;
begin
  if v_kind = 'terms' then
    v_res := public.edit_subscription_version(p_subscription_id, (p_change->>'effective_from')::date,
      (p_change->>'price')::numeric, (p_change->>'plan_end_date')::date, coalesce((p_change->>'clear_end_date')::boolean, false),
      p_change->'allowances', true);
  elsif v_kind = 'freeze' then
    v_res := public.freeze_subscription(p_subscription_id, (p_change->>'freeze_from')::date, (p_change->>'freeze_until')::date, true);
  elsif v_kind = 'unfreeze' then
    v_res := public.unfreeze_subscription((p_change->>'freeze_id')::uuid, true);
  elsif v_kind = 'end' then
    v_cutoff := (p_change->>'stop_date')::date;
    v_future := public.subscription_future_registrations_impact(p_subscription_id, v_cutoff);
    v_action := case when jsonb_array_length(v_future) = 0 then null
                     when p_preview then 'charge_regular_price' else p_change->>'future_action' end;
    v_res := public.stop_subscription_with_future_registrations(p_subscription_id, v_cutoff, true, v_action,
      (select coalesce(array_agg((x->>'registration_id')::uuid) filter (where x->>'registration_id' is not null), '{}'::uuid[]) from jsonb_array_elements(v_future) x),
      (select coalesce(array_agg((x->>'manual_participant_id')::uuid) filter (where x->>'manual_participant_id' is not null), '{}'::uuid[]) from jsonb_array_elements(v_future) x));
  elsif v_kind = 'delete' then
    v_impact := public.subscription_delete_impact(p_subscription_id)::jsonb;
    v_future := coalesce(v_impact->'future_registrations', '[]'::jsonb);
    v_action := case when jsonb_array_length(v_future) = 0 then null
                     when p_preview then 'charge_regular_price' else p_change->>'future_action' end;
    v_res := public.delete_subscription_with_future_registrations(p_subscription_id, v_action, true,
      (select coalesce(array_agg((x->>'registration_id')::uuid) filter (where x->>'registration_id' is not null), '{}'::uuid[]) from jsonb_array_elements(v_future) x),
      (select coalesce(array_agg((x->>'manual_participant_id')::uuid) filter (where x->>'manual_participant_id' is not null), '{}'::uuid[]) from jsonb_array_elements(v_future) x),
      v_impact->>'fingerprint');
  elsif v_kind = 'correct_last' then
    v_res := public.correct_last_subscription_change(p_subscription_id, (p_change->>'effective_from')::date,
      (p_change->>'price')::numeric, p_change->'allowances', true);
  elsif v_kind = 'billing_day' then
    v_res := public.change_subscription_billing_day(p_subscription_id, (p_change->>'anchor_day')::smallint, (p_change->>'switch_date')::date, true);
  elsif v_kind = 'create' then
    v_res := public.create_subscription((p_change->>'payee_id')::uuid, coalesce((p_change->>'payee_is_manual')::boolean, false),
      (p_change->>'price')::numeric, (p_change->>'start_date')::date, (p_change->>'end_date')::date,
      (p_change->>'anchor_day')::smallint, coalesce(p_change->'allowances', '[]'::jsonb),
      (p_change->>'initial_payment_amount')::numeric, p_change->>'initial_payment_method', p_change->>'initial_payment_payer_name',
      p_change->>'initial_payment_note', case when p_preview then null else (p_change->>'request_id')::uuid end);
    if coalesce((v_res->>'ok')::boolean, false) and p_change->>'renewed_from' is not null then
      update public.subscriptions set renewed_from_subscription_id = (p_change->>'renewed_from')::uuid
      where id = (v_res->>'subscription_id')::uuid;
    end if;
  else
    return jsonb_build_object('ok', false, 'error', 'unsupported_change');
  end if;
  return v_res::jsonb;
end;
$$;

create or replace function public.preview_subscription_change(p_subscription_id uuid, p_change jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  v_kind text := p_change->>'kind';
  v_sub uuid := p_subscription_id;
  v_payee uuid;
  v_manual boolean;
  v_key text;
  v_before jsonb;
  v_after jsonb;
  v_res jsonb;
  v_future jsonb := '[]'::jsonb;
  v_delete_impact jsonb;
  v_hidden boolean;
  v_coverage jsonb;
  v_periods jsonb;
begin
  if v_uid is null or not public.is_manager(v_uid) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if v_kind = 'create' then
    v_payee := (p_change->>'payee_id')::uuid;
    v_manual := coalesce((p_change->>'payee_is_manual')::boolean, false);
    v_sub := null;
  else
    select payee_id, payee_is_manual into v_payee, v_manual from public.subscriptions where id = p_subscription_id;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'subscription_not_found');
    end if;
    perform pg_advisory_xact_lock(public.subscription_admin_lock_key(p_subscription_id));
  end if;
  v_key := public._payment_account_key(v_payee, v_manual);
  v_hidden := public._payment_account_has_hidden(v_key) and not public.is_super_user(v_uid);

  v_before := public._subscription_preview_snapshot(v_sub, v_payee, v_manual);
  if v_kind = 'end' then
    v_future := public.subscription_future_registrations_impact(v_sub, (p_change->>'stop_date')::date);
  elsif v_kind = 'delete' then
    v_delete_impact := public.subscription_delete_impact(v_sub)::jsonb;
    v_future := coalesce(v_delete_impact->'future_registrations', '[]'::jsonb);
  end if;

  begin
    v_res := public._subscription_apply_change(v_sub, p_change, true);
    if coalesce((v_res->>'ok')::boolean, false) then
      v_after := public._subscription_preview_snapshot(coalesce(v_sub, (v_res->>'subscription_id')::uuid), v_payee, v_manual);
    end if;
    raise exception using errcode = 'ZZ002', message = 'subscription_preview_rollback';
  exception
    when sqlstate 'ZZ002' then null;
  end;

  if not coalesce((v_res->>'ok')::boolean, false) then
    return jsonb_build_object('ok', true, 'kind', v_kind, 'blocked', jsonb_build_object('code', (v_res->>'error'), 'detail', (v_res - 'ok' - 'error')),
      'token', null, 'no_change', false, 'future_registrations', v_future);
  end if;

  select coalesce(jsonb_agg(x order by x->>'date', x->>'start_time'), '[]'::jsonb) into v_coverage
  from (
    select jsonb_build_object(
      'registration_id', sr.id, 'manual_participant_id', smp.id,
      'date', ts.session_date, 'start_time', to_char(ts.start_time, 'HH24:MI'),
      'before', case when b.value is null then 'none' when (b.value->>'covered')::boolean then 'covered' else 'extra' end,
      'after', case when (a.value->>'covered')::boolean then 'covered' else 'extra' end,
      'reason_after', a.value->>'reason',
      'regular_price', public.session_billing_price_ils(ts.id, sr.user_id, smp.manual_participant_id)) as x
    from jsonb_each(coalesce(v_after->'coverage', '{}'::jsonb)) a
    left join lateral (select v_before->'coverage'->a.key as value) b on true
    left join public.session_registrations sr on sr.id::text = a.key
    left join public.session_manual_participants smp on smp.id::text = a.key
    join public.training_sessions ts on ts.id = coalesce(sr.session_id, smp.session_id)
    where (b.value->>'covered') is distinct from (a.value->>'covered')
      and coalesce(sr.status, 'active') = 'active'
      -- A session a super user hid from managers is not listed to other managers.
      and (public.is_super_user(v_uid) or not exists (
        select 1 from public.super_user_hidden_registrations h
        where h.unhidden_at is null and h.hide_from_manager and h.session_id = ts.id and h.user_id = sr.user_id))
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object('start', a.value->>'start', 'end', a.value->>'end',
           'before', (select (bp->>'net')::numeric from jsonb_array_elements(coalesce(v_before->'periods', '[]'::jsonb)) bp
                      where bp->>'start' = a.value->>'start'),
           'after', (a.value->>'net')::numeric) order by a.value->>'start'), '[]'::jsonb)
  into v_periods
  from jsonb_array_elements(coalesce(v_after->'periods', '[]'::jsonb)) with ordinality a(value, n)
  where not exists (select 1 from jsonb_array_elements(coalesce(v_before->'periods', '[]'::jsonb)) bp
                    where bp->>'start' = a.value->>'start' and bp->>'end' = a.value->>'end' and (bp->>'net')::numeric = (a.value->>'net')::numeric);

  return jsonb_build_object(
    'ok', true,
    'kind', v_kind,
    'blocked', null,
    'no_change', v_kind <> 'create' and v_before = v_after,
    'token', md5(v_before::text || '|' || p_change::text || '|' || coalesce(v_after::text, '') || '|' || v_future::text),
    'terms', jsonb_build_object('before', v_before->'terms', 'after', v_after->'terms'),
    'deleted', coalesce((v_after->>'deleted')::boolean, false),
    'periods', v_periods,
    'next_charge', jsonb_build_object('before', v_before->'next_charge', 'after', v_after->'next_charge'),
    'balance', case when v_hidden then null else jsonb_build_object('account_key', v_key, 'is_family', v_key like 'family:%',
                 'before', (v_before->>'balance')::numeric, 'after', (v_after->>'balance')::numeric) end,
    'coverage', v_coverage,
    'future_registrations', v_future,
    'delete_impact', v_delete_impact
  );
end;
$$;

create or replace function public.apply_subscription_change(p_subscription_id uuid, p_change jsonb, p_token text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  v_preview jsonb;
  v_res jsonb;
begin
  if v_uid is null or not public.is_manager(v_uid) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if p_change->>'kind' <> 'create' then
    perform pg_advisory_xact_lock(public.subscription_admin_lock_key(p_subscription_id));
  end if;
  -- Re-measure under the lock: what is applied is exactly what the manager saw, or nothing.
  v_preview := public.preview_subscription_change(p_subscription_id, p_change);
  if not coalesce((v_preview->>'ok')::boolean, false) then
    return v_preview;
  end if;
  if v_preview->'blocked' is not null and v_preview->'blocked' <> 'null'::jsonb then
    return jsonb_build_object('ok', false, 'error', (v_preview->'blocked'->>'code'), 'detail', (v_preview->'blocked'->'detail'));
  end if;
  if coalesce((v_preview->>'no_change')::boolean, false) then
    return jsonb_build_object('ok', true, 'action', 'no_change');
  end if;
  if (v_preview->>'token') is distinct from p_token then
    return jsonb_build_object('ok', false, 'error', 'preview_stale', 'preview', v_preview);
  end if;
  v_res := public._subscription_apply_change(p_subscription_id, p_change, false);
  if not coalesce((v_res->>'ok')::boolean, false) then
    return jsonb_build_object('ok', false, 'error', (v_res->>'error'), 'detail', (v_res - 'ok' - 'error'));
  end if;
  return jsonb_build_object('ok', true, 'action', 'applied', 'result', v_res);
end;
$$;

-- ===================================================================================================================
-- Account summary: one balance, with a breakdown built from the existing authoritative calculation (D3, D4)
-- ===================================================================================================================
create or replace function public.manager_account_summary(p_payee_id uuid, p_payee_is_manual boolean default false)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  v_key text;
  v_hidden boolean;
  v_family_id uuid;
  v_members jsonb;
begin
  if v_uid is null or not public.is_manager(v_uid) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  v_key := public._payment_account_key(p_payee_id, coalesce(p_payee_is_manual, false));
  v_hidden := public._payment_account_has_hidden(v_key) and not public.is_super_user(v_uid);
  if v_key like 'family:%' then v_family_id := substr(v_key, 8)::uuid; end if;
  if v_hidden then
    return jsonb_build_object('ok', true, 'account_key', v_key, 'is_family', v_family_id is not null, 'hidden', true, 'balance', null);
  end if;

  -- Per member: the balance is the existing one; payments, discounts and subscription charges are read from their
  -- rows, and single-session charges are what remains, so the breakdown always adds up to the authoritative balance.
  with m as (select kind, pid from public._payment_account_members(v_key)),
  f as (select * from public._period_merged_athlete_finance('2000-01-01'::date, '2100-01-01'::date)),
  pay as (
    select case when a.payee_is_manual then 'manual' else 'app' end as kind, a.payee_id::text as pid,
      coalesce(sum(a.amount_ils) filter (where public.normalize_payment_method_key(a.payment_method) = 'discount'), 0) as discounts,
      coalesce(sum(a.amount_ils) filter (where public.normalize_payment_method_key(a.payment_method) <> 'discount' and a.source_subscription_id is not null), 0) as linked,
      coalesce(sum(a.amount_ils) filter (where public.normalize_payment_method_key(a.payment_method) <> 'discount' and a.source_subscription_id is null), 0) as general
    from public.athlete_account_payments a where a.reversed_at is null group by 1, 2
  ),
  sc as (
    select case when c.payee_is_manual then 'manual' else 'app' end as kind, c.payee_id::text as pid, sum(c.amount_ils) as subscription_charges
    from public.subscription_charges c group by 1, 2
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'kind', m.kind, 'id', m.pid,
      'name', case when m.kind = 'app' then (select p.full_name from public.profiles p where p.user_id::text = m.pid)
                   else (select mp.full_name from public.manual_participants mp where mp.id::text = m.pid) end,
      'balance', coalesce(f.outstanding_ils, 0),
      'subscription_charges', coalesce(sc.subscription_charges, 0),
      'session_charges', coalesce(f.outstanding_ils, 0) + coalesce(f.collected_total_ils, 0) + coalesce(pay.discounts, 0) - coalesce(sc.subscription_charges, 0),
      'discounts', coalesce(pay.discounts, 0),
      'payments_linked', coalesce(pay.linked, 0),
      'payments_general', coalesce(pay.general, 0),
      'payments_at_session', coalesce(f.collected_sessions_ils, 0)
    ) order by m.kind, m.pid), '[]'::jsonb)
  into v_members
  from m
  left join f on f.kind = m.kind and f.pid = m.pid
  left join pay on pay.kind = m.kind and pay.pid = m.pid
  left join sc on sc.kind = m.kind and sc.pid = m.pid;

  return jsonb_build_object(
    'ok', true, 'account_key', v_key, 'is_family', v_family_id is not null, 'hidden', false,
    'family_name', (select f.name from public.athlete_families f where f.id = v_family_id),
    'balance', public._payment_account_balance(v_key),
    'members', v_members);
end;
$$;

-- ===================================================================================================================
-- One payment flow (D3, R2 with the extra safeguard)
-- ===================================================================================================================
-- Links automatically only when the payment can only be for that subscription: the person is not in a family, has no
-- single-session charges, discounts, general payments or other subscriptions, and pays no more than the subscription
-- still owes. Anything else is recorded as a general account payment unless the manager links it explicitly.
create or replace function public._subscription_autolink_target(p_payee_id uuid, p_payee_is_manual boolean, p_paid_at date, p_amount numeric, p_method text)
returns uuid
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_sub uuid;
  v_f record;
  v_sc numeric;
begin
  if public.normalize_payment_method_key(p_method) = 'discount' then return null; end if;
  v_sub := public.subscription_payment_target(p_payee_id, p_payee_is_manual, p_paid_at);
  if v_sub is null or public._subscription_settlement_only(v_sub, p_paid_at) then return null; end if;
  if exists (select 1 from public.athlete_family_members fm
             where (not p_payee_is_manual and fm.user_id = p_payee_id) or (p_payee_is_manual and fm.manual_participant_id = p_payee_id)) then
    return null;
  end if;
  if exists (select 1 from public.subscriptions s where s.payee_id = p_payee_id and s.payee_is_manual = p_payee_is_manual and s.id <> v_sub
             and exists (select 1 from public.subscription_charges c where c.subscription_id = s.id)) then
    return null;
  end if;
  if exists (select 1 from public.athlete_account_payments a where a.payee_id = p_payee_id and a.payee_is_manual = p_payee_is_manual
             and a.reversed_at is null and a.source_subscription_id is null) then
    return null;
  end if;
  select * into v_f from public._period_merged_athlete_finance('2000-01-01'::date, '2100-01-01'::date) f
  where f.kind = case when p_payee_is_manual then 'manual' else 'app' end and f.pid = p_payee_id::text;
  select coalesce(sum(amount_ils), 0) into v_sc from public.subscription_charges where subscription_id = v_sub;
  if coalesce(v_f.collected_sessions_ils, 0) <> 0 then return null; end if;
  if coalesce(v_f.outstanding_ils, 0) + coalesce(v_f.collected_total_ils, 0) - v_sc <> 0 then return null; end if;  -- single-session charges
  if public._subscription_outstanding(v_sub) <= 0 or p_amount > public._subscription_outstanding(v_sub) then return null; end if;
  return v_sub;
end;
$$;

create or replace function public.record_account_payment_v2(
  p_payee_id uuid, p_payee_is_manual boolean, p_amount_ils numeric, p_payment_method text, p_paid_at date default null,
  p_payer_name text default null, p_note text default null, p_link text default 'auto', p_client_request_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  v_paid_at date := coalesce(p_paid_at, public._studio_today_date());
  v_sub uuid;
  v_reason text;
  v_res json;
  v_id uuid;
  v_linked uuid;
begin
  if v_uid is null or not public.is_manager(v_uid) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if p_amount_ils is null or p_amount_ils <= 0 then
    return jsonb_build_object('ok', false, 'error', 'invalid_amount');
  end if;
  if p_payment_method is null or btrim(p_payment_method) = '' then
    return jsonb_build_object('ok', false, 'error', 'invalid_payment_method');
  end if;
  -- A retry of a request that already succeeded returns that payment.
  if p_client_request_id is not null then
    select id, source_subscription_id into v_id, v_linked from public.athlete_account_payments where client_request_id = p_client_request_id;
    if found then
      return jsonb_build_object('ok', true, 'payment_id', v_id, 'linked_subscription_id', v_linked, 'duplicate', true);
    end if;
  end if;

  if p_link = 'none' then
    v_sub := null; v_reason := 'none';
  elsif p_link = 'auto' or p_link is null then
    v_sub := public._subscription_autolink_target(p_payee_id, coalesce(p_payee_is_manual, false), v_paid_at, p_amount_ils, p_payment_method);
    v_reason := case when v_sub is null then 'general' else 'auto_unambiguous' end;
  else
    v_sub := p_link::uuid; v_reason := 'explicit';
    if not exists (select 1 from public.subscriptions s where s.id = v_sub and s.payee_id = p_payee_id
                   and s.payee_is_manual = coalesce(p_payee_is_manual, false)) then
      return jsonb_build_object('ok', false, 'error', 'invalid_subscription');
    end if;
  end if;

  if v_sub is not null then
    -- The existing subscription payment path keeps its eligibility, cap and idempotency rules.
    v_res := public.record_subscription_payment(v_sub, p_amount_ils, p_payment_method, p_payer_name, p_note, v_paid_at, p_client_request_id);
    if not coalesce((v_res->>'ok')::boolean, false) then
      return (v_res::jsonb) || jsonb_build_object('link_reason', v_reason);
    end if;
    return jsonb_build_object('ok', true, 'payment_id', v_res->>'payment_id', 'linked_subscription_id', v_sub, 'link_reason', v_reason);
  end if;

  begin
    insert into public.athlete_account_payments (payee_id, payee_is_manual, amount_ils, payment_method, payer_name, note, paid_at, created_by, client_request_id)
    values (p_payee_id, coalesce(p_payee_is_manual, false), p_amount_ils, p_payment_method, nullif(btrim(coalesce(p_payer_name, '')), ''),
            nullif(btrim(coalesce(p_note, '')), ''), v_paid_at, v_uid, p_client_request_id)
    returning id into v_id;
  exception when unique_violation then
    select id into v_id from public.athlete_account_payments where client_request_id = p_client_request_id;
    return jsonb_build_object('ok', true, 'payment_id', v_id, 'linked_subscription_id', null, 'duplicate', true);
  end;
  return jsonb_build_object('ok', true, 'payment_id', v_id, 'linked_subscription_id', null, 'link_reason', v_reason);
end;
$$;

-- What would happen to a payment, for the modal's confirmation line (read only).
create or replace function public.account_payment_link_preview(p_payee_id uuid, p_payee_is_manual boolean, p_amount_ils numeric, p_payment_method text, p_paid_at date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  v_paid_at date := coalesce(p_paid_at, public._studio_today_date());
begin
  if v_uid is null or not public.is_manager(v_uid) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  return jsonb_build_object('ok', true,
    'eligible_subscription_id', public.subscription_payment_target(p_payee_id, coalesce(p_payee_is_manual, false), v_paid_at),
    'auto_link_subscription_id', case when coalesce(p_amount_ils, 0) > 0
      then public._subscription_autolink_target(p_payee_id, coalesce(p_payee_is_manual, false), v_paid_at, p_amount_ils, p_payment_method) end);
end;
$$;

-- Potential duplicate people (D9): unlinked manual records and app athletes with the same name or the same phone.
create or replace function public.manager_potential_duplicate_payees(p_payee_id uuid, p_payee_is_manual boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  v_name text;
  v_phone text;
begin
  if v_uid is null or not public.is_manager(v_uid) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if p_payee_is_manual then
    select lower(btrim(full_name)), right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 9) into v_name, v_phone
    from public.manual_participants where id = p_payee_id;
  else
    select lower(btrim(full_name)), right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 9) into v_name, v_phone
    from public.profiles where user_id = p_payee_id;
  end if;
  if v_name is null then
    return jsonb_build_object('ok', true, 'matches', '[]'::jsonb);
  end if;
  return jsonb_build_object('ok', true, 'matches', coalesce((
    select jsonb_agg(x) from (
      select jsonb_build_object('kind', 'manual', 'id', m.id, 'name', m.full_name,
        'name_match', lower(btrim(m.full_name)) = v_name,
        'phone_match', length(v_phone) >= 9 and right(regexp_replace(coalesce(m.phone, ''), '\D', '', 'g'), 9) = v_phone,
        'live_subscription_id', (select s.id from public.subscriptions s where s.payee_id = m.id and s.payee_is_manual and s.deleted_at is null
                                 order by s.created_at desc limit 1)) as x
      from public.manual_participants m
      where m.disabled_at is null and m.linked_user_id is null and not (p_payee_is_manual and m.id = p_payee_id)
        and (lower(btrim(m.full_name)) = v_name
             or (length(v_phone) >= 9 and right(regexp_replace(coalesce(m.phone, ''), '\D', '', 'g'), 9) = v_phone))
      union all
      select jsonb_build_object('kind', 'app', 'id', p.user_id, 'name', p.full_name,
        'name_match', lower(btrim(p.full_name)) = v_name,
        'phone_match', length(v_phone) >= 9 and right(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 9) = v_phone,
        'live_subscription_id', (select s.id from public.subscriptions s where s.payee_id = p.user_id and not s.payee_is_manual and s.deleted_at is null
                                 order by s.created_at desc limit 1))
      from public.profiles p
      where p.role = 'athlete' and p_payee_is_manual
        and not exists (select 1 from public.manual_participants mm where mm.id = p_payee_id and mm.linked_user_id = p.user_id)
        and (lower(btrim(p.full_name)) = v_name
             or (length(v_phone) >= 9 and right(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 9) = v_phone))
    ) q), '[]'::jsonb));
end;
$$;

-- Billing engine: transitional periods carry their full-cycle length (see _subscription_period_nominal_days).
CREATE OR REPLACE FUNCTION public.subscription_generate_or_correct_billing_period(p_subscription_id uuid, p_version_id uuid, p_raw_period_start date, p_raw_period_end date, p_source_event_id uuid DEFAULT NULL::uuid, p_correction_charge_type subscription_charge_type DEFAULT NULL::subscription_charge_type)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_bp_id uuid;
  v_payee_id uuid;
  v_payee_is_manual boolean;
  v_frozen_days int;
  v_period_start date;
  v_period_end date;
  v_amount record;
  v_new_amount numeric(12, 2);
  v_new_type public.subscription_charge_type;
  v_existing public.subscription_charges%rowtype;
begin
  if not exists (
    select 1 from public.subscription_versions where id = p_version_id and subscription_id = p_subscription_id
  ) then
    if not exists (select 1 from public.subscription_versions where id = p_version_id) then
      return json_build_object('ok', false, 'error', 'version_not_found');
    end if;
    return json_build_object('ok', false, 'error', 'version_subscription_mismatch');
  end if;

  select payee_id, payee_is_manual into v_payee_id, v_payee_is_manual
  from public.subscriptions
  where id = p_subscription_id;
  if not found then
    return json_build_object('ok', false, 'error', 'subscription_not_found');
  end if;

  v_period_start := public.subscription_shifted_date(p_subscription_id, p_raw_period_start);
  v_period_end := public.subscription_shifted_date(p_subscription_id, p_raw_period_end);
  v_frozen_days := v_period_end - p_raw_period_end;

  insert into public.subscription_billing_periods (
    subscription_id, version_id, period_start, period_end,
    raw_period_start, raw_period_end, frozen_days_applied, nominal_days
  )
  values (
    p_subscription_id, p_version_id, v_period_start, v_period_end,
    p_raw_period_start, p_raw_period_end, v_frozen_days,
    -- A period that does not start on the billing day (a different billing day at creation, or the short period after
    -- a billing-day change) is billed against the length of a full cycle, not as a whole month.
    public._subscription_period_nominal_days(
      (select v.anchor_day from public.subscription_versions v where v.id = p_version_id), p_raw_period_start, p_raw_period_end)
  )
  on conflict (subscription_id, raw_period_start) do nothing
  returning id into v_bp_id;

  if v_bp_id is null then
    select id into v_bp_id
    from public.subscription_billing_periods
    where subscription_id = p_subscription_id and raw_period_start = p_raw_period_start;
  end if;

  -- Keep the row's version_id, and its effective dates/frozen_days_applied, current -- a freeze
  -- created after this period already existed must immediately shift it (period_start/period_end
  -- are scheduling metadata, safe to update in place; the financial ledger rows are the only thing
  -- this function ever treats as immutable-except-via-reversal).
  update public.subscription_billing_periods
  set version_id = p_version_id,
      period_start = v_period_start,
      period_end = v_period_end,
      frozen_days_applied = v_frozen_days
  where id = v_bp_id
    and (
      version_id is distinct from p_version_id
      or period_start is distinct from v_period_start
      or period_end is distinct from v_period_end
      or frozen_days_applied is distinct from v_frozen_days
    );

  select * into v_amount
  from public.subscription_billing_period_amount(
    p_subscription_id, v_period_start, v_period_end,
    (select bp.nominal_days from public.subscription_billing_periods bp where bp.id = v_bp_id));
  v_new_amount := v_amount.amount_ils;

  select c.* into v_existing
  from public.subscription_charges c
  where c.billing_period_id = v_bp_id
    and c.charge_type <> 'reversal'
    and not exists (
      select 1 from public.subscription_charges rv
      where rv.charge_type = 'reversal' and rv.reverses = c.id
    )
  order by c.created_at desc, c.id desc
  limit 1;

  if not found then
    v_new_type := case when v_amount.is_full_recurring
                        then 'recurring'::public.subscription_charge_type
                        else 'proration'::public.subscription_charge_type
                   end;
    insert into public.subscription_charges (
      billing_period_id, subscription_id, payee_id, payee_is_manual, amount_ils, charge_type, source_event_id
    ) values (
      v_bp_id, p_subscription_id, v_payee_id, v_payee_is_manual, v_new_amount, v_new_type, null
    );
    return json_build_object(
      'ok', true, 'billing_period_id', v_bp_id, 'action', 'created',
      'amount_ils', v_new_amount, 'charge_type', v_new_type,
      'period_start', v_period_start, 'period_end', v_period_end
    );
  end if;

  if v_existing.amount_ils = v_new_amount then
    return json_build_object(
      'ok', true, 'billing_period_id', v_bp_id, 'action', 'unchanged', 'amount_ils', v_existing.amount_ils,
      'period_start', v_period_start, 'period_end', v_period_end
    );
  end if;

  if p_correction_charge_type is null then
    return json_build_object('ok', false, 'error', 'correction_charge_type_required');
  end if;

  -- Idempotency is per (action, billing period): one action (a stop, freeze or edit) may have to correct SEVERAL
  -- periods, each exactly once. (Previously ANY reversal for the action short-circuited every other period.)
  if p_source_event_id is not null and exists (
    select 1 from public.subscription_charges
    where source_event_id = p_source_event_id and charge_type = 'reversal' and billing_period_id = v_bp_id
  ) then
    return json_build_object('ok', true, 'billing_period_id', v_bp_id, 'action', 'already_corrected');
  end if;

  insert into public.subscription_charges (
    billing_period_id, subscription_id, payee_id, payee_is_manual, amount_ils, charge_type, reverses, source_event_id
  ) values (
    v_bp_id, p_subscription_id, v_payee_id, v_payee_is_manual,
    -v_existing.amount_ils, 'reversal', v_existing.id, p_source_event_id
  );

  insert into public.subscription_charges (
    billing_period_id, subscription_id, payee_id, payee_is_manual, amount_ils, charge_type, source_event_id
  ) values (
    v_bp_id, p_subscription_id, v_payee_id, v_payee_is_manual,
    v_new_amount, p_correction_charge_type, p_source_event_id
  );

  return json_build_object(
    'ok', true, 'billing_period_id', v_bp_id, 'action', 'corrected',
    'amount_ils', v_new_amount, 'charge_type', p_correction_charge_type,
    'reversed_ils', v_existing.amount_ils,
    'period_start', v_period_start, 'period_end', v_period_end
  );
exception
  when unique_violation then
    return json_build_object('ok', true, 'action', 'concurrent_noop');
end;
$function$

;

-- Next charge: periods follow on from each other.
CREATE OR REPLACE FUNCTION public._subscription_next_charge(p_subscription_id uuid)
 RETURNS TABLE(raw_start date, raw_end date, charge_date date)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v public.subscription_versions%rowtype;
  v_last_raw_end date;
  v_raw_start date;
  v_charge date;
begin
  select cv.* into v
  from public.subscription_versions cv
  join public.subscriptions s on s.id = cv.subscription_id
  where cv.subscription_id = p_subscription_id and cv.effective_to is null and s.deleted_at is null;
  if not found then
    return;
  end if;

  -- Periods follow on from each other: the next one starts where the last one ended. For every period billed so far this
  -- equals the billing day of the following month; after a billing-day change it is the switch date.
  select max(bp.raw_period_end) into v_last_raw_end
  from public.subscription_billing_periods bp
  where bp.subscription_id = p_subscription_id;

  v_raw_start := coalesce(v_last_raw_end, v.plan_start_date);
  v_charge := public.subscription_shifted_date(p_subscription_id, v_raw_start);

  if v.stopped_effective_date is not null and v_charge >= v.stopped_effective_date then
    return;
  end if;
  if v.plan_end_date is not null and v_charge > public.subscription_shifted_date(p_subscription_id, v.plan_end_date) then
    return;
  end if;

  raw_start := v_raw_start;
  raw_end := public.subscription_next_anchor_after(v.anchor_day, v_raw_start);
  charge_date := v_charge;
  return next;
end;
$function$

;

-- create_subscription: a first period on a billing day other than the start day ends on the next such day (R1).
CREATE OR REPLACE FUNCTION public.create_subscription(p_payee_id uuid, p_payee_is_manual boolean, p_monthly_price_ils numeric, p_start_date date, p_end_date date DEFAULT NULL::date, p_anchor_day smallint DEFAULT NULL::smallint, p_allowances jsonb DEFAULT '[]'::jsonb, p_initial_payment_amount_ils numeric DEFAULT NULL::numeric, p_initial_payment_method text DEFAULT NULL::text, p_initial_payment_payer_name text DEFAULT NULL::text, p_initial_payment_note text DEFAULT NULL::text, p_initial_payment_client_request_id uuid DEFAULT NULL::uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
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
    for a in select * from jsonb_array_elements(coalesce(p_allowances, '[]'::jsonb)) loop
      if (a->>'tier')::public.subscription_tier = v_tier then
        v_limit := (a->>'weekly_limit')::int;
      end if;
    end loop;
    if v_limit is null or v_limit < 0 then
      return json_build_object('ok', false, 'error', 'invalid_allowance', 'tier', v_tier::text);
    end if;
    insert into public.subscription_version_allowances (version_id, tier, weekly_limit)
    values (v_version_id, v_tier, v_limit);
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

-- Internal helpers: never callable from the app.
revoke all on function public.subscription_next_anchor_after(smallint, date) from public, anon, authenticated;
revoke all on function public._subscription_prev_anchor(smallint, date) from public, anon, authenticated;
revoke all on function public._subscription_period_nominal_days(smallint, date, date) from public, anon, authenticated;
revoke all on function public._subscription_unshifted_date(uuid, date) from public, anon, authenticated;
revoke all on function public.subscription_billing_period_amount(uuid, date, date, integer) from public, anon, authenticated;
revoke all on function public._subscription_preview_snapshot(uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public._subscription_apply_change(uuid, jsonb, boolean) from public, anon, authenticated;
revoke all on function public._subscription_autolink_target(uuid, boolean, date, numeric, text) from public, anon, authenticated;
grant execute on function public.subscription_next_anchor_after(smallint, date) to service_role;
grant execute on function public._subscription_prev_anchor(smallint, date) to service_role;
grant execute on function public._subscription_period_nominal_days(smallint, date, date) to service_role;
grant execute on function public._subscription_unshifted_date(uuid, date) to service_role;
grant execute on function public.subscription_billing_period_amount(uuid, date, date, integer) to service_role;
grant execute on function public._subscription_preview_snapshot(uuid, uuid, boolean) to service_role;
grant execute on function public._subscription_apply_change(uuid, jsonb, boolean) to service_role;
grant execute on function public._subscription_autolink_target(uuid, boolean, date, numeric, text) to service_role;

-- Manager RPCs (each checks is_manager itself).
revoke all on function public.change_subscription_billing_day(uuid, smallint, date, boolean) from public, anon;
revoke all on function public.correct_last_subscription_change(uuid, date, numeric, jsonb, boolean) from public, anon;
revoke all on function public.preview_subscription_change(uuid, jsonb) from public, anon;
revoke all on function public.apply_subscription_change(uuid, jsonb, text) from public, anon;
revoke all on function public.manager_account_summary(uuid, boolean) from public, anon;
revoke all on function public.record_account_payment_v2(uuid, boolean, numeric, text, date, text, text, text, uuid) from public, anon;
revoke all on function public.account_payment_link_preview(uuid, boolean, numeric, text, date) from public, anon;
revoke all on function public.manager_potential_duplicate_payees(uuid, boolean) from public, anon;
grant execute on function public.change_subscription_billing_day(uuid, smallint, date, boolean) to authenticated, service_role;
grant execute on function public.correct_last_subscription_change(uuid, date, numeric, jsonb, boolean) to authenticated, service_role;
grant execute on function public.preview_subscription_change(uuid, jsonb) to authenticated, service_role;
grant execute on function public.apply_subscription_change(uuid, jsonb, text) to authenticated, service_role;
grant execute on function public.manager_account_summary(uuid, boolean) to authenticated, service_role;
grant execute on function public.record_account_payment_v2(uuid, boolean, numeric, text, date, text, text, text, uuid) to authenticated, service_role;
grant execute on function public.account_payment_link_preview(uuid, boolean, numeric, text, date) to authenticated, service_role;
grant execute on function public.manager_potential_duplicate_payees(uuid, boolean) to authenticated, service_role;
