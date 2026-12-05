import cds from '@sap/cds';
import { randomUUID } from 'node:crypto';
import { getConfig } from './lib/config/app-config.ts';
import { getTelemetryRuntime } from './lib/telemetry/index.ts';
import { describeSecretSource } from './lib/secrets/index.ts';
import { registerAgentSseRoute } from './agent/events/sse.ts';
import { getRunEngine } from './agent/runtime/run-engine.ts';

// Fail at startup (not at first request) when configuration is invalid.
const config = getConfig();

cds.on('bootstrap', (app) => {
  // G2-10: Correlation-ID middleware, redacted structured logging & authz anomaly tracking
  app.use((req, res, next) => {
    const startMs = Date.now();
    const incomingCorr = req.headers['x-correlation-id'];
    const correlationId =
      typeof incomingCorr === 'string' && incomingCorr.trim() ? incomingCorr.trim().slice(0, 64) : randomUUID();
    res.setHeader('X-Correlation-Id', correlationId);
    res.on('finish', () => {
      if (!config.telemetryEnabled) return;
      const telemetry = getTelemetryRuntime();
      const durationMs = Date.now() - startMs;
      if (req.path.startsWith('/api/') && (res.statusCode === 401 || res.statusCode === 403)) {
        telemetry.metrics.recordAuthzViolation();
      }
      if (req.path.startsWith('/api/') || res.statusCode >= 500) {
        telemetry.logger.log({
          level: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
          component: 'http',
          event: 'request.finished',
          correlationId,
          statusCode: res.statusCode,
          durationMs,
          attrs: { method: req.method, path: req.path },
        });
      }
    });
    next();
  });

  // CORS: explicit allow-list per environment (CORS_ALLOWED_ORIGINS); never '*'.
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      if (config.corsAllowedOrigins.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, PATCH, DELETE');
        res.setHeader('Access-Control-Allow-Headers', 'X-Requested-With,content-type,authorization,Last-Event-ID,Cache-Control');
      } else if (req.method === 'OPTIONS') {
        return res.sendStatus(403);
      }
    }
    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    next();
  });

  // Direct REST health endpoint (public; reveals no secrets). Reads the same
  // validated configuration the code uses, so it cannot drift from reality.
  app.get('/health', (req, res) => {
    res.status(200).json({
      status: 'UP',
      service: 'sria-cap-backend',
      version: '0.1.0',
      timestamp: new Date().toISOString(),
      environment: config.nodeEnv,
      environmentTier: config.tier,
      isSynthetic: config.isSynthetic,
      components: {
        capService: { status: 'UP', profile: cds.env.profile || 'development' },
        database: { status: 'UP', dialect: cds.env.requires?.db?.kind || 'unknown' },
        dataProvider: { status: 'UP', mode: config.financeProvider },
        aiEngine: { status: 'UP', provider: config.aiProvider, mode: config.aiMode, model: config.aiMode === 'live' ? (config.aiModels.goal ?? null) : 'mock-goal-model-v2', approved: config.aiApproved || config.aiMode !== 'live' },
        agentRuntime: { status: config.agentRuntime ? 'UP' : 'DISABLED', mode: config.agentRuntime ? 'on' : 'off' },
        // G2-15: how credentials are read and whether telemetry is leaving the process. Kinds and counters only: no path, endpoint, alias or error text.
        secrets: describeSecretSource(config),
        telemetry: (() => { const x = getTelemetryRuntime().exportStatus(); return { sink: x.sink, exporting: x.exporting, ...(x.stats ? { sent: x.stats.sent, failed: x.stats.failed, dropped: x.stats.dropped, queued: x.stats.queued } : {}) }; })(),
        // G2-12: deployment-level only. Per-tenant connections are in the admin API; no hosts, aliases or credentials appear here.
        platforms: {
          status: config.financeProvider === 'fabric' || config.financeProvider === 'datasphere' || Object.keys(config.fabric.endpoints).length > 0 ? 'UP' : 'DISABLED',
          activeProvider: config.financeProvider,
          tier: config.tier,
          platforms: [
            { type: 'fabric', enabled: config.financeProvider === 'fabric' || Object.keys(config.fabric.endpoints).length > 0, verified: config.fabric.verified, live: Object.keys(config.fabric.endpoints).length > 0 && config.fabric.verified },
            { type: 'datasphere', enabled: config.datasphereSlot, verified: false, live: false, note: 'fixture-only slot, not live' }
          ]
        }
      }
    });
  });

  // G2-05: Server-Sent Events stream for structured agent run timelines
  registerAgentSseRoute(app);
});

cds.once('listening', () => {
  // G2-05 (D-10): Recover interrupted runs on persistent databases (file SQLite / HANA).
  // Skip on ':memory:' test databases because an extra pooled tx opens a separate empty in-memory DB.
  const dbUrl = cds.env.requires?.db?.credentials?.url;
  if (config.agentRuntime && dbUrl && dbUrl !== ':memory:') {
    void getRunEngine()
      .recoverInterruptedRuns()
      .catch((err) => {
        console.error('[AgentRuntime] Crash recovery error:', err);
      });
  }
});

export default cds.server;
