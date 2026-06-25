/**
 * Multi-pass verification — reconciles LLM extraction with regex OCR anchors.
 * Override policy: keep LLM when OCR-grounded unless regex is substantially better.
 */

import { formatDateDdMmYyyy, isValidDateString } from "./dateParsing.js";
import { logger } from "./config.js";
import {
  CURRENCY_MIN_CONFIDENCE,
  currencyInMonetaryContext,
  getBestTotalCandidate,
  rankTotalCandidates,
} from "./regexExtract.js";
import { MONETARY_TOLERANCE } from "./validator.js";
import {
  amountAppearsInOcr,
  textInOcr,
  vendorLooksLikeAddress,
  vendorMatchesOcr,
} from "./ocrGrounding.js";
import type {
  ExtractionEvidence,
  FieldEvidence,
  InvoiceExtraction,
  RegexCandidate,
  RegexCandidates,
  VerificationResult,
} from "./types.js";

const REGEX_FILL_THRESHOLD = 0.72;
/** Regex must exceed LLM trust by this margin to override an OCR-verified LLM value. */
const REGEX_OVERRIDE_MARGIN = 0.12;
const VERIFIED_LLM_CONFIDENCE = 0.93;
const UNVERIFIED_LLM_CONFIDENCE = 0.4;

/** Patterns allowed for regex total override / null-LLM fill. */
const SAFE_TOTAL_OVERRIDE_PATTERNS = new Set([
  "grand_total",
  "total_inclusive",
  "amount_due",
  "net_total",
  "balance_due",
  "cash",
  "payable",
  "jumlah",
  "total",
]);

const STRONG_TOTAL_PATTERNS = new Set([
  "cash",
  "grand_total",
  "total_inclusive",
  "amount_due",
  "net_total",
  "balance_due",
  "payable",
  "jumlah",
]);

const PAYMENT_TOTAL_PATTERNS = new Set([
  "cash",
  "grand_total",
  "total_inclusive",
  "amount_due",
  "balance_due",
  "payable",
]);

function isSafeTotalOverride(pattern: string): boolean {
  return SAFE_TOTAL_OVERRIDE_PATTERNS.has(pattern);
}

function pickSafeTotalCandidate(
  candidates: RegexCandidate<number>[],
  ocrText: string,
): RegexCandidate<number> | null {
  const ranked = rankTotalCandidates(candidates);
  const safe = ranked.find((c) => isSafeTotalOverride(c.pattern));
  if (safe) return safe;
  const fallback = getBestTotalCandidate(ocrText);
  return fallback && isSafeTotalOverride(fallback.pattern) ? fallback : null;
}

/** Prefer regex anchor when LLM picked a different amount that merely appears elsewhere in OCR. */
function shouldPreferRegexOverVerifiedLlm(
  llmTotal: number,
  best: RegexCandidate<number>,
): boolean {
  if (!isSafeTotalOverride(best.pattern)) return false;
  if (amountsClose(llmTotal, best.value)) return false;
  if (best.confidence < REGEX_FILL_THRESHOLD) return false;

  if (STRONG_TOTAL_PATTERNS.has(best.pattern)) return true;

  if (best.pattern === "total") {
    const ratio = Math.max(llmTotal, best.value) / Math.min(llmTotal, best.value);
    if (ratio >= 10) return true;
  }

  return regexSubstantiallyBetter(best.confidence, VERIFIED_LLM_CONFIDENCE);
}

/**
 * OCR often drops the decimal point on payment totals (500 → 5.00).
 * Only applied on payment-line patterns when tax/net math supports the scaled value.
 */
function maybeCorrectOcrDecimalShift(
  amount: number,
  pattern: string,
  extraction: InvoiceExtraction,
): number {
  if (!PAYMENT_TOTAL_PATTERNS.has(pattern)) return amount;
  if (amount < 10 || !Number.isInteger(amount)) return amount;

  const scaled = Math.round((amount / 100) * 100) / 100;
  if (scaled < 0.01 || scaled > 9999) return amount;

  const tax = extraction.tax;
  if (tax !== null && tax > 0 && tax < amount / 5) {
    const gstInclusive = Math.round(tax * 1.06 * 100) / 100;
    if (amountsClose(gstInclusive, scaled)) return scaled;
    const taxAsGst = Math.round((tax + scaled) * 100) / 100;
    if (amountsClose(taxAsGst, scaled + tax)) return scaled;
  }

  return amount;
}

function finalizeTotalValue(
  value: number,
  pattern: string,
  extraction: InvoiceExtraction,
): number {
  return maybeCorrectOcrDecimalShift(value, pattern, extraction);
}

