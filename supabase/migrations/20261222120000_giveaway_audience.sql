-- Giveaway audience: per giveaway, who sees the countdown on their home screen and who gets the push at the
-- scheduled time.
--
--   home_audience   'none' (default) | 'everyone'  -- every approved, active athlete, coach and manager
--   notify_audience 'managers' (default) | 'everyone'
--
-- The giveaway tables stay manager-only (RLS unchanged). Everyone else reads only what the countdown needs (title,
-- prize, language, time and the countdown copy, never participants or results) through giveaway_home_countdowns().
-- Owner decision 2026-12-22: the "everyone" push is sent as operational, to every approved active user, regardless of
-- marketing consent.

alter table public.giveaways
  add column home_audience text not null default 'none' check (home_audience in ('none', 'everyone')),
  add column notify_audience text not null default 'managers' check (notify_audience in ('managers', 'everyone'));

-- ---------------------------------------------------------------------------
-- giveaway_save: two optional audience parameters. Null keeps the stored value (or the default on create), so a
-- client that does not send them yet keeps working while the new app version deploys.
-- ---------------------------------------------------------------------------

drop function public.giveaway_save(uuid, int, text, text, text, jsonb, timestamptz, jsonb);

create function public.giveaway_save(
  p_id uuid,
  p_expected_version int,
  p_title text,
  p_prize text,
  p_language text,
  p_content jsonb,
  p_scheduled_at timestamptz,
  p_participants jsonb,
  p_home_audience text default null,
  p_notify_audience text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_g public.giveaways;
  v_err text;
  v_id uuid;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_authenticated');
  end if;
  if not public.is_manager(v_uid) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if char_length(btrim(coalesce(p_title, ''))) not between 1 and 60
     or char_length(btrim(coalesce(p_prize, ''))) not between 1 and 80
     or coalesce(p_language, '') not in ('he', 'en')
     or (p_home_audience is not null and p_home_audience not in ('none', 'everyone'))
     or (p_notify_audience is not null and p_notify_audience not in ('managers', 'everyone')) then
    return jsonb_build_object('ok', false, 'error', 'invalid_details');
  end if;
  if public._giveaway_content_error(coalesce(p_content, '{}'::jsonb)) is not null then
    return jsonb_build_object('ok', false, 'error', 'invalid_content');
  end if;
  v_err := public._giveaway_participants_error(p_participants);
  if v_err = 'too_many_participants' then
    return jsonb_build_object('ok', false, 'error', 'too_many_participants');
  elsif v_err = 'duplicate_participant' then
    return jsonb_build_object('ok', false, 'error', 'duplicate_participant');
  elsif v_err is not null then
    return jsonb_build_object('ok', false, 'error', 'invalid_participants');
  end if;

  if p_id is null then
    insert into public.giveaways (title, prize, language, content, scheduled_at, home_audience, notify_audience, created_by, updated_by)
    values (
      btrim(p_title), btrim(p_prize), p_language, coalesce(p_content, '{}'::jsonb), p_scheduled_at,
      coalesce(p_home_audience, 'none'), coalesce(p_notify_audience, 'managers'), v_uid, v_uid
    )
    returning id into v_id;
  else
    select * into v_g from public.giveaways where id = p_id for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'not_found');
    end if;
    if v_g.status <> 'scheduled' then
      return jsonb_build_object('ok', false, 'error', 'not_editable');
    end if;
    if p_expected_version is distinct from v_g.version then
      return jsonb_build_object('ok', false, 'error', 'version_conflict');
    end if;
    update public.giveaways
    set title = btrim(p_title),
        prize = btrim(p_prize),
        language = p_language,
        content = coalesce(p_content, '{}'::jsonb),
        scheduled_at = p_scheduled_at,
        home_audience = coalesce(p_home_audience, home_audience),
        notify_audience = coalesce(p_notify_audience, notify_audience),
        -- A new time gets its own announcement.
        due_notified_at = case when p_scheduled_at is distinct from v_g.scheduled_at then null else due_notified_at end,
        version = version + 1,
        updated_by = v_uid,
        updated_at = now()
    where id = p_id;
    v_id := p_id;
  end if;

  perform public._giveaway_replace_participants(v_id, p_participants);

  return jsonb_build_object('ok', true, 'id', v_id, 'version', (select version from public.giveaways where id = v_id));
end;
$$;

comment on function public.giveaway_save(uuid, int, text, text, text, jsonb, timestamptz, jsonb, text, text) is
  'Manager-only. Creates a giveaway (p_id null) or updates a scheduled one with an optimistic version check, replacing '
  'its entries atomically. Changing the time clears due_notified_at so the new time is announced. Null audience '
  'parameters keep the stored value (defaults on create: home none, notify managers).';

