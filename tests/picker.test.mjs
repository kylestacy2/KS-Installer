// Exercise the real folder-picker/controller branch with injected picker results
// and memory drives. No native picker, physical USB, or real radio writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setTimeout as pause} from 'node:timers/promises';
import {MemoryFS,makeDemo,demoUF2} from '../demo.js';
import {BrowserFS} from '../fs.js';
import {Installer} from '../core.js';
import {createBackupZip} from '../backup-zip.js';
import {sha256} from '../zip.js';
import {alternatePath,artworkURL,withModelDefault} from '../artwork.js';
import {collection} from './artwork-fixture.mjs';
const outline=new Uint8Array(await readFile(new URL('../default.png',import.meta.url)));
const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
const app=await readFile(process.env.KSE_PICKER_APP_SOURCE||new URL('../app.js',import.meta.url),'utf8');
const modules=new URL('../',import.meta.url).href;
for(const name of ['list','exists','read','stat','blob','write','remove','openWriter','copyFirmware'])BrowserFS.prototype[name]=function(...args){return this.handle.fs[name](...args);};
const element=()=>({disabled:false,hidden:false,checked:false,open:true,showModal(){this.open=true;},close(){this.open=false;this.onclose?.();},value:'',textContent:'',children:[],classList:{toggle(){}},focus(){document.activeElement=this;},scrollIntoView(){},append(x){this.children.push(x);},replaceChildren(){this.children=[];}});
const abort=()=>new DOMException('User dismissed the folder picker','AbortError');
const handle=fs=>({name:fs.name,fs,isSameEntry:async other=>fs===other.fs,resolve:async other=>fs===other.fs?[]:null});
async function setup(label,existing=null,art=null,beforeRelease=null){
 const f=existing||await makeDemo(),archive=new MemoryFS(),entries=[];
 for(const item of [...f.manifest.files,f.manifest.settings,f.manifest.firmware]){
  const bytes=f.files.get(item.path||'@firmware');item.size=bytes.length;item.archive='EdgeTXKSE/'+(item.path?'SD/'+item.path:'Firmware/test.uf2');
  archive.files.set(item.archive,bytes);entries.push({path:item.archive,size:item.size,sha256:item.sha256});
 }
 // Reopening the same simulated ZIP must keep its checksum across clock ticks.
 await createBackupZip(archive,'release.zip',entries,{created:'2026-12-18T00:00:00Z'});const blob=await archive.blob('release.zip');f.manifest.zip={size:blob.size,sha256:await sha256(await blob.arrayBuffer())};
 const nodes=Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],element()]));
 for(const id of ['skip-backup-dialog','completion-dialog'])nodes[id].open=false;
 globalThis.document={getElementById:id=>{assert(nodes[id],id);return nodes[id];},createElement:element};
 const responses=[],requests=[];
 globalThis.window={DecompressionStream,addEventListener(){},showDirectoryPicker(options){requests.push(options);assert(responses.length,'No picker response');const result=responses.shift();if(typeof result==='function')return result();return result instanceof Error?Promise.reject(result):Promise.resolve(result);}};
 const downloads=[];globalThis.isSecureContext=true;globalThis.fetch=async url=>{
  if(url==='./default.png')return new Response(outline);
  if(art&&url.endsWith('catalog.json'))return {ok:true,json:async()=>structuredClone(art.catalog)};
  if(art&&url.startsWith('./gallery/')){downloads.push(url);const item=art.catalog.items.find(item=>artworkURL(item)===url);assert(item,url);return {ok:true,arrayBuffer:async()=>art.files.get(item.path).slice().buffer};}
  return {ok:true,json:async()=>structuredClone(f.manifest)};
 };
 const timer=globalThis.setTimeout;globalThis.setTimeout=(...args)=>{const t=timer(...args);t.unref();return t;};
 await import('data:text/javascript;base64,'+Buffer.from(app.replaceAll("from './", "from '"+modules)+'\n// '+label).toString('base64'));
 const click=async id=>{assert.equal(nodes[id].disabled,false,id+' enabled');await nodes[id].onclick();
  // Also support the pre-fix handler, which did not return its action promise.
  for(let i=0;nodes['choose-sd'].disabled&&i<1000;i++)await pause(1);
  assert.equal(nodes['choose-sd'].disabled,false,'picker/action must release busy state');
 };
 if(beforeRelease)await beforeRelease(nodes);
 nodes.zip.files=[blob];await nodes.zip.onchange();assert.equal(nodes['release-status'].textContent,'Verified');
 const pick=async(kind,result=handle(f[kind]),step5=false)=>{responses.push(result);await click((step5?'reselect-':'choose-')+kind);};
 const prepared=async()=>{await pick('sd');await pick('boot');await click('scan');await pick('backup');await click('backup');await click('install');};
 const confirm=()=>{nodes.reconnected.checked=true;nodes.reconnected.onchange();};
 const state=()=>({title:nodes['stage-title'].textContent,detail:nodes['stage-detail'].textContent,progress:nodes.progress.value,sd:nodes['sd-name'].textContent,boot:nodes['boot-name'].textContent,backup:nodes['backup-name'].textContent,confirmed:nodes.reconnected.checked,verifyDisabled:nodes.verify.disabled,sdWrites:f.sd.writes.length,bootWrites:f.boot.writes.length,backupWrites:f.backup.writes.length,journal:f.backup.files.get('installation.json')?.slice()});
 return {...f,nodes,click,pick,prepared,confirm,state,responses,requests,downloads};
}

