// Загрузка модели распознавания: Whisper (Turbo и другие размеры), GigaAM (вариант «Русский»),
// Parakeet (ручной выбор в «Другие модели»).
//
// Почему не Parakeet по умолчанию: он не принимает язык и на каждом куске речи сам решает,
// какой это язык; на фоне музыки уходит в английский и португальский. Whisper получает язык
// из настроек (по умолчанию язык системы, lib/system-language.ts). Turbo это кодировщик
// large-v3 с лёгким декодером: качество близко к large-v3, работает быстрее medium;
// q5_0 втрое меньше по размеру (547 МБ). Parakeet остаётся ручным выбором в «Дополнительно».
//
// Состояние загрузок живёт вне React (одно на приложение): уход со страницы настроек не
// обрывает ни ход загрузки, ни «Повторить». Команды и события ядра:
//  - Whisper: whisper_init, whisper_get_available_models, whisper_download_model; события
//    model-download-progress / -complete / -error;
//  - GigaAM: gigaam_init, gigaam_get_available_models, gigaam_download_model; события
//    gigaam-model-download-progress (status cancelled при отмене) / -complete / -error.
//  - Удаление скачанной модели («Удалить» в карточке): *_delete_corrupted_model, те же команды, что
//    у секции оригинала; ядро удаляет и исправную модель. Модель не данные человека (копия с
//    Hugging Face), корзины для неё нет, только подтверждение.
// Ядро complete_onboarding пишет Parakeet, поэтому saveSpeechModel() вызывать ПОСЛЕ него.
'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { listen as tauriListen } from '@tauri-apps/api/event';
import { WHISPER_TURBO_SPEC, type SpeechModelSpec } from '@/shade/lib/speech-variant';

export const DEFAULT_SPEECH_PROVIDER = WHISPER_TURBO_SPEC.provider;
export const DEFAULT_SPEECH_MODEL = WHISPER_TURBO_SPEC.model;
/** Нет событий загрузки дольше этого и 0 %: предложить «Повторить». */
export const STALL_MS = 20_000;

/** То же состояние, что ждёт ReadyStep (SpeechModelState). */
export interface DefaultSpeechModelState {
  ready: boolean;
  percent: number;
  downloadedMb: number;
  totalMb: number;
  failed: boolean;
  retrying: boolean;
}

const log = (message: string, extra?: unknown) =>
  extra === undefined ? console.info('[shade] модель распознавания:', message) : console.info('[shade] модель распознавания:', message, extra);

interface ModelStatusInfo {
  name: string;
  status: unknown;
}

/** Статус модели из списка ядра (одинаковый у Whisper и GigaAM). */
export function statusOf(models: ModelStatusInfo[], name: string): { ready: boolean; percent: number; downloading: boolean } {
  const status = models.find((m) => m.name === name)?.status;
  if (status === 'Available') return { ready: true, percent: 100, downloading: false };
  if (status && typeof status === 'object' && 'Downloading' in status) {
    const progress = (status as { Downloading: { progress: number } }).Downloading.progress;
    return { ready: false, percent: progress, downloading: true };
  }
  return { ready: false, percent: 0, downloading: false };
}

