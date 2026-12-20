'use strict';
// Run after python3 src/build.py, alongside tests/powerpoint.cjs.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const fromSrc=require('node:module').createRequire(path.join(__dirname,'../src/package.json'));
const {DOMParser,XMLSerializer,Element}=fromSrc('@xmldom/xmldom');
const {zipSync,unzipSync}=fromSrc('fflate');
const {randomBytes}=require('node:crypto');
const bytes=fs.readFileSync(path.join(__dirname,'fixtures/steps.dat'));
const code=fs.readFileSync(path.join(__dirname,'../docs/engine/powerpoint.js'));
const api=import('data:text/javascript;base64,'+code.toString('base64'));
Object.assign(globalThis,{DOMParser,XMLSerializer});
function element(node) {
  while (node && node.nodeType!==1) node=node.nextSibling;
  return node;
}
if (!('firstElementChild' in Element.prototype))
  Object.defineProperties(Element.prototype,{
    firstElementChild:{get(){return element(this.firstChild);}},
    nextElementSibling:{get(){return element(this.nextSibling);}},
  });

const name='ppt/media/image1.png';
test('large photos remain File-backed, while saving notes preserves the complete source',async t=>{
  const parts=unzipSync(bytes);
  const image=new Uint8Array(9*1024*1024);
  image.set(parts[name]);
  parts[name]=[image,{level:0}];
  const raw=zipSync(parts);
  const file=new File([raw],'slides.pptx');
  const read=t.mock.method(file,'arrayBuffer');
  const deck=await (await api).openDeck(file,false,raw);
  t.after(()=>deck.destroy());
  const {pool,pres}=deck.player({});
  assert.ok(pool.compact.length<raw.length/10);
  assert.equal(unzipSync(pool.compact)[name],undefined);
  const urls=JSON.stringify(pres.slides).match(/blob:[^"]+/g);
  assert.ok(urls);
  const sizes=await Promise.all(urls.map(url=>fetch(url).then(r=>r.blob()).then(b=>b.size)));
  assert.ok(sizes.includes(image.length));
  assert.equal(read.mock.callCount(),0);
  const saved=await deck.save(['更新讲稿','','']);
  assert.equal(read.mock.callCount(),1);
  assert.deepEqual(unzipSync(saved)[name],image);
  assert.equal((await api).inspectDeck(saved).slides[0].note,'更新讲稿');
  await deck.destroy();
  assert.equal(pool.compact,undefined);
  await assert.rejects(fetch(urls[sizes.indexOf(image.length)]));
});

test('compressed media has one decoder per asset and survives either screen closing first',async t=>{
  const parts=unzipSync(bytes);
  const image=new Uint8Array(randomBytes(2200000));
  parts[name]=image;
  const deck=await (await api).openDeck(new File([zipSync(parts)],'slides.pptx'));
  t.after(()=>deck.destroy());
  const {pool,pres}=deck.player({});
  const token=JSON.stringify(pres.slides).match(/blob:[^"]+/g).find(url=>pool.has(url));
  assert.ok(token);
  const a=new AbortController(), b=new AbortController();
  const first=pool.load(token,a.signal), second=pool.load(token,b.signal);
  a.abort();
  await assert.rejects(first,{name:'AbortError'});
  const url=await second;
  assert.deepEqual(new Uint8Array(await (await fetch(url)).arrayBuffer()),image);
  const c=new AbortController();
  assert.equal(await pool.load(token,c.signal),url);
  const slide={kind:'image',src:token};
  const exportURL=await pool.images(slide,async()=>{
    const captured=slide.src;
    await Promise.resolve();
    assert.equal(slide.src,token);
    return captured;
  });
  assert.equal(exportURL,url);
  b.abort();
  assert.equal((await (await fetch(url)).blob()).size,image.length);
  c.abort();
  await assert.rejects(fetch(url));
  const d=new AbortController();
  const stale=pool.load(token,d.signal);
  d.abort();
  const fresh=pool.load(token,new AbortController().signal);
  await assert.rejects(stale,{name:'AbortError'});
  const replacement=await fresh;
  assert.notEqual(replacement,url);
  await deck.destroy();
  await assert.rejects(fetch(replacement));
  await assert.rejects(pool.load(token),{name:'AbortError'});
});
