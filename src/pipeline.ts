/**
 * src/pipeline.ts
 * ───────────────
 * Orchestrator — entry point for the document extraction and validation pipeline.
 *
 * Execution Flow
 * ──────────────
 * 1. Ensure all output directories exist.
 * 2. Glob the INPUT_DIR for supported file extensions.
 * 3. Initialise the CSV output file with a header row.
 * 4. For each document (sequentially):
 *    a. OCR — processDocument()  → raw text + metadata
 *    b. Extract — extractInvoice() → InvoiceExtraction | null
 *    c. Validate — validate()    → ValidationResult
 *    d. Calibrate — calibrate()  → confidence + status
 *    e. Assemble → PipelineRecord
 *    f. Export → appendToCsv()
 * 5. Log a summary table: total / pass / review / fail counts.
 *
 * Usage
 * ─────
 *   npx tsx src/pipeline.ts
 *   npm start
 *
 * Prerequisites
 * ─────────────
 *   - Ollama running locally: `ollama serve`
 *   - Model pulled: `ollama pull qwen3:4b`
 *   - Input documents placed in ./input/
 *   - Dependencies installed: `npm install`
 */

import * as fs from "fs";
import * as path from "path";

import {
  ensureDirectories,
  INPUT_DIR,
  SUPPORTED_EXTENSIONS,
  logger,
} from "./config.js";
import { processDocument }  from "./ocr.js";
import { extractInvoice }   from "./extractor.js";
import { validate }         from "./validator.js";
import { calibrate }        from "./calibrator.js";
import { initCsv, appendToCsv } from "./exporter.js";
import { ReviewStatus }     from "./types.js";
import type { PipelineRecord, InvoiceExtraction } from "./types.js";

// ─────────────────────────────────────────────
// File Discovery
// ─────────────────────────────────────────────

/**
 * Recursively collects all supported document files from a directory.
 * Supported extensions are defined in config.ts (SUPPORTED_EXTENSIONS).
 *
 * @param dir  Directory to scan.
 * @returns    Array of absolute file paths.
 */
function collectInputFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) {
    logger.warn(`Input directory does not exist: ${dir}`);
    return [];
  }

  const files: string[] = [];

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectInputFiles(fullPath));
    } else if (SUPPORTED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      files.push(fullPath);
    }
  }

  return files.sort();  // Deterministic ordering
}

// ─────────────────────────────────────────────
// Record Assembly
// ─────────────────────────────────────────────

/**
 * Assembles a complete PipelineRecord from all pipeline stage outputs.
 * Pure function — no side effects.
 */
function assemblePipelineRecord(
  filePath          : string,
  ocrText           : string,
  ocrSuccess        : boolean,
  extraction        : InvoiceExtraction | null,
  extractionSuccess : boolean,
  extractionError   : string | null,
  validationIssues  : string[],
  validationWarnings: string[],
  confidence        : number,
  status            : ReviewStatus,
  statusReasons     : string[],
): PipelineRecord {
  return {
    file_name          : path.basename(filePath),
    file_path          : path.resolve(filePath),
    raw_text_preview   : ocrText ? ocrText.slice(0, 300) : null,
    ocr_success        : ocrSuccess,
    extraction,
    extraction_success : extractionSuccess,
    extraction_error   : extractionError,
    // Combine issues and warnings into a flat list with prefixes for CSV clarity
    validation_flags   : [
      ...validationIssues.map((c) => `[ISSUE] ${c}`),
      ...validationWarnings.map((c) => `[WARN] ${c}`),
    ],
    confidence,
    status,
    status_reasons     : statusReasons,
  };
}

// ─────────────────────────────────────────────
// Per-Document Processing
// ─────────────────────────────────────────────

/**
 * Runs all pipeline stages for a single document file.
 * Returns a fully assembled PipelineRecord regardless of stage failures —
 * failed stages are captured in the record's error fields.
 *
 * @param filePath  Absolute path to the document.
 * @returns         Assembled PipelineRecord.
 */
