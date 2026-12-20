'use strict';
// Run after python3 src/build.py, alongside tests/powerpoint.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const fromSrc = require('node:module').createRequire(path.join(__dirname,'../src/package.json'));
const {DOMParser,XMLSerializer,Element} = fromSrc('@xmldom/xmldom');
const {unzipSync,zipSync,strFromU8,strToU8} = fromSrc('fflate');
const bytes = fs.readFileSync(path.join(__dirname,'fixtures/steps.dat'));
const code = fs.readFileSync(path.join(__dirname,'../docs/engine/powerpoint.js'));
const api = import('data:text/javascript;base64,'+code.toString('base64'));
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
function modify(parts,key,original,replacement) {
  const xml = strFromU8(parts[key]), next = xml.replace(original,replacement);
  assert.notEqual(xml,next);
  parts[key]=strToU8(next);
}
async function setup(t, data=bytes) {
  const previous = globalThis.document;
  const state = {templates:0};
  globalThis.document = {
    createElement(tag) {
      if (tag==='canvas') return {getContext:()=>null};
      // Warming must never connect a host or make a decoder.
      assert.equal(tag,'template');
      return {
        set innerHTML(markup) {
          state.templates++;
          const svg = new DOMParser().parseFromString(markup.replaceAll('<video controls ','<video controls="" '),'image/svg+xml').documentElement;
          svg.style={};
          svg.querySelectorAll = selector=>svg.getElementsByTagName(selector);
          this.content={querySelector:()=>svg};
        }
      };
    }
  };
  t.after(()=>{
    if (previous===undefined) delete globalThis.document;
    else globalThis.document=previous;
  });
  const deck = await (await api).openDeck(new File([data],'slides.pptx'));
  t.after(()=>deck.destroy());
  return {deck,state};
}
const player = (deck,preview=false) => deck.player({preview,auto:()=>false,reduced:()=>true,update(){}});

test('warm plans are reused without sharing cursor state or retaining speaker notes',async t=>{
  const {deck,state}=await setup(t);
  for (const id of [0,1.2,-3,4,null]) assert.equal(deck.warm(id),false);
  assert.equal(deck.isWarm(1),false);
  assert.equal(deck.warm(1),true);
  assert.equal(deck.warm(1),true);
  const edit=player(deck,true),show=player(deck);
  edit.show(1,null,null,0,true);
  assert.equal(edit.previewStep(),true);
  show.show(1,null,null,0,true);
  assert.equal(state.templates,1);
  assert.deepEqual([edit.cursor,show.cursor,show.total],[1,0,2]);
  assert.doesNotMatch(show.svg.textContent,/检查动画。/);
  edit.reset();
  assert.equal(show.advance(1),true);
  show.reset();
  assert.equal(deck.isWarm(1),true);
  await deck.destroy();
  assert.equal(deck.isWarm(1),false);
  assert.equal(deck.warm(1),false);
});

test('warming cannot bypass shape triggers or carry an interaction to the next visit',async t=>{
  const parts=unzipSync(bytes);
  modify(parts,'ppt/slides/slide3.xml','nodeType="mainSeq">',
    'nodeType="interactiveSeq"><p:stCondLst><p:cond evt="onClick" delay="0"><p:tgtEl><p:spTgt spid="2"/></p:tgtEl></p:cond></p:stCondLst>');
  const {deck,state}=await setup(t,zipSync(parts));
  const p=player(deck);
  assert.equal(deck.warm(1),true);
  for (let n=0;n<3;n++) {
    p.show(1,null,null,0,true);
    assert.equal(p.total,0);
    assert.equal(p.triggers.get(2).done,0);
    assert.equal(p.trigger(2),true);
    assert.equal(p.triggers.get(2).done,1);
    p.reset();
  }
  assert.equal(state.templates,1);
});

test('warming many pages evicts the least recently used plan',async t=>{
  const parts=unzipSync(bytes);
  for (let i=4;i<=9;i++) {
    parts['ppt/slides/slide'+i+'.xml']=parts['ppt/slides/slide2.xml'];
    parts['ppt/slides/_rels/slide'+i+'.xml.rels']=parts['ppt/slides/_rels/slide2.xml.rels'];
    modify(parts,'ppt/presentation.xml','</p:sldIdLst>',
      '<p:sldId id="'+(400+i)+'" r:id="extra'+i+'"/></p:sldIdLst>');
    modify(parts,'ppt/_rels/presentation.xml.rels','</Relationships>',
      '<Relationship Id="extra'+i+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide'+i+'.xml"/></Relationships>');
  }
  const {deck,state}=await setup(t,zipSync(parts));
  for (let i=1;i<=8;i++) assert.equal(deck.warm(i),true);
  player(deck).show(1,null,null,0,true);
  assert.equal(deck.warm(9),true);
  assert.equal(deck.isWarm(2),false);
  assert.equal(deck.isWarm(1),true);
  assert.equal(state.templates,9);
});

test('warming a media page does not fetch, play or decompress its movie',async t=>{
  const parts=unzipSync(bytes);
  parts['ppt/media/clip.mp4']=require('node:crypto').randomBytes(680000);
  modify(parts,'ppt/slides/slide1.xml','<p:nvPr/></p:nvPicPr>',
    '<p:nvPr><a:videoFile r:link="rId4"/></p:nvPr></p:nvPicPr>');
  modify(parts,'ppt/slides/_rels/slide1.xml.rels','</Relationships>',
    '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/video" Target="../media/clip.mp4"/></Relationships>');
  const blobs=[],create=URL.createObjectURL.bind(URL);
  t.mock.method(URL,'createObjectURL',blob=>{
    if (blob.type==='video/mp4') blobs.push(blob.size);
    return create(blob);
  });
  const {deck,state}=await setup(t,zipSync(parts));
  const requests=t.mock.method(globalThis,'fetch',()=>{throw Error('network');});
  assert.equal(deck.warm(2),true);
  assert.equal(state.templates,1);
  assert.equal(requests.mock.callCount(),0);
  assert.deepEqual(blobs,[0]);
});

test('poster scheduling distinguishes ordinary pages and defers to the timeline for interactive pages',async t=>{
  const parts=unzipSync(bytes);
  const name='ppt/slides/slide1.xml';
  parts[name]=strToU8(strFromU8(parts[name]).replace(/<p:transition[\s\S]*?<\/p:transition>/g,'').replace(/<p:transition[^>]*\/>/g,''));
  const {deck}=await setup(t,zipSync(parts));
  assert.equal(deck.timed(1),true);
  assert.equal(deck.timed(2),false);
  assert.equal(deck.isWarm(1),false);
  assert.equal(deck.timed(999),true);
  assert.equal(deck.background,false);
});

test('large ZIP ranges refer to source slices, never retained arrays or detached files',async t=>{
  const data=unzipSync(bytes);
  const asset=Uint8Array.from({length:620000},(_,i)=>i%249);
  data['ppt/media/probe.jpg']=[asset,{level:0}];
  const {deck}=await setup(t,zipSync(data));
  const pool=player(deck).pool;
  const ranges=pool.thumbnailRanges();
  const [,start,n,len,method]=ranges.find(([name])=>name==='ppt/media/probe.jpg');
  assert.ok(ranges.every(parts=>parts.slice(1).every(Number.isSafeInteger)));
  assert.deepEqual([n,len,method],[asset.length,asset.length,0]);
  assert.deepEqual(zipSync(data).slice(start,start+n),asset);
  await deck.destroy();
  assert.equal(pool.thumbnailRanges(),undefined);
});
