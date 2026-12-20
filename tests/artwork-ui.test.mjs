import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Installer} from '../core.js';
import {artworkURL} from '../artwork.js';
import {collection} from './artwork-fixture.mjs';
const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
const manifest=JSON.parse(await readFile(new URL('../release.json',import.meta.url)));
const element=()=>({disabled:false,hidden:false,checked:false,open:false,value:'',textContent:'',children:[],classList:{toggle(){}},focus(){document.activeElement=this;},scrollIntoView(){},append(x){this.children.push(x);},replaceChildren(){this.children=[];},showModal(){this.open=true;},close(){this.open=false;this.onclose?.();}});
let sequence=0;
async function setup({demo=true}={}){
  const assets=await collection(),nodes=Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],element()])),requests=[];
  globalThis.document={getElementById:id=>{assert(nodes[id],id);return nodes[id];},createElement:element};
  globalThis.window={addEventListener(){}};
  globalThis.isSecureContext=true;
  const state={nodes,assets,requests,catalogFailure:false,imageFailure:false,engine:null};
  globalThis.fetch=async url=>{
    requests.push(url);
    if(url==='./default.png')return new Response(await readFile(new URL('../default.png',import.meta.url)));
    if(url==='./release.json')return Response.json(manifest);
    if(url.endsWith('catalog.json'))return {ok:!state.catalogFailure,json:async()=>assets.catalog};
    const item=assets.catalog.items.find(item=>artworkURL(item)===url);assert(item,url);
    return {ok:!state.imageFailure,arrayBuffer:async()=>assets.files.get(item.path).slice().buffer};
  };
  const timer=globalThis.setTimeout;globalThis.setTimeout=(...args)=>{const t=timer(...args);t.unref();return t;};
  await import('../app.js?artwork-ui-'+sequence++);
  state.click=async id=>{
    assert(!nodes[id].disabled,id+' enabled');const scan=Installer.prototype.scan;
    Installer.prototype.scan=async function(...args){state.engine=this;return scan.apply(this,args);};
    try{await nodes[id].onclick();}finally{Installer.prototype.scan=scan;}
  };
  state.select=(position,checked=true)=>{const input=nodes['artwork-grid'].children[position].children[0];assert(!input.disabled);input.checked=checked;input.onchange();};
  if(demo)await state.click('demo');
  return state;
}

