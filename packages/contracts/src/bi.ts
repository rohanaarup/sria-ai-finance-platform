/**
 * BI content contracts (G2-14, ADR-025).
 *
 * A BI report is only ever reached through a REGISTERED reference: a tenant-scoped row that holds an
 * alias, a title and an https link. The registry holds NO token, key or credential. A link that
 * carries credentials (user info, a token-looking query parameter, a fragment) is not a valid
 * reference, because a link is shown to users and can be copied, logged and shared.
 *
 * The embed token is a separate, short-lived, server-side value (`EmbedTokenResponseSchema`). It is
 * never part of a tool result, a model prompt, an audit row or a link.
 */
import { z } from 'zod';

export const BiPlatformEnum = z.enum(['powerbi', 'sac']);
export type BiPlatform = z.infer<typeof BiPlatformEnum>;

/** Query keys that must never appear in a registered link (case-insensitive). */
export const FORBIDDEN_LINK_PARAMS = ['access_token', 'accesstoken', 'token', 'sig', 'signature', 'sas', 'key', 'apikey', 'api_key', 'password', 'pwd', 'secret', 'code', 'auth', 'authorization', 'embedtoken'] as const;

/** Returns a list of reasons a link cannot be registered; empty means acceptable. */
export function linkProblems(raw: string): string[] {
  const problems: string[] = [];
  let u: URL;
  try { u = new URL(raw); } catch { return ['not a valid URL']; }
  if (u.protocol !== 'https:') problems.push('must use https');
  if (u.username || u.password) problems.push('must not contain user info');
  if (u.hash) problems.push('must not contain a fragment');
  for (const k of u.searchParams.keys()) if ((FORBIDDEN_LINK_PARAMS as readonly string[]).includes(k.toLowerCase())) problems.push(`must not carry the "${k}" parameter`);
  for (const v of u.searchParams.values()) if (/^eyJ[A-Za-z0-9_-]{5,}/.test(v) || v.length >= 60) problems.push('a query value looks like a credential');
  if (/[\s<>"']/.test(raw)) problems.push('contains unsafe characters');
  return problems;
}

export const BiLinkUrlSchema = z.string().min(10).max(500).superRefine((v, ctx) => {
  for (const p of linkProblems(v)) ctx.addIssue({ code: 'custom', message: p });
});

export const BiReportRefSchema = z.object({
  tenantId: z.string().min(1).max(100),
  /** Registry alias. Not the vendor's report id. */
  reportId: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/),
  title: z.string().min(1).max(120).regex(/^[^<>\r\n]+$/, 'title must be plain text'),
  platform: BiPlatformEnum,
  url: BiLinkUrlSchema,
  /** The report may be shown inside the application (needs the embedding capability and a verified model). */
  embeddable: z.boolean().default(false),
  /** Empty or absent means any role the tool already allows. */
  allowedRoles: z.array(z.string().min(1).max(60)).max(10).default([]),
  status: z.enum(['ACTIVE', 'DISABLED']).default('ACTIVE')
}).strict();
export type BiReportRef = z.infer<typeof BiReportRefSchema>;

/** What a user or a tool may see about a report. */
export const BiLinkSchema = z.object({
  reportId: z.string(), title: z.string(), platform: BiPlatformEnum, url: z.string(), embeddable: z.boolean()
}).strict();
export type BiLink = z.infer<typeof BiLinkSchema>;

export const BiLinkResultSchema = z.discriminatedUnion('available', [
  z.object({ available: z.literal(true), link: BiLinkSchema }).strict(),
  z.object({ available: z.literal(false), reason: z.enum(['NOT_CONFIGURED', 'NOT_FOUND']), message: z.string() }).strict()
]);
export type BiLinkResult = z.infer<typeof BiLinkResultSchema>;

/** Server-side only. Never serialised into a tool result, prompt, log or audit row. */
export const EmbedTokenResponseSchema = z.object({
  token: z.string().min(1),
  expiresAt: z.string(),
  reportId: z.string(),
  /** true for the stub provider: the value is NOT a Power BI token */
  stub: z.boolean()
}).strict();
export type EmbedTokenResponse = z.infer<typeof EmbedTokenResponseSchema>;

/** A data source as shown to a user or a model: no endpoint, no credential alias. */
export const DataSourceInfoSchema = z.object({
  alias: z.string(),
  platformType: z.enum(['mock', 's4hana', 'fabric', 'datasphere']),
  label: z.string(),
  isSynthetic: z.boolean(),
  verified: z.boolean(),
  status: z.enum(['ACTIVE', 'DISABLED']),
  dataVersions: z.array(z.enum(['actual', 'budget', 'forecast', 'scenario'])),
  isDefault: z.boolean()
}).strict();
export type DataSourceInfo = z.infer<typeof DataSourceInfoSchema>;
