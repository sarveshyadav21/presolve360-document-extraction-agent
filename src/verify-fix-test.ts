/**
 * Audit example verification tests (Task 5).
 * Run: npx tsx src/verify-fix-test.ts
 */

import * as fs from "fs";

import { extractTotalCandidates, getBestTotalCandidate, extractRegexCandidates } from "./regexExtract.js";
import { tryParseDate } from "./dateParsing.js";
import { verifyExtraction } from "./verify.js";
import { validate } from "./validator.js";
import { calibrate } from "./calibrator.js";
import type { InvoiceExtraction } from "./types.js";

function readOcrOrSkip(relativePath: string): string | null {
  try {
    return fs.readFileSync(relativePath, "utf8");
  } catch {
    console.log(`  (skip — missing ${relativePath})`);
    return null;
  }
}

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`  ✓ ${msg}`);
}

function testRanking(name: string, ocrText: string, expectedBest: number, llmTotal: number): void {
  console.log(`\n=== ${name} — Ranking ===`);
  const candidates = extractTotalCandidates(ocrText);
  const best = getBestTotalCandidate(ocrText);
  console.log(`  Top 5 candidates:`);
  for (const c of candidates.slice(0, 5)) {
    console.log(`    ${c.value.toFixed(2)} | ${c.pattern} | conf=${c.confidence} | "${c.matchedText}"`);
  }
  assert(best !== null, "best candidate exists");
  assert(
    Math.abs(best!.value - expectedBest) < 0.01,
    `${expectedBest} beats other totals (got ${best!.value} from ${best!.pattern})`,
  );

  console.log(`\n=== ${name} — Verify ===`);
  const extraction: InvoiceExtraction = {
    vendor_name: null,
    date: null,
    line_items: [],
    subtotal: null,
    tax: null,
    total: llmTotal,
    currency: "RM",
  };
  const candidatesAll = extractRegexCandidates(ocrText);
  const { extraction: verified, evidence } = verifyExtraction(
    extraction,
    ocrText,
    candidatesAll,
    name,
  );
  console.log(`  LLM total: ${llmTotal} → verified total: ${verified.total}`);
  console.log(`  Evidence: source=${evidence.total?.source}, verified_in_ocr=${evidence.total?.verified_in_ocr}`);
  if (evidence.total?.override_reason) {
    console.log(`  Override: ${evidence.total.override_reason}`);
  }
  assert(
    Math.abs((verified.total ?? 0) - expectedBest) < 0.01,
    `verify keeps ${expectedBest} (got ${verified.total})`,
  );
}

const ocr166 = readOcrOrSkip("output/ocr_logs/X51005301666.jpg.txt");
if (ocr166) testRanking("X51005301666", ocr166, 278.8, 278.8);

const ocr377 = readOcrOrSkip("output/ocr_logs/X51005337877.jpg.txt");
if (ocr377) testRanking("X51005337877", ocr377, 53.0, 53.0);

const ocr671 = `OIC MARKETING SDN BHD
02/01/2019 2:47:15 PM
Item A  170.00
TOTAL 170.00
RM 170.00`;
testRanking("X00016469671", ocr671, 170.0, 170.0);

console.log("\n=== X00016469671 — Currency ===");
const currencyOcr = `OIC MARKETING SDN BHD
02/01/2019 2:47:15 PM
Item A  RM 170.00
SUBTOTAL RM 170.00
TOTAL RM 170.00`;
const currencyExtraction: InvoiceExtraction = {
  vendor_name: "OIC MARKETING SDN BHD",
  date: "02/01/2019 2:47:15 PM",
  line_items: [],
  subtotal: 170,
  tax: null,
  total: 170,
  currency: "£",
};
const currencyCandidates = extractRegexCandidates(currencyOcr);
const currencyResult = verifyExtraction(
  currencyExtraction,
  currencyOcr,
  currencyCandidates,
  "X00016469671-currency",
);
console.log(`  LLM currency: £ → verified: ${currencyResult.extraction.currency}`);
console.log(`  Evidence: ${currencyResult.evidence.currency?.override_reason}`);
assert(currencyResult.extraction.currency === "RM", "RM selected over hallucinated £");
assert(
  currencyResult.evidence.currency?.verified_in_ocr === true,
  "currency verified in OCR",
);

