/**
 * src/validator.ts
 * ────────────────
 * Deterministic validation rules for extracted invoice data.
 *
 * Responsibilities
 * ────────────────
 * 1. Required field presence checks (vendor_name, total).
 * 2. Date format and value plausibility checks.
 * 3. Currency presence and format checks.
 * 4. Line item internal math (quantity × unit_price ≈ total_price).
 * 5. Subtotal cross-check (sum of line item totals ≈ subtotal).
 * 6. Total cross-check (subtotal + tax ≈ total).
 * 7. OCR quality checks (empty output, low word count).
 *
 * Design Principles
 * ─────────────────
 * - This module is PURE VALIDATION. It never computes confidence scores,
 *   never assigns PASS / REVIEW / FAIL, and never mutates the input object.
 * - All monetary comparisons use an absolute tolerance (default ±$0.05).
 * - Results split into: issues (hard failures) and warnings (soft signals).
 * - Every check function is independently callable for easy unit testing.
 *
 * TypeScript ↔ Python mapping
 * ───────────────────────────
 * check_required_fields() → checkRequiredFields()
 * check_date()            → checkDate()
 * check_currency()        → checkCurrency()
 * check_line_items()      → checkLineItems()
 * check_subtotal()        → checkSubtotal()
 * check_total()           → checkTotal()
 * check_ocr_quality()     → checkOcrQuality()
 * validate()              → validate()
 */

import { logger } from "./config.js";
import type { InvoiceExtraction, ValidationResult } from "./types.js";

// ─────────────────────────────────────────────────────────────────────────────
// Configurable Tolerance Constants
// ─────────────────────────────────────────────────────────────────────────────

/** Maximum absolute monetary difference allowed before flagging a mismatch. */
export const MONETARY_TOLERANCE: number = 0.05;

/** Minimum OCR word count; below this threshold the document is likely illegible. */
export const OCR_MIN_WORD_COUNT: number = 10;

/** Earliest plausible invoice date (no invoice should predate this). */
export const DATE_EARLIEST_YEAR: number = 1990;

/** Accepted ISO 4217 currency codes. */
const KNOWN_CURRENCY_CODES = new Set([
  "USD", "EUR", "GBP", "INR", "JPY", "AUD", "CAD", "CHF",
  "CNY", "SGD", "AED", "SAR", "MXN", "BRL", "KRW", "THB",
]);

/** Recognised currency symbols. */
const KNOWN_CURRENCY_SYMBOLS = new Set(["$", "€", "£", "¥", "₹", "₩", "฿", "Fr"]);

/**
 * Date format tokens tried in order during date parsing.
 * Each entry is { format, regex, parse } for lightweight matching.
 */
interface DatePattern {
  label  : string;
  regex  : RegExp;
  parse  : (m: RegExpMatchArray) => Date | null;
}

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
  january: 0, february: 1, march: 2, april: 3,
  june: 5, july: 6, august: 7, september: 8,
  october: 9, november: 10, december: 11,
};

const DATE_PATTERNS: DatePattern[] = [
  // 2024-03-15
  {
    label : "YYYY-MM-DD",
    regex : /^(\d{4})-(\d{2})-(\d{2})$/,
    parse : (m) => new Date(+m[1]!, +m[2]! - 1, +m[3]!),
  },
  // 15-03-2024
  {
    label : "DD-MM-YYYY",
    regex : /^(\d{2})-(\d{2})-(\d{4})$/,
    parse : (m) => new Date(+m[3]!, +m[2]! - 1, +m[1]!),
  },
  // 03/15/2024
  {
    label : "MM/DD/YYYY",
    regex : /^(\d{2})\/(\d{2})\/(\d{4})$/,
    parse : (m) => new Date(+m[3]!, +m[1]! - 1, +m[2]!),
  },
  // 15/03/2024
  {
    label : "DD/MM/YYYY",
    regex : /^(\d{2})\/(\d{2})\/(\d{4})$/,
    parse : (m) => new Date(+m[3]!, +m[2]! - 1, +m[1]!),
  },
  // 2024/03/15
  {
    label : "YYYY/MM/DD",
    regex : /^(\d{4})\/(\d{2})\/(\d{2})$/,
    parse : (m) => new Date(+m[1]!, +m[2]! - 1, +m[3]!),
  },
  // 15.03.2024
  {
    label : "DD.MM.YYYY",
    regex : /^(\d{2})\.(\d{2})\.(\d{4})$/,
    parse : (m) => new Date(+m[3]!, +m[2]! - 1, +m[1]!),
  },
  // 15 March 2024 | March 15, 2024 | Mar 15, 2024 | 15 Mar 2024
  {
    label : "text date",
    regex : /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$|^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/,
    parse : (m) => {
      let day: number, month: number, year: number;
      if (m[1] !== undefined) {
        // DD Month YYYY
        day   = +m[1]!;
        month = MONTHS[m[2]!.toLowerCase()] ?? -1;
        year  = +m[3]!;
      } else {
        // Month DD YYYY
        month = MONTHS[m[4]!.toLowerCase()] ?? -1;
        day   = +m[5]!;
        year  = +m[6]!;
      }
      return month === -1 ? null : new Date(year, month, day);
    },
  },
];

