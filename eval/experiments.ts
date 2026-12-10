/**
 * Two retrieval experiments. No chat model is needed: these measure retrieval only.   npm run eval:experiments
 *
 *   1. Retrieval strategy: keyword only vs vector only vs hybrid (RRF), with and without re-ranking.
 *   2. Chunk size: one chunk per ## chapter vs one chunk per ### subsection (Employee Handbook).
 *
 * Results are written to eval/retrieval_results.md and eval/chunking_results.md,
 * and `npm run eval` appends both to the report.
 */
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../src/config.js";
import { loadChunks, slug } from "../src/documents.js";
import { Retriever, type ScoredChunk } from "../src/retrieval.js";
import { MemoryIndex } from "../src/store.js";
import { ANSWERABLE } from "./questions.js";

const HB = "all-employee-handbook#";
const ref = (c: ScoredChunk) => `${c.docId}#${slug(c.subsection ?? c.section)}`;
const matched = (groups: string[][], found: string[]) =>
  groups.every((group) => group.some((option) => found.some((f) => f.startsWith(option))));

// ---- 1. Retrieval strategy -----------------------------------------------------------------

async function retrievalExperiment() {
  const chunks = loadChunks("subsection");
  const retriever = new Retriever(chunks, await MemoryIndex.build(chunks));
  const n = ANSWERABLE.length;
  const settings = [
    ["Keyword only (BM25)", "keyword", false], ["Vector only", "vector", false], ["Hybrid (BM25 + vector, RRF)", "hybrid", false],
    ["Keyword only, then re-rank", "keyword", true], ["Vector only, then re-rank", "vector", true],
    ["Hybrid, then re-rank (what the assistant uses)", "hybrid", true],
  ] as const;
  const lines = [
    "## Retrieval experiment (questions 1 to 35)", "",
    "Same chunks and same questions. Only the search strategy changes. Each search leg returns 20 candidates.", "",
    "| Strategy | Right section is top result (hit@1) | Right section in top 5 (recall@5) |", "| --- | --- | --- |",
  ];
  for (const [label, mode, useRerank] of settings) {
    let hit1 = 0, hit5 = 0;
    for (const q of ANSWERABLE) {
      const found = (await retriever.search(q.question, q.team, 5, mode, useRerank)).map(ref);
      if (matched(q.cites, found)) hit5++;
      if (found.length && q.cites[0].some((o) => found[0].startsWith(o))) hit1++;
    }
    lines.push(`| ${label} | ${hit1}/${n} | ${hit5}/${n} |`);
  }
  return lines;
}

// ---- 2. Chunk size ---------------------------------------------------------------------------

const QUESTIONS = ANSWERABLE.filter((q) => q.id >= 15 && q.id <= 35);
/** The handbook subsection numbers that count as correct, e.g. ["19-3-"]. */
const targets = (cites: string[][]) =>
  cites.map((group) => group.filter((o) => o.startsWith(HB)).map((o) => o.slice(HB.length))).filter((g) => g.length);

async function chunkRun(mode: "chapter" | "subsection") {
  const chunks = loadChunks(mode).filter((c) => c.docId === "all-employee-handbook");
  const retriever = new Retriever(chunks, await MemoryIndex.build(chunks));
  const words = Math.round(chunks.reduce((sum, c) => sum + c.text.split(/\s+/).length, 0) / chunks.length);
  let chapter = 0, subsection = 0, top1 = 0;
  const rows: { id: number; chapterOk: boolean; subOk: boolean }[] = [];
  for (const q of QUESTIONS) {
    const results = await retriever.search(q.question, "general", 5);
    const groups = targets(q.cites);
    const gotChapters = results.map((r) => r.section.split(".")[0]);
    const chapterOk = groups.every((g) => g.some((t) => gotChapters.includes(t.split("-")[0])));
    const gotSubs = results.filter((r) => r.subsection).map((r) => r.sectionId);
    const subOk = groups.every((g) => g.some((t) => gotSubs.some((s) => s.startsWith(t))));
    const firstOk = results.length > 0 && results[0].subsection !== null && groups[0].some((t) => results[0].sectionId.startsWith(t));
    chapter += Number(chapterOk); subsection += Number(subOk); top1 += Number(firstOk);
    rows.push({ id: q.id, chapterOk, subOk });
  }
  return { chunks: chunks.length, words, chapter, subsection, top1, rows };
}

async function chunkingExperiment() {
  const n = QUESTIONS.length;
  const big = await chunkRun("chapter");
  const small = await chunkRun("subsection");
  const yes = (b: boolean) => (b ? "yes" : "NO");
  return [
    "## Chunking experiment (Employee Handbook, questions 15 to 35)", "",
    "Same embedding model, same hybrid search, same re-ranker, same questions. Only the chunk size changes.", "",
    "| Setting | Chunks | Average words per chunk | Right chapter in top 5 | Right subsection in top 5 | Right subsection is top result |",
    "| --- | --- | --- | --- | --- | --- |",
    `| One chunk per \`##\` chapter | ${big.chunks} | ${big.words} | ${big.chapter}/${n} | ${big.subsection}/${n} | ${big.top1}/${n} |`,
    `| One chunk per \`###\` subsection | ${small.chunks} | ${small.words} | ${small.chapter}/${n} | ${small.subsection}/${n} | ${small.top1}/${n} |`,
    "",
    "A chapter-sized chunk has no subsection, so it can only be cited as a whole chapter " +
    "(for example \"19. On-Call and Out-of-Hours Support\"), never as 19.3. That is why its subsection columns are 0.", "",
    "| # | Chapter chunks: right chapter | Subsection chunks: right subsection |", "| --- | --- | --- |",
    ...big.rows.map((row, i) => `| ${row.id} | ${yes(row.chapterOk)} | ${yes(small.rows[i].subOk)} |`),
  ];
}

for (const [file, run] of [["retrieval_results.md", retrievalExperiment], ["chunking_results.md", chunkingExperiment]] as const) {
  const lines = await run();
  fs.writeFileSync(path.join(ROOT, "eval", file), lines.join("\n") + "\n");
  console.log(lines.join("\n") + "\n");
}
