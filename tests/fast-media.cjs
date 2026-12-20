'use strict';
// Run with node tests/fast-media.cjs after npm ci in src/.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const src = path.join(__dirname,'../src');
const fromSrc = require('node:module').createRequire(path.join(src, 'package.json'));
const { DOMParser, XMLSerializer, Element } = fromSrc('@xmldom/xmldom');
const { zipSync, unzipSync, strToU8, strFromU8 } = fromSrc('fflate');
let api;
before(async () => {
  Object.assign(globalThis,{DOMParser, XMLSerializer});
  const next = node => {
    while (node && node.nodeType !== 1) node = node.nextSibling;
    return node;
  };
  if (!('firstElementChild' in Element.prototype)) Object.defineProperties(Element.prototype,{
    firstElementChild: {get(){ return next(this.firstChild); }},
    nextElementSibling: {get(){ return next(this.nextSibling); }},
  });
  const result = fromSrc('esbuild').buildSync({
    stdin:{resolveDir:src,contents:`
      export { indexDeck } from './fast-media.js';
      export { inspectDeck } from './pptx-notes.js';
      export { parse, renderSlideToSvg } from '@web-ppt/core';
    `},
    bundle:true, write:false, platform:'browser', format:'esm',
  });
  api = await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
});

// Put an embedded movie behind the fixture's image on *logical* slide 2.
// The bytes are a sentinel for URL loading; no media decoder is involved.
function withMovie() {
  const parts = unzipSync(fs.readFileSync(path.join(__dirname,'fixtures/steps.dat')));
  const edit = (key,a,b) => {
    const xml = strFromU8(parts[key]);
    assert.ok(xml.includes(a));
    parts[key] = strToU8(xml.replace(a,b));
  };
  edit('ppt/slides/slide1.xml','<p:nvPr/></p:nvPicPr>',
    '<p:nvPr><a:videoFile r:link="rId4"/></p:nvPr></p:nvPicPr>');
  edit('ppt/slides/_rels/slide1.xml.rels','</Relationships>',
    '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/video" '+
    'Target="../media/clip.mp4"/></Relationships>');
  parts['ppt/media/clip.mp4'] = strToU8('Eliune media sentinel');
  return zipSync(parts);
}

test('a jump, notes and animation statistics skip untouched media, then viewing reuses the same blobs', async t => {
  const file = withMovie();
  const create = URL.createObjectURL.bind(URL);
  const loaded = [];
  t.mock.method(URL,'createObjectURL',blob => {
    loaded.push(blob.type);
    return create(blob);
  });
  const pres = await api.parse(file);
  t.after(()=>pres.dispose());
  const {pages,stats} = api.indexDeck(pres,api.inspectDeck(file),{
    localAssets(){}, bindShapeTriggers(){ return 0; },
  });
  assert.equal(stats.media,1);
  assert.equal(stats.transitions,2);
  assert.match(pages[1].note,/第 2 页/);
  const render = i => api.renderSlideToSvg(pres,pres.slides[i],{media:'player'});
  assert.match(render(2),/第三页/);
  assert.equal(stats.steps,2);
  assert.equal(stats.animated,1);
  assert.deepEqual(loaded,[]);
  const video = render(1);
  const url = video.match(/<video [^>]*src="(blob:[^"]+)"/)?.[1];
  assert.ok(url);
  assert.equal(await (await fetch(url)).text(),'Eliune media sentinel');
  assert.ok(render(1).includes(url));
  assert.deepEqual(loaded.sort(),['image/png','video/mp4']);
  assert.equal(stats.transitions,2);
});

test('binary decks without XML preserve notes and hidden pages', () => {
  const pres = {width:1280,height:720,slides:[
    {elements:[],notes:'第一页讲稿'},
    {elements:[],hidden:true,notes:'第二页讲稿',transition:{type:'push',advanceAfterMs:500}},
  ]};
  const {pages,stats} = api.indexDeck(pres,null,{localAssets(){},bindShapeTriggers(){return 0;}});
  assert.deepEqual(pages.map(p=>p.note),['第一页讲稿','第二页讲稿']);
  assert.deepEqual(pages.map(p=>p.hidden),[false,true]);
  assert.equal(stats.timed,1);
  assert.equal(stats.transitions,1);
});
