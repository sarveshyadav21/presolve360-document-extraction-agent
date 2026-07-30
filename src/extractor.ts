/** Ollama LLM extraction with JSON schema validation. */

import * as fs from "fs";
import * as path from "path";

import axios, { AxiosError } from "axios";
import { z } from "zod";

import { logger, OLLAMA_API_URL, OLLAMA_MODEL, OUTPUT_DIR } from "./config.js";
import { repairRawJson } from "./repair.js";
import type { InvoiceExtraction, ExtractionResult } from "./types.js";

const DEBUG_DIR = path.join(OUTPUT_DIR, "debug");

const SYSTEM_PROMPT = `
You extract structured invoice/receipt data from OCR text.

STRICT SCHEMA RULES:
- Return ONLY valid JSON. No markdown. No explanations. No reasoning.
- Use EXACTLY these field names — never invent alternates.
- Unknown values MUST be null. Never guess.
- Monetary values MUST be numbers (not strings).
- Preserve the date EXACTLY as written in the OCR text (including time if present).

REQUIRED top-level fields:
  vendor_name, date, line_items, subtotal, tax, total, currency

REQUIRED line_items fields (every item):
  description, quantity, unit_price, total_price

FORBIDDEN line_item field names (never use these):
  price, amount, qty, cost, line_total, name, item

If only one price is visible for a line item, set BOTH unit_price AND total_price to that value.
If quantity is not shown, set quantity to null (not 1).

BAD output (wrong field names):
{
  "vendor_name": "ACME SDN BHD",
  "line_items": [{ "description": "Widget", "price": 170 }],
  "total": 170
}

GOOD output (correct schema):
{
  "vendor_name": "ACME SDN BHD",
  "date": "02/01/2019 2:47:15 PM",
  "line_items": [
    { "description": "Widget", "quantity": null, "unit_price": 170, "total_price": 170 }
  ],
  "subtotal": 170,
  "tax": null,
  "total": 170,
  "currency": "RM"
}

EXAMPLE 1 — OCR:
PETRON BKT LANJAN SB
03/02/2018
V-POWER 4.900 L @ 0.571
TOTAL RM 4.90

GOOD output:
{
  "vendor_name": "PETRON BKT LANJAN SB",
  "date": "03/02/2018",
  "line_items": [
    { "description": "V-POWER", "quantity": 4.9, "unit_price": 0.571, "total_price": 2.8 }
  ],
  "subtotal": null,
  "tax": 0.28,
  "total": 4.9,
  "currency": "RM"
}

EXAMPLE 2 — OCR:
OIC MARKETING SDN BHD
02/01/2019 2:47:15 PM
Item A  170.00
TOTAL 170.00

GOOD output:
{
  "vendor_name": "OIC MARKETING SDN BHD",
  "date": "02/01/2019 2:47:15 PM",
  "line_items": [
    { "description": "Item A", "quantity": null, "unit_price": 170, "total_price": 170 }
  ],
  "subtotal": 170,
  "tax": null,
  "total": 170,
  "currency": "RM"
}

Return this exact JSON structure (all fields required):
{
  "vendor_name": null,
  "date": null,
  "line_items": [],
  "subtotal": null,
  "tax": null,
  "total": null,
  "currency": null
}
`;

function coerceNumeric(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === "number") return isNaN(val) ? null : val;
  if (typeof val === "string") {
    const cleaned = val
      .trim()
      .replace(/^[$€£¥₹]/, "")
      .replace(/,/g, "");
    if (
      cleaned === "" ||
      ["null", "none", "n/a", "-"].includes(cleaned.toLowerCase())
    ) {
      return null;
    }
    const n = parseFloat(cleaned);
    return isNaN(n) ? null : n;
  }
  return null;
}

const numericField = z.unknown().transform(coerceNumeric).nullable();

const LineItemSchema = z.object({
  description: z.string().nullable().default(null),
  quantity: numericField.default(null),
  unit_price: numericField.default(null),
  total_price: numericField.default(null),
}).strict();

const InvoiceExtractionSchema = z.object({
  vendor_name: z.string().nullable().default(null),
  date: z.string().nullable().default(null),
  line_items: z.array(LineItemSchema).default([]),
  subtotal: numericField.default(null),
  tax: numericField.default(null),
  total: numericField.default(null),
  currency: z.string().nullable().default(null),
}).strict();

