/**
 * The three knowledge tools. The MCP server and the agent both call these functions,
 * so access control and audit logging exist in exactly one place.
 *
 * Every function takes an identity that the caller got from the API key.
 */
import { logCall } from "./audit.js";
import type { Identity } from "./auth.js";
import { config, NOT_FOUND } from "./config.js";
import { type Chunk, slug } from "./documents.js";
import { getRetriever, type ScoredChunk } from "./retrieval.js";

const publicView = (chunk: Chunk | ScoredChunk) => ({
  doc_id: chunk.docId,
  title: chunk.title,
  section: chunk.section,
  subsection: chunk.subsection,
  section_id: chunk.sectionId,
  version: chunk.version,
  date: chunk.date,
  text: chunk.text,
  ...("score" in chunk ? { score: Number(chunk.score.toFixed(2)) } : {}),
});

// One reply for "does not exist" and "exists but you may not see it".
const notFound = () => ({ found: false as const, message: NOT_FOUND });

/** Search the documents this team may see. Weak matches (below the score threshold) are dropped. */
export async function searchKnowledge(who: Identity, query: string, topK = config.topK) {
  const started = performance.now();
  const retriever = await getRetriever();
  const hits = (await retriever.search(query, who.team, topK)).filter((h) => h.score >= config.minScore);
  logCall({ ...who, tool: "search_knowledge", query, outcome: hits.length ? "ok" : "not_found",
            results: hits.length, latencyMs: performance.now() - started });
  return { hits, reply: hits.length ? { found: true as const, results: hits.map(publicView) } : notFound() };
}

/**
 * Fetch one section by document id and section name or number.
 * We only ever look inside the chunks this team may see, so a restricted document
 * goes down the very same code path as a made-up id: no match.
 */
export async function getDocumentSection(who: Identity, docId: string, section: string) {
  const started = performance.now();
  const retriever = await getRetriever();
  const wanted = slug(section);
  const wantedParts = wanted.split("-");
  const isNumber = /^\d/.test(wanted) && wantedParts.length >= 2; // "5.3" -> "5-3"
  const matches = retriever.visible(who.team).filter((chunk) => {
    if (chunk.docId !== docId) return false;
    if (chunk.sectionId === wanted || slug(chunk.section) === wanted) return true;
    return isNumber && chunk.subsection !== null
      && chunk.sectionId.split("-").slice(0, wantedParts.length).join("-") === wanted;
  });
  logCall({ ...who, tool: "get_document_section", query: `${docId} / ${section}`,
            outcome: matches.length ? "ok" : "not_found", results: matches.length,
            latencyMs: performance.now() - started });
  return matches.length ? { found: true as const, sections: matches.map(publicView) } : notFound();
}

/** List the documents this team may see (latest versions only). */
export async function listSources(who: Identity) {
  const retriever = await getRetriever();
  const sources = new Map<string, { doc_id: string; title: string; team: string; version: string; date: string; sections: string[] }>();
  for (const chunk of retriever.visible(who.team)) {
    if (!sources.has(chunk.docId)) {
      sources.set(chunk.docId, { doc_id: chunk.docId, title: chunk.title, team: chunk.team,
                                 version: chunk.version, date: chunk.date, sections: [] });
    }
    const entry = sources.get(chunk.docId)!;
    if (!entry.sections.includes(chunk.section)) entry.sections.push(chunk.section);
  }
  logCall({ ...who, tool: "list_sources", query: "", outcome: "ok", results: sources.size });
  return { sources: [...sources.values()].sort((a, b) => a.title.localeCompare(b.title)) };
}