-- ---------------------------------------------------------------------------
-- Home countdowns for everyone: scheduled giveaways a manager chose to show on every home screen. Gone once drawn or
-- cancelled, and 6 hours after the time if never drawn (same window as the manager announcement).
-- ---------------------------------------------------------------------------

create function public.giveaway_home_countdowns()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_authenticated');
  end if;
  if not exists (
    select 1 from public.profiles p
    where p.user_id = v_uid and p.disabled_at is null and p.approval_status = 'approved'
  ) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  return jsonb_build_object(
    'ok', true,
    'giveaways', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', g.id,
        'title', g.title,
        'prize', g.prize,
        'language', g.language,
        'scheduled_at', g.scheduled_at,
        -- Only the countdown screen's copy; the rest of the presentation stays private until it is shown.
        'content', jsonb_strip_nulls(jsonb_build_object(
          'countdown_title', g.content -> 'countdown_title',
          'countdown_subtitle', g.content -> 'countdown_subtitle'
        ))
      ) order by g.scheduled_at)
      from public.giveaways g
      where g.status = 'scheduled'
        and g.home_audience = 'everyone'
        and g.scheduled_at is not null
        and g.scheduled_at > now() - interval '6 hours'
    ), '[]'::jsonb)
  );
end;
$$;

comment on function public.giveaway_home_countdowns() is
  'Any approved, active user. Scheduled giveaways shown on every home screen (home_audience = everyone): id, title, '
  'prize, language, time and countdown copy only. Never participants, other copy or results.';

-- ---------------------------------------------------------------------------
-- Announcement: managers always; with notify_audience = everyone also every approved, active athlete and coach,
-- whose push opens the read-only countdown (/giveaway/<id>) instead of the manager screen.
-- ---------------------------------------------------------------------------

create or replace function public._giveaways_announce_due()
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_g public.giveaways;
  v_title text;
  v_body text;
  v_data jsonb;
  v_push_on boolean := public._push_notifications_enabled();
  v_sent int := 0;
  r record;
begin
  for v_g in
    select * from public.giveaways
    where status = 'scheduled' and due_notified_at is null and scheduled_at is not null and scheduled_at <= now()
    order by scheduled_at
    limit 20
    for update skip locked
  loop
    update public.giveaways set due_notified_at = now() where id = v_g.id;
    -- A time already long past (saved in the past, or restored after it passed) is marked, not announced.
    continue when v_g.scheduled_at < now() - interval '30 minutes';
    continue when not v_push_on;

    v_title := public._giveaway_notification_text(v_g, 'notification_title');
    v_body := public._giveaway_notification_text(v_g, 'notification_body');

    for r in
      select p.user_id, p.expo_push_token, p.role from public.profiles p
      where p.disabled_at is null
        and (
          p.role = 'manager'
          or (v_g.notify_audience = 'everyone' and p.role in ('athlete', 'coach') and p.approval_status = 'approved')
        )
    loop
      v_data := jsonb_build_object(
        'kind', 'giveaway_due',
        'giveaway_id', v_g.id::text,
        'url', case when r.role = 'manager' then '/manager/giveaways/' else '/giveaway/' end || v_g.id::text
      );
      if r.expo_push_token is not null and length(trim(r.expo_push_token)) > 0 then
        begin
          perform net.http_post(
            url := 'https://exp.host/--/api/v2/push/send',
            headers := jsonb_build_object('Content-Type', 'application/json'),
            body := jsonb_build_object('to', r.expo_push_token, 'title', v_title, 'body', v_body, 'data', v_data)
          );
        exception when others then
          null;
        end;
      end if;
      begin
        perform public.invoke_send_web_push_edge(r.user_id, v_title, v_body, v_data);
      exception when others then
        null;
      end;
    end loop;
    v_sent := v_sent + 1;
  end loop;
  return v_sent;
end;
$$;

comment on function public._giveaways_announce_due() is
  'Minute cron. Marks each due scheduled giveaway once (due_notified_at) and pushes to every active manager, plus '
  'every approved active athlete and coach when notify_audience = everyone. Reads live rows, so rescheduled, '
  'cancelled or deleted giveaways are never announced at their old time. Push failures never fail the job.';

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function public.giveaway_save(uuid, int, text, text, text, jsonb, timestamptz, jsonb, text, text) from public, anon;
grant execute on function public.giveaway_save(uuid, int, text, text, text, jsonb, timestamptz, jsonb, text, text) to authenticated;
revoke all on function public.giveaway_home_countdowns() from public, anon;
grant execute on function public.giveaway_home_countdowns() to authenticated;
revoke all on function public._giveaways_announce_due() from public, anon, authenticated;
