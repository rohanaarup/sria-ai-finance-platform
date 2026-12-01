/**
 * G2-10.7 Security Secret Scanner & CycloneDX 1.5 SBOM Generator.
 *
 * 1. Scans tracked repository files (excluding node_modules, dist, .git, reports)
 *    for hardcoded high-confidence secrets, private keys, or real BTP/SAP credentials.
 * 2. Generates a deterministic CycloneDX 1.5 JSON SBOM from package-lock.json
 *    at reports/sbom.cdx.json.
 * 3. Runs npm audit (if --audit flag passed) in CI.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { execSync } from 'node:child_process';

const root = resolve(process.cwd());
const IGNORE_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'reports',
  'gen',
  '.cds-gen',
  'playwright-report',
  'test-results',
]);

const SECRET_RULES = [
  { id: 'PRIVATE_KEY', regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  { id: 'AWS_ACCESS_KEY', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { id: 'GITHUB_PAT', regex: /\bghp_[A-Za-z0-9]{36}\b/g },
  { id: 'OPENAI_SK', regex: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/g },
  { id: 'SLACK_TOKEN', regex: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g },
  { id: 'HARDCODED_BEARER', regex: /Authorization["']?\s*[:=]\s*["']Bearer\s+(?!<|\$\{|test|fake|mock)[A-Za-z0-9._-]{28,}["']/gi },
];

const TEXT_EXTS = new Set([
  '.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.cds', '.yml', '.yaml', '.md', '.env', '.example', '.xml',
]);

function walkFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (IGNORE_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkFiles(full, out);
    } else if (st.isFile()) {
      const dot = entry.lastIndexOf('.');
      const ext = dot >= 0 ? entry.slice(dot).toLowerCase() : '';
      if (TEXT_EXTS.has(ext) && st.size <= 1024 * 1024) {
        out.push(full);
      }
    }
  }
  return out;
}

const findings = [];
const files = walkFiles(root);

for (const file of files) {
  const rel = relative(root, file).replace(/\\/g, '/');
  // Never flag the scanner rule definitions themselves
  if (rel === 'scripts/security-sbom.mjs') continue;
  const content = readFileSync(file, 'utf8');
  for (const rule of SECRET_RULES) {
    rule.regex.lastIndex = 0;
    let m;
    while ((m = rule.regex.exec(content)) !== null) {
      // Allow official RFC/AWS documentation dummy test fixture inside test files
      if (rel.includes('test/') && m[0] === 'AKIAIOSFODNN7EXAMPLE') continue;
      findings.push({ file: rel, rule: rule.id, preview: m[0].slice(0, 12) + '...' });
    }
  }
}

// Generate CycloneDX 1.5 SBOM from package-lock.json
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

const seen = new Map();
const packagesObj = lock.packages ?? {};
for (const [pkgPath, meta] of Object.entries(packagesObj)) {
  if (!pkgPath || !meta || typeof meta !== 'object') continue;
  const name = meta.name || pkgPath.replace(/^.*node_modules\//, '');
  const version = meta.version || '0.0.0';
  if (!name || name.startsWith('.')) continue;
  const key = `${name}@${version}`;
  if (!seen.has(key)) {
    const scope = meta.dev ? 'optional' : 'required';
    seen.set(key, {
      type: 'library',
      'bom-ref': `pkg:npm/${encodeURIComponent(name)}@${version}`,
      name,
      version,
      scope,
      ...(meta.license ? { licenses: [{ license: { id: String(meta.license) } }] } : {}),
      purl: `pkg:npm/${name.startsWith('@') ? '%40' + name.slice(1) : name}@${version}`,
    });
  }
}

const components = Array.from(seen.values()).sort((a, b) =>
  `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`)
);

const sbom = {
  bomFormat: 'CycloneDX',
  specVersion: '1.5',
  serialNumber: `urn:uuid:${createHash('sha256').update(`${pkg.name}@${pkg.version}:${components.length}`).digest('hex').slice(0, 32)}`,
  version: 1,
  metadata: {
    component: {
      type: 'application',
      name: pkg.name || 'sria-ai-finance-platform',
      version: pkg.version || '0.0.0',
    },
    tools: [{ vendor: 'Sria Info Tech', name: 'scripts/security-sbom.mjs', version: '1.0.0' }],
  },
  components,
};

mkdirSync(join(root, 'reports'), { recursive: true });
const sbomPath = join(root, 'reports', 'sbom.cdx.json');
writeFileSync(sbomPath, JSON.stringify(sbom, null, 2) + '\n', 'utf8');

console.log(`[security-sbom] Scanned ${files.length} files: ${findings.length} secret finding(s).`);
console.log(`[security-sbom] Generated CycloneDX 1.5 SBOM with ${components.length} components -> reports/sbom.cdx.json`);

if (process.argv.includes('--audit')) {
  console.log('[security-sbom] Running npm audit --audit-level=high ...');
  try {
    execSync('npm audit --audit-level=high', { stdio: 'inherit' });
  } catch (err) {
    console.error('[security-sbom] npm audit detected high/critical vulnerabilities!');
    process.exitCode = 1;
  }
}

if (findings.length > 0) {
  console.error('[security-sbom] Secret scan findings:', JSON.stringify(findings, null, 2));
  process.exit(1);
}
