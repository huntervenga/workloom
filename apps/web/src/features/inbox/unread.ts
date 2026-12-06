import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InboxItemDto } from '@workloom/contracts';
import { useSyncExternalStore } from 'react';
import { fetchInbox } from './api';
import { INBOX_ITEM_STATE_EVENT, inboxItemState, readInboxItemStates, useInboxItemStates, type InboxState } from './itemState';
import { inboxQueryOptions } from './queries';
import { INBOX_SEEN_EVENT, readSeenAt, unreadItems, useSeenAt } from './seen';

/**
 * How many items still need a look: an item marked unread or read by hand keeps that mark, any other
 * counts while it is newer than the bookmark. Archived items never count.
 */
export function countUnread(items: readonly InboxItemDto[], seenAt: string | null, states: InboxState, now: Date = new Date()): number {
  const newest = new Set(unreadItems(items, seenAt, now).map(item => item.id));
  return items.filter(item => {
    const state = inboxItemState(states, item);
    return !state.archived && (state.unread ?? newest.has(item.id));
  }).length;
}

/** Other workspaces are only glanced at: their reads live outside the workspace cache, so leaving one does not discard them. */
const elsewhereKey = (actorId: string, workspaceId: string) => ['actor', actorId, 'inbox-elsewhere', workspaceId] as const;

/** A count as a short badge text. */
export const unreadLabel = (count: number): string => (count > 99 ? '99+' : String(count));

/**
 * Unread items in one workspace, the number the sidebar Inbox badge shows. Everything that shows it
 * shares one inbox read; no workspace (null) is zero without a request. A failed read is zero too.
 */
export function useInboxUnreadCount(actorId: string, workspaceId: string | null): number {
  const id = workspaceId ?? '';
  const client = useQueryClient();
  // The Inbox page's own read. A workspace just switched to was read as "elsewhere": that answer
  // stands in until its own arrives, so the count does not blink to zero.
  const inbox = useQuery({
    ...inboxQueryOptions(actorId, id),
    enabled: workspaceId !== null,
    placeholderData: () => client.getQueryData<InboxItemDto[]>(elsewhereKey(actorId, id)),
  });
  const seenAt = useSeenAt(actorId, id);
  const states = useInboxItemStates(actorId, id);
  return workspaceId !== null && inbox.isSuccess ? countUnread(inbox.data, seenAt, states) : 0;
}

function subscribeMarks(listener: () => void) {
  for (const event of [INBOX_SEEN_EVENT, INBOX_ITEM_STATE_EVENT, 'storage']) window.addEventListener(event, listener);
  return () => { for (const event of [INBOX_SEEN_EVENT, INBOX_ITEM_STATE_EVENT, 'storage']) window.removeEventListener(event, listener); };
}

/**
 * Unread counts for workspaces the person is not looking at, by workspace ID. They are read on
 * focus and every five minutes, less often than the open workspace, since they only decide a mark.
 */
export function useUnreadElsewhere(actorId: string, workspaceIds: readonly string[]): ReadonlyMap<string, number> {
  const results = useQueries({
    queries: workspaceIds.map(workspaceId => ({
      queryKey: elsewhereKey(actorId, workspaceId),
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchInbox(workspaceId, signal),
      refetchInterval: 300_000,
      staleTime: 60_000,
      retry: false,
    })),
  });
  // Re-render when a bookmark or an item mark changes in any of them; the string compares by value.
  useSyncExternalStore(
    subscribeMarks,
    () => workspaceIds.map(workspaceId => `${readSeenAt(actorId, workspaceId) ?? ''} ${JSON.stringify(readInboxItemStates(actorId, workspaceId))}`).join('\n'),
    () => '',
  );
  return new Map(workspaceIds.map((workspaceId, index) => {
    const result = results[index];
    return [workspaceId, result?.isSuccess ? countUnread(result.data, readSeenAt(actorId, workspaceId), readInboxItemStates(actorId, workspaceId)) : 0];
  }));
}
