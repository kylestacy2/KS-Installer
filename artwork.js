import {sha256} from './zip.js';

const groups=['model-images','wallpapers','startup-screens'];
const check=(ok,message)=>{if(!ok)throw Error(message);};
const hash=/^[a-f0-9]{64}$/;
const filename=/^[^/\\\x00-\x1f\x7f:*?"<>|]+\.png$/i;
// EdgeTX includes the extension in the 14-byte bitmap field. LVGL uses
// 11 bits per dimension, even if the desktop preview accepts larger PNGs.
const radioName=name=>filename.test(name)&&!name.startsWith('.')&&new TextEncoder().encode(name).length<=14;
const fitsRadio=item=>[item.width,item.height].every(n=>Number.isInteger(n)&&n>0&&n<=2047);
const MAX_FILE=16*1024*1024,MAX_TOTAL=128*1024*1024;

// Fresh installs use the M7R. Resuming an older backup must reproduce its
// original plan, even for releases that predate an outline in the ZIP.
export const modelDefault=Object.freeze({
  path:'IMAGES/default.png',size:8504,
  sha256:'82d6691e754350d3f63db1b21d0ffa9260447843e67aae8ae1626adf93d5ce25'
});
const legacyDefault=Object.freeze({
  path:'IMAGES/default.png',size:5963,
  sha256:'f1a468a688d11c598778151352c0e8a3717016a747343913d06e616c48360868'
});
const defaults=[modelDefault,legacyDefault];
const widgetPath='WIDGETS/KSETouch/default.png';
const oldWidget={size:23142,sha256:'d209edb87d976fd88e304d51698fc01e76e2fd46b54afa7587446e8024f2bcc0'};
const sameImage=(file,image)=>file.size===image.size&&file.sha256===image.sha256;
const isPrimary=file=>file.path.toLowerCase()===modelDefault.path.toLowerCase();
const isWidget=file=>file.path.toLowerCase()===widgetPath.toLowerCase();
export function isModelDefault(file){
  return !!file&&(isPrimary(file)?defaults.some(d=>sameImage(file,d)):isWidget(file)&&sameImage(file,modelDefault));
}
export function withModelDefault(manifest,digest=modelDefault.sha256){
  const target=defaults.find(d=>d.sha256===digest);
  check(target,'This backup requires a different default.png. Use its original installer.');
  let files=manifest.files;
  const matches=files.filter(isPrimary);
  check(matches.length<=1,'Duplicate IMAGES/default.png in the release.');
  const [supplied]=matches;
  if(!supplied)files=[...files,target];
  else if(!sameImage(supplied,target)){
    check(sameImage(supplied,legacyDefault),'The release contains a different IMAGES/default.png. Check the release ZIP.');
    files=files.map(f=>f===supplied?target:f);
  }
  // Only upgrade the known fallback in old packages. Other widget assets
  // and the original plan of a resumed backup stay exactly as supplied.
  const widget=files.find(isWidget);
  if(target===modelDefault&&widget&&sameImage(widget,oldWidget)){
    files=files.map(f=>f===widget?{...target,path:widget.path}:f);
  }
  return files===manifest.files?manifest:{...manifest,files};
}
export async function loadModelDefault(manifest,files,digest=modelDefault.sha256){
  // The ZIP was verified separately. Only change the installer's working copy.
  const plan=withModelDefault(manifest,digest);
  if(plan===manifest)return;
  const target=plan.files.find(isPrimary);
  let bytes=files.get(target.path);
  if(bytes?.length!==target.size||await sha256(bytes)!==target.sha256){
    const url=digest===legacyDefault.sha256?'./default-legacy.png':'./default.png';
    const response=await fetch(url,{cache:'no-store'});
    check(response.ok,'Cannot load IMAGES/default.png. Reload the installer and retry.');
    bytes=new Uint8Array(await response.arrayBuffer());
    check(bytes.length===target.size&&await sha256(bytes)===target.sha256,
      'Installer image checksum failed for IMAGES/default.png. Reload the installer and retry.');
  }
  for(const f of plan.files)if(isModelDefault(f)&&f.sha256===digest)files.set(f.path,bytes);
}

export function validateArtwork(items){
  check(Array.isArray(items)&&items.length<=256,'Invalid artwork selection.');
  const paths=new Set(),ids=new Set();let size=0;
  for(const item of items){
    check(item&&typeof item.id==='string'&&item.id.length<=200&&!ids.has(item.id),'Invalid or duplicate artwork ID.');
    check(typeof item.path==='string'&&/^IMAGES\/(?:Wallpapers\/)?[^/]+\.png$/i.test(item.path),'Artwork can only install PNG files in IMAGES.');
    const name=item.path.split('/').at(-1);
    check(filename.test(name)&&!name.startsWith('.')&&name.length<=180&&!/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name),'Invalid artwork filename.');
    check(hash.test(item.sha256)&&Number.isSafeInteger(item.size)&&item.size>=33&&item.size<=MAX_FILE,'Invalid artwork checksum or size.');
    check(!paths.has(item.path.toLowerCase()),'Duplicate artwork destination.');
    size+=item.size;paths.add(item.path.toLowerCase());ids.add(item.id);
  }
  check(size<=MAX_TOTAL,'Choose fewer images (128 MB maximum).');
  return items;
}

