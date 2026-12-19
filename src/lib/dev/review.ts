// Shared data and local review helpers. Project text is never executed or
// treated as HTML, instructions, model input or a shell command.
export type Target = {site:string} | {repo:number; page:number; pr?:number};
export type Pin = {head:string;base:string|null;targetTip?:string};
export type Catalog = {
  reviews?:boolean;
  chatTransfer?:boolean;
  followUp?:boolean;
  prototypes?:boolean;
  organization?:boolean;
  context:string;
  sites:{id:string;name:string;stage:string}[];
  github:boolean;
  desktop?:boolean;
  sandbox?:string;
  changes?:boolean;
  websites?:boolean;
  audits?:boolean;
  references?:boolean;
  git?:boolean;
};
export type Repositories={repositories:{id:number;name:string;branch:string}[];more:boolean};
export type Entry={path:string;sha:string;size:number;mode?:string};
export type ProjectData=Pin & {
  version?:number;
  name:string;title:string;before:Entry[];after:Entry[];
  documents?:{name:string;revision:number;report:import('../projects/file-review').FileReview}[];
  checks:{items:import('../site-hosting/checks').RecordedCheck[];unavailable?:boolean;partial?:boolean};
  pulls:{number:number;title:string}[]|null;
};
export type FileData=Pin & {path:string;previous:string|null;current:string|null};
export type FileRow={path:string;change:'added'|'deleted'|'modified'|'unchanged'|'source';readable:boolean;size:number};
export type Project=Omit<ProjectData,'before'|'after'> & {files:FileRow[];hidden:number};
export type Finding={side:'base'|'head';line:number;message:string};
export type Detail=FileData & {notes:Finding[];review:Finding[];redacted:boolean};
export type Line={before?:number;after?:number;text:string};
export type Evidence=Pick<Detail,'path'|'notes'|'review'|'redacted'>;

export function allowedPath(path:string) {
  return !!path && path.length<=500 && !/[\x00-\x1f\x7f\\\u202a-\u202e\u2066-\u2069]/.test(path) &&
    path.split('/').every(segment=>!!segment && segment!=='.' && segment!=='..' &&
      !/^(?:\.git|\.ssh|\.aws|\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|id_(?:rsa|ed25519)|secrets?|credentials?)(?:\..*)?$/i.test(segment))
    && !/\.(?:pem|key|p12|pfx|kdbx|jks|sqlite3?|db|env)$/i.test(path);
}
export const textFile=(path:string)=>/\.(?:[cm]?[jt]sx?|py|php|rb|rs|go|java|kt|c|cpp|h|cs|swift|sh|sql|css|scss|less|html?|vue|svelte|json|toml|mdx?|txt|ya?ml|xml|graphql|ini|conf|properties|gradle|lock)$/i.test(path) ||
  /(^|\/)(?:Dockerfile|Makefile|README|LICENSE|\.gitignore)$/i.test(path);
export const testFile=(path:string)=>/(?:^|[._/-])(?:__tests__|tests?|spec|e2e)(?:[._/-]|$)/i.test(path);
export const changed=(f:FileRow)=>!['source','unchanged'].includes(f.change);

export function summarize({before,after,...info}:ProjectData):Project {
  const prior=new Map(before.map(f=>[f.path,f]));
  const next=new Map(after.map(f=>[f.path,f]));
  const files:FileRow[]=[];
  let hidden=0;
  for (const path of new Set([...next.keys(),...prior.keys()])) {
    if (!allowedPath(path)) { hidden++;continue; }
    const a=prior.get(path),b=next.get(path);
    const size=Math.max(a?.size ?? 0,b?.size ?? 0);
    const change=!info.base?'source':!a?'added':!b?'deleted':a.sha===b.sha && a.mode===b.mode?'unchanged':'modified';
    files.push({path,change,size,readable:size<=131072 && textFile(path)});
  }
  files.sort((a,b)=>Number(changed(b))-Number(changed(a)) || a.path.localeCompare(b.path));
  return {...info,files,hidden};
}

function lines(text:string|null) {
  return text===null?[]:text.replace(/\r\n/g,'\n').split('\n');
}

