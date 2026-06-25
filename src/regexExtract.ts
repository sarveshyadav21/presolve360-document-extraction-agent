/** Regex-first vendor/date/total/currency candidates from OCR text. */

import type { RegexCandidate, RegexCandidates } from "./types.js";
import { formatDateDdMmYyyy, isValidDateString, tryParseDate } from "./dateParsing.js";

const AMOUNT = String.raw`([\d]{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+\.\d{2})`;
const CUR = String.raw`(?:RM|MYR|USD|EUR|GBP|SGD|NT\$|HK\$|R\$|\$|€|£|¥|₹)`;

/**
 * Label priority — lower number = higher priority.
 * 1 GRAND TOTAL → 7 SUBTOTAL
 */
const TOTAL_LABEL_PRIORITY: Record<string, number> = {
  grand_total: 1,
  total_inclusive: 2,
  amount_due: 3,
  net_total: 4,
  balance_due: 5,
  cash: 6,
  total: 7,
  subtotal: 8,
  payable: 7,
  jumlah: 7,
  total_label_proximity: 7,
  bottom_region_amount: 9,
  amount_prefix_rm: 10,
  amount_suffix_rm: 10,
  gst_summary_total: 12,
};

/** Labelled total patterns — each maps to a priority tier. */
const TOTAL_PATTERNS: Array<{
  pattern: string;
  regex: RegExp;
  confidence: number;
}> = [
  {
    pattern: "grand_total",
    regex: new RegExp(String.raw`grand\s*total\s*[:.=]?\s*${CUR}?\s*${AMOUNT}`, "i"),
    confidence: 0.97,
  },
  {
    pattern: "amount_due",
    regex: new RegExp(String.raw`amount\s*due\s*[:.]?\s*${CUR}?\s*${AMOUNT}`, "i"),
    confidence: 0.96,
  },
  {
    pattern: "net_total",
    regex: new RegExp(String.raw`net\s*total\s*[:.=]?\s*${CUR}?\s*${AMOUNT}`, "i"),
    confidence: 0.96,
  },
  {
    pattern: "balance_due",
    regex: new RegExp(String.raw`balance\s*due\s*[:.]?\s*${CUR}?\s*${AMOUNT}`, "i"),
    confidence: 0.95,
  },
  {
    pattern: "cash",
    regex: new RegExp(String.raw`(?<!cashier\s)\bcash\s*[:.]?\s*${CUR}?\s*${AMOUNT}`, "i"),
    confidence: 0.94,
  },
  {
    pattern: "payable",
    regex: new RegExp(String.raw`payable\s*[:.]?\s*${CUR}?\s*${AMOUNT}`, "i"),
    confidence: 0.93,
  },
  {
    pattern: "jumlah",
    regex: new RegExp(String.raw`jumlah\s*[:.]?\s*${CUR}?\s*${AMOUNT}`, "i"),
    confidence: 0.92,
  },
  // Plain TOTAL (excludes sub-total and grand-total — those have dedicated patterns)
  {
    pattern: "total",
    regex: new RegExp(
      String.raw`(?<!sub\s)(?<!grand\s)(?:tot\w*|total)\s*[:.=]\s*${CUR}?\s*${AMOUNT}`,
      "i",
    ),
    confidence: 0.91,
  },
  {
    pattern: "total",
    regex: new RegExp(
      String.raw`(?<!sub\s)(?<!grand\s)\btotal\s+${AMOUNT}`,
      "i",
    ),
    confidence: 0.88,
  },
  {
    pattern: "subtotal",
    regex: new RegExp(String.raw`sub\s*[-.]?\s*total\s*[:.]?\s*${CUR}?\s*${AMOUNT}`, "i"),
    confidence: 0.75,
  },
];

const STRONG_TOTAL_LABEL =
  /grand\s*total|amount\s*due|balance\s*due|net\s*total|total\s*inclu|(?<!cashier\s)\bcash\b|payable|jumlah|(?<!sub\s)(?<!grand\s)\btotal\b/i;

const GST_SUMMARY_HEADER = /gst\s+summary|tax\s+summary|sst\s+summary|vat\s+summary/i;

function gstSummaryStartLine(lines: string[]): number {
  for (let i = 0; i < lines.length; i++) {
    if (GST_SUMMARY_HEADER.test(lines[i]!)) return i;
  }
  return lines.length;
}

