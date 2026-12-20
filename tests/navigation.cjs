'use strict';
// Deterministic navigation tests. Exercise the production scheduler without timers,
// installed codecs or browser-specific animation timing.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const src = require('node:fs').readFileSync(require('node:path').join(__dirname,'../src/main.js'),'utf8');
function section(from, to) {
  const i=src.indexOf(from), j=src.indexOf(to,i+1);
  assert.ok(i>=0 && j>i);
  return src.slice(i,j);
}
function fixture() {
  const timers=new Set(), painted=[], upgraded=[];
  const pages=Array.from({length:8},(_,i)=>({hidden:i===4,ink:[]}));
  const root={classList:{add(){},remove(){}}};
  const s=vm.createContext({
    performance:{now:()=>1000}, navigator:{},document:{hidden:false},window:{},
    thumbCache:new Map(),thumbWork:new Map(),thumbnails:new Set(),cache:new Map(),jobs:new Map(),
    meta:{order:[2,5,7,1,8,3,4,6],pages,page:2,effects:true},pdf:{},
    unavailable:new Set(),lastGood:null,prvFrame:null,laterThumbs(){},route:null,show:false,quick:true,moved:1,renderNo:1,lastTurn:975,
    renderedID:2,baseImage:null,deskPlayer:null,player:null,modestMemory:false,
    $:()=>root, q:()=>null, qa:()=>[], resolution:()=>1600,
    setTimeout:f=>{timers.add(f);return f;},clearTimeout:f=>timers.delete(f),
    isOffice:()=>s.pdf.kind==='pptx',pos:()=>s.meta.order.indexOf(s.meta.page),
    clamp:(x,min,max)=>Math.max(min,Math.min(max,x)),
    renderTarget:(n,id)=>upgraded.push(id), upcoming(){},runThumbs(){},
    placePreview:(id,im)=>painted.push([id,im.width]),stamp(){},canvas:()=>({width:1,height:1}),
  });
  vm.runInContext([
    section('function trackPage(','function canvas('),
    section('function releaseCanvas(','function stampThumb('),
    section('let pendingTurn=', 'function laterThumbs('),
    section('function nextID(', 'function nextPreview('),
    section('function render(navigate=', 'async function renderTarget('),
  ].join('\n')+'\nlastMount=990;',s);
  function go(id){s.meta.page=id;s.render(true);}
  function settle(){for (const t of Array.from(timers)) {timers.delete(t);t();}}
  return {s,go,settle,painted,upgraded,timers};
}
test('prediction follows custom ordering, excludes hidden slides only on stage',()=>{
  const {s}=fixture();
  assert.deepEqual(Array.from(s.turnWindow(1,3)),[5,7,1]);
  s.show=true;
  assert.deepEqual(Array.from(s.turnWindow(1,3)),[7,1,8]);
  s.meta.page=8;
  assert.deepEqual(Array.from(s.turnWindow(-1,4)),[1,7,2]);
});
test('rapid navigation paints cached previews immediately and upgrades only the final target',()=>{
  const {s,go,settle,painted,upgraded,timers}=fixture();
  for(const id of [7,1,8]) s.thumbCache.set(id,{width:576,height:324});
  go(7);const stale=Array.from(timers).at(-1);
  go(1);go(8);go(3);go(1);stale();
  assert.deepEqual(upgraded,[]);
  assert.deepEqual(painted,[[7,576],[1,576],[8,576],[1,576]]);
  settle();
  assert.deepEqual(upgraded,[1]);
});
test('a full-resolution cache hit supersedes pending upgrades without waiting',()=>{
  const {s,go,settle,upgraded}=fixture();
  go(7);s.cache.set(3,{width:1920,height:1080,request:1920});go(3);settle();
  assert.deepEqual(upgraded,[3]);
});
test('presenter never bypasses a click timeline, a video or automatic slide timing',()=>{
  const {s,go,settle,upgraded}=fixture();
  s.show=true;s.pdf={kind:'pptx',timed:id=>id===7||id===8};
  for (const id of s.meta.order) s.thumbCache.set(id,{width:480});
  go(1);go(7);go(8);
  assert.deepEqual(upgraded,[7,8]);
  s.meta.autoSlides=true;go(4);settle();
  assert.deepEqual(upgraded,[7,8,4]);
});
test('cancelled raster requests cannot overwrite a new surface with the same ID',async ()=>{
  const {s}=fixture();
  const resolve=[];
  s.drawPage=()=>new Promise(ok=>resolve.push(ok));
  const old=s.imageFor(7,1600);s.staleJobs([]);
  const next=s.imageFor(7,1600);
  resolve[1]({width:1600,height:900,marker:'new'});await next;
  resolve[0]({width:1600,height:900,marker:'old'});
  assert.equal(await old,null);
  assert.equal(s.cache.get(7).marker,'new');
});
test('at 4K the cache protects the active image and respects its pixel budget',()=>{
  const {s}=fixture();
  for(const i of [2,7,1,8,3,6]) s.remember(s.cache,i,{width:3840,height:2160},7);
  assert.ok(s.cache.has(2));
  assert.ok(s.cache.size*3840*2160<=24000000);
});
test('decoded PDF data is bounded and current-page resources stay alive',()=>{
  const {s}=fixture();s.operators=new Map();let removed=[];
  for(let i=1;i<=26;i++) s.trackPage(i,{cleanup:()=>removed.push(i)});
  assert.equal(s.operators.size,10);
  assert.ok(!removed.includes(2));
  assert.ok(removed.includes(1));
});
test('switching documents or entering presentation cancels any trailing work',()=>{
  const {s,go,settle,upgraded}=fixture();
  go(5);s.cancelTurn();settle();assert.deepEqual(upgraded,[]);
});
