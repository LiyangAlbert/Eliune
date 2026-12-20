import { ZipReader } from '@web-ppt/core';
import { zipSync } from 'fflate';

// Resolve large, local ZIP media independently of slide/layout decoding.
// The original PPTX bytes stay unchanged, including when notes are exported.
const types = new Map(Object.entries({
  mp4:'video/mp4', m4v:'video/mp4', mov:'video/quicktime', webm:'video/webm',
  ogv:'video/ogg', wav:'audio/wav', m4a:'audio/mp4', mp3:'audio/mpeg',
  ogg:'audio/ogg', gif:'image/gif', webp:'image/webp',
  jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png',
}));
const LIMIT = 512 * 1024;
let rawDeflate;
function canInflate() {
  if (rawDeflate===undefined) {
    try { new DecompressionStream('deflate-raw'); rawDeflate=true; }
    catch { rawDeflate=false; }
  }
  return rawDeflate;
}
async function unpack(part, length, mime, signal) {
  const inflate = new DecompressionStream('deflate-raw');
  const reader = part.stream().pipeThrough(inflate,{signal}).getReader();
  let total=0, buffered=0;
  const chunks=[], parts=[];
  try {
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      total+=value.byteLength;
      if (total>length) throw Error('媒体大小超出文稿声明的范围');
      chunks.push(value);
      buffered+=value.byteLength;
      // Hand completed batches to the browser's Blob store. Avoid keeping
      // the whole inflated movie in JS while constructing the final Blob.
      if (buffered>=2*1024*1024) {
        parts.push(new Blob(chunks));
        chunks.length=buffered=0;
      }
    }
    if (total!==length) throw Error('媒体内容不完整');
    return new Blob([...parts,...chunks],{type:mime});
  } finally { reader.cancel().catch(()=>{}); }
}

