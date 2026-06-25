/**
 * src/extractionMetrics.ts
 * Post-run extraction diagnostics — aggregates failure counts across a batch.
 */

import * as fs from "fs";
import * as path from "path";

import { OUTPUT_DIR, logger } from "./config.js";
import { ReviewStatus } from "./types.js";
import type { ExtractionMetrics, PipelineRecord } from "./types.js";

export const EXTRACTION_METRICS_PATH = path.join(OUTPUT_DIR, "extraction_metrics.json");

export function buildExtractionMetrics(records: PipelineRecord[]): ExtractionMetrics {
  const total = records.length;
  const extractionSuccess = records.filter((r) => r.extraction_success).length;

  return {
    documents_processed: total,
    extraction_success_rate: total > 0 ? extractionSuccess / total : 0,
    missing_vendor_count: records.filter((r) =>
      r.validation_issues.includes("missing_vendor_name"),
    ).length,
    missing_total_count: records.filter((r) =>
      r.validation_issues.includes("missing_total"),
    ).length,
    invalid_date_count: records.filter((r) =>
      r.validation_issues.includes("invalid_date_format"),
    ).length,
    currency_hallucination_count: records.filter((r) =>
      r.validation_issues.includes("currency_hallucination"),
    ).length,
    total_mismatch_count: records.filter((r) =>
      r.validation_issues.includes("total_mismatch"),
    ).length,
    pass_count: records.filter((r) => r.status === ReviewStatus.PASS).length,
    review_count: records.filter((r) => r.status === ReviewStatus.REVIEW).length,
    fail_count: records.filter((r) => r.status === ReviewStatus.FAIL).length,
  };
}

export function writeExtractionMetrics(records: PipelineRecord[]): ExtractionMetrics {
  const metrics = buildExtractionMetrics(records);
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(EXTRACTION_METRICS_PATH, JSON.stringify(metrics, null, 2), "utf8");
  logger.info(
    `Extraction metrics: success=${(metrics.extraction_success_rate * 100).toFixed(1)}% | ` +
      `missing_vendor=${metrics.missing_vendor_count} | ` +
      `missing_total=${metrics.missing_total_count} | ` +
      `invalid_date=${metrics.invalid_date_count} | ` +
      `currency_hallucination=${metrics.currency_hallucination_count} | ` +
      `total_mismatch=${metrics.total_mismatch_count}`,
  );
  return metrics;
}
