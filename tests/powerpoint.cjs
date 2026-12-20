'use strict';
// Node 20+. Run after npm ci in src/ and python3 src/build.py from the repo root.
// steps.dat is a synthetic PPTX. Physical slide numbers 3, 1, 2 are deliberately
// out of order. The first slide has four effects in two click batches.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const fromSrc = createRequire(path.join(__dirname, '../src/package.json'));
const { DOMParser, XMLSerializer, Element } = fromSrc('@xmldom/xmldom');
const { zipSync, unzipSync, strToU8, strFromU8 } = fromSrc('fflate');
const bytes = new Uint8Array(fs.readFileSync(path.join(__dirname, 'fixtures/steps.dat')));
const notes = [
  '第 1 页，检查动画。\n第一次单击显示蓝、绿两行，随后显示橙色行。\n第二次单击让蓝色行消失。',
  '第 2 页，检查图片与表格。\n核对文字 A & B、α < β。',
  '第 3 页，检查备注。\n这段话只应出现在演讲者的屏幕上。',
];
const titles = ['第一页', '第二页', '第三页'];
const file = data => new File([data], 'steps.pptx', {
  type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
});

// xmldom implements XML but omits the two element traversal getters used by Web-PPT.
Object.assign(globalThis, { DOMParser, XMLSerializer });
function nextElement(node) {
  while (node && node.nodeType !== 1) node = node.nextSibling;
  return node;
}
if (!('firstElementChild' in Element.prototype)) {
  Object.defineProperties(Element.prototype, {
    firstElementChild: { get() { return nextElement(this.firstChild); } },
    nextElementSibling: { get() { return nextElement(this.nextSibling); } },
  });
}

let api, core, PresentationState;
before(async () => {
  const bundle = fs.readFileSync(path.join(__dirname, '../docs/engine/powerpoint.js'));
  api = await import('data:text/javascript;base64,' + bundle.toString('base64'));
  core = await import('../src/node_modules/@web-ppt/core/dist/core.js');
  ({ PresentationState } = await import('../src/node_modules/@web-ppt/viewer-core/dist/viewer-core.js'));
});

function mutate(edit) {
  const parts = unzipSync(bytes);
  edit(parts);
  return zipSync(parts);
}
function replace(parts, key, pattern, value) {
  const original = strFromU8(parts[key]);
  const replacement = original.replace(pattern, value);
  assert.notEqual(replacement, original, 'Missing fixture element in ' + key);
  parts[key] = strToU8(replacement);
}
function verifyOrder(pages) {
  assert.deepEqual(pages.map(p => p.title.slice(0, 3)), titles);
  assert.match(pages[0].text, /蓝色行在第一次单击时出现/);
  assert.match(pages[1].text, /橙色圆形/);
  assert.match(pages[2].text, /投影屏上只应看到标题/);
  for (const p of pages) {
    assert.doesNotMatch(p.title + p.text, /检查动画|核对文字|只应出现在演讲者/);
  }
}

test('PowerPoint package order, speaker-note isolation, tables and transitions', () => {
  const { slides, width, height } = api.inspectDeck(bytes);
  assert.equal(width / height, 16 / 9);
  assert.deepEqual(slides.map(s => s.path), [3, 1, 2].map(i => 'ppt/slides/slide' + i + '.xml'));
  verifyOrder(slides);
  assert.deepEqual(slides.map(s => s.note), notes);
  assert.deepEqual(slides.map(s => s.transition?.type), [undefined, 'push', 'fade']);
});

test('browser module opens the fixture with two animation steps on one page', async t => {
  const deck = await api.openDeck(file(bytes));
  t.after(() => deck.destroy());
  assert.equal(deck.kind, 'pptx');
  assert.equal(deck.numPages, 3);
  assert.equal(deck.stats.steps, 2);
  assert.equal(deck.stats.animated, 1);
  assert.equal(deck.stats.transitions, 2);
  verifyOrder(deck.pages);
  assert.deepEqual(deck.pages.map(s => s.note), notes);
});

