# Prompt Engineering and AI Assistance Log

## Overview

This project was developed using a **human-in-the-loop** workflow. AI coding assistants (**Cursor**, **ChatGPT**, and local **Ollama** models) were used to accelerate implementation, debugging, validation design, forensic audits, code review, documentation, and UI development.

**Important:** All architectural decisions, validation rules, tradeoffs, git commits, and submission packaging were reviewed and approved by the developer. AI suggestions were not applied blindly — prompts often included explicit constraints (no UI, no database, no per-receipt hacks, preserve audit integrity).

### Tools Used

| Tool | Role |
|------|------|
| **Cursor (Agent)** | Primary implementation, refactors, audits, regression fixes, Next.js UI |
| **ChatGPT** | Architecture review, validation redesign, consolidation planning |
| **Ollama (`llama3:latest`)** | Runtime LLM for structured extraction (not used for code generation) |

### Repository Outcomes (High Level)

| Area | Result |
|------|--------|
| Pipeline | OCR → regex → LLM → repair → **verify** → tiered validate → calibrate → CSV + evidence |
| Trust layer | `repair.ts`, `verify.ts`, `ocrGrounding.ts`, evidence JSON per document |
| Validation | Critical / soft / warning tiers aligned to AP business priority |
| Accuracy | Regex-first anchors, decimal-shift OCR handling, shared `dateParsing.ts` |
| Evaluation | `evaluate.ts`, `benchmark.ts`, `extractionMetrics.ts` |
| UI | Next.js 15 web app (`web/`) with drag-drop, paste, SSE progress, CSV download |
| Docs | `README.md`, `NOTES.md`, this file |

---

## Final Guiding Principle (Used Throughout)

Prioritize:

1. Correct **vendor** extraction  
2. Correct **total** extraction  
3. **OCR-grounded** evidence  
4. **Explainable** validation  
5. **Human-review** workflows (PASS / REVIEW / FAIL)

Do **not** optimize for perfect line-item extraction if it harms overall receipt trust. Favor practical business value over architectural complexity.

---

# Part A — ChatGPT Planning Phases

*These prompts were used for structured planning, review, and consolidation before and during implementation.*

---

## Phase 1: Architecture Review

### Objective

Review the existing OCR-to-structured-data extraction pipeline and identify weaknesses affecting reliability, maintainability, and validation accuracy.

### Prompt

```
Analyze the current repository and evaluate:

* OCR ingestion flow
* Extraction pipeline
* Validation strategy
* Calibration logic
* Repair mechanisms
* Evidence grounding approach

Identify:

1. Architectural duplication
2. Sources of false failures
3. Potential hallucination risks
4. Maintainability concerns
5. Opportunities to improve business-focused validation

Do not immediately rewrite code.

First provide:

* Current architecture assessment
* Key bottlenecks
* Recommended priorities
* Risk analysis

Focus on practical improvements rather than over-engineering.
```

### Outcome

Identified that validation was flat (all issues treated equally), OCR grounding was duplicated, and the pipeline lacked a reconciliation layer between LLM output and OCR text. Led to verify layer + tiered validation design.

---

## Phase 2: Validation Redesign

### Objective

Replace flat validation with business-priority-based validation.

### Prompt

```
Redesign the validation framework using severity tiers.

Requirements:

Critical Issues:
* Missing vendor
* Missing total
* Unsupported total
* Currency hallucination
* Empty OCR
* Required fields not grounded in OCR

Soft Issues:
* Vendor OCR mismatch
* Date formatting concerns
* Subtotal/total inconsistencies
* Low OCR confidence indicators

Warnings:
* Line-item math inconsistencies
* Missing optional fields
* Partial extraction quality issues

Goals:
* Avoid failing receipts for non-critical issues
* Align validation with real AP workflows
* Improve reviewer confidence
* Reduce false negatives

Provide a clear implementation plan before modifying code.
```

### Outcome

Implemented in `validator.ts` and `types.ts` as `critical_issues`, `soft_issues`, and `warnings`. Calibrator updated so line-item math alone cannot FAIL a receipt with correct header fields.

---

## Phase 3: Evidence-Aware Verification

### Objective

Prevent duplicate validation checks when evidence has already been established.

### Prompt

