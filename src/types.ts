/** Shared types and enums. */

export enum ReviewStatus {
  PASS   = "PASS",
  REVIEW = "REVIEW",
  FAIL   = "FAIL",
}

export interface LineItem {
  description : string | null;
  quantity    : number | null;
  unit_price  : number | null;
  total_price : number | null;
}

export interface InvoiceExtraction {
  vendor_name : string | null;
  date        : string | null;
  line_items  : LineItem[];
  subtotal    : number | null;
  tax         : number | null;
  total       : number | null;
  currency    : string | null;
}

/**
 * Structured output of the validation pass.
 *
 * Severity tiers (business priority: vendor/total/date/currency before line items):
 * - critical_issues → FAIL
 * - soft_issues     → REVIEW
 * - warnings        → do not block PASS
 * - issues          → critical + soft (CSV backward compat)
 */
export interface ValidationResult {
  passed          : boolean;
  critical_issues : string[];
  soft_issues     : string[];
  warnings        : string[];
  issues          : string[];
  details         : Record<string, unknown>;
}

/** OCR quality tier for reviewer triage. */
export type OcrQualityLabel = "GOOD" | "MEDIUM" | "POOR";

/** Deterministic OCR text quality assessment. */
export interface OcrQualityAssessment {
  word_count : number;
  score      : number;
  label      : OcrQualityLabel;
}

/** Metadata returned alongside the extracted OCR text. */
export interface OcrMeta {
  file_path            : string;
  file_name            : string;
  file_type            : string;
  processing_time_sec  : number;
  page_count           : number;
  source               : string;
  success              : boolean;
  error_message        : string | null;
}

/** Return value of processDocument(). */
export interface OcrResult {
  text     : string;
  metadata : OcrMeta;
}

/** Return value of extractInvoice(). */
export interface ExtractionResult {
  extraction : InvoiceExtraction | null;
  error      : string | null;
  repairs    : string[];
}

/** Output of the calibrator module. */
export interface CalibrationResult {
  confidence     : number;
  status         : ReviewStatus;
  status_reasons : string[];
}

// Schema: Evidence & Regex Candidates

/** How a field value was chosen during multi-pass verification. */
export type EvidenceSource = "regex" | "llm" | "verified";

/** Audit trail for a single extracted field. */
export interface FieldEvidence {
  field           : string;
  value           : string | number | null;
  source          : EvidenceSource;
  matched_text    : string | null;
  confidence      : number;
  override_reason : string | null;
  verified_in_ocr : boolean;
}

/** Per-field evidence map attached to a verified extraction. */
export type ExtractionEvidence = Partial<
  Record<
    "vendor_name" | "date" | "total" | "subtotal" | "tax" | "currency",
    FieldEvidence
  >
>;

/** A value found in OCR text by a regex pattern. */
export interface RegexCandidate<T = string | number> {
  value       : T;
  matchedText : string;
  lineIndex   : number;
  confidence  : number;
  pattern     : string;
}

/** Regex-first candidates for key invoice fields. */
export interface RegexCandidates {
  totals     : RegexCandidate<number>[];
  dates      : RegexCandidate<string>[];
  vendors    : RegexCandidate<string>[];
  currencies : RegexCandidate<string>[];
}

/** Result of multi-pass verification (regex + LLM reconciliation). */
export interface VerificationResult {
  extraction : InvoiceExtraction;
  evidence   : ExtractionEvidence;
}

/** Ground-truth label for one document (used by evaluate.ts). */
export interface GroundTruthLabel {
  file_name       : string;
  vendor_name?    : string | null;
  date?           : string | null;
  total?          : number | null;
  expected_status?: ReviewStatus | null;
}

/** Per-document evaluation outcome. */
export interface EvalRecordResult {
  file_name      : string;
  vendor_match   : boolean | null;
  date_match     : boolean | null;
  total_match    : boolean | null;
  status_match   : boolean | null;
  predicted      : { vendor_name: string | null; date: string | null; total: number | null; status: ReviewStatus };
  expected       : Partial<GroundTruthLabel>;
}

/** Aggregate accuracy metrics from an evaluation run. */
export interface EvalMetrics {
  documents          : number;
  labeled_vendor     : number;
  labeled_date       : number;
  labeled_total      : number;
  labeled_status     : number;
  vendor_accuracy    : number;
  date_accuracy      : number;
  total_accuracy     : number;
  status_accuracy    : number;
  records            : EvalRecordResult[];
}

/** One model's scores from a benchmark run. */
export interface BenchmarkModelResult {
  model            : string;
  vendor_accuracy  : number;
  date_accuracy    : number;
  total_accuracy   : number;
  status_accuracy  : number;
  overall_accuracy : number;
  metrics          : EvalMetrics;
  elapsed_sec      : number;
}

/** Post-run extraction quality diagnostics. */
export interface ExtractionMetrics {
  documents_processed      : number;
  extraction_success_rate  : number;
  missing_vendor_count     : number;
  missing_total_count      : number;
  invalid_date_count       : number;
  currency_hallucination_count : number;
  total_mismatch_count     : number;
  pass_count               : number;
  review_count             : number;
  fail_count               : number;
}

export interface PipelineRecord {
  file_name  : string;
  file_path  : string;

  raw_text_preview  : string | null;
  ocr_success       : boolean;
  ocr_quality_score : number;
  ocr_quality_label : OcrQualityLabel;

  extraction         : InvoiceExtraction | null;
  extraction_success : boolean;
  extraction_error   : string | null;
  evidence           : ExtractionEvidence | null;

  validation_issues   : string[];
  validation_warnings : string[];
  ocr_word_count      : number;

  confidence     : number;      // 0.0 – 1.0
  status         : ReviewStatus;
  status_reasons : string[];
}
