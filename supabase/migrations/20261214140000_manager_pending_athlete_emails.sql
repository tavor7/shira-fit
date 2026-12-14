-- The approval screen showed name, phone and username but not the sign-up email, so two sign-ups by the same person
-- (one with a mistyped email) looked identical. Managers can already read any user's email one at a time
-- (staff-user-email); this returns the emails of the athletes awaiting approval in one call.

create or replace function public.manager_pending_athlete_emails()
returns table (user_id uuid, email text)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  if auth.uid() is null or not public.is_manager(auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
    select p.user_id, u.email::text
    from public.profiles p
    join auth.users u on u.id = p.user_id
    where p.role = 'athlete' and p.approval_status = 'pending';
end;
$$;

revoke all on function public.manager_pending_athlete_emails() from public, anon;
grant execute on function public.manager_pending_athlete_emails() to authenticated;
