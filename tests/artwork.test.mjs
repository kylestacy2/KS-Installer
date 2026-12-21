import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {Installer,JOURNAL} from '../core.js';
import {makeDemo} from '../demo.js';
import {encode,sha256} from '../zip.js';
import {validateArtwork,validateCatalog,loadArtwork,loadCatalog,artworkURL,artworkIdentity,selectArtwork} from '../artwork.js';
import {collection,png} from './artwork-fixture.mjs';

async function fixture({existing=false,skip=false}={}){
  const f=await makeDemo(),assets=await collection();f.artwork=assets.catalog.items;
  for(const [path,bytes] of assets.files)f.files.set(path,bytes);
  if(existing)for(const item of f.artwork)f.sd.files.set(item.path.toLowerCase(),encode('my original '+item.path));
  f.engine=new Installer(f);await f.engine.scan();
  if(skip)await f.engine.skipBackup({confirmed:true});else await f.engine.createBackup();
  return f;
}
const snapshot=async fs=>Object.fromEntries(await Promise.all((await fs.list()).map(async p=>[p,await sha256(await fs.read(p))])));

test('catalog downloads verify exact PNG bytes and escaped filenames for all three categories',async()=>{
  const {catalog,files}=await collection(),items=validateCatalog(catalog),urls=[];
  const downloaded=await loadArtwork(items,{fetcher:async url=>{urls.push(url);const item=items.find(f=>artworkURL(f)===url);return {ok:true,arrayBuffer:async()=>files.get(item.path).slice().buffer};}});
  assert.deepEqual(downloaded,files);assert(urls.some(url=>url.includes('%23')));assert(urls.every(url=>url.startsWith('./gallery/')));
});
async function modelBatch(){
  const {catalog}=await collection();
  return Array.from({length:9},(_,i)=>{
    const file='heli'+i+'.png';
    return {...catalog.items[0],file,id:'model-images/'+file,path:'IMAGES/'+file};
  });
}
test('artwork overlaps at most four downloads and returns files and progress in selection order',async()=>{
  const items=await modelBatch(),started=[],completed=[],reported=[];
  let active=0,peak=0;
  const files=await loadArtwork(items,{
    fetcher:async(url,options)=>{
      assert.equal(options.cache,'no-store');
      const index=started.push(url)-1;
      peak=Math.max(peak,++active);
      return {ok:true,arrayBuffer:async()=>{
        if(index===0)await nextTurn();
        completed.push(index);active--;
        return png.slice().buffer;
      }};
    },
    progress:(...args)=>reported.push(args)
  });
  assert.equal(peak,4);assert.equal(active,0);assert.notEqual(completed[0],0);
  assert.deepEqual(started,items.map(artworkURL));
  assert.deepEqual([...files.keys()],items.map(item=>item.path));
  assert.deepEqual(reported,items.map((item,i)=>[i+1,items.length,item.path]));
});
for(const fault of ['cancel','network','http'])test('artwork drains pending downloads before returning on '+fault,async()=>{
  const items=await modelBatch(),reported=[];
  let active=0,started=0,cancelled=false,settled=false,release;
  const pending=new Promise(resolve=>{release=resolve;});
  const result=loadArtwork(items,{
    cancel:()=>cancelled,
    progress:(...args)=>reported.push(args),
    fetcher:async()=>{
      const index=started++;
      if(!index&&fault==='network')throw Error('Offline');
      active++;
      if(!index&&fault==='http')return {ok:false,body:{async cancel(){await pending;active--;}}};
      return {ok:true,arrayBuffer:async()=>{await pending;active--;return png.slice().buffer;}};
    }
  }).finally(()=>{settled=true;});
  const failure=assert.rejects(result,{cancel:/cancelled/i,network:/Offline/,http:/Cannot download/}[fault]);
  cancelled=fault==='cancel';
  await nextTurn();
  assert.equal(started,4);assert.equal(settled,false);
  release();await failure;
  assert.equal(active,0);await nextTurn();
  assert.equal(started,4);assert.deepEqual(reported,[]);
});
test('cancelling on progress starts no further artwork batch or callbacks',async()=>{
  const items=await modelBatch();let started=0,reported=0;
  await assert.rejects(loadArtwork(items,{
    cancel:()=>reported===1,progress:()=>reported++,
    fetcher:async()=>{started++;return new Response(png);}
  }),/cancelled/i);
  assert.equal(started,4);assert.equal(reported,1);
});
for(const fault of ['RADIO/radio.yml','MODELS/test.png','SCRIPTS/RF2/test.png','IMAGES/../test.png','IMAGES/sub/test.png','IMAGES/Wallpapers/../../test.png','IMAGES/test.lua','IMAGES/.hidden.png','IMAGES/CON.png','IMAGES/a:b.png','IMAGES/a\\b.png'])test('reject unsafe artwork path: '+fault,async()=>{
  const {catalog}=await collection();assert.throws(()=>validateArtwork([{...catalog.items[0],path:fault}]));
});
test('reject duplicate case aliases, invalid dimensions, size limits and remote catalog filenames',async()=>{
  const {catalog}=await collection(),item=catalog.items[0];
  assert.throws(()=>validateArtwork([item,{...item,id:'alias',path:item.path.toLowerCase()}]),/Duplicate/);
  for(const change of [{size:0},{size:17*1024*1024},{sha256:'oops'},{width:99999},{file:'https://host/x.png'},{id:'wrong'}])assert.throws(()=>validateCatalog({schema:1,items:[{...item,...change}]}));
  assert.throws(()=>validateArtwork(Array.from({length:9},(_,i)=>({...item,id:''+i,path:'IMAGES/'+i+'.png',size:16*1024*1024}))),/128 MB/);
});
for(const fault of ['http','hash','png','dimensions','cancel'])test('bad artwork never produces a usable payload: '+fault,async()=>{
  const {catalog}=await collection(),item={...catalog.items[0]};let bytes=png.slice();
  if(fault==='hash')bytes[33]^=1;
  if(fault==='png'){bytes[0]=0;item.sha256=await sha256(bytes);}
  if(fault==='dimensions')item.width=800;
  await assert.rejects(loadArtwork([item],{cancel:()=>fault==='cancel',fetcher:async()=>({ok:fault!=='http',arrayBuffer:async()=>bytes.buffer})}));
});
test('missing collection fails clearly; no selection requires no network',async()=>{
  await assert.rejects(loadCatalog(async()=>({ok:false})),/continue without images/);
  assert.deepEqual(await loadArtwork([],{fetcher:()=>{throw Error('must not fetch');}}),new Map());
});
test('release-name collisions get a separate destination and duplicate gallery content is copied once',async()=>{
  const {catalog}=await collection(),f=await makeDemo(),a=catalog.items[1];
  f.manifest.files.push({path:a.path,sha256:'f'.repeat(64)});
  const selected=selectArtwork(f.manifest,[a,{...a,id:'startup-screens/'+a.file,group:'startup-screens'}]);
  assert.equal(selected.length,1);assert.notEqual(selected[0].path,a.path);assert.match(selected[0].path,/KSE-[a-f0-9]+\.png$/);
  assert.throws(()=>new Installer({...f,artwork:[a]}),/conflicts/);
});
for(const skip of [false,true])test('all selected artwork copies before UF2 and passes final readback; skip backup='+skip,async()=>{
  const f=await fixture({skip}),before=await snapshot(f.sd);await f.engine.install();assert.equal(f.boot.writes.length,0);
  for(const item of f.artwork)assert.deepEqual(await f.sd.read(item.path),f.files.get(item.path));
  await f.engine.copyFirmware();await f.engine.verifyFinal({reconnected:true});assert.equal(f.engine.journal.verification.installedFiles,7);
  for(const path of ['RADIO/radio.yml','MODELS/model1.yml','SCRIPTS/RF2/settings.lua','IMAGES/My helicopter.png'])assert.equal(await sha256(await f.sd.read(path)),before[path]);
  if(skip)assert.equal(f.backup.writes.length,0);
});
test('selected images use separate paths, rollback removes only new copies',async()=>{
  const f=await fixture({existing:true}),before=await snapshot(f.sd);await f.engine.install();
  for(const item of f.artwork){
    const path=item.path.toLowerCase(),copy=f.engine.imageCopies.find(c=>c.source===path);
    assert.deepEqual(await f.sd.read(copy.path),f.files.get(item.path));
    assert.equal(await sha256(await f.sd.read(path)),before[path]);
    assert.equal(await sha256(await f.backup.read('SD/'+path)),before[path]);
    assert(!f.sd.writes.includes(path));
  }
  await new Installer(f).restore();assert.deepEqual(await snapshot(f.sd),before);
});
test('any failed SD mutation rolls back new artwork and alternate copies before firmware',async t=>{
  for(const existing of [false,true]){
    const prepared=await fixture({existing});
    for(let position=0;position<prepared.engine.plan.length;position++)await t.test('existing='+existing+' position='+position,async()=>{
      const f=await fixture({existing}),before=await snapshot(f.sd);let calls=0;f.sd.fail=()=>{if(calls++===position)throw Error('disconnect');};
      await assert.rejects(f.engine.install(),/restored and verified/);assert.deepEqual(await snapshot(f.sd),before);assert.equal(f.boot.writes.length,0);
    });
  }
});
test('changed artwork source prevents all SD and firmware writes',async()=>{
  const f=await fixture();f.files.set(f.artwork[0].path,encode('corrupt'));await assert.rejects(f.engine.install(),/Package changed/);assert.equal(f.sd.writes.length,0);assert.equal(f.boot.writes.length,0);
});
test('post-install artwork corruption prevents firmware copy, and final readback checks repaired artwork',async()=>{
  const f=await fixture();await f.engine.install();const item=f.artwork[0];f.sd.files.set(item.path,encode('corrupt'));
  await assert.rejects(f.engine.copyFirmware(),/changed/);assert.equal(f.boot.writes.length,0);f.sd.files.set(item.path,f.files.get(item.path));await f.engine.copyFirmware();
  f.sd.files.set(item.path,encode('corrupt'));await assert.rejects(f.engine.verifyFinal({reconnected:true}),/Installed file differs/);
  f.sd.files.set(item.path,f.files.get(item.path));await f.engine.verifyFinal({reconnected:true});
});
test('saved journal requires the same trusted selection; it cannot authorize another image path',async()=>{
  const f=await fixture(),j=structuredClone(f.engine.journal);
  const missing=new Installer({...f,artwork:[]});missing.journal=j;await assert.rejects(missing.install(),/same verified artwork/);
  j.artwork[0].path='IMAGES/Someone else.png';f.backup.files.set(JOURNAL,encode(JSON.stringify(j)));
  await assert.rejects(new Installer(f).restore(),/same verified artwork/);assert.equal(f.sd.writes.length,0);
});
test('saved SD-verified artwork resumes firmware and final verification without downloading or recopying artwork',async()=>{
  const f=await fixture();await f.engine.install();const writes=f.sd.writes.length;
  const next=new Installer({...f,files:new Map([...f.files].filter(([p])=>!p.startsWith('IMAGES/')))});
  await next.copyFirmware();await next.verifyFinal({reconnected:true});assert.equal(f.sd.writes.length,writes);assert.equal(next.journal.phase,'verified');
  assert.equal(artworkIdentity(next.journal.artwork),artworkIdentity(f.artwork));
});

