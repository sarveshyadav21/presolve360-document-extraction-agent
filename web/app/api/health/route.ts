import "@/lib/load-env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { OLLAMA_MODEL } from "@agent/config.js";

export async function GET() {
  return Response.json({ ok: true, model: OLLAMA_MODEL });
}
