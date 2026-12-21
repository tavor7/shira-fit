-- Giveaways: manager-run prize draws with a recording-ready presentation.
--
-- Three tables, all manager-only through RLS and with no client DML at all: every change goes through the
-- manager-checked SECURITY DEFINER RPCs below.
--   giveaways              the giveaway itself, its presentation language and customised marketing copy (content)
--   giveaway_participants  the entries, editable only while the giveaway is still scheduled
--   giveaway_draws         the result, written once by conduct_giveaway_draw; never updated. Deleted only together
--                          with its giveaway (owner decision D6: any giveaway, completed ones included, can be deleted)
--
-- Fairness: conduct_giveaway_draw locks the giveaway row, returns an existing draw unchanged (double taps, retries and
-- concurrent calls all get the same winner), freezes the entries into the draw row, and picks the winner with
-- pgcrypto's CSPRNG plus rejection sampling, so every entry has probability exactly 1/n. No function accepts a winner.
--
-- Scheduling: nothing is queued per giveaway. The minute cron job reads the live rows, so rescheduling, cancelling or
-- deleting a giveaway changes or cancels its notification by construction.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

create table public.giveaways (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 60),
  prize text not null check (char_length(btrim(prize)) between 1 and 80),
  language text not null default 'he' check (language in ('he', 'en')),
  -- { "<field key>": { "text": string|null, "hidden": boolean } }; validated by _giveaway_content_error.
  content jsonb not null default '{}'::jsonb check (jsonb_typeof(content) = 'object'),
  -- Extension points (v1 allows only these values).
  theme text not null default 'carbon' check (theme in ('carbon')),
  winner_count int not null default 1 check (winner_count = 1),
  -- null = available immediately, never notified.
  scheduled_at timestamptz,
  status text not null default 'scheduled' check (status in ('scheduled', 'completed', 'cancelled')),
  version int not null default 1,
  due_notified_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  cancelled_by uuid references auth.users (id) on delete set null,
  cancelled_at timestamptz,
  completed_by uuid references auth.users (id) on delete set null,
  completed_at timestamptz
);

create index giveaways_status_scheduled_idx on public.giveaways (status, scheduled_at);
create index giveaways_due_idx on public.giveaways (scheduled_at)
  where status = 'scheduled' and due_notified_at is null and scheduled_at is not null;

create table public.giveaway_participants (
  id uuid primary key default gen_random_uuid(),
  giveaway_id uuid not null references public.giveaways (id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 80),
  -- Short public label telling two people with the same name apart (owner decision D3).
  tag text check (tag is null or char_length(btrim(tag)) between 1 and 40),
  position int not null check (position >= 0),
  -- Extension point: picking entries from athlete accounts later.
  profile_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint giveaway_participants_position_uidx unique (giveaway_id, position)
);

create table public.giveaway_draws (
  id uuid primary key default gen_random_uuid(),
  giveaway_id uuid not null references public.giveaways (id) on delete cascade,
  -- Extension point: several prizes per giveaway. v1 draws rank 1 only.
  prize_rank int not null default 1 check (prize_rank = 1),
  -- Frozen entries in draw order: [{ "id", "name", "tag" }].
  entries jsonb not null check (jsonb_typeof(entries) = 'array'),
  entries_count int not null check (entries_count >= 2),
  entries_sha256 text not null,
  winner_index int not null check (winner_index >= 0 and winner_index < entries_count),
  winner_participant_id uuid not null,
  winner_name text not null,
  winner_tag text,
  -- Seeds the client's drum sequence, so a replay shows the identical animation.
  reel_seed bigint not null check (reel_seed >= 0 and reel_seed < 4294967296),
  drawn_by uuid references auth.users (id) on delete set null,
  drawn_at timestamptz not null default now(),
  constraint giveaway_draws_one_per_rank unique (giveaway_id, prize_rank)
);

comment on table public.giveaways is
  'Manager-run giveaways. Manager-only SELECT; all writes through the giveaway_* RPCs and conduct_giveaway_draw.';
comment on table public.giveaway_participants is
  'Giveaway entries. Each row is one entry with equal odds. Writable only through giveaway_save while scheduled.';
comment on table public.giveaway_draws is
  'Draw results. Inserted only by conduct_giveaway_draw; updates are refused; deleted only with the giveaway.';

-- The result never changes. Deleting it is allowed only as part of deleting its giveaway (the cascade runs after the
-- giveaway row is gone, so the parent no longer exists here).
create or replace function public._giveaway_draws_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'giveaway_draw_immutable' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.giveaways g where g.id = old.giveaway_id) then
    raise exception 'giveaway_draw_immutable' using errcode = 'P0001';
  end if;
  return old;
