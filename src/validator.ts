/**
 * Deterministic validation — tiers: critical (FAIL), soft (REVIEW), warnings (informational).
 * Line-item imperfections must not FAIL a receipt with correct vendor/total/date/currency.
 */

import { logger } from "./config.js";
import { assessOcrQuality } from "./ocr.js";
import { tryParseDate } from "./dateParsing.js";
import {
  amountAppearsInOcr,
  amountSupportedInOcr,
  textInOcr,
  vendorLooksLikeAddress,
  vendorMatchesOcr,
} from "./ocrGrounding.js";
import type { ExtractionEvidence, InvoiceExtraction, ValidationResult } from "./types.js";

export { amountAppearsInOcr } from "./ocrGrounding.js";

/** Maximum absolute monetary difference allowed before flagging a mismatch. */
export const MONETARY_TOLERANCE: number = 0.05;

/** Minimum OCR word count; below this threshold the document is likely illegible. */
export const OCR_MIN_WORD_COUNT: number = 10;

/** Earliest plausible invoice date (no invoice should predate this). */
export const DATE_EARLIEST_YEAR: number = 1990;

/** Accepted ISO 4217 currency codes. */
const KNOWN_CURRENCY_CODES = new Set([
  "USD",
  "EUR",
  "GBP",
  "INR",
  "JPY",
  "AUD",
  "CAD",
  "CHF",
  "CNY",
  "SGD",
  "AED",
  "SAR",
  "MXN",
  "BRL",
  "KRW",
  "THB",
]);

/** Recognised currency symbols. */
const KNOWN_CURRENCY_SYMBOLS = new Set([
  "$",
  "€",
  "£",
  "¥",
  "₹",
  "₩",
  "฿",
  "Fr",
]);

class MutableValidationResult {
  critical_issues: string[] = [];
  soft_issues: string[] = [];
  warnings: string[] = [];
  details: Record<string, unknown> = {};

  addCriticalIssue(code: string): void {
    if (!this.critical_issues.includes(code)) this.critical_issues.push(code);
  }

  addSoftIssue(code: string): void {
    if (!this.soft_issues.includes(code)) this.soft_issues.push(code);
  }

  addWarning(code: string): void {
    if (!this.warnings.includes(code)) this.warnings.push(code);
  }

  get passed(): boolean {
    return this.critical_issues.length === 0;
  }

  toResult(): ValidationResult {
    return {
      passed: this.passed,
      critical_issues: [...this.critical_issues],
      soft_issues: [...this.soft_issues],
      warnings: [...this.warnings],
      issues: [...this.critical_issues, ...this.soft_issues],
      details: { ...this.details },
    };
  }
}

