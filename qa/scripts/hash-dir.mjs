#!/usr/bin/env node
/** Hash every file under a directory (sorted relative paths, trailing dots safe). */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] || '.');
const files = [];
function walk(dir, rel) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walk(full, relPath);
    else if (entry.isFile()) files.push({ full, relPath });
  }
}
walk(root, '');
files.sort((a, b) => a.relPath.localeCompare(b.relPath));
for (const file of files) {
  const bytes = readFileSync(file.full);
  const sha = createHash('sha256').update(bytes).digest('hex');
  console.log(`${sha}  ${file.relPath}  ${bytes.length}`);
}
