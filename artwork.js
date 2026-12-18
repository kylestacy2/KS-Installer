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

// Required SD resource. Older release ZIPs predate the shared model picture.
// Keep the original release manifest, ZIP identity and optional selection intact.
export const modelDefault=Object.freeze({
  path:'IMAGES/default.png',size:5963,
  sha256:'f1a468a688d11c598778151352c0e8a3717016a747343913d06e616c48360868'
});
export function withModelDefault(manifest){
  const supplied=manifest.files.find(f=>f.path.toLowerCase()===modelDefault.path.toLowerCase());
  if(!supplied)return {...manifest,files:[...manifest.files,modelDefault]};
  check(supplied.size===modelDefault.size&&supplied.sha256===modelDefault.sha256,
    'The release contains a different IMAGES/default.png. Check the release ZIP.');
  return manifest;
}
export async function loadModelDefault(manifest,files){
  // An included image has already passed the package checks. A missing one
  // is served locally alongside the installer, independently of the gallery.
  if(withModelDefault(manifest)===manifest||files.has(modelDefault.path))return;
  const response=await fetch('./default.png',{cache:'no-store'});
  check(response.ok,'Cannot load IMAGES/default.png. Reload the installer and retry.');
  const bytes=new Uint8Array(await response.arrayBuffer());
  check(bytes.length===modelDefault.size&&await sha256(bytes)===modelDefault.sha256,
    'Installer image checksum failed for IMAGES/default.png. Reload the installer and retry.');
  files.set(modelDefault.path,bytes);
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

// Restore identities from the trusted catalog only. Old installations used
// the original model PNG and full filename. Never use the backup as a source
// of permitted destinations, and never install the oversize legacy images.
export function recoverArtwork(manifest,catalog,saved){
  const identity=artworkIdentity(saved);
  const ids=new Set(saved.map(item=>item.id));
  const items=catalog.filter(item=>ids.has(item.id));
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

export async function loadArtwork(items,{fetcher=fetch,cancel=()=>false,progress=()=>{}}={}){
  validateArtwork(items);const files=new Map();
  for(let i=0;i<items.length;i++){
    const item=items[i];check(!cancel(),'Artwork download cancelled. No radio files changed.');
    check(fitsRadio(item),'Invalid image dimensions.');
    if(item.group==='model-images')check(radioName(item.path.split('/').at(-1)),'Invalid radio image filename.');
    const response=await fetcher(artworkURL(item),{cache:'no-store'});
    check(response.ok,'Cannot download '+item.title+'. Retry or clear your artwork selection.');
    const bytes=new Uint8Array(await response.arrayBuffer());
    check(bytes.length===item.size&&await sha256(bytes)===item.sha256,'Artwork checksum mismatch: '+item.title+'. Reload the collection and try again.');
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    check([137,80,78,71,13,10,26,10].every((n,j)=>bytes[j]===n)&&view.getUint32(8)===13&&view.getUint32(12)===0x49484452&&view.getUint32(16)===item.width&&view.getUint32(20)===item.height,'Invalid PNG image: '+item.title);
    files.set(item.path,bytes);progress(i+1,items.length,item.path);
  }
  check(!cancel(),'Artwork download cancelled. No radio files changed.');
  return files;
}
