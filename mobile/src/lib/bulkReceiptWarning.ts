import type { BulkReceiptIssuePreview } from "./pendingReceipts";

/**
 * Text for the block shown before a bulk issue, or null when the selection is fine.
 * A receipt cannot be dated before a day that already has one, so such a selection issues nothing.
 */
export function bulkPredatingBlockMessage(template: string, preview: BulkReceiptIssuePreview): string | null {
  if (preview.predating_count <= 0) return null;
  return template
    .replace("{n}", String(preview.predating_count))
    .replace("{number}", preview.latest_issued_number ?? "—");
}

export type BulkIssueStep = { kind: "issue" } | { kind: "outOfOrder"; message: string } | { kind: "blocked" };

/**
 * What happens after the pre-issue check: issue, refuse a selection older than an issued receipt, or issue nothing
 * because the check itself failed (it must succeed before anything is numbered).
 */
export function bulkIssueStep(template: string, check: { ok: true; preview: BulkReceiptIssuePreview } | { ok: false }): BulkIssueStep {
  if (!check.ok) return { kind: "blocked" };
  const message = bulkPredatingBlockMessage(template, check.preview);
  return message ? { kind: "outOfOrder", message } : { kind: "issue" };
}
