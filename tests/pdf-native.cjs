'use strict';
// Run after src/build.py. Use the actual browser worker and its embedded PDFium,
// providing just the Web Worker APIs that Node's worker_threads lacks.
const {Worker, isMainThread, parentPort, workerData} = require('node:worker_threads');
const {once} = require('node:events');
const {test} = require('node:test');
const assert = require('node:assert/strict');

async function bridge() {
  globalThis.self = globalThis;
  globalThis.location = {href: 'blob:https://example.test/worker'};
  globalThis.importScripts = globalThis.fetch = () => { throw Error('network disabled'); };
  globalThis.postMessage = (message, transfer) => parentPort.postMessage(message, transfer);
  const reads = [];
  const ranges = new WeakMap();
  globalThis.FileReaderSync = class {
    readAsArrayBuffer(blob) {
      const bytes = ranges.get(blob);
      reads.push(bytes.length);
      return bytes.slice(0, workerData.truncated ? -1 : undefined).buffer;
    }
  };
  if (workerData.legacy) Uint8Array.fromBase64 = undefined;
  await import('../docs/engine/pdf-native.js');
  parentPort.on('message', async data => {
    if (data === 'reads') return parentPort.postMessage(reads);
    if (data.file && data.file.size >= 8 * 1024 * 1024) {
      const file = data.file, bytes = new Uint8Array(await file.arrayBuffer());
      file.arrayBuffer = () => { throw Error('unexpected whole-file read'); };
      file.slice = (start, end) => {
        const blob = Blob.prototype.slice.call(file, start, end);
        ranges.set(blob, bytes.subarray(start, end));
        return blob;
      };
    }
    await self.onmessage({data});
  });
}

function session(t, options = {}) {
  const worker = new Worker(__filename, {workerData: options});
  t.after(() => worker.terminate());
  return async message => {
    const reply = once(worker, 'message', {signal: AbortSignal.timeout(15000)});
    worker.postMessage(message);
    return (await reply)[0];
  };
}

// Two pages with a solid red rectangle and a rotated blue one. An optional
// unused stream separates the pages so the range reader can skip the middle.
function document(padding = 0) {
  let text = '%PDF-1.4\n';
  const offsets = [0];
  function object(body) {
    const id = offsets.length;
    offsets.push(text.length);
    text += id + ' 0 obj\n' + body + '\nendobj\n';
  }
  function stream(bytes) {
    object('<< /Length ' + bytes.length + ' >>\nstream\n' + bytes + '\nendstream');
  }
  object('<< /Type /Catalog /Pages 2 0 R >>');
  object('<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>');
  object('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 50] /Resources <<>> /Contents 4 0 R >>');
  stream('1 0 0 rg 0 0 50 50 re f');
  stream(' '.repeat(padding));
  object('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 50] /Rotate 90 /Resources <<>> /Contents 7 0 R >>');
  stream('0 0 1 rg 0 0 100 50 re f');
  const xref = text.length;
  text += 'xref\n0 ' + offsets.length + '\n0000000000 65535 f \n';
  for (const n of offsets.slice(1)) text += String(n).padStart(10, '0') + ' 00000 n \n';
  text += 'trailer\n<< /Root 1 0 R /Size ' + offsets.length + ' >>\nstartxref\n' + xref + '\n%%EOF\n';
  return new Blob([text], {type: 'application/pdf'});
}

if (!isMainThread) bridge();
else {
  for (const large of [false, true]) {
    test('PDFium renders RGBA via ' + (large ? 'bounded file ranges' : 'in-memory bytes'), async t => {
      const send = session(t, {legacy: !large});
      const file = document(large ? 9 * 1024 * 1024 : 0);
      assert.deepEqual(await send({file, pages: 2}), {ready: true});
      const first = await send({key: 10, id: 1, width: 200, height: 100});
      assert.equal(first.key, 10);
      assert.ok(first.pixels instanceof ArrayBuffer);
      assert.equal(first.pixels.byteLength, 200 * 100 * 4);
      assert.deepEqual([...new Uint8Array(first.pixels, 4, 4)], [255, 0, 0, 255]);
      assert.deepEqual([...new Uint8Array(first.pixels, 600, 4)], [255, 255, 255, 255]);
      const next = await send({key: 12, id: 2, width: 51, height: 101});
      assert.equal(next.key, 12);
      assert.deepEqual([...new Uint8Array(next.pixels, 400, 4)], [0, 0, 255, 255]);
      const reads = await send('reads');
      if (large) {
        assert.ok(reads.length >= 2 && reads.length < 5);
        assert.ok(reads.every(n => n <= 256 * 1024));
      } else assert.deepEqual(reads, []);
      const again = await send({key: 15, id: 1, width: 200, height: 100});
      assert.deepEqual(again.pixels, first.pixels);
      assert.deepEqual(await send('reads'), reads);
    });
  }

  test('PDFium reports truncated ranges without yielding a damaged page', async t => {
    const send = session(t, {truncated: true});
    assert.deepEqual(await send({file: document(9 * 1024 * 1024), pages: 2}), {error: true});
    assert.ok((await send('reads')).length > 0);
  });

  for (const params of [{pages: 3}, {password: ''}]) {
    test('PDFium rejects ' + Object.keys(params)[0] + ' mismatch', async t => {
      assert.deepEqual(await session(t)({file: document(), pages: 2, ...params}), {error: true});
    });
  }
  for (const params of [{width: 100}, {id: 3}, {width: 5000, height: 2500}]) {
    test('PDFium rejects incompatible output ' + JSON.stringify(params), async t => {
      const send = session(t);
      assert.deepEqual(await send({file: document(), pages: 2}), {ready: true});
      assert.deepEqual(await send({key: 1, id: 1, width: 200, height: 100, ...params}), {error: true});
    });
  }
}