test('headless playback resolves click/with/after timing, exits and backtracking', async t => {
  const pres = await core.parse(bytes);
  const state = new PresentationState(pres, { animate: true });
  t.after(() => { state.destroy(); pres.dispose?.(); });
  const groups = core.groupSteps(pres.slides[0].animations);
  assert.deepEqual(groups.map(g => g.map(s => s.trigger)), [['click', 'withPrev', 'afterPrev'], ['click']]);
  assert.equal(groups[1][0].kind, 'exit');
  assert.ok(groups.flat().every(s => s.effect === 'fade' && s.durationMs === 600));
  assert.deepEqual(pres.slides.map(s => s.transition?.type), [undefined, 'push', 'fade']);
  const check = (index, steps, hidden) => {
    assert.equal(state.index, index);
    assert.equal(state.animationDone, steps);
    assert.deepEqual([...state.hiddenElementIds].sort(), hidden);
  };
  check(0, 0, [4, 5, 6]);
  state.next(); check(0, 1, []);
  state.next(); check(0, 2, [4]);
  state.next(); check(1, 0, []);
  state.prev(); check(0, 2, [4]);
  state.prev(); check(0, 1, []);
  state.prev(); check(0, 0, [4, 5, 6]);
  const svg = core.renderSlideToSvg(pres, pres.slides[2]);
  assert.match(svg, /投影屏上只应看到标题/);
  assert.doesNotMatch(svg, /这段话只应出现在演讲者/);
});

test('hidden slides and timed advance follow logical slide order', () => {
  const data = mutate(parts => {
    const key = 'ppt/slides/slide1.xml';
    replace(parts, key, '<p:sld ', '<p:sld show="0" ');
    replace(parts, key, '<p:transition ', '<p:transition advTm="4500" advClick="0" ');
  });
  const { slides } = api.inspectDeck(data);
  assert.deepEqual(slides.map(s => s.hidden), [false, true, false]);
  assert.equal(slides[1].transition.advance, 4500);
  assert.equal(slides[1].transition.click, false);
});

test('saving in display order changes only edited notes and reopens with animation intact', async t => {
  const deck = await api.openDeck(file(bytes));
  t.after(() => deck.destroy());
  const values = ['**修改** A & B · α < β\n\n下一段 ✓', notes[1], ''];
  const saved = await deck.save(values);
  const result = new Uint8Array(saved instanceof Blob ? await saved.arrayBuffer() : saved);
  const original = unzipSync(bytes);
  const updated = unzipSync(result);
  assert.deepEqual(Object.keys(updated).sort(), Object.keys(original).sort());
  const modified = Object.keys(original).filter(k => !Buffer.from(original[k]).equals(updated[k]));
  assert.deepEqual(modified.sort(), ['ppt/notesSlides/notesSlide2.xml', 'ppt/notesSlides/notesSlide3.xml']);
  const copy = await api.openDeck(file(result));
  t.after(() => copy.destroy());
  assert.deepEqual(copy.pages.map(s => s.note), values);
  assert.equal(copy.stats.steps, 2);
  assert.equal(copy.stats.transitions, 2);
  verifyOrder(copy.pages);
  assert.deepEqual(deck.pages.map(s => s.note), notes);
});

