/**
 * AGENT SRIA Workspace, Visibility, Search & Feedback Contracts (G2-09).
 *
 * Enforces:
 *  - Server-derived visibility levels (`user` | `details` | `admin`)
 *  - Run listing, search, and task naming
 *  - Non-sensitive FeedbackEvents (zero financial figures permitted)
 */
import { z } from 'zod';
import { EventVisibilityEnum } from './agent-event.js';
import { RunStateEnum } from './agent-run.js';

export const VisibilityLevelEnum = EventVisibilityEnum;
export type VisibilityLevel = z.infer<typeof VisibilityLevelEnum>;

export const FeedbackRatingEnum = z.enum(['up', 'down']);
export type FeedbackRating = z.infer<typeof FeedbackRatingEnum>;

export const FeedbackCategoryEnum = z.enum([
  'clarity',
  'accuracy',
  'speed',
  'control',
  'trust',
  'other'
]);
export type FeedbackCategory = z.infer<typeof FeedbackCategoryEnum>;

export const SubmitFeedbackInputSchema = z.object({
  runId: z.string().min(1).max(80),
  rating: FeedbackRatingEnum,
  category: FeedbackCategoryEnum,
  comment: z.string().max(400).optional()
}).strict();
export type SubmitFeedbackInput = z.infer<typeof SubmitFeedbackInputSchema>;

export const FeedbackEventViewSchema = z.object({
  feedbackId: z.string(),
  runId: z.string(),
  rating: FeedbackRatingEnum,
  category: FeedbackCategoryEnum,
  comment: z.string().nullable(),
  createdAt: z.string()
}).strict();
export type FeedbackEventView = z.infer<typeof FeedbackEventViewSchema>;

export const RunSearchQuerySchema = z.object({
  query: z.string().max(120).optional(),
  state: RunStateEnum.optional(),
  limit: z.number().int().min(1).max(100).default(30)
}).strict();
export type RunSearchQuery = z.infer<typeof RunSearchQuerySchema>;

export const RenameTaskInputSchema = z.object({
  runId: z.string().min(1).max(80),
  title: z.string().trim().min(1).max(160)
}).strict();
export type RenameTaskInput = z.infer<typeof RenameTaskInputSchema>;

export const ViewerContextSchema = z.object({
  userId: z.string(),
  organizationId: z.string(),
  roles: z.array(z.string()),
  maxVisibility: VisibilityLevelEnum
}).strict();
export type ViewerContext = z.infer<typeof ViewerContextSchema>;

