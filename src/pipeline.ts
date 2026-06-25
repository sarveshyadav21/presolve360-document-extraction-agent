/**
 * Pipeline orchestrator: OCR → regex → LLM → verify → validate → calibrate → export.
 */

import * as fs from "fs";
import * as path from "path";

import {
  ensureDirectories,
  INPUT_DIR,
  SUPPORTED_EXTENSIONS,
  EVIDENCE_DIR,
  logger,
} from "./config.js";
import { assessOcrQuality, processDocument } from "./ocr.js";
import { extractInvoice } from "./extractor.js";
import { extractRegexCandidates } from "./regexExtract.js";
import { verifyExtraction } from "./verify.js";
import { validate } from "./validator.js";
import { calibrate } from "./calibrator.js";
import { initCsv, writeCsv } from "./exporter.js";
import { writeExtractionMetrics } from "./extractionMetrics.js";
import { ReviewStatus } from "./types.js";
import type {
  PipelineRecord,
  InvoiceExtraction,
  ExtractionEvidence,
} from "./types.js";

export interface PipelineOptions {
  model?: string;
  skipEvidenceFile?: boolean;
}

export type PipelineStage =
  | "ocr"
  | "regex"
  | "llm"
  | "verify"
  | "validate"
  | "calibrate"
  | "done";

export interface ProgressEvent {
  fileName: string;
  fileIndex: number;
  fileTotal: number;
  stage: PipelineStage;
  message?: string;
}

export type ProgressCallback = (event: ProgressEvent) => void;

const EMPTY_EXTRACTION: InvoiceExtraction = {
  vendor_name: null,
  date: null,
  line_items: [],
  subtotal: null,
  tax: null,
  total: null,
  currency: null,
};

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
    } else if (
      SUPPORTED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
    ) {
      files.push(fullPath);
    }
  }

  return files.sort();
}

function assemblePipelineRecord(
  filePath: string,
  ocrText: string,
  ocrSuccess: boolean,
  extraction: InvoiceExtraction | null,
  extractionSuccess: boolean,
  extractionError: string | null,
  validationIssues: string[],
  validationWarnings: string[],
  ocrWordCount: number,
  ocrQualityScore: number,
  ocrQualityLabel: PipelineRecord["ocr_quality_label"],
  confidence: number,
  status: ReviewStatus,
  statusReasons: string[],
  evidence: ExtractionEvidence | null,
): PipelineRecord {
  return {
    file_name: path.basename(filePath),
    file_path: path.resolve(filePath),
    raw_text_preview: ocrText ? ocrText.slice(0, 300) : null,
    ocr_success: ocrSuccess,
    ocr_quality_score: ocrQualityScore,
    ocr_quality_label: ocrQualityLabel,
    extraction,
    extraction_success: extractionSuccess,
    extraction_error: extractionError,
    evidence,
    validation_issues: validationIssues,
    validation_warnings: validationWarnings,
    ocr_word_count: ocrWordCount,
    confidence,
    status,
    status_reasons: statusReasons,
  };
}

function emitProgress(
  onProgress: ProgressCallback | undefined,
  event: Omit<ProgressEvent, "fileIndex" | "fileTotal"> & {
    fileIndex?: number;
    fileTotal?: number;
  },
): void {
  onProgress?.({
    fileIndex: event.fileIndex ?? 0,
    fileTotal: event.fileTotal ?? 1,
    fileName: event.fileName,
    stage: event.stage,
    message: event.message,
  });
}

export async function processFile(
  filePath: string,
  options: PipelineOptions = {},
  onProgress?: ProgressCallback,
  progressMeta?: { fileIndex: number; fileTotal: number },
): Promise<PipelineRecord> {
  const fileName = path.basename(filePath);
  const fileIndex = progressMeta?.fileIndex ?? 0;
  const fileTotal = progressMeta?.fileTotal ?? 1;

  const progress = (
    stage: PipelineStage,
    message?: string,
  ): void =>
    emitProgress(onProgress, { fileName, fileIndex, fileTotal, stage, message });

  logger.info(`\n${"─".repeat(60)}`);
  logger.info(`Processing: ${fileName}`);
  logger.info(`${"─".repeat(60)}`);

  progress("ocr", "Reading document text…");
  const { text: ocrText, metadata: ocrMeta } = await processDocument(filePath);
  const ocrQuality = assessOcrQuality(ocrText);

  progress("regex", "Finding totals, dates, and vendor…");
  const regexCandidates = extractRegexCandidates(ocrText);
  logger.info(
    `[${fileName}] Regex candidates: ` +
      `totals=${regexCandidates.totals.length}, ` +
      `dates=${regexCandidates.dates.length}, ` +
      `vendors=${regexCandidates.vendors.length}, ` +
      `currencies=${regexCandidates.currencies.length}`,
  );

  let extraction: InvoiceExtraction | null = null;
  let extractionSuccess = false;
  let extractionError: string | null = null;
  let schemaRepairs: string[] = [];

  if (ocrMeta.success) {
    progress("llm", "Extracting fields with local AI…");
    const result = await extractInvoice(ocrText, fileName, {
      model: options.model,
    });
    extraction = result.extraction;
    extractionError = result.error;
    extractionSuccess = result.extraction !== null;
    schemaRepairs = result.repairs;
  } else {
    extractionError = `OCR failed: ${ocrMeta.error_message ?? "unknown error"}`;
    logger.warn(`[${fileName}] Skipping extraction — OCR stage failed.`);
  }

  progress("verify", "Cross-checking against OCR anchors…");
  const { extraction: verified, evidence } = verifyExtraction(
    extraction ?? EMPTY_EXTRACTION,
    ocrText,
    regexCandidates,
    fileName,
  );
  extraction = verified;

  if (!options.skipEvidenceFile) {
    try {
      fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
      const stem = path.basename(fileName, path.extname(fileName));
      fs.writeFileSync(
        path.join(EVIDENCE_DIR, `${stem}_evidence.json`),
        JSON.stringify(
          {
            file_name: fileName,
            ocr_quality: ocrQuality,
            schema_repairs: schemaRepairs,
            evidence,
            regex_candidates: regexCandidates,
          },
          null,
          2,
        ),
        "utf8",
      );
    } catch (err) {
      logger.warn(`[${fileName}] Could not write evidence file: ${err}`);
    }
  }

  progress("validate", "Running business rules…");
  const validationResult = validate(
    verified,
    ocrText,
    fileName,
    undefined,
    undefined,
    evidence,
  );

  progress("calibrate", "Scoring confidence…");
  const calibrationResult = calibrate(validationResult, fileName);

  const record = assemblePipelineRecord(
    filePath,
    ocrText,
    ocrMeta.success,
    extraction,
    extractionSuccess,
    extractionError,
    validationResult.issues,
    validationResult.warnings,
    (validationResult.details["ocr_word_count"] as number) ?? ocrQuality.word_count,
    ocrQuality.score,
    ocrQuality.label,
    calibrationResult.confidence,
    calibrationResult.status,
    calibrationResult.status_reasons,
    evidence,
  );

  logger.info(
    `[${fileName}] → status=${record.status} | ` +
      `confidence=${record.confidence} | ` +
      `critical=${validationResult.critical_issues.length} | ` +
      `soft=${validationResult.soft_issues.length} | ` +
      `warnings=${validationResult.warnings.length}`,
  );

  progress("done", `Finished — ${record.status}`);
  return record;
}