const COMMANDS = {
  whisper: {
    init: 'whisper_init',
    list: 'whisper_get_available_models',
    download: 'whisper_download_model',
    cancel: 'whisper_cancel_download',
    // Удаляет и исправную скачанную модель (статус Available), не только повреждённую
    remove: 'whisper_delete_corrupted_model',
    events: 'model-download',
  },
  gigaam: {
    init: 'gigaam_init',
    list: 'gigaam_get_available_models',
    download: 'gigaam_download_model',
    cancel: 'gigaam_cancel_download',
    // Удаляет и исправную скачанную модель (статус Available), не только повреждённую
    remove: 'gigaam_delete_corrupted_model',
    events: 'gigaam-model-download',
  },
  // Ручной выбор Parakeet в «Другие модели» (lib/speech-choice.ts); события того же вида
  parakeet: {
    init: 'parakeet_init',
    list: 'parakeet_get_available_models',
    download: 'parakeet_download_model',
    cancel: 'parakeet_cancel_download',
    // Удаляет и исправную скачанную модель (статус Available), не только повреждённую
    remove: 'parakeet_delete_corrupted_model',
    events: 'parakeet-model-download',
  },
  // Черновик живого текста (lib/live-draft.ts)
  tinyasr: {
    init: 'tinyasr_init',
    list: 'tinyasr_get_available_models',
    download: 'tinyasr_download_model',
    cancel: 'tinyasr_cancel_download',
    remove: 'tinyasr_delete_corrupted_model',
    events: 'tinyasr-model-download',
  },
} as const;

interface Entry {
  ready: boolean;
  percent: number;
  error: boolean;
  active: boolean;
  retrying: boolean;
  checked: boolean;
  lastEventAt: number;
}

const blank = (): Entry => ({ ready: false, percent: 0, error: false, active: false, retrying: false, checked: false, lastEventAt: 0 });

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
type Listen = <T>(event: string, handler: (event: { payload: T }) => void) => Promise<() => void>;
/** Ядро; тесты подставляют своё (setSpeechBackendForTest). */
let backend: { invoke: Invoke; listen: Listen } = { invoke: tauriInvoke as Invoke, listen: tauriListen as unknown as Listen };
const invoke: Invoke = (cmd, args) => backend.invoke(cmd, args);
const listen: Listen = (event, handler) => backend.listen(event, handler);

const entries = new Map<string, Entry>();
const subscribers = new Set<() => void>();
let listening = false;

function entry(model: string): Entry {
  let e = entries.get(model);
  if (!e) {
    e = blank();
    entries.set(model, e);
  }
  return e;
}

function update(model: string, patch: Partial<Entry>) {
  entries.set(model, { ...entry(model), ...patch });
  subscribers.forEach((fn) => fn());
}

function touch(): Partial<Entry> {
  return { lastEventAt: Date.now() };
}

/** Слушатели событий ядра ставятся один раз на приложение. */
function ensureListening() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  for (const engine of ['whisper', 'gigaam', 'parakeet', 'tinyasr'] as const) {
    const prefix = COMMANDS[engine].events;
    void listen<{ modelName: string; progress: number; status?: string }>(`${prefix}-progress`, (event) => {
      const { modelName, progress, status } = event.payload;
      if (status === 'cancelled') {
        // Отменили сами (cancelSpeechModel): не ошибка; отменил кто-то другой: предложить «Повторить»
        update(modelName, { ...touch(), error: entry(modelName).active });
        return;
      }
      update(modelName, { ...touch(), error: false, percent: progress, active: true });
    }).catch((error) => log('нет событий загрузки', error));
    void listen<{ modelName: string }>(`${prefix}-complete`, (event) => {
      log(`${event.payload.modelName} скачана`);
      update(event.payload.modelName, { ...touch(), ready: true, percent: 100, error: false });
    }).catch(() => undefined);
    void listen<{ modelName: string; error: string }>(`${prefix}-error`, (event) => {
      log(`${event.payload.modelName}: ошибка загрузки`, event.payload.error);
      update(event.payload.modelName, { ...touch(), error: true });
    }).catch(() => undefined);
  }
}

function download(spec: SpeechModelSpec) {
  update(spec.model, { active: true, error: false, lastEventAt: Date.now() });
  // Команда ждёт конца загрузки: не ждём её, ход загрузки приходит событиями
  invoke(COMMANDS[spec.engine].download, { modelName: spec.model }).catch((err) => {
    // «уже качается» не ошибка; остальное ядро дублирует событием *-download-error
    if (String(err).toLowerCase().includes('already')) return;
    log(`${spec.model}: загрузка не началась`, err);
    update(spec.model, { error: true });
  });
}

