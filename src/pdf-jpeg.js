// Eliune modification to the PDF.js worker. Only after PDF.js has selected
// an unmasked RGB image and declined its own transferable decoder can we use
// the browser's bitmap decoder. Keep PDF.js in charge of colour transforms,
// orientation, downsampling of oversized images and compatibility rendering.
let eliuneBitmapJobs=0;
function eliuneBaselineJPEG(bytes,w,h) {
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
async function eliuneJpegBitmap(pageImage,w,h) {
  const stream=pageImage.image;
  if (typeof createImageBitmap!=="function" || typeof WorkerGlobalScope==="undefined" ||
      !(stream instanceof JpegStream) || !OperatorList.isOffscreenCanvasSupported ||
      pageImage.colorSpace?.name!=="DeviceRGB" || pageImage.bpc!==8 ||
      pageImage.smask || pageImage.mask || pageImage.needsDecode || pageImage.imageMask ||
      stream.canAsyncDecodeImageFromBuffer || w!==pageImage.width || h!==pageImage.height ||
      w*h<65536 || w*h>12000000 || eliuneBitmapJobs>=3) return null;
  let timer,late=false;
  eliuneBitmapJobs++;
  try {
    const options=stream.jpegOptions;
    if (options.decodeTransform || options.colorTransform===0) return null;
    const bytes=stream.bytes;
    if (!eliuneBaselineJPEG(bytes,w,h)) return null;
    const input=new Blob([bytes],{type:"image/jpeg"});
    const decode=createImageBitmap(input,{colorSpaceConversion:"none"}).then(bitmap=>{
      if (!late && bitmap.width===w && bitmap.height===h) return bitmap;
      bitmap.close();
      return null;
    });
    return await Promise.race([decode,new Promise(resolve=>{
      timer=setTimeout(()=>{late=true;resolve(null);},900);
    })]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    eliuneBitmapJobs--;
  }
}
