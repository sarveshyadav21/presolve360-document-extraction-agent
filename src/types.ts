/**
 * src/types.ts
 * ────────────
 * All TypeScript interfaces and enums for the document extraction pipeline.
 *
 * Schemas
 * ───────
 * - LineItem          : A single purchased item row from an invoice.
 * - InvoiceExtraction : Raw structured data returned by the LLM extractor.
 * - ValidationResult  : Output of the deterministic validator.
 * - PipelineRecord    : Final enriched record written to CSV.
 *
 * Design Principles
 * ─────────────────
 * - All optional fields are typed as `T | null` (explicit nullability).
 * - No runtime logic lives in this file — pure type declarations only.
 * - Monetary fields are `number | null` to handle absent values cleanly.
 * - ReviewStatus is a string enum so CSV serialisation is unambiguous.
 */

// ─────────────────────────────────────────────
// Enums
// ─────────────────────────────────────────────

/** Review priority assigned by the calibrator module. */
export enum ReviewStatus {
  PASS   = "PASS",
  REVIEW = "REVIEW",
  FAIL   = "FAIL",
}

// ─────────────────────────────────────────────
// Schema: LineItem
// ─────────────────────────────────────────────

/**
 * Represents a single line item on an invoice or receipt.
 * All monetary values are number | null.
 * The LLM is instructed to emit null for any field it cannot read
 * confidently — never a fabricated number.
 */
export interface LineItem {
  description : string | null;
  quantity    : number | null;
  unit_price  : number | null;
  total_price : number | null;
}

// ─────────────────────────────────────────────
// Schema: InvoiceExtraction
// ─────────────────────────────────────────────

/**
 * Structured output of the LLM extractor for a single document.
 * Populated entirely from the Ollama JSON response.
 * No validation logic lives here — all fields are nullable.
 */
export interface InvoiceExtraction {
  vendor_name : string | null;
  date        : string | null;
  line_items  : LineItem[];
  subtotal    : number | null;
  tax         : number | null;
  total       : number | null;
  currency    : string | null;
}

// ─────────────────────────────────────────────
// Schema: ValidationResult
// ─────────────────────────────────────────────

/**
 * Structured output of the full validation pass for a single document.
 *
 * - passed   : True only when issues list is empty.
 * - issues   : Hard failures — data integrity problems that must be reviewed.
 * - warnings : Soft signals — missing optional fields or borderline values.
 * - details  : Arbitrary key-value metadata from individual checks.
 */
export interface ValidationResult {
  passed   : boolean;
  issues   : string[];
  warnings : string[];
  details  : Record<string, unknown>;
}

// ─────────────────────────────────────────────
// Schema: OcrResult
// ─────────────────────────────────────────────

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

// ─────────────────────────────────────────────
// Schema: ExtractionResult
// ─────────────────────────────────────────────

/** Return value of extractInvoice(). */
export interface ExtractionResult {
  extraction : InvoiceExtraction | null;
  error      : string | null;
}

// ─────────────────────────────────────────────
// Schema: CalibrationResult
// ─────────────────────────────────────────────

/** Output of the calibrator module. */
export interface CalibrationResult {
  confidence     : number;
  status         : ReviewStatus;
  status_reasons : string[];
}

// ─────────────────────────────────────────────
// Schema: PipelineRecord
// ─────────────────────────────────────────────

/**
 * The fully enriched record produced after all pipeline stages complete.
 *
 * Stages that populate this object:
 *   - ocr layer   → file_name, file_path, raw_text_preview, ocr_success
 *   - extractor   → extraction, extraction_success, extraction_error
 *   - validator   → validation_flags
 *   - calibrator  → confidence, status, status_reasons
 *
 * This is the schema that exporter.ts flattens and writes to CSV.
 */
export interface PipelineRecord {
  // ── Identity ─────────────────────────────
  file_name  : string;
  file_path  : string;

  // ── OCR ──────────────────────────────────
  raw_text_preview : string | null;
  ocr_success      : boolean;

  // ── Extraction ───────────────────────────
  extraction         : InvoiceExtraction | null;
  extraction_success : boolean;
  extraction_error   : string | null;

  // ── Validation ───────────────────────────
  validation_flags : string[];

  // ── Calibration ──────────────────────────
  confidence     : number;      // 0.0 – 1.0
  status         : ReviewStatus;
  status_reasons : string[];
}
