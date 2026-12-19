const { chromium } = require("playwright"),
  assert = require("node:assert/strict"),
  fs = require("fs");
const O = __dirname,
  T = process.env.T || require("os").tmpdir();
(async () => {
  const model = require("./BFIU-design.json");
  const engine = require("../../public/solution-engine")(model);
  const browser = await chromium.launch();
  try {
    for (const width of [390, 1360]) {
      const page = await browser.newPage({ viewport: { width, height: 920 } });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("request", (r) => {
        if (/^https?:/.test(r.url())) errors.push(r.url());
      });
      page.setDefaultTimeout(3000);
      const check = async () =>
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth + 1,
          ),
        );
      for (const path of ["BFIU-Intelligence.html", "index.html"]) {
        await page.goto("file://" + O + "/" + path);
        await check();
        const text = (s) => page.locator(s).first().innerText();
        assert.equal(await text(".big"), "80%");
        if (path === "index.html") {
          await page.click("#project-metric summary");
          for (const [p, v] of [
            ["Q1 2026", 80],
            ["Q2 2026", 90],
            ["Q3 2026", 80],
          ]) {
            await page.selectOption("#project-metric select", p);
            assert.equal(
              await text("#project-metric output"),
              p + " · " + v + " %",
            );
          }
        } else
          await page.screenshot({
            path: T + "/screen" + width + ".png",
            fullPage: true,
          });
        const ask = async (q, r) => {
          await page.fill("input", q);
          await page.press("input", "Enter");
          assert.match(await text("#answer"), r);
        };
        await ask("K05 on time?", /80%.*16 of 20/);
        await ask("And for Gaming?", /50%.*2 of 4/);
        await ask("What about Q2?", /75%.*3 of 4/);
        await ask("K05 for Abaco?", /Unavailable/);
        await ask("K05 by geography", /Unavailable/);
        await ask("TPR deadline", /15 working days/);
        await ask("STR deadline", /as soon as practicable/);
        await ask("K06 all sectors Q3", /90%.*18 of 20/);
        await page.click('[data-tab="1"]');
        assert.match(await text("#view"), /16 . 2 . 2 = 20/);
        await check();
        await page.click('[data-tab="2"]');
        assert.equal(await page.locator("#view details").count(), 12);
        await check();
        let comparisons = 0;
        for (const period of model.periods)
          for (const group of ["All sectors", ...model.entities]) {
            await page.selectOption("#period", period);
            await page.selectOption("#group", group);
            const displayed = await page
              .locator("#view summary")
              .allTextContents();
            for (const [i, m] of model.metrics.entries()) {
              const expected = engine.calculate(
                m.id,
                group === "All sectors" ? "Sector" : group,
                period,
              );
              const target =
                String(Number(expected.toFixed(1))) +
                (m.unit === "%" ? "%" : "");
              assert.equal(
                displayed[i].split("/").at(-1).trim(),
                target,
                period + " " + group + " " + m.id,
              );
              comparisons++;
            }
          }
        assert.equal(comparisons, 120);
        await page.selectOption("#group", "All sectors");
        await page.click('[data-tab="3"]');
        assert.equal(await page.locator("#view details").count(), 20);
        await page.locator("#view summary").nth(5).click();
        await check();
        await page.click('[data-tab="0"]');
        await page.click('[data-period="Q2 2026"]');
        assert.equal(await text(".big"), "90%");
        await page.click('[data-group="Gaming"]');
        assert.equal(await text(".big"), "75%");
        console.log(width, path, "passed", comparisons, "measure comparisons");
      }
      for (const title of ["Performance", "Solution"]) {
        const path = O + "/BFIU-" + title + ".html";
        if (!fs.existsSync(path)) continue;
        await page.goto("file://" + path);
        await check();
        await page.screenshot({
          path: T + "/" + title + width + ".png",
          fullPage: true,
        });
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
