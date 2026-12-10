import * as C from '@workloom/contracts';
import type { CommandContext } from '../access/context.js';
import type { DependencyApplication } from '../dependencies/application.js';
import { DomainError } from '../errors.js';
import type { TaskFieldApplication } from '../fields/application.js';
import type { TaskApplication } from '../tasks/application.js';
import type { TaskDefaultsApplication } from '../task-defaults/service.js';
export interface TaskContinuationApplication {
  continueTask(context: CommandContext, taskId: string, input: C.ContinueTaskInput): Promise<C.ContinueTaskResult>;
  /** A read: the unfinished subtasks `continueTask` can carry along as `subtaskIds`, in tree order. */
  listContinuationSubtasks(context: CommandContext, taskId: string): Promise<C.ContinuationSubtasks>;
}
export interface TaskContinuationDependencies {
  readonly tasks: TaskApplication;
  readonly fields: Pick<TaskFieldApplication, 'listFields' | 'listTaskValues' | 'setTaskValue'>;
  readonly dependencies: DependencyApplication;
  readonly defaults: TaskDefaultsApplication;
  digest(value: string): string;
}
type Carry = {
  sourceFieldId: string;
  target: C.TaskFieldDefinitionDto;
  value: C.TaskFieldData;
  explicit: boolean;
};
/** A listed subtask, checked before anything changes: where its continuation goes and what it starts with. */
interface SubtaskPlan {
  readonly task: C.TaskDto;
  /** The listed ancestor whose continuation is the new parent; null: the new task itself. */
  readonly under: string | null;
  readonly workScope: C.TaskWorkScope;
  readonly carry: readonly Carry[];
  /** Minutes for the chosen project's estimate field, or null to leave it to the project's defaults. */
  readonly estimate: number | null;
}
const key = (name: string) => name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
/**
 * Completes the task, starts its continuation in another project and links the two. The steps are the ordinary commands
 * with idempotency keys derived from the caller's key. Repeating unchanged input reuses completed steps;
 * later source or definition edits can require a new operation.
 */
