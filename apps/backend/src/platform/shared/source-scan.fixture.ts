import { readFileSync } from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..', '..', '..');

export function sourcePath(relativeToSrc: string): string {
  return path.join(REPO_ROOT, 'apps', 'backend', 'src', relativeToSrc);
}

export function codeOf(relativeToSrc: string): string {
  const text = readFileSync(sourcePath(relativeToSrc), 'utf8');
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
}