/** Проверить, скачана ли модель (без загрузки). Ошибка ядра: не скачана, причина в журнале. */
export async function checkSpeechModel(spec: SpeechModelSpec): Promise<boolean> {
  ensureListening();
  try {
    await invoke(COMMANDS[spec.engine].init);
    const current = statusOf(await invoke<ModelStatusInfo[]>(COMMANDS[spec.engine].list), spec.model);
    // Событие «скачана» в этом запуске главнее списка, если список ещё не обновился
    const ready = current.ready || entry(spec.model).ready;
    update(spec.model, { checked: true, ready, percent: ready ? 100 : current.percent, active: current.downloading || entry(spec.model).active });
    return ready;
  } catch (err) {
    log(`${spec.model}: не удалось проверить`, err);
    update(spec.model, { checked: true });
    return false;
  }
}

/**
 * Начать загрузку, если модели нет и она не качается. Идемпотентно: повторный вызов (второй
 * вход в настройки, повтор первого запуска) новую загрузку не начинает.
 */
export async function ensureSpeechModel(spec: SpeechModelSpec): Promise<void> {
  ensureListening();
  const e = entry(spec.model);
  if (e.ready || (e.active && !e.error)) return;
  try {
    await invoke(COMMANDS[spec.engine].init);
    const current = statusOf(await invoke<ModelStatusInfo[]>(COMMANDS[spec.engine].list), spec.model);
    update(spec.model, { checked: true, percent: current.percent });
    if (current.ready) {
      log(`${spec.model} уже скачана`);
      update(spec.model, { ready: true, percent: 100 });
      return;
    }
    if (current.downloading) {
      log(`${spec.model} уже качается`);
      update(spec.model, { active: true, lastEventAt: Date.now() });
      return;
    }
    log(`загрузка ${spec.model}: старт`);
    download(spec);
  } catch (err) {
    log(`${spec.model}: не удалось проверить модели`, err);
    update(spec.model, { error: true, active: true });
  }
}

/**
 * Скачать модель и дождаться её без интерфейса (переход на Whisper Turbo после записи, где
 * английский услышан). `true`: скачана; `false`: ошибка загрузки (нет сети) или нет событий
 * `STALL_MS` на 0 %. Модель уже скачана: сразу `true`.
 */
export async function obtainSpeechModel(spec: SpeechModelSpec, clock: { now(): number } = Date): Promise<boolean> {
  if (entry(spec.model).error) update(spec.model, { error: false, active: false });
  await ensureSpeechModel(spec);
  return new Promise<boolean>((resolve) => {
    let done = false;
    const finish = (value: boolean) => {
      if (done) return;
      done = true;
      subscribers.delete(check);
      if (timer !== undefined) clearInterval(timer);
      resolve(value);
    };
    const check = () => {
      const e = entry(spec.model);
      if (e.ready) finish(true);
      else if (e.error) finish(false);
      else if (clock.now() - e.lastEventAt > STALL_MS && e.percent === 0) {
        log(`${spec.model}: нет событий ${STALL_MS} мс`);
        update(spec.model, { error: true });
      }
    };
    subscribers.add(check);
    const timer: ReturnType<typeof setInterval> | undefined = typeof setInterval === 'function' ? setInterval(check, 1000) : undefined;
    check();
  });
}

export function retrySpeechModel(spec: SpeechModelSpec) {
  update(spec.model, { retrying: true, error: false, lastEventAt: Date.now() });
  if (!entry(spec.model).checked) {
    void ensureSpeechModel(spec).finally(() => update(spec.model, { retrying: false }));
    return;
  }
  download(spec);
  // Ответ команды придёт только в конце загрузки: кнопку отпускаем сразу
  window.setTimeout(() => update(spec.model, { retrying: false }), 1000);
}

