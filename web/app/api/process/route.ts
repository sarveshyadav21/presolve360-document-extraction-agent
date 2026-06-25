import "@/lib/load-env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { ensureDirectories, OLLAMA_MODEL, SUPPORTED_EXTENSIONS } from "@agent/config.js";
import { recordsToCsv } from "@agent/exporter.js";
import { processFiles } from "@agent/pipeline.js";
import type { PipelineRecord } from "@agent/types.js";

const MAX_FILES = 50;
const MAX_FILE_BYTES = 20 * 1024 * 1024;

function sendSse(controller: ReadableStreamDefaultController, payload: unknown) {
  controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`));
}

function recordSummary(records: PipelineRecord[]) {
  return {
    total: records.length,
    pass: records.filter((r) => r.status === "PASS").length,
    review: records.filter((r) => r.status === "REVIEW").length,
    fail: records.filter((r) => r.status === "FAIL").length,
  };
}

function recordPreview(records: PipelineRecord[]) {
  return records.map((r) => ({
    file_name: r.file_name,
    vendor_name: r.extraction?.vendor_name ?? null,
    date: r.extraction?.date ?? null,
    total: r.extraction?.total ?? null,
    currency: r.extraction?.currency ?? null,
    confidence: r.confidence,
    status: r.status,
    issues: r.validation_issues,
  }));
}

function cleanupDir(dir: string | undefined) {
  if (!dir || !fs.existsSync(dir)) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // best-effort cleanup
  }
}

export async function POST(req: Request) {
  const formData = await req.formData();
  const entries = formData.getAll("files").filter((f): f is File => f instanceof File);

  if (!entries.length) {
    return Response.json({ error: "No files uploaded." }, { status: 400 });
  }

  if (entries.length > MAX_FILES) {
    return Response.json({ error: `Maximum ${MAX_FILES} files per batch.` }, { status: 400 });
  }

  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "doc-extract-"));
  const filePaths: string[] = [];

  for (const file of entries) {
    const ext = path.extname(file.name).toLowerCase();
    if (!SUPPORTED_EXTENSIONS.has(ext)) {
      cleanupDir(uploadDir);
      return Response.json({ error: `Unsupported file type: ${ext || "(none)"}` }, { status: 400 });
    }
    if (file.size > MAX_FILE_BYTES) {
      cleanupDir(uploadDir);
      return Response.json({ error: `${file.name} exceeds 20 MB limit.` }, { status: 400 });
    }

    const safeName = path.basename(file.name).replace(/[^\w.\-() ]+/g, "_") || "upload.bin";
    const dest = path.join(uploadDir, safeName);
    const buffer = Buffer.from(await file.arrayBuffer());
    fs.writeFileSync(dest, buffer);
    filePaths.push(dest);
  }

  const stream = new ReadableStream({
    async start(controller) {
      try {
        ensureDirectories();
        sendSse(controller, { type: "start", total: filePaths.length, model: OLLAMA_MODEL });

        const records = await processFiles(
          filePaths,
          { skipEvidenceFile: true },
          (event) => sendSse(controller, { type: "progress", ...event }),
        );

        sendSse(controller, {
          type: "complete",
          summary: recordSummary(records),
          preview: recordPreview(records),
          csv: recordsToCsv(records),
          fileName: `extraction_results_${new Date().toISOString().slice(0, 10)}.csv`,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sendSse(controller, { type: "error", message });
      } finally {
        cleanupDir(uploadDir);
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
