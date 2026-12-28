'use client';

// Настройки → Итоги (чистка настроек 04.12.2026): «Чем делать итоги» и «Язык итогов». Свой экран
// вместо секции оригинала (SummaryModelSettings + ModelSettingsModal + BuiltInModelManager) поверх тех
// же команд ядра. Правила: lib/summary-setup.ts, запись: lib/summary-setup-app.ts.
//
// Сохраняется сразу и только полный выбор (облаку нужен ключ, своему серверу адрес и модель). Пока
// выбор неполный, подпись говорит, кто делает итоги сейчас и чего не хватает. Отказ ядра: прежний
// выбор остаётся, подпись «Не сохранилось: …». Убрано по таблице PR #79: кнопка «Сохранить»,
// «Итоги автоматически» (Shade их не читает), закрепление пяти языков, тонкие настройки своего
// сервера (их значения сохраняются как были), скачивание и удаление моделей Ollama (это делает Ollama).

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { Trash } from '@phosphor-icons/react';
import { useConfig } from '@/contexts/ConfigContext';
import { LANGUAGE_OPTIONS } from '@/lib/summary-languages';
import { readPinnedSummaryLanguageDefault, writePinnedSummaryLanguageDefault } from '@/lib/summary-language-preferences';
import { Button } from '@/shade/components/ui/button';
import { Skeleton } from '@/shade/components/ui/skeleton';
import { ChoiceRow, FIELD, Row, Section, SelectField } from '@/shade/components/settings/kit';
import { DeleteModelDialog, languageName } from '@/shade/components/SpeechChoice';
import { useLang } from '@/shade/lib/lang';
import { modelSize } from '@/shade/lib/model-size';
import {
  bestFirst,
  builtinSide,
  builtinTitle,
  draftStatus,
  EMPTY_CUSTOM,
  isProvider,
  modelsFor,
  needsKey,
  pickModel,
  PROVIDERS,
  sameAsSaved,
  type BuiltinStatus,
  type CustomServer,
  type DraftStatus,
  type Provider,
  type SavedSummary,
  type SummaryDraft,
} from '@/shade/lib/summary-setup';
import { readModelMap, saveSummarySetup } from '@/shade/lib/summary-setup-app';
import { t, tf, type StringKey } from '@/shade/strings';

const log = (message: string, extra?: unknown) => console.info('[shade] итоги:', message, extra ?? '');

interface BuiltinModel {
  name: string;
  display_name: string;
  status: { type: BuiltinStatus; progress?: number };
  size_mb: number;
  description: string;
}

/** Описания встроенных моделей своими словами; незнакомая - описание ядра. */
const BUILTIN_ABOUT: Record<string, StringKey> = {
  'gemma3:1b': 'summaryGemma1About',
  'gemma3:4b': 'summaryGemma4About',
  'qwen3.5:2b': 'summaryQwen2About',
  'qwen3.5:4b': 'summaryQwen4About',
};

const NEED: Record<Exclude<DraftStatus, 'ready'>, StringKey> = {
  needKey: 'summaryNeedKey',
  needModel: 'summaryNeedModel',
  needEndpoint: 'summaryNeedEndpoint',
  badEndpoint: 'summaryBadEndpoint',
};

