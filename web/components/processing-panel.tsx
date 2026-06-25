"use client";

import { AnimatePresence, motion } from "framer-motion";
import { Brain, ScanLine, Sparkles } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { STAGE_LABELS, type PipelineStage, type ProgressEvent } from "@/lib/api";
import { cn } from "@/lib/utils";

const STAGES: PipelineStage[] = [
  "ocr",
  "regex",
  "llm",
  "verify",
  "validate",
  "calibrate",
];

interface ProcessingPanelProps {
  progress: number;
  current: ProgressEvent | null;
  fileStatuses: Map<string, { stage: PipelineStage; message?: string }>;
  model: string;
}

export function ProcessingPanel({
  progress,
  current,
  fileStatuses,
  model,
}: ProcessingPanelProps) {
  const activeStage = current?.stage ?? "ocr";
  const isLlm = activeStage === "llm";

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold">Processing documents</h2>
          <p className="text-sm text-muted-foreground">
            Model: <span className="font-mono text-foreground">{model}</span>
          </p>
        </div>
        {current && (
          <Badge variant="secondary">
            {current.fileIndex + 1} / {current.fileTotal}
          </Badge>
        )}
      </div>

      <Progress value={progress} className="h-2.5" />

      <div className="flex flex-wrap gap-2">
        {STAGES.map((stage) => {
          const idx = STAGES.indexOf(stage);
          const activeIdx = STAGES.indexOf(activeStage === "done" ? "calibrate" : activeStage);
          const isActive = stage === activeStage;
          const isDone = idx < activeIdx || activeStage === "done";

          return (
            <span
              key={stage}
              className={cn(
                "rounded-full border px-3 py-1 text-xs font-medium transition-all",
                isActive && "border-primary bg-primary/20 text-primary",
                isDone && !isActive && "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
                !isActive && !isDone && "border-border text-muted-foreground",
                isActive && stage === "llm" && "animate-pulse",
              )}
            >
              {STAGE_LABELS[stage]}
            </span>
          );
        })}
      </div>

      <AnimatePresence mode="wait">
        <motion.div
          key={isLlm ? "llm" : activeStage}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.25 }}
          className={cn(
            "relative overflow-hidden rounded-xl border p-6",
            isLlm ? "border-primary/40 bg-primary/5" : "border-border bg-muted/20",
          )}
        >
          {isLlm && (
            <motion.div
              className="pointer-events-none absolute inset-0 bg-gradient-to-r from-transparent via-primary/10 to-transparent"
              animate={{ x: ["-100%", "100%"] }}
              transition={{ repeat: Infinity, duration: 2, ease: "linear" }}
            />
          )}

          <div className="relative flex items-start gap-4">
            <div
              className={cn(
                "flex h-12 w-12 shrink-0 items-center justify-center rounded-xl",
                isLlm ? "bg-primary/20 text-primary" : "bg-secondary text-foreground",
              )}
            >
              {isLlm ? (
                <motion.div
                  animate={{ rotate: [0, 8, -8, 0] }}
                  transition={{ repeat: Infinity, duration: 2 }}
                >
                  <Brain className="h-6 w-6" />
                </motion.div>
              ) : activeStage === "ocr" ? (
                <ScanLine className="h-6 w-6" />
              ) : (
                <Sparkles className="h-6 w-6" />
              )}
            </div>

            <div className="min-w-0 flex-1">
              <p className="font-medium">
                {current?.message ?? STAGE_LABELS[activeStage]}
              </p>
              {current && (
                <p className="mt-1 truncate text-sm text-muted-foreground">
                  {current.fileName}
                </p>
              )}
              {isLlm && (
                <div className="mt-3 flex gap-1">
                  {[0, 1, 2].map((i) => (
                    <motion.span
                      key={i}
                      className="h-2 w-2 rounded-full bg-primary"
                      animate={{ opacity: [0.3, 1, 0.3], scale: [0.8, 1.2, 0.8] }}
                      transition={{ repeat: Infinity, duration: 1.2, delay: i * 0.2 }}
                    />
                  ))}
                  <span className="ml-2 text-xs text-muted-foreground">
                    Local AI is reading the receipt — this step takes the longest
                  </span>
                </div>
              )}
            </div>
          </div>
        </motion.div>
      </AnimatePresence>

      {fileStatuses.size > 0 && (
        <ul className="max-h-48 space-y-1 overflow-y-auto rounded-lg border bg-muted/10 p-2 text-sm">
          {[...fileStatuses.entries()].map(([name, { stage, message }]) => (
            <li key={name} className="flex items-center justify-between gap-2 px-2 py-1">
              <span className="truncate">{name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {message ?? STAGE_LABELS[stage]}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
