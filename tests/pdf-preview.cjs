'use strict';
// The real preview scheduler runs against manually completed paints and timers.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const src=require('node:fs').readFileSync(require('node:path').join(__dirname,'../src/main.js'),'utf8');
function section(start,end) {
  const a=src.indexOf(start), b=src.indexOf(end,a+1);
  assert.ok(a>=0 && b>a,start);
  return src.slice(a,b);
}
const drain=()=>new Promise(resolve=>setImmediate(resolve));
const frame=(width=512)=>({width,height:Math.round(width*9/16)});
function fixture() {
  const timers=new Map(), paints=[], modal={open:false};
  const s=vm.createContext({
    document:{hidden:false},navigator:{hardwareConcurrency:8},performance:{now:()=>100},
    $:()=>modal,q:()=>null,pos:()=>s.meta.order.indexOf(s.meta.page),
    isOffice:(d=s.pdf)=>d?.kind==='pptx',clamp:(v,l,h)=>Math.max(l,Math.min(h,v)),
    meta:{order:Array.from({length:40},(_,i)=>i+1),page:1,
      pages:Array.from({length:40},()=>({ink:[]}))},
    jobs:new Map(),cache:new Map(),thumbWork:new Map(),thumbCache:new Map(),
    thumbnails:new Set(),unavailable:new Set(),pdf:{},route:null,show:false,
    quick:false,moved:0,loading:false,modestMemory:false,renderedID:1,baseImage:frame(1600),
    setTimeout(fn,ms){const key={};timers.set(key,{fn,ms});return key;},
    clearTimeout:key=>timers.delete(key),
    stamp(el,img){el.image=img;},
    drawPage(id,small,width,job) {
      const paint={id,small,width,job,...Promise.withResolvers()};
      job.task={cancel(){paint.cancelled=true;}};
      paints.push(paint);
      return paint.promise;
    },
  });
  vm.runInContext([
    section('function deadline(','function flatPages('),
    section('function releaseCanvas(','function thumbWatch('),
    section('let pendingTurn=', 'function warmOffice('),
    section('function nextID(', 'function nextPreview('),
    section('function warmRaster(', 'function onSize('),
    'this.failures=failedPosters;',
  ].join('\n'),s);
  function tile(id) {
    const flags=new Set(['waiting']);
    const classList={contains:f=>flags.has(f),add:f=>flags.add(f),remove:(...fs)=>fs.forEach(f=>flags.delete(f))};
    const el={dataset:{page:String(id)},parentElement:{classList},isConnected:true,closest:()=>null,flags};
    s.thumbnails.add(el);
    return el;
  }
  function fire(ms) {
    const entry=[...timers].find(([,t])=>t.ms===ms);
    assert.ok(entry,'missing timer '+ms);
    timers.delete(entry[0]);
    entry[1].fn();
  }
  return {s,paints,tile,fire,timers};
}

function navigationFixture() {
  const f=fixture(), {s}=f;
  const previews=[];
  const paper={classList:{add(){},remove(){}}};
  Object.assign(s,{
    renderNo:1, deskPlayer:null, player:null, lastGood:null, moved:1, resolution:()=>1600,
    $:id=>id==='paper' ? paper : {open:false},
    placePreview(id,img) {
      previews.push([id,img]);
      s.renderedID=id;
      s.baseImage=img;
    },
    renderTarget(n,id){return s.imageFor(id,s.resolution());},
  });
  vm.runInContext(section('function render(navigate=', 'function cancelRaster('),s);
  s.meta.page=s.renderedID=27;
  return {...f,previews};
}

test('selecting a PDF page promotes its in-flight preview before starting a single full paint',async()=>{
  const {s,paints,tile,previews}=navigationFixture();
  const tile28=tile(28);
  s.runThumbs();
  assert.ok(paints[0].small);
  s.meta.page=28;
  const full=s.render(true);
  assert.equal(s.imageFor(28,1600),full);
  await drain();
  assert.ok(!paints[0].cancelled);
  assert.equal(paints.length,1);
  const preview=frame();
  paints[0].resolve(preview);
  await drain();
  assert.deepEqual(previews,[[28,preview]]);
  assert.equal(tile28.image,preview);
  assert.ok(!tile28.flags.has('waiting'));
  assert.deepEqual(paints.map(p=>[p.id,p.small]),[[28,true],[28,false]]);
  const img=frame(1600);
  paints[1].resolve(img);
  assert.equal(await full,img);
  assert.equal(s.cache.get(28),img);
});

test('an adjacent preview may fill its own tile without replacing the current page',async()=>{
  const {s,paints,tile,previews}=navigationFixture();
  const behind=tile(28);
  s.runThumbs();
  s.meta.page=29;
  const full=s.render(true);
  const preview=frame();
  paints[0].resolve(preview);
  await drain();
  assert.equal(behind.image,preview);
  assert.deepEqual(previews,[]);
  const img=frame(1600);
  paints[1].resolve(img);
  assert.equal(await full,img);
});

