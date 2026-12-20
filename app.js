import {bundle} from './distribution.js';
import {loadPackage,loadRelease,encode} from './zip.js';
import {Installer,parseUF2,JOURNAL,FIRMWARE_PHASES,loadJournal,readJournal} from './core.js';
import {BrowserFS,separateHandles} from './fs.js';
import {makeDemo} from './demo.js';
import {loadCatalog,loadArtwork,selectArtwork,recoverArtwork,artworkThumbnailURL,modelDefault,isModelDefault,withModelDefault,loadModelDefault} from './artwork.js';
const $=id=>document.getElementById(id);
// pinned: the latest published release (release.json); release: the package in use.
let pinned,release,files,sd,boot,backup,engine,demo=false,busy=false,cancel=false,scanned=false,backupReady=false,sdReady=false,complete=false,resumeReady=false,recoveryReady=false;
const activity=[];let downloadAbort,messageTimer,demoDrives,originalConfirmed=false;
let artworkCatalog=null,artwork=[],artworkFiles=new Map(),artworkIds=new Set(),artworkControls=[];
let reviewingArtwork=false,listedArtwork,resultsScroll=0;
const categories={'model-images':'Models',wallpapers:'Wallpapers','startup-screens':'Startup'};
const sdPhases=['sd-verified','verified',...FIRMWARE_PHASES];
const stepKeys=['release','radio','backup','sd','verify'];
const stepDone=new Map();let revealStep=null,completionShown=false;
const initialInstallHint=$('sd-result').textContent;
const PICKER_CANCELLED=Symbol('picker-cancelled');
const radioRestartInstructions='Wait for Writing complete. Eject the radio drives on your computer, then unplug USB. Turn the radio off, enter bootloader mode again with USB unplugged, and reconnect USB. Reselect both drives, then confirm the restart in step 05. Keep this installer tab open.';
function resetSteps(){stepDone.clear();for(const key of stepKeys)$('step-'+key).open=true;}
function showStep(key){
  const card=$('step-'+key);card.open=true;
  $('step-'+key+'-heading').focus({preventScroll:true});
  card.scrollIntoView({block:'start',behavior:'instant'});
}
function drawSteps(){
  if(busy)return; // Never hide controls or move focus during a file operation.
  const connected=!!sd&&!!boot;
  const skipped=!!engine?.backupSkipped;
  const done={release:!!files,radio:scanned&&(connected||sdReady),backup:backupReady||skipped,
    sd:complete||engine?.journal?.phase==='firmware-copied',verify:complete};
  const summaries={
    release:demo?'Demo release verified':release?.label+' · Files verified',
    radio:sdReady?'Initial radio check complete · reconnect in step 05':$('plan').hidden?'Drives selected · recovery checks available':$('plan-summary').textContent,
    backup:skipped?'Backup skipped · no recovery backup saved':'Original firmware + SD files saved · backup ZIP verified',
    sd:complete?'SD files and firmware verified':'SD files verified · UF2 copied · restart and reconnect',
    verify:'Installed release files, firmware and bootloader verified'
  };
  let advanced=false,releaseJustLoaded=false;
  for(const key of stepKeys){
    const card=$('step-'+key),was=stepDone.get(key)||false,now=!!done[key];
    if(now&&!was){card.open=false;advanced=true;if(key==='release')releaseJustLoaded=true;}
    else if(was&&!now)card.open=true;
    card.classList.toggle('done',now);
    if(key==='backup')card.classList.toggle('skipped',skipped);
    $('step-'+key+'-summary').textContent=summaries[key];$('step-'+key+'-summary').hidden=!now;
    stepDone.set(key,now);
  }
  if(revealStep){const key=revealStep;revealStep=null;showStep(key);}
  else if(advanced){
    const next=releaseJustLoaded&&!scanned?'artwork':sdReady&&connected&&firmwareAttempted()&&!complete?'verify':stepKeys.find(key=>!done[key]);
    if(next)showStep(next);
    else{
      // All five stay collapsed; keep the separate startup instructions visible.
      $('step-verify-heading').focus({preventScroll:true});
      $('step-verify').scrollIntoView({block:'start',behavior:'instant'});
    }
  }
}
const firmwareAttempted=()=>!!engine?.journal?.firmwareAttempt||FIRMWARE_PHASES.includes(engine?.journal?.phase);
const skipPrepared=()=>engine?.backupSkipped&&engine.journal.phase==='backup-skipped';
function clearManualRecovery(){
  if(!originalConfirmed)return;
  originalConfirmed=false;
  $('manual-recovery').open=false;
  $('sd-result').textContent='SD files verified. Complete step 05 before any further firmware copy.';
  $('final-result').textContent='Verify the firmware on the reconnected radio.';
}
function clearPreview(){
  clearManualRecovery();
  engine=null;scanned=backupReady=sdReady=complete=resumeReady=recoveryReady=false;
  $('plan').hidden=true;$('sd-result').textContent=initialInstallHint;
  showReplacements([]);
}
function showReplacements(paths){
  const warning=paths.length+' existing image file'+(paths.length===1?'':'s')+' will be replaced.';
  $('replace-images').hidden=$('skip-replacements').hidden=!paths.length;
  const replacesDefault=paths.some(p=>p.toLowerCase()===modelDefault.path.toLowerCase());
  $('replace-count').textContent=warning+(replacesDefault?' Includes /IMAGES/default.png.':'')+' Review filenames';
  $('skip-replacements').textContent=warning+(replacesDefault?' This includes /IMAGES/default.png.':'')+' Without a backup the originals cannot be restored.';
  $('replace-files').replaceChildren();
  for(const path of paths){
    const li=document.createElement('li');
    li.textContent=path;$('replace-files').append(li);
  }
}
function reconnectRequired(){
  clearManualRecovery();
  if(demo)demoDrives={sd,boot};
  sd=boot=null;$('reconnected').checked=false;
  revealStep='verify';
}
function journalState(){
  const phase=engine?.journal?.phase;
  backupReady=!engine?.backupSkipped&&['backup-verified',...sdPhases].includes(phase);
  sdReady=sdPhases.includes(phase);resumeReady=sdReady;
  recoveryReady=!!engine?.journal&&!engine.backupSkipped&&phase!=='restored';
}
const supported=()=>isSecureContext&&'showDirectoryPicker'in window&&'DecompressionStream'in window&&!!crypto.subtle;
function log(text,error=false,fileListDiff){const at=new Date().toLocaleTimeString();activity.push({at,text,error,...(fileListDiff?{fileListDiff}: {})});const p=document.createElement('p');p.textContent=at+'  '+text;if(error)p.className='error';$('log').append(p);$('log').scrollTop=$('log').scrollHeight;}
function message(text){$('message').textContent=text;$('message').hidden=false;clearTimeout(messageTimer);messageTimer=setTimeout(()=>$('message').hidden=true,15000);}
function stage(title,detail){$('stage-title').textContent=title;$('stage-detail').textContent=detail;}
function progress(n,total){
  const bar=$('progress'),value=total?Math.round(n/total*100):0;
  if(bar.value!==value)bar.value=value;
}
function draw(){
  const active=busy,ready=!!files,canUse=demo||supported();
  const skipped=!!engine?.backupSkipped,prepared=backupReady||skipPrepared();
  if(bundle){
    $('grab-latest').disabled=$('resume-backup').disabled=active||demo||!canUse||!!engine?.journal&&!complete;
  }
  $('choose-zip').disabled=active||demo||!release||!canUse;
  const pending=firmwareAttempted(),connected=sd&&boot;
  for(const [id,enabled]of Object.entries({
    'choose-sd':ready&&canUse,'choose-boot':ready&&canUse,
    'reselect-sd':ready&&canUse&&(sdReady||resumeReady),'reselect-boot':ready&&canUse&&(sdReady||resumeReady),
    'scan':ready&&connected&&!engine?.journal,'choose-backup':ready&&connected&&canUse&&!skipped,
    'backup':scanned&&backup&&!backupReady&&!skipped&&!pending&&connected,
    'skip-backup':scanned&&!backupReady&&!skipped&&!pending&&connected&&(!engine?.journal||engine.journal.phase==='backup-incomplete'),
    'install':ready&&(prepared||sdReady)&&!complete&&!pending&&connected&&(backup||skipped),
    'verify':files&&connected&&(backup||skipped)&&(sdReady||resumeReady)&&$('reconnected').checked,
    'restore':files&&connected&&backup&&recoveryReady&&!skipped&&!pending&&!complete,
    'manual-firmware':!demo&&sdReady&&ready&&!complete&&pending&&connected&&originalConfirmed&&$('reconnected').checked,
    'demo-reconnect':demo&&pending&&!sd&&!boot,
    'demo':!engine?.journal||demo||complete,'reset':true,'report':activity.length>0
  }))$(id).disabled=active||!enabled;
  $('choose-zip').disabled||=!!engine?.journal&&!complete;
  $('reconnected').disabled=active||!sd||!boot;
  $('cancel').hidden=!active||!!engine?.finalizing||engine?.journal?.phase==='firmware-copying';$('cancel').disabled=cancel;$('cancel').textContent=skipped?'Cancel':'Cancel safely';
  $('reconnect-step').hidden=!(sdReady||resumeReady);
  $('demo-reconnect').hidden=!demo||!pending||!!sd||!!boot;
  const labels={package:ready,radio:scanned,backup:backupReady,sd:sdReady,firmware:complete};
  for(const [k,v]of Object.entries(labels))$('status-'+k).classList.toggle('done',!!v);
  $('status-backup').textContent=skipped?'Backup skipped':'Backup verified';$('status-backup').classList.toggle('skipped',skipped);
  $('release-status').textContent=ready?'Verified':'Not loaded';$('release-status').classList.toggle('good',ready);
  $('backup-status').textContent=skipped?'Skipped':backupReady?'Verified':'Recommended';$('backup-status').classList.toggle('good',backupReady);$('backup-status').classList.toggle('skipped',skipped);
  $('sd-name').textContent=sd?.name||'Contains RADIO, MODELS and SCRIPTS';$('boot-name').textContent=boot?.name||'Contains INFO_UF2.TXT and CURRENT.UF2';
  $('reselect-sd-name').textContent=sd?.name||'Select the reconnected SD card';$('reselect-boot-name').textContent=boot?.name||'Select the reconnected EDGETX_UF2 drive';
  $('backup-name').textContent=backup?'Backup folder: '+backup.name:'Choose a folder outside the radio drives. Keep it for recovery.';
  const archive=backupReady&&engine?.journal?.archive;
  $('backup-archive').textContent=skipped?'No recovery backup was saved. Keep this tab open until verification finishes; this installation cannot be resumed after closing the tab.':archive?'Verified ZIP: '+archive.path+' · '+(archive.size/1048576).toFixed(1)+' MB. Saved inside your backup folder.':'A dated ZIP is created automatically and checked when you choose to back up.';
  $('no-backup-notice').hidden=!skipped||complete;
  $('sd-install-note').textContent='The installer replaces the matching program files and clears their old program caches. Your existing ExpressLRS tool is kept. '+(skipped?'Backup was skipped, so failed or cancelled writes cannot be rolled back.':'If a write fails, it attempts to restore the previous SD files from your backup.');
  $('firmware-backup-note').textContent=(skipped?'No original firmware backup was saved.':'The original firmware stays in your backup folder and ZIP.')+' Firmware copying cannot be cancelled once it begins.';
  $('recovery-instructions').hidden=skipped;
  $('install').textContent=sdReady&&!pending&&!complete?'Continue update':'Install update';$('next-steps').hidden=!complete;
  drawArtwork(active||!!engine?.journal,ready,canUse);
  drawSteps();
  const completion=$('completion-dialog');
  if(!complete){
    completionShown=false;
    if(completion.open)completion.close();
  }else if(!busy&&!completionShown){
    // Announce success only after final readback and the action cleanup finish.
    completionShown=true;
    $('completion-title').textContent=demo?'Demo complete!':'Update complete!';
    $('completion-description').textContent=demo?'The demo SD files and firmware passed verification. No files on your computer or radio were changed.':'KSE Touch is installed. Your SD files and firmware passed verification.';
    $('completion-next').hidden=demo;
    $('completion-banner-title').textContent=demo?'Demo complete — all checks passed':'Update complete — all checks passed';
    completion.showModal();$('close-completion').focus();
  }
}
$('close-completion').onclick=()=>$('completion-dialog').close();
$('completion-dialog').onclose=()=>{if(complete)$('next-steps').focus({preventScroll:true});};
function getEngine(saved){
  // Keep the verified ZIP intact when a scan is followed by an older backup.
  const payload=new Map([...(engine?.files||files||[]),...artworkFiles]);
  if(!engine){
    // Resume the original plan. Old backups did not install a separate default.
    const manifest=saved&&saved.modelDefaultSha256===undefined?release:withModelDefault(release,saved?.modelDefaultSha256);
    engine=new Installer({manifest,files:payload,sd,boot,backup,artwork,progress,cancel:()=>cancel,status:(title,detail)=>{stage(title,detail);draw();}});
  }
  Object.assign(engine,{sd,boot,backup,files:payload});return engine;
}
function drawArtwork(locked,ready,canUse){
  const count=artworkIds.size,allSelected=count>0&&count===artworkCatalog?.length;
  $('choose-artwork').disabled=locked;
  $('choose-artwork').textContent=count?'Edit images':'Choose images';
  $('add-all-artwork').disabled=locked||allSelected;
  $('add-all-artwork').textContent=allSelected?'All '+count+' selected':'Add all';
  $('add-all-artwork').classList.toggle('selected',allSelected);
  $('artwork-next').hidden=ready||!count;
  $('artwork-next').textContent=canUse?'Load your release in step 01 to continue with these images.':'Use desktop Chrome or Edge to install these images, or try the demo radio.';
  $('continue-artwork').disabled=locked||!ready;
  $('continue-artwork').textContent=scanned?'Continue to backup':count?'Continue with selected images':'Continue without extra images';
  $('clear-artwork').hidden=!count;
  $('clear-artwork').disabled=locked||!count;
  $('artwork-lock-note').hidden=!engine?.journal;
  if(engine?.journal){
    closeArtwork();
    $('step-artwork').open=false;
  }
  $('artwork-after-install').hidden=!complete||!count;
  $('completion-artwork').hidden=!count||demo;
  if(listedArtwork!==artwork){
    // A startup screen can also be listed as a wallpaper at the same SD path.
    const unique=count!==artwork.length?artwork.length+' file'+(artwork.length===1?'':'s')+' · ':'';
    const bytes=artwork.reduce((n,f)=>n+f.size,0);
    const size=bytes<1048576?Math.ceil(bytes/1024)+' KB':(bytes/1048576).toFixed(1)+' MB';
    const total=count?count+' image'+(count===1?'':'s')+' selected · '+unique+size:'No extra images selected';
    $('artwork-summary').textContent=(allSelected?'All ':'')+total;
    $('artwork-total').textContent=total;
    $('artwork-selection').replaceChildren();
    for(const item of artwork){
      const li=document.createElement('li');li.textContent=item.title+' → /'+item.path;
      $('artwork-selection').append(li);
    }
    listedArtwork=artwork;
  }
  if(artworkControls.length&&!$('artwork-panel').hidden){
    $('artwork-done').textContent=scanned?'Continue to backup':ready?'Continue to radio':'Done';
    for(const id of ['artwork-done','artwork-search','artwork-category','artwork-brand','artwork-selected','artwork-reset'])$(id).disabled=locked;
    for(const {input} of artworkControls){input.disabled=locked;input.checked=artworkIds.has(input.value);}
    filterArtwork(false);
  }else if(engine?.journal&&artworkControls.length&&!artworkControls[0].input.disabled){
    for(const {input} of artworkControls)input.disabled=true;
  }
}
function closeArtwork(){
  const panel=$('artwork-panel');
  if(panel.open)panel.close();
  panel.hidden=true;
}
function resetFilters(){
  reviewingArtwork=false;resultsScroll=0;$('artwork-grid').scrollTop=0;
  for(const id of ['artwork-search','artwork-category','artwork-brand'])$(id).value='';
}
function resetArtwork(){
  artwork=[];artworkIds=new Set();artworkFiles=new Map();artworkCatalog=null;artworkControls=[];
  closeArtwork();resetFilters();$('artwork-grid').replaceChildren();
}
function artworkFor(manifest,ids=artworkIds){
  // Until a ZIP is verified, paths are provisional. Recompute them against
  // the actual release so an optional image cannot replace a package file.
  return ids.size?selectArtwork(withModelDefault(manifest??{files:[]}),artworkCatalog.filter(item=>ids.has(item.id))):[];
}
function applyArtwork(ids){
  if(ids.size===artworkIds.size&&[...ids].every(id=>artworkIds.has(id)))return;
  const chosen=artworkFor(files?release:null,ids);
  artwork=chosen;artworkIds=ids;artworkFiles=new Map();clearPreview();
  stage('Artwork selection updated.',files?'Continue to check the radio before backup. Selected images copy with the SD files.':'Choose your release ZIP in step 01 or try the demo radio.');
}
function changeArtwork(ids){
  if(busy||engine?.journal)return;
  const errorNote=$('artwork-error');
  errorNote.hidden=true;
  try{applyArtwork(ids);}catch(error){
    if($('artwork-panel').hidden)message(error.message);
    else{errorNote.textContent=error.message;errorNote.hidden=false;}
  }
  draw();
}
const searchKey=text=>text.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
function filterArtwork(resetScroll=true){
  const group=$('artwork-category').value,brand=$('artwork-brand').value;
  const words=$('artwork-search').value.split(/\s+/).map(searchKey).filter(Boolean);
  const showBrands=!group||group==='model-images';
  $('artwork-brand').hidden=!showBrands;
  $('artwork-filters').hidden=reviewingArtwork;
  $('artwork-groups').hidden=reviewingArtwork;
  for(const button of $('artwork-groups').children)button.ariaPressed=String(button.value===group);
  $('artwork-selected').ariaPressed=String(reviewingArtwork);
  $('artwork-selected').textContent=reviewingArtwork?'Back to results':'Selected ('+artworkIds.size+')';
  let count=0,missing=0,hasBundled=false;
  for(const control of artworkControls){
    const {item,card,key}=control,selected=artworkIds.has(item.id);
    const matches=reviewingArtwork?selected:
      (!group||item.group===group)&&(!showBrands||!brand||control.brand===brand)&&words.every(word=>key.includes(word));
    card.hidden=!matches;
    if(matches){count++;if(!selected)missing++;if(control.bundled)hasBundled=true;}
  }
  $('artwork-hint').textContent=hasBundled?'ZIP images install if missing. Select them to replace existing copies.':
    files?'Selected files are checked before installation.':'Selections stay in this tab while you load your release.';
  $('artwork-results').textContent=count+' image'+(count===1?'':'s')+(reviewingArtwork?' selected':' shown');
  $('artwork-reset').hidden=reviewingArtwork||!(words.length||brand||group);
  const bulk=$('artwork-matched');
  bulk.hidden=reviewingArtwork||!count;
  bulk.disabled=busy||!!engine?.journal||!count||reviewingArtwork;
  bulk.textContent=missing?(missing===count?'Add '+count+' shown':'Add '+missing+' remaining'):'Remove '+count+' shown';
  $('artwork-empty').hidden=count>0;
  $('artwork-empty').textContent=reviewingArtwork?'No images selected. Go back to results to choose some.':'No matches. Try a different search or reset the filters.';
  if(resetScroll)$('artwork-grid').scrollTop=0;
}
function renderArtwork(){
  artworkControls=[];$('artwork-grid').replaceChildren();
  const brands=new Map(),groups=Object.keys(categories);
  // Models first in the grid. Preserve the trusted catalog and install order.
  const sorted=[...artworkCatalog].sort((a,b)=>groups.indexOf(a.group)-groups.indexOf(b.group));
  for(const item of sorted){
    const model=item.group==='model-images';
    const brand=model&&typeof item.brand==='string'?item.brand:'';
    if(brand)brands.set(brand,(brands.get(brand)||0)+1);
    const card=document.createElement('label');card.className=model?'artwork-card model':'artwork-card';
    const input=document.createElement('input');input.type='checkbox';input.value=item.id;
    const img=document.createElement('img');img.alt='';img.loading='lazy';img.width=320;img.height=192;img.src=artworkThumbnailURL(item);
    const title=document.createElement('strong');title.textContent=item.title;
    const detail=document.createElement('small');
    const caption=model?(item.radioFile||item.file):item.group==='wallpapers'?'Wallpaper':'Startup screen';
    input.onchange=()=>{const ids=new Set(artworkIds);if(input.checked)ids.add(item.id);else ids.delete(item.id);changeArtwork(ids);};
    const key=[brand,item.title,item.file,item.radioFile||''].map(searchKey).join(' ');
    for(const node of [input,img,title,detail])card.append(node);
    $('artwork-grid').append(card);artworkControls.push({item,card,input,brand,key,detail,caption});
  }
  const tabs=$('artwork-groups');tabs.replaceChildren();
  for(const group of ['',...groups]){
    const button=document.createElement('button');
    button.value=group;
    const count=sorted.filter(item=>!group||item.group===group).length;
    button.textContent=(categories[group]||'All')+' ('+count+')';
    button.onclick=()=>{$('artwork-category').value=group;filterCategory();};
    tabs.append(button);
  }
  const select=$('artwork-brand');select.replaceChildren();
  for(const name of ['',...[...brands.keys()].sort()]){
    const option=document.createElement('option');option.value=name;
    option.textContent=name?name+' ('+brands.get(name)+')':'All brands';
    select.append(option);
  }
}
async function openArtwork(addAll){
  if($(addAll?'add-all-artwork':'choose-artwork').disabled)return;
  const panel=$('artwork-panel');
  if(!addAll&&!panel.hidden){closeArtwork();return;}
  await action('Loading the artwork collection…',async()=>{
    const catalog=artworkCatalog??await loadCatalog();
    if(cancel)throw Error('Artwork selection cancelled. No radio files changed.');
    if(!catalog.length)throw Error('The artwork collection is empty. Retry or continue without images.');
    artworkCatalog=catalog;
    if(addAll){
      applyArtwork(new Set(catalog.map(item=>item.id)));resetFilters();
    }else if(scanned)stage('Preview ready.','Changing your selection will require another radio check.');
    else stage('Choose your artwork.','Select any images you want, or continue with none. Your selections will copy before the firmware.');
    if(!artworkControls.length)renderArtwork();
    // The user may have browsed the collection before selecting a ZIP.
    const included=new Map(files?release.files.map(f=>[f.path,f.sha256]):[]);
    for(const control of artworkControls){
      control.bundled=included.get(control.item.path)===control.item.sha256;
      control.detail.textContent=control.caption+(control.bundled?' · Included in ZIP':'');
    }
    if(!artworkIds.size)reviewingArtwork=false;
    $('artwork-error').hidden=true;
    panel.hidden=false;$('step-artwork').open=true;
  },'artwork');
  if(!panel.hidden&&!panel.open){
    panel.showModal();
    $('artwork-close').focus({preventScroll:true});
  }
}
function continueArtwork(){
  if(busy||$('continue-artwork').disabled)return;
  closeArtwork();$('step-artwork').open=false;showStep(scanned?'backup':'radio');
}
$('choose-artwork').onclick=()=>openArtwork(false);
$('add-all-artwork').onclick=()=>openArtwork(true);
$('clear-artwork').onclick=()=>changeArtwork(new Set());
$('continue-artwork').onclick=continueArtwork;
$('artwork-done').onclick=()=>files?continueArtwork():closeArtwork();
$('artwork-close').onclick=closeArtwork;
$('artwork-panel').onclose=()=>{if(!$('artwork-panel').open)$('artwork-panel').hidden=true;};
$('artwork-selected').onclick=()=>{
  if(!reviewingArtwork)resultsScroll=$('artwork-grid').scrollTop;
  reviewingArtwork=!reviewingArtwork;filterArtwork();
  if(!reviewingArtwork)$('artwork-grid').scrollTop=resultsScroll;
};
$('artwork-reset').onclick=()=>{resetFilters();filterArtwork();$('artwork-search').focus();};
$('artwork-search').oninput=$('artwork-brand').onchange=()=>filterArtwork();
function filterCategory(){
  if(['wallpapers','startup-screens'].includes($('artwork-category').value))$('artwork-brand').value='';
  filterArtwork();
}
$('artwork-category').onchange=filterCategory;
$('artwork-matched').onclick=()=>{
  if(reviewingArtwork||busy||engine?.journal)return;
  const shown=artworkControls.filter(({card})=>!card.hidden).map(({item})=>item.id);
  const ids=new Set(artworkIds),add=shown.some(id=>!ids.has(id));
  for(const id of shown){if(add)ids.add(id);else ids.delete(id);}
  changeArtwork(ids);
};
function artworkProgress(n,total){
  progress(n,total);
  $('stage-detail').textContent=n+' of '+total+' selected files checked.';
}
async function restoreArtworkSelection(journal,candidate){
  if(journal.artwork===undefined||Array.isArray(journal.artwork)&&!journal.artwork.length){resetArtwork();engine=null;return;}
  if(!Array.isArray(journal.artwork))throw Error('Invalid saved artwork selection.');
  const catalog=await loadCatalog(),ids=new Set(journal.artwork.map(item=>item.id));
  const chosen=recoverArtwork(journal.modelDefaultSha256?withModelDefault(candidate,journal.modelDefaultSha256):candidate,catalog,journal.artwork);
  artworkCatalog=catalog;artwork=chosen;artworkIds=ids;artworkFiles=new Map();engine=null;
  // Recovery and final readback need trusted checksums, not image downloads.
  if(!$('artwork-panel').hidden)renderArtwork();
}
async function action(title,fn,step,onPickerCancel){
  if(busy)return;const started=performance.now();busy=true;cancel=false;$('message').hidden=true;progress(0,1);stage(title,'Keep this tab open and the USB cable connected.');draw();log(title);
  let pickerCancelled=false;
  try{pickerCancelled=(await fn())===PICKER_CANCELLED;if(!pickerCancelled)progress(1,1);}catch(e){
    let text=e.name==='AbortError'?'Selection cancelled.':e.message;
    // Only a failed preflight may discard an unbacked session. Preserve
    // recovery state after any write or firmware attempt.
    if(step==='sd'&&skipPrepared()){
      clearPreview();step='radio';
      text+=' No files were written. Check the radio and preview changes again.';
    }
    if(step==='verify'&&firmwareAttempted()&&$('reconnected').checked&&e.code==='FIRMWARE_UNCHANGED'&&!demo){
      originalConfirmed=true;
      text+=' On the same radio, use Download UF2 for manual recovery in step 04. Do not repeat the SD installation.';
      $('manual-recovery').open=true;
      $('sd-result').textContent=text;
    }
    if(step==='verify')$('final-result').textContent=text;
    log(text,true,e.fileListDiff);message(text);stage(firmwareAttempted()?'Firmware verification needed.':'Stopped.',text);
    journalState();
    if(engine?.journal?.phase==='restored'){scanned=false;resumeReady=false;stage('Previous SD files restored.', 'The firmware was not written. Start a fresh scan and choose an empty backup folder to try again.');}
    if(engine?.journal?.phase==='recovery-required')stage('Reconnect to recover.',text);
    revealStep=originalConfirmed?'sd':firmwareAttempted()?'verify':step;
  }finally{log('Step duration: '+((performance.now()-started)/1000).toFixed(1)+' seconds.');busy=false;draw();if(pickerCancelled)onPickerCancel();}
}
async function checkHandles(candidate,kind){
  const handles=[];for(const [k,fs]of Object.entries({sd,boot,backup}))if(k!==kind&&fs?.handle)handles.push(fs.handle);handles.push(candidate);await separateHandles(handles);
}
function download(bytes,name,type='application/octet-stream'){
  const blob=bytes instanceof Blob?bytes:new Blob([bytes],{type}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
}
const canLoadRelease=()=>!busy&&!demo&&supported()&&(!engine?.journal||complete);
function clearLoadedRelease(){
  // Keep first-visit choices through ZIP verification (including a retry).
  if(files)resetArtwork();
  files=null;clearPreview();sd=boot=backup=null;
  $('reconnected').checked=false;resetSteps();
}
function showRelease(){
  $('release-label').textContent=release.label;
  if(release.releaseURL){$('release-link').href=release.releaseURL;$('release-link').hidden=false;}else $('release-link').hidden=true;
}
function acceptRelease({manifest,files:loaded,published}){
  parseUF2(loaded.get('@firmware'),{installer:true});
  artwork=artworkFor(manifest);
  release=manifest;files=loaded;showRelease();
  stage('Release verified.','Choose any optional images, then connect the radio in bootloader mode and select its two drives.');
  log(published?'Release hash and all '+files.size+' install resources match '+release.id+'.'
    :'Package checked: all '+files.size+' install resources match its own SHA256SUMS.txt ('+release.firmwareTag+'). It is not the published release this page lists, so make sure it came from Kyle.');
}
// A private package has a loopback-only loader. Both distributions use
// the same artwork, scan, write, manual-recovery and readback state machine.
async function bundledRelease(id){
  downloadAbort=new AbortController();
  const options={signal:downloadAbort.signal,progress,verifyProgress:progress};
  try{
    const manifest=id===undefined?await bundle.fetchLatestRelease(options):await bundle.fetchRecoveryRelease(id,options);
    const loaded=await bundle.downloadRelease(manifest,options);
    if(cancel)throw Error('Download cancelled. Radio unchanged.');
    return {manifest,files:loaded,published:true};
  }finally{downloadAbort=null;}
}
if(bundle){
  $('grab-latest').onclick=()=>{
    if(!canLoadRelease())return;
    return action('Checking the bundled release…',async()=>{
      clearLoadedRelease();
      const result=await bundledRelease();
      acceptRelease(result);
      pinned=result.manifest;
    },'release');
  };
  $('resume-backup').onclick=()=>canLoadRelease()&&chooseFolder('backup','release','resume-backup');
}
$('choose-zip').onclick=()=>{if(canLoadRelease())$('zip').click();};
$('zip').onchange=()=>{
  if(!canLoadRelease())return;
  const blob=$('zip').files[0];if(!blob)return;
  return action('Checking the release…',async()=>{
    clearLoadedRelease();
    try{
      if(bundle){
        // The offline edition accepts only its pinned bundle or full ZIP.
        const selected=blob.size===pinned.download?.size?{...pinned,zip:pinned.download}:pinned;
        const loaded=await loadRelease(blob,selected,progress,()=>cancel);
        acceptRelease({manifest:pinned,files:loaded,published:true});
      }else{
        acceptRelease(await loadPackage(blob,pinned,{progress,cancel:()=>cancel,parseFirmware:bytes=>parseUF2(bytes,{installer:true})}));
      }
    }
    finally{$('zip').value='';}
  },'release');
};
function chooseFolder(kind,step,buttonId){
  if(busy)return;
  if(demo){log('Demo '+kind+' folder is already selected.');return;}
  const previous={title:$('stage-title').textContent,detail:$('stage-detail').textContent,progress:$('progress').value};
  // Start the native picker in the click handler, before slow work can consume activation.
  let selection;try{selection=window.showDirectoryPicker({id:'kse-'+kind,mode:'readwrite'});}catch(error){selection=Promise.reject(error);}
  return action('Selecting '+(kind==='boot'?'firmware drive':kind==='sd'?'SD drive':'backup folder')+'…',async()=>{
    let handle;
    try{handle=await selection;}catch(error){
      // Only cancellation of the picker is a no-op. Read/permission failures
      // after selection still use the normal error and recovery path.
      if(error.name==='AbortError')return PICKER_CANCELLED;
      throw error;
    }
    await checkHandles(handle,kind);
    const fs=new BrowserFS(handle,{readOnly:kind==='boot'});
    // Never discard an in-flight firmware attempt by choosing a new folder.
    if(kind==='backup'&&firmwareAttempted()){
      if(!backup?.handle||!await backup.handle.isSameEntry(handle))throw Error('Select the original backup folder for this firmware transfer. Keep this tab open and finish step 05.');
      backup=fs;
      stage('Backup folder reselected.','Continue verification in step 05.');return;
    }
    clearManualRecovery();
    complete=false;
    if(kind==='sd'){sd=fs;$('reconnected').checked=false;}else if(kind==='boot'){boot=fs;$('reconnected').checked=false;}else{
      if(await fs.exists(JOURNAL)){
        let archived;
        if(bundle){
          const saved=await loadJournal(fs);
          if(!files||saved.release!==release?.id){
            if(!saved.release)throw Error('Missing recovery release.');
            stage('Checking the original release…','Loading the release used by this backup.');
            archived=await bundledRelease(saved.release);
            parseUF2(archived.files.get('@firmware'),{installer:true});
          }
        }
        const candidate=archived?.manifest||release;
        const j=await readJournal(fs,candidate);
        await restoreArtworkSelection(j,candidate);
        if(archived){release=candidate;files=archived.files;showRelease();}
        backup=fs;
        getEngine(j).journal=j;journalState();scanned=true;complete=false;$('reconnected').checked=false;
        const selected=new Set(artwork.map(f=>f.path.toLowerCase()));
        if(j.modelDefaultSha256){
          for(const file of engine.manifest.files)if(isModelDefault(file))selected.add(file.path.toLowerCase());
        }
        showReplacements(j.operations.filter(op=>op.operation==='update'&&selected.has(op.path.toLowerCase())).map(op=>op.path));
      }else{
        if(buttonId==='resume-backup')throw Error('Choose the original folder containing the backup journal.');
        // A fresh backup must never inherit recovery-only files or the old plan.
        if(artwork.some(item=>item.recoveryOnly)){
          applyArtwork(new Set(artworkCatalog.filter(item=>artworkIds.has(item.id)).map(item=>item.id)));
        }
        backup=fs;backupReady=sdReady=resumeReady=recoveryReady=false;if(engine)engine.journal=null;
      }
    }
    if(kind!=='backup'&&(!engine?.journal||skipPrepared()))clearPreview();
    stage('Folder selected.',sdReady?(firmwareAttempted()?'Select both drives here in step 05, confirm the radio restart, then verify.':'Continue the update in step 04 to copy the firmware after its preflight checks.'):'Check the radio, or continue a verification/recovery using the same radio and backup.');log('Selected '+kind+': '+fs.name);
    if(sdReady)revealStep=firmwareAttempted()||engine?.journal?.phase==='verified'?'verify':'sd';
  },step,()=>{
    stage(previous.title,previous.detail);$('progress').value=previous.progress;
    log((kind==='boot'?'UF2 drive':kind==='sd'?'SD card':'Backup folder')+' selection cancelled. Existing selections and installation progress kept; you can select the folder again.');
    showStep(step);$(buttonId).focus({preventScroll:true});
  });
}
for(const kind of ['sd','boot','backup'])$('choose-'+kind).onclick=()=>chooseFolder(kind,kind==='backup'?'backup':'radio','choose-'+kind);
for(const kind of ['sd','boot'])$('reselect-'+kind).onclick=()=>chooseFolder(kind,'verify','reselect-'+kind);
$('reconnected').onchange=()=>{clearManualRecovery();if($('reconnected').checked)revealStep='verify';draw();};
$('scan').onclick=()=>action('Checking the radio…',async()=>{
  if(engine?.journal)throw Error('An installation is already prepared.');
  // A failed or cancelled rescan must not leave the old plan actionable.
  clearPreview();
  if(!demo&&!(await boot.exists('INFO_UF2.TXT')))throw Error('Select the root of EDGETX_UF2.');
  await loadModelDefault(release,getEngine().files);
  if(artwork.length){stage('Downloading and checking selected images…','All selected images are checked before any radio files are changed.');artworkFiles=await loadArtwork(artwork,{cancel:()=>cancel,progress:artworkProgress,releaseFiles:files});log(artwork.length+' selected artwork files verified.');}
  let phase,started;
  function onStage(title){
    const now=performance.now();
    if(phase)log(phase+' took '+((now-started)/1000).toFixed(1)+' seconds.');
    phase=title;started=now;
    if(title){progress(0,1);stage(title+'…','Keep the radio connected. This check only reads files.');}
  }
  const summary=await getEngine().scan({onStage});onStage();scanned=true;
  showReplacements(summary.replacements);
  $('plan').hidden=false;$('plan-summary').textContent=summary.operations.length+' file changes · '+summary.files+' existing files · '+(summary.bytes/1048576).toFixed(1)+' MB of SD files to back up';
  $('plan-files').replaceChildren();for(const op of summary.operations){const li=document.createElement('li');li.textContent=op.operation.toUpperCase()+'  '+op.path;$('plan-files').append(li);}
  $('plan-notes').replaceChildren();for(const text of summary.notes){const p=document.createElement('p');p.textContent=text;$('plan-notes').append(p);}
  if(summary.deferredFiles){const p=document.createElement('p');p.textContent=summary.deferredFiles+' other SD files were checked by name and size. Their contents will be fully read and verified during backup.';$('plan-notes').append(p);}
  stage('MK3 radio identified.','Preview ready. Back up to an empty computer folder, or choose Skip backup to continue without a recovery copy.');log('MK3 identity and install targets checked. '+summary.deferredFiles+' untouched files can be fully backed up if you choose the backup option. No radio files changed.');
},'radio');
$('backup').onclick=()=>action('Backing up your radio…',async()=>{
  await getEngine().createBackup();backupReady=true;recoveryReady=true;stage('Backup folder + ZIP verified.','Your original firmware and SD files are saved on your computer. You can now install the SD files and firmware in one step.');log('Backup folder and '+engine.journal.archive.path+' verified. Every ZIP entry was reopened and checked. Radio unchanged.');
},'backup');
$('skip-backup').onclick=()=>{
  if(busy||$('skip-backup').disabled)return;
  $('skip-backup-dialog').showModal();
};
$('cancel-skip-backup').onclick=()=>$('skip-backup-dialog').close();
$('confirm-skip-backup').onclick=()=>{
  if(busy||!$('skip-backup-dialog').open||$('skip-backup').disabled)return;
  $('skip-backup-dialog').close();
  return action('Preparing installation without a backup…',async()=>{
    await getEngine().skipBackup({confirmed:true});backupReady=false;recoveryReady=false;
    stage('Backup skipped.','Install update will recheck the selected drives before writing. Keep this tab open through the radio restart and final verification.');
    $('sd-result').textContent='Ready to install without a backup. Previous files cannot be restored if installation fails.';
    log('User confirmed skipping the backup. No backup folder or ZIP created; automatic rollback is unavailable.');
  },'backup');
};
$('install').onclick=()=>action('Installing the update…',async()=>{
  if(!sdReady&&engine?.journal?.modelDefaultSha256)await loadModelDefault(release,engine.files,engine.journal.modelDefaultSha256);
  if(!sdReady&&artwork.length&&!artworkFiles.size)artworkFiles=await loadArtwork(artwork,{cancel:()=>cancel,progress:artworkProgress,releaseFiles:files});
  const installer=getEngine();
  try{
    if(!sdReady){
      stage('Checking the selected drives…','Checking the SD file list, programs, settings and current firmware before writing.');
      await installer.install();sdReady=true;
      $('sd-result').textContent='SD files verified. Checking the radio before automatically copying firmware.';
      log('SD programs, selected artwork and preserved settings verified. Continuing automatically to the firmware copy.');
    }
    progress(0,1);stage('Checking before the firmware copy…','SD files are verified. Keep this tab open and the USB cable connected.');draw();
    await installer.copyFirmware();
    $('sd-result').textContent='SD files verified and UF2 copied. Restart the radio and reconnect for the final check.';
    log('UF2 stream closed. Firmware has NOT yet passed readback verification.');
    stage('UF2 copied — restart and reconnect.',demo?'Use Simulate radio restart in step 05, then run the final check.':radioRestartInstructions);
  }catch(error){
    if(sdReady&&!firmwareAttempted())$('sd-result').textContent='SD files are verified, but firmware copying has not started. Resolve the error, then choose Continue update; the SD installation will not be repeated.';
    if(firmwareAttempted())$('sd-result').textContent='SD files verified. Restart in bootloader mode and complete step 05 before any further firmware copy.';
    throw error;
  }finally{
    if(firmwareAttempted())reconnectRequired();
  }
},'sd');
$('cancel').onclick=()=>{cancel=true;downloadAbort?.abort();draw();log('Cancellation requested. Waiting for the current file operation to finish.');};
$('demo-reconnect').onclick=()=>{
  if(!demo||!demoDrives||busy)return;
  ({sd,boot}=demoDrives);demoDrives=null;$('reconnected').checked=true;revealStep='verify';
  stage('Demo radio restarted and reconnected.','Run the final check to compare the simulated firmware and installed release files.');
  log('Radio power-off, bootloader restart and USB reconnect simulated. No physical USB behavior tested.');draw();
};
$('manual-firmware').onclick=()=>{
  if(demo||busy||!originalConfirmed||$('manual-firmware').disabled)return;
  download(files.get('@firmware'),'KSE-2.12.1-KS-MK3.uf2');
  reconnectRequired();
  $('sd-result').textContent='Manual firmware recovery selected. Verify again in step 05 after the copy and restart.';
  $('final-result').textContent='After the manual copy, restart in bootloader mode and verify again.';
  log('Manual UF2 download requested after verifying that the original firmware is unchanged. No firmware was sent by the installer during this download.');
  stage('Manual firmware copy selected.','Copy the downloaded UF2 to EDGETX_UF2. '+radioRestartInstructions);draw();
};
$('verify').onclick=()=>action('Verifying installed files and firmware…',async()=>{
  clearManualRecovery();complete=false;draw();
  const result=await getEngine().verifyFinal({reconnected:$('reconnected').checked});backupReady=!engine.backupSkipped;sdReady=complete=true;
  stage(demo?'Demo complete.':'Installation verified.','Firmware readback and installed release files match. Eject both drives through your computer before restarting the radio.');
  $('final-result').textContent=result.verification.installedFiles+' installed SD files and '+result.verification.applicationBlocks+' application blocks verified; original bootloader preserved. Radio operation still needs a bench check.';
  log('PASS: installed release files, firmware payload and preserved bootloader verified. This is a file check, not a radio/flight test.');
},'verify');
$('restore').onclick=()=>{
  if(!confirm('Restore the previous SD program files from this backup? This does not restore firmware.'))return;
  return action('Restoring the previous SD files…',async()=>{
    await getEngine().restore();backupReady=sdReady=complete=scanned=false;stage('Previous SD files restored.','The SD matches your backup. Firmware was not changed by the installer.');log('Previous SD files restored and verified.');
  },'backup');
};
$('report').onclick=()=>download(encode(JSON.stringify({schema:1,prototype:true,demo,release:release?.id,backupSkipped:!!engine?.backupSkipped,activities:activity,phase:engine?.journal?.phase||'not-started',firmwareAttempt:engine?.journal?.firmwareAttempt||null,verification:engine?.journal?.verification||null},null,2)),'KSE-install-report.json','application/json');
$('demo').onclick=()=>action('Connecting a demo radio…',async()=>{
  const d=await makeDemo();
  clearLoadedRelease();artwork=artworkFor(d.manifest);
  ({manifest:release,files,sd,boot,backup}=d);demo=true;demoDrives=null;$('demo-banner').hidden=false;
  $('release-label').textContent='Demo release · no hardware writes';$('release-link').hidden=true;
  stage('Try the installation workflow.','Click Check radio & preview changes. The demo includes existing settings, a saved layout and personal files.');log('Demo uses the same backup, SD install, UF2 copy and verification steps with memory drives only.');
},'release');
$('reset').onclick=()=>location.reload();
window.addEventListener('beforeunload',event=>{if(busy||(engine?.backupSkipped&&!complete)){event.preventDefault();event.returnValue='';}});
resetArtwork();
try{
  const response=await fetch('./release.json',{cache:'no-store'});if(!response.ok)throw Error('Release information is unavailable');const candidate=await response.json();
  if(candidate.firmwareWriteEnabled!==true)throw Error('This release does not enable the verified UF2 copy step');
  pinned=candidate;
  if(!busy&&!files&&!demo){release=candidate;showRelease();}
  if(!supported()){stage('Open this in desktop Chrome or Edge.','This browser cannot access selected drive folders. You can still try the demo.');log('Drive access unavailable in this browser. Demo remains available.');}
}catch(e){if(!busy&&!files&&!demo){message(e.message);stage('Release unavailable.','Reload this page to try again.');}}draw();
