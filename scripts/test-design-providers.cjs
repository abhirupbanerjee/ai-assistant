const assert = require('node:assert/strict');
const { claim } = require('../src/lib/design-library/runner');
const { providers } = require('../src/lib/design-library/research');
module.exports = async function testProviders({ db, pool, run, manual, config, signal }) {
  assert.equal((await run(manual)).status, 200);
  const job = await claim(db);
  const original = global.fetch;
  const seen = [];
  let refuse = false;
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    seen.push(String(url));
    assert(String(url).startsWith('https://example.invalid/'));
    const usage = { input_tokens: 250, output_tokens: 100 };
    if (body.model === config.catalogue_reviewer) {
      assert.equal(body.messages[0].role, 'user');
      if (body.messages[0].content.length > 1)
        assert.equal(body.messages[0].content[1].source.media_type, 'image/jpeg');
      if (String(url) === 'https://example.invalid/v1/messages/count_tokens') return Response.json({ input_tokens: 250 });
      assert.equal(String(url), 'https://example.invalid/v1/messages');
      return Response.json({
        type: 'message',
        content: [{ type: 'text', text: '{"ok":true}' }],
        usage,
        stop_reason: refuse ? 'refusal' : 'end_turn',
      });
    }
    assert.equal(body.model, config.catalogue_author);
    if (String(url).endsWith('/input_tokens')) return Response.json({ input_tokens: 250 });
    assert.equal(body.store, false);
    return Response.json({
      object: 'response',
      status: refuse ? 'incomplete' : 'completed',
      usage,
      output: [
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '{"ok":true}' }] },
      ],
    });
  };
  try {
    for (const reverse of [false, true]) {
      const api = await providers(
        db,
        job,
        {
          ...config,
          author: reverse ? config.catalogue_reviewer : config.catalogue_author,
          reviewer: reverse ? config.catalogue_author : config.catalogue_reviewer,
        },
        AbortSignal.any([signal]),
      );
      refuse = false;
      assert.deepEqual(await api.generate('Example'), { ok: true });
      assert.deepEqual(await api.review('Check', ['ZmFrZQ==']), { ok: true });
      refuse = true;
      await assert.rejects(api.review('Check', ['ZmFrZQ==']), /Incomplete/);
    }
    assert.equal(seen.length, 12);
    const rows = (
      await pool.query('SELECT operation,actual,reserved FROM design_ledger WHERE slot=$1', [job.slot])
    ).rows;
    assert.equal(rows.length, 6);
    assert(rows.every((r) => Number(r.actual) === 1500 && Number(r.reserved) > 1500));
    assert.equal(rows.filter((r) => r.operation === config.catalogue_reviewer).length, 3);
    console.log(
      'PASS OpenAI and Claude SDKs both directions, exact request counting, image inputs, refusal and receipts',
    );
  } finally {
    global.fetch = original;
    await pool.query("UPDATE design_jobs SET state='completed' WHERE slot=$1", [job.slot]);
  }
};
