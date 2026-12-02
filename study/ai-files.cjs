'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');

const MIB = 1024 * 1024;
const OFFICE_FORMATS = new Set(['pdf', 'doc', 'docx', 'ppt', 'pptx']);
const FILE_ID = /^file-api-[A-Za-z0-9_-]{1,128}$/;

function fileError(code) {
  return Object.assign(new Error(code), { code });
}

async function* multipartBody(handle, size, prefix, suffix) {
  yield prefix;
  for (let offset = 0; offset < size;) {
    const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, size - offset));
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset)
      .catch(() => { throw fileError('AI_FILE_UNAVAILABLE'); });
    if (!bytesRead) throw fileError('AI_FILE_UNAVAILABLE');
    offset += bytesRead;
    yield chunk.subarray(0, bytesRead);
  }
  yield suffix;
}

async function prepareUpload({ format, originalPath }) {
  const markdown = format === 'md' || format === 'markdown';
  if (!markdown && !OFFICE_FORMATS.has(format)) throw fileError('AI_FILE_FORMAT');
  const handle = await fs.open(originalPath, constants.O_RDONLY | constants.O_NONBLOCK)
    .catch(() => { throw fileError('AI_FILE_UNAVAILABLE'); });
  try {
    const stat = await handle.stat().catch(() => { throw fileError('AI_FILE_UNAVAILABLE'); });
    const { size } = stat;
    if (!stat.isFile() || size <= 0) throw fileError('AI_FILE_UNAVAILABLE');
    // Markdown is subject to the 8 MiB text limit when referenced in chat.
    if (size > (markdown ? 8 : 100) * MIB) throw fileError('AI_FILE_TOO_LARGE');

    const boundary = `studypet-${randomUUID()}`;
    const field = (name, value) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
    const purpose = markdown ? 'user_data' : 'rich_layout_recognition';
    const extension = markdown ? 'md' : format;
    const prefix = Buffer.from(
      field('purpose', purpose) +
      field('expires_after[anchor]', 'created_at') +
      field('expires_after[seconds]', '3600') +
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="material.${extension}"\r\n` +
      'Content-Type: application/octet-stream\r\n\r\n'
    );
    const suffix = Buffer.from(`\r\n--${boundary}--\r\n`);
    const stream = Readable.from(multipartBody(handle, size, prefix, suffix), { objectMode: false });
    return {
      stream,
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': prefix.length + size + suffix.length },
      async close() {
        stream.destroy();
        await handle.close().catch(() => {});
      }
    };
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

module.exports = { FILE_ID, prepareUpload };