for(const kind of ['sd','boot','backup'])test('initial '+kind+' picker cancellation preserves progress and supports immediate retry',async()=>{
 const f=await setup('initial-'+kind);if(kind==='backup'){await f.pick('sd');await f.pick('boot');}
 const before=f.state();await f.pick(kind,abort());assert.deepEqual(f.state(),before);assert.equal(f.nodes.message.hidden,true);assert.equal(document.activeElement,f.nodes['choose-'+kind]);
 await f.pick(kind);assert.equal(f.nodes[kind==='backup'?'backup-name':kind==='boot'?'boot-name':'sd-name'].textContent,kind==='backup'?'Backup folder: '+f.backup.name:f[kind].name);
});

for(const step5 of [false,true])for(const kind of ['sd','boot'])for(const selected of ['none','other','both'])test((step5?'step 05':'step 02')+' after UF2: cancel '+kind+' twice with '+selected+' drives selected, retry and finish without another flash',async()=>{
 const f=await setup('postflash-'+step5+'-'+kind+'-'+selected);await f.prepared();
 if(selected!=='none')await f.pick(kind==='sd'?'boot':'sd',undefined,step5);if(selected==='both'){await f.pick(kind,undefined,step5);f.confirm();}
 const before=f.state();
 for(let i=0;i<2;i++){await f.pick(kind,abort(),step5);assert.deepEqual(f.state(),before);assert.equal(f.nodes.message.hidden,true);assert.equal(f.nodes[step5?'step-verify':'step-radio'].open,true);assert.equal(document.activeElement,f.nodes[(step5?'reselect-':'choose-')+kind]);assert.equal(f.nodes.install.disabled,true);assert.equal(f.nodes.restore.disabled,true);}
 await f.pick(kind,undefined,step5);if(selected==='none')await f.pick(kind==='sd'?'boot':'sd',undefined,step5);
 assert.equal(f.nodes.verify.disabled,true,'reselecting a drive requires confirming restart again');f.confirm();await f.click('verify');
 assert.equal(f.nodes['stage-title'].textContent,'Installation verified.');assert.equal(f.nodes['completion-dialog'].open,true);assert.equal(f.nodes['completion-title'].textContent,'Update complete!');assert.equal(f.nodes['completion-next'].hidden,false);assert.equal(f.boot.writes.filter(p=>p==='KSE.UF2').length,1);assert.equal(f.sd.writes.length,before.sdWrites);
});

test('cancelling the backup picker after firmware preserves the existing recovery journal and verified state',async()=>{
 const f=await setup('backup-after-flash');await f.prepared();await f.pick('sd');await f.pick('boot');f.confirm();const before=f.state();
 await f.pick('backup',abort());assert.deepEqual(f.state(),before);assert.equal(document.activeElement,f.nodes['choose-backup']);await f.click('verify');assert.equal(f.nodes['stage-title'].textContent,'Installation verified.');
});

test('synchronous picker AbortError releases busy state and allows retry',async()=>{
 const f=await setup('sync-abort');await f.prepared();const before=f.state();await f.pick('sd',()=>{throw abort();});assert.deepEqual(f.state(),before);await f.pick('sd');assert.equal(f.nodes['sd-name'].textContent,f.sd.name);
});

test('permission rejection stays an error and allows another folder-selection attempt',async()=>{
 const f=await setup('permission');await f.prepared();await f.pick('sd',new DOMException('Drive permission denied','NotAllowedError'));
 assert.equal(f.nodes.message.hidden,false);assert.match(f.nodes.message.textContent,/permission denied/);assert.equal(f.nodes.verify.disabled,true);await f.pick('sd');assert.equal(f.nodes['sd-name'].textContent,f.sd.name);
});

test('AbortError during folder validation is not mistaken for a dismissed picker',async()=>{
 const f=await setup('read-abort');await f.prepared();const candidate=handle(f.sd);candidate.isSameEntry=async()=>{throw abort();};candidate.resolve=async()=>{throw abort();};
 // checkHandles first calls the already selected backup handle, then candidate.resolve.
 await f.pick('sd',candidate);assert.equal(f.nodes.message.hidden,false);assert.equal(f.nodes.verify.disabled,true);await f.pick('sd');assert.equal(f.nodes['sd-name'].textContent,f.sd.name);
});

test('a pending picker blocks a second picker and a later cancel still permits retry',async()=>{
 const f=await setup('pending-picker');let dismiss;f.responses.push(()=>new Promise((_,reject)=>dismiss=reject));
 const pending=f.nodes['choose-sd'].onclick(),count=f.requests.length;assert.equal(f.nodes['choose-boot'].disabled,true);
 await f.nodes['choose-boot'].onclick();assert.equal(f.requests.length,count);dismiss(abort());await pending;
 assert.equal(f.nodes['choose-sd'].disabled,false);assert.equal(f.nodes['choose-boot'].disabled,false);await f.pick('sd');assert.equal(f.nodes['sd-name'].textContent,f.sd.name);
});

