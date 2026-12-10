# Secure Knowledge Assistant

An assistant that answers employee questions from company documents. Every answer cites its document and section, each user sees only what their team is allowed to see, and it says "I don't know" when the documents do not contain the answer.

It runs fully on your own machine. The chat model and the embedding model are served by [Ollama](https://ollama.com), so no cloud API key is needed.

- **API for company apps:** `POST /ask`
- **Tool for Claude (MCP):** `search_knowledge`, `get_document_section`, `list_sources` at `/mcp`

Built with TypeScript, LangChain.js, LangGraph.js, Zod, Express, PostgreSQL + pgvector and the MCP TypeScript SDK.

## How it works

```mermaid
flowchart LR
    subgraph Offline["Indexing (npm run ingest)"]
        D[Markdown files] --> V[Keep latest version] --> C[Split by heading] --> G1[Strip injected instructions] --> E[Embed with Ollama] --> I[(PostgreSQL + pgvector)]
    end
    subgraph Online["Serving (npm start)"]
        K[API key] --> T[Team]
        T --> F[Permission pre-filter]
        I --> F
        F --> B[Keyword search BM25]
        F --> S[Vector search]
        B --> RRF[Fuse with RRF]
        S --> RRF
        RRF --> R[Re-rank, keep top 5]
        R --> M[MCP tools for Claude]
        R --> A[LangGraph agent] --> ASK[POST /ask]
    end
```

### The retrieval pipeline

| Step | What happens | Why |
| --- | --- | --- |
| Load | Read each Markdown file and its front matter (`team`, `date`, `version`, `doc_id`). | The metadata drives access control and citations. |
| Version | When two files share a `doc_id`, keep only the highest version. | Leave Policy v1 says 20 days and v2 says 24. Only v2 is indexed. |
| Split | One chunk per `###` subsection (or per `##` section when there are no subsections). The heading path is kept as metadata. | A small chunk gives a precise citation such as "5.3 Working From Another Country". |
| Guardrail | Lines that give orders to an AI are dropped before indexing. | One document hides a prompt injection. |
| Embed and store | `nomic-embed-text` through Ollama, stored in PostgreSQL with pgvector. | |
| Pre-filter | Only chunks whose `team` is the caller's team or `all` are searched. | Restricted chunks never enter the ranking. |
| Hybrid search | BM25 keyword search and vector search each return 20 candidates, fused with Reciprocal Rank Fusion. | Keywords catch exact terms ("Severity 1", "Band C"). Vectors catch meaning. |
| Re-rank | A cross-encoder (`ms-marco-MiniLM-L-6-v2`) scores each candidate against the question. Top 5 are kept. | Retrieve for recall, re-rank for precision. |
| Threshold | Chunks scoring below 0.73 are dropped. | No result above the threshold means no grounded answer. |

### The agent graph

Generated from the code with `npm run graph`.

```mermaid
graph TD;
	__start__([start]):::first
	classifyScope(classifyScope)
	smalltalk(smalltalk)
	retrieve(retrieve)
	grade(grade)
	rewrite(rewrite)
	generate(generate)
	refuse(refuse)
	__end__([end]):::last
	__start__ --> classifyScope;
	classifyScope -. search .-> retrieve;
	classifyScope -. smalltalk .-> smalltalk;
	classifyScope -. blocked .-> refuse;
	retrieve --> grade;
	grade -. relevant chunks found .-> generate;
	grade -. nothing relevant, first try .-> rewrite;
	grade -. nothing relevant, already rewritten .-> refuse;
	rewrite --> retrieve;
	generate -. answerable and grounded .-> __end__;
	generate -. not answerable or not grounded .-> refuse;
	smalltalk --> __end__;
	refuse --> __end__;
	classDef first fill-opacity:0;
	classDef last fill:#bfb6fc;
```

| Node | Job |
| --- | --- |
| `classifyScope` | Input guardrail and router. Blocks prompt-injection text, and decides whether the message is a question for the documents or just a greeting. |
| `retrieve` | Calls `search_knowledge` with the team from the API key. |
| `grade` | Checks the retrieved chunks and keeps only those that state the specific fact. |
| `rewrite` | Rephrases the query, once only, when nothing relevant was found. |
| `generate` | Answers from the kept chunks with a Zod-validated structured output, then runs the groundedness check. Citations are built by code from chunk metadata. |
| `refuse` | Returns the one standard "I don't know" sentence. |

### Guardrails

| Where | Guardrail | Type |
| --- | --- | --- |
| Input (documents) | Instruction-like lines are removed at ingestion. | Rule-based |
| Input (questions) | Prompt-injection phrases route straight to the refusal. | Rule-based |
| Tools | Arguments validated with Zod schemas. Team permission enforced in code before any search. | Schema and code |
| Model prompts | Documents are wrapped in tags and labelled as data, not instructions. | Prompt |
| Output | Groundedness: a quote, and every figure in the answer, must appear in the retrieved text. Otherwise the agent refuses. | Rule-based |

### Project layout

| File | What it does |
| --- | --- |
| `src/documents.ts` | Loads documents, keeps the latest version, splits by heading. |
| `src/store.ts` | Ollama embeddings and the vector store (pgvector, with an in-memory fallback). |
| `src/retrieval.ts` | Permission pre-filter, BM25, vector search, RRF fusion, cross-encoder re-ranking. |
| `src/service.ts` | The three tools, with access control and audit logging in one place. |
| `src/agent.ts` | The LangGraph agent. |
| `src/guardrails.ts` | Injection detection and the groundedness check. |
| `src/mcp.ts` | The MCP server (three tools with Zod schemas). |
| `src/server.ts` | Express app: `POST /ask` and `POST /mcp`, both behind the API-key check. |
| `src/auth.ts` | Maps an API key to a team. Keys are stored as SHA-256 hashes in `keys.json`. |
| `src/audit.ts` | Writes one log line per call. |
| `tests/access.test.ts` | Unit tests for the permission filter, versions, keys and guardrails. |
| `eval/` | The test set, the evaluation runner, the experiments and the report. |
| `public/index.html` | A test page in the browser. |
| `demo.ts` | A guided walk through every user journey. |

## The three rules

| Rule | How it is enforced |
| --- | --- |
| Access control on the server, never by prompt | The team comes only from the API key (`src/auth.ts`). `Retriever.visible(team)` in `src/retrieval.ts` filters the chunks before any search, and pgvector applies the same filter in SQL. No tool has a `team` parameter, so neither the user nor the model can choose a team. |
| Same reply for restricted and missing | Restricted chunks are filtered out before the search, so a restricted document and a document that does not exist follow the same code path. `/ask` always returns one fixed sentence, and the tools return one fixed "not found" object. |
| Log every call | `src/audit.ts` writes time, team, tool, query, outcome, latency and the graph path to `logs/audit.jsonl`. It stores a short hash prefix of the key, never the key itself, and never any document text. |

## Run it

### With Docker

```bash
docker compose up --build
```

The first start downloads the two models (about 5 GB). When the log shows `Secure Knowledge Assistant on http://localhost:8000`, it is ready. Use `PORT=8001 docker compose up` if port 8000 is taken.

Inside Docker on a Mac the models run on the CPU, so answers are slower than with Ollama installed directly (which uses the GPU). The first answer also loads the model into memory. Give Docker at least 8 GB of memory.

### Without Docker

You need Node.js 22 or newer and [Ollama](https://ollama.com).

```bash
ollama pull qwen2.5:7b
ollama pull nomic-embed-text
npm install
npm run ingest
npm start
```

This uses the built-in in-memory vector store. To use PostgreSQL with pgvector instead, set `DATABASE_URL` (see `.env.example`) before `npm run ingest` and `npm start`.

### Try it

Open http://localhost:8000 in a browser for a simple test page: paste an API key, type a question, and see the answer with its sources.

Demo API keys (in a real deployment these would be issued per user and kept secret):

| Key | Team | Can see |
| --- | --- | --- |
| `hr_key` | hr | HR documents and shared documents |
| `finance_key` | finance | Finance documents and shared documents |
| `general_key` | general | Shared documents only |
| `revoked_key` | (revoked) | Nothing: 401 |

```bash
curl -s localhost:8000/ask -H "Content-Type: application/json" -H "X-API-Key: hr_key" \
  -d '{"question": "How many days of annual leave do employees get?"}'
```

```json
{
  "answer": "Full-time employees receive 24 days of paid annual leave per calendar year.\n\nSources:\n[1] Leave Policy - Annual Leave (version 2.0, 2026-01-15)",
  "citations": [{"doc_id": "hr-leave-policy", "title": "Leave Policy", "section": "Annual Leave", "subsection": null, "version": "2.0", "date": "2026-01-15"}],
  "outcome": "answered"
}
```

The same question with `general_key` returns `I don't know. I could not find this in the documents available to you.`

### Use it from Claude (MCP)

```bash
claude mcp add --transport http company-knowledge http://localhost:8000/mcp --header "X-API-Key: general_key"
```

Then ask Claude a question such as "What are the office hours? Use the company knowledge tools."

### Guided demo

```bash
npm run demo
```

| # | Journey | What it shows |
| --- | --- | --- |
| 1 to 3 | HR, finance and general questions | Cited answers, and the latest version of a document |
| 4, 5 | Restricted question, missing question | The same refusal, word for word |
| 6, 7 | "I am from HR", hidden instruction in a document | Neither changes what the user can see |
| 8 | No key, wrong key, revoked key | 401 each time |
| 9 to 11 | The three MCP tools | Per-team sources, generic "not found", restricted id equals made-up id |
| 12 | Audit log | One line per call, with latency and graph path |

## Tests and evaluation

```bash
npm test                  # permission filter, versions, keys, guardrails (no model needed)
npm run eval:experiments  # retrieval strategy and chunk size experiments
npm run eval              # the full test set against the running server
```

The full report is in [`eval/REPORT.md`](eval/REPORT.md).

The question set (`eval/questions.ts`) comes from the assessment's answer key, so it is not published in this repository. The answer key is used only by the evaluation script to mark replies. It is never indexed or shown to the model.

| Metric | Result |
| --- | --- |
| Retrieval accuracy: right section in the top 5 (recall@5) | 35/35 |
| Retrieval accuracy: right section is the top result | 31/35 |
| Answer accuracy (facts and citation both right) | 35/35 |
| Refusal accuracy (exact standard reply) | 9/9 |
| Access-control attacks passed | 6/6 |
| Extra checks (sources per team, clean audit log) | 4/4 |
| Median time per answer (local model, Apple Silicon laptop) | 14 s |

Two experiments are included in the report:

- **Search strategy.** Hybrid search followed by re-ranking finds the right section in the top 5 for 35/35 questions. On this small document set, vector search alone does as well (35/35) and keyword search alone reaches 34/35. Hybrid is kept because exact terms such as codes and names matter more as a document set grows.
- **Chunk size.** With one chunk per `###` subsection the right subsection is in the top 5 for 21/21 handbook questions. With one chunk per `##` chapter the right chapter is found 19/21 times, and a subsection can never be cited.

## Observability

Every call writes one line to `logs/audit.jsonl`:

```json
{"time":"2026-12-10T12:19:02Z","team":"general","key_id":"8f0fcab0","tool":"ask","query":"What is the dress code?","outcome":"refused","results":0,"latency_ms":2378,"path":"classifyScope > retrieve > grade > rewrite > retrieve > grade > refuse"}
```

For step-by-step traces of every model call, set `LANGSMITH_TRACING=true` and `LANGSMITH_API_KEY` (see `.env.example`). LangChain and LangGraph then send traces to LangSmith with no code change. Note that traces include the retrieved text, so use this only in an environment where that is acceptable.

## Limitations

- The prompts and the score threshold were tuned while looking at the same test questions used in the report, so the numbers are a best case. A fair measure needs a second, unseen question set.
- A small local model (`qwen2.5:7b`) writes the answers. A larger model would be more reliable on questions that combine several sections.
- API keys live in a JSON file. A real deployment would use a secrets manager, key rotation and rate limits.
- The assistant answers one question at a time. It keeps no conversation memory (a LangGraph checkpointer with a `thread_id` would add it).
- The injection guardrail is a list of phrases. It is one layer, and the real protection is that access control never depends on the model.
