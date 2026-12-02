const fs = require('node:fs/promises');
const { constants, createWriteStream } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const {setTimeout:delay}=require('node:timers/promises');

const runFile = promisify(execFile);
const documentLimit = 150 * 1024 * 1024;
const markdownLimit = 8 * 1024 * 1024;
const metadataLimit = 4096;
const compoundFile = Buffer.from('D0CF11E0A1B11AE1', 'hex');
const zipFile = Buffer.from('504B0304', 'hex');
const pdfFile = Buffer.from('%PDF-');
const materialId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const formats = new Map([
  ['pdf', { header: pdfFile, limit: documentLimit, kind: 'pdf' }],
  ['doc', { header: compoundFile, limit: documentLimit, kind: 'pdf', office: true }],
  ['docx', { header: zipFile, limit: documentLimit, kind: 'pdf', office: true }],
  ['ppt', { header: compoundFile, limit: documentLimit, kind: 'pdf', office: true }],
  ['pptx', { header: zipFile, limit: documentLimit, kind: 'pdf', office: true }],
  ['md', { limit: markdownLimit, kind: 'markdown' }],
  ['markdown', { limit: markdownLimit, kind: 'markdown' }]
]);
const errors = Object.freeze({
  UNSUPPORTED_FORMAT: '请选择 Word、PowerPoint、PDF 或 Markdown 文件。',
  INVALID_FILE: '文件无法读取，或内容与扩展名不符。Markdown 请使用 UTF-8 编码。',
  FILE_TOO_LARGE: '文件过大。Word、PowerPoint 和 PDF 上限为 150 MB，Markdown 上限为 8 MB。',
  IMPORT_FAILED: '无法保存资料，请检查可用空间后重试。',
  CONVERSION_FAILED: '无法生成 Office 预览。请确认文件可正常打开且未加密，或先另存为 PDF。',
  OFFICE_UNAVAILABLE: '本机的 Word 或 PowerPoint 无法用于转换。请先将资料另存为 PDF。',
  OFFICE_BUSY: 'PowerPoint 正在运行。请保存并关闭 PowerPoint 后重新导入，或先另存为 PDF。',
  UNSAFE_OFFICE_CONTENT: '这份 Office 资料包含外部内容或宏。请先另存为 PDF。',
  MATERIAL_NOT_FOUND: '找不到这份资料，请重新导入。',
  LIBRARY_UNAVAILABLE: '本地资料库无法访问，请重试。'
});
let officeQueue = Promise.resolve();

class MaterialError extends Error {
  constructor(code) {
    super(errors[code]);
    this.code = code;
    this.name = 'MaterialError';
  }
}

async function copyOriginal(filename, original, limit) {
  const input = await fs.open(filename, constants.O_RDONLY | constants.O_NONBLOCK)
    .catch(() => { throw new MaterialError('INVALID_FILE'); });
  try {
    const stat = await input.stat();
    if (!stat.isFile()) throw new MaterialError('INVALID_FILE');
    if (stat.size > limit) throw new MaterialError('FILE_TOO_LARGE');
    // The inclusive end offset also bounds a file that grows during the copy.
    await pipeline(input.createReadStream({ autoClose: false, end: limit }),
      createWriteStream(original, { flags: 'wx', mode: 0o600 }));
    if ((await fs.stat(original)).size > limit) throw new MaterialError('FILE_TOO_LARGE');
  } finally {
    await input.close();
  }
}

async function matchesHeader(filename, header) {
  const handle = await fs.open(filename, 'r');
  try {
    const bytes = Buffer.alloc(header.length);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    return bytesRead === header.length && header.equals(bytes);
  } finally {
    await handle.close();
  }
}

async function preserveWindowsZone(source, destination) {
  if (process.platform !== 'win32') return;
  const zoneStream = ':Zone.Identifier';
  let input;
  try {
    input = await fs.open(source + zoneStream, 'r');
  } catch (error) {
    if (['ENOENT', 'EINVAL', 'ENOTSUP'].includes(error.code)) return;
    throw error;
  }
  const bytes = Buffer.alloc(4096);
  let bytesRead;
  try {
    ({ bytesRead } = await input.read(bytes, 0, bytes.length, 0));
  } finally {
    await input.close();
  }
  const zone = bytes.subarray(0, bytesRead).toString('utf8').match(/^ZoneId\s*=\s*([0-4])\s*$/im)?.[1];
  if (zone) await fs.writeFile(destination + zoneStream, `[ZoneTransfer]\r\nZoneId=${zone}\r\n`);
}

async function validateOriginal(original, spec) {
  if (spec.header) {
    if (!await matchesHeader(original, spec.header)) throw new MaterialError('INVALID_FILE');
    return;
  }
  const bytes = await fs.readFile(original);
  try {
    const markdown = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (markdown.includes('\0')) throw new Error();
  } catch {
    throw new MaterialError('INVALID_FILE');
  }
}

async function validFile(filename, limit) {
  const stat = await fs.lstat(filename);
  return stat.isFile() && stat.size <= limit;
}

function previewFilename(format, spec) {
  return spec.office ? 'preview.pdf' : `original.${format}`;
}