test('jumping away cancels a deferred upgrade and ignores its late PDF preview',async()=>{
  const {s,paints,tile,previews}=navigationFixture();
  tile(28);
  s.runThumbs();
  s.meta.page=28;
  const old=s.render(true);
  s.meta.page=38;
  const active=s.render(true);
  assert.ok(paints[0].cancelled);
  paints[0].resolve(frame());
  await drain();
  assert.deepEqual(previews,[]);
  assert.deepEqual(paints.map(p=>[p.id,p.small]),[[28,true],[38,false]]);
  assert.equal(await old,null);
  const img=frame(1600);
  paints[1].resolve(img);
  assert.equal(await active,img);
  assert.equal(s.cache.get(38),img);
});

test('a failed or stalled thumbnail releases the waiting full paint',async()=>{
  for (const failure of ['rejection','timeout']) {
    const {s,paints,tile,previews,fire}=navigationFixture();
    tile(28);
    s.runThumbs();
    s.meta.page=28;
    const full=s.render(true);
    if (failure==='timeout') fire(8500);
    else paints[0].reject(Error('thumbnail failed'));
    await drain();
    assert.deepEqual(paints.map(p=>[p.id,p.small]),[[28,true],[28,false]]);
    const img=frame(1600);
    paints[1].resolve(img);
    assert.equal(await full,img);
    paints[0].resolve(frame());
    await drain();
    assert.deepEqual(previews,[]);
    assert.equal(s.cache.get(28),img);
    assert.equal(s.thumbWork.size,0);
  }
});

test('a burst ending with every predicted PDF page cached still repairs visible gaps',async()=>{
  const {s,paints,tile,timers,fire}=fixture();
  s.meta.page=s.renderedID=28;
  s.quick=true;
  s.lastTurn=90;
  s.moved=1;
  const missed=tile(26);
  for (let id=29;id<=36;id++) s.thumbCache.set(id,frame());
  s.runThumbs();
  assert.equal(paints.length,0);
  const [wake]=timers.values();
  assert.ok(wake && wake.ms>0 && wake.ms<250,'recheck once after the burst');
  s.performance.now=()=>350;
  fire(wake.ms);
  assert.deepEqual(paints.map(p=>p.id),[26]);
  const img=frame();
  paints[0].resolve(img);
  await drain();
  assert.equal(missed.image,img);
  assert.ok(!missed.flags.has('waiting'));
});

test('only the mounted PDF paints while its file write is pending',async()=>{
  const {s,paints,tile}=fixture();
  s.loading=true;
  tile(8);
  s.runThumbs();
  assert.equal(paints.length,0,'previous document is paused');
  const gate=Promise.withResolvers(), noop=()=>{};
  let saved=false, target;
  Object.assign(s,{
    meta:null,pdf:null,activeSession:0,revision:0,saveTimer:null,resTimer:null,
    prefs:{remember:true},storable:true,player:null,strip:{},work:{classList:{remove:noop}},
    finishPointer:noop,resetRecovery:noop,endDeskPreview:noop,setTool:noop,qa:()=>[],
    lastGood:null,prvFrame:null,DEFAULT_DEMO:'demo',
    list(){target=tile(2);},
    go(id){s.renderedID=id;s.baseImage=frame(1600);},
    io(store,op){assert.equal(store,'files');assert.equal(op,'put');return gate.promise;},
    save(){saved=true;},delay:()=>new Promise(()=>{}),
  });
  for (const key of ['formattedNotes','operators','decodedSlides','textJobs','undo','redo'])
    s[key]=new Map();
  vm.runInContext(section('function emptyPage()', 'function tile('),s);
  const opening=s.launch({numPages:10},{name:'slides.pdf'},null,'local');
  await drain();
  assert.equal(s.loading,'savingPDF');
  s.runThumbs();
  assert.deepEqual(paints.map(p=>p.id),[2]);
  const img=frame();
  paints[0].resolve(img);
  await drain();
  assert.equal(target.image,img);
  assert.equal(saved,false);
  assert.equal(s.storable,false);
  gate.resolve();
  await opening;
  assert.equal(saved,true);
  assert.equal(s.storable,true);
});

test('visible tiles displace speculation and respect CPU, memory and in-flight budgets',()=>{
  for (const [cores,modest,capacity] of [[8,false,3],[2,false,2],[8,true,2]]) {
    const {s,paints,tile}=fixture();
    s.navigator.hardwareConcurrency=cores;
    s.modestMemory=modest;
    s.runThumbs();
    assert.equal(paints.length,1);
    assert.equal(paints[0].job.visible,false);
    for (const id of [23,22,21,20]) tile(id);
    s.runThumbs();
    s.runThumbs();
    assert.equal(paints[0].cancelled,true);
    assert.deepEqual([...s.thumbWork.keys()],[20,21,22].slice(0,capacity));
    assert.ok(paints.slice(1).every(p=>p.small && p.job.visible));
    for (const j of s.thumbWork.values()) s.stopThumb(j);
    s.warmRaster(20,1600);
    s.runThumbs();
    assert.deepEqual([...s.thumbWork.keys()],[21,22].slice(0,capacity-1));
  }
});