export async function processFiles(
  filePaths: string[],
  options: PipelineOptions = {},
  onProgress?: ProgressCallback,
): Promise<PipelineRecord[]> {
  const records: PipelineRecord[] = [];
  const fileTotal = filePaths.length;

  for (let index = 0; index < filePaths.length; index++) {
    const filePath = filePaths[index];
    try {
      const record = await processFile(
        filePath,
        options,
        onProgress,
        { fileIndex: index, fileTotal },
      );
      records.push(record);
    } catch (err) {
      logger.error(`Failed ${path.basename(filePath)}: ${err}`);
      onProgress?.({
        fileName: path.basename(filePath),
        fileIndex: index,
        fileTotal,
        stage: "done",
        message: `Error — ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  return records;
}

function printSummary(records: PipelineRecord[]): void {
  const total = records.length;
  const pass = records.filter((r) => r.status === ReviewStatus.PASS).length;
  const review = records.filter((r) => r.status === ReviewStatus.REVIEW).length;
  const fail = records.filter((r) => r.status === ReviewStatus.FAIL).length;

  logger.info("\n" + "═".repeat(60));
  logger.info("PIPELINE COMPLETE — SUMMARY");
  logger.info("═".repeat(60));
  logger.info(`Total documents processed : ${total}`);
  logger.info(`  ✅ PASS                 : ${pass}`);
  logger.info(`  ⚠️  REVIEW              : ${review}`);
  logger.info(`  ❌ FAIL                 : ${fail}`);
  logger.info("═".repeat(60));
}

async function main(): Promise<void> {
  logger.info("Document Extraction & Validation Pipeline — TypeScript v1.0");
  logger.info(`Input directory  : ${INPUT_DIR}`);

  // Bootstrap output directories
  ensureDirectories();

  // Discover input files
  const inputFiles = collectInputFiles(INPUT_DIR);

  if (inputFiles.length === 0) {
    logger.warn(`No supported files found in ${INPUT_DIR}`);
    logger.warn(
      `Supported extensions: ${[...SUPPORTED_EXTENSIONS].join(", ")}`,
    );
    logger.warn(
      "Place your invoice/receipt images or PDFs in the input/ directory and re-run.",
    );
    process.exit(0);
  }

  logger.info(`Found ${inputFiles.length} document(s) to process.`);

  const estimatedMinutes = Math.round((inputFiles.length * 30) / 60);

  logger.info(
    `Estimated runtime: ~${estimatedMinutes} minute(s) based on current model speed.`,
  );

  // Initialise CSV (writes header row, overwrites existing file)
  initCsv();

  // Process each file sequentially
  const records: PipelineRecord[] = [];

  for (let index = 0; index < inputFiles.length; index++) {
    const filePath = inputFiles[index];

    logger.info(
      `[${index + 1}/${inputFiles.length}] Starting ${path.basename(filePath)}`,
    );

    try {
      const record = await processFile(filePath);

      records.push(record);

      logger.info(
        `[${index + 1}/${inputFiles.length}] Completed ${path.basename(filePath)} | Status=${record.status} | Confidence=${record.confidence}`,
      );
    } catch (err) {
      logger.error(
        `[${index + 1}/${inputFiles.length}] Failed ${path.basename(filePath)}: ${err}`,
      );
    }
  }

  printSummary(records);
  writeCsv(records);
  writeExtractionMetrics(records);
  logger.info(`Results written to: output/results.csv`);
  logger.info(`Extraction metrics: output/extraction_metrics.json`);
  logger.info(`Pipeline log at:    output/pipeline.log`);
  logger.info(`OCR transcripts at: output/ocr_logs/`);
}

if (process.argv[1]?.includes("pipeline")) {
  main().catch((err) => {
    console.error("Fatal pipeline error:", err);
    process.exit(1);
  });
}
