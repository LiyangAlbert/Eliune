'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const src=fs.readFileSync(require('node:path').join(__dirname,'../src/main.js'),'utf8');
function section(a,b) {
  const i=src.indexOf(a),j=src.indexOf(b,i+1);
  assert.ok(i>=0 && j>i);
  return src.slice(i,j);
}
const surface=(width=3840,height=2160)=>({width,height});
function fixture(modestMemory=true) {
  const timers=new Set(), dom={}, page={ink:[],ratio:16/9}, strokes=[];
  const s=vm.createContext({
    modestMemory,meta:{page:1},priorityNeighbor:2,show:true,
    cache:new Map(),thumbCache:new Map(),thumbnails:new Set(),
    prvFrame:null,baseImage:null,lastGood:null,
    setTimeout(fn){timers.add(fn);return fn;},
    canvas:surface,
    stamp(c,img,max){c.width=Math.min(img.width,max);c.height=Math.round(c.width*img.height/img.width);},
    current:()=>page,inkFrame:0,sendScreen:()=>{},drawInk:c=>strokes.push(c),
    $:id=>dom[id]??=surface(),qa:()=>[],q:()=>dom.ink??=surface(),
  });
  vm.runInContext([
    section('function releaseCanvas(', 'function staleJobs('),
    section('function refreshInk()', 'function updateThumb('),
  ].join('\n'),s);
  return {s,page,dom,strokes,drain(){
    for(const t of [...timers]) {timers.delete(t);t();}
  }};
}
const pixels=map=>[...map.values()].reduce((sum,c)=>sum+c.width*c.height,0);
test('180 turns discard old buffers without releasing the current or predicted frame',()=>{
  for (const modest of [true,false]) {
    const {s,drain}=fixture(modest), frames=[];
    for (let i=1;i<=180;i++) {
      s.meta.page=i;s.priorityNeighbor=i+1;
      const here=surface(1920,1080),next=surface(1920,1080);
      frames.push(here,next);
      s.remember(s.cache,i,here,7);s.remember(s.cache,i+1,next,7);
      s.remember(s.cache,i+3,surface(1280,720),7);
      drain();
      assert.equal(s.cache.get(i).width,1920);
      assert.equal(s.cache.get(i+1).width,1920);
      assert.ok(s.cache.size<=(modest?4:5));
      assert.ok(pixels(s.thumbCache)<=(modest?3000000:6800000));
      assert.ok(![...s.thumbCache.keys()].some(key=>s.cache.has(key)));
    }
    assert.ok(frames.slice(0,340).every(f=>f.width===1 && f.height===1));
  }
});
test('a borrowed live surface survives eviction and cache promotion never frees the new frame',()=>{
  const {s,drain}=fixture();
  const good=surface(),proxy=surface(384,216),newFrame=surface();
  s.baseImage=good;s.lastGood={frame:good};s.prvFrame=good;
  s.remember(s.cache,9,good,7);
  s.remember(s.thumbCache,1,proxy,82);
  s.remember(s.cache,1,newFrame,7);
  drain();
  assert.equal(good.width,3840);
  assert.equal(newFrame.width,3840);
  assert.equal(proxy.width,1);
  assert.ok(!s.thumbCache.has(1));
  s.releaseDeckSurfaces();
  assert.equal(newFrame.width,1);
});
test('4K annotation storage is lazy, bounded and freed immediately after erase',()=>{
  const {s,page,dom,strokes}=fixture();
  s.baseImage=surface();
  s.refreshInk();
  assert.equal(dom.ink.width,1);assert.equal(strokes.length,0);
  page.ink.push({points:[[.5,.2]]});s.refreshInk();
  assert.equal(dom.ink.width,1920);assert.equal(dom.ink.height,1080);
  assert.equal(strokes.length,1);
  page.ink=[];s.refreshInk();
  assert.equal(dom.ink.width*dom.ink.height,1);
});
test('a late pointer notification cannot finish another gesture or edit the next page',()=>{
  const moved={},origin={},canvas={releasePointerCapture(){}};
  let commits=0;
  const s=vm.createContext({
    current:()=>origin,lastPointer:{page:origin,tool:'erase',id:7,canvas},
    stroke:null,inkChanged:()=>commits++
  });
  vm.runInContext(section('function finishPointer(', 'addEventListener("blur"'),s);
  s.finishPointer({pointerId:8,currentTarget:canvas});
  assert.ok(s.lastPointer);
  s.finishPointer();
  assert.equal(commits,1);assert.equal(s.lastPointer,null);
  s.lastPointer={page:moved,tool:'erase',id:7,canvas};
  s.finishPointer();assert.equal(commits,1);
});
test('a delayed input from a previous page cannot write over the current note',()=>{
  const editor={hidden:false,dataset:{page:'2'},value:'new'}, live={}, page={note:'original'};
  const s=vm.createContext({$:id=>id==='liveNote'?live:editor,current:()=>page,show:false,meta:{page:3},stats(){},dirty(){}});
  vm.runInContext(section('function onNote(', '$("editor").oninput'),s);
  s.onNote({target:editor});assert.equal(page.note,'original');
  editor.dataset.page='3';editor.hidden=true;
  s.onNote({target:editor});assert.equal(page.note,'original');
  editor.hidden=false;s.onNote({target:editor});assert.equal(page.note,'new');
});