// ZipReader performs the same central-directory checks as validateZipArchive.
// Retain only offsets into the immutable File, never the entry payload views.
function checkedRanges(raw,entries) {
  if (!(entries instanceof Map)) return;
  const ranges=[];
  for (const [name,entry] of entries) {
    const start=entry.payload?.byteOffset-raw.byteOffset;
    if (entry.flags & 1 || entry.payload?.buffer!==raw.buffer || start<0 ||
        start+entry.size>raw.length || entry.payload.length!==entry.size ||
        !(entry.compression===8 || entry.compression===0 && entry.size===entry.originalSize))
      return;
    ranges.push([name,start,entry.size,entry.originalSize,entry.compression]);
  }
  return ranges;
}
function externalType([name,,,length,method],threshold) {
  if (length<threshold || !/^ppt\/media\//i.test(name)) return;
  const mime=types.get(name.split('.').pop().toLowerCase());
  if (mime && (!method || canInflate())) return mime;
}

// The rendering engine keeps its lazy ZIP reader until the last slide closes.
// Give it a small rendering-only package when the savings justify the work.
// Keep every non-media part, and fall back if tiled fills need image DPI.
function compactPackage(raw,reader,ranges,indexed) {
  if (raw.length<8*1024*1024 || !ranges) return;
  const omit=new Set();
  let bytes=0;
  for (const range of ranges) {
    if (externalType(range,65536)) omit.add(range[0]);
    else bytes+=range[3];
  }
  if (!omit.size || bytes>Math.min(12*1024*1024,raw.length/2)) return;
  const parts=reader.unzip(({name})=>!omit.has(name) &&
    !(indexed && Object.prototype.hasOwnProperty.call(indexed,name)));
  if (indexed) for (const name of Object.keys(indexed)) parts[name]=indexed[name];
  const decoder=new TextDecoder();
  let advanced=false, modern=false;
  for (const [name,data] of Object.entries(parts)) {
    if (/\.[ew]mf$/i.test(name)) advanced=true;
    if (!/\.xml$/i.test(name)) continue;
    // UTF-16 or embedded picture tiling needs the original image metadata.
    if (data[0]===255 || data[0]===254 || data[0]===0 || data[1]===0) return;
    const xml=decoder.decode(data);
    if (/<(?:[\w.-]+:)?tile\b/.test(xml)) return;
    if (xml.includes('scene3d') || xml.includes('sp3d')) advanced=true;
    if (name==='[Content_Types].xml' && xml.includes('vnd.ms-office.chartex+xml')) modern=true;
  }
  // We already checked every XML part, so ordinary slides do not need a
  // second, deck-wide search for 3D rendering or extension charts.
  const zip=zipSync(parts,{level:0});
  zip.eliuneFeatures={advanced,modern};
  return zip;
}

export function mediaPool(raw,file,reader,indexed) {
  const pending=new Map(), urls=new Set();
  const local=raw.length>=LIMIT && raw.length===file.size && typeof file.slice==='function';
  let ranges=local && reader ? checkedRanges(raw,reader.entries) : undefined;
  let compact;
  if (reader) {
    // Conversion is optional. The source still goes through all the normal
    // validations in the renderer if compaction is not possible.
    try { compact=compactPackage(raw,reader,ranges,indexed); } catch {}
  }
  if (compact) raw=compact;
  reader=indexed=null;
  let closed=false,attached=false;
  const aborted=()=>new DOMException('Closed','AbortError');
  const publish=blob=>{
    if (closed) throw aborted();
    const url=URL.createObjectURL(blob);
    urls.add(url);
    return url;
  };
  if (local) {
    raw.eliuneMedia=(existing,entries)=>{
      attached=true;
      ranges ||= checkedRanges(raw,entries);
      for (const range of ranges || []) {
        const mime=externalType(range,compact ? 65536 : LIMIT);
        if (!mime) continue;
        const [name,start,size,length,method]=range, end=start+size;
        if (!method) {
          // Direct slices allow seekable playback with no JS copy.
          existing.set(name,publish(file.slice(start,end,mime)));
        } else {
          const token=publish(new Blob([],{type:mime}));
          existing.set(name,token);
          pending.set(token,{start,end,length,mime,users:0});
        }
      }
    };
  }
  function release(record) {
    if (--record.users || record.pinned) return;
    record.controller?.abort();
    record.controller=record.promise=null;
    if (record.url && urls.delete(record.url)) URL.revokeObjectURL(record.url);
    record.url=null;
  }
  // All views of one movie share a decoder. Leaving one view cancels just
  // that consumer. Leaving the last one also frees the inflated Blob.
  function load(key,signal) {
    if (closed || signal?.aborted) return Promise.reject(aborted());
    const record=pending.get(key);
    if (!record) return Promise.resolve(key);
    if (!record.promise) {
      const {start,end,length,mime}=record;
      const controller=record.controller=new AbortController();
      record.promise=unpack(file.slice(start,end),length,mime,controller.signal).then(blob=>{
        if (controller.signal.aborted) throw aborted();
        return record.url=publish(blob);
      }).catch(error=>{
        if (controller===record.controller) record.promise=record.controller=null;
        throw error;
      });
    }
    if (!signal) { record.pinned=true; return record.promise; }
    record.users++;
    return new Promise((resolve,reject)=>{
      function cancel() {
        release(record);
        reject(aborted());
      }
      signal.addEventListener('abort',cancel,{once:true});
      record.promise.then(resolve,error=>{
        if (!signal.aborted) {
          signal.removeEventListener('abort',cancel);
          release(record);
        }
        reject(error);
      });
    });
  }
  return {
    get compact(){return compact;},
    get attached(){return attached;},
    thumbnailRanges:()=>ranges,
    has:url=>pending.has(url),
    load,
    // slideToSvgFile captures the markup synchronously and then inlines the
    // images. Restore tokens immediately so other views can lease them too.
    async images(root,render,job) {
      if (job?.cancelled) return null;
      if (!pending.size) return render();
      const seen=new WeakSet(), changes=[], controller=new AbortController();
      function visit(obj) {
        if (!obj || typeof obj!=='object' || seen.has(obj) || ArrayBuffer.isView(obj)) return;
        seen.add(obj);
        for (const [key,value] of Object.entries(obj)) {
          if (typeof value==='object') visit(value);
          else if ((key==='poster' || key==='src' && obj.kind!=='audio' && obj.kind!=='video') &&
                   pending.has(value)) changes.push({obj,key,value});
        }
      }
      visit(root);
      // Stop inflating discarded static pages on a rapid jump. The same
      // image may still be leased by the live or audience view.
      const task={cancel() {
        if (job.task!==task) return;
        job.cancelled=true;
        controller.abort();
      }};
      if (job) job.task=task;
      try {
        const values=await Promise.all(changes.map(item=>load(item.value,controller.signal)));
        if (job?.cancelled) return null;
        let result;
        try {
          changes.forEach(({obj,key},i)=>{obj[key]=values[i];});
          result=render();
        } finally {
          for (const {obj,key,value} of changes) obj[key]=value;
        }
        return await result;
      } catch (error) {
        if (!job?.cancelled) throw error;
        return null;
      } finally {
        if (job?.task===task) job.task=null;
        controller.abort();
      }
    },
    dispose() {
      if (closed) return;
      closed=true;
      for (const record of pending.values()) record.controller?.abort();
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
      pending.clear();
      delete raw.eliuneMedia;
      ranges=raw=file=compact=undefined;
    },
  };
}
mediaPool.validate=bytes=>new ZipReader(bytes);
