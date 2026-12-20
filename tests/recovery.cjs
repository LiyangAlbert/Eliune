'use strict';
// Run the real foreground renderer with controllable PDF.js tasks and deadlines.
// Resolving a cancelled task late deliberately models an unresponsive worker.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const src=require('node:fs').readFileSync(require('node:path').join(__dirname,'../src/main.js'),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function section(from,to) {
  const i=src.indexOf(from), j=src.indexOf(to,i+1);
  assert.ok(i>=0 && j>i,from);
  return src.slice(i,j);
}
function surface(width=1,height=1) {
  const ctx={
    isContextLost:()=>false,
    drawImage(image){this.image=image;},
  };
  return {width,height,getContext:()=>ctx,cloneNode:()=>surface(),
    replaceWith(next){this.replacement=next;}};
}
function fixture() {
  const timers=new Map(), tasks=[], opens=[], turns=[], messages=[];
  const sessions=new WeakMap();
  function decoder(info={}) {
    const doc={
      numPages:4,loadingTask:{destroyed:false},closes:0,
      async destroy(){this.closes++;this.loadingTask.destroyed=true;},
      async getPage(id) {
        return {
          getViewport:({scale})=>({width:16*scale,height:9*scale}),
          render({canvas}) {
            const task={...Promise.withResolvers(),id,canvas,doc,cancels:0,
              cancel(){this.cancels++;}};
            tasks.push(task);
            return task;
          },
        };
      },
    };
    sessions.set(doc,info);
    return doc;
  }
  const paper={classList:{remove(){}}};
  const s=vm.createContext({
    meta:{order:[3,1,4,2],page:1,pages:[1,2,3,4].map(id=>({
      hidden:id===4,ratio:16/9,note:'note '+id,ink:[],
    }))},
    setTimeout(fn,ms){timers.set(fn,ms);return fn;},clearTimeout:fn=>timers.delete(fn),
    pdf:decoder(),pdfSessions:sessions,file:{name:'local.pdf'},renderNo:1,show:true,
    openPDF(...args){const p=Promise.withResolvers();opens.push({...p,args});return p.promise;},
    isOffice:()=>false,modestMemory:false,route:null,deskPlayer:null,player:null,
    jobs:new Map(),cache:new Map(),thumbCache:new Map(),thumbWork:new Map(),
    operators:new Map(),textJobs:new Map(),failedPosters:new Set(),laterThumbs(){},
    baseImage:null,prvFrame:null,priorityNeighbor:0,renderedID:null,lastMount:0,quick:false,moved:1,performance:{now:()=>10},
    $:()=>paper,q:()=>s.display,display:surface(),document:{createElement:()=>surface()},
    sizePaper(){},refreshInk(){},resolution:()=>1920,pos:()=>s.meta.order.indexOf(s.meta.page),
    go(id,reset){turns.push([id,reset]);s.meta.page=id;s.renderNo++;},
    toast:msg=>messages.push(msg),console:{warn(){}},
  });
  vm.runInContext([
    section('function deadline(','async function openPDF('),
    section('function trackPage(','// Older .folio'),
    section('async function drawPage(','function stampThumb('),
    section('function stopThumb(','function laterThumbs('),
    section('let lastGood=', 'function upcoming('),
    section('function cancelRaster(', 'function onSize('),
    'globalThis.skipped=unavailable;',
  ].join('\n'),s);
  async function expire(timer=timers.keys().next().value) {
    assert.ok(timers.delete(timer),'expected a pending deadline');
    timer();
    await tick();
  }
  return {s,tasks,opens,turns,messages,decoder,timers,expire};
}
test('a stuck page retries at reduced resolution, ignoring a late raster and preserving unrelated work',async()=>{
  const {s,tasks,timers,expire}=fixture();
  const pending=s.paintTarget(1,1,1920);
  await tick();
  const background=s.imageFor(2,640);
  await tick();
  const thumb=surface(320,180);
  s.thumbCache.set(1,thumb);
  await expire();
  assert.equal(tasks[0].cancels,1);
  assert.equal(tasks[1].cancels,0);
  assert.equal(s.baseImage,thumb);
  assert.equal(tasks[2].canvas.width,1280);
  tasks[2].resolve();
  assert.equal(await pending,true);
  tasks[0].resolve();
  tasks[1].resolve();
  await background;
  await tick();
  assert.equal(s.cache.get(1),tasks[2].canvas);
  assert.equal(s.cache.get(2),tasks[1].canvas);
  assert.equal(s.baseImage,tasks[2].canvas);
  assert.equal(s.jobs.size,0);
  assert.equal([...timers.values()][0],32); await expire();assert.equal(thumb.width,1);
  assert.equal(timers.size,0);
});
test('a stale A → B → A timeout cannot cancel the new job for the same page',async()=>{
  const {s,tasks,expire,opens,timers}=fixture();
  const old=s.paintTarget(1,1,1920);
  await tick();
  s.go(2);
  s.staleJobs();
  s.go(1);
  const fresh=s.paintTarget(3,1,1920);
  await tick();
  await expire();
  assert.equal(await old,false);
  assert.equal(tasks[1].cancels,0);
  tasks[0].resolve();
  await tick();
  assert.equal(s.jobs.size,1);
  assert.equal(s.cache.has(1),false);
  tasks[1].resolve();
  assert.equal(await fresh,true);
  assert.equal(s.baseImage,tasks[1].canvas);
  assert.equal(opens.length,0);
  assert.equal(timers.size,0);
});
test('the final retry silently switches to a fresh decoder and clears stale work',async()=>{
  const {s,tasks,opens,decoder}=fixture();
  const old=s.pdf, next=decoder({compat:true});
  const pending=s.paintTarget(1,1,1920);
  await tick();
  for (let i=0;i<2;i++) {
    tasks[i].reject(Error('decode'));
    await tick();
  }
  assert.deepEqual(opens[0].args,[s.file,true,true]);
  const thumb={id:2};
  s.thumbWork.set(2,thumb);
  s.textJobs.set(2,{});
  s.failedPosters.add(2);
  opens[0].resolve(next);
  await tick();
  assert.equal(old.closes,1);
  assert.equal(thumb.cancelled,true);
  assert.equal(s.textJobs.size+s.failedPosters.size+s.thumbWork.size,0);
  assert.equal(tasks[2].doc,next);
  assert.equal(tasks[2].canvas.width,640);
  tasks[2].resolve();
  assert.equal(await pending,true);
  assert.equal(await s.restartPDF(1,1),false);
  assert.equal(opens.length,1);
});
test('a late replacement is discarded after navigation, document change or page count mismatch',async()=>{
  for (const change of ['turn','document','count']) {
    const {s,opens,decoder}=fixture();
    const old=s.pdf, next=decoder({compat:true});
    const pending=s.restartPDF(1,1);
    if (change==='turn') {s.go(2);s.go(1);}
    if (change==='document') s.pdf=decoder();
    if (change==='count') next.numPages++;
    const active=s.pdf;
    opens[0].resolve(next);
    assert.equal(await pending,false,change);
    assert.equal(s.pdf,active);
    assert.equal(next.closes,1);
    assert.equal(old.closes,0);
    assert.equal(s.pdfSessions.get(old).broken,undefined);
  }
});
test('a destroyed compatibility decoder is replaced before any draw, except for password-protected documents',async()=>{
  const {s,decoder,opens,tasks}=fixture();
  s.pdf=decoder({compat:true,auth:true,broken:true});
  s.pdf.loadingTask.destroyed=true;
  assert.equal(await s.restartPDF(1,1),false);
  assert.equal(opens.length,0);
  s.pdf=decoder({compat:true});
  s.pdf.loadingTask.destroyed=true;
  const next=decoder({compat:true}), pending=s.paintTarget(1,1,1600);
  opens[0].resolve(next);
  await tick();
  assert.equal(tasks.length,1);
  assert.equal(tasks[0].doc,next);
  tasks[0].resolve();
  assert.equal(await pending,true);
});
test('an unrenderable page returns to the last frame and skips only on stage until a successful retry',async()=>{
  const {s,opens,tasks,turns,messages}=fixture();
  const good=surface(960,540);
  const snapshot=structuredClone(s.meta);
  s.committed(3,good);
  const pending=s.renderTarget(1,1);
  await tick();
  for (let i=0;i<3;i++) {
    tasks[i].reject(Error('bad page'));
    await tick();
    if (i===1) {opens[0].reject(Error('cannot reopen'));await tick();}
  }
  await pending;
  assert.deepEqual(turns,[[3,true]]);
  assert.equal(s.cache.get(3),good);
  assert.deepEqual({...s.meta,page:1},snapshot);
  assert.equal(s.nextID(),2);
  assert.deepEqual(Array.from(s.turnWindow(1,3)),[2]);
  s.show=false;
  assert.equal(s.nextID(),1);
  s.show=true;
  s.failedPage(1,1,Error('stale'));
  assert.equal(messages.length,1);
  s.committed(1,surface(640,360));
  assert.equal(s.nextID(),1);
});
test('a usable preview survives full-resolution failure without reverting page or notes',()=>{
  const {s,turns}=fixture();
  const preview=surface(320,180);
  s.placePreview(1,preview);
  s.failedPage(1,1,Error('bad resolution'));
  assert.deepEqual(turns,[]);
  assert.equal(s.baseImage,preview);
  assert.equal(s.skipped.size,0);
});
test('a failed blit leaves the old surface intact and a lost destination can be swapped out',()=>{
  const {s}=fixture();
  const dst=surface(960,540), image=surface(1280,720);
  const clone=dst.cloneNode;
  dst.cloneNode=()=>{const c=surface();c.getContext().drawImage=()=>{throw Error('blit');};return c;};
  assert.throws(()=>s.stampPage(dst,image),/blit/);
  assert.equal(dst.replacement,undefined);
  assert.equal(dst.width,960);
  dst.cloneNode=clone;
  image.getContext().isContextLost=()=>true;
  assert.throws(()=>s.stampPage(dst,image));
  assert.equal(dst.replacement,undefined);
  dst.getContext().isContextLost=()=>true;
  const healthy=surface(960,540);
  s.stampPage(dst,healthy);
  assert.equal(dst.replacement.getContext().image,healthy);
  assert.equal(dst.replacement.getContext().globalCompositeOperation,'source-over');
  assert.equal(dst.width,1);
});