export function validateCatalog(value){
  check(value?.schema===1&&Array.isArray(value.items)&&value.items.length<=256,'The artwork collection is unavailable or invalid.');
  const ids=new Set();
  for(const item of value.items){
    validateArtwork([item]);
    check(groups.includes(item.group)&&typeof item.title==='string'&&item.title.length>0&&item.title.length<=200&&!ids.has(item.id),'Invalid artwork collection entry.');
    check(item.id===item.group+'/'+item.file&&filename.test(item.file)&&!item.file.startsWith('.'),'Invalid artwork collection filename.');
    const model=item.group==='model-images',name=item.radioFile??item.file;
    check(model?typeof name==='string'&&radioName(name):item.radioFile===undefined,'Invalid radio image filename.');
    check(item.path===(model?'IMAGES/':'IMAGES/Wallpapers/')+name,'Invalid artwork destination.');
    check(fitsRadio(item),'Invalid image dimensions.');
    if(item.group!=='model-images')check(item.width===800&&item.height===480,'Wallpaper and startup images must be 800 × 480.');
    ids.add(item.id);
  }
  return value.items;
}

export const artworkURL=item=>item.radioFile?'./gallery/radio/'+encodeURIComponent(item.radioFile):'./gallery/'+item.group+'/'+encodeURIComponent(item.file);
export const artworkThumbnailURL=item=>'./gallery/tiles/'+item.group+'/'+encodeURIComponent(item.file.replace(/\.png$/i,'.webp'));
export const artworkIdentity=items=>JSON.stringify(validateArtwork(items).map(({id,path,size,sha256})=>({id,path,size,sha256})).sort((a,b)=>a.id.localeCompare(b.id)));

// Keep the release manifest untouched. A gallery image with different bytes at
// a release-owned name gets a separate destination; it cannot replace a pin.
export function alternatePath(item,legacy=false){
  const folder=item.path.slice(0,item.path.lastIndexOf('/')+1);
  return folder+(item.group==='model-images'&&!legacy?'K'+item.sha256.slice(0,9):'KSE-'+item.sha256.slice(0,16))+'.png';
}

// Reuse the gallery's original content-based name across installs. Leave
// room for a counter within the 14-byte EdgeTX model bitmap field.
export function* alternatePaths(item){
  // Model Image excludes legacy root startup screens by the "splash" prefix.
  const first=/^images\/splash[^/]*\.png$/i.test(item.path)
    ?item.path.slice(0,item.path.indexOf('/')+1)+'splash'+item.sha256.slice(0,4)+'.png'
    :alternatePath(item);
  yield first;
  for(let n=1;n<=99;n++){
    const path=first.slice(0,-6)+String(n).padStart(2,'0')+'.png';
    if(path!==first)yield path;
  }
}

export function selectArtwork(manifest,items){
  return destinations(manifest,items,false);
}
function destinations(manifest,items,legacy){

  const used=new Map(manifest.files.map(f=>[f.path.toLowerCase(),f.sha256])),selected=new Map(),result=[];
  for(const item of [...items].sort((a,b)=>a.id.localeCompare(b.id))){
    let path=item.path;
    if(used.has(path.toLowerCase())&&used.get(path.toLowerCase())!==item.sha256){
      path=alternatePath(item,legacy);
    }
    check(!used.has(path.toLowerCase())||used.get(path.toLowerCase())===item.sha256,'Conflicting artwork destination.');
    if(selected.has(path.toLowerCase()))continue; // Identical wallpaper/startup duplicates.
    result.push({...item,path});selected.set(path.toLowerCase(),item.sha256);used.set(path.toLowerCase(),item.sha256);
  }
  return validateArtwork(result);
}

