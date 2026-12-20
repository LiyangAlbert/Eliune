'use strict';
// Deterministic failures inside the two independent displays. The real DOM
// playback code runs with a tiny host and a controllable clock/animation driver.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync(
  require('node:path').join(__dirname,'../src/powerpoint.js'),'utf8');
const code = source.slice(source.indexOf('const bounded ='),source.indexOf('const thumbnailWorkerName'))+'\nPlayback';
const tick=()=>new Promise(setImmediate);
function screen() {
  return {
    children:new Set(),
    ownerDocument:{
      createElement() {
        return {
          style:{},attachShadow(){return {append(){}};},
          append(){}, querySelectorAll(){return [];},addEventListener(){},
          remove(){this.parentNode?.children.delete(this); this.parentNode=null;}
        };
      },
      importNode(){return {};}
    },
    querySelector(){return null;},
    insertBefore(el) {
      this.children.add(el);
      el.parentNode=this;
      // Throw *after* insertion to exercise removal of partially mounted hosts.
      if (this.fail) throw Error('projection detached');
    }
  };
}
function fixture() {
  const local=screen(), remote=screen(), timers=new Set(), rolls=[];
  const pres={width:1280,height:720,slides:[{},{},{}]};
  const effect={target:1,trigger:'click',durationMs:100,delayMs:0};
  const plans=new Map([1,2,3].map(id=>[id,{
    svg:{},groups:id===2 ? [] : [[{...effect}],[{...effect}]],buttons:new Map(),
  }]));
  const resolveHandle=()=>({finished:Promise.resolve(),animations:[],cancel(){}});
  const vmHooks={
    AbortController, DOMException,
    playTransitionControlled:resolveHandle,playGroup:resolveHandle,
    hiddenBefore:(groups,cursor)=>{ rolls.push(cursor);return new Set(); },
    setTimeout(fn,ms,...args){
      const timer={fn:()=>{timers.delete(timer);fn(...args);},ms};
      timers.add(timer);
      return timer;
    },
    clearTimeout(timer){timers.delete(timer);}
  };
  const counters={next:0,warn:0};
  const Playback=vm.runInNewContext(code,vmHooks);
  const player=new Playback(pres,{
    auto:()=>true,reduced:()=>false,update(){},
    next(){counters.next++;},warn(){counters.warn++;}
  },{},plans);
  return {player,local,remote,pres,plans,vmHooks,timers,rolls,counters};
}
test('a failed second mount rolls back both hosts and preserves the last accepted step',async()=>{
  const {player,local,remote,plans}=fixture();
  player.show(1,local,remote,0);
  player.advance(1);
  await tick();
  const before=player.views;
  remote.fail=true;
  assert.throws(()=>player.show(2,local,remote,1),/projection detached/);
  assert.equal(player.views,before);
  assert.equal(player.id,1);
  assert.equal(player.cursor,1);
  assert.deepEqual([...local.children],[before[0].host]);
  assert.deepEqual([...remote.children],[before[1].host]);
  plans.delete(3);
  assert.throws(()=>player.show(3,local,remote,1));
  assert.equal(player.views,before);
  remote.fail=false;
  player.show(2,local,remote,1);
  assert.equal(player.id,2);
  assert.equal(remote.children.size,1);
  assert.equal(local.children.size,1);
});
test('reconnecting a display is atomic, including when its host was lost',()=>{
  const {player,local,remote}=fixture(), next=screen();
  player.show(1,local,remote,0);
  next.fail=true;
  assert.throws(()=>player.remote(next));
  assert.equal(next.children.size,0);
  assert.equal(remote.children.size,1);
  player.views[1].host.remove();
  player.remote(remote);
  assert.equal(remote.children.size,1);
  next.fail=false;
  player.remote(next);
  assert.equal(remote.children.size,0);
  assert.equal(next.children.size,1);
  player.reset();
  assert.equal(local.children.size+next.children.size,0);
});
test('a failed transition cuts to the new frame and leaves one advance timer',async()=>{
  const {player,local,remote,pres,vmHooks,timers,counters}=fixture();
  pres.slides[1].transition={type:'fade',durationMs:100,advanceAfterMs:650};
  player.show(1,local,remote,0);
  let invocation=0;
  vmHooks.playTransitionControlled=()=>{
    if (++invocation===1) throw Error('unsupported transition');
    return {finished:Promise.reject(Error('aborted')),animations:[],cancel(){throw Error('closed');}};
  };
  player.show(2,local,remote,1);
  await tick();
  assert.equal(local.children.size,1);
  assert.equal(remote.children.size,1);
  assert.equal(timers.size,1);
  const stale=[...timers][0];
  assert.equal(stale.ms,650);
  player.show(3,local,remote,1);
  stale.fn();
  assert.equal(counters.next,0);
});
test('interrupted automatic first batch resumes once after explicit reconnection',async()=>{
  const {player,local,remote,plans,vmHooks,timers}=fixture();
  plans.get(1).groups[0][0].trigger='withPrev';
  let count=0;
  const real=vmHooks.playGroup;
  vmHooks.playGroup=()=>{count++; return real();};
  player.show(1,local,remote,0);
  player.pause();
  await tick();
  assert.equal(count,0);
  player.schedule();
  await tick();
  player.schedule();
  await tick();
  assert.equal(count,2);
  assert.equal(player.cursor,1);
  assert.equal(player.done,0);
  assert.equal(timers.size,0);
});
test('failed and stalled groups settle both screens without advancing twice',async()=>{
  const {player,local,remote,vmHooks,timers,rolls,counters,pres}=fixture();
  pres.slides[0].transition={type:'none',advanceAfterMs:250};
  vmHooks.playGroup=el=>{
    if (el===player.views[0].layer) throw Error('bad transform');
    return {finished:new Promise(()=>{}),animations:[],cancel(){}};
  };
  player.show(1,local,remote,0);
  player.advance(1);
  assert.equal(timers.size,1);
  const guard=[...timers][0];
  assert.ok(guard.ms>100);
  guard.fn();
  await tick();
  assert.equal(rolls.filter(i=>i===1).length,2);
  assert.equal(timers.size,0);
  vmHooks.playGroup=()=>({finished:Promise.reject(Error('bad keyframe')),animations:[],cancel(){}});
  player.advance(1);
  await tick();
  assert.equal(player.done,2);
  assert.equal(rolls.filter(i=>i===2).length,2);
  assert.equal(timers.size,1);
  [...timers][0].fn();
  assert.equal(counters.next,1);
});
test('pause and reset cancel stuck animation work even when media and compositor teardown throw',async()=>{
  const {player,local,remote,vmHooks,timers,pres}=fixture();
  pres.slides[0].transition={type:'none',advanceAfterMs:150};
  const broken=()=>{throw Error('closed');};
  vmHooks.playGroup=()=>({finished:new Promise(()=>{}),animations:[{cancel:broken}],cancel:broken});
  player.show(1,local,remote,0);
  for(const view of player.views) view.media=[{pause:broken, load:broken}];
  player.advance(1);
  player.advance(1);
  player.pause();
  await tick();
  assert.equal(timers.size,0);
  assert.equal(player.done,2);
  assert.equal(local.children.size,1);
  assert.equal(remote.children.size,1);
  player.reset();
  await tick();
  assert.equal(timers.size,0);
  assert.equal(local.children.size+remote.children.size,0);
});
test('normal playback completion does not cancel a media command that just started',async()=>{
  const {player,local,remote,vmHooks}=fixture();
  let cancel=0;
  vmHooks.playGroup=()=>({finished:Promise.resolve(),animations:[],cancel:()=>cancel++});
  player.show(1,local,remote,0);
  player.advance(1);
  await tick();
  assert.equal(cancel,0);
});
test('temporary blockers defer automatic advance once without restarting the slide delay',async()=>{
  const {player,local,remote,pres,timers,counters}=fixture();
  pres.slides[1].transition={type:'none',advanceAfterMs:250};
  let blocked=true;
  player.hooks.autoEnabled=()=>true;
  player.hooks.auto=()=>!blocked;
  player.show(2,local,remote,0);
  await tick();
  assert.equal(timers.size,1);
  assert.equal([...timers][0].ms,250);
  for (let i=0;i<4;i++) {
    [...timers][0].fn();
    assert.equal(counters.next,0);
    assert.equal(timers.size,1);
    assert.equal([...timers][0].ms,400);
  }
  blocked=false;
  [...timers][0].fn();
  assert.equal(counters.next,1);
  assert.equal(timers.size,0);
});
test('a blocked automatic advance cannot survive disable, pause, reset or slide replacement',async()=>{
  for (const stop of ['disable','pause','reset','replace']) {
    const {player,local,remote,pres,timers,counters}=fixture();
    pres.slides[1].transition={type:'none',advanceAfterMs:100};
    player.hooks.autoEnabled=()=>true;
    player.hooks.auto=()=>false;
    player.show(2,local,remote,0);
    await tick();
    [...timers][0].fn();
    const retry=[...timers][0];
    if (stop==='disable') player.hooks.autoEnabled=()=>false;
    else if (stop==='replace') player.show(1,local,remote,0);
    else player[stop]();
    player.hooks.auto=()=>true;
    retry.fn();
    await tick();
    assert.equal(timers.size,0);
    assert.equal(counters.next,0);
  }
});
test('shared media leases are released separately on disconnect, reset and partial mount failure',()=>{
  const {player,plans,remote,local}=fixture();
  Object.assign(plans.get(2),{assets:true,media:true});
  const signals=[];
  const bind=player.bindView.bind(player);
  player.bindView=(view,state)=>{
    signals.push(view.lifetime.signal);
    bind(view,state);
  };
  player.show(2,local,remote,0);
  player.remote(null);
  assert.deepEqual(signals.map(s=>s.aborted),[false,true]);
  player.reset();
  player.reset();
  assert.deepEqual(signals.map(s=>s.aborted),[true,true]);
  remote.fail=true;
  assert.throws(()=>player.show(2,local,remote,0),/projection detached/);
  assert.deepEqual(signals.map(s=>s.aborted),[true,true,true,true]);
});
test('a paused audience clip cannot start from a late decode and retries a failed load only on demand',async()=>{
  const {player,vmHooks}=fixture();
  const bind=vm.runInContext('bindDeferred',vmHooks);
  const controller=new AbortController();
  let loads=0, plays=0, complete;
  const clip={
    localName:'video',poster:'still.png',isConnected:true,paused:true,
    getAttribute:key=>key==='src'?'blob:media':'',setAttribute(){},removeAttribute(){},
    play(){plays++;return Promise.resolve();},pause(){}
  };
  const pool={has:url=>url==='blob:media',load(url,signal){
    assert.equal(signal,controller.signal);
    if (++loads===1) return Promise.reject(Error('decoder busy'));
    return new Promise(resolve=>{complete=resolve;});
  }};
  bind({querySelectorAll:()=>[clip]},pool,true,{},controller.signal);
  await assert.rejects(clip.play(),/decoder busy/);
  const pending=clip.play();
  assert.equal(clip.play(),pending);
  assert.equal(loads,2);
  player.syncClip({paused:true},clip);
  complete('blob:decoded');
  await pending;
  assert.equal(plays,0);
  await clip.play();
  assert.equal(plays,1);
  assert.equal(loads,2);
  controller.abort();
  await assert.rejects(clip.play(),{name:'AbortError'});
});
