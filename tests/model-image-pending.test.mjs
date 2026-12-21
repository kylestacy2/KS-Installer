import test from 'node:test';
import assert from 'node:assert/strict';
import {Installer} from '../core.js';
import {makeDemo} from '../demo.js';
import {encode,sha256} from '../zip.js';
import {collection,png} from './artwork-fixture.mjs';

const pending='SCRIPTS/IMGR/pending.txt',staged='SCRIPTS/IMGR/selected.tmp';
const target='IMAGES/Test heli.png';
const hex=s=>Buffer.from(s).toString('hex').toUpperCase();
function record(name,source='.imgr.png',backup=false){
  const dest=name+'.png',moves=backup?[[dest,name+'_1.png'],[source,dest]]:[[source,dest]];
  return encode(['IMGR1',hex(name),String(moves.length),...moves.map(([a,b])=>hex(a)+'|'+hex(b)+'|92848,2128,25579'),'END',''].join('\n'));
}
async function radio(){
  const f=await makeDemo(),assets=await collection();
  f.artwork=assets.catalog.items;
  for(const [path,bytes] of assets.files)f.files.set(path,bytes);
  return f;
}

for(const state of ['before rename','legacy source','numbered backup']){
  test('only the changed model image in an unfinished save is flagged, '+state,async()=>{
    const f=await radio();
    const source=state==='legacy source'?'Test heli.png':'.imgr.png';
    const name=state==='legacy source'?'Other aircraft':'Test HELI';
    if(state==='before rename')f.sd.files.set(staged,encode('selected'));
    if(state==='numbered backup'){
      const item=f.artwork[0];
      f.artwork[0]={...item,id:'model-images/Test_1.png',file:'Test_1.png',path:'IMAGES/Test_1.png'};
      f.files.set('IMAGES/Test_1.png',png);
    }
    f.sd.files.set(pending.toUpperCase(),record(state==='numbered backup'?'Test':name,source,state==='numbered backup'));
    const app=new Installer(f);
    await assert.rejects(app.scan(),err=>{
      assert.match(err.message,/Model Image/);
      assert.match(err.message,state==='numbered backup'?/\/IMAGES\/Test_1.png/:/\/IMAGES\/Test heli.png/);
      assert.doesNotMatch(err.message,/Blue #1|Welcome.png/);
      return true;
    });
    assert.equal(app.plan,null);
    assert.deepEqual(f.sd.writes,[]);assert.deepEqual(f.boot.writes,[]);
  });
}

test('after rename, a different image can be added without touching the saved target or record',async()=>{
  const f=await radio(),journal=record('Test HELI'),selected=encode('selected');
  f.sd.files.set(target,selected);
  f.sd.files.set(pending,journal);
  const app=new Installer(f),plan=await app.scan();
  assert.equal(plan.imageCopies[0].source,target);
  await app.skipBackup({confirmed:true});await app.install();
  assert.deepEqual(await f.sd.read(target),selected);
  assert.deepEqual(await f.sd.read(plan.imageCopies[0].path),png);
  assert.deepEqual(await f.sd.read(pending),journal);
});

for(const same of [true,false])test('unrelated changes and identical bytes can be installed with a pending save, identical='+same,async()=>{
  const f=await radio(),journal=record(same?'Test heli':'Other heli');
  f.sd.files.set(pending,journal);
  if(same)f.sd.files.set(target,png);
  const app=new Installer(f),preview=await app.scan();
  assert.equal(preview.operations.some(op=>op.path===target),!same);
  await app.skipBackup({confirmed:true});await app.install();
  assert.deepEqual(await f.sd.read(pending),journal);
  assert.deepEqual(await f.sd.read(target),png);
});

for(const skip of [true,false])test('a conflicting record between preview and install stops before writing, skip='+skip,async()=>{
  const f=await radio();
  f.sd.files.set(pending,record('Elsewhere'));
  const app=new Installer(f);
  await app.scan();
  if(skip)await app.skipBackup({confirmed:true});else await app.createBackup();
  f.sd.files.set(pending,record('Test heli'));
  await assert.rejects(app.install(),/Model Image.*Test heli\.png/);
  assert.deepEqual(f.sd.writes,[]);assert.deepEqual(f.boot.writes,[]);
});

const archives=['keeping.txt','keep001.txt','KEEP001.TMP','keep001.img','keep099.txt','keep500.tmp','keep999.img'];
for(const file of ['pending.txt','selected.tmp','pending.tmp',...archives]){
  test('a release cannot replace Model Image recovery data in '+file,async()=>{
    const path='SCRIPTS/IMGR/'+file;
    const f=await radio(),bytes=encode('bad entry');
    f.files.set(path,bytes);f.manifest.files.push({path,size:bytes.length,sha256:await sha256(bytes)});
    await assert.rejects(new Installer(f).scan(),/protected|recovery/i);
    assert.deepEqual(f.sd.writes,[]);
  });
}

test('archived saves and unrelated files remain unchanged and do not lock the image',async()=>{
  const f=await radio(),app=new Installer(f),saved=new Map();
  for(const file of [...archives,'keep000.txt','keep1000.img','notes.txt']){
    const path='SCRIPTS/IMGR/'+file;
    const bytes=file.endsWith('.txt')?record('Test heli'):encode(file);
    saved.set(path,bytes.slice());f.sd.files.set(path,bytes);
  }
  await app.scan();await app.createBackup();await app.install();
  assert.deepEqual(await f.sd.read(target),png);
  for(const [path,bytes] of saved){
    assert.deepEqual(await f.sd.read(path),bytes,path);
    assert.deepEqual(await f.backup.read('SD/'+path),bytes,path);
    assert(!f.sd.writes.includes(path));
  }
});

test('a pending save first seen at the write checkpoint identifies the affected image',async()=>{
  const f=await radio(),app=new Installer(f);
  await app.scan();await app.skipBackup({confirmed:true});
  f.sd.files.set(pending.toUpperCase(),record('Test heli'));
  await assert.rejects(app.install(),/Model Image.*Test heli\.png/);
  assert.deepEqual(f.sd.writes,[]);assert.deepEqual(f.boot.writes,[]);
});
