// Optional offline adapter for the original private demo. Only write a new ZIP on explicit request.
// No publication, live data or credentials. Fail closed if the author has changed the application.
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const Zip = require('adm-zip');
const expected = {
  'app.js': '0a1f510ce3f4966665564729add215f03ae21e6024b013faba3e4fb1c68ee15e',
  'work.js': 'eccf0d04d0eeb19067b9c5c9cf5312b66b76a944c93e5fd918c2ccda79c6a968',
  'review.js': '70bebdad0f7fc188a191726e6a2746ff3eb9cc5cebc5e62cd348f118d5786dcc',
  'data.js': '10b45a12281558837e1e97ad6cdf38c514f77ea3c77f514c85eabe3591ef306c',
  'index.html': '7b02beb6aef4e2dc9c500be986dade24a11d7740ad1c36683547707f4a6adb78',
};
// Keep original evidence, case actions and audit history. A follow-up may refine
// only the last successful, permitted topic in the current role and scope.
function enhance() {
  let last;
  const reset = () => {
    last = undefined;
  };
  const switchRole = switchTo;
  switchTo = function (...args) {
    reset();
    return switchRole(...args);
  };
  const answerTopic = askTopic;
  askTopic = function (topic) {
    if (!canAsk() || !allowed().includes(topic)) return;
    last = { topic, role: R, quarter: Q, group: C };
    return answerTopic(topic);
  };
  const original = queryDemo;
  queryDemo = function () {
    if (!canAsk()) return;
    const q = el('question').value.toLowerCase().trim();
    const reject = () =>
      assistant(note('This question is outside the available role, period or licence class.', 'amber'));
    if (
      /\b(send|approve|close|delete|enforce|submit|patron|restricted|fiu|str|identity|personal|password)\b|suspicio/.test(
        q,
      )
    )
      return original();
    if (
      /\b(island|region|city|nassau|freeport|geography|grand bahama|new providence|district|q[05-9])\b/.test(
        q,
      ) ||
      [...q.matchAll(/\b20\d\d\b/g)].some((x) => x[0] !== '2026')
    )
      return reject();
    const quarters = [...q.matchAll(/\bq([1-4])\b/g)];
    const casino = /\bcasinos?\b/.test(q),
      gaming = /\bgaming houses?\b/.test(q),
      all = /\ball (licence )?classes\b/.test(q);
    if (quarters.length > 1 || Number(casino) + Number(gaming) + Number(all) > 1) return reject();
    const topic = /reserve|shortfall|deficien|independent/.test(q)
      ? 'res'
      : /visit|inspect|plan/.test(q)
        ? 'vis'
        : /miss|late|filing|on time|on-time|outstanding return/.test(q)
          ? 'tax'
          : /tax|pay|match|reconcil|balanc/.test(q)
            ? 'fin'
            : /return/.test(q)
              ? 'tax'
              : null;
    if (!topic && !quarters.length && !casino && !gaming && !all) return original();
    const k =
      topic || (last && last.role === R && last.quarter === Q && last.group === C ? last.topic : null);
    if (!k || !allowed().includes(k)) return reject();
    if (
      !topic &&
      !/^(?:(?:what about|how about|and|only|show|for|in|the|just|q[1-4]|2026|casinos?|gaming houses?|all (?:licence )?classes)[\s?,.]*)+$/.test(
        q,
      )
    )
      return reject();
    if (quarters.length) Q = Number(quarters[0][1]);
    if (casino || gaming || all) C = casino ? '1' : gaming ? '0' : 'all';
    draw();
    askTopic(k);
  };
  const submitEvidence = evidence,
    submitReview = reviewRes;
  evidence = function (id) {
    if (R === 'gh' && record('res', id)?.op === own()) return submitEvidence(id);
  };
  reviewRes = function (id) {
    if (R === 'acct' && record('res', id)?.op === 0) return submitReview(id);
  };
}
function adapt(file) {
  const archive = new Zip(readFileSync(file));
  const entries = archive.getEntries();
  if (entries.length > 20 || entries.reduce((n, e) => n + e.header.size, 0) > 1000000)
    throw Error('Unexpected preview archive');
  const files = {};
  for (const name of [...Object.keys(expected), 'style.css']) {
    const matching = entries.filter((e) => e.name === name);
    if (matching.length !== 1) throw Error('Missing or duplicate ' + name);
    const bytes = matching[0].getData();
    if (expected[name] && createHash('sha256').update(bytes).digest('hex') !== expected[name])
      throw Error('Review modified ' + name + ' first');
    files[name] = bytes.toString();
  }
  files['app.js'] = files['app.js'].replace('TX-415', 'TX-412');
  files['review.js'] += '\n;(' + enhance.toString() + ')();\n';
  // Start a fresh archive so streamed source headers and data descriptors
  // cannot leave overlapping offsets when the two JavaScript files grow.
  const output = new Zip();
  const manifest = entries.find((e) => e.name === 'site-manifest.json');
  if (!manifest || !/^site-[a-z0-9-]+\/site-manifest\.json$/.test(manifest.entryName) || entries.length !== 7)
    throw Error('Unexpected preview manifest');
  const root = manifest.entryName.slice(0, -manifest.name.length);
  output.addFile(manifest.entryName, manifest.getData());
  for (const [name, text] of Object.entries(files)) output.addFile(root + name, Buffer.from(text));
  return { archive: output, files };
}
if (require.main === module) {
  const { archive } = adapt(process.argv[2]);
  writeFileSync(process.argv[3], archive.toBuffer(), { flag: 'wx', mode: 0o600 });
}
module.exports = { adapt };
