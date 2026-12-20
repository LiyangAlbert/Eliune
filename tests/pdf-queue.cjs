'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const src=require('node:fs').readFileSync(require('node:path').join(__dirname,'../src/main.js'),'utf8');
function fixture() {
  const timers=new Map(),sent=[],info={file:new Blob(['pdf'])};
  let port;
  const s=vm.createContext({
    Worker:class {
      constructor(url) {port=this;this.url=url;}
      postMessage(message){sent.push(message);}
      terminate(){this.closed=true;}
    },
    URL,ArrayBuffer,location:{href:'https://example.org/Eliune/'},nativeModule:null,
    performance:{now:()=>10},modestMemory:true,meta:{page:28},
    setTimeout(f,ms){timers.set(f,ms);return f;},clearTimeout(f){timers.delete(f);},
  });
  vm.runInContext(src.slice(src.indexOf('function denseFigure('),src.indexOf('function pageText(')),s);
  info.renderer=s.figureWorker(info,54);
  const emit=data=>port.onmessage({data});
  const complete=(key,pixels=new ArrayBuffer(8))=>emit({key,pixels});
  function expire(ms) {
    const timer=Array.from(timers).find(([f,t])=>t===ms);
    assert.ok(timer,'missing timer '+ms);
    timers.delete(timer[0]);timer[0]();
  }
  return {s,info,sent,emit,complete,expire,port,timers};
}
test('complex figures are detected before painting newly received operators across batch boundaries',()=>{
  const {s}=fixture(),scan={index:0,paths:0,depth:0,tiles:0};
  const list={fnArray:[74,74,91,91],lastChunk:false};
  assert.equal(s.denseFigure(list,scan),false);
  assert.equal(s.denseFigure(list,scan),false);
  assert.equal(scan.depth,2);
  assert.equal(scan.paths,2);
  list.fnArray.push(74,76);
  assert.equal(s.denseFigure(list,scan),true);
  assert.equal(s.denseFigure({fnArray:Array(12000)}, {index:0}),true);
});
test('foreground takes the next slot, cancelled paints never displace a new frame and idle memory is released',async()=>{
  const {info,sent,emit,complete,expire,port,timers}=fixture();
  const a={},b={},run=id=>info.renderer.paint(id,2,1,{});
  const stale=info.renderer.paint(9,2,1,a);
  const queued=run(8),front=run(28);
  assert.equal(sent.length,1);
  assert.deepEqual(Object.keys(sent[0]).sort(),['file','pages']);
  emit({ready:true});
  assert.equal(sent[1].id,28);
  a.task.cancel();
  assert.equal(await stale,null);
  complete(sent[1].key);
  assert.equal((await front).byteLength,8);
  assert.equal(sent[2].id,8);
  complete(sent[2].key);
  await queued;
  const old=info.renderer.paint(28,2,1,b);
  b.task.cancel();
  assert.equal(await old,null);
  const latest=run(28);
  complete(sent[3].key);
  const pixels=new ArrayBuffer(8);
  complete(sent[4].key,pixels);
  assert.equal(await latest,pixels);
  expire(20000);
  assert.equal(port.closed,true);
  assert.equal(info.renderer,null);
  assert.equal(timers.size,0);
});
test('a missing, malformed or stalled worker releases all queued pages to the PDF.js fallback',async()=>{
  for (const cause of ['load','fault','key','size','paint','switch']) {
    const {info,emit,complete,expire,port,timers}=fixture();
    const pages=[28,29].map(id=>info.renderer.paint(id,2,1,{}));
    if (cause!=='load') emit({ready:true});
    if (cause==='load') expire(8500);
    if (cause==='fault') port.onerror();
    if (cause==='key') complete(2);
    if (cause==='size') complete(1,new ArrayBuffer(12));
    if (cause==='paint') expire(6500);
    if (cause==='switch') info.renderer.close();
    assert.deepEqual(await Promise.all(pages),[null,null]);
    assert.equal(port.closed,true);
    assert.equal(timers.size,0);
    if (cause!=='switch') assert.ok(info.backoff>10);
    complete(1);
    assert.equal(info.renderer,null);
  }
});
