import test from 'node:test';
import assert from 'node:assert/strict';
import {Installer,JOURNAL,readJournal} from '../core.js';
import {makeDemo,MemoryFS} from '../demo.js';
import {encode,utf8} from '../zip.js';

async function prepared(){
  const drives=await makeDemo(),engine=new Installer(drives);
  const initial=structuredClone(drives.sd.files);
  await engine.scan();await engine.createBackup();
  return {...drives,engine,initial};
}

test('every SD intent can be reopened after a disconnect and restores only the intended prefix',async()=>{
  const f=await prepared(),snapshots=[];
  const write=f.backup.write.bind(f.backup);
  f.backup.write=async(path,bytes)=>{
    await write(path,bytes);
    if(path===JOURNAL&&f.engine.journal.phase==='installing'){
      assert(bytes.length<400,'progress must be independent of file count');
      const journal=await readJournal(f.backup,f.manifest);
      assert.deepEqual(journal.touched,f.engine.journal.touched);
      assert.equal(journal.touched.length,f.sd.writes.length+(snapshots.length?1:0));
      snapshots.push({sd:new MemoryFS(Object.fromEntries(f.sd.files)),backup:new MemoryFS(Object.fromEntries(f.backup.files))});
    }
  };
  await f.engine.install();
  assert.equal(snapshots.length,f.engine.plan.length+1);
  assert.equal(f.backup.writes.filter(p=>p==='installation-plan.json').length,1);
  for(const drives of snapshots){
    const next=new Installer({...f,...drives});
    await next.restore();
    assert.deepEqual(drives.sd.files,f.initial);
  }
  assert.deepEqual(f.boot.writes,[]);
});

test('recovery accepts only intact progress bound to its original plan, including interrupted creation',async()=>{
  const f=await prepared(),write=f.sd.write.bind(f.sd);
  let interrupted;
  f.sd.write=async(path,bytes,created)=>{
    if(created&&!interrupted){
      f.sd.files.set(path,new Uint8Array());
      await created(42);
      interrupted={path,sd:new MemoryFS(Object.fromEntries(f.sd.files)),backup:new MemoryFS(Object.fromEntries(f.backup.files))};
    }
    await write(path,bytes);
  };
  await f.engine.install();
  const {path,sd,backup}=interrupted;
  const journal=await readJournal(backup,f.manifest);
  assert.deepEqual(journal.creating,{path,modified:42});
  assert.equal(journal.touched.at(-1),path);
  for(const filename of [JOURNAL,'installation-plan.json']){
    const bytes=backup.files.get(filename);
    const changed=JSON.parse(utf8.decode(bytes));
    if(filename===JOURNAL)changed.progress.count--;else changed.board='wrong';
    backup.files.set(filename,encode(JSON.stringify(changed)));
    await assert.rejects(new Installer({...f,sd,backup}).restore(),/damaged/i);
    assert.deepEqual(sd.writes,[]);
    backup.files.set(filename,bytes);
  }
  sd.blob=async()=>({size:0,lastModified:42});
  await new Installer({...f,sd,backup}).restore();
  assert.deepEqual(sd.files,f.initial);
});

for(const file of ['installation-plan.json',JOURNAL])test('unverified '+file+' prevents corresponding SD write',async()=>{
  const f=await prepared(),write=f.backup.write.bind(f.backup);
  let failed=false;
  f.backup.write=async(path,bytes)=>{
    if(path===file&&f.engine.journal.phase==='installing'&&!failed&&
        (file!==JOURNAL||f.engine.journal.touched.length===2)){
      failed=true;bytes=bytes.slice(1);
    }
    await write(path,bytes);
  };
  await assert.rejects(f.engine.install(),/verification failed/);
  assert(failed);
  assert.deepEqual(f.sd.files,f.initial);
  assert.deepEqual(f.boot.writes,[]);
  assert(!f.sd.writes.includes(f.engine.plan[1].path));
});

for(const stage of ['first','last','firmware'])test('cancel after '+stage+' read leaves final verification retryable',async()=>{
  const f=await prepared();await f.engine.install();await f.engine.copyFirmware();
  const read=f.boot.read.bind(f.boot);
  let stop=false;
  f.engine.cancel=()=>stop;
  f.engine.progress=(n,total)=>{if(stage==='first'&&n===1||stage==='last'&&n===total)stop=true;};
  f.boot.read=async path=>{if(stage==='firmware'&&path==='CURRENT.UF2')stop=true;return read(path);};
  await assert.rejects(f.engine.verifyFinal({reconnected:true}),/Verification cancelled/);
  assert.equal(f.engine.journal.phase,'firmware-copied');
  const saved=await readJournal(f.backup,f.manifest);
  assert.equal(saved.phase,'firmware-copied');assert(!saved.verification);
  await new Installer(f).verifyFinal({reconnected:true});
  assert.deepEqual(f.boot.writes,['KSE.UF2']);
});
