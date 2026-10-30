/** Execute actual query/context bodies with offline boundaries, never the app import graph. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { mergeWithRRF, passesSimilarityThreshold } from './scoring';
import type { QdrantVectorStore } from './qdrant';
import type { buildContext } from '../rag';

function compile(source: string, dependencies: Record<string, unknown>, result: string) {
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  return new Function(...Object.keys(dependencies), `${compiled}\nreturn ${result};`)(...Object.values(dependencies));
}

type Point = { id: string; score: number; payload: { text: string; documentName: string } };
const point = (id: string, score: number): Point => ({ id, score, payload: { text: id, documentName: `${id}.pdf` } });

function offlineStore(collections: Record<string, { dense: Point[]; sparse: Point[] | Error }>) {
  const path = 'src/lib/vector-store/qdrant.ts';
  const parsed = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const declaration = parsed.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'QdrantVectorStore');
  assert.ok(declaration && ts.isClassDeclaration(declaration));
  const methods = declaration.members.filter(node => ts.isMethodDeclaration(node)
    && ['query', 'queryMultipleCollections'].includes(node.name.getText(parsed)));
  assert.equal(methods.length, 2);
  const helpers = parsed.statements.filter(node => ts.isFunctionDeclaration(node)
    && ['tokenizeForSparseVector', 'convertFilter', 'buildOrgAwareFilter'].includes(node.name?.text ?? ''));
  assert.equal(helpers.length, 3);
  const calls: Array<{ collection: string; params: Record<string, unknown> }> = [];
  const warnings: unknown[][] = [];
  const Store = compile(`${helpers.map(node => node.getText(parsed).replace(/^export /, '')).join('\n')}
    class Store {
      async collectionExists(name) { return Object.hasOwn(collections, name); }
      async listCollections() { return Object.keys(collections); }
      ${methods.map(node => node.getText(parsed)).join('\n')}
    }`, {
    collections, mergeWithRRF, ORG_ID_PAYLOAD_KEY: 'organization_id',
    resolveVectorTenancyOrgId: async () => 7,
    console: { log: () => {}, warn: (...args: unknown[]) => warnings.push(args) },
    getClient: () => ({ search: async (collection: string, params: Record<string, unknown>) => {
      calls.push({ collection, params });
      if (Array.isArray(params.vector)) {
        return collections[collection].dense.filter(hit => hit.score >= Number(params.score_threshold));
      }
      const sparse = collections[collection].sparse;
      if (sparse instanceof Error) throw sparse;
      return sparse;
    } }),
  }, 'Store') as new () => Pick<QdrantVectorStore, 'query' | 'queryMultipleCollections' | 'listCollections'>;
  return { store: new Store(), calls, warnings };
}

function offlineBuildContext(store: ReturnType<typeof offlineStore>['store']): typeof buildContext {
  const path = 'src/lib/rag.ts';
  const parsed = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const functions = parsed.statements.filter(node => ts.isFunctionDeclaration(node)
    && ['buildContext', 'deduplicateChunks'].includes(node.name?.text ?? ''));
  assert.equal(functions.length, 2);
  return compile(functions.map(node => node.getText(parsed).replace(/^export /, '')).join('\n'), {
    passesSimilarityThreshold,
    getVectorStore: async () => store,
    resolveActiveCollectionNames: async () => ({ forCategory: (slug: string) => `category_${slug}`, global: 'global', legacy: 'legacy' }),
    logger: { debug: () => {} },
    FULL_DOC_CHAR_BUDGET: 10000, SUMMARY_DOC_CHAR_THRESHOLD: 20000,
    CHAPTER_DOC_CHAR_THRESHOLD: 30000, CHAPTER_SECTION_CHAR_SIZE: 5000,
    MAX_USER_DOC_CHUNKS: 10, MAX_USER_CHUNKS_RETURNED: 5,
  }, 'buildContext') as typeof buildContext;
}

test('actual RAG retains 30 dense/zero-sparse hits, deduplicates query expansions, and preserves tenant filters', async () => {
  const { store, calls } = offlineStore({ category_a: {
    dense: Array.from({ length: 30 }, (_, i) => point(`hit-${i}`, 0.9 - i * 0.01)), sparse: [],
  } });
  const result = await offlineBuildContext(store)([1], [], [[1]], {
    topKChunks: 30, maxContextChunks: 30, similarityThreshold: 0.3, hybridSearchEnabled: true,
  }, ['a'], {}, 'review policy');
  assert.equal(result.globalChunks.length, 30);
  assert.equal(result.globalChunks[0].score, 1 / 61);
  assert.equal(calls.length, 4);
  for (const { params } of calls) {
    assert.deepEqual(params.filter, { must: [{ key: 'organization_id', match: { value: 7 } }] });
  }
});

test('hybrid fallback and successful collections share a rank domain; lexical-only hits survive', async () => {
  const { store, warnings } = offlineStore({
    category_old: { dense: [point('old', 0.99)], sparse: new Error('Bad Request') },
    category_new: { dense: [point('both', 0.6)], sparse: [point('both', 12), point('lexical', 9)] },
  });
  const result = await store.queryMultipleCollections(['category_old', 'category_new'], [1], 10, { documentId: 'doc' }, 0.3, true, 'policy');
  assert.equal(result.scoreKind, 'rrf');
  assert.equal(result.ids[0], 'both');
  assert.ok(result.ids.includes('lexical'));
  assert.ok(result.ids.includes('old'));
  assert.ok(result.scores.every(score => score < 0.04));
  assert.equal(warnings.length, 1);
  assert.equal(result.collections[0], 'category_new');
});

test('dense-only and missing-query-text paths retain cosine filtering and ordering', async () => {
  const { store, calls } = offlineStore({ category_a: {
    dense: [point('good', 0.8), point('bad', 0.2)], sparse: new Error('Must not query sparse'),
  } });
  for (const queryText of [undefined, '']) {
    const result = await store.queryMultipleCollections(['category_a'], [1], 10, undefined, 0.3, true, queryText);
    assert.equal(result.scoreKind, 'similarity');
    assert.deepEqual(result.scores, [0.8]);
  }
  const result = await offlineBuildContext(store)([1], [], [], {
    topKChunks: 10, maxContextChunks: 10, similarityThreshold: 0.3, hybridSearchEnabled: false,
  }, ['a'], {}, 'review policy');
  assert.deepEqual(result.globalChunks.map(hit => hit.id), ['good']);
  assert.equal(calls.length, 3);
});

test('empty collections still report the requested score domain', async () => {
  const { store } = offlineStore({});
  assert.equal((await store.query('missing', [1], 10, undefined, 0.3, true, 'policy')).scoreKind, 'rrf');
  const result = await store.queryMultipleCollections([], [1], 10, undefined, 0.3, true, 'policy');
  assert.equal(result.scoreKind, 'rrf');
  assert.deepEqual(result.ids, []);
});