test('the optional section never fetches artwork or blocks the default install',async()=>{
  const f=await setup();assert.match(f.nodes['artwork-summary'].textContent,/No extra/);
  await f.click('continue-artwork');assert.equal(document.activeElement,f.nodes['step-radio-heading']);assert.equal(f.nodes['step-artwork'].open,false);
  for(const id of ['scan','backup','install','demo-reconnect','verify'])await f.click(id);
  assert.equal(f.nodes['completion-title'].textContent,'Demo complete!');assert.equal(f.nodes['artwork-after-install'].hidden,true);
  assert.deepEqual(f.requests,['./release.json','./default.png']);
  assert.deepEqual(await f.engine.sd.read('IMAGES/default.png'),new Uint8Array(await readFile(new URL('../default.png',import.meta.url))));
});
test('Add all shows checked images on first visit and keeps them when starting the demo',async()=>{
  const f=await setup({demo:false}),n=f.nodes;
  await f.click('add-all-artwork');
  assert.equal(n['artwork-panel'].hidden,false);
  assert.equal(n['artwork-grid'].children.length,3);
  assert(n['artwork-grid'].children.every(card=>card.children[0].checked));
  assert.equal(n['add-all-artwork'].textContent,'All 3 selected');
  await f.click('choose-artwork');assert(n['artwork-panel'].hidden);
  await f.click('choose-artwork');assert(!n['artwork-panel'].hidden);
  assert(n['artwork-grid'].children.every(card=>card.children[0].checked));
  for(const id of ['choose-sd','choose-boot','scan','backup','install','continue-artwork'])assert(n[id].disabled,id);
  assert.deepEqual(f.requests,['./release.json','./gallery/catalog.json']);
  f.select(1,false);
  assert.equal(n['add-all-artwork'].textContent,'Add all');
  await f.click('demo');
  assert.match(n['artwork-summary'].textContent,/2 images selected/);
  assert.deepEqual(n['artwork-grid'].children.map(card=>card.children[0].checked),[true,false,true]);
  await f.click('scan');assert.equal(f.engine.artwork.length,2);
});
test('Add all opens the checked grid and installs shared startup and wallpaper files once',async()=>{
  const f=await setup(),wallpaper=f.assets.catalog.items[1];
  f.assets.catalog.items.push({...wallpaper,group:'startup-screens',id:'startup-screens/'+wallpaper.file});
  await f.click('add-all-artwork');
  assert.deepEqual(f.requests,['./release.json','./gallery/catalog.json']);
  assert(!f.nodes['artwork-panel'].hidden);
  assert.equal(f.nodes['artwork-grid'].children.length,4);
  assert(f.nodes['artwork-grid'].children.every(card=>card.children[0].checked));
  assert.match(f.nodes['artwork-summary'].textContent,/All 4 images selected · 3 files/);
  assert.equal(f.nodes['artwork-selection'].children.length,3);
  assert(f.nodes['add-all-artwork'].disabled);
  await f.click('continue-artwork');await f.click('scan');
  assert.equal(f.requests.filter(url=>url.startsWith('./gallery/')&&url.endsWith('.png')).length,3);
  assert.equal(f.engine.sd.writes.length,0);
  await f.click('backup');await f.click('install');
  for(const [path,bytes] of f.assets.files)assert.deepEqual(await f.engine.sd.read(path),bytes);
  await f.click('demo-reconnect');await f.click('verify');
  assert.equal(f.engine.journal.phase,'verified');
});
test('Add all ignores search and category filters, invalidates preview and remains editable until backup',async()=>{
  const f=await setup();await f.click('choose-artwork');f.select(0);await f.click('scan');
  f.nodes['artwork-search'].value='Blue';f.nodes['artwork-category'].value='wallpapers';f.nodes['artwork-category'].onchange();
  assert.equal(f.nodes['artwork-results'].textContent,'1 image shown');
  await f.click('add-all-artwork');
  assert(f.nodes['artwork-grid'].children.every(card=>card.children[0].checked));
  assert(f.nodes['artwork-grid'].children.every(card=>!card.hidden));
  assert.equal(f.nodes['artwork-results'].textContent,'3 images shown');
  assert(f.nodes.plan.hidden&&f.nodes.backup.disabled&&f.nodes['skip-backup'].disabled);
  assert.equal(f.requests.filter(url=>url.endsWith('catalog.json')).length,1);
  await f.click('clear-artwork');assert(!f.nodes['add-all-artwork'].disabled);
  assert(f.nodes['artwork-grid'].children.every(card=>!card.children[0].checked));
  await f.click('add-all-artwork');f.select(1,false);assert(!f.nodes['add-all-artwork'].disabled);
  await f.click('scan');await f.click('backup');
  assert(f.nodes['add-all-artwork'].disabled);
  await f.nodes['add-all-artwork'].onclick();
  assert.match(f.nodes['artwork-summary'].textContent,/2 images selected/);
  assert(!f.nodes.install.disabled);
});
test('failed or cancelled Add all keeps the previous scan and can be retried',async()=>{
  const f=await setup();await f.click('scan');
  f.catalogFailure=true;await f.click('add-all-artwork');
  assert.match(f.nodes.message.textContent,/continue without images/);
  f.catalogFailure=false;
  const adding=f.click('add-all-artwork');
  assert(f.nodes['add-all-artwork'].disabled);f.nodes.cancel.onclick();await adding;
  assert.match(f.nodes.message.textContent,/cancelled/);
  assert.match(f.nodes['artwork-summary'].textContent,/No extra/);
  assert(!f.nodes.backup.disabled);assert.equal(f.engine.sd.writes.length,0);
  await f.click('add-all-artwork');assert.match(f.nodes['artwork-summary'].textContent,/3 images selected/);
});
test('choose all categories, filter, copy before firmware and display completion guidance',async()=>{
  const f=await setup();await f.click('choose-artwork');assert.equal(f.nodes['artwork-grid'].children.length,3);
  for(let i=0;i<3;i++)f.select(i);assert.match(f.nodes['artwork-summary'].textContent,/3 images selected/);
  f.nodes['artwork-search'].value='heli';f.nodes['artwork-search'].oninput();assert.equal(f.nodes['artwork-results'].textContent,'1 image shown');
  f.nodes['artwork-search'].value='';f.nodes['artwork-category'].value='wallpapers';f.nodes['artwork-category'].onchange();assert.equal(f.nodes['artwork-grid'].children[0].hidden,true);assert.equal(f.nodes['artwork-grid'].children[1].hidden,false);
  await f.click('scan');assert.match(f.nodes['plan-summary'].textContent,/9 file changes/);assert.equal(f.engine.sd.writes.length,0);
  await f.click('backup');assert.equal(f.nodes['choose-artwork'].disabled,true);assert.equal(f.nodes['continue-artwork'].disabled,true);assert.equal(f.nodes['clear-artwork'].disabled,true);assert(f.nodes['artwork-grid'].children.every(card=>card.children[0].disabled));
  await f.click('install');for(const [path,bytes] of f.assets.files)assert.deepEqual(await f.engine.sd.read(path),bytes);
  await f.click('demo-reconnect');await f.click('verify');assert.equal(f.nodes['artwork-after-install'].hidden,false);assert.match(f.nodes['final-result'].textContent,/8 installed SD files/);
});
test('changing or clearing artwork invalidates a previous scan and requires a new preview',async()=>{
  const f=await setup();await f.click('choose-artwork');await f.click('scan');assert(!f.nodes.backup.disabled);
  f.select(0);assert(f.nodes.backup.disabled);assert(f.nodes['skip-backup'].disabled);assert(f.nodes.plan.hidden);
  await f.click('scan');assert(!f.nodes.backup.disabled);await f.click('clear-artwork');assert(f.nodes.backup.disabled);assert.match(f.nodes['artwork-summary'].textContent,/No extra/);
  await f.click('scan');assert.match(f.nodes['plan-summary'].textContent,/6 file changes/);
});
test('unavailable collection does not prevent installing without artwork',async()=>{
  const f=await setup();f.catalogFailure=true;await f.click('choose-artwork');assert.match(f.nodes.message.textContent,/continue without images/);
  for(const id of ['scan','backup','install','demo-reconnect','verify'])await f.click(id);
  assert.equal(f.nodes['completion-dialog'].open,true);
});
test('failed selected-image download blocks backup and flashing until retried or cleared',async()=>{
  const f=await setup();await f.click('choose-artwork');f.select(0);f.imageFailure=true;await f.click('scan');
  assert.match(f.nodes.message.textContent,/Cannot download/);assert(f.nodes.backup.disabled);assert(f.nodes.install.disabled);assert.equal(f.engine,null);
  f.imageFailure=false;await f.click('scan');assert.equal(f.engine.sd.writes.length,0);assert(!f.nodes.backup.disabled);
});
test('a failed rescan cannot reuse the previous plan and a retry records scan timings',async()=>{
  const f=await setup(),n=f.nodes;
  await f.click('add-all-artwork');await f.click('scan');
  assert(!n.plan.hidden&&!n.backup.disabled);
  f.imageFailure=true;await f.click('scan');
  assert(n.plan.hidden&&n.backup.disabled&&n['skip-backup'].disabled&&n.install.disabled);
  f.imageFailure=false;await f.click('scan');
  assert(!n.plan.hidden&&!n.backup.disabled);
  const messages=n.log.children.map(p=>p.textContent).join('\n');
  assert.match(messages,/Listing SD files took [\d.]+ seconds/);
  assert.match(messages,/Reading and checking current firmware took [\d.]+ seconds/);
  assert.match(messages,/Checking SD file sizes and checksums took [\d.]+ seconds/);
});
test('skipped backup still includes selected images in installation and final checks',async()=>{
  const f=await setup();await f.click('choose-artwork');f.select(2);await f.click('scan');await f.click('skip-backup');await f.click('confirm-skip-backup');
  assert(f.nodes['clear-artwork'].disabled&&f.nodes['add-all-artwork'].disabled);await f.click('install');assert.equal(f.engine.backup.writes.length,0);
  await f.click('demo-reconnect');await f.click('verify');assert.equal(f.engine.journal.phase,'verified');assert.match(f.nodes['final-result'].textContent,/6 installed SD files/);
});

