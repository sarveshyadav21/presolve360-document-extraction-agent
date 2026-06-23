/**
 * src/extractor.ts
 * ────────────────
 * Ollama extraction client for the document extraction pipeline.
 *
 * Responsibilities
 * ────────────────
 * 1. Accept raw OCR text for a single document.
 * 2. Build a deterministic, zero-hallucination extraction prompt.
 * 3. POST to the local Ollama /api/chat endpoint using qwen3:4b.
 * 4. Force JSON-only output via Ollama's `format` parameter.
 * 5. Sanitize and parse the raw response string (strip markdown, trailing commas).
 * 6. Validate the parsed JSON against a Zod schema (replaces Pydantic).
 * 7. Return a fully validated InvoiceExtraction or a structured error.
 *
 * TypeScript ↔ Python mapping
 * ───────────────────────────
 * _build_payload()         → buildPayload()     [internal]
 * _sanitize_json_string()  → sanitizeJsonString() [internal]
 * _parse_and_validate()    → parseAndValidate()  [internal]
 * extract_invoice()        → extractInvoice()
 *
 * Ollama API Contract
 * ───────────────────
 *   POST http://localhost:11434/api/chat
 *   {
 *     "model":  "qwen3:4b",
 *     "format": "json",         ← forces JSON-only tokens in output
 *     "stream": false,
 *     "options": {
 *       "temperature": 0,       ← deterministic, no sampling
 *       "top_p":       1,
 *       "seed":        42,
 *       "think":       false,   ← disables qwen3 reasoning/thinking phase
 *       "num_predict": 512      ← caps output tokens to minimise latency
 *     },
 *     "messages": [
 *       { "role": "system", "content": <SYSTEM_PROMPT> },
 *       { "role": "user",   "content": <ocr_text> }
 *     ]
 *   }
 */

import * as fs   from "fs";
import * as path from "path";

import axios, { AxiosError } from "axios";
import { z } from "zod";

import { logger, OLLAMA_API_URL, OLLAMA_MODEL, OUTPUT_DIR } from "./config.js";
import type { InvoiceExtraction, ExtractionResult } from "./types.js";

// Directory for raw Ollama response dumps (created on first use)
const DEBUG_DIR = path.join(OUTPUT_DIR, "debug");

// ─────────────────────────────────────────────────────────────────────────────
// Prompt Template
// ─────────────────────────────────────────────────────────────────────────────

const SYSTEM_PROMPT = `You are a precise document data extraction engine.
Your task is to extract structured invoice or receipt data from raw OCR text.

STRICT RULES — follow without exception:
1. Return ONLY a valid JSON object. No explanation, no markdown, no extra text.
2. If a field cannot be clearly read from the text, set it to null.
   NEVER invent, guess, or fabricate values.
3. Monetary values must be plain numbers (e.g. 12.50), never strings or currency symbols.
4. The \`line_items\` field must be a JSON array (empty [] if no items are found).
5. \`currency\` must be a single standardised string (e.g. "USD", "INR", "$") or null.
6. \`date\` must be preserved exactly as it appears in the document.

Required JSON schema:
{
  "vendor_name":  string | null,
  "date":         string | null,
  "line_items": [
    {
      "description": string | null,
      "quantity":    number | null,
      "unit_price":  number | null,
      "total_price": number | null
    }
  ],
  "subtotal": number | null,
  "tax":      number | null,
  "total":    number | null,
  "currency": string | null
}`;

// ─────────────────────────────────────────────────────────────────────────────
// Zod Schema (replaces Pydantic in Python)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Coerces a raw LLM value to number | null.
 * Handles: numeric strings, currency-prefixed strings ("$12.50"), null,
 * "null", "none", "n/a", "-", whitespace-only.
 *
 * Mirrors Python's `coerce_numeric` field_validator.
 */
function coerceNumeric(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === "number") return isNaN(val) ? null : val;
  if (typeof val === "string") {
    const cleaned = val.trim().replace(/^[$€£¥₹]/, "").replace(/,/g, "");
    if (cleaned === "" || ["null", "none", "n/a", "-"].includes(cleaned.toLowerCase())) {
      return null;
    }
    const n = parseFloat(cleaned);
    return isNaN(n) ? null : n;
  }
  return null;
}

const numericField = z
  .unknown()
  .transform(coerceNumeric)
  .nullable();

const LineItemSchema = z.object({
  description: z.string().nullable().default(null),
  quantity: numericField.default(null),
  unit_price: numericField.default(null),
  total_price: numericField.default(null),
});

