// Исполнение «Чем делать итоги» (правила в summary-setup.ts). Команды и порядок те же, что у
// секции оригинала (SummaryModelSettings.handleSaveModelConfig и ModelSettingsModal.handleSave):
// свой сервер - сначала `api_save_custom_openai_config`; затем `api_save_model_config`; память
// модели по способу `providerModelMap` (localStorage оригинала, формат тот же); событие
// `model-config-updated` (его слушает ConfigContext и страница встречи).
//
// Отказ ядра: ошибка уходит вызывающему, сохранённый выбор не меняется, экран пишет «Не сохранилось».
import { savePayload, type SummaryDraft } from './summary-setup';

const MAP_KEY = 'providerModelMap';

export interface SaveDeps {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  emit: (event: string, payload: unknown) => Promise<void>;
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
}

/** Последняя выбранная модель у каждого способа; битое значение - пусто. */
export function readModelMap(storage: Pick<Storage, 'getItem'> | null): Record<string, string> {
  try {
    const raw = JSON.parse(storage?.getItem(MAP_KEY) ?? '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** Записать готовый выбор в ядро. Возвращает то, что ушло в `api_save_model_config`. */
export async function saveSummarySetup(d: SummaryDraft, whisperModel: string, deps: SaveDeps) {
  const { config, customArgs } = savePayload(d, whisperModel);
  if (customArgs) await deps.invoke('api_save_custom_openai_config', customArgs);
  await deps.invoke('api_save_model_config', config);

  if (config.model && deps.storage) {
    const map = readModelMap(deps.storage);
    map[config.provider] = config.model;
    try {
      deps.storage.setItem(MAP_KEY, JSON.stringify(map));
    } catch {
      /* память модели по способу не критична */
    }
  }
  // Как у оригинала: для своего сервера в событии его поля, иначе ConfigContext потеряет их до перезапуска
  const event = customArgs
    ? {
        ...config,
        customOpenAIEndpoint: customArgs.endpoint,
        customOpenAIModel: customArgs.model,
        customOpenAIApiKey: customArgs.apiKey,
        maxTokens: customArgs.maxTokens,
        temperature: customArgs.temperature,
        topP: customArgs.topP,
      }
    : config;
  try {
    await deps.emit('model-config-updated', event);
  } catch {
    /* в ядро записано; другие экраны подхватят при следующем чтении */
  }
  return config;
}
