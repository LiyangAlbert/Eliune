'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
function section(from,to) {
  const i=source.indexOf(from), j=source.indexOf(to,i+from.length);
  assert.ok(i>=0 && j>i,'PDF filter missing from main.js');
  return source.slice(i,j);
}
const makePdfFilter=vm.runInNewContext(
  section('function makePdfFilter(', 'function denseFigure(')+'\nmakePdfFilter');

// Model just the renderer fields used by the filter. No canvas or PDF needed.
const OPS={dependency:1,paintFormXObjectBegin:2,paintFormXObjectEnd:3,beginGroup:4,endGroup:5,
  constructPath:6,fill:7,eoFill:8,fillStroke:9,eoFillStroke:10,stroke:11,clip:12,endPath:13};
const Util={
  transform([a,b,c,d,e,f],[g,h,i,j,k,l]) {
    return [a*g+c*h,b*g+d*h,a*i+c*j,b*i+d*j,a*k+c*l+e,b*k+d*l+f];
  },
  axialAlignedBoundingBox([x0,y0,x1,y1],[a,b,c,d,e,f],out) {
    for (const x of [x0,x1]) for (const y of [y0,y1]) {
      const u=a*x+c*y+e, v=b*x+d*y+f;
      out[0]=Math.min(out[0],u); out[1]=Math.min(out[1],v);
      out[2]=Math.max(out[2],u); out[3]=Math.max(out[3],v);
    }
  },
};
const begin=OPS.paintFormXObjectBegin, end=OPS.paintFormXObjectEnd;
const inside=[10,10,20,20], outside=[150,10,160,20];
function context(e=0,f=0) {
  return {getTransform:()=>({a:1,b:0,c:0,d:1,e,f}),miterLimit:10};
}
function setup() {
  const gfx={contentVisible:true,inSMaskMode:false,pendingClip:null,pendingEOFill:false,
    groupLevel:0,groupStack:[],ctx:context(),
    current:{clipBox:new Float32Array([0,0,100,100]),patternFill:true,lineWidth:1,strokeColor:'#000'}};
  const list={fnArray:[],argsArray:[]}, task={gfx,operatorList:list};
  const filter=makePdfFilter(task,OPS,Util);
  const send=(op,args=[])=>{
    const i=list.fnArray.length;
    list.fnArray.push(op); list.argsArray.push(args);
    return filter(i);
  };
  const fill=(box=outside,op=OPS.fill)=>send(OPS.constructPath,[op,[],box]);
  return {task,gfx,list,filter,send,fill};
}

test('only fully disjoint bounds outside the two-pixel fringe are dropped',()=>{
  const {gfx,fill}=setup();
  const clip=gfx.current.clipBox;
  for (const b of [outside,[-12,1,-3,10],[1,-12,10,-3],[1,103,10,115]]) {
    assert.equal(fill(b),false);
    assert.equal(fill(b,OPS.eoFill),false);
  }
  for (const b of [inside,[-5,1,-2,8],[102,4,108,9],[0,99,20,120],[-1,-2,180,200]])
    assert.equal(fill(b),true);
  assert.equal(gfx.current.clipBox,clip);
  assert.deepEqual([...clip],[0,0,100,100]);
});

test('forms use the composed transform, and nested streams retain dependencies',()=>{
  const {gfx,send,list,filter}=setup();
  gfx.ctx=context(200,0);
  const rotation=new Float32Array([0,1,-1,0,-150,0]);
  assert.equal(send(begin,[rotation,inside]),true); // x = 30..40
  assert.equal(send(end),true);
  assert.equal(send(begin,[null,inside]),false);
  assert.equal(send(OPS.beginGroup,[{smask:null}]),false);
  assert.equal(send(begin,[null,null]),false);
  assert.equal(send(OPS.dependency,['font']),true);
  assert.equal(filter(list.fnArray.length-1),true);
  assert.equal(send(end),false);
  assert.equal(send(OPS.endGroup),false);
  assert.equal(send(end),false);
  assert.equal(send(OPS.clip),true);
  assert.equal(send(begin,[rotation,inside]),true);
  assert.deepEqual([...rotation],[0,1,-1,0,-150,0]);
});

