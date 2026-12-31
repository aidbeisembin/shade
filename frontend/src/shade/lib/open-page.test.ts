import { describe, expect, it } from 'bun:test';
import { isInnerPage } from './open-page';

describe('переход во время записи: какие адреса убирают экран записи', () => {
  it('настройки и встреча убирают, список и запись нет', () => {
    expect(isInnerPage('/?view=settings&tab=transcription')).toBe(true);
    expect(isInnerPage('/?view=settings')).toBe(true);
    expect(isInnerPage('/?id=m1')).toBe(true);
    expect(isInnerPage('/')).toBe(false);
    expect(isInnerPage('/?mock=full')).toBe(false);
  });
});