function amountsClose(a: number, b: number, tol = MONETARY_TOLERANCE): boolean {
  return Math.abs(a - b) <= tol;
}

function currenciesMatch(a: string, b: string): boolean {
  const norm = (c: string) => c.trim().toUpperCase();
  const na = norm(a);
  const nb = norm(b);
  if (na === nb) return true;
  if ((na === "RM" && nb === "MYR") || (na === "MYR" && nb === "RM")) return true;
  return false;
}

function buildEvidence(
  field: string,
  value: string | number | null,
  source: FieldEvidence["source"],
  matchedText: string | null,
  confidence: number,
  overrideReason: string | null,
  verifiedInOcr: boolean,
): FieldEvidence {
  return {
    field,
    value,
    source,
    matched_text: matchedText,
    confidence,
    override_reason: overrideReason,
    verified_in_ocr: verifiedInOcr,
  };
}

function regexSubstantiallyBetter(
  regexConfidence: number,
  llmConfidence: number,
): boolean {
  return regexConfidence >= llmConfidence + REGEX_OVERRIDE_MARGIN;
}

function applyTotalFinalization(
  value: number,
  extraction: InvoiceExtraction,
  best: RegexCandidate<number> | null,
  ocrText: string,
): number {
  if (
    best &&
    amountsClose(value, best.value) &&
    PAYMENT_TOTAL_PATTERNS.has(best.pattern)
  ) {
    return finalizeTotalValue(value, best.pattern, extraction);
  }
  if (
    /total\s*\w*inc\w*/i.test(ocrText) &&
    Number.isInteger(value) &&
    value >= 10
  ) {
    return finalizeTotalValue(value, "total_inclusive", extraction);
  }
  return value;
}

function verifyTotal(
  extraction: InvoiceExtraction,
  candidates: RegexCandidate<number>[],
  ocrText: string,
): FieldEvidence {
  const llmTotal = extraction.total;
  const best = pickSafeTotalCandidate(candidates, ocrText);

  if (llmTotal === null) {
    if (best && best.confidence >= REGEX_FILL_THRESHOLD) {
      const value = finalizeTotalValue(best.value, best.pattern, extraction);
      return buildEvidence(
        "total",
        value,
        "regex",
        best.matchedText,
        best.confidence,
        `LLM returned null; filled from regex ${best.pattern} match.`,
        true,
      );
    }
    return buildEvidence("total", null, "llm", null, 0, null, false);
  }

  const llmInOcr = amountAppearsInOcr(llmTotal, ocrText);

  // LLM total found in OCR — keep unless a safe regex anchor disagrees
  if (llmInOcr) {
    if (best && shouldPreferRegexOverVerifiedLlm(llmTotal, best)) {
      const value = finalizeTotalValue(best.value, best.pattern, extraction);
      return buildEvidence(
        "total",
        value,
        "regex",
        best.matchedText,
        best.confidence,
        `LLM total ${llmTotal} was replaced by regex total ${value} because regex ${best.pattern} is a stronger receipt-total anchor than the LLM value.`,
        true,
      );
    }
    const finalized = applyTotalFinalization(llmTotal, extraction, best, ocrText);
    const adjusted = finalized !== llmTotal;
    return buildEvidence(
      "total",
      finalized,
      adjusted ? "regex" : "verified",
      String(finalized),
      adjusted ? (best?.confidence ?? VERIFIED_LLM_CONFIDENCE) : VERIFIED_LLM_CONFIDENCE,
      adjusted
        ? `LLM total ${llmTotal} adjusted to ${finalized} after OCR decimal-shift correction on payment total.`
        : null,
      true,
    );
  }

  // LLM not in OCR — override only with confident safe-pattern regex anchor
  if (best && best.confidence >= REGEX_FILL_THRESHOLD) {
    const value = finalizeTotalValue(best.value, best.pattern, extraction);
    return buildEvidence(
      "total",
      value,
      "regex",
      best.matchedText,
      best.confidence,
      `LLM total ${llmTotal} was replaced by regex total ${value} because the regex value was found in OCR and the LLM value could not be verified.`,
      true,
    );
  }

  return buildEvidence(
    "total",
    llmTotal,
    "llm",
    null,
    UNVERIFIED_LLM_CONFIDENCE,
    null,
    false,
  );
}

function pickBestDateCandidate(
  candidates: RegexCandidate<string>[],
): RegexCandidate<string> | null {
  return (
    candidates.find(
      (c) => c.confidence >= REGEX_FILL_THRESHOLD && isValidDateString(c.value),
    ) ?? null
  );
}