/**
 * Attempts to parse a date string using known patterns.
 * Returns a Date object on success, null if no pattern matched.
 */
function tryParseDate(raw: string): Date | null {
  for (const pat of DATE_PATTERNS) {
    const m = raw.match(pat.regex);
    if (m) {
      const d = pat.parse(m);
      if (d && !isNaN(d.getTime())) return d;
    }
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Mutable Result Builder
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Builds a mutable ValidationResult object with helper methods.
 * The returned object is then serialised to the read-only ValidationResult interface.
 */
class MutableValidationResult {
  passed   = true;
  issues   : string[] = [];
  warnings : string[] = [];
  details  : Record<string, unknown> = {};

  addIssue(code: string): void {
    this.passed = false;
    if (!this.issues.includes(code)) this.issues.push(code);
  }

  addWarning(code: string): void {
    if (!this.warnings.includes(code)) this.warnings.push(code);
  }

  toResult(): ValidationResult {
    return {
      passed   : this.passed,
      issues   : [...this.issues],
      warnings : [...this.warnings],
      details  : { ...this.details },
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Individual Check Functions
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Verifies that the two mandatory fields are present.
 * Mandatory: vendor_name, total.
 * Mirrors Python's `check_required_fields()`.
 */
export function checkRequiredFields(
  extraction : InvoiceExtraction,
  result     : MutableValidationResult,
): void {
  if (!extraction.vendor_name || !extraction.vendor_name.trim()) {
    result.addIssue("missing_vendor_name");
    logger.debug("Required field missing: vendor_name");
  }
  if (extraction.total === null || extraction.total === undefined) {
    result.addIssue("missing_total");
    logger.debug("Required field missing: total");
  }
}

/**
 * Validates the invoice date field.
 *
 * Checks:
 * 1. Presence — warns if the date field is absent.
 * 2. Parsability — tries known date format patterns.
 * 3. Plausibility — year must be >= DATE_EARLIEST_YEAR and <= current year + 1.
 *
 * Mirrors Python's `check_date()`.
 */
export function checkDate(
  extraction : InvoiceExtraction,
  result     : MutableValidationResult,
): void {
  if (!extraction.date || !extraction.date.trim()) {
    result.addWarning("missing_date");
    logger.debug("Date field is absent or empty.");
    return;
  }

  const rawDate = extraction.date.trim();
  const parsed  = tryParseDate(rawDate);

  if (!parsed) {
    result.addIssue("invalid_date_format");
    result.details["date_raw"] = rawDate;
    logger.debug(`Unrecognised date format: '${rawDate}'`);
    return;
  }

  const year        = parsed.getFullYear();
  const currentYear = new Date().getFullYear();

  if (year < DATE_EARLIEST_YEAR || year > currentYear + 1) {
    result.addIssue("implausible_date");
    result.details["date_parsed"] = parsed.toISOString();
    result.details["date_year"]   = year;
    logger.debug(`Implausible date year: ${year}`);
  } else {
    result.details["date_parsed"] = parsed.toISOString();
  }
}

/**
 * Validates the currency field.
 *
 * Checks:
 * 1. Presence — warns if absent.
 * 2. Format  — must match a known ISO 4217 code or recognised symbol.
 *
 * Mirrors Python's `check_currency()`.
 */
export function checkCurrency(
  extraction : InvoiceExtraction,
  result     : MutableValidationResult,
): void {
  if (!extraction.currency || !extraction.currency.trim()) {
    result.addWarning("missing_currency");
    logger.debug("Currency field is absent or empty.");
    return;
  }

  const currency       = extraction.currency.trim();
  const isKnownCode    = KNOWN_CURRENCY_CODES.has(currency.toUpperCase());
  const isKnownSymbol  = KNOWN_CURRENCY_SYMBOLS.has(currency);
  const isIsoPattern   = /^[A-Z]{2,4}$/i.test(currency);

  if (!isKnownCode && !isKnownSymbol && !isIsoPattern) {
    result.addIssue("invalid_currency_format");
    result.details["currency_raw"] = currency;
    logger.debug(`Unrecognised currency value: '${currency}'`);
  } else {
    result.details["currency_normalised"] =
      isKnownCode || isIsoPattern ? currency.toUpperCase() : currency;
  }
}

/**
 * Validates the internal arithmetic of each line item.
 * Rule: quantity × unit_price ≈ total_price (within `tolerance`).
 *
 * Skips lines where any of the three values are null — recorded as warnings.
 * Mirrors Python's `check_line_items()`.
 */
export function checkLineItems(
  extraction : InvoiceExtraction,
  result     : MutableValidationResult,
  tolerance  : number = MONETARY_TOLERANCE,
): void {
  if (!extraction.line_items || extraction.line_items.length === 0) {
    result.addWarning("no_line_items");
    logger.debug("No line items found in extraction.");
    return;
  }

  const mismatchedRows : number[] = [];
  const incompleteRows : number[] = [];

  extraction.line_items.forEach((item, idx) => {
    const rowNum = idx + 1;
    const { quantity, unit_price, total_price } = item;

    if (quantity === null || unit_price === null || total_price === null) {
      incompleteRows.push(rowNum);
      return;
    }

    const expected = Math.round(quantity * unit_price * 1_000_000) / 1_000_000;
    if (Math.abs(expected - total_price) > tolerance) {
      mismatchedRows.push(rowNum);
      logger.debug(
        `Line item ${rowNum} math mismatch: ` +
        `${quantity} × ${unit_price} = ${expected.toFixed(4)}, ` +
        `reported total_price=${total_price}`
      );
    }
  });

  if (mismatchedRows.length > 0) {
    result.addIssue("line_item_math_mismatch");
    result.details["line_item_mismatch_rows"] = mismatchedRows;
  }
  if (incompleteRows.length > 0) {
    result.addWarning("line_items_incomplete_fields");
    result.details["line_item_incomplete_rows"] = incompleteRows;
  }
}

/**
 * Validates that the sum of line item total_prices ≈ declared subtotal.
 * Mirrors Python's `check_subtotal()`.
 */
export function checkSubtotal(
  extraction : InvoiceExtraction,
  result     : MutableValidationResult,
  tolerance  : number = MONETARY_TOLERANCE,
): void {
  if (!extraction.line_items || extraction.line_items.length === 0) return;

  const computableTotals = extraction.line_items
    .map((item) => item.total_price)
    .filter((v): v is number => v !== null);

  if (computableTotals.length === 0) {
    result.addWarning("cannot_verify_subtotal");
    logger.debug("No line item total_prices available to verify subtotal.");
    return;
  }

  const computedSum = Math.round(computableTotals.reduce((a, b) => a + b, 0) * 1_000_000) / 1_000_000;
  result.details["computed_line_items_sum"] = computedSum;

  if (extraction.subtotal === null) {
    result.addWarning("missing_subtotal");
    logger.debug("Subtotal field is absent; cannot cross-check against line items.");
    return;
  }

  result.details["extracted_subtotal"] = extraction.subtotal;

  if (Math.abs(computedSum - extraction.subtotal) > tolerance) {
    result.addIssue("subtotal_mismatch");
    logger.debug(
      `Subtotal mismatch: computed=${computedSum.toFixed(4)}, ` +
      `extracted=${extraction.subtotal}`
    );
  }
}

/**
 * Validates that subtotal + tax ≈ total.
 *
 * Edge cases:
 * - tax is null / 0.0 → treated as zero-tax; checks subtotal === total.
 * - subtotal is null  → fallback: checks sum(line_items) + tax ≈ total.
 * - total is null     → skips (already caught by checkRequiredFields).
 *
 * Mirrors Python's `check_total()`.
 */
export function checkTotal(
  extraction : InvoiceExtraction,
  result     : MutableValidationResult,
  tolerance  : number = MONETARY_TOLERANCE,
): void {
  if (extraction.total === null) return;  // Already flagged as missing_total

  const tax = extraction.tax ?? 0;
  if (extraction.tax === null) {
    result.addWarning("missing_tax");
    logger.debug("Tax field is absent; treating as zero for total validation.");
  }
  result.details["effective_tax"] = tax;

  if (extraction.subtotal !== null) {
    const expectedTotal = Math.round((extraction.subtotal + tax) * 1_000_000) / 1_000_000;
    result.details["expected_total"]   = expectedTotal;
    result.details["extracted_total"]  = extraction.total;

    if (Math.abs(expectedTotal - extraction.total) > tolerance) {
      result.addIssue("total_mismatch");
      logger.debug(
        `Total mismatch: subtotal(${extraction.subtotal}) + ` +
        `tax(${tax}) = ${expectedTotal.toFixed(4)}, ` +
        `extracted total=${extraction.total}`
      );
    }
  } else {
    // Fallback: check total against line item sum
    const computableTotals = (extraction.line_items ?? [])
      .map((item) => item.total_price)
      .filter((v): v is number => v !== null);

    if (computableTotals.length > 0) {
      const itemSum     = computableTotals.reduce((a, b) => a + b, 0);
      const computedSum = Math.round((itemSum + tax) * 1_000_000) / 1_000_000;
      result.details["fallback_expected_total"] = computedSum;
      result.details["extracted_total"]         = extraction.total;

      if (Math.abs(computedSum - extraction.total) > tolerance) {
        result.addIssue("total_mismatch");
        logger.debug(
          `Total mismatch (fallback): ` +
          `line_items_sum + tax = ${computedSum.toFixed(4)}, ` +
          `extracted total=${extraction.total}`
        );
      }
    }
  }
}

/**
 * Assesses OCR output quality to detect illegible or empty documents.
 *
 * Checks:
 * 1. Empty output   → hard failure.
 * 2. Low word count → hard failure (below `minWordCount`).
 *
 * Mirrors Python's `check_ocr_quality()`.
 */
export function checkOcrQuality(
  ocrText      : string,
  result       : MutableValidationResult,
  minWordCount : number = OCR_MIN_WORD_COUNT,
): void {
  if (!ocrText || !ocrText.trim()) {
    result.addIssue("empty_ocr_output");
    result.details["ocr_word_count"] = 0;
    logger.debug("OCR output is completely empty.");
    return;
  }

  const wordCount = ocrText.trim().split(/\s+/).length;
  result.details["ocr_word_count"] = wordCount;

  if (wordCount < minWordCount) {
    result.addIssue("low_ocr_word_count");
    logger.debug(`OCR word count (${wordCount}) is below minimum threshold (${minWordCount}).`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Public Orchestrator
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Runs the complete deterministic validation suite against a single extraction.
 *
 * Executes all checks in dependency order:
 *   1. OCR quality.
 *   2. Required fields.
 *   3. Date format and plausibility.
 *   4. Currency presence and format.
 *   5. Line item internal arithmetic.
 *   6. Subtotal cross-check.
 *   7. Total cross-check.
 *
 * Mirrors Python's `validate()`.
 *
 * @param extraction         Validated InvoiceExtraction from the extractor.
 * @param ocrText            Raw OCR string for the same document.
 * @param fileName           Source filename for log context only.
 * @param monetaryTolerance  Absolute monetary delta tolerance for math checks.
 * @param ocrMinWordCount    Minimum word count to consider OCR output usable.
 * @returns                  Read-only ValidationResult.
 */
export function validate(
  extraction        : InvoiceExtraction,
  ocrText           : string,
  fileName          : string = "unknown",
  monetaryTolerance : number = MONETARY_TOLERANCE,
  ocrMinWordCount   : number = OCR_MIN_WORD_COUNT,
): ValidationResult {
  const result = new MutableValidationResult();

  logger.info(`[${fileName}] Starting validation pass.`);

  checkOcrQuality(ocrText, result, ocrMinWordCount);
  checkRequiredFields(extraction, result);
  checkDate(extraction, result);
  checkCurrency(extraction, result);
  checkLineItems(extraction, result, monetaryTolerance);
  checkSubtotal(extraction, result, monetaryTolerance);
  checkTotal(extraction, result, monetaryTolerance);

  logger.info(
    `[${fileName}] Validation complete. ` +
    `passed=${result.passed} | ` +
    `issues=${JSON.stringify(result.issues)} | ` +
    `warnings=${JSON.stringify(result.warnings)}`
  );

  return result.toResult();
}
