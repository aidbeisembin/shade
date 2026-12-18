// Ссылка «Что нового» на страницу выпуска на лендинге (portfolio-site: src/lib/shade-releases,
// адрес /shade/whats-new/<версия через дефисы>, английская /shade/en/...). Текст выпуска лежит в
// release-notes/ этого репозитория; сайт показывает его, когда версия вышла (latest.json).

export const WHATS_NEW_BASE = 'https://aidbeisembin.com/shade';

/** «0.5.0-beta.6» → «0-5-0-beta-6», как versionSlug на лендинге. */
export function versionSlug(version: string): string {
  return version.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

export function whatsNewUrl(version: string, lang: string | null | undefined): string {
  const root = lang === 'ru' ? WHATS_NEW_BASE : `${WHATS_NEW_BASE}/en`;
  return `${root}/whats-new/${versionSlug(version)}`;
}
