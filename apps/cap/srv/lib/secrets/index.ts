/**
 * Secret sources (G2-15). A secret is read at the moment it is needed and is never stored in
 * configuration, logs, errors or audit rows.
 *
 *  - EnvSecretSource   developer machines (FABRIC_CRED__<ALIAS>); refused by pilot/production unless an
 *                      explicit, recorded exception is set (see app-config.ts).
 *  - FileSecretSource  a directory that a managed secret store mounts, one file per alias. Files are re-read
 *                      on every use, so rotating the file rotates the credential without a restart.
 *
 * NOT built: a client for a specific managed service (for example the BTP Credential Store REST API). That
 * needs a real instance to verify against; until then the managed store must deliver files (GAP-27).
 */
import { readFileSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { inspect } from 'node:util';
import type { AppConfig } from '../config/app-config.ts';
import { EnvSecretSource, type SecretSource } from '../providers/fabric/token-source.ts';

export type { SecretSource };
export { EnvSecretSource };

const ALIAS = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;
/** A secret is a short credential, not a document: a larger file is a misconfiguration. */
const MAX_SECRET_BYTES = 16 * 1024;

export class FileSecretSource implements SecretSource {
  private readonly root: string;
  constructor(dir: string) { this.root = resolve(dir); }

  get(ref: string): string | undefined {
    if (!ALIAS.test(ref)) return undefined;
    const file = resolve(this.root, ref);
    // the alias pattern excludes separators and '..' sequences, but the resolved path is checked anyway
    if (!file.startsWith(this.root + sep)) return undefined;
    try {
      const st = statSync(file);
      if (!st.isFile() || st.size === 0 || st.size > MAX_SECRET_BYTES) return undefined;
      const v = readFileSync(file, 'utf8').replace(/[\r\n]+$/, '');
      return v === '' ? undefined : v;
    } catch {
      return undefined;
    }
  }
  toJSON() { return '[file secret source]'; }
  [inspect.custom]() { return '[file secret source]'; }
}

/** The source the configuration asks for. */
export function createSecretSource(cfg: Pick<AppConfig, 'secrets'>, env: Record<string, string | undefined> = process.env): SecretSource {
  if (cfg.secrets.source === 'file') {
    if (!cfg.secrets.fileDir) throw new Error('SECRET_FILE_DIR is required when SECRET_SOURCE=file');
    return new FileSecretSource(cfg.secrets.fileDir);
  }
  return new EnvSecretSource(env);
}

/** Non-secret description for /health and the runbook. */
export function describeSecretSource(cfg: Pick<AppConfig, 'secrets' | 'tier'>): { source: 'env' | 'file'; tierCompliant: boolean; exception: boolean } {
  const strict = cfg.tier === 'pilot' || cfg.tier === 'production';
  return {
    source: cfg.secrets.source,
    tierCompliant: !strict || cfg.secrets.source === 'file' || cfg.secrets.envException,
    exception: cfg.secrets.source === 'env' && cfg.secrets.envException
  };
}
