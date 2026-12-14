import { supabase } from "./supabase";
import type { DocumentPaymentMethodKey } from "./documentPaymentMethod";
import type { DocumentServiceTypeKey } from "./documentServiceTypes";
import { displayMoney } from "./displayFormat";

export type ReceiptSettings = {
  id: string;
  business_id: string;
  business_name: string;
  address: string;
  phone: string;
  email: string;
  accountant_email: string;
  digital_receipts_enabled: boolean;
  vat_rate: number;
  vat_enabled: boolean;
  document_prefix: string;
  next_document_number: number;
  staff_can_cancel_documents: boolean;
  is_operational: boolean;
  request_address_from_existing_users: boolean;
  request_consent_from_existing_users: boolean;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type DocumentStatus = "ACTIVE" | "CANCELLED" | "NEEDS_PAYMENT_METHOD";
export type DocumentSourceType = "account_payment" | "session_payment" | "cancellation_penalty" | "manual";

export type DocumentCustomerType = "regular" | "manual" | "family";

export type DocumentRow = {
  id: string;
  document_number: string;
  customer_id: string;
  customer_profile_user_id?: string | null;
  customer_manual_participant_id?: string | null;
  customer_type?: DocumentCustomerType | null;
  gross_amount: number;
  net_amount: number;
  vat_amount: number;
  vat_rate: number;
  currency: string;
  payment_method: DocumentPaymentMethodKey | null;
  service_type: DocumentServiceTypeKey;
  service_description: string | null;
  notes: string | null;
  status: DocumentStatus;
  pdf_url: string | null;
  signature_hash: string | null;
  created_at: string;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  customer_name: string;
  customer_email: string | null;
  customer_phone: string | null;
  customer_address?: string;
  customer_zip_code?: string;
  business_name: string;
  sent_at: string | null;
  delivery_status: string | null;
  recipient_email: string | null;
  send_count: number;
  source_type: DocumentSourceType | null;
  source_id: string | null;
  /** When the underlying payment actually happened (falls back to created_at for manual-source documents). */
  paid_at: string;
};

export type DocumentReportRow = {
  document_number: string;
  created_at: string;
  paid_at: string;
  customer_name: string;
  gross_amount: number;
  net_amount: number;
  vat_amount: number;
  vat_rate: number;
  payment_method: DocumentPaymentMethodKey | null;
  service_type: DocumentServiceTypeKey;
  service_description: string | null;
  status: DocumentStatus;
};

export type RequiredConsent = {
  consent_type: string;
  version: number;
  title: string;
  body_text: string;
  title_en?: string | null;
  body_text_en?: string | null;
};

export type GoLiveGapType = "address" | "zip" | "consent";

export type GoLiveGapRow = {
  user_id: string;
  full_name: string;
  username: string | null;
  phone: string | null;
  email: string | null;
  role?: string | null;
  approval_status?: string | null;
  address: string | null;
  zip_code: string | null;
  consent_version: number | null;
};

export type GoLiveStats = {
  missing_address_count: number;
  missing_zip_count: number;
  missing_consent_count: number;
  current_consent_version: number;
};

type RpcOk<T> = { ok: true } & T;
type RpcErr = { ok: false; error: string };

function parseRpc<T extends Record<string, unknown>>(data: unknown): RpcOk<T> | RpcErr {
  const row = data as RpcOk<T> | RpcErr | null;
  if (!row || typeof row !== "object") return { ok: false, error: "invalid_response" };
  if (!row.ok) return { ok: false, error: (row as RpcErr).error ?? "unknown" };
  return row as RpcOk<T>;
}

/** supabase-js leaves the failed function's Response body unread on `error.context`; read it as text. */
async function readFunctionErrorMessage(error: unknown, fallback: string): Promise<string> {
  const context = (error as { context?: unknown } | null)?.context;
  if (context instanceof Response) {
    try {
      const text = await context.text();
      if (text) {
        try {
          const parsed = JSON.parse(text) as { error?: string };
          if (parsed?.error) return parsed.error;
        } catch {
          /* not JSON */
        }
        return text;
      }
    } catch {
      /* body already consumed or unreadable */
    }
  }
  const message = (error as { message?: string } | null)?.message;
  return message || fallback;
}

export async function fetchReceiptSettings(): Promise<ReceiptSettings | null> {
  const { data, error } = await supabase.rpc("get_receipt_settings");
  if (error) throw error;
  const parsed = parseRpc<{ settings: ReceiptSettings }>(data);
  if (!parsed.ok) return null;
  return parsed.settings;
}

export async function updateReceiptSettings(patch: Partial<{
  business_id: string;
  business_name: string;
  address: string;
  phone: string;
  email: string;
  accountant_email: string;
  digital_receipts_enabled: boolean;
  vat_rate: number;
  vat_enabled: boolean;
  document_prefix: string;
  staff_can_cancel_documents: boolean;
  is_operational: boolean;
  request_address_from_existing_users: boolean;
  request_consent_from_existing_users: boolean;
  next_document_number: number;
}>): Promise<ReceiptSettings> {
  const { data, error } = await supabase.rpc("update_receipt_settings", {
    p_business_id: patch.business_id ?? null,
    p_business_name: patch.business_name ?? null,
    p_address: patch.address ?? null,
    p_phone: patch.phone ?? null,
    p_email: patch.email ?? null,
    p_accountant_email: patch.accountant_email ?? null,
    p_digital_receipts_enabled: patch.digital_receipts_enabled ?? null,
    p_vat_rate: patch.vat_rate ?? null,
    p_vat_enabled: patch.vat_enabled ?? null,
    p_document_prefix: patch.document_prefix ?? null,
    p_staff_can_cancel_documents: patch.staff_can_cancel_documents ?? null,
    p_is_operational: patch.is_operational ?? null,
    p_request_address_from_existing_users: patch.request_address_from_existing_users ?? null,
    p_request_consent_from_existing_users: patch.request_consent_from_existing_users ?? null,
    p_next_document_number: patch.next_document_number ?? null,
  });
  if (error) throw error;
  const parsed = parseRpc<{ settings: ReceiptSettings }>(data);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.settings;
}

export async function createDocument(input: {
  gross_amount: number;
  service_type: DocumentServiceTypeKey;
  customer_name: string;
  customer_email?: string | null;
  customer_phone?: string | null;
  payment_method?: DocumentPaymentMethodKey | null;
  service_description?: string | null;
  notes?: string | null;
  profile_user_id?: string | null;
  manual_participant_id?: string | null;
  source_type?: DocumentSourceType;
  source_id?: string | null;
  source_payment_method?: string | null;
}): Promise<{ document_id: string; document_number: string; status: DocumentStatus; needs_pdf: boolean }> {
  const { data, error } = await supabase.rpc("create_document", {
    p_gross_amount: input.gross_amount,
    p_service_type: input.service_type,
    p_customer_name: input.customer_name,
    p_customer_email: input.customer_email ?? null,
    p_customer_phone: input.customer_phone ?? null,
    p_payment_method: input.payment_method ?? null,
    p_service_description: input.service_description ?? null,
    p_notes: input.notes ?? null,
    p_profile_user_id: input.profile_user_id ?? null,
    p_manual_participant_id: input.manual_participant_id ?? null,
    p_source_type: input.source_type ?? "manual",
    p_source_id: input.source_id ?? null,
    p_source_payment_method: input.source_payment_method ?? null,
  });
  if (error) throw error;
  const parsed = parseRpc<{
    document_id: string;
    document_number: string;
    status: DocumentStatus;
    needs_pdf: boolean;
  }>(data);
  if (!parsed.ok) throw new Error(parsed.error);
  return {
    document_id: parsed.document_id,
    document_number: parsed.document_number,
    status: parsed.status,
    needs_pdf: parsed.needs_pdf,
  };
}

export async function listDocuments(opts?: {
  date_start?: string | null;
  date_end?: string | null;
  status?: DocumentStatus | null;
  customer_type?: DocumentCustomerType | null;
  /** Payee filters run server-side, before limit/offset, so older matching documents are not paged away. */
  profile_user_id?: string | null;
  manual_participant_id?: string | null;
  limit?: number;
  offset?: number;
}): Promise<{ rows: DocumentRow[]; total: number }> {
  const { data, error } = await supabase.rpc("list_documents", {
    p_date_start: opts?.date_start ?? null,
    p_date_end: opts?.date_end ?? null,
    p_status: opts?.status ?? null,
    p_customer_type: opts?.customer_type ?? null,
    p_limit: opts?.limit ?? 200,
    p_offset: opts?.offset ?? 0,
    p_profile_user_id: opts?.profile_user_id ?? null,
    p_manual_participant_id: opts?.manual_participant_id ?? null,
  });
  if (error) throw error;
  const parsed = parseRpc<{ rows: DocumentRow[]; total: number }>(data);
  if (!parsed.ok) throw new Error(parsed.error);
  return { rows: parsed.rows ?? [], total: parsed.total ?? 0 };
}

export async function setDocumentPaymentMethod(
  documentId: string,
  method: DocumentPaymentMethodKey
): Promise<{ needs_pdf: boolean }> {
  const { data, error } = await supabase.rpc("set_document_payment_method", {
    p_document_id: documentId,
    p_payment_method: method,
  });
  if (error) throw error;
  const parsed = parseRpc<{ needs_pdf: boolean }>(data);
  if (!parsed.ok) throw new Error(parsed.error);
  return { needs_pdf: parsed.needs_pdf };
}

export async function cancelDocument(
  documentId: string,
  reason: string,
  revertPayment: boolean = true
): Promise<{ needsPdfReissue: boolean; paymentReverted: boolean }> {
  const { data, error } = await supabase.rpc("cancel_document", {
    p_document_id: documentId,
    p_reason: reason,
    p_revert_payment: revertPayment,
  });
  if (error) throw error;
  const parsed = parseRpc<{ needs_pdf_reissue?: boolean; payment_reverted?: boolean }>(data);
  if (!parsed.ok) throw new Error(parsed.error);
  return { needsPdfReissue: parsed.needs_pdf_reissue === true, paymentReverted: parsed.payment_reverted === true };
}

/** Testing-mode only: permanently deletes a receipt (row, audit events, PDF) — no copy kept. */
export async function deleteDocumentFull(documentId: string, deletePayment: boolean = false): Promise<void> {
  const { data, error } = await supabase.rpc("delete_document", {
    p_document_id: documentId,
    p_delete_payment: deletePayment,
  });
  if (error) throw error;
  const parsed = parseRpc<{ pdf_url?: string | null }>(data);
  if (!parsed.ok) throw new Error(parsed.error);
  if (parsed.pdf_url) {
    try {
      await supabase.storage.from("document-pdfs").remove([parsed.pdf_url]);
    } catch {
      /* storage cleanup is best-effort; the DB row is already gone */
    }
  }
}

export async function prepareDocumentPdfRegeneration(documentId: string): Promise<void> {
  const { data, error } = await supabase.rpc("prepare_document_pdf_regeneration", {
    p_document_id: documentId,
  });
  if (error) throw error;
  const parsed = parseRpc<Record<string, never>>(data);
  if (!parsed.ok) throw new Error(parsed.error);
}

export async function logDocumentEvent(
  documentId: string,
  action: string,
  metadata?: Record<string, unknown>
): Promise<void> {
  await supabase.rpc("log_document_event", {
    p_document_id: documentId,
    p_action: action,
    p_metadata: metadata ?? {},
  });
}

export async function fetchDocumentReport(
  dateStart?: string | null,
  dateEnd?: string | null
): Promise<DocumentReportRow[]> {
  const { data, error } = await supabase.rpc("document_report", {
    p_date_start: dateStart ?? null,
    p_date_end: dateEnd ?? null,
  });
  if (error) throw error;
  const parsed = parseRpc<{ rows: DocumentReportRow[] }>(data);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.rows ?? [];
}

export async function getDocumentPdfSignedUrl(pdfPath: string, cacheKey?: string | null): Promise<string> {
  const { data, error } = await supabase.storage.from("document-pdfs").createSignedUrl(pdfPath, 3600);
  if (error) throw error;
  if (!data?.signedUrl) throw new Error("signed_url_failed");
  const bust = encodeURIComponent(cacheKey ?? String(Date.now()));
  const sep = data.signedUrl.includes("?") ? "&" : "?";
  return `${data.signedUrl}${sep}cb=${bust}`;
}

export function documentPdfStoragePath(documentId: string, documentNumber: string): string {
  return `documents/${documentId}/${documentNumber}.pdf`;
}

export async function fetchDocumentCustomerEmail(documentId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("documents")
    .select("customer_email")
    .eq("id", documentId)
    .maybeSingle();
  if (error) throw error;
  return data?.customer_email?.trim() || null;
}

export async function autoGenerateDocumentPdfIfReady(
  documentId: string,
  status: DocumentStatus,
  opts?: { needsPdf?: boolean; allowOverwrite?: boolean }
): Promise<boolean | null> {
  if (status === "NEEDS_PAYMENT_METHOD") return null;
  if (opts?.needsPdf === false) return null;
  try {
    await invokeGenerateDocumentPdf(documentId, opts?.allowOverwrite ?? false);
    return true;
  } catch {
    /* PDF can be created later ("Create missing PDFs"); the caller reports the failure. */
    return false;
  }
}

export async function fetchGoLiveStats(): Promise<GoLiveStats> {
  const { data, error } = await supabase.rpc("get_receipt_go_live_stats");
  if (error) throw error;
  const parsed = parseRpc<GoLiveStats>(data);
  if (!parsed.ok) throw new Error(parsed.error);
  return {
    missing_address_count: parsed.missing_address_count ?? 0,
    missing_zip_count: parsed.missing_zip_count ?? 0,
    missing_consent_count: parsed.missing_consent_count ?? 0,
    current_consent_version: parsed.current_consent_version ?? 0,
  };
}

export async function listGoLiveGaps(gapType: GoLiveGapType): Promise<GoLiveGapRow[]> {
  const { data, error } = await supabase.rpc("list_receipt_go_live_gaps", { p_gap_type: gapType });
  if (error) throw error;
  const parsed = parseRpc<{ rows: GoLiveGapRow[] }>(data);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.rows ?? [];
}

export async function updateDocumentCustomerEmail(documentId: string, email: string): Promise<string | null> {
  const { data, error } = await supabase.rpc("update_document_customer_email", {
    p_document_id: documentId,
    p_email: email,
  });
  if (error) throw error;
  const parsed = parseRpc<{ customer_email: string | null }>(data);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.customer_email ?? null;
}

export async function invokeGenerateDocumentPdf(documentId: string, allowOverwrite = false): Promise<string | null> {
  const { data, error } = await supabase.functions.invoke("generate-document-pdf", {
    body: { document_id: documentId, allow_overwrite: allowOverwrite },
  });
  const row = (data ?? null) as { ok?: boolean; error?: string; signature_hash?: string } | null;
  if (error) {
    const msg = row?.error || (await readFunctionErrorMessage(error, "pdf_generation_failed"));
    throw new Error(msg.trim() || "pdf_generation_failed");
  }
  if (!row?.ok) throw new Error(row?.error ?? "pdf_generation_failed");
  return row.signature_hash ?? null;
}

export type SendDocumentsEmailResult = {
  emails_sent: number;
  documents_sent: number;
  skipped_no_email?: number;
};

export async function invokeSendDocumentEmail(documentId: string, recipientEmail: string): Promise<void> {
  const { data, error } = await supabase.functions.invoke("send-document-email", {
    body: { document_id: documentId, recipient_email: recipientEmail },
  });
  if (error) throw error;
  const row = data as { ok?: boolean; error?: string };
  if (!row?.ok) throw new Error(row?.error ?? "email_send_failed");
}

export async function invokeSendDocumentsEmail(opts: {
  documentIds: string[];
  mode: "accountant" | "customers";
  recipientEmail?: string;
}): Promise<SendDocumentsEmailResult> {
  const ids = opts.documentIds.filter(Boolean);
  if (ids.length === 0) return { emails_sent: 0, documents_sent: 0 };

  const body: Record<string, unknown> = { document_ids: ids };
  if (opts.mode === "customers") {
    body.mode = "customers";
  } else {
    if (!opts.recipientEmail?.trim()) throw new Error("missing_recipient");
    body.recipient_email = opts.recipientEmail.trim();
  }

  const { data, error } = await supabase.functions.invoke("send-document-email", { body });
  if (error) throw error;
  const row = data as {
    ok?: boolean;
    error?: string;
    emails_sent?: number;
    documents_sent?: number;
    skipped_no_email?: number;
  };
  if (!row?.ok) throw new Error(row?.error ?? "email_send_failed");
  return {
    emails_sent: row.emails_sent ?? 0,
    documents_sent: row.documents_sent ?? 0,
    skipped_no_email: row.skipped_no_email,
  };
}

export type MonthlySummaryRow = {
  id: string;
  period_start: string;
  period_end: string;
  document_count: number;
  active_count: number;
  cancelled_count: number;
  gross_total: number;
  net_total: number;
  vat_total: number;
  business_name: string;
  business_id: string;
  pdf_url: string | null;
  sent_at: string | null;
  sent_to: string | null;
  delivery_status: string | null;
  created_at: string;
};

export async function fetchMonthlySummaries(limit = 24): Promise<MonthlySummaryRow[]> {
  const { data, error } = await supabase.rpc("list_monthly_summaries", { p_limit: limit });
  if (error) throw error;
  const parsed = parseRpc<{ rows: MonthlySummaryRow[] }>(data);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.rows ?? [];
}

export async function invokeGenerateMonthlySummaryPdf(
  periodStart: string,
  periodEnd: string
): Promise<{ summaryId: string; pdfPath: string }> {
  const { data, error } = await supabase.functions.invoke("generate-monthly-summary-pdf", {
    body: { period_start: periodStart, period_end: periodEnd },
  });
  const row = (data ?? null) as { ok?: boolean; error?: string; summary_id?: string; pdf_path?: string } | null;
  if (error) {
    const msg = row?.error || (await readFunctionErrorMessage(error, "summary_generation_failed"));
    throw new Error(msg.trim() || "summary_generation_failed");
  }
  if (!row?.ok || !row.summary_id || !row.pdf_path) throw new Error(row?.error ?? "summary_generation_failed");
  return { summaryId: row.summary_id, pdfPath: row.pdf_path };
}

export async function invokeSendMonthlySummaryEmail(summaryId: string, recipientEmail: string): Promise<void> {
  const { data, error } = await supabase.functions.invoke("send-monthly-summary-email", {
    body: { summary_id: summaryId, recipient_email: recipientEmail },
  });
  if (error) throw error;
  const row = data as { ok?: boolean; error?: string };
  if (!row?.ok) throw new Error(row?.error ?? "email_send_failed");
}

export async function deleteMonthlySummaryReport(summaryId: string, pdfUrl: string | null): Promise<void> {
  const { data, error } = await supabase.rpc("delete_monthly_summary", { p_summary_id: summaryId });
  if (error) throw error;
  const parsed = parseRpc<Record<string, never>>(data);
  if (!parsed.ok) throw new Error(parsed.error);
  if (pdfUrl) {
    try {
      await supabase.storage.from("document-pdfs").remove([pdfUrl]);
    } catch {
      /* storage cleanup is best-effort; the DB row is already gone */
    }
  }
}

export async function getMonthlySummaryPdfSignedUrl(pdfPath: string): Promise<string> {
  const { data, error } = await supabase.storage.from("document-pdfs").createSignedUrl(pdfPath, 3600);
  if (error) throw error;
  if (!data?.signedUrl) throw new Error("signed_url_failed");
  return data.signedUrl;
}

export async function publishLegalDocument(
  // Server-side (publish_legal_document RPC) now rejects anything but electronic_receipts:
  // Terms/Privacy/Marketing full content lives in the app bundle (legalContent.ts) and must
  // ship as a migration + code deploy together, not through this ad-hoc manager-editable RPC.
  consentType: "electronic_receipts",
  title: string,
  bodyText: string
): Promise<number> {
  const { data, error } = await supabase.rpc("publish_legal_document", {
    p_consent_type: consentType,
    p_title: title,
    p_body_text: bodyText,
  });
  if (error) throw error;
  const parsed = parseRpc<{ version: number }>(data);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.version;
}

export function formatIls(amount: number | string | null | undefined): string {
  const n = typeof amount === "number" ? amount : Number.parseFloat(String(amount ?? "0"));
  return displayMoney(Number.isFinite(n) ? n : 0);
}

export function vatPercentLabel(rate: number): string {
  return `${Math.round(rate * 10000) / 100}%`;
}

export async function createDocumentWithPayment(input: {
  mode: "account";
  gross_amount: number;
  service_type: DocumentServiceTypeKey;
  payment_method: DocumentPaymentMethodKey;
  customer_name: string;
  customer_email?: string | null;
  customer_phone?: string | null;
  service_description?: string | null;
  notes?: string | null;
  profile_user_id?: string | null;
  manual_participant_id?: string | null;
  paid_at?: string | null;
}): Promise<{
  document_id: string;
  document_number: string;
  status: DocumentStatus;
  needs_pdf: boolean;
}> {
  const { data, error } = await supabase.rpc("create_document_with_payment", {
    p_mode: input.mode,
    p_gross_amount: input.gross_amount,
    p_service_type: input.service_type,
    p_payment_method: input.payment_method,
    p_customer_name: input.customer_name,
    p_customer_email: input.customer_email ?? null,
    p_customer_phone: input.customer_phone ?? null,
    p_service_description: input.service_description ?? null,
    p_notes: input.notes ?? null,
    p_profile_user_id: input.profile_user_id ?? null,
    p_manual_participant_id: input.manual_participant_id ?? null,
    p_session_id: null,
    p_paid_at: input.paid_at ?? null,
    p_record_payment: true,
  });
  if (error) throw new Error(error.message);
  const parsed = parseRpc<{
    document_id: string;
    document_number: string;
    status: DocumentStatus;
    needs_pdf: boolean;
  }>(data);
  if (!parsed.ok) throw new Error(parsed.error);
  return {
    document_id: parsed.document_id,
    document_number: parsed.document_number,
    status: parsed.status,
    needs_pdf: parsed.needs_pdf,
  };
}

