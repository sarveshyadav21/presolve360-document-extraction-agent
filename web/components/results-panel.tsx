"use client";

import { Download } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { CompleteEvent, ResultPreview } from "@/lib/api";
import { cn } from "@/lib/utils";

interface ResultsPanelProps {
  result: CompleteEvent;
  onDownload: () => void;
  onReset: () => void;
}

function statusVariant(status: string): "success" | "warning" | "danger" | "secondary" {
  if (status === "PASS") return "success";
  if (status === "REVIEW") return "warning";
  if (status === "FAIL") return "danger";
  return "secondary";
}

export function ResultsPanel({ result, onDownload, onReset }: ResultsPanelProps) {
  const { summary, preview } = result;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-semibold">Results ready</h2>
          <p className="text-sm text-muted-foreground">
            {summary.total} document{summary.total !== 1 ? "s" : ""} processed · sorted FAIL → REVIEW → PASS
          </p>
        </div>
        <Button onClick={onDownload} size="lg">
          <Download className="h-4 w-4" />
          Download CSV
        </Button>
      </div>

      <div className="flex flex-wrap gap-3">
        <Card className="min-w-[100px] flex-1 border-emerald-500/20 bg-emerald-500/5">
          <CardHeader className="p-4 pb-1">
            <CardDescription>PASS</CardDescription>
            <CardTitle className="text-2xl text-emerald-300">{summary.pass}</CardTitle>
          </CardHeader>
        </Card>
        <Card className="min-w-[100px] flex-1 border-amber-500/20 bg-amber-500/5">
          <CardHeader className="p-4 pb-1">
            <CardDescription>REVIEW</CardDescription>
            <CardTitle className="text-2xl text-amber-300">{summary.review}</CardTitle>
          </CardHeader>
        </Card>
        <Card className="min-w-[100px] flex-1 border-red-500/20 bg-red-500/5">
          <CardHeader className="p-4 pb-1">
            <CardDescription>FAIL</CardDescription>
            <CardTitle className="text-2xl text-red-300">{summary.fail}</CardTitle>
          </CardHeader>
        </Card>
      </div>

      <div className="overflow-hidden rounded-xl border">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/30 text-left text-muted-foreground">
              <th className="px-4 py-3 font-medium">File</th>
              <th className="px-4 py-3 font-medium">Vendor</th>
              <th className="px-4 py-3 font-medium">Date</th>
              <th className="px-4 py-3 font-medium">Total</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 font-medium">Conf.</th>
            </tr>
          </thead>
          <tbody>
            {preview.map((row: ResultPreview) => (
              <tr key={row.file_name} className="border-b border-border/50 last:border-0">
                <td className="max-w-[140px] truncate px-4 py-3 font-mono text-xs">
                  {row.file_name}
                </td>
                <td className="max-w-[160px] truncate px-4 py-3">
                  {row.vendor_name ?? "—"}
                </td>
                <td className="px-4 py-3 whitespace-nowrap">{row.date ?? "—"}</td>
                <td className="px-4 py-3 whitespace-nowrap">
                  {row.total != null
                    ? `${row.currency ? row.currency + " " : ""}${row.total}`
                    : "—"}
                </td>
                <td className="px-4 py-3">
                  <Badge variant={statusVariant(row.status)}>{row.status}</Badge>
                </td>
                <td className={cn("px-4 py-3 font-mono", row.confidence < 0.6 && "text-red-300")}>
                  {row.confidence.toFixed(2)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex justify-end">
        <Button variant="ghost" onClick={onReset}>
          Process more documents
        </Button>
      </div>
    </div>
  );
}
