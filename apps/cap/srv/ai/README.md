# apps/cap/srv/ai

**System:** AI (request understanding and the model gateway)

**What it is:** The OLDER request flow plus the parts the agent reuses: goal understanding, the LLM gateway (mock/replay/live), prompts, the first tool registry. `srv/agent` calls into it; it does not call `srv/agent`.

**Read first:** `goal/goal-service.ts`, then `gateway/llm-gateway.ts`, then `prompts/`.

**Careful here:** `gateway/redaction.ts` and `goal/injection-guard.ts` (privacy and prompt-injection defences).

See `docs/learning/CODE-MAP.md` for the whole map.
