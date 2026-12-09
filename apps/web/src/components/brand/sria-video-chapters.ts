/**
 * Single source of truth for the AGENT SRIA intro video: where it lives, how long it is,
 * and how its 10 seconds map onto the three-step SRIA story. Both the hero stage
 * (timestamp tabs) and the scroll-scrubbed story read from here so they never drift apart.
 */
export const SRIA_VIDEO_SRC = '/media/sria-bot-intro.mp4';
export const SRIA_VIDEO_POSTER = '/media/sria-bot-poster.webp';
export const SRIA_VIDEO_DURATION = 10;
/** Frame used for the poster and as the resting frame when motion is reduced. */
export const SRIA_POSTER_TIME = 1.6;

export interface SriaVideoChapter {
  id: 'ask' | 'plan' | 'verify';
  /** Short tab label. */
  label: string;
  /** Seconds into the video where this chapter begins / ends. */
  start: number;
  end: number;
  title: string;
  summary: string;
  /** Secondary facts, tucked behind a disclosure so the headline stays scannable. */
  details: string[];
}

export const SRIA_VIDEO_CHAPTERS: readonly SriaVideoChapter[] = [
  {
    id: 'ask',
    label: 'Ask',
    start: 0,
    end: 3.4,
    title: 'Ask or pick a scope',
    summary: 'Type a finance question in AGENT SRIA Bot or choose a template in Studio.',
    details: [
      'Ad-hoc investigations and variance questions go to AGENT SRIA Bot.',
      'Standardized KPI reports live in Template Studio.',
    ],
  },
  {
    id: 'plan',
    label: 'Plan',
    start: 3.4,
    end: 7,
    title: 'Inspect & approve the plan',
    summary: 'SRIA validates entities against the SAP catalog and enforces policy gates.',
    details: [
      'Every plan is validated against SAP semantics before it runs.',
      'SRIA asks before multi-entity actions.',
      'High-impact plans wait for your approval.',
    ],
  },
  {
    id: 'verify',
    label: 'Verify',
    start: 7,
    end: SRIA_VIDEO_DURATION,
    title: 'Verify the evidence',
    summary: 'Every figure links directly to deterministic CAP query digests.',
    details: [
      'Figures are verified deterministically, not estimated by the model.',
      'Each number traces back to the CAP query that produced it.',
    ],
  },
];

/** Index of the chapter that contains `time` (seconds). */
export function chapterIndexAt(time: number): number {
  for (let i = SRIA_VIDEO_CHAPTERS.length - 1; i >= 0; i -= 1) {
    if (time >= SRIA_VIDEO_CHAPTERS[i].start) return i;
  }
  return 0;
}

/** m:ss label for a chapter start, e.g. 3.4 -> "0:03". */
export function formatTimestamp(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
