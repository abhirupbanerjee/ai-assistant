// Called only inside the disposable PostgreSQL schema in test-agent-registry.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { migrateChatRuns, claimChatRun, readChatRun, cancelRun } = require('../src/lib/chat-runs/store');
const { migrateChatStops } = require('../src/lib/db/html-recovery-migration');
const { observe } = require('../src/lib/chat-runs/observer');
const { directory } = require('../src/lib/agent-registry/directory');
const { asSelection } = require('../src/lib/agent-registry/catalogue');
const { executeSelection } = require('../src/lib/agent-registry/execute');
const { TeamWorkspace } = require('../src/lib/agent-registry/workspace');

module.exports = async function chatRuns(db, query) {
  await migrateChatStops(db);
  await migrateChatRuns(db);
  await migrateChatRuns(db);
  await query("INSERT INTO threads VALUES('lock-test',1,'owned',7)");
  const scope = { user: 1, org: 7, thread: 'lock-test' };
  const attempt = () => ({ ...scope, submission: randomUUID() });
  const status = (s) => readChatRun(db, s, s.submission);
  const start = (s) => claimChatRun(db, s, { message: 'Review one stop shops' });
  const store = async (accept, role = 'user') => {
    const id = randomUUID();
    await db.transaction().execute(async (tx) => {
      await tx.insertInto('messages').values({ id, thread_id: scope.thread, role }).execute();
      await accept(tx, id);
    });
    return id;
  };
  const s = attempt();
  const turn = await start(s);
  const prompt = await store(turn.accept);
  assert.equal(await start(s), null);
  await assert.rejects(claimChatRun(db, s, { message: 'different' }), /already/);
  await assert.rejects(start(attempt()), /already processing/);
  assert.equal(await status({ ...s, user: 2 }), undefined);
  assert.equal(await status({ ...s, org: 8 }), undefined);
  assert.equal(await cancelRun(db, { ...s, user: 2 }), false);
  assert.equal(await cancelRun(db, { ...s, org: 8 }), false);
  assert.equal((await status(s)).messageId, prompt);
  const chat = { user: 1, thread: scope.thread, surface: 'chat' };
  const option = (await directory(db, chat)).options.find((o) => o.id === 'consulting');
  assert.equal(option.members.length, 3);
  const source = new AbortController();
  const workspace = new TeamWorkspace();
  let resolveDone, rejectDone;
  const finished = new Promise((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  let visits = 0;
  const saved = turn.progress({type:'user_message_saved', messageId:prompt, threadId:scope.thread});
  assert.equal(saved.progressVersion, (await status(s)).version);
  turn.progress({type:'context_loaded', skills:[{name:'Research', triggerReason:'category'}], toolsAvailable:[]});
  turn.progress({type:'operation_log', category:'style', message:'customInstruction=private style'});
  turn.progress({type:'operation_log', category:'rag', message:'Searching vector database'});
  turn.progress({type:'tool_start', callId:'a', name:'web_search', displayName:'Search one'});
  turn.progress({type:'tool_start', callId:'b', name:'web_search', displayName:'Search two'});
  turn.progress({type:'tool_end', callId:'b', name:'web_search', success:false, error:'private failure'});
  turn.progress({type:'tool_end', callId:'a', name:'web_search', success:true, duration:120});
  let liveVersion = saved.progressVersion;
  const output = observe(
    source.signal,
    async (write) => {
      try {
        await executeSelection(
          db,
          {
            workspace,
            scope: chat,
            selection: asSelection(option),
            requestId: s.submission,
            messageId: prompt,
            task: 'Review one stop shops',
            evidence: async () => 'reference',
            check: turn.check,
            event: (e) => {
              const update = turn.progress(e);
              if (update.progressVersion !== undefined) {
                assert(update.progressVersion > liveVersion);
                liveVersion = update.progressVersion;
              }
              write(update);
            },
          },
          async (input) => {
            visits++;
            if (visits === 4) {
              source.abort();
              await reader.cancel();
              for (let i = 0; i < 60 && !/Step 2 of 3 .*Revision 1/.test((await status(s)).status); i++)
                await new Promise((r) => setTimeout(r, 20));
              const snapshot = await status(s);
              assert.match(snapshot.status, /Step 2 of 3 .*Revision 1/);
              assert.equal(snapshot.version, liveVersion);
              const { activity } = snapshot;
              assert.equal(activity.handover.revision, 1);
              assert.equal(activity.handover.revising, true);
              assert.equal(activity.skills[0].name, 'Research');
              assert.deepEqual(activity.toolsExecuted.map(t=>t.status), ['success','error']);
              assert.equal(activity.toolsExecuted[0].duration, 120);
              assert.equal(activity.operationLog.filter(e=>e.message==='Searching vector database').length, 1);
              assert.match(activity.operationLog.at(-1).message, /Step 2 of 3 .*Revision 1/);
              assert.doesNotMatch(JSON.stringify(snapshot), /Private research|private style|private failure/);
              assert.deepEqual((await readChatRun(db, scope)).activity, activity);
              assert.equal(await status({ ...s, user: 2 }), undefined);
              assert.equal(await status({ ...s, org: 8 }), undefined);
              const update = turn.progress({type:'operation_log',category:'llm',message:'Reviewing evidence'});
              assert(update.progressVersion > liveVersion);
              liveVersion = update.progressVersion;
              for (let i = 0; i < 60 && (await status(s)).version < liveVersion; i++)
                await new Promise(r=>setTimeout(r,20));
              const sameStep = await status(s);
              assert.equal(sameStep.status, snapshot.status);
              assert.equal(sameStep.activity.operationLog.at(-1).message, 'Reviewing evidence');
              assert.equal(activity.operationLog.length+1, sameStep.activity.operationLog.length);
            }
            if (visits > 4) assert(source.signal.aborted);
            return {
              modelUsed: input.modelOverride,
              response: {
                roleFamily: 'researcher',
                confidence: 1,
                artifact: { type: 'text', content: 'Private research ' + visits },
                suggestedNext:
                  visits === 3
                    ? { action: 'loop_back', target_subtask: option.members[1], reason: 'clarify scope' }
                    : { action: 'complete', reason: 'done' },
              },
            };
          },
          async ({ allowedModelIds }) => allowedModelIds[0],
        );
        assert.equal((await status(s)).state, 'running');
        assert.doesNotMatch(JSON.stringify(await status(s)), /Private research/);
        assert.equal(visits, 5);
        assert.match(workspace.writer(64000), /Private research/);
        resolveDone(await store(turn.publish, 'assistant'));
      } catch (e) {
        rejectDone(e);
      } finally {
        workspace.close();
        await turn.close();
      }
    },
    () => '',
    15000,
  );
  const reader = output.getReader();
  const answer = await finished;
  assert.equal((await status(s)).answerId, answer);
  assert.equal((await status(s)).activity, undefined);
  assert.equal(await cancelRun(db, s), 'delivered');
  assert.equal((await status(s)).state, 'completed');
  await assert.rejects(store(turn.publish, 'assistant'));
  console.log(
    'PASS Consulting continued after disconnect at step 4, completed',
    visits,
    'steps and delivered once',
  );

  // An old, disconnected Consulting message has registry history only.
  await query('DELETE FROM chat_runs WHERE submission_id=$1', [s.submission]);
  await query("UPDATE agent_runs SET status='failed' WHERE request_id=$1", [s.submission]);
  await query(
    "UPDATE agent_run_steps SET status='failed',failure_code='disconnected' WHERE step=4 AND run_id IN (SELECT id FROM agent_runs WHERE request_id=$1)",
    [s.submission],
  );
  assert.match((await readChatRun(db, scope, undefined, prompt)).status, /Consulting stopped at step 4/);
  assert.equal(await readChatRun(db, scope, undefined, randomUUID()), null);

  // A cancelled HTTP response body can also arrive without a request abort.
  const plain = attempt();
  const ordinary = await start(plain);
  await store(ordinary.accept);
  let resume;
  const pause = new Promise((resolve) => { resume = resolve; });
  const delivered = new Promise((resolve, reject) => {
    const stream = observe(new AbortController().signal, async write => {
      try {
        write('partial');
        await pause;
        await ordinary.check();
        ordinary.progress({ type: 'chunk', content: 'unpublished body' });
        write('complete');
        resolve(await store(ordinary.publish, 'assistant'));
      } catch (error) {
        reject(error);
      } finally {
        await ordinary.close();
      }
    }, () => '', 15000);
    const client = stream.getReader();
    client.read().then(async ({ value }) => {
      assert.equal(value, 'partial');
      await client.cancel();
      assert.equal((await status(plain)).state, 'running');
      resume();
    }).catch(reject);
  });
  const finalId = await delivered;
  assert.equal((await status(plain)).answerId, finalId);
  assert.doesNotMatch(JSON.stringify(await status(plain)), /unpublished body/);
  console.log('PASS ordinary response survived a cancelled reader without a request abort');

  const early = attempt();
  await cancelRun(db, early);
  await assert.rejects(start(early));
  const stopped = attempt();
  const stopping = await start(stopped);
  await store(stopping.accept);
  await cancelRun(db, stopped);
  await assert.rejects(store(stopping.publish, 'assistant'));
  await assert.rejects(stopping.check());
  await stopping.close();
  assert.equal((await status(stopped)).state, 'cancelled');

  const dead = attempt();
  const stale = await start(dead);
  await store(stale.accept);
  await query("UPDATE chat_runs SET lease_until=now()-interval '1 second' WHERE submission_id=$1", [
    dead.submission,
  ]);
  assert.equal((await status(dead)).state, 'failed');
  await assert.rejects(store(stale.publish, 'assistant'));
  await stale.close();
  const racing = attempt();
  const race = await start(racing);
  await store(race.accept);
  const [delivery] = await Promise.allSettled([store(race.publish, 'assistant'), cancelRun(db, racing)]);
  const published = delivery.status === 'fulfilled';
  assert.equal((await status(racing)).state, published ? 'completed' : 'cancelled');
  await race.close();
  assert.equal(
    (await query("SELECT count(*) FROM messages WHERE thread_id='lock-test' AND role='assistant'")).rows[0].count,
    published ? '3' : '2',
  );
  await query("DELETE FROM messages WHERE thread_id='lock-test'; DELETE FROM threads WHERE id='lock-test'");
  assert.equal((await query("SELECT count(*) FROM chat_runs WHERE thread_id='lock-test'")).rows[0].count, '0');
  console.log('PASS replay, ownership, early Stop, atomic Stop vs delivery, expired lease and cleanup');
};