console.log("\n=== Garbage total filter ===");
const garbageOcr = `RESTAURANT
Cover : 1
Guests : 3
Table : 4
TOTAL  45.80`;
const garbageTotals = extractTotalCandidates(garbageOcr);
const garbageValues = garbageTotals.map((c) => c.value);
console.log(`  Candidates: ${garbageValues.join(", ")}`);
assert(!garbageValues.includes(1), "rejects isolated digit 1");
assert(!garbageValues.includes(3), "rejects isolated digit 3");
assert(!garbageValues.includes(4), "rejects isolated digit 4");
assert(garbageValues.includes(45.8), "keeps labelled total 45.80");

console.log("\n=== Date parsing — DD MMM YY ===");
const dateExtraction: InvoiceExtraction = {
  vendor_name: "OLDTOWN WHITE COFFEE",
  date: "22 Mar 18 12:44:00 PM",
  line_items: [],
  subtotal: 25.94,
  tax: 2.59,
  total: 30.24,
  currency: "RM",
};
const dateResult = validate(dateExtraction, "22 Mar 18 12:44:00 PM in receipt", "X51005337867.jpg");
assert(!dateResult.issues.includes("invalid_date_format"), "22 Mar 18 12:44:00 PM parses successfully");

console.log("\n=== Date parsing — DD/MM/YY with time ===");
for (const sample of ["20/08/17 12:48", "23/12/17 15:53", "11022017 93548 AM"]) {
  assert(tryParseDate(sample) !== null, `${sample} parses successfully`);
}

console.log("\n=== Date parsing — verify replaces garbage LLM date ===");
const ocr889 =
  readOcrOrSkip("output/ocr_logs/X51005568889.jpg.txt") ??
  `HON HWA HARDWARE TRADING
CB#. 69379 11022017 93548 AM
TAX INVOICE`;
const date889 = verifyExtraction(
  {
    vendor_name: "HON HWA HARDWARE TRADING",
    date: "11022017 93548 AM",
    line_items: [],
    subtotal: null,
    tax: null,
    total: 19.6,
    currency: "RM",
  },
  ocr889,
  extractRegexCandidates(ocr889),
  "X51005568889-date",
);
assert(date889.extraction.date === "11/02/2017", `68889 date normalised (got ${date889.extraction.date})`);
const val889 = validate(date889.extraction, ocr889, "X51005568889", undefined, undefined, date889.evidence);
assert(!val889.soft_issues.includes("invalid_date_format"), "68889 no invalid_date_format after verify");

const ocr890 = readOcrOrSkip("output/ocr_logs/X51005568890.jpg.txt") ?? `HON HWA HARDWARE TRADING
Total Inchisive GH) 500
CASI 0.00
GST Summary
Total 4.72 02s FRR`;
console.log("\n=== X51005568890 — Verify total ===");
const ext890: InvoiceExtraction = {
  vendor_name: "HON HWA HARDWARE TRADING",
  date: null,
  line_items: [],
  subtotal: null,
  tax: 4.72,
  total: 500,
  currency: null,
};
const r890 = verifyExtraction(ext890, ocr890, extractRegexCandidates(ocr890), "X51005568890");
assert(Math.abs((r890.extraction.total ?? 0) - 5.0) < 0.01, "68890 total corrected to 5.00");
const v890 = validate(r890.extraction, ocr890, "X51005568890", undefined, undefined, r890.evidence);
const c890 = calibrate(v890, "X51005568890");
assert(!v890.critical_issues.includes("extracted_total_not_supported_by_document"), "68890 total supported in OCR");
console.log(`  68890 status=${c890.status} total=${r890.extraction.total}`);

const ocr887 = readOcrOrSkip("output/ocr_logs/X51005568887.jpg.txt");
if (ocr887) testRanking("X51005568887", ocr887, 7.2, 720);

console.log("\n=== X51005568887 — Currency ===");
if (ocr887) {
const currency887Extraction: InvoiceExtraction = {
  vendor_name: "HON HWA HARDWARE TRADING",
  date: null,
  line_items: [],
  subtotal: null,
  tax: null,
  total: 720,
  currency: "SR",
};
const currency887Result = verifyExtraction(
  currency887Extraction,
  ocr887,
  extractRegexCandidates(ocr887),
  "X51005568887-currency",
);
assert(currency887Result.extraction.currency !== "£", "rejects OCR-noise £ on GST receipt");
console.log(`  Verified currency: ${currency887Result.extraction.currency ?? "(null)"}`);
}

console.log("\n=== ALL AUDIT TESTS PASSED ===");
