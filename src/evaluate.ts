/** Accuracy evaluation against ground-truth JSON. */

import * as fs from "fs";
import * as path from "path";

import { logger, GROUND_TRUTH_PATH } from "./config.js";
import { MONETARY_TOLERANCE } from "./validator.js";
import { ReviewStatus } from "./types.js";
import type {
  EvalMetrics,
  EvalRecordResult,
  GroundTruthLabel,
  PipelineRecord,
} from "./types.js";

export function loadGroundTruth(filePath: string): GroundTruthLabel[] {
  if (!fs.existsSync(filePath)) {
    throw new Error(
      `Ground truth file not found: ${filePath}\n` +
        `Copy eval/ground_truth.example.json → eval/ground_truth.json and add labels.`,
    );
  }
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
  if (!Array.isArray(raw)) {
    throw new Error("Ground truth file must be a JSON array.");
  }
  return raw as GroundTruthLabel[];
}

function normVendor(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function vendorsMatch(predicted: string | null, expected: string | null): boolean {
  if (expected === null || expected === undefined) return true;
  if (!predicted?.trim()) return false;
  const p = normVendor(predicted);
  const e = normVendor(expected);
  return p.includes(e) || e.includes(p);
}

export function datesMatch(predicted: string | null, expected: string | null): boolean {
  if (expected === null || expected === undefined) return true;
  if (!predicted?.trim()) return false;
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const p = norm(predicted);
  const e = norm(expected);
  if (p.includes(e) || e.includes(p)) return true;
  // Compare date portion only (ignore time suffix)
  const pDate = p.split(/\s+/).slice(0, 1)[0]!;
  const eDate = e.split(/\s+/).slice(0, 1)[0]!;
  return pDate === eDate;
}

export function totalsMatch(
  predicted: number | null,
  expected: number | null,
  tolerance = MONETARY_TOLERANCE,
): boolean {
  if (expected === null || expected === undefined) return true;
  if (predicted === null) return false;
  return Math.abs(predicted - expected) <= tolerance;
}

export function statusMatches(
  predicted: ReviewStatus,
  expected: ReviewStatus | null | undefined,
): boolean {
  if (expected === null || expected === undefined) return true;
  return predicted === expected;
}

export function evaluateRecord(
  record: PipelineRecord,
  label: GroundTruthLabel,
): EvalRecordResult {
  const ext = record.extraction;
  return {
    file_name: record.file_name,
    vendor_match:
      label.vendor_name !== undefined
        ? vendorsMatch(ext?.vendor_name ?? null, label.vendor_name ?? null)
        : null,
    date_match:
      label.date !== undefined
        ? datesMatch(ext?.date ?? null, label.date ?? null)
        : null,
    total_match:
      label.total !== undefined
        ? totalsMatch(ext?.total ?? null, label.total ?? null)
        : null,
    status_match:
      label.expected_status !== undefined
        ? statusMatches(record.status, label.expected_status ?? null)
        : null,
    predicted: {
      vendor_name: ext?.vendor_name ?? null,
      date: ext?.date ?? null,
      total: ext?.total ?? null,
      status: record.status,
    },
    expected: {
      vendor_name: label.vendor_name,
      date: label.date,
      total: label.total,
      expected_status: label.expected_status,
    },
  };
}

function accuracy(matches: Array<boolean | null>): number {
  const scored = matches.filter((m): m is boolean => m !== null);
  if (scored.length === 0) return 0;
  return scored.filter(Boolean).length / scored.length;
}

export function evaluateRecords(
  records: PipelineRecord[],
  labels: GroundTruthLabel[],
): EvalMetrics {
  const labelMap = new Map(labels.map((l) => [l.file_name, l]));
  const results: EvalRecordResult[] = [];

  for (const record of records) {
    const label = labelMap.get(record.file_name);
    if (!label) continue;
    results.push(evaluateRecord(record, label));
  }

  return {
    documents: results.length,
    labeled_vendor: results.filter((r) => r.vendor_match !== null).length,
    labeled_date: results.filter((r) => r.date_match !== null).length,
    labeled_total: results.filter((r) => r.total_match !== null).length,
    labeled_status: results.filter((r) => r.status_match !== null).length,
    vendor_accuracy: accuracy(results.map((r) => r.vendor_match)),
    date_accuracy: accuracy(results.map((r) => r.date_match)),
    total_accuracy: accuracy(results.map((r) => r.total_match)),
    status_accuracy: accuracy(results.map((r) => r.status_match)),
    records: results,
  };
}

export function formatEvalReport(metrics: EvalMetrics): string {
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  const lines = [
    "═".repeat(50),
    "EVALUATION REPORT",
    "═".repeat(50),
    `Documents evaluated : ${metrics.documents}`,
    `Vendor accuracy     : ${pct(metrics.vendor_accuracy)} (${metrics.labeled_vendor} labeled)`,
    `Date accuracy       : ${pct(metrics.date_accuracy)} (${metrics.labeled_date} labeled)`,
    `Total accuracy      : ${pct(metrics.total_accuracy)} (${metrics.labeled_total} labeled)`,
    `Status accuracy     : ${pct(metrics.status_accuracy)} (${metrics.labeled_status} labeled)`,
    "═".repeat(50),
  ];

  const failures = metrics.records.filter(
    (r) =>
      r.vendor_match === false ||
      r.date_match === false ||
      r.total_match === false ||
      r.status_match === false,
  );
  if (failures.length > 0) {
    lines.push("Failures:");
    for (const f of failures) {
      const parts: string[] = [];
      if (f.vendor_match === false) {
        parts.push(`vendor: '${f.predicted.vendor_name}' ≠ '${f.expected.vendor_name}'`);
      }
      if (f.date_match === false) {
        parts.push(`date: '${f.predicted.date}' ≠ '${f.expected.date}'`);
      }
      if (f.total_match === false) {
        parts.push(`total: ${f.predicted.total} ≠ ${f.expected.total}`);
      }
      if (f.status_match === false) {
        parts.push(`status: ${f.predicted.status} ≠ ${f.expected.expected_status}`);
      }
      lines.push(`  ${f.file_name}: ${parts.join(" | ")}`);
    }
  }

  return lines.join("\n");
}

export function saveEvalReport(metrics: EvalMetrics, outputPath: string): void {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(metrics, null, 2), "utf8");
}

