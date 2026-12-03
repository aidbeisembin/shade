import { describe, expect, it } from 'bun:test';
import { translate } from './legacy-i18n';

// Описания моделей Whisper в «Дополнительно» были английскими в русском интерфейсе
describe('модели Whisper в «Дополнительно» по-русски', () => {
  it('подпись «скорость • особенность» со сжатием и без', () => {
    expect(translate('Moderate speed • Best accuracy with speed, optimized')).toBe('Средняя скорость • высокая точность и скорость, сжатая');
    expect(translate('Slower processing • Most accurate')).toBe('Медленнее • самая точная');
    expect(translate('Real time • Fastest option, ultra fast')).toBe('В реальном времени • самая быстрая, очень быстрая');
  });
  it('незнакомая подпись остаётся как есть, а не переводится наполовину', () => {
    expect(translate('Real time • Something new')).toBeNull();
  });
  it('точность и скорость отдельными узлами текста', () => {
    expect(translate('High')).toBe('Высокая');
    expect(translate(' accuracy')).toBe('точность');
    expect(translate('Medium')).toBe('Средняя');
    expect(translate('processing')).toBe('скорость');
  });
  it('описания моделей', () => {
    expect(translate('Quantized large turbo model, best balance.')).toBe('Сжатая large turbo, лучший баланс');
    expect(translate('Best accuracy with improved speed.')).toBe('Высокая точность и скорость');
  });
});