export function checkRequiredFields(
  extraction: InvoiceExtraction,
  result: MutableValidationResult,
): void {
  if (!extraction.vendor_name || !extraction.vendor_name.trim()) {
    result.addCriticalIssue("missing_vendor_name");
  }
  if (extraction.total === null || extraction.total === undefined) {
    result.addCriticalIssue("missing_total");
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
 */
export function checkDate(
  extraction: InvoiceExtraction,
  result: MutableValidationResult,
): void {
  if (!extraction.date || !extraction.date.trim()) {
    result.addWarning("missing_date");
    logger.debug("Date field is absent or empty.");
    return;
  }

  const rawDate = extraction.date.trim();
  const parsed = tryParseDate(rawDate);

  if (!parsed) {
    result.addSoftIssue("invalid_date_format");
    result.details["date_raw"] = rawDate;
    return;
  }

  const year = parsed.getFullYear();
  const currentYear = new Date().getFullYear();

  if (year < DATE_EARLIEST_YEAR || year > currentYear + 1) {
    result.addSoftIssue("implausible_date");
    result.details["date_parsed"] = parsed.toISOString();
    result.details["date_year"] = year;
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
 */
export function checkCurrency(
  extraction: InvoiceExtraction,
  result: MutableValidationResult,
): void {
  if (!extraction.currency || !extraction.currency.trim()) {
    result.addWarning("missing_currency");
    logger.debug("Currency field is absent or empty.");
    return;
  }

  const currency = extraction.currency.trim();
  const isKnownCode = KNOWN_CURRENCY_CODES.has(currency.toUpperCase());
  const isKnownSymbol = KNOWN_CURRENCY_SYMBOLS.has(currency);
  const isIsoPattern = /^[A-Z]{2,4}$/i.test(currency);

  if (!isKnownCode && !isKnownSymbol && !isIsoPattern) {
    result.addSoftIssue("invalid_currency_format");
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
 */
export function checkLineItems(
  extraction: InvoiceExtraction,
  result: MutableValidationResult,
  tolerance: number = MONETARY_TOLERANCE,
): void {
  if (!extraction.line_items || extraction.line_items.length === 0) {
    result.addWarning("no_line_items");
    logger.debug("No line items found in extraction.");
    return;
  }

  const mismatchedRows: number[] = [];
  const incompleteRows: number[] = [];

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
          `reported total_price=${total_price}`,
      );
    }
  });

  if (mismatchedRows.length > 0) {
    result.addWarning("line_item_math_mismatch");
    result.details["line_item_mismatch_rows"] = mismatchedRows;
  }
  if (incompleteRows.length > 0) {
    result.addWarning("line_items_incomplete_fields");
    result.details["line_item_incomplete_rows"] = incompleteRows;
  }
}

/**
 * Validates that the sum of line item total_prices ≈ declared subtotal.
 */
export function checkSubtotal(
  extraction: InvoiceExtraction,
  result: MutableValidationResult,
  tolerance: number = MONETARY_TOLERANCE,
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

  const computedSum =
    Math.round(computableTotals.reduce((a, b) => a + b, 0) * 1_000_000) /
    1_000_000;
  result.details["computed_line_items_sum"] = computedSum;

  if (extraction.subtotal === null) {
    result.addWarning("missing_subtotal");
    logger.debug(
      "Subtotal field is absent; cannot cross-check against line items.",
    );
    return;
  }

  result.details["extracted_subtotal"] = extraction.subtotal;

  if (Math.abs(computedSum - extraction.subtotal) > tolerance) {
    result.addSoftIssue("subtotal_mismatch");
    logger.debug(
      `Subtotal mismatch: computed=${computedSum.toFixed(4)}, ` +
        `extracted=${extraction.subtotal}`,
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
 */
export function checkTotal(
  extraction: InvoiceExtraction,
  result: MutableValidationResult,
  tolerance: number = MONETARY_TOLERANCE,
  evidence: ExtractionEvidence | null = null,
): void {
  if (extraction.total === null) return; // Already flagged as missing_total

  const tax = extraction.tax ?? 0;
  if (extraction.tax === null) {
    result.addWarning("missing_tax");
    logger.debug("Tax field is absent; treating as zero for total validation.");
  }
  result.details["effective_tax"] = tax;

  if (extraction.subtotal !== null) {
    const expectedTotal =
      Math.round((extraction.subtotal + tax) * 1_000_000) / 1_000_000;
    result.details["expected_total"] = expectedTotal;
    result.details["extracted_total"] = extraction.total;

    if (Math.abs(expectedTotal - extraction.total) > tolerance) {
      if (evidence?.total?.verified_in_ocr) {
        result.addSoftIssue("total_mismatch");
      } else {
        result.addCriticalIssue("total_mismatch");
      }
      logger.debug(
        `Total mismatch: subtotal(${extraction.subtotal}) + ` +
          `tax(${tax}) = ${expectedTotal.toFixed(4)}, ` +
          `extracted total=${extraction.total}`,
      );
    }
  } else {
    // Fallback: check total against line item sum
    const computableTotals = (extraction.line_items ?? [])
      .map((item) => item.total_price)
      .filter((v): v is number => v !== null);

    if (computableTotals.length > 0) {
      const itemSum = computableTotals.reduce((a, b) => a + b, 0);
      const computedSum = Math.round((itemSum + tax) * 1_000_000) / 1_000_000;
      result.details["fallback_expected_total"] = computedSum;
      result.details["extracted_total"] = extraction.total;

      if (Math.abs(computedSum - extraction.total) > tolerance) {
        if (evidence?.total?.verified_in_ocr) {
          result.addSoftIssue("total_mismatch");
        } else {
          result.addCriticalIssue("total_mismatch");
        }
        logger.debug(
          `Total mismatch (fallback): ` +
            `line_items_sum + tax = ${computedSum.toFixed(4)}, ` +
            `extracted total=${extraction.total}`,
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
 */
export function checkOcrQuality(
  ocrText: string,
  result: MutableValidationResult,
  minWordCount: number = OCR_MIN_WORD_COUNT,
): void {
  if (!ocrText || !ocrText.trim()) {
    result.addCriticalIssue("empty_ocr_output");
    result.details["ocr_word_count"] = 0;
    result.details["ocr_quality_score"] = 0;
    result.details["ocr_quality_label"] = "POOR";
    logger.debug("OCR output is completely empty.");
    return;
  }

  const wordCount = ocrText.trim().split(/\s+/).length;
  result.details["ocr_word_count"] = wordCount;

  const quality = assessOcrQuality(ocrText);
  result.details["ocr_quality_score"] = quality.score;
  result.details["ocr_quality_label"] = quality.label;

  if (wordCount < minWordCount) {
    result.addSoftIssue("low_ocr_word_count");
    logger.debug(
      `OCR word count (${wordCount}) is below minimum threshold (${minWordCount}).`,
    );
  }
}

// OCR Cross-Reference Helpers

/** Extracts normalised monetary amounts from OCR text. */
function extractOcrAmounts(ocrText: string): number[] {
  const matches = ocrText.match(/\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+\.\d{2}/g) ?? [];
  const amounts: number[] = [];
  for (const m of matches) {
    const n = parseFloat(m.replace(/,/g, ""));
    if (!isNaN(n)) amounts.push(n);
  }
  return amounts;
}

/** Returns true when `needle` appears in OCR text (case-insensitive, whitespace-normalised). */
function textAppearsInOcrLocal(needle: string, ocrText: string): boolean {
  return textInOcr(needle, ocrText);
}

/** Detects currency codes and symbols present in OCR text. */
function extractOcrCurrencies(ocrText: string): Set<string> {
  const found = new Set<string>();
  const upper = ocrText.toUpperCase();

  for (const code of KNOWN_CURRENCY_CODES) {
    if (upper.includes(code)) found.add(code);
  }
  for (const sym of KNOWN_CURRENCY_SYMBOLS) {
    if (ocrText.includes(sym)) found.add(sym);
  }

  // Common regional codes not in the strict ISO set
  const regional = ocrText.match(/\b(RM|MYR|NT\$|HK\$|R\$)\b/gi) ?? [];
  for (const r of regional) found.add(r.toUpperCase());

  return found;
}

/** Normalises an extracted currency for comparison against OCR tokens. */
function normaliseCurrencyToken(currency: string): string[] {
  const trimmed = currency.trim();
  const upper = trimmed.toUpperCase();
  const variants = [trimmed, upper];
  if (upper === "MYR") variants.push("RM");
  if (trimmed === "RM") variants.push("MYR");
  return variants;
}

/**
 * Verifies that the extracted vendor name appears in the OCR text.
 */
export function checkTotalTaxFieldConfusion(
  extraction: InvoiceExtraction,
  result: MutableValidationResult,
  tolerance: number = MONETARY_TOLERANCE,
): void {
  if (extraction.total === null || extraction.tax === null) return;
  if (Math.abs(extraction.total - extraction.tax) <= tolerance) {
    result.addSoftIssue("total_equals_tax_field");
    result.details["total_equals_tax_value"] = extraction.total;
  }
}

export function checkVendorExistsInOCR(
  extraction: InvoiceExtraction,
  ocrText: string,
  result: MutableValidationResult,
  evidence: ExtractionEvidence | null = null,
): void {
  if (!extraction.vendor_name?.trim() || !ocrText.trim()) return;

  if (vendorLooksLikeAddress(extraction.vendor_name)) {
    result.addSoftIssue("vendor_likely_address");
    result.details["vendor_searched"] = extraction.vendor_name;
    return;
  }

  if (evidence?.vendor_name?.verified_in_ocr) return;

  if (!vendorMatchesOcr(extraction.vendor_name, ocrText)) {
    result.addSoftIssue("vendor_not_found_in_ocr");
    result.details["vendor_searched"] = extraction.vendor_name;
  }
}

/**
 * Verifies that the extracted total appears literally in the OCR text.
 */
export function checkTotalExistsInOCR(
  extraction: InvoiceExtraction,
  ocrText: string,
  result: MutableValidationResult,
  evidence: ExtractionEvidence | null = null,
): void {
  if (extraction.total === null || !ocrText.trim()) return;
  if (evidence?.total?.verified_in_ocr) return;

  if (!amountSupportedInOcr(extraction.total, ocrText)) {
    result.addCriticalIssue("total_not_found_in_ocr");
    result.details["total_searched"] = extraction.total;
  }
}

/**
 * Warns when the extracted date string is absent from the OCR text.
 */
export function checkDateExistsInOCR(
  extraction: InvoiceExtraction,
  ocrText: string,
  result: MutableValidationResult,
): void {
  if (!extraction.date?.trim() || !ocrText.trim()) return;

  if (!textAppearsInOcrLocal(extraction.date, ocrText)) {
    result.addWarning("date_not_found_in_ocr");
    result.details["date_searched"] = extraction.date;
    logger.debug(`Extracted date '${extraction.date}' not found in OCR text.`);
  }
}

/**
 * Warns when the extracted currency token is absent from the OCR text.
 */
export function checkCurrencyExistsInOCR(
  extraction: InvoiceExtraction,
  ocrText: string,
  result: MutableValidationResult,
): void {
  if (!extraction.currency?.trim() || !ocrText.trim()) return;

  const variants = normaliseCurrencyToken(extraction.currency);
  const found = variants.some((v) => textAppearsInOcrLocal(v, ocrText));

  if (!found) {
    result.addWarning("currency_not_found_in_ocr");
    result.details["currency_searched"] = extraction.currency;
    logger.debug(
      `Extracted currency '${extraction.currency}' not found in OCR text.`,
    );
  }
}

/**
 * Flags when the extracted total is not supported by any monetary amount in OCR.
 */
export function checkExtractedTotalSupported(
  extraction: InvoiceExtraction,
  ocrText: string,
  result: MutableValidationResult,
  tolerance: number = MONETARY_TOLERANCE,
): void {
  if (extraction.total === null || !ocrText.trim()) return;

  const ocrAmounts = extractOcrAmounts(ocrText);
  if (ocrAmounts.length === 0) return;

  const supported = ocrAmounts.some(
    (amt) =>
      Math.abs(amt - extraction.total!) <= tolerance ||
      (extraction.total! < 1000 &&
        Math.abs(amt - Math.round(extraction.total! * 100)) <= tolerance),
  );

  if (!supported) {
    result.addCriticalIssue("extracted_total_not_supported_by_document");
    result.details["extracted_total"] = extraction.total;
    result.details["ocr_amounts_sample"] = ocrAmounts.slice(0, 10);
    logger.debug(
      `Extracted total ${extraction.total} not supported by OCR amounts.`,
    );
  }
}

/**
 * Flags when the extracted currency contradicts currency found in OCR.
 */
export function checkCurrencyHallucination(
  extraction: InvoiceExtraction,
  ocrText: string,
  result: MutableValidationResult,
): void {
  if (!extraction.currency?.trim() || !ocrText.trim()) return;

  const ocrCurrencies = extractOcrCurrencies(ocrText);
  if (ocrCurrencies.size === 0) return;

  const extractedVariants = new Set(
    normaliseCurrencyToken(extraction.currency).map((v) => v.toUpperCase()),
  );

  const matchesOcr = [...ocrCurrencies].some((ocrCur) => {
    const ocrUpper = ocrCur.toUpperCase();
    return (
      extractedVariants.has(ocrUpper) ||
      extractedVariants.has(ocrCur) ||
      (ocrUpper === "RM" && extractedVariants.has("MYR")) ||
      (ocrUpper === "MYR" && extractedVariants.has("RM"))
    );
  });

  if (!matchesOcr) {
    result.addCriticalIssue("currency_hallucination");
    result.details["extracted_currency"] = extraction.currency;
    result.details["ocr_currencies"] = [...ocrCurrencies];
    logger.debug(
      `Currency hallucination: extracted='${extraction.currency}', ` +
        `OCR has ${[...ocrCurrencies].join(", ")}`,
    );
  }
}

// Public Orchestrator

export function validate(
  extraction: InvoiceExtraction,
  ocrText: string,
  fileName: string = "unknown",
  monetaryTolerance: number = MONETARY_TOLERANCE,
  ocrMinWordCount: number = OCR_MIN_WORD_COUNT,
  evidence: ExtractionEvidence | null = null,
): ValidationResult {
  const result = new MutableValidationResult();

  logger.info(`[${fileName}] Starting validation pass.`);

  checkOcrQuality(ocrText, result, ocrMinWordCount);
  checkRequiredFields(extraction, result);
  checkDate(extraction, result);
  checkCurrency(extraction, result);
  checkLineItems(extraction, result, monetaryTolerance);
  checkSubtotal(extraction, result, monetaryTolerance);
  checkTotal(extraction, result, monetaryTolerance, evidence);
  checkTotalTaxFieldConfusion(extraction, result, monetaryTolerance);
  checkVendorExistsInOCR(extraction, ocrText, result, evidence);
  checkTotalExistsInOCR(extraction, ocrText, result, evidence);
  checkDateExistsInOCR(extraction, ocrText, result);
  checkCurrencyExistsInOCR(extraction, ocrText, result);
  checkExtractedTotalSupported(extraction, ocrText, result, monetaryTolerance);
  checkCurrencyHallucination(extraction, ocrText, result);

  const out = result.toResult();
  logger.info(
    `[${fileName}] Validation complete. ` +
      `passed=${out.passed} | ` +
      `critical=${JSON.stringify(out.critical_issues)} | ` +
      `soft=${JSON.stringify(out.soft_issues)} | ` +
      `warnings=${JSON.stringify(out.warnings)}`,
  );

  return out;
}