function verifyDate(
  llmDate: string | null,
  candidates: RegexCandidate<string>[],
  ocrText: string,
): FieldEvidence {
  const best = pickBestDateCandidate(candidates);

  if (!llmDate?.trim()) {
    if (best) {
      const normalized = formatDateDdMmYyyy(best.value) ?? best.value;
      return buildEvidence(
        "date",
        normalized,
        "regex",
        best.matchedText,
        best.confidence,
        "LLM returned null; filled from regex date match (verbatim OCR).",
        textInOcr(best.matchedText, ocrText) || textInOcr(normalized, ocrText),
      );
    }
    return buildEvidence("date", null, "llm", null, 0, null, false);
  }

  const llmTrimmed = llmDate.trim();
  const llmParsed = formatDateDdMmYyyy(llmTrimmed);
  const llmInOcr = textInOcr(llmTrimmed, ocrText);

  if (llmInOcr && llmParsed) {
    return buildEvidence(
      "date",
      llmParsed,
      "verified",
      llmTrimmed,
      VERIFIED_LLM_CONFIDENCE,
      null,
      true,
    );
  }

  if (best) {
    const normalized = formatDateDdMmYyyy(best.value) ?? best.value;
    return buildEvidence(
      "date",
      normalized,
      "regex",
      best.matchedText,
      best.confidence,
      llmParsed
        ? `LLM date '${llmTrimmed}' normalised to '${normalized}'.`
        : `LLM date '${llmTrimmed}' was not parseable; replaced with OCR date '${normalized}'.`,
      textInOcr(best.matchedText, ocrText) || textInOcr(normalized, ocrText),
    );
  }

  return buildEvidence(
    "date",
    llmTrimmed,
    "llm",
    null,
    UNVERIFIED_LLM_CONFIDENCE,
    null,
    false,
  );
}

function verifyVendor(
  llmVendor: string | null,
  candidates: RegexCandidate<string>[],
  ocrText: string,
): FieldEvidence {
  const best = candidates[0] ?? null;

  if (!llmVendor?.trim()) {
    if (best && best.confidence >= REGEX_FILL_THRESHOLD) {
      const inOcr = vendorMatchesOcr(best.value, ocrText);
      return buildEvidence(
        "vendor_name",
        best.value,
        "regex",
        best.matchedText,
        best.confidence,
        "LLM returned null; filled from header regex candidate.",
        inOcr,
      );
    }
    return buildEvidence("vendor_name", null, "llm", null, 0, null, false);
  }

  const llmTrimmed = llmVendor.trim();
  const llmInOcr = vendorMatchesOcr(llmTrimmed, ocrText);
  const llmIsAddress = vendorLooksLikeAddress(llmTrimmed);

  if (llmInOcr && !llmIsAddress) {
    return buildEvidence(
      "vendor_name",
      llmTrimmed,
      "verified",
      llmTrimmed,
      VERIFIED_LLM_CONFIDENCE,
      null,
      true,
    );
  }

  if (llmIsAddress) {
    const nonAddress = candidates.find(
      (c) => c.confidence >= REGEX_FILL_THRESHOLD && !vendorLooksLikeAddress(c.value),
    );
    if (nonAddress && vendorMatchesOcr(nonAddress.value, ocrText)) {
      return buildEvidence(
        "vendor_name",
        nonAddress.value,
        "regex",
        nonAddress.matchedText,
        nonAddress.confidence,
        `LLM vendor looked like a street address; replaced with header candidate '${nonAddress.value}'.`,
        true,
      );
    }
    return buildEvidence(
      "vendor_name",
      llmTrimmed,
      "llm",
      null,
      UNVERIFIED_LLM_CONFIDENCE,
      "Extracted vendor appears to be a street address, not a business name.",
      false,
    );
  }

  if (
    best &&
    best.confidence >= REGEX_FILL_THRESHOLD &&
    vendorMatchesOcr(best.value, ocrText) &&
    regexSubstantiallyBetter(best.confidence, UNVERIFIED_LLM_CONFIDENCE)
  ) {
    return buildEvidence(
      "vendor_name",
      best.value,
      "regex",
      best.matchedText,
      best.confidence,
      `LLM vendor '${llmTrimmed}' not found in OCR; replaced with header candidate.`,
      true,
    );
  }

  return buildEvidence(
    "vendor_name",
    llmTrimmed,
    "llm",
    null,
    UNVERIFIED_LLM_CONFIDENCE,
    null,
    false,
  );
}

function isUnreliableCurrencySymbol(
  currency: string,
  matchedText: string | null,
  ocrText: string,
): boolean {
  if (currency !== "£" && currency !== "$" && currency !== "€") return false;
  if (matchedText && /[£$€]\d/.test(matchedText)) return true;
  if (/\b(RM|MYR)\b/i.test(ocrText)) return true;
  if (/\b(GST|SST)\b/i.test(ocrText) && !/\b(GBP|USD|EUR)\b/i.test(ocrText)) {
    return true;
  }
  return false;
}

