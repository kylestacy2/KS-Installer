import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {Installer,previewInventory} from '../core.js';
import {BrowserFS} from '../fs.js';
import {makeDemo} from '../demo.js';
import {encode} from '../zip.js';

// Model real directory entries separately from explicit path lookups. Replace a
// handle (not just its bytes) when simulating a file swapped between checks.
function card(files){
  const calls={folders:[],files:[],metadata:[],reads:[],lists:0};
  function directory(prefix){
    return {
      kind:'directory',children:new Map(),
      async *entries(){calls.lists++;yield* this.children;},
      async getDirectoryHandle(name,{create}){assert(!create);calls.folders.push(prefix+name);return this.children.get(name);},
      async getFileHandle(name,{create}){assert(!create);calls.files.push(prefix+name);return this.children.get(name);}
    };
  }
  const root=directory('');
  function put(path,bytes){
    const parts=path.split('/'),name=parts.pop();
    let dir=root,prefix='';
    for(const part of parts){
      prefix+=part+'/';
      if(!dir.children.has(part))dir.children.set(part,directory(prefix));
      dir=dir.children.get(part);
    }
    dir.children.set(name,{kind:'file',async getFile(){
      calls.metadata.push(path);
      if(typeof bytes==='function')return bytes();
      return {size:bytes.length,async arrayBuffer(){calls.reads.push(path);return bytes.slice().buffer;}};
    }});
  }
  for(const [path,bytes] of files)put(path,bytes);
  return {sd:new BrowserFS(root),calls,put};
}

test('scan reuses listed handles and matches the uncached drive inventory',async()=>{
  const demo=await makeDemo(),{sd,calls}=card(demo.sd.files);
  const baseline=new Installer(demo),engine=new Installer({...demo,sd});
  assert.deepEqual(await engine.scan(),await baseline.scan());
  assert.deepEqual(engine.preview,baseline.preview);
  assert.deepEqual(calls.folders,['RADIO']);
  assert.deepEqual(calls.files,['RADIO/radio.yml']);
  const all=[...demo.sd.files.keys(),'RADIO/radio.yml'];
  assert.deepEqual(calls.metadata.sort(),all.sort());
  assert.deepEqual(calls.reads.sort(),all.filter(p=>!p.startsWith('IMAGES/')&&!p.startsWith('LOGS/')));
});

test('backup opens fresh files and fully verifies the media that preview only sized',async()=>{
  const demo=await makeDemo(),{sd,calls,put}=card(demo.sd.files);
  const engine=new Installer({...demo,sd});
  const path='LOGS/flight.csv',replacement=demo.sd.files.get(path).slice();
  replacement[0]^=1;
  await engine.scan();assert(!calls.reads.includes(path));
  put(path,replacement);
  await engine.createBackup();
  assert.equal(engine.journal.phase,'backup-verified');
  assert.deepEqual(await demo.backup.read('SD/'+path),replacement);
  assert(calls.reads.includes('IMAGES/My helicopter.png'));
});

test('a fresh pre-write listing catches a same-size replacement even with backup skipped',async()=>{
  const demo=await makeDemo(),{sd,calls,put}=card(demo.sd.files);
  const engine=new Installer({...demo,sd});
  await engine.scan();await engine.skipBackup({confirmed:true});
  const path='SCRIPTS/RF2/rf2.lua',lists=calls.lists;
  put(path,new Uint8Array(demo.sd.files.get(path).length));
  await assert.rejects(engine.install(),/failed verification: SCRIPTS\/RF2\/rf2.lua/);
  assert(calls.lists>lists);assert.equal(engine.journal.phase,'backup-skipped');
  assert.deepEqual(demo.boot.writes,[]);
});

test('a change to radio.yml during the scan invalidates the plan',async()=>{
  const demo=await makeDemo(),{sd,put}=card(demo.sd.files);
  let reads=0;
  put('RADIO/radio.yml',()=>new Blob(['board: tx16smk3\nrevision: '+ ++reads]));
  const engine=new Installer({...demo,sd});
  await assert.rejects(engine.scan(),/settings changed during the preview/);
  assert.equal(reads,2);assert.equal(engine.plan,null);
  await assert.rejects(engine.skipBackup({confirmed:true}),/Scan the radio first/);
});

