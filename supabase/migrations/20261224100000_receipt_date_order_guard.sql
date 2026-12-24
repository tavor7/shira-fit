-- Receipt numbers must follow receipt dates: a new receipt may not be dated before a day that already has a receipt.
-- Cancelled receipts count, because they keep their number. Same day is allowed. No existing row is modified.
-- Enforced on insert, after the number counter row is locked, so concurrent issues cannot slip past each other.
-- Restores and service jobs (no auth.uid()) are not checked.

create or replace function public._guard_receipt_date_order()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_new date;
  v_latest date;
  v_number text;
begin
  if auth.uid() is null then
    return new;
  end if;

  v_new := coalesce(
    public._business_local_ts(new.source_type, new.source_id)::date,
    new.paid_at::date,
    (now() at time zone 'Asia/Jerusalem')::date
  );

  select x.day, x.document_number into v_latest, v_number
  from (
    select coalesce(
             public._business_local_ts(d.source_type, d.source_id)::date,
             d.paid_at::date,
             (d.created_at at time zone 'Asia/Jerusalem')::date
           ) as day,
           d.document_number
    from public.documents d
  ) x
  order by x.day desc, x.document_number desc
  limit 1;

  if v_new < v_latest then
    raise exception 'receipt_date_out_of_order'
      using errcode = 'P0001',
            detail = format('Receipt %s is dated %s; a new receipt cannot be dated %s.', v_number, v_latest, v_new);
  end if;
  return new;
end;
$function$;

revoke all on function public._guard_receipt_date_order() from public, anon, authenticated;

drop trigger if exists documents_date_order_guard on public.documents;
create trigger documents_date_order_guard
  before insert on public.documents
  for each row execute function public._guard_receipt_date_order();

-- The pre-issue check counts by the same rule as the guard: by day, cancelled receipts included.
create or replace function public.bulk_receipt_issue_preview(p_row_ids jsonb)
returns json
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_latest_ts timestamp;
  v_latest_number text;
  v_count int;
begin
  if v_uid is null then
    return json_build_object('ok', false, 'error', 'not_authenticated');
  end if;
  if not public.is_manager(v_uid) then
    return json_build_object('ok', false, 'error', 'forbidden');
  end if;
  if p_row_ids is null or jsonb_typeof(p_row_ids) <> 'array' then
    return json_build_object('ok', false, 'error', 'no_rows_selected');
  end if;

  select x.ts, x.document_number into v_latest_ts, v_latest_number
  from (
    select coalesce(
             public._business_local_ts(d.source_type, d.source_id),
             d.paid_at::timestamp,
             d.created_at at time zone 'Asia/Jerusalem'
           ) as ts,
           d.document_number
    from public.documents d
  ) x
  order by x.ts desc, x.document_number desc
  limit 1;

  select count(*) into v_count
  from jsonb_array_elements(p_row_ids) e
  where public._payment_row_business_local_ts(trim(both '"' from e.value::text))::date < v_latest_ts::date;

  return json_build_object(
    'ok', true,
    'predating_count', v_count,
    'latest_issued_number', v_latest_number,
    'latest_issued_business_at', v_latest_ts
  );
end;
$function$;
