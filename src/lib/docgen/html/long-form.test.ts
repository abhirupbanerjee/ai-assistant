import test from 'node:test';
import assert from 'node:assert/strict';
import { assembleLongHtml, longHtmlKind, type WriterOptions } from './long-form';
import { parseContent } from './parsing/content-parser';

const plan = JSON.stringify({
  summary: 'Proposal',
  chapters: [
    { title: 'First', brief: 'Describe the proposal' },
    { title: 'Second', brief: 'Show the process', diagram: 'flowchart' },
  ],
});
const response = (diagram?: string) =>
  JSON.stringify({ sections: [{ heading: 'Heading', content: 'Example.' }], diagram });
const defaults: WriterOptions = {
  kind: 'book',
  request: 'Create an HTML ebook.',
  maxTokens: 8192,
  progress: () => {},
  write: async () => response(),
  validateDiagram: async () => true,
};

test('recognises explicit long HTML formats without changing short or other requests', () => {
  assert.equal(longHtmlKind('Prepare a comprehensive html page as a ebook template with sections'), 'book');
  assert.equal(longHtmlKind('Generate a detailed HTML report'), 'report');
  for (const task of [
    'Review this ebook',
    'Create an HTML dashboard',
    'Make a PDF ebook',
    'Prepare an HTML report',
    'Prepare an ebook outline only',
  ])
    assert.equal(longHtmlKind(task), undefined);
});
for (const kind of ['book', 'report'] as const) {
  test(kind + ' preserves accepted chapters on a bounded larger retry', async () => {
    const calls: number[][] = [];
    const output = await assembleLongHtml(plan, {
      ...defaults,
      kind,
      write: async (_, payload, limit) => {
        const n = JSON.parse(payload.split('\n')[0]).assignedChapter;
        calls.push([n, limit]);
        if (n === 1) return response();
        if (limit === 4096)
          throw new Error('partial', { cause: Object.assign(new Error(), { finishReason: 'max_tokens' }) });
        return response('flowchart TD\nA-->B');
      },
    });
    assert.deepEqual(calls, [
      [1, 4096],
      [2, 4096],
      [2, 8192],
    ]);
    assert.equal(parseContent(output)[0].type, kind);
    assert.match(output, /flowchart/);
  });
}
test('invalid diagram retries just that chapter and never publishes a broken document', async () => {
  let calls = 0;
  await assert.rejects(
    assembleLongHtml(plan, {
      ...defaults,
      write: async () => (++calls === 1 ? response() : response('flowchart TD\nA-->B')),
      validateDiagram: async () => false,
    }),
    /Chapter 2 of 2 failed diagram/,
  );
  assert.equal(calls, 3);
});
test('refusal, invalid plans and capped output are terminal', async () => {
  let calls = 0;
  for (const reason of ['refusal', 'length']) {
    await assert.rejects(
      assembleLongHtml(plan, {
        ...defaults,
        maxTokens: 1024,
        write: async () => {
          calls++;
          throw Object.assign(new Error(reason), { finishReason: reason });
        },
      }),
      /refusal|output limit/,
    );
  }
  assert.equal(calls, 2);
  await assert.rejects(assembleLongHtml('{}', defaults), /outline/);
});

test('repairing a flowchart preserves prose and does not rerun the chapter writer', async () => {
  let chapters = 0,
    repairs = 0;
  const result = await assembleLongHtml(plan, {
    ...defaults,
    write: async (system) => {
      if (system.startsWith('Rebuild')) {
        repairs++;
        return JSON.stringify({
          labels: ['Resident', 'Office', 'Registry'],
          links: [
            [0, 1],
            [1, 2],
          ],
        });
      }
      chapters++;
      return response(chapters === 2 ? 'flowchart TD\n invalid' : '');
    },
    validateDiagram: async (code) => code.includes('N0 --> N1'),
  });
  assert.equal(chapters, 2);
  assert.equal(repairs, 1);
  assert.match(result, /N1 --> N2/);
  assert.equal(result.split('Example.').length, 3);
});

