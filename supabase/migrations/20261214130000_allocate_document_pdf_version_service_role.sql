-- Receipt PDFs have not been created since the PDF versioning rollout (last PDF: 2026-10-06).
--
-- generate-document-pdf checks that the caller is a manager itself, then calls allocate_document_pdf_version with its
-- service-role client. allocate_document_pdf_version required auth.uid(), which is null for the service role, so it
-- always answered not_authenticated, the function returned 500, and the app swallows PDF errors after issuing a receipt.
-- Every receipt issued since then has no PDF.
--
-- The service role (only Edge Functions hold it) may now allocate; app callers still have to be managers.

create or replace function public.allocate_document_pdf_version(p_document_id uuid)
returns json
language plpgsql security definer set search_path = public, archive
as $$
declare
  v_doc public.documents%rowtype;
  v_next_version integer;
  v_path text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    if auth.uid() is null then return json_build_object('ok', false, 'error', 'not_authenticated'); end if;
    if not public.is_manager(auth.uid()) then return json_build_object('ok', false, 'error', 'forbidden'); end if;
  end if;

  select * into v_doc from public.documents where id = p_document_id for update;
  if not found then return json_build_object('ok', false, 'error', 'not_found'); end if;

  v_next_version := coalesce((select max(pdf_version) from archive.document_pdf_versions where document_id = p_document_id), 0) + 1;
  v_path := case when v_next_version = 1
    then 'documents/' || p_document_id::text || '/' || v_doc.document_number || '.pdf'
    else 'documents/' || p_document_id::text || '/' || v_doc.document_number || '-v' || v_next_version || '.pdf'
  end;

  return json_build_object('ok', true, 'document_id', p_document_id, 'next_version', v_next_version, 'next_pdf_path', v_path);
end;
$$;

revoke execute on function public.allocate_document_pdf_version(uuid) from public, anon;
grant execute on function public.allocate_document_pdf_version(uuid) to authenticated, service_role;
