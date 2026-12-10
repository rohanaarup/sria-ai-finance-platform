/**
 * Live AI provider key resolution (G2-16).
 *
 * The key is NEVER stored in AppConfig (which is logged, serialised and shown by /health). It is resolved at the
 * moment a provider is created, from the configured secret source:
 *   SECRET_SOURCE=file  the file named by the alias inside SECRET_FILE_DIR (managed secret store mount, re-read on use)
 *   SECRET_SOURCE=env   the environment variable named by the alias (default AI_RUNTIME_API_KEY); developer machines only,
 *                       refused in pilot/production unless SECRET_ENV_EXCEPTION=true (see app-config.ts)
 */
import { FileSecretSource } from '../secrets/index.ts';

export const DEFAULT_AI_KEY_ALIAS = 'AI_RUNTIME_API_KEY';

export interface AiKeyConfig {
  secrets: { source: 'env' | 'file'; fileDir?: string };
  aiKeyAlias: string;
}

/** Returns the key or undefined. Never throws, never logs. */
export function resolveAiApiKey(cfg: AiKeyConfig, env: Record<string, string | undefined> = process.env): string | undefined {
  const alias = cfg.aiKeyAlias || DEFAULT_AI_KEY_ALIAS;
  if (cfg.secrets.source === 'file') {
    if (!cfg.secrets.fileDir) return undefined;
    // the same FileSecretSource that createSecretSource() returns for SECRET_SOURCE=file (used directly because it reads synchronously)
    return new FileSecretSource(cfg.secrets.fileDir).get(alias);
  }
  const v = env[alias];
  return v === undefined || v === '' ? undefined : v;
}

/** True when the endpoint host is this machine (a self-hosted model; no key needed in mock/local tiers). */
export function isLoopbackEndpoint(endpoint: string | undefined): boolean {
  if (!endpoint) return false;
  try {
    const h = new URL(endpoint).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return h === 'localhost' || h === '127.0.0.1' || h === '::1';
  } catch { return false; }
}
