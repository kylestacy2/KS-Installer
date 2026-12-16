import test from 'node:test';
import assert from 'node:assert/strict';
import {Installer} from '../core.js';
import {makeDemo} from '../demo.js';
import {encode} from '../zip.js';

async function installed() {
  const drives=await makeDemo();
  const engine=new Installer(drives);
  await engine.scan(); await engine.createBackup(); await engine.install();
  return {drives,engine,added:engine.journal.operations.find(op=>op.before===null).path};
}

test('reopening a completed restore preserves files created later', async()=>{
  const {drives,engine,added}=await installed();
  await engine.restore();
  const local=encode('later local changes');
  await drives.sd.write(added,local);
  const writes=drives.sd.writes.length;
  await new Installer(drives).restore();
  assert.equal(drives.sd.writes.length,writes);
  assert.deepEqual(await drives.sd.read(added),local);
});

test('unexpected content prevents every restore write',async()=>{
  const {drives,added}=await installed();
  await drives.sd.write(added,encode('modified after install'));
  const writes=drives.sd.writes.length;
  await assert.rejects(new Installer(drives).restore(),/conflict/i);
  assert.equal(drives.sd.writes.length,writes);
});

test('resume skips already restored paths and keeps checkpoint coverage',async()=>{
  const {drives,engine,added}=await installed();
  await drives.sd.remove(added);
  const writes=drives.sd.writes.length;
  const resume=new Installer(drives);
  await resume.restore();
  assert.equal(resume.journal.phase,'restored');
  assert(!drives.sd.writes.slice(writes).includes(added));
  assert(!engine.checkpointIncludes('LOGS/untouched.csv'));
  assert(engine.checkpointIncludes('MODELS/one.yml'));
  engine.journal.operations.push({path:'IMAGES/New.png'});
  assert(engine.checkpointIncludes('images/new.png'));
});
