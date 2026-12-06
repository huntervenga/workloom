import { t, useTranslation } from '../../i18n';
import * as Dialog from '@radix-ui/react-dialog';
import { Button } from '@workloom/ui';
import { Menu, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { unreadLabel } from '../../features/inbox/unread';

const DESKTOP_QUERY = '(min-width: 64rem)';

export interface MobileNavProps {
  children: (close: () => void) => ReactNode;
  /** Unread inbox items in this workspace: the closed drawer hides the sidebar badge, so the button carries it. */
  unreadCount?: number | undefined;
  /** Another workspace has unread items; marked with a dot when this one has none. */
  unreadElsewhere?: boolean | undefined;
}

/** Sidebar in a modal drawer below the lg breakpoint. Radix returns focus to the trigger. */
export function MobileNav({ children, unreadCount = 0, unreadElsewhere = false }: MobileNavProps) {
  useTranslation();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(DESKTOP_QUERY);
    const closeOnDesktop = () => {
      if (media.matches) setOpen(false);
    };
    media.addEventListener('change', closeOnDesktop);
    return () => media.removeEventListener('change', closeOnDesktop);
  }, []);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        {/* Stable markers: a dialog opened from inside the drawer returns focus here once it is gone. */}
        <Button
          variant="ghost"
          size="sm"
          className="relative -ml-1.5 px-2 lg:hidden"
          aria-label={unreadCount > 0 ? t('shell.openMenuUnread', { count: unreadCount }) : unreadElsewhere ? t('shell.openMenuUnreadElsewhere') : t('shell.openMenu')}
          data-mobile-nav-trigger=""
        >
          <Menu size={18} aria-hidden="true" />
          {unreadCount > 0 ? (
            <span aria-hidden="true" data-mobile-nav-unread="" className="absolute -top-0.5 -right-1 min-w-4 rounded-full bg-accent px-1 text-center text-[10px] leading-4 font-semibold text-white ring-2 ring-canvas">
              {unreadLabel(unreadCount)}
            </span>
          ) : unreadElsewhere ? (
            <span aria-hidden="true" data-mobile-nav-unread="" className="absolute top-0.5 right-0.5 size-2 rounded-full bg-accent ring-2 ring-canvas" />
          ) : null}
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-slate-900/30" />
        <Dialog.Content
          aria-describedby={undefined}
          data-mobile-nav=""
          className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col bg-surface shadow-xl outline-none"
        >
          <Dialog.Title className="sr-only">{t('shell.navigation')}</Dialog.Title>
          <Dialog.Close asChild>
            <Button variant="ghost" size="sm" className="absolute top-3 right-3 z-10 px-2" aria-label={t('shell.closeMenu')}>
              <X size={18} aria-hidden="true" />
            </Button>
          </Dialog.Close>
          {children(() => setOpen(false))}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