interface OllamaPayload {
  model: string;
  format: "json";
  stream: false;
  options: {
    temperature: number;
    top_p: number;
    seed: number;
    /** Disable qwen3 chain-of-thought reasoning to eliminate the thinking phase. */
    think: boolean;
    /** Hard cap on generated tokens — keeps responses short and fast. */
    num_predict: number;
  };
  messages: Array<{ role: string; content: string }>;
}

/**
 * Constructs the JSON payload for the Ollama /api/chat endpoint.
 */
function buildPayload(ocrText: string, model: string = OLLAMA_MODEL): OllamaPayload {
  return {
    model,
    format: "json",
    stream: false,
    options: {
      temperature: 0, // Deterministic — no creative sampling
      top_p: 1,
      seed: 42,
      think: false, // Disable qwen3 reasoning phase — eliminates <think>…</think> latency
      num_predict: 512, // Cap output tokens; a valid InvoiceExtraction JSON is well under 512 tokens
    },
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      {
        role: "user",
        content: `Extract the invoice data from this OCR text:\n\n${ocrText}`,
      },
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
 */
function sanitizeJsonString(raw: string): string {
  let cleaned = raw.trim().replace(/^\uFEFF/, "");

  // Strip <think>...</think> reasoning blocks (qwen3 specific)
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();

  // Remove markdown code fences
  if (cleaned.startsWith("```")) {
    cleaned = cleaned
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "")
      .trim();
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
 *
 * @throws Error  If string is not valid JSON after sanitization.
 * @throws Error  If parsed dict fails Zod schema validation.
 */
function parseAndValidate(
  rawResponse: string,
  fileName: string = "unknown",
): { extraction: InvoiceExtraction; repairs: string[] } {
  const sanitized = sanitizeJsonString(rawResponse);

  let parsedDict: unknown;
  try {
    parsedDict = JSON.parse(sanitized);
  } catch (err) {
    throw new Error(
      `Ollama response is not valid JSON after sanitization. ` +
        `Error: ${err}. Raw (first 500 chars): ${sanitized.slice(0, 500)}`,
    );
  }

  if (
    typeof parsedDict !== "object" ||
    parsedDict === null ||
    Array.isArray(parsedDict)
  ) {
    throw new Error(
      `Expected a JSON object at top level, got ${Array.isArray(parsedDict) ? "array" : typeof parsedDict}. ` +
        `Raw: ${sanitized.slice(0, 300)}`,
    );
  }

  const { extraction: repaired, repairs } = repairRawJson(
    parsedDict as Record<string, unknown>,
    fileName,
  );

  const result = InvoiceExtractionSchema.safeParse(repaired);
  if (!result.success) {
    const summary = result.error.errors
      .map((e) => `${e.path.join(".")}: ${e.message}`)
      .join("; ");
    const repairNote =
      repairs.length > 0 ? ` Repairs attempted: ${repairs.join("; ")}.` : "";
    throw new Error(`Zod schema validation failed: ${summary}.${repairNote}`);
  }

  return { extraction: result.data as InvoiceExtraction, repairs };
}

export interface ExtractInvoiceOptions {
  model?     : string;
  timeoutMs? : number;
}

/**
 * Calls the local Ollama model to extract structured invoice data from OCR text.
 */
export async function extractInvoice(
  ocrText: string,
  fileName: string = "unknown",
  options: ExtractInvoiceOptions | number = 300_000,
): Promise<ExtractionResult> {
  const opts: ExtractInvoiceOptions =
    typeof options === "number" ? { timeoutMs: options } : options;
  const model = opts.model ?? OLLAMA_MODEL;
  const timeoutMs = opts.timeoutMs ?? 300_000;
  if (!ocrText || !ocrText.trim()) {
    const error = "OCR text is empty. Skipping extraction.";
    logger.warn(`[${fileName}] ${error}`);
    return { extraction: null, error, repairs: [] };
  }

  const normalizedUrl = OLLAMA_API_URL.toLowerCase().trim();
  if (normalizedUrl === "disabled" || normalizedUrl === "none" || normalizedUrl === "false" || normalizedUrl === "off") {
    logger.info(`[${fileName}] AI extraction disabled (OLLAMA_API_URL=${OLLAMA_API_URL}). Using OCR + Regex engine.`);
    return { extraction: null, error: "AI extraction disabled", repairs: [] };
  }

  const ollamaUrl = `${OLLAMA_API_URL}/api/chat`;
  const payload = buildPayload(ocrText, model);
  const promptSize = Buffer.byteLength(JSON.stringify(payload), "utf8");

  logger.info(
    `[${fileName}] Sending extraction request to Ollama (${model}) — ` +
      `OCR text: ${ocrText.trim().length} chars | ` +
      `Prompt payload: ${promptSize} bytes`,
  );
  const start = Date.now();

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
        return { extraction: null, error, repairs: [] };
      }
      if (err.code === "ECONNABORTED" || err.message.includes("timeout")) {
        const error = `Ollama request timed out after ${timeoutMs}ms for document '${fileName}'.`;
        logger.error(`[${fileName}] ${error}`);
        return { extraction: null, error, repairs: [] };
      }
      const statusCode = err.response?.status ?? "unknown";
      const body = JSON.stringify(err.response?.data ?? "").slice(0, 300);
      const error = `Ollama HTTP error ${statusCode}: ${body}`;
      logger.error(`[${fileName}] ${error}`);
      return { extraction: null, error, repairs: [] };
    }
    const error = `Unexpected network error during Ollama request: ${err}`;
    logger.error(`[${fileName}] ${error}`);
    return { extraction: null, error, repairs: [] };
  }

  const elapsed = ((Date.now() - start) / 1000).toFixed(2);
  const responseSize = Buffer.byteLength(JSON.stringify(responseBody), "utf8");
  logger.info(
    `[${fileName}] Ollama responded in ${elapsed}s — ` +
      `response body: ${responseSize} bytes`,
  );

  // Logs the complete Ollama response structure so we can identify the correct
  // content field path when the standard message.content path is empty.
  const rawResponseJson = JSON.stringify(responseBody, null, 2);
  logger.info(
    `[${fileName}] [DEBUG] Raw Ollama response (first 2000 chars):\n` +
      rawResponseJson.slice(0, 2000),
  );

  // Persist the full response to disk for offline inspection
  try {
    fs.mkdirSync(DEBUG_DIR, { recursive: true });
    const stem = path.basename(fileName, path.extname(fileName));
    const debugPath = path.join(DEBUG_DIR, `${stem}_ollama_response.json`);
    fs.writeFileSync(debugPath, rawResponseJson, "utf8");
    logger.info(`[${fileName}] [DEBUG] Full response saved to: ${debugPath}`);
  } catch (writeErr) {
    logger.warn(
      `[${fileName}] [DEBUG] Could not save response dump: ${writeErr}`,
    );
  }

  const rawContent = ((
    responseBody["message"] as Record<string, unknown> | undefined
  )?.["content"] ?? "") as string;
  const message = responseBody["message"];

  logger.info(
    `[${fileName}] content length: ${
      typeof rawContent === "string" ? rawContent.length : 0
    }`,
  );

  logger.info(
    `[${fileName}] thinking length: ${
      typeof (responseBody as any)?.message?.thinking === "string"
        ? (responseBody as any).message.thinking.length
        : 0
    }`,
  );

  if (!rawContent.trim()) {
    const error = "Ollama returned an empty message content.";
    logger.error(`[${fileName}] ${error}`);
    return { extraction: null, error, repairs: [] };
  }

  try {
    const { extraction, repairs } = parseAndValidate(rawContent, fileName);
    logger.info(
      `[${fileName}] Extraction successful. ` +
        `Vendor='${extraction.vendor_name}', ` +
        `Total=${extraction.total}, ` +
        `LineItems=${extraction.line_items.length}` +
        (repairs.length > 0 ? ` | Repairs=${repairs.length}` : ""),
    );
    return { extraction, error: null, repairs };
  } catch (err: unknown) {
    const error = err instanceof Error ? err.message : String(err);
    logger.error(`[${fileName}] ${error}`);
    return { extraction: null, error, repairs: [] };
  }
}
