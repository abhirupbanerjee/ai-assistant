import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { skillInScope } from '../db/compat/skills';

const restricted = { id: 1, category_restricted: true, categories: [{ id: 16 }] };

test('restricted skills require at least one linked category', async () => {
  assert.equal(await skillInScope(restricted, []), false);
  assert.equal(await skillInScope(restricted, [8]), false);
  assert.equal(await skillInScope(restricted, [8, 16]), true);
  assert.equal(await skillInScope({ ...restricted, categories: [] }, [16]), false);
  assert.equal(await skillInScope({ ...restricted, category_restricted: false }, []), true);
});

test('scope applies before prompt assembly, tool choice and data filters', async () => {
  const core = { ...restricted, name: 'core', prompt_content: 'core', priority: 1 };
  const keyword = {
    ...core, id: 2, name: 'diagram', prompt_content: 'draw', priority: 2,
    trigger_value: 'chart', tool_name: 'chart_gen', force_mode: 'required',
    data_source_filter: { include: ['test'] },
  };
  const global = {
    ...keyword, id: 3, name: 'public', category_restricted: false,
    prompt_content: 'public', priority: 3, tool_name: 'web_search',
    force_mode: 'suggested', data_source_filter: null,
  };
  // Run the resolver with in-memory query results, without a database connection.
  const source = readFileSync(new URL('./resolver.ts', import.meta.url), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const imports = {
    getSkillsSettings: async () => ({ enabled: true, maxTotalTokens: 3000 }),
    getSkillsByTrigger: async () => [core],
    getIndexSkillsForCategories: async () => [],
    getKeywordSkills: async () => [keyword, global],
    skillInScope,
  };
  const { resolveSkills } = new Function('require', 'exports', js + '\nreturn exports;')(
    () => imports, {},
  ) as typeof import('./resolver');
  for (const ids of [[], [8]]) {
    const result = await resolveSkills(ids, 'chart');
    assert.equal(result.combinedPrompt, 'public');
    assert.deepEqual(result.activatedBy.keyword, ['public']);
    assert.equal(result.toolRouting?.toolChoice, 'auto');
    assert.deepEqual(result.toolRouting?.dataSourceFilters, []);
  }
  const match = await resolveSkills([8, 16], 'chart');
  assert.equal(match.combinedPrompt, 'core\n\ndraw\n\npublic');
  assert.deepEqual(match.toolRouting?.toolChoice, { type: 'function', function: { name: 'chart_gen' } });
  assert.deepEqual(match.toolRouting?.dataSourceFilters, [keyword.data_source_filter]);
});
