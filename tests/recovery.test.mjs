import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserFS} from '../fs.js';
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

// Emulate the File System Access API creating the directory entry before
// opening its stream. Other operations still use the ordinary demo card.
async function failedCreation({disconnect=false,edit=false}={}){
  const drives=await makeDemo(),sd=drives.sd;
  const engine=new Installer(drives);
  await engine.scan();await engine.createBackup();
  const added=engine.journal.operations.find(op=>op.before===null).path;
  const removed=engine.journal.operations.find(op=>op.after===null).path;
  const previous=await sd.read(removed);
  let modified=123456;
  const entry={
    getFile:async()=>({size:sd.files.get(added).length,lastModified:modified}),
    createWritable:async()=>{
      if(edit)modified++;
      throw Error('No space for stream');
    }
  };
  const folder={
    getDirectoryHandle:async()=>folder,
    getFileHandle:async(name,{create})=>{
      if(!sd.files.has(added)){
        if(!create)throw new DOMException('Missing','NotFoundError');
        sd.files.set(added,new Uint8Array());
      }
      return entry;
    }
  };
  const adapter=new BrowserFS(folder),write=sd.write.bind(sd),blob=sd.blob.bind(sd);
  sd.write=(p,...args)=>p===added?adapter.write(p,...args):write(p,...args);
  sd.blob=p=>p===added?entry.getFile():blob(p);
  sd.fail=(action,p)=>{if(disconnect&&p===added&&action==='remove')throw Error('Disconnected');};
  await assert.rejects(engine.install(),/No space for stream/);
  sd.fail=null;
  assert.equal(drives.boot.writes.length,0);
  return {drives,engine,added,removed,previous};
}

for(const disconnect of [false,true]){
  test('failed new stream restores earlier removal '+(disconnect?'after reopening':'immediately'),async()=>{
    const {drives,engine,added,removed,previous}=await failedCreation({disconnect});
    assert.equal(engine.journal.phase,disconnect?'recovery-required':'restored');
    await new Installer(drives).restore();
    assert.equal(await drives.sd.exists(added),false);
    assert.deepEqual(await drives.sd.read(removed),previous);
  });
}

test('a later empty file does not belong to an interrupted creation',async()=>{
  const {drives,added}=await failedCreation({edit:true});
  await assert.rejects(new Installer(drives).restore(),/conflict/i);
  assert.equal(await drives.sd.exists(added),true);
});

test('a newly empty path after successful install remains a restore conflict',async()=>{
  const {drives,added}=await installed();
  await drives.sd.write(added,new Uint8Array());
  await assert.rejects(new Installer(drives).restore(),/conflict/i);
  assert.equal(await drives.sd.exists(added),true);
});
