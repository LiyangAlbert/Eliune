'use strict';
// Run with node tests/notes.cjs. No browser, build or npm dependencies.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
const start = source.indexOf('function parseNotes(');
const end = source.indexOf('function review(', start);
assert.ok(start >= 0 && end > start, 'Could not isolate parseNotes in src/main.js');

const meta = {
  page: 3,
  pages: Array.from({ length: 6 }, (_, i) => ({ note: '已编辑 ' + (i + 1) })),
};
const before = structuredClone(meta);
const parseNotes = vm.runInNewContext(source.slice(start, end) + '\nparseNotes', {
  meta,
  clamp: (n, min, max) => Math.max(min, Math.min(max, n)),
}, { filename: 'src/main.js', lineOffset: source.slice(0, start).split('\n').length - 1 });

function parse(input, options) {
  const result = parseNotes(input, options);
  assert.deepEqual(meta, before, 'Parsing should not write into the existing deck');
  assert.ok(Number.isInteger(result.heads) && result.heads >= 0);
  // Convert the VM's Map, objects and arrays to this realm before comparing.
  return structuredClone(result);
}
function clean(input, options) {
  const result = parse(input, options);
  assert.deepEqual(result.duplicates, []);
  assert.deepEqual(result.invalid, []);
  return result;
}
function expectPages(input, expected, options) {
  const result = clean(input, options);
  const actual = Object.fromEntries([...result.pages].map(([id, p]) => [id, p.note]));
  assert.deepEqual(actual, expected);
  for (const id of Object.keys(expected)) assert.ok(result.pages.has(Number(id)));
  return result;
}

test('canonical export keeps original page IDs, blank lines, Markdown and duration', () => {
  const input = '\uFEFF## 第2页｜研究设计\r\n\r\n<!-- duration: 35 -->\r\n**第一段。**\r\n\r\n第二段。\r\n## 第5页\r\n<!-- duration：19秒 -->\r\n答疑。';
  const r = expectPages(input, { 2: '**第一段。**\n\n第二段。', 5: '答疑。' });
  assert.equal(r.heads, 2);
  assert.equal(r.pages.get(2).length, 35);
  assert.equal(r.pages.get(5).length, 19);
});

test('sample Markdown imports all six real pages without losing inline emphasis', () => {
  const md = fs.readFileSync(path.join(__dirname, 'orpheus.md'), 'utf8');
  const slides = JSON.parse(fs.readFileSync(path.join(__dirname, '../src/orpheus/slides.json'), 'utf8'));
  const r = clean(md);
  assert.equal(r.pages.size, 6);
  slides.forEach(({ note, duration }, i) => {
    assert.equal(r.pages.get(i + 1).note, note);
    assert.equal(r.pages.get(i + 1).length, duration);
  });
});

for (const [header, page] of [
  ['第1页', 1], ['# 第 2 页', 2], ['## 1. 开场', 1], ['### 4｜实验', 4],
  ['PPT 2', 2], ['Slide 02', 2], ['Page 3', 3], ['P.4', 4], ['幻灯片 5', 5],
  ['P6', 6], ['第3张', 3], ['4 / 6', 4], ['第四页', 4], ['第５页', 5],
  ['**第2页**', 2], ['**Slide 03**', 3], ['【第2页】', 2],
  ['<!-- page: 4 -->', 4], ['<!-- slide: 5 -->', 5],
]) {
  test('page marker ' + header, () => {
    expectPages(header + '\n\n第一行\n第二行', { [page]: '第一行\n第二行' });
  });
}

test('mixed explicit page markers map by original page number, not occurrence', () => {
  expectPages('【第六页】\n结束\n\n# 第１页\n开场\n\nP.4\n例子', {
    6: '结束', 1: '开场', 4: '例子',
  });
});

test('duplicate and out-of-range markers are reported without replacing valid text', () => {
  const r = parse('## 第2页\n先写的\n## 第2页\n重复稿\n## 第7页\n越界\n## 第4页\n可用稿');
  assert.deepEqual(r.duplicates, [2]);
  assert.deepEqual(r.invalid, [7]);
  assert.equal(r.pages.get(2).note, '先写的');
  assert.equal(r.pages.get(4).note, '可用稿');
  assert.ok(!r.pages.has(7));
});