export function createTaskContinuationService(deps: TaskContinuationDependencies): TaskContinuationApplication {
  /** Every active task under `root`, parents before their subtasks and siblings in their manual order. */
  async function loadSubtree(context: CommandContext, root: C.TaskDto): Promise<C.TaskDto[]> {
    const children = new Map<string, C.TaskDto[]>();
    let cursor: string | null = null;
    for (let page = 0; page === 0 || cursor !== null; page += 1) {
      if (page >= 1000)
        throw new Error('The project task list did not end.');
      const result = await deps.tasks.listTasks(context, { projectId: root.projectId, limit: 200, ...(cursor === null ? {} : { cursor }) });
      for (const task of result.items) {
        if (task.parentTaskId === null)
          continue;
        const parent = task.parentTaskId.toLowerCase();
        children.set(parent, [...(children.get(parent) ?? []), task]);
      }
      cursor = result.nextCursor;
    }
    const ordered: C.TaskDto[] = [], seen = new Set([root.id.toLowerCase()]);
    const visit = (parentId: string) => {
      for (const child of [...(children.get(parentId) ?? [])].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))) {
        const id = child.id.toLowerCase();
        if (seen.has(id))
          continue;
        seen.add(id);
        ordered.push(child);
        visit(id);
      }
    };
    visit(root.id.toLowerCase());
    return ordered;
  }
  return {
    async listContinuationSubtasks(context, taskId) {
      const source = await deps.tasks.getTask(context, taskId);
      const groups = statusGroups(await deps.tasks.listStatuses(context, source.projectId));
      const open = (await loadSubtree(context, source)).filter(task => continuable(task, groups));
      return { total: open.length, subtasks: open.slice(0, C.MAX_CONTINUED_SUBTASKS).map(task => ({ id: task.id, title: task.title })) };
    },
    async continueTask(context, taskId, rawInput) {
      const parsed = C.continueTaskInputSchema.safeParse(rawInput);
      if (!parsed.success)
        throw new DomainError('VALIDATION_FAILED', 'Invalid continuation request.');
      const base = context.idempotencyKey;
      if (!base || !/^[\x21-\x7e]{1,128}$/.test(base))
        throw new DomainError('VALIDATION_FAILED', 'A valid Idempotency-Key is required.');
      const step = (name: string): CommandContext => ({ ...context, idempotencyKey: deps.digest(`${base}\u0000${name}`).slice(0, 64) });
      const input = parsed.data;
      let source = await deps.tasks.getTask(context, taskId);
      if (source.archivedAt !== null)
        throw new DomainError('DOMAIN_VALIDATION_FAILED', 'Restore the task before continuing it.');
      const sourceStatuses = await deps.tasks.listStatuses(context, source.projectId);
      const groups = statusGroups(sourceStatuses);
      const current = sourceStatuses.find(status => status.id === source.statusId);
      if (current?.group === 'cancelled')
        throw new DomainError('DOMAIN_VALIDATION_FAILED', 'A cancelled task cannot be continued.');
      // Everything about the target is checked before anything changes, so a bad project closes nothing.
      const targetStatuses = await deps.tasks.listStatuses(context, input.targetProjectId);
      const configured = (await deps.defaults.getDefaults(context, input.targetProjectId)).config.statusId;
      const ordered = [...targetStatuses].sort((a, b) => a.position - b.position);
      const start = ordered.find(status => status.id === configured) ?? ordered.find(status => status.group === 'todo') ?? ordered[0];
      if (!start)
        throw new DomainError('DOMAIN_VALIDATION_FAILED', 'The chosen project has no statuses.');
      // A section belongs to one project, so it is carried over by name: the same-named section of the chosen project, if any.
      let sectionId: string | null = null;
      if (source.sectionId !== null) {
        if (input.targetProjectId === source.projectId)
          sectionId = source.sectionId;
        else {
          const sourceName = (await deps.tasks.listSections(context, source.projectId)).find(section => section.id === source.sectionId)?.name;
          const wanted = sourceName?.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
          if (wanted)
            sectionId = (await deps.tasks.listSections(context, input.targetProjectId)).find(section => section.archivedAt === null && section.name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase() === wanted)?.id ?? null;
        }
      }
      // Resolve every requested carry before closing anything. An explicit carry is never silently dropped.
      const copy = new Set((input.carryFieldIds ?? []).map(id => id.toLowerCase()));
      const sourceFields = await deps.fields.listFields(context, source.projectId);
      for (const id of copy)
        if (!sourceFields.some(field => field.id.toLowerCase() === id))
          throw new DomainError('DOMAIN_VALIDATION_FAILED', 'A requested carry field does not belong to the source project.');
      const sourceValues = await deps.fields.listTaskValues(context, source.id);
      const targetFields = (input.targetProjectId === source.projectId ? sourceFields : await deps.fields.listFields(context, input.targetProjectId)).filter(field => field.archivedAt === null);
      const carry = planCarry(sourceValues, sourceFields, targetFields, copy, false);
      // The listed subtasks are checked and planned the same way, still before anything changes.
      const subtasks = input.subtaskIds === undefined ? [] : await planSubtasks(context, source, input.subtaskIds, groups, sourceFields, targetFields, copy);
      const done = [...sourceStatuses].filter(status => status.group === 'done').sort((a, b) => a.position - b.position)[0];
      if (!done && subtasks.some(plan => isOpen(groups, plan.task)))
        throw new DomainError('DOMAIN_VALIDATION_FAILED', 'The project has no completed status.');
      let closedHere: {
        statusId: string;
      } | null = null;
      const closedSubtasks: { task: C.TaskDto; statusId: string }[] = [];
      // Undoes this request's closes: the task's own unless it already has its continuation, and the subtasks' except `keep`.
      const reopen = async (withTask: boolean, keep: ReadonlySet<string> = new Set()) => {
        for (const item of [...closedSubtasks].reverse()) {
          if (keep.has(item.task.id.toLowerCase()))
            continue;
          try {
            await deps.tasks.updateTask(step(`sub:${item.task.id}:reopen@${item.task.revision}`), item.task.id, { expectedRevision: item.task.revision, statusId: item.statusId });
          }
          catch { /* the original error is the useful one */ }
        }
        if (withTask && closedHere) {
          try {
            await deps.tasks.updateTask(step(`reopen@${source.revision}`), source.id, { expectedRevision: source.revision, statusId: closedHere.statusId });
          }
          catch { /* the original error is the useful one */ }
        }
      };
      // Closing comes before creating: if the project requires something before completion, nothing else is created.
      if (current?.group !== 'done') {
        if (!done)
          throw new DomainError('DOMAIN_VALIDATION_FAILED', 'The project has no completed status.');
        // The revision in the key keeps a retry honest: after the close was undone below, the same request must close again.
        source = await deps.tasks.updateTask(step(`close@${source.revision}`), source.id, { expectedRevision: source.revision, statusId: done.id });
        closedHere = { statusId: current?.id ?? source.statusId };
      }
      // Each unfinished subtask is completed as it stands too, with its Fact. One that cannot be (a required field, an
      // unfinished predecessor…) undoes this request's closes, names the subtask, and nothing is created.
      for (const plan of subtasks) {
        if (!done || !isOpen(groups, plan.task))
          continue;
        try {
          const closed = await deps.tasks.updateTask(step(`sub:${plan.task.id}:close@${plan.task.revision}`), plan.task.id, { expectedRevision: plan.task.revision, statusId: done.id });
          closedSubtasks.push({ task: closed, statusId: plan.task.statusId });
        }
        catch (error) {
          if (error instanceof DomainError)
            await reopen(true);
          throw aboutSubtask(error, plan.task);
        }
      }
      let continued: C.TaskDto;
      try {
        continued = await deps.tasks.createTask(step('create'), {
          projectId: input.targetProjectId, title: input.title ?? C.nextContinuationTitle(source.title), statusId: start.id,
          ...(source.responsibleMembershipId ? { responsibleMembershipId: source.responsibleMembershipId } : {}),
          ...(source.priority !== 'none' ? { priority: source.priority } : {}),
          ...(source.tags.length > 0 ? { tagIds: source.tags.filter(tag => tag.archivedAt === null).map(tag => tag.id) } : {}),
          ...(sectionId !== null ? { sectionId } : {}),
        });
      }
      catch (error) {
        // The target refused the new task (archived, no edit right, a planning rule…): do not leave the old ones closed alone.
        if (error instanceof DomainError)
          await reopen(true);
        throw error;
      }
      /** Copies the planned values; a previous attempt may have committed some of them, so those are left as they are. */
      const carryValues = async (task: C.TaskDto, items: readonly Carry[], prefix: string) => {
        const existing = new Map((await deps.fields.listTaskValues(context, task.id)).map(value => [value.fieldId, value]));
        for (const item of items) {
          // A previous attempt may have committed this value before the link failed. Do not change its receipt payload.
          if (JSON.stringify(existing.get(item.target.id)?.value) === JSON.stringify(item.value))
            continue;
          try {
            await deps.fields.setTaskValue(step(`${prefix}field:${item.sourceFieldId}`), task.id, item.target.id, { expectedRevision: existing.get(item.target.id)?.revision ?? 0, expectedDefinitionRevision: item.target.revision, value: item.value });
          }
          catch (error) {
            if (item.explicit || !(error instanceof DomainError))
              throw error;
          }
        }
        return existing;
      };
      await carryValues(continued, carry, '');
      const dependency = await deps.dependencies.createDependency(step('link'), { predecessorTaskId: source.id, successorTaskId: continued.id, type: 'finish_to_start', expectedAbsent: true });
      if (input.subtaskIds === undefined)
        return { closed: source, continued, dependencyId: dependency.id };
      // Parents come before their subtasks, so every new subtask finds its new parent already created.
      const estimateField = targetFields.find(field => field.timeRole === 'estimate');
      const created = new Map<string, C.TaskDto>();
      const results: NonNullable<C.ContinueTaskResult['subtasks']> = [];
      for (const plan of subtasks) {
        const parent = plan.under === null ? continued : created.get(plan.under);
        if (!parent)
          throw new Error('A continued subtask was planned before its new parent.');
        let next: C.TaskDto;
        try {
          next = await deps.tasks.createTask(step(`sub:${plan.task.id}:create`), {
            projectId: input.targetProjectId, parentTaskId: parent.id, title: plan.task.title, statusId: start.id,
            ...(plan.workScope === 'added_scope' ? { workScope: plan.workScope } : {}),
            ...(parent.sectionId !== null ? { sectionId: parent.sectionId } : {}),
            ...(plan.task.responsibleMembershipId ? { responsibleMembershipId: plan.task.responsibleMembershipId } : {}),
            ...(plan.task.priority !== 'none' ? { priority: plan.task.priority } : {}),
            ...(plan.task.tags.length > 0 ? { tagIds: plan.task.tags.filter(tag => tag.archivedAt === null).map(tag => tag.id) } : {}),
          });
        }
        catch (error) {
          // A subtask closed by this request is never left closed without its continuation.
          if (error instanceof DomainError)
            await reopen(false, new Set(created.keys()));
          throw aboutSubtask(error, plan.task);
        }
        created.set(plan.task.id.toLowerCase(), next);
        try {
          const existing = await carryValues(next, plan.carry, `sub:${plan.task.id}:`);
          const held = estimateField ? existing.get(estimateField.id)?.value : undefined;
          if (estimateField && plan.estimate !== null && !(held?.type === 'duration' && held.value === plan.estimate))
            await deps.fields.setTaskValue(step(`sub:${plan.task.id}:estimate`), next.id, estimateField.id, { expectedRevision: existing.get(estimateField.id)?.revision ?? 0, expectedDefinitionRevision: estimateField.revision, value: { type: 'duration', value: plan.estimate } });
          const link = await deps.dependencies.createDependency(step(`sub:${plan.task.id}:link`), { predecessorTaskId: plan.task.id, successorTaskId: next.id, type: 'finish_to_start', expectedAbsent: true });
          results.push({ closedTaskId: plan.task.id, continuedTaskId: next.id, dependencyId: link.id });
        }
        catch (error) {
          throw aboutSubtask(error, plan.task);
        }
      }
      return { closed: source, continued, dependencyId: dependency.id, subtasks: results };
    },
  };
  /**
   * Checks the listed subtasks against the task's current tree and plans each one's continuation. Listed subtasks that are
   * already completed are continued without closing them again, which is what a retry of this request finds.
   */
  async function planSubtasks(context: CommandContext, source: C.TaskDto, listedIds: readonly string[], groups: ReadonlyMap<string, C.TaskStatusGroup>, sourceFields: readonly C.TaskFieldDefinitionDto[], targetFields: readonly C.TaskFieldDefinitionDto[], copy: ReadonlySet<string>): Promise<SubtaskPlan[]> {
    const listed = new Set(listedIds.map(id => id.toLowerCase())), root = source.id.toLowerCase();
    const tree = await loadSubtree(context, source);
    const byId = new Map(tree.map(task => [task.id.toLowerCase(), task]));
    for (const id of listed) {
      const task = byId.get(id);
      if (!task)
        throw new DomainError('DOMAIN_VALIDATION_FAILED', 'A listed subtask is not an active subtask of this task.');
      if ((task.meetingId ?? null) !== null || groupOf(groups, task) === 'cancelled')
        throw aboutSubtask(new DomainError('DOMAIN_VALIDATION_FAILED', 'A meeting or a cancelled subtask cannot be continued.'), task);
    }
    // Time is read by role, not by name: the estimate and Fact of this project, the estimate of the chosen one.
    const timeField = (fields: readonly C.TaskFieldDefinitionDto[], role: 'estimate' | 'fact') => fields.find(field => field.archivedAt === null && field.timeRole === role);
    const estimateFrom = timeField(sourceFields, 'estimate'), factFrom = timeField(sourceFields, 'fact'), estimateTo = timeField(targetFields, 'estimate');
    const plans: SubtaskPlan[] = [];
    for (const task of tree) {
      const id = task.id.toLowerCase();
      if (!listed.has(id))
        continue;
      // A subtask whose own parent stays behind (it is finished) goes under the nearest listed ancestor, or the new task.
      let under = task.parentTaskId?.toLowerCase() ?? null;
      while (under !== null && under !== root && !listed.has(under))
        under = byId.get(under)?.parentTaskId?.toLowerCase() ?? null;
      const parent = task.parentTaskId === null ? undefined : task.parentTaskId.toLowerCase() === root ? source : byId.get(task.parentTaskId.toLowerCase());
      try {
        const values = await deps.fields.listTaskValues(context, task.id);
        const minutes = (field: C.TaskFieldDefinitionDto | undefined) => {
          const value = field ? values.find(row => row.fieldId.toLowerCase() === field.id.toLowerCase())?.value : undefined;
          return value?.type === 'duration' ? value.value : null;
        };
        plans.push({
          task,
          under: under === null || under === root ? null : under,
          // Breakdown of the parent's work or added work, as it was.
          workScope: parent && parent.workPackageId.toLowerCase() === task.workPackageId.toLowerCase() ? 'detail' : 'added_scope',
          carry: planCarry(values, sourceFields, targetFields, copy, true),
          estimate: estimateFrom && estimateTo && !estimateTo.locked ? C.remainingEstimateMinutes(minutes(estimateFrom), minutes(factFrom)) : null,
        });
      }
      catch (error) {
        throw aboutSubtask(error, task);
      }
    }
    return plans;
  }
}
/**
 * The field values of one task that its continuation gets: choice fields by field and option name, and the fields the
 * caller asked to copy. An explicit carry that cannot land is an error before anything changes; others are skipped. With
 * `skipTime` (a subtask) the time fields are left out: the estimate is planned separately and the Fact starts empty.
 */
