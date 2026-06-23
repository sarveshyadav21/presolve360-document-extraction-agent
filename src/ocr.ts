/**
 * src/ocr.ts
 * ──────────
 * OCR and text extraction layer for the document extraction pipeline.
 *
 * Responsibilities
 * ────────────────
 * 1. Preprocess images (grayscale + binary threshold) to improve OCR accuracy.
 * 2. Extract text from PNG/JPG/JPEG files using Tesseract.js (WASM — no binary required).
 * 3. Extract text from PDFs via pdf-parse (direct text layer only).
 *    If the PDF contains no extractable text (scanned/image-only PDF),
 *    extraction is skipped and a warning is recorded in metadata.
 * 4. Write per-file OCR text to output/ocr_logs/<filename>.txt for audit.
 * 5. Return a structured OcrResult with text + metadata.
 *
 * PDF Limitations
 * ───────────────
 * Only digitally-generated PDFs (with an embedded text layer) are supported.
 * Scanned/image-only PDFs will return an empty string with source = "pdf_no_text"
 * and a warning in metadata.error_message.
 *
 * TypeScript ↔ Python mapping
 * ───────────────────────────
 * preprocess_image()       → preprocessImage()
 * _extract_text_from_pdf() → extractTextFromPdf()  [internal]
 * process_document()       → processDocument()
 */

import * as fs   from "fs";
import * as path from "path";

import Tesseract from "tesseract.js";
import Jimp      from "jimp";
import pdfParse  from "pdf-parse";

import { logger, OCR_LOGS_DIR } from "./config.js";
import type { OcrResult, OcrMeta } from "./types.js";

// ─────────────────────────────────────────────
// Image Preprocessing
// ─────────────────────────────────────────────

/**
 * Applies grayscale conversion and binary thresholding to a raw image buffer.
 * Mirrors Python's `preprocess_image()` using Jimp instead of Pillow.
 *
 * Binary threshold: pixels with value > 127 → white (255), else → black (0).
 * This deterministic binarisation improves Tesseract accuracy on scanned docs.
 *
 * @param inputBuffer  Raw image bytes (PNG / JPG).
 * @returns            Preprocessed image as a PNG buffer.
 */
async function preprocessImage(inputBuffer: Buffer): Promise<Buffer> {
  logger.debug("Applying image preprocessing (grayscale + thresholding)");

  const image = await Jimp.read(inputBuffer);

  // Convert to greyscale
  image.greyscale();

  // Binary threshold — identical logic to Python: p > 127 → 255, else 0
  image.scan(0, 0, image.bitmap.width, image.bitmap.height, function (x, y, idx) {
    const gray = this.bitmap.data[idx] ?? 0;   // R channel (= G = B after greyscale)
    const bw   = gray > 127 ? 255 : 0;
    this.bitmap.data[idx]     = bw;  // R
    this.bitmap.data[idx + 1] = bw;  // G
    this.bitmap.data[idx + 2] = bw;  // B
    // Alpha (idx + 3) is left unchanged
  });

  return await image.getBufferAsync(Jimp.MIME_PNG);
}

// ─────────────────────────────────────────────
// PDF Text Extraction
// ─────────────────────────────────────────────

interface PdfExtractionResult {
  text      : string;
  pageCount : number;
  source    : string;
  warning   : string | null;
}

/**
 * Extracts the text layer from a PDF file using pdf-parse.
 *
 * Only digitally-generated PDFs are supported.
 * If the extracted text is too short (< 50 chars), the PDF is considered
 * scanned/image-only and a warning is recorded — no OCR rendering is attempted.
 *
 * Mirrors Python's `_extract_text_from_pdf()` (direct-text strategy only).
 *
 * @param pdfPath  Absolute path to the PDF file.
 * @returns        Extracted text, page count, source label, and optional warning.
 */