// Only saved installation plans may refer to these retired models. Both PNGs
// fit on the radio unchanged, so each hash covers both historical filenames.
// No artwork bytes or download links are included in this recovery table.
const retiredModels=[
  ['Ultimate Nitro2.png','ultnitro2.png',480,272,49128,'2a53538b1dc2e76bf9c432fbd15722880f378991a9e0f42bfe3422d9f311b6fe'],
  ['Whiplash 730E #1.png','whip730e1.png',376,178,41792,'e7d1ebdd6e4c86b5630419c42f3ebeb47824f5aebee6706b5b32a87f238ed04a']
].map(([file,radioFile,width,height,size,sha256])=>({
  id:'model-images/'+file,group:'model-images',title:file.slice(0,-4),file,radioFile,
  path:'IMAGES/'+radioFile,width,height,size,sha256,recoveryOnly:true,
  original:Object.freeze({width,height,size,sha256})
}));

// Restore identities from trusted metadata only. Old installations used
// the original model PNG and full filename. Never use the backup as a source
// of permitted destinations, and never install the oversize legacy images.
export function recoverArtwork(manifest,catalog,saved){
  const identity=artworkIdentity(saved);
  const ids=new Set(saved.map(item=>item.id));
  const items=catalog.filter(item=>ids.has(item.id));
  for(const item of retiredModels){
    if(ids.has(item.id)&&!items.some(entry=>entry.id===item.id))items.push(item);
  }
  const current=selectArtwork(manifest,items);
  if(artworkIdentity(current)===identity)return current;
  // The previous short-name gallery copied originals up to LVGL's 11-bit
  // limit. Recover that complete generation using trusted catalog metadata.
  // An interrupted SD copy must fetch the original PNG and verify its hash.
  const previous=selectArtwork(manifest,items.map(item=>{
    const original=item.original;
    if(!item.radioFile||!original||!fitsRadio(original)||
       (original.width<=800&&original.height<=480))return item;
    return {...item,radioFile:undefined,sha256:original.sha256,size:original.size,
      width:original.width,height:original.height};
  }));
  if(artworkIdentity(previous)===identity)return previous;
  const old=destinations(manifest,items.map(item=>{
    if(!item.radioFile||!item.original)return item;
    return {...item,path:'IMAGES/'+item.file,sha256:item.original.sha256,size:item.original.size};
  }),true);
  if(artworkIdentity(old)===identity)return old;
  throw Error('This backup uses artwork that differs from the current collection. Keep your backup and use the original collection to resume.');
}

export async function loadCatalog(fetcher=fetch){
  const response=await fetcher('./gallery/catalog.json',{cache:'no-store'});
  check(response.ok,'Cannot load the artwork collection. Retry or continue without images.');
  return validateCatalog(await response.json());
}

export async function loadArtwork(items,{fetcher=fetch,cancel=()=>false,progress=()=>{},releaseFiles}={}){
  validateArtwork(items);const files=new Map();
  const checkCancelled=()=>check(!cancel(),'Artwork download cancelled. No radio files changed.');
  const retired=items.find(item=>item.recoveryOnly&&!releaseFiles?.get(item.path));
  if(retired){
    checkCancelled();
    throw Error('This backup includes a retired image ('+retired.file+'). Keep your backup. Use the original installer to resume or start a fresh installation with a new backup folder.');
  }
  async function download(item){
    checkCancelled();
    check(fitsRadio(item),'Invalid image dimensions.');
    if(item.group==='model-images')check(radioName(item.path.split('/').at(-1)),'Invalid radio image filename.');
    // selectArtwork remaps conflicting release names. An exact match in
    // the verified ZIP still goes through every size, hash and PNG check.
    let bytes=releaseFiles?.get(item.path);
    if(!bytes){
      const response=await fetcher(artworkURL(item),{cache:'no-store'});
      if(!response.ok){
        // A fetch can resolve at the headers while the error body is still arriving.
        await response.body?.cancel();
        throw Error('Cannot download '+item.title+'. Retry or clear your artwork selection.');
      }
      bytes=new Uint8Array(await response.arrayBuffer());
    }
    check(bytes.length===item.size&&await sha256(bytes)===item.sha256,'Artwork checksum mismatch: '+item.title+'. Reload the collection and try again.');
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    check([137,80,78,71,13,10,26,10].every((n,j)=>bytes[j]===n)&&view.getUint32(8)===13&&view.getUint32(12)===0x49484452&&view.getUint32(16)===item.width&&view.getUint32(20)===item.height,'Invalid PNG image: '+item.title);
    return bytes;
  }
  // Drain every in-flight download before returning control, even on failure.
  // Keep progress and the resulting map in selection order.
  const width=4;
  for(let start=0;start<items.length;start+=width){
    const batch=items.slice(start,start+width);
    const results=await Promise.allSettled(batch.map(download));
    for(let i=0;i<results.length;i++){
      const result=results[i];
      if(result.status==='rejected')throw result.reason;
      checkCancelled();
      const {path}=batch[i];
      files.set(path,result.value);progress(start+i+1,items.length,path);
    }
  }
  checkCancelled();
  return files;
}
