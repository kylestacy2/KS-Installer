import test from 'node:test';
import assert from 'node:assert/strict';
import {encode} from '../zip.js';
import {collection} from './artwork-fixture.mjs';
import {alternatePath,alternatePaths} from '../artwork.js';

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
    kind:'directory',
    async *entries(){
      for(const path of [...dirs,...card.keys()]){
        if(!path.startsWith(prefix))continue;
        const name=path.slice(prefix.length);
        if(!name.includes('/'))yield [name,dirs.has(path)?folder(path+'/'):{kind:'file'}];
      }
    },
    async removeEntry(name){card.delete(prefix+name);},
    async getDirectoryHandle(name,{create}={}){
      const path=prefix+name;entry(dirs,path,create);return folder(path+'/');
    },
    async getFileHandle(name,{create}={}){
      const path=prefix+name;entry(card,path,create);
      const original=card.get(path);
      return {
        isSameEntry:async()=>original===card.get(path),
        getFile:async()=>new File([card.get(path)],name,{lastModified:1000}),
        createWritable:async()=>{
          if(fault==='new-empty'||fault==='other-empty'){
            if(fault==='other-empty')card.set(path,new Uint8Array());
            throw Error('Cannot open writer');
          }
          return {
            async write(bytes){writes.push(path);card.set(path,fault==='readback'?encode('broken'):bytes.slice());},
            async close(){}
          };
        }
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
  return {click,card,dirs,writes,downloads,files,list,catalog};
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

test('Add all keeps mixed-case personal images and uses another free name if the first alternate is taken',async()=>{
  const {click,card,dirs,writes,downloads,files,list,catalog}=await fixture('taken');
  dirs.add('Images');dirs.add('Images/wallpapers');
  const owned=new Map([
    ['Images/TEST HELI.PNG',encode('my heli')],
    [alternatePath(catalog.items[0]).replace('IMAGES','Images'),encode('also mine')],
    ['Images/wallpapers/BLUE #1.PNG',encode('custom background')],
    ['Images/wallpapers/welcoME.pNg',encode('custom startup')]
  ]);
  for(const [path,bytes] of owned)card.set(path,bytes);
  assert.match(await click(),/2 added, 0 already/);
  assert.equal(dirs.has('IMAGES'),false);
  const [model,back]=writes;
  assert.match(model,/^Images\/[^/]{1,10}\.png$/i);
  assert.match(back,/^Images\/wallpapers\/[^/]+\.png$/);
  assert.deepEqual(card.get(model),files.get('IMAGES/Test heli.png'));
  assert.deepEqual(card.get(back),files.get('IMAGES/Wallpapers/Blue #1.png'));
  assert.ok(list.names.some(name=>name.endsWith('/'+model)));
  assert.ok(list.names.some(name=>name.includes('Images/TEST HELI.PNG')));
  assert.match(await click(),/0 added, 2 already/);
  assert.equal(writes.length,2);
  assert.equal(downloads.length,2);
  for(const [path,bytes] of owned)assert.deepEqual(card.get(path),bytes);
});

test('a verified alternate is reused even after an earlier alternate becomes free',async()=>{
  const {click,card,dirs,writes,catalog}=await fixture('reuse-later');
  const item=catalog.items[0],alternate=alternatePath(item);
  dirs.add('IMAGES');
  card.set(item.path,encode('owned'));card.set(alternate,encode('owned too'));
  assert.match(await click(),/3 added/);
  card.delete(alternate);
  assert.match(await click(),/0 added, 3 already/);
  assert.equal(writes.length,3);
});

test('exhausting the alternate names leaves all files intact before downloading',async()=>{
  const {click,card,dirs,writes,downloads,catalog}=await fixture('exhausted');
  const item=catalog.items[0];
  dirs.add('IMAGES');
  for(const name of [item.path,...alternatePaths(item)])card.set(name,encode('custom'));
  const previous=new Map(card);
  assert.match(await click(),/No free alternate name/);
  assert.deepEqual(card,previous);
  assert.deepEqual(writes,[]);assert.deepEqual(downloads,[]);
});

test('an identical mixed-case file counts as present without creating a second copy',async()=>{
  const {click,card,dirs,writes,downloads,files}=await fixture('identical-case');
  dirs.add('IMAGES');
  card.set('IMAGES/Test HELI.PNG',files.get('IMAGES/Test heli.png'));
  assert.match(await click(),/2 added, 1 already/);
  assert.equal(card.has('IMAGES/Test heli.png'),false);
  assert.equal(writes.length,2);assert.equal(downloads.length,2);
});

test('on a late case-only collision Add all stops before writing and a retry keeps the new file',async()=>{
  const {click,card,dirs,writes,downloads}=await fixture('late-case');
  const path='IMAGES/Wallpapers/WELCOME.PNG',owned=encode('mine');
  const fetchAsset=globalThis.fetch;
  globalThis.fetch=async url=>{
    const response=await fetchAsset(url);
    if(downloads.length&&!card.has(path)){
      dirs.add('IMAGES');dirs.add('IMAGES/Wallpapers');card.set(path,owned);
    }
    return response;
  };
  assert.match(await click(),/changed/i);
  assert.deepEqual(writes,[]);
  assert.match(await click(),/verified/);
  assert.deepEqual(card.get(path),owned);
  assert.equal(card.has('IMAGES/Wallpapers/Welcome.png'),false);
});

for(const replaced of [true,false])test('failed open removes only its own empty entry, replaced='+replaced,async()=>{
  const {click,card,writes}=await fixture(replaced?'other-empty':'new-empty');
  assert.match(await click(),/Cannot open writer/);
  assert.deepEqual(writes,[]);
  assert.equal(card.has('IMAGES/Test heli.png'),replaced);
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

for(const late of [false,true])test('Add all checks for an interrupted Model Image save '+(late?'after downloads':'before downloads'),async()=>{
  const {card,dirs,click,writes,downloads}=await fixture('pending'+late);
  dirs.add('SCRIPTS');dirs.add('SCRIPTS/IMGR');
  const hex=s=>Buffer.from(s).toString('hex').toUpperCase();
  const record=encode('IMGR1\n'+hex('Test heli')+'\n1\n'+hex('.imgr.png')+'|'+hex('Test heli.png')+'|92848,2128,25579\nEND\n');
  const installRecord=()=>card.set('SCRIPTS/IMGR/pending.txt',record);
  if(late){
    const fetchAsset=globalThis.fetch;
    globalThis.fetch=async url=>{
      const result=await fetchAsset(url);
      if(downloads.length)installRecord();
      return result;
    };
  }else installRecord();
  assert.match(await click(),/Model Image.*Test heli\.png/);
  assert.deepEqual(writes,[]);assert.equal(downloads.length,late?3:0);assert(!dirs.has('IMAGES'));
  assert.deepEqual(card.get('SCRIPTS/IMGR/pending.txt'),record);
});

test('Add all checks even a mixed-case pending save against an alternate filename',async()=>{
  const {card,dirs,click,writes,downloads,catalog}=await fixture('reserved-alternate');
  dirs.add('IMAGES');dirs.add('SCRIPTS');dirs.add('SCRIPTS/imgr');
  const item=catalog.items[0],dest=alternatePath(item).split('/').at(-1);
  const hex=s=>Buffer.from(s).toString('hex').toUpperCase();
  card.set(item.path,encode('personal'));
  card.set('SCRIPTS/imgr/PENDING.TXT',encode(['IMGR1',hex(dest.slice(0,-4)),'1',
    hex('.imgr.png')+'|'+hex(dest)+'|92848,2128,25579','END',''].join('\n')));
  assert.match(await click(),/Model Image.*unfinished save/);
  assert.deepEqual(writes,[]);assert.deepEqual(downloads,[]);
});