end;
$$;

create trigger giveaway_draws_guard
  before update or delete on public.giveaway_draws
  for each row execute function public._giveaway_draws_guard();

-- ---------------------------------------------------------------------------
-- 2. Access: managers read, nobody writes directly
-- ---------------------------------------------------------------------------

alter table public.giveaways enable row level security;
alter table public.giveaway_participants enable row level security;
alter table public.giveaway_draws enable row level security;

create policy giveaways_manager_select on public.giveaways
  for select to authenticated using (public.is_manager(auth.uid()));
create policy giveaway_participants_manager_select on public.giveaway_participants
  for select to authenticated using (public.is_manager(auth.uid()));
create policy giveaway_draws_manager_select on public.giveaway_draws
  for select to authenticated using (public.is_manager(auth.uid()));

revoke all on public.giveaways, public.giveaway_participants, public.giveaway_draws from anon, authenticated;
grant select on public.giveaways, public.giveaway_participants, public.giveaway_draws to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Internals
-- ---------------------------------------------------------------------------

-- Uniform index in [0, n): 32 CSPRNG bits, rejecting the top partial range so no index is favoured.
create or replace function public._giveaway_random_index(p_n int)
returns int
language plpgsql
volatile
set search_path = public, pg_temp
as $$
declare
  v_limit bigint;
  v_x bigint;
begin
  if p_n is null or p_n < 1 then
    raise exception 'giveaway_random_index_invalid_n';
  end if;
  v_limit := (4294967296 / p_n) * p_n;
  loop
    v_x := ('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint;
    if v_x < v_limit then
      return (v_x % p_n)::int;
    end if;
  end loop;
end;
$$;

create or replace function public._giveaway_random_u32()
returns bigint
language sql
volatile
set search_path = public, pg_temp
as $$
  select ('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint;
$$;

-- Case, spacing and Hebrew vowel marks do not make two entries different.
create or replace function public._giveaway_name_key(p_text text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select lower(regexp_replace(regexp_replace(btrim(coalesce(p_text, '')), '[֑-ׇ]', '', 'g'), '\s+', ' ', 'g'));
$$;

-- Content fields: key -> (max length, can be hidden). Must match mobile/src/lib/giveaways/content.ts.
create or replace function public._giveaway_content_fields()
returns table (field_key text, max_len int, hideable boolean)
language sql
immutable
set search_path = public, pg_temp
as $$
  values
    ('notification_title', 60, false),
    ('notification_body', 160, false),
    ('countdown_title', 60, false),
    ('countdown_subtitle', 120, true),
    ('intro_title', 60, false),
    ('intro_subtitle', 120, true),
    ('prize_description', 160, true),
    ('winner_headline', 40, true),
    ('congrats_message', 220, true),
    ('closing_message', 160, true)
$$;

-- null when valid, otherwise 'invalid_content'.
create or replace function public._giveaway_content_error(p_content jsonb)
returns text
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_key text;
  v_val jsonb;
  v_field record;
  v_text text;
begin
  if p_content is null or jsonb_typeof(p_content) <> 'object' then
    return 'invalid_content';
  end if;
  for v_key, v_val in select * from jsonb_each(p_content) loop
    select * into v_field from public._giveaway_content_fields() f where f.field_key = v_key;
    if not found or jsonb_typeof(v_val) <> 'object' then
      return 'invalid_content';
    end if;
    if exists (select 1 from jsonb_object_keys(v_val) k where k not in ('text', 'hidden')) then
      return 'invalid_content';
    end if;
    if v_val ? 'hidden' and jsonb_typeof(v_val -> 'hidden') <> 'boolean' then
      return 'invalid_content';
    end if;
    if coalesce((v_val ->> 'hidden')::boolean, false) and not v_field.hideable then
      return 'invalid_content';
    end if;
    if v_val ? 'text' and jsonb_typeof(v_val -> 'text') not in ('string', 'null') then
      return 'invalid_content';
    end if;
    v_text := v_val ->> 'text';
    if v_text is not null and (char_length(btrim(v_text)) = 0 or char_length(btrim(v_text)) > v_field.max_len) then
      return 'invalid_content';
    end if;
  end loop;
  return null;
end;
$$;

-- Entry list check, before anything is written: null when valid, otherwise the reason.
create or replace function public._giveaway_participants_error(p_participants jsonb)
returns text
language plpgsql
immutable
set search_path = public, pg_temp
as $$
begin
  if p_participants is null or jsonb_typeof(p_participants) <> 'array' then
    return 'invalid_participants';
  end if;
  if jsonb_array_length(p_participants) > 1000 then
    return 'too_many_participants';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_participants) e
    where jsonb_typeof(e) <> 'object'
       or coalesce(jsonb_typeof(e -> 'name'), '') <> 'string'
       or char_length(btrim(e ->> 'name')) not between 1 and 80
       or (e ? 'tag' and jsonb_typeof(e -> 'tag') not in ('string', 'null'))
       or (nullif(btrim(e ->> 'tag'), '') is not null and char_length(btrim(e ->> 'tag')) > 40)
  ) then
    return 'invalid_participants';
  end if;
  -- Two entries with the same name need different tags; the same name and tag twice is a duplicate.
  if exists (
    select 1 from jsonb_array_elements(p_participants) e
    group by public._giveaway_name_key(e ->> 'name'), public._giveaway_name_key(e ->> 'tag')
    having count(*) > 1
  ) then
    return 'duplicate_participant';
  end if;
  return null;
end;
$$;

-- Replaces the entry list (already validated by _giveaway_participants_error).
create or replace function public._giveaway_replace_participants(p_giveaway_id uuid, p_participants jsonb)
returns void
language sql
set search_path = public, pg_temp
as $$
  delete from public.giveaway_participants where giveaway_id = p_giveaway_id;
  insert into public.giveaway_participants (giveaway_id, display_name, tag, position)
  select p_giveaway_id, btrim(e ->> 'name'), nullif(btrim(e ->> 'tag'), ''), (o - 1)::int
  from jsonb_array_elements(p_participants) with ordinality as t(e, o);
$$;

create or replace function public._giveaway_draw_json(p_draw public.giveaway_draws, p_already_drawn boolean)
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'ok', true,
    'already_drawn', p_already_drawn,
    'draw', jsonb_build_object(
      'giveaway_id', p_draw.giveaway_id,
      'entries', p_draw.entries,
      'entries_count', p_draw.entries_count,
      'entries_sha256', p_draw.entries_sha256,
      'winner_index', p_draw.winner_index,
      'winner_participant_id', p_draw.winner_participant_id,
      'winner_name', p_draw.winner_name,
      'winner_tag', p_draw.winner_tag,
      'reel_seed', p_draw.reel_seed,
      'drawn_by', p_draw.drawn_by,
      'drawn_at', p_draw.drawn_at
    )
  );
