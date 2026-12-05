# Rotating a platform secret without downtime (G2-15)

**Status:** procedure written and the *mechanism* is tested (`apps/cap/test/secrets-otlp.test.ts`: a rotated file is used at the next token request with no failed request in between). It has **never been performed against a real platform or a real managed secret store** (GAP-27). The first real rotation must be recorded in the table at the end.

> Plain-language summary: a platform secret is like a password for the application. To change it safely you first make the new one valid *alongside* the old one, switch the application to the new one, and only then remove the old one. The application reads the secret file every time it needs a new access token, so no restart is needed.

## Applies to

Any alias held by the secret source: the platform service-principal secret (for example the alias in `credentialRef` of a connection) and the telemetry token (`TELEMETRY_AUTH_REF`).

## Preconditions

- `SECRET_SOURCE=file` and `SECRET_FILE_DIR` pointing at the directory the managed store mounts (one file per alias).
- Someone with rights to create a second secret on the identity provider application (Entra: *App registration → Certificates & secrets*).
- A maintenance contact for the platform in case the new secret is rejected.

## Steps

1. **Create the new secret** on the identity provider while the old one stays valid. Copy the value straight into the managed store. Never paste it into chat, a ticket, a document or a terminal history.
2. **Publish it to the mount**: the managed store updates the file for the alias. (A file is read in full at each use, so replace it atomically: write a temp file, then rename.)
3. **Confirm presence** (prints present or missing only, never the value):
   `node apps/cap/scripts/check-secrets.ts --aliases <alias>`
4. **Wait for the cached token to expire** (the token lifetime is set by the identity provider, often 60 to 90 minutes, and the application refreshes it about a minute before expiry; confirm the real value during the first rotation) or force it by restarting one instance outside peak time. From the next token request the new secret is used.
5. **Verify**: `/health` shows the platform `UP`; a test question returns an answer; the telemetry `failed` counter in `/health` does not grow (for the telemetry token).
6. **Revoke the old secret** on the identity provider only after step 5 passes.
7. **Record** the rotation below (date, alias name, who, result). Never record values.

## If something goes wrong

| Symptom | Likely cause | Action |
|---|---|---|
| `[AUTH]` errors after step 4 | New secret wrong or not yet active, or file unreadable | Put the old value back (still valid until step 6); check file permissions and size (a secret file over 16 KB is ignored) |
| `MISSING` in step 3 | Alias name differs from the file name | The file name must equal the alias exactly (letters, digits, `.`, `_`, `-`; starts with a letter) |
| Errors only on one instance | That instance has not refreshed its token | Restart that instance |

## Rotation record

| Date | Alias | Performed by | Result | Evidence |
|---|---|---|---|---|
| _none yet_ | | | | |
