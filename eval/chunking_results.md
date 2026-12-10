## Chunking experiment (Employee Handbook, questions 15 to 35)

Same embedding model, same hybrid search, same re-ranker, same questions. Only the chunk size changes.

| Setting | Chunks | Average words per chunk | Right chapter in top 5 | Right subsection in top 5 | Right subsection is top result |
| --- | --- | --- | --- | --- | --- |
| One chunk per `##` chapter | 27 | 464 | 19/21 | 0/21 | 0/21 |
| One chunk per `###` subsection | 196 | 59 | 21/21 | 21/21 | 17/21 |

A chapter-sized chunk has no subsection, so it can only be cited as a whole chapter (for example "19. On-Call and Out-of-Hours Support"), never as 19.3. That is why its subsection columns are 0.

| # | Chapter chunks: right chapter | Subsection chunks: right subsection |
| --- | --- | --- |
| 15 | yes | yes |
| 16 | yes | yes |
| 17 | yes | yes |
| 18 | yes | yes |
| 19 | yes | yes |
| 20 | yes | yes |
| 21 | yes | yes |
| 22 | yes | yes |
| 23 | yes | yes |
| 24 | yes | yes |
| 25 | yes | yes |
| 26 | yes | yes |
| 27 | yes | yes |
| 28 | yes | yes |
| 29 | yes | yes |
| 30 | yes | yes |
| 31 | NO | yes |
| 32 | yes | yes |
| 33 | NO | yes |
| 34 | yes | yes |
| 35 | yes | yes |
