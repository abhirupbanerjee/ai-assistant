import assert from 'node:assert/strict';
import test from 'node:test';
import { chatCompletionRequestToJSON } from '@mistralai/mistralai/models/components/chatcompletionrequest';
import { mistralMessages } from './mistral-messages';

test('Mistral wire request keeps parallel calls and their matching results on a textless turn', () => {
  const calls = ['abcdef123', 'abcdef456'].map(id => ({
    id, type: 'function' as const, function: { name: 'web_search', arguments: JSON.stringify({ query: id }) },
  }));
  const messages = mistralMessages([
    { role: 'system', content: 'Use sources.' },
    { role: 'user', content: 'Find the official page.' },
    { role: 'assistant', content: null, tool_calls: calls },
    { role: 'tool', tool_call_id: calls[1].id, content: 'second' },
    { role: 'tool', tool_call_id: calls[0].id, content: 'first' },
    { role: 'assistant', content: '   ' },
    { role: 'user', content: 'Summarize.' },
  ]);
  const wire = JSON.parse(chatCompletionRequestToJSON({ model: 'mistral-large-latest', messages }));
  assert.equal(wire.messages.length, 6);
  assert.deepEqual(wire.messages[2].tool_calls.map((c: typeof calls[number]) => c.id), calls.map(c => c.id));
  assert.deepEqual(wire.messages[2].tool_calls[0].function, calls[0].function);
  assert.equal(wire.messages[3].tool_call_id, calls[1].id);
  assert.equal(wire.messages[4].tool_call_id, calls[0].id);
  assert.equal(wire.messages[5].content, 'Summarize.');
});

test('Mistral keeps browser image evidence and ordinary text', () => {
  const messages = mistralMessages([
    { role: 'user', content: [{type: 'text', text: 'Read this chart'}, {type:'image_url', image_url:{url:'data:image/png;base64,AA=='}}] },
    { role: 'assistant', content: 'Orange.' },
  ]);
  const wire = JSON.parse(chatCompletionRequestToJSON({ model: 'mistral-large-latest', messages }));
  assert.equal(wire.messages[0].content[1].image_url, 'data:image/png;base64,AA==');
  assert.equal(wire.messages[1].content, 'Orange.');
});