// Keep line numbers for both revisions. Bound the alignment matrix on large
// files and show the entire unmatched region as a replacement if necessary.
export function compare(previous:string|null,current:string|null):Line[] {
  const a=lines(previous),b=lines(current),result:Line[]=[];
  let i=0,j=0,m=a.length,n=b.length;
  const same=()=>result.push({text:a[i],before:++i,after:++j});
  while (i<m && j<n && a[i]===b[j]) same();
  while (m>i && n>j && a[m-1]===b[n-1]) {m--;n--;}
  const start=i,width=n-j+1,offset=j;
  const cells=(m-i+1)*width;
  const table=cells<=750000 ? new Uint32Array(cells) : null;
  const at=(x:number,y:number)=>(x-start)*width+y-offset;
  if (table) for (let x=m-1;x>=i;x--) for (let y=n-1;y>=j;y--) {
    table[at(x,y)]=a[x]===b[y]?table[at(x+1,y+1)]+1:Math.max(table[at(x+1,y)],table[at(x,y+1)]);
  }
  while (i<m || j<n) {
    if (i<m && j<n && a[i]===b[j]) same();
    else if (i<m && (j===n || !table || table[at(i+1,j)]>=table[at(i,j+1)])) result.push({text:a[i],before:++i});
    else result.push({text:b[j],after:++j});
  }
  while (i<a.length) same();
  return result;
}

