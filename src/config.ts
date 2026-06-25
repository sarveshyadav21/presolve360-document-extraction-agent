/** Pipeline config, paths, and logger. */

import * as dotenv from "dotenv";
import * as fs from "fs";
import * as path from "path";
import * as winston from "winston";

// Load .env file (must be called before reading process.env)
dotenv.config();

/** Root of the typescript_version project */
export const BASE_DIR = path.resolve(__dirname, "..");

/** Directory containing source documents (.png / .jpg / .pdf) */
export const INPUT_DIR = path.resolve(
  process.env["INPUT_DIR"] ?? path.join(BASE_DIR, "input"),
);

/** Root output directory */
export const OUTPUT_DIR = path.resolve(
  process.env["OUTPUT_DIR"] ?? path.join(BASE_DIR, "output"),
);

/** Per-file OCR text audit logs */
export const OCR_LOGS_DIR = path.join(OUTPUT_DIR, "ocr_logs");

/** Path to the final results CSV */
export const CSV_OUTPUT_PATH = path.join(OUTPUT_DIR, "results.csv");

/** Path to the pipeline log file */
export const LOG_FILE_PATH = path.join(OUTPUT_DIR, "pipeline.log");

/** Evaluation ground-truth directory */
export const EVAL_DIR = path.join(BASE_DIR, "eval");

/** Default ground-truth labels file */
export const GROUND_TRUTH_PATH = path.join(EVAL_DIR, "ground_truth.json");

/** Per-document field evidence audit files */
export const EVIDENCE_DIR = path.join(OUTPUT_DIR, "evidence");

export const OLLAMA_API_URL: string =
  process.env["OLLAMA_API_URL"] ?? "http://localhost:11434";

export const OLLAMA_MODEL: string =
  process.env["OLLAMA_MODEL"] ?? "llama3:latest";

export const SUPPORTED_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".pdf"]);

/**
 * Ensures all required output directories exist.
 * Called once at startup before any processing begins.
 */
export function ensureDirectories(): void {
  for (const dir of [INPUT_DIR, OUTPUT_DIR, OCR_LOGS_DIR, EVIDENCE_DIR, EVAL_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

// Ensure output dir exists before creating file transport
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

const { combine, timestamp, printf, colorize } = winston.format;

const logFormat = printf(({ level, message, timestamp: ts }) => {
  return `${ts} [${level.toUpperCase()}] document-extractor: ${message}`;
});

/**
 * Singleton winston logger.
 * Writes to stdout (coloured) AND to output/pipeline.log.
 */
export const logger = winston.createLogger({
  level: "info",
  format: combine(timestamp({ format: "YYYY-MM-DD HH:mm:ss" }), logFormat),
  transports: [
    new winston.transports.Console({
      format: combine(
        colorize({ all: true }),
        timestamp({ format: "YYYY-MM-DD HH:mm:ss" }),
        logFormat,
      ),
    }),
    new winston.transports.File({
      filename: LOG_FILE_PATH,
      format: combine(timestamp({ format: "YYYY-MM-DD HH:mm:ss" }), logFormat),
    }),
  ],
});
