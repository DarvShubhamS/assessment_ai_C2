## Retrieval experiment (questions 1 to 35)

Same chunks and same questions. Only the search strategy changes. Each search leg returns 20 candidates.

| Strategy | Right section is top result (hit@1) | Right section in top 5 (recall@5) |
| --- | --- | --- |
| Keyword only (BM25) | 23/35 | 34/35 |
| Vector only | 33/35 | 35/35 |
| Hybrid (BM25 + vector, RRF) | 28/35 | 34/35 |
| Keyword only, then re-rank | 31/35 | 34/35 |
| Vector only, then re-rank | 31/35 | 35/35 |
| Hybrid, then re-rank (what the assistant uses) | 31/35 | 35/35 |
