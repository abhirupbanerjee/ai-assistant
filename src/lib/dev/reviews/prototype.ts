// A fixed, offline fixture. No customer fields, generated scripts or remote assets.
export const dashboard=`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'">
<title>Provider reporting · Synthetic scenario</title>
<style>
*{box-sizing:border-box}body{font:15px/1.5 system-ui;margin:auto;max-width:940px;padding:22px;color:#193451;background:#f4f8fb}
nav,section,form{display:flex;align-items:center;gap:12px;flex-wrap:wrap}nav{justify-content:space-between}h1{font-size:clamp(22px,4vw,30px);letter-spacing:-.04em}
article{background:#112f4f;color:white;border-radius:16px;padding:24px;margin:20px 0}
output{display:block;color:#87efe1;font-size:42px;font-weight:700}progress{width:100%;height:14px;accent-color:#14b8a6}
button,select{font:inherit;border:1px solid #c0cfe1;border-radius:8px;background:white;padding:7px;color:inherit}
button{cursor:pointer}form{margin-top:16px}form button{background:#174370;color:white}table{width:100%;border-collapse:collapse;background:white}
td,th{padding:9px;border-bottom:1px solid #d2dce7;text-align:left}small{font-weight:600;color:#335785}[hidden]{display:none}
</style></head><body>
<nav><small>SYNTHETIC DATA · ROLE SIMULATION</small><button id="reset">Reset example</button></nav>
<main><h1>Provider performance</h1>
<section><label>View <select id="role"><option>Executive</option><option>Provider A</option><option>Provider B</option><option>Steward</option></select></label>
<label id="filter">Provider <select id="provider"><option>All</option><option>A</option><option>B</option></select></label></section>
<article>Completed within five calendar days<output id="rate" aria-live="polite"></output>
<progress id="bar" max="100"></progress><div id="summary"></div></article>
<p>Identical submissions count once per provider. Disputed dates are excluded until the steward confirms a value.</p>
<table id="cases"><thead><tr><th>Case</th><th>Days</th><th>Outcome</th></tr></thead><tbody></tbody></table>
<form id="resolve"><label>Case B · 19 <select id="days"><option value="8">Day 8</option><option value="3">Day 3</option></select></label><button id="confirmDate" type="button">Confirm date</button></form>
<p id="hint">Choose Steward to reconcile a disputed case.</p></main>
<script>
const get=id=>document.getElementById(id);
let confirmed=0;
function show(){
 const role=get('role').value,privateView=role.startsWith('Provider');
 get('filter').hidden=privateView;
 const provider=privateView?role.slice(-1):get('provider').value;
 const rows=[['A',17,4],['A',17,4],['B',17,7],['A',18,5],['B',19,3],['B',19,8]];
 const map=new Map();
 for(const [org,id,days] of rows){
   if(provider!=='All'&&org!==provider)continue;
   const key=org+' · '+id;
   map.set(key,map.has(key)&&map.get(key)!==days?confirmed:days);
 }
 const valid=[...map.values()].filter(Boolean),onTime=valid.filter(v=>v<=5).length;
 const value=valid.length?100*onTime/valid.length:0;
 get('rate').textContent=valid.length?Number(value.toFixed(1))+'%':'No eligible cases';
 get('bar').value=value;
 get('summary').textContent=onTime+' of '+valid.length+' accepted · '+(map.size-valid.length)+' disputed';
 const table=get('cases');table.hidden=role==='Executive';
 const body=table.tBodies[0];body.replaceChildren();
 if(!table.hidden)for(const [id,days] of map){
   const row=body.insertRow();
   for(const value of [id,days||'3 or 8',!days?'Disputed':days<=5?'On time':'Late'])row.insertCell().textContent=value;
 }
 get('resolve').hidden=role!=='Steward'||provider==='A'||!!confirmed;
 get('hint').hidden=!!confirmed||role==='Steward';
}
get('provider').onchange=get('role').onchange=show;
get('confirmDate').onclick=()=>{confirmed=Number(get('days').value);show();};
get('reset').onclick=()=>{confirmed=0;for(const key of ['provider','role','days'])get(key).selectedIndex=0;show();};
show();
</script></body></html>`;
