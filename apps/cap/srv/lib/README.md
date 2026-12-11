# apps/cap/srv/lib

**System:** Shared foundations (security, config, data providers)

**What it is:** Config, authentication, secrets, telemetry, repositories, calculation engine and the data providers (mock, S/4HANA OData, Datasphere, Fabric).

**Read first:** `config/app-config.ts` (every setting and its default), then `auth/auth-guard.ts`, then `providers/provider-factory.ts`.

**Careful here:** `auth/`, `secrets/` and `config/ai-key.ts` (credentials). Never log values from them.

See `docs/learning/CODE-MAP.md` for the whole map.
