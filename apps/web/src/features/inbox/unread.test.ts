import type { InboxItemDto } from '@workloom/contracts';
import { describe, expect, it } from 'vitest';
import { countUnread, unreadLabel } from './unread';

const item = (id: string, at: string) => ({ id, kind: 'comment', at, task: { id: `task-${id}` } }) as unknown as InboxItemDto;
const mark = (id: string) => `comment:${id}:task-${id}`;

describe('unread count', () => {
  const items = [item('a', '2026-10-22T12:00:00.000Z'), item('b', '2026-10-22T08:00:00.000Z'), item('c', '2026-10-01T08:00:00.000Z')];
  const bookmark = '2026-10-22T09:00:00.000Z';
  it('counts what is newer than the bookmark', () => expect(countUnread(items, bookmark, {})).toBe(1));
  it('on a first visit counts only the last day', () => expect(countUnread(items, null, {}, new Date('2026-10-22T13:00:00.000Z'))).toBe(2));
  it('follows marks made by hand in both directions', () =>
    expect(countUnread(items, bookmark, { [mark('a')]: { unread: false }, [mark('c')]: { unread: true } })).toBe(1));
  it('never counts archived items, even when marked unread', () =>
    expect(countUnread(items, bookmark, { [mark('a')]: { archived: true }, [mark('b')]: { archived: true, unread: true } })).toBe(0));
  it('is zero for an empty inbox', () => expect(countUnread([], null, {})).toBe(0));
  it('caps the badge text', () => expect([unreadLabel(1), unreadLabel(99), unreadLabel(100)]).toEqual(['1', '99', '99+']));
});
