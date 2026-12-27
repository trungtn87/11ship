import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { buffer } from 'node:stream/consumers';
import { SaxesParser } from 'saxes';
import { fromBufferPromise } from 'yauzl';
import { sniffImageType } from '../../merchants/menu/menu-validation';
import { invalid, line } from './calendar-task';

const TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', xml: 'application/xml', pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

export function digest(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function checkText(text: string) {
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|EICAR-STANDARD-ANTIVIRUS-TEST-FILE|(?:password|passphrase|privatekey|mật khẩu)\s*[:=>]/iu.test(text)) invalid();
}

function xml(bytes: Buffer, office = false) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  checkText(text);
  const parser = new SaxesParser({ xmlns: true });
  let depth = 0;
  let root = '';
  parser.on('doctype', invalid);
  parser.on('processinginstruction', invalid);
  parser.on('xmldecl', (d) => { if (d.encoding && !/^utf-?8$/i.test(d.encoding)) invalid(); });
  parser.on('opentag', (tag) => {
    if (++depth > 128 || /^(script|object|embed|iframe|html|svg|privatekey|password)$/i.test(tag.local)) invalid();
    if (!root) root = tag.local;
    if (office && /^(oleObject|altChunk|externalLink|control|instrText|fldSimple)$/i.test(tag.local)) invalid();
    for (const attr of Object.values(tag.attributes)) {
      if (/^on\w+$/i.test(attr.local) || /^\s*(javascript|data|file):/i.test(attr.value) ||
          (office && (/macroEnabled|vbaProject|oleObject|activeX/i.test(attr.value) ||
            (attr.local === 'TargetMode' && /^external$/i.test(attr.value))))) invalid();
    }
  });
  parser.on('closetag', () => { depth--; });
  parser.on('text', checkText);
  if (office && /(?:DDEAUTO|WEBSERVICE|HYPERLINK|CALL|EXEC|REGISTER\.ID)\s*\(|\|[^<>]*!/i.test(text)) invalid();
  parser.write(text).close();
  return root;
}

function image(bytes: Buffer, mime: string) {
  if (sniffImageType(bytes) !== mime) invalid();
  if (mime === 'image/png') {
    if (bytes.length < 57 || bytes.toString('ascii', 12, 16) !== 'IHDR' || bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 25_000_000) invalid();
    let data = false;
    for (let offset = 8; offset + 12 <= bytes.length;) {
      const end = offset + 8 + bytes.readUInt32BE(offset);
      if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) invalid();
      const type = bytes.toString('latin1', offset + 4, offset + 8);
      if (type === 'IDAT') data = true;
      if (type === 'IEND') return data && end + 4 === bytes.length ? undefined : invalid();
      offset = end + 4;
    }
  } else {
    let frame = false;
    for (let pos = 2; pos + 9 < bytes.length;) {
      if (bytes[pos] !== 255) invalid();
      const marker = bytes[pos + 1];
      const length = bytes.readUInt16BE(pos + 2);
      if (length < 2 || pos + 2 + length > bytes.length) invalid();
      if ([192, 193, 194].includes(marker)) {
        if (bytes.readUInt16BE(pos + 5) * bytes.readUInt16BE(pos + 7) > 25_000_000) invalid();
        frame = true;
      }
      if (marker === 218 && frame) {
        if (bytes.lastIndexOf(Buffer.from([0xff, 0xd9])) > pos + 1 + length) return;
        invalid();
      }
      pos += 2 + length;
    }
  }
  invalid();
}

async function office(bytes: Buffer, word: boolean) {
  if (bytes.readUInt32LE(0) !== 0x04034b50) invalid();
  const zip = await fromBufferPromise(bytes, { lazyEntries: true, strictFileNames: true });
  try {
    const names = new Set<string>();
    const main = word ? 'word/document.xml' : 'xl/workbook.xml';
    let size = 0;
    if (zip.entryCount > 512) invalid();
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      size += entry.uncompressedSize;
      if (size > 20 * 1024 * 1024 || !entry.canDecodeFileData() || entry.isEncrypted() ||
          names.has(name.toLowerCase()) || !/^[\w./[\] -]+$/.test(name) || name.includes('..')) invalid();
      names.add(name.toLowerCase());
      if (name.endsWith('/') && !entry.uncompressedSize) continue;
      const header = await zip.readLocalFileHeaderPromise(entry);
      if (!header.fileName.equals(entry.fileNameRaw)) invalid();
      const part = await buffer(await zip.openReadStreamPromise(entry));
      if (part.length !== entry.uncompressedSize || crc32(part) !== entry.crc32) invalid();
      if (/\.(xml|rels)$/i.test(name)) {
        const root = xml(part, true);
        if (name === main && root !== (word ? 'document' : 'workbook')) invalid();
      } else if (/\.(png|jpe?g)$/i.test(name)) image(part, /\.png$/i.test(name) ? 'image/png' : 'image/jpeg');
      else invalid();
    }
    if (!names.has(main) || !names.has('[content_types].xml') || !names.has('_rels/.rels')) invalid();
  } finally {
    zip.close();
  }
}

