/**
 * src/calibrator.ts
 * Deterministic confidence scoring and status assignment.
 *
 * Status rules:
 *   FAIL   — any critical issue
 *   REVIEW — soft issues present or confidence < 0.80
 *   PASS   — no critical or soft issues, confidence >= 0.80
 *
 * Warnings (line items, missing tax, etc.) do not block PASS.
 */

import { ReviewStatus } from "./types.js";
import type { ValidationResult, CalibrationResult } from "./types.js";

const CRITICAL_PENALTIES: Record<string, number> = {
  missing_vendor_name: 0.5,
  missing_total: 0.5,
  currency_hallucination: 0.35,
  extracted_total_not_supported_by_document: 0.35,
  empty_ocr_output: 0.6,
  total_not_found_in_ocr: 0.3,
  total_mismatch: 0.35,
};

const SOFT_PENALTIES: Record<string, number> = {
  invalid_date_format: 0.1,
  implausible_date: 0.1,
  invalid_currency_format: 0.08,
  vendor_not_found_in_ocr: 0.12,
  vendor_likely_address: 0.18,
  subtotal_mismatch: 0.15,
  total_mismatch: 0.15,
  total_equals_tax_field: 0.15,
  low_ocr_word_count: 0.2,
};

const WARNING_PENALTIES: Record<string, number> = {
  missing_tax: 0.02,
  missing_currency: 0.03,
  missing_date: 0.03,
  line_items_incomplete_fields: 0.03,
  line_item_math_mismatch: 0.04,
  cannot_verify_subtotal: 0.03,
  missing_subtotal: 0.05,
  no_line_items: 0.08,
  date_not_found_in_ocr: 0.03,
  currency_not_found_in_ocr: 0.03,
};

const PASS_CONFIDENCE_THRESHOLD = 0.8;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function describeCode(code: string): string {
  const descriptions: Record<string, string> = {
    missing_vendor_name: "Vendor name is absent — document cannot be attributed.",
    missing_total: "Total amount is absent — document has no financial value.",
    invalid_date_format: "Date field could not be parsed by any known format.",
    implausible_date: "Date year is outside the plausible range (1990 – current year + 1).",
    invalid_currency_format: "Currency value does not match any known ISO code or symbol.",
    line_item_math_mismatch: "One or more line items: quantity × unit_price ≠ total_price.",
    subtotal_mismatch: "Sum of line item totals does not match declared subtotal.",
    total_mismatch: "Subtotal + tax does not match declared total.",
    total_equals_tax_field:
      "Extracted total equals the tax field — likely confused with a GST net/tax table amount.",
    vendor_not_found_in_ocr: "Extracted vendor name was not found in the source document text.",
    vendor_likely_address:
      "Extracted vendor looks like a street address rather than a business name.",
    total_not_found_in_ocr: "Extracted total amount was not found in the source document text.",
    extracted_total_not_supported_by_document:
      "Extracted total does not match any monetary amount visible in the source document.",
    currency_hallucination: "Extracted currency was not found in the source document.",
    empty_ocr_output: "OCR extracted no text — document may be blank or corrupted.",
    low_ocr_word_count: "OCR word count below minimum threshold — document may be illegible.",
    missing_date: "Date field is absent (optional but expected).",
    missing_currency: "Currency field is absent (optional but expected).",
    date_not_found_in_ocr: "Extracted date was not found verbatim in the source document text.",
    currency_not_found_in_ocr: "Extracted currency was not found in the source document text.",
    no_line_items: "No line items were extracted.",
    line_items_incomplete_fields:
      "Some line items have missing quantity, unit_price, or total_price.",
    missing_subtotal: "Subtotal field is absent.",
    cannot_verify_subtotal:
      "Subtotal could not be independently verified because line item totals were incomplete.",
    missing_tax: "Tax field is absent; treated as zero for total validation.",
  };
  return descriptions[code] ?? code;
}

export function calibrate(
  validationResult: ValidationResult,
  _fileName: string = "unknown",
): CalibrationResult {
  const { critical_issues, soft_issues, warnings } = validationResult;

  const criticalPenalty = critical_issues.reduce(
    (sum, code) => sum + (CRITICAL_PENALTIES[code] ?? 0.25),
    0,
  );
  const softPenalty = soft_issues.reduce(
    (sum, code) => sum + (SOFT_PENALTIES[code] ?? 0.1),
    0,
  );
  const warningPenalty = warnings.reduce(
    (sum, code) => sum + (WARNING_PENALTIES[code] ?? 0.03),
    0,
  );

  const confidence = parseFloat(
    clamp(1.0 - criticalPenalty - softPenalty - warningPenalty, 0.0, 1.0).toFixed(4),
  );

  let status: ReviewStatus;
  if (critical_issues.length > 0) {
    status = ReviewStatus.FAIL;
  } else if (
    soft_issues.length > 0 ||
    confidence < PASS_CONFIDENCE_THRESHOLD
  ) {
    status = ReviewStatus.REVIEW;
  } else {
    status = ReviewStatus.PASS;
  }

  const status_reasons: string[] = [
    ...critical_issues.map((code) => `[CRITICAL] ${describeCode(code)}`),
    ...soft_issues.map((code) => `[SOFT] ${describeCode(code)}`),
    ...warnings.map((code) => `[WARN] ${describeCode(code)}`),
  ];

  if (status_reasons.length === 0) {
    status_reasons.push("All validation checks passed.");
  }

  return { confidence, status, status_reasons };
}
