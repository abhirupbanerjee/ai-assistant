import {z} from 'zod';
import type {Target,Pin,Project} from '../review';

export const kinds=['design','code','cyber'] as const;
export type Kind=typeof kinds[number];
export const labels={design:'Technical design',code:'Source code',cyber:'Cyber review'};
export const areas=['Identity and access','Data sovereignty','Integrations','Delivery and dependencies','Recovery and operations','Governance'];
const text=z.string().trim().max(4000);
const short=z.string().trim().max(250);
const day=z.union([z.literal(''),z.string().date()]);
const id=z.string().uuid();
const control=z.object({
  area:short,owner:short,required:z.boolean(),intent:text,status:z.enum(['Untested','Supported','Gap','Not applicable']),
  evidence:text,observed:day,expires:day,candidate:short
});
export const draftSchema=z.object({
  title:short.min(1),scope:text,exclusions:text,due:day,
  tracks:z.array(z.enum(kinds)).min(1).max(3),
  design:z.object({
    current:text,target:text,constraints:text,decision:text,alternatives:text,assumptions:text,
    components:z.array(z.object({id,name:short,owner:short,location:short,responsibility:short})).max(40),
    flows:z.array(z.object({id,from:id,to:id,contract:text,boundary:short})).max(80),
    fields:z.array(z.object({id,source:short,entity:short,rule:text,owner:short})).max(80),
    metric:short,denominator:text,numerator:text,quality:text,confirmation:text
  }),
  code:z.object({expectation:text,tests:text,limitations:text,requireChecks:z.boolean()}),
  cyber:z.object({candidate:short,controls:z.array(control).length(areas.length)})
});
export type Draft=z.infer<typeof draftSchema>;
export type Control=z.infer<typeof control>;
export const targetSchema=z.union([z.object({site:id}),z.object({repo:z.number().int().positive(),page:z.number().int().min(1).max(100),pr:z.number().int().positive().optional()})]);
export const pinSchema=z.object({head:short.min(1),base:short.nullable(),targetTip:short.optional(),version:z.number().int().optional()});
export type Source={target:Target;pin:Pin & {version?:number};checked:Project['checks'];visible:number;changed:number;hidden:number;readable:number;
  inspected:{path:string;masked:boolean;headLines:number;baseLines:number;digest:string}[];
  audit?:{at:string;paths:string[];counts:Record<string,number>}};
