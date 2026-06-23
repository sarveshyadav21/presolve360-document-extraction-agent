/**
 * src/exporter.ts
 * ───────────────
 * CSV export module for the document extraction pipeline.
 *
 * Responsibilities
 * ────────────────
 * 1. Define the flat CSV column layout from a PipelineRecord.
 * 2. Initialise the output CSV file with a header row on first call.
 * 3. Append a single flattened row per PipelineRecord.
 * 4. Handle nested fields (line_items, status_reasons) via serialisation.
 *
 * CSV Column Layout
 * ─────────────────
 * file_name, file_path, ocr_success, extraction_success, extraction_error,
 * vendor_name, date, currency, subtotal, tax, total, line_items_count,
 * line_items_json, validation_issues, validation_warnings, confidence,
 * status, status_reasons, raw_text_preview
 */

import * as fs from "fs";
import { stringify } from "csv-stringify/sync";

import { logger, CSV_OUTPUT_PATH } from "./config.js";
import type { PipelineRecord } from "./types.js";

// ─────────────────────────────────────────────
// Column Definitions
// ─────────────────────────────────────────────

/** Ordered list of CSV header column names. */
const CSV_HEADERS = [
  "file_name",
  "file_path",
  "ocr_success",
  "extraction_success",
  "extraction_error",
  "vendor_name",
  "date",
  "currency",
  "subtotal",
  "tax",
  "total",
  "line_items_count",
  "line_items_json",
  "validation_issues",
  "validation_warnings",
  "confidence",
  "status",
  "status_reasons",
  "raw_text_preview",
] as const;

type CsvRow = Record<(typeof CSV_HEADERS)[number], string | number | boolean | null>;

// ─────────────────────────────────────────────
// Internal Helpers
// ─────────────────────────────────────────────

/**
 * Flattens a PipelineRecord into a single CSV-compatible row object.
 * Nested arrays are serialised to pipe-delimited strings for readability.
 */
function flattenRecord(record: PipelineRecord): CsvRow {
  const ext = record.extraction;

  return {
    file_name            : record.file_name,
    file_path            : record.file_path,
    ocr_success          : record.ocr_success,
    extraction_success   : record.extraction_success,
    extraction_error     : record.extraction_error ?? "",

    vendor_name          : ext?.vendor_name ?? "",
    date                 : ext?.date ?? "",
    currency             : ext?.currency ?? "",
    subtotal             : ext?.subtotal ?? "",
    tax                  : ext?.tax ?? "",
    total                : ext?.total ?? "",
    line_items_count     : ext?.line_items?.length ?? 0,

    // Serialise line items to compact JSON for audit — reviewers can parse if needed
    line_items_json      : ext?.line_items?.length
      ? JSON.stringify(ext.line_items)
      : "[]",

    // Pipe-delimited for easy reading in spreadsheets
    validation_issues    : record.validation_flags
      .filter((f) => !f.startsWith("[WARN]"))
      .join(" | "),
    validation_warnings  : record.validation_flags
      .filter((f) => f.startsWith("[WARN]"))
      .map((f) => f.replace("[WARN] ", ""))
      .join(" | "),

    confidence           : record.confidence,
    status               : record.status,
    status_reasons       : record.status_reasons.join(" | "),

    // First 300 chars of OCR output for quick audit in spreadsheet
    raw_text_preview     : (record.raw_text_preview ?? "").slice(0, 300),
  };
}

// ─────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────

/**
 * Initialises the CSV output file with a header row.
 * Overwrites any existing file at CSV_OUTPUT_PATH.
 * Must be called once before the first `appendToCsv()` call.
 */
export function initCsv(): void {
  const headerRow = stringify([CSV_HEADERS], { quoted: true });
  fs.writeFileSync(CSV_OUTPUT_PATH, headerRow, "utf8");
  logger.info(`Initialised CSV output at: ${CSV_OUTPUT_PATH}`);
}

/**
 * Appends a single pipeline record as a new row to the CSV file.
 * Must call `initCsv()` first to write the header.
 *
 * @param record  The fully assembled PipelineRecord to write.
 */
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
