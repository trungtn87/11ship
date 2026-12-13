#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [prefix, directory, ...names] = process.argv.slice(2);
if (prefix === undefined || directory === undefined || names.length === 0) {
  console.error('usage: ci-print-shots <title-prefix> <directory> <name> [<name> ...]');
  process.exit(2);
}
const PART = 4_000;
const CAPACITY = 10 + 10;
const lines = [];
const manifest = [];
for (const name of names) {
  const file = join(directory, `${name}.webp`);
  if (!existsSync(file)) {
    continue;
  }
  const encoded = readFileSync(file).toString('base64');
  const total = Math.ceil(encoded.length / PART);
  if (lines.length + total > CAPACITY) {
    continue;
  }
  manifest.push(`${name}=${String(total)}`);
  for (let index = 0; index < total; index += 1) {
    lines.push(`title=${prefix} ${name} ${String(index + 1)}/${String(total)} (image data)::${encoded.slice(index * PART, (index + 1) * PART)}`);
  }
}
console.log(`::notice title=${prefix} manifest::${manifest.join(' ')}`);
lines.forEach((line, index) => {
  console.log(`::${index < 9 ? 'notice' : 'warning'} ${line}`);
});
