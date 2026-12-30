// Export the same pinned examples used by the Admin gallery for visual review.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFileSync } = require('node:child_process');
const { starters } = require('../src/lib/design-library/catalog');
const { viewIds, analysisIds } = require('../src/lib/design-library/views');
const { specimen } = require('../src/lib/design-library/examples');
const { produce } = require('../src/lib/pptxgen/produce');

async function main() {
  const dir = path.resolve(process.argv[2] || 'artifacts/solution-views');
  fs.mkdirSync(dir, { recursive: true });
  const ids = process.argv.includes('--architecture') ? viewIds : [...viewIds, ...analysisIds];
  const story = specimen(ids.map((id) => starters.find((d) => d.id === id)));
  story.title = ids === viewIds ? 'Request service architecture' : 'Solution architecture and decision templates';
  const convert = async (bytes) => {
    const file = path.join(dir, 'templates.pptx');
    fs.writeFileSync(file, bytes);
    execFileSync(
      'libreoffice',
      [
        '-env:UserInstallation=' + pathToFileURL(path.join(dir, 'office')).href,
        '--headless',
        '--convert-to',
        'pdf',
        '--outdir',
        dir,
        file,
      ],
      { timeout: 90000 },
    );
    return fs.readFileSync(path.join(dir, 'templates.pdf'));
  };
  const result = await produce(story, { convert });
  console.log(result.plan.pages.map(p=>[p.design?.id,p.placement?.layout]));
  console.log(result.review.verified, result.review.passed, result.review.issues);
  if (
    result.plan.pages.map((p) => p.design?.id).join() !== ids.join() ||
    !result.review.passed ||
    result.review.verified !== 'render'
  )
    process.exitCode = 1;
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
