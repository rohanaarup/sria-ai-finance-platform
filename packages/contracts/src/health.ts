/**
 * System Health Response Contract
 */
export interface HealthStatusResponse {
  status: 'UP' | 'DOWN' | 'DEGRADED';
  service: string;
  version: string;
  timestamp: string;
  environment: string;
  components: {
    capService: {
      status: 'UP' | 'DOWN';
      profile: string;
    };
    database: {
      status: 'UP' | 'DOWN';
      dialect: 'sqlite' | 'hana' | 'memory';
    };
    dataProvider: {
      status: 'UP' | 'DOWN';
      mode: 'mock' | 's4hana' | 'fabric' | 'datasphere';
    };
    /** G2-12: deployment-level view of the enterprise platforms (public; no tenant data, hosts or credentials). */
    platforms?: {
      status: 'UP' | 'DISABLED';
      activeProvider: 'mock' | 's4hana' | 'fabric' | 'datasphere';
      tier: 'mock' | 'local' | 'pilot' | 'production';
      platforms: Array<{ type: 'fabric' | 'datasphere'; enabled: boolean; verified: boolean; live: boolean; note?: string }>;
    };
    aiEngine: {
      status: 'UP' | 'DOWN';
      provider: string;
    };
  };
}

