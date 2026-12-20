// A dedicated, single-document worker. Its owner terminates it on an error,
// timeout, idle expiry or document switch, releasing the PDFium heap and file.
import { init } from '@embedpdf/pdfium';
import { gunzipSync } from 'fflate';

const BLOCK = 256 * 1024, MAX_BLOCKS = 20, SMALL_FILE = 8 * 1024 * 1024;
let pdf, doc, count, phase = 'new', failedRead = false;

function check(ok) {
  if (!ok) throw Error('PDF render failed');
}

function binary() {
  // Reference the build-time literal once, including in the compatibility path.
  const data = ELIUNE_WASM;
  const packed = Uint8Array.fromBase64 ? Uint8Array.fromBase64(data)
    : Uint8Array.from(atob(data), c => c.charCodeAt(0));
  return gunzipSync(packed);
}

function openRanges(file) {
  const mod = pdf.pdfium, reader = new FileReaderSync(), cache = new Map();
  function block(start) {
    let bytes = cache.get(start);
    if (bytes) cache.delete(start);
    else {
      if (cache.size >= MAX_BLOCKS) cache.delete(cache.keys().next().value);
      const end = Math.min(start + BLOCK, file.size);
      bytes = new Uint8Array(reader.readAsArrayBuffer(file.slice(start, end)));
      check(bytes.byteLength === end - start);
    }
    cache.set(start, bytes);
    return bytes;
  }
  // FPDF_FILEACCESS on wasm32: unsigned long length, GetBlock, opaque context.
  // The registered callback and descriptor must outlive every requested page.
  function read(_context, offset, dest, len) {
    try {
      offset >>>= 0;
      dest >>>= 0;
      len >>>= 0;
      check(!failedRead && offset + len <= file.size && dest + len <= mod.HEAPU8.length);
      while (len > 0) {
        const start = Math.floor(offset / BLOCK) * BLOCK;
        const bytes = block(start), local = offset - start;
        const size = Math.min(len, bytes.length - local);
        check(size > 0);
        mod.HEAPU8.set(bytes.subarray(local, local + size), dest);
        dest += size;
        offset += size;
        len -= size;
      }
      return 1;
    } catch {
      failedRead = true;
      return 0;
    }
  }
  const callback = mod.addFunction(read, 'iiiii');
  const access = mod._malloc(12);
  check(callback && access);
  mod.HEAPU32.set([file.size, callback, 0], access >>> 2);
  return pdf.FPDF_LoadCustomDocument(access, '');
}

async function open({file, pages, wasm}) {
  check(file instanceof Blob && file.size > 0 && file.size <= 0xffffffff);
  check(Number.isSafeInteger(pages) && pages > 0);
  if (wasm === undefined) wasm = binary();
  check(wasm instanceof Uint8Array && wasm.byteLength > 0);
  const [mod, bytes] = await Promise.all([
    init({wasmBinary: wasm, locateFile: () => 'pdfium.wasm'}),
    file.size < SMALL_FILE ? file.arrayBuffer() : null,
  ]);
  pdf = mod;
  pdf.PDFiumExt_Init();
  if (bytes) {
    check(bytes.byteLength === file.size);
    const ptr = pdf.pdfium._malloc(file.size);
    check(ptr);
    pdf.pdfium.HEAPU8.set(new Uint8Array(bytes), ptr);
    doc = pdf.FPDF_LoadMemDocument(ptr, file.size, '');
  } else doc = openRanges(file);
  check(doc && !pdf.EPDF_IsEncrypted(doc));
  count = pdf.FPDF_GetPageCount(doc);
  check(!failedRead && count === pages);
}

function raster({key, id, width, height}) {
  check(Number.isSafeInteger(key) && Number.isInteger(id) && id >= 1 && id <= count);
  check(Number.isInteger(width) && Number.isInteger(height) &&
    width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 10100000);
  const page = pdf.FPDF_LoadPage(doc, id - 1);
  check(page);
  let bitmap;
  try {
    const w = pdf.FPDF_GetPageWidth(page), h = pdf.FPDF_GetPageHeight(page);
    check(Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0);
    // Allow for independent rounding of the two output canvas dimensions.
    check(Math.abs(width * h - height * w) <= w + h);
    bitmap = pdf.FPDFBitmap_Create(width, height, 1);
    check(bitmap && pdf.FPDFBitmap_GetStride(bitmap) === width * 4);
    check(pdf.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff));
    pdf.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, 16);
    const ptr = pdf.FPDFBitmap_GetBuffer(bitmap), end = ptr + width * height * 4;
    check(!failedRead && ptr && end <= pdf.pdfium.HEAPU8.length);
    return pdf.pdfium.HEAPU8.slice(ptr, end).buffer;
  } finally {
    if (bitmap) pdf.FPDFBitmap_Destroy(bitmap);
    pdf.FPDF_ClosePage(page);
  }
}

self.onmessage = async ({data}) => {
  if (phase === 'failed') return;
  try {
    check(data && !('password' in data));
    if (phase === 'new') {
      phase = 'opening';
      await open(data);
      if (phase !== 'opening') return;
      phase = 'ready';
      self.postMessage({ready: true});
    } else {
      check(phase === 'ready');
      const pixels = raster(data);
      self.postMessage({key: data.key, pixels}, [pixels]);
    }
  } catch {
    phase = 'failed';
    self.postMessage({error: true});
  }
};
