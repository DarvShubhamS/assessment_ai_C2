/**
 * Offline indexing: run once, before any question arrives.   npm run ingest
 *
 *   Load -> keep latest version -> Split -> Embed -> Store
 */
import { loadChunks } from "./documents.js";
import { buildIndex } from "./store.js";

const chunks = loadChunks();
const documents = new Set(chunks.map((c) => c.docId)).size;
console.log(`Loaded ${documents} documents, split into ${chunks.length} chunks. Embedding...`);
await buildIndex(chunks);
