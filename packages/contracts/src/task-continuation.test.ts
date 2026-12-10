import { describe, expect, it } from 'vitest';
import { continueTaskInputSchema, continueTaskResultSchema, MAX_CONTINUED_SUBTASKS, MIN_CONTINUED_ESTIMATE_MINUTES, remainingEstimateMinutes } from './task-continuation.js';

const id = (n: number) => `abcdef00-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('continue with subtasks', () => {
  it('keeps an old request without subtasks byte-identical, so its stored hash still matches', () => {
    const old = { targetProjectId: id(1), title: 'Fix login 2', carryFieldIds: [id(2)] };
    expect(continueTaskInputSchema.parse(old)).toEqual(old);
    expect(Object.keys(continueTaskInputSchema.parse({ targetProjectId: id(1) }))).toEqual(['targetProjectId']);
  });

  it('accepts up to the limit of distinct subtask ids and refuses repeats, an empty list or more than the limit', () => {
    expect(continueTaskInputSchema.parse({ targetProjectId: id(1), subtaskIds: [id(3), id(4).toUpperCase()] }).subtaskIds).toEqual([id(3), id(4)]);
    expect(continueTaskInputSchema.safeParse({ targetProjectId: id(1), subtaskIds: [id(3), id(3).toUpperCase()] }).success).toBe(false);
    expect(continueTaskInputSchema.safeParse({ targetProjectId: id(1), subtaskIds: [] }).success).toBe(false);
    const many = Array.from({ length: MAX_CONTINUED_SUBTASKS + 1 }, (_, index) => id(100 + index));
    expect(continueTaskInputSchema.safeParse({ targetProjectId: id(1), subtaskIds: many.slice(0, MAX_CONTINUED_SUBTASKS) }).success).toBe(true);
    expect(continueTaskInputSchema.safeParse({ targetProjectId: id(1), subtaskIds: many }).success).toBe(false);
  });

  it('reads a stored answer from before subtasks', () => {
    const task = { id: id(5), workspaceId: id(6), projectId: id(7), sectionId: null, parentTaskId: null, workPackageId: id(8), workPackageRevision: 1, title: 'Old', description: '', statusId: id(9), responsibleMembershipId: null, participants: [], participantsRevision: 1, startDate: null, dueDate: null, priority: 'none', tags: [], estimateMinutes: null, revision: 2, position: 0, visibility: 'workspace', archivedAt: null, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' };
    const stored = { closed: task, continued: { ...task, id: id(10) }, dependencyId: id(11) };
    expect(continueTaskResultSchema.parse(stored)).not.toHaveProperty('subtasks');
  });

  it('starts a continued subtask with what is left of its estimate, and 1 hour once the fact has used it up', () => {
    expect(remainingEstimateMinutes(240, 90)).toBe(150);
    expect(remainingEstimateMinutes(240, null)).toBe(240);
    expect(remainingEstimateMinutes(240, 0)).toBe(240);
    expect(remainingEstimateMinutes(0, null)).toBe(0);
    expect(remainingEstimateMinutes(240, 239)).toBe(1);
    expect(remainingEstimateMinutes(240, 240)).toBe(MIN_CONTINUED_ESTIMATE_MINUTES);
    expect(remainingEstimateMinutes(240, 300)).toBe(60);
    expect(remainingEstimateMinutes(null, 30)).toBeNull();
    expect(remainingEstimateMinutes(null, null)).toBeNull();
  });
});
