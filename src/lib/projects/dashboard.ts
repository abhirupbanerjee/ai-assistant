import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Solution, formula } from './model';
import { SiteError } from '../site-hosting/policy';

export async function dashboard(s: Solution, source: string) {
  // Only validated reporting data is embedded. Never include instructions, private source URLs or project identifiers.
  const model = {
    name: s.name,
    objective: s.objective,
    entities: s.entities,
    periods: s.periods,
    metrics: s.metrics.map((m) => ({ ...m, formula: formula(m) })),
    plannedMetrics:s.plannedMetrics,batches:s.batches,
    rows: s.rows,
    actions: s.actions,
    filings: s.filings,
    source,
  };
  const [engine, client] = await Promise.all(
    ['solution-engine.js', 'solution-dashboard.js'].map((f) =>
      readFile(join(process.cwd(), 'public', f), 'utf8'),
    ),
  );
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
 <meta name="viewport" content="width=device-width,initial-scale=1"><title>Decision dashboard</title>
 <style>
 *{box-sizing:border-box}body{margin:0;background:#f2f6f7;color:#173348;font:15px/1.5 "Open Sans",Arial,sans-serif;overflow-wrap:anywhere}
 header{color:white;background:${s.accent};border-bottom:4px solid #e5b660}
 header>div,main,nav{max-width:1290px;margin:auto;padding:18px 4%}
 header>div,.line,form{display:flex;align-items:center;gap:12px;justify-content:space-between;flex-wrap:wrap}
 h1,h2,h3,p{margin:0 0 8px}h1{font: bold 28px Georgia,serif}h2{font-size:23px}h3{font-size:17px}
 small{display:block;font-size:13px}button,select,input{font:inherit;padding:9px 12px;border:1px solid #bdd1d7;border-radius:8px;color:inherit;background:white;max-width:100%}
 select{color:#173348}button{cursor:pointer}button:hover,button[aria-pressed=true],form button{background:#07495a;color:white}
 nav{display:flex;gap:5px;overflow:auto;padding-block:12px}nav button{border:none;font-size:14px}
 main{padding-top:4px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:14px}
 .split{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:14px}
 article,.tile,aside{background:white;border:1px solid #d7e3e7;border-radius:14px;padding:18px;margin:8px 0;min-width:0}
 .tile{text-align:left;margin:0}.tile strong{display:block;font-size:29px;font-variant-numeric:tabular-nums}.warn{background:#ffeddf;color:#913a18}.ok{background:#dbf3ea;color:#00483c}
 aside{border-left:5px solid #d6a142}input{flex:1;min-width:min(210px,100%)}output{white-space:pre-line;display:block;margin:10px 0}
 .scroll{overflow:auto}table{width:100%;border-collapse:collapse;text-align:left;font-size:14px}th,td{padding:10px;border-bottom:1px solid #deeaec;min-width:86px;overflow-wrap:normal}th{background:#e9f1f4}
 svg{width:100%;display:block}footer{font-size:12px;color:#435f6f;margin:16px 0}.bars{display:flex;gap:8px;align-items:end;height:174px;margin-block:12px}.bars div{flex:1;background:${s.accent};border-radius:5px 5px 0 0}
 @media(max-width:740px){.split{grid-template-columns:1fr}.grid{grid-template-columns:1fr 1fr;gap:8px}.tile{padding:10px}.tile strong{font-size:22px}article{padding:12px}header>div{gap:6px}h1{font-size:23px}}
 </style></head><body><header><div><div><h1 id="name"></h1><small>Illustrative data · For demonstration only</small></div><div class="line"><select id="entity" aria-label="Entity"></select><select id="period" aria-label="Period"></select></div></div></header>
 <nav aria-label="Views" id="views"></nav><main><div id="content"></div>
 <article><h3>Ask Compass</h3><form id="ask"><input id="question" required maxlength="300" aria-label="Question" placeholder="Ask about a KPI or comparison"><button>Ask</button></form><output id="answer" aria-live="polite"></output><small id="evidence"></small></article>
 <footer id="source"></footer></main>
 <script>${engine}
 ;(function(model){${client}
 })(${JSON.stringify(model).replace(/</g, '\\u003c')})</script></body></html>`;
  if (Buffer.byteLength(html) > 131072)
    throw new SiteError('Prototype exceeds 128 KiB. Reduce the number of observations or split the model.');
  return html;
}
