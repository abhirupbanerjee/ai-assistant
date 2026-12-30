// Run from the application root with node -r tsx/cjs scripts/test-design-library.cjs <output>.
const fs = require('node:fs'),
  path = require('node:path'),
  { execFileSync } = require('node:child_process');
const { packs, density, starters } = require('../src/lib/design-library/catalog');
const {
  specimen,
  example,
  referenceLayouts,
  scheduleSpecimen,
} = require('../src/lib/design-library/examples');
const { produce } = require('../src/lib/pptxgen/produce');
const dir = path.resolve(process.argv[2] || 'artifacts/design-library');
fs.mkdirSync(dir, { recursive: true });
const write = (name, bytes) => fs.writeFileSync(path.join(dir, name), bytes);
const results = [];
async function run(pack, level, baseline = false) {
  const layouts = pack
    ? referenceLayouts(pack.layouts)
    : ['project-timeline', 'project-timeline', 'implementation-waves'].map((id) =>
        starters.find((d) => d.id === id),
      );
  const story = pack ? specimen(layouts, level, baseline) : scheduleSpecimen(starters);
  const id = pack ? pack.family + '-' + (baseline ? 'baseline' : level) : 'gantt';
  if (!pack) write('gantt.json', JSON.stringify(story.slides, null, 2));
  const convert = async (bytes) => {
    write(id + '.pptx', bytes);
    execFileSync(
      'libreoffice',
      [
        '-env:UserInstallation=' + require('node:url').pathToFileURL(dir + '/office').href,
        '--headless',
        '--convert-to',
        'pdf',
        '--outdir',
        dir,
        path.join(dir, id + '.pptx'),
      ],
      { timeout: 90000 },
    );
    return fs.readFileSync(path.join(dir, id + '.pdf'));
  };
  const r = await produce(story, { convert });
  const missing = r.plan.pages
    .filter((p, i) => !baseline && p.design?.id !== layouts[i]?.id)
    .map((p) => p.title);
  const ok =
    r.review.passed &&
    r.review.verified === 'render' &&
    !missing.length &&
    r.plan.pages.length === layouts.length;
  results.push({
    id,
    ok,
    missing,
    pages: r.plan.pages.length,
    issues: r.review.issues,
    digest: r.review.digest,
  });
  console.log(id, ok, missing, r.review.issues);
  if (!ok) process.exitCode = 1;
}
(async () => {
  write(
    'catalog.json',
    JSON.stringify(
      packs.map((pack) => ({
        ...pack,
        layouts: pack.layouts.map((d) => ({
          ...d,
          examples: Object.fromEntries(density.map((level) => [level, example(d, level)])),
          ...(d.id === 'delivery-phase' && {
            additionalExamples: referenceLayouts([d])
              .slice(1)
              .map((_, i) =>
                Object.fromEntries(density.map((level) => [level, example(d, level, false, i + 1)])),
              ),
          }),
        })),
      })),
      null,
      2,
    ),
  );
  for (const pack of packs)
    for (const level of ['normal', 'short', 'dense', 'baseline']) {
      if (process.env.FAMILY && pack.family !== process.env.FAMILY) continue;
      if (process.env.LEVEL && level !== process.env.LEVEL) continue;
      try {
        await run(pack, level === 'baseline' ? 'normal' : level, level === 'baseline');
      } catch (e) {
        console.error(pack.family, level, e);
        process.exitCode = 1;
      }
    }
  if (!process.env.FAMILY || process.env.FAMILY === 'gantt') await run(null, 'normal');
  write('validation.json', JSON.stringify(results, null, 2));
})();
