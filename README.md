# Document Extraction & Validation Agent — TypeScript

A deterministic document extraction pipeline that OCRs invoices/receipts, extracts structured data via a local LLM, validates it with business rules, and outputs a reviewer-friendly CSV.

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime | Node.js ≥ 18 |
| Language | TypeScript (strict) |
| OCR | `tesseract.js` (WASM — no binary install needed) |
| PDF parsing | `pdf-parse` (direct text) |
| LLM extraction | Ollama `qwen3:4b` via HTTP |
| Validation | Custom deterministic rules |
| Schema validation | `zod` |
| CSV output | `csv-stringify` |
| Logging | `winston` |

## Prerequisites

1. **Node.js ≥ 18** installed
2. **Ollama** running locally
   ```bash
   ollama serve
   ollama pull qwen3:4b
   ```

## Setup

```bash
# 1. Install dependencies
npm install

# 2. Copy env (already done — .env is pre-configured)
# Edit .env if Ollama runs on a different port

# 3. Drop your invoice images or PDFs into ./input/
#    Supported: .png, .jpg, .jpeg, .pdf
```

## Running

```bash
# Run the pipeline (tsx — no compile step needed)
npm start

# Or with hot-reload during development
npm run dev

# Or compile first, then run
npm run build:run
```

## Output

| File | Description |
|---|---|
| `output/results.csv` | Main reviewer CSV with one row per document |
| `output/pipeline.log` | Full structured log of all pipeline events |
| `output/ocr_logs/<filename>.txt` | Raw OCR text per document (audit trail) |

## CSV Columns

| Column | Description |
|---|---|
| `file_name` | Source filename |
| `file_path` | Absolute path |
| `ocr_success` | OCR completed without error |
| `extraction_success` | LLM returned valid JSON |
| `extraction_error` | Error message if extraction failed |
| `vendor_name` | Extracted vendor name |
| `date` | Invoice date (as found on document) |
| `currency` | Currency code or symbol |
| `subtotal` | Subtotal amount |
| `tax` | Tax amount |
| `total` | Grand total |
| `line_items_count` | Number of line items |
| `line_items_json` | Full line items as JSON |
| `validation_issues` | Hard failures (pipe-delimited) |
| `validation_warnings` | Soft warnings (pipe-delimited) |
| `confidence` | Score in [0.0, 1.0] |
| `status` | PASS / REVIEW / FAIL |
| `status_reasons` | Human-readable explanation |
| `raw_text_preview` | First 300 chars of OCR text |

## Status Thresholds

| Status | Confidence |
|---|---|
| PASS | ≥ 0.80 |
| REVIEW | ≥ 0.50 |
| FAIL | < 0.50 |

## Confidence Formula

```
confidence = 1.0 - (issues × 0.20) - (warnings × 0.05)
             clamped to [0.0, 1.0]
```

## Architecture

```
Documents (PNG/JPG/PDF)
        │
        ▼
   ┌─────────────┐
   │  ocr.ts     │  Tesseract.js + pdf-parse → raw text
   └──────┬──────┘
          ▼
   ┌──────────────┐
   │ extractor.ts │  Ollama qwen3:4b → InvoiceExtraction (Zod validated)
   └──────┬───────┘
          ▼
   ┌──────────────┐
   │ validator.ts │  7 deterministic checks → ValidationResult
   └──────┬───────┘
          ▼
   ┌──────────────┐
   │calibrator.ts │  confidence score + PASS/REVIEW/FAIL
   └──────┬───────┘
          ▼
   ┌──────────────┐
   │ exporter.ts  │  → output/results.csv
   └──────────────┘
```

## Project Structure

```
typescript_version/
├── package.json
├── tsconfig.json
├── .env
├── src/
│   ├── types.ts       # All interfaces and enums
│   ├── config.ts      # Env vars, paths, logger
│   ├── ocr.ts         # Tesseract.js + PDF extraction
│   ├── extractor.ts   # Ollama HTTP client
│   ├── validator.ts   # Deterministic validation rules
│   ├── calibrator.ts  # Confidence scoring
│   ├── exporter.ts    # CSV output
│   └── pipeline.ts    # Orchestrator (entry point)
├── input/             # Drop documents here
└── output/            # Generated at runtime
    ├── results.csv
    ├── pipeline.log
    └── ocr_logs/
```
