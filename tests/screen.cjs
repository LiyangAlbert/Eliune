'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const src=require('node:fs').readFileSync(require('node:path').join(__dirname,'../src/main.js'),'utf8');
function section(start,end) {
  const i=src.indexOf(start),j=src.indexOf(end,i+1);
  assert.ok(i>=0 && j>i); return src.slice(i,j);
}
function fixture() {
  const mounts=[],alerts=[],stamps=[],remotes=[];
  const el={screenFrame:{style:{},querySelector:()=>null},slide:{width:1},marks:{dataset:{}}};
  const doc={URL:'about:blank',body:{},getElementById:id=>el[id]};
  const window={document:doc,closed:false,close(){this.closed=true;}};
  const s=vm.createContext({
    audience:window,black:false,show:true,route:null,confirmed:true,live:false,
    baseImage:{width:1920},renderedID:3,meta:{page:3},prvFrame:null,
    clearTimeout(){},clearInterval(){},remoteClickTimer:null,watch:1,
    current:()=>({ink:[]}),livePPT:()=>s.live,
    player:{remote:root=>remotes.push(root)},
    stampPage:(dst,image)=>{stamps.push(image);dst.width=image.width;},
    mountAudience:d=>mounts.push(d),protect:mode=>alerts.push(mode),
  });
  vm.runInContext([
    section('function releaseCanvas(', 'function releasePaper('),
    section('function audienceRoot()', 'function livePPT()'),
    section('let audienceDoc=', 'function fullScreen('),
    section('function onScreenLoss(', 'function restoreSurface('),
    'audienceDoc=audience.document;',
  ].join('\n'),s);
  return {s,el,doc,window,alerts,stamps,remotes,mounts};
}
test('the watchdog avoids redundant paints and does not unblank a repaired surface',()=>{
  const {s,el,doc,stamps}=fixture();
  s.sendScreen(true);s.checkAudience();s.sendScreen(false);
  assert.equal(stamps.length,1);
  s.black=true;s.sendScreen(false);
  el.slide.width=1;
  s.onScreenLoss({currentTarget:doc});s.checkAudience();
  assert.equal(el.screenFrame.style.opacity,'0');
  assert.equal(stamps.length,1);
  s.black=false;s.sendScreen(false);
  assert.equal(stamps.length,2);
  assert.equal(el.slide.width,1920);
  assert.equal(el.screenFrame.style.opacity,'1');
});
test('missing root and reloaded blank documents are remounted, a missing live layer is reattached',()=>{
  const {s,doc,el,mounts,remotes,window}=fixture();
  s.live=true;s.checkAudience();
  assert.deepEqual(remotes,[el.screenFrame]);
  delete el.screenFrame;
  s.checkAudience();
  assert.deepEqual(mounts,[doc]);
  const next={...doc};
  window.document=next;s.checkAudience();
  assert.equal(mounts.at(-1),next);
});
test('foreign navigation and closed popups pause the show without altering an unrelated tab',()=>{
  for (const kind of ['closed','same origin','other origin']) {
    const {s,alerts,window,mounts,stamps}=fixture();
    if (kind==='closed') window.closed=true;
    if (kind==='same origin') window.document={URL:'https://example.org/',body:{}};
    if (kind==='other origin') Object.defineProperty(window,'document',{get(){throw Error('cross-origin');}});
    s.sendScreen(true);s.checkAudience();s.checkAudience();
    assert.deepEqual(alerts,['closed']);
    assert.equal(window.closed,kind==='closed');
    assert.equal(s.audience,null);
    assert.equal(mounts.length+stamps.length,0);
  }
});
test('a failed screen blit is retried and persistent failures stop at the reconnect prompt',()=>{
  const {s,alerts,stamps}=fixture();
  const paint=s.stampPage;
  s.stampPage=()=>{throw Error('context unavailable');};
  s.sendScreen(true);
  s.stampPage=paint;
  s.checkAudience();assert.equal(stamps.length,1);
  s.stampPage=()=>{throw Error('lost');};
  s.sendScreen(true);s.checkAudience();s.checkAudience();
  assert.equal(alerts.length,0);
  s.checkAudience();assert.deepEqual(alerts,['closed']);
});
test('a partially loaded turn cannot copy its previous page as the new frame',()=>{
  const {s,stamps}=fixture();
  s.meta.page=4;
  s.sendScreen(true);s.checkAudience();
  assert.equal(stamps.length,0);
  s.renderedID=4;s.baseImage={width:1280};
  s.sendScreen(false);assert.deepEqual(stamps,[s.baseImage]);
});
test('manual extended displays request one confirmation on disconnect, never on first single-screen use',()=>{
  const {s,alerts}=fixture();
  s.screen={isExtended:false};
  s.checkAudience();assert.equal(alerts.length,0);
  s.screen.isExtended=true;s.checkAudience();
  s.screen.isExtended=false;s.checkAudience();s.checkAudience();
  assert.deepEqual(alerts,['changed']);
});
test('blackout disables pointer interactions until the image is visible again',()=>{
  const {s,el}=fixture();
  s.black=true;s.sendScreen(true);
  assert.equal(el.screenFrame.inert,true);
  assert.equal(el.screenFrame.style.pointerEvents,'none');
  s.black=false;s.sendScreen(true);
  assert.equal(el.screenFrame.inert,false);
  assert.equal(el.screenFrame.style.pointerEvents,'');
});
