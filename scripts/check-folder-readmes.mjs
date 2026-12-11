/**
 * G2-19: keeps the repository map true.
 *  1. Every source folder in REQUIRED has a README.md.
 *  2. docs/learning/CODE-MAP.md lists every REQUIRED folder, and every folder it lists exists.
 * Run: node scripts/check-folder-readmes.mjs   (exit 1 on any problem). Also used by tests/docs/folder-readmes.test.ts.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const subdirs = (root, rel) => readdirSync(join(root, rel)).filter((n) => statSync(join(root, rel, n)).isDirectory() && !['node_modules', 'dist', 'data', 'helpers', 'gen'].includes(n)).map((n) => `${rel}/${n}`);

/** the folders that must carry a README: the fixed top-level set plus every direct child of srv and web/src */
export function requiredFolders(root) {
  const fixed = ['apps/cap/srv', 'apps/cap/db', 'apps/cap/test', 'apps/web/src', 'packages/contracts', 'tests', 'scripts', 'docs'];
  return [...new Set([...fixed, ...subdirs(root, 'apps/cap/srv'), ...subdirs(root, 'apps/web/src')])].sort();
}

export function check(root = resolve(dirname(fileURLToPath(import.meta.url)), '..')) {
  const problems = [];
  const req = requiredFolders(root);
  for (const f of req) if (!existsSync(join(root, f, 'README.md'))) problems.push(`missing README.md in ${f}`);
  const mapPath = join(root, 'docs/learning/CODE-MAP.md');
  if (!existsSync(mapPath)) { problems.push('missing docs/learning/CODE-MAP.md'); return problems; }
  const map = readFileSync(mapPath, 'utf8');
  const listed = [...map.matchAll(/^\|\s*`([^`]+)`\s*\|/gm)].map((m) => m[1].replace(/\/$/, ''));
  for (const l of listed) if (!existsSync(join(root, l))) problems.push(`CODE-MAP lists "${l}" which does not exist`);
  for (const f of req) if (!listed.includes(f)) problems.push(`CODE-MAP does not list ${f}`);
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const p = check();
  if (p.length) { console.error(p.map((x) => ` - ${x}`).join('\n')); process.exit(1); }
  console.log('folder READMEs and code map: OK');
}