test('step five completes after radio settings change across the restart without repeating installation',async()=>{
 const f=await setup('restart-settings-changed');await f.prepared();
 f.sd.files.set('RADIO/radio.yml',new TextEncoder().encode('board: tx16smk3\nlastRun: 42'));
 const writes=f.sd.writes.length;await f.pick('sd',undefined,true);await f.pick('boot',undefined,true);f.confirm();await f.click('verify');
 assert.equal(f.nodes['stage-title'].textContent,'Installation verified.');assert.match(f.nodes['final-result'].textContent,/5 installed SD files/);assert.equal(f.sd.writes.length,writes);assert.equal(f.boot.writes.filter(p=>p==='KSE.UF2').length,1);
});

test('step five installed-file failure names the file and permits verification retry without copying firmware',async()=>{
 const f=await setup('verify-file-retry');await f.prepared();await f.pick('sd',undefined,true);await f.pick('boot',undefined,true);f.confirm();
 const path='SCRIPTS/RF2/rf2.lua',bytes=f.sd.files.get(path).slice();f.sd.files.get(path)[0]^=1;
 await f.click('verify');assert.match(f.nodes.message.textContent,/rf2.lua/);assert.equal(f.nodes['next-steps'].hidden,true);assert.equal(f.nodes.verify.disabled,false);assert.equal(f.nodes.install.disabled,true);
 f.sd.files.set(path,bytes);await f.click('verify');assert.equal(f.nodes['stage-title'].textContent,'Installation verified.');assert.equal(f.nodes['completion-dialog'].open,true);assert.equal(f.nodes['completion-title'].textContent,'Update complete!');assert.equal(f.nodes['completion-next'].hidden,false);assert.equal(f.boot.writes.filter(p=>p==='KSE.UF2').length,1);
});


test('a saved SD-verified journal resumes the combined update without reinstalling SD files',async()=>{
 const f=await setup('saved-sd-only'),copy=Installer.prototype.copyFirmware;
 Installer.prototype.copyFirmware=async()=>{throw Error('Preflight interrupted before writing');};
 try{await f.prepared();}finally{Installer.prototype.copyFirmware=copy;}
 assert.equal(f.boot.writes.length,0);const writes=f.sd.writes.length;
 const next=await setup('resumed-sd-only',f);
 await next.pick('sd');await next.pick('boot');await next.pick('backup');
 assert.equal(next.nodes.install.textContent,'Continue update');assert.equal(next.nodes.install.disabled,false);
 assert.equal(document.activeElement,next.nodes['step-sd-heading']);
 await next.click('install');assert.equal(next.sd.writes.length,writes);assert.deepEqual(next.boot.writes,['KSE.UF2']);
 await next.pick('sd',undefined,true);await next.pick('boot',undefined,true);next.confirm();await next.click('verify');
 assert.equal(next.nodes['stage-title'].textContent,'Installation verified.');
});

test('Add all survives a rejected ZIP and rechecks destinations against the verified package',async()=>{
 const art=await collection(),radio=await makeDemo(),image=art.catalog.items[0];
 const personal=new TextEncoder().encode('Release image');
 radio.files.set(image.path,personal);
 radio.manifest.files.push({path:image.path,sha256:await sha256(personal),size:personal.length});
 const f=await setup('art-before-zip',radio,art,async nodes=>{
  assert.equal(nodes['add-all-artwork'].disabled,false);
  await nodes['add-all-artwork'].onclick();
  assert.match(nodes['artwork-summary'].textContent,/All 3 images selected/);
  assert(nodes['artwork-selection'].children.some(li=>li.textContent.endsWith('/'+image.path)));
  nodes.zip.files=[new Blob(['wrong ZIP'])];await nodes.zip.onchange();
  assert.equal(nodes['release-status'].textContent,'Not loaded');
  assert(nodes['choose-sd'].disabled&&nodes.install.disabled);
  assert.match(nodes['artwork-summary'].textContent,/All 3 images selected/);
 });
 const alternate='IMAGES/K'+image.sha256.slice(0,9)+'.png';
 assert(f.nodes['artwork-selection'].children.some(li=>li.textContent.endsWith('/'+alternate)));
 assert.equal(f.nodes['artwork-grid'].children.filter(card=>card.children[0].checked).length,3);
 assert.equal(f.downloads.length,0);
 await f.prepared();
 assert.deepEqual(await f.sd.read(image.path),personal);
 assert.deepEqual(await f.sd.read(alternate),art.files.get(image.path));
});

for(const phase of ['backup-verified','sd-verified','firmware-copied'])test('saved artwork resumes from '+phase+' with trusted catalog checks and correct download behavior',async()=>{
 const art=await collection(),f=await setup('art-save-'+phase,null,art);await f.click('choose-artwork');
 const checkbox=f.nodes['artwork-grid'].children[1].children[0];checkbox.checked=true;checkbox.onchange();
 await f.pick('sd');await f.pick('boot');await f.click('scan');await f.pick('backup');await f.click('backup');
 if(phase==='sd-verified'){
  const copy=Installer.prototype.copyFirmware;Installer.prototype.copyFirmware=async()=>{throw Error('Preflight interrupted');};
  try{await f.click('install');}finally{Installer.prototype.copyFirmware=copy;}
 }else if(phase==='firmware-copied')await f.click('install');
 const previousWrites=f.sd.writes.length,next=await setup('art-resume-'+phase,f,art);
 await next.pick('sd');await next.pick('boot');await next.pick('backup');
 assert.match(next.nodes['artwork-summary'].textContent,/1 image selected/);assert.equal(next.downloads.length,0);assert(next.nodes['choose-artwork'].disabled);
 if(phase!=='firmware-copied')await next.click('install');
 assert.equal(next.downloads.length,phase==='backup-verified'?1:0);
 if(phase!=='backup-verified')assert.equal(f.sd.writes.length,previousWrites);
 await next.pick('sd',undefined,true);await next.pick('boot',undefined,true);next.confirm();await next.click('verify');
 assert.equal(next.nodes['completion-dialog'].open,true);assert.equal(next.nodes['completion-artwork'].hidden,false);assert.equal(next.nodes['artwork-after-install'].hidden,false);
 assert.equal(f.boot.writes.filter(path=>path==='KSE.UF2').length,1);
});

