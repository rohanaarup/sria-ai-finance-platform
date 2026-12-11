/** G2-19: the folder README check passes on the repository and fails on seeded gaps. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error plain .mjs script
import { check, requiredFolders } from '../../scripts/check-folder-readmes.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** a small copy of the repository layout: only the folders and the files the check reads */
function mini(): string {
  const d = mkdtempSync(join(tmpdir(), 'readme-check-'));
  for (const f of requiredFolders(root) as string[]) { mkdirSync(join(d, f), { recursive: true }); cpSync(join(root, f, 'README.md'), join(d, f, 'README.md')); }
  mkdirSync(join(d, 'docs/learning'), { recursive: true });
  cpSync(join(root, 'docs/learning/CODE-MAP.md'), join(d, 'docs/learning/CODE-MAP.md'));
  return d;
}

test('the repository passes', () => assert.deepEqual(check(root), []));
test('every required folder has a non-trivial README stating its system', () => {
  for (const f of requiredFolders(root) as string[]) assert.match(readFileSync(join(root, f, 'README.md'), 'utf8'), /\*\*System:\*\*[\s\S]*\*\*Read first:\*\*/, f);
});
test('fails when a README is missing', () => {
  const d = mini(); try { rmSync(join(d, 'apps/cap/srv/ai/README.md')); assert.ok((check(d) as string[]).some((p) => /missing README.md in apps\/cap\/srv\/ai/.test(p))); } finally { rmSync(d, { recursive: true, force: true }); }
});
test('fails when the map lists a folder that does not exist, or omits one', () => {
  const d = mini(); try {
    const p = join(d, 'docs/learning/CODE-MAP.md'); const t = readFileSync(p, 'utf8');
    writeFileSync(p, t + '| `apps/cap/srv/imaginary` | AI | Core | x. |\n');
    assert.ok((check(d) as string[]).some((x) => /does not exist/.test(x)));
    writeFileSync(p, t.split('\n').filter((l) => !l.startsWith('| `apps/cap/srv/bi`')).join('\n'));
    assert.ok((check(d) as string[]).some((x) => /does not list apps\/cap\/srv\/bi/.test(x)));
  } finally { rmSync(d, { recursive: true, force: true }); }
});
test('a newly added srv folder without a README is caught', () => {
  const d = mini(); try { mkdirSync(join(d, 'apps/cap/srv/newthing')); assert.ok((check(d) as string[]).some((p) => /newthing/.test(p))); } finally { rmSync(d, { recursive: true, force: true }); }
});