```
Review validator and verification modules.

If verification already establishes:
verified_in_ocr = true

the validator should avoid repeating OCR existence checks.

Requirements:
* Propagate evidence between stages
* Eliminate contradictory results
* Reduce duplicate logic
* Preserve auditability

Provide minimal-complexity implementation.
```

### Outcome

`verify.ts` writes per-field evidence; `validate()` accepts optional evidence and skips redundant OCR checks when `verified_in_ocr` is already true.

---

## Phase 4: OCR Grounding Consolidation

### Objective

Remove duplicate OCR matching implementations.

### Prompt

```
Search the repository for duplicated OCR matching logic.

Examples:
* textInOcr()
* vendorMatchesOcr()
* amountAppearsInOcr()

Create a shared utility module.

Requirements:
* Single source of truth
* No behavior regressions
* Minimal API surface
* Clear naming
* Backward compatibility

Refactor all usages.
```

### Outcome

Created `src/ocrGrounding.ts` with shared helpers: `amountAppearsInOcr`, `amountSupportedInOcr`, `vendorMatchesOcr`, `vendorLooksLikeAddress`.

---

## Phase 5: Pipeline Simplification

### Objective

Remove duplicate processing stages.

### Prompt

```
Audit the extraction pipeline.

Identify:
* Duplicate repair passes
* Redundant validation
* Unused helper functions
* Dead code paths

Goals:
* Simplify execution flow
* Reduce maintenance burden
* Preserve functionality
* Improve readability

Output an updated pipeline diagram before implementing changes.
```

### Outcome

Repair consolidated inside `extractor.ts` flow; single verify pass before validate; pipeline diagram updated in `README.md`.

---

## Phase 6: Calibration Improvements

### Objective

Make final status decisions business-aware.

### Prompt

```
Redesign PASS / REVIEW / FAIL classification.

Rules:

FAIL:
* Any critical issue
* Confidence < 0.60

REVIEW:
* Soft issues present
* Confidence between 0.60 and 0.80

PASS:
* No critical issues
* No soft issues
* Confidence >= 0.80

Requirements:
* Human-review-friendly reasoning
* Explainable decisions
* Clear status rationale
* Structured status reasons

Prefix reasons with:
[CRITICAL]
[SOFT]
[WARN]
```

### Outcome

Implemented in `calibrator.ts` with tiered penalties and prefixed `status_reasons`. FAIL is driven by critical issues, not warnings.

---

## Phase 7: Codebase Cleanup

### Objective

Improve readability and maintainability.

### Prompt

```
Perform a cleanup pass.

Tasks:
* Remove dead code
* Remove obsolete comments
* Remove duplicate utilities
* Eliminate unused imports
* Simplify overly verbose sections
* Preserve behavior

Avoid introducing new abstractions unless they reduce complexity.
```

### Outcome

Removed verbose file headers and section dividers; kept comments only at business-rule boundaries (verify overrides, validation tiers, total ranking).

---

## Phase 8: Documentation Refresh

### Objective

Ensure documentation matches implementation.

### Prompt

```
Review README and documentation.

Update:
* Pipeline architecture
* Validation rules
* Evidence model
* CSV output definitions
* Status classifications
* Usage instructions

Ensure documentation reflects actual system behavior.
Do not document planned features.
```

### Outcome

Updated `README.md` (pipeline diagram, status tiers, CLI + UI usage). Created `NOTES.md` (approach, tradeoffs, production next steps, Loom demo receipts).

---

## Phase 9: Submission Readiness Review

### Objective

Evaluate project readiness for reviewer evaluation.

### Prompt

```
Perform a comprehensive review of:
* Architecture
* Validation logic
* Maintainability
* Readability
* Documentation
* Extraction quality
* Reviewer experience

Provide:
* Strengths
* Weaknesses
* Risks
* Suggested final improvements

Score each category and provide an overall submission readiness assessment.

Focus on practical reviewer expectations rather than theoretical perfection.
```

### Outcome

Identified gaps: `NOTES.md`, `prompts.md`, Loom walkthrough. Strengths: trust layer, evidence JSON, tiered validation, honest FAIL on bad OCR.

---

# Part B — Cursor Implementation Phases

*These prompts were used in Cursor during active development. Each phase maps to concrete code changes.*

---

## Phase 10: Trust Layer Foundation

### Objective