test('a deck with no notes can acquire a notes master and linked notes', () => {
  const blank = mutate(parts => {
    for (const key of Object.keys(parts)) {
      if (/^ppt\/notes/.test(key)) delete parts[key];
      else if (/^ppt\/(slides\/)?_rels\/(presentation|slide\d+)\.xml\.rels$/.test(key)) {
        replace(parts, key, /<Relationship [^>]+\/notes(?:Slide|Master)"[^>]*\/>/g, '');
      }
    }
    replace(parts, '[Content_Types].xml', /<Override [^>]*PartName="\/ppt\/notes[^>]*\/>/g, '');
  });
  assert.deepEqual(api.inspectDeck(blank).slides.map(s => s.note), ['', '', '']);
  const saved = api.saveNotes(blank, ['第一页', '', '第三页']);
  const parts = unzipSync(saved);
  assert.ok(parts['ppt/notesMasters/notesMaster1.xml']);
  assert.equal(Object.keys(parts).filter(k => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(k)).length, 2);
  assert.deepEqual(api.inspectDeck(saved).slides.map(s => s.note), ['第一页', '', '第三页']);
});

test('unchanged notes preserve the archive and wrong page counts fail closed', () => {
  assert.deepEqual(api.saveNotes(bytes, notes), bytes);
  assert.throws(() => api.saveNotes(bytes, ['too short']), /页数/);
  const signed = mutate(parts => { parts['_xmlsignatures/sig1.xml'] = strToU8('<Signature/>'); });
  assert.throws(() => api.saveNotes(signed, ['', '', '']), /签名/);
});

test('generating previews never fetches an externally linked picture', async t => {
  const data = mutate(parts => {
    replace(parts, 'ppt/slides/slide1.xml', 'r:embed="rId3"', 'r:link="rId3"');
    replace(parts, 'ppt/slides/_rels/slide1.xml.rels', 'Target="../media/image1.png"',
      'TargetMode="External" Target="https://example.invalid/external.png"');
  });
  const external = [];
  const fetchLocal = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (String(url).startsWith('blob:')) return fetchLocal(url, opts);
    external.push(String(url));
    throw Error('No network access in this test');
  });
  const deck = await api.openDeck(file(data));
  t.after(() => deck.destroy());
  // The asset resolution stage ends exactly where browser image decoding begins.
  const boundary = Error('browser decoding');
  const previous = globalThis.Image;
  globalThis.Image = class { decode() { return Promise.reject(boundary); } };
  t.after(() => {
    if (previous === undefined) delete globalThis.Image;
    else globalThis.Image = previous;
  });
  await assert.rejects(deck.draw(2, 480), e => e === boundary);
  assert.deepEqual(external, []);
});

function testPlayer(t,deck) {
  const player = deck.player({ reduced: () => true, auto: () => false, update() {} });
  // Drive the real cursor with no mounted screen. Only the inert SVG template
  // is needed here. Real browser rendering is covered by the playback check.
  const previous = globalThis.document;
  t.after(() => {
    player.reset();
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
    return deck.destroy();
  });
  globalThis.document = {
    createElement(tag) {
      if (tag === 'canvas') return { getContext: () => null };
      assert.equal(tag, 'template');
      return {
        set innerHTML(markup) {
          const svg = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
          svg.style = {};
          svg.querySelectorAll = selector => svg.getElementsByTagName(selector);
          this.content = { querySelector: () => svg };
        }
      };
    }
  };
  return player;
}

test('PDF companion reads speaker notes in logical order and includes hidden-page flags', async t => {
  const data = mutate(parts => replace(parts, 'ppt/slides/slide1.xml', '<p:sld ', '<p:sld show="0" '));
  const deck = await api.openDeck(file(data), true);
  t.after(() => deck.destroy());
  assert.deepEqual(deck.pages.map(p=>p.note),notes);
  assert.deepEqual(deck.pages.map(p=>p.hidden),[false,true,false]);
  assert.equal(deck.player,undefined);
});

test('a shape trigger stays separate from the main click sequence and can restart', async t => {
  const data = mutate(parts => replace(parts, 'ppt/slides/slide3.xml', 'nodeType="mainSeq">',
    'nodeType="interactiveSeq"><p:stCondLst><p:cond evt="onClick" delay="0"><p:tgtEl><p:spTgt spid="2"/></p:tgtEl></p:cond></p:stCondLst>'));
  const deck = await api.openDeck(file(data));
  const player = testPlayer(t,deck);
  assert.equal(deck.stats.triggers,1);
  player.show(1, null, null, 1);
  assert.equal(player.total,0);
  assert.equal(player.trigger(7),false);
  for (const n of [1,2,1]) {
    assert.equal(player.trigger(2),true);
    assert.equal(player.triggers.get(2).done,n);
    assert.equal(player.done,0);
  }
  assert.equal(player.advance(1),false);
});

