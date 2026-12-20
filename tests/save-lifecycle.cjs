'use strict';
// Multiple VM tabs share persisted records only. No wall clock, browser or real files.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const src=require('node:fs').readFileSync(require('node:path').join(__dirname,'../src/main.js'),'utf8');
function section(from,to) {
  const i=src.indexOf(from), j=src.indexOf(to,i+1);
  assert.ok(i>=0 && j>i,from);
  return src.slice(i,j);
}
const sample='demo-orpheus';
function store() {
  return {docs:new Map(),files:new Map(),storage:new Map(),puts:[]};
}
function tab(db) {
  const events={}, timers=new Set(), status={setAttribute(){}};
  const noop=()=>{}, listen=(name,fn)=>events[name]=fn;
  const s=vm.createContext({
    document:{hidden:false,addEventListener:listen},addEventListener:listen,
    setTimeout:fn=>{timers.add(fn);return fn;},clearTimeout:fn=>timers.delete(fn),
    $:()=>status,ic:noop,esc:v=>v,storage:db.storage,saveTimer:null,
    prefs:{remember:true},meta:null,file:null,pdf:null,player:null,activeSession:0,
    loading:false,show:false,route:null,thumbTimer:null,resTimer:null,
    thumbWork:new Map(),work:{classList:{remove:noop}},strip:{},toast:noop,
    finishPointer:noop,releaseDeckSurfaces:noop,resetRecovery:noop,cancelTurn:noop,endDeskPreview:noop,staleJobs:noop,setTool:noop,
    list:noop,go:noop,laterThumbs:noop,resumeDisplay:noop,closeAudience:noop,pauseBackground:noop,
    visible:()=>s.meta.order,clamp:(v,l,h)=>Math.max(l,Math.min(h,v)),filterInk:v=>v||[],
    isOffice:(doc=s.pdf)=>doc?.kind==='pptx',DEFAULT_DEMO:sample,DEMO_NOTES_EDITION:3,
    previousOrpheusNotes:[],orpheusNotes028:['old','stock'],
    demoSets:new Map([sample,'demo'].map(key=>[key,{pages:[{title:key,note:'new'},{note:'stock'}]}])),
    async io(name,op,value,key) {
      if (op==='get') return structuredClone(db[name].get(value));
      assert.equal(op,'put');
      const copy=structuredClone(value);
      db.puts.push([name,key]);
      if (s.hold?.name===name) await s.hold.promise;
      db[name].set(key,copy);
    },
  });
  for (const id of ['failedPosters','formattedNotes','attemptedPosters','operators','decodedSlides',
    'cache','jobs','thumbCache','textJobs','thumbnails','undo','redo']) s[id]=new Map();
  vm.runInContext([
    section('let revision =','const cache ='),
    section('function emptyPage()', 'function tile('),
    section('function compact()','function project('),
    section('async function recent(key)','click("doc"'),
  ].join('\n'),s);
  s.edit=note=>{s.meta.pages[0].note=note;s.dirty();};
  s.hide=()=>{s.document.hidden=true;events.visibilitychange();events.pagehide();};
  s.block=name=>s.hold={name,...Promise.withResolvers()};
  s.timers=timers;
  return s;
}
test('clean tabs never overwrite edits on hide, unload or switch, including a legacy sample switch',async()=>{
  const db=store(), a=tab(db), b=tab(db);
  await a.launch();
  await b.recent(sample);
  assert.equal(db.puts.length,1);
  a.edit('new talk');
  await a.flushChanges();
  b.hide();
  await b.recent('demo');
  assert.equal(db.docs.get(sample).pages[0].note,'new talk');
  assert.equal(db.storage.get('last'),'legacy-demo');
  await b.recent(sample);
  assert.equal(db.storage.get('last'),sample);
  assert.equal(b.meta.pages[0].note,'new talk');
  assert.deepEqual(db.puts,[['docs',sample],['docs',sample],['docs','demo']]);
  b.meta.pages[0].note='manual';
  await b.save();
  assert.equal(db.docs.get(sample).pages[0].note,'manual');
});
test('a sample upgrade is written once and retains edited notes',async()=>{
  const db=store();
  db.docs.set(sample,{key:sample,notesEdition:2,pages:[{note:'old'},{note:'custom'}]});
  await tab(db).recent(sample);
  await tab(db).recent(sample);
  assert.equal(db.docs.get(sample).notesEdition,3);
  assert.deepEqual(db.docs.get(sample).pages.map(p=>p.note),['new','custom']);
  assert.deepEqual(db.puts,[['docs',sample]]);
});
test('repeated hide notifications share a write, and a switch flushes a later edit',async()=>{
  const db=store(), t=tab(db);
  await t.launch();
  const gate=t.block('docs');
  t.edit('one');
  t.hide();
  assert.equal(t.timers.size,0);
  assert.equal(db.puts.length,2);
  const switching=t.launch(null,null,null,'demo');
  t.edit('two');
  gate.resolve();
  await switching;
  assert.equal(db.docs.get(sample).pages[0].note,'two');
  assert.equal(db.puts.length,4);
  assert.equal(t.timers.size,0);
});
test('a failed notes transaction remains eligible for the next save',async()=>{
  const db=store(), t=tab(db);
  await t.launch();
  const gate=t.block('docs');
  t.edit('retry');
  const pending=t.flushChanges();
  gate.reject(Error('busy'));
  await pending;
  t.hold=null;
  await t.flushChanges();
  assert.equal(db.docs.get(sample).pages[0].note,'retry');
  t.hide();
  assert.equal(db.puts.length,3);
});
test('a new document cannot be saved until the original file has committed',async()=>{
  for (const fail of [true,false]) {
    const db=store(), t=tab(db), gate=t.block('files');
    const opening=t.launch({kind:'pptx',pages:[{}]},{name:'slides.pptx'},null,'new');
    t.edit('typed while opening');
    t.hide();
    await t.save();
    assert.deepEqual(db.puts,[['files','new']]);
    if (fail) gate.reject(Error('quota'));
    else gate.resolve();
    await opening;
    t.hide();
    assert.equal(db.docs.has('new'),!fail);
    assert.equal(db.storage.get('last'),fail ? undefined : 'new');
    if (!fail) assert.equal(db.docs.get('new').pages[0].note,'typed while opening');
  }
});
