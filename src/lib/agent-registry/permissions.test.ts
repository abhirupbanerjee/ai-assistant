import assert from 'node:assert/strict';
import test from 'node:test';
import { approvedRead, commitEvidence } from './permissions';

test('connector grants bind the exact service, method, operation and route',()=>{
  const gh='http://github-connector:8091';
  const read={method:'POST',path:'/github_list_commits'} as const;
  assert(approvedRead('github_list_commits',gh,read));
  assert(!approvedRead('github_list_commits',gh+'.example',read));
  assert(!approvedRead('github_list_commits',gh,{...read,path:'/github_create_issue'}));
  assert(!approvedRead('github_list_commits',gh,{...read,method:'DELETE'}));
  assert(!approvedRead('github_create_issue',gh,{...read,path:'/github_create_issue'}));
  assert(!approvedRead('custom_read','https://unknown.example',{method:'GET',path:'/list'}));
  assert(!approvedRead('ms_outlook_send_mail','http://drive-connector:8090',{...read,path:'/ms_outlook_send_mail'}));
  assert(approvedRead('notion_query_database','http://notion-connector:8092',{...read,path:'/notion_query_database'}));
  assert(approvedRead('sheets_get_values','http://drive-connector:8090',{...read,path:'/sheets_get_values'}));
});

test('GitHub evidence preserves commit dates, identifiers and counts without large patches',()=>{
  const commit={sha:'123',commit:{committer:{date:'2026-12-30'},message:'UI changes'},files:[{filename:'chat.tsx',patch:'private patch',additions:7}]};
  assert.deepEqual(commitEvidence('github_list_commits',{ok:true,data:[commit]}),[{sha:'123',date:'2026-12-30',message:'UI changes'}]);
  const detail=JSON.stringify(commitEvidence('get_commit',commit));
  assert.match(detail,/chat.tsx/);
  assert.doesNotMatch(detail,/private patch/);
});