async function processFile(filePath: string): Promise<PipelineRecord> {
  const fileName = path.basename(filePath);
  logger.info(`\n${"─".repeat(60)}`);
  logger.info(`Processing: ${fileName}`);
  logger.info(`${"─".repeat(60)}`);

  // ── Stage 1: OCR ────────────────────────────────────────────────────────
  const { text: ocrText, metadata: ocrMeta } = await processDocument(filePath);

  // ── Stage 2: Extraction ─────────────────────────────────────────────────
  let extraction       : InvoiceExtraction | null = null;
  let extractionSuccess = false;
  let extractionError  : string | null = null;

  if (ocrMeta.success) {
    const result = await extractInvoice(ocrText, fileName);
    extraction        = result.extraction;
    extractionError   = result.error;
    extractionSuccess = result.extraction !== null;
  } else {
    extractionError = `OCR failed: ${ocrMeta.error_message ?? "unknown error"}`;
    logger.warn(`[${fileName}] Skipping extraction — OCR stage failed.`);
  }

  // ── Stage 3: Validation ─────────────────────────────────────────────────
  // If extraction failed, create an empty extraction for the validator to check
  const extractionForValidation: InvoiceExtraction = extraction ?? {
    vendor_name : null,
    date        : null,
    line_items  : [],
    subtotal    : null,
    tax         : null,
    total       : null,
    currency    : null,
  };

  const validationResult = validate(extractionForValidation, ocrText, fileName);

  // ── Stage 4: Calibration ────────────────────────────────────────────────
  const calibrationResult = calibrate(validationResult, fileName);

  // ── Assemble record ─────────────────────────────────────────────────────
  const record = assemblePipelineRecord(
    filePath,
    ocrText,
    ocrMeta.success,
    extraction,
    extractionSuccess,
    extractionError,
    validationResult.issues,
    validationResult.warnings,
    calibrationResult.confidence,
    calibrationResult.status,
    calibrationResult.status_reasons,
  );

  logger.info(
    `[${fileName}] → status=${record.status} | ` +
    `confidence=${record.confidence} | ` +
    `issues=${validationResult.issues.length} | ` +
    `warnings=${validationResult.warnings.length}`
  );

  return record;
}

// ─────────────────────────────────────────────
// Summary Report
// ─────────────────────────────────────────────

function printSummary(records: PipelineRecord[]): void {
  const total  = records.length;
  const pass   = records.filter((r) => r.status === ReviewStatus.PASS).length;
  const review = records.filter((r) => r.status === ReviewStatus.REVIEW).length;
  const fail   = records.filter((r) => r.status === ReviewStatus.FAIL).length;

  logger.info("\n" + "═".repeat(60));
  logger.info("PIPELINE COMPLETE — SUMMARY");
  logger.info("═".repeat(60));
  logger.info(`Total documents processed : ${total}`);
  logger.info(`  ✅ PASS                 : ${pass}`);
  logger.info(`  ⚠️  REVIEW              : ${review}`);
  logger.info(`  ❌ FAIL                 : ${fail}`);
  logger.info("═".repeat(60));
}

// ─────────────────────────────────────────────
// Main Entry Point
// ─────────────────────────────────────────────

async function main(): Promise<void> {
  logger.info("Document Extraction & Validation Pipeline — TypeScript v1.0");
  logger.info(`Input directory  : ${INPUT_DIR}`);

  // Bootstrap output directories
  ensureDirectories();

  // Discover input files
  const inputFiles = collectInputFiles(INPUT_DIR);

  if (inputFiles.length === 0) {
    logger.warn(`No supported files found in ${INPUT_DIR}`);
    logger.warn(`Supported extensions: ${[...SUPPORTED_EXTENSIONS].join(", ")}`);
    logger.warn("Place your invoice/receipt images or PDFs in the input/ directory and re-run.");
    process.exit(0);
  }

  logger.info(`Found ${inputFiles.length} document(s) to process.`);

  // Initialise CSV (writes header row, overwrites existing file)
  initCsv();

  // Process each file sequentially
  const records: PipelineRecord[] = [];

  for (const filePath of inputFiles) {
    try {
      const record = await processFile(filePath);
      records.push(record);
      appendToCsv(record);
    } catch (err) {
      logger.error(`Unhandled error processing ${path.basename(filePath)}: ${err}`);
    }
  }

  printSummary(records);
  logger.info(`Results written to: output/results.csv`);
  logger.info(`Pipeline log at:    output/pipeline.log`);
  logger.info(`OCR transcripts at: output/ocr_logs/`);
}

main().catch((err) => {
  console.error("Fatal pipeline error:", err);
  process.exit(1);
});
