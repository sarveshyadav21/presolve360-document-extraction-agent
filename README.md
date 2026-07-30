# Document Extraction & Validation Agent

Deterministic pipeline: OCR receipts/invoices, extract structured fields via local LLM, verify against OCR anchors, validate with tiered business rules, export CSV + evidence JSON.

## Tech Stack

| Layer | Technology |
|-------|------------|
| Runtime | Node.js ≥ 18 |
| OCR | Tesseract.js (images), pdf-parse (PDF text layer) |
| LLM | Ollama (`llama3:latest` or `qwen3:4b`) |
| Schema | Zod |
| UI | Next.js 15, Tailwind, shadcn-style components, Framer Motion |
| Output | CSV + per-document evidence JSON |

## Prerequisites
# ollama installation
use command in powershell 
irm https://ollama.com/install.ps1 | iex
or

download using link: https://ollama.com/download/windows

```bash
ollama serve
ollama pull llama3:latest   # or qwen3:4b — set OLLAMA_MODEL in .env
npm install
```

Place documents in `./input/` (`.png`, `.jpg`, `.jpeg`, `.pdf`).

## Run

```bash
npm start          # CLI batch pipeline (input/ folder)
npm run ui         # web UI at http://localhost:3000
npm run build      # typecheck pipeline
npm run ui:build   # production build for web UI
npx tsx src/verify-fix-test.ts   # regression tests (requires output/ocr_logs)
```

### Web UI

Drag & drop or paste receipt images, watch live progress while Ollama runs, then download the sorted CSV.

```bash
ollama serve
npm install
npm run ui
```

Open **http://localhost:3000** — upload up to 50 files (PNG/JPG/PDF) per batch.

## Deployment ($0 Free Tier)

### Render.com (Recommended)
1. Create a **Web Service** on Render connected to this repository.
2. Configure settings:
   - **Runtime**: `Node`
   - **Build Command**: `npm install && npm run build`
   - **Start Command**: `npm run ui:start`
3. Environment Variables:
   - `OLLAMA_API_URL=disabled` (bypasses LLM for $0 cost, running full OCR + Regex extraction).

### Vercel
1. Connect repository on Vercel.
2. Build Command: `npm run build`
3. Environment Variables: `OLLAMA_API_URL=disabled`

## Pipeline

```
Image/PDF
    │
    ▼
 OCR (ocr.ts) ──────────────────────────────┐
    │                                        │
    ▼                                        │
 Regex candidates (regexExtract.ts)         │
    │                                        │
    ▼                                        │
 LLM extraction + schema repair (extractor.ts)
    │                                        │
    ▼                                        │
 Verify — reconcile LLM vs OCR (verify.ts)   │
    │         evidence JSON                  │
    ▼                                        │
 Validate — tiered rules (validator.ts) ◄───┘
    │
    ▼
 Calibrate — PASS / REVIEW / FAIL (calibrator.ts)
    │
    ▼
 CSV + evidence export
```

## Status Definitions

Business priority: **vendor → total → date → currency → tax → subtotal → line items**.

| Status | Rule |
|--------|------|
| **PASS** | No critical or soft validation issues; confidence ≥ 0.80 |
| **REVIEW** | No critical issues; soft issues present **or** confidence 0.60–0.79 |
| **FAIL** | Any critical validation issue |

Line-item math errors alone do **not** FAIL a receipt with correct header fields.

### Validation tiers

| Tier | Effect | Examples |
|------|--------|----------|
| Critical | FAIL | `missing_vendor_name`, `missing_total`, `currency_hallucination`, `total_not_found_in_ocr` (unverified) |
| Soft | REVIEW | `invalid_date_format`, `subtotal_mismatch`, `total_mismatch` (OCR-verified total) |
| Warning | Informational only | `line_item_math_mismatch`, `missing_tax`, `no_line_items` |

## Output Files

| Path | Description |
|------|-------------|
| `output/results.csv` | One row per document — reviewer summary |
| `output/evidence/<stem>_evidence.json` | Field-level evidence, regex candidates, OCR quality |
| `output/ocr_logs/<file>.txt` | Raw OCR transcript |
| `output/pipeline.log` | Structured run log |
| `output/extraction_metrics.json` | Batch aggregates |

## CSV Columns

| Column | Description |
|--------|-------------|
| `file_name` | Source filename |
| `vendor_name` | Verified vendor |
| `date` | Verified date |
| `subtotal` | Extracted subtotal |
| `tax` | Extracted tax |
| `total` | Verified total |
| `currency` | Verified currency |
| `confidence` | 0.0–1.0 deterministic score |
| `status` | PASS / REVIEW / FAIL |
| `issues` | Critical + soft codes (pipe-delimited) |
| `warnings` | Warning codes (pipe-delimited) |
| `status_reasons` | Human-readable tier labels |
| `ocr_word_count` | OCR word count |
| `ocr_quality_score` | OCR quality 0.0–1.0 |
| `ocr_quality_label` | GOOD / MEDIUM / POOR |

## Evidence JSON

Each file under `output/evidence/` contains:

- `ocr_quality` — word count, score, label
- `evidence` — per-field: value, source, confidence, `verified_in_ocr`, `override_reason`
- `regex_candidates` — OCR anchors used by verify
- `schema_repairs` — LLM schema normalizations

## Project Structure

```
src/
  pipeline.ts       — orchestrator
  ocr.ts            — OCR + quality scoring
  regexExtract.ts   — regex-first candidates
  extractor.ts      — Ollama LLM + Zod + repair
  verify.ts         — LLM vs OCR reconciliation
  validator.ts      — tiered validation rules
  calibrator.ts     — confidence + status
  ocrGrounding.ts   — shared OCR text matching
  exporter.ts       — CSV export
  repair.ts         — schema repair (used by extractor)
input/              — source documents
output/             — generated at runtime
```
