import test from 'node:test';
import assert from 'node:assert/strict';
import {savedTurn} from './saved-turn';
test('stream loss can reconcile only the exact saved answer without replay',()=>{
  const u={id:'abc',role:'user'},a={id:'xyz',role:'assistant'};
  assert.equal(savedTurn([u,a],u.id),a);
  assert.equal(savedTurn([u],u.id),undefined);
  assert.equal(savedTurn([u,a],'other'),undefined);
  assert.equal(savedTurn([u,a,{...u,id:'later'},a],u.id),undefined);
  assert.equal(savedTurn([{...u,id:'user-1'},a],'user-1'),undefined);
});
