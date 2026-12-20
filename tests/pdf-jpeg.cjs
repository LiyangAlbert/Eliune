'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../src/pdf-jpeg.js'),'utf8');
const bit=(width=640,height=480)=>({width,height,close(){this.closed=true;}});
function parts(){
  return [
    [255,216],
    [255,224,0,16,74,70,73,70,0,1,1,0,0,1,0,1,0,0],
    [255,192,0,17,8,1,224,2,128,3,1,34,0,2,17,1,3,17,1],
    [255,218,0,12,3,1,0,2,17,3,17,0,63,0],
    [1,2,3,255,217]
  ];
}
const encoded=(a=parts())=>Uint8Array.from(a.flat());
function fixture(){
  const timers=new Set(), inputs=[];
  const env=vm.createContext({
    Blob,JpegStream:class{},WorkerGlobalScope:class{},
    OperatorList:{isOffscreenCanvasSupported:true},
    setTimeout(fn){timers.add(fn);return fn;},clearTimeout(fn){timers.delete(fn);},
    async createImageBitmap(blob,options){inputs.push([blob,options]);return bit();}
  });
  vm.runInContext(source,env);
  const page=()=>({width:640,height:480,colorSpace:{name:'DeviceRGB'},bpc:8,
    image:Object.assign(new env.JpegStream(),{jpegOptions:{},bytes:encoded()})});
  return {env,timers,inputs,page,decode:x=>env.eliuneJpegBitmap(x,x.width,x.height)};
}
test('web and self-contained builds use the same pinned PDF worker with its licence and adapter',()=>{
  const docs=path.join(__dirname,'../docs');
  const js=fs.readFileSync(path.join(docs,'engine/pdf.worker.js'),'utf8');
  assert.ok(js.includes('Mozilla Foundation'));
  assert.ok(js.includes('||await eliuneJpegBitmap(this,e,t);'));
  assert.ok(js.endsWith(source));
  assert.ok(fs.readFileSync(path.join(docs,'Eliune.html'),'utf8').includes(Buffer.from(js).toString('base64')));
});
test('only size-matched ordinary baseline JFIF images reach the browser bitmap decoder',async()=>{
  const {env,inputs,page,decode}=fixture();
  const item=page(), before=item.image.bytes.slice();
  const b=await decode(item);
  assert.equal(b.width,640);
  assert.equal(inputs[0][0].type,'image/jpeg');
  assert.equal(inputs[0][1].colorSpaceConversion,'none');
  assert.deepEqual(new Uint8Array(await inputs[0][0].arrayBuffer()),before);
  for(const bytes of [before.subarray(0,20),before.subarray(0,-2),new Uint8Array(600)]) {
    assert.equal(env.eliuneBaselineJPEG(bytes,640,480),false);
  }
  for(const marker of [225,226,238,254]){
    const a=parts();a.splice(2,0,[255,marker,0,4,1,1]);
    assert.equal(env.eliuneBaselineJPEG(encoded(a),640,480),false);
  }
  for(const [i,v] of [[1,194],[2,4],[4,12],[6,1],[8,1],[9,4],[10,82]]) {
    const a=parts();a[2][i]=v;
    assert.equal(env.eliuneBaselineJPEG(encoded(a),640,480),false);
  }
  assert.deepEqual(item.image.bytes,before);
});
test('masks, colour transforms, uncommon image types and compatibility mode stay with PDF.js',async()=>{
  const {page,decode,inputs,env}=fixture();
  for(const patch of [{smask:{}},{mask:{}},{needsDecode:true},{bpc:1},{imageMask:true},
    {colorSpace:{name:'ICCBased'}},{colorSpace:{name:'DeviceCMYK'}},{image:{}},{width:30000}])
    assert.equal(await decode({...page(),...patch}),null);
  for(const patch of [{jpegOptions:{colorTransform:0}},{jpegOptions:{decodeTransform:[1]}},{canAsyncDecodeImageFromBuffer:true}]) {
    const p=page(); Object.assign(p.image,patch);assert.equal(await decode(p),null);
  }
  env.OperatorList.isOffscreenCanvasSupported=false;
  assert.equal(await decode(page()),null);
  assert.equal(inputs.length,0);
});
test('a rejected, mis-sized, slow or absent decoder falls back and closes stray bitmaps',async()=>{
  const {page,decode,timers,env}=fixture();
  env.createImageBitmap=()=>Promise.reject(Error('invalid image'));
  assert.equal(await decode(page()),null);
  const wrong=bit(90);
  env.createImageBitmap=async()=>wrong;
  assert.equal(await decode(page()),null);
  assert.equal(wrong.closed,true);
  const pending=Promise.withResolvers(),late=bit();
  env.createImageBitmap=()=>pending.promise;
  const call=decode(page());
  [...timers][0]();
  assert.equal(await call,null);
  pending.resolve(late);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(late.closed,true);
  assert.equal(timers.size,0);
  env.createImageBitmap=undefined;
  assert.equal(await decode(page()),null);
});
test('busy decoders leave further images on the original path',async()=>{
  const {page,decode,env}=fixture();
  const pending=Promise.withResolvers();
  env.createImageBitmap=()=>pending.promise;
  const jobs=[1,2,3].map(()=>decode(page()));
  assert.equal(await decode(page()),null);
  pending.resolve(bit());
  await Promise.all(jobs);
  assert.equal((await decode(page())).width,640);
});