Add schema repair, OCR-aware validation, hallucination detection, and weighted calibration.

### Prompt (Cursor)

```
You are a Senior Staff Engineer reviewing a document extraction pipeline.

Current Architecture:
Receipt/Image → OCR (Tesseract.js) → LLM Extraction (Ollama) → Validator → Calibrator → CSV Output

Current Problems:
1. LLM occasionally hallucinates values.
2. Wrong totals can still receive PASS.
3. Currency can be incorrect.
4. Validator only validates extracted data and does not compare against OCR text.
5. Line item extraction is inconsistent.
6. Confidence scoring is too simplistic.

Goal: Improve trustworthiness and auditability.

DO NOT build UI. DO NOT build authentication. DO NOT build database storage.
DO NOT add unnecessary abstractions. Focus only on extraction quality.

Tasks:
- TASK 1: Create src/repair.ts (normalize field names, coerce numbers, trim, drop empty line items)
- TASK 2: OCR-aware validation (vendor/total/date/currency in OCR)
- TASK 3: Hallucination detection (unsupported totals, currency_hallucination)
- TASK 4: Weighted calibrator penalties
- TASK 5: Strict PASS/REVIEW/FAIL rules
- TASK 6: Human-readable status_reasons
- TASK 7: Extended CSV columns (issues, warnings, ocr_word_count, status_reasons)

Make minimal targeted changes. Show files modified and why each improves trustworthiness.
```

### Outcome

Created `repair.ts`; extended `validator.ts`, `calibrator.ts`, `exporter.ts`, `pipeline.ts`.

---

## Phase 11: Accuracy Layer (Regex + Verify + Evidence)

### Objective

Increase vendor, date, total, and status accuracy with regex anchors and multi-pass verification.

### Prompt (Cursor)

```
Act as a Senior ML Engineer and Document AI Architect.

Do not add UI. Do not add database. Do not add deployment.
Focus only on extraction accuracy.

Goal: Increase Vendor Accuracy, Date Accuracy, Total Accuracy, and Status Accuracy.

Implement:
1. Evaluation framework
2. Regex-first total extraction
3. Regex-first date extraction
4. Vendor candidate extraction
5. Multi-pass verification
6. Evidence tracking
7. Model benchmarking support

For every change:
- Explain why it improves accuracy.
- Show expected failure cases.
- Keep architecture simple.
- Do not rewrite working code.
```

### Outcome

Created `regexExtract.ts`, `verify.ts`, `evaluate.ts`, `benchmark.ts`, evidence JSON export, `eval/ground_truth.example.json`.

---

## Phase 12: Post-Run Extraction Hardening (45-Receipt Batch)

### Objective

Fix extractor schema drift and strengthen regex after large batch showed extraction as primary bottleneck.

### Prompt (Cursor)

```
We have completed a large-scale run (45 receipts). Results indicate extraction layer is the primary bottleneck.

Current statistics: PASS: 7, REVIEW: 1, FAIL: 37
Top failures: total_mismatch, invalid_date_format, missing_total, missing_vendor_name,
total_not_found_in_ocr, currency_hallucination

Objective: Improve extraction accuracy and reduce false FAILs WITHOUT weakening audit integrity.

Rules:
1. Do NOT remove validation rules.
2. Do NOT make validator more permissive.
3. Do NOT downgrade issues unless strong business reason.
4. Maintain audit-first design.
5. Every extracted value must be traceable to OCR evidence.

Tasks: Improve extractor prompt + 2-shot examples, JSON repair logging, stronger total/date regex,
evidence per field, extraction_metrics.json, benchmark per-model metrics.
```

### Outcome

Strengthened `extractor.ts` system prompt; added `extractionMetrics.ts`; improved `regexExtract.ts` patterns.

---

## Phase 13: Forensic Post-Run Audit

### Objective

Full audit of results without new features — identify false PASS/FAIL and root causes.

### Prompt (Cursor)

```
You are acting as a Senior Staff Engineer and AI Systems Auditor.
The pipeline has already been executed.

Your task is NOT to implement new features.

Perform a full post-run forensic analysis using:
output/results.csv, pipeline.log, evidence/, debug/, ocr_logs/, and all source files.

Determine whether every extracted value, validation result, confidence score, and final status is correct.

Steps: execution statistics, verify every FAIL, detect false FAILs and false PASSes,
audit confidence logic, audit OCR quality, root cause ranking, production recommendations.
```

