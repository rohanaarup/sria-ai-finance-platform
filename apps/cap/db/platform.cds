namespace sria.finance;

using { sria.finance.DataSourceReferences } from './metric-config';
using { cuid, managed } from '@sap/cds/common';

/**
 * G2-12 — customer architecture registry.
 *
 * A tenant's workspace is wired to a data platform through DataSourceReferences (G2-02). This
 * extension adds what the platform layer needs. The change is ADDITIVE: every existing row keeps
 * working (all new columns are nullable or defaulted) and the S/4HANA selection logic is unchanged.
 *
 * SECURITY RULE (same as the entity it extends): REFERENCES ONLY.
 *   endpointRef    — a key into the server-side endpoint configuration (FABRIC_ENDPOINTS). Not a host with credentials.
 *   credentialRef  — an alias of a secret held in the secret store. Never the secret.
 * No column may ever hold a password, client secret, token, connection string or key. The contracts
 * package rejects such values (ReferenceSchema) and a test scans the table and its API responses.
 *
 * `sourceType` carries the platform type: 'mock' | 's4hana' | 'fabric' | 'datasphere'.
 * One ACTIVE connection per tenant is expected; more than one is a configuration error and the
 * data product refuses to guess between them.
 */
extend DataSourceReferences with {
  endpointRef        : String(100);               // alias → FABRIC_ENDPOINTS entry
  credentialRef      : String(100);               // alias → secret in the secret store
  capabilities       : String(500) default '{}';  // JSON: { documentBalanceCheck, badRowPolicy }
  ownerRole          : String(60);                // role that owns the data behind the connection
  dataClassification : String(20) default 'INTERNAL'; // SYNTHETIC | INTERNAL | CONFIDENTIAL
  status             : String(10) default 'ACTIVE';   // ACTIVE | DISABLED
  verified           : Boolean default false;     // true only after live conformance evidence exists
  verifiedAt         : Timestamp;
}

/**
 * G2-14 — BI report references (link-out first).
 *
 * A tenant-scoped REGISTRY of the BI reports a user may be pointed to. REFERENCES ONLY, like the
 * entity above: an alias, a title and an https link. No token, key or credential column exists, and
 * the contracts package rejects a link that carries one (BiReportRefSchema). Rows are created by
 * database row; there is no write API.
 *   embeddable — the report may be shown inside the application when the embedding capability is on.
 *   allowedRoles — JSON array of role names; empty means any role the tool already allows.
 */
entity BiReportReferences : cuid, managed {
  tenantId     : String(100) not null;
  reportId     : String(64)  not null;
  title        : String(120) not null;
  platform     : String(10)  not null;       // 'powerbi' | 'sac'
  url          : String(500) not null;       // https link, no credentials
  embeddable   : Boolean default false;
  allowedRoles : String(500) default '[]';
  status       : String(10)  default 'ACTIVE';
}
