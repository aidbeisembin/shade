import { describe, expect, it } from 'bun:test';
import { classifyFailure, initialVariant, isBusy, missingModelName, nextPhase, rerecSpec, rerecTarget, type RerecPhase } from './rerecognize';

describe('«Распознать заново»: отказы и их слова', () => {
  it('модель Whisper или GigaAM не скачана: понятная фаза и имя модели', () => {
    const msg = 'model-missing:large-v3-turbo-q5_0';
    expect(classifyFailure(msg)).toBe('model-missing');
    expect(missingModelName(msg, 'x')).toBe('large-v3-turbo-q5_0');
    // Так отвечает ядро для GigaAM (audio/common.rs): имя, потом причина в скобках
    const giga = 'model-missing:gigaam-v3-e2e-rnnt (GigaAM model files are damaged, download the model again.)';
    expect(classifyFailure(giga)).toBe('model-missing');
    expect(missingModelName(giga, 'x')).toBe('gigaam-v3-e2e-rnnt');
    expect(missingModelName('что-то другое', 'запасное')).toBe('запасное');
  });
  it('остановлено посередине: не ошибка, прежний текст не тронут', () => {
    expect(classifyFailure('Retranscription cancelled')).toBe('stopped');
    let phase: RerecPhase = 'confirm';
    phase = nextPhase(phase, { kind: 'start' });
    phase = nextPhase(phase, { kind: 'running' });
    expect(isBusy(phase)).toBe(true);
    phase = nextPhase(phase, { kind: 'error', message: 'Retranscription cancelled' });
    expect(phase).toBe('stopped');
    expect(isBusy(phase)).toBe(false);
  });
  it('занято, пустой результат, всё остальное', () => {
    expect(classifyFailure('Retranscription already in progress')).toBe('busy');
    expect(classifyFailure('Recording in progress, retranscription not started')).toBe('recording');
    expect(classifyFailure('No text recognized, old transcript kept')).toBe('no-text');
    expect(classifyFailure('No speech detected in audio file')).toBe('no-text');
    expect(classifyFailure('Decode task panicked: boom')).toBe('failed');
    expect(classifyFailure(undefined)).toBe('failed');
  });
  it('скачивание модели: старт, неудача возвращает к предложению скачать, готово ведёт к распознаванию', () => {
    let phase: RerecPhase = nextPhase('confirm', { kind: 'start' });
    phase = nextPhase(phase, { kind: 'error', message: 'model-missing:m' });
    expect(phase).toBe('model-missing');
    phase = nextPhase(phase, { kind: 'download' });
    expect(phase).toBe('downloading');
    expect(nextPhase(phase, { kind: 'download-failed' })).toBe('model-missing');
    expect(nextPhase(phase, { kind: 'model-ready' })).toBe('running');
  });
  it('готово: итоговая фаза done, а событие прогресса её не откатывает', () => {
    const done = nextPhase('running', { kind: 'complete' });
    expect(done).toBe('done');
    expect(nextPhase(done, { kind: 'running' })).toBe('done');
  });
});

describe('«Распознать заново»: вариант языка', () => {
  it('окно открывается с вариантом из настроек', () => {
    expect(initialVariant('gigaam', 'gigaam-v3-e2e-rnnt', 'ru')).toBe('ru');
    expect(initialVariant('localWhisper', 'large-v3-turbo-q5_0', 'ru')).toBe('ru-terms');
    expect(initialVariant('localWhisper', 'large-v3-turbo-q5_0', 'en')).toBe('en');
    expect(initialVariant('localWhisper', 'large-v3-turbo-q5_0', 'de')).toBe('other');
  });
  it('движок выбран вручную: вариант по языку встреч', () => {
    // Движок выбран вручную: по отметкам языка встреч, правило как в настройках
    expect(initialVariant('parakeet', 'parakeet-tdt-0.6b-v3-int8', 'en')).toBe('en');
    expect(initialVariant('parakeet', 'parakeet-tdt-0.6b-v3-int8', 'ru')).toBe('ru');
    expect(initialVariant('parakeet', 'parakeet-tdt-0.6b-v3-int8', 'ru-en')).toBe('ru-en');
    // Язык не из отметок: умолчание по языку интерфейса
    expect(initialVariant('parakeet', 'parakeet-tdt-0.6b-v3-int8', 'auto', 'ru')).toBe('ru');
    expect(initialVariant('parakeet', 'parakeet-tdt-0.6b-v3-int8', 'auto', 'en')).toBe('en');
  });
  it('«Русский» на английской встрече: Whisper с языком из настроек, если выбрать «Английский и другие»', () => {
    expect(rerecTarget('other', 'ru')).toEqual({ provider: 'localWhisper', model: 'large-v3-turbo-q5_0', language: 'en' });
    expect(rerecTarget('other', 'de')).toEqual({ provider: 'localWhisper', model: 'large-v3-turbo-q5_0', language: 'de' });
    expect(rerecTarget('ru', 'en')).toEqual({ provider: 'gigaam', model: 'gigaam-v3-e2e-rnnt', language: 'ru' });
    expect(rerecTarget('ru-terms', 'en')).toEqual({ provider: 'localWhisper', model: 'large-v3-turbo-q5_0', language: 'ru' });
  });
  it('«Русский и английский»: окно открывается с ним, ядро получает язык ru-en', () => {
    expect(initialVariant('localWhisper', 'large-v3-turbo-q5_0', 'ru-en')).toBe('ru-en');
    expect(rerecTarget('ru-en', 'auto')).toEqual({ provider: 'localWhisper', model: 'large-v3-turbo-q5_0', language: 'ru-en' });
    // Встречу, записанную на «Русском и английском», можно распознать «Английским и другими»
    expect(rerecTarget('other', 'ru-en').language).toBe('en');
  });
  it('полная Turbo в настройках: распознаёт ею же, q5_0 не нужна', () => {
    expect(initialVariant('localWhisper', 'large-v3-turbo', 'auto')).toBe('other');
    expect(rerecTarget('ru-terms', 'auto', 'large-v3-turbo')).toEqual({ provider: 'localWhisper', model: 'large-v3-turbo', language: 'ru' });
  });
});

describe('«Распознать заново» на «Лёгкой»', () => {
  it('выбрана TinyASR: заново распознаёт она, язык из окна', () => {
    for (const [variant, language] of [['ru', 'ru'], ['en', 'en'], ['ru-en', 'ru-en']] as const) {
      expect(rerecTarget(variant, 'ru', 'tinyasr-en-ru-uk')).toEqual({ provider: 'gigaam', model: 'tinyasr-en-ru-uk', language });
      expect(rerecSpec(variant, 'tinyasr-en-ru-uk').engine).toBe('tinyasr');
    }
  });
  it('другой язык и другие модели как раньше', () => {
    expect(rerecTarget('other', 'de', 'tinyasr-en-ru-uk').provider).toBe('localWhisper');
    expect(rerecTarget('ru', 'ru', 'large-v3-turbo-q5_0').model).toBe('gigaam-v3-e2e-rnnt');
  });
});