### Outcome

Generated audit findings (verification ranking bugs, subtotal overrides, date parsing gaps). Informed Phases 14–16.

---

## Phase 14: Verification Layer Fixes

### Objective

Fix total candidate ranking and date parsing only — no architecture redesign.

### Prompt (Cursor)

```
Fix the verification layer and date parsing only.

Do NOT perform large refactors. Do NOT redesign architecture.
Do NOT add UI, database, queues, caching, or deployment.

Task 1 — Fix total candidate ranking (subtotal ranked above grand total).
Priority: GRAND TOTAL → TOTAL INCLUSIVE → CASH → TOTAL → deprioritize GST summary subtotals.

Task 2 — Fix date parsing (DD/MM/YY, DDMMYYYY, strip prefixes, normalize for validator).

Task 3 — Regression tests in verify-fix-test.ts for known bad cases.
```

### Outcome

Updated `regexExtract.ts` ranking; created `dateParsing.ts`; fixed `verify.ts` decimal-shift (500 → 5.00); added `verify-fix-test.ts`.

---

## Phase 15: Currency & Anti-Hallucination Pass

### Objective

Fix Malaysian receipt £ hallucination and global currency rules.

### Prompt (Cursor)

```
Do NOT add new features or architectural changes.
Focus only on extraction accuracy and auditability based on evidence files.

TASK 1 — Fix currency extraction (e.g. X00016469671: £ on Malaysian receipt → reject/infer RM).
TASK 2 — Strengthen verify overrides (prefer regex CASH/total_inclusive over wrong LLM magnitude).
TASK 3 — Vendor address detection (don't accept street address as vendor name).
```

### Outcome

Currency grounding in `verify.ts`; `vendorLooksLikeAddress()` in `ocrGrounding.ts`; regex total priority fixes.

---

## Phase 16: Senior Code Review + Targeted P0/P1 Fixes

### Objective

Full `src/` review; implement only high-confidence fixes.

### Prompt (Cursor) — Review

```
You are performing a senior-level code review of the entire TypeScript invoice extraction pipeline.

Do NOT add new features. Improve accuracy, reliability, auditability, and performance
while preserving architecture.

Review every file under src/ for: logic bugs, accuracy problems, duplicate validation,
performance issues, and maintainability.
```

### Prompt (Cursor) — Implementation

```
Implement ONLY the following fixes.

Priority P0:
1. Boundary-aware amountInOcr matching.
2. Persist verified extraction even when original LLM extraction is null.
3. Add import-safe main() guard in pipeline.ts.

Priority P1:
4. Improve date parsing (strip Date:/Tarikh:, trailing times, loose fallback).
5. Prevent subtotal candidates from verification overrides (disallow subtotal, bottom_region_amount).

Do not change architecture. Do not modify OCR, exporter, benchmark, or calibrator scoring.
Run npm run build after implementation.
```

### Outcome

Boundary-aware matching; evidence persistence; `pipeline.ts` main guard; date prefix stripping; subtotal blocked from overrides.

---

## Phase 17: Final Stabilization (Tiered Validation)

### Objective

Stop false FAILs when header fields are correct but line items are imperfect.

### Prompt (Cursor)

```
FINAL stabilization pass before submission. NOT feature development.
Do NOT add UI, databases, or new abstraction layers.

Many receipts FAIL because of line_item_math_mismatch / subtotal_mismatch
even when vendor, total, date, currency are correct.

Business priority: Vendor → Total → Date → Currency → Tax → Subtotal → Line Items.

TASK 1 — Validation severity tiers (critical → FAIL, soft → REVIEW, warnings → informational).
TASK 2 — Calibrator: FAIL only on critical; REVIEW on soft or mid confidence; PASS when clean.
TASK 3 — CSV sorted FAIL → REVIEW → PASS, lowest confidence first.
```

### Outcome

Tiered `validator.ts` + `calibrator.ts`; `exporter.ts` sort; reduced false FAIL rate on good header extractions.

---

## Phase 18: Assignment Strategy & High-Impact Fixes

### Objective

Align work with S4 assignment deadline; fix false PASS totals and CSV usability.

### Prompts (Cursor)