function tagGstSummaryTotals(
  candidates: RegexCandidate<number>[],
  lines: string[],
): RegexCandidate<number>[] {
  const gstStart = gstSummaryStartLine(lines);
  return candidates.map((c) => {
    if (c.lineIndex < 0 || c.lineIndex < gstStart) return c;
    if (c.pattern === "cash" || c.pattern === "total_inclusive" || c.pattern === "grand_total") {
      return c;
    }
    return { ...c, pattern: "gst_summary_total", confidence: Math.min(c.confidence, 0.55) };
  });
}

const DATE_PATTERNS: Array<{ regex: RegExp; label: string; confidence: number }> = [
  {
    regex:
      /\b(\d{2}\/\d{2}\/\d{4}\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM))\b/i,
    label: "DD/MM/YYYY HH:mm:ss AM/PM",
    confidence: 0.96,
  },
  {
    regex: /\b(\d{2}\/\d{2}\/\d{4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)\b/,
    label: "DD/MM/YYYY",
    confidence: 0.92,
  },
  {
    regex: /\b(\d{2}\/\d{2}\/\d{2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)\b/,
    label: "DD/MM/YY",
    confidence: 0.9,
  },
  {
    regex:
      /\b(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?)?)\b/i,
    label: "DD MMM YY",
    confidence: 0.94,
  },
  {
    regex: /\b(\d{2}-\d{2}-\d{4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)\b/i,
    label: "DD-MM-YYYY",
    confidence: 0.9,
  },
  {
    regex: /\b(\d{2}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?)?\b/,
    label: "DD-MM-YY",
    confidence: 0.88,
  },
  {
    regex: /\b(\d{4}-\d{2}-\d{2})\b/,
    label: "YYYY-MM-DD",
    confidence: 0.9,
  },
  {
    regex: /\b(\d{2}\.\d{2}\.\d{4})\b/,
    label: "DD.MM.YYYY",
    confidence: 0.88,
  },
  {
    regex:
      /\b(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{4})\b/i,
    label: "DD MMM YYYY",
    confidence: 0.85,
  },
  {
    regex: /\b(\d{2})(\d{2})(\d{4})\b/,
    label: "DDMMYYYY",
    confidence: 0.86,
  },
];

const CURRENCY_PATTERNS: Array<{ regex: RegExp; value: string; baseConfidence: number }> = [
  { regex: /\bRM\b/i, value: "RM", baseConfidence: 0.95 },
  { regex: /\bMYR\b/i, value: "MYR", baseConfidence: 0.93 },
  { regex: /\bUSD\b/i, value: "USD", baseConfidence: 0.9 },
  { regex: /\bSGD\b/i, value: "SGD", baseConfidence: 0.9 },
  { regex: /\bEUR\b/i, value: "EUR", baseConfidence: 0.9 },
  { regex: /\bGBP\b/i, value: "GBP", baseConfidence: 0.88 },
];

function currencyFamily(code: string): string {
  const u = code.trim().toUpperCase();
  if (u === "RM" || u === "MYR") return "RM";
  return u;
}

/**
 * Total candidate quality filters (documented rules):
 * 1. Labelled patterns (GRAND TOTAL, CASH, etc.) — accept any amount > 0.
 * 2. Proximity-only — reject value < 2.00.
 * 3. Proximity-only — reject lines that look like quantities (qty, cover, item count).
 * 4. Proximity-only — reject isolated integers 1–9 without decimal (e.g. "Cover : 1").
 * 5. Proximity-only — reject amounts on lines without a strong total label on same line.
 */
function passesTotalQualityFilter(
  candidate: RegexCandidate<number>,
  lineText: string,
): boolean {
  if (LABELLED_TOTAL_PATTERNS.has(candidate.pattern)) {
    return candidate.value > 0;
  }

  if (candidate.pattern === "total_label_proximity") {
    if (candidate.value < MIN_PROXIMITY_TOTAL) return false;
    if (QUANTITY_LINE.test(lineText)) return false;
    if (
      candidate.value < 10 &&
      !candidate.matchedText.includes(".") &&
      !/RM|MYR|\$|€|£/i.test(lineText)
    ) {
      return false;
    }
    if (!STRONG_TOTAL_LABEL.test(lineText)) return false;
  }

  if (candidate.pattern === "amount_prefix_rm" || candidate.pattern === "amount_suffix_rm") {
    return candidate.value >= MIN_PROXIMITY_TOTAL;
  }

  return candidate.value >= MIN_PROXIMITY_TOTAL;
}

const VENDOR_SUFFIX =
  /\b(SDN\.?\s*BHD\.?|BHD\.?|PTE\.?\s*LTD\.?|LTD\.?|INC\.?|LLC\.?|CO\.?|CORP\.?)\b/i;
const SKIP_LINE =
  /^(receipt|invoice|tax|tel|phone|fax|www\.|http|date|time|cashier|thank|welcome|qty|item|description|total|sub|amount|gst|sst|no\.|#|\d+$)/i;

/** Lines that look like quantities, not monetary totals. */
const QUANTITY_LINE =
  /\b(qty|quantity|cover|item\s*count|qty\s*count|^\d+\s*[x*×]|units?\b|pcs\b)/i;

/** Monetary context — currency must appear on these lines to be trusted. */
const MONETARY_LINE =
  /\b(total|sub\s*total|tax|gst|sst|cash|amount|due|payable|jumlah|rounding|change|balance|grand|net|rm\s*\d|\$\s*\d|€\s*\d|£\s*\d)/i;

const LABELLED_TOTAL_PATTERNS = new Set([
  "grand_total",
  "total_inclusive",
  "amount_due",
  "net_total",
  "balance_due",
  "cash",
  "payable",
  "jumlah",
  "total",
  "subtotal",
]);

/** Minimum amount for weak proximity-only total candidates. */
const MIN_PROXIMITY_TOTAL = 2.0;

/** Minimum confidence to emit a currency candidate. */
export const CURRENCY_MIN_CONFIDENCE = 0.68;

function parseAmount(raw: string): number | null {
  const n = Number.parseFloat(raw.replace(/,/g, ""));
  return Number.isNaN(n) ? null : n;
}

/** Matches Total / Total Inclusive with OCR typos (Inchisive, Inclusiv, etc.). */
const TOTAL_INCLUSIVE_LINE = /total\s*\w*inc\w*/i;

function extractTotalInclusiveFromLine(
  line: string,
): { value: number; matchedText: string } | null {
  if (!TOTAL_INCLUSIVE_LINE.test(line)) return null;

  const decimalMatches = [...line.matchAll(/\d+\.\d{2}/g)]
    .map((m) => ({ raw: m[0], value: parseAmount(m[0])! }))
    .filter((a) => a.value > 0);
  if (decimalMatches.length > 0) {
    const best = decimalMatches[decimalMatches.length - 1]!;
    return { value: best.value, matchedText: best.raw };
  }

  const tailInt = line.match(/(?:[^0-9]|^)(\d{2,})(?:\s*$)/);
  if (tailInt?.[1]) {
    const value = parseAmount(tailInt[1]);
    if (value !== null && value > 0) {
      return { value, matchedText: tailInt[1] };
    }
  }

  return null;
}

function totalPriority(pattern: string): number {
  return TOTAL_LABEL_PRIORITY[pattern] ?? 9;
}

/** Ranks total candidates: label priority → confidence → line index (bottom preferred). */
export function rankTotalCandidates(
  candidates: RegexCandidate<number>[],
): RegexCandidate<number>[] {
  return [...candidates].sort((a, b) => {
    const pa = totalPriority(a.pattern);
    const pb = totalPriority(b.pattern);
    if (pa !== pb) return pa - pb;
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return b.lineIndex - a.lineIndex;
  });
}

function dedupeByValue(
  items: RegexCandidate<number>[],
): RegexCandidate<number>[] {
  const ranked = rankTotalCandidates(items);
  const seen = new Set<string>();
  const out: RegexCandidate<number>[] = [];
  for (const item of ranked) {
    const key = item.value.toFixed(2);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * Extracts total amounts using labelled patterns (TOTAL, GRAND TOTAL, etc.).
 */
export function extractTotalCandidates(ocrText: string): RegexCandidate<number>[] {
  const lines = ocrText.split(/\r?\n/);
  const found: RegexCandidate<number>[] = [];

  for (const pat of TOTAL_PATTERNS) {
    pat.regex.lastIndex = 0;
    const fullMatch = pat.regex.exec(ocrText);
    if (fullMatch?.[1]) {
      const value = parseAmount(fullMatch[1]);
      if (value !== null && value > 0) {
        const matchIndex = fullMatch.index ?? 0;
        const lineIndex = ocrText.slice(0, matchIndex).split(/\r?\n/).length - 1;
        found.push({
          value,
          matchedText: fullMatch[0],
          lineIndex,
          confidence: pat.confidence,
          pattern: pat.pattern,
        });
      }
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;

    const inclusive = extractTotalInclusiveFromLine(line);
    if (inclusive) {
      found.push({
        value: inclusive.value,
        matchedText: inclusive.matchedText,
        lineIndex: i,
        confidence: 0.96,
        pattern: "total_inclusive",
      });
    }

    for (const pat of TOTAL_PATTERNS) {
      pat.regex.lastIndex = 0;
      const m = pat.regex.exec(line);
      if (m?.[1]) {
        const value = parseAmount(m[1]);
        if (value !== null && value > 0) {
          found.push({
            value,
            matchedText: m[0],
            lineIndex: i,
            confidence: pat.confidence,
            pattern: pat.pattern,
          });
        }
      }
    }

    // Same-line proximity: take largest amount on the labelled line only
    if (STRONG_TOTAL_LABEL.test(line) && !/sub\s*[-.]?\s*total/i.test(line)) {
      const amounts = [...line.matchAll(new RegExp(AMOUNT, "g"))]
        .map((m) => ({ raw: m[0], value: parseAmount(m[1]!) }))
        .filter((a) => a.value !== null && a.value > 0) as Array<{
        raw: string;
        value: number;
      }>;

      if (amounts.length > 0) {
        const best = amounts.reduce((a, b) => (b.value > a.value ? b : a));
        const candidate: RegexCandidate<number> = {
          value: best.value,
          matchedText: best.raw,
          lineIndex: i,
          confidence: 0.85,
          pattern: "total_label_proximity",
        };
        if (passesTotalQualityFilter(candidate, line)) {
          found.push(candidate);
        }
      }
    }
  }

  const filtered = found.filter((c) => {
    const line =
      c.lineIndex >= 0 && c.lineIndex < lines.length
        ? lines[c.lineIndex]!
        : ocrText;
    return passesTotalQualityFilter(c, line);
  });

  return dedupeByValue(tagGstSummaryTotals(filtered, lines));
}

/** Returns the highest-priority total candidate, or null. */
export function getBestTotalCandidate(
  ocrText: string,
): RegexCandidate<number> | null {
  const candidates = extractTotalCandidates(ocrText);
  return candidates[0] ?? null;
}

export function extractDateCandidates(ocrText: string): RegexCandidate<string>[] {
  const lines = ocrText.split(/\r?\n/);
  const found: RegexCandidate<string>[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;

    for (const pat of DATE_PATTERNS) {
      pat.regex.lastIndex = 0;
      const m = pat.regex.exec(line);
      if (m?.[1]) {
        const raw = m[1];
        if (!isValidDateString(raw)) continue;
        const normalized = formatDateDdMmYyyy(raw) ?? raw;
        const boost = /date|tarikh|issued|vdate/i.test(line) ? 0.04 : 0;
        found.push({
          value: normalized,
          matchedText: m[0],
          lineIndex: i,
          confidence: Math.min(pat.confidence + boost, 0.98),
          pattern: pat.label,
        });
      }
    }
  }

  const seen = new Set<string>();
  return found
    .sort((a, b) => b.confidence - a.confidence)
    .filter((c) => {
      const key = c.value.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export function extractVendorCandidates(ocrText: string): RegexCandidate<string>[] {
  const lines = ocrText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const found: RegexCandidate<string>[] = [];
  const headerLimit = Math.min(8, lines.length);

  for (let i = 0; i < headerLimit; i++) {
    const line = lines[i]!;
    if (line.length < 4 || SKIP_LINE.test(line)) continue;
    if (/^[\d\s./:-]+$/.test(line)) continue;
    if (/^\(.*\)$/.test(line) || /co\.\s*no/i.test(line)) continue;

    let confidence = 0.55 - i * 0.04;
    if (VENDOR_SUFFIX.test(line)) confidence += 0.25;
    if (line === line.toUpperCase() && /[A-Z]/.test(line)) confidence += 0.1;
    if (line.length >= 8 && line.length <= 60) confidence += 0.05;

    found.push({
      value: line,
      matchedText: line,
      lineIndex: i,
      confidence: Math.min(confidence, 0.92),
      pattern: VENDOR_SUFFIX.test(line) ? "legal_entity_header" : "header_line",
    });
  }

  const seen = new Set<string>();
  return found
    .sort((a, b) => b.confidence - a.confidence)
    .filter((c) => {
      const key = c.value.toLowerCase().replace(/\s+/g, " ");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export function extractCurrencyCandidates(ocrText: string): RegexCandidate<string>[] {
  const lines = ocrText.split(/\r?\n/);
  const scored: RegexCandidate<string>[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;

    const onMonetaryLine = MONETARY_LINE.test(line);
    const nearTotal = /total|cash|amount\s*due|payable|sub\s*total|tax|gst/i.test(line);

    for (const pat of CURRENCY_PATTERNS) {
      pat.regex.lastIndex = 0;
      if (!pat.regex.test(line)) continue;

      let confidence = pat.baseConfidence;
      if (onMonetaryLine) confidence += 0.04;
      if (nearTotal) confidence += 0.06;
      if (!onMonetaryLine) confidence -= 0.35;

      scored.push({
        value: pat.value,
        matchedText: line.match(pat.regex)?.[0] ?? pat.value,
        lineIndex: i,
        confidence: Math.min(confidence, 0.98),
        pattern: onMonetaryLine ? "currency_near_total" : "currency_token",
      });
    }

    // Symbol tokens (£ $ €) only on monetary lines — avoids OCR noise
    if (onMonetaryLine) {
      const symMatches = [...line.matchAll(/£|€|(?<!\w)\$(?!\w)/g)];
      for (const m of symMatches) {
        const sym = m[0];
        const value = sym === "$" ? "$" : sym;
        scored.push({
          value,
          matchedText: m[0],
          lineIndex: i,
          confidence: nearTotal ? 0.82 : 0.72,
          pattern: "currency_near_total",
        });
      }
    }
  }

  if (scored.length === 0) return [];

  // One currency family per receipt — highest confidence wins
  const byFamily = new Map<string, RegexCandidate<string>>();
  for (const c of scored.sort((a, b) => b.confidence - a.confidence)) {
    const family = currencyFamily(c.value);
    if (!byFamily.has(family)) {
      byFamily.set(family, c);
    }
  }

  const ranked = [...byFamily.values()].sort((a, b) => b.confidence - a.confidence);
  let best = ranked[0]!;
  const hasMyContext = /\b(GST|SST|RM|MYR)\b/i.test(ocrText);
  if (
    hasMyContext &&
    (best.value === "£" || best.value === "$" || best.value === "€")
  ) {
    const rmCand = ranked.find((c) => c.value === "RM" || c.value === "MYR");
    if (rmCand && rmCand.confidence >= CURRENCY_MIN_CONFIDENCE) {
      best = rmCand;
    }
  }

  if (best.confidence < CURRENCY_MIN_CONFIDENCE) return [];

  return [best];
}

/** True when currency token appears on a monetary-context OCR line. */
export function currencyInMonetaryContext(
  currency: string,
  ocrText: string,
): boolean {
  const lines = ocrText.split(/\r?\n/);
  const target = currency.trim();
  for (const line of lines) {
    if (!MONETARY_LINE.test(line)) continue;
    if (line.includes(target)) return true;
    if (currenciesEquivalent(target, line)) return true;
  }
  return false;
}

function currenciesEquivalent(currency: string, line: string): boolean {
  const u = currency.toUpperCase();
  if (u === "RM" && /\b(MYR|RM)\b/i.test(line)) return true;
  if (u === "MYR" && /\b(MYR|RM)\b/i.test(line)) return true;
  return false;
}

export function extractRegexCandidates(ocrText: string): RegexCandidates {
  if (!ocrText?.trim()) {
    return { totals: [], dates: [], vendors: [], currencies: [] };
  }
  return {
    totals: extractTotalCandidates(ocrText),
    dates: extractDateCandidates(ocrText),
    vendors: extractVendorCandidates(ocrText),
    currencies: extractCurrencyCandidates(ocrText),
  };
}
