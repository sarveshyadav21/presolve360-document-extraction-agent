export type PipelineStage =
  | "ocr"
  | "regex"
  | "llm"
  | "verify"
  | "validate"
  | "calibrate"
  | "done";

export interface ProgressEvent {
  type: "progress";
  fileName: string;
  fileIndex: number;
  fileTotal: number;
  stage: PipelineStage;
  message?: string;
}

export interface StartEvent {
  type: "start";
  total: number;
  model: string;
}

export interface CompleteEvent {
  type: "complete";
  summary: { total: number; pass: number; review: number; fail: number };
  preview: ResultPreview[];
  csv: string;
  fileName: string;
}

export interface ErrorEvent {
  type: "error";
  message: string;
}

export type StreamEvent = StartEvent | ProgressEvent | CompleteEvent | ErrorEvent;

export interface ResultPreview {
  file_name: string;
  vendor_name: string | null;
  date: string | null;
  total: number | null;
  currency: string | null;
  confidence: number;
  status: string;
  issues: string[];
}

export const STAGE_LABELS: Record<PipelineStage, string> = {
  ocr: "OCR",
  regex: "Regex anchors",
  llm: "AI extraction",
  verify: "Verify",
  validate: "Validate",
  calibrate: "Confidence",
  done: "Done",
};

export async function processWithStream(
  files: File[],
  onEvent: (event: StreamEvent) => void,
): Promise<void> {
  const formData = new FormData();
  for (const file of files) {
    formData.append("files", file);
  }

  const res = await fetch("/api/process", { method: "POST", body: formData });
  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error ?? "Processing failed");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split("\n\n");
    buffer = chunks.pop() ?? "";

    for (const chunk of chunks) {
      const line = chunk.trim();
      if (!line.startsWith("data: ")) continue;
      try {
        onEvent(JSON.parse(line.slice(6)) as StreamEvent);
      } catch {
        // ignore malformed chunks
      }
    }
  }
}

export function downloadCsv(csv: string, fileName: string): void {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}
