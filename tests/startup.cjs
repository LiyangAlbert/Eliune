'use strict';
// Compare the lightweight metadata reader with the independent full DOM path.
const {test,before}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const fromSrc=require('node:module').createRequire(path.resolve(__dirname,'../src/package.json'));
const {DOMParser,XMLSerializer}=fromSrc('@xmldom/xmldom');
const {zipSync,unzipSync,strToU8,strFromU8}=fromSrc('fflate');
const data=fs.readFileSync(path.join(__dirname,'fixtures/steps.dat'));
const slideName='ppt/slides/slide1.xml';
const connector='<p:cxnSp><p:nvCxnSpPr><p:cNvPr name="Line" id="5"/></p:nvCxnSpPr>'+
  '<p:spPr><a:ln w="123"><a:solidFill><a:schemeClr val="accent3"/></a:solidFill></a:ln></p:spPr></p:cxnSp>';
let api;
before(async()=>{
  // Make malformed XML a test failure without printing the expected parser errors.
  class TestParser extends DOMParser {
    constructor(){ super({onError(level,message){ if (level!=='warning') throw Error(message); }}); }
  }
  Object.assign(globalThis,{DOMParser:TestParser,XMLSerializer});
  const source=fs.readFileSync(path.resolve(__dirname,'../src/pptx-notes.js'),'utf8');
  const result=fromSrc('esbuild').buildSync({
    stdin:{contents:source+'\nexport { metadataXML };',resolveDir:path.resolve(__dirname,'../src')},
    bundle:true,write:false,format:'esm',platform:'browser',
  });
  api=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
});
function deck(prepare=xml=>xml) {
  const parts=unzipSync(data);
  const xml=prepare(strFromU8(parts[slideName]).replace('</p:spTree>',connector.repeat(100)+'</p:spTree>'));
  parts[slideName]=strToU8(xml);
  return {bytes:zipSync(parts),xml};
}
test('large shape-heavy slides reuse original XML and preserve metadata, rich text, notes and timing',async()=>{
  const {bytes,xml}=deck(s=>s.replace('<p:spTree>','<p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>'+
    '<p:txBody><a:p><a:r><a:rPr b="1"/><a:t>A &amp; B</a:t></a:r><a:br/><a:r><a:t>第二行</a:t></a:r></a:p></p:txBody></p:sp>'));
  assert.ok(api.metadataXML(xml).length < xml.length/2);
  const actual=await api.inspectForPreview(bytes);
  assert.deepEqual(actual,api.inspectDeck(bytes));
  const slide=actual.slides.find(x=>x.path===slideName);
  assert.equal(slide.xml,xml);
  assert.equal(slide.title,'A & B\n第二行');
});
test('unusual namespaces, alternate syntax, embedded metadata and escaped text take the full parser path',async()=>{
  for (const mutate of [
    x=>x.replace('name="Line"','name="Line &amp; path"'),
    x=>x.replace('<p:spTree>','<p:spTree><!-- <p:spPr> -->'),
    x=>x.replace('<a:ln w="123">','<a:ln w="123"><a:ph type="body"/>'),
    x=>x.replace('<p:cxnSp>','<p:cxnSp><p:control/>'),
    x=>x.replace('<a:ln w="123">','<a:ln w="123"><a:extLst><b:c xmlns:b="urn:test"/></a:extLst>'),
    x=>x.replaceAll('a:','d:').replace('xmlns:a=', 'xmlns:d='),
  ]) {
    const {bytes,xml}=deck(mutate);
    assert.equal(api.metadataXML(xml)===xml,true);
    assert.deepEqual(await api.inspectForPreview(bytes),api.inspectDeck(bytes));
  }
});
test('invalid geometry and XML declarations are never hidden by a preview optimization',async()=>{
  for (const mutate of [
    x=>x.replace('w="123"', 'w="123" w="456"'),
    x=>x.replace('</a:ln>', '</a:unknown>'),
    x=>x.replace('<p:spTree>', '<p:spTree><!DOCTYPE invalid>'),
  ]) {
    const {bytes,xml}=deck(mutate);
    assert.equal(api.metadataXML(xml)===xml,true);
    assert.throws(()=>api.inspectDeck(bytes));
    await assert.rejects(api.inspectForPreview(bytes));
  }
});
