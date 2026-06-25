/**
 * src/benchmark.ts
 * Model benchmarking — compares llama3, qwen3, phi3 across labeled documents.
 *
 * Usage:
 *   BENCHMARK_MODELS=qwen3:4b,llama3:latest,phi3:mini npm run benchmark
 */

import * as fs from "fs";
import * as path from "path";

import {
  ensureDirectories,
  INPUT_DIR,
  GROUND_TRUTH_PATH,
  OUTPUT_DIR,
  logger,
} from "./config.js";
import {
  evaluateRecords,
  formatEvalReport,
  loadGroundTruth,
} from "./evaluate.js";
import { processFile } from "./pipeline.js";
import type { BenchmarkModelResult, PipelineRecord } from "./types.js";

function parseModels(): string[] {
  const argIdx = process.argv.indexOf("--models");
  if (argIdx !== -1 && process.argv[argIdx + 1]) {
    return process.argv[argIdx + 1]!.split(",").map((m) => m.trim()).filter(Boolean);
  }
  const env = process.env["BENCHMARK_MODELS"] ?? "";
  const models = env.split(",").map((m) => m.trim()).filter(Boolean);
  if (models.length === 0) {
    throw new Error(
      "No models specified. Set BENCHMARK_MODELS=qwen3:4b,llama3:latest,phi3:mini or use --models",
    );
  }
  return models;
}

function collectInputFiles(dir: string): string[] {
  const exts = new Set([".png", ".jpg", ".jpeg", ".pdf"]);
  if (!fs.existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...collectInputFiles(full));
    else if (exts.has(path.extname(entry.name).toLowerCase())) files.push(full);
  }
  return files.sort();
}

function computeOverallAccuracy(metrics: {
  vendor_accuracy: number;
  date_accuracy: number;
  total_accuracy: number;
  status_accuracy: number;
  labeled_vendor: number;
  labeled_date: number;
  labeled_total: number;
  labeled_status: number;
}): number {
  const parts: number[] = [];
  if (metrics.labeled_vendor > 0) parts.push(metrics.vendor_accuracy);
  if (metrics.labeled_date > 0) parts.push(metrics.date_accuracy);
  if (metrics.labeled_total > 0) parts.push(metrics.total_accuracy);
  if (metrics.labeled_status > 0) parts.push(metrics.status_accuracy);
  if (parts.length === 0) return 0;
  return parts.reduce((a, b) => a + b, 0) / parts.length;
}

async function benchmarkModel(
  model: string,
  filePaths: string[],
  labelFileNames: Set<string>,
): Promise<BenchmarkModelResult> {
  const start = Date.now();
  const records: PipelineRecord[] = [];

  const filesToRun =
    labelFileNames.size > 0
      ? filePaths.filter((f) => labelFileNames.has(path.basename(f)))
      : filePaths;

  logger.info(`\nBenchmarking model: ${model} (${filesToRun.length} files)`);

  for (const filePath of filesToRun) {
    try {
      const record = await processFile(filePath, { model, skipEvidenceFile: true });
      records.push(record);
    } catch (err) {
      logger.error(`Benchmark error on ${path.basename(filePath)}: ${err}`);
    }
  }

  let metrics;
  try {
    const labels = loadGroundTruth(GROUND_TRUTH_PATH);
    metrics = evaluateRecords(records, labels);
  } catch {
    logger.warn("No ground truth found — reporting pipeline counts only.");
    metrics = {
      documents: records.length,
      labeled_vendor: 0,
      labeled_date: 0,
      labeled_total: 0,
      labeled_status: 0,
      vendor_accuracy: 0,
      date_accuracy: 0,
      total_accuracy: 0,
      status_accuracy: 0,
      records: [],
    };
  }

  const overall_accuracy = computeOverallAccuracy(metrics);

  return {
    model,
    vendor_accuracy: metrics.vendor_accuracy,
    date_accuracy: metrics.date_accuracy,
    total_accuracy: metrics.total_accuracy,
    status_accuracy: metrics.status_accuracy,
    overall_accuracy,
    metrics,
    elapsed_sec: (Date.now() - start) / 1000,
  };
}

async function main(): Promise<void> {
  ensureDirectories();
  const models = parseModels();
  const filePaths = collectInputFiles(INPUT_DIR);

  if (filePaths.length === 0) {
    logger.warn(`No input files in ${INPUT_DIR}`);
    process.exit(0);
  }

  let labelFileNames = new Set<string>();
  try {
    const labels = loadGroundTruth(GROUND_TRUTH_PATH);
    labelFileNames = new Set(labels.map((l) => l.file_name));
  } catch {
    logger.warn("Ground truth not found — benchmarking all input files.");
  }

  const results: BenchmarkModelResult[] = [];
  for (const model of models) {
    results.push(await benchmarkModel(model, filePaths, labelFileNames));
  }

  const reportPath = path.join(OUTPUT_DIR, "benchmark_report.json");
  fs.writeFileSync(reportPath, JSON.stringify(results, null, 2), "utf8");

  logger.info("\n" + "═".repeat(60));
  logger.info("BENCHMARK SUMMARY");
  logger.info("═".repeat(60));
  for (const r of results) {
    logger.info(
      `${r.model}: overall=${(r.overall_accuracy * 100).toFixed(1)}% | ` +
        `vendor=${(r.vendor_accuracy * 100).toFixed(1)}% | ` +
        `date=${(r.date_accuracy * 100).toFixed(1)}% | ` +
        `total=${(r.total_accuracy * 100).toFixed(1)}% | ` +
        `status=${(r.status_accuracy * 100).toFixed(1)}% | ` +
        `${r.elapsed_sec.toFixed(0)}s`,
    );
    if (r.metrics.documents > 0) {
      logger.info(formatEvalReport(r.metrics));
    }
  }
  logger.info(`\nFull benchmark report: ${reportPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