test('unmarked text remains on the current page, including lists and inline formulas', () => {
  const note = '介绍 $p(y \\mid x)$ 与 $x_1 / x_2$。\n\n1. 第一步\n2. 第二步\n\n> 第2页\n\n`## 第4页` 是一个标记。';
  const r = expectPages(note, { 3: note });
  assert.equal(r.heads, 0);
});

test('independent horizontal separators split from page one, inline dashes do not', () => {
  expectPages('开场---引言\n\n---\n\n**讨论**\n段落二\n---\n结束', {
    1: '开场---引言', 2: '**讨论**\n段落二', 3: '结束',
  });
});

test('an empty delimited block reserves its place instead of shifting all later pages', () => {
  const r = clean('第一页正文\n---\n\n---\n第三页正文\n---\n第四页正文');
  assert.equal(r.pages.get(1).note, '第一页正文');
  assert.equal(r.pages.get(2)?.note ?? '', '');
  assert.equal(r.pages.get(3).note, '第三页正文');
  assert.equal(r.pages.get(4).note, '第四页正文');
});

test('duration-only block is retained without shifting a later explicit page', () => {
  const r = clean('## 第1页\n甲\n## 第2页\n<!-- duration: 12 -->\n## 第3页\n丙');
  assert.equal(r.pages.get(2).length, 12);
  assert.equal(r.pages.get(2).note, '');
  assert.equal(r.pages.get(3).note, '丙');
});

test('equal-level headings auto-split only when the count matches the deck', () => {
  const sections = ['起始', '背景', '方法', '结果', '讨论', '结论']
    .map((title, i) => '## ' + title + '\n\n第 ' + (i + 1) + ' 段**正文**');
  const r = clean(sections.join('\n\n'));
  assert.deepEqual([...r.pages.keys()], [1, 2, 3, 4, 5, 6]);
  sections.forEach((section, i) => {
    const body = section.split('\n\n')[1];
    const note = r.pages.get(i + 1).note;
    assert.ok(note.includes(body));
    assert.equal(note.split('**正文**').length, 2);
  });
  const fewer = sections.slice(0, 2).join('\n\n');
  expectPages(fewer, { 3: fewer });
});

test('explicit heading mode starts at the requested page and keeps nested content', () => {
  const body = '第一段\n\n### 细节\n\n- 甲\n- 乙\n\n保留 $x^2$。';
  const r = clean('## 开场\n' + body + '\n\n## 补充\n第二段', { mode: 'headings', start: 3 });
  assert.deepEqual([...r.pages.keys()], [3, 4]);
  assert.ok(r.pages.get(3).note.includes(body));
  assert.ok(r.pages.get(4).note.includes('第二段'));
});

test('a four-backtick fence may contain shorter fences, markers, math and separators', () => {
  const body = [
    '保留下面的原文。',
    '````markdown', '```js', '## 第5页', '---', '<!-- page: 4 -->', '```',
    'P.6', '````', '', '讲解 $a+b$。',
  ].join('\n');
  expectPages('## 第1页\n' + body + '\n## 第2页\n后续', { 1: body, 2: '后续' });
});

test('tilde fences protect manual content even in an unnumbered deck', () => {
  const body = '手稿\n\n~~~text\n---\nSlide 3\n## 第5页\n~~~';
  expectPages(body + '\n---\n后续', { 1: body, 2: '后续' });
});

test('blank input produces no candidates for import', () => {
  assert.equal(clean(' \r\n\n').pages.size, 0);
});

