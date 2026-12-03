-- One late-cancellation charge per session per athlete, and the athlete report and the balance count it the same way.
--
-- Found on 2026-12-03: an athlete cancelled a session late, re-registered two seconds later and cancelled again. Both
-- cancellation rows were charged, so the all-time balance (_period_merged_athlete_finance, which sums every charged row)
-- charged the session twice, while the athlete report charged it zero times: participant_registration_history built the
-- session start as `(session_date + start_time)::timestamptz`, i.e. in UTC, so a cancellation 9h54m before a 09:30 studio
-- session looked 12h54m early -- not late -- and the row was hidden from the report. The two figures differed by ₪100.
--
--   A. data: keeps only the latest charged cancellation per (session, athlete); the older charged rows are copied to
--      ops_archive.cancellations_duplicate_charge_20261203 and un-charged (nothing had been collected on them).
--   B. invariant: a partial unique index allows at most one charged cancellation per (session, athlete).
--   C. cancel_registration: a repeat late cancellation of a session already charged is recorded, not charged again.
--   D. manager_set_cancellation_charge: charging a second cancellation of the same session is refused (already_charged).
--   E. participant_registration_history: studio-time 12h/24h checks; the row carries the charged cancellation when there is
--      one; a charged cancellation is never hidden from the report.

-- ===== A. data =====
create schema if not exists ops_archive authorization postgres;
revoke all on schema ops_archive from public, anon, authenticated, service_role;

create table if not exists ops_archive.cancellations_duplicate_charge_20261203 (like public.cancellations);
alter table ops_archive.cancellations_duplicate_charge_20261203 owner to postgres;
revoke all on table ops_archive.cancellations_duplicate_charge_20261203 from public, anon, authenticated, service_role;
alter table ops_archive.cancellations_duplicate_charge_20261203 enable row level security;
comment on table ops_archive.cancellations_duplicate_charge_20261203 is
  'TEMPORARY copy (before the change) of the older charged cancellations un-charged by migration 20261203130000.';

do $$
declare
  v_collected numeric;
  v_n int;
begin
  create temp table _dup_charged on commit drop as
  select c.id
  from public.cancellations c
  where c.charged_full_price
    and exists (
      select 1 from public.cancellations n
      where n.session_id = c.session_id and n.user_id = c.user_id and n.charged_full_price
        and (n.cancelled_at, n.id) > (c.cancelled_at, c.id)
    );

  select coalesce(sum(c.penalty_collected_ils), 0) into v_collected
  from public.cancellations c join _dup_charged d on d.id = c.id;
  if v_collected <> 0 then
    raise exception 'STOP: a duplicate charged cancellation has % collected; resolve it by hand first', v_collected;
  end if;

  insert into ops_archive.cancellations_duplicate_charge_20261203
  select c.* from public.cancellations c join _dup_charged d on d.id = c.id;

  update public.cancellations c set charged_full_price = false
  from _dup_charged d where d.id = c.id;
  get diagnostics v_n = row_count;
  raise notice 'un-charged % duplicate charged cancellation(s)', v_n;
end $$;

-- ===== B. invariant =====
create unique index if not exists cancellations_one_charge_per_session_user
  on public.cancellations (session_id, user_id)
  where charged_full_price;

-- ===== C. cancel_registration =====
create or replace function public.cancel_registration(p_session_id uuid, p_reason text)
 returns json
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_sess training_sessions%rowtype;
  v_start timestamptz;
  v_late boolean;
  v_charge boolean;