export const findingSchema=z.object({
  track:z.enum(kinds),anchor:short,description:text.min(1),owner:short.min(1),due:day,
  impact:z.enum(['High','Medium','Low']),confidence:z.enum(['Confirmed','Needs evidence']),blocking:z.boolean(),verify:text.min(1),
  line:z.object({path:z.string().max(500),side:z.enum(['head','base']),start:z.number().int().positive(),end:z.number().int().positive()}).optional()
});
export type Note={by:number;at:string;reason:string;revision:number};
export type Finding=z.infer<typeof findingSchema>&{id:string;raised:Note;resolved?:Note & {pin?:Source['pin'];line?:z.infer<typeof findingSchema>['line'];digest?:string;removed?:boolean};digest?:string};
export type Decision=Note&{outcome:'Approved'|'Changes requested'|'Self-reviewed'};
export type Case={
  draft:Draft;revision:number;state:'Draft'|'Submitted'|'Changes requested';source?:Source;
  findings:Finding[];decisions:Partial<Record<Kind,Decision>>;
  exceptions:Record<string,Note&{expires:string;measures:string}>;
  messages:{anchor:string;note:Note}[];
  runs:string[];chat?:string;
  prototype?:{site:string;head:string;revision:number;outdated?:boolean};
};
export type Header={id:string;owner:number;reviewer:number|null;risk:number|null;version:number;updated:string};
export type Entry=Header&{body:Case};
export type Event={version:number;at:string;actor:number;action:string;revision:number;reason:string};
export type Opened=Entry&{events:Event[];actor:number;live:boolean;closed?:boolean;assignmentsUnknown?:boolean;chatAvailable?:boolean;reports:{id:string;at:string}[];membersActive:boolean;blocked:string[];ready:boolean;history?:boolean};
export type Summary=Header&{title:string;state:string;tracks:Kind[];due:string;expiry:string;pending:number;revision:number};
export const today=()=>new Date().toISOString().slice(0,10);
export function blank(kind:Kind,title='Untitled review'):Draft {
  return {title,tracks:[kind],scope:'',exclusions:'',due:'',
    design:{current:'',target:'',constraints:'',decision:'',alternatives:'',assumptions:'',components:[],flows:[],fields:[],
      metric:'',denominator:'',numerator:'',quality:'',confirmation:''},
    code:{expectation:'',tests:'',limitations:'',requireChecks:true},
    cyber:{candidate:'',controls:areas.map(area=>({area,owner:'',required:true,intent:'',status:'Untested',evidence:'',observed:'',expires:'',candidate:''}))}};
}
export function submissionErrors(c:Case) {
  const {scope,tracks,design:d,code,cyber}=c.draft;
  const errors:string[]=[];
  if (!scope || new Set(tracks).size!==tracks.length) errors.push('Define the scope and choose distinct review types.');
  if(tracks.includes('design')){
    const ids=new Set(d.components.map(v=>v.id));
    if(!d.target || !d.decision || !ids.size || ids.size!==d.components.length ||
      d.components.some(v=>!v.name || !v.owner || !v.location || !v.responsibility))
      errors.push('Describe the target, decision and at least one complete component with an owner.');
    if(d.flows.some(f=>!ids.has(f.from)||!ids.has(f.to)||f.from===f.to||!f.contract||!f.boundary))
      errors.push('Complete each contract, boundary and endpoint.');
    if(d.fields.some(f=>!f.owner||!f.rule||!f.entity||!f.source)) errors.push('Each mapping needs source, destination, rule and owner.');
    if(d.metric && (!d.numerator||!d.denominator||!d.quality||!d.confirmation)) errors.push('Define the metric, reconciliation rule and data-owner confirmation.');
  }
  if(tracks.includes('code')){
    if(!c.source?.inspected.length || !code.tests || !code.expectation || !code.limitations)
      errors.push('Inspect a pinned file and describe expected behavior, test evidence and coverage limits.');
  }
  if(tracks.includes('cyber')){
    if(!cyber.candidate || cyber.controls.some((v,i)=>v.area!==areas[i] || !v.owner || !v.intent))
      errors.push('Name the assessment target and record an owner and requirement for every control.');
    if(tracks.includes('code') && cyber.candidate!==c.source?.pin.head) errors.push('Assess the pinned code revision.');
  }
  return errors;
}
export function blockers(c:Case,kind:Kind,now=today()){
  const result=c.findings.filter(f=>f.track===kind && f.blocking && !f.resolved).map(f=>f.description);
  if(kind==='code' && c.draft.code.requireChecks) {
    const checks=c.source?.checked;
    if(!checks?.items.length || checks.partial || checks.unavailable || checks.items.some(v=>!['passed','success'].includes(v.status)))
      result.push('Complete passing checks required on the pinned revision.');
  }
  if(kind==='cyber') for(const v of c.draft.cyber.controls){
    const exception=c.exceptions[v.area];
    if(v.status==='Not applicable' && v.evidence && !v.required) continue;
    if(!v.evidence || !v.observed || v.observed>now || !v.expires || v.expires<=now || v.candidate!==c.draft.cyber.candidate)
      result.push(v.area+' · supply current, dated evidence for this target.');
    else if(v.status!=='Supported' && !(v.status==='Gap' && !v.required && exception?.revision===c.revision && exception.expires>now))
      result.push(v.area+' · '+v.status);
  }
  return result;
}
export function readiness(c:Case,live:boolean,membersActive:boolean){
  const blocked=c.draft.tracks.flatMap(k=>[
    ...blockers(c,k),...(c.decisions[k]?.outcome==='Approved' && c.decisions[k]?.revision===c.revision?[]:[labels[k]+' needs independent approval.'])
  ]);
  if(!live) blocked.push('Source or recorded checks changed or unavailable.');
  if(!membersActive) blocked.push('Review assignments need reconfirmation.');
  if(c.state!=='Submitted') blocked.push(c.state);
  return {ready:!blocked.length,blocked};
}
