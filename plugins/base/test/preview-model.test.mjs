import test from 'node:test';
import assert from 'node:assert/strict';
import { fileUrl, previewKind, decodeText, readPreview, frameDocument } from '../../shared/client/preview-model.mjs';

test('preview URLs preserve opaque file names and enforce the current origin', () => {
  const base = 'https://benchgo.test/workbench/';
  const value = 'api/file?file=%E6%8A%A5%E5%91%8A%20%26%20v1.docx&token=Exact%3AID&download=1';
  assert.equal(fileUrl(value, base).searchParams.get('file'), '报告 & v1.docx');
  for (const input of ['https://other.test/file', '//other.test/file', 'javascript:alert(1)', 'data:text/plain,test', 'file:///C:/a']) assert.throws(() => fileUrl(input, base));
  const previous = globalThis.document;
  try { globalThis.document = { baseURI: 'https://benchgo.test/link/workbench/' }; assert.equal(fileUrl('api/file').pathname, '/link/workbench/api/file'); }
  finally { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; }
  assert.equal(fileUrl('api/commander/assistant/system-file?file=note.md', 'dsh-app://app/').protocol, 'dsh-app:');
  assert.throws(() => fileUrl('dsh-app://other/api/file', 'dsh-app://app/'));
});

test('formats are case insensitive and text decoding rejects binary and invalid UTF-8', () => {
  for (const [name, kind] of [['说明.MD', 'markdown'], ['a.json', 'json'], ['a.XLSX', 'office'], ['a.tsv', 'text'], ['a.docx', 'office'], ['a.PPTX', 'office'], ['a.ppt', 'office'], ['a.html', 'html'], ['a.pdf', 'pdf']]) assert.equal(previewKind(name), kind);
  for (const ext of ['mp4', 'webm', 'mov', 'qt', 'm4v', 'mkv', 'avi', 'wmv', 'flv', 'ogv', 'mpeg', 'mpg', '3gp', '3g2', 'm2ts']) assert.equal(previewKind(`sample.${ext}`), 'video');
  for (const ext of ['mp3', 'wav', 'wave', 'ogg', 'oga', 'opus', 'm4a', 'flac', 'aac', 'wma', 'aif', 'aiff', 'amr', 'ape', 'caf', 'mka']) assert.equal(previewKind(`sample.${ext}`), 'audio');
  assert.equal(decodeText(new TextEncoder().encode('中文 😀\n')), '中文 😀\n');
  assert.equal(decodeText(new Uint8Array()), '');
  assert.throws(() => decodeText(Uint8Array.of(65, 0, 66)));
  assert.throws(() => decodeText(Uint8Array.of(0xc3, 0x28)));
});

test('stream reader bounds declared and actual sizes and cancels oversized reads', async () => {
  let cancelled = false;
  const declared = new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { 'content-length': '9' } });
  await assert.rejects(readPreview(declared, 8));
  assert.equal(cancelled, true);
  cancelled = false;
  const chunked = new Response(new ReadableStream({ start(controller) { controller.enqueue(Uint8Array.of(1, 2, 3)); controller.enqueue(Uint8Array.of(4, 5)); }, cancel() { cancelled = true; } }));
  await assert.rejects(readPreview(chunked, 4));
  assert.equal(cancelled, true);
  assert.deepEqual(await readPreview(new Response(Uint8Array.of(1, 2, 3)), 3), Uint8Array.of(1, 2, 3));
  const controller = new AbortController(); controller.abort();
  await assert.rejects(readPreview(new Response('ok'), 8, controller.signal), { name: 'AbortError' });
  await assert.rejects(readPreview(new Response('{"error":"converter unavailable"}', { status: 503 }), 100), /converter unavailable/);
  await assert.rejects(readPreview(new Response('{"ok":false,"error":{"code":"NOT_FOUND","message":"文件不存在"}}', { status: 404 }), 100), /文件不存在/);
  await assert.rejects(readPreview(new Response('{"error":{"code":"UNKNOWN"}}', { status: 503 }), 100), /读取失败 \(503\)/);
  await assert.rejects(readPreview(new Response('not available', { status: 503 }), 100), /not available/);
  assert.deepEqual(await readPreview(new Response(''), 100), new Uint8Array());
  assert.deepEqual(await readPreview(new Response(null, { status: 204 }), 100), new Uint8Array());
});

test('frame isolation blocks active content', () => {
  const frame = frameDocument('<h1>报告</h1>');
  assert.match(frame, /script-src 'none'/);
  assert.match(frame, /default-src 'none'/);
  assert.match(frame, /form-action 'none'/);
  assert.match(frame, /<h1>报告<\/h1>/);
});
