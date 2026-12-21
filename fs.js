import {safePath,sha256} from './zip.js';
import {transferUF2,UF2_FILENAME} from './core.js';
const ignored = new Set(['.Spotlight-V100','.Trashes','.fseventsd','.TemporaryItems','System Volume Information','$RECYCLE.BIN','.DS_Store']);
const maxFileHandles=16384,maxFolderHandles=1024;
export function ignoredPath(path){return path.split('/').some(p=>ignored.has(p)||p.startsWith('._'));}
// Handles remain in this tab only; radio contents never go to a server.
export class BrowserFS {
  constructor(handle,{readOnly=false}={}){this.handle=handle;this.name=handle.name;this.readOnly=readOnly;}
  async file(path,create=false,pass){
    safePath(path);const parts=path.split('/'),name=parts.pop();let h=this.handle;
    if(!create&&pass){
      if(pass.entries.has(path))return pass.entries.get(path);
      // Targeted readback does not list the whole card. Share in-flight
      // directory lookups for siblings, but still open each target by name.
      let prefix='';
      for(const part of parts){
        prefix+=part+'/';
        let folder=pass.folders.get(prefix);
        if(!folder){
          folder=h.getDirectoryHandle(part,{create:false});
          if(pass.folders.size<maxFolderHandles)pass.folders.set(prefix,folder);
        }
        h=await folder;
      }
    }else for(const p of parts)h=await h.getDirectoryHandle(p,{create});
    return h.getFileHandle(name,{create});
  }
  // The caller owns this scope for just one read-only check. Never store it
  // on the drive, use it for a write, or retain File snapshots between reads.
  readPass(){
    const pass={entries:new Map(),folders:new Map()};
    let large=Promise.resolve();
    return {
      list:({cancel}={})=>this.list({pass,cancel}),
      read:path=>this.read(path,pass),
      stat:async path=>({size:(await this.blob(path,pass)).size}),
      fingerprint:async path=>{
        const file=await this.blob(path,pass);
        const digest=async()=>{
          const bytes=await readBytes(file,path);
          return {sha256:await sha256(bytes),size:bytes.length};
        };
        // Overlap small scripts and metadata, not multiple 256 MB buffers.
        if(file.size<=1024*1024)return digest();
        const work=large.then(digest);
        large=work.catch(()=>{}); // Each caller receives its own result or error.
        return work;
      }
    };
  }
  async list({pass,cancel}={}){
    pass?.entries.clear();pass?.folders.clear();
    const result=[],seen=new Set();
    const walk=async(h,prefix='',depth=0)=>{
      if(depth>32)throw Error('Folder nesting exceeds supported depth');
      for await(const [name,entry]of h.entries()){
        if(cancel?.())throw Error('Cancelled before completing the scan.');
        const path=prefix+name;if(ignoredPath(path))continue;safePath(path);
        const key=path.toLowerCase();if(seen.has(key))throw Error('Ambiguous filename: '+path);seen.add(key);
        if(seen.size>100000)throw Error('Too many files for this prototype');
        if(entry.kind==='directory')await walk(entry,path+'/',depth+1);
        else{
          result.push(path);
          // Bound browser handles even on very large cards. Later entries
          // fall back to fresh lookups with the same validation.
          if(pass&&pass.entries.size<maxFileHandles)pass.entries.set(path,entry);
        }
      }
    };
    await walk(this.handle);return result.sort();
  }
  async read(path,pass){return readBytes(await this.blob(path,pass),path);}
  async stat(path){const f=await(await this.file(path)).getFile();return {size:f.size};}
  async blob(path,pass){return (await this.file(path,false,pass)).getFile();}
  async exists(path){try{await this.file(path);return true;}catch(e){if(e.name==='NotFoundError')return false;throw e;}}
  async openWriter(path,onCreate){
    if(this.readOnly)throw Error('Firmware drive is read-only except for the dedicated UF2 copy step');
    if(onCreate && await this.exists(path))throw Object.assign(Error('New file already exists: '+path),{notCreated:true});
    const handle=await this.file(path,true);
    if(onCreate){
      // getFileHandle creates an empty entry even if createWritable fails.
      const file=await handle.getFile();
      if(file.size!==0)throw Object.assign(Error('File changed during creation: '+path),{notCreated:true});
      // If a new file could not be written, only the still-empty entry we
      // just created is eligible for cleanup. An unplug or ambiguous handle
      // leaves it for inspection on the next scan.
      await onCreate(file.lastModified,async()=>{
        if(!Number.isSafeInteger(file.lastModified))return;
        const current=await this.file(path);
        if(current!==handle&&!(await handle.isSameEntry(current)))return;
        const latest=await current.getFile();
        if(latest.size===0&&latest.lastModified===file.lastModified)await this.remove(path);
      });
    }
    return handle.createWritable();
  }
  async copyFirmware(bytes,progress,transfer={}){
    if(!this.readOnly)throw Error('Choose the dedicated firmware drive for UF2 copying');
    // Fixed filename only. Generic writes and deletion remain prohibited.
    await transferUF2(async()=>{
      transfer.stage='handle';
      const handle=await this.file(UF2_FILENAME,true);
      transfer.stage='open';
      return handle.createWritable();
    },bytes,progress,transfer);
  }
  async write(path,bytes,onCreate){
    const stream=await this.openWriter(path,onCreate);
    try{await stream.write(bytes);await stream.close();}catch(e){await stream.abort().catch(()=>{});throw e;}
  }
  async remove(path){
    if(this.readOnly)throw Error('Firmware drive is read-only except for the dedicated UF2 copy step');
    safePath(path);const parts=path.split('/'),name=parts.pop();let h=this.handle;
    for(const p of parts)h=await h.getDirectoryHandle(p);await h.removeEntry(name);
  }
}
async function readBytes(file,path){
  if(!Number.isSafeInteger(file.size)||file.size<0||file.size>256*1024*1024)throw Error('File exceeds the prototype backup limit (256 MB) or has an invalid size: '+path);
  const bytes=new Uint8Array(await file.arrayBuffer());
  if(bytes.length!==file.size)throw Error('Incomplete file read: '+path);
  return bytes;
}
export async function separateHandles(handles){
  for(let i=0;i<handles.length;i++)for(let j=i+1;j<handles.length;j++){
    if(await handles[i].isSameEntry(handles[j]) || await handles[i].resolve(handles[j])!==null || await handles[j].resolve(handles[i])!==null)throw Error('Choose separate radio drives and a backup folder on your computer, outside both drives.');
  }
}
