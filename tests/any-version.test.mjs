// The installer accepts every KSE Touch version (Kyle, December 15): the
// pinned release exactly, any other EdgeTXKSE.zip against its own
// SHA256SUMS.txt. Packages are built here in memory; no private firmware.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {loadPackage,PACKAGE_FIRMWARE,PACKAGE_SETTINGS} from '../zip.js';
import {parseUF2} from '../core.js';

const pinned=JSON.parse(await readFile(new URL('../release.json',import.meta.url)));
const enc=s=>new TextEncoder().encode(s);
const hex=b=>createHash('sha256').update(b).digest('hex');
const parseFirmware=bytes=>parseUF2(bytes,{installer:true});

// A TX16S MK3 UF2: bootloader and reboot blocks marked NOFLASH (kept), and
// application blocks carrying the version tag.
function uf2(tag,{keepBootloader=true}={}){
  const blocks=[];
  for(let a=0x08000000;a<0x08010000;a+=256)blocks.push([a,keepBootloader?1:0,new Uint8Array(256)]);
  blocks.push([0x2001fffc,1,new Uint8Array(4)]);
  const app=new Uint8Array(1024);app.set(enc('EdgeTX '+tag+'\0'),300);   // spans two blocks
  for(let i=0;i<app.length;i+=256)blocks.push([0x90000000+i,0,app.slice(i,i+256)]);
  const out=new Uint8Array(blocks.length*512),v=new DataView(out.buffer);
  blocks.forEach(([address,flags,data],i)=>{
    const p=i*512;
    v.setUint32(p,0x0a324655,true);v.setUint32(p+4,0x9e5d5157,true);v.setUint32(p+8,flags,true);
    v.setUint32(p+12,address,true);v.setUint32(p+16,data.length,true);v.setUint32(p+20,i,true);
    v.setUint32(p+24,blocks.length,true);out.set(data,p+32);v.setUint32(p+508,0x0ab16f30,true);
  });
  return out;
}
// Stored (uncompressed) ZIP with EdgeTXKSE/ entries.
function zip(entries){
  const parts=[],central=[];let offset=0;
  for(const [name,data] of entries){
    const n=enc(name),h=new Uint8Array(30+n.length),v=new DataView(h.buffer);
    v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint32(18,data.length,true);v.setUint32(22,data.length,true);
    v.setUint16(26,n.length,true);h.set(n,30);parts.push(h,data);
    const c=new Uint8Array(46+n.length),w=new DataView(c.buffer);
    w.setUint32(0,0x02014b50,true);w.setUint16(4,20,true);w.setUint16(6,20,true);w.setUint32(20,data.length,true);
    w.setUint32(24,data.length,true);w.setUint16(28,n.length,true);w.setUint32(42,offset,true);c.set(n,46);central.push(c);
    offset+=h.length+data.length;
  }
  const size=central.reduce((s,c)=>s+c.length,0),end=new Uint8Array(22),e=new DataView(end.buffer);
  e.setUint32(0,0x06054b50,true);e.setUint16(8,entries.length,true);e.setUint16(10,entries.length,true);
  e.setUint32(12,size,true);e.setUint32(16,offset,true);
  return new Blob([...parts,...central,end]);
}
function ksePackage({tag='2.12.1-KSE-Touch-1.0.1-dev',firmware,sd={},omit=[],tamper,unlisted}={}){
  const files=new Map([
    [PACKAGE_FIRMWARE,firmware||uf2(tag)],
    [PACKAGE_SETTINGS,enc('return {}\n')],
    ['README.md',enc('# KSE Touch\n')],
    ['SD-CARD/SCRIPTS/RF2/rf2.lua',enc('-- rf2\n')],
    ['SD-CARD/WIDGETS/KSETouch/main.lua',enc('-- dashboard\n')],
    ['SD-CARD/IMAGES/Wallpapers/KSE Dark.png',new Uint8Array([137,80,78,71])],
    ...Object.entries(sd).map(([k,v])=>[k,enc(v)]),
  ]);
  for(const name of omit)files.delete(name);
  const sums=[...files].map(([name,data])=>hex(data)+'  '+name+'\n').join('');
  if(tamper)files.set(tamper,enc('changed after the checksums were made'));
  if(unlisted)files.set(unlisted,enc('not listed'));
  return zip([['EdgeTXKSE/SHA256SUMS.txt',enc(sums)],...[...files].map(([name,data])=>['EdgeTXKSE/'+name,data])]);
}