test('previous short-name artwork can resume against verified original PNGs only',async()=>{
  const {recoverArtwork}=await import('../artwork.js');
  const {catalog}=await collection();
  const file='Stratos 700 #1.png',bytes=png.slice(),view=new DataView(bytes.buffer);
  view.setUint32(16,1666);view.setUint32(20,944);
  const original={sha256:await sha256(bytes),size:bytes.length,width:1666,height:944};
  const item={...catalog.items[0],file,id:'model-images/'+file,radioFile:'str700-1.png',
    path:'IMAGES/str700-1.png',width:800,height:453,original};
  const all=[item,catalog.items[1]];
  for(const manifest of [{files:[]},{files:[{path:item.path,sha256:'a'.repeat(64)}]}]){
    const saved=selectArtwork(manifest,[{...item,...original}]);
    const result=recoverArtwork(manifest,all,saved);
    assert.equal(artworkIdentity(result),artworkIdentity(saved));
    assert.equal(artworkURL(result[0]),'./gallery/model-images/Stratos%20700%20%231.png');
    const loaded=await loadArtwork(result,{fetcher:async()=>({ok:true,arrayBuffer:async()=>bytes.buffer})});
    assert.deepEqual(loaded.get(saved[0].path),bytes);
    await assert.rejects(loadArtwork(result,{fetcher:async()=>({ok:true,arrayBuffer:async()=>png.slice().buffer})}),/checksum/);
    for(const change of [{path:'IMAGES/user.png'},{size:42},{sha256:'e'.repeat(64)}])
      assert.throws(()=>recoverArtwork(manifest,all,[{...saved[0],...change}]),/differs/);
    assert.throws(()=>recoverArtwork(manifest,[{...item,original:{...original,width:2048}}],saved),/differs/);
    const mixed=selectArtwork(manifest,[{...item,...original},all[1]]);
    assert.equal(artworkIdentity(recoverArtwork(manifest,all,mixed)),artworkIdentity(mixed));
  }
});

