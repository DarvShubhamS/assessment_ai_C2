/**
 * The HTTP server (Express).   npm start
 *
 *   POST /ask   - ask the agent a question            (API key required)
 *   POST /mcp   - the MCP server for Claude           (API key required)
 *   GET  /health                                      (open, no data)
 *   GET  /        - a test page that calls POST /ask  (open, no data)
 *
 * Both protected routes run the same key check first. No valid key = 401, nothing else happens.
 */
import path from "node:path";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { answerQuestion } from "./agent.js";
import { logCall } from "./audit.js";
import { identify, type Identity, keyFromHeaders } from "./auth.js";
import { config, ROOT } from "./config.js";
import { buildMcpServer } from "./mcp.js";
import { getRetriever } from "./retrieval.js";

const app = express();
app.use(express.json({ limit: "100kb" }));

/** Authentication: turn the API key into a team, or stop the request with 401. */
const requireKey = (tool: string) => (req: Request, res: Response, next: NextFunction) => {
  const who = identify(keyFromHeaders(req.headers));
  if (!who.team) {
    logCall({ team: null, keyId: who.keyId, tool, query: "", outcome: "unauthorized" });
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  res.locals.who = who as Identity;
  next();
};

// A small test page for humans at http://localhost:8000/ (it calls POST /ask like any other client).
app.use(express.static(path.join(ROOT, "public")));

app.get("/health", (_req, res) => { res.json({ status: "ok" }); });

const AskBody = z.object({ question: z.string().trim().min(1).max(1000) });

app.post("/ask", requireKey("ask"), async (req, res) => {
  const who: Identity = res.locals.who;
  const body = AskBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Send JSON like {\"question\": \"...\"} (1 to 1000 characters)." });
    return;
  }
  const started = performance.now();
  try {
    const result = await answerQuestion(body.data.question, who.team, who.keyId);
    logCall({ ...who, tool: "ask", query: body.data.question, outcome: result.outcome,
              results: result.citations.length, latencyMs: performance.now() - started, path: result.path });
    res.json({ answer: result.answer, citations: result.citations, outcome: result.outcome });
  } catch (error) {
    console.error("ask failed:", error instanceof Error ? error.message : error);
    logCall({ ...who, tool: "ask", query: body.data.question, outcome: "error", latencyMs: performance.now() - started });
    res.status(503).json({ error: "The assistant is temporarily unavailable. Please try again." });
  }
});

// MCP, stateless: each request gets its own server instance bound to the caller's team.
app.post("/mcp", requireKey("mcp"), async (req, res) => {
  const server = buildMcpServer(res.locals.who);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => { void transport.close(); void server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error("mcp failed:", error instanceof Error ? error.message : error);
    if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
  }
});
app.all("/mcp", requireKey("mcp"), (_req, res) => {
  res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed. Use POST." }, id: null });
});

// Load the index and the re-ranker before accepting traffic, so the first question is not slow.
const retriever = await getRetriever();
await retriever.warmUp();
app.listen(config.port, () => {
  console.log(`Secure Knowledge Assistant on http://localhost:${config.port}  (${retriever.chunks.length} chunks, ` +
              `${config.databaseUrl ? "pgvector" : "in-memory store"}, model ${config.chatModel})`);
});
