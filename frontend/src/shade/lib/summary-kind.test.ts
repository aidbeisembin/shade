// Правленый ли итог (summary-kind.ts): пересборка после «Услышан английский» (english-heard.ts).
import { describe, expect, it } from 'bun:test';
import { summaryKindOf as kindOf, type SummaryReply } from './summary-kind';

// Видимый текст: markdown или блоки редактора (в приложении meeting.ts, summaryToMarkdown)
const visible = (data: unknown) => {
  const o = (data ?? {}) as { markdown?: string; summary_json?: unknown[] };
  return o.markdown?.trim() || (o.summary_json?.length ? 'blocks' : null);
};
const summaryKindOf = (res: SummaryReply | null) => kindOf(res, visible);

const generated = { markdown: '## Решения\n- Перенести урок', english_cache: { markdown: '## Decisions', source: 'generated' }, reasoning_stripped: false };

describe('итог для пересборки после замены текста', () => {
  it('итогов нет, сборка упала: none', () => {
    expect(summaryKindOf(null)).toBe('none');
    expect(summaryKindOf({ status: 'idle' })).toBe('none');
    expect(summaryKindOf({ status: 'failed', data: generated, error: 'model' })).toBe('none');
    expect(summaryKindOf({ status: 'completed', data: { markdown: '' } })).toBe('none');
  });
  it('собран ядром и не правлен (есть english_cache, нет summary_json): auto', () => {
    expect(summaryKindOf({ status: 'completed', data: generated })).toBe('auto');
  });
  it('правлен в редакторе (summary_json) или старый без english_cache, или собирается сейчас: keep', () => {
    expect(summaryKindOf({ status: 'completed', data: { markdown: '## Решения\n- Перенести урок', summary_json: [{ id: 'b1', type: 'paragraph', props: {}, content: [{ type: 'text', text: 'Перенести урок', styles: {} }], children: [] }] } })).toBe('keep');
    expect(summaryKindOf({ status: 'completed', data: { ...generated, summary_json: [] } })).toBe('keep');
    expect(summaryKindOf({ status: 'completed', data: { markdown: '## Решения\n- Перенести урок' } })).toBe('keep');
    expect(summaryKindOf({ status: 'processing' })).toBe('keep');
  });
});
