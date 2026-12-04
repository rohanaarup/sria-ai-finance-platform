/**
 * Egress allowlist for platform hosts (G2-12).
 *
 * A platform adapter may only open a connection to a host that an operator listed explicitly in
 * FABRIC_ALLOWED_HOSTS. An empty list means "nothing is allowed", never "everything". Patterns are
 * either an exact host name or `*.suffix` (at least one label before the suffix). A bare `*` is invalid.
 */
const PATTERN = /^(\*\.)?[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;

export function parseAllowedHosts(csv: string | undefined): string[] {
  if (!csv) return [];
  return csv.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

/** Returns the patterns that are not valid, for configuration validation. */
export function invalidHostPatterns(patterns: readonly string[]): string[] {
  return patterns.filter((p) => !PATTERN.test(p) || p === '*' || p.startsWith('*.') && p.length < 4);
}

export function hostMatchesAllowlist(host: string, allow: readonly string[]): boolean {
  const h = host.trim().toLowerCase();
  if (!h || !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(h)) return false;
  for (const p of allow) {
    if (!PATTERN.test(p)) continue;
    if (p.startsWith('*.')) {
      const suffix = p.slice(1); // ".example.com"
      if (h.endsWith(suffix) && h.length > suffix.length) return true;
    } else if (h === p) return true;
  }
  return false;
}
