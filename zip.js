// ZIP reader for KSE Touch release packages. No network, dependencies or archive extraction.
export const utf8 = new TextDecoder('utf-8', {fatal: true});
export const encode = text => new TextEncoder().encode(text);
export async function sha256(bytes) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(v => v.toString(16).padStart(2,'0')).join('');
}
export function safePath(path) {
  if (typeof path !== 'string' || !path || path.length > 1024 || /[\\\x00-\x1f\x7f:]/.test(path) || path.startsWith('/')) throw Error('Unsafe file path');
  if (path.split('/').some(x => !x || x === '.' || x === '..' || /[. ]$/.test(x) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(x))) throw Error('Unsafe file path');
  return path;
}
export class ReleaseZip {
  static async open(blob, expected) {
    if (blob.size > 160*1024*1024 || blob.size !== expected.size) throw Error('Choose the complete, unchanged EdgeTXKSE.zip for this release.');
    if (await sha256(await blob.arrayBuffer()) !== expected.sha256) throw Error('Release ZIP checksum does not match. Download a fresh copy.');
    return ReleaseZip.parse(blob);
  }
  static async parse(blob) {
    if (blob.size < 22 || blob.size > 160*1024*1024) throw Error('Invalid ZIP size');
    const tailStart=Math.max(0,blob.size-65557), tail=new Uint8Array(await blob.slice(tailStart).arrayBuffer()), t=new DataView(tail.buffer);
    let end=-1;
    for (let n=tail.length-22;n>=0;n--) if(t.getUint32(n,true)===0x06054b50 && n+22+t.getUint16(n+20,true)===tail.length){end=n;break;}
    if(end<0) throw Error('ZIP directory is missing');
    const count=t.getUint16(end+10,true), size=t.getUint32(end+12,true), offset=t.getUint32(end+16,true);
    if(t.getUint16(end+4,true)||t.getUint16(end+6,true)||count!==t.getUint16(end+8,true)||count>10000||size>8*1024*1024||offset+size!==tailStart+end) throw Error('Unsupported ZIP directory');
    const directory=new Uint8Array(await blob.slice(offset,offset+size).arrayBuffer()), view=new DataView(directory.buffer);
    const entries=new Map(), names=new Set();let pos=0;
    for(let i=0;i<count;i++) {
      if(pos+46>size || view.getUint32(pos,true)!==0x02014b50) throw Error('Invalid ZIP entry');
      const flags=view.getUint16(pos+8,true), method=view.getUint16(pos+10,true), compressed=view.getUint32(pos+20,true), length=view.getUint32(pos+24,true), nameLength=view.getUint16(pos+28,true), extra=view.getUint16(pos+30,true), comment=view.getUint16(pos+32,true), start=view.getUint32(pos+42,true);
      if(pos+46+nameLength+extra+comment>size || flags&1 || ![0,8].includes(method) || compressed===0xffffffff || length===0xffffffff || start+30>offset || view.getUint16(pos+34,true)) throw Error('Unsupported ZIP entry');
      const name=utf8.decode(directory.subarray(pos+46,pos+46+nameLength));
      safePath(name.endsWith('/')?name.slice(0,-1):name);
      const key=name.toLowerCase().replace(/\/$/,'');
      if(names.has(key)) throw Error('Duplicate ZIP path');names.add(key);
      if(((view.getUint32(pos+38,true)>>>16)&0xf000)===0xa000)throw Error('ZIP links are not supported');
      if(!name.startsWith('EdgeTXKSE/')) throw Error('Unexpected ZIP root');
      entries.set(name,{name,start,compressed,length,method,flags});pos+=46+nameLength+extra+comment;
    }
    if(pos!==size)throw Error('Invalid ZIP directory length');
    return new ReleaseZip(blob,entries,offset);
  }
  constructor(blob,entries,end){this.blob=blob;this.entries=entries;this.end=end;}
  async read(path,expected) {
    const e=this.entries.get(path);if(!e)throw Error('Package file is missing: '+path);
    if(e.length!==expected.size || e.length>16*1024*1024)throw Error('Invalid package file size: '+path);
    const h=new DataView(await this.blob.slice(e.start,e.start+30).arrayBuffer());
    if(h.getUint32(0,true)!==0x04034b50 || h.getUint16(6,true)!==e.flags || h.getUint16(8,true)!==e.method)throw Error('ZIP local header mismatch');
    const n=h.getUint16(26,true), extra=h.getUint16(28,true), start=e.start+30+n+extra;
    if(start+e.compressed>this.end)throw Error('ZIP data outside archive');
    if(utf8.decode(await this.blob.slice(e.start+30,e.start+30+n).arrayBuffer())!==e.name)throw Error('ZIP local filename mismatch');
    const blob=this.blob.slice(start,start+e.compressed);
    const reader=(e.method===8?blob.stream().pipeThrough(new DecompressionStream('deflate-raw')):blob.stream()).getReader();
    const chunks=[];let total=0;
    try {for(;;){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>e.length)throw Error('Expanded ZIP file too large');chunks.push(value);}}
    catch(error){await reader.cancel().catch(()=>{});throw error;}
    if(total!==e.length)throw Error('Incomplete ZIP file');
    const result=new Uint8Array(total);let offset=0;for(const c of chunks){result.set(c,offset);offset+=c.length;}
    // sha256 null: a package's own checksum list, read before anything is trusted.
    if(expected.sha256!==null&&await sha256(result)!==expected.sha256)throw Error('Package file checksum mismatch: '+path);
    return result;
  }
}
export async function loadRelease(blob,manifest,progress=()=>{},cancel=()=>false) {
  if(cancel())throw Error('Release check cancelled. Radio unchanged.');
  // Name the expected release: a ZIP from another KSE Touch release differs in size.
  if(blob.size!==manifest.zip.size&&manifest.label)throw Error('This ZIP is from a different KSE Touch release. This installer installs “'+manifest.label+'”. Download EdgeTXKSE.zip from that release and choose it here.');
  const zip=await ReleaseZip.open(blob,manifest.zip), files=new Map();
  const all=[...manifest.files,manifest.settings,manifest.firmware];
  for(let i=0;i<all.length;i++){
    if(cancel())throw Error('Release check cancelled. Radio unchanged.');
    const f=all[i];files.set(f.path || '@firmware',await zip.read(f.archive,f));progress(i+1,all.length,f.path||'Firmware');
  }
  return files;
}