function currencyVerifiedInOcr(
  currency: string,
  candidates: RegexCandidate<string>[],
  ocrText: string,
): boolean {
  if (!textInOcr(currency, ocrText)) return false;
  if (!currencyInMonetaryContext(currency, ocrText)) return false;
  return candidates.some((c) => currenciesMatch(c.value, currency));
}

function verifyCurrency(
  llmCurrency: string | null,
  candidates: RegexCandidate<string>[],
  ocrText: string,
): FieldEvidence {
  const best = candidates[0] ?? null;

  if (!llmCurrency?.trim()) {
    if (best && currencyInMonetaryContext(best.value, ocrText)) {
      return buildEvidence(
        "currency",
        best.value,
        "regex",
        best.matchedText,
        best.confidence,
        `LLM returned null; filled with '${best.value}' found in OCR near total, tax, or payment fields.`,
        true,
      );
    }
    if (/\b(GST|SST)\b/i.test(ocrText) && /\(\s*RM\s*\)|\bRM\b/i.test(ocrText)) {
      return buildEvidence(
        "currency",
        "RM",
        "regex",
        "RM",
        0.75,
        "LLM returned null; inferred RM from GST receipt context in OCR.",
        true,
      );
    }
    return buildEvidence("currency", null, "llm", null, 0, null, false);
  }

  const llmTrimmed = llmCurrency.trim();

  if (currencyVerifiedInOcr(llmTrimmed, candidates, ocrText)) {
    const match = candidates.find((c) => currenciesMatch(c.value, llmTrimmed));
    return buildEvidence(
      "currency",
      llmTrimmed,
      "verified",
      match?.matchedText ?? llmTrimmed,
      VERIFIED_LLM_CONFIDENCE,
      null,
      true,
    );
  }

  if (
    best &&
    best.confidence >= CURRENCY_MIN_CONFIDENCE &&
    currencyInMonetaryContext(best.value, ocrText) &&
    !isUnreliableCurrencySymbol(best.value, best.matchedText, ocrText)
  ) {
    return buildEvidence(
      "currency",
      best.value,
      "regex",
      best.matchedText,
      best.confidence,
      `LLM currency '${llmTrimmed}' could not be verified in OCR near monetary fields; replaced with '${best.value}' (matched: "${best.matchedText}").`,
      true,
    );
  }

  if (!currencyInMonetaryContext(llmTrimmed, ocrText)) {
    return buildEvidence(
      "currency",
      null,
      "regex",
      null,
      0,
      `LLM currency '${llmTrimmed}' not found in OCR near total, tax, or payment fields; rejected to avoid hallucination.`,
      false,
    );
  }

  return buildEvidence(
    "currency",
    llmTrimmed,
    "llm",
    null,
    UNVERIFIED_LLM_CONFIDENCE,
    null,
    false,
  );
}

/**
 * Reconciles LLM extraction with regex-first candidates.
 */
export function verifyExtraction(
  extraction: InvoiceExtraction,
  ocrText: string,
  candidates: RegexCandidates,
  fileName: string = "unknown",
): VerificationResult {
  const totalEv = verifyTotal(extraction, candidates.totals, ocrText);
  const dateEv = verifyDate(extraction.date, candidates.dates, ocrText);
  const vendorEv = verifyVendor(extraction.vendor_name, candidates.vendors, ocrText);
  const currencyEv = verifyCurrency(extraction.currency, candidates.currencies, ocrText);

  const evidence: ExtractionEvidence = {
    total: totalEv,
    date: dateEv,
    vendor_name: vendorEv,
    currency: currencyEv,
  };

  const verified: InvoiceExtraction = {
    ...extraction,
    total: typeof totalEv.value === "number" ? totalEv.value : extraction.total,
    date: typeof dateEv.value === "string" ? dateEv.value : extraction.date,
    vendor_name:
      typeof vendorEv.value === "string" ? vendorEv.value : extraction.vendor_name,
    currency:
      currencyEv.value === null
        ? null
        : typeof currencyEv.value === "string"
          ? currencyEv.value
          : extraction.currency,
  };

  const overrides = [totalEv, dateEv, vendorEv, currencyEv].filter((e) => e.override_reason);
  if (overrides.length > 0) {
    logger.info(
      `[${fileName}] Verification: ` +
        overrides
          .map(
            (e) =>
              `${e.field}=${e.value} (${e.source}, verified_in_ocr=${e.verified_in_ocr}) — ${e.override_reason}`,
          )
          .join(" | "),
    );
  }

  return { extraction: verified, evidence };
}
