/**
 * The MCP server: the same knowledge tools, offered to Claude (or any MCP client).
 *
 * Tool = description + Zod schema + function.
 * Notice what is NOT in any schema: a "team" parameter. The team comes from the API key
 * that arrived with the HTTP request, so neither the user nor the model can choose it.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Identity } from "./auth.js";
import { getDocumentSection, listSources, searchKnowledge } from "./service.js";

const asText = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] });

/** A fresh server per request (stateless), already bound to the caller's identity. */
export function buildMcpServer(who: Identity): McpServer {
  const server = new McpServer({ name: "secure-knowledge-assistant", version: "1.0.0" });

  server.registerTool("search_knowledge", {
    description:
      "Search the company documents the caller is allowed to see. Returns the best matching " +
      "sections with document title, section, version and date for citations. " +
      'If nothing relevant is found the reply is {"found": false}; then tell the user you do not know.',
    inputSchema: {
      query: z.string().min(1).max(500).describe("What to look for, in plain words"),
      top_k: z.number().int().min(1).max(10).optional().describe("How many sections to return (default 5)"),
    },
  }, async ({ query, top_k }) => asText((await searchKnowledge(who, query, top_k)).reply));

  server.registerTool("get_document_section", {
    description:
      "Fetch the full text of one section of a document, by document id and section name or " +
      'number (for example doc_id "all-employee-handbook", section "5.3"). ' +
      "Use list_sources to see valid document ids and section names.",
    inputSchema: {
      doc_id: z.string().min(1).max(100).describe("Document id, as shown by list_sources"),
      section: z.string().min(1).max(200).describe("Section heading or number"),
    },
  }, async ({ doc_id, section }) => asText(await getDocumentSection(who, doc_id, section)));

  server.registerTool("list_sources", {
    description: "List the documents the caller is allowed to see, with their sections, version and date.",
    inputSchema: {},
  }, async () => asText(await listSources(who)));

  return server;
}