test('changed catalog artwork cannot resume a saved flash or authorize a write',async()=>{
 const art=await collection(),f=await setup('art-save-changed',null,art);await f.click('choose-artwork');const input=f.nodes['artwork-grid'].children[0].children[0];input.checked=true;input.onchange();
 await f.pick('sd');await f.pick('boot');await f.click('scan');await f.pick('backup');await f.click('backup');
 const changed=structuredClone(art);changed.catalog.items[0].sha256='a'.repeat(64);
 const next=await setup('art-resume-changed',f,changed);await next.pick('sd');await next.pick('boot');await next.pick('backup');
 assert.match(next.nodes.message.textContent,/differs from the current collection/);assert(next.nodes.install.disabled);assert(next.nodes.verify.disabled);assert.equal(f.sd.writes.length,0);assert.equal(f.boot.writes.length,0);
});

test('selecting two distinct drives enables preview without a one-radio checkbox',async()=>{
 const f=await setup('selected-pair');
 assert.equal(f.nodes['one-radio'],undefined);
 await f.pick('sd');assert.equal(f.nodes.scan.disabled,true);
 await f.pick('boot',handle(f.sd));assert.equal(f.nodes.scan.disabled,true);
 assert.match(f.nodes.message.textContent,/separate radio drives/);
 await f.pick('boot');await f.click('scan');
 assert.equal(f.nodes['step-radio'].open,false);
 assert.equal(f.nodes['skip-backup'].disabled,false);
 await f.pick('sd');assert.equal(f.nodes['skip-backup'].disabled,true);
});

test('confirmed skip enables Install update, while cancellation and changing drives do not',async()=>{
 const f=await setup('skip-readiness');
 await f.pick('boot');await f.pick('sd');await f.click('scan');
 await f.click('skip-backup');await f.click('cancel-skip-backup');
 assert.equal(f.nodes.install.disabled,true);
 await f.click('skip-backup');await f.click('confirm-skip-backup');
 assert.equal(f.nodes.install.disabled,false);
 assert.equal(f.nodes['no-backup-notice'].hidden,false);
 assert.equal(document.activeElement,f.nodes['step-sd-heading']);
 await f.pick('sd',abort());assert.equal(f.nodes.install.disabled,false);
 await f.pick('boot');assert.equal(f.nodes.install.disabled,true);
 assert.equal(f.nodes.scan.disabled,false);
 assert.equal(f.nodes.plan.hidden,true);
 await f.click('scan');await f.click('skip-backup');await f.click('confirm-skip-backup');
 await f.click('install');
 assert.deepEqual(f.boot.writes,['KSE.UF2']);assert.deepEqual(f.backup.writes,[]);
 await f.pick('boot',undefined,true);await f.pick('sd',undefined,true);
 assert.equal(f.nodes.verify.disabled,true);
 f.confirm();await f.click('verify');assert.equal(f.nodes['completion-dialog'].open,true);
});

test('a changed SD after skipping blocks writes and lets the user preview again',async()=>{
 const f=await setup('skip-changed');
 await f.pick('sd');await f.pick('boot');await f.click('scan');
 await f.click('skip-backup');await f.click('confirm-skip-backup');
 f.sd.files.get('MODELS/model1.yml')[0]^=1;
 await f.click('install');assert.match(f.nodes.message.textContent,/model1.yml/);
 assert.equal(f.nodes.install.disabled,true);assert.equal(f.nodes.scan.disabled,false);
 assert.deepEqual(f.sd.writes,[]);assert.deepEqual(f.boot.writes,[]);
 await f.click('scan');assert.equal(f.nodes['skip-backup'].disabled,false);
});

test('after an unbacked write fails the installer keeps the failure warning and blocks retries',async()=>{
 const f=await setup('skip-failed-write');
 await f.pick('sd');await f.pick('boot');await f.click('scan');
 await f.click('skip-backup');await f.click('confirm-skip-backup');
 f.sd.fail=()=>{if(f.sd.writes.length)throw Error('Simulated disconnect');};
 await f.click('install');
 assert.equal(f.sd.writes.length,1);
 assert.match(f.nodes.message.textContent,/cannot be restored/);
 assert.doesNotMatch(f.nodes.message.textContent,/No files were written/);
 assert.equal(f.nodes.install.disabled,true);assert.equal(f.nodes.scan.disabled,true);
 assert.deepEqual(f.boot.writes,[]);
});