```
@S4.pdf — This is the assignment. What is the best way from now until tomorrow noon?
Don't code, just discuss.
```

```
No — first fix the high-impact things, then the CSV filter, then we will decide.
```

```
I don't want per-receipt hacks. Fixes must work globally for any receipt the interviewer tests.
```

```
Fix all loose ends — stop hallucination. Why is invalid_date_format on almost every FAIL? Fix that too.
```

```
I ran npm start — verify output against input images.
```

### Outcome

Ship plan: trust > new features; global regex/verify rules; `dateParsing.ts` shared module; CSV sort; `NOTES.md`; no receipt-specific hacks. Demo set: 68890 (500→5.00), 68887 (720→7.20), 68885 (honest FAIL).

---

## Phase 19: Pre-Submission Cleanup & Git

### Objective

Clean comments, create NOTES, push to git.

### Prompt (Cursor)

```
Push to git before proceeding. Remove heavy comments from code — keep only crucial ones.
Then create the notes files.
```

### Outcome

Comment cleanup across `src/`; `NOTES.md` created; committed and pushed to `main`.

---

## Phase 20: Web UI (Next.js)

### Objective

Drag-drop / paste upload, live progress during Ollama, downloadable CSV.

### Prompts (Cursor)

```
Make a workable UI: drag-drop or paste images, downloadable CSV after processing.
Show loading animation while LLM is running so users aren't annoyed.
```

```
Why HTML? Can't we use React, Next.js, and modern UI libraries?
```

### Outcome

`web/` Next.js 15 app: Tailwind, shadcn-style components, react-dropzone, Framer Motion loader, SSE progress via `/api/process`. Run with `npm run ui`.

---

# Part C — Prompt → Implementation Map

| Prompt theme | Key files | What changed |
|--------------|-----------|--------------|
| Schema repair | `repair.ts`, `extractor.ts` | Normalise LLM field names before validation |
| OCR-aware validate | `validator.ts`, `ocrGrounding.ts` | Cross-check extraction against OCR text |
| Regex anchors | `regexExtract.ts` | Ranked total/date/vendor/currency candidates |
| Verify / evidence | `verify.ts`, `evidence/*.json` | Reconcile LLM vs OCR; per-field audit trail |
| Tiered validation | `validator.ts`, `types.ts` | critical / soft / warnings |
| Business calibrator | `calibrator.ts` | FAIL on critical only; explainable reasons |
| Date parsing | `dateParsing.ts` | Global formats, prefix strip, normalise |
| False PASS fixes | `verify.ts`, `regexExtract.ts` | Decimal-shift, magnitude overrides |
| Evaluation | `evaluate.ts`, `benchmark.ts` | Ground-truth accuracy + model comparison |
| CSV / metrics | `exporter.ts`, `extractionMetrics.ts` | Reviewer-friendly sort + run diagnostics |
| Regression tests | `verify-fix-test.ts` | Known bad cases without full 45-doc run |
| Web UI | `web/app/*`, `web/components/*` | Upload, SSE progress, CSV download |
| Documentation | `README.md`, `NOTES.md`, `prompts.md` | Submission deliverables |

---

# Part D — What Was NOT Automated

The developer explicitly rejected or deferred several AI suggestions:

| Suggestion | Decision |
|------------|----------|
| Second vision LLM before deadline | **Deferred** — ship trust layer on OCR text first |
| Per-receipt regex hacks | **Rejected** — global rules only |
| Weakening validator to inflate PASS rate | **Rejected** — audit integrity preserved |
| Database / auth / queues | **Out of scope** per assignment |
| Running `ollama run` during pipeline | **Avoided** — causes timeouts; use API only |

---

# Part E — How to Reproduce AI-Assisted Workflow

1. Clone repo and read `README.md` + `NOTES.md`.  
2. Run CLI batch: `npm start` (full `input/` folder).  
3. Run web UI: `npm run ui` → http://localhost:3000.  
4. Run regression: `npx tsx src/verify-fix-test.ts`.  
5. Run evaluation (with labels): `npm run evaluate`.  
6. Inspect `output/results.csv`, `output/evidence/`, `output/ocr_logs/` for audit trail.

---

*Document prepared for Presolve360 Round 2 submission. Cursor transcript reference: development session `fb2efd46-b34e-4b30-be02-24dd5e48bc2f`.*
