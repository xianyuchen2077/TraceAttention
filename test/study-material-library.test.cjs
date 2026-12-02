const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { createMaterialLibrary, createOfficeConverter, MaterialError } = require('../study/material-library.cjs');

const pdf = Buffer.from('%PDF-1.4\n%%EOF\n');
const legacyOffice = Buffer.from('D0CF11E0A1B11AE10000', 'hex');
const modernOffice = Buffer.from('504B03040000', 'hex');

async function setup(t, convert) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'studypet-materials-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const directory = path.join(folder, 'library');
  return {
    directory,
    library: createMaterialLibrary({ directory, convert }),
    async source(name, content) {
      const filename = path.join(folder, name);
      await fs.writeFile(filename, content);
      return filename;
    }
  };
}

test('copies PDFs into a private library and persists metadata without source paths', async t => {
  const { directory, library, source } = await setup(t);
  const filename = await source('用户资料.PDF', pdf);
  const material = await library.importFile(filename);
  assert.deepEqual(Object.keys(material).sort(), ['addedAt', 'format', 'id', 'kind', 'name']);
  assert.equal(material.name, '用户资料.PDF');
  assert.equal(material.format, 'pdf');
  assert.equal(material.kind, 'pdf');
  assert.ok(Number.isSafeInteger(material.addedAt));
  const reopened = createMaterialLibrary({ directory });
  assert.deepEqual(await reopened.list(), [material]);
  await fs.unlink(filename);
  const { previewPath } = await reopened.get(material.id);
  assert.ok(path.isAbsolute(previewPath));
  assert.deepEqual(await fs.readFile(previewPath), pdf);
  const files = await fs.readdir(path.dirname(previewPath));
  assert.deepEqual(files.sort(), ['material.json', 'original.pdf']);
  const stored = await fs.readFile(path.join(path.dirname(previewPath), 'material.json'), 'utf8');
  assert.deepEqual(JSON.parse(stored), material);
});

test('preserves UTF-8 Markdown bytes with BOM and identifies both Markdown extensions', async t => {
  const { library, source } = await setup(t);
  const bytes = Buffer.from('\uFEFF# 中文\n资料内容');
  for (const format of ['md', 'markdown']) {
    const material = await library.importFile(await source(`notes.${format}`, bytes));
    assert.equal(material.format, format);
    assert.equal(material.kind, 'markdown');
    assert.deepEqual(await fs.readFile((await library.get(material.id)).previewPath), bytes);
  }
});

test('keeps each Office original and exposes only its validated PDF preview', async t => {
  const calls = [];
  const { library, source } = await setup(t, async (original, preview, format) => {
    assert.match(path.basename(original), /^original\./);
    assert.deepEqual(await fs.readFile(original), format.endsWith('x') ? modernOffice : legacyOffice);
    calls.push(format);
    await fs.writeFile(preview, pdf);
  });
  for (const format of ['doc', 'docx', 'ppt', 'pptx']) {
    const original = format.endsWith('x') ? modernOffice : legacyOffice;
    const material = await library.importFile(await source(`课件.${format}`, original));
    assert.equal(material.format, format);
    assert.equal(material.kind, 'pdf');
    const { previewPath } = await library.get(material.id);
    assert.deepEqual(await fs.readFile(previewPath), pdf);
    const folder = path.dirname(previewPath);
    const upload=await library.getUpload(material.id);
    assert.equal(upload.originalPath,path.join(folder,`original.${format}`));
    assert.equal(upload.previewPath,undefined);
    assert.deepEqual(await fs.readFile(upload.originalPath),original);
    assert.deepEqual((await fs.readdir(folder)).sort(), ['material.json', `original.${format}`, 'preview.pdf']);
  }
  assert.deepEqual(calls, ['doc', 'docx', 'ppt', 'pptx']);
});

test('retains the Windows security zone of an Office copy without retaining its source URL', {
  skip: process.platform !== 'win32'
}, async t => {
  const { library, source } = await setup(t, async (original, preview) => {
    assert.equal(await fs.readFile(`${original}:Zone.Identifier`, 'utf8'), '[ZoneTransfer]\r\nZoneId=3\r\n');
    await fs.writeFile(preview, pdf);
  });
  const original = await source('slides.ppt', legacyOffice);
  const zone = '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.test/private\r\n';
  try {
    await fs.writeFile(`${original}:Zone.Identifier`, zone);
  } catch (error) {
    if (!['EINVAL', 'ENOTSUP'].includes(error.code)) throw error;
    t.skip('temporary filesystem does not support alternate data streams');
    return;
  }
  await library.importFile(original);
});

test('rejects unsupported and binary-mislabeled imports before attempting conversion', async t => {
  const { directory, library, source } = await setup(t, () => assert.fail('should not attempt conversion'));
  for (const [name, bytes, code] of [
    ['slides.zip', modernOffice, 'UNSUPPORTED_FORMAT'],
    ['fake.pdf', Buffer.from('plain text'), 'INVALID_FILE'],
    ['fake.doc', pdf, 'INVALID_FILE'],
    ['fake.pptx', legacyOffice, 'INVALID_FILE'],
    ['binary.md', Buffer.from([0xff, 0xfe, 0x00]), 'INVALID_FILE']
  ]) {
    const filename = await source(name, bytes);
    await assert.rejects(library.importFile(filename), error => error instanceof MaterialError && error.code === code);
  }
  assert.deepEqual(await library.list(), []);
  assert.deepEqual(await fs.readdir(directory), []);
});

