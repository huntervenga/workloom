// Real PostgreSQL + real API process: close a task and continue it in another project.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { continuationSubtasksResponseSchema, continueTaskResponseSchema, projectResponseSchema, taskResponseSchema, taskDefaultsResponseSchema, type TaskFieldDefinitionDto } from '@workloom/contracts';
import { expectEnvelope, expectError } from './support/p1a.js';
import { planningHarness, type PlanningHarness } from './support/p2a-fixture.js';
import { requireTestDatabaseUrl } from './support/test-database-url.js';

requireTestDatabaseUrl();
let h: PlanningHarness;

describe('close and continue in another project', () => {
  beforeAll(async () => { h = await planningHarness('task_continuation'); }, 90_000);
  afterAll(async () => { if (h) await h.close(); }, 30_000);

  async function setup() {
    const weekOne = await h.owner.tasks.createProject(`Week 1 ${randomUUID().slice(0, 6)}`);
    const weekTwo = await h.owner.tasks.createProject(`Week 2 ${randomUUID().slice(0, 6)}`);
    const todo = (await h.owner.tasks.listStatuses(weekOne.id)).find(s => s.group === 'todo');
    if (!todo) throw new Error('status');
    const task = expectEnvelope(await h.owner.post('/tasks', { projectId: weekOne.id, title: 'Rework billing', statusId: todo.id, responsibleMembershipId: '5eed0000-0000-4000-8000-000000000301', dueDate: '2026-01-10', priority: 'high' }), 201, taskResponseSchema).data;
    return { weekOne, weekTwo, task };
  }
  const post = (taskId: string, body: unknown, key?: string) => h.owner.post(`/tasks/${taskId}/continue`, body, key);

  it('completes the task, starts "title 2" in the chosen project with its defaults, and blocks it by the finished one', async () => {
    const { weekTwo, task } = await setup();
    const put = expectEnvelope(await h.owner.put(`/projects/${weekTwo.id}/task-defaults`, { expectedRevision: 0, config: { statusId: null, priority: 'low', estimateMinutes: 60, fieldValues: [] } }), 200, taskDefaultsResponseSchema);
    expect(put.data.revision).toBe(1);
    const result = expectEnvelope(await post(task.id, { targetProjectId: weekTwo.id }), 201, continueTaskResponseSchema).data;
    expect(result.closed).toMatchObject({ id: task.id });
    const statuses = await h.owner.tasks.listStatuses(task.projectId);
    expect(statuses.find(s => s.id === result.closed.statusId)?.group).toBe('done');
    expect(result.continued).toMatchObject({ title: 'Rework billing 2', projectId: weekTwo.id, priority: 'high', estimateMinutes: 60, dueDate: null, responsibleMembershipId: task.responsibleMembershipId });
    const dependencies = (await h.db.sql`select predecessor_task_id, successor_task_id, state from task_dependencies where id = ${result.dependencyId}`)[0];
    expect(dependencies).toMatchObject({ predecessor_task_id: task.id, successor_task_id: result.continued.id });
  });

  it('carries priority, tags and the section by name — not by id — into a project that has a same-named section', async () => {
    const { weekOne, weekTwo, task } = await setup();
    const mine = (await h.owner.tasks.createSection(weekOne.id, { name: 'Mark' }));
    await h.owner.tasks.createSection(weekOne.id, { name: 'Other' });
    const markTwo = await h.owner.tasks.createSection(weekTwo.id, { name: ' mark ' });
    const tag = await h.owner.tasks.createTag({ name: `ops-${randomUUID().slice(0, 6)}` });
    const sectioned = expectEnvelope(await h.owner.patch(`/tasks/${task.id}`, { expectedRevision: task.revision, sectionId: mine.id, tagIds: [tag.id] }), 200, taskResponseSchema).data;
    const result = expectEnvelope(await post(sectioned.id, { targetProjectId: weekTwo.id }), 201, continueTaskResponseSchema).data;
    expect(result.continued).toMatchObject({ sectionId: markTwo.id, priority: 'high' });
    expect(result.continued.tags.map(t => t.id)).toEqual([tag.id]);
    expect(result.continued.sectionId).not.toBe(mine.id);
    // No same-named section there: the task simply has no section.
    const alone = await h.owner.tasks.createProject(`Week 3 ${randomUUID().slice(0, 6)}`);
    const second = expectEnvelope(await post(result.continued.id, { targetProjectId: alone.id }), 201, continueTaskResponseSchema).data;
    expect(second.continued.sectionId).toBeNull();
  });

  it('carries a choice field such as a custom Priority by field and option name, and leaves hours to the new project', async () => {
    const { weekOne, weekTwo, task } = await setup();
    const options = [{ name: 'P1' }, { name: 'P2' }];
    const from = await h.owner.createField({ projectId: weekOne.id, name: 'Priority', type: 'single_select', options });
    const to = await h.owner.createField({ projectId: weekTwo.id, name: ' priority ', type: 'single_select', options });
    const hoursFrom = await h.owner.createField({ projectId: weekOne.id, name: 'Hours Est', type: 'duration' });
    await h.owner.createField({ projectId: weekTwo.id, name: 'Hours Est', type: 'duration' });
    const pick = (field: typeof from, name: string) => field.options.find(o => o.name === name)?.id ?? null;
    await h.owner.setValue(task.id, from.id, { expectedRevision: 0, expectedDefinitionRevision: from.revision, value: { type: 'single_select', value: pick(from, 'P2') } });
    await h.owner.setValue(task.id, hoursFrom.id, { expectedRevision: 0, expectedDefinitionRevision: hoursFrom.revision, value: { type: 'duration', value: 120 } });
    const result = expectEnvelope(await post(task.id, { targetProjectId: weekTwo.id }), 201, continueTaskResponseSchema).data;
    const values = await h.owner.listTaskValues(result.continued.id);
    expect(values.map(v => JSON.stringify(v.value))).toEqual([JSON.stringify({ type: 'single_select', value: pick(to, 'P2') })]);
    // Only when asked: the duration field is copied as it is, matched by name and type.
    const second = expectEnvelope(await post(task.id, { targetProjectId: weekTwo.id, carryFieldIds: [hoursFrom.id] }, `copy-${randomUUID()}`), 201, continueTaskResponseSchema).data;
    expect((await h.owner.listTaskValues(second.continued.id)).map(v => JSON.stringify(v.value)).sort()).toEqual([JSON.stringify({ type: 'duration', value: 120 }), JSON.stringify({ type: 'single_select', value: pick(to, 'P2') })].sort());
  });

  it('leaves the old task open when the chosen project refuses the new one, and finishes on a later retry', async () => {
    const { weekOne, weekTwo, task } = await setup();
    await h.db.sql`update projects set archived_at = now() where id = ${weekTwo.id}`;
    const key = `refuse-${randomUUID()}`;
    const refused = await post(task.id, { targetProjectId: weekTwo.id }, key);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    const after = expectEnvelope(await h.owner.get(`/tasks/${task.id}`), 200, taskResponseSchema).data;
    expect((await h.owner.tasks.listStatuses(weekOne.id)).find(s => s.id === after.statusId)?.group).not.toBe('done');
    await h.db.sql`update projects set archived_at = null where id = ${weekTwo.id}`;
    const retried = expectEnvelope(await post(task.id, { targetProjectId: weekTwo.id }, key), 201, continueTaskResponseSchema).data;
    expect((await h.owner.tasks.listStatuses(weekOne.id)).find(s => s.id === retried.closed.statusId)?.group).toBe('done');
  });

  it('numbers a chain: a second continuation becomes "title 3"', async () => {
    const { weekTwo, task } = await setup();
    const second = expectEnvelope(await post(task.id, { targetProjectId: weekTwo.id }), 201, continueTaskResponseSchema).data;
    const third = expectEnvelope(await post(second.continued.id, { targetProjectId: weekTwo.id }), 201, continueTaskResponseSchema).data;
    expect(third.continued.title).toBe('Rework billing 3');
  });

  it('is safe to repeat with the same key and never creates a second continuation', async () => {
    const { weekTwo, task } = await setup();
    const key = randomUUID();
    const first = expectEnvelope(await post(task.id, { targetProjectId: weekTwo.id }, key), 201, continueTaskResponseSchema).data;
    const again = expectEnvelope(await post(task.id, { targetProjectId: weekTwo.id }, key), 201, continueTaskResponseSchema).data;
    expect(again.continued.id).toBe(first.continued.id);
    expect(again.dependencyId).toBe(first.dependencyId);
    const rows = await h.db.sql`select count(*)::int as n from tasks where title = 'Rework billing 2' and project_id = ${weekTwo.id}`;
    expect(rows[0]?.n).toBe(1);
  });

  it('refuses a viewer, an unknown project and a cancelled task without creating anything', async () => {
    const { weekTwo, task } = await setup();
    const before = (await h.db.sql`select count(*)::int as n from tasks`)[0]?.n;
    expect((await h.viewer.post(`/tasks/${task.id}/continue`, { targetProjectId: weekTwo.id })).status).toBe(403);
    expect((await post(task.id, { targetProjectId: randomUUID() })).status).toBeGreaterThanOrEqual(400);
    const cancelled = (await h.owner.tasks.listStatuses(task.projectId)).find(s => s.group === 'cancelled');
    if (cancelled) {
      await h.owner.patch(`/tasks/${task.id}`, { expectedRevision: task.revision, statusId: cancelled.id });
      expect((await post(task.id, { targetProjectId: weekTwo.id })).status).toBe(422);
    }
    const after = (await h.db.sql`select count(*)::int as n from tasks`)[0]?.n;
    expect(after).toBe(before);
  });

  // Projects as the app creates them: with their estimate and fact time fields.
  async function timedProject(name: string) {
    const project = expectEnvelope(await h.owner.post('/projects', { name: `${name} ${randomUUID().slice(0, 6)}`, timeFields: true }), 201, projectResponseSchema).data;
    const fields = await h.owner.listFields(project.id), statuses = await h.owner.tasks.listStatuses(project.id);
    const role = (timeRole: 'estimate' | 'fact') => { const field = fields.find(item => item.timeRole === timeRole); if (!field) throw new Error(timeRole); return field; };
    const status = (group: string) => { const found = statuses.find(item => item.group === group); if (!found) throw new Error(group); return found.id; };
    const groupOf = async (taskId: string) => {
      const task = expectEnvelope(await h.owner.get(`/tasks/${taskId}`), 200, taskResponseSchema).data;
      return statuses.find(item => item.id === task.statusId)?.group;
    };
    return { project, estimate: role('estimate'), fact: role('fact'), status, groupOf };
  }
  const create = async (body: Record<string, unknown>) => expectEnvelope(await h.owner.post('/tasks', body), 201, taskResponseSchema).data;
  const minutes = (taskId: string, field: TaskFieldDefinitionDto, value: number) => h.owner.setValue(taskId, field.id, { expectedRevision: 0, expectedDefinitionRevision: field.revision, value: { type: 'duration', value } });
  const valueOf = async (taskId: string, field: TaskFieldDefinitionDto) => (await h.owner.listTaskValues(taskId)).find(value => value.fieldId === field.id)?.value ?? null;
  const unfinished = async (taskId: string) => expectEnvelope(await h.owner.get(`/tasks/${taskId}/continue/subtasks`), 200, continuationSubtasksResponseSchema).data;
  const tasksIn = async (projectId: string) => (await h.db.sql`select count(*)::int as n from tasks where project_id = ${projectId}`)[0]?.n;

  it('continues only the unfinished subtasks, under the new task, each with what is left of its estimate', async () => {
    const one = await timedProject('Week 1'), two = await timedProject('Week 2'), todo = one.status('todo');
    const parent = await create({ projectId: one.project.id, title: 'UI builder fixes', statusId: todo });
    const sub = (title: string, extra: Record<string, unknown> = {}) => create({ projectId: one.project.id, parentTaskId: parent.id, title, statusId: todo, ...extra });
    const header = await sub('Fix the header');
    const spacing = await create({ projectId: one.project.id, parentTaskId: header.id, title: 'Header spacing', statusId: todo });
    const footer = await sub('Fix the footer', { statusId: one.status('in_progress'), workScope: 'added_scope' });
    const finished = await sub('Already done', { statusId: one.status('done') });
    const left = await create({ projectId: one.project.id, parentTaskId: finished.id, title: 'Left under a finished one', statusId: todo });
    const dropped = await sub('Dropped', { statusId: one.status('cancelled') });
    const noEstimate = await sub('No estimate');
    await minutes(header.id, one.estimate, 240); await minutes(header.id, one.fact, 90);
    await minutes(spacing.id, one.estimate, 60);
    await minutes(footer.id, one.estimate, 120); await minutes(footer.id, one.fact, 150);
    await minutes(finished.id, one.estimate, 60); await minutes(finished.id, one.fact, 60);
    await minutes(left.id, one.estimate, 30);
    await minutes(noEstimate.id, one.fact, 30);

    const offered = await unfinished(parent.id);
    expect(offered).toEqual({ total: 5, subtasks: [header, spacing, footer, left, noEstimate].map(task => ({ id: task.id, title: task.title })) });
    const key = randomUUID(), body = { targetProjectId: two.project.id, subtaskIds: offered.subtasks.map(item => item.id) };
    const result = expectEnvelope(await post(parent.id, body, key), 201, continueTaskResponseSchema).data;
    expect(result.subtasks?.map(item => item.closedTaskId)).toEqual([header.id, spacing.id, footer.id, left.id, noEstimate.id]);
    const next = new Map((result.subtasks ?? []).map(item => [item.closedTaskId, item.continuedTaskId]));
    const read = async (taskId: string | undefined) => expectEnvelope(await h.owner.get(`/tasks/${taskId ?? 'missing'}`), 200, taskResponseSchema).data;
    const [newHeader, newSpacing, newFooter, newLeft, newNoEstimate] = await Promise.all([header, spacing, footer, left, noEstimate].map(task => read(next.get(task.id))));
    // Same names and tree under the new task; a subtask of a finished one moves up to the nearest continued parent.
    expect(newHeader).toMatchObject({ projectId: two.project.id, parentTaskId: result.continued.id, title: 'Fix the header', statusId: two.status('todo'), workPackageId: result.continued.workPackageId });
    expect(newSpacing).toMatchObject({ parentTaskId: newHeader?.id, title: 'Header spacing' });
    expect(newFooter).toMatchObject({ parentTaskId: result.continued.id, title: 'Fix the footer' });
    expect(newFooter?.workPackageId).not.toBe(result.continued.workPackageId);
    expect(newLeft).toMatchObject({ parentTaskId: result.continued.id, title: 'Left under a finished one' });
    // Estimate minus fact; 1 hour once the fact passed the estimate; no estimate stays none. No fact on the new ones.
    expect(await Promise.all([newHeader, newSpacing, newFooter, newLeft, newNoEstimate].map(task => valueOf(task?.id ?? '', two.estimate)))).toEqual([
      { type: 'duration', value: 150 }, { type: 'duration', value: 60 }, { type: 'duration', value: 60 }, { type: 'duration', value: 30 }, null,
    ]);
    for (const task of [newHeader, newSpacing, newFooter, newLeft, newNoEstimate]) expect(await valueOf(task?.id ?? '', two.fact)).toBeNull();
    // The old ones are completed with their time; finished and cancelled ones stay as they were, with no continuation.
    for (const task of [parent, header, spacing, footer, left, noEstimate, finished]) expect(await one.groupOf(task.id)).toBe('done');
    expect(await one.groupOf(dropped.id)).toBe('cancelled');
    expect(await valueOf(header.id, one.fact)).toEqual({ type: 'duration', value: 90 });
    for (const item of result.subtasks ?? []) {
      const [link] = await h.db.sql`select predecessor_task_id, successor_task_id from task_dependencies where id = ${item.dependencyId}`;
      expect(link).toMatchObject({ predecessor_task_id: item.closedTaskId, successor_task_id: item.continuedTaskId });
    }
    expect(await unfinished(parent.id)).toEqual({ total: 0, subtasks: [] });
    // The same request again answers the same, and creates nothing.
    expect(expectEnvelope(await post(parent.id, body, key), 201, continueTaskResponseSchema).data).toEqual(result);
    expect(await tasksIn(two.project.id)).toBe(6);
  });

  it('puts everything back and names the subtask when one cannot be completed, then finishes after the fix', async () => {
    const one = await timedProject('Week 1'), two = await timedProject('Week 2'), todo = one.status('todo');
    const rule = { id: randomUUID(), name: 'Fact before done', enabled: true, kind: 'presence', fieldId: one.fact.id, color: '#dc2626', severity: 'critical', hierarchy: 'all_tasks', filters: { statusGroups: ['done'], tagIds: [], assignee: { kind: 'all' }, dateRange: null }, requireBeforeDone: true };
    expectEnvelope(await h.owner.put(`/projects/${one.project.id}/planning-checks/settings`, { expectedRevision: 0, config: { enabled: true, rules: [rule] } }), 200, { parse: (value: unknown) => value });
    const parent = await create({ projectId: one.project.id, title: 'Release notes', statusId: todo });
    const worked = await create({ projectId: one.project.id, parentTaskId: parent.id, title: 'Draft', statusId: todo });
    const untouched = await create({ projectId: one.project.id, parentTaskId: parent.id, title: 'Untouched step', statusId: todo });
    await minutes(parent.id, one.fact, 60); await minutes(worked.id, one.fact, 30);
    const key = randomUUID(), body = { targetProjectId: two.project.id, subtaskIds: (await unfinished(parent.id)).subtasks.map(item => item.id) };
    const refused = expectError(await post(parent.id, body, key), 422, 'DOMAIN_VALIDATION_FAILED');
    expect(refused.error.details).toMatchObject({ policyReason: 'completion_fields_required', taskId: untouched.id, taskTitle: 'Untouched step' });
    for (const task of [parent, worked, untouched]) expect(await one.groupOf(task.id)).toBe('todo');
    expect(await tasksIn(two.project.id)).toBe(0);
    // Zero is an answer: once the step has its fact, the same request goes through.
    await minutes(untouched.id, one.fact, 0);
    const result = expectEnvelope(await post(parent.id, body, key), 201, continueTaskResponseSchema).data;
    expect(result.subtasks).toHaveLength(2);
    for (const task of [parent, worked, untouched]) expect(await one.groupOf(task.id)).toBe('done');
    expect(await tasksIn(two.project.id)).toBe(3);
  });

  it('finishes after a late failure without a second copy, although the subtasks were already completed', async () => {
    const one = await timedProject('Week 1'), two = await timedProject('Week 2'), todo = one.status('todo');
    const parent = await create({ projectId: one.project.id, title: 'Migration', statusId: todo });
    const step = await create({ projectId: one.project.id, parentTaskId: parent.id, title: 'Copy the data', statusId: todo });
    await minutes(step.id, one.estimate, 180); await minutes(step.id, one.fact, 60);
    const key = randomUUID(), body = { targetProjectId: two.project.id, subtaskIds: [step.id] };
    await h.db.sql`create function continuation_fail_link() returns trigger language plpgsql as $$ begin raise exception 'Synthetic late link failure'; end $$`;
    await h.db.sql`create trigger continuation_fail_link before insert on task_dependencies for each row execute function continuation_fail_link()`;
    try {
      expect((await post(parent.id, body, key)).status).toBeGreaterThanOrEqual(500);
    }
    finally {
      await h.db.sql`drop trigger continuation_fail_link on task_dependencies`;
      await h.db.sql`drop function continuation_fail_link()`;
    }
    expect(await one.groupOf(step.id)).toBe('done');
    const result = expectEnvelope(await post(parent.id, body, key), 201, continueTaskResponseSchema).data;
    expect(result.subtasks?.map(item => item.closedTaskId)).toEqual([step.id]);
    expect(await tasksIn(two.project.id)).toBe(2);
    expect(await valueOf(result.subtasks?.[0]?.continuedTaskId ?? '', two.estimate)).toEqual({ type: 'duration', value: 120 });
  });

  it('refuses a subtask that is not under the task before anything changes', async () => {
    const one = await timedProject('Week 1'), two = await timedProject('Week 2'), todo = one.status('todo');
    const parent = await create({ projectId: one.project.id, title: 'Mine', statusId: todo });
    const other = await create({ projectId: one.project.id, title: 'Someone else', statusId: todo });
    const stranger = await create({ projectId: one.project.id, parentTaskId: other.id, title: 'Not mine', statusId: todo });
    expectError(await post(parent.id, { targetProjectId: two.project.id, subtaskIds: [stranger.id] }), 422, 'DOMAIN_VALIDATION_FAILED');
    expect(await one.groupOf(parent.id)).toBe('todo');
    expect(await tasksIn(two.project.id)).toBe(0);
    // The list is a read: a viewer sees it, someone outside the workspace does not.
    expect(expectEnvelope(await h.viewer.get(`/tasks/${other.id}/continue/subtasks`), 200, continuationSubtasksResponseSchema).data).toEqual({ total: 1, subtasks: [{ id: stranger.id, title: 'Not mine' }] });
    expect((await h.outsider.get(`/tasks/${other.id}/continue/subtasks`)).status).toBe(404);
  });
});
