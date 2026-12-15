import {isIP} from 'node:net';
import {privateHost} from '../browser/routing';
import type {LoadTestConfig} from '../tools/loadtest';

export const limits={p95:500,failureRate:0.05,delay:10} as const;
export const loadDefaults:LoadTestConfig={
  apiToken:'',stackId:'',maxConcurrentUsers:50,defaultDuration:300,maxDuration:600,
  cacheTTLSeconds:2592000,rateLimitPerDay:10,allowedDomains:[],
};

export function loadTarget(raw:unknown) {
  if (typeof raw!=='string' || raw.length>2048 || !/^https:\/\/[a-z0-9.-]+(\/[a-z0-9./_~-]*)?$/i.test(raw)) return;
  try {
    const url=new URL(raw);
    if (privateHost(url.hostname) || isIP(url.hostname) || url.hostname.split('.').some(label=>
      !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) || raw.split('/').some(s=>s==='.' || s==='..')) return;
    return url.href;
  } catch {return;}
}

export function approvedTarget(raw:unknown,allowed:unknown) {
  const url=loadTarget(raw);
  if (url && Array.isArray(allowed) && allowed.some(value=>typeof value==='string' &&
      loadTarget(value.includes('/')?value:'https://'+value)===url)) return url;
}

export function checkedLoadPlan(config:LoadTestConfig,input:Record<string,unknown>) {
  const url=approvedTarget(input.url,config.allowedDomains);
  const {users,duration}=input;
  const valid=(n:unknown,min:number,max:number):n is number=>
    typeof n==='number' && Number.isSafeInteger(n) && n>=min && n<=max;
  if (!url || !valid(config.maxConcurrentUsers,10,100) || !valid(config.maxDuration,90,600) ||
      !valid(config.rateLimitPerDay,1,50) || !valid(users,10,config.maxConcurrentUsers) ||
      !valid(duration,90,config.maxDuration)) return;
  return {url,users,duration,limits};
}

export function storedVerdict(raw:string,passed:boolean) {
  const metrics=JSON.parse(raw);
  const p95=metrics?.http_req_duration?.p95;
  if (!Number.isFinite(p95) || p95<=0) return null;
  if (p95>=limits.p95) return false;
  return metrics.thresholdsVerified===true?passed:null;
}