async function extractTextFromPdf(pdfPath: string): Promise<PdfExtractionResult> {
  logger.info(`Analyzing PDF document: ${path.basename(pdfPath)}`);

  const pdfBuffer = fs.readFileSync(pdfPath);

  let text      = "";
  let pageCount = 1;
  let warning: string | null = null;

  try {
    const parsed = await pdfParse(pdfBuffer);
    text      = parsed.text?.trim() ?? "";
    pageCount = parsed.numpages ?? 1;
    logger.debug(
      `pdf-parse extracted ${text.length} chars from ` +
      `${pageCount} page(s) of ${path.basename(pdfPath)}.`
    );
  } catch (err) {
    const msg = `pdf-parse failed: ${err}`;
    logger.warn(`${path.basename(pdfPath)} — ${msg}`);
    return { text: "", pageCount, source: "pdf_parse_error", warning: msg };
  }

  // If virtually no text was extracted, flag the PDF as image-only
  if (text.length < 50) {
    warning =
      "PDF appears to contain no extractable text layer (possibly a scanned/image-only PDF). " +
      "OCR rendering of PDF pages is not supported in this build.";
    logger.warn(`${path.basename(pdfPath)} — ${warning}`);
    return { text: "", pageCount, source: "pdf_no_text", warning };
  }

  return { text, pageCount, source: "direct_pdf_text", warning: null };
}

// ─────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────

/**
 * Orchestrates plain text extraction from a target document file.
 * Supports PNG, JPG, JPEG (via Tesseract.js) and PDF (via pdf-parse).
 *
 * Mirrors Python's `process_document()`.
 *
 * Saves raw OCR output to output/ocr_logs/<filename>.txt for audit.
 *
 * @param filePath  Absolute path to the target document.
 * @returns         OcrResult { text, metadata }.
 */
export async function processDocument(filePath: string): Promise<OcrResult> {
  const absPath  = path.resolve(filePath);
  const fileName = path.basename(absPath);
  const ext      = path.extname(absPath).toLowerCase();

  const startTime = Date.now();

  const metadata: OcrMeta = {
    file_path           : absPath,
    file_name           : fileName,
    file_type           : ext,
    processing_time_sec : 0,
    page_count          : 1,
    source              : "tesseract_image",
    success             : false,
    error_message       : null,
  };

  if (!fs.existsSync(absPath)) {
    const errorMsg = `File not found: ${filePath}`;
    logger.error(errorMsg);
    metadata.error_message = errorMsg;
    return { text: "", metadata };
  }

  logger.info(`Processing document text extraction for: ${fileName}`);

  let extractedText = "";

  try {
    if ([".jpg", ".jpeg", ".png"].includes(ext)) {
      // ── Image path ──────────────────────────────────────────────────────
      const rawBuffer    = fs.readFileSync(absPath);
      const preprocessed = await preprocessImage(rawBuffer);
      const result       = await Tesseract.recognize(preprocessed, "eng");
      extractedText      = result.data.text;
      metadata.success   = true;

    } else if (ext === ".pdf") {
      // ── PDF path (direct text layer only) ────────────────────────────────
      const { text, pageCount, source, warning } = await extractTextFromPdf(absPath);
      extractedText       = text;
      metadata.page_count = pageCount;
      metadata.source     = source;

      if (warning) {
        // Scanned / no-text PDF: mark as succeeded (we got a response from pdf-parse)
        // but record the warning so downstream stages handle it gracefully.
        metadata.success       = true;
        metadata.error_message = warning;
      } else {
        metadata.success = true;
      }

    } else {
      throw new Error(`Unsupported file format: ${ext}`);
    }

    extractedText = extractedText.trim();

    // ── Write OCR audit log ───────────────────────────────────────────────
    const logFilePath = path.join(OCR_LOGS_DIR, `${fileName}.txt`);
    fs.writeFileSync(logFilePath, extractedText, "utf8");
    logger.info(`Saved OCR log transcript to: ${logFilePath}`);

  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error(`Failed to extract document text: ${errMsg}`);
    metadata.error_message = errMsg;
    metadata.success       = false;
  }

  metadata.processing_time_sec = parseFloat(
    ((Date.now() - startTime) / 1000).toFixed(3)
  );

  logger.info(
    `Completed extraction for ${fileName} in ${metadata.processing_time_sec}s. ` +
    `Status: ${metadata.success}`
  );

  return { text: extractedText, metadata };
}
