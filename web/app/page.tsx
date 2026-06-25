"use client";

import { FileText, Loader2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { ProcessingPanel } from "@/components/processing-panel";
import { ResultsPanel } from "@/components/results-panel";
import { UploadZone } from "@/components/upload-zone";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  downloadCsv,
  processWithStream,
  type CompleteEvent,
  type PipelineStage,
  type ProgressEvent,
  type StreamEvent,
} from "@/lib/api";

type AppPhase = "upload" | "processing" | "results";

export default function HomePage() {
  const [phase, setPhase] = useState<AppPhase>("upload");
  const [files, setFiles] = useState<File[]>([]);
  const [model, setModel] = useState("…");
  const [progress, setProgress] = useState(0);
  const [current, setCurrent] = useState<ProgressEvent | null>(null);
  const [fileStatuses, setFileStatuses] = useState<
    Map<string, { stage: PipelineStage; message?: string }>
  >(new Map());
  const [result, setResult] = useState<CompleteEvent | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then((d) => setModel(d.model ?? "unknown"))
      .catch(() => setModel("offline"));
  }, []);

  const reset = useCallback(() => {
    setPhase("upload");
    setFiles([]);
    setProgress(0);
    setCurrent(null);
    setFileStatuses(new Map());
    setResult(null);
    setError(null);
  }, []);

  const runPipeline = useCallback(async () => {
    if (!files.length) return;

    setPhase("processing");
    setProgress(0);
    setCurrent(null);
    setFileStatuses(new Map());
    setResult(null);
    setError(null);

    try {
      await processWithStream(files, (event: StreamEvent) => {
        if (event.type === "start") {
          setModel(event.model);
        }

        if (event.type === "progress") {
          setCurrent(event);
          setFileStatuses((prev) => {
            const next = new Map(prev);
            next.set(event.fileName, { stage: event.stage, message: event.message });
            return next;
          });

          const fileFraction = (event.fileIndex + stageWeight(event.stage)) / event.fileTotal;
          setProgress(Math.min(99, Math.round(fileFraction * 100)));
        }

        if (event.type === "complete") {
          setProgress(100);
          setResult(event);
          setPhase("results");
        }

        if (event.type === "error") {
          setError(event.message);
          setPhase("upload");
        }
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      setPhase("upload");
    }
  }, [files]);

  return (
    <div className="mx-auto min-h-screen max-w-4xl px-4 py-10 sm:px-6">
      <header className="mb-10 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-4">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/15 text-primary">
            <FileText className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Document Extraction Agent</h1>
            <p className="text-sm text-muted-foreground">
              OCR → regex → local LLM → verify → CSV
            </p>
          </div>
        </div>
        <Badge variant="outline" className="w-fit font-mono text-xs">
          {model}
        </Badge>
      </header>

      {error && (
        <div className="mb-6 rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      <Card className="border-border/60 bg-card/80 backdrop-blur-sm">
        <CardHeader className={phase === "upload" ? "" : "sr-only"}>
          <CardTitle>Upload receipts</CardTitle>
        </CardHeader>
        <CardContent className="p-6">
          {phase === "upload" && (
            <div className="space-y-6">
              <UploadZone files={files} onFilesChange={setFiles} />
              <div className="flex justify-end gap-3">
                <Button
                  variant="ghost"
                  disabled={!files.length}
                  onClick={() => setFiles([])}
                >
                  Clear
                </Button>
                <Button disabled={!files.length} onClick={runPipeline}>
                  Extract & validate
                </Button>
              </div>
            </div>
          )}

          {phase === "processing" && (
            <ProcessingPanel
              progress={progress}
              current={current}
              fileStatuses={fileStatuses}
              model={model}
            />
          )}

          {phase === "results" && result && (
            <ResultsPanel
              result={result}
              onDownload={() => downloadCsv(result.csv, result.fileName)}
              onReset={reset}
            />
          )}
        </CardContent>
      </Card>

      {phase === "processing" && (
        <p className="mt-4 flex items-center justify-center gap-2 text-center text-xs text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" />
          Keep this tab open — processing runs locally via Ollama
        </p>
      )}
    </div>
  );
}

function stageWeight(stage: PipelineStage): number {
  const weights: Record<PipelineStage, number> = {
    ocr: 0.1,
    regex: 0.15,
    llm: 0.55,
    verify: 0.75,
    validate: 0.85,
    calibrate: 0.95,
    done: 1,
  };
  return weights[stage] ?? 0;
}