// Any KSE Touch package (Kyle, December 15): the installer accepts every
// version, not only the release pinned in release.json.
//  * The pinned latest release keeps its exact check: whole-ZIP SHA-256 and
//    every install file against release.json.
//  * Any other EdgeTXKSE.zip is checked against its own SHA256SUMS.txt, which
//    every package carries and from which release.json itself is built
//    (Web-Installer/tools/build-manifest.py): every SD file, the RF2 settings
//    defaults and the firmware must match it. The package may not write
//    models, radio settings or RF preferences, the firmware must carry a
//    KSE Touch (2.12.1-KS) version tag, and the UF2 checks (bootloader kept)
//    still run when the release is accepted.
// This catches damaged or incomplete downloads. It cannot prove who built a
// package; the label says when a package is not the published release.
export const PACKAGE_FIRMWARE='Firmware/TX16S-MK3-MAX-2.12.1-KS.uf2';
export const PACKAGE_SETTINGS='First Install/SCRIPTS/RF2/settings.lua';
export function firmwareVersion(blocks){
  const app=[...blocks].filter(([address])=>address>=0x90000000).sort((a,b)=>a[0]-b[0]);
  const text=new TextDecoder('latin1'),image=app.map(([,block])=>text.decode(block.data)).join('');
  // Tags: 2.12.1-KSE-Touch-<version> since 1.0; 2.12.1-KS... before.
  const m=image.match(/2\.12\.1-KS[0-9A-Za-z.\-]*/);if(!m)return null;
  const v=m[0].match(/^2\.12\.1-KSE-Touch-([0-9]+(?:\.[0-9]+)*(?:-[0-9A-Za-z]+)*)$/);
  return {tag:m[0],version:v?v[1]:null};
}
function packageManifest(sums,entries){
  const rows=new Map();
  for(const line of sums.split(/\r?\n/)){
    if(!line)continue;
    const m=line.match(/^([0-9a-f]{64})  (.+)$/);if(!m)throw Error('This is not a KSE Touch package: its SHA256SUMS.txt is unreadable.');
    safePath(m[2]);if(rows.has(m[2]))throw Error('Duplicate entry in SHA256SUMS.txt: '+m[2]);rows.set(m[2],m[1]);
  }
  const entry=name=>{
    const e=entries.get('EdgeTXKSE/'+name);if(!e)throw Error('Package file is missing: EdgeTXKSE/'+name);
    return {archive:'EdgeTXKSE/'+name,sha256:rows.get(name),size:e.length};
  };
  if(!rows.has(PACKAGE_FIRMWARE)||!rows.has(PACKAGE_SETTINGS))throw Error('This is not a KSE Touch package: it has no TX16S MK3 firmware or RF2 settings.');
  const files=[];
  for(const name of rows.keys()){
    if(!name.startsWith('SD-CARD/'))continue;
    const path=name.slice('SD-CARD/'.length);
    if(/^(RADIO|MODELS)\//i.test(path)||/\.luac$/i.test(path)||(/(^|\/)PREFS\//i.test(path)&&!/\/README\.txt$/i.test(path)))
      throw Error('This package would overwrite radio, model or preference files ('+path+'). It is not a KSE Touch release package.');
    files.push({path,...entry(name)});
  }
  if(!files.length)throw Error('This is not a KSE Touch package: it has no SD card files.');
  for(const name of entries.keys())if(name.startsWith('EdgeTXKSE/SD-CARD/')&&!name.endsWith('/')&&!rows.has(name.slice('EdgeTXKSE/'.length)))
    throw Error('Package file is not in SHA256SUMS.txt: '+name);
  return {files,firmware:entry(PACKAGE_FIRMWARE),settings:{path:'SCRIPTS/RF2/settings.lua',...entry(PACKAGE_SETTINGS)}};
}
export async function loadPackage(blob,pinned,{progress=()=>{},cancel=()=>false,parseFirmware}={}){
  if(cancel())throw Error('Release check cancelled. Radio unchanged.');
  if(blob.size>160*1024*1024)throw Error('This file is too large to be a KSE Touch package.');
  const zipHash=await sha256(await blob.arrayBuffer());
  if(pinned&&blob.size===pinned.zip.size&&zipHash===pinned.zip.sha256)
    return {manifest:pinned,files:await loadRelease(blob,pinned,progress,cancel),published:true};
  let zip;
  try{zip=await ReleaseZip.parse(blob);}catch(error){throw Error('This is not a KSE Touch package ('+error.message+'). Choose EdgeTXKSE.zip from a KSE Touch release.');}
  const listed=zip.entries.get('EdgeTXKSE/SHA256SUMS.txt');
  if(!listed||listed.length>1024*1024)throw Error('This is not a KSE Touch package: SHA256SUMS.txt is missing.');
  const sums=utf8.decode(await zip.read('EdgeTXKSE/SHA256SUMS.txt',{size:listed.length,sha256:null}));
  const parts=packageManifest(sums,zip.entries);
  const all=[...parts.files,parts.settings,parts.firmware],loaded=new Map();
  for(let i=0;i<all.length;i++){
    if(cancel())throw Error('Release check cancelled. Radio unchanged.');
    const f=all[i];loaded.set(f.path||'@firmware',await zip.read(f.archive,f));progress(i+1,all.length,f.path||'Firmware');
  }
  if(!parseFirmware)throw Error('Firmware check unavailable');
  const identity=firmwareVersion(parseFirmware(loaded.get('@firmware')));
  if(!identity)throw Error('This package\'s firmware is not KSE Touch firmware for the TX16S MK3.');
  const name=identity.version?'KSE Touch '+identity.version:'KSE Touch ('+identity.tag+')';
  const manifest={schema:1,id:'package-'+(identity.version||identity.tag)+'-'+zipHash.slice(0,8),
    label:name+' · checked against its own checksums',board:'tx16smk3',
    releaseURL:identity.version?'https://github.com/kylestacy2/KSE-Touch/releases':null,
    zip:{name:blob.name||'EdgeTXKSE.zip',sha256:zipHash,size:blob.size},
    ...parts,firmwareWriteEnabled:true,firmwareTag:identity.tag};
  return {manifest,files:loaded,published:false};
}

// Before ZIP digests were stored in journals, pinned installations only
// recorded the display ID. Retain the unambiguous hashes from the public
// release.json history.
const legacyPins=new Map([
  ['v1.0.10-dev','37e5b7962e93a7117b4a15aac05b89b2a94250bd9bec1f1be0dab98d569fe297'],
  ['v1.0.9-dev','e770feab36d122dc5257a8a567a933cca4ef31f9fb4cd91e61cdd7b1d0446b2a'],
  ['v1.0.8-dev','46ea82df60264a99956c819656baef740880396780e452320a7f1aa3092a4cd5'],
  ['v1.0.7-dev','7d70f029d67d13621477eb8f7d1aec9b6bc06762564e5a1a9f3e92266968ab08'],
  ['v1.0.6-dev','152d370e4812904b797a28903711ccc095714446adb5b5360857df1ee28d12d5'],
  ['v1.0.5-dev','318e684861ccb5ea2eca7d464bd3c95c6cd1de98bb5fb3767225774a65294b9d'],
  ['v1.0.4-dev','e0d835f1078a86e6eae7dc16c2cc085b14b9e91d09518678a5e81f6c07d4e0d6'],
  ['v1.0.3-dev','11c5089b67153953572998e6d1546b1a34764ba79935d02a87b448a151b5e719'],
  ['v1.0.2-dev','bdc2822b45abacd822e1d4fe7a8a95929c4810b6fb2fd35277259dc6ff86ed40'],
  ['v1.0.1-dev','90aebc1a49e6cfab47be7ca11d5182b599857e3f8cce01b4b84e96de43985031'],
  ['v1.0.0-dev','a8c3398360f2c2ff36b89746d3819f4ac63bcac3388796ead2acdefa0af03de3'],
  ['trial-2026-11-25-ui-refresh','1af1551a9cba92e80873df4b6f5cb2db1045fdfa07d8f86e19dcc09e58e61dd5'],
  ['trial-2026-11-25-fixed-wing-wizard','2c51e59dae36d4dd4fdc17e9fdd85a94a147cc4b592a269e78188858a06e9ad5'],
  ['trial-2026-11-17-startup','a8aa49bb4abb64143a90dc4b37c8be8fd6cc770cbd5d6916fd14f1f5768f9296'],
  ['trial-2026-11-14-themes','04ca493f4c891b78320a4e3eabcb916580c0618d1047feda2a04d1b0f16ed535'],
  ['trial-2026-11-13-sys','cda7e6f581a1d0b66a3b87f8d2d61e74c6793353d86b53b3046e9f043e9c8b37'],
  ['trial-2026-11-13-usb','3bda301e63d4b91160270842e83d2f01f550ab406b49ae2931a84758f1ac39f8'],
  ['trial-2026-11-12-fixed-wing','b962f17fff1d04c996a04d9f76f0da2c64b1a29a8eac582a72ba5bdbb308f64e'],
  ['trial-2026-11-12','e7943ff2934151e35bf1ee1ce566ff353c9bdb6556b0674007731507bb20beb8'],
  ['trial-2026-11-11','c6972b06e7753b4487c7a85faa94f35f5888b1c3043fecc703739ccd17482147'],
  ['trial-2026-11-08','49aed9404f86783e12a5d2ba2ec9ffe544edd7185218cf36a050c6f6a4e14df8'],
  ['trial-2026-11-03','6f1ef82dbb05597676601be4fc88da633660d4dc6f804f253985ce97f380a54e'],
  ['trial-2026-11-02','b79605091e650280ab9114b7cf6745fcfaeca37c6995963dae69b9753a369b9a'],
  ['trial-2026-10-31','f872e4f3c5fe0cefca2ecbb5159104546621e863a29da91076aa03429de62209'],
]);
// The label v1.0 was used for two different archives. The radio's layout
// editor is always managed and differs between these releases. Its planned
// hash (or existing hash when already current) identifies the intended ZIP.
const v1EditorHashes=new Map([
  ['ac5a59276b1953dc608d7a28b5008591332585a50f51a86f5a31c4bc139194ac','a5f95a7d07139c67fd4efeb8365597cf11eafa782b5811dafeaa24dab34aca0b'],
  ['0df305737539481be207e3e525c1a9e1b6bd75c5d32ff4807caabeb55ccee963','62be2db3c0ad1730dfa62547d5a988ec31205c49bd95104a07d5e4e0e4b38e51'],
]);
export function matchesJournalRelease(journal,manifest){
  if(journal?.schema!==1||typeof journal.release!=='string')return false;
  if(journal.firmwareAttempt?.sha256&&journal.firmwareAttempt.sha256!==manifest.firmware?.sha256)return false;
  const hash=manifest.zip?.sha256;
  if(Object.hasOwn(journal,'packageSha256')){
    // A change to the current pin can change the display ID in either
    // direction. The entire archive must still be byte-for-byte identical.
    return /^[a-f0-9]{64}$/.test(hash)&&hash===journal.packageSha256;
  }
  if(legacyPins.has(journal.release))return legacyPins.get(journal.release)===hash;
  if(journal.release==='v1.0'){
    if(!v1EditorHashes.has(hash)||!Array.isArray(journal.operations))return false;
    const editor=/^WIDGETS\/KSETouch\/layoutEditor\.lua$/i;
    const op=journal.operations.find(item=>editor.test(item?.path));
    const existing=Object.keys(journal.before||{}).find(path=>editor.test(path));
    return (op?op.after:journal.before?.[existing]?.sha256)===v1EditorHashes.get(hash);
  }
  if(journal.release===manifest.id)return true;
  // An unpinned legacy package can later become the exact pinned release.
  // Only bridge that alias for a known digest, never by version/prefix alone.
  return legacyPins.get(manifest.id)===hash&&hash!==undefined&&manifest.id.startsWith('v')&&
    journal.release==='package-'+manifest.id.slice(1)+'-'+hash.slice(0,8);
}
