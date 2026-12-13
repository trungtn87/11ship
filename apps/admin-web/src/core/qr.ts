import { qrcodegen } from '../vendor/qrcodegen.js';

export interface QrMatrix {
  readonly size: number;
  readonly dark: readonly (readonly boolean[])[];
}

export function encodeQr(text: string): QrMatrix {
  const qr = qrcodegen.QrCode.encodeText(text, qrcodegen.QrCode.Ecc.MEDIUM);
  const dark: boolean[][] = [];
  for (let y = 0; y < qr.size; y += 1) {
    const row: boolean[] = [];
    for (let x = 0; x < qr.size; x += 1) {
      row.push(qr.getModule(x, y));
    }
    dark.push(row);
  }
  return { size: qr.size, dark };
}

export function qrPath(matrix: QrMatrix, quiet: number): string {
  const parts: string[] = [];
  for (let y = 0; y < matrix.size; y += 1) {
    const row = matrix.dark[y] ?? [];
    let x = 0;
    while (x < matrix.size) {
      if (row[x] !== true) {
        x += 1;
        continue;
      }
      const start = x;
      while (x < matrix.size && row[x] === true) {
        x += 1;
      }
      parts.push(`M${start + quiet} ${y + quiet}h${x - start}v1h${start - x}z`);
    }
  }
  return parts.join('');
}