test('skipped backup and a rejected UF2 write require readback before manual recovery',async()=>{
  const f=await setup('skip-uf2-not-readable'),n=f.nodes;
  await f.pick('sd');await f.pick('boot');await f.click('scan');
  await f.click('skip-backup');await f.click('confirm-skip-backup');
  let attempts=0;
  f.boot.fail=action=>{
    if(action==='stream-write'){attempts++;throw new DOMException('The requested file could not be read.','NotReadableError');}
  };
  await f.click('install');
  assert.match(n.message.textContent,/writing KSE\.UF2.*NotReadableError.*accepted 0 of/);
  assert.match(n['sd-result'].textContent,/step 05/);
  assert(n['manual-firmware'].disabled&&n.install.disabled&&n.restore.disabled);
  const sdWrites=f.sd.writes.length;
  await f.pick('sd',undefined,true);await f.pick('boot',undefined,true);f.confirm();
  assert(n['manual-firmware'].disabled);
  await f.click('verify');
  assert.match(n['final-result'].textContent,/exactly matches the original firmware/);
  assert(!n['manual-firmware'].disabled&&n['manual-recovery'].open&&n['step-sd'].open);
  assert(n.install.disabled&&n.restore.disabled);

  // A new drive invalidates that exact match, even if it is also an MK3.
  await f.pick('boot',undefined,true);f.confirm();
  assert(n['manual-firmware'].disabled&&!n['manual-recovery'].open);
  f.boot.files.set('CURRENT.UF2',demoUF2(3));
  await f.click('verify');
  assert.match(n['final-result'].textContent,/neither the original nor the release/);
  assert(n['manual-firmware'].disabled&&n.install.disabled);
  f.boot.files.set('CURRENT.UF2',demoUF2(1));
  await f.click('verify');
  const downloads=[];
  document.createElement=tag=>tag==='a'?{click(){downloads.push(this.download);}}:element();
  await f.click('manual-firmware');
  assert.equal(downloads.length,1);
  assert(n['manual-firmware'].disabled&&n.verify.disabled&&n.install.disabled);
  f.boot.files.set('CURRENT.UF2',demoUF2(2));
  await f.pick('sd',undefined,true);await f.pick('boot',undefined,true);f.confirm();await f.click('verify');
  assert.equal(n['completion-dialog'].open,true);
  assert.equal(attempts,1);assert.equal(f.sd.writes.length,sdWrites);
  assert.deepEqual(f.backup.writes,[]);
});

test('selecting a different backup cannot erase a pending firmware attempt',async()=>{
  const f=await setup('prevent-lost-attempt');await f.prepared();
  await f.pick('sd',undefined,true);await f.pick('boot',undefined,true);
  await f.pick('backup',handle(new MemoryFS()));
  assert.match(f.nodes.message.textContent,/original backup folder/);
  assert(f.nodes.install.disabled&&f.nodes.scan.disabled&&f.nodes.restore.disabled);
  await f.pick('backup');f.confirm();await f.click('verify');
  assert.equal(f.nodes['completion-dialog'].open,true);
  assert.deepEqual(f.boot.writes,['KSE.UF2']);
});

const copyName=(path,sha256,group='model-images')=>alternatePath({path,sha256,group});
const outlineCopy=path=>copyName(path,'82d6691e754350d3f63db1b21d0ffa9260447843e67aae8ae1626adf93d5ce25');

test('Add all shows actual alternate paths before backup and at skip confirmation',async()=>{
 const art=await collection(),radio=await makeDemo(),[model,wall,start]=art.catalog.items;
 const path=model.path.toLowerCase(),kept='IMAGES/splash.png';
 const bytes=new TextEncoder().encode('Original image');
 radio.files.set(kept,bytes);
 radio.manifest.files.push({path:kept,sha256:await sha256(bytes),size:bytes.length});
 radio.sd.files.set(kept,bytes);
 radio.sd.files.set(path,bytes);
 radio.sd.files.set(wall.path,bytes);
 radio.sd.files.set(start.path,art.files.get(start.path));
 const f=await setup('show-replacements',radio,art);
 await f.click('add-all-artwork');await f.pick('sd');await f.pick('boot');await f.click('scan');
 const n=f.nodes;
 assert(!n['image-copies'].hidden);
 assert.match(n['copy-count'].textContent,/2 existing images will keep/);
 const modelCopy=copyName(path,model.sha256),wallCopy=alternatePath(wall);
 assert.deepEqual(n['copy-files'].children.map(li=>li.textContent).sort(),['Keep /'+path+' → Add /'+modelCopy,'Keep /'+wall.path+' → Add /'+wallCopy].sort());
 for(const copy of [modelCopy,wallCopy])assert(n['artwork-selection'].children.some(li=>li.textContent.endsWith('/'+copy)));
 assert(!n['plan-notes'].children.some(p=>p.textContent.includes('including matching filenames')));
 await f.click('skip-backup');
 assert(n['skip-backup-dialog'].open&&!n['skip-copies'].hidden);
 assert.match(n['skip-copies'].textContent,/2 existing images will keep.*separate names/);
 await f.click('cancel-skip-backup');await f.click('clear-artwork');
 assert(n['image-copies'].hidden&&n['skip-copies'].hidden);
 assert.equal(f.sd.writes.length,0);
});

