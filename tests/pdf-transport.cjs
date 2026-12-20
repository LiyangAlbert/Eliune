'use strict';
// No browser or PDF assets required. Controllable range readers, PDF.js workers
// and fake timers exercise load, disposal and late callbacks independently.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const src=require('node:fs').readFileSync(require('node:path').join(__dirname,'../src/main.js'),'utf8');
const start=src.indexOf('function fileTransport('), end=src.indexOf('function pageText(',start);
assert.ok(start>=0 && end>start);
const chunk=4*1024*1024;
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture() {
  const timers=new Map(), workers=[], tasks=[], prompts=[], slices=[];
  let fullReads=0;
  const mod={
    PDFDataRangeTransport:class {
      constructor(length,initialData,done) {
        Object.assign(this,{length,initialData,done,chunks:[]});
      }
      onDataRange(start,bytes) {this.chunks.push([start,bytes.length,bytes[0]]);}
    },
    PDFWorker:class {
      constructor(){this.destroyed=false;workers.push(this);}
      destroy(){assert.equal(this.destroyed,false);this.destroyed=true;}
    },
    getDocument(options) {
      const pending=Promise.withResolvers();
      const task={...pending, options, closes:0,
        async destroy(){this.closes++;},
      };
      task.doc={destroy:()=>task.destroy()};
      tasks.push(task);
      return task;
    },
  };
  const file={
    size:65*1024*1024,
    async arrayBuffer(){fullReads++;return new ArrayBuffer(this.size);},
    slice(a,b){
      slices.push([a,b]);
      return {arrayBuffer:async()=>{
        const bytes=new Uint8Array(b-a);
        bytes[0]=42;
        return bytes.buffer;
      }};
    }
  };
  const ctx=vm.createContext({
    setTimeout(f,ms){timers.set(f,ms);return f;},
    clearTimeout(f){timers.delete(f);},
    TextDecoder,lib:async()=>mod,PackedFile:class{},prompt:s=>{prompts.push(s);return 'secret';},
  });
  vm.runInContext(src.slice(start,end)+'\nthis.session=doc=>pdfSessions.get(doc);',ctx);
  function fire(ms) {
    const row=Array.from(timers).find(([,n])=>n===ms);
    assert.ok(row,'missing timer '+ms+'ms');
    const [callback]=row;timers.delete(callback);callback();
  }
  async function resolve(promise) {
    await tick();
    const t=tasks.at(-1);
    assert.ok(t,'PDF.js should be started');
    t.resolve(t.doc);
    return promise;
  }
  return {ctx,file,mod,tasks,workers,prompts,slices,timers,fire,resolve,get fullReads(){return fullReads;}};
}

test('large documents start with a bounded header and only read the exact requested offsets',async()=>{
  const f=fixture();
  const doc=await f.resolve(f.ctx.openPDF(f.file));
  const opt=f.tasks[0].options;
  assert.deepEqual(f.slices,[[0,chunk]]);
  assert.equal(f.fullReads,0);
  assert.equal(opt.range.length,f.file.size);
  assert.equal(opt.range.initialData.length,chunk);
  assert.ok(opt.disableAutoFetch && opt.disableStream && opt.range.done);
  assert.equal(opt.rangeChunkSize,chunk);
  await opt.range.requestDataRange(f.file.size-729,f.file.size);
  assert.deepEqual(opt.range.chunks,[[f.file.size-729,729,42]]);
  await doc.destroy();
  await opt.range.requestDataRange(4,12);
  assert.equal(f.slices.length,2);
});

test('negative, noninteger, out-of-bounds and empty ranges stop once and never reach the File',async()=>{
  for (const [a,b] of [[-1,2],[10.5,22],[4,4],[0,1e20],[5,4]]) {
    const {ctx,file,mod,slices}=fixture();
    let errors=0;
    const range=ctx.fileTransport(mod,file,new ArrayBuffer(chunk),()=>errors++);
    await range.requestDataRange(a,b);
    await range.requestDataRange(0,10);
    assert.equal(errors,1);assert.deepEqual(slices,[]);
  }
});