function withoutStreamData(text: string): string {
  const lengths = new Map<string, number | null>();
  for (const match of text.matchAll(/(?:^|[\r\n])[ \t]*(\d+)[ \t]+(\d+)[ \t]+obj\s+(\d+)\s+endobj/g)) {
    const key = `${match[1]} ${match[2]}`;
    lengths.set(key, lengths.has(key) ? null : Number(match[3]));
  }
  const objects = /(?:^|[\r\n])[ \t]*\d+[ \t]+\d+[ \t]+obj\b/g;
  let out = '';
  let from = 0;
  for (let found = objects.exec(text); found; found = objects.exec(text)) {
    let i = found.index + found[0].length;
    let depth = 0;
    let top = '';
    let closedAt = -1;
    for (;;) {
      if (i >= text.length) return text;
      const c = text[i];
      if (!text.startsWith('stream', i) && c !== ' ' && c !== '\n' && c !== '\r' && c !== '\t' && c !== '\f' && c !== '\0') closedAt = -1;
      if (c === '(') {
        let open = 1;
        for (i++; i < text.length && open; i++) {
          if (text[i] === '\\') i++;
          else if (text[i] === '(') open++;
          else if (text[i] === ')') open--;
        }
        if (open) return text;
        if (depth === 1) top += ' ';
      } else if (c === '%') {
        while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++;
      } else if (c === '<' && text[i + 1] === '<') {
        depth++;
        i += 2;
      } else if (c === '>' && text[i + 1] === '>') {
        if (--depth < 0) return text;
        i += 2;
        closedAt = depth === 0 ? i : -1;
      } else if (c === '<') {
        const close = text.indexOf('>', i);
        if (close < 0) return text;
        i = close + 1;
        if (depth === 1) top += ' ';
      } else if (depth === 0 && text.startsWith('endobj', i)) {
        objects.lastIndex = i + 6;
        break;
      } else if (depth === 0 && text.startsWith('stream', i) && closedAt >= 0 && /^(?:\r\n|\n)/.test(text.slice(i + 6, i + 8))) {
        const declared = [...top.matchAll(/\/Length\s+(\d+)(?:\s+(\d+)\s+R\b)?/g)];
        if (declared.length !== 1) return text;
        const length = declared[0][2] === undefined ? Number(declared[0][1]) : lengths.get(`${declared[0][1]} ${declared[0][2]}`);
        if (length === undefined || length === null) return text;
        const start = i + (text[i + 6] === '\r' ? 8 : 7);
        const end = start + length;
        if (!Number.isSafeInteger(end) || !/^(?:\r\n|\n|\r)?endstream\b/.test(text.slice(end, end + 12))) return text;
        out += text.slice(from, start);
        from = end;
        i = end;
      } else {
        if (depth === 1) top += c;
        i++;
      }
    }
  }
  return out + text.slice(from);
}

export async function parseFile(body: Record<string, unknown>) {
  const filename = line(body.filename, 160, true);
  const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
  const data = body.data;
  const mime = body.mime === 'text/xml' ? 'application/xml' : body.mime;
  if (!/^[^\\/:*?"<>|]+\.[a-z0-9]+$/i.test(filename) || !Object.hasOwn(TYPES, ext) || mime !== TYPES[ext] ||
      typeof data !== 'string' || !data.length || data.length > 6990508) return invalid();
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > 5242880 || bytes.toString('base64') !== data) return invalid();
  try {
    checkText(filename);
    const text = bytes.toString('latin1');
    checkText(text);
    if (ext === 'xml') xml(bytes);
    else if (ext === 'pdf') {
      const decoded = withoutStreamData(text).replace(/#([0-9a-f]{2})/gi, (_, n: string) => String.fromCharCode(parseInt(n, 16)));
      if (!/^%PDF-[12]\.\d[\r\n]/.test(text) || !/startxref\s+\d+\s+%%EOF\s*$/.test(text) || !/\/Type\s*\/Catalog\b/.test(decoded) ||
          /\/(?:JS|JavaScript|AA|Launch|EmbeddedFile[s]?|RichMedia|XFA|Encrypt|ObjStm|SubmitForm|GoToR)\b/i.test(decoded)) invalid();
    } else if (ext === 'docx' || ext === 'xlsx') await office(bytes, ext === 'docx');
    else image(bytes, mime);
  } catch {
    return invalid();
  }
  return { bytes, filename, mime, sha256: digest(bytes) };
}
