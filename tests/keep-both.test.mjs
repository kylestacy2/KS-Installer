import test from 'node:test';
import assert from 'node:assert/strict';
import {Installer} from '../core.js';
import {BrowserFS} from '../fs.js';
import {makeDemo,MemoryFS} from '../demo.js';
import {encode,sha256} from '../zip.js';
import {alternatePath} from '../artwork.js';
import {collection} from './artwork-fixture.mjs';

async function collision(){
  const f=await makeDemo(),assets=await collection();
  f.artwork=assets.catalog.items;
  for(const [path,bytes] of assets.files){
    f.files.set(path,bytes);
    f.sd.files.set(path.toLowerCase(),encode('custom '+path));
  }
  return f;
}

for(const skip of [true,false])test('keep both in every category, verify after reconnect and never duplicate on repeat, skip='+skip,async()=>{
  const f=await collision(),app=new Installer(f);
  const plan=await app.scan();
  assert(!plan.operations.some(op=>/^images\//i.test(op.path)&&op.operation!=='add'));
  assert.equal(plan.imageCopies.length,3);
  const paths=new Set(plan.imageCopies.map(copy=>copy.path));
  assert.equal(paths.size,2,'identical wallpaper and splash alternates share one file');
  if(skip)await app.skipBackup({confirmed:true});else await app.createBackup();
  await app.install();
  for(const item of f.artwork){
    const p=item.path.toLowerCase(),copy=plan.imageCopies.find(c=>c.source===p);
    assert(!copy.existing);
    assert.deepEqual(await f.sd.read(p),encode('custom '+item.path));
    assert(!f.sd.writes.includes(p));
    assert.deepEqual(await f.sd.read(copy.path),f.files.get(item.path));
    if(item.group==='model-images')assert(Buffer.byteLength(copy.path.split('/').at(-1))<=14);
  }
  const next=skip?app:new Installer(f);
  await next.copyFirmware();
  for(const path of [plan.imageCopies[0].source,...paths]){
    const image=await f.sd.read(path);
    f.sd.files.set(path,encode('changed'));
    await assert.rejects(next.verifyFinal({reconnected:true}),/differs|changed/);
    f.sd.files.set(path,image);
  }
  await next.verifyFinal({reconnected:true});
  const repeated=new Installer({...f,backup:new MemoryFS()}),scan=await repeated.scan();
  assert.equal(scan.imageCopies.length,3);
  assert(scan.imageCopies.every(c=>c.existing&&paths.has(c.path)));
  assert(!scan.operations.some(op=>/^images\//i.test(op.path)));
  await repeated.skipBackup({confirmed:true});await repeated.install();
  await repeated.copyFirmware();await repeated.verifyFinal({reconnected:true});
});

test('an occupied alternate is preserved, matched case-insensitively and reused after reopening',async()=>{
  const f=await collision(),model=f.artwork[0],first=alternatePath(model).toUpperCase();
  f.sd.files.set(first,encode('another personal image'));
  const app=new Installer(f),preview=await app.scan();
  const dest=preview.imageCopies[0].path;
  assert.notEqual(dest.toUpperCase(),first);
  await app.createBackup();
  const resumed=new Installer(f);resumed.journal=structuredClone(app.journal);
  await resumed.install();
  assert.deepEqual(await f.sd.read(first),encode('another personal image'));
  assert.deepEqual(await f.sd.read(dest),f.files.get(model.path));
  f.sd.files.set(dest.toUpperCase(),await f.sd.read(dest));f.sd.files.delete(dest);
  f.sd.files.delete(first);
  const again=await new Installer(f).scan();
  assert(!again.operations.some(op=>/^images\//i.test(op.path)));
  assert.equal(again.imageCopies[0].path,dest.toUpperCase());
});

test('alternate paths cannot be redirected by a restored backup',async()=>{
  const f=await collision(),app=new Installer(f);await app.scan();await app.createBackup();
  const op=app.journal.operations.find(op=>/^images\//i.test(op.path));
  op.path='IMAGES/Unexpected.png';
  await assert.rejects(app.install(),/unrecognized|plan/);
  assert.deepEqual(f.sd.writes,[]);
});

test('a restored plan with a missing image copy stops before writing',async()=>{
  const f=await collision(),app=new Installer(f);await app.scan();await app.createBackup();
  app.journal.operations=app.journal.operations.filter(op=>op.path!==app.imageCopies[0].path);
  await assert.rejects(app.install(),/missing image copy/i);
  assert.deepEqual(f.sd.writes,[]);
});

test('a renamed legacy splash stays hidden from the Model Image gallery',async()=>{
  const f=await makeDemo(),path='IMAGES/splash2.png',bytes=encode('release splash');
  f.manifest.files.push({path,size:bytes.length,sha256:await sha256(bytes)});
  f.files.set(path,bytes);f.sd.files.set(path,encode('my startup screen'));
  const app=new Installer(f),preview=await app.scan(),copy=preview.imageCopies[0];
  assert.match(copy.path,/^IMAGES\/splash[0-9a-f]+\.png$/i);
  await app.skipBackup({confirmed:true});await app.install();
  assert.deepEqual(await f.sd.read(path),encode('my startup screen'));
  assert.deepEqual(await f.sd.read(copy.path),bytes);
  const repeated=await new Installer(f).scan();
  assert.deepEqual(repeated.imageCopies,[{...copy,existing:true}]);
});

for(const duringCreate of [false,true])test('rollback leaves a file that appeared after writing the backup journal, duringCreate='+duringCreate,async()=>{
  const f=await collision(),app=new Installer(f),preview=await app.scan();
  await app.createBackup();
  const path=preview.imageCopies[0].path,write=f.sd.write.bind(f.sd);
  f.sd.write=async(p,bytes,onCreate)=>{
    if(p!==path)return write(p,bytes,onCreate);
    const browser=new BrowserFS({});
    browser.exists=async()=>!duringCreate;
    browser.file=async()=>({getFile:async()=>({size:bytes.length})});
    f.sd.files.set(path,bytes);
    return browser.write(p,bytes,onCreate);
  };
  await assert.rejects(app.install(),/already exists|changed during creation/i);
  assert(!app.journal.touched.includes(path));
  assert.deepEqual(await f.sd.read(path),f.files.get(f.artwork[0].path));
  assert.deepEqual(f.boot.writes,[]);
});

test('a legacy overwrite plan cannot start an install',async()=>{
  const f=await collision(),app=new Installer(f);await app.scan();await app.createBackup();
  const j=app.journal;delete j.imagePolicy;
  const item=f.artwork[0],path=item.path.toLowerCase();
  j.operations=[{path,before:j.before[path].sha256,after:item.sha256,operation:'update'}];
  await assert.rejects(app.install(),/image.*scan/i);
  assert.deepEqual(f.sd.writes,[]);
});

test('a late arrival before an alternate write is never claimed, even with identical bytes',async()=>{
  const f=await collision(),app=new Installer(f),preview=await app.scan();
  await app.createBackup();
  const path=preview.imageCopies[0].path;
  // Simulate a picture arriving after the last preflight check, before the
  // first card write, regardless of whether this installer uses a receipt.
  f.backup.fail=(kind,p)=>{
    if(kind==='write'&&p==='installation-plan.json'){
      f.sd.files.set(path,f.files.get(f.artwork[0].path));
      f.backup.fail=null;
    }
  };
  await assert.rejects(app.install(),/already exists|appeared/);
  assert(!app.journal.touched.includes(path));
  assert(!f.sd.writes.includes(path));
  assert.deepEqual(await f.sd.read(path),f.files.get(f.artwork[0].path));
  assert.deepEqual(f.boot.writes,[]);
});
