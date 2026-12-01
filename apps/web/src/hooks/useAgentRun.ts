import { useState, useRef, useEffect, useCallback } from 'react';
import type {
  AgentEvent,
  AgentRunView,
  DashboardRequest,
  DashboardSpec,
  PlanEditPatch,
  RunBudget,
} from '@sria/contracts';
import { TERMINAL_RUN_STATES } from '@sria/contracts';
import { ApiClient } from '../services/api-client';
import { mergeUniqueEvents, reduceRunFromEvent } from './agent-run-helpers';

export { mergeUniqueEvents, reduceRunFromEvent };

export function useAgentRun() {
  const [run, setRun] = useState<AgentRunView | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [streamMode, setStreamMode] = useState<'sse' | 'polling' | 'idle'>('idle');
  const [error, setError] = useState<string | null>(null);

  const eventSourceRef = useRef<EventSource | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastSeqRef = useRef<number>(0);

  const stopTransport = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => stopTransport(), [stopTransport]);

  const startPollingFallback = useCallback(
    (runId: string) => {
      stopTransport();
      setStreamMode('polling');

      const tick = async () => {
        try {
          const latest = await ApiClient.getAgentRun(runId);
          setRun(latest);
          if (
            TERMINAL_RUN_STATES.has(latest.state) ||
            latest.state === 'AWAITING_USER' ||
            latest.state === 'AWAITING_APPROVAL' ||
            latest.state === 'PAUSED'
          ) {
            stopTransport();
            setStreamMode('idle');
          }
        } catch (err) {
          setError((err as Error).message);
        }
      };

      void tick();
      pollTimerRef.current = setInterval(() => void tick(), 700);
    },
    [stopTransport]
  );

  const attachStream = useCallback(
    (initialRun: AgentRunView) => {
      stopTransport();

      if (TERMINAL_RUN_STATES.has(initialRun.state)) {
        setStreamMode('idle');
        return;
      }

      if (typeof window === 'undefined' || typeof window.EventSource === 'undefined') {
        startPollingFallback(initialRun.runId);
        return;
      }

      try {
        const url = ApiClient.getAgentEventsUrl(initialRun.runId, lastSeqRef.current);
        const es = new window.EventSource(url, { withCredentials: true });
        eventSourceRef.current = es;
        setStreamMode('sse');

        const eventTypes: Array<AgentEvent['type']> = [
          'run.started',
          'goal.understood',
          'plan.created',
          'step.started',
          'tool.selected',
          'tool.result',
          'observation.evaluated',
          'plan.revised',
          'approval.requested',
          'approval.resolved',
          'clarification.requested',
          'run.paused',
          'run.cancelled',
          'response.composed',
          'run.completed',
          'run.failed',
        ];

        const onSseEvent = (raw: MessageEvent) => {
          try {
            const parsed = ApiClient.parseAgentEvent(raw.data);
            lastSeqRef.current = Math.max(lastSeqRef.current, parsed.seq);
            setEvents((prev) => mergeUniqueEvents(prev, [parsed]));
            setRun((prev) => reduceRunFromEvent(prev, parsed));

            if (
              parsed.type === 'plan.created' ||
              parsed.type === 'plan.revised' ||
              parsed.type === 'approval.requested' ||
              parsed.type === 'approval.resolved' ||
              parsed.type === 'run.paused' ||
              parsed.type === 'clarification.requested' ||
              parsed.type === 'run.completed' ||
              parsed.type === 'run.failed' ||
              parsed.type === 'run.cancelled'
            ) {
              void ApiClient.getAgentRun(initialRun.runId)
                .then((fresh) => {
                  setRun(fresh);
                  if (
                    TERMINAL_RUN_STATES.has(fresh.state) ||
                    fresh.state === 'AWAITING_APPROVAL' ||
                    fresh.state === 'AWAITING_USER' ||
                    fresh.state === 'PAUSED'
                  ) {
                    stopTransport();
                    setStreamMode('idle');
                  }
                })
                .catch(() => undefined);
            }
          } catch {
            // Ignore malformed SSE payload chunk safely.
          }
        };

        for (const t of eventTypes) {
          es.addEventListener(t, onSseEvent as EventListener);
        }

        es.onerror = () => {
          // Automatic polling fallback if SSE disconnects before run finishes
          es.close();
          if (eventSourceRef.current === es) {
            eventSourceRef.current = null;
          }
          startPollingFallback(initialRun.runId);
        };
      } catch {
        startPollingFallback(initialRun.runId);
      }
    },
    [startPollingFallback, stopTransport]
  );

  const startRun = useCallback(
    async (input: {
      prompt?: string;
      conversationId?: string;
      request?: DashboardRequest;
      currentSpec?: DashboardSpec;
      idempotencyKey?: string;
      budget?: Partial<RunBudget>;
      useLlmPlanner?: boolean;
      sync?: boolean;
    }): Promise<AgentRunView> => {
      stopTransport();
      setError(null);
      setEvents([]);
      lastSeqRef.current = 0;

      const convToUse = input.conversationId ?? conversationId ?? undefined;
      const created = await ApiClient.startAgentRun({
        ...input,
        ...(convToUse ? { conversationId: convToUse } : {}),
      });
      if (created.conversationId) {
        setConversationId(created.conversationId);
      }
      setRun(created);
      attachStream(created);
      return created;
    },
    [attachStream, conversationId, stopTransport]
  );

  const cancelRun = useCallback(
    async (runId: string) => {
      const updated = await ApiClient.cancelAgentRun(runId);
      setRun(updated);
      if (TERMINAL_RUN_STATES.has(updated.state)) {
        stopTransport();
        setStreamMode('idle');
      }
      return updated;
    },
    [stopTransport]
  );

  const retryRun = useCallback(
    async (runId: string) => {
      stopTransport();
      setEvents([]);
      lastSeqRef.current = 0;
      const restarted = await ApiClient.retryAgentRun(runId);
      setRun(restarted);
      attachStream(restarted);
      return restarted;
    },
    [attachStream, stopTransport]
  );

  const submitClarification = useCallback(
    async (runId: string, answer: string) => {
      const resumed = await ApiClient.provideAgentClarification(runId, answer);
      setRun(resumed);
      attachStream(resumed);
      return resumed;
    },
    [attachStream]
  );

  const pauseRun = useCallback(
    async (runId: string, reason?: string) => {
      const paused = await ApiClient.pauseAgentRun(runId, reason);
      setRun(paused);
      stopTransport();
      setStreamMode('idle');
      return paused;
    },
    [stopTransport]
  );

  const resumeRun = useCallback(
    async (runId: string) => {
      const resumed = await ApiClient.resumeAgentRun(runId);
      setRun(resumed);
      attachStream(resumed);
      return resumed;
    },
    [attachStream]
  );

  const retryStep = useCallback(
    async (runId: string, stepId: string) => {
      const retried = await ApiClient.retryAgentStep(runId, stepId);
      setRun(retried);
      attachStream(retried);
      return retried;
    },
    [attachStream]
  );

  const approveStep = useCallback(
    async (approvalId: string, comment?: string) => {
      const res = await ApiClient.approveStep(approvalId, comment);
      if (run && run.runId === res.run.runId) {
        setRun(res.run);
        attachStream(res.run);
      }
      return res;
    },
    [attachStream, run]
  );

  const rejectStep = useCallback(
    async (approvalId: string, comment?: string) => {
      const res = await ApiClient.rejectStep(approvalId, comment);
      if (run && run.runId === res.run.runId) {
        setRun(res.run);
        stopTransport();
        setStreamMode('idle');
      }
      return res;
    },
    [run, stopTransport]
  );

  const editPlan = useCallback(
    async (runId: string, patch: PlanEditPatch) => {
      const updated = await ApiClient.editAgentPlan(runId, patch);
      setRun(updated);
      attachStream(updated);
      return updated;
    },
    [attachStream]
  );

  const clearRun = useCallback(() => {
    stopTransport();
    setRun(null);
    setEvents([]);
    setStreamMode('idle');
    setError(null);
    lastSeqRef.current = 0;
  }, [stopTransport]);

  const newConversation = useCallback(() => {
    stopTransport();
    setConversationId(null);
    setRun(null);
    setEvents([]);
    setStreamMode('idle');
    setError(null);
    lastSeqRef.current = 0;
  }, [stopTransport]);

  const isRunning = run
    ? !TERMINAL_RUN_STATES.has(run.state) &&
      run.state !== 'AWAITING_USER' &&
      run.state !== 'AWAITING_APPROVAL' &&
      run.state !== 'PAUSED'
    : false;

  return {
    run,
    conversationId,
    setConversationId,
    newConversation,
    events,
    streamMode,
    isRunning,
    error,
    startRun,
    cancelRun,
    retryRun,
    pauseRun,
    resumeRun,
    retryStep,
    approveStep,
    rejectStep,
    editPlan,
    submitClarification,
    clearRun,
  };
}
