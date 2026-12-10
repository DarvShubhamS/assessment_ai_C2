/**
 * Step 2 of the RAG pipeline: Embed and Store.
 *
 * Embeddings come from Ollama (a local model). Vectors are stored in PostgreSQL + pgvector.
 * If no DATABASE_URL is set, a small in-memory store is used instead, so the project
 * still runs on a laptop with no database. Both stores answer the same question:
 * "which of the chunks THIS TEAM MAY SEE are closest to this vector?"
 */
import fs from "node:fs";
import path from "node:path";
import { Document } from "@langchain/core/documents";
import { OllamaEmbeddings } from "@langchain/ollama";
import { PGVectorStore } from "@langchain/pgvector";
import pg from "pg";
import { config } from "./config.js";
import { type Chunk, withHeader } from "./documents.js";

export interface VectorHit { chunkId: string; score: number }

export interface VectorIndex {
  /** Pre-filtering: `teams` limits the search BEFORE similarity is ranked. */
  search(queryVector: number[], teams: string[], k: number): Promise<VectorHit[]>;
  close(): Promise<void>;
}

const embeddings = new OllamaEmbeddings({ model: config.embedModel, baseUrl: config.ollamaUrl });

// nomic-embed-text is trained with these prefixes: one for stored text, one for questions.
export const embedChunks = (chunks: Chunk[]) =>
  embeddings.embedDocuments(chunks.map((c) => `search_document: ${withHeader(c)}`));
export const embedQuery = (query: string) => embeddings.embedQuery(`search_query: ${query}`);

// ---- PostgreSQL + pgvector ---------------------------------------------------------

async function openPgStore(): Promise<PGVectorStore> {
  return PGVectorStore.initialize(embeddings, {
    postgresConnectionOptions: { connectionString: config.databaseUrl },
    tableName: config.tableName,
    distanceStrategy: "cosine",
    scoreNormalization: "similarity", // higher = more alike
  });
}

class PgIndex implements VectorIndex {
  constructor(private store: PGVectorStore) {}

  async search(queryVector: number[], teams: string[], k: number): Promise<VectorHit[]> {
    // The metadata filter becomes a SQL WHERE clause, so restricted rows are never ranked.
    const filter = { team: { in: teams }, status: "current" };
    const hits = await this.store.similaritySearchVectorWithScore(queryVector, k, filter);
    return hits.map(([doc, score]) => ({ chunkId: doc.metadata.chunkId as string, score }));
  }

  async close() { await this.store.end(); }
}

// ---- In-memory fallback ------------------------------------------------------------

const cosine = (a: number[], b: number[]) => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
};

export class MemoryIndex implements VectorIndex {
  constructor(private rows: { chunkId: string; team: string; vector: number[] }[]) {}

  async search(queryVector: number[], teams: string[], k: number): Promise<VectorHit[]> {
    return this.rows
      .filter((row) => teams.includes(row.team)) // pre-filter, then rank
      .map((row) => ({ chunkId: row.chunkId, score: cosine(queryVector, row.vector) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
  }

  async close() {}

  static async build(chunks: Chunk[]): Promise<MemoryIndex> {
    const vectors = await embedChunks(chunks);
    return new MemoryIndex(chunks.map((c, i) => ({ chunkId: c.chunkId, team: c.team, vector: vectors[i] })));
  }
}

// ---- Used by ingest.ts and by the server ---------------------------------------------

/** Embed every chunk and save it. Replaces whatever was indexed before. */
export async function buildIndex(chunks: Chunk[]): Promise<void> {
  const vectors = await embedChunks(chunks);
  if (config.databaseUrl) {
    const pool = new pg.Pool({ connectionString: config.databaseUrl });
    await pool.query(`DROP TABLE IF EXISTS ${config.tableName}`);
    await pool.end();
    const store = await openPgStore();
    const documents = chunks.map((c) => new Document({
      pageContent: withHeader(c),
      metadata: { chunkId: c.chunkId, docId: c.docId, team: c.team, status: c.status, version: c.version, date: c.date },
    }));
    await store.addVectors(vectors, documents);
    await store.end();
    console.log(`Stored ${chunks.length} chunks in PostgreSQL (pgvector), table "${config.tableName}".`);
  } else {
    const rows = chunks.map((c, i) => ({ chunkId: c.chunkId, team: c.team, vector: vectors[i] }));
    fs.mkdirSync(path.dirname(config.memoryIndexFile), { recursive: true });
    fs.writeFileSync(config.memoryIndexFile, JSON.stringify({ model: config.embedModel, rows }));
    console.log(`Stored ${chunks.length} chunks in ${path.relative(process.cwd(), config.memoryIndexFile)} (in-memory store).`);
  }
}

export async function openIndex(chunks: Chunk[]): Promise<VectorIndex> {
  if (config.databaseUrl) return new PgIndex(await openPgStore());
  if (!fs.existsSync(config.memoryIndexFile)) await buildIndex(chunks);
  const saved = JSON.parse(fs.readFileSync(config.memoryIndexFile, "utf8"));
  return new MemoryIndex(saved.rows);
}