test('a KSE Touch build that is not the pinned release is accepted against its own checksums',async()=>{
  const {manifest,files,published}=await loadPackage(ksePackage(),pinned,{parseFirmware});
  assert.equal(published,false);
  assert.match(manifest.label,/^KSE Touch 1\.0\.1-dev · checked against its own checksums$/);
  assert.equal(manifest.firmwareTag,'2.12.1-KSE-Touch-1.0.1-dev');
  assert.deepEqual(manifest.files.map(f=>f.path).sort(),['IMAGES/Wallpapers/KSE Dark.png','SCRIPTS/RF2/rf2.lua','WIDGETS/KSETouch/main.lua']);
  assert.equal(manifest.settings.path,'SCRIPTS/RF2/settings.lua');
  assert(files.get('@firmware').length%512===0&&files.has('SCRIPTS/RF2/settings.lua'));
  assert.equal(manifest.firmwareWriteEnabled,true);
});

test('every future version and older 2.12.1-KS builds are recognised',async()=>{
  for(const [tag,label] of [['2.12.1-KSE-Touch-1.2.0','KSE Touch 1.2.0'],['2.12.1-KSE-Touch-2.0.0-dev','KSE Touch 2.0.0-dev'],['2.12.1-KS','KSE Touch (2.12.1-KS)']]){
    const {manifest}=await loadPackage(ksePackage({tag}),pinned,{parseFirmware});
    assert(manifest.label.startsWith(label+' ·'),tag+': '+manifest.label);
  }
});

test('a file changed after its checksums were made is refused',async()=>{
  await assert.rejects(loadPackage(ksePackage({tamper:'SD-CARD/SCRIPTS/RF2/rf2.lua'}),pinned,{parseFirmware}),/checksum mismatch/);
});

test('an SD file missing from the checksum list is refused',async()=>{
  await assert.rejects(loadPackage(ksePackage({unlisted:'SD-CARD/SCRIPTS/RF2/extra.lua'}),pinned,{parseFirmware}),/not in SHA256SUMS/);
});

test('a package that would overwrite models, radio settings or preferences is refused',async()=>{
  for(const path of ['SD-CARD/MODELS/model01.yml','SD-CARD/RADIO/radio.yml','SD-CARD/SCRIPTS/RF2/PREFS/model.lua','SD-CARD/SCRIPTS/RF2/rf2.luac'])
    await assert.rejects(loadPackage(ksePackage({sd:{[path]:'x'}}),pinned,{parseFirmware}),/would overwrite/,path);
});

test('a package without firmware or settings, or not a ZIP, is refused',async()=>{
  await assert.rejects(loadPackage(ksePackage({omit:[PACKAGE_FIRMWARE]}),pinned,{parseFirmware}),/not a KSE Touch package/);
  await assert.rejects(loadPackage(ksePackage({omit:[PACKAGE_SETTINGS]}),pinned,{parseFirmware}),/not a KSE Touch package/);
  await assert.rejects(loadPackage(new Blob([new Uint8Array(1024)]),pinned,{parseFirmware}),/not a KSE Touch package/);
});

test('firmware that would overwrite the bootloader, or is not KSE Touch, is refused',async()=>{
  await assert.rejects(loadPackage(ksePackage({firmware:uf2('2.12.1-KSE-Touch-1.0.1-dev',{keepBootloader:false})}),pinned,{parseFirmware}),/preserve the existing bootloader/);
  await assert.rejects(loadPackage(ksePackage({firmware:uf2('2.12.1-EdgeTX')}),pinned,{parseFirmware}),/not KSE Touch firmware/);
});

// With the real published package (CI sets KSE_RELEASE_ZIP for the pinned release).
const real=process.env.KSE_RELEASE_ZIP;
test('the pinned release still matches exactly; the same ZIP is also accepted when not pinned',{skip:!real&&'KSE_RELEASE_ZIP not set'},async()=>{
  const bytes=await readFile(real),blob=new Blob([bytes]);
  if(blob.size===pinned.zip.size){
    const exact=await loadPackage(blob,pinned,{parseFirmware});
    assert.equal(exact.published,true);assert.equal(exact.manifest.id,pinned.id);
  }
  const other=await loadPackage(blob,null,{parseFirmware});
  assert.equal(other.published,false);assert.match(other.manifest.label,/^KSE Touch /);
  if(blob.size===pinned.zip.size){
    // Built from the same SHA256SUMS.txt as release.json: the same install files.
    const key=f=>f.path+'|'+f.sha256;
    assert.deepEqual(other.manifest.files.map(key).sort(),pinned.files.map(key).sort());
    assert.equal(other.manifest.firmware.sha256,pinned.firmware.sha256);
  }
});
