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
