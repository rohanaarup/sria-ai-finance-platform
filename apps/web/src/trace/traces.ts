import single from './traces/single-metric.json';
import comparison from './traces/comparison.json';
import variance from './traces/variance.json';
import anomaly from './traces/anomaly.json';
import multi from './traces/multi-step.json';
import type { TraceRecord } from './trace-helpers';

/** five recorded runs (mock data, template planner, no model); kept equal to tests/fixtures/traces by a test */
export const RECORDED_TRACES: TraceRecord[] = [single, comparison, variance, anomaly, multi] as TraceRecord[];
