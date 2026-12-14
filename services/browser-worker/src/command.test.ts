import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { acceptCommand } from './command';

test('commands are scoped to the live session, expected observation and delivery window', () => {
  const ids = new Map<string, number>();
  const envelope = {version:1, id:randomUUID(), sessionId:'A', expires:200, expectedRevision:'new'};
  assert.equal(acceptCommand(envelope,'B','new',ids,100),false);
  assert.equal(acceptCommand(envelope,'A','old',ids,100),false);
  assert.equal(acceptCommand(envelope,'A','new',ids,201),false);
  assert.equal(acceptCommand(envelope,'A','new',ids,100),true);
  assert.equal(acceptCommand(envelope,'A','new',ids,101),false);
});