function planCarry(values: readonly C.TaskFieldValueDto[], sourceFields: readonly C.TaskFieldDefinitionDto[], targetFields: readonly C.TaskFieldDefinitionDto[], copy: ReadonlySet<string>, skipTime: boolean): Carry[] {
  const carry: Carry[] = [];
  const sourceValues = values.filter(value => (value.value.type === 'single_select' || value.value.type === 'multi_select' || copy.has(value.fieldId.toLowerCase())) && !isEmptyValue(value.value.value));
  for (const value of sourceValues) {
    const explicit = copy.has(value.fieldId.toLowerCase()), from = sourceFields.find(field => field.id === value.fieldId);
    const matches = from ? targetFields.filter(field => field.type === from.type && key(field.name) === key(from.name)) : [];
    const to = matches.length === 1 ? matches[0] : undefined;
    if (skipTime && (from?.timeRole !== undefined || to?.timeRole !== undefined))
      continue;
    if (!from || !to || to.locked) {
      if (explicit)
        throw new DomainError('DOMAIN_VALIDATION_FAILED', 'A requested field has no unique editable match in the chosen project.');
      continue;
    }
    let data: C.TaskFieldData = value.value;
    if (value.value.type === 'person') {
      if (explicit)
        throw new DomainError('DOMAIN_VALIDATION_FAILED', 'Person fields cannot be carried automatically. Choose the person on the new task.');
      continue;
    }
    if (value.value.type === 'single_select' || value.value.type === 'multi_select') {
      const wanted = value.value.type === 'single_select' ? [value.value.value] : value.value.value;
      const mapped = (wanted ?? []).flatMap(id => {
        const name = from.options.find(option => option.id === id)?.name;
        const options = name === undefined ? [] : to.options.filter(option =>
          option.archivedAt === null && key(option.name) === key(name));
        return options.length === 1 && options[0] ? [options[0].id] : [];
      });
      if (mapped.length !== (wanted ?? []).length) {
        if (explicit)
          throw new DomainError('DOMAIN_VALIDATION_FAILED', 'A requested choice has no unique match in the chosen project.');
        continue;
      }
      data = to.type === 'single_select' ? { type: 'single_select', value: mapped[0] ?? null } : { type: 'multi_select', value: mapped };
    }
    carry.push({ sourceFieldId: value.fieldId, target: to, value: C.taskFieldDataSchema.parse(data), explicit });
  }
  return carry;
}
function statusGroups(statuses: readonly C.TaskStatusDto[]): ReadonlyMap<string, C.TaskStatusGroup> {
  return new Map(statuses.map(status => [status.id.toLowerCase(), status.group]));
}
function groupOf(groups: ReadonlyMap<string, C.TaskStatusGroup>, task: C.TaskDto): C.TaskStatusGroup | undefined {
  return groups.get(task.statusId.toLowerCase());
}
/** Not finished: the status is in the to-do or in-progress group. */
function isOpen(groups: ReadonlyMap<string, C.TaskStatusGroup>, task: C.TaskDto): boolean {
  const group = groupOf(groups, task);
  return group === 'todo' || group === 'in_progress';
}
/** An unfinished subtask that can be continued: not finished, and not a meeting. */
function continuable(task: C.TaskDto, groups: ReadonlyMap<string, C.TaskStatusGroup>): boolean {
  return (task.meetingId ?? null) === null && isOpen(groups, task);
}
/** Names the subtask in an error from one of its steps, so the person knows which task to fix. */
function aboutSubtask(error: unknown, task: C.TaskDto): unknown {
  if (!(error instanceof DomainError))
    return error;
  const details = typeof error.details === 'object' && error.details !== null && !Array.isArray(error.details) ? error.details : {};
  return new DomainError(error.code, `Subtask "${task.title}": ${error.message}`, { details: { ...details, taskId: task.id, taskTitle: task.title }, retryable: error.retryable, cause: error });
}
function isEmptyValue(value: unknown): boolean { return value === null || (Array.isArray(value) && value.length === 0); }
