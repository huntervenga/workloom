import { screen, waitFor, within } from '@testing-library/react';
import type { InboxItemDto } from '@workloom/contracts';
import { beforeEach, describe, expect, it } from 'vitest';
import { alpha, alphaMembers, anna, beta, deferred, installFakeApi, json, renderApp, singleActorRoutes } from '../../test/fakeApi';

const inboxPath = (workspaceId: string) => `/api/v1/workspaces/${workspaceId}/inbox`;
const id = (n: number) => `ab000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const recent = (n: number): InboxItemDto => ({ id: id(n), kind: 'comment', at: new Date(Date.now() - 3_600_000).toISOString(), actorName: 'Boris', excerpt: null, task: { id: id(n + 50), title: `Task ${n}`, projectId: id(99), projectName: 'Billing' }, leave: null });
const page = (items: InboxItemDto[]) => json(200, { data: items, meta: { requestId: 'inbox-signals' } });
const routes = (alphaItems: InboxItemDto[], betaItems: InboxItemDto[] = [], betaInbox: () => Response | Promise<Response> = () => page(betaItems)) => ({
  ...singleActorRoutes(anna, [alpha, beta], { [alpha.id]: alphaMembers }),
  [`GET ${inboxPath(alpha.id)}`]: () => page(alphaItems),
  [`GET ${inboxPath(beta.id)}`]: betaInbox,
});

beforeEach(() => {
  window.localStorage.clear();
  document.title = 'Workloom';
});

describe('unread inbox items outside the sidebar', () => {
  it('marks the menu button and the tab title with the sidebar count, and clears both once the inbox is seen', async () => {
    installFakeApi(routes([recent(1), recent(2), recent(3)]));
    const { user } = renderApp(`/w/${alpha.id}`);
    // The same number as the sidebar badge, from the same read.
    expect(await screen.findByLabelText('3 new in your inbox')).toBeInTheDocument();
    const menu = screen.getByRole('button', { name: 'Open menu, 3 new in your inbox' });
    expect(menu).toHaveTextContent('3');
    await waitFor(() => expect(document.title).toMatch(/^\(3\) /));

    await user.click(within(screen.getByRole('complementary', { name: 'Sidebar' })).getByRole('link', { name: /Inbox/ }));
    expect(await screen.findByRole('heading', { name: 'Inbox' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open menu' })).toBeInTheDocument());
    expect(document.title).not.toMatch(/^\(/);
    expect(document.title).toContain('Inbox');
  });

  it('keeps the page title when the count changes and the count when the page changes', async () => {
    installFakeApi(routes([recent(1)]));
    const { user } = renderApp(`/w/${alpha.id}`);
    await waitFor(() => expect(document.title).toMatch(/^\(1\) /));
    const overview = document.title;
    await user.click(within(screen.getByRole('complementary', { name: 'Sidebar' })).getByRole('link', { name: 'Projects' }));
    await waitFor(() => expect(document.title).not.toBe(overview));
    expect(document.title).toMatch(/^\(1\) .*Projects/);
  });

  it('points to unread items in another workspace from the menu button and the workspace chooser', async () => {
    installFakeApi(routes([], [recent(7), recent(8)]));
    const { user } = renderApp(`/w/${alpha.id}`);
    expect(await screen.findByRole('button', { name: "Open menu, new items in another workspace's inbox" })).toBeInTheDocument();
    // Only this workspace's count goes into the title.
    expect(document.title).not.toMatch(/^\(/);
    const sidebar = within(screen.getByRole('complementary', { name: 'Sidebar' }));
    const chooser = sidebar.getByRole('button', { name: /New items in another workspace's inbox/ });
    await user.click(chooser);
    const other = await screen.findByRole('menuitemradio', { name: new RegExp(beta.name) });
    expect(within(other).getByRole('img', { name: '2 new in your inbox' })).toHaveTextContent('2');
    expect(within(screen.getByRole('menuitemradio', { name: new RegExp(alpha.name) })).queryByLabelText(/new in your inbox/)).not.toBeInTheDocument();
  });

  it('keeps the count it already has for a workspace while switching to it', async () => {
    // The first read of the other workspace answers; its own read after the switch is still on the way.
    const later = deferred<Response>();
    let betaReads = 0;
    installFakeApi(routes([], [], () => (++betaReads === 1 ? page([recent(7), recent(8)]) : later.promise)));
    const { user } = renderApp(`/w/${alpha.id}`);
    await user.click(await screen.findByRole('button', { name: /New items in another workspace's inbox/ }));
    await user.click(await screen.findByRole('menuitemradio', { name: new RegExp(beta.name) }));
    await waitFor(() => expect(betaReads).toBe(2));
    expect(await screen.findByRole('button', { name: 'Open menu, 2 new in your inbox' })).toBeInTheDocument();
    expect(document.title).toMatch(/^\(2\) /);
    later.resolve(page([recent(7), recent(8)]));
  });
});
