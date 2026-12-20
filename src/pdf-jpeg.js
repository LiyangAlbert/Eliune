// Browser-assisted decoding for plain baseline RGB JPEGs only. Ordinary
// images go through PDF.js first. Oversized photos use a bounded output
// before a full-size canvas allocation can tie up the entire PDF worker.
let eliuneBitmapJobs=0;
function eliuneBaselineJPEG(bytes,w,h,omit=null) {
  if (!bytes || bytes.length<32 || bytes.length>12*1024*1024 ||
      bytes[0]!==255 || bytes[1]!==216 || bytes[bytes.length-2]!==255 ||
      bytes[bytes.length-1]!==217) return false;
  const word=i=>bytes[i]*256+bytes[i+1];
  let frame=false, jfif=false;
  for(let pos=2; pos+4<bytes.length && pos<65536;) {
    if (bytes[pos++]!==255) return false;
    const marker=bytes[pos++],size=word(pos);
    if (size<2 || pos+size>bytes.length-2) return false;
    if (marker===0xe0) {
      if (jfif || size!==16 || word(pos+2)!==0x4a46 || word(pos+4)!==0x4946 ||
          bytes[pos+6]!==0 || word(pos+14)!==0) return false;
      jfif=true;
    } else if (marker===0xe1 && omit && size>=8 &&
               word(pos+2)===0x4578 && word(pos+4)===0x6966 && word(pos+6)===0) {
      // PDF places images using a transformation matrix. Remove the EXIF
      // segment so the browser cannot rotate or mirror the pixels a second time.
      omit.push([pos-2,pos+size]);
    } else if (marker===0xc0) {
      if (frame || size!==17 || bytes[pos+2]!==8 ||
          word(pos+3)!==h || word(pos+5)!==w || bytes[pos+7]!==3 ||
          bytes[pos+8]!==1 || bytes[pos+11]!==2 || bytes[pos+14]!==3) return false;
      frame=true;
    } else if (marker===0xda) {
      return jfif && frame && size===12 && bytes[pos+2]===3;
    } else if (marker!==0xdb && marker!==0xc4 && marker!==0xdd) return false;
    pos+=size;
  }
  return false;
}
async function eliuneJpegBitmap(pageImage,w,h,large=false) {
  const stream=pageImage.image;
  if (typeof createImageBitmap!=="function" || typeof WorkerGlobalScope==="undefined" ||
      !(stream instanceof JpegStream) || !OperatorList.isOffscreenCanvasSupported ||
      pageImage.colorSpace?.name!=="DeviceRGB" || pageImage.bpc!==8 ||
      pageImage.smask || pageImage.mask || pageImage.needsDecode || pageImage.imageMask ||
      stream.canAsyncDecodeImageFromBuffer || w!==pageImage.width || h!==pageImage.height ||
      w*h<65536 || (large ? (w*h<=12000000 || w*h>64000000 || Math.max(w,h)>16384)
                           : w*h>12000000) || eliuneBitmapJobs>=3) return null;
  let timer,late=false;
  eliuneBitmapJobs++;
  try {
    const options=stream.jpegOptions;
    if (options.decodeTransform || options.colorTransform===0) return null;
    const bytes=stream.bytes, omit=large ? [] : null;
    if (!eliuneBaselineJPEG(bytes,w,h,omit)) return null;
    const settings={colorSpaceConversion:"none"}, chunks=[];
    let offset=0;
    if (large) {
      const scale=Math.min(4096/Math.max(w,h),Math.sqrt(10000000/(w*h)));
      settings.resizeWidth=w=Math.max(1,Math.floor(w*scale));
      settings.resizeHeight=h=Math.max(1,Math.floor(h*scale));
      settings.resizeQuality="medium";
      for (const [begin,end] of omit) {
        chunks.push(bytes.subarray(offset,begin));
        offset=end;
      }
    }
    chunks.push(bytes.subarray(offset));
    const input=new Blob(chunks,{type:"image/jpeg"});
    const decode=createImageBitmap(input,settings).then(bitmap=>{
      if (!late && bitmap.width===w && bitmap.height===h) return bitmap;
      bitmap.close();
      return null;
    });
    return await Promise.race([decode,new Promise(resolve=>{
      timer=setTimeout(()=>{late=true;resolve(null);},large ? 2400 : 900);
    })]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    eliuneBitmapJobs--;
  }
}
