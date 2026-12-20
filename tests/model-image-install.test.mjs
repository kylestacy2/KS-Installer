// Model Image uses an entry point and a helper outside the managed RF2 tree.
// Replace its code and invalidate both bytecode caches, keeping recovery data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Installer} from '../core.js';
import {makeDemo} from '../demo.js';
import {encode,sha256} from '../zip.js';

const tool='SCRIPTS/TOOLS/IMGR.lua',helper='SCRIPTS/IMGR/core.lua';
const modifier='SCRIPTS/TOOLS/Flight Modifier.lua';
const theme='THEMES/KSE Alloy/theme.yml',background='THEMES/KSE Alloy/background.png';
const wallpaper='IMAGES/Wallpapers/KSE Alloy.png';
const outline=new Uint8Array(await readFile(new URL('../default.png',import.meta.url)));

for(const skip of [false,true])test('Model Image upgrade preserves recovery data and personal artwork '+(skip?'without a backup':'with a backup'),async()=>{
  const f=await makeDemo();
  const payload={
    [tool]:encode('-- Model Image'),[helper]:encode('-- helper'),[modifier]:encode('-- modifier'),
    [theme]:encode('name: KSE Alloy'),[background]:encode('background'),[wallpaper]:encode('wallpaper'),
    'IMAGES/default.png':outline,'WIDGETS/KSETouch/default.png':outline,
  };
  for(const [path,bytes] of Object.entries(payload)){
    f.files.set(path,bytes);
    f.manifest.files.push({path,size:bytes.length,sha256:await sha256(bytes)});
  }
  f.sd.files.set(tool,encode('-- old tool'));
  f.sd.files.set(modifier,payload[modifier]);
  f.sd.files.set('images/DEFAULT.PNG',encode('old outline'));
  const caches=[tool+'c','SCRIPTS/IMGR/CORE.LUAC',modifier+'c'];
  for(const path of caches)f.sd.files.set(path,encode('stale bytecode'));
  const personal=['SCRIPTS/IMGR/pending.txt','SCRIPTS/IMGR/pending.tmp','SCRIPTS/IMGR/selected.tmp',
    'SCRIPTS/IMGR/other.luac','IMAGES/My helicopter.png','SCRIPTS/RF2/settings.lua'];
  if(skip)personal.push(theme,wallpaper);
  for(const path of personal)if(!f.sd.files.has(path))f.sd.files.set(path,encode('keep '+path));
  const originals=new Map(personal.map(path=>[path,f.sd.files.get(path).slice()]));

  const engine=new Installer(f);
  const preview=await engine.scan();
  const ops=new Map(preview.operations.map(op=>[op.path,op.operation]));
  assert.equal(ops.get(tool),'update');
  assert.equal(ops.get(helper),'add');
  assert(!ops.has(modifier));
  assert.deepEqual(preview.replacements,['images/DEFAULT.PNG']);
  for(const path of caches)assert.equal(ops.get(path),'remove');
  for(const path of personal)assert(!ops.has(path),path);
  if(skip)await engine.skipBackup({confirmed:true});else await engine.createBackup();
  await engine.install();
  await engine.copyFirmware();
  assert.equal((await engine.verifyFinal({reconnected:true})).phase,'verified');
  for(const path of caches)assert(!await f.sd.exists(path),path);
  for(const [path,bytes] of originals)assert.deepEqual(await f.sd.read(path),bytes,path);
  for(const [path,bytes] of Object.entries(payload)){
    if(!originals.has(path))assert.deepEqual(await f.sd.read(path==='IMAGES/default.png'?'images/DEFAULT.PNG':path),bytes,path);
  }
});
