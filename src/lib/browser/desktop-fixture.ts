import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as accessChecks from './access';
import * as settings from './settings';
import * as routing from './routing';
import * as encryption from '../encryption';

// Exercise the actual server modules without touching the operator's Redis or PostgreSQL.
function load<T>(name: string, dependencies: Record<string,unknown>): T {
  const code = ts.transpileModule(readFileSync('src/lib/browser/'+name+'.ts','utf8'), {
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
  }).outputText;
  const result = {};
  new Function('exports','require',code)(result,(id:string)=> {
    assert.ok(id in dependencies,id);
    return dependencies[id];
  });
  return result as T;
}

export async function fixture(cloud = false) {
  const kv = new Map<string,string>();
  const events: unknown[][] = [];
  const controls = { allowlist:'example.test',champBlockedHosts:'',role:'user',temporaryDesktopAccess:false,temporaryDesktopHosts:'',desktopScroll:false, autoEnabled:true, version: 1, org:3, enabled:true, restricted:false, categoryDisabled:false, images:true };
  const redis = {
    multi(){return this;},
    async exec(){},
    setEx(k:string,_ttl:number,v:string){kv.set(k,v);return this;},
    get:(k:string)=>kv.get(k),
    getDel(k:string){const value = kv.get(k);kv.delete(k);return value;},
    del(keys:string[]){for (const k of keys) kv.delete(k);},
    set(k:string,v:string,opts:{NX?:boolean}){
      if (opts.NX ? kv.has(k) : !kv.has(k)) return null;
      kv.set(k,v);return 'OK';
    },
    eval(_script:string,options:{keys:string[];arguments:string[]}) {
      const key = options.keys[0];
      if (kv.get(key)!==options.arguments[0]) return 0;
      if (options.arguments.length===2) kv.set(key,options.arguments[1]);
      else for (const k of options.keys) kv.delete(k);
      return 1;
    },
  };
  const db = {
    selectFrom(table:string){
      return {select(){return this;},where(){return this;},innerJoin(){return this;},orderBy(){return this;},
        execute(){
          assert.equal(table,'tool_configs');
          return ['browser_task_start','browser_task_continue'].map(tool_name => ({
            id:tool_name,tool_name,version:String(controls.version),is_enabled:Number(controls.enabled),
            config_json:JSON.stringify({temporaryDesktopAccess:controls.temporaryDesktopAccess,temporaryDesktopHosts:controls.temporaryDesktopHosts,desktopScroll:controls.desktopScroll,autoEnabled:controls.autoEnabled,desktopEnabled:true,cloudEnabled:cloud,allowlist:controls.allowlist,champBlockedHosts:controls.champBlockedHosts,screenshotEnabled:controls.images}),
          }));
        },
        executeTakeFirst(){
          if (table==='browser_sessions') return {state:'observing',allowlist_json:JSON.stringify({blockedHosts:[],threatFeed:true})};
          if (table==='users') return {role:controls.role};
          if (table==='threads') return {user_id:1,organization_id:3};
          if (table==='thread_source_policies' && controls.restricted) return {policy:'{"mode":"selected"}'};
          if (table.startsWith('thread_categories') && controls.categoryDisabled) return {tool_name:'browser_task_start'};
        }};
    },
  };
  const access = load<typeof import('./policy')>('policy',{
    './routing':routing,'./access':accessChecks,'./settings':settings,
    './profiles':{liveProfile:()=>assert.fail('Desktop must never access Cloud sign-ins')},
    '../db/kysely': {getReadyDb:async()=>db,sql:(_parts:unknown,...values:unknown[])=>({as(){return 'version';},execute(){events.push(values);}})},
    '../org-membership':{resolveActiveOrganizationIdByUserId:()=>controls.org},
  });
  const desktop = load<typeof import('./desktop')>('desktop',{
    'node:crypto':await import('node:crypto'),'../redis':{getRedisClient:async()=>redis},
    '../encryption':encryption,'./policy':access,'./routing':routing,
  });
  const providers = load<typeof import('./providers')>('providers',{
    './client':{isBrowserWorkerConfigured:()=>cloud,getBrowserWorkerClient:()=>({})},'./routing':routing,'./policy':access,'./desktop':desktop,
  });
  return {desktop,providers,kv,events,controls,access};
}

