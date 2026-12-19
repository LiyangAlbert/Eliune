'use strict';
// Node 22+, no browser or packages. Run after a build, from any directory:
// node tests/app.cjs /path/to/entry.html [--brand=NewName] [--legacy]
const assert = require('node:assert/strict'), path = require('node:path');
const vm = require('node:vm'), fs = require('node:fs');
const { webcrypto: crypto } = require('node:crypto');
const { Blob, File } = require('node:buffer');
const filename = path.resolve(process.argv.slice(2).find(x => !x.startsWith('--')) || path.join(__dirname,'../docs/index.html'));
const legacy = process.argv.includes('--legacy'), OLD='demo', NEW='demo-orpheus';
const html=fs.readFileSync(filename,'utf8');
const brand=process.argv.find(x=>x.startsWith('--brand='))?.slice(8);
const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m=>m[1]);
const data = scripts.find(s=>s.includes('const credits='));
const app = scripts.find(s=>s.includes('function launch(') && s.includes('function parseNotes('));
assert.ok(data && app,'Embedded app/data scripts missing. Check the build.');
const offlineBuild = !/const pdfModules\s*=\s*null/.test(data);
const shell=html.slice(0,html.indexOf('<script>'));
assert.match(app,/indexedDB\.open\(\s*["']folio-desktop-v1["']/,'Renamed database prevents legacy access');
assert.match(shell,/<input\b[^>]*\bid=["']files["'][^>]*\.folio\b/i,'Initial file picker no longer accepts .folio');
if (brand) {
  assert.ok(shell.match(/<title>(.*?)<\/title>/)?.[1].includes(brand),'Initial document title missing expected brand');
  const brandMark=shell.match(/<[^>]*class="brand"[^>]*>/)?.[0];
  if(brandMark?.includes('aria-label=')) assert.ok(brandMark.includes(brand),'Incorrect brand aria-label');
  assert.ok(app.includes(brand+' · 观众屏')||app.includes('观众屏')&&!app.includes('Folio · 观众屏'),'Unexpected audience window title');
  if(brand!=='Folio') assert.doesNotMatch(shell+'\n'+app,/\bFolio\b/,'Old brand still visible in UI source');
}
const noop=()=>{}, copy=x=>structuredClone(x), sleep=()=>new Promise(resolve=>setImmediate(resolve));
const stores={docs:new Map(),files:new Map()}, storage=new Map(), elements=new Map();
function node(){
  return {dataset:{},classList:{add:noop,remove:noop,toggle:noop,contains:()=>false},style:{setProperty:noop,removeProperty:noop},
    setAttribute:noop,removeAttribute:noop,scrollTo:noop,getAnimations:()=>[],animate:noop,addEventListener:noop,
    click:noop,append:noop,querySelectorAll:()=>[],querySelector:s=>s===".clr"?node():null, getContext(){return {drawImage:img=>{this.src=img.src;}}}};
}
const document={...node(),body:node(),createElement:node,getElementById(k){if(!elements.has(k))elements.set(k,node());return elements.get(k);}};
let context;
const introducedWrites=[];
function freshVM(){
  elements.clear();
  context=vm.createContext({console,document,File,Blob,TextEncoder,TextDecoder,performance,URL,crypto,atob,btoa,
  addEventListener:noop,setTimeout:noop,clearTimeout:noop,requestAnimationFrame:noop,clearInterval:noop,setInterval:noop,
  navigator:{},innerHeight:900,innerWidth:1500,location:{protocol:offlineBuild?'file:':'https:'},matchMedia:()=>({matches:false}),
  ResizeObserver:class{observe(){}},IntersectionObserver:class{observe(){} disconnect(){}},Image:class{async decode(){assert.ok(this.src);}},
  localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>{if(k.startsWith('folio.introduced.'))introducedWrites.push(k);storage.set(k,v)},removeItem:k=>storage.delete(k)},
  // Local-only replacement for the download button. No network access.
  async fetch(target){
    const basename=String(target).split(/[?#]/)[0].replace(/^\.\//,'');
    assert.match(basename,/^[^/\\]+\.html$/i);
    const source=path.join(path.dirname(filename),basename);
    context.requestedOffline=source;
    return {ok:fs.existsSync(source),text:async()=>fs.readFileSync(source,'utf8')};
  },
  async testIO(table,op,v,key){
    const db=stores[table];
    if(op==='put'){db.set(key,table==='files'?v:copy(v));return key;}
    if(op==='get')return table==='files'?db.get(v):copy(db.get(v));
    if(op==='getAll')return copy([...db.values()]);
    throw Error('Unhandled DB operation '+op);
  },
  capture(parts,name,type){context.downloaded=new File(Array.isArray(parts)?parts:[parts],name,{type});}
});
context.window=context;
}
const run=(s,f='test')=>vm.runInContext(s,context,{filename:f,displayErrors:true});
const state=()=>copy(run('meta'));
const sw=async key=>{context.requested=key;await run('recent(requested)');await sleep();assert.equal(state().key,key,'recent() did not reopen '+key)};
function pack(json,suffix='') {
  const h=Buffer.from(JSON.stringify(json),'utf8');
  return new File(['FOLIO1\n',String(h.length).padStart(10,'0'),h,suffix],'test.folio');
}
async function restore(blob) {context.testFile=blob;await run('restore(testFile)');await sleep();}
async function dropProject(blob){
  const key=state().key;
  context.testFile=blob;
  await run('loadFiles([testFile])');await sleep();
  assert.notEqual(state().key,key,'loadFiles() did not accept .folio or did not create independent copy');
}
async function exportProject(suffix=Buffer.alloc(0)){
  context.downloaded=null;
  await run('project()');
  const file=context.downloaded; assert.ok(file,'project() did not download');
  assert.equal(file.name,state().name+'.folio','Changed the exported extension');
  const header=await file.slice(0,17).text();assert.match(header,/^FOLIO1\n\d{10}$/);
  const n=17+Number(header.slice(7));
  assert.equal(n+suffix.length,file.size,'Project bytes disagree with header');
  assert.ok(Buffer.from(await file.slice(n).arrayBuffer()).equals(suffix),'Project PDF payload was changed');
  return {file,header:JSON.parse(await file.slice(17,n).text())};
}
function notes(){
  const st=state(), md=run('markdown()'), parsed=run('parseNotes(markdown())');
  assert.equal(parsed.pages.size,6); assert.equal(parsed.invalid.length+parsed.duplicates.length,0);
  st.pages.forEach(({title,note,duration},i)=>{
    assert.ok(md.includes('## 第'+(i+1)+'页｜'+title),'Wrong original page number in Markdown');
    const p=parsed.pages.get(i+1);assert.ok(p);
    assert.equal(p.note,note.trim());assert.equal(p.length??0,duration);
  });
}
const images=async()=>Promise.all([1,2,3,4,5,6].map(async id=>{
  const src=(await run('drawPage('+id+',true)')).src;
  assert.ok(src,'drawPage must supply a valid sample image');
  if(!src.startsWith('data:'))assert.ok(fs.existsSync(path.resolve(path.dirname(filename),src.split(/[?#]/)[0])),src+' missing');
  if(state().sampleId===NEW){
    const bundled=src.startsWith('data:');
    if(!bundled)assert.match(path.basename(src.split(/[?#]/)[0]),new RegExp('^orpheus(?:-[a-z0-9_]+)*-'+id+'[.]svg$','i'),'Incorrect page mapping: '+src);
    const actual=bundled?Buffer.from(src.split(',')[1],'base64'):fs.readFileSync(path.resolve(path.dirname(filename),src.split(/[?#]/)[0]));
    const original=fs.readFileSync(path.join(__dirname,'../src/orpheus',id+'.svg'));
    assert.ok(actual.equals(original),'Incorrect Orpheus SVG on page '+id);
  }
  if(offlineBuild) assert.ok(src.startsWith('data:'),'Offline image is not embedded');
  return src;
}));
const stroke={type:'pen',color:'#2159d2',points:[[0.03,0.56],[0.7,0.99]]};
// Frozen 0.2.6 source. 0.2.7 only changed the protagonist name to Orpheus.
const originalChineseNotes=[
  "在色雷斯，有个年轻人叫**俄耳普斯**。他有一把金色的里拉琴。\n\n傍晚，他常常坐在山坡上弹琴。先是几只鸟落在他身边，接着，林子里的鹿也走了出来。等他弹完最后一个音，抬头一看，连山坡上的树，都朝他挪近了几步。",
  "那年，俄耳普斯娶了**欧律狄刻**。婚礼上，他弹了一夜的琴。\n\n新婚不久的一天，欧律狄刻和女伴们到海边去。风从海上来，长草一片一片地倒下去，露出一朵朵红花。\n\n她往前迈了一步。草丛里，一条毒蛇咬中了她的脚踝。女伴们把她抬回家时，她已经没有了呼吸。",
  "俄耳普斯抱起琴，沿着一条通往地下的小路，走进了冥府。\n\n他在冥王和冥后面前拨动琴弦，唱起了他和欧律狄刻短短的婚姻。那些在河边徘徊的亡魂停下了脚步。连永远推着巨石上山的西西弗斯，也坐在石头上听他唱。\n\n“总有一天，我们都会来到这里。请让她回去，**过完她在人间的日子**。”",
  "冥后唤来了欧律狄刻。她的脚伤还没好，走得很慢。\n\n冥王开了口。\n\n“带她回去吧。她会跟在你身后。走出冥府之前，**不要回头看她**。”\n\n两个人一前一后，沿着陡峭的石阶往上走。一路上，谁也没有说话。\n\n走了很久，前方的石壁上，出现了一线天光。",
  "再往前走几步，就到人间了。\n\n俄耳普斯回过头去。\n\n欧律狄刻就在他身后。两个人同时伸出手去。他的手指从她的指间穿过，什么也没握住。\n\n“**再见。**”\n\n这两个字传到他耳边的时候，已经轻得几乎听不见了。她的身影又落回了黑暗里。",
  "俄耳普斯又去找渡船。渡船已经离岸了，船夫没再回来接他。\n\n他在冥河边坐了七天。\n\n后来，有人在海边的草地上见过那把琴。它斜靠着一块石头，一根长草从琴弦之间探了出来。\n\n**风又从海上来。**\n\n一根弦，轻轻响了一声。"
];
const old={version:1,key:OLD,demo:true,name:'多视图学习',page:3,order:[3,2,6,1,5,4],
  pages:Array.from({length:6},(_,i)=>({note:'旧稿 **'+(i+1)+'**\n\n第二段',duration:31+i,hidden:i===3,ink:i===2?[stroke]:[]}))};
function check(deck,id){
  const st=state();
  if(!legacy){assert.equal(st.sampleId,id,'Active sample ID');assert.equal(run('compact().sampleId'),id,'Persisted sample ID');}
  assert.equal(st.pages.length,6);
  if(id===OLD)assert.equal(st.pages[0].title,'多视图学习');
  else assert.equal(st.pages[0].title,'Orpheus','Wrong title for new default sample');
  if(deck)for(const field of ['page','order','pages'])assert.deepEqual(copy(run('compact()'))[field],deck[field],'Lost '+field);
  notes();
}
// Reload into a clean VM, keeping ONLY browser storage across page loads.
async function boot(){
  freshVM();
  run(data,'bundled-data.js');
  const split=app.lastIndexOf('window.addEventListener("resize", closeMenu)');
  assert.ok(split>0,'Expected boot boundary not found');
  // Exercise the real launch/save/recent/project/restore/markdown/parser/drawPage code.
  // Replace only UI rendering, IDB access and the final browser download.
  run(app.slice(0,split),'bundled-app.js');
  run('io=testIO; download=capture; list=noteView=render=updateLaser=revealPage=()=>{};');
  run('openPDF=async file=>({numPages:2,destroy:async()=>{}}); pageText=async()=>{};');
  run(app.slice(split),'bundled-startup.js');
  await sleep();
  assert.ok(state(),'Boot did not choose a project');
  if(brand)assert.ok(document.title.includes(brand),'Incorrect live title');
  run('pick(false)');assert.ok(elements.get('files').accept.split(',').includes('.folio'),'File picker does not allow .folio');

}
const last=()=>JSON.parse(storage.get('folio.last')||'null');
function expectLast(key){
  assert.equal(last(),key,'Unexpected persisted last key');
  assert.deepEqual(introducedWrites,[],'Boot must not rely on or set introduced markers');
}
// Call the real handlers but intercept the menu rather than using a browser.
async function menuEntries(id){
  const button=elements.get(id);
  assert.equal(typeof button?.onclick,'function','Missing '+id+' handler');
  const previous=run('menu');
  context.menuRows=null;
  run('menu=(el,items)=>globalThis.menuRows=items;');
  try {
    await button.onclick({currentTarget:button});
    return context.menuRows.filter(Array.isArray);
  } finally {
    context.originalMenu=previous;run('menu=originalMenu');
  }
}
async function testMenus(){
  const actions=await menuEntries('copyOptions');
  assert.deepEqual([...actions].map(row => row[1]), ['复制整份讲稿','复制本页图片','复制页面内容和讲稿','自定义 AI 提示词']);
  let text;
  context.navigator.clipboard={writeText: async value=>{text=value;}};
  await elements.get('copyNote').onclick();
  assert.equal(text, state().pages[state().page-1].note, 'Current copy must not include an AI prompt');
  await actions[0][2]();
  assert.equal(text,run('markdown()'), 'Whole manuscript must include canonical page markers');
  console.log('✓ direct copy, all-page copy, extended menu');
  const docs=await menuEntries('doc');
  const sampleRow=docs.find(row=>row[1]==='示例');
  assert.equal(typeof sampleRow?.[2],'function','Document menu should offer just “示例”');
  const entries=await menuEntries('export');
  const labels=entries.map(r=>r[1]).join(' / ');
  if(!offlineBuild){
    assert.match(labels,/Windows|Win\b|\.exe|桌面版/i,'Missing Windows download');
    assert.match(labels,/HTML|浏览器|网页/i,'Missing HTML download');
    const htmlEntry=entries.find(r=>/HTML|浏览器|网页/i.test(r[1]));
    const windowsEntry=entries.find(r=>/Windows|Win\b|\.exe|桌面版/i.test(r[1]));
    assert.ok(htmlEntry!==windowsEntry,'Expected two distinct downloads');
    for(const r of [htmlEntry,windowsEntry])assert.equal(typeof r[2],'function','Download menu item lacks a handler');
  }
  console.log('✓ document menu “示例” and available export actions:',labels);
}
function checkMigrated(expected){
  const st=state();
  assert.equal(st.key,NEW);
  assert.equal(st.sampleId,NEW);
  assert.equal(st.name,'Orpheus');
  assert.equal(st.pages[0].title,'Orpheus');
  assert.equal(st.pages[0].text,'Orpheus');
  assert.equal(stores.docs.get(NEW).name,'Orpheus','IDB header did not migrate');
  check(expected,NEW);
  assert.deepEqual(stores.docs.get(NEW).pages,expected.pages,'Persistence changed the migrated pages');
  assert.deepEqual(stores.docs.get(NEW).order,expected.order,'Persistence changed page order');
  expectLast(NEW);
}
function checkChinese(source) {
  const title='Orpheus';
  assert.equal(source.length,6);
  assert.equal(state().name,title);
  assert.equal(source[0].title,title);
  assert.equal(source[0].text,title);
  assert.equal(state().pages[0].title,title);
  assert.equal(state().pages[0].text,title);
  const validate=(text,label)=>{
    assert.equal(typeof text,'string',label+' missing');
    assert.match(text,/\p{Script=Han}/u,label+' must contain Chinese characters');
    const foreign=[...text].filter(ch=>/\p{L}/u.test(ch)&&!/\p{Script=Han}/u.test(ch));
    assert.equal(foreign.join(''),'',label+' contains non-Chinese letters');
  };
  for(const [i,p] of source.entries()){
    if(i>0){
      validate(p.title,'Title '+(i+1));
      if(p.text)validate(p.text,'Slide text '+(i+1));
    }
    validate(p.note,'Narration '+(i+1));
    validate(p.illustration,'Illustration '+(i+1));
    assert.equal(state().pages[i].illustration,p.illustration,'Lost illustration '+(i+1));
    const prompt=run('illustratedPageContext(meta.pages['+i+'])');
    assert.ok(prompt.includes(p.illustration),'AI context lacks illustration '+(i+1));
  }
  assert.ok(source[0].note.includes('色雷斯'),'Opening narration must mention 色雷斯');
  console.log('✓ Orpheus cover, title and project name, six Chinese narrations and illustration descriptions');
}
function snapshot(p){
  return Object.fromEntries(['note','duration','hidden','ink'].map(k=>[k,p[k]]));
}
async function verifyFrozen(key,original,label) {
  const live=state();
  assert.equal(live.key,key,label+' key mismatch');
  assert.equal(live.sampleId,NEW);
  assert.equal(live.page,original.page,label+' page lost');
  assert.deepEqual(live.order,original.order,label+' order changed');
  assert.deepEqual(live.pages.map(snapshot),original.pages,label+' note, ink, visibility or duration changed');
  assert.deepEqual(stores.docs.get(key).pages,original.pages,label+' persisted pages changed');
  const {header}=await exportProject();
  assert.equal(header.version,2);
  assert.deepEqual(header.pages,original.pages,label+' data changed on re-export');
  assert.deepEqual(header.order,original.order);
  notes();
}
async function testChineseMigration(source,version){
  const oldName=version==='0.2.6'?'俄耳普斯':'Orpheus';
  const oldNotes=version==='0.2.8'
    ? JSON.parse(fs.readFileSync(path.join(__dirname,'../src/orpheus/notes-028.json'),'utf8'))
    : originalChineseNotes.map(s=>s.replaceAll('俄耳普斯',oldName));
  assert.ok(Array.isArray(oldNotes) && oldNotes.length===6 && oldNotes.every(n=>typeof n==='string'&&n.trim()),
    'Expected six original narration strings for '+version);
  // Construct historical records without any new metadata from v0.2.9.
  const stock={key:NEW,sampleId:NEW,name:oldName,page:3,order:[6,3,2,1,5,4],when:1700000000000,
    pages:oldNotes.map((note,i)=>({
      note,duration:53+i,hidden:i===3,
      ink:[{...stroke,points:[[0.01*(i+1),0.4],[0.21,0.92]]}]
    }))};
  if (version==='0.2.8') stock.notesEdition=2;
  const custom=copy(stock);
  custom.pages[1].note+='\n\n保留个人写法，包括俄耳普斯与 **Orpheus**。';
  // A single inserted word is a user edit, regardless of what the original page said.
  custom.pages[4].note=custom.pages[4].note.replace(/\p{Script=Han}/u,'$&又');
  assert.notEqual(custom.pages[4].note,oldNotes[4],'Page 5 should contain a real user edit');
  custom.pages[5].note='';
  for(const [label,doc] of [['stock',stock],['mixed',custom]]){
    const expected=copy(doc);expected.name='Orpheus';
    expected.pages.forEach((page,i)=>{
      if(page.note===oldNotes[i])page.note=source[i].note;
    });
    stores.docs.clear();storage.clear();
    stores.docs.set(NEW,copy(doc));
    storage.set('folio.last',JSON.stringify(NEW));storage.set('folio.position.'+NEW,'3');
    await boot();checkMigrated(expected);assert.equal(stores.docs.get(NEW).notesEdition,3);
    await boot();checkMigrated(expected);assert.equal(stores.docs.get(NEW).notesEdition,3);
    const migrated=await exportProject();
    assert.equal(migrated.header.version,2);assert.equal(migrated.header.name,'Orpheus');
    assert.deepEqual(migrated.header.pages,expected.pages,'Export should contain exactly the migrated pages');
    // Existing DB copies retain all six notes, including formerly untouched defaults.
    const copyKey='saved-copy-'+version+'-'+label;
    stores.docs.set(copyKey,{...copy(doc),key:copyKey});
    await sw(copyKey);await verifyFrozen(copyKey,doc,'Existing IDB copy');
    await boot();await verifyFrozen(copyKey,doc,'Reloaded IDB copy');
    await sw(NEW);checkMigrated(expected);
    // The original exported file header still uses the canonical demo key. Import
    // must assign a fresh key BEFORE deciding whether to migrate stock narration.
    const originalFile=pack({version:2,demo:true,...doc});
    await dropProject(originalFile);
    const imported=state().key;
    assert.ok(![NEW,copyKey].includes(imported),'IDB copy was overwritten during import');
    await verifyFrozen(imported,doc,'Pre-update .folio');
    await boot();await verifyFrozen(imported,doc,'Reopened .folio');
    await sw(NEW);checkMigrated(expected);
    assert.deepEqual(stores.docs.get(copyKey).pages,doc.pages,'Existing saved copy changed');
    assert.deepEqual(stores.docs.get(imported).pages,doc.pages,'Imported document changed');
    console.log('✓ '+version+' '+label+' migration, reload, original .folio and independently saved copy stay intact');
  }
}
async function test(){
  console.log('Testing '+filename);
  await boot();
  const defaultId=legacy?OLD:NEW;
  assert.equal(state().key,defaultId,'Wrong default demo key');
  check(null,defaultId);
  const defaultImgs=await images();
  console.log('✓ default launch, image sources, Markdown round trip:',state().name);
  if(legacy){
    storage.delete("folio.position.demo"); // v1 shared this key across all imports.
    await restore(pack(old));check(old,OLD);
    const r=await exportProject();assert.equal(r.header.version,1);
    console.log('✓ legacy import + export; rerun without --legacy after building the new version');return;
  }
  expectLast(NEW);
  if(!offlineBuild) {
    context.downloaded=null;
    await run('offline()');
    assert.ok(context.downloaded,'Broken offline download: '+context.requestedOffline);
    assert.equal(context.downloaded.name,path.basename(context.requestedOffline),'Different offline fetch and download basenames');
    assert.ok(Buffer.from(await context.downloaded.arrayBuffer()).equals(fs.readFileSync(context.requestedOffline)),'Offline download bytes modified');
    if(brand) assert.equal(context.downloaded.name,brand+'.html','Old offline basename');
    console.log('✓ local-only offline download check:',context.downloaded.name);
  } else if(brand) {
    assert.equal(path.basename(filename),brand+'.html','Offline HTML basename');
  }
  const source=JSON.parse(fs.readFileSync(path.join(__dirname,'../src/orpheus/slides.json'),'utf8'));
  assert.deepEqual(copy(run('sample')),source,'Built slide metadata differs from src/orpheus/slides.json');
  assert.deepEqual(state().pages.map(({title,note,duration,text})=>({title,note,duration,text})),
                   source.map(({title,note,duration,text})=>({title,note,duration,text})));
  checkChinese(source);
  context.bundled = fs.readFileSync(path.join(__dirname,'orpheus.md'),'utf8');
  const importedNotes=run('parseNotes(bundled)');
  assert.equal(importedNotes.pages.size,6);
  source.forEach((p,i)=>{
    assert.equal(importedNotes.pages.get(i+1).note,p.note);
    assert.equal(importedNotes.pages.get(i+1).length,p.duration);
  });
  assert.ok(!run('speechContext().style').includes('散文诗'));
  console.log('✓ verified standalone notes, durations, AI copy style');

  const pristine=copy(run('compact()'));
  await testMenus();
  for (const version of ['0.2.6','0.2.7','0.2.8']) await testChineseMigration(source,version);
  // Legacy records predate sampleId. .folio headers had demo:true, local DB entries did not.
  const dbOld=copy(old);delete dbOld.version;delete dbOld.demo;
  stores.docs.clear();storage.clear();
  stores.docs.set(OLD,copy(dbOld));
  storage.set('folio.position.demo',JSON.stringify(old.page));
  storage.set('folio.last',JSON.stringify(OLD));
  // A stale flag must not prevent migration or consume the old project.
  storage.set('folio.introduced.'+NEW,'true');
  await boot();
  assert.equal(state().key,NEW,'Legacy last=demo should now open Orpheus');
  expectLast(NEW);check(pristine,NEW);
  assert.deepEqual(stores.docs.get(OLD),dbOld,'Migration modified the previous document');
  assert.equal(storage.get('folio.position.demo'),String(old.page),'Lost legacy page position');
  assert.equal(storage.get('folio.position.'+NEW),'1','Old page leaked into new document');
  console.log('✓ legacy startup → Orpheus, original project, notes, order, duration and ink untouched');
  await sw(OLD);check(old,OLD);expectLast('legacy-demo');
  const archivedImages=await images();
  assert.ok(archivedImages.every((src,i)=>src!==defaultImgs[i]),'Wrong images on legacy document');
  run('go(5)');await run('save()');expectLast('legacy-demo');
  await boot();
  assert.equal(state().key,OLD,'Manually selected legacy demo did not survive reload');
  check({...old,page:5},OLD);expectLast('legacy-demo');
  assert.ok(!stores.docs.has('legacy-demo'),'legacy-demo is a last-key alias, not a new project');
  assert.ok((await images()).every((src,i)=>src===archivedImages[i]),'Legacy images not restored');
  run('go(3)');await run('save()');
  await sw(NEW);check(pristine,NEW);expectLast(NEW);
  await boot();check(pristine,NEW);expectLast(NEW);
  console.log('✓ manual legacy selection → last=legacy-demo, reload restores edited page, return to Orpheus');
  run('meta.pages[0].note="新版 **修改稿**\\n\\n这里有第二段。";meta.pages[0].duration=43;meta.pages[5].hidden=true; meta.order=[2,1,3,4,6,5]; go(2);');
  await run('save()');
  const fresh=await exportProject();
  assert.equal(fresh.header.version,2);assert.equal(fresh.header.demo,true);assert.equal(fresh.header.sampleId,NEW);
  check(fresh.header,NEW);
  await sw(OLD);check(old,OLD);
  const oldImgs=await images();assert.ok(oldImgs.every((src,i)=>src!==defaultImgs[i]),'Stale image cache from new demo');
  await sw(NEW);check(fresh.header,NEW);
  assert.ok((await images()).every((src,i)=>src===defaultImgs[i]),'Stale image cache from old demo');
  console.log('✓ IDB legacy→new, page position, notes, ink, order, hidden slides, image cache');
  const importedOld=copy(old);importedOld.pages[0].note='旧文件单独副本';
  await dropProject(pack(importedOld));check(importedOld,OLD);
  const oldExport=await exportProject();
  assert.equal(oldExport.header.version,1);assert.equal(oldExport.header.demo,true);
  check(oldExport.header,OLD);
  const oldCopy=state().key;assert.ok(![OLD,NEW].includes(oldCopy),'Imported demo overwrote an existing project');
  assert.ok((await images()).every((src,i)=>src===oldImgs[i]),'Old import selected wrong images');
  await dropProject(fresh.file);check(fresh.header,NEW);
  const newCopy=state().key;assert.ok(![OLD,NEW,oldCopy].includes(newCopy),'Import key collision');
  run('meta.pages[0].note="仅副本修改"');await run('save()');
  await sw(OLD);check(old,OLD);
  await sw(NEW);check(fresh.header,NEW);
  await sw(oldCopy);check(importedOld,OLD);
  await sw(newCopy);assert.equal(state().pages[0].note,'仅副本修改');notes();
  expectLast(newCopy);
  await boot();assert.equal(state().key,newCopy);assert.equal(state().pages[0].note,'仅副本修改');
  console.log('✓ FOLIO1 v1/v2 import/export, separate working copies, reopen by key and reload');
  const before=copy(run('compact()'));
  for(const bad of [{...fresh.header,sampleId:'demo-unknown'},{...fresh.header,pages:fresh.header.pages.slice(1)}]){
    await assert.rejects(()=>restore(pack(bad)),'Invalid sample should be rejected');
    assert.deepEqual(copy(run('compact()')),before,'Invalid import mutated current project');
  }
  console.log('✓ unknown sample and wrong page count rejected without changes');
  // Simulate a pre-rename non-demo PDF-backed document. Verify binary transport
  // and state mapping, not PDF.js rendering, using a known fixture and a stub.
  const raw=Buffer.from('%PDF-1.7\n%binary-placeholder\x00\xff\n%%EOF\n','latin1');
  const previous={version:1,demo:false,key:'test-old-user-key',name:'会前课件',order:[2,1],page:2,pages:[
    {note:'旧版 **开场**',duration:33,hidden:true,ink:[]},
    {note:'讲稿第二页\n\n一段讨论。',duration:42,hidden:false,ink:[stroke]}
  ]};
  const beforeImport=copy(previous);delete beforeImport.version;delete beforeImport.demo;
  stores.docs.set(previous.key,copy(beforeImport));
  stores.files.set(previous.key,new File([raw],previous.name+'.pdf',{type:'application/pdf'}));
  storage.set('folio.last',JSON.stringify(previous.key));
  storage.set('folio.position.'+previous.key,'2');
  storage.set('folio.prefs',JSON.stringify({theme:'dark',size:21,lead:1.77,remember:true}));
  // The regular startup path should reopen the old project, preserving names and
  // original page IDs even when it's also a two-page project after reordering.
  await boot();
  function checkPdf(){
    const st=state();
    assert.equal(st.name,previous.name);assert.equal(st.sampleId,undefined);
    const saved=copy(run('compact()'));
    for(const k of ['page','order','pages'])assert.deepEqual(saved[k],previous[k],'Lost PDF project '+k);
    const parsed=run('parseNotes(markdown())');
    assert.equal(parsed.pages.size,2);
    for(let i=0;i<2;i++){const p=parsed.pages.get(i+1);assert.equal(p.note,previous.pages[i].note);assert.equal(p.length,previous.pages[i].duration);}
  }
  assert.equal(state().key,previous.key);checkPdf();
  assert.equal(run('prefs.theme'),'dark');assert.equal(run('prefs.size'),21);assert.equal(run('prefs.lead'),1.77);
  expectLast(previous.key);
  await dropProject(pack(previous,raw));checkPdf();
  const out=await exportProject(raw);assert.equal(out.header.version,1);assert.equal(out.header.demo,false);
  assert.equal(out.header.name,previous.name);assert.deepEqual(out.header.pages,previous.pages);
  await dropProject(out.file);checkPdf();
  assert.deepEqual(stores.docs.get(previous.key).pages,previous.pages,'Import damaged original PDF record');
  assert.equal((await exportProject(raw)).header.version,1);
  console.log('✓ pre-rename PDF-backed project, legacy prefs, .folio file picker, binary v1 round trip (PDF decoder stubbed)');
}
test().catch(e=>{console.error(e.stack?.slice(0,1200)??e);process.exitCode=1;});
