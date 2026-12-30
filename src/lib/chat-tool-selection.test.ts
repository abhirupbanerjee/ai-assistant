import test from 'node:test';
import assert from 'node:assert/strict';
import { EXPAND_CHAT_TOOLS, requestsNoTools, selectChatTools } from './chat-tool-selection';

const names = [
  'pptx_gen',
  'web_search',
  'agent__writer',
  'kb_summary',
  'kb_read',
  'kb_search',
  'knowledge_extract',
  'chart_gen',
  'diagram_gen',
  'image_gen',
  'podcast_gen',
  'translation',
  'xlsx_gen',
  'request_clarification',
  'mcp_custom',
];
const allowed = names.map(name => ({ type: 'function' as const, function: { name } }));
const choose = (s: string, routed: string[] = []) =>
  selectChatTools(s, allowed, new Set(routed))?.tools.map(t => t.function.name);

test('explicit restrictions apply only to standalone instructions', () => {
  for (const s of [
    'List. Do not use tools or save anything. Reply now.',
    'Answer. Do not use tools.',
    'No tools.',
    'Please don’t use any tools!',
  ])
    assert.ok(requestsNoTools(s), s);
  for (const s of [
    'Translate "Do not use tools." into French',
    'Do not use tools unless needed.',
    'No tools for the first step.',
    'Use no tools except the browser.',
    'Explain why we do not use tools.',
    'Do not use web search.',
    'Please use tools.',
  ])
    assert.equal(requestsNoTools(s), false, s);
});

test('stable task sets preserve registry order, definitions and clarification', () => {
  for (const [prompt, name] of [
    ['Create a bar chart for A=3 and B=4', 'chart_gen'],
    ['Draw a flowchart', 'diagram_gen'],
    ['Create an image', 'image_gen'],
    ['Make a podcast', 'podcast_gen'],
    ['Make a workbook', 'xlsx_gen'],
    ['Translate into French', 'translation'],
  ]) {
    assert.deepEqual(choose(prompt), ['web_search', name, EXPAND_CHAT_TOOLS]);
    assert.equal(
      selectChatTools(prompt, allowed, new Set([name]))?.tools[1],
      allowed.find(t => t.function.name === name),
    );
  }
  assert.deepEqual(choose('Explain gravity'), ['web_search', EXPAND_CHAT_TOOLS]);
  assert.deepEqual(choose('Use the knowledge base'), [
    'web_search',
    'kb_summary',
    'kb_read',
    'kb_search',
    'knowledge_extract',
    'request_clarification',
    EXPAND_CHAT_TOOLS,
  ]);
  assert.deepEqual(choose('Draw a chart'), choose('Draw a bar chart of A=12 and B=15'));
  assert.deepEqual(
    allowed.map(t => t.function.name),
    names,
  );
});

test('mixed, external, routed, missing and unknown requests leave the authorized set alone', () => {
  for (const text of [
    'Make a chart and a workbook',
    'Use this attachment for a chart',
    'Research and make a chart',
    'Explain the current situation',
    'Create a chart and send it',
    '@analyst draw an image',
    '/chart A=1',
    'Use the new integration',
    'Make it more detailed',
    'Create a presentation with a diagram',
    'Draw the chart from https://example.org/data',
    'Use the project knowledge base',
  ])
    assert.equal(choose(text), undefined, text);
  assert.equal(choose('Make a chart', ['web_search', 'chart_gen']), undefined);
  assert.equal(choose('Hello', ['agent__writer']), undefined);
  assert.equal(
    selectChatTools(
      'Make a chart',
      allowed.filter(t => t.function.name !== 'chart_gen'),
      new Set(),
    ),
    undefined,
  );
  assert.equal(
    selectChatTools('Hello', [...allowed, { type: 'function', function: { name: EXPAND_CHAT_TOOLS } }], new Set()),
    undefined,
  );
});

test('a named knowledge workflow avoids competing lookups and keeps clarification', () => {
  const task = 'Use the knowledge base. Call kb_search then kb_read.';
  assert.deepEqual(choose(task), ['web_search', 'kb_read', 'kb_search', 'request_clarification', EXPAND_CHAT_TOOLS]);
  assert.equal(choose(task, ['kb_summary']), undefined);
  assert.equal(choose(task + ' Also call mcp_custom.'), undefined);
  assert.equal(
    selectChatTools(
      task,
      allowed.filter(t => t.function.name !== 'kb_read'),
      new Set(),
    ),
    undefined,
  );
});

test('off switch restores the full catalog for both explicit and inferred selections', () => {
  const before = process.env.CHAT_TOOL_SELECTION;
  try {
    process.env.CHAT_TOOL_SELECTION = 'off';
    assert.equal(requestsNoTools('No tools.'), false);
    assert.equal(choose('Draw a chart'), undefined);
  } finally {
    if (before === undefined) delete process.env.CHAT_TOOL_SELECTION;
    else process.env.CHAT_TOOL_SELECTION = before;
  }
});