begin
  if v_uid is null then return json_build_object('ok', false, 'error', 'not_authenticated'); end if;
  if p_reason is null or length(trim(p_reason)) < 1 then
    return json_build_object('ok', false, 'error', 'reason_required');
  end if;

  select * into v_sess from training_sessions where id = p_session_id;
  if not found then return json_build_object('ok', false, 'error', 'session_not_found'); end if;

  -- Studio-local wall-clock start, independent of the database or connection time zone.
  v_start := ((v_sess.session_date + coalesce(v_sess.start_time, time '00:00'))::timestamp at time zone 'Asia/Jerusalem');

  -- Athlete self-cancellation is not allowed at or after the session start.
  if now() >= v_start then
    return json_build_object('ok', false, 'error', 'session_started');
  end if;

  if not exists (
    select 1 from session_registrations r
    where r.session_id = p_session_id and r.user_id = v_uid and r.status = 'active'
  ) then
    return json_build_object('ok', false, 'error', 'not_registered');
  end if;

  -- Late = 12 hours or less before the start (inclusive boundary); the start itself was rejected above.
  v_late := (now() >= v_start - interval '12 hours');
  -- A session is charged at most once: after cancel, re-register, cancel again, the first charge still stands.
  v_charge := v_late and not exists (
    select 1 from cancellations c
    where c.session_id = p_session_id and c.user_id = v_uid and c.charged_full_price
  );

  update session_registrations
  set status = 'cancelled'
  where session_id = p_session_id and user_id = v_uid and status = 'active';
  if not found then return json_build_object('ok', false, 'error', 'update_failed'); end if;

  -- Late cancellations are charged by default (the manager may waive afterwards); nothing is collected yet.
  insert into cancellations (session_id, user_id, reason, charged_full_price, penalty_collected_ils)
  values (p_session_id, v_uid, p_reason, v_charge, 0);

  insert into registration_history (session_id, user_id, event_type, meta)
  values (
    p_session_id,
    v_uid,
    'cancelled',
    json_build_object('late_cancellation', v_late, 'charged_full_price', v_charge)
  );

  return json_build_object('ok', true, 'late_cancellation', v_late, 'charged_full_price', v_charge);
end;
$function$;

-- ===== D. manager_set_cancellation_charge =====
create or replace function public.manager_set_cancellation_charge(p_cancellation_id uuid, p_charge boolean)
 returns json
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  c_row cancellations%rowtype;
  s_row training_sessions%rowtype;
  v_start timestamptz;
  v_late boolean;
  v_new_penalty numeric(12, 2);
begin
  if v_uid is null then return json_build_object('ok', false, 'error', 'not_authenticated'); end if;
  if not public.is_manager(v_uid) then return json_build_object('ok', false, 'error', 'forbidden'); end if;

  select * into c_row from public.cancellations where id = p_cancellation_id;
  if not found then return json_build_object('ok', false, 'error', 'not_found'); end if;

  select * into s_row from public.training_sessions where id = c_row.session_id;
  if not found then return json_build_object('ok', false, 'error', 'session_not_found'); end if;

  v_start :=
    ((s_row.session_date + coalesce(s_row.start_time, time '00:00'))::timestamp
      at time zone 'Asia/Jerusalem');

  v_late :=
    c_row.cancelled_at <= v_start
    and (v_start - c_row.cancelled_at) <= interval '12 hours';

  if not v_late then
    return json_build_object('ok', false, 'error', 'not_late_cancellation');
  end if;

  -- One charge per session per athlete (cancellations_one_charge_per_session_user).
  if p_charge and exists (
    select 1 from public.cancellations o
    where o.session_id = c_row.session_id and o.user_id = c_row.user_id
      and o.id <> c_row.id and o.charged_full_price
  ) then
    return json_build_object('ok', false, 'error', 'already_charged');
  end if;

  v_new_penalty := case when p_charge then c_row.penalty_collected_ils else 0 end;

  update public.cancellations
  set
    charged_full_price = p_charge,
    penalty_collected_ils = v_new_penalty
  where id = p_cancellation_id;

  perform public._insert_activity_event(
    v_uid,
    'cancellation_charge_updated',
    'cancellation',
    p_cancellation_id::text,
    jsonb_build_object(
      'session_id', c_row.session_id,
      'user_id', c_row.user_id,
      'changes', jsonb_build_object(
        'charged_full_price', jsonb_build_object('from', c_row.charged_full_price, 'to', p_charge),
        'penalty_collected_ils', jsonb_build_object('from', c_row.penalty_collected_ils, 'to', v_new_penalty)
      )
    )
  );

  return json_build_object('ok', true);
end;
$function$;