test('cancelling final readback cannot show success and can be retried without copying',async()=>{
 const f=await setup('cancel-final');
 await f.prepared();await f.pick('sd');await f.pick('boot');f.confirm();
 const read=f.sd.read.bind(f.sd);
 f.sd.read=async path=>{
   if(path==='SCRIPTS/RF2/rf2.lua')f.nodes.cancel.onclick();
   return read(path);
 };
 await f.click('verify');
 assert.match(f.nodes['final-result'].textContent,/Verification cancelled/);
 assert(!f.nodes['completion-dialog'].open&&f.nodes['manual-firmware'].disabled);
 f.sd.read=read;await f.click('verify');
 assert(f.nodes['completion-dialog'].open);
 assert.deepEqual(f.boot.writes,['KSE.UF2']);
});
test('required default keeps the custom file and installs the outline under a separate name even when skipping backup',async()=>{
 const f=await setup('default-custom'),path='images/DEFAULT.PNG';
 f.sd.files.set(path,new Uint8Array([9,8,7]));
 const personal=await f.sd.read('IMAGES/My helicopter.png');
 await f.pick('sd');await f.pick('boot');await f.click('scan');
 assert.equal(f.sd.writes.length,0);
 assert(!f.nodes['image-copies'].hidden);
 assert.deepEqual(f.nodes['copy-files'].children.map(li=>li.textContent),['Keep /'+path+' → Add /'+outlineCopy(path)]);
 assert.match(f.nodes['copy-count'].textContent,/1 existing image will keep/);
 assert(f.nodes['plan-notes'].children.some(p=>p.textContent.includes('/IMAGES/default.png')));
 await f.click('skip-backup');
 assert.match(f.nodes['skip-copies'].textContent,/1 existing image will keep/);
 await f.click('confirm-skip-backup');await f.click('install');
 assert.deepEqual(await f.sd.read(path),new Uint8Array([9,8,7]));
 assert.deepEqual(await f.sd.read(outlineCopy(path)),outline);
 assert.equal(f.sd.writes.filter(p=>p.toLowerCase()==='images/default.png').length,0);
 assert.deepEqual(await f.sd.read('IMAGES/My helicopter.png'),personal);
 await f.pick('sd',undefined,true);await f.pick('boot',undefined,true);f.confirm();
 f.sd.files.get(path)[0]^=1;
 await f.click('verify');assert.match(f.nodes.message.textContent,/default\.png/i);
 f.sd.files.set(path,new Uint8Array([9,8,7]));await f.click('verify');
 assert.equal(f.nodes['stage-title'].textContent,'Installation verified.');
});

test('a default supplied in the verified ZIP needs no extra download or rewrite but still gets checked',async()=>{
 const radio=await makeDemo(),path='IMAGES/default.png';
 radio.manifest.files.push({path,size:outline.length,sha256:await sha256(outline)});
 radio.files.set(path,outline.slice());radio.sd.files.set(path,outline.slice());
 const f=await setup('default-zip',radio);
 globalThis.fetch=async()=>assert.fail('The ZIP already contains the outline');
 await f.prepared();
 assert(!f.sd.writes.includes(path));assert.equal(f.boot.writes.length,1);
 await f.pick('sd',undefined,true);await f.pick('boot',undefined,true);f.confirm();
 f.sd.files.get(path)[80]^=1;await f.click('verify');assert.match(f.nodes.message.textContent,/default\.png/i);
});

test('a ZIP containing both M7R outlines preserves both originals and adds one usable copy offline',async()=>{
 const radio=await makeDemo(),paths=['IMAGES/default.png','WIDGETS/KSETouch/default.png'];
 const previous=new Uint8Array([1,2,3]);
 for(const path of paths){
  radio.manifest.files.push({path,size:outline.length,sha256:await sha256(outline)});
  radio.files.set(path,outline.slice());
  radio.sd.files.set(path,previous.slice());
 }
 const f=await setup('paired-outline-zip',radio);
 globalThis.fetch=async()=>assert.fail('Both outlines are in the ZIP');
 await f.prepared();
 assert.deepEqual(f.nodes['copy-files'].children.map(li=>li.textContent),['Keep /'+paths[0]+' → Add /'+outlineCopy(paths[0])]);
 assert.deepEqual(await f.sd.read(outlineCopy(paths[0])),outline);
 for(const path of paths){
  assert.deepEqual(await f.sd.read(path),previous);
  assert(!f.sd.writes.includes(path));
  assert.deepEqual(await f.backup.read('SD/'+path),previous);
 }
 await f.pick('sd',undefined,true);await f.pick('boot',undefined,true);f.confirm();
 await f.click('verify');assert.equal(f.nodes['stage-title'].textContent,'Installation verified.');
});

test('an old ZIP installs the checked outline without any IMAGES files or gallery access',async()=>{
 const f=await setup('default-new');f.sd.files.delete('IMAGES/My helicopter.png');
 await f.prepared();
 assert.deepEqual(await f.sd.read('IMAGES/default.png'),outline);
 assert.equal(f.downloads.length,0);
 assert.equal(f.boot.writes.length,1);
});

test('a corrupt installer outline blocks the preview before writing anything',async()=>{
 const f=await setup('default-corrupt');
 globalThis.fetch=async()=>new Response(new Uint8Array(outline.length));
 await f.pick('sd');await f.pick('boot');await f.click('scan');
 assert.match(f.nodes.message.textContent,/default\.png/i);
 assert(f.nodes.backup.disabled&&f.nodes['skip-backup'].disabled&&f.nodes.install.disabled);
 assert.equal(f.sd.writes.length+f.boot.writes.length,0);
});