test('rapid turns after decoder failure share exactly one replacement owned by the last target',async()=>{
  const {s,decoder,opens}=fixture();
  const old=s.pdf, next=decoder({compat:true});
  const first=s.restartPDF(1,1);
  s.go(2);
  const second=s.restartPDF(2,2);
  assert.equal(opens.length,1);
  opens[0].resolve(next);
  assert.equal(await first,false);
  assert.equal(await second,true);
  assert.equal(s.pdf,next);
  assert.equal(next.closes,0);
  assert.equal(old.closes,1);
});

test('an advancing render may cross the old deadline, but a subsequent stall still triggers recovery',async()=>{
  for (const show of [false,true]) {
    const {s,tasks,expire}=fixture();
    s.show=show;
    s.moved=0;
    const result=s.paintTarget(1,1,1920);
    await tick();
    const job=s.jobs.values().next().value;
    job.progress=3;
    await expire();
    assert.equal(tasks[0].cancels,0);
    job.progress++;
    await expire();
    assert.equal(tasks[0].cancels,0);
    await expire();
    assert.equal(tasks[0].cancels,1);
    tasks[1].resolve();
    assert.equal(await result,true);
    assert.equal(s.baseImage.width,1280);
  }
});
test('a promoted preview has its own progress and the total number of renewals is bounded',()=>{
  const {s}=fixture();
  const poster={progress:12},job={poster},watch=s.paintWatch(job,2);
  assert.ok(watch());
  job.progress=poster.progress+1;
  job.poster=null;
  assert.ok(watch());
  job.progress++;
  assert.equal(watch(),false);
});
test('failed editor draws hide the stale page and expose a retry for the actual page number',()=>{
  const {s}=fixture();
  const visible=new Set(),paper={classList:{add:f=>visible.add(f),remove:f=>visible.delete(f)}},button={};
  s.$=id=>id==='paper'?paper:button;
  s.show=false;
  s.failedPage(s.renderNo,1,Error('bad'));
  assert.ok(visible.has('unpainted'));
  assert.match(button.textContent,/1/);
  assert.ok(s.failedPosters.has(1));
});