test('overlapping loads share one healthy worker until the last document and idle timeout',async()=>{
  const f=fixture();
  f.file.size=1100;
  const first=await f.resolve(f.ctx.openPDF(f.file));
  const second=await f.resolve(f.ctx.openPDF(f.file));
  assert.equal(f.workers.length,1);
  assert.equal(f.tasks[0].options.data.byteLength,1100);
  assert.equal(f.tasks[0].options.worker,f.tasks[1].options.worker);
  const once=first.destroy();
  assert.equal(first.destroy(),once);
  await once;
  assert.equal(f.timers.size,0);
  await second.destroy();
  const third=await f.resolve(f.ctx.openPDF(f.file));
  assert.equal(f.workers.length,1);
  assert.equal(f.timers.size,0);
  await third.destroy();
  f.fire(15000);
  assert.equal(f.workers[0].destroyed,true);
  assert.equal(f.tasks[0].closes,1);
});

test('medium local documents are sent in one transferable buffer',async()=>{
  const f=fixture();
  f.file.size=29*1024*1024;
  const d=await f.resolve(f.ctx.openPDF(f.file));
  assert.equal(f.fullReads,1);
  assert.equal(f.slices.length,0);
  assert.equal(f.tasks[0].options.data.byteLength,f.file.size);
  await d.destroy();
});
test('unavailable worker support leaves worker creation to PDF.js',async()=>{
  const f=fixture();
  f.mod.PDFWorker=class {constructor(){throw Error('blocked');}};
  const d=await f.resolve(f.ctx.openPDF(f.file));
  assert.ok(!('worker' in f.tasks[0].options));
  await d.destroy();assert.equal(f.timers.size,0);
});

test('failed and short first reads retry once with the whole file, without acquiring a shared worker',async()=>{
  for(const fails of [true,false]){
    const f=fixture();
    f.file.slice=()=>({arrayBuffer:async()=>{if(fails) throw Error('range unavailable');return new ArrayBuffer(7);}});
    const pending=f.ctx.openPDF(f.file);
    pending.catch(()=>{});
    await tick();
    assert.equal(f.fullReads,1);
    const doc=await f.resolve(pending);
    assert.equal(f.workers.length,0);
    assert.equal(f.ctx.session(doc).compat,true);
    assert.equal(f.tasks[0].options.isImageDecoderSupported,false);
    await doc.destroy();
  }
});

test('a closed document is invalidated immediately; stale range completions cannot poison the shared worker',async()=>{
  for(const fail of [true,false]){
    const f=fixture(), read=Promise.withResolvers(), disposal=Promise.withResolvers();
    const d=await f.resolve(f.ctx.openPDF(f.file));
    const t=f.tasks[0],range=t.options.range;
    t.destroy=()=>disposal.promise;
    const originalSlice=f.file.slice;
    f.file.slice=()=>({arrayBuffer:()=>read.promise});
    const delivery=range.requestDataRange(2,8);
    const done=d.destroy();
    assert.equal(f.ctx.session(d).broken,true);
    if(fail) read.reject(Error('late range error'));
    else read.resolve(new ArrayBuffer(6));
    await delivery;
    assert.deepEqual(range.chunks,[]);
    disposal.resolve();await done;
    f.file.slice=originalSlice;
    const fresh=await f.resolve(f.ctx.openPDF(f.file));
    assert.equal(f.workers.length,1);
    assert.equal(f.ctx.session(fresh).broken,false);
    await fresh.destroy();
  }
});

test('a late short read stops concurrent ranges, retires the decoder and closes the document once',async()=>{
  const f=fixture(), late=Promise.withResolvers();
  const d=await f.resolve(f.ctx.openPDF(f.file));
  const range=f.tasks[0].options.range;
  f.file.slice=(a,b)=>({arrayBuffer:async()=>a===2?late.promise:new ArrayBuffer(b-a-1)});
  const lag=range.requestDataRange(2,8);
  await range.requestDataRange(17,32);
  assert.equal(f.ctx.session(d).broken,true);
  late.resolve(new ArrayBuffer(6));await lag;
  assert.deepEqual(range.chunks,[]);
  const next=await f.resolve(f.ctx.openPDF(f.file));
  assert.notEqual(f.tasks[0].options.worker,f.tasks[1].options.worker);
  await d.destroy();assert.equal(f.tasks[0].closes,1);
  await next.destroy();
});

test('hung disposal retires its decoder; the next load never borrows it',async()=>{
  const f=fixture();
  const d=await f.resolve(f.ctx.openPDF(f.file));
  f.tasks[0].destroy=()=>new Promise(()=>{});
  const closed=d.destroy();
  await tick();f.fire(2500);
  await assert.rejects(closed,{name:'TimeoutError'});
  const next=await f.resolve(f.ctx.openPDF(f.file));
  assert.equal(f.workers.length,2);
  f.fire(0);assert.equal(f.workers[0].destroyed,true);
  await next.destroy();
});