test('short radio copies and old full-size backup identities use trusted paths and hashes',async()=>{
  const {recoverArtwork}=await import('../artwork.js');
  const {catalog}=await collection();
  const file='Nimbus 550N Blue-Purple.png',original={sha256:'e'.repeat(64),size:2048};
  const model={...catalog.items[0],file,id:'model-images/'+file,radioFile:'nim550bp.png',path:'IMAGES/nim550bp.png',original};
  const manifest={files:[]},saved=[{id:model.id,...original,path:'IMAGES/'+file}];
  validateCatalog({schema:1,items:[model]});
  assert.equal(artworkURL(model),'./gallery/radio/nim550bp.png');
  assert.equal(artworkIdentity(recoverArtwork(manifest,[model],saved)),artworkIdentity(saved));
  assert.deepEqual(recoverArtwork(manifest,[model],[model]),[model]);
  for(const change of [{path:'IMAGES/user.png'},{size:2049},{sha256:'a'.repeat(64)}])
    assert.throws(()=>recoverArtwork(manifest,[model],[{...saved[0],...change}]),/differs/);
  for(const change of [{width:2048},{height:2048},{radioFile:file,path:'IMAGES/'+file},{radioFile:'../bad.png',path:'IMAGES/../bad.png'}])
    assert.throws(()=>validateCatalog({schema:1,items:[{...model,...change}]}));
  validateCatalog({schema:1,items:[{...model,width:2047,height:2047}]});
  const [alt]=selectArtwork({files:[{path:model.path,sha256:'b'.repeat(64)}]},[model]);
  assert.match(alt.path,/^IMAGES\/K[0-9a-f]{9}\.png$/);
  await assert.rejects(loadArtwork([{...model,width:2048}]),/dimensions/);
});

