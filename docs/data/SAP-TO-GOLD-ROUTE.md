# SAP → gold layer: route options (G2-12, decisions D-22 and D-23)

**Status: OPEN. No route is chosen, and nothing is built for any of them.** The adapter reads the gold-layer contract, never SAP tables, so the route can be chosen later (or changed) without changing AGENT SRIA code.

Facts below come from official pages read on **2026-12-01** (Microsoft Learn and SAP's published FAQ). Items marked *unconfirmed* came only from search results or pages that could not be opened. Re-check every item with the vendor in writing before spending anything.

## The four routes

| | Route | How data would reach the gold layer | What is documented | What must be verified before building | Cost signal |
|---|---|---|---|---|---|
| **A** | **Microsoft SAP mirroring into Fabric** | An SAP Datasphere **replication flow** lands data in an Azure Data Lake Storage Gen2 container; **Fabric mirroring** merges it into OneLake | Microsoft's page "Mirrored databases from SAP" describes this two-step flow and lists S/4HANA, ECC, BW/4HANA, BW and Datasphere as sources | That SAP Datasphere is licensed and the replication flow is available for your S/4HANA landscape; whether the feature is generally available or in preview for your tenant (the page showed no preview tag, but confirm); region and network constraints | The page states **SAP Datasphere Premium Outbound Integration pricing applies on top of Fabric capacity** |
| **B** | **SAP BDC Connect for Microsoft Fabric** | Zero-copy sharing of SAP Business Data Cloud data products with Fabric | SAP's **December 2025** FAQ: "SAP BDC Connect is … bidirectional, zero-copy sharing of data products between SAP BDC and partner systems" and **general availability for Microsoft Fabric was planned for H2 2026** | **Current** status. That FAQ is a plan almost a year old; community posts suggesting later dates could not be opened (*unconfirmed*). Ask SAP in writing: available today? direction? regions? entitlement? | Entitlement and pricing from SAP |
| **C** | **Fabric Data Factory SAP connectors** | A Data Factory pipeline copies from SAP into the lakehouse | Microsoft's connector list names **SAP BW Application Server, SAP BW Message Server, SAP BW Open Hub, SAP HANA database, SAP Table Application Server, SAP Table Message Server** | Whether any of these connectors reaches the specific S/4HANA tables or views Finance needs; network path (gateway); which SAP views are released for extraction | Fabric capacity; SAP-side licensing for extraction |
| **D** | **Finance-approved extract** | Finance (or the SAP owner) exports an approved extract; it is loaded as bronze, cleaned in silver, published in gold | Nothing special to document | That the extract is approved, scheduled and reconciled | No platform cost; manual effort |

OneLake and Datasphere are **different systems**. Reading from one does not mean the other is involved.

## Recommended default (a recommendation, not a decision)

**Route D for the pilot**, unless Route A or B is verified in writing.

Why: it needs no SAP data platform entitlement, it is available now, and it makes the gold layer's quality rules and reconciliation the focus. A pilot gold layer filled from an approved extract exercises exactly the same adapter, contract and tests as any other route.

## What decision D-23 needs

Written answers (guide G-BDC-1 in the roadmap), with their sources:

1. Does the organisation own SAP Datasphere or SAP Business Data Cloud, and which edition?
2. Is BDC Connect for Microsoft Fabric generally available **today**, in which direction, in which regions?
3. What does outbound integration cost for the expected volumes?
4. Can the S/4HANA source in this landscape be used by the chosen route?
5. For Microsoft: is SAP mirroring generally available or in preview in the organisation's tenant, and what capacity does it need?

## Status of this decision

| Item | Status |
|---|---|
| D-22 first analytical platform (recommended default: Fabric lakehouse) | **Proposed default; not confirmed by the architecture lead / sponsor** |
| D-23 SAP route and entitlement | **OPEN** (BLOCKED on the SAP licence owner's written answers) |
| Any code for Routes A, B or C | **Not started, by design** |
| Datasphere adapter | Fixture-only slot behind `DATASPHERE_SLOT`, labelled not live |
