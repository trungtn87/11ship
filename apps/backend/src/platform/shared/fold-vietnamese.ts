
const FROM = 'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ';
const TO = 'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd';

const MAP = new Map<string, string>([...FROM].map((ch, index) => [ch, TO[index] ?? ch]));

export function foldVietnamese(input: string): string {
  let out = '';
  for (const ch of input.toLowerCase()) {
    out += MAP.get(ch) ?? ch;
  }
  return out.replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
}

export function likeContains(folded: string): string {
  return `%${folded.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