test('a stalled neighbor neither blocks other tiles nor overwrites a later retry',async()=>{
  const {s,paints,tile,fire}=fixture();
  const old=s.warmRaster(2,1600);
  const [two,three]=[2,3,4,5].map(tile);
  s.runThumbs();
  assert.deepEqual(paints.map(p=>p.id),[2,3,4]);
  const good=frame();
  paints[1].resolve(good);
  await drain();
  assert.equal(three.image,good);
  fire(0);
  assert.equal(paints.at(-1).id,5);
  fire(4000);
  assert.equal(await old,null);
  assert.equal(paints[0].cancelled,true);
  assert.equal(s.jobs.size,0);
  fire(0);
  assert.equal(paints.at(-1).id,2);
  const retry=frame(), late=frame(1600);
  paints.at(-1).resolve(retry);
  await drain();
  paints[0].resolve(late);
  await drain();
  assert.equal(two.image,retry);
  assert.equal(s.thumbCache.get(2),retry);
  assert.equal(s.cache.has(2),false);
  assert.equal(late.width,1);
});

test('a rejected high-resolution prefetch leaves its visible thumbnail eligible',async()=>{
  const {s,paints,tile,fire}=fixture();
  const warm=s.warmRaster(2,1600), target=tile(2);
  paints[0].reject(Error('failed full-resolution paint'));
  assert.equal(await warm,null);
  assert.equal(s.jobs.size,0);
  fire(0);
  assert.equal(paints.length,2);
  assert.equal(paints[1].id,2);
  assert.ok(paints[1].small);
  const img=frame();
  paints[1].resolve(img);
  await drain();
  assert.equal(target.image,img);
  assert.equal(target.flags.size,0);
});

test('a prefetch deadline cannot cancel a page promoted to the editor or projector',async()=>{
  for (const active of ['page','route']) {
    const {s,paints,fire}=fixture();
    const warm=s.warmRaster(2,1600);
    if (active==='page') s.meta.page=2; else s.route=2;
    const requested=s.imageFor(2,1600);
    fire(4000);
    assert.equal(await warm,null);
    assert.equal(paints.length,1);
    assert.ok(!paints[0].cancelled);
    const img=frame(1600);
    paints[0].resolve(img);
    assert.equal(await requested,img);
    assert.equal(s.cache.get(2),img);
  }
});

test('failed and timed-out previews stop waiting and accept a subsequent full paint',async()=>{
  const {s,paints,tile,fire}=fixture();
  s.renderedID=0;
  const [first,bad,slow,good]=[1,2,3,4].map(tile);
  s.runThumbs();
  assert.equal(paints.length,0);
  s.failures.add(1);
  s.runThumbs();
  assert.deepEqual(paints.map(p=>p.id),[2,3,4]);
  paints[0].reject(Error('bad page'));
  const img=frame();
  paints[2].resolve(img);
  await drain();
  fire(8500);
  fire(0);
  assert.equal(good.image,img);
  for (const el of [first,bad,slow]) {
    assert.ok(!el.flags.has('waiting'));
    assert.ok(el.flags.has('missed'));
  }
  const recovered=frame(1600);
  s.cache.set(3,recovered);
  s.runThumbs();
  assert.equal(slow.image,recovered);
  assert.ok(!slow.flags.has('missed'));
  const late=frame();
  paints[1].resolve(late);
  await drain();
  assert.equal(late.width,1);
  assert.equal(slow.image,recovered);
});

test('a slow cover receives a head start but cannot freeze the rest of the strip',()=>{
  const {s,paints,tile,fire}=fixture();
  s.renderedID=0;
  tile(1);tile(2);tile(3);
  s.imageFor(1,1600);
  s.runThumbs();
  assert.equal(paints.length,1);
  s.performance.now=()=>321;
  fire(220);
  assert.deepEqual(paints.map(p=>p.id),[1,2,3]);
});
test('presentation can start at a mounted PDF while saving but never before the first paint or a pending script',()=>{
  const {s}=fixture();
  const noop=()=>{};
  let entered=0;
  Object.assign(s,{dismiss:noop,finishPointer:noop,closeMenu:noop,endDeskPreview:noop,
    current:()=>s.meta.pages[0],window:{},renderNo:1,enter(){entered++}});
  vm.runInContext(section('function begin(practice','function enter()'),s);
  for (const [loading,incomingNotes,renderedID] of [[true,false,1],['savingPDF',true,1],['savingPDF',false,0]]) {
    Object.assign(s,{loading,incomingNotes,renderedID});
    s.begin(true);
    assert.equal(entered,0);
  }
  s.renderedID=1;
  s.begin(true);
  assert.equal(entered,1);
  assert.equal(s.route,1);
});