test('a timed-out task cannot prompt for passwords or replace the fallback with a late result',async()=>{
  const f=fixture();
  const pending=f.ctx.openPDF(f.file);
  await tick();
  f.fire(35000);
  await tick();
  const old=f.tasks[0];
  old.onPassword?.(()=>{});
  assert.equal(f.prompts.length,0);
  old.resolve(old.doc);
  const doc=await f.resolve(pending);
  assert.equal(doc,f.tasks[1].doc);
  assert.equal(f.ctx.session(doc).compat,true);
  assert.equal(old.closes,1);
  assert.equal(f.tasks.length,2);
  await doc.destroy();
});

test('quiet recovery and rejected passwords do not prompt again or retry the document',async()=>{
  for (const quiet of [true,false]) {
    const f=fixture(), pending=f.ctx.openPDF(f.file,false,quiet);
    await tick();
    const t=f.tasks[0];
    t.onPassword(result=>{
      assert.equal(typeof result,quiet?'object':'string');
      t.reject(Error('cancelled'));
    });
    await assert.rejects(pending,/cancelled/);
    assert.equal(f.prompts.length,quiet?0:1);
    assert.equal(f.tasks.length,1);
  }
});

test('a malformed PDF is not loaded twice, while transient failures are retried only once',async()=>{
  for (const name of ['InvalidPDFException','WorkerError']) {
    const f=fixture(), pending=f.ctx.openPDF(f.file);
    const rejected=assert.rejects(pending,/rejected/);
    await tick();
    f.tasks[0].reject(Object.assign(Error('rejected'),{name}));
    await tick();
    if(name==='WorkerError') {
      assert.equal(f.tasks.length,2);
      assert.equal(f.tasks[1].options.enableHWA,false);
      f.tasks[1].reject(Error('rejected'));
    }
    await rejected;
    assert.equal(f.tasks.length,name==='WorkerError'?2:1);
  }
});

test('failure during opening retires the shared worker only after other users finish',async()=>{
  const f=fixture();
  const first=await f.resolve(f.ctx.openPDF(f.file));
  const second=f.ctx.openPDF(f.file);
  await tick();
  const t=f.tasks[1];
  t.destroy=()=>{throw Error('unexpected transport disposal error');};
  await t.options.range.requestDataRange(-1,9);
  const retry=await f.resolve(second);
  assert.equal(f.ctx.session(retry).compat,true);
  assert.equal(f.workers[0].destroyed,false);
  const third=await f.resolve(f.ctx.openPDF(f.file));
  assert.equal(f.workers.length,2);
  await first.destroy();
  f.fire(0);
  assert.equal(f.workers[0].destroyed,true);
  assert.equal(f.workers[1].destroyed,false);
  await Promise.all([retry.destroy(),third.destroy()]);
});
test('a stalled initial slice can fall back in quiet mode and ignore late file completion',async()=>{
  const f=fixture(), read=Promise.withResolvers();
  f.file.slice=()=>({arrayBuffer:()=>read.promise});
  const pending=f.ctx.openPDF(f.file,false,true);
  await tick();f.fire(5200);
  const d=await f.resolve(pending);
  assert.equal(f.ctx.session(d).compat,true);
  read.reject(Error('stale read'));await tick();
  assert.equal(f.tasks.length,1);
  await d.destroy();
});

test('dense page trees avoid a serial scan while sparse and ambiguous headers stay on ranges',async()=>{
  const f=fixture(), header='/Type /Pages /Kids ['+'42 0 R '.repeat(40)+'] endobj';
  assert.equal(f.ctx.flatPages(new ArrayBuffer(0)),false);
  assert.equal(f.ctx.flatPages(new TextEncoder().encode('/Type /Pages /Kids [2 0 R] endobj').buffer),false);
  f.file.slice=()=>({arrayBuffer:async()=>{
    const bytes=new Uint8Array(chunk);
    bytes.set(new TextEncoder().encode(header));
    return bytes.buffer;
  }});
  const d=await f.resolve(f.ctx.openPDF(f.file));
  assert.equal(f.fullReads,1);
  assert.equal(f.tasks[0].options.data.length,f.file.size);
  assert.equal(f.ctx.session(d).compat,false);
  await d.destroy();
});
