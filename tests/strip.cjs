'use strict';
// Exercise the real strip, tile and reorder functions with deterministic
// intersection changes. No rendered documents, clocks or browser required.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source=require('node:fs').readFileSync(
  require('node:path').join(__dirname,'../src/main.js'),'utf8');
const first=source.indexOf('function tile(id)'), last=source.indexOf('function pageActions(',first);
assert.ok(first>=0 && last>first);

function classes() {
  const set=new Set();
  return {
    add:name=>set.add(name), remove:(...names)=>names.forEach(name=>set.delete(name)),
    contains:name=>set.has(name), toggle:(name,on)=>on?set.add(name):set.delete(name),
  };
}
function rowFor(tag,body) {
  const row={
    tag, dataset:{id:tag.match(/data-id="(\d+)"/)[1]},style:{},classList:classes(),
    isConnected:true,offsetWidth:130,getBoundingClientRect:()=>({left:30}),
    closest:()=>row,
    contains:el=>!!el && [row,row.more,row.surface].includes(el),
    set innerHTML(html) {
      const page=html.match(/<canvas[^>]*data-page="(\d+)"/)?.[1];
      assert.equal(page,row.dataset.id);
      row.body=html;
      row.more={contains:el=>el===row.more};
      row.surface={dataset:{page},isConnected:true,width:352,parentElement:{classList:classes()}};
    },
    replaceChildren() {
      if (row.surface) row.surface.isConnected=false;
      row.more=row.surface=null;
    },
  };
  if (body) row.innerHTML=body;
  return row;
}
function fixture(count=1000) {
  const meta={
    order:Array.from({length:count},(_,k)=>k+1),page:4,
    pages:Array.from({length:count},(_,k)=>({ratio:16/9,hidden:k===5})),
  };
  const list={
    children:[],
    set innerHTML(text) {
      for (const item of this.children) {
        item.isConnected=false;
        if (item.surface) item.surface.isConnected=false;
      }
      // The outer rows are adjacent divs. Each populated row also contains a tile div.
      this.children=Array.from(text.matchAll(/(<div tabindex="0"[^>]*>)(.*?)<\/div>(?=<div tabindex="0"|$)/gs),
        ([,tag,body])=>rowFor(tag,body));
    }
  };
  class Observer {
    constructor(notify,options){this.notify=notify;this.options=options;this.targets=[];}
    observe(el){this.targets.push(el);}
    disconnect(){this.disconnected=true;}
    send(entries){this.notify(entries,this);}
  }
  const menu={anchor:null}, document={activeElement:null}, visits=[], menus=[];
  const context=vm.createContext({
    meta,document,thumbnails:new Set(),thumbnailObserver:null,IntersectionObserver:Observer,
    thumbWatch:()=>new Observer(()=>{}), $:key=>key==='list'?list:menu,
    q:(selector,row)=>selector==='.more'?row.more:row.surface,
    qa:sel=>sel==='canvas'?[]:list.children, ic:name=>name,go:id=>visits.push(id),
    pageActions:(button,id)=>menus.push({button,id}),dirty(){},runThumbs(){},laterThumbs(){}
  });
  const rows=vm.runInContext(source.slice(source.indexOf('function releaseCanvas('),source.indexOf('function releasePaper('))+source.slice(first,last)+'\nlist();thumbRows;',context);
  const view=(start,end)=>context.thumbnailObserver.send(list.children.map(row=>({
    target:row,isIntersecting:+row.dataset.id>=start && +row.dataset.id<=end,
  })));
  return {context,list,rows,visits,menus,menu,document,meta,view};
}

