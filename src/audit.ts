/**
 * Audit log and observability: one JSON line per call.
 *
 * We record: time, team, tool, query, outcome, how long it took, and (for the agent)
 * the path it took through the graph.
 * We never record the raw API key (only a short hash prefix) or any document text.
 *
 * For full step-by-step traces, set LANGSMITH_TRACING=true and LANGSMITH_API_KEY:
 * LangChain and LangGraph then send traces to LangSmith with no code changes.
 */
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

export interface AuditEntry {
  team: string | null;
  keyId?: string | null;
  tool: string;       // ask | search_knowledge | get_document_section | list_sources | mcp
  query: string;
  outcome: string;    // ok | not_found | answered | refused | smalltalk | unauthorized
  results?: number;   // how many chunks or documents were returned (a count, not content)
  latencyMs?: number;
  path?: string[];    // the graph nodes the agent visited, in order
}

export function logCall(entry: AuditEntry): void {
  const line = {
    time: new Date().toISOString().slice(0, 19) + "Z",
    team: entry.team,
    key_id: entry.keyId ?? null,
    tool: entry.tool,
    query: entry.query.slice(0, 300),
    outcome: entry.outcome,
    results: entry.results ?? 0,
    ...(entry.latencyMs !== undefined ? { latency_ms: Math.round(entry.latencyMs) } : {}),
    ...(entry.path ? { path: entry.path.join(" > ") } : {}),
  };
  fs.mkdirSync(path.dirname(config.auditLog), { recursive: true });
  fs.appendFileSync(config.auditLog, JSON.stringify(line) + "\n");
}
