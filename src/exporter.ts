/** CSV export for pipeline results. */

import * as fs from "fs";
import { stringify } from "csv-stringify/sync";

import { logger, CSV_OUTPUT_PATH } from "./config.js";
import type { PipelineRecord } from "./types.js";

const CSV_HEADERS = [
  "file_name",
  "vendor_name",
  "date",
  "subtotal",
  "tax",
  "total",
  "currency",
  "confidence",
  "status",
  "issues",
  "warnings",
  "status_reasons",
  "ocr_word_count",
  "ocr_quality_score",
  "ocr_quality_label",
] as const;

type CsvRow = Record<(typeof CSV_HEADERS)[number], string | number | boolean | null>;

function flattenRecord(record: PipelineRecord): CsvRow {
  const ext = record.extraction;

  return {
    file_name      : record.file_name,
    vendor_name    : ext?.vendor_name ?? "",
    date           : ext?.date ?? "",
    subtotal       : ext?.subtotal ?? "",
    tax            : ext?.tax ?? "",
    total          : ext?.total ?? "",
    currency       : ext?.currency ?? "",
    confidence     : record.confidence,
    status         : record.status,
    issues         : record.validation_issues.join(" | "),
    warnings       : record.validation_warnings.join(" | "),
    status_reasons : record.status_reasons.join(" | "),
    ocr_word_count : record.ocr_word_count,
    ocr_quality_score: record.ocr_quality_score,
    ocr_quality_label: record.ocr_quality_label,
  };
}

function statusSortOrder(status: string): number {
  if (status === "FAIL") return 0;
  if (status === "REVIEW") return 1;
  return 2;
}

function compareRecords(a: PipelineRecord, b: PipelineRecord): number {
  const statusDiff = statusSortOrder(a.status) - statusSortOrder(b.status);
  if (statusDiff !== 0) return statusDiff;
  if (a.confidence !== b.confidence) return a.confidence - b.confidence;
  return a.file_name.localeCompare(b.file_name);
}

export function initCsv(): void {
  const headerRow = stringify([CSV_HEADERS], { quoted: true });
  fs.writeFileSync(CSV_OUTPUT_PATH, headerRow, "utf8");
  logger.info(`Initialised CSV output at: ${CSV_OUTPUT_PATH}`);
}

export function recordsToCsv(records: PipelineRecord[]): string {
  const sorted = [...records].sort(compareRecords);
  const rows = sorted.map((record) =>
    CSV_HEADERS.map((col) => flattenRecord(record)[col]),
  );
  return stringify([CSV_HEADERS, ...rows], { quoted: true });
}

export function writeCsv(records: PipelineRecord[]): void {
  const csv = recordsToCsv(records);
  fs.writeFileSync(CSV_OUTPUT_PATH, csv, "utf8");
  logger.info(
    `Wrote ${records.length} CSV row(s) sorted for review (FAIL/REVIEW first, then lowest confidence).`,
  );
}

export function appendToCsv(record: PipelineRecord): void {
  try {
    const row     = flattenRecord(record);
    const rowData = CSV_HEADERS.map((col) => row[col]);
    const csvRow  = stringify([rowData], { quoted: true });

    fs.appendFileSync(CSV_OUTPUT_PATH, csvRow, "utf8");
    logger.debug(`Appended CSV row for: ${record.file_name}`);
  } catch (err) {
    logger.error(`Failed to write CSV row for ${record.file_name}: ${err}`);
  }
}
