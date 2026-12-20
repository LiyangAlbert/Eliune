'use strict';
// Run with node tests/pptx-notes.cjs after npm ci in src/.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {createRequire} = require('node:module');
const fromSrc = createRequire(path.resolve(__dirname,'../src/package.json'));
const {DOMParser, XMLSerializer} = fromSrc('@xmldom/xmldom');
const {zipSync, unzipSync, strToU8, strFromU8} = fromSrc('fflate');

let inspectDeck, saveNotes;
before(async () => {
  Object.assign(globalThis,{DOMParser, XMLSerializer});
  const compiled = fromSrc('esbuild').buildSync({
    entryPoints:[path.resolve(__dirname,'../src/pptx-notes.js')],
    write:false, bundle:true, platform:'browser', format:'esm'
  });
  const js = Buffer.from(compiled.outputFiles[0].contents).toString('base64');
  ({inspectDeck,saveNotes} = await import('data:text/javascript;base64,'+js));
});

const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const ns = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '+
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="'+office+'"';
function rels(...items) {
  return strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+
    items.map(([id,type,path])=>'<Relationship Id="'+id+'" Type="'+office+'/'+type+'" Target="'+path+'"/>').join('')+
    '</Relationships>');
}
function deck() {
  const xml = src => strToU8(src);
  const parts = {
    '[Content_Types].xml': xml('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    'ppt/presentation.xml': xml('<p:presentation '+ns+'><p:sldIdLst><p:sldId id="256" r:id="rId2"/>'+
      '<p:sldId id="257" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/>'+
      '<p:notesSz cx="6858000" cy="9144000"/></p:presentation>'),
    'ppt/_rels/presentation.xml.rels':rels(['rId1','slide','slides/slide1.xml'],['rId2','slide','/ppt/slides/slide2.xml']),
    'ppt/theme/theme1.xml':xml('<a:theme '+ns+'/>'),
    'ppt/media/image1.png':new Uint8Array([0,4,8,2,0,255]),
  };
  for(const i of [1,2]) {
    parts['ppt/slides/slide'+i+'.xml']=xml('<p:sld '+ns+' show="'+(i-1)+'"><p:cSld><p:spTree><p:sp>'+
      '<p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>'+
      '<p:txBody><a:p><a:r><a:t>题目 '+i+'</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>'+
      '<p:transition advTm="5000" advClick="0" spd="slow"><p:push dir="u"/></p:transition><p:timing/></p:sld>');
  }
  return parts;
}

test('original presentation order, hidden slides and transition timing',()=>{
  const result = inspectDeck(zipSync(deck()));
  assert.equal(result.width,1280);
  assert.equal(result.height,720);
  assert.deepEqual(result.slides.map(s=>[s.title,s.hidden]),[['题目 2',false],['题目 1',true]]);
  assert.deepEqual(result.slides[0].transition,{type:'push',dir:'u',duration:1000,advance:5000,click:false});
});

test('creates missing master and notes with escaped text and blank paragraphs',()=>{
  const original = zipSync(deck());
  const notes = [' **A** < & >\n\nα、β\n结尾  ','第二页'];
  const written = saveNotes(original,notes);
  const parts=unzipSync(written);
  assert.deepEqual(inspectDeck(written).slides.map(s=>s.note),notes);
  assert.ok(parts['ppt/notesMasters/notesMaster1.xml']);
  assert.match(strFromU8(parts['ppt/notesSlides/_rels/notesSlide1.xml.rels']),/\.\.\/slides\/slide2\.xml/);
  assert.match(strFromU8(parts['ppt/presentation.xml']),/notesMasterIdLst/);
  assert.match(strFromU8(parts['[Content_Types].xml']),/notesSlide2\.xml/);
  assert.equal(saveNotes(written,notes),written);
});

test('only edited notes change, retaining graphics, slide XML, timing and unrelated notes content',()=>{
  const parts=unzipSync(saveNotes(zipSync(deck()), ['原稿', '保留格式']));
  const part='ppt/notesSlides/notesSlide1.xml';
  const richText = strFromU8(parts[part]).replace('<a:t>原稿</a:t>','<a:t>原稿</a:t></a:r><a:br/><a:r><a:t>第二行</a:t>')
    .replace('</p:spTree>','<p:sp><p:nvSpPr><p:nvPr><p:ph type="ftr"/></p:nvPr></p:nvSpPr>'+
      '<p:txBody><a:p><a:r><a:t>页脚</a:t></a:r></a:p></p:txBody></p:sp></p:spTree>');
  parts[part] = strToU8(richText);
  const src=zipSync(parts);
  assert.equal(inspectDeck(src).slides[0].note,'原稿\n第二行');
  const out=saveNotes(src,['',undefined]);
  const output=unzipSync(out);
  assert.deepEqual(inspectDeck(out).slides.map(s=>s.note),['','保留格式']);
  assert.match(strFromU8(output[part]),/页脚/);
  for (const name in parts) if(name!==part) assert.deepEqual(output[name],parts[name]);
});

test('rejects damaged relationships, unsafe paths, DTD declarations and note count mismatches',()=>{
  const bad=deck();
  delete bad['ppt/slides/slide1.xml'];
  assert.throws(()=>inspectDeck(zipSync(bad)),/缺少/);
  const unsafe=deck();
  unsafe['../other']=strToU8('irrelevant');
  assert.throws(()=>inspectDeck(zipSync(unsafe)),/目录异常/);
  const dtd=deck();
  dtd['ppt/slides/slide1.xml']=strToU8('<!DOCTYPE root><root/>');
  assert.throws(()=>inspectDeck(zipSync(dtd)),/XML/);
  assert.throws(()=>saveNotes(zipSync(deck()),['漏页']),/不一致/);
});
