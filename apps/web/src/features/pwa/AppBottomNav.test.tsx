import { act, screen, within } from '@testing-library/react';
import type { InboxItemDto } from '@workloom/contracts';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { installManager } from './install';
import { alpha, alphaMembers, anna, installFakeApi, json, renderApp, singleActorRoutes } from '../../test/fakeApi';

const id = (n: number) => `ab000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const recent = (n: number): InboxItemDto => ({ id: id(n), kind: 'comment', at: new Date(Date.now() - 3_600_000).toISOString(), actorName: 'Boris', excerpt: null, task: { id: id(n + 50), title: `Task ${n}`, projectId: id(99), projectName: 'Billing' }, leave: null });

let stop: () => void = () => {};
beforeEach(() => {
  window.localStorage.clear();
  stop = installManager.start();
  // The installed app: the bottom navigation is only shown there.
  act(() => { window.dispatchEvent(new Event('appinstalled')); });
});
afterEach(() => stop());

it('shows the unread inbox count on the Inbox item of the installed app navigation', async () => {
  installFakeApi({
    ...singleActorRoutes(anna, [alpha], { [alpha.id]: alphaMembers }),
    [`GET /api/v1/workspaces/${alpha.id}/inbox`]: () => json(200, { data: [recent(1), recent(2)], meta: { requestId: 'bottom-nav' } }),
  });
  const { user } = renderApp(`/w/${alpha.id}`);
  const nav = await screen.findByRole('navigation', { name: 'App navigation' });
  const inbox = within(nav).getByRole('link', { name: /Inbox/ });
  expect(await within(inbox).findByRole('img', { name: '2 new in your inbox' })).toHaveTextContent('2');

  await user.click(inbox);
  expect(await screen.findByRole('heading', { name: 'Inbox' })).toBeInTheDocument();
  await expect.poll(() => within(inbox).queryByRole('img')).toBeNull();
});
