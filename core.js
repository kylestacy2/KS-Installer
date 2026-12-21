import {encode,utf8,sha256,safePath,matchesJournalRelease} from './zip.js';
import {createBackupZip,verifyBackupZip} from './backup-zip.js';
import {validateArtwork,artworkIdentity,modelDefault,isModelDefault,alternatePaths} from './artwork.js';
export const JOURNAL='installation.json';
const INSTALL_PLAN='installation-plan.json';
export const UF2_FILENAME='KSE.UF2';
export const FIRMWARE_PHASES=['firmware-copying','firmware-copied','firmware-check-required'];
// The private distributor additionally pairs the SD with a verified
// per-install UUID. Continue to honor that protection on journal recovery.
export const CARD_RECEIPT='.kse-install-id';
const receiptPattern=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const isReceipt=path=>path.toLowerCase()===CARD_RECEIPT;
async function readCardReceipt(sd,path=CARD_RECEIPT){
  if(!await sd.exists(path))return null;
  check((await sd.stat(path)).size<=36,'The installer receipt on the selected SD card is invalid.');
  return utf8.decode(await sd.read(path));
}
const ROOTS=['SCRIPTS/RF2/','WIDGETS/KSETouch/','WIDGETS/RfTool/'];
const protectedUser=p=>/^SCRIPTS\/RF2\/(PREFS\/|settings[^/]*\.(lua|luac)$|background_error\.log$)/i.test(p);
export const ownProgram=p=>ROOTS.some(r=>p.toLowerCase().startsWith(r.toLowerCase()))&&!protectedUser(p)&&/\.(lua|luac)$/i.test(p);
const legacy=p=>/^SCRIPTS\/TOOLS\/Flight Modifier\.(lua|luac)$/i.test(p);
const hasExistingElrs=before=>Object.keys(before).some(p=>/^SCRIPTS\/TOOLS\/[^/]*(elrs|expresslrs)[^/]*\.(lua|luac)$/i.test(p));
const preservedElrs=(path,hasElrs)=>hasElrs&&/elrs/i.test(path)&&/^SCRIPTS\/TOOLS\//i.test(path);
// Model artwork is personal data even when its name matches a release file.
const imageFile=path=>/^IMAGES\/(?:Wallpapers\/)?[^/]+\.png$/i.test(path);
const widgetPicture=path=>/^WIDGETS\/KSETouch\/(?:default1?|fixedwing)\.png$/i.test(path);
const preservedAsset=(path,existing)=>(/^(?:THEMES|IMAGES)\//i.test(path)||widgetPicture(path))&&existing.has(path.toLowerCase());
const check=(value,message)=>{if(!value)throw Error(message);};
const pathKey=path=>safePath(path).toLowerCase();
const pendingImage='SCRIPTS/IMGR/pending.txt';
// Include the handoff record and numbered recovery archives (001–999).
const imageRecovery=/^SCRIPTS\/IMGR\/(?:pending\.(?:txt|tmp)|selected\.tmp|keeping\.txt|keep(?!000)\d{3}\.(?:txt|tmp|img))$/i;
// IMGR1 records contain up to three "hex(from)|hex(to)|size,a,b" moves.
// A name that is currently absent can matter just as much as an existing
// image. Only compare basenames. Never open a path taken from the journal.
export async function checkModelImageWrites(sd,writes,names){
  const targets=writes.filter(op=>/^IMAGES\/[^/]+\.(png|bmp)$/i.test(op.path));
  if(!targets.length)return;
  const journal=names?names.find(p=>p.toLowerCase()===pendingImage.toLowerCase()):pendingImage;
  if(!journal||(!names&&!await sd.exists(journal)))return;
  // Match the on-radio read bound. Unknown records cannot identify a
  // conflicting image. Preserve them for the radio without blocking unrelated work.
  const {size}=await sd.stat(journal);
  if(size>4096)return;
  const bytes=await sd.read(journal);
  check(bytes.length===size,'Model Image recovery record changed. Check the card again.');
  const lines=new TextDecoder().decode(bytes).split('\n');
  if(lines[0]!=='IMGR1')return;
  const reserved=new Set();
  for(const line of lines.slice(3,6)){
    const move=/^([a-f\d]+)\|([a-f\d]+)\|\d+,\d+,\d+$/i.exec(line);
    if(!move)continue;
    for(const hex of [move[1],move[2]]){
      if(hex.length>240||hex.length%2)continue;
      const name=new TextDecoder().decode(Uint8Array.from(hex.match(/../g),pair=>parseInt(pair,16)));
      if(name!=='.imgr.png')reserved.add('images/'+name.toLowerCase());
    }
  }
  const conflicts=targets.filter(op=>reserved.has(op.path.toLowerCase())).map(op=>'/'+op.path);
  check(!conflicts.length,'Model Image has an unfinished save involving '+conflicts.join(', ')+
    '. Deselect the conflicting images in KS Installer or finish recovery in Tools → Model Image on the radio. Keep pending.txt and the images.');
}
// Keep the release/catalog identity unchanged. Derive copy paths from trusted
// hashes and the original inventory, including on resume. A journal cannot
// supply a new download name or redirect the bytes to a different folder.
function imageCopies(files,before,existing){
  const reserved=new Set(files.map(f=>pathKey(f.path))),used=new Map(),copies=[];
  for(const f of files){
    if(!imageFile(f.path))continue;
    const source=existing.get(pathKey(f.path));
    if(!source||before[source].sha256===f.sha256)continue;
    const group=/^IMAGES\/[^/]+$/i.test(source)?'model-images':'wallpapers';
    let path;
    for(const candidate of alternatePaths({path:source,sha256:f.sha256,group})){
      const key=pathKey(candidate);
      if(reserved.has(key))continue;
      const other=used.get(key);
      if(other){
        if(other.sha256===f.sha256){path=other.path;break;}
        continue;
      }
      const found=existing.get(key);
      if(!found)path??=candidate;
      else if(before[found].sha256===f.sha256){path=found;break;}
    }
    check(path,'No free alternate name for /'+source+'. Existing images were kept.');
    used.set(pathKey(path),{path,sha256:f.sha256});
    copies.push({source,path,existing:existing.has(pathKey(path))});
  }
  return copies;
}
function checkPreservedFile(path,size){
  check(size!==0,'Empty file at '+path+'. Keep a copy and restore the original before retrying. For an interrupted first install with no previous settings or artwork, move just that empty file off the SD card and scan again.');
}
function preservedFiles(manifest,existing){
  const paths=[];
  for(const f of manifest.files){
    const key=pathKey(f.path);
    if(preservedAsset(f.path,existing)&&f.size!==0)paths.push(existing.get(key));
  }
  const settings=existing.get(pathKey(manifest.settings.path));
  if(settings)paths.push(settings);
  return paths;
}
function pathIndex(paths){
  const index=new Map();
  for(const path of paths){const key=pathKey(path);check(!index.has(key),'Ambiguous SD filename: '+path+' conflicts with '+index.get(key));index.set(key,path);}
  return index;
}
function checkFileList(names,expectedNames){
  // FAT paths are case-insensitive but retain their existing spelling. Keep the
  // real paths for reads/backups; normalize only identity, never file contents.
  const actual=pathIndex(names),expected=pathIndex(expectedNames);
  const missing=[...expected].filter(([key])=>!actual.has(key)).map(([,path])=>path).sort();
  const unexpected=[...actual].filter(([key])=>!expected.has(key)).map(([,path])=>path).sort();
  if(missing.length||unexpected.length){
    const describe=(label,paths)=>paths.length?label+' ('+paths.length+'): '+paths.slice(0,8).map(p=>JSON.stringify(p)).join(', ')+(paths.length>8?' … (full list in activity report)':'')+'. ':'';
    const error=Error('The SD file list changed. '+describe('Missing',missing)+describe('Unexpected',unexpected)+'Check these files and scan again before installing.');
    error.fileListDiff={missing,unexpected};throw error;
  }
  return expected;
}
function installationError(error,suffix){
  const result=Error(error.message+suffix);
  if(error.fileListDiff)result.fileListDiff=error.fileListDiff;
  return result;
}
const restartRadio='Wait for any writing to finish. Eject the radio drives, unplug USB, turn the radio off, enter bootloader mode again, reconnect USB and reselect both drives.';
export async function readOptional(fs,path){return await fs.exists(path)?fs.read(path):null;}
export function parseUF2(bytes,{installer=false}={}){
  check(bytes.length>=512&&bytes.length%512===0&&bytes.length<=32*1024*1024,'Invalid UF2 length');
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),blocks=new Map(),ids=new Set(),count=bytes.length/512;
  for(let p=0;p<bytes.length;p+=512){
    check(v.getUint32(p,true)===0x0a324655&&v.getUint32(p+4,true)===0x9e5d5157&&v.getUint32(p+508,true)===0x0ab16f30,'Invalid UF2 block');
    const flags=v.getUint32(p+8,true),address=v.getUint32(p+12,true),size=v.getUint32(p+16,true),index=v.getUint32(p+20,true),total=v.getUint32(p+24,true);
    check(total===count&&index<count&&!ids.has(index)&&!blocks.has(address),'UF2 has duplicate or missing blocks');ids.add(index);
    const metadata=address===0x2001fffc;
    check(metadata?size===4:size===256&&address%256===0,'Invalid UF2 payload');
    check(metadata||(address>=0x08000000&&address<0x08010000)||(address>=0x90000000&&address<0x91000000),'UF2 address outside this radio');
    if(installer){
      check(!(flags&~0xa001),'Unsupported UF2 flags');
      check(address>=0x90000000?!(flags&1):!!(flags&1),'Firmware must preserve the existing bootloader');
    }
    blocks.set(address,{flags,data:bytes.slice(p+32,p+32+size)});
  }
  for(let a=0x08000000;a<0x08010000;a+=256)check(blocks.has(a),'UF2 bootloader region is incomplete');
  check(blocks.has(0x90000000),'UF2 application is missing');return blocks;
}
// The EdgeTX version header lives in the first 1024 application bytes.
// Follow its application blocks, never the (deliberately preserved) bootloader.
const binaryText=new TextDecoder();
function applicationVersion(blocks){
  const addresses=[...blocks.keys()].filter(a=>a>=0x90000000).sort((a,b)=>a-b);
  const header=new Uint8Array(1024);
  for(const a of addresses.slice(0,4))if(a<0x90000400)header.set(blocks.get(a).data,a-0x90000000);
  // KSE tags: 2.12.1-KS, 2.12.1-KS-Full-<build> and 2.12.1-KSE-Touch-<version>.
  const match=binaryText.decode(header).match(/edgetx-tx16smk3-(\d+)\.(\d+)\.(\d+)(-KS[A-Za-z0-9.-]*)? ?\(/);
  if(!match?.[4])return null;
  const app=new Uint8Array(addresses.length*256);
  let offset=0;
  for(const a of addresses){app.set(blocks.get(a).data,offset);offset+=256;}
  const version=match[1]+'.'+match[2]+'.'+match[3]+match[4];
  const text=binaryText.decode(app);
  const marker='\0VERS\x1f\x1b: '+version+' ';
  const position=text.indexOf(marker);
  const stamp=position<0?null:text.slice(Math.max(0,position-45),position)
    .match(/TIME\x1f\x1b: (\d{2}:\d{2}:\d{2})\0DATE\x1f\x1b: (\d{4}-\d{2}-\d{2})$/);
  return {version,parts:match.slice(1,4).map(Number),built:stamp?stamp[2]+'T'+stamp[1]:null};
}
function checkFirmwareOrder(current,target){
  const installed=parseUF2(current),next=parseUF2(target,{installer:true});
  const from=applicationVersion(installed);
  if(!from)return; // Stock or no readable KSE version. Allow a normal install/recovery.
  const to=applicationVersion(next);
  const a=[...installed].filter(([address])=>address>=0x90000000);
  if(a.length===[...next.keys()].filter(address=>address>=0x90000000).length &&
     a.every(([address,block])=>next.has(address)&&equal(block.data,next.get(address).data)))return;
  check(to&&from.built&&to.built,'Cannot compare the installed KSE firmware with this release. Use a verified newer release.');
  const differentPart=from.parts.findIndex((value,index)=>value!==to.parts[index]);
  check(differentPart>=0||from.built!==to.built,
    'These KSE firmware images have identical version stamps but different application data. Use a release with a newer build stamp.');
  const newer=differentPart>=0?to.parts[differentPart]>from.parts[differentPart]:to.built>from.built;
  check(newer,'This release is not newer than the installed KSE firmware ('+from.version+', '+from.built+'). Use a newer release to update.');
}
const equal=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
// A UF2 volume can flash blocks before close() returns. Abort only releases the
// browser stream; it cannot undo a partial flash. Never retry automatically.
export async function transferUF2(openWriter,bytes,progress=()=>{},transfer={}){
  parseUF2(bytes,{installer:true});
  transfer.stage='open';
  transfer.bytesAccepted=0;
  const stream=await openWriter();
  try{
    transfer.stage='write';
    for(let offset=0;offset<bytes.length;offset+=65536){
      const chunk=bytes.subarray(offset,offset+65536);await stream.write(chunk);
      // Accepted by the browser stream. Only CURRENT.UF2 proves what flashed.
      transfer.bytesAccepted=offset+chunk.length;
      progress(transfer.bytesAccepted,bytes.length,UF2_FILENAME);
    }
    transfer.stage='close';
    await stream.close();
  }catch(error){
    try{await stream.abort();}catch{ /* Preserve the original transfer error. */ }
    throw error;
  }
}
const transferSteps={
  'record-before':'saving the backup record before copying firmware',
  'handle':'creating KSE.UF2 on EDGETX_UF2',
  'open':'opening KSE.UF2 for writing',
  'write':'writing KSE.UF2',
  'close':'closing KSE.UF2',
  'record-after':'saving the backup record after the firmware stream closed'
};
function transferFailure(attempt){
  const stage=transferSteps[attempt.failedAt];
  const reason=attempt.error.replace(/[.\s]+$/,'');
  const detail=['handle','open','record-before'].includes(attempt.failedAt)
    ? 'The installer did not send firmware data.'
    : 'The browser accepted '+attempt.bytesAccepted+' of '+attempt.totalBytes+' bytes. The radio still needs verification.';
  return Error('Firmware copy is not verified. Failed while '+stage+' ('+attempt.errorName+'). '+reason+'. '+detail+' '+restartRadio+' Confirm the restart and run the final check in step 05. No automatic retry or SD rollback was performed.');
}
export function verifyFirmware(current,previous,target){
  const actual=parseUF2(current),before=parseUF2(previous),expected=parseUF2(target,{installer:true});
  for(let address=0x08000000;address<0x08010000;address+=256)check(equal(actual.get(address).data,before.get(address).data),'Bootloader differs from the original. Stop and check that you reconnected the same radio.');
  let app=0;
  for(const [address,block]of expected){
    if(address>=0x90000000){
      if(!actual.has(address)||!equal(actual.get(address).data,block.data))firmwareMismatch(current,previous,'Installed firmware differs.');
      app++;
    }
  }
  if([...actual.keys()].filter(a=>a>=0x90000000).length!==app)firmwareMismatch(current,previous,'Firmware readback size differs.');
  return {applicationBlocks:app,preservedBootloaderBlocks:256};
}
function firmwareMismatch(current,previous,reason){
  // A mismatch alone cannot distinguish an untouched radio from a partial flash.
  if(equal(current,previous)){
    const error=Error(reason+' CURRENT.UF2 exactly matches the original firmware. The SD files passed verification. Keep this tab open.');
    error.code='FIRMWARE_UNCHANGED';
    throw error;
  }
  throw Error(reason+' CURRENT.UF2 matches neither the original nor the release. The write may be incomplete. Do not fly or retry the copy. Check the selected drives and verify again in bootloader mode.');
}
export async function readRadioSettings(sd){
  const radio=await sd.read('RADIO/radio.yml');
  check(/^board:\s*["']?tx16smk3["']?\s*$/im.test(utf8.decode(radio)),'Select the root of an existing MK3 radio SD card.');
  return radio;
}
export async function identify(sd,boot,{cancel,onStage,useReceipt=false}={}){
  const info=await boot.read('INFO_UF2.TXT');
  check(/^Board-ID:\s*tx16smk3\s*$/im.test(utf8.decode(info)),'Select the TX16S MK3 / MK3 MAX bootloader drive.');
  const radio=await readRadioSettings(sd);
  onStage?.('Listing SD files');
  let names=await sd.list({cancel});
  check(!cancel?.(),'Cancelled before completing the scan.');
  check(names.some(p=>/^MODELS\/[^/]+\.yml$/i.test(p)),'This folder has no EdgeTX models. Choose the SD card root.');
  onStage?.('Reading and checking current firmware');
  const firmware=await boot.read('CURRENT.UF2');parseUF2(firmware);
  const receiptPath=useReceipt&&names.find(isReceipt);
  let cardReceipt=null;
  if(receiptPath){
    check((await sd.stat(receiptPath)).size===36,'The installer receipt on the selected SD card is invalid.');
    cardReceipt=utf8.decode(await sd.read(receiptPath));
    check(receiptPattern.test(cardReceipt),'The installer receipt on the selected SD card is invalid.');
    names=names.filter(p=>!isReceipt(p));
  }
  return {board:'tx16smk3',radioHash:await sha256(radio),firmwareHash:await sha256(firmware),
    firmware,info,names,cardReceipt,bootInfoHash:await sha256(info)};
}
// Fingerprint the same files at preview and immediately before writing.
// Untouched bulk media/logs only need their paths and sizes until backup.
// Include existing installer-named copies so a retry can reuse the exact
// bytes even if an earlier name has since become available.
const checkpointFile=(key,targets)=>!/^(?:images|sounds|logs)\//.test(key)||targets.has(key)||
  /^images\/(?:k[a-f0-9]{9}|splash[a-f0-9]{4}|wallpapers\/kse-[a-f0-9]{16})\.png$/.test(key);
async function fingerprint(fs,path){
  if(fs.fingerprint)return fs.fingerprint(path);
  const bytes=await fs.read(path);
  return {sha256:await sha256(bytes),size:bytes.length};
}
// Only read-only checks may overlap. Drain a failed batch before returning
// control to the installer (especially before any rollback or drive change).
async function checkFiles(items,inspect,accept,cancel,cancelMessage='Cancelled before completing the preview.'){
  const width=4;
  for(let start=0;start<items.length;start+=width){
    check(!cancel?.(),cancelMessage);
    const batch=items.slice(start,start+width);
    const results=await Promise.allSettled(batch.map(inspect));
    for(let i=0;i<results.length;i++){
      const result=results[i];
      if(result.status==='rejected')throw result.reason;
      check(!cancel?.(),cancelMessage);
      accept(batch[i],result.value,start+i+1);
    }
  }
  check(!cancel?.(),cancelMessage);
}
const verifyCancelled='Verification cancelled. Verify again before using the radio.';
export async function previewInventory(fs,manifest,{names,progress=()=>{},cancel=()=>false}={}){
  names=names||await fs.list({cancel});pathIndex(names);const result={},targets=new Set([...manifest.files.map(f=>pathKey(f.path)),pathKey(manifest.settings.path)]);let total=0;
  await checkFiles(names,async path=>{
    const key=pathKey(path),hash=checkpointFile(key,targets)||(key.endsWith('.luac')&&targets.has(key.slice(0,-1)));
    return hash?fingerprint(fs,path):{size:(await fs.stat(path)).size};
  },(path,entry,done)=>{
    const size=entry.size;
    check(Number.isSafeInteger(size)&&size>=0&&size<=256*1024*1024,'File exceeds the prototype backup limit (256 MB) or has an invalid size: '+path);
    total+=size;check(total<=32*1024**3,'Backup exceeds the 32 GB prototype limit.');
    result[path]=entry;progress(done,names.length,path);
  },cancel);
  return result;
}
export async function inventory(fs,progress=()=>{},cancel=()=>false){
  const names=await fs.list(),result={};let total=0;
  for(let i=0;i<names.length;i++){
    check(!cancel(),'Cancelled before completing the scan.');const path=safePath(names[i]);
    const bytes=await fs.read(path);total+=bytes.length;check(total<=32*1024**3,'Backup exceeds the 32 GB prototype limit.');
    result[path]={sha256:await sha256(bytes),size:bytes.length};progress(i+1,names.length,path);
  }
  return result;
}
export function buildPlan(manifest,before){
  const plan=[],notes=[];
  const existing=pathIndex(Object.keys(before));
  pathIndex([...manifest.files.map(f=>f.path),manifest.settings.path]);
  // An interrupted create can leave a zero-byte file even after the tab
  // closes. Its provenance is unknown. Never overwrite it or bless it as
  // preserved data just because its filename exists.
  for(const path of preservedFiles(manifest,existing))checkPreservedFile(path,before[path].size);
  const copies=imageCopies(manifest.files,before,existing);
  const hasElrs=hasExistingElrs(before);
  // The private distributor also supports older packages that omit this
  // independent tool and never opted in to removing the legacy copy.
  const removeLegacy=!manifest.download&&!manifest.useCardReceipt;
  const packagePaths=new Map(manifest.files.map(f=>[pathKey(f.path),f]));
  const add=(path,after)=>{path=existing.get(pathKey(path))||path;const prior=before[path]?.sha256||null;if(prior!==after)plan.push({path,before:prior,after,operation:after===null?'remove':prior?'update':'add'});};
  for(const f of manifest.files){
    check(!isReceipt(f.path)&&!/^RADIO\/|^MODELS\/|^flights-count/i.test(f.path),'Package contains protected radio files');
    check(!imageRecovery.test(f.path),'Package contains protected Model Image recovery files.');
    check(!protectedUser(f.path)||f.path==='SCRIPTS/RF2/PREFS/README.txt','Package contains personal preferences');
    if(preservedElrs(f.path,hasElrs)){notes.push('Your existing ExpressLRS tool will be kept.');continue;}
    if(preservedAsset(f.path,existing)){notes.push('Existing pictures and themes will be kept.');continue;}
    add(f.path,f.sha256);
  }
  for(const {source,path} of new Map(copies.map(c=>[pathKey(c.path),c])).values()){
    add(path,packagePaths.get(pathKey(source)).sha256);
  }
  const settings=Object.keys(before).some(p=>/^SCRIPTS\/RF2\/settings(?:_backup|_pending)?\.lua$/i.test(p));
  if(!settings)add(manifest.settings.path,manifest.settings.sha256);
  else if(!existing.has(pathKey(manifest.settings.path)))notes.push('RF2 recovery settings exist without settings.lua. Restore your settings before opening RF Lua; neutral defaults will not overwrite recovery data.');
  for(const p of Object.keys(before)){
    const key=pathKey(p),compiled=key.endsWith('.luac')&&packagePaths.has(key.slice(0,-1));
    const keepElrs=hasElrs&&/^SCRIPTS\/TOOLS\/.*(elrs|expresslrs)/i.test(p);
    // Keep preferences; remove only old executable program files in owned trees,
    // compiled companions for supplied tools, and the legacy Flight Modifier
    // only when the release no longer supplies it. Releases since 23 November
    // include a compatible Flight Modifier: removing it here deleted the file
    // (or, with an older copy, failed with "Duplicate install operation").
    if(!keepElrs&&((ownProgram(p)&&!packagePaths.has(key))||compiled||(removeLegacy&&legacy(p)&&!packagePaths.has(key))))add(p,null);
    if(/^SCRIPTS\/RF2\/settings(?:_backup|_pending)?\.luac$/i.test(p))add(p,null);
  }
  const keys=new Set();for(const op of plan){const key=pathKey(op.path);check(!keys.has(key),'Duplicate install operation');keys.add(key);}
  plan.sort((a,b)=>a.path.localeCompare(b.path));
  if(copies.some(c=>pathKey(c.source)===pathKey(modelDefault.path)))notes.push('Your /IMAGES/default.png stays active. The KSE outline has a separate filename.');
  return {operations:plan,notes:[...new Set(notes)],imageCopies:copies};
}
export async function verifyInventory(fs,expected,progress=()=>{},include=()=>true,useReceipt=false,plannedWrites){
  const reader=fs.readPass?.()??fs;
  const names=(await reader.list()).filter(p=>!useReceipt||!isReceipt(p));
  // Use the fresh listing so a save started since preview can be named.
  if(plannedWrites)await checkModelImageWrites(reader,plannedWrites,names);
  const index=checkFileList(names,Object.keys(expected));
  const selected=names.filter(include);
  await checkFiles(selected,p=>fingerprint(reader,p),(p,entry,done)=>{
    check(entry.sha256===expected[index.get(pathKey(p))].sha256,'File changed or failed verification: '+p);
    progress(done,selected.length,p);
  });
}
export function expectedAfter(before,operations){
  const after=structuredClone(before),index=pathIndex(Object.keys(before));
  for(const op of operations){const key=pathKey(op.path),path=index.get(key)||op.path;if(op.after===null){delete after[path];index.delete(key);}else{after[path]={sha256:op.after};index.set(key,path);}}
  return after;
}
export async function writeVerified(fs,path,bytes,onCreate){await fs.write(path,bytes,onCreate);check(await sha256(await fs.read(path))===await sha256(bytes),'Write verification failed: '+path);}
export async function loadJournal(backup){
  let saved=JSON.parse(utf8.decode(await backup.read(JOURNAL)));
  if(saved?.schema===2){
    // SD writes are strictly ordered. A count is sufficient to recover every
    // intended path from the immutable, verified plan, including a write
    // whose stream had not yet opened at the time of a disconnect.
    const {progress,digest}=saved;
    check(progress&&await sha256(encode(JSON.stringify(progress)))===digest,'Damaged installation progress record.');
    const plan=await backup.read(INSTALL_PLAN);
    check(await sha256(plan)===progress.planSha256,'Installation plan is missing or damaged.');
    saved=JSON.parse(utf8.decode(plan));
    const {count,modified}=progress;
    check(saved.phase==='installing'&&Array.isArray(saved.operations)&&saved.touched?.length===0&&
      Number.isSafeInteger(count)&&count>=0&&count<=saved.operations.length,'Invalid installation progress.');
    saved.touched=saved.operations.slice(0,count).map(op=>op.path);
    if(modified!==undefined){
      check(Number.isSafeInteger(modified)&&count>0&&saved.operations[count-1].before===null,'Invalid interrupted file creation.');
      saved.creating={path:saved.touched.at(-1),modified};
    }
  }
  return saved;
}
export async function readJournal(backup,manifest){
  const saved=await loadJournal(backup);
  check(matchesJournalRelease(saved,manifest),'Backup belongs to another installer release. Select the original release ZIP.');
  return saved;
}
export class Installer {
  #unbackedJournal=null;
  #originalFirmware=null;
  #planSha256=null;
  #artwork=[];
  #releasePaths;
  #copySources=new Map();
  get backupSkipped(){return !!this.journal&&this.journal===this.#unbackedJournal;}
  constructor({manifest,files,sd,boot,backup,artwork=[],progress=()=>{},cancel=()=>false,status=()=>{}}){
    Object.assign(this,{manifest,files,sd,boot,backup,progress,cancel,status});this.busy=false;this.journal=null;
    this.#artwork=structuredClone(validateArtwork(artwork));
    // Gallery bytes never replace a different file pinned in the release.
    for(const item of this.#artwork){const pinned=manifest.files.find(f=>pathKey(f.path)===pathKey(item.path));check(!pinned||pinned.sha256===item.sha256,'Artwork conflicts with a release file.');}
    this.#releasePaths=new Map(this.installManifest.files.map(file=>[pathKey(file.path),file]));
    const settingsKey=pathKey(this.manifest.settings.path);
    if(!this.#releasePaths.has(settingsKey))this.#releasePaths.set(settingsKey,this.manifest.settings);
  }
  get useReceipt(){
    return !!(this.manifest.download||this.manifest.useCardReceipt||this.journal?.cardReceipt||Object.hasOwn(this.journal||{},'previousCardReceipt'));
  }
  get artwork(){return structuredClone(this.#artwork);}
  get installManifest(){
    const selected=new Set(this.#artwork.map(f=>pathKey(f.path)));
    return {...this.manifest,files:[...this.manifest.files.filter(f=>!selected.has(pathKey(f.path))),...this.#artwork]};
  }
  makePlan(before){return buildPlan(this.installManifest,before);}
  get imageCopies(){
    const j=this.journal;
    return j?.imagePolicy==='keep-both-v1'?imageCopies(this.installManifest.files,j.before,pathIndex(Object.keys(j.before))):[];
  }
  async lock(action){check(!this.busy,'An operation is already running.');this.busy=true;try{return await action();}finally{this.busy=false;}}
  async record(){
    // Opting out keeps only this tab's verification state, never a recovery file.
    if(this.backupSkipped)return;
    const j=this.journal;
    if(j.phase==='installing'){
      if(!this.#planSha256){
        check(!j.touched.length&&!j.creating,'Invalid initial installation progress.');
        const plan=encode(JSON.stringify(j));
        await writeVerified(this.backup,INSTALL_PLAN,plan);
        this.#planSha256=await sha256(plan);
      }
      const progress={planSha256:this.#planSha256,count:j.touched.length};
      if(j.creating)progress.modified=j.creating.modified;
      const digest=await sha256(encode(JSON.stringify(progress)));
      await writeVerified(this.backup,JOURNAL,encode(JSON.stringify({schema:2,phase:'installing',progress,digest})));
      return;
    }
    // A standalone schema 1 snapshot at phase boundaries keeps completed
    // backups compatible with the existing recovery and verification tools.
    await writeVerified(this.backup,JOURNAL,encode(JSON.stringify(j)));
  }
  async originalFirmware(){return this.backupSkipped?this.#originalFirmware:await this.backup.read('CURRENT.UF2');}
  checkpointIncludes(path,operations){
    const key=pathKey(path);
    if(checkpointFile(key,this.#releasePaths))return true;
    return operations?operations.has(key):(this.journal?.operations||[]).some(o=>pathKey(o.path)===key);
  }
  async checkpoint(expected,plannedWrites){
    // Pre-write checkpoints retain complete path-set checks. Untouched bulk
    // media/log contents are backed up but not compared again; nothing there is written
    // unless it is an explicit, checksummed release/operation target.
    const operations=new Set((this.journal?.operations||[]).map(op=>pathKey(op.path)));
    return verifyInventory(this.sd,expected,this.progress,p=>this.checkpointIncludes(p,operations),this.useReceipt,plannedWrites);
  }
  async scan({onStage}={}){return this.lock(async()=>{
    this.preview=this.before=this.plan=this.identity=this.journal=null;
    this.#unbackedJournal=this.#originalFirmware=null;
    const reader=this.sd.readPass?.()??this.sd;
    onStage?.('Identifying the radio');
    this.identity=await identify(reader,this.boot,{cancel:this.cancel,onStage,useReceipt:this.useReceipt});
    if(this.useReceipt)checkFirmwareOrder(this.identity.firmware,this.files.get('@firmware'));
    onStage?.('Checking SD file sizes and checksums');
    const preview=await previewInventory(reader,this.installManifest,{names:this.identity.names,progress:this.progress,cancel:this.cancel});
    const radioPath=Object.keys(preview).find(p=>p.toLowerCase()==='radio/radio.yml');
    check(preview[radioPath]?.sha256===this.identity.radioHash,'Radio settings changed during the preview. Scan again.');
    const plan=this.makePlan(preview);
    await checkModelImageWrites(reader,plan.operations,this.identity.names);
    // An incomplete fingerprint must never silently classify an existing target
    // as a new file or omit it from the recovery journal.
    for(const op of plan.operations)check(!preview[op.path]||/^[a-f0-9]{64}$/.test(preview[op.path].sha256),'Preview is missing an install-target checksum: '+op.path);
    this.preview=preview;this.plan=plan.operations;this.notes=plan.notes;
    const entries=Object.values(preview),deferred=entries.filter(f=>!f.sha256);
    return {operations:this.plan,notes:this.notes,imageCopies:plan.imageCopies,files:entries.length,bytes:entries.reduce((s,f)=>s+f.size,0),deferredFiles:deferred.length,deferredBytes:deferred.reduce((s,f)=>s+f.size,0)};
  });}
  newJournal(identity,before,operations){
    const journal={schema:1,release:this.manifest.id,artwork:this.artwork,created:new Date().toISOString(),
      board:identity.board,radioHash:identity.radioHash,firmwareHash:identity.firmwareHash,bootInfoHash:identity.bootInfoHash,
      before,operations,touched:[],firmwareWritten:false,imagePolicy:'keep-both-v1'};
    if(this.manifest.zip)journal.packageSha256=this.manifest.zip.sha256;
    const picture=this.releaseFile(modelDefault.path);
    if(isModelDefault(picture))journal.modelDefaultSha256=picture.sha256;
    if(this.useReceipt)journal.previousCardReceipt=identity.cardReceipt;
    return journal;
  }
  async skipBackup({confirmed=false}={}){return this.lock(async()=>{
    check(confirmed===true,'Confirm that you want to continue without a backup.');
    check(this.preview&&this.identity&&this.plan,'Scan the radio first.');
    check(!this.journal||this.journal.phase==='backup-incomplete','An installation is already prepared.');
    // Confirmation only records the user's choice in this tab. The scan
    // captured the original firmware and hashes. install() checks the live
    // drives against that snapshot before it opens a writer.
    const identity=this.identity,before=structuredClone(this.preview);
    check(JSON.stringify(this.makePlan(before).operations)===JSON.stringify(this.plan),'The install plan changed. Scan again before installing.');
    check(!this.cancel(),'Preparation cancelled. Radio unchanged.');
    this.before=before;
    this.journal=this.#unbackedJournal={...this.newJournal(identity,before,structuredClone(this.plan)),phase:'backup-skipped',backupSkipped:true};
    // A temporary firmware reference is needed to check the preserved bootloader.
    // It is never written to disk and cannot recover a closed-tab installation.
    this.#originalFirmware=identity.firmware;
    return this.journal;
  });}
  async createBackup(){return this.lock(async()=>{
    check(!this.backupSkipped,'Backup was skipped for this installation.');
    check(this.preview&&this.identity&&this.plan,'Scan the radio first.');check(this.backup,'Choose a backup folder.');
    check(!(await this.backup.list()).length,'Choose an empty backup folder.');
    this.before=this.journal=null;
    const reader=this.sd.readPass?.()??this.sd;
    const identity=await identify(reader,this.boot,{cancel:this.cancel,useReceipt:this.useReceipt});
    check(identity.radioHash===this.identity.radioHash&&identity.firmwareHash===this.identity.firmwareHash&&identity.bootInfoHash===this.identity.bootInfoHash&&identity.cardReceipt===this.identity.cardReceipt,'The selected radio changed. Scan again.');
    const names=Object.keys(this.preview),before={};
    checkFileList(identity.names,names);
    this.status('Backing up and checking every SD file…','This process can take 10–20 minutes, depending on how much data is on your radio’s SD card. Keep the radio connected while every file is backed up and checked.');
    await writeVerified(this.backup,'CURRENT.UF2',identity.firmware);await writeVerified(this.backup,'INFO_UF2.TXT',identity.info);
    for(let i=0;i<names.length;i++){
      check(!this.cancel(),'Backup cancelled. Radio unchanged. Choose a new empty backup folder to retry.');const p=names[i],bytes=await reader.read(p);
      const hash=await sha256(bytes),preview=this.preview[p];
      check(bytes.length===preview.size&&(!preview.sha256||hash===preview.sha256),'File changed since preview or during backup: '+p);
      before[p]={sha256:hash,size:bytes.length};
      // ZIP creation reopens and hashes every loose copy, then independently
      // verifies the closed ZIP. Avoid an extra duplicate local read here.
      await this.backup.write('SD/'+p,bytes);this.progress(i+1,names.length,p);
    }
    check(JSON.stringify(this.makePlan(before).operations)===JSON.stringify(this.plan),'The install plan changed. Scan again before installing.');
    this.before=before;
    check(await sha256(await this.boot.read('CURRENT.UF2'))===this.identity.firmwareHash,'Firmware changed during backup.');
    this.journal={...this.newJournal(identity,before,this.plan),phase:'backup-incomplete'};
    try{
      const entries=[{path:'CURRENT.UF2',size:identity.firmware.length,sha256:identity.firmwareHash},{path:'INFO_UF2.TXT',size:identity.info.length,sha256:await sha256(identity.info)},...names.map(p=>({path:'SD/'+p,...this.before[p]}))];
      const metadata={schema:1,created:this.journal.created,board:identity.board,plannedRelease:this.manifest.id,firmware:{file:'CURRENT.UF2',sha256:identity.firmwareHash,description:'Exact firmware read from the radio before installation; may be stock EdgeTX or KS.'},files:entries};
      const extras={
        'backup-info.json':encode(JSON.stringify(metadata,null,2)),
        'RESTORE.txt':encode('KSE Touch - original radio backup\n\nThis ZIP is a snapshot from BEFORE installation. CURRENT.UF2 is the firmware\nread from your radio, including stock/non-KS firmware if that was installed.\nSD/ contains your original SD files, including models and radio settings.\nSHA256SUMS.txt records checksums; backup-info.json identifies the snapshot.\n\nKeep the original backup folder too. Its installation.json recovery journal\ntracks later installation changes and is intentionally outside this ZIP.\nThe installer can use that folder to recover interrupted SD installations.\n\nTo recover from this ZIP alone, extract it to your computer first. Use only\nwith the same radio. In USB bootloader mode, restore the contents of SD/ to\nthe SD card root and follow the radio/package firmware recovery instructions\nto restore CURRENT.UF2 to EDGETX_UF2. Restore firmware and SD files together.\nDo not delete unrelated files or format a drive as part of ZIP extraction.\nVerify copied files, eject both drives, and check settings and controls on\nthe bench before flight. ZIP extraction does not install anything itself.\n\nKnown OS housekeeping files are excluded. The ZIP uses STORE (no compression)\nfor bounded processing; ZIP64 is used for large archives when needed.\n')
      };
      for(const [path,bytes]of Object.entries(extras)){await writeVerified(this.backup,path,bytes);entries.push({path,size:bytes.length,sha256:await sha256(bytes)});}
      const sums=encode(entries.map(e=>e.sha256+'  '+e.path).join('\n')+'\n');await writeVerified(this.backup,'SHA256SUMS.txt',sums);entries.push({path:'SHA256SUMS.txt',size:sums.length,sha256:await sha256(sums)});
      const path='KSE-radio-backup-'+this.journal.created.replace(/[:.]/g,'-')+'.zip';
      this.status('Creating and verifying your backup ZIP…','The full backup process can take 10–20 minutes, depending on how much data is on your radio’s SD card. Your backup ZIP is now being created and checked.');
      this.journal.archive=await createBackupZip(this.backup,path,entries,{created:this.journal.created,progress:this.progress,cancel:this.cancel});
      this.status('Checking settings and installation files…','The complete backup is verified. Checking the file list, programs and settings before installation.');
      await this.checkpoint(this.before);
      check(await sha256(await this.boot.read('CURRENT.UF2'))===this.identity.firmwareHash,'Firmware changed during ZIP creation.');
      check(!this.cancel(),'Backup cancelled. Radio unchanged.');this.journal.phase='backup-verified';await this.record();
    }catch(error){this.journal.phase='backup-incomplete';throw error;}return this.journal;
  });}
  releaseFile(path){
    return this.#releasePaths.get(pathKey(path))||this.#copySources.get(pathKey(path))||null;
  }
  allowed(op){
    const supplied=this.releaseFile(op.path);
    if(op.after!==null)return !!supplied&&op.after===supplied.sha256;
    return ownProgram(op.path)||legacy(op.path)||/^SCRIPTS\/RF2\/settings(?:_backup|_pending)?\.luac$/i.test(op.path)||(/\.luac$/i.test(op.path)&&this.manifest.files.some(f=>pathKey(f.path)===pathKey(op.path.slice(0,-1))));
  }
  async validateJournal({compareRadioSettings=true}={}){
    const j=this.journal;check(matchesJournalRelease(j,this.manifest)&&j.board==='tx16smk3','Backup belongs to another installer release.');
    check(artworkIdentity(j.artwork||[])===artworkIdentity(this.#artwork),'Load the same verified artwork selection as this backup before continuing.');
    check(!j.backupSkipped||this.backupSkipped,'An installation without a backup cannot be resumed from a saved journal.');
    check(Array.isArray(j.operations)&&Array.isArray(j.touched)&&j.before&&typeof j.before==='object','Invalid recovery journal');
    const before=pathIndex(Object.keys(j.before)),seen=new Set(),paths=new Set();
    this.#copySources=new Map(this.imageCopies.map(c=>[pathKey(c.path),this.#releasePaths.get(pathKey(c.source))]));
    for(const op of j.operations){const key=pathKey(op.path);check(!seen.has(key)&&this.allowed(op),'Journal contains an unrecognized file operation');seen.add(key);paths.add(op.path);check(op.before===(j.before[before.get(key)]?.sha256||null),'Backup journal mismatch');check(!op.before||before.get(key)===op.path,'Backup path spelling differs from the journal');}
    for(const [key,file] of this.#copySources){
      check(before.has(key)||seen.has(key),'Missing image copy from installation plan: '+file.path);
    }
    check(new Set(j.touched).size===j.touched.length&&j.touched.every(p=>paths.has(p)),'Invalid recovery list');
    check(await sha256(await this.originalFirmware())===j.firmwareHash,this.backupSkipped?'Original firmware reference is unavailable':'Firmware backup is damaged');
    const radio=await this.sd.read('RADIO/radio.yml');
    if(compareRadioSettings)check(await sha256(radio)===j.radioHash,this.backupSkipped?'This SD card does not match the preview.':'This SD card does not match the backup.');
    else check(/^board:\s*["']?tx16smk3["']?\s*$/im.test(utf8.decode(radio)),'Select the root of an existing MK3 radio SD card.');
    const info=await this.boot.read('INFO_UF2.TXT');
    check(/^Board-ID:\s*tx16smk3\s*$/im.test(utf8.decode(info)),'Wrong bootloader drive');
    if(j.bootInfoHash)check(await sha256(info)===j.bootInfoHash,'The bootloader drive differs from the one selected before installation.');
  }
  checkPreservedData(){
    const before=this.journal.before,existing=pathIndex(Object.keys(before));
    for(const path of preservedFiles(this.installManifest,existing))checkPreservedFile(path,before[path].size);
  }
  async validateCard(){
    const j=this.journal;
    if(j.cardReceipt){
      check(receiptPattern.test(j.cardReceipt)&&j.cardReceipt===await readCardReceipt(this.sd),
        'This SD card does not have the receipt for this installation. Reselect the original card.');
      return;
    }
    // A journal from before receipts can still be recovered. The radio may
    // rewrite settings on boot, so use the backed-up model files as a fallback.
    const models=Object.entries(j.before).filter(([path])=>/^MODELS\/[^/]+\.yml$/i.test(path));
    check(models.length,'The older backup has no model files to identify its SD card.');
    for(const [path, entry] of models){
      check(await this.sd.exists(path)&&await sha256(await this.sd.read(path))===entry.sha256,
        'This SD card differs from the older backup. Reselect the original card or use the full backup instructions.');
    }
  }
  async writeSD(path,bytes,creating){
    let cleanup;
    const onCreate=creating?async(modified,removeEmpty)=>{
      cleanup=removeEmpty;
      if(!isReceipt(path)){
        this.journal.creating={path,modified};
        await this.record();
      }
    }:undefined;
    try{await writeVerified(this.sd,path,bytes,onCreate);}
    catch(error){
      // BrowserFS refused the create after we recorded intent. Even identical
      // bytes belong to the card owner in this case, never to rollback.
      if(creating&&error.notCreated&&!cleanup&&this.journal.touched.at(-1)===path){
        this.journal.touched.pop();
        await this.record();
      }
      // A backed-up install uses the durable rollback checks below.
      if(this.backupSkipped&&cleanup)await cleanup().catch(()=>{});
      throw error;
    }
    delete this.journal.creating;
  }
  async install(){return this.lock(async()=>{
    check(this.journal?.phase==='backup-verified'||(this.backupSkipped&&this.journal.phase==='backup-skipped'),'Complete a verified backup or confirm skipping it first.');await this.validateJournal();
    // A pre-upgrade backup can still restore or verify a completed install.
    // Never begin an old overwrite plan, even if it had a verified backup.
    const prior=pathIndex(Object.keys(this.journal.before));
    check(!this.journal.operations.some(op=>preservedAsset(op.path,prior)),
      'This older plan would replace existing images or themes. Keep the backup and scan again with a new backup folder.');
    this.checkPreservedData();
    if(!this.backupSkipped)await verifyBackupZip(this.backup,this.journal.archive,{progress:this.progress,cancel:this.cancel});
    await this.checkpoint(this.journal.before,this.journal.operations);
    const original=await this.boot.read('CURRENT.UF2');
    check(await sha256(original)===this.journal.firmwareHash,this.backupSkipped?'Firmware changed since preview.':'Firmware changed since backup.');
    for(const op of this.journal.operations){
      if(op.before&&!this.backupSkipped)check(await sha256(await this.backup.read('SD/'+op.path))===op.before,'Backup is damaged: '+op.path);
      if(op.after){
        const source=this.releaseFile(op.path)?.path,bytes=this.files.get(source);
        check(bytes&&await sha256(bytes)===op.after,'Package changed: '+op.path);
        if(source===this.manifest.settings.path||/\.png$/i.test(source))check(bytes.length,'Empty release file: '+source);
      }
    }
    if(this.useReceipt){
      checkFirmwareOrder(original,this.files.get('@firmware'));
      const previous=await readCardReceipt(this.sd);
      check(previous===null||receiptPattern.test(previous),'The installer receipt on the selected SD card is invalid.');
      if(Object.hasOwn(this.journal,'previousCardReceipt'))check(previous===this.journal.previousCardReceipt,'The SD card differs from the one selected before installation.');
      this.journal.previousCardReceipt=previous;
      this.journal.cardReceipt=crypto.randomUUID();
    }
    check(!this.cancel(),'Installation cancelled before writing.');
    this.status('Installing and verifying SD files…','Firmware will copy automatically after the SD files pass verification. Keep the radio connected.');
    this.#planSha256=null;
    this.journal.phase='installing';await this.record();
    try{
      if(this.useReceipt){
        check(!this.cancel(),'Installation cancelled.');
        check(await readCardReceipt(this.sd)===this.journal.previousCardReceipt,'The SD card changed during installation.');
        await this.writeSD(CARD_RECEIPT,encode(this.journal.cardReceipt),this.journal.previousCardReceipt===null);
      }
      for(let i=0;i<this.journal.operations.length;i++){
        check(!this.cancel(),'Installation cancelled.');const op=this.journal.operations[i];
        if(op.before===null&&(imageFile(op.path)||widgetPicture(op.path))){
          check(!await this.sd.exists(op.path),'Image already exists. Scan again: '+op.path);
        }
        this.journal.touched.push(op.path);await this.record(); // Intent persisted before changing a radio file.
        if(op.after)await this.writeSD(op.path,this.files.get(this.releaseFile(op.path).path),op.before===null);
        else await this.sd.remove(op.path);
        this.progress(i+1,this.journal.operations.length,op.path);
      }
      await this.checkpoint(expectedAfter(this.journal.before,this.journal.operations));
      check(await sha256(await this.boot.read('CURRENT.UF2'))===this.journal.firmwareHash,'Firmware changed unexpectedly.');
      if(this.useReceipt)await this.validateCard();
      this.journal.phase='sd-verified';await this.record();return this.journal;
    }catch(error){
      if(error.fileListDiff)this.journal.fileListDiff=error.fileListDiff;
      if(this.backupSkipped){
        this.journal.phase='install-failed';this.journal.error=error.message;
        throw installationError(error,' Backup was skipped: previous SD files cannot be restored. Do not start the radio normally with an incomplete installation. Reconnect in bootloader mode and reload the installer to start a new installation.');
      }
      this.journal.error=error.message;try{await this.rollback();}catch(recovery){this.journal.phase='recovery-required';this.journal.recoveryError=recovery.message;await this.record().catch(()=>{});throw installationError(error,' Reconnect the same radio and use Restore SD files with this backup.');}
      throw installationError(error,' Previous SD files restored and verified; firmware was not written.');
    }
  });}
  async rollback(){
    check(!this.backupSkipped,'Backup was skipped. No backup is available to restore.');
    check(!this.journal?.firmwareAttempt&&!FIRMWARE_PHASES.includes(this.journal?.phase)&&!this.journal?.firmwareWritten,'Firmware copying has been attempted. '+restartRadio+' Verify first; use the full backup instructions to restore firmware and SD files together.');
    await this.validateJournal();const ops=new Map(this.journal.operations.map(o=>[o.path,o]));
    check(await sha256(await this.boot.read('CURRENT.UF2'))===this.journal.firmwareHash,'Firmware has changed. Restore firmware and SD files together using the full backup instructions.');
    // A completed journal must never take ownership of a later user edit.
    if(this.journal.phase==='restored')return this.journal;
    const currentReceipt=this.journal.cardReceipt?await readCardReceipt(this.sd):null;
    if(this.journal.cardReceipt){
      check(receiptPattern.test(this.journal.cardReceipt)&&
        (this.journal.previousCardReceipt===null||receiptPattern.test(this.journal.previousCardReceipt)),
        'Invalid SD card receipt in the recovery journal.');
      const receiptNotWritten=this.journal.touched.length===0&&
        (currentReceipt===this.journal.previousCardReceipt||
         (currentReceipt!==null&&this.journal.cardReceipt.startsWith(currentReceipt)));
      check(currentReceipt===this.journal.cardReceipt||receiptNotWritten,'The selected SD card differs from this recovery journal.');
    }
    if(this.useReceipt&&!this.journal.cardReceipt){
      // Legacy backups have no receipt. Establish provenance with every
      // untouched file before writing. Touched files are checked below.
      const touched=new Set(this.journal.touched.map(pathKey));
      const untouched=p=>!isReceipt(p)&&!touched.has(pathKey(p));
      const names=(await this.sd.list()).filter(untouched);
      const originals=checkFileList(names,Object.keys(this.journal.before).filter(untouched));
      for(const path of names)check(await sha256(await this.sd.read(path))===this.journal.before[originals.get(pathKey(path))].sha256,
        'This SD card differs from the older backup: '+path);
    }
    const currentHash=async path=>await this.sd.exists(path)?sha256(await this.sd.read(path)):null;
    // Only the interrupted creation at the end of this journal can own a
    // placeholder. Check it again immediately before removing it on retry.
    const placeholder=this.journal.creating;
    const matchesTarget=async(op,hash)=>{
      if(hash===op.after)return true;
      if(op.before!==null||!op.after||!hash||placeholder?.path!==op.path||
         this.journal.touched.at(-1)!==op.path||!Number.isSafeInteger(placeholder.modified))return false;
      const file=await this.sd.blob(op.path);
      return file.size===0 && file.lastModified===placeholder.modified;
    };
    const pending=[];
    // Validate *every* target and backup before touching any SD content.
    for(const path of this.journal.touched){
      const op=ops.get(path);
      if(op.before)check(await sha256(await this.backup.read('SD/'+path))===op.before,'Backup is damaged: '+path);
      const current=await currentHash(path);
      if(current===op.before)continue;
      check(await matchesTarget(op,current),'Restore conflict. Preserve and review the changed file before retrying: '+path);
      pending.push(op);
    }
    this.journal.phase='restoring';await this.record();
    for(const op of pending.reverse()){
      const path=op.path;
      const original=op.before?await this.backup.read('SD/'+path):null;
      if(original)check(await sha256(original)===op.before,'Backup is damaged: '+path);
      check(await matchesTarget(op,await currentHash(path)),'Restore conflict. File changed during recovery: '+path);
      if(original)await writeVerified(this.sd,path,original);else await this.sd.remove(path);
    }
    await verifyInventory(this.sd,this.journal.before,this.progress,undefined,this.useReceipt);
    if(this.journal.cardReceipt&&currentReceipt!==null&&currentReceipt!==this.journal.previousCardReceipt){
      // Persist that all program files are restored before reverting the card
      // receipt. A disconnect between these writes can safely resume cleanup.
      this.journal.touched=[];
      await this.record();
      check(await readCardReceipt(this.sd)===currentReceipt,'The SD card changed during recovery.');
      const previous=this.journal.previousCardReceipt;
      if(previous===null)await this.sd.remove(CARD_RECEIPT);
      else await writeVerified(this.sd,CARD_RECEIPT,encode(previous));
    }
    this.journal.phase='restored';await this.record();return this.journal;
  }
  async restore(){return this.lock(async()=>{check(!this.backupSkipped,'Backup was skipped. No backup is available to restore.');this.journal=await readJournal(this.backup,this.manifest);return this.rollback();});}
  async copyFirmware(){return this.lock(async()=>{
    if(!this.journal)this.journal=await readJournal(this.backup,this.manifest);
    check(this.manifest.firmwareWriteEnabled===true,'Firmware copying is disabled for this release.');
    check(this.journal.phase==='sd-verified'&&!this.journal.firmwareAttempt,'Complete the SD installation first. If firmware copying was already attempted, restart the radio in bootloader mode, reconnect USB and verify instead of copying again.');
    check(typeof this.boot?.copyFirmware==='function','This drive adapter cannot copy firmware.');
    // Own a stable copy for the entire transfer; check everything before the first
    // write to the firmware drive, including the original stock/non-KS backup.
    const target=this.files.get('@firmware')?.slice();
    check(target&&await sha256(target)===this.manifest.firmware.sha256,'Firmware checksum mismatch');parseUF2(target,{installer:true});
    await this.validateJournal();
    this.checkPreservedData();
    if(!this.backupSkipped)await verifyBackupZip(this.backup,this.journal.archive,{progress:this.progress,cancel:this.cancel});
    await this.checkpoint(expectedAfter(this.journal.before,this.journal.operations));
    if(this.useReceipt)await this.validateCard();
    const original=await this.boot.read('CURRENT.UF2');
    check(await sha256(original)===this.journal.firmwareHash,'Firmware changed since backup. '+restartRadio+' Verify before proceeding.');
    if(this.useReceipt)checkFirmwareOrder(original,target);
    check(!this.cancel(),'Firmware copy cancelled before writing.');
    this.journal.phase='firmware-copying';this.journal.firmwareWritten=null;
    const attempt=this.journal.firmwareAttempt={file:UF2_FILENAME,sha256:this.manifest.firmware.sha256,started:new Date().toISOString(),totalBytes:target.length};
    const transfer={stage:'record-before',bytesAccepted:0};
    this.status('Copying firmware to EDGETX_UF2…','Keep the radio connected and this tab open. Cancellation is disabled during firmware copying.');
    try{
      await this.record(); // Durable intent before opening ANY firmware writer.
      transfer.stage='open';
      await this.boot.copyFirmware(target,this.progress,transfer);
      attempt.bytesAccepted=target.length;
      this.journal.phase='firmware-copied';attempt.copyCompleted=new Date().toISOString();
      transfer.stage='record-after';
      await this.record();return this.journal;
    }catch(error){
      this.journal.phase='firmware-check-required';
      attempt.failedAt=transfer.stage;
      attempt.bytesAccepted??=transfer.bytesAccepted;
      attempt.errorName=error.name||'Error';attempt.error=error.message||String(error);
      await this.record().catch(()=>{});
      throw transferFailure(attempt);
    }
  });}
  async verifyInstalledFiles(){
    // Use the release checksums, not the original SD snapshot. Include files
    // already current in step 4; exclude the user's deliberately preserved ELRS
    // and settings. Regenerated caches and unrelated files are not install targets.
    const hasElrs=hasExistingElrs(this.journal.before);
    const existing=pathIndex(Object.keys(this.journal.before));
    const updated=new Set(this.journal.operations.map(op=>pathKey(op.path)));
    const targets=[];
    for(const f of this.installManifest.files){
      if(preservedElrs(f.path,hasElrs))continue;
      const key=pathKey(f.path);
      if(!preservedAsset(f.path,existing)||updated.has(key))targets.push(f);
      else if(imageFile(f.path)||widgetPicture(f.path)){
        const path=existing.get(key);
        targets.push({path,sha256:this.journal.before[path].sha256});
      }
    }
    for(const [key,file] of this.#copySources){
      const path=existing.get(key)||this.journal.operations.find(op=>pathKey(op.path)===key)?.path;
      check(path,'Missing image copy from installation plan: '+file.path);
      targets.push({path,sha256:file.sha256});
    }
    if(this.journal.operations.some(op=>pathKey(op.path)===pathKey(this.manifest.settings.path)&&op.after!==null))targets.push(this.manifest.settings);
    const reader=this.sd.readPass?.()??this.sd;
    // Personal data need not match the release but must not be a leftover
    // placeholder, including when resuming a previous installer version.
    for(const path of preservedFiles(this.installManifest,existing))checkPreservedFile(path,(await reader.stat(path)).size);
    await checkFiles(targets,async f=>{
      try{return await fingerprint(reader,existing.get(pathKey(f.path))||safePath(f.path));}
      catch(error){throw Error('Cannot read installed file '+f.path+': '+error.message);}
    },(f,entry,done)=>{
      check(entry.sha256===f.sha256,'Installed file differs from the release: '+f.path);
      this.progress(done,targets.length,f.path);
    },this.cancel,verifyCancelled);
    return targets.length;
  }
  async verifyFinal({reconnected=false}={}){return this.lock(async()=>{
    if(!this.journal)this.journal=await readJournal(this.backup,this.manifest);
    check(['sd-verified','verified',...FIRMWARE_PHASES].includes(this.journal.phase),'SD installation has not completed.');
    check(!this.journal.firmwareAttempt||reconnected,'Reconnect after a full radio restart: unplug USB, turn the radio off, enter bootloader mode again, reconnect USB and reselect both drives before verifying firmware.');
    // A radio restart can rewrite radio.yml. It is user data, not an installed
    // program. Keep board/recovery validation without requiring its old hash.
    await this.validateJournal({compareRadioSettings:false});
    if(this.useReceipt)await this.validateCard();
    const target=this.files.get('@firmware');check(target&&await sha256(target)===this.manifest.firmware.sha256,'Load the verified release first.');
    check(!this.cancel(),verifyCancelled);
    const installedFiles=await this.verifyInstalledFiles();
    const current=await this.boot.read('CURRENT.UF2'),original=await this.originalFirmware();
    check(await sha256(original)===this.journal.firmwareHash,'Original firmware reference changed during verification.');
    check(!this.cancel(),verifyCancelled);
    const result=verifyFirmware(current,original,target);
    this.finalizing=true;
    try{
      this.status('Recording verification…','Wait for the verification record to finish.');
      this.journal.phase='verified';this.journal.firmwareWritten=true;this.journal.verification={...result,installedFiles,sdScope:'installed-release-files',at:new Date().toISOString(),hardwareRuntimeVerified:false};
      await this.record();return this.journal;
    }finally{this.finalizing=false;}
  });}
}
