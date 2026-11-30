import cds from '@sap/cds';
import { getConfig } from './lib/config/app-config.ts';
import { registerAgentSseRoute } from './agent/events/sse.ts';
import { getRunEngine } from './agent/runtime/run-engine.ts';

// Fail at startup (not at first request) when configuration is invalid.
const config = getConfig();

cds.on('bootstrap', (app) => {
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
        agentRuntime: { status: config.agentRuntime ? 'UP' : 'DISABLED', mode: config.agentRuntime ? 'on' : 'off' }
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