-- ===== E. participant_registration_history =====
create or replace function public.participant_registration_history(p_start date, p_end date, p_phone_search text default null::text, p_athlete_key uuid default null::uuid, p_family_id uuid default null::uuid)
 returns table(registration_id uuid, athlete_user_id uuid, athlete_name text, athlete_phone text, session_id uuid, session_date date, start_time time without time zone, duration_minutes integer, max_participants integer, reg_status registration_status, registered_at timestamp with time zone, attended boolean, payment_method text, amount_paid numeric, payment_recorded_by_name text, payment_recorded_at timestamp with time zone, cancellation_reason text, cancellation_within_24h boolean, cancellation_within_12h boolean, cancelled_at timestamp with time zone, charge_no_show boolean, cancellation_charged boolean, cancellation_penalty_collected numeric, cancellation_payment_method text, cancellation_user_id uuid, cancellation_id uuid)
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_is_super boolean;
  v_is_manager boolean;
  v_is_coach boolean;
begin
  if not public.is_coach_or_manager(v_uid) then
    return;
  end if;

  if p_start > p_end then
    return;
  end if;

  v_is_super := public.is_super_user(v_uid);
  v_is_manager := public.is_manager(v_uid);
  v_is_coach := public.is_coach(v_uid);

  return query
  select
    u.registration_id,
    u.athlete_user_id,
    u.athlete_name,
    u.athlete_phone,
    u.session_id,
    u.session_date,
    u.start_time,
    u.duration_minutes,
    u.max_participants,
    u.reg_status,
    u.registered_at,
    u.attended,
    u.payment_method,
    u.amount_paid,
    u.payment_recorded_by_name,
    u.payment_recorded_at,
    u.cancellation_reason,
    u.cancellation_within_24h,
    u.cancellation_within_12h,
    u.cancelled_at,
    u.charge_no_show,
    u.cancellation_charged,
    u.cancellation_penalty_collected,
    u.cancellation_payment_method,
    u.cancellation_user_id,
    u.cancellation_id
  from (
    select
      r.id as registration_id,
      r.user_id as athlete_user_id,
      p.full_name as athlete_name,
      p.phone as athlete_phone,
      s.id as session_id,
      s.session_date,
      s.start_time,
      coalesce(s.duration_minutes, 60)::int as duration_minutes,
      s.max_participants as max_participants,
      r.status as reg_status,
      r.registered_at,
      r.attended,
      r.payment_method,
      r.amount_paid,
      pr.full_name as payment_recorded_by_name,
      r.payment_recorded_at,
      c.reason as cancellation_reason,
      case
        when c.cancelled_at is not null then
          (st.starts_at - c.cancelled_at) <= interval '24 hours'
          and c.cancelled_at <= st.starts_at
        else null
      end as cancellation_within_24h,
      case
        when c.cancelled_at is not null then
          (st.starts_at - c.cancelled_at) <= interval '12 hours'
          and c.cancelled_at <= st.starts_at
        else null
      end as cancellation_within_12h,
      c.cancelled_at,
      case when r.status = 'active' then r.charge_no_show else null end as charge_no_show,
      case when c.cancelled_at is not null then c.charged_full_price else null end as cancellation_charged,
      case when c.cancelled_at is not null then c.penalty_collected_ils else null end as cancellation_penalty_collected,
      c.payment_method as cancellation_payment_method,
      c.user_id as cancellation_user_id,
      c.cancellation_id
    from public.session_registrations r
    join public.profiles p on p.user_id = r.user_id
    join public.training_sessions s on s.id = r.session_id
    -- Studio-local wall-clock start, independent of the database or connection time zone.
    cross join lateral (
      select ((s.session_date + coalesce(s.start_time, time '00:00'))::timestamp at time zone 'Asia/Jerusalem') as starts_at
    ) st
    left join public.profiles pr on pr.user_id = r.payment_recorded_by
    -- The charged cancellation when there is one (at most one, see cancellations_one_charge_per_session_user), so the
    -- report counts exactly what the balance counts; otherwise the latest.
    left join lateral (
      select
        c2.id as cancellation_id,
        c2.reason,
        c2.cancelled_at,
        c2.charged_full_price,
        c2.penalty_collected_ils,
        c2.payment_method,
        c2.user_id
      from public.cancellations c2
      where c2.session_id = r.session_id
        and c2.user_id = r.user_id
      order by c2.charged_full_price desc, c2.cancelled_at desc
      limit 1
    ) c on true
    where p.role in ('athlete', 'coach')
      and s.session_date >= p_start
      and s.session_date <= p_end
      and (
        v_is_super
        or (v_is_manager and not public.is_registration_hidden_from_manager(s.id, r.user_id))
        or (v_is_coach and not public.is_registration_hidden_from_coach(s.id, r.user_id))
      )
      and (
        p_family_id is not null
        or p_phone_search is null
        or length(trim(p_phone_search)) = 0
        or p.phone ilike '%' || trim(p_phone_search) || '%'
      )
      and (
        case
          when p_family_id is not null then
            r.user_id in (
              select fm.user_id
              from public.athlete_family_members fm
              where fm.family_id = p_family_id and fm.user_id is not null
              union
              select mp.linked_user_id
              from public.athlete_family_members fm
              join public.manual_participants mp on mp.id = fm.manual_participant_id
              where fm.family_id = p_family_id
                and fm.manual_participant_id is not null
                and mp.linked_user_id is not null
            )
          else
            p_athlete_key is null or r.user_id = p_athlete_key
        end
      )
      and (
        r.status <> 'cancelled'
        or c.charged_full_price is true
        or (
          c.cancelled_at is not null
          and (st.starts_at - c.cancelled_at) <= interval '12 hours'
          and c.cancelled_at <= st.starts_at
        )
      )

    union all

    select
      smp.id as registration_id,
      smp.manual_participant_id as athlete_user_id,
      mp.full_name as athlete_name,
      mp.phone as athlete_phone,
      s.id as session_id,
      s.session_date,
      s.start_time,
      coalesce(s.duration_minutes, 60)::int as duration_minutes,
      s.max_participants as max_participants,
      'active'::public.registration_status as reg_status,
      smp.added_at as registered_at,
      smp.attended,
      smp.payment_method,
      smp.amount_paid,
      pr.full_name as payment_recorded_by_name,
      smp.payment_recorded_at,
      cm.reason as cancellation_reason,
      case
        when cm.cancelled_at is not null then
          (st.starts_at - cm.cancelled_at) <= interval '24 hours'
          and cm.cancelled_at <= st.starts_at
        else null
      end as cancellation_within_24h,
      case
        when cm.cancelled_at is not null then
          (st.starts_at - cm.cancelled_at) <= interval '12 hours'
          and cm.cancelled_at <= st.starts_at
        else null
      end as cancellation_within_12h,
      cm.cancelled_at,
      smp.charge_no_show as charge_no_show,
      case when cm.cancelled_at is not null then cm.charged_full_price else null end as cancellation_charged,
      case when cm.cancelled_at is not null then cm.penalty_collected_ils else null end as cancellation_penalty_collected,
      cm.payment_method as cancellation_payment_method,
      cm.user_id as cancellation_user_id,
      cm.cancellation_id
    from public.session_manual_participants smp
    join public.manual_participants mp on mp.id = smp.manual_participant_id
    join public.training_sessions s on s.id = smp.session_id
    cross join lateral (
      select ((s.session_date + coalesce(s.start_time, time '00:00'))::timestamp at time zone 'Asia/Jerusalem') as starts_at
    ) st
    left join public.profiles pr on pr.user_id = smp.payment_recorded_by
    left join lateral (
      select
        c2.id as cancellation_id,
        c2.reason,
        c2.cancelled_at,
        c2.charged_full_price,
        c2.penalty_collected_ils,
        c2.payment_method,
        c2.user_id
      from public.cancellations c2
      where mp.linked_user_id is not null
        and c2.session_id = smp.session_id
        and c2.user_id = mp.linked_user_id
      order by c2.charged_full_price desc, c2.cancelled_at desc
      limit 1
    ) cm on true
    where s.session_date >= p_start
      and s.session_date <= p_end
      and (
        p_family_id is not null
        or p_phone_search is null
        or length(trim(p_phone_search)) = 0
        or mp.phone ilike '%' || trim(p_phone_search) || '%'
      )
      and (
        case
          when p_family_id is not null then
            smp.manual_participant_id in (
              select fm.manual_participant_id
              from public.athlete_family_members fm
              where fm.family_id = p_family_id and fm.manual_participant_id is not null
            )
            or mp.linked_user_id in (
              select fm.user_id
              from public.athlete_family_members fm
              where fm.family_id = p_family_id and fm.user_id is not null
            )
          else
            p_athlete_key is null
            or smp.manual_participant_id = p_athlete_key
            or mp.linked_user_id = p_athlete_key
        end
      )
  ) u
  order by u.athlete_name asc, u.session_date desc, u.start_time desc;
end;
$function$;