function createMaterialLibrary({ directory, convert } = {}) {
  const root = path.resolve(directory);

  async function readItem(id) {
    if (typeof id !== 'string' || !materialId.test(id)) return null;
    const folder = path.join(root, id);
    const metadata = path.join(folder, 'material.json');
    try {
      if (!(await fs.lstat(folder)).isDirectory() || !await validFile(metadata, metadataLimit)) return null;
      const { id: savedId, name, format, addedAt } = JSON.parse(await fs.readFile(metadata, 'utf8'));
      const spec = formats.get(format);
      if (savedId !== id || !spec || typeof name !== 'string' || !name || /[\\/]/u.test(name) ||
          !Number.isSafeInteger(addedAt) || addedAt < 0) return null;
      const previewPath = path.join(folder, previewFilename(format, spec));
      if (!await validFile(previewPath, spec.office ? documentLimit : spec.limit)) return null;
      return { material: { id, name, format, kind: spec.kind, addedAt }, previewPath };
    } catch {
      return null;
    }
  }

  return {
    async importFile(filename) {
      const name = typeof filename === 'string' ? path.basename(filename) : '';
      const format = path.extname(name).slice(1).toLowerCase();
      const spec = formats.get(format);
      if (!spec) throw new MaterialError('UNSUPPORTED_FORMAT');
      const id = randomUUID();
      const staging = path.join(root, `.import-${id}`);
      let removeStaging = false;
      try {
        await fs.mkdir(root, { recursive: true, mode: 0o700 });
        await fs.mkdir(staging, { mode: 0o700 });
        removeStaging = true;
        const original = path.join(staging, `original.${format}`);
        await copyOriginal(filename, original, spec.limit);
        await validateOriginal(original, spec);
        if (spec.office) {
          if (typeof convert !== 'function') throw new MaterialError('OFFICE_UNAVAILABLE');
          await preserveWindowsZone(filename, original);
          const preview = path.join(staging, previewFilename(format, spec));
          try {
            await convert(original, preview, format);
            if (!await validFile(preview, documentLimit) || !await matchesHeader(preview, pdfFile)) {
              throw new MaterialError('CONVERSION_FAILED');
            }
          } catch (error) {
            throw error instanceof MaterialError ? error : new MaterialError('CONVERSION_FAILED');
          }
        }
        const material = { id, name, format, kind: spec.kind, addedAt: Date.now() };
        await fs.writeFile(path.join(staging, 'material.json'), JSON.stringify(material), { flag: 'wx', mode: 0o600 });
        await fs.rename(staging, path.join(root, id));
        removeStaging = false;
        return material;
      } catch (error) {
        throw error instanceof MaterialError ? error : new MaterialError('IMPORT_FAILED');
      } finally {
        if (removeStaging) {
          await fs.rm(staging, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
        }
      }
    },

    async list() {
      let folders;
      try {
        folders = await fs.readdir(root, { withFileTypes: true });
      } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw new MaterialError('LIBRARY_UNAVAILABLE');
      }
      const materials = [];
      for (const folder of folders) {
        if (!folder.isDirectory()) continue;
        const item = await readItem(folder.name);
        if (item) materials.push(item.material);
      }
      return materials.sort((a, b) => b.addedAt - a.addedAt || a.id.localeCompare(b.id));
    },

    async get(id) {
      const item = await readItem(id);
      if (!item) throw new MaterialError('MATERIAL_NOT_FOUND');
      return { ...item.material, previewPath: item.previewPath };
    },

    async getUpload(id) {
      const item=await readItem(id);
      if(!item)throw new MaterialError('MATERIAL_NOT_FOUND');
      const originalPath=path.join(root,id,'original.'+item.material.format);
      if(!await validFile(originalPath,formats.get(item.material.format).limit).catch(()=>false))
        throw new MaterialError('MATERIAL_NOT_FOUND');
      return {...item.material,originalPath};
    }
  };
}

function createOfficeConverter({ scriptPath = path.join(__dirname, 'material-convert.ps1'), runCommand = runFile } = {}) {
  let lastPowerPointExit=0;
  return (sourcePath, destinationPath, format) => {
    const conversion = officeQueue.then(async () => {
      if (process.platform !== 'win32' || !await validFile(scriptPath, 64 * 1024).catch(() => false)) {
        throw new MaterialError('OFFICE_UNAVAILABLE');
      }
      if (!formats.get(format)?.office) throw new MaterialError('UNSUPPORTED_FORMAT');
      const executable = path.join(process.env.SystemRoot || 'C:\\Windows',
        'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const isPowerPoint=format==='ppt'||format==='pptx';
      const convert=()=>runCommand(executable, [
          '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', scriptPath
        ], {
          windowsHide: true, timeout: 90_000, maxBuffer: 8192,
          env: {
            ...process.env,
            STUDYPET_OFFICE_SOURCE: sourcePath,
            STUDYPET_OFFICE_DESTINATION: destinationPath,
            STUDYPET_OFFICE_FORMAT: format
          }
        });
      try {
        try{await convert();}
        catch(error){
          if(error.code!==3||!isPowerPoint||Date.now()-lastPowerPointExit>15_000)throw error;
          await delay(2500);
          await convert();
        }
        if(isPowerPoint)lastPowerPointExit=Date.now();
      } catch (error) {
        switch (error.code) {
          case 3: throw new MaterialError('OFFICE_BUSY');
          case 4:
          case 'ENOENT': throw new MaterialError('OFFICE_UNAVAILABLE');
          case 5: throw new MaterialError('INVALID_FILE');
          case 6: throw new MaterialError('UNSAFE_OFFICE_CONTENT');
          default: throw new MaterialError('CONVERSION_FAILED');
        }
      }
    });
    officeQueue = conversion.catch(() => {});
    return conversion;
  };
}

module.exports = { createMaterialLibrary, createOfficeConverter, MaterialError };
