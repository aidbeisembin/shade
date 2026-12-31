// Встреча открывается на главной, без перехода между страницами (open-meeting.ts).
//
// Общие хуки (useRecordingStop после записи) и ссылки Next ведут на
// /meeting-details?id=…. Этот провайдер подменяет
// маршрутизатор Next в контексте: push и replace на /meeting-details с главной
// становятся history.pushState и replaceState на /?id=… (тот же запрос), и главная
// показывает встречу. Возврат к списку (/) с главной тоже без перехода. С других
// страниц переход идёт на /?id=… обычным путём. Остальные переходы не меняются.
'use client';

import { useContext, useMemo, type ReactNode } from 'react';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { announcePage } from '@/shade/lib/open-page';

type Router = NonNullable<React.ContextType<typeof AppRouterContext>>;

const MEETING_PATH = /^\/meeting-details(?:\.html)?\/?(?=\?|#|$)/;
const SETTINGS_PATH = /^\/settings(?:\.html)?\/?(?=\?|#|$)/;

/**
 * /meeting-details?id=… → /?id=…; /settings?tab=… → /?view=settings&tab=…;
 * null, если адрес не к встрече и не к настройкам. Настройки тоже открываются на
 * главной: переход на отдельную страницу в окне Tauri на macOS зависал, кнопка
 * «Настройки» казалась ненажимающейся.
 */
export function inPlaceHref(href: string): string | null {
  if (MEETING_PATH.test(href)) return `/${href.replace(MEETING_PATH, '')}`;
  if (SETTINGS_PATH.test(href)) {
    const rest = href.replace(SETTINGS_PATH, '');
    return rest.startsWith('?') ? `/?view=settings&${rest.slice(1)}` : `/?view=settings${rest}`;
  }
  return null;
}

function onHome(): boolean {
  const path = window.location.pathname;
  return path === '/' || path === '/index.html';
}

export function InPlaceMeetingRouter({ children }: { children: ReactNode }) {
  const router = useContext(AppRouterContext);
  const patched = useMemo<Router | null>(() => {
    if (!router) return null;
    const route = (href: string, method: 'push' | 'replace', options?: Parameters<Router['push']>[1]) => {
      const meeting = inPlaceHref(href);
      const target = meeting ?? href;
      // Переход оригинала к только что сохранённой встрече (?source=recording) пропускаем на
      // любой странице: после «Остановить» человек остаётся там, где был, встречу открывает
      // «Открыть» в карточке у кнопки записи (RecordDock)
      if (MEETING_PATH.test(href) && href.includes('source=recording')) return;
      // На месте: встреча и возврат к списку (/ и /?…), пока открыта главная
      const toHome = target === '/' || target.startsWith('/?') || target.startsWith('/#');
      if (toHome) announcePage(target);
      if (!toHome || !onHome()) return router[method](target, options);
      const next = meeting ? new URL(target, window.location.href).searchParams.get('id') : null;
      // Та же встреча ещё раз: ничего не делаем, адрес и параметры (summarize) не трогаем
      if (method === 'push' && next !== null && next === new URLSearchParams(window.location.search).get('id')) return;
      const go = () => {
        if (method === 'push') window.history.pushState(null, '', target);
        else window.history.replaceState(null, '', target);
        if (options?.scroll !== false) window.scrollTo({ top: 0 });
      };
      go();
    };
    return {
      ...router,
      push: (href, options) => route(href, 'push', options),
      replace: (href, options) => route(href, 'replace', options),
      // Страницы встречи и настроек заранее не грузим: они открываются на главной
      prefetch: (href, options) => (inPlaceHref(href) === null ? router.prefetch(href, options) : undefined),
    };
  }, [router]);

  if (!patched) return <>{children}</>;
  return <AppRouterContext.Provider value={patched}>{children}</AppRouterContext.Provider>;
}