$$;

-- ---------------------------------------------------------------------------
-- 4. Manager RPCs
-- ---------------------------------------------------------------------------

create or replace function public.giveaway_server_now()
returns timestamptz
language sql
stable
set search_path = public, pg_temp
as $$
  select now();
$$;

comment on function public.giveaway_server_now() is
  'Server clock for giveaway countdowns, so a wrong phone clock cannot shift them.';

-- Create (p_id null) or update a scheduled giveaway, replacing its entries. After the draw only the presentation copy
-- can change (giveaway_update_content); title, prize, entries and schedule are part of the result.
create or replace function public.giveaway_save(
  p_id uuid,
  p_expected_version int,
  p_title text,
  p_prize text,
  p_language text,
  p_content jsonb,
  p_scheduled_at timestamptz,
  p_participants jsonb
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
     or coalesce(p_language, '') not in ('he', 'en') then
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
    insert into public.giveaways (title, prize, language, content, scheduled_at, created_by, updated_by)
    values (btrim(p_title), btrim(p_prize), p_language, coalesce(p_content, '{}'::jsonb), p_scheduled_at, v_uid, v_uid)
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

comment on function public.giveaway_save(uuid, int, text, text, text, jsonb, timestamptz, jsonb) is
  'Manager-only. Creates a giveaway (p_id null) or updates a scheduled one with an optimistic version check, replacing '
  'its entries atomically. Changing the time clears due_notified_at so the new time is announced.';

-- Presentation language and copy, any status: fixing a typo and replaying the original draw changes no result.
create or replace function public.giveaway_update_content(p_id uuid, p_expected_version int, p_language text, p_content jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_g public.giveaways;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_authenticated');
  end if;
  if not public.is_manager(v_uid) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if coalesce(p_language, '') not in ('he', 'en') then
    return jsonb_build_object('ok', false, 'error', 'invalid_details');
  end if;
  if public._giveaway_content_error(coalesce(p_content, '{}'::jsonb)) is not null then
    return jsonb_build_object('ok', false, 'error', 'invalid_content');
  end if;
  select * into v_g from public.giveaways where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if p_expected_version is distinct from v_g.version then
    return jsonb_build_object('ok', false, 'error', 'version_conflict');
  end if;
  update public.giveaways
  set language = p_language, content = coalesce(p_content, '{}'::jsonb), version = version + 1, updated_by = v_uid, updated_at = now()
  where id = p_id;
  return jsonb_build_object('ok', true, 'id', p_id, 'version', v_g.version + 1);
end;
$$;

-- Reschedule (or make available now with null) without resending the whole giveaway.
create or replace function public.giveaway_reschedule(p_id uuid, p_scheduled_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_g public.giveaways;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_authenticated');
  end if;
  if not public.is_manager(v_uid) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  select * into v_g from public.giveaways where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if v_g.status <> 'scheduled' then
    return jsonb_build_object('ok', false, 'error', 'not_editable');
  end if;
  update public.giveaways
  set scheduled_at = p_scheduled_at,
      due_notified_at = case when p_scheduled_at is distinct from v_g.scheduled_at then null else due_notified_at end,
      version = version + 1, updated_by = v_uid, updated_at = now()
  where id = p_id;
  return jsonb_build_object('ok', true, 'id', p_id, 'version', v_g.version + 1);
end;
$$;

-- Cancel an upcoming giveaway, or restore a cancelled one to scheduled.
create or replace function public.giveaway_set_cancelled(p_id uuid, p_cancelled boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_g public.giveaways;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_authenticated');
  end if;
  if not public.is_manager(v_uid) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  select * into v_g from public.giveaways where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if v_g.status = 'completed' then
    return jsonb_build_object('ok', false, 'error', 'already_drawn');
  end if;
  if coalesce(p_cancelled, true) then
    update public.giveaways
    set status = 'cancelled', cancelled_by = v_uid, cancelled_at = now(), version = version + 1, updated_by = v_uid, updated_at = now()
    where id = p_id and status = 'scheduled';
  else
    -- A restored giveaway whose time already passed is announced again only if its time moves.
    update public.giveaways
    set status = 'scheduled', cancelled_by = null, cancelled_at = null, version = version + 1, updated_by = v_uid, updated_at = now()
    where id = p_id and status = 'cancelled';
  end if;
  return jsonb_build_object('ok', true, 'id', p_id, 'status', (select status from public.giveaways where id = p_id));
end;
$$;

-- Permanent delete of any giveaway, completed ones included (owner decision D6). The draw goes with it.
create or replace function public.giveaway_delete(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_authenticated');
  end if;
  if not public.is_manager(v_uid) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  delete from public.giveaways where id = p_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'id', p_id);
end;
$$;

-- The draw. Idempotent: once a giveaway has a result, every call returns that same result.
create or replace function public.conduct_giveaway_draw(p_giveaway_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_g public.giveaways;
  v_draw public.giveaway_draws;
  v_entries jsonb;
  v_n int;
  v_idx int;
  v_winner jsonb;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_authenticated');
  end if;
  if not public.is_manager(v_uid) then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;

  -- Serialises concurrent draws of the same giveaway; the second caller sees the first one's result below.
  select * into v_g from public.giveaways where id = p_giveaway_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;

  select * into v_draw from public.giveaway_draws where giveaway_id = p_giveaway_id and prize_rank = 1;
  if found then
    return public._giveaway_draw_json(v_draw, true);
  end if;
  if v_g.status = 'cancelled' then
    return jsonb_build_object('ok', false, 'error', 'cancelled');
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.display_name, 'tag', p.tag) order by p.position, p.id), '[]'::jsonb)
  into v_entries
  from public.giveaway_participants p
  where p.giveaway_id = p_giveaway_id;
  v_n := jsonb_array_length(v_entries);
  if v_n < 2 then
    return jsonb_build_object('ok', false, 'error', 'not_enough_participants');
  end if;

  v_idx := public._giveaway_random_index(v_n);
  v_winner := v_entries -> v_idx;

  insert into public.giveaway_draws (
    giveaway_id, prize_rank, entries, entries_count, entries_sha256, winner_index,
    winner_participant_id, winner_name, winner_tag, reel_seed, drawn_by
  ) values (
    p_giveaway_id, 1, v_entries, v_n, encode(sha256(convert_to(v_entries::text, 'UTF8')), 'hex'), v_idx,
    (v_winner ->> 'id')::uuid, v_winner ->> 'name', v_winner ->> 'tag', public._giveaway_random_u32(), v_uid
  )
  returning * into v_draw;

  update public.giveaways
  set status = 'completed', completed_by = v_uid, completed_at = v_draw.drawn_at, version = version + 1
  where id = p_giveaway_id;

  return public._giveaway_draw_json(v_draw, false);
end;
$$;

comment on function public.conduct_giveaway_draw(uuid) is
  'Manager-only. Draws the winner once: locks the giveaway, returns an existing draw unchanged, freezes the entries and '
  'picks a uniformly random entry (pgcrypto CSPRNG + rejection sampling). Takes no winner input.';

-- ---------------------------------------------------------------------------
-- 5. "It's time" announcement (minute cron)
-- ---------------------------------------------------------------------------

-- Notification copy: the manager's text or the language default. {title}/{prize} are filled in. The defaults must
-- match DEFAULT_TEXT in mobile/src/lib/giveaways/content.ts (a Jest test compares them).
create or replace function public._giveaway_notification_text(p_g public.giveaways, p_key text)
returns text
language sql
stable
set search_path = public, pg_temp
as $$
  select replace(replace(
    coalesce(
      nullif(btrim(p_g.content -> p_key ->> 'text'), ''),
      case p_key
        when 'notification_title' then case p_g.language when 'he' then 'הגיע הזמן להגרלה' else 'It''s giveaway time' end
        else case p_g.language when 'he' then '{title}: ההגרלה מוכנה להתחלה.' else '{title} is ready to draw.' end
      end
    ), '{title}', p_g.title), '{prize}', p_g.prize);
$$;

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
    v_data := jsonb_build_object('kind', 'giveaway_due', 'giveaway_id', v_g.id::text, 'url', '/manager/giveaways/' || v_g.id::text);

    for r in
      select p.user_id, p.expo_push_token from public.profiles p
      where p.role = 'manager' and p.disabled_at is null
    loop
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
  'Minute cron. Marks each due scheduled giveaway once (due_notified_at) and pushes to every active manager. Reads '
  'live rows, so rescheduled, cancelled or deleted giveaways are never announced at their old time. Push failures '
  'never fail the job; the app shows the due state from data either way.';

-- ---------------------------------------------------------------------------
-- 6. Grants and cron
-- ---------------------------------------------------------------------------

revoke all on function public._giveaway_draws_guard() from public, anon, authenticated;
revoke all on function public._giveaway_random_index(int) from public, anon, authenticated;
revoke all on function public._giveaway_random_u32() from public, anon, authenticated;
revoke all on function public._giveaway_name_key(text) from public, anon, authenticated;
revoke all on function public._giveaway_content_fields() from public, anon, authenticated;
revoke all on function public._giveaway_content_error(jsonb) from public, anon, authenticated;
revoke all on function public._giveaway_participants_error(jsonb) from public, anon, authenticated;
revoke all on function public._giveaway_replace_participants(uuid, jsonb) from public, anon, authenticated;
revoke all on function public._giveaway_draw_json(public.giveaway_draws, boolean) from public, anon, authenticated;
revoke all on function public._giveaway_notification_text(public.giveaways, text) from public, anon, authenticated;
revoke all on function public._giveaways_announce_due() from public, anon, authenticated;

revoke all on function public.giveaway_server_now() from public, anon;
revoke all on function public.giveaway_save(uuid, int, text, text, text, jsonb, timestamptz, jsonb) from public, anon;
revoke all on function public.giveaway_update_content(uuid, int, text, jsonb) from public, anon;
revoke all on function public.giveaway_reschedule(uuid, timestamptz) from public, anon;
revoke all on function public.giveaway_set_cancelled(uuid, boolean) from public, anon;
revoke all on function public.giveaway_delete(uuid) from public, anon;
revoke all on function public.conduct_giveaway_draw(uuid) from public, anon;

grant execute on function public.giveaway_server_now() to authenticated;
grant execute on function public.giveaway_save(uuid, int, text, text, text, jsonb, timestamptz, jsonb) to authenticated;
grant execute on function public.giveaway_update_content(uuid, int, text, jsonb) to authenticated;
grant execute on function public.giveaway_reschedule(uuid, timestamptz) to authenticated;
grant execute on function public.giveaway_set_cancelled(uuid, boolean) to authenticated;
grant execute on function public.giveaway_delete(uuid) to authenticated;
grant execute on function public.conduct_giveaway_draw(uuid) to authenticated;

select cron.schedule('giveaways-announce-due', '* * * * *', 'select public._giveaways_announce_due();');
