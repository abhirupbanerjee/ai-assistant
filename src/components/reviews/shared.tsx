import type {InputHTMLAttributes} from 'react';
import type {Catalog} from '@/lib/dev/review';
import type {Opened} from '@/lib/dev/reviews/model';

export const button='inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50';
export const primary='inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-700 px-4 py-2 font-semibold text-white hover:bg-indigo-800 disabled:opacity-50';
export const field='mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-normal text-slate-900 disabled:bg-slate-50';
export const panel='min-w-0 space-y-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-5';
export const row='flex flex-wrap items-center gap-2';
export const grid='grid min-w-0 gap-3 sm:grid-cols-2';
export type Mutation=(action:string,body?:object)=>Promise<void>;
export type Props={v:Opened;catalog:Catalog;act:Mutation;editing:boolean};
export function Field({name,value,set,large=false,type='text',placeholder}:{name:string;value:string;set:(v:string)=>void;large?:boolean;type?:InputHTMLAttributes<HTMLInputElement>['type'];placeholder?:string}){
  return <label className="block min-w-0 font-medium">{name}{large?
    <textarea className={field} rows={3} maxLength={4000} value={value} placeholder={placeholder} onChange={e=>set(e.target.value)}/>:
    <input className={field} type={type} maxLength={250} value={value} placeholder={placeholder} onChange={e=>set(e.target.value)}/>}</label>;
}
export class ReviewError extends Error {
  constructor(message:string,readonly status:number){super(message);}
}
export async function api<T>(path:string,body?:object):Promise<T>{
  const res=await fetch(path,{cache:'no-store',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const data=await res.json();
  if(!res.ok)throw new ReviewError(data.error||'Review unavailable.',res.status);
  return data;
}
export const call=<T,>(catalog:Catalog,action:string,body:object={})=>api<T>('/api/dev/reviews',{...body,context:catalog.context,action});
export const link=(id:string)=>'/dev?review='+encodeURIComponent(id);
export type Transfer={title:string;scope:string;revision:number;version:number;tracks:string[];ready:boolean;metric?:string;quality?:string};
