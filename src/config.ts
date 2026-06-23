/**
 * src/config.ts
 * ─────────────
 * Central configuration module for the document extraction pipeline.
 *
 * Responsibilities
 * ────────────────
 * 1. Load environment variables from .env via dotenv.
 * 2. Export typed constants used across all modules.
 * 3. Configure the winston logger (console + file transports).
 * 4. Ensure output directories exist at startup.
 *
 * Environment Variables
 * ─────────────────────
 * OLLAMA_API_URL  : Base URL of the local Ollama server  (default: http://localhost:11434)
 * OLLAMA_MODEL    : Model name to use                    (default: qwen3:4b)
 * INPUT_DIR       : Directory containing input documents (default: ./input)
 * OUTPUT_DIR      : Directory for CSV and logs           (default: ./output)
 */

import * as dotenv from "dotenv";
import * as fs from "fs";
import * as path from "path";
import * as winston from "winston";

// Load .env file (must be called before reading process.env)
dotenv.config();

// ─────────────────────────────────────────────
// Path Constants
// ─────────────────────────────────────────────

/** Root of the typescript_version project */
export const BASE_DIR = path.resolve(__dirname, "..");

/** Directory containing source documents (.png / .jpg / .pdf) */
export const INPUT_DIR = path.resolve(
  process.env["INPUT_DIR"] ?? path.join(BASE_DIR, "input")
);

/** Root output directory */
export const OUTPUT_DIR = path.resolve(
  process.env["OUTPUT_DIR"] ?? path.join(BASE_DIR, "output")
);

/** Per-file OCR text audit logs */
export const OCR_LOGS_DIR = path.join(OUTPUT_DIR, "ocr_logs");

/** Path to the final results CSV */
export const CSV_OUTPUT_PATH = path.join(OUTPUT_DIR, "results.csv");

/** Path to the pipeline log file */
export const LOG_FILE_PATH = path.join(OUTPUT_DIR, "pipeline.log");

// ─────────────────────────────────────────────
// Ollama Configuration
// ─────────────────────────────────────────────

export const OLLAMA_API_URL: string =
  process.env["OLLAMA_API_URL"] ?? "http://localhost:11434";

export const OLLAMA_MODEL: string =
  process.env["OLLAMA_MODEL"] ?? "qwen3:4b";

// ─────────────────────────────────────────────
// Supported File Extensions
// ─────────────────────────────────────────────

export const SUPPORTED_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".pdf"]);

// ─────────────────────────────────────────────
// Directory Bootstrap
// ─────────────────────────────────────────────

/**
 * Ensures all required output directories exist.
 * Called once at startup before any processing begins.
 */
export function ensureDirectories(): void {
  for (const dir of [INPUT_DIR, OUTPUT_DIR, OCR_LOGS_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

// ─────────────────────────────────────────────
// Logger
// ─────────────────────────────────────────────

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
        logFormat
      ),
    }),
    new winston.transports.File({
      filename: LOG_FILE_PATH,
      format:   combine(timestamp({ format: "YYYY-MM-DD HH:mm:ss" }), logFormat),
    }),
  ],
});