test('release images avoid network requests but still require exact bytes and PNG dimensions',async()=>{
  const {catalog,files:releaseFiles}=await collection();
  const fetcher=()=>assert.fail('already supplied in the release');
  const loaded=await loadArtwork(catalog.items,{fetcher,releaseFiles});
  assert.deepEqual(loaded,releaseFiles);
  const item=catalog.items[0];
  await assert.rejects(loadArtwork([{...item,width:2}],{fetcher,releaseFiles}),/Invalid PNG/);
  releaseFiles.get(item.path)[24]^=1;
  await assert.rejects(loadArtwork([item],{fetcher,releaseFiles}),/checksum mismatch/);
});

const retiredSelection=[
  {id:'model-images/Ultimate Nitro2.png',path:'IMAGES/ultnitro2.png',size:49128,sha256:'2a53538b1dc2e76bf9c432fbd15722880f378991a9e0f42bfe3422d9f311b6fe'},
  {id:'model-images/Whiplash 730E #1.png',path:'IMAGES/whip730e1.png',size:41792,sha256:'e7d1ebdd6e4c86b5630419c42f3ebeb47824f5aebee6706b5b32a87f238ed04a'}
];

test('retired model recovery checks both historical paths without changing the picker or fetching removed PNGs',async()=>{
  const {recoverArtwork}=await import('../artwork.js');
  const {catalog}=await collection(),active=Object.freeze(catalog.items),manifest={files:[]};
  const regular=selectArtwork(manifest,active);
  const legacy=retiredSelection.map(item=>({...item,path:'IMAGES/'+item.id.split('/')[1]}));
  for(const models of [retiredSelection,legacy]){
    const saved=[...regular,...models.map(item=>({...item,radioFile:'untrusted.png',title:'untrusted'}))];
    const chosen=recoverArtwork(manifest,active,saved);
    assert.equal(artworkIdentity(chosen),artworkIdentity(saved));
    assert.equal(chosen.filter(item=>item.recoveryOnly).length,2);
    assert(!chosen.some(item=>item.radioFile==='untrusted.png'||item.title==='untrusted'));
    assert.deepEqual(selectArtwork(manifest,active),regular);
    let requests=0;
    await assert.rejects(loadArtwork(chosen,{fetcher:()=>requests++}),/retired image.*Keep your backup/);
    assert.equal(requests,0);
    for(const model of models){
      for(const change of [{id:model.id+'X'},{path:'IMAGES/unrelated.png'},{size:model.size+1},{sha256:'a'.repeat(64)}]){
        assert.throws(()=>recoverArtwork(manifest,active,[{...model,...change}]),/differs/);
      }
    }
  }
  const [item]=retiredSelection;
  const conflicting={files:[{path:item.path,sha256:'c'.repeat(64)}]};
  assert.throws(()=>recoverArtwork(conflicting,active,[item]),/differs/);
  const [chosen]=recoverArtwork(manifest,active,[item]);
  await assert.rejects(loadArtwork([chosen],{releaseFiles:new Map([[item.path,png]])}),/checksum mismatch/);
});

test('old model selections allow SD rollback while retaining installed-file integrity checks',async()=>{
  const {recoverArtwork}=await import('../artwork.js');
  const f=await makeDemo(),before=await snapshot(f.sd);
  const old=new Installer({...f,artwork:retiredSelection});
  await old.scan();const journal=await old.createBackup();
  const program=journal.operations.find(op=>op.before&&op.after&&op.path.startsWith('SCRIPTS/'));
  journal.touched=[program.path];journal.phase='installing';
  f.backup.files.set(JOURNAL,encode(JSON.stringify(journal)));
  f.sd.files.set(program.path,f.files.get(program.path));
  const artwork=recoverArtwork(f.manifest,[],journal.artwork);
  const resumed=new Installer({...f,artwork});
  await resumed.restore();
  assert.deepEqual(await snapshot(f.sd),before);
  assert.equal(f.boot.writes.length,0);
  for(const op of journal.operations)if(op.after)f.sd.files.set(op.path,f.files.get(op.path)||png);
  await assert.rejects(resumed.verifyInstalledFiles(),/Installed file differs from the release: IMAGES\//);
});