test('explicit pages preserve numerical subheadings and math displays', () => {
  const a = '### 1. 背景\n## 1.2 细节\n$$\nP2\n---\n$$';
  expectPages('## 第1页\n' + a + '\n---\n## 第2页\n后续', {1:a, 2:'后续'});
});
test('inline notes when copying Chinese or English lists from chats', () => {
  expectPages('第1页：开场。\nP.3: 讲解。\n【第５页】补充说明。', {1:'开场。',3:'讲解。',5:'补充说明。'});
});
test('single mode keeps literal page markers intact', () => {
  const s = '第4页\n段落\n---\n第5页\n讨论';
  expectPages(s,{3:s},{mode:'single'});
});
test('explicit list mode preserves a second line, nested bullets and decimals', () => {
  expectPages('1. 开场\n  - 例子\n2、结果\n3.14 是近似值',{3:'开场\n  - 例子',4:'结果\n3.14 是近似值'}, {mode:'list',start:3});
});
test('blank lines split only when selected, and count multiple blank lines once', () => {
  expectPages('第一段\n\n\n第二段\n继续',{4:'第一段',5:'第二段\n继续'}, {mode:'paragraphs',start:4});
});
test('metadata does not create phantom slides', () => {
  expectPages('---\ntitle: 会议报告\n---\n开场\n---\n第二页内容',{1:'开场',2:'第二页内容'});
});
test('import and undo protect manual changes, empty pages, and durations', () => {
  const deck = {pages:[{note:'保留',duration:9},{note:'',duration:0},{note:'原稿',duration:22}]};
  const vmState = {meta:deck,activeSession:1,noteView:()=>{},dirty:()=>{},toast:()=>{}};
  const api = vm.runInNewContext(source.slice(source.indexOf('let lastImport ='),end)+'\n({writeNotes,undoImport})',vmState);
  const batch = [[1,{note:'增补',length:12}],[2,{note:'新稿',length:20}],[3,{note:'',length:null}]];
  assert.equal(api.writeNotes(batch,'blank'),1);
  assert.equal(deck.pages[0].duration,9);
  assert.equal(deck.pages[1].note,'新稿');
  api.undoImport();
  assert.equal(deck.pages[1].duration,0);
  assert.equal(api.writeNotes(batch,'append'),2);
  assert.equal(deck.pages[0].note,'保留\n\n增补');
  deck.pages[1].note = '手改';
  api.undoImport();
  assert.equal(deck.pages[0].note,'保留');
  assert.equal(deck.pages[1].note,'手改');
  assert.equal(deck.pages[2].note,'原稿');
  api.writeNotes(batch,'replace');
  vmState.activeSession++;
  api.undoImport();
  assert.equal(deck.pages[0].note,'增补');
});
test('short header-only notes keep text while longer sections use the body', () => {
  expectPages('## 第1页：开场白。\n## 第2页：背景\n讲解。',{1:'开场白。',2:'讲解。'});
});

const choicePosition = vm.runInNewContext(
  source.slice(source.indexOf('function choicePosition('), source.indexOf('function importChoice(')) +
  '\nchoicePosition'
);
test('import menu opens above a low control and stays inside the right edge', () => {
  const box = { left: 80, top: 50, bottom: 650, width: 670 };
  const rect = choicePosition(box, { left: 615, top: 550, bottom: 585 }, 202, 281);
  assert.equal(rect.up, true);
  assert.equal(rect.top + 281 + 7, 550 - box.top);
  assert.equal(rect.left + 202, box.width - 10);
});
test('import menu flips below a high control', () => {
  const box = { left: 100, top: 110, bottom: 590, width: 570 };
  const rect = choicePosition(box, { left: 126, top: 148, bottom: 183 }, 202, 281);
  assert.equal(rect.up, false);
  assert.equal(rect.top, 183 - box.top + 7);
  assert.equal(rect.left, 26);
  assert.ok(rect.space >= 281);
});
test('short dialogs constrain the import menu so options can scroll', () => {
  const box = { left: 100, top: 100, bottom: 350, width: 490 };
  const rect = choicePosition(box, { left: 105, top: 240, bottom: 275 }, 202, 281);
  assert.equal(rect.up, true);
  assert.equal(rect.left, 10);
  assert.equal(rect.top, 10);
  assert.equal(rect.space, 123);
});
