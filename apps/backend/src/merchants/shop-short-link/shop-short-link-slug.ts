import { randomBytes } from 'node:crypto';

const MAX_BASE = 40;
const MIN_BASE = 3;
const FALLBACK = 'quan';

export function slugifyShopName(name: string): string {
  const folded = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_BASE)
    .replace(/-+$/g, '');
  return folded.length >= MIN_BASE ? folded : `${FALLBACK}${folded.length > 0 ? `-${folded}` : ''}`;
}

export function slugCandidates(name: string, random: () => string = () => randomBytes(3).toString('hex')): readonly string[] {
  const base = slugifyShopName(name);
  const numbered = Array.from({ length: 8 }, (_unused, index) => `${base}-${index + 2}`);
  return [base, ...numbered, `${base}-${random()}`, `${base}-${random()}`];
}

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