const InvoiceExtractionSchema = z.object({
  vendor_name: z.string().nullable().default(null),
  date: z.string().nullable().default(null),
  line_items: z.array(LineItemSchema).default([]),
  subtotal: numericField.default(null),
  tax: numericField.default(null),
  total: numericField.default(null),
  currency: z.string().nullable().default(null),
});

// ─────────────────────────────────────────────────────────────────────────────
// Internal Helpers
// ─────────────────────────────────────────────────────────────────────────────

interface OllamaPayload {
  model: string;
  format: "json";
  stream: false;
  options: {
    temperature : number;
    top_p       : number;
    seed        : number;
    /** Disable qwen3 chain-of-thought reasoning to eliminate the thinking phase. */
    think       : boolean;
    /** Hard cap on generated tokens — keeps responses short and fast. */
    num_predict : number;
  };
  messages: Array<{ role: string; content: string }>;
}

/**
 * Constructs the JSON payload for the Ollama /api/chat endpoint.
 * Mirrors Python's `_build_payload()`.
 */
function buildPayload(ocrText: string): OllamaPayload {
  return {
    model: OLLAMA_MODEL,
    format: "json",
    stream: false,
    options: {
      temperature : 0,      // Deterministic — no creative sampling
      top_p       : 1,
      seed        : 42,
      think       : false,  // Disable qwen3 reasoning phase — eliminates <think>…</think> latency
      num_predict : 512,    // Cap output tokens; a valid InvoiceExtraction JSON is well under 512 tokens
    },
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user",   content: `Extract the invoice data from this OCR text:\n\n${ocrText}` },
    ],
  };
}

/**
 * Cleans common LLM response artifacts that break JSON parsing.
 *
 * Handles:
 * - <think>...</think> reasoning tokens emitted by qwen3
 * - Markdown code fences: ```json ... ```
 * - Trailing commas before } or ]
 * - BOM characters and stray whitespace
 *
 * Mirrors Python's `_sanitize_json_string()`.
 */
function sanitizeJsonString(raw: string): string {
  let cleaned = raw.trim().replace(/^\uFEFF/, "");

  // Strip <think>...</think> reasoning blocks (qwen3 specific)
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();

  // Remove markdown code fences
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  }

  // Remove trailing commas before closing braces/brackets (invalid JSON)
  cleaned = cleaned.replace(/,\s*([}\]])/g, "$1");

  return cleaned;
}

/**
 * Parses the raw Ollama response string into a validated InvoiceExtraction.
 *
 * Steps:
 * 1. Sanitize the raw string.
 * 2. Parse as JSON.
 * 3. Validate against the Zod schema (with numeric coercion).
 *
 * Mirrors Python's `_parse_and_validate()`.
 *
 * @throws Error  If string is not valid JSON after sanitization.
 * @throws Error  If parsed dict fails Zod schema validation.
 */
function parseAndValidate(rawResponse: string): InvoiceExtraction {
  const sanitized = sanitizeJsonString(rawResponse);

  let parsedDict: unknown;
  try {
    parsedDict = JSON.parse(sanitized);
  } catch (err) {
    throw new Error(
      `Ollama response is not valid JSON after sanitization. ` +
      `Error: ${err}. Raw (first 500 chars): ${sanitized.slice(0, 500)}`
    );
  }

  if (typeof parsedDict !== "object" || parsedDict === null || Array.isArray(parsedDict)) {
    throw new Error(
      `Expected a JSON object at top level, got ${Array.isArray(parsedDict) ? "array" : typeof parsedDict}. ` +
      `Raw: ${sanitized.slice(0, 300)}`
    );
  }

  const result = InvoiceExtractionSchema.safeParse(parsedDict);
  if (!result.success) {
    const summary = result.error.errors
      .map((e) => `${e.path.join(".")}: ${e.message}`)
      .join("; ");
    throw new Error(`Zod schema validation failed: ${summary}`);
  }

  return result.data as InvoiceExtraction;
}

// ─────────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Calls the local Ollama `qwen3:4b` model to extract structured invoice data
 * from raw OCR text.
 *
 * Mirrors Python's `extract_invoice()`.
 *
 * @param ocrText   Raw plain text produced by Tesseract for the document.
 * @param fileName  Source document filename — used only for log messages.
 * @param timeout   HTTP request timeout in milliseconds (default 120 000 ms).
 * @returns         ExtractionResult { extraction, error }.
 */
