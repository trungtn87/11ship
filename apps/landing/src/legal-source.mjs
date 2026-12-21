import { readFileSync } from 'node:fs';

const filled = (value) => typeof value === 'string' && value.trim() !== '';

export function validateLegal(name, data) {
  const fail = (reason) => {
    throw new Error(`Dữ liệu pháp lý "${name}" không hợp lệ: ${reason}`);
  };
  if (!filled(data?.version) || !data.version.startsWith(`${name}-`)) fail(`version phải bắt đầu bằng "${name}-"`);
  if (!filled(data.updatedAt)) fail('thiếu updatedAt');
  if (!Array.isArray(data.sections) || data.sections.length === 0) fail('danh sách mục trống');
  const ids = new Set();
  data.sections.forEach((section, index) => {
    const where = `mục thứ ${index + 1}`;
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(section?.id ?? '')) fail(`${where} thiếu id hoặc id sai định dạng`);
    if (ids.has(section.id)) fail(`${where} trùng id "${section.id}"`);
    ids.add(section.id);
    if (!filled(section.title)) fail(`${where} thiếu title`);
    if (!Array.isArray(section.paragraphs) || section.paragraphs.length === 0 || !section.paragraphs.every(filled)) {
      fail(`${where} có paragraphs trống`);
    }
  });
  return data;
}

export function readLegal(name) {
  const file = new URL(`../../backend/src/platform/legal/${name}-content.json`, import.meta.url);
  return validateLegal(name, JSON.parse(readFileSync(file, 'utf8')));
}