test('a backed-up default is untouched and the alternate is removed after a subsequent SD failure',async()=>{
 const f=await setup('default-rollback'),path='IMAGES/Default.png',original=new Uint8Array([4,5,6]);
 f.sd.files.set(path,original.slice());
 await f.pick('sd');await f.pick('boot');await f.click('scan');await f.pick('backup');await f.click('backup');
 assert.deepEqual(await f.backup.read('SD/'+path),original);
 f.sd.fail=(operation,p)=>{
  if(operation==='write'&&p.startsWith('SCRIPTS/')&&f.sd.writes.includes(outlineCopy(path))){
   f.sd.fail=null;throw Error('Simulated failure after the outline');
  }
 };
 await f.click('install');
 assert.deepEqual(await f.sd.read(path),original);
 assert(!f.sd.writes.includes(path));
 assert.equal(f.sd.writes.filter(p=>p===outlineCopy(path)).length,2);
 assert(!await f.sd.exists(outlineCopy(path)));
 assert.deepEqual(f.boot.writes,[]);
 assert.match(f.nodes.message.textContent,/restored and verified/);
});

test('switching from a retired image plan to an empty backup keeps only current pictures and requires a new scan',async()=>{
 const art=await collection(),f=await setup('retired-plan',null,art);
 const removed={id:'model-images/Ultimate Nitro2.png',path:'IMAGES/ultnitro2.png',size:49128,sha256:'2a53538b1dc2e76bf9c432fbd15722880f378991a9e0f42bfe3422d9f311b6fe'};
 const previous=new Installer({...f,artwork:[art.catalog.items[0],removed]});
 await previous.scan();await previous.createBackup();
 await f.pick('sd');await f.pick('boot');await f.pick('backup');
 assert.match(f.nodes['artwork-total'].textContent,/^2 images selected/);
 assert.equal(f.nodes.install.disabled,false);
 await f.pick('backup',handle(new MemoryFS()));
 assert.match(f.nodes['artwork-total'].textContent,/^1 image selected/);
 assert(f.nodes.install.disabled&&f.nodes.backup.disabled&&!f.nodes.scan.disabled);
 await f.click('scan');
 assert.deepEqual(f.downloads,[artworkURL(art.catalog.items[0])]);
 assert.equal(f.nodes.backup.disabled,false);
});

test('an older verified backup can finish using the original set of files',async()=>{
 const f=await setup('default-legacy');
 // The demo ZIP and the original engine have no installer-supplied picture.
 const previous=new Installer(f);
 await previous.scan();await previous.createBackup();await previous.install();
 assert(!previous.journal.modelDefaultSha256);
 const resumed=await setup('default-legacy-resume',f);
 globalThis.fetch=async()=>assert.fail('Recovery must not need extra downloads');
 await resumed.pick('sd');await resumed.pick('boot');await resumed.pick('backup');
 await resumed.click('install');
 await resumed.pick('sd',undefined,true);await resumed.pick('boot',undefined,true);resumed.confirm();
 await resumed.click('verify');
 assert.equal(resumed.nodes['stage-title'].textContent,'Installation verified.');
 assert(!await resumed.sd.exists('IMAGES/default.png'));
});

test('a different verified ZIP picture cannot be silently repurposed as the required outline',async()=>{
 const radio=await makeDemo(),path='Images/Default.PNG',image=outline.slice();image[50]^=1;
 radio.manifest.files.push({path,size:image.length,sha256:await sha256(image)});
 radio.files.set(path,image);
 const f=await setup('default-conflicting-zip',radio);
 await f.pick('sd');await f.pick('boot');await f.click('scan');
 assert.match(f.nodes.message.textContent,/different IMAGES\/default\.png/);
 assert(f.nodes.backup.disabled&&f.nodes['skip-backup'].disabled&&f.nodes.install.disabled);
 assert.equal(f.sd.writes.length+f.boot.writes.length,0);
});

const originalOutline=new Uint8Array(await readFile(new URL('../default-legacy.png',import.meta.url)));
test('fresh plans update the packaged widget fallback too, while old backups keep both originals',async()=>{
 const widget={path:'WIDGETS/KSETouch/default.png',size:23142,sha256:'d209edb87d976fd88e304d51698fc01e76e2fd46b54afa7587446e8024f2bcc0'};
 const old={path:'IMAGES/default.png',sha256:await sha256(originalOutline),size:originalOutline.length};
 const m7r=await sha256(outline);
 for(const files of [[widget,old],[widget],[widget,{...old,sha256:m7r,size:outline.length}]]){
  const manifest={files};
  const planned=withModelDefault(manifest);
  assert.deepEqual(planned.files.map(f=>f.path),[widget.path,old.path]);
  assert(planned.files.every(f=>f.sha256===m7r&&f.size===outline.length));
  assert.equal(withModelDefault(planned),planned);
  if(!files[1]||files[1]===old)assert.equal(withModelDefault(manifest,old.sha256).files[0],widget);
  assert.equal(manifest.files[0].size,23142);
 }
});
test('unknown saved outlines, wrong sizes and duplicate default paths are rejected',async()=>{
 const old={path:'IMAGES/default.png',sha256:await sha256(originalOutline),size:originalOutline.length};
 assert.throws(()=>withModelDefault({files:[old]},'0'.repeat(64)),/original installer/);
 assert.throws(()=>withModelDefault({files:[{...old,size:old.size+1}]}),/different IMAGES/);
 assert.throws(()=>withModelDefault({files:[old,{...old,path:'images/DEFAULT.PNG'}]}),/Duplicate/);
});
async function withOriginalOutline(){
 const radio=await makeDemo(),path='IMAGES/default.png';
 radio.manifest.files.push({path,size:originalOutline.length,sha256:await sha256(originalOutline)});
 radio.files.set(path,originalOutline.slice());
 return radio;
}

