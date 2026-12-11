namespace sria.finance;

using { managed } from '@sap/cds/common';

/**
 * G2-17 capability state (ADR-029). Additive tables so TenantAdmin settings survive a restart.
 * Defaults are unchanged: with no rows every capability is OFF, no research domain is allowed, no document is indexed.
 */
entity CapabilitySwitches : managed {
  key tenantId   : String(100);
  key capability : String(30);
  enabled        : Boolean not null default false;
  changedBy      : String(100);
}

/** append-only record of every switch change */
entity CapabilitySwitchAudit {
  key ID         : UUID;
  tenantId       : String(100) not null;
  capability     : String(30) not null;
  enabled        : Boolean not null;
  actorId        : String(100) not null;
  at             : Timestamp not null;
}

/** research allowlist (one list for the deployment, set by a TenantAdmin) */
entity ResearchDomains {
  key domain : String(253);
}

/** approved documents (decision D-33: only approved documents, with a named owner, label and retention) */
entity ApprovedDocuments : managed {
  key tenantId   : String(100);
  key documentId : String(64);
  title          : String(200) not null;
  owner          : String(100) not null;
  sensitivity    : String(20) not null;
  retentionDays  : Integer not null;
  text           : LargeString not null;
}
