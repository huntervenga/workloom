import { screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { alpha, anna, installFakeApi, ok, created, project } from '../../test/fakeApi';
import { task as baseTask } from '../planning/test/fixtures';
import { renderFieldUi } from '../fields/test/fixtures';
import { createQueryClient } from '../../lib/queryClient';
import { queryKeys } from '../../lib/queryKeys';
import { ContinueInProjectDialog } from './ContinueInProjectDialog';

const SOURCE = '73000000-0000-4000-8000-000000000003';
const OTHER = '73000000-0000-4000-8000-000000000002';

describe('continue in another project', () => {
  it('previews the numbered title, sends the chosen project once and offers the new task', async () => {
    let body: unknown;
    const task = { ...baseTask, title: 'Rework billing 2', workspaceId: alpha.id, projectId: SOURCE };
    const done = { ...task, id: task.id };
    installFakeApi({
      [`GET /api/v1/workspaces/${alpha.id}/projects`]: () => ok([project(alpha.id, task.projectId, 'Week 1'), project(alpha.id, OTHER, 'Week 2')]),
      [`POST /api/v1/workspaces/${alpha.id}/tasks/${task.id}/continue`]: request => { body = request.body; return created({ closed: done, continued: { ...task, id: '73000000-0000-4000-8000-000000000009', title: 'Rework billing 3', projectId: OTHER }, dependencyId: '73000000-0000-4000-8000-0000000000aa' }); },
    });
    const queryClient = createQueryClient({ retry: false });
    queryClient.setQueryData(queryKeys.myTasks(anna.id, alpha.id, {}), { pages: [], pageParams: [] });
    const ui = renderFieldUi(<MemoryRouter><ContinueInProjectDialog actorId={anna.id} workspaceId={alpha.id} task={task} currentProjectId={task.projectId} onClose={() => undefined} /></MemoryRouter>, queryClient);
    expect(await screen.findByLabelText('Name of the new task')).toHaveValue('Rework billing 3');
    await waitFor(() => expect(document.body.textContent).toContain('Week 2'));
    await ui.user.selectOptions(screen.getByLabelText('Continue in project'), OTHER);
    await ui.user.click(screen.getByRole('button', { name: 'Close and continue in Week 2' }));
    await waitFor(() => expect(body).toEqual({ targetProjectId: OTHER, title: 'Rework billing 3', carryFieldIds: [] }));
    expect(await screen.findByText('Done. “Rework billing 3” was created in Week 2.')).toBeInTheDocument();
    // Every task list of the workspace (and My tasks) is marked stale, not only the project records.
    expect(queryClient.getQueryState(queryKeys.myTasks(anna.id, alpha.id, {}))?.isInvalidated).toBe(true);
    expect(screen.getByRole('link', { name: 'Open the new task' }).getAttribute('href')).toContain(`/projects/${OTHER}?task=`);
  });

  const SUB_A = '73000000-0000-4000-8000-0000000000b1';
  const SUB_B = '73000000-0000-4000-8000-0000000000b2';
  function renderWith(unfinished: unknown, onContinue: (body: unknown) => void = () => undefined) {
    const task = { ...baseTask, title: 'UI builder fixes', workspaceId: alpha.id, projectId: SOURCE };
    const { calls } = installFakeApi({
      [`GET /api/v1/workspaces/${alpha.id}/projects`]: () => ok([project(alpha.id, task.projectId, 'Week 1'), project(alpha.id, OTHER, 'Week 2')]),
      [`GET /api/v1/workspaces/${alpha.id}/tasks/${task.id}/continue/subtasks`]: () => ok(unfinished),
      [`POST /api/v1/workspaces/${alpha.id}/tasks/${task.id}/continue`]: request => {
        const body = request.body as { subtaskIds?: string[] };
        onContinue(body);
        return created({
          closed: task, continued: { ...task, id: '73000000-0000-4000-8000-000000000009', title: 'UI builder fixes 2', projectId: OTHER }, dependencyId: '73000000-0000-4000-8000-0000000000aa',
          ...(body.subtaskIds ? { subtasks: body.subtaskIds.map((id, index) => ({ closedTaskId: id, continuedTaskId: `73000000-0000-4000-8000-0000000000c${index}`, dependencyId: `73000000-0000-4000-8000-0000000000d${index}` })) } : {}),
        });
      },
    });
    const ui = renderFieldUi(<MemoryRouter><ContinueInProjectDialog actorId={anna.id} workspaceId={alpha.id} task={task} currentProjectId={task.projectId} onClose={() => undefined} /></MemoryRouter>, createQueryClient({ retry: false }));
    return { ui, calls, task };
  }

  it('offers to continue the unfinished subtasks only when asked, and then sends exactly the ones it showed', async () => {
    const bodies: unknown[] = [];
    const { ui } = renderWith({ total: 2, subtasks: [{ id: SUB_A, title: 'Fix the header' }, { id: SUB_B, title: 'Fix the footer' }] }, body => bodies.push(body));
    const toggle = await screen.findByRole('switch', { name: 'Also continue its 2 unfinished subtasks' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveAccessibleDescription(/Its estimate becomes what is left after its fact, or 1 hour once the fact has used the estimate up\. Finished subtasks stay with this task\./);
    await waitFor(() => expect(document.body.textContent).toContain('Week 2'));
    await ui.user.selectOptions(screen.getByLabelText('Continue in project'), OTHER);
    await ui.user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await ui.user.click(screen.getByRole('button', { name: 'Close and continue in Week 2' }));
    await waitFor(() => expect(bodies).toEqual([{ targetProjectId: OTHER, title: 'UI builder fixes 2', carryFieldIds: [], subtaskIds: [SUB_A, SUB_B] }]));
    expect(await screen.findByText('Done. “UI builder fixes 2” was created in Week 2 with its 2 unfinished subtasks.')).toBeInTheDocument();
  });

  it('leaves the subtasks out while the switch is off', async () => {
    const bodies: unknown[] = [];
    const { ui } = renderWith({ total: 1, subtasks: [{ id: SUB_A, title: 'Fix the header' }] }, body => bodies.push(body));
    expect(await screen.findByRole('switch', { name: 'Also continue its unfinished subtask' })).toHaveAttribute('aria-checked', 'false');
    await waitFor(() => expect(document.body.textContent).toContain('Week 2'));
    await ui.user.selectOptions(screen.getByLabelText('Continue in project'), OTHER);
    await ui.user.click(screen.getByRole('button', { name: 'Close and continue in Week 2' }));
    await waitFor(() => expect(bodies).toEqual([{ targetProjectId: OTHER, title: 'UI builder fixes 2', carryFieldIds: [] }]));
    expect(await screen.findByText('Done. “UI builder fixes 2” was created in Week 2.')).toBeInTheDocument();
  });

  it('shows no switch when every subtask is finished (or there are none)', async () => {
    const { calls, task } = renderWith({ total: 0, subtasks: [] });
    await waitFor(() => expect(calls.some(call => call.path === `/api/v1/workspaces/${alpha.id}/tasks/${task.id}/continue/subtasks`)).toBe(true));
    await waitFor(() => expect(document.body.textContent).toContain('Week 2'));
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('explains instead of continuing more subtasks than one request carries', async () => {
    const subtasks = Array.from({ length: 100 }, (_, index) => ({ id: `73000000-0000-4000-8000-${String(1000 + index).padStart(12, '0')}`, title: `Step ${index}` }));
    renderWith({ total: 101, subtasks });
    const toggle = await screen.findByRole('switch', { name: 'Also continue its 101 unfinished subtasks' });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAccessibleDescription('This task has 101 unfinished subtasks; at most 100 can be continued at once.');
  });
});
