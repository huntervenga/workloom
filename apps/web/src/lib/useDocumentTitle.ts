import { useEffect } from 'react';
import { t, useTranslation } from '../i18n';

/** The page's own title and the unread count shown before it; either may change without the other. */
let pageTitle: string | null = null;
let unread = 0;

function apply(): void {
  // Until a page names itself, the count goes before whatever the document already says.
  pageTitle ??= document.title;
  document.title = unread > 0 ? t('common.documentTitleUnread', { count: unread > 99 ? '99+' : String(unread), title: pageTitle }) : pageTitle;
}

export function useDocumentTitle(title: string | null): void {
  const { t, locale } = useTranslation();
  useEffect(() => {
    pageTitle = title ? t('common.documentTitle', { title }) : t('common.brand');
    apply();
  }, [title, t, locale]);
}

/** Shows "(3) …" before the page title while there are unread items, so a background tab still signals them. */
export function useDocumentTitleCount(count: number): void {
  const { locale } = useTranslation();
  useEffect(() => {
    unread = count;
    apply();
    return () => {
      unread = 0;
      apply();
    };
  }, [count, locale]);
}
