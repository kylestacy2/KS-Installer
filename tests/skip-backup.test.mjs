import test from 'node:test';
import assert from 'node:assert/strict';
import {Installer} from '../core.js';
import {makeDemo, demoUF2} from '../demo.js';
import {encode} from '../zip.js';

async function scanned(){
  const f=await makeDemo();
  f.sd.files.set('TOOLS/extra.txt',encode('old'));
  const engine=new Installer(f);
  await engine.scan();
  return {...f,engine};
}

test('skip uses only the confirmed preview and never accesses a drive',async()=>{
  const {sd,boot,backup,engine}=await scanned();
  await assert.rejects(engine.skipBackup(),/Confirm/);
  for(const fs of [sd,boot,backup]){
    for(const op of ['list','read','exists','stat','write','remove','openWriter','copyFirmware']){
      fs[op]=()=>assert.fail('Skip accessed '+fs.name+'.'+op);
    }
  }
  const j=await engine.skipBackup({confirmed:true});
  assert.equal(j.phase,'backup-skipped');
  assert.ok(engine.backupSkipped);
  assert.equal(j.before['IMAGES/My helicopter.png'].sha256,undefined);
  assert.equal(j.before['LOGS/flight.csv'].sha256,undefined);
  assert.match(j.before['TOOLS/extra.txt'].sha256,/^[a-f0-9]{64}$/);
  await assert.rejects(engine.restore(),/skipped/);
});

test('cancelling the last pre-write check leaves the unbacked SD untouched',async()=>{
  const {sd,boot,engine}=await scanned();
  await engine.skipBackup({confirmed:true});
  engine.cancel=()=>true;
  await assert.rejects(engine.install(),/cancelled before writing/i);
  assert.equal(engine.journal.phase,'backup-skipped');
  assert.deepEqual(sd.writes,[]);assert.deepEqual(boot.writes,[]);
});

for(const [name,change,reason] of [
  ['different firmware',f=>f.boot.files.set('CURRENT.UF2',demoUF2(3)),/firmware changed/i],
  ['wrong bootloader',f=>f.boot.files.set('INFO_UF2.TXT',encode('Board-ID: other')),/wrong bootloader/i],
  ['radio settings',f=>f.sd.files.get('RADIO/radio.yml')[0]^=1,/SD card|radio settings/i],
  ['changed program',f=>f.sd.files.get('SCRIPTS/RF2/rf2.lua')[1]^=1,/rf2.lua/],
  ['same-size extra file',f=>f.sd.files.set('TOOLS/extra.txt',encode('new')),/extra.txt/],
  ['new path',f=>f.sd.files.set('LOGS/new.csv',encode('new')),/file list changed/i],
  ['missing model',f=>f.sd.files.delete('MODELS/model1.yml'),/file list changed/i],
  ['changed package',f=>f.files.get('WIDGETS/KSETouch/main.lua')[0]^=1,/package changed/i]
])test('pre-write checks still stop '+name+' without a backup',async()=>{
  const f=await scanned();
  await f.engine.skipBackup({confirmed:true});
  change(f);
  await assert.rejects(f.engine.install(),reason);
  for(const drive of [f.sd,f.boot,f.backup])assert.deepEqual(drive.writes,[]);
});
