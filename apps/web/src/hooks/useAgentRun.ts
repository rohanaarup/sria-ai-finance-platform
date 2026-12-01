import { useState, useRef, useEffect, useCallback } from 'react';
import type {
  AgentEvent,
  AgentRunView,
  DashboardRequest,
  DashboardSpec,
  FeedbackCategory,
  FeedbackEventView,
  FeedbackRating,
  PlanEditPatch,
  RunBudget,
  RunState,
  ViewerContext,
  VisibilityLevel,
} from '@sria/contracts';
import { TERMINAL_RUN_STATES } from '@sria/contracts';
import { ApiClient } from '../services/api-client';
import { mergeUniqueEvents, reduceRunFromEvent } from './agent-run-helpers';
import { canSelectVisibility } from '../components/agent/workspace-format';

export { mergeUniqueEvents, reduceRunFromEvent };

export function useAgentRun() {
  const [run, setRun] = useState<AgentRunView | null>(null);
  const [runHistory, setRunHistory] = useState<AgentRunView[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [streamMode, setStreamMode] = useState<'sse' | 'polling' | 'idle'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [viewerContext, setViewerContext] = useState<ViewerContext>({
    userId: 'finance_analyst',
    organizationId: 'ORG_ACME_PILOT',
    roles: ['FinanceAnalyst'],
    maxVisibility: 'user',
  });
  const [visibility, setVisibilityState] = useState<VisibilityLevel>('user');
  const [feedbacks, setFeedbacks] = useState<FeedbackEventView[]>([]);
  const [isReopened, setIsReopened] = useState(false);

  const eventSourceRef = useRef<EventSource | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastSeqRef = useRef<number>(0);

  const refreshRuns = useCallback(async (query?: string, state?: RunState) => {
    try {
      const list = query || state
        ? await ApiClient.searchAgentRuns({ query, state, limit: 30 })
        : await ApiClient.listAgentRuns(30);
      setRunHistory(list);
      return list;
    } catch {
      return [];
    }
  }, []);

  const loadViewer = useCallback(async () => {
    try {
      const vc = await ApiClient.getViewerContext();
      setViewerContext(vc);
      setVisibilityState(vc.maxVisibility);
    } catch {
      // Offline / unauthenticated fallback keeps lowest privilege `'user'`
    }
  }, []);

  useEffect(() => {
    void loadViewer();
    void refreshRuns();
  }, [loadViewer, refreshRuns]);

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
    (initialRun: AgentRunView, visOverride?: VisibilityLevel) => {
      stopTransport();
      const activeVis = visOverride ?? visibility;

      if (
        TERMINAL_RUN_STATES.has(initialRun.state) ||
        initialRun.state === 'AWAITING_USER' ||
        initialRun.state === 'AWAITING_APPROVAL' ||
        initialRun.state === 'PAUSED'
      ) {
        setStreamMode('idle');
        void ApiClient.getAgentRunEvents(initialRun.runId, 0, activeVis)
          .then((evList) => {
            if (evList.length > 0) {
              setEvents(evList);
              lastSeqRef.current = evList[evList.length - 1]!.seq;
            }
          })
          .catch(() => undefined);
        void refreshRuns();
        return;
      }

      if (typeof window === 'undefined' || typeof window.EventSource === 'undefined') {
        startPollingFallback(initialRun.runId);
        return;
      }

      try {
        const url = ApiClient.getAgentEventsUrl(initialRun.runId, lastSeqRef.current, activeVis);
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
              void ApiClient.getAgentRun(initialRun.runId, activeVis)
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
                    void refreshRuns();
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
    [refreshRuns, startPollingFallback, stopTransport, visibility]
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
      setFeedbacks([]);
      setIsReopened(false);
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
      void refreshRuns();
      return created;
    },
    [attachStream, conversationId, refreshRuns, stopTransport]
  );

  const reopenRun = useCallback(
    async (runId: string) => {
      stopTransport();
      setError(null);
      lastSeqRef.current = 0;
      const [fresh, evs, fbList] = await Promise.all([
        ApiClient.getAgentRun(runId, visibility),
        ApiClient.getAgentRunEvents(runId, 0, visibility).catch(() => []),
        ApiClient.listAgentFeedback(runId).catch(() => []),
      ]);
      setRun(fresh);
      if (fresh.conversationId) setConversationId(fresh.conversationId);
      setEvents(evs);
      if (evs.length > 0) lastSeqRef.current = evs[evs.length - 1]!.seq;
      setFeedbacks(fbList);
      setIsReopened(true);
      if (!TERMINAL_RUN_STATES.has(fresh.state)) {
        attachStream(fresh);
      } else {
        setStreamMode('idle');
      }
      return fresh;
    },
    [attachStream, stopTransport, visibility]
  );

  const changeVisibility = useCallback(
    async (next: VisibilityLevel) => {
      if (!canSelectVisibility(next, viewerContext.maxVisibility)) {
        return;
      }
      setVisibilityState(next);
      if (run) {
        try {
          const [fresh, evs] = await Promise.all([
            ApiClient.getAgentRun(run.runId, next),
            ApiClient.getAgentRunEvents(run.runId, 0, next),
          ]);
          setRun(fresh);
          setEvents(evs);
        } catch {
          // Safe fallback
        }
      }
    },
    [run, viewerContext.maxVisibility]
  );

  const renameTask = useCallback(
    async (runId: string, title: string) => {
      const updated = await ApiClient.renameAgentTask(runId, title);
      if (run && run.runId === runId) setRun(updated);
      await refreshRuns();
    },
    [refreshRuns, run]
  );

  const submitFeedback = useCallback(
    async (input: {
      runId: string;
      rating: FeedbackRating;
      category: FeedbackCategory;
      comment?: string;
    }) => {
      const created = await ApiClient.submitAgentFeedback(input);
      setFeedbacks((prev) => [created, ...prev]);
      return created;
    },
    []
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
    setFeedbacks([]);
    setIsReopened(false);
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
    runHistory,
    viewerContext,
    visibility,
    setVisibility: changeVisibility,
    feedbacks,
    isReopened,
    conversationId,
    setConversationId,
    newConversation,
    events,
    streamMode,
    isRunning,
    error,
    startRun,
    refreshRuns,
    reopenRun,
    renameTask,
    submitFeedback,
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