test('closed beta: the page offers no release download, only the private release ZIP',async()=>{
  assert(!html.includes('grab-latest'),'no automatic download button');
  assert(!('download' in manifest),'release.json has no public bundle');
  const f=await setup();
  assert.deepEqual(f.requests,['./release.json']);
});

test('brand, category and search bulk actions preserve hidden choices and fetch only the final selection',async()=>{
  const f=await setup(),n=f.nodes,items=f.assets.catalog.items;
  const first=items[0];
  for(const [title,brand,radioFile] of [
    ['Tron 5.5 Orion Pink','Tron','tron55pnk.png'],
    ['Tron 5.5 Orion','Tron','tron55ori.png'],
    ['XLPower Pink','XLPower','xlpink.png']
  ]){
    const file=title+'.png',path='IMAGES/'+radioFile;
    items.push({...first,file,id:'model-images/'+file,title,brand,path,radioFile});
    f.assets.files.set(path,f.assets.files.get(first.path));
  }
  await f.click('choose-artwork');
  const grid=n['artwork-grid'],tabs=n['artwork-groups'].children;
  const visible=()=>grid.children.filter(c=>!c.hidden).map(c=>c.children[0].value);
  const search=term=>{n['artwork-search'].value=term;n['artwork-search'].oninput();};
  assert.deepEqual(n['artwork-brand'].children.map(o=>o.value),['','Tron','XLPower']);
  tabs[2].onclick();assert(n['artwork-brand'].hidden);
  await f.click('artwork-matched'); // Wallpaper
  tabs[1].onclick();assert(!n['artwork-brand'].hidden);
  n['artwork-brand'].value='Tron';n['artwork-brand'].onchange();
  assert.deepEqual(visible(),[items[3].id,items[4].id]);
  search('PINK 5-5 orion');assert.deepEqual(visible(),[items[3].id]);
  await f.click('artwork-matched');
  search('');assert.equal(n['artwork-matched'].textContent,'Add 1 remaining');
  await f.click('artwork-matched');
  assert.match(n['artwork-total'].textContent,/3 images selected/);
  assert.equal(n['artwork-matched'].textContent,'Remove 2 shown');
  await f.click('artwork-matched');
  assert.match(n['artwork-total'].textContent,/1 image selected/);
  search('nothing');assert(n['artwork-matched'].disabled);assert(!n['artwork-empty'].hidden);
  await f.click('artwork-reset');assert.equal(visible().length,6);
  search('tron55pnk.png');assert.deepEqual(visible(),[items[3].id]);
  await f.click('artwork-matched');
  grid.scrollTop=123;
  await f.click('artwork-selected');
  assert.deepEqual(visible(),[items[3].id,items[1].id]);
  assert(n['artwork-matched'].disabled&&n['artwork-filters'].hidden);
  f.select(4,false); // Remove the wallpaper while reviewing
  assert.deepEqual(visible(),[items[3].id]);
  await f.click('artwork-selected');assert.equal(grid.scrollTop,123);
  assert.equal(n['artwork-search'].value,'tron55pnk.png');
  await f.click('artwork-done');assert(!n['artwork-panel'].open);
  assert.deepEqual(f.requests,['./release.json','./gallery/catalog.json']);
  await f.click('scan');
  assert.deepEqual(f.requests.filter(r=>r.includes('/gallery/')&&r.endsWith('.png')),['./gallery/radio/tron55pnk.png']);
  assert.equal(f.engine.sd.writes.length,0);
});

