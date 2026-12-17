import test from 'node:test';
import assert from 'node:assert/strict';
import {Installer, JOURNAL, UF2_FILENAME} from '../core.js';
import {BrowserFS} from '../fs.js';
import {demoUF2, makeDemo} from '../demo.js';

// Only the browser handles are simulated. Exercise BrowserFS and the real
// transfer loop with the same error at each boundary of the operation.
async function fixture(failAt, {skip=false, flashed=false, alreadyCurrent=false}={}) {
  const {boot, ...drives}=await makeDemo();
  if(alreadyCurrent)boot.files.set('CURRENT.UF2',demoUF2(2));
  const target=drives.files.get('@firmware');
  const calls=[];
  let failed=false, accepted=0;
  function point(stage){
    calls.push(stage);
    if(!failed&&stage===failAt){
      failed=true;
      throw new DOMException('The requested file could not be read, typically due to permission problems that have occurred after a reference to a file was acquired.', 'NotReadableError');
    }
  }
  const volume=new BrowserFS({
    name:boot.name,
    async getFileHandle(path,{create}){
      if(!create)return {getFile:()=>boot.blob(path)};
      assert.equal(path,UF2_FILENAME);
      point('handle');
      return {async createWritable(){
        point('open');
        return {
          async write(bytes){
            point(accepted?'later-write':'first-write');
            assert.deepEqual(bytes,target.subarray(accepted,accepted+bytes.length));
            accepted+=bytes.length;
          },
          async close(){
            assert.equal(accepted,target.length);
            // Some devices consume every block before the browser reports
            // that closing the file failed. Only CURRENT.UF2 can tell.
            if(flashed)boot.files.set('CURRENT.UF2',demoUF2(2));
            point('close');
          },
          async abort(){calls.push('abort');}
        };
      }};
    }
  },{readOnly:true});
  const engine=new Installer({...drives,boot:volume});
  await engine.scan();
  if(skip)await engine.skipBackup({confirmed:true});
  else await engine.createBackup();
  await engine.install();
  const sdWrites=drives.sd.writes.slice();
  const read=drives.backup.read.bind(drives.backup);
  drives.backup.read=async path=>{
    if(path===JOURNAL){
      if(engine.journal.phase==='firmware-copying')point('record-before');
      if(engine.journal.phase==='firmware-copied')point('record-after');
    }
    return read(path);
  };
  await assert.rejects(engine.copyFirmware());
  assert(failed,'the requested fault was reached');
  assert.equal(engine.journal.phase,'firmware-check-required');
  const attempt=engine.journal.firmwareAttempt;
  assert.equal(attempt.failedAt,failAt.endsWith('-write')?'write':failAt);
  assert.equal(attempt.bytesAccepted,accepted);
  assert.equal(attempt.errorName,'NotReadableError');
  assert.equal(calls.filter(c=>c==='handle').length,failAt==='record-before'?0:1);
  assert.equal(calls.filter(c=>c==='open').length,['record-before','handle'].includes(failAt)?0:1);
  assert.equal(calls.filter(c=>c===failAt).length,1);
  if(skip)assert.deepEqual(drives.backup.writes,[]);
  else assert.deepEqual(JSON.parse(new TextDecoder().decode(await read(JOURNAL))).firmwareAttempt,attempt);
  const originalCalls=calls.slice();
  const noMoreWrites=()=>{
    assert.deepEqual(calls,originalCalls);
    assert.deepEqual(drives.sd.writes,sdWrites);
  };
  await assert.rejects(engine.copyFirmware());
  await assert.rejects(engine.rollback());
  await assert.rejects(engine.verifyFinal({reconnected:false}));
  noMoreWrites();
  return {engine,boot,noMoreWrites};
}

for(const fault of ['record-before','handle','open','first-write','later-write','close']){
  test('UF2 '+fault+' failure with unchanged radio requires readback and never retries',async()=>{
    const {engine,noMoreWrites}=await fixture(fault,{skip:fault==='later-write'});
    const bytes=engine.journal.firmwareAttempt.bytesAccepted;
    const length=engine.files.get('@firmware').length;
    if(fault==='later-write')assert(bytes>0&&bytes<length);
    else assert.equal(bytes,fault==='close'?length:0);
    await assert.rejects(engine.verifyFinal({reconnected:true}),{code:'FIRMWARE_UNCHANGED'});
    noMoreWrites();
  });
}

for(const fault of ['close','record-after']){
  test('successful UF2 readback resolves a '+fault+' error without another copy',async()=>{
    const {engine,noMoreWrites}=await fixture(fault,{flashed:true,skip:fault==='close'});
    const journal=await engine.verifyFinal({reconnected:true});
    assert.equal(journal.phase,'verified');
    assert.equal(journal.verification.applicationBlocks,2);
    assert.equal(journal.verification.preservedBootloaderBlocks,256);
    noMoreWrites();
  });
}

test('a partial firmware readback is never classified as unchanged',async()=>{
  const {engine,boot,noMoreWrites}=await fixture('close');
  const mixed=demoUF2(1);
  mixed.set(demoUF2(2).subarray(-512),mixed.length-512); // Only one of two application blocks updated.
  boot.files.set('CURRENT.UF2',mixed);
  await assert.rejects(engine.verifyFinal({reconnected:true}),error=>error.code!=='FIRMWARE_UNCHANGED');
  noMoreWrites();
});

test('an already-current radio passes readback even when its prior firmware is identical',async()=>{
  const {engine,noMoreWrites}=await fixture('open',{alreadyCurrent:true});
  assert.equal((await engine.verifyFinal({reconnected:true})).phase,'verified');
  noMoreWrites();
});
