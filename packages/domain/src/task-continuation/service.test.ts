import { describe, expect, it } from 'vitest';
import type * as C from '@workloom/contracts';
import type { CommandContext } from '../access/context.js';
import { DomainError } from '../errors.js';
import { createTaskContinuationService, type TaskContinuationDependencies } from './service.js';

const id = (n: number) => `73000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const WS = id(1), FROM = id(2), TO = id(3);
const STATUS = { todo: id(10), doing: id(11), done: id(12), cancelled: id(13), next: id(20), nextDone: id(21) };
const context: CommandContext = { workspaceId: WS, actor: { userId: id(5), displayName: 'Synthetic', kind: 'fixture' }, source: 'web', requestId: 'request', idempotencyKey: 'base-key' };

/** In-memory commands that record each step by the name the service derived its key from. */
function world(options: { refuseClose?: (task: C.TaskDto) => boolean; refuseCreate?: (input: C.CreateTaskInput) => boolean } = {}) {
  const tasks = new Map<string, C.TaskDto>(), steps: string[] = [], names = new Map<string, string>();
  let next = 100, position = 0;
  const step = (ctx: CommandContext) => names.get(ctx.idempotencyKey ?? '') ?? '?';
  const put = (input: Partial<C.TaskDto> & Pick<C.TaskDto, 'projectId' | 'title' | 'statusId'>): C.TaskDto => {
    const parent = input.parentTaskId ? tasks.get(input.parentTaskId) : undefined;
    const task: C.TaskDto = {
      id: id(next++), workspaceId: WS, sectionId: null, parentTaskId: null, workPackageId: parent?.workPackageId ?? id(next++), workPackageRevision: 1,
      description: '', responsibleMembershipId: null, participants: [], participantsRevision: 1, startDate: null, dueDate: null, priority: 'none', tags: [],
      estimateMinutes: null, revision: 1, position: position++, visibility: 'workspace', archivedAt: null, createdAt: '2026-11-30T00:00:00.000Z', updatedAt: '2026-11-30T00:00:00.000Z', meetingId: null, ...input,
    };
    tasks.set(task.id, task);
    return task;
  };
  const statuses = (projectId: string): C.TaskStatusDto[] => (projectId === FROM
    ? [['todo', STATUS.todo], ['in_progress', STATUS.doing], ['done', STATUS.done], ['cancelled', STATUS.cancelled]] as const
    : [['todo', STATUS.next], ['done', STATUS.nextDone]] as const).map(([group, statusId], index) => ({ id: statusId, workspaceId: WS, projectId, name: group, group, position: index, revision: 1 }) as C.TaskStatusDto);
  const deps = {
    tasks: {
      async getTask(_ctx: CommandContext, taskId: string) { const task = tasks.get(taskId); if (!task) throw new DomainError('NOT_FOUND', 'missing'); return task; },
      async listStatuses(_ctx: CommandContext, projectId: string) { return statuses(projectId); },
      async listSections() { return []; },
      async listTasks(_ctx: CommandContext, query: C.TaskListQuery) { return { items: [...tasks.values()].filter(task => task.projectId === query.projectId && task.archivedAt === null), nextCursor: null }; },
      async updateTask(ctx: CommandContext, taskId: string, input: C.UpdateTaskInput) {
        steps.push(step(ctx));
        const task = tasks.get(taskId);
        if (!task || task.revision !== input.expectedRevision) throw new DomainError('REVISION_CONFLICT', 'stale');
        if (input.statusId === STATUS.done && options.refuseClose?.(task)) throw new DomainError('DOMAIN_VALIDATION_FAILED', 'Fill the configured required fields before completing this task.', { details: { policyReason: 'completion_fields_required', fieldNames: ['Hours Fact'] } });
        const updated = { ...task, statusId: input.statusId ?? task.statusId, revision: task.revision + 1 };
        tasks.set(taskId, updated);
        return updated;
      },
      async createTask(ctx: CommandContext, input: C.CreateTaskInput) {
        steps.push(step(ctx));
        if (options.refuseCreate?.(input)) throw new DomainError('DOMAIN_VALIDATION_FAILED', 'The assignee is not an active member.');
        return put({ projectId: input.projectId, title: input.title, statusId: input.statusId, parentTaskId: input.parentTaskId ?? null, sectionId: input.sectionId ?? null });
      },
    },
    fields: { async listFields() { return []; }, async listTaskValues() { return []; }, async setTaskValue(ctx: CommandContext) { steps.push(step(ctx)); throw new Error('no values in this world'); } },
    dependencies: { async createDependency(ctx: CommandContext) { steps.push(step(ctx)); return { id: id(next++) }; } },
    defaults: { async getDefaults() { return { config: { statusId: null } }; } },
    digest(value: string) { const name = value.split('\u0000')[1] ?? value, key = `key-${name.length}-${names.size}`; for (const [known, of] of names) if (of === name) return known; names.set(key, name); return key; },
  } as unknown as TaskContinuationDependencies;
  return { tasks, steps, put, service: createTaskContinuationService(deps) };
}
const group = (task: C.TaskDto | undefined) => Object.entries(STATUS).find(([, statusId]) => statusId === task?.statusId)?.[0];

describe('continuation service', () => {
  it('runs exactly the steps it always ran when no subtask is listed, so an old request still resumes', async () => {
    const w = world(), parent = w.put({ projectId: FROM, title: 'Fix login', statusId: STATUS.todo });
    w.put({ projectId: FROM, title: 'Open step', statusId: STATUS.todo, parentTaskId: parent.id });
    const result = await w.service.continueTask(context, parent.id, { targetProjectId: TO });
    expect(w.steps).toEqual(['close@1', 'create', 'link']);
    expect(result).not.toHaveProperty('subtasks');
    expect(result.continued).toMatchObject({ title: 'Fix login 2', projectId: TO, statusId: STATUS.next });
  });

  it('puts back every close of this request and names the subtask that cannot be completed', async () => {
    const w = world({ refuseClose: task => task.title === 'Untouched' });
    const parent = w.put({ projectId: FROM, title: 'Release', statusId: STATUS.todo });
    const draft = w.put({ projectId: FROM, title: 'Draft', statusId: STATUS.doing, parentTaskId: parent.id });
    const untouched = w.put({ projectId: FROM, title: 'Untouched', statusId: STATUS.todo, parentTaskId: parent.id });
    const refused = w.service.continueTask(context, parent.id, { targetProjectId: TO, subtaskIds: [draft.id, untouched.id] });
    await expect(refused).rejects.toMatchObject({ code: 'DOMAIN_VALIDATION_FAILED', details: { policyReason: 'completion_fields_required', fieldNames: ['Hours Fact'], taskId: untouched.id, taskTitle: 'Untouched' } });
    expect(w.steps).toEqual(['close@1', `sub:${draft.id}:close@1`, `sub:${untouched.id}:close@1`, `sub:${draft.id}:reopen@2`, 'reopen@2']);
    expect([parent, draft, untouched].map(task => group(w.tasks.get(task.id)))).toEqual(['todo', 'doing', 'todo']);
    expect([...w.tasks.values()].filter(task => task.projectId === TO)).toEqual([]);
  });

  it('never leaves a closed subtask without its continuation, while the task keeps its own', async () => {
    const w = world({ refuseCreate: input => input.title === 'Second' });
    const parent = w.put({ projectId: FROM, title: 'Sprint work', statusId: STATUS.todo });
    const [first, second, third] = ['First', 'Second', 'Third'].map(title => w.put({ projectId: FROM, title, statusId: STATUS.todo, parentTaskId: parent.id }));
    const listed = [first, second, third].map(task => task?.id ?? '');
    await expect(w.service.continueTask(context, parent.id, { targetProjectId: TO, subtaskIds: listed })).rejects.toMatchObject({ details: { taskTitle: 'Second' } });
    expect([parent, first, second, third].map(task => group(w.tasks.get(task?.id ?? '')))).toEqual(['done', 'done', 'todo', 'todo']);
    expect([...w.tasks.values()].filter(task => task.projectId === TO).map(task => task.title)).toEqual(['Sprint work 2', 'First']);
    expect(w.steps.filter(name => name.includes('reopen'))).toEqual([`sub:${listed[2]}:reopen@2`, `sub:${listed[1]}:reopen@2`]);
  });
});