test('the Eliune player consumes initial automatic effects exactly once, then waits for clicks', async t => {
  const data = mutate(parts => {
    replace(parts, 'ppt/slides/slide3.xml', 'nodeType="clickEffect"', 'nodeType="withEffect"');
    replace(parts, 'ppt/slides/slide3.xml', 'delay="indefinite"', 'delay="0"');
  });
  const deck = await api.openDeck(file(data));
  const player = testPlayer(t,deck);
  player.show(1, null, null, 1);
  await new Promise(setImmediate);
  assert.deepEqual([player.done, player.total], [0, 1]);
  assert.equal(player.advance(1), true);
  assert.equal(player.done, 1);
  assert.equal(player.advance(1), false);
  assert.equal(player.advance(-1), true);
  assert.equal(player.done, 0);
  assert.equal(player.advance(-1), false);
});

test('inline preview stays on one page, rewinds, and restarts after the last step', async t=>{
  const deck=await api.openDeck(file(bytes));
  const player=testPlayer(t,deck);
  player.hooks.preview=true;
  player.show(1,null,null,0,true);
  assert.equal(player.poster,true);
  for (const [reverse,step] of [[false,1],[false,2],[false,1],[true,0]]) {
    assert.equal(player.previewStep(reverse),true);
    assert.equal(player.id,1);
    assert.equal(player.cursor,step);
  }
  assert.equal(player.previewStep(true),false);
  player.show(2,null,null,0,true);
  assert.equal(player.previewStep(),false);
  assert.equal(player.id,2);
});

test('compressed video is not inflated for opening, statistics or thumbnail records', async t=>{
  const video=Uint8Array.from(require('node:crypto').randomBytes(750000));
  const data=mutate(parts=>{
    parts['ppt/media/clip.mp4']=video;
    replace(parts,'ppt/slides/slide1.xml','<p:nvPr/></p:nvPicPr>',
      '<p:nvPr><a:videoFile r:link="rId4"/></p:nvPr></p:nvPicPr>');
    replace(parts,'ppt/slides/_rels/slide1.xml.rels','</Relationships>',
      '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/video" Target="../media/clip.mp4"/></Relationships>');
  });
  const blobs=[],create=URL.createObjectURL.bind(URL);
  t.mock.method(URL,'createObjectURL',blob=>{
    if (blob.type==='video/mp4') blobs.push(blob);
    return create(blob);
  });
  const deck=await api.openDeck(file(data));
  const player=testPlayer(t,deck);
  assert.equal(deck.stats.media,1);
  assert.equal(deck.stats.steps,2);
  player.show(2,null,null,0,true);
  assert.deepEqual(blobs.map(b=>b.size),[0]);
  const token=player.svg.getElementsByTagName('video')[0].getAttribute('src');
  assert.ok(player.pool.has(token));
  const [url,again]=await Promise.all([player.pool.load(token),player.pool.load(token)]);
  assert.equal(url,again);
  assert.deepEqual(blobs.map(b=>b.size),[0,video.length]);
  assert.deepEqual(new Uint8Array(await (await fetch(url)).arrayBuffer()),video);
  const saved=await deck.save(['新版讲稿',notes[1],notes[2]]);
  assert.deepEqual(unzipSync(saved)['ppt/media/clip.mp4'],video);
});

test('audience media stays muted, aligns exactly on pause and avoids repeated seeks during playback', async t=>{
  const deck=await api.openDeck(file(bytes));
  const player=deck.player({});
  t.after(()=>deck.destroy());
  const local={currentTime:5.071,paused:false,playbackRate:1.25};
  const remote={currentTime:5.145,paused:false,pause(){this.paused=true;}};
  player.views=[local,remote].map((el,i)=>({remote:!!i,layer:{querySelectorAll:()=>[el]}}));
  player.syncMedia();
  assert.equal(remote.currentTime,5.145);
  assert.equal(remote.playbackRate,1.25);
  assert.equal(remote.muted,true);
  local.paused=true;
  player.syncMedia();
  assert.equal(remote.paused,true);
  assert.equal(remote.currentTime,local.currentTime);
  local.currentTime=8.121;
  player.syncMedia();
  assert.equal(remote.currentTime,8.121);
});
