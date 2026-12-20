'use strict';
// Run with node tests/worker-recovery.cjs. Simulated event-loop deadlines
// make worker crashes, interrupted decodes and stale messages reproducible.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm');
const source=fs.readFileSync(path.resolve(__dirname,'../src/powerpoint.js'),'utf8');
const begin=source.indexOf('const thumbnailWorkerName');
const end=source.indexOf('function needsPlayback(',begin);
assert.ok(begin>=0 && end>begin);
const code=source.slice(begin,end).replaceAll('import.meta.url',"'blob:module'");
function setup(options={}) {
  const timers=new Map(), workers=[];
  class Worker {
    constructor() {
      if (options.blocked) throw Error('workers disabled');
      workers.push(this);
      this.sent=[];
    }
    postMessage(message) {
      if (this.throwOnSend) throw Error('worker unavailable');
      this.sent.push(message);
    }
    terminate(){this.ended=true;}
    reply(data){this.onmessage?.({data});}
    ready(){this.reply({ready:true});}
    get last(){return this.sent.at(-1);}
  }
  const context=vm.createContext({
    Worker,OffscreenCanvas:class{}, createImageBitmap(){},document:{},
    setTimeout(f,ms){timers.set(f,ms);return f;}, clearTimeout(f){timers.delete(f);},
    Blob, URL,
  });
  vm.runInContext(code,context);
  const bridge=context.backgroundThumbnails({size:1200},12,{});
  const fire=()=>{
    assert.equal(timers.size,1);
    const [callback,ms]=timers.entries().next().value;
    timers.delete(callback); callback(); return ms;
  };
  return {bridge,workers,worker:workers[0],context,timers,fire};
}

