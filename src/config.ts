/** All settings in one place. Every value can be overridden with an environment variable. */
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = (name: string, fallback: string) => process.env[name] ?? fallback;

export const config = {
  // Where the company documents live, and where we keep keys, logs and the local index.
  docsDir: env("DOCS_DIR", path.join(ROOT, "docs")),
  keysFile: env("KEYS_FILE", path.join(ROOT, "keys.json")),
  auditLog: env("AUDIT_LOG", path.join(ROOT, "logs", "audit.jsonl")),
  memoryIndexFile: env("MEMORY_INDEX_FILE", path.join(ROOT, "data", "index.json")),
  port: Number(env("PORT", "8000")),

  // Vector store. With DATABASE_URL set we use PostgreSQL + pgvector (the production path).
  // Without it we fall back to a small in-memory store, so the project also runs with no database.
  databaseUrl: process.env.DATABASE_URL,
  tableName: env("PG_TABLE", "knowledge_chunks"),

  // Local models served by Ollama (no cloud API key needed).
  ollamaUrl: env("OLLAMA_BASE_URL", "http://localhost:11434"),
  chatModel: env("LLM_MODEL", "qwen2.5:7b"),
  embedModel: env("EMBED_MODEL", "nomic-embed-text"),
  // Cross-encoder used for re-ranking. Runs in Node, downloaded once on first use.
  rerankModel: env("RERANK_MODEL", "Xenova/ms-marco-MiniLM-L-6-v2"),

  // "subsection" = one chunk per ### heading (precise citations).
  // "chapter"    = one chunk per ## heading (only used in the chunking experiment).
  chunkMode: env("CHUNK_MODE", "subsection") as "subsection" | "chapter",

  candidates: Number(env("CANDIDATES", "20")), // how many chunks each search leg returns
  topK: Number(env("TOP_K", "5")),             // how many chunks survive re-ranking
  rrfK: 60,                                    // the usual constant in Reciprocal Rank Fusion
  minScore: Number(env("MIN_SCORE", "0.73")),  // re-rank score (0 to 1) below this = "not relevant"
};

// The ONE reply for "not in the documents" AND "you are not allowed to see it".
// Because it is the same string, a user cannot tell a restricted document from a missing one.
export const REFUSAL = "I don't know. I could not find this in the documents available to you.";
export const NOT_FOUND = "No matching content was found.";