function mask(value:string|null) {
  if (value===null) return null;
  return value.replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/g,
    block=>block.split('\n').map(()=>'[redacted]').join('\n'))
    .replace(/^.*(?:(?:password|token|secret|api[_-]?key|authorization|private_key)\b["']?[ \t]*[:=]|\b(?:gh[pousr]_|github_pat_|sk-|AKIA)[\w-]{12,}|:\/\/[^/\s]+:[^/\s]+@).*$/gim,'[redacted]');
}

const declaration=/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|interface|type|def|fn|struct|enum|func|const|let|var)\s+([\w$]+)/;
function explain(line:string) {
  const name=declaration.exec(line)?.[1];
  if (name && /^(GET|POST|PATCH|PUT|DELETE|HEAD)$/.test(name)) return 'Handles incoming '+name+' requests.';
  if (name && /^use[A-Z]/.test(name)) return 'Defines '+name+', a possible reusable React hook.';
  if (name && /\b(?:function|def|fn|func)\b|=>/.test(line)) {
    const purpose=name.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/_/g,' ').toLowerCase();
    const parts=purpose.match(/^(load|fetch|get|read|save|write|create|render|parse|validate|update|delete|remove|build|list|format|filter) (.+)$/);
    if (parts) return name+' appears to '+parts[1]+' '+parts[2]+' based on its name.';
    return 'Defines '+name+' as a callable entry point.';
  }
  if (name && /\b(class|interface|type|enum|struct)\b/.test(line)) return 'Defines the structure of '+name+'.';
  if (/\b(?:POST|PUT|DELETE|PATCH)\b/.test(line) && /method\s*:/.test(line)) return 'Specifies a write request. Check its intended effect and permission requirements.';
  if (/\bfetch\s*\(|\baxios\./.test(line)) return 'Requests data from a service. Check loading and error behavior.';
  if (/\b(?:useState|useReducer)\(/.test(line)) return 'Stores component state that can trigger a new render.';
  if (/\buseEffect\(/.test(line)) return 'Runs an effect after rendering. Check its dependencies and cleanup.';
  if (/addEventListener\(|\bon(?:Click|Submit|Change)=/.test(line)) return 'Connects a browser event to an action.';
  if (/<form\b/i.test(line)) return 'Collects user input for submission.';
  if (/<(?:nav|main|header|footer)\b/i.test(line)) return 'Defines a page landmark for navigation.';
  if (/@media\b/.test(line)) return 'Applies conditional layout rules for matching displays.';
  if (/\b(?:test|it|describe)\s*\(/.test(line)) return 'Declares a test or test group. Its presence does not confirm a passing result.';
  if (/^\s*(?:import |from |.*\brequire\()/.test(line)) return 'Loads a dependency used by this module.';
}

export function describe(raw:FileData):Detail {
  const previous=mask(raw.previous),current=mask(raw.current);
  const notes:Finding[]=[],review:Finding[]=[];
  const side=current===null?'base':'head';
  const observations=new Set<string>();
  lines(current ?? previous).forEach((text,i)=>{
    if (notes.length>=12) return;
    const message=explain(text.slice(0,1600));
    if (message && !observations.has(message)) {
      notes.push({side,line:i+1,message});
      observations.add(message);
    }
  });
  if (!notes.length) notes.push({side,line:1,message:testFile(raw.path)?'Test source. Read recorded checks separately.':
    raw.path.endsWith('.json')?'Structured JSON data or configuration. Check how consumers use these fields.':'No recognized declarations. Inspect the source directly.'});
  const removed=new Map<string,number>();
  const present=new Set<string>();
  for (const row of compare(previous,current)) {
    const text=row.text.slice(0,1600);
    const symbol=declaration.exec(text)?.[1];
    if (symbol && row.after) present.add(symbol);
    if (!row.after && symbol && /^\s*export\s/.test(text)) removed.set(symbol,row.before!);
    if (!row.after || row.before || review.length>=8) continue;
    const message=/<img\b[^>]*>/i.test(text) && !/\balt\s*=/i.test(text)?'Image has no visible alt attribute on this line. Verify its text alternative.':
      /\b(?:it|test|describe)\.(?:skip|only)\s*\(/.test(text)?'Check whether this test filter should remain.':
      /\b(?:TODO|FIXME)\b/.test(text)?'Unresolved work marker. Confirm the intended behavior.':
      /\b(?:fetch|axios)\b/.test(text)?'Check response handling and add coverage for unsuccessful requests.':null;
    if (message) review.push({side:'head',line:row.after,message});
  }
  for (const [symbol,line] of removed) if (!present.has(symbol) && review.length<12)
    review.push({side:'base',line,message:'Export '+symbol+' is absent from the current file. Verify callers and any replacement.'});
  return {path:raw.path,head:raw.head,base:raw.base,targetTip:raw.targetTip,current,previous,notes,review,
    redacted:current!==raw.current || previous!==raw.previous};
}

export function planFor(project:Project,evidence:Evidence[],objective:string) {
  const changes=project.files.filter(changed);
  const tests=project.files.filter(f=>testFile(f.path) && f.change!=='deleted');
  const words=Array.from(new Set(objective.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []))
    .filter(word=>!['the','and','for','with','from','this','that','should','change','add','update'].includes(word)).slice(0,20);
  const focus=changes.length?changes:project.files.filter(f=>f.readable);
  const matches=project.files.filter(f=>words.some(word=>f.path.toLowerCase().includes(word))).slice(0,6);
  const candidates=Array.from(new Set([...matches,...focus]));
  const goal=objective.trim() || 'Review '+project.title;
  const cite=(path:string,f:Finding)=>path+':'+f.line+' @ '+(f.side==='base'?project.base:project.head);
  const checks=project.checks.items;
  return [
    '# '+goal,
    project.name+' · '+project.title,
    'Pinned revision '+project.head,
    ...(project.targetTip?['Target branch tip '+project.targetTip]:[]),
    ...(project.base?['Comparison base '+project.base]:['No comparison base selected.']),
    '', '## Scope',
    ...focus.slice(0,30).map(f=>'- '+f.change+' · '+f.path),
    ...(focus.length>30?['- '+(focus.length-30)+' more files outside this summary.']:[]),
    'Inspected '+evidence.length+' of '+project.files.length+' visible files. '+project.hidden+' sensitive or unsupported paths hidden.',
    '', '## Evidence',
    ...evidence.flatMap(file=>[...file.notes.slice(0,3),...file.review].map(f=>'- '+cite(file.path,f)+' — '+f.message)),
    ...evidence.filter(f=>f.redacted).map(f=>'- '+f.path+' has masked lines. Verify those lines separately.'),
    ...checks.map(c=>'- '+c.name+' · '+c.status+' @ '+project.head),
    ...(!checks.length || project.checks.unavailable || project.checks.partial?['- Check history incomplete or unavailable.']:[]),
    '', '## Proposed work',
    ...checks.filter(c=>['failed','failure','timed_out','cancelled','action_required'].includes(c.status)).map(c=>'- Investigate '+c.name+' before applying changes.'),
    ...evidence.flatMap(file=>file.review.map(f=>'- '+f.message+' ('+cite(file.path,f)+')')),
    ...matches.map(f=>'- Review '+f.path+' for the requested '+words.filter(word=>f.path.toLowerCase().includes(word)).join(' ')+' changes.'),
    ...candidates.filter(f=>!evidence.some(e=>e.path===f.path)).slice(0,5).map(f=>'- Inspect '+f.path+' and its callers before changing it.'),
    ...changes.filter(f=>f.change==='deleted').slice(0,5).map(f=>'- Verify references to deleted file '+f.path+' and confirm a replacement or intentional removal.'),
    ...(evidence.some(f=>/\.(css|html?|tsx|jsx)$/.test(f.path))?['- Compare narrow and wide layouts and check keyboard navigation in a private preview.']:[]),
    '- Confirm the smallest change that meets the objective and preserve unrelated behavior.',
    ...(tests.length?['- Review relevant coverage in '+tests.slice(0,4).map(t=>t.path).join(', ')+'.']:['- Identify or add regression coverage for the changed behavior.']),
    ...(changes.length && !changes.some(f=>testFile(f.path))?['- No test-file changes identified by name. Verify coverage for this proposal.']:[]),
    '- Recheck the pinned revision before implementation and request a separate decision for any edits.',
    '', 'Read-only review. No builds, tests, changes or release actions were performed by Dev.',
  ].join('\n');
}
