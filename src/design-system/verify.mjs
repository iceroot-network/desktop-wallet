/** Verify this committed distribution without a sibling mediakit checkout. */
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const manifest = JSON.parse(await readFile(new URL('./manifest.json', import.meta.url), 'utf8'));
const app = process.argv[2];
if (!Object.hasOwn(manifest.adapters, app || '')) throw new Error('Pass the repository name as the first argument.');
const expected = { ...manifest.files, 'adapter.css': manifest.adapters[app] };
const errors = [];
for (const [file, digest] of Object.entries(expected)) {
  try {
    const bytes = await readFile(new URL(file, import.meta.url));
    if (createHash('sha256').update(bytes).digest('hex') !== digest) errors.push(file);
  } catch { errors.push(`${file} (missing)`); }
}
if (errors.length) throw new Error(`IceRoot design-system drift: ${errors.join(', ')}. Update the canonical mediakit system and sync it.`);
console.log(`${app}: IceRoot design system ${manifest.version} verified (${Object.keys(expected).length} files).`);
