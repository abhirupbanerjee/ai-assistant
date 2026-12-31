import test from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { isAllowed } from './egress';
import { parsePublicPolicy, publicProxy } from './public-proxy';

test('public Cloud uses a distinct validated policy and only standard HTTPS', () => {
  const policy = parsePublicPolicy({blockedHosts:['deny.test'],threatFeed:true});
  assert.ok(policy);
  assert.equal(parsePublicPolicy({blockedHosts:[]}),undefined);
  assert.equal(parsePublicPolicy({...policy,blockedHosts:['https://deny.test']}),undefined);
  assert.equal(isAllowed(new URL('https://new.test'),[]),false);
  assert.equal(isAllowed(new URL('https://new.test'),policy),true);
  for (const url of ['http://new.test','https://deny.test','https://one.deny.test','https://new.test:444',
    'https://user@new.test','https://host.internal','https://127.0.0.1']) assert.equal(isAllowed(new URL(url),policy),false);
});

test('each public Cloud tunnel checks its destination before connecting', {timeout:5000},async t => {
  const dns=t.mock.method(require('node:dns/promises'),'lookup',async()=>({address:'10.0.0.1',family:4}));
  const tunnel=await publicProxy({blockedHosts:['deny.test'],threatFeed:false});
  t.after(()=>tunnel.close());
  const refused=(target:string)=>new Promise<void>((resolve,reject)=>{
    const socket=connect(Number(new URL(tunnel.proxy.server).port),'127.0.0.1');
    socket.once('connect',()=>socket.write('CONNECT '+target+' HTTP/1.1\r\nHost: '+target+'\r\n\r\n'));
    socket.once('data',()=>reject(Error('Unexpected tunnel response')));
    socket.once('error',reject);
    socket.once('close',()=>resolve());
  });
  for (const target of ['sub.deny.test:443','localhost:443','169.254.169.254:443','site.test:80']) await refused(target);
  assert.equal(dns.mock.callCount(),0);
  await refused('site.test:443');
  assert.equal(dns.mock.callCount(),1);
});
