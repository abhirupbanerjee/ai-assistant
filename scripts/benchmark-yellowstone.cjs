// Run in a clean Node process with -r tsx/cjs. No live model requests.
// Report rendered export latency separately from tokens in the simulated web responses.
const { get_encoding } = require('tiktoken');
const { yellowstone, render, root } = require('./test-presentation-quality.cjs');
const { produce } = require('../src/lib/pptxgen/produce');
const { deckResearch } = require('../src/lib/pptxgen/turn');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
async function main() {
  const chart = yellowstone.slides[3];
  const urls = chart.evidence.split('\n');
  const pages = urls.map((url, i) => ({
    url,
    content:
      chart.chartData.categories[i] +
      ' recreation visits at Yellowstone National Park. ' +
      chart.chartData.series.map((s) => s.name + ' visits ' + s.values[i]).join('. '),
  }));
  const cache = deckResearch();
  const enc = get_encoding('o200k_base');
  let calls = 0,
    resultTokens = 0;
  const responses = [];
  for (const [name, args, output] of [
    ['web_search', { query: 'Yellowstone monthly releases' }, { results: pages }],
    ['web_map', { url: 'https://www.nps.gov/yell/learn/news/' }, { urls }],
    ['web_crawl', { url: 'https://www.nps.gov/yell/learn/news/' }, { pages }],
    ['web_extract', { urls }, pages.map((p) => ({ ...p, success: true }))],
    ['web_map', { url: 'https://www.nps.gov/yell/learn/news/' }, { urls }],
    ['web_crawl', { url: 'https://www.nps.gov/yell/learn/news/' }, { pages }],
  ]) {
    const result = await cache.run(name, JSON.stringify(args), async () => {
      calls++;
      return JSON.stringify(output);
    });
    responses.push([name, enc.encode(result).length]);
    resultTokens += enc.encode(result).length;
  }
  enc.free();
  // Keep content identical across revisions, without measuring the synthetic network.
  const ms = [];
  let review;
  for (let i = 0; i < 3; i++) {
    const start = performance.now();
    const out = await produce(structuredClone(yellowstone), { convert: (b) => render('Yellowstone', b) });
    ms.push(Math.round(performance.now() - start));
    review = out.review;
    if (!review.passed || review.pages !== 12) throw Error(JSON.stringify(review.issues));
  }
  const crowded = structuredClone(yellowstone);
  const agenda = crowded.slides[1];
  agenda.description = 'Board review';
  agenda.agendaData.items = Array.from({ length: 8 }, (_, i) => ({
    title: 'Topic ' + (i + 1),
    description: 'Review demand',
    slide: i + 3,
  }));
  let agendaResult;
  try {
    const out = await produce(crowded, { convert: (b) => render('Agenda', b) });
    agendaResult = out.review.verified;
  } catch (e) {
    agendaResult = e.message;
  }
  const result = {
    calls,
    resultTokens,
    responses,
    ms,
    medianMs: [...ms].sort((a, b) => a - b)[1],
    agendaResult,
    review,
  };
  console.log(JSON.stringify(result));
  writeFileSync(join(root, 'benchmark.json'), JSON.stringify(result, null, 2));
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
