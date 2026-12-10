/**
 * Step 1 of the RAG pipeline: Load and Split.
 *
 *   Markdown files -> read metadata -> keep the latest version -> split on headings -> chunks
 *
 * The splitting is structure-aware: it follows the Markdown headings and keeps the
 * heading path (document > section > subsection) as metadata, which powers citations.
 */
import fs from "node:fs";
import path from "node:path";
import { FAILSAFE_SCHEMA, load as loadYaml } from "js-yaml";
import { config } from "./config.js";
import { stripInjections } from "./guardrails.js";

export interface Chunk {
  chunkId: string;      // e.g. "hr-leave-policy#annual-leave"
  docId: string;
  title: string;
  team: string;         // "hr" | "finance" | "all": who may see this chunk
  date: string;
  version: string;
  status: string;       // always "current": superseded versions are never indexed
  section: string;      // the ## heading
  subsection: string | null; // the ### heading (Employee Handbook only)
  sectionId: string;    // slug of the most specific heading
  text: string;
}

interface SourceDocument {
  docId: string; title: string; team: string; date: string; version: string; body: string; file: string;
}

/** "Band Structure" -> "band-structure". A stable id for a section. */
export const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** "2.0" -> [2, 0], so versions compare as numbers and not as text. */
const versionParts = (version: string) => (version.match(/\d+/g) ?? ["0"]).map(Number);
const isNewer = (a: string, b: string) => {
  const [x, y] = [versionParts(a), versionParts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
};

/** Loader: split a file into its front matter (metadata) and its body. */
function loadDocument(file: string): SourceDocument {
  const raw = fs.readFileSync(file, "utf8");
  const [, front, ...rest] = raw.split("---");
  const meta = loadYaml(front, { schema: FAILSAFE_SCHEMA }) as Record<string, string>;
  return {
    docId: meta.doc_id, title: meta.title, team: meta.team,
    date: String(meta.date), version: String(meta.version),
    body: rest.join("---"), file: path.basename(file),
  };
}

/** Two files can share a doc_id (Leave Policy v1 and v2). Keep only the newest. */
function latestVersions(docs: SourceDocument[]): SourceDocument[] {
  const best = new Map<string, SourceDocument>();
  for (const doc of docs) {
    const current = best.get(doc.docId);
    if (!current || isNewer(doc.version, current.version)) best.set(doc.docId, doc);
  }
  return [...best.values()];
}

/** Splitter: "## " starts a section, "### " starts a subsection. */
function splitDocument(doc: SourceDocument, mode: "subsection" | "chapter"): Chunk[] {
  const pieces: { section: string; subsection: string | null; text: string }[] = [];
  let section: string | null = null;
  let subsection: string | null = null;
  let lines: string[] = [];
  const flush = () => {
    const text = lines.join("\n").trim();
    if (section && text) pieces.push({ section, subsection, text });
  };

  for (const line of doc.body.split("\n")) {
    if (line.startsWith("## ")) {
      flush(); section = line.slice(3).trim(); subsection = null; lines = [];
    } else if (line.startsWith("### ") && mode === "subsection") {
      flush(); subsection = line.slice(4).trim(); lines = [];
    } else if (line.startsWith("# ")) {
      continue; // the document title, already in the metadata
    } else {
      lines.push(line);
    }
  }
  flush();

  const chunks: Chunk[] = [];
  for (const piece of pieces) {
    const heading = piece.subsection ?? piece.section;
    const text = stripInjections(piece.text, `${doc.file} / ${heading}`);
    if (!text) continue;
    chunks.push({
      chunkId: `${doc.docId}#${slug(heading)}`,
      docId: doc.docId, title: doc.title, team: doc.team, date: doc.date, version: doc.version,
      status: "current", section: piece.section, subsection: piece.subsection,
      sectionId: slug(heading), text,
    });
  }
  return chunks;
}

/** Contextual header: the heading path is put in front of the text before embedding and re-ranking. */
export const withHeader = (chunk: Chunk) =>
  `${[chunk.title, chunk.section, chunk.subsection].filter(Boolean).join(" > ")}\n${chunk.text}`;

export function loadChunks(mode = config.chunkMode, docsDir = config.docsDir): Chunk[] {
  const files = fs.readdirSync(docsDir).filter((f) => f.endsWith(".md")).sort();
  const docs = latestVersions(files.map((f) => loadDocument(path.join(docsDir, f))));
  return docs.flatMap((doc) => splitDocument(doc, mode));
}
