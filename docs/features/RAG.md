# Document ingestion and retrieval

Category knowledge, [private projects](projects.md) and [explicit remote sources](authoritative-kb-readonly.md) have different access and indexing rules. Use this guide for the category knowledge base.

## Trace a citation

| Stage | What to check |
| --- | --- |
| Upload | Verify the original file, global or category assignment, organization and processing status. Inspect [ingestion](../../src/lib/ingest.ts) and [extraction](../../src/lib/document-extractor.ts) if text, sheets or tables are missing. |
| Chunk and embed | Inspect a representative passage, including nearby headings and units. Confirm the configured embedding model, provider availability and dimensions. |
| Store | Check [Qdrant](../../src/lib/vector-store/qdrant.ts), the active collection mapping and payload scope. Organization filters depend on the [tenancy rollout](../tech/AI-API-Setup-Redesign.md). A category search can also include global material. |
| Retrieve | [RAG](../../src/lib/rag.ts) prepares context. Hybrid retrieval combines dense semantic and sparse lexical matches when enabled. Inspect candidate passages before tuning similarity thresholds or the result count. |
| Rerank and answer | Check the [reranker](../../src/lib/reranker.ts) and context limits. Compare quoted evidence with the original. A citation can identify the right file and still omit the row needed to support a claim. |

Create one test file with a unique phrase and a table. Ask for the phrase, a paraphrase, a specific cell and an absent value. Repeat outside the category and organization. Record the retrieved source IDs separately from the answer quality. Change one setting at a time.

## Refresh or replace an index

Back up the originals and current mapping first. Reprocessing can incur OCR and embedding charges. After changing an extractor, reprocess affected files so stored passages reflect the change.

| Goal | Operation |
| --- | --- |
| Reprocess one document | [POST](../../src/app/api/admin/documents/%5BdocId%5D/route.ts) `/api/admin/documents/{docId}?reindex=true`. Check final processing status. |
| Refresh documents and clear cache | [POST](../../src/app/api/admin/refresh/route.ts) `/api/admin/refresh`. The handler no longer distinguishes the old vector and all modes. Inspect errors and missing files. |
| Change embedding model | [POST](../../src/app/api/admin/reindex/route.ts) `/api/admin/reindex` with `embeddingModel`. Use GET for job status and check availability first. |
| Stage a physical generation | Use the [generation manager](../../src/scripts/vector-index-generation.ts) against PostgreSQL and Qdrant. Validate before changing the active mapping. |

Start with `npm run vector-index:report` and `npm run vector-index:build:dry-run`. To limit the operation, append `-- --logical=<name>` with the real logical collection name. Use the same scope for every step. Run `vector-index:build` and `vector-index:validate` via npm, review the validation gates and only then use `vector-index:activate`. Repeat the citation and access tests. Keep the previous generation available for `vector-index:rollback`.
