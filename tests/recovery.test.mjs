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

for(const step of ['open','write','close','changed','replaced','lost'])test('Skip backup with a failed first settings write at '+step,async()=>{
  const drives=await makeDemo(),{sd}=drives,path=drives.manifest.settings.path;
  sd.files.delete(path);
  const engine=new Installer(drives);
  await engine.scan();await engine.skipBackup({confirmed:true});
  let modified=100,replaced=false;
  const fail=()=>{
    if(step==='changed')modified++;
    if(step==='replaced')replaced=true;
    throw Error('Writer unavailable');
  };
  const entry={
    isSameEntry:async handle=>handle===entry,
    getFile:async()=>({size:sd.files.get(path).length,lastModified:modified}),
    createWritable:async()=>{
      if(step!=='write'&&step!=='close')fail();
      return {write:async()=>{if(step==='write')fail();},close:async()=>fail(),abort:async()=>{}};
    }
  };
  const folder={
    getDirectoryHandle:async()=>folder,
    getFileHandle:async(name,{create})=>{
      if(!sd.files.has(path)){
        if(!create)throw new DOMException('Missing','NotFoundError');
        sd.files.set(path,new Uint8Array());
      }
      return replaced?{...entry}:entry;
    },
    removeEntry:async name=>{
      assert.equal(name,'settings.lua');
      if(step==='lost')throw Error('Disconnected');
      sd.files.delete(path);
    }
  };
  const browser=new BrowserFS(folder),normal=sd.write.bind(sd);
  sd.write=(p,...args)=>p===path?browser.write(p,...args):normal(p,...args);
  await assert.rejects(engine.install(),/Writer unavailable/);
  assert.equal(drives.boot.writes.length,0);
  assert.equal(drives.backup.writes.length,0);
  sd.write=normal;
  const retry=new Installer(drives);
  if(['changed','replaced','lost'].includes(step)){
    await assert.rejects(retry.scan(),/Empty file.*settings.lua/);
    assert.equal(sd.files.get(path).length,0);
    assert.equal(retry.plan,null);
    return;
  }
  assert(!sd.files.has(path));
  assert((await retry.scan()).operations.some(op=>op.path===path));
  await retry.skipBackup({confirmed:true});await retry.install();
  assert.deepEqual(await sd.read(path),drives.files.get(path));
});

for(const path of ['scripts/RF2/settings.lua','Images/Wallpapers/KSE Light.png','THEMES/Light/theme.yml']){
  test('existing empty entry requires manual recovery, including FAT alias '+path,async()=>{
    const f=await makeDemo();
    if(path.endsWith('settings.lua'))f.sd.files.delete(f.manifest.settings.path);
    else f.manifest.files.push({path:path.toUpperCase(),sha256:'a'.repeat(64),size:100});
    f.sd.files.set(path,new Uint8Array());
    const engine=new Installer(f);
    await assert.rejects(engine.scan(),error=>error.message.includes('Empty file')&&error.message.includes(path));
    assert(!engine.plan);
    assert.equal(f.sd.files.get(path).length,0);
    assert.deepEqual(f.sd.writes,[]);
  });
}

test('an empty settings file on reconnection cannot pass verification',async()=>{
  const {drives,engine}=await installed();
  await engine.copyFirmware();
  drives.sd.files.set(drives.manifest.settings.path,new Uint8Array());
  await assert.rejects(engine.verifyFinal({reconnected:true}),/Empty file.*settings.lua/);
  assert.equal(engine.journal.phase,'firmware-copied');
  drives.sd.files.set(drives.manifest.settings.path,encode('return {modified=true}'));
  await engine.verifyFinal({reconnected:true});
});