export async function extractInvoice(
  ocrText: string,
  fileName: string = "unknown",
  timeoutMs: number = 300_000,
): Promise<ExtractionResult> {

  if (!ocrText || !ocrText.trim()) {
    const error = "OCR text is empty. Skipping extraction.";
    logger.warn(`[${fileName}] ${error}`);
    return { extraction: null, error };
  }

  const ollamaUrl  = `${OLLAMA_API_URL}/api/chat`;
  const payload     = buildPayload(ocrText);
  const promptSize  = Buffer.byteLength(JSON.stringify(payload), "utf8");

  logger.info(
    `[${fileName}] Sending extraction request to Ollama (${OLLAMA_MODEL}) — ` +
    `OCR text: ${ocrText.trim().length} chars | ` +
    `Prompt payload: ${promptSize} bytes`
  );
  const start = Date.now();

  // ── HTTP Call ──────────────────────────────────────────────────────────────
  let responseBody: Record<string, unknown>;

  try {
    const response = await axios.post(ollamaUrl, payload, {
      timeout: timeoutMs,
      headers: { "Content-Type": "application/json" },
    });
    responseBody = response.data as Record<string, unknown>;

  } catch (err: unknown) {
    if (err instanceof AxiosError) {
      if (err.code === "ECONNREFUSED" || err.code === "ERR_NETWORK") {
        const error =
          `Cannot connect to Ollama at ${OLLAMA_API_URL}. ` +
          "Ensure Ollama is running: `ollama serve`";
        logger.error(`[${fileName}] ${error}`);
        return { extraction: null, error };
      }
      if (err.code === "ECONNABORTED" || err.message.includes("timeout")) {
        const error = `Ollama request timed out after ${timeoutMs}ms for document '${fileName}'.`;
        logger.error(`[${fileName}] ${error}`);
        return { extraction: null, error };
      }
      const statusCode = err.response?.status ?? "unknown";
      const body = JSON.stringify(err.response?.data ?? "").slice(0, 300);
      const error = `Ollama HTTP error ${statusCode}: ${body}`;
      logger.error(`[${fileName}] ${error}`);
      return { extraction: null, error };
    }
    const error = `Unexpected network error during Ollama request: ${err}`;
    logger.error(`[${fileName}] ${error}`);
    return { extraction: null, error };
  }

  const elapsed      = ((Date.now() - start) / 1000).toFixed(2);
  const responseSize = Buffer.byteLength(JSON.stringify(responseBody), "utf8");
  logger.info(
    `[${fileName}] Ollama responded in ${elapsed}s — ` +
    `response body: ${responseSize} bytes`
  );

  // ── DEBUG: dump full raw response ─────────────────────────────────────────
  // Logs the complete Ollama response structure so we can identify the correct
  // content field path when the standard message.content path is empty.
  const rawResponseJson = JSON.stringify(responseBody, null, 2);
  logger.info(
    `[${fileName}] [DEBUG] Raw Ollama response (first 2000 chars):\n` +
    rawResponseJson.slice(0, 2000)
  );

  // Persist the full response to disk for offline inspection
  try {
    fs.mkdirSync(DEBUG_DIR, { recursive: true });
    const stem      = path.basename(fileName, path.extname(fileName));
    const debugPath = path.join(DEBUG_DIR, `${stem}_ollama_response.json`);
    fs.writeFileSync(debugPath, rawResponseJson, "utf8");
    logger.info(`[${fileName}] [DEBUG] Full response saved to: ${debugPath}`);
  } catch (writeErr) {
    logger.warn(`[${fileName}] [DEBUG] Could not save response dump: ${writeErr}`);
  }

  // ── Extract content from response ─────────────────────────────────────────
  const rawContent = (
    (responseBody["message"] as Record<string, unknown> | undefined)?.["content"] ?? ""
  ) as string;

  if (!rawContent.trim()) {
    const error = "Ollama returned an empty message content.";
    logger.error(`[${fileName}] ${error}`);
    return { extraction: null, error };
  }

  // ── JSON Sanitize + Zod Validate ──────────────────────────────────────────
  try {
    const extraction = parseAndValidate(rawContent);
    logger.info(
      `[${fileName}] Extraction successful. ` +
      `Vendor='${extraction.vendor_name}', ` +
      `Total=${extraction.total}, ` +
      `LineItems=${extraction.line_items.length}`
    );
    return { extraction, error: null };

  } catch (err: unknown) {
    const error = err instanceof Error ? err.message : String(err);
    logger.error(`[${fileName}] ${error}`);
    return { extraction: null, error };
  }
}