test('rejects oversized input with a safe error message', async t => {
  const { library, source } = await setup(t);
  const filename = await source('oversized.md', '');
  await fs.truncate(filename, 12 * 1024 * 1024);
  await assert.rejects(library.importFile(filename), error => {
    assert.equal(error.code, 'FILE_TOO_LARGE');
    assert.ok(!error.message.includes(filename));
    return error instanceof MaterialError;
  });
});

test('failed Office conversions remove staged originals and partial output', async t => {
  const { directory, library, source } = await setup(t, async (_original, preview) => {
    await fs.writeFile(preview, 'partial');
    throw new Error(`Private path: ${preview}`);
  });
  const filename = await source('slides.pptx', modernOffice);
  await assert.rejects(library.importFile(filename), error => {
    assert.equal(error.code, 'CONVERSION_FAILED');
    assert.ok(!error.message.includes(directory));
    return error instanceof MaterialError;
  });
  assert.deepEqual(await library.list(), []);
  assert.deepEqual(await fs.readdir(directory), []);
});

test('does not commit a conversion that returned malformed PDF bytes', async t => {
  const { library, source } = await setup(t, async (_original, preview) => {
    await fs.writeFile(preview, 'not a PDF');
  });
  await assert.rejects(library.importFile(await source('slides.ppt', legacyOffice)), { code: 'CONVERSION_FAILED' });
  assert.deepEqual(await library.list(), []);
});

test('in-flight and concurrent imports remain independently visible after commit', async t => {
  let startConversion;
  let finishConversion;
  const started = new Promise(resolve => { startConversion = resolve; });
  const finish = new Promise(resolve => { finishConversion = resolve; });
  const { library, source } = await setup(t, async (_original, preview) => {
    startConversion();
    await finish;
    await fs.writeFile(preview, pdf);
  });
  const ongoing = library.importFile(await source('slides.ppt', legacyOffice));
  await started;
  try {
    assert.deepEqual(await library.list(), []);
    const [book, notes] = await Promise.all([
      library.importFile(await source('book.pdf', pdf)),
      library.importFile(await source('notes.md', 'notes'))
    ]);
    assert.deepEqual(new Set((await library.list()).map(m => m.id)), new Set([book.id, notes.id]));
  } finally {
    finishConversion();
    await ongoing;
  }
  assert.equal((await library.list()).length, 3);
});

test('never resolves a renderer supplied traversal or a corrupted library preview path', async t => {
  const { library, source } = await setup(t);
  const material = await library.importFile(await source('book.pdf', pdf));
  const { previewPath } = await library.get(material.id);
  const exported = path.join(path.dirname(previewPath), 'material.json');
  await fs.writeFile(exported, JSON.stringify({ ...material, previewPath: 'outside.pdf' }));
  assert.equal((await library.get(material.id)).previewPath, previewPath);
  await assert.rejects(library.get('../outside'), { code: 'MATERIAL_NOT_FOUND' });
  await fs.unlink(previewPath);
  assert.deepEqual(await library.list(), []);
  await assert.rejects(library.get(material.id), { code: 'MATERIAL_NOT_FOUND' });
});

test('Office converter reports the missing local helper without leaking the path', async t => {
  const { directory } = await setup(t);
  const scriptPath = path.join(directory, 'missing.ps1');
  const convert = createOfficeConverter({ scriptPath });
  await assert.rejects(convert('source', 'destination', 'docx'), error => {
    assert.equal(error.code, 'OFFICE_UNAVAILABLE');
    assert.ok(!error.message.includes(scriptPath));
    return error instanceof MaterialError;
  });
});

test('Office converter checks a modern file package before starting Word', { skip: process.platform !== 'win32' }, async t => {
  const { directory, library, source } = await setup(t, createOfficeConverter());
  const fakePackage = await source('fake.docx', modernOffice);
  await assert.rejects(library.importFile(fakePackage), { code: 'INVALID_FILE' });
  assert.deepEqual(await fs.readdir(directory), []);
});

test('短暂的 PowerPoint 进程退出等待不会阻断下一次转换', {skip:process.platform!=='win32'}, async()=>{
  const { createOfficeConverter } = require('../study/material-library.cjs');
  const formats=[];
  const convert=createOfficeConverter({runCommand:async(_file,_args,{env})=>{
    formats.push(env.STUDYPET_OFFICE_FORMAT);
    if(formats.length===2)throw Object.assign(new Error('busy'),{code:3});
  }});
  await convert('not-a-real-fixture.ppt','unused-output.pdf','ppt');
  await convert('not-a-real-fixture.pptx','unused-output-2.pdf','pptx');
  assert.deepEqual(formats,['ppt','pptx','pptx']);
});