export function providerName(p: Provider): string {
  if (p === 'builtin-ai') return t('summaryProviderBuiltin');
  if (p === 'custom-openai') return t('summaryProviderCustom');
  return { ollama: 'Ollama', claude: 'Claude', openai: 'OpenAI', groq: 'Groq', openrouter: 'OpenRouter' }[p];
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** Подпись «Чем делать итоги»: куда уходит текст, а при неполном выборе - кто делает итоги сейчас. */
function providerHint(d: SummaryDraft, saved: SavedSummary | null): string {
  const status = draftStatus(d);
  if (status !== 'ready') {
    const need = t(NEED[status]);
    return saved ? tf('summaryHintPending', { name: providerName(saved.provider), need }) : tf('summaryHintUnset', { need });
  }
  if (d.provider === 'builtin-ai') return t('summaryHintBuiltin');
  if (d.provider === 'ollama') return d.ollamaEndpoint.trim() ? tf('summaryHintOllamaRemote', { host: hostOf(d.ollamaEndpoint) }) : t('summaryHintOllama');
  if (d.provider === 'custom-openai') return tf('summaryHintServer', { host: hostOf(d.custom.endpoint) });
  return tf('summaryHintCloud', { name: providerName(d.provider) });
}

/** Поле, которое записывается при выходе из него или по Enter, а не на каждый знак. */
function CommitInput({ value, onCommit, label, type = 'text', placeholder }: { value: string; onCommit: (v: string) => void; label: string; type?: string; placeholder?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => text !== value && onCommit(text);
  return (
    <input
      className={FIELD}
      aria-label={label}
      type={type}
      value={text}
      placeholder={placeholder}
      autoComplete="off"
      spellCheck={false}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
    />
  );
}

/** Встроенные модели строками, лучшая сверху: выбрать можно скачанную; справа «Скачать», «Отмена» или «Удалить». */
function BuiltinList({ selected, onSelect }: { selected: string; onSelect: (name: string) => void }) {
  useLang();
  const [models, setModels] = useState<BuiltinModel[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [progress, setProgress] = useState<Record<string, number>>({});
  const [errors, setErrors] = useState<Record<string, boolean>>({});
  const [deleting, setDeleting] = useState<BuiltinModel | null>(null);
  // Что советует ядро этому Mac по объёму памяти; не ответило - без метки
  const [recommended, setRecommended] = useState<string | null>(null);
  useEffect(() => {
    invoke<string>('builtin_ai_get_recommended_model').then(setRecommended, (e) => log('рекомендация не пришла', e));
  }, []);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  const refresh = useCallback(async () => {
    try {
      const list = await invoke<BuiltinModel[]>('builtin_ai_list_models');
      setModels(bestFirst(list));
      setFailed(null);
      // Как у оригинала: модель не выбрана, а скачанная есть - берём её
      if (!selectedRef.current) {
        const first = list.find((m) => m.status.type === 'available');
        if (first) onSelectRef.current(first.name);
      }
    } catch (error) {
      log('список встроенных не пришёл', error);
      setFailed(String(error));
    }
  }, []);

  useEffect(() => {
    void refresh();
    let unlisten: (() => void) | undefined;
    let alive = true;
    void listen<{ model: string; progress?: number; status?: string }>('builtin-ai-download-progress', ({ payload }) => {
      const { model, status } = payload;
      if (status === 'downloading') setProgress((p) => ({ ...p, [model]: payload.progress ?? 0 }));
      if (status === 'completed' || status === 'cancelled' || status === 'error') {
        setProgress(({ [model]: _, ...rest }) => rest);
        setErrors((e) => ({ ...e, [model]: status === 'error' }));
        void refresh();
      }
    }).then((fn) => (alive ? (unlisten = fn) : fn()));
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [refresh]);

  if (failed) return <p className="py-2 text-sm font-medium text-foreground">{tf('summaryModelsFailed', { error: failed })}</p>;
  if (!models) return <Skeleton className="my-2 h-16 w-full rounded-nested" />;

  const download = async (name: string) => {
    setErrors((e) => ({ ...e, [name]: false }));
    setProgress((p) => ({ ...p, [name]: 0 }));
    try {
      await invoke('builtin_ai_download_model', { modelName: name });
    } catch (error) {
      log(`${name}: не скачалась`, error);
      setProgress(({ [name]: _, ...rest }) => rest);
      setErrors((e) => ({ ...e, [name]: true }));
    }
  };

  return (
    <div role="radiogroup" aria-label={t('summaryModelRow')} className="-mx-3 flex flex-col">
      {models.map((m) => {
        const downloading = m.name in progress || m.status.type === 'downloading';
        const status: BuiltinStatus = downloading ? 'downloading' : m.status.type;
        const side = builtinSide(status, selected === m.name);
        const about = BUILTIN_ABOUT[m.name] ? t(BUILTIN_ABOUT[m.name]) : m.description;
        let action: ReactNode = null;
        if (side === 'download') {
          action = (
            <Button variant="ghost" size="sm" className="hover:bg-input" onClick={() => void download(m.name)}>
              {t('summaryDownload')} · {modelSize(m.size_mb)}
            </Button>
          );
        } else if (side === 'cancel') {
          action = (
            <Button variant="ghost" size="sm" className="hover:bg-input" onClick={() => void invoke('builtin_ai_cancel_download', { modelName: m.name }).catch((e) => log('отмена не прошла', e))}>
              {t('cancel')}
            </Button>
          );
        } else if (side === 'delete') {
          action = (
            <Button variant="ghost" size="sm" className="hover:bg-input" aria-label={tf('modelDeleteLabel', { name: builtinTitle(m.display_name) })} onClick={() => setDeleting(m)}>
              <Trash />
              {t('delete')}
            </Button>
          );
        }
        return (
          <ChoiceRow
            key={m.name}
            checked={selected === m.name}
            disabled={status !== 'available'}
            onSelect={() => onSelect(m.name)}
            title={builtinTitle(m.display_name)}
            badge={m.name === recommended ? t('modelBadge') : undefined}
            about={about}
            status={
              downloading ? (
                <span className="mt-1 block text-sm font-medium text-foreground">{tf('summaryDownloading', { p: Math.round(progress[m.name] ?? m.status.progress ?? 0) })}</span>
              ) : errors[m.name] || status === 'error' || status === 'corrupted' ? (
                <span className="mt-1 block text-sm font-medium text-foreground">{t('summaryDownloadFailed')}</span>
              ) : undefined
            }
            side={action}
          />
        );
      })}
      {deleting && (
        <DeleteModelDialog
          name={builtinTitle(deleting.display_name)}
          mb={deleting.size_mb}
          onDelete={async () => {
            await invoke('builtin_ai_delete_model', { modelName: deleting.name });
            await refresh();
          }}
          onClose={() => setDeleting(null)}
        />
      )}
    </div>
  );
}

/** Модели Ollama строками (имя и размер). Ollama не отвечает - причина и «Скачать Ollama». */
function OllamaList({ endpoint, selected, onSelect }: { endpoint: string; selected: string; onSelect: (name: string) => void }) {
  useLang();
  const [models, setModels] = useState<{ name: string; size: string }[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    setModels(null);
    setFailed(false);
    invoke<{ name: string; size: string }[]>('get_ollama_models', { endpoint: endpoint.trim() || null })
      .then((list) => alive && setModels(list))
      .catch((error) => {
        log('Ollama не ответила', error);
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [endpoint]);
  if (failed) {
    return (
      <Row title={t('summaryOllamaMissing')}>
        <Button variant="outline" onClick={() => void invoke('open_external_url', { url: 'https://ollama.com/download' }).catch((e) => log('ссылка не открылась', e))}>
          {t('summaryOllamaInstall')}
        </Button>
      </Row>
    );
  }
  if (!models) return <Skeleton className="my-2 h-16 w-full rounded-nested" />;
  if (!models.length) return <p className="py-2 text-sm text-muted-foreground">{t('summaryOllamaEmpty')}</p>;
  return (
    <div role="radiogroup" aria-label={t('summaryModelRow')} className="-mx-3 flex flex-col">
      {models.map((m) => (
        <ChoiceRow key={m.name} checked={selected === m.name} onSelect={() => onSelect(m.name)} title={m.name} about={m.size} />
      ))}
    </div>
  );
}

/** Модель облака: список ядра по ключу (OpenRouter без ключа), без него запасной. */
function CloudModel({ provider, apiKey, value, onChange }: { provider: Provider; apiKey: string; value: string; onChange: (m: string) => void }) {
  useLang();
  const [fetched, setFetched] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setFetched(null);
    setError(null);
    const key = apiKey.trim();
    const request: Promise<{ id: string }[]> | null =
      provider === 'openrouter'
        ? invoke('get_openrouter_models')
        : !key
          ? null
          : provider === 'openai'
            ? invoke('get_openai_models', { apiKey: key })
            : provider === 'claude'
              ? invoke('get_anthropic_models', { apiKey: key })
              : invoke('get_groq_models', { apiKey: key });
    request
      ?.then((list) => alive && setFetched(list.map((m) => m.id)))
      .catch((err) => {
        log(`${provider}: список моделей не пришёл`, err);
        if (alive) setError(String(err));
      });
    return () => {
      alive = false;
    };
  }, [provider, apiKey]);
  const list = modelsFor(provider, fetched);
  const options = value && !list.includes(value) ? [value, ...list] : list;
  return (
    <Row title={t('summaryModelRow')} hint={error && !FALLBACK_OK(provider) ? tf('summaryModelsFailed', { error }) : undefined}>
      <SelectField aria-label={t('summaryModelRow')} value={value} onChange={(e) => onChange(e.target.value)} disabled={!options.length}>
        {!value && <option value="">{t('summaryNeedModel')}</option>}
        {options.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </SelectField>
    </Row>
  );
}
/** У OpenAI, Claude и Groq при отказе списка есть запасной, ошибку не показываем. */
const FALLBACK_OK = (p: Provider) => p !== 'openrouter';

/** Язык итогов: «Авто» или закреплённый язык новых встреч (ключ оригинала summaryLanguageDefault). */
function SummaryLanguageRow() {
  useLang();
  const [value, setValue] = useState<string>(() => readPinnedSummaryLanguageDefault() ?? '');
  const codes = useMemo(() => LANGUAGE_OPTIONS.map((o) => o.code), []);
  return (
    <Row title={t('summaryLangRow')} hint={t('summaryLangHint')}>
      <SelectField
        aria-label={t('summaryLangRow')}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          writePinnedSummaryLanguageDefault(e.target.value || null);
        }}
      >
        <option value="">{t('modelAuto')}</option>
        {value && !codes.includes(value) && <option value={value}>{languageName(value)}</option>}
        {codes.map((c) => (
          <option key={c} value={c}>
            {languageName(c)}
          </option>
        ))}
      </SelectField>
    </Row>
  );
}

export function SummaryTab() {
  useLang();
  const { providerApiKeys, updateProviderApiKey } = useConfig();
  const [saved, setSaved] = useState<SavedSummary | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState<SummaryDraft | null>(null);
  const [savedCustom, setSavedCustom] = useState<CustomServer>(EMPTY_CUSTOM);
  const [saveError, setSaveError] = useState<string | null>(null);
  const keyOf = useCallback((p: Provider) => (needsKey(p) ? (providerApiKeys as Record<string, string | null>)[p] ?? '' : ''), [providerApiKeys]);

  // Что сохранено в ядре и свой сервер
  useEffect(() => {
    let alive = true;
    void (async () => {
      let base: SavedSummary | null = null;
      try {
        const raw = await invoke<Partial<SavedSummary> & { provider?: string } | null>('api_get_model_config');
        if (raw && isProvider(raw.provider)) {
          base = { provider: raw.provider, model: raw.model ?? '', whisperModel: raw.whisperModel ?? 'large-v3', ollamaEndpoint: raw.ollamaEndpoint ?? null };
        }
      } catch (error) {
        log('выбор не прочитался', error);
      }
      let custom = EMPTY_CUSTOM;
      try {
        const c = await invoke<Partial<CustomServer> | null>('api_get_custom_openai_config');
        if (c) custom = { ...EMPTY_CUSTOM, ...Object.fromEntries(Object.entries(c).filter(([, v]) => v !== null && v !== undefined)) } as CustomServer;
      } catch (error) {
        log('свой сервер не прочитался', error);
      }
      if (!alive) return;
      setSaved(base);
      setSavedCustom(custom);
      setDraft({
        provider: base?.provider ?? 'builtin-ai',
        model: base?.model ?? '',
        apiKey: '',
        ollamaEndpoint: base?.ollamaEndpoint ?? '',
        custom,
      });
      setLoaded(true);
    })();
    return () => {
      alive = false;
    };
  }, []);

  // Ключ облака из ConfigContext (ядро хранит у каждого облака свой), пока человек не ввёл другой
  useEffect(() => {
    setDraft((d) => (d && needsKey(d.provider) && !d.apiKey ? { ...d, apiKey: keyOf(d.provider) } : d));
  }, [keyOf, draft?.provider]);

  const commit = useCallback(
    async (next: SummaryDraft, force = false) => {
      setDraft(next);
      setSaveError(null);
      if (draftStatus(next) !== 'ready') return;
      const keyChanged = needsKey(next.provider) && next.apiKey.trim() !== keyOf(next.provider);
      const customChanged = next.provider === 'custom-openai' && JSON.stringify(next.custom) !== JSON.stringify(savedCustom);
      if (!force && !keyChanged && !customChanged && sameAsSaved(next, saved)) return;
      try {
        const config = await saveSummarySetup(next, saved?.whisperModel ?? 'large-v3', {
          invoke: (cmd, args) => invoke(cmd, args),
          emit: (event, payload) => emit(event, payload),
          storage: typeof window === 'undefined' ? null : window.localStorage,
        });
        setSaved({ provider: next.provider, model: config.model, whisperModel: config.whisperModel, ollamaEndpoint: config.ollamaEndpoint });
        if (next.provider === 'custom-openai') setSavedCustom(next.custom);
        if (config.apiKey) updateProviderApiKey(next.provider, config.apiKey);
        log(`записано: ${next.provider} / ${config.model}`);
      } catch (error) {
        log('не записалось', error);
        setSaveError(String(error));
      }
    },
    [keyOf, saved, savedCustom, updateProviderApiKey],
  );

  if (!loaded || !draft) {
    return (
      <Section title={t('settingsSummary')}>
        <Skeleton className="my-3 h-12 w-full rounded-full" />
      </Section>
    );
  }

  const changeProvider = (provider: Provider) => {
    const remembered = readModelMap(typeof window === 'undefined' ? null : window.localStorage);
    const model = provider === saved?.provider ? saved.model : pickModel(provider, modelsFor(provider, null), remembered);
    void commit({ ...draft, provider, model, apiKey: keyOf(provider) });
  };

  const set = (patch: Partial<SummaryDraft>) => void commit({ ...draft, ...patch });
  const setCustom = (patch: Partial<CustomServer>) => void commit({ ...draft, custom: { ...draft.custom, ...patch } });

  return (
    <Section title={t('settingsSummary')}>
      <Row
        title={t('summaryProviderRow')}
        hint={saveError ? tf('settingsSaveFailed', { error: saveError }) : providerHint(draft, saved)}
        hintLive
      >
        <SelectField aria-label={t('summaryProviderRow')} value={draft.provider} onChange={(e) => changeProvider(e.target.value as Provider)}>
          {PROVIDERS.map((p) => (
            <option key={p} value={p}>
              {providerName(p)}
            </option>
          ))}
        </SelectField>
      </Row>

      {draft.provider === 'builtin-ai' && <BuiltinList selected={draft.model} onSelect={(model) => set({ model })} />}

      {draft.provider === 'ollama' && (
        <>
          <Row title={t('summaryOllamaRow')} hint={t('summaryOllamaHint')}>
            <CommitInput label={t('summaryOllamaRow')} value={draft.ollamaEndpoint} placeholder="http://localhost:11434" onCommit={(ollamaEndpoint) => set({ ollamaEndpoint })} />
          </Row>
          <OllamaList endpoint={draft.ollamaEndpoint} selected={draft.model} onSelect={(model) => set({ model })} />
        </>
      )}

      {needsKey(draft.provider) && (
        <>
          <Row title={t('summaryKeyRow')} hint={t('summaryKeyHint')}>
            <CommitInput label={t('summaryKeyRow')} type="password" value={draft.apiKey} placeholder={t('summaryKeyPlaceholder')} onCommit={(apiKey) => set({ apiKey })} />
          </Row>
          <CloudModel provider={draft.provider} apiKey={draft.apiKey} value={draft.model} onChange={(model) => set({ model })} />
        </>
      )}

      {draft.provider === 'custom-openai' && (
        <>
          <Row title={t('summaryServerRow')} hint={t('summaryServerHint')}>
            <CommitInput label={t('summaryServerRow')} value={draft.custom.endpoint} placeholder="http://localhost:8000/v1" onCommit={(endpoint) => setCustom({ endpoint })} />
          </Row>
          <Row title={t('summaryServerModelRow')}>
            <CommitInput label={t('summaryServerModelRow')} value={draft.custom.model} onCommit={(model) => setCustom({ model })} />
          </Row>
          <Row title={t('summaryKeyRow')} hint={t('summaryServerKeyHint')}>
            <CommitInput label={t('summaryKeyRow')} type="password" value={draft.custom.apiKey} onCommit={(apiKey) => setCustom({ apiKey })} />
          </Row>
        </>
      )}

      <SummaryLanguageRow />
    </Section>
  );
}