function parseArgs(): { groundTruth: string; resultsCsv: string } {
  const args = process.argv.slice(2);
  let groundTruth = GROUND_TRUTH_PATH;
  let resultsCsv = path.join(path.dirname(GROUND_TRUTH_PATH), "..", "output", "results.csv");

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--ground-truth" && args[i + 1]) groundTruth = args[++i]!;
    if (args[i] === "--results" && args[i + 1]) resultsCsv = args[++i]!;
  }
  return { groundTruth, resultsCsv };
}

/** Minimal CSV parser for evaluate-only mode (reads pipeline output). */
function loadRecordsFromCsv(csvPath: string): PipelineRecord[] {
  if (!fs.existsSync(csvPath)) {
    throw new Error(`Results CSV not found: ${csvPath}. Run npm start first.`);
  }
  const lines = fs.readFileSync(csvPath, "utf8").trim().split(/\r?\n/);
  const headers = lines[0]!.split(",").map((h) => h.replace(/^"|"$/g, ""));
  const records: PipelineRecord[] = [];

  for (const line of lines.slice(1)) {
    const cols = line.match(/("([^"]|"")*"|[^,]*)/g)?.map((c) =>
      c.replace(/^"|"$/g, "").replace(/""/g, '"'),
    ) ?? [];
    const row: Record<string, string> = {};
    headers.forEach((h, i) => {
      row[h] = cols[i] ?? "";
    });

    records.push({
      file_name: row["file_name"] ?? "",
      file_path: "",
      raw_text_preview: null,
      ocr_success: true,
      extraction: {
        vendor_name: row["vendor_name"] || null,
        date: row["date"] || null,
        line_items: [],
        subtotal: row["subtotal"] ? Number(row["subtotal"]) : null,
        tax: row["tax"] ? Number(row["tax"]) : null,
        total: row["total"] ? Number(row["total"]) : null,
        currency: row["currency"] || null,
      },
      extraction_success: true,
      extraction_error: null,
      evidence: null,
      validation_issues: (row["issues"] ?? "").split(" | ").filter(Boolean),
      validation_warnings: (row["warnings"] ?? "").split(" | ").filter(Boolean),
      ocr_word_count: Number(row["ocr_word_count"] ?? 0),
      ocr_quality_score: Number(row["ocr_quality_score"] ?? 0),
      ocr_quality_label: (row["ocr_quality_label"] as PipelineRecord["ocr_quality_label"]) ?? "POOR",
      confidence: Number(row["confidence"] ?? 0),
      status: (row["status"] as ReviewStatus) ?? ReviewStatus.FAIL,
      status_reasons: (row["status_reasons"] ?? "").split(" | ").filter(Boolean),
    });
  }
  return records;
}

async function main(): Promise<void> {
  const { groundTruth, resultsCsv } = parseArgs();
  const labels = loadGroundTruth(groundTruth);
  const records = loadRecordsFromCsv(resultsCsv);
  const metrics = evaluateRecords(records, labels);
  const report = formatEvalReport(metrics);

  logger.info(report);
  const outPath = path.join(path.dirname(resultsCsv), "eval_report.json");
  saveEvalReport(metrics, outPath);
  logger.info(`Evaluation report saved to: ${outPath}`);
}

if (process.argv[1]?.includes("evaluate")) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
