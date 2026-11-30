// Зависимости перевода с Parakeet (parakeet-migration.ts) в приложении: язык, загрузка, карточка.

import { corner } from './corner';
import { getLang } from './lang';
import { obtainSpeechModel } from './speech-model';
import { engineName } from './speech-names';
import { saveOfferAnswer } from './speech-variant';
import { MIGRATION_CARD_ID, writeMigrationMark, type MigrationCard, type MigrationDeps } from './parakeet-migration';
import { t, tf } from '@/shade/strings';

const log = (message: string, extra?: unknown) =>
  extra === undefined ? console.info('[shade] перевод с Parakeet:', message) : console.info('[shade] перевод с Parakeet:', message, extra);

export function showMigrationCard(card: MigrationCard) {
  switch (card.kind) {
    case 'done':
      // Без срока: «Вернуть» нужно, пока человек не увидел карточку
      corner.show({
        id: MIGRATION_CARD_ID,
        timeout: null,
        view: {
          icon: 'update',
          title: t('migratedTitle'),
          hint: tf('migratedHint', { name: engineName(card.target.provider, card.target.model) }),
          action: { label: t('migratedUndo'), onClick: card.revert },
        },
      });
      return;
    case 'reverted':
      corner.show({ id: MIGRATION_CARD_ID, view: { icon: 'done', title: t('migratedRevertedTitle'), hint: t('migratedRevertedHint') } });
      return;
    case 'revert-failed':
      corner.show({
        id: MIGRATION_CARD_ID,
        timeout: null,
        view: { icon: 'problem', tone: 'error', role: 'alert', title: t('migratedRevertFailedTitle'), hint: card.error, hintTitle: card.error },
      });
  }
}

export const migrationDeps: MigrationDeps = {
  uiLang: () => getLang(),
  obtain: (spec) => obtainSpeechModel(spec),
  writeMark: writeMigrationMark,
  declineOffer: () => saveOfferAnswer('declined'),
  show: showMigrationCard,
  log,
};

/** Только в разработке: карточка без перевода для снимков. ?migrated=done|reverted|revert-failed (язык: ?lang=…). */
export function previewMigrationCard(): boolean {
  if (process.env.NODE_ENV !== 'development' || typeof window === 'undefined') return false;
  const kind = new URLSearchParams(window.location.search).get('migrated');
  const target = getLang() === 'ru' ? { provider: 'gigaam', model: 'gigaam-v3-e2e-rnnt', language: 'ru' } : { provider: 'localWhisper', model: 'large-v3-turbo-q5_0', language: 'en' };
  if (kind === 'done') showMigrationCard({ kind: 'done', target, revert: () => showMigrationCard({ kind: 'reverted' }) });
  else if (kind === 'reverted') showMigrationCard({ kind: 'reverted' });
  else if (kind === 'revert-failed') showMigrationCard({ kind: 'revert-failed', error: 'database is locked' });
  else return false;
  return true;
}
