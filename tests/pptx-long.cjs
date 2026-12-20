'use strict';
// Run after python3 src/build.py. Repeat the synthetic photo slide, keeping
// a single compressed image and the original presentation's logical order.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm');
const fromSrc=require('node:module').createRequire(path.join(__dirname,'../src/package.json'));
const {DOMParser,XMLSerializer,Element}=fromSrc('@xmldom/xmldom');
const {zipSync,unzipSync,strToU8,strFromU8}=fromSrc('fflate');
Object.assign(globalThis,{DOMParser,XMLSerializer});
const element=node=>{
  while (node && node.nodeType!==1) node=node.nextSibling;
  return node;
};
if (!('firstElementChild' in Element.prototype)) Object.defineProperties(Element.prototype,{
  firstElementChild:{get(){return element(this.firstChild);}},
  nextElementSibling:{get(){return element(this.nextSibling);}},
});

async function longDeck(t) {
  const parts=unzipSync(fs.readFileSync(path.join(__dirname,'fixtures/steps.dat')));
  let ids='', rels='';
  for (let i=4;i<=54;i++) {
    parts['ppt/slides/slide'+i+'.xml']=parts['ppt/slides/slide1.xml'];
    parts['ppt/slides/_rels/slide'+i+'.xml.rels']=parts['ppt/slides/_rels/slide1.xml.rels'];
    ids+='<p:sldId id="'+(400+i)+'" r:id="extra'+i+'"/>';
    rels+='<Relationship Id="extra'+i+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide'+i+'.xml"/>';
  }
  for (const [key,end,data] of [['ppt/presentation.xml','</p:sldIdLst>',ids],['ppt/_rels/presentation.xml.rels','</Relationships>',rels]])
    parts[key]=strToU8(strFromU8(parts[key]).replace(end,data+end));
  const image='ppt/media/image1.png', bytes=require('node:crypto').randomBytes(660000);
  bytes.set(parts[image]);
  parts[image]=bytes;
  const code=fs.readFileSync(path.join(__dirname,'../docs/engine/powerpoint.js'));
  const api=await import('data:text/javascript;base64,'+code.toString('base64'));
  const deck=await api.openDeck(new File([zipSync(parts)],'long.pptx'));
  t.after(()=>deck.destroy());
  assert.equal(deck.numPages,54);
  return deck;
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const canvas=()=>({getContext:()=>({drawImage(){}}),toDataURL:()=>'data:image/webp;base64,AA=='});
class Image {
  width=900; height=600;
  async decode(){}
}

test('page 28 can replace 27 while both are decoding the same photo, and a late bitmap is closed',async t=>{
  const deck=await longDeck(t);
  let start,finish,count=0,closed=0;
  const decoding=new Promise(resolve=>start=resolve);
  Object.assign(globalThis,{document:{createElement:canvas},Image,createImageBitmap(){
    if (++count===1) {start();return new Promise(resolve=>finish=resolve);}
    return Promise.resolve(new Image());
  }});
  t.after(()=>{delete globalThis.document;delete globalThis.Image;delete globalThis.createImageBitmap;});
  const a={},b={},c={};
  const old=deck.draw(27,352,a);
  await decoding;
  const shared=deck.draw(28,352,b);
  a.task.cancel();
  assert.equal(await old,null);
  assert.equal(count,1);
  b.task.cancel();
  const fresh=deck.draw(28,352,c);
  assert.equal(await shared,null);
  assert.equal((await fresh).width,352);
  finish({close(){closed++;}});
  await tick();
  assert.equal(closed,1);
  for (const n of [54,40,27,28]) assert.equal((await deck.draw(n,352,{})).width,352);
  assert.equal(count,2);
  assert.equal(c.task,null);
});

test('discarded full-size images release their leases while a presenter still owns the same photo',async t=>{
  const deck=await longDeck(t);
  const {pool,pres}=deck.player({});
  const token=JSON.stringify(pres.slides[26]).match(/blob:[^"]+/g).find(url=>pool.has(url));
  assert.ok(token);
  const viewer=new AbortController(), active=pool.load(token,viewer.signal), job={};
  const pending=deck.draw(28,1920,job);
  job.task.cancel();
  assert.equal(await pending,null);
  assert.equal(job.task,null);
  const url=await active;
  assert.equal((await (await fetch(url)).blob()).size,660000);
  viewer.abort();
  await assert.rejects(fetch(url));
});

// Deterministic browser / worker timing for a native decoder which never
// settles. Exercise the production cache, cancellation and fallback code.
function decoder(worker) {
  const source=fs.readFileSync(path.join(__dirname,'../src/powerpoint.js'),'utf8');
  const timers=new Map(),posters=new Map();
  let attempts=0;
  const ctx=vm.createContext({
    ...worker ? {self:{name:'eliune-ppt-thumbnails'}} : {document:{createElement:canvas},Image},
    AbortController,createImageBitmap(){attempts++;return new Promise(()=>{});},
    setTimeout(callback,ms){timers.set(callback,ms);return callback;},clearTimeout(callback){timers.delete(callback);},
  });
  vm.runInContext(source.slice(source.indexOf('const thumbnailWorkerName'),source.indexOf('async function thumbnail(')),ctx);
  return {
    request:job=>ctx.stillFrame('blob:background',posters,{read:()=>({type:'image/jpeg'})},job),
    timeout(){
      assert.equal(timers.size,1);
      const [callback,ms]=timers.entries().next().value;
      assert.ok(ms<1800);
      callback();
    },
    check(){assert.equal(attempts,1);assert.equal(timers.size,0);},
  };
}
test('one stalled poster falls back to Image and the same master is reused for all following slides',async()=>{
  const d=decoder(false), a={}, b={};
  const first=d.request(a),second=d.request(b);
  a.task.cancel();
  assert.equal(await first,'');
  d.timeout();
  const url=await second;
  assert.match(url,/^data:image/);
  for (let i=29;i<=54;i++) assert.equal(await d.request({}),url);
  d.check();
});
test('the worker delegates an unsupported master once without timing out again for every page',async()=>{
  const d=decoder(true);
  const pending=d.request({});
  d.timeout();
  await assert.rejects(pending,/timed out/);
  await assert.rejects(d.request({}),/timed out/);
  d.check();
});