test('final readback shares only parent lookups and opens every target again on retry',async()=>{
  const demo=await makeDemo(),{sd,calls,put}=card(demo.sd.files);
  const engine=new Installer({...demo,sd});
  await engine.scan();await engine.skipBackup({confirmed:true});
  for(const f of demo.manifest.files)put(f.path,demo.files.get(f.path));
  const lists=calls.lists;
  calls.folders.length=calls.files.length=calls.reads.length=0;
  assert.equal(await engine.verifyInstalledFiles(),demo.manifest.files.length);
  assert.equal(calls.lists,lists);
  assert.deepEqual(calls.folders,[...new Set(calls.folders)]);
  const paths=demo.manifest.files.map(f=>f.path).sort();
  // Existing settings are checked for empty placeholders by metadata only.
  assert.deepEqual(calls.files.sort(),[...paths,demo.manifest.settings.path].sort());assert.deepEqual(calls.reads.sort(),paths);
  put(paths[0],encode('replaced'));
  await assert.rejects(engine.verifyInstalledFiles(),/Installed file differs/);
  assert.equal(calls.files.filter(p=>p===paths[0]).length,2);
});

test('a read failure waits for the rest of its batch and never publishes a partial plan',async()=>{
  const demo=await makeDemo(),{sd,put}=card(demo.sd.files);
  const blocked=Promise.withResolvers(),started=Promise.withResolvers();
  const engine=new Installer({...demo,sd});
  let attempts=0;
  for(let i=0;i<10;i++)put('000/'+i+'.txt',async()=>{
    attempts++;
    if(i===0)throw Error('Lost connection');
    if(i===1){started.resolve();await blocked.promise;}
    return new Blob(['ok']);
  });
  const scan=assert.rejects(engine.scan(),/Lost connection/);
  await started.promise;await setImmediate();
  assert.equal(attempts,4);assert(engine.busy);
  await assert.rejects(engine.skipBackup({confirmed:true}),/already running/);
  blocked.resolve();await scan;
  assert.equal(attempts,4);assert(!engine.busy);
  assert.equal(engine.preview,null);assert.equal(engine.plan,null);
});

test('cancellation during listing, mid-batch or after the final result cannot approve a preview',async()=>{
  for(const limit of [0,1,9]){
    const demo=await makeDemo(),{sd,calls}=card(demo.sd.files);
    let done=0;
    const engine=new Installer({...demo,sd,cancel:()=>done>=limit,progress:n=>{done=n;}});
    await assert.rejects(engine.scan(),/Cancelled/);
    assert.equal(done,limit);assert.equal(engine.preview,null);
    if(limit===0)assert.deepEqual(calls.reads,['RADIO/radio.yml']);
    if(limit===1)assert.equal(calls.metadata.length,5); // radio.yml and one batch
    await assert.rejects(engine.skipBackup({confirmed:true}),/Scan the radio first/);
  }
});

test('file reads overlap for small files but large buffers are allocated one at a time',async()=>{
  const {manifest}=await makeDemo();
  for(const size of [100,1024*1024+1]){
    const {sd,put}=card([]);
    let active=0,peak=0;
    for(let i=0;i<6;i++)put(i+'.lua',()=>({size,async arrayBuffer(){
      peak=Math.max(peak,++active);await setImmediate();active--;return new ArrayBuffer(size);
    }}));
    const result=await previewInventory(sd.readPass(),manifest);
    assert.equal(Object.keys(result).length,6);assert.equal(peak,size===100?4:1);
  }
});

test('a scoped reader preserves name, length and backup size safeguards',async()=>{
  const {manifest}=await makeDemo();
  const check=files=>previewInventory(card(files).sd.readPass(),manifest);
  await assert.rejects(check([['a.lua',encode('a')],['A.lua',encode('b')]]),/Ambiguous/);
  await assert.rejects(check([['A./bad',encode('x')]]),/Unsafe/);
  await assert.rejects(check([['file.lua',()=>({size:2,arrayBuffer:async()=>new ArrayBuffer(1)})]]),/Incomplete file read/);
  for(const path of ['LOGS/file.csv','file.lua']){
    for(const size of [-1,NaN,256*1024*1024+1])await assert.rejects(check([[path,()=>({size})]]),/invalid size/);
  }
  const bulk=Array.from({length:129},(_,i)=>['LOGS/'+i+'.csv',()=>({size:256*1024*1024})]);
  await assert.rejects(check(bulk),/32 GB/);
});

test('entries beyond the handle limit fall back to normal validated file access',async()=>{
  const {sd,calls,put}=card([]);
  for(let i=0;i<=16384;i++)put('LOGS/'+i+'.csv',encode('log'));
  const reader=sd.readPass();
  assert.equal((await reader.list()).length,16385);
  assert.deepEqual(await reader.stat('LOGS/16384.csv'),{size:3});
  assert.deepEqual(calls.files,['LOGS/16384.csv']);
  await assert.rejects(reader.stat('LOGS/../other.csv'),/Unsafe/);
});