test('a 1000-page strip starts with one surface and only mounts the observer window',()=>{
  const {rows,context,list,view}=fixture();
  assert.equal(rows.size,1000);
  assert.equal(context.thumbnailObserver.options.root,list);
  assert.equal(context.thumbnailObserver.targets.length,1000);
  assert.equal(context.thumbnails.size,1);
  assert.match(rows.get(4).tag,/aria-current="page"/);
  assert.match(rows.get(900).tag,/aria-label="第 900 页"/);
  assert.equal(rows.get(900).surface,undefined);
  view(1,12);
  assert.equal(context.thumbnails.size,12);
  assert.match(rows.get(6).body,/hiddenMark/);
  const firstSurface=rows.get(1).surface;
  const keep=rows.get(7).surface;
  context.thumbnailObserver.send([{target:rows.get(1),isIntersecting:false},
    {target:rows.get(13),isIntersecting:true}]);
  assert.equal(rows.get(7).surface,keep);
  assert.equal(firstSurface.width,1);
  assert.ok(!context.thumbnails.has(firstSurface));
  assert.equal(rows.get(1).ondragstart,null);
  for(const page of [2,850,55,930,1]) {
    view(page,page+11);
    assert.equal(context.thumbnails.size,12);
    assert.equal(list.children.filter(r=>r.surface).length,12);
  }
  assert.notEqual(rows.get(1).surface,firstSurface);
});
test('keyboard and pointer jumps mount immediately and keep active controls alive',()=>{
  const {rows,list,view,menu,menus,document,visits}=fixture();
  view(1,10);
  const a=rows.get(800), b=rows.get(900);
  list.onfocusin({target:a});
  document.activeElement=a;
  let prevented=false;
  a.onkeydown({target:a,key:'Enter',preventDefault(){prevented=true;}});
  assert.ok(prevented);
  list.onpointerover({target:b});
  b.more.onclick();
  b.onclick({target:b.more});
  assert.deepEqual(visits,[800]);
  assert.deepEqual(menus,[{button:b.more,id:900}]);
  menu.anchor=b.more;
  view(31,42);
  assert.ok(a.surface && b.surface);
  assert.equal(b.more,menu.anchor);
  menu.anchor=null;
  document.activeElement=null;
  view(32,43);
  assert.ok(!a.surface && !b.surface);
});
test('dragging across windows keeps the source alive and drops after the intended row',()=>{
  const {rows,view,meta}=fixture();
  view(1,10);
  const source=rows.get(1),target=rows.get(910);
  const dataTransfer={setData(type,data){assert.equal(type,'text/plain');assert.equal(data,'1');}};
  source.ondragstart({dataTransfer});
  view(901,914);
  assert.ok(source.surface);
  assert.equal(dataTransfer.effectAllowed,'move');
  target.ondragover({clientX:149,preventDefault(){}});
  target.ondrop({preventDefault(){}});
  assert.deepEqual(meta.order.slice(908,911),[910,1,911]);
  assert.equal(new Set(meta.order).size,1000);
  assert.equal(rows.get(1).dataset.id,'1');
});
test('switching to a short deck disconnects stale observers and releases old surfaces',()=>{
  const {rows,list,context,meta,view}=fixture(48);
  view(1,10);
  const old=context.thumbnailObserver,oldRow=rows.get(1);
  meta.order=[6,5,4,3,2,1];
  context.list();
  assert.ok(old.disconnected);
  assert.equal(rows.size,6);
  assert.equal(context.thumbnails.size,0);
  assert.equal(list.onfocusin,null);
  assert.equal(list.onpointerover,null);
  assert.deepEqual(context.thumbnailObserver.targets.map(c=>Number(c.dataset.page)),meta.order);
  old.send([{target:oldRow,isIntersecting:true}]);
  assert.equal(context.thumbnails.size,0);
  assert.ok(list.children.every(row=>row.surface && row.onclick));
});

test('manual viewport tracking coalesces scroll events when native observers are missing',()=>{
  const {context,list,rows,document}=fixture(80);
  const handlers={},frames=[];
  context.IntersectionObserver=undefined;
  context.requestAnimationFrame=f=>frames.push(f);
  context.cancelAnimationFrame=()=>{};
  document.addEventListener=context.addEventListener=(name,f)=>handlers[name]=f;
  document.removeEventListener=context.removeEventListener=name=>delete handlers[name];
  let left=0;
  list.getBoundingClientRect=()=>({left:0,right:720,top:0,bottom:180});
  for (const row of rows.values()) row.getBoundingClientRect=()=>{
    const x=(Number(row.dataset.id)-1)*150-left;
    return {left:x,right:x+130,width:130,top:10,bottom:160};
  };
  const seen=new Set();
  const observer=context.observeTiles(changes=>{
    for (const e of changes) if (e.isIntersecting) seen.add(e.target);
    else seen.delete(e.target);
  },{root:list});
  for (const row of rows.values()) observer.observe(row);
  assert.equal(frames.length,1);
  frames.shift()();assert.ok(seen.has(rows.get(1)));assert.ok(seen.size<=8);
  left=4500;handlers.scroll();handlers.scroll();handlers.resize();
  assert.equal(frames.length,1);
  frames.shift()();assert.ok(!seen.has(rows.get(1)));assert.ok(seen.has(rows.get(31)));
  observer.disconnect();assert.deepEqual(handlers,{});
});
