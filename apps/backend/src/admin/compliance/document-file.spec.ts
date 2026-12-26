import { crc32 } from 'node:zlib';
import { describe, expect, it } from '@jest/globals';
import { parseFile } from './document-file';
import { parseDocument } from './document-input';

function archive(entries: Record<string, string>) {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const filename = Buffer.from(name);
    const bytes = Buffer.from(text);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(bytes.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(filename.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    header.copy(entry, 6, 4);
    entry.writeUInt32LE(offset, 42);
    directory.push(entry, filename);
    parts.push(header, filename, bytes);
    offset += header.length + filename.length + bytes.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...directory, end]).toString('base64');
}

const xml = (text: string) => ({ filename: 'receipt.xml', mime: 'application/xml', data: Buffer.from(text).toString('base64') });

describe('administrative document validation', () => {
  it('restricts Office packages to validated XML and images', async () => {
    const parts = { '[Content_Types].xml': '<Types/>', '_rels/.rels': '<Relationships/>' };
    const word = { filename: 'a.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
    const sheet = { filename: 'b.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    const doc = { ...parts, 'word/document.xml': '<document/>' };
    expect((await parseFile({ ...word, data: archive(doc) })).filename).toBe('a.docx');
    expect((await parseFile({ ...sheet, data: archive({ ...parts, 'xl/workbook.xml': '<workbook/>' }) })).filename).toBe('b.xlsx');
    await expect(parseFile({ ...sheet, data: archive(doc) })).rejects.toThrow();
    await expect(parseFile({ ...word, data: archive({ ...doc, 'word/vbaProject.bin': 'x' }) })).rejects.toThrow();
    await expect(parseFile({ ...word, data: archive({ ...doc, '_rels/.rels': '<Relationship TargetMode="External"/>' }) })).rejects.toThrow();
  });

  it('rejects malformed, secret, active, oversized and disguised content', async () => {
    for (const bad of ['<!DOCTYPE data><data/>', '<script/>', '<data>', '<data>-----BEGIN PRIVATE KEY-----</data>', '<password/>']) {
      await expect(parseFile(xml(bad))).rejects.toThrow();
    }
    const good = xml('<receipt/>');
    for (const patch of [{ mime: 'application/pdf' }, { filename: '../x.xml' }, { data: 'x'.repeat(6990510) },
      { data: good.data + '-' }, { filename: 'a.png', mime: 'image/png' }]) {
      await expect(parseFile({ ...good, ...patch })).rejects.toThrow();
    }
    const pdf = (action: string) => parseFile({ filename: 'doc.pdf', mime: 'application/pdf',
      data: Buffer.from('%PDF-1.7\n1 0 obj <</Type /Catalog ' + action + '>> endobj\nstartxref\n12\n%%EOF').toString('base64') });
    await expect(pdf('/J#53 1 0 R')).rejects.toThrow();
    await expect(pdf('/OpenAction << /S /JavaScript /JS (x) >>')).rejects.toThrow();
    await expect(pdf('/OpenAction << /S /Launch >>')).rejects.toThrow();
    expect((await pdf('/OpenAction [3 0 R /Fit]')).sha256).toHaveLength(64);
    const withStream = (body: string) => parseFile({ filename: 'doc.pdf', mime: 'application/pdf',
      data: Buffer.from('%PDF-1.7\n1 0 obj <</Type /Catalog>> endobj\n2 0 obj <</Length 9>>\nstream\n' + body + '\nendstream endobj\nstartxref\n12\n%%EOF', 'latin1').toString('base64') });
    expect((await withStream('abc/JS /AA /ObjStm /Encrypt xyz')).sha256).toHaveLength(64);
    await expect(parseFile({ filename: 'doc.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.7\n1 0 obj <</Type /Catalog /JS 3 0 R>> endobj\n2 0 obj <</Length 3>>\nstream\nabc\nendstream endobj\nstartxref\n12\n%%EOF', 'latin1').toString('base64') })).rejects.toThrow();
    expect((await pdf('')).sha256).toHaveLength(64);
    const started = Date.now();
    await expect(parseFile({ filename: 'doc.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.7\n1 0 obj <</Type /Catalog>> endobj\n' + 'stream\n'.repeat(400000) + 'startxref\n12\n%%EOF', 'latin1').toString('base64') })).resolves.toMatchObject({ filename: 'doc.pdf' });
    expect(Date.now() - started).toBeLessThan(2000);
    await expect(parseFile({ filename: 'doc.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.7\n1 0 obj <</Type /Catalog>> endobj\n2 0 obj\nstream\nabc\nendstream endobj\n3 0 obj <</JS 1 0 R>> endobj\nstream\n' + 'x'.repeat(20) + '\nstartxref\n12\n%%EOF', 'latin1').toString('base64') })).rejects.toThrow();
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    expect((await parseFile({ filename: 'a.png', mime: 'image/png', data: png })).bytes.length).toBe(68);
    const sof = [0xff, 0xc0, 0, 17, 8, 0, 1, 0, 1, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1];
    const sos = [0xff, 0xda, 0, 12, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 0x3f, 0];
    const jpeg = (parts: number[][]) => parseFile({ filename: 'a.jpg', mime: 'image/jpeg', data: Buffer.from([0xff, 0xd8, ...parts.flat()]).toString('base64') });
    expect((await jpeg([sof, sos, [0x12, 0x34, 0xff, 0xd9]])).bytes.length).toBeGreaterThan(30);
    await expect(jpeg([[0xff, 0xfe, 0, 4, 0xff, 0xd9], sof, sos, [0x12, 0x34]])).rejects.toThrow();
    await expect(jpeg([sof, sos, [0x12, 0x34]])).rejects.toThrow();
  });

  it('validates dates, official references and exact integer amounts', async () => {
    const base = { ...xml('<receipt/>'), kind: 'upload', version: 0, title: 'A', reference: 'R', issuer: 'B',
      issued: '2024-02-29', category: 'PAYMENT', paid: '100', due: '100' };
    await expect(parseDocument(base)).resolves.toMatchObject({ payment: { paid: '100' } });
    for (const bad of [{ paid: '101' }, { paid: 100 }, { paid: '-1' }, { paid: '1.2' }, { due: '1e2' },
      { issued: '2025-02-29' }, { expires: '2023-10-10' }, { issuer: '' }, { reference: '' }]) {
      await expect(parseDocument({ ...base, ...bad })).rejects.toThrow();
    }
  });
});
