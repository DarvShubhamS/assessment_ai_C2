/**
 * Step 3 of the RAG pipeline: Retrieve.
 *
 *   pre-filter by team -> keyword search (BM25) + vector search -> fuse with RRF -> re-rank
 *
 * "Retrieve for recall, re-rank for precision."
 * The team filter runs first, in code. Chunks a team may not see never enter any search.
 */
import { AutoModelForSequenceClassification, AutoTokenizer } from "@huggingface/transformers";
import { config } from "./config.js";
import { type Chunk, loadChunks, withHeader } from "./documents.js";
import { embedQuery, openIndex, type VectorIndex } from "./store.js";

export interface ScoredChunk extends Chunk { score: number }

/** hr -> [hr, all]; finance -> [finance, all]; general -> [all]. */
export const allowedTeams = (team: string) => [team, "all"];

// ---- Keyword leg: BM25 ---------------------------------------------------------------

const tokenize = (text: string) => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];

/** BM25 scores a chunk by how many of the query's words it contains; rare words count more. */
class BM25 {
  private termCounts: Map<string, number>[];
  private lengths: number[];
  private avgLength: number;
  private docFrequency = new Map<string, number>();

  constructor(private chunks: Chunk[], private k1 = 1.5, private b = 0.75) {
    this.termCounts = chunks.map((chunk) => {
      const counts = new Map<string, number>();
      for (const term of tokenize(withHeader(chunk))) counts.set(term, (counts.get(term) ?? 0) + 1);
      for (const term of counts.keys()) this.docFrequency.set(term, (this.docFrequency.get(term) ?? 0) + 1);
      return counts;
    });
    this.lengths = this.termCounts.map((counts) => [...counts.values()].reduce((a, n) => a + n, 0));
    this.avgLength = this.lengths.reduce((a, n) => a + n, 0) / Math.max(chunks.length, 1);
  }

  search(query: string, k: number): Chunk[] {
    const terms = [...new Set(tokenize(query))];
    const n = this.chunks.length;
    const scored = this.chunks.map((chunk, i) => {
      let score = 0;
      for (const term of terms) {
        const tf = this.termCounts[i].get(term);
        if (!tf) continue;
        const df = this.docFrequency.get(term)!;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        score += (idf * tf * (this.k1 + 1)) / (tf + this.k1 * (1 - this.b + (this.b * this.lengths[i]) / this.avgLength));
      }
      return { chunk, score };
    });
    return scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, k).map((s) => s.chunk);
  }
}

// ---- Fusion: Reciprocal Rank Fusion -----------------------------------------------------

/** RRF(d) = sum of 1 / (k + rank). Uses ranks only, so BM25 and cosine scores never need the same scale. */
export function rrf(lists: string[][], k = config.rrfK): string[] {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((id, i) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + i + 1)));
  }
  return [...scores].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

// ---- Re-ranking: cross-encoder ------------------------------------------------------------

let reranker: Promise<{ tokenizer: any; model: any }> | undefined;
const loadReranker = () =>
  (reranker ??= (async () => ({
    tokenizer: await AutoTokenizer.from_pretrained(config.rerankModel),
    model: await AutoModelForSequenceClassification.from_pretrained(config.rerankModel),
  }))());

/** The cross-encoder reads the question and one chunk TOGETHER and gives a relevance score from 0 to 1. */
async function rerank(query: string, chunks: Chunk[]): Promise<ScoredChunk[]> {
  if (chunks.length === 0) return [];
  const { tokenizer, model } = await loadReranker();
  const inputs = tokenizer(chunks.map(() => query), {
    text_pair: chunks.map(withHeader), padding: true, truncation: true,
  });
  const { logits } = await model(inputs);
  const scores: number[][] = logits.sigmoid().tolist();
  return chunks.map((chunk, i) => ({ ...chunk, score: scores[i][0] })).sort((a, b) => b.score - a.score);
}

// ---- The retriever ---------------------------------------------------------------------

export class Retriever {
  private byId: Map<string, Chunk>;
  private keywordIndexes = new Map<string, BM25>();

  constructor(readonly chunks: Chunk[], private index: VectorIndex) {
    this.byId = new Map(chunks.map((c) => [c.chunkId, c]));
  }

  /** The access control: the chunks this team is allowed to see. Everything else starts from this list. */
  visible(team: string): Chunk[] {
    const teams = allowedTeams(team);
    return this.chunks.filter((c) => teams.includes(c.team) && c.status === "current");
  }

  private keywordIndex(team: string): BM25 {
    if (!this.keywordIndexes.has(team)) this.keywordIndexes.set(team, new BM25(this.visible(team)));
    return this.keywordIndexes.get(team)!;
  }

  /** Returns the best chunks with their re-rank score. `mode` and `useRerank` exist for the retrieval experiment. */
  async search(query: string, team: string, topK = config.topK,
               mode: "hybrid" | "vector" | "keyword" = "hybrid", useRerank = true): Promise<ScoredChunk[]> {
    if (!query.trim()) return [];
    const lists: string[][] = [];
    if (mode !== "vector") {
      lists.push(this.keywordIndex(team).search(query, config.candidates).map((c) => c.chunkId));
    }
    if (mode !== "keyword") {
      const hits = await this.index.search(await embedQuery(query), allowedTeams(team), config.candidates);
      lists.push(hits.map((h) => h.chunkId));
    }
    // Defence in depth: whatever the stores returned, only chunks from visible() can go further.
    const visibleIds = new Set(this.visible(team).map((c) => c.chunkId));
    const candidates = rrf(lists).filter((id) => visibleIds.has(id)).slice(0, config.candidates)
      .map((id) => this.byId.get(id)!);
    if (!useRerank) return candidates.slice(0, topK).map((chunk) => ({ ...chunk, score: 0 }));
    return (await rerank(query, candidates)).slice(0, topK);
  }

  async warmUp() { await loadReranker(); }
  async close() { await this.index.close(); }
}

let shared: Promise<Retriever> | undefined;
export const getRetriever = () =>
  (shared ??= (async () => {
    const chunks = loadChunks();
    return new Retriever(chunks, await openIndex(chunks));
  })());