test('pattern strokes keep their miter, hairline and skew allowances',()=>{
  const {gfx,fill}=setup();
  assert.equal(fill(outside,OPS.fillStroke),false);
  gfx.current.lineWidth=8;
  assert.equal(fill(outside,OPS.eoFillStroke),true);
  gfx.current.lineWidth=0;
  assert.equal(fill([104,0,105,10],OPS.fillStroke),true);
  gfx.ctx.getTransform=()=>({a:1,b:0,c:1,d:0.001,e:0,f:0});
  assert.equal(fill(outside,OPS.eoFillStroke),true);
  gfx.ctx=context();
  gfx.ctx.miterLimit=NaN;
  assert.equal(fill(outside,OPS.fillStroke),true);
});

test('pending clipping, masks, non-pattern paint and control operations pass through',()=>{
  const {gfx,send,fill}=setup();
  for (const op of [OPS.stroke,OPS.clip,OPS.endPath,999]) assert.equal(fill(outside,op),true);
  gfx.current.patternFill=false;
  assert.equal(fill(),true);
  gfx.current.patternFill=true;
  for (const state of [{pendingClip:'clip'},{contentVisible:false},{inSMaskMode:true},{groupLevel:2}]) {
    const saved={...gfx};
    Object.assign(gfx,state);
    assert.equal(fill(),true);
    assert.equal(send(begin,[null,outside]),true);
    Object.assign(gfx,saved);
  }
  gfx.current.activeSMask={};
  assert.equal(fill(),true);
  assert.equal(send(begin,[null,outside]),true);
});

test('a scratch group uses a snapshot of the parent clip only for a pure translation',()=>{
  const {gfx,send,fill}=setup();
  const parent=gfx.ctx;
  assert.equal(send(OPS.beginGroup,[{smask:null}]),true);
  gfx.current.clipBox.set([0,0,400,300]);
  gfx.ctx=context(); gfx.groupStack=[parent]; gfx.groupLevel=1;
  parent.getTransform=context(100,0).getTransform;
  assert.equal(fill(inside),false);
  assert.equal(send(begin,[null,outside]),true);
  parent.getTransform=context(-100,0).getTransform;
  assert.equal(fill(),true);
  parent.getTransform=()=>({a:0.1,b:0,c:0,d:1,e:100,f:0});
  assert.equal(fill(),true);
  parent.getTransform=context().getTransform;
  gfx.groupStack=[context()];
  assert.equal(fill(),true);
  gfx.groupStack=[parent];
  assert.equal(send(OPS.endGroup),true);
  assert.equal(fill(),true);
});

test('soft-mask and unobserved groups cannot use a parent clip',()=>{
  for (const group of [{smask:{}},{},null]) {
    const {gfx,send,fill}=setup();
    if (group) assert.equal(send(OPS.beginGroup,[group]),true);
    gfx.groupLevel=1; gfx.groupStack=[gfx.ctx]; gfx.ctx=context();
    assert.equal(fill(),true);
  }
});

test('missing renderer fields, invalid bounds and unknown transforms fail open',()=>{
  const {gfx,send,fill,task}=setup();
  assert.equal(fill(),false);
  for (const b of [null,[],[150,10,149,11],[150,10,160,NaN],[150,10,Infinity,50]]) {
    assert.equal(fill(b),true);
    assert.equal(send(begin,[null,b]),true);
  }
  for (const matrix of [[],undefined,[1,0,0,0,1,1],[1,0,0,1,Infinity,0]])
    assert.equal(send(begin,[matrix,outside]),true);
  for (const [t,ops,util] of [[{},OPS,Util],[task,{},Util],[task,OPS,{}]])
    assert.equal(makePdfFilter(t,ops,util)(0),true);
  gfx.ctx.getTransform=()=>{throw Error('context lost');};
  assert.equal(fill(),true);
  gfx.ctx=context();
  gfx.current.clipBox=null;
  assert.equal(fill(),true);
  delete task.gfx;
  assert.equal(fill(),true);
});
