/** Current immutable execution acceptance boundaries. */
import {test} from 'node:test';import assert from 'node:assert/strict';
import {writeFileSync,readFileSync} from 'node:fs';import {resolve} from 'node:path';import {randomUUID} from 'node:crypto';
import {controlDatabasePath} from '@alpacawork/db';
import {driver,execute,receipts,setup} from './harness.ts';
// Top-level fault suites run once via test:node in all. Standalone acceptance
// covers only its own cases; use test:node for those six fault groups.
test('B1: HTTP receiver SIGKILL after admission COMMIT leaves one queued Run and Request', async t => {
  const h = await setup(t);
  assert.ok(h.task && h.placement);
  const bodyFile = h.gate('b1-body.md'), requestId = randomUUID();
  writeFileSync(bodyFile, '{"token":"B1"}');
  const result = await execute(h.root, driver,
    [h.root, h.task.id, bodyFile, requestId, h.task.hash, String(h.placement.revision)]).done;
  assert.equal(result.signal, 'SIGKILL'); assert.equal(result.stdout, '');
  const [run] = h.records(); assert.equal(h.records().length, 1); assert.equal(run.state, 'queued'); assert.equal(receipts(h.root).length, 0);
  assert.equal(run.requestId, requestId);
  assert.equal(h.getStore().readRequests().length, 1);
  h.integrity();
});

for(const before of[true,false])test(`launch outbox SIGKILL ${before?'before':'after'} commit recovers one initial invocation`,async t=>{
 const h=await setup(t),run=h.seed({},'queued',{token:'outbox'}),mode=before?'settle-before-commit':'settle-after-commit';h.closeStore();
 const result=await execute(h.root,resolve('tests/acceptance/crash-driver.ts'),[h.root,mode]).done;assert.equal(result.signal,'SIGKILL',result.stderr);
 const marker=JSON.parse(readFileSync(h.gate('crash-reached'),'utf8'));assert.equal(marker.point,mode);assert.deepEqual(marker.boundary,{database:controlDatabasePath(h.root),write:true,state:'running'});
 assert.equal(h.getStore().get(run.id)!.state,before?'queued':'running');assert.equal(receipts(h.root).length,0);
 await h.tick();await h.waitState(run.id,'succeeded');await h.tick();assert.equal(receipts(h.root).filter(r=>r.prompt===JSON.stringify({token:'outbox'})).length,1);assert.equal(h.records().length,1);h.oncePerRun();h.integrity();
});