test('the M7R is added alongside an older installed outline without changing the source ZIP',async()=>{
 const radio=await withOriginalOutline(),path='IMAGES/default.png';
 radio.sd.files.set(path,originalOutline.slice());
 const f=await setup('m7r-upgrade',radio);
 await f.prepared();
 assert.deepEqual(f.nodes['copy-files'].children.map(li=>li.textContent),['Keep /'+path+' → Add /'+outlineCopy(path)]);
 assert.deepEqual(await f.sd.read(path),originalOutline);
 assert.equal(await sha256(await f.sd.read(outlineCopy(path))),'82d6691e754350d3f63db1b21d0ffa9260447843e67aae8ae1626adf93d5ce25');
 assert.deepEqual(await f.backup.read('SD/'+path),originalOutline);
 assert.deepEqual(f.files.get(path),originalOutline);
 await f.pick('sd',undefined,true);await f.pick('boot',undefined,true);f.confirm();
 await f.click('verify');assert.equal(f.nodes['stage-title'].textContent,'Installation verified.');
});

for(const bundled of [true,false])for(const written of [true,false])
test('old outline recovery honors the recorded picture for '+(bundled?'1.0.14':'older ZIPs')+(written?' after':' before')+' SD copy',async()=>{
 const f=await setup('legacy-plan-'+bundled+written,bundled?await withOriginalOutline():null);
 const path='IMAGES/default.png',sha=await sha256(originalOutline);
 const files=new Map(f.files);files.set(path,originalOutline);
 const manifest=bundled?f.manifest:{...f.manifest,files:[...f.manifest.files,{path,sha256:sha,size:originalOutline.length}]};
 const previous=new Installer({...f,manifest,files});
 await previous.scan();await previous.createBackup();
 assert.equal(previous.journal.modelDefaultSha256,sha);
 if(written)await previous.install();
 const resumed=await setup('old-outline-resume-'+bundled+written,f);
 await resumed.pick('sd');await resumed.pick('boot');
 // The user can scan for the new picture before choosing a previous backup.
 await resumed.click('scan');
 globalThis.fetch=async url=>{
  assert(!written&&!bundled,'no extra downloads necessary');
  assert.equal(url,'./default-legacy.png');return new Response(originalOutline);
 };
 await resumed.pick('backup');await resumed.click('install');
 assert.deepEqual(await resumed.sd.read(path),originalOutline);
 await resumed.pick('sd',undefined,true);await resumed.pick('boot',undefined,true);resumed.confirm();
 await resumed.click('verify');assert.equal(resumed.nodes['stage-title'].textContent,'Installation verified.');
});

test('an old verified ZIP cannot substitute for damaged M7R artwork',async()=>{
 const f=await setup('bad-upgrade',await withOriginalOutline());
 globalThis.fetch=async()=>new Response(originalOutline);
 await f.pick('sd');await f.pick('boot');await f.click('scan');
 assert.match(f.nodes.message.textContent,/checksum failed for IMAGES\/default\.png/);
 assert(f.nodes.backup.disabled&&f.nodes['skip-backup'].disabled);
 assert.equal(f.sd.writes.length+f.boot.writes.length,0);
});

test('selecting an included picture reuses verified ZIP bytes and shows the alternate in the preview',async()=>{
 const art=await collection(),radio=await makeDemo(),wallpaper=art.catalog.items[1];
 const {path,size,sha256:digest}=wallpaper;
 radio.files.set(path,art.files.get(path));
 radio.manifest.files.push({path,size,sha256:digest});
 radio.sd.files.set(path,new TextEncoder().encode('my wallpaper'));
 const f=await setup('included-art',radio,art,async nodes=>{
   await nodes['choose-artwork'].onclick();
   assert.doesNotMatch(nodes['artwork-grid'].children[1].children[3].textContent,/Included/);
   nodes['artwork-close'].onclick();
 });
 await f.click('choose-artwork');
 const card=f.nodes['artwork-grid'].children[1];
 assert.match(card.children[3].textContent,/Included in ZIP/);
 card.children[0].checked=true;card.children[0].onchange();await f.click('artwork-done');
 await f.pick('sd');await f.pick('boot');await f.click('scan');
 assert.deepEqual(f.downloads,[]);assert(!f.nodes['image-copies'].hidden);
 assert(f.nodes['copy-files'].children.some(li=>li.textContent.includes(path)));
 await f.pick('backup');await f.click('backup');await f.click('install');
 assert.deepEqual(await f.sd.read(path),new TextEncoder().encode('my wallpaper'));
 assert.deepEqual(await f.sd.read(alternatePath(wallpaper)),art.files.get(path));assert.deepEqual(f.downloads,[]);
});
