/**
 * src/calibrator.ts
 * ─────────────────
 * Deterministic confidence scoring and status assignment.
 *
 * Responsibilities
 * ────────────────
 * 1. Accept a ValidationResult from the validator.
 * 2. Compute a confidence score in [0.0, 1.0] using a deterministic formula.
 * 3. Assign a ReviewStatus (PASS / REVIEW / FAIL) based on the score.
 * 4. Generate human-readable status_reasons for the CSV reviewer.
 *
 * Confidence Formula
 * ──────────────────
 *   base       = 1.0
 *   per issue  = -0.20   (hard failures, e.g. math mismatch)
 *   per warning= -0.05   (soft signals, e.g. missing optional field)
 *   final      = clamp(base + penalties, 0.0, 1.0)
 *
 * Status Thresholds
 * ─────────────────
 *   confidence >= 0.80 → PASS
 *   confidence >= 0.50 → REVIEW
 *   confidence <  0.50 → FAIL
 *
 * No randomness. Same input always produces same output.
 */

import { ReviewStatus } from "./types.js";
import type { ValidationResult, CalibrationResult } from "./types.js";

// ─────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────

/** Confidence penalty for each hard failure (issue). */
const PENALTY_PER_ISSUE: number = 0.20;

/** Confidence penalty for each soft warning. */
const PENALTY_PER_WARNING: number = 0.05;

/** Minimum confidence to assign PASS status. */
const PASS_THRESHOLD: number = 0.80;

/** Minimum confidence to assign REVIEW status. */
const REVIEW_THRESHOLD: number = 0.50;

// ─────────────────────────────────────────────
// Internal Helpers
// ─────────────────────────────────────────────

/**
 * Clamps a number to the inclusive range [min, max].
 */
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Maps an issue or warning code to a human-readable explanation.
 * Used to populate `status_reasons` in the CSV.
 */
function describeCode(code: string): string {
  const descriptions: Record<string, string> = {
    // Issues (hard failures)
    missing_vendor_name       : "Vendor name is absent — document cannot be attributed.",
    missing_total             : "Total amount is absent — document has no financial value.",
    invalid_date_format       : "Date field could not be parsed by any known format.",
    implausible_date          : "Date year is outside the plausible range (1990 – current year + 1).",
    invalid_currency_format   : "Currency value does not match any known ISO code or symbol.",
    line_item_math_mismatch   : "One or more line items: quantity × unit_price ≠ total_price.",
    subtotal_mismatch         : "Sum of line item totals does not match declared subtotal.",
    total_mismatch            : "Subtotal + tax does not match declared total.",
    empty_ocr_output          : "OCR extracted no text — document may be blank or corrupted.",
    low_ocr_word_count        : "OCR word count below minimum threshold — document may be illegible.",
    // Warnings (soft signals)
    missing_date              : "Date field is absent (optional but expected).",
    missing_currency          : "Currency field is absent (optional but expected).",
    no_line_items             : "No line items were extracted.",
    line_items_incomplete_fields : "Some line items have missing quantity, unit_price, or total_price.",
    missing_subtotal          : "Subtotal field is absent.",
    cannot_verify_subtotal    : "Cannot verify subtotal — no line item total_prices available.",
    missing_tax               : "Tax field is absent; treated as zero for total validation.",
  };
  return descriptions[code] ?? code;
}

// ─────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────

/**
 * Computes a deterministic confidence score and assigns a review status.
 *
 * @param validationResult  Output of the validator.
 * @param fileName          Source filename for log context only.
 * @returns                 CalibrationResult { confidence, status, status_reasons }.
 */
export function calibrate(
  validationResult : ValidationResult,
  fileName         : string = "unknown",
): CalibrationResult {
  // ── Confidence computation ──────────────────────────────────────────────
  const issuePenalty   = validationResult.issues.length   * PENALTY_PER_ISSUE;
  const warningPenalty = validationResult.warnings.length * PENALTY_PER_WARNING;
  const raw            = 1.0 - issuePenalty - warningPenalty;
  const confidence     = parseFloat(clamp(raw, 0.0, 1.0).toFixed(4));

  // ── Status assignment ───────────────────────────────────────────────────
  let status: ReviewStatus;
  if (confidence >= PASS_THRESHOLD) {
    status = ReviewStatus.PASS;
  } else if (confidence >= REVIEW_THRESHOLD) {
    status = ReviewStatus.REVIEW;
  } else {
    status = ReviewStatus.FAIL;
  }

  // ── Human-readable reasons ──────────────────────────────────────────────
  const status_reasons: string[] = [
    ...validationResult.issues.map((code) => `[ISSUE] ${describeCode(code)}`),
    ...validationResult.warnings.map((code) => `[WARN] ${describeCode(code)}`),
  ];

  if (status_reasons.length === 0) {
    status_reasons.push("All validation checks passed.");
  }

  return { confidence, status, status_reasons };
}
