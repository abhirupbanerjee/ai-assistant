// Staging only. Four billable Messages requests per supplied native model ID.
// No user prompts, tools, application database access, or credential output.
const Anthropic = require('@anthropic-ai/sdk').default;
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const { applyAnthropicRequestPolicy } = require('../src/lib/anthropic-native-state');
const { withClaudeCache } = require('../src/lib/anthropic-cache');
const { providerUsage } = require('../src/lib/provider-usage');

async function check(client, model) {
  const prefix = randomUUID() + '\n' + 'Reference line for the synthetic cache verification.\n'.repeat(750);
  async function send(name, system, mode = 'auto') {
    const request = applyAnthropicRequestPolicy({
      model, max_tokens: 1024, system,
      messages: [{ role: 'user', content: 'Reply with OK. Test ' + name }],
    });
    const message = await client.messages.create(withClaudeCache(request, client.baseURL, { mode, stableSystem: system }));
    const usage = providerUsage(message.usage);
    console.log(model, name, usage);
    return usage;
  }
  const first = await send('first', prefix);
  const repeat = await send('repeat', prefix);
  const changed = await send('changed', randomUUID() + prefix);
  const disabled = await send('disabled', prefix, 'off');
  assert(first.writtenInput > 0 && repeat.cachedInput > 0, 'No cache creation or matching read');
  assert.equal(changed.cachedInput, 0);
  assert.equal(disabled.cachedInput, 0);
  assert.equal(disabled.writtenInput, 0);
}
async function main() {
  const ids = process.argv.slice(2);
  if (!ids.length || !ids.every(id => /^claude-[a-z0-9.-]+$/.test(id))) throw Error('Pass native Claude model IDs');
  if (!process.env.ANTHROPIC_API_KEY) throw Error('Missing staging ANTHROPIC_API_KEY');
  const client = new Anthropic({ baseURL: 'https://api.anthropic.com', maxRetries: 0, timeout: 90000 });
  for (const model of ids) await check(client, model);
}
if (require.main === module) main().catch(error => {
  console.error('Cache verification failed', error.status ?? error.code ?? error.name);
  process.exitCode = 1;
});
module.exports = check;
