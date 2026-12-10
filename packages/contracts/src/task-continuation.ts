import { z } from 'zod';
import { idSchema } from './common/ids.js';
import { envelopeSchema } from './common/envelope.js';
import { taskSchema } from './tasks.js';

/** The most unfinished subtasks one continuation carries along. */
export const MAX_CONTINUED_SUBTASKS = 100;

/**
 * "Close and continue in another project": the task is completed as it stands (its Fact stays with it), and a fresh task
 * with the next number in its name starts in the chosen project, blocked by the finished one. The title, the assignee,
 * the priority, the tags, the section and choice fields (all matched by name, since sections and fields belong to one
 * project) carry over. Any other field (hours, numbers, dates…) starts from the new project's defaults unless the caller
 * lists its id in `carryFieldIds`, which copies the value to the same-named, same-typed field of the chosen project.
 *
 * With `subtaskIds` (the unfinished subtasks that `GET …/continue/subtasks` lists), each of those subtasks is completed
 * the same way and continued under the new task, keeping its title and its place in the tree. Its estimate is what is
 * left of the old one (`remainingEstimateMinutes`), its Fact starts empty, and the old subtask blocks the new one.
 */
export const continueTaskInputSchema = z.strictObject({
  targetProjectId: idSchema,
  /** Optional: defaults to the old title with its trailing number raised ("Fix login" → "Fix login 2"). */
  title: z.string().trim().min(1).max(500).optional(),
  /** Source-project field ids whose value is copied as it is. */
  carryFieldIds: z.array(idSchema).max(50).optional(),
  /** Unfinished subtasks (any depth) to continue under the new task. Absent: subtasks stay where they are. */
  subtaskIds: z.array(idSchema).min(1).max(MAX_CONTINUED_SUBTASKS)
    .refine(ids => new Set(ids).size === ids.length, { error: 'Subtask IDs must be unique.' })
    .optional(),
});
export const continuedSubtaskSchema = z.strictObject({
  /** The old subtask, now completed. */
  closedTaskId: idSchema,
  /** The subtask that takes up its remaining work under the new task. */
  continuedTaskId: idSchema,
  dependencyId: idSchema,
});
export const continueTaskResultSchema = z.strictObject({
  closed: taskSchema,
  continued: taskSchema,
  dependencyId: idSchema,
  /** Present only when `subtaskIds` was sent: every listed subtask, parents before their subtasks. */
  subtasks: z.array(continuedSubtaskSchema).max(MAX_CONTINUED_SUBTASKS).optional(),
});
export const continueTaskResponseSchema = envelopeSchema(continueTaskResultSchema);
export type ContinueTaskInput = z.infer<typeof continueTaskInputSchema>;
export type ContinueTaskResult = z.infer<typeof continueTaskResultSchema>;

/**
 * The unfinished subtasks of a task, at any depth and in tree order: the ones whose status is in the `todo` or
 * `in_progress` group. Completed, cancelled and deleted subtasks stay with the old task.
 */
export const continuationSubtasksSchema = z.strictObject({
  /** All of them. Above `MAX_CONTINUED_SUBTASKS` they cannot be continued in one go. */
  total: z.number().int().min(0),
  /** The first `MAX_CONTINUED_SUBTASKS` of them. */
  subtasks: z.array(z.strictObject({ id: idSchema, title: z.string() })).max(MAX_CONTINUED_SUBTASKS),
});
export const continuationSubtasksResponseSchema = envelopeSchema(continuationSubtasksSchema);
export type ContinuationSubtasks = z.infer<typeof continuationSubtasksSchema>;

/** "Fix login" → "Fix login 2"; "Fix login 2" → "Fix login 3". */
export function nextContinuationTitle(title: string): string {
  const match = /^(.*\S)\s+(\d{1,3})$/.exec(title.trim());
  const next = match ? `${match[1]} ${Number(match[2]) + 1}` : `${title.trim()} 2`;
  return next.length <= 500 ? next : `${next.slice(0, 497).trimEnd()} 2`.slice(0, 500);
}

/** The estimate of a continued subtask whose recorded Fact has used up its old estimate: 1 hour. */
export const MIN_CONTINUED_ESTIMATE_MINUTES = 60;

/**
 * The estimate (whole minutes) a continued subtask starts with: the old estimate minus the Fact recorded on the old
 * subtask, and 1 hour once that Fact reaches or passes the estimate. Without a Fact the estimate stays as it is; without
 * an estimate there is none, since an unknown estimate is not zero.
 */
export function remainingEstimateMinutes(estimate: number | null, fact: number | null): number | null {
  if (estimate === null) return null;
  if (fact === null || fact <= 0) return estimate;
  const left = estimate - fact;
  return left > 0 ? left : MIN_CONTINUED_ESTIMATE_MINUTES;
}