test('simultaneous consumers share a thumbnail, and cancellation is per consumer', async()=>{
  const {bridge,worker,timers}=setup();
  worker.ready();
  const a={},b={};
  const first=bridge.request(2,a),second=bridge.request(2,b),other=bridge.request(3);
  assert.equal(worker.sent.length,2);
  a.task.cancel();
  assert.equal(await first,null);
  assert.equal(a.task,null);
  assert.equal(worker.sent.length,2);
  worker.reply({seq:worker.last.seq,svg:'page 2'});
  assert.equal(await second,'page 2');
  assert.equal(b.task,null);
  assert.equal(worker.last.id,3);
  worker.reply({seq:worker.last.seq,svg:'page 3'});
  assert.equal(await other,'page 3');
  assert.equal(timers.size,0);
});
test('cancelled decodes free callers immediately, ignore late frames and preserve queue order',async()=>{
  const {bridge,worker,timers}=setup();
  worker.ready();
  const job={}, current=bridge.request(3,job);
  const seq=worker.last.seq;
  job.task.cancel();
  assert.equal(worker.last.cancel,seq);
  assert.equal(await current,null);
  const fresh=bridge.request(3);
  worker.reply({seq,svg:'obsolete'});
  const next=worker.last.seq;
  assert.ok(next>seq);
  worker.reply({seq,svg:'late'});
  assert.equal(timers.size,1);
  worker.reply({seq:next,svg:'fresh'});
  assert.equal(await fresh,'fresh');
});
test('a stuck worker yields to the local renderer, with one restart and no stale worker callbacks',async()=>{
  const {bridge,worker,workers,fire,timers}=setup();
  worker.ready();
  const active=bridge.request(4), queued=bridge.request(5);
  const delayed=worker.onmessage;
  assert.ok(fire()<=2000);
  assert.equal(worker.ended,true);
  assert.deepEqual(await Promise.all([active,queued]),[undefined,undefined]);
  assert.equal(await bridge.request(4),undefined);
  assert.equal(workers.length,1);
  const retry=bridge.request(6);
  assert.equal(workers.length,2);
  const newer=workers[1];
  delayed({data:{failed:true}});
  newer.ready();
  newer.reply({seq:newer.last.seq,svg:'page 6'});
  assert.equal(await retry,'page 6');
  const next=bridge.request(7);
  newer.onerror({preventDefault(){}});
  assert.equal(await next,undefined);
  assert.equal(bridge.enabled,false);
  assert.equal(await bridge.request(8),undefined);
  assert.equal(workers.length,2);
  assert.equal(timers.size,0);
});
test('cancel watchdog unblocks the next target even without an acknowledgement',async()=>{
  const {worker,bridge,fire}=setup();
  worker.ready();
  const a={}, b={};
  const stale=bridge.request(2,a);
  a.task.cancel();
  const current=bridge.request(7,b);
  assert.ok(fire()<=400);
  assert.deepEqual(await Promise.all([stale,current]),[null,undefined]);
  assert.equal(b.task,null);
});
test('bounded wait queue, blocked startup, timeout and transport errors leave no outstanding promises',async()=>{
  assert.equal(setup({blocked:true}).bridge.enabled,false);
  const {bridge,worker,fire}=setup();
  const wait=[1,2,3].map(id=>bridge.request(id));
  assert.equal(await wait[0],null);
  assert.ok(fire()<=3000);
  assert.equal(worker.ended,true);
  assert.equal(bridge.enabled,false);
  assert.deepEqual(await Promise.all(wait),[null,undefined,undefined]);
  for (const type of ['post','messageerror','startup']) {
    const other=setup(), w=other.worker;
    const pending=other.bridge.request(1);
    if (type==='post') {w.throwOnSend=true; w.ready();}
    else if(type==='messageerror') w.onmessageerror({});
    else w.reply({failed:true});
    assert.equal(await pending,undefined);
    assert.equal(other.timers.size,0);
  }
});
test('bad pages use local rendering on later visits without poisoning other slides',async()=>{
  const {bridge,worker}=setup();
  worker.ready();
  const first=bridge.request(1);
  worker.reply({seq:worker.last.seq});
  assert.equal(await first,undefined);
  assert.equal(await bridge.request(1),undefined);
  const second=bridge.request(2);
  assert.equal(worker.sent.length,3);
  worker.reply({seq:worker.last.seq,svg:'ok'});
  assert.equal(await second,'ok');
});
test('document teardown discards active and pending work and cannot restart the worker',async()=>{
  const {bridge,worker,timers}=setup();
  worker.ready();
  const a={},b={};
  const work=[bridge.request(1,a),bridge.request(2,b)];
  bridge.close(); bridge.close();
  assert.deepEqual(await Promise.all(work),[null,null]);
  assert.equal(a.task,null);assert.equal(b.task,null);
  assert.equal(worker.ended,true);assert.equal(timers.size,0);
  assert.equal(bridge.enabled,false);
});
test('browser image decode can be cancelled, time out or complete with no leaked timers',async()=>{
  const {context,timers,fire,bridge}=setup();
  bridge.close();
  const image={decode:()=>new Promise(()=>{}),removeAttribute(){this.src=null;}},job={};
  const stale=context.decodeImage(image,'blob:a',job,100);
  job.task.cancel();
  assert.equal(await stale,false);
  assert.equal(job.task,null);assert.equal(image.src,null);
  const failed=context.decodeImage(image,'blob:b',{},100);
  fire();
  await assert.rejects(failed,/timed out/);
  image.decode=async()=>{};
  assert.equal(await context.decodeImage(image,'blob:c',{},100),true);
  assert.equal(timers.size,0);
});
test('reused poster data stays within the encoded payload budget',async()=>{
  const {context,bridge}=setup();
  bridge.close();
  let reads=0;
  const pool={read(){reads++;return {type:'image/jpeg'};}};
  context.createImageBitmap=async()=>({width:800,height:600});
  context.document.createElement=()=>({getContext:()=>({drawImage(){}}),toDataURL:()=>'x'.repeat(540000)});
  const posters=new Map();
  const load=id=>context.stillFrame('blob:'+id,posters,pool);
  await Promise.all([load(1),load(1)]);
  assert.equal(reads,1);
  for(let id=2;id<=10;id++) await load(id);
  assert.ok(posters.size<=7);
  assert.ok(posters.has('blob:10'));
  assert.ok(!posters.has('blob:1'));
});
test('a media-heavy document creates its range reader only upon the first thumbnail',async()=>{
  const {context,bridge,workers}=setup();
  bridge.close();
  const ranges=[['ppt/media/photo.jpg',120,2400000,2400000,0]];
  const lazy=context.backgroundThumbnails({size:10*1024*1024},20,{thumbnailRanges:()=>ranges});
  assert.equal(workers.length,1);
  const pending=lazy.request(4);
  assert.equal(workers.length,2);
  const worker=workers.at(-1);
  assert.equal(worker.last.ranges,ranges);
  worker.ready();
  worker.reply({seq:worker.last.seq,svg:'four'});
  assert.equal(await pending,'four');
  lazy.close();
  assert.equal(worker.ended,true);
});
