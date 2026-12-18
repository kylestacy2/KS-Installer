import test from 'node:test';
import assert from 'node:assert/strict';
import {encode} from '../zip.js';
import {collection} from './artwork-fixture.mjs';

// Mock only the browser handles. The button uses the real BrowserFS, including
// its create flags, empty file checks and post-write readback.
async function fixture(fault='') {
  const {catalog,files}=await collection(),wallpaper=catalog.items[1];
  catalog.items.push({...wallpaper,group:'startup-screens',id:'startup-screens/'+wallpaper.file});
  const card=new Map([['RADIO/radio.yml',encode('board: '+(fault==='board'?'wrong':'tx16smk3'))],
    ['MODELS/model.yml',encode('model')]]),dirs=new Set(['RADIO','MODELS']),writes=[],downloads=[];
  function entry(store,path,create) {
    if(store.has(path))return;
    if(!create)throw new DOMException(path,'NotFoundError');
    if(store===dirs)dirs.add(path);else card.set(path,new Uint8Array());
  }
  const folder=(prefix='')=>({
    async *entries(){for(const path of card.keys())if(path.startsWith(prefix))yield [path.slice(prefix.length),{kind:'file'}];},
    async getDirectoryHandle(name,{create}={}){
      const path=prefix+name;entry(dirs,path,create);return folder(path+'/');
    },
    async getFileHandle(name,{create}={}){
      const path=prefix+name;entry(card,path,create);
      return {
        getFile:async()=>new File([card.get(path)],name),
        createWritable:async()=>({
          async write(bytes){writes.push(path);card.set(path,fault==='readback'?encode('broken'):bytes.slice());},
          async close(){}
        })
      };
    }
  });
  const button={hidden:true},status={},list={replaceChildren(...nodes){this.names=nodes.map(n=>n.textContent);}};
  const nodes={'add-all-radio':button,'radio-status':status,'radio-renamed':{querySelector:()=>list}};
  globalThis.document={getElementById:id=>nodes[id],createElement:()=>({})};
  globalThis.isSecureContext=true;
  globalThis.window={async showDirectoryPicker({mode}){
    assert.equal(mode,'readwrite');
    if(fault==='cancel')throw new DOMException('','AbortError');
    return folder();
  }};
  globalThis.fetch=async url=>{
    const name=decodeURIComponent(url.pathname.split('/gallery/').at(-1));
    if(name==='catalog.json')return Response.json(catalog);
    const item=catalog.items.find(i=>i.id===name);
    downloads.push(item.path);
    if(fault==='swap')card.set('RADIO/radio.yml',encode('board: tx16smk3\nchanged: true'));
    return new Response(fault==='download'&&downloads.length===3?encode('broken'):files.get(item.path));
  };
  await import('../gallery-radio.js?case='+fault);
  assert.equal(button.hidden,false);
  const click=async()=>{await button.onclick();assert.equal(button.disabled,false);return status.textContent;};
  return {click,card,dirs,writes,downloads,files,list};
}

test('Add all creates the radio folders, merges duplicate splash files and skips verified images on repeat',async()=>{
  const {click,card,writes,downloads,files}=await fixture();
  assert.match(await click(),/verified/i);
  for(const [path,bytes] of files)assert.deepEqual(card.get(path),bytes);
  assert.match(await click(),/verified/i);
  assert.deepEqual(writes.sort(),[...files.keys()].sort());
  assert.deepEqual(downloads.sort(),writes);
});

test('same-name personal image survives and the alternate copy is reused',async()=>{
  const {click,card,dirs,writes,files,list}=await fixture('collision');
  const path='IMAGES/Test heli.png',personal=files.get(path).slice();personal[33]^=1;
  dirs.add('IMAGES');card.set(path,personal);
  await click();
  const alternate=writes.find(p=>!files.has(p));
  assert.match(alternate,/^IMAGES\/[^/]+\.png$/);
  assert.ok(alternate.split('/').at(-1).length<=14);
  assert.deepEqual(card.get(alternate),files.get(path));
  assert.ok(list.names.some(name=>name.includes(alternate)));
  await click();
  assert.deepEqual(card.get(path),personal);
  assert.equal(writes.length,files.size);
});

test('two personal names for identical gallery images share one verified alternate',async()=>{
  const {click,card,dirs,writes,files,list}=await fixture('shared-alternate');
  const paths=['IMAGES/Wallpapers/Blue #1.png','IMAGES/Wallpapers/Welcome.png'];
  dirs.add('IMAGES');dirs.add('IMAGES/Wallpapers');
  for(const path of paths)card.set(path,encode('Personal '+path));
  assert.match(await click(),/2 added, 0 already/);
  const alternate=writes.find(path=>!files.has(path));
  assert.deepEqual(card.get(alternate),files.get(paths[0]));
  assert.equal(list.names.length,2);
  assert.ok(list.names.every(name=>name.endsWith('/'+alternate)));
  assert.match(await click(),/0 added, 2 already/);
  assert.equal(writes.length,2);
  for(const path of paths)assert.deepEqual(card.get(path),encode('Personal '+path));
});

for(const [fault,reason] of [['board',/MK3/],['cancel',/cancel/i],['download',/checksum/i],['swap',/radio changed/i]]){
  test('no files or folders created on '+fault,async()=>{
    const {click,dirs,writes,downloads}=await fixture(fault);
    assert.match(await click(),reason);
    assert.equal(dirs.has('IMAGES'),false);
    assert.deepEqual(writes,[]);
    if(fault==='download')assert.equal(downloads.length,3);
    if(fault==='board'||fault==='cancel')assert.deepEqual(downloads,[]);
  });
}

test('failed readback stops the copy immediately',async()=>{
  const {click,writes}=await fixture('readback');
  assert.match(await click(),/verification failed/i);
  assert.equal(writes.length,1);
});