test('review alone keeps a scan valid, while a changed choice requires a fresh scan',async()=>{
  const f=await setup(),n=f.nodes;
  await f.click('add-all-artwork');await f.click('artwork-done');await f.click('scan');
  await f.click('choose-artwork');await f.click('artwork-selected');
  assert.equal(n['artwork-done'].textContent,'Continue to backup');
  await f.click('artwork-done');
  assert(!n.backup.disabled&&!n.plan.hidden);
  assert.equal(document.activeElement,n['step-backup-heading']);
  await f.click('choose-artwork');f.select(0,false);
  assert(n.backup.disabled&&n['skip-backup'].disabled&&n.plan.hidden);
  await f.click('artwork-done');assert.equal(document.activeElement,n['step-radio-heading']);
  await f.click('scan');await f.click('backup');assert(n['choose-artwork'].disabled);
  await n['artwork-matched'].onclick();assert.equal(f.engine.artwork.length,2);
  assert.match(n['artwork-total'].textContent,/2 images selected/);
});

test('selection failures are visible in the picker and keep prior choices intact',async()=>{
  const f=await setup(),n=f.nodes;
  const wallpaper=f.assets.catalog.items[1];
  for(let i=0;i<9;i++){
    const file='Test'+i+'.png';
    f.assets.catalog.items.push({...wallpaper,id:'wallpapers/'+file,file,path:'IMAGES/Wallpapers/'+file,size:16*1024*1024});
  }
  await f.click('choose-artwork');f.select(0);
  await f.click('artwork-matched');
  assert(!n['artwork-error'].hidden);assert.match(n['artwork-error'].textContent,/128 MB/);
  assert.match(n['artwork-total'].textContent,/1 image selected/);
  assert.equal(n['artwork-grid'].children.filter(c=>c.children[0].checked).length,1);
  f.select(1);assert(n['artwork-error'].hidden);
  await f.click('artwork-close');assert(n['artwork-panel'].hidden);
  assert.match(n['artwork-summary'].textContent,/2 images selected/);
});
