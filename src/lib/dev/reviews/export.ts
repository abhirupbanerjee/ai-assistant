import type {Opened} from './model';

function csvCell(s:string){
  const safe=/^[\s\u0000-\u001f]*[=+@-]/.test(s)?"'"+s:s;
  return '"'+safe.replaceAll('"','""')+'"';
}
function html(s:string){
  return s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
}
function describe(value:unknown):string{
  if(value===null || value===undefined || value==='')return '—';
  if(Array.isArray(value)){
    if(!value.length)return 'None';
    return '<ol>'+value.map(item=>'<li>'+describe(item)+'</li>').join('')+'</ol>';
  }
  if(typeof value==='object'){
    return '<dl>'+Object.entries(value).map(([k,v])=>{
      const name=k.replace(/([A-Z])/g,' $1').trim();
      return '<dt>'+html(name.charAt(0).toUpperCase()+name.slice(1))+'</dt><dd>'+describe(v)+'</dd>';
    }).join('')+'</dl>';
  }
  return html(typeof value==='boolean'?value?'Yes':'No':String(value));
}
export function pack(v:Opened,format:'html'|'csv'|'json'|'client'){
  const {draft,...record}=v.body;
  const {tracks}=draft;
  const c={...record,draft,
    decisions:Object.fromEntries(Object.entries(record.decisions).filter(([key])=>tracks.some(t=>t===key))),
    findings:record.findings.filter(f=>tracks.includes(f.track)),
    exceptions:tracks.includes('cyber')?record.exceptions:{},
    source:tracks.includes('code')?record.source:undefined,
    prototype:tracks.includes('design')?record.prototype:undefined};

  const identity={project:v.id,version:v.version,submission:c.revision,asOf:new Date().toISOString(),state:c.state,
    ready:v.ready,tracks:c.draft.tracks,sourceCurrent:v.live};
  if(format==='csv'){
    const rows=[['Project','Version','Review','Finding','Owner','Due','Impact','Evidence','Blocking','Retest','Disposition'],
      ...c.findings.map(f=>[v.id,String(v.version),f.track,f.description,f.owner,f.due,f.impact,f.confidence,String(f.blocking),f.verify,f.resolved?'Verified':'Open'])];
    return rows.map(r=>r.map(csvCell).join(',')).join('\r\n');
  }
  const decisions=Object.entries(c.decisions).map(([track,d])=>({track,outcome:d.outcome,date:d.at}));
  const summary={...identity,decisions,openActions:c.findings.filter(f=>!f.resolved).length,exceptions:Object.keys(c.exceptions).length,
    limitations:'Status summary only. Scope text, names, source details and evidence omitted. Applies only to this version.'};
  if(format==='json'){
    const {design,code,cyber,...scope}=draft;
    const sections={design,code,cyber};
    return JSON.stringify({...identity,blocked:v.blocked,...c,
      draft:{...scope,...Object.fromEntries(tracks.map(k=>[k,sections[k]]))}},null,2);
  }
  const sections:Record<string,unknown>=format==='client'?{'Decision summary':summary}:
    {'Review status':identity,'Decisions':c.decisions,'Outstanding conditions':v.blocked,
      'Scope and requirements':{title:c.draft.title,scope:c.draft.scope,due:c.draft.due,exclusions:c.draft.exclusions},
      'Technical design':c.draft.tracks.includes('design')?c.draft.design:undefined,
      'Source review':c.draft.tracks.includes('code')?c.draft.code:undefined,'Coverage and pins':c.source,
      'Control assessments':c.draft.tracks.includes('cyber')?c.draft.cyber:undefined,
      'Risk exceptions':c.exceptions,'Action register':c.findings,'Comments':c.messages};
  return '<!doctype html><html lang="en"><meta charset="utf-8"><title>Dev review</title><style>body{font:16px/1.55 system-ui;max-width:850px;margin:auto;padding:32px;color:#172554}h2{border-top:1px solid #ddd;padding-top:20px;break-after:avoid}body{overflow-wrap:anywhere}dl{margin:0}dt{color:#4f46a4;font-size:13px;font-weight:650;break-after:avoid}dd{margin:0 0 10px;white-space:pre-wrap}dd dl,li{padding:10px 15px;border-left:2px solid #dbe3fa}li{margin-bottom:10px}ol{padding-left:20px}h1{color:#312e81}h2{font-size:20px}@media print{body{font-size:11pt;padding:0}}</style><h1>Dev review · v'+c.revision+'</h1>'+
    Object.entries(sections).filter(([,data])=>data!==undefined).map(([k,data])=>'<h2>'+k+'</h2>'+describe(data)).join('')+'</html>';
}