/**
 * Остановить загрузку, которая больше не нужна (на первом запуске выбрали другой вариант).
 * Скачанная часть остаётся на диске: при повторном выборе загрузка продолжится с места.
 * Отказ ядра только в журнал: лишняя загрузка не мешает работе.
 */
export function cancelSpeechModel(spec: SpeechModelSpec) {
  const e = entry(spec.model);
  if (e.ready || !e.active) return;
  update(spec.model, { active: false, error: false });
  invoke(COMMANDS[spec.engine].cancel, { modelName: spec.model }).catch((err) => log(`${spec.model}: отмена не удалась`, err));
}

/** Качается прямо сейчас (без ошибки): второй раз про загрузку не спрашиваем. */
export function isDownloading(spec: SpeechModelSpec): boolean {
  const e = entry(spec.model);
  return e.active && !e.error && !e.ready;
}

function subscribe(fn: () => void) {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

/** Состояние загрузки модели для экрана; `stalled`: событий нет STALL_MS при 0 %. */
export function useSpeechModel(spec: SpeechModelSpec) {
  const snapshot = useSyncExternalStore(
    subscribe,
    () => entries.get(spec.model) ?? EMPTY,
    () => EMPTY,
  );
  useEffect(() => ensureListening(), []);

  // Загрузка не пошла: через STALL_MS без событий и на 0 % предложить «Повторить»
  useEffect(() => {
    if (!snapshot.active || snapshot.ready || snapshot.error) return;
    const timer = window.setInterval(() => {
      const e = entry(spec.model);
      if (Date.now() - e.lastEventAt > STALL_MS && e.percent === 0 && !e.error) {
        log(`${spec.model}: нет событий ${STALL_MS} мс`);
        update(spec.model, { error: true });
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [snapshot.active, snapshot.ready, snapshot.error, spec.model]);

  const start = useCallback(() => ensureSpeechModel(spec), [spec]);
  const retry = useCallback(() => retrySpeechModel(spec), [spec]);

  const percent = snapshot.ready ? 100 : snapshot.percent;
  const state: DefaultSpeechModelState = {
    ready: snapshot.ready,
    percent,
    downloadedMb: (percent * spec.mb) / 100,
    totalMb: spec.mb,
    failed: !snapshot.ready && snapshot.error,
    retrying: snapshot.retrying,
  };
  return { state, start, retry, active: snapshot.active, checked: snapshot.checked };
}

const EMPTY: Entry = blank();

/**
 * Записать движок и модель распознавания. Вызывать после complete_onboarding: он сам пишет
 * Parakeet. Ошибку не скрываем, вызывающий решает, что показать.
 */
export async function saveSpeechModel(spec: { provider: string; model: string }): Promise<void> {
  await invoke('api_save_transcript_config', { provider: spec.provider, model: spec.model, apiKey: null });
  log(`выбрана ${spec.model} (${spec.provider})`);
}

/**
 * Удалить скачанную модель с диска (подтверждение спрашивает вызывающий). Ошибку ядра не скрываем:
 * вызывающий показывает её, модель остаётся скачанной.
 */
export async function deleteSpeechModel(spec: SpeechModelSpec): Promise<void> {
  ensureListening();
  await invoke(COMMANDS[spec.engine].init);
  await invoke(COMMANDS[spec.engine].remove, { modelName: spec.model });
  update(spec.model, { ready: false, percent: 0, active: false, error: false, retrying: false, checked: true });
  log(`${spec.model} удалена`);
}

/** Только для тестов: забыть состояние загрузок. */
export function resetSpeechModelsForTest() {
  entries.clear();
}

/** Только для тестов: состояние загрузки модели. */
export function peekSpeechModelForTest(model: string) {
  return { ...entry(model) };
}

/** Только для тестов: подставить ядро (команды и события). */
export function setSpeechBackendForTest(next: { invoke: Invoke; listen: Listen }) {
  backend = next;
  listening = false;
}