test('chapter retry accepts a provider output limit nested in a streaming error and respects an admin ceiling', async () => {
  const limits: number[] = [];
  await assembleLongHtml(plan, {
    ...defaults,
    maxTokens: 5200,
    write: async (_, payload, limit) => {
      limits.push(limit);
      if (limits.length === 1)
        throw new Error('stream stopped', {
          cause: Object.assign(new Error(), { code: 'max_output_tokens' }),
        });
      return response(payload.includes('Second') && limits.length === 3 ? 'flowchart TD\nA-->B' : undefined);
    },
  });
  assert.deepEqual(limits, [4096, 5200, 4096]);
});

for (const kind of ['book', 'report'] as const) {
  test(
    kind + ' resumes from durable chapters after a process interruption, including the review boundary',
    async () => {
      let store = '[]';
      const calls: number[] = [];
      const execute = (interrupt: boolean) =>
        assembleLongHtml(plan, {
          ...defaults,
          kind,
          checkpoint: {
            begin: async (total) => {
              assert.equal(total, 2);
              return JSON.parse(store);
            },
            append: async (chapter, index) => {
              const stored = JSON.parse(store);
              assert.equal(index, stored.length);
              store = JSON.stringify([...stored, chapter]);
              if (interrupt) throw Error('process stopped');
            },
          },
          write: async (_, payload) => {
            const n = JSON.parse(payload).assignedChapter;
            calls.push(n);
            return response(n === 2 ? 'flowchart TD\nA-->B' : undefined);
          },
        });
      await assert.rejects(execute(true), /process stopped/);
      const first = await execute(false);
      assert.match(first, /flowchart/);
      assert.equal(first, await execute(false));
      assert.deepEqual(calls, [1, 2]);
    },
  );
}

test('a checkpoint for a different outline cannot be mixed into a new book', async () => {
  await assert.rejects(
    assembleLongHtml(plan, {
      ...defaults,
      checkpoint: {
        begin: async () => [{ title: 'Another book', sections: [{ heading: 'Wrong', content: 'Private' }] }],
        append: async () => assert.fail(),
      },
      write: async () => assert.fail(),
    }),
    /do not match/,
  );
});

test('long HTML writer and repair see the lane and board syntax', async () => {
  for (const [diagram, example, hint] of [
    [
      'swimlane-beta',
      'swimlane-beta TD\n subgraph sales[Sales]\n A[Send]\n end\n subgraph legal[Legal]\n B[Review]\n end\n A --> B',
      /subgraph ops/,
    ],
    ['kanban', 'kanban\n todo[To do]\n   send[Send]\n done[Done]\n   draft[Draft]', /taskId\[Task name\]/],
  ] as const) {
    const outline = JSON.stringify({
      summary: 'Example',
      chapters: [{ title: 'Work', brief: 'Show ownership and state', diagram }],
    });
    let calls = 0;
    const output = await assembleLongHtml(outline, {
      ...defaults,
      write: async (instructions) => {
        assert.match(instructions, hint);
        return ++calls === 1 ? response('wrong') : JSON.stringify({ diagram: example });
      },
    });
    assert.equal(calls, 2);
    assert.ok(output.includes(diagram));
  }
});

test('a supplied diagram gallery is not a book or chapter plan', () => {
  const example = 'kanban\n  todo[To do]\n    task[Book room]\n    plan[Write detailed report]';
  const report = 'Create a downloadable HTML report with 21 independent diagram examples.';
  assert.equal(longHtmlKind(report + '\n\nExample 21\n' + example), undefined);
  assert.equal(longHtmlKind('Create an HTML report.\n' + example), undefined);
  assert.equal(longHtmlKind(report + '\n\x60\x60\x60mermaid' + '\n' + example + '\n\x60\x60\x60'), undefined);
  assert.equal(longHtmlKind('Create a detailed HTML diagram gallery of examples.'), undefined);
  assert.equal(longHtmlKind('Write a detailed HTML report with chapters and diagram examples.'), 'report');
  assert.equal(longHtmlKind('Prepare a complete HTML book about diagram examples.'), 'book');
});
