# Notes — Document Extraction Agent

## Approach

The pipeline treats extraction as a **trust problem**, not a pure accuracy contest. Each receipt moves through OCR → regex anchors → local Ollama LLM → a verify layer → tiered validation → confidence calibration. The LLM proposes structure; deterministic rules decide whether to trust it.

**OCR + regex first.** Tesseract reads images; labelled patterns (Grand Total, CASH, Total Inclusive, etc.) produce ranked candidates for vendor, date, total, and currency before the LLM runs. This gives auditable anchors when the model hallucinates or times out.

**Verify before validate.** `verify.ts` reconciles LLM output with OCR and regex: prefer stronger anchors on totals, fix common decimal-drop OCR (`500` → `5.00` when tax math supports it), reject currency symbols not grounded in text, and normalise dates to `DD/MM/YYYY` when the LLM emits garbage.

**Tiered validation.** Header fields (vendor, total, date, currency) drive PASS/REVIEW/FAIL. Line-item math mismatches are warnings only — a receipt with correct totals should not FAIL because of a bad qty row.

**Confidence is computed, not LLM-reported.** The calibrator applies fixed penalties for critical, soft, and warning issues. Status is FAIL on any critical issue; REVIEW on soft issues or mid-range confidence; PASS when clean and confidence ≥ 0.80.

Outputs: sorted `results.csv` (FAIL first) and per-document `evidence/*.json` showing field-level sources and overrides.

## Tradeoffs

| Choice | Why | Cost |
|--------|-----|------|
| Local Ollama (`llama3` / `qwen3:4b`) on OCR text | No API keys, reproducible, fast enough for batch | Weak on layout; blind to visual structure |
| No vision model in v1 | Ship a working trust layer on deadline | Poor OCR stays poor until pre-processing or vision |
| Regex-heavy totals | Stops false PASS on magnitude errors (500 vs 5.00) | Receipt-specific label noise needs ongoing pattern work |
| Strict anti-hallucination prompt + Zod | Null over guess | More REVIEW/FAIL on illegible docs (intentional) |
| PDF via text layer only | Simple, no rasterisation | Scanned PDFs are skipped |

## Production next steps

1. **Ground-truth eval loop** — `npm run evaluate` against labelled receipts; track vendor/date/total accuracy and false PASS rate.
2. **Gated vision fallback** — run a small vision model only when OCR quality is POOR and regex has no confident total.
3. **Currency inference** — infer `MYR`/`RM` from Malaysian receipt cues when LLM returns null.
4. **Incremental CSV + idempotent reruns** — append or upsert rows so long batches survive interruption.
5. **Observability** — metrics on Ollama latency, timeout rate, verify override counts, and issue histograms.
6. **Human review UI** — surface REVIEW queue with evidence JSON and OCR snippet per field.

## Demo receipts (Loom)

- **X51005568890** — verify corrects OCR decimal shift (500 → 5.00); PASS.
- **X51005568887** — total anchored to 7.20; REVIEW (no false PASS on 720).
- **X51005568885** — illegible OCR; honest FAIL with null extraction.
