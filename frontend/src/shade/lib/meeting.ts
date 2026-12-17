// Данные экрана «Встреча»: метаданные, транскрипт постранично, итоги.
// Только команды ядра, которые уже вызывает оригинальный интерфейс,
// с теми же именами и аргументами.

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { BlockNoteBlock, Transcript } from '@/types';
import { PROCESSING } from './summary-kind';
import {
  detectAndCacheSummaryLanguage,
  readCachedDetectedSummaryLanguage,
  readMeetingSummaryLanguage,
} from '@/lib/summary-language-preferences';
import { formatOffset } from './format';
import { stripSpecialTokens } from './speech';
import { pickDuration, recordedSeconds } from './recording-duration';
import { t } from '@/shade/strings';
import { classifySummaryError, fallsBackToLocal, type SummaryErrorClass } from './summary-error';
import { reportSummaryFailure } from './summary-report';
import { announceSummaryStarted, checkSummaryModel, modelQueue, SUMMARY_STARTED_EVENT } from './summary-model-app';
import { shadeToast } from './toasts';

// ---------- реплики ----------

export interface Segment {
  id: string;
  speaker: string | null;
  text: string;
  /** секунды от начала записи */
  start: number | null;
  /** конец реплики, секунды от начала записи (для склейки, `mergeSegments`) */
  end?: number | null;
  /** «стеночное» время HH:MM:SS, если нет start */
  clock: string | null;
}

// В модели данных ядра у реплики нет поля спикера. Если текст начинается
// с «Имя: », считаем это подписью спикера (так приходят транскрипты с диаризацией).
const SPEAKER_PREFIX = /^([A-ZА-ЯЁ][^:\n]{0,39}):\s+([\s\S]+)$/;

export function toSegment(t: Transcript): Segment {
  // Метки `<unk>` в старых репликах не показываем (speech.ts)
  const raw = stripSpecialTokens(t.text ?? '').trim();
  const match = raw.match(SPEAKER_PREFIX);
  // Имя: до 4 слов, каждое с заглавной буквы или число («Глеб Сомов», «Спикер 2»).
  // «Давайте договоримся: …» и «Предлагаю так: …» остаются текстом реплики.
  const parts = match ? match[1].trim().split(/\s+/) : [];
  const looksLikeName =
    match && parts.length <= 4 && !/[.!?,]/.test(match[1]) && parts.every((w) => /^[A-ZА-ЯЁ]/.test(w) || /^\d+$/.test(w));
  return {
    id: t.id,
    speaker: looksLikeName ? match![1].trim() : null,
    text: looksLikeName ? match![2].trim() : raw,
    start: typeof t.audio_start_time === 'number' ? t.audio_start_time : null,
    end: typeof t.audio_end_time === 'number' ? t.audio_end_time : null,
    clock: t.timestamp || null,
  };
}

export function segmentTime(s: Segment): string {
  return s.start != null ? formatOffset(s.start) : (s.clock ?? '');
}

export function transcriptAsText(segments: Segment[]): string {
  return segments
    .map((s) => {
      const time = segmentTime(s);
      const who = s.speaker ? `${s.speaker}: ` : '';
      return `${time ? `[${time}] ` : ''}${who}${s.text}`;
    })
    .join('\n');
}

export function transcriptAsMarkdown(title: string, segments: Segment[]): string {
  const lines = segments.map((s) => {
    const time = segmentTime(s);
    const who = s.speaker ? `**${s.speaker}:**` : '';
    const head = [time && `\`${time}\``, who].filter(Boolean).join(' ');
    return `${head ? `${head} ` : ''}${s.text}`;
  });
  return `# ${title}\n\n## ${t('transcript')}\n\n${lines.join('\n\n')}\n`;
}

// ---------- итоги ----------

function inlineText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((c) => {
      if (typeof c === 'string') return c;
      if (c && typeof c === 'object') {
        const node = c as { text?: unknown; content?: unknown; styles?: { bold?: boolean } };
        const text = typeof node.text === 'string' ? node.text : inlineText(node.content);
        return node.styles?.bold ? `**${text}**` : text;
      }
      return '';
    })
    .join('');
}

function blocksToMarkdown(blocks: BlockNoteBlock[], depth = 0): string {
  const out: string[] = [];
  const indent = '  '.repeat(depth);
  for (const b of blocks) {
    const text = inlineText(b.content);
    switch (b.type) {
      case 'heading': {
        const level = Math.min(Math.max(Number(b.props?.level) || 2, 1), 4);
        out.push(`${'#'.repeat(level)} ${text}`);
        break;
      }
      case 'bulletListItem':
        out.push(`${indent}- ${text}`);
        break;
      case 'numberedListItem':
        out.push(`${indent}1. ${text}`);
        break;
      case 'checkListItem':
        out.push(`${indent}- [${b.props?.checked ? 'x' : ' '}] ${text}`);
        break;
      default:
        if (text.trim()) out.push(`${indent}${text}`);
    }
    if (b.children?.length) out.push(blocksToMarkdown(b.children, depth + 1));
  }
  return out.join('\n');
}

// Заглушки, которые модель пишет в пустой раздел итогов: такой раздел не показываем
const PLACEHOLDER =
  /^(?:(?:в\s+этом\s+разделе|по\s+этому\s+разделу|здесь|пока)\s+)?(?:ничего(?:\s+(?:не\s+)?(?:было\s+)?(?:отмечено|обсуждалось|зафиксировано|принято|решено|назначено|выявлено|упоминалось))?|нет(?:\s+(?:данных|информации|решений|задач|пунктов|вопросов|рисков|блокеров))?|не\s+(?:указано|указаны|отмечено|отмечены|обсуждалось|обсуждались|зафиксировано|выявлено|выявлены|определено|упоминалось|упоминались|назначено|назначены|принято|приняты)|отсутству(?:ет|ют)|пока\s+нет|нет\s+данных|n\/?a|none(?:\s+(?:noted|mentioned|identified|recorded))?|not\s+(?:mentioned|discussed|specified|applicable)|no\s+(?:decisions|action\s+items|items|risks|blockers)(?:\s+(?:noted|recorded|mentioned|identified))?|tbd|[-–—]+)$/i;

function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);
}

function isPlaceholder(text: string): boolean {
  const core = text
    .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/, '') // маркер списка
    .replace(/^\s*>\s*/, '') // цитата
    .replace(/\[[ xX]\]\s*/, '') // чекбокс
    .replace(/[*_`~]/g, '') // выделение
    .replace(/[.!…]+$/, '')
    .trim();
  return core === '' || PLACEHOLDER.test(core);
}

/**
 * Убирает из итогов пустые разделы: заголовок, под которым нет ничего, кроме
 * заглушек вроде «Ничего не отмечено», «Нет», «—», или таблица только из шапки
 * и пустых строк. Раздел с непустым подразделом остаётся. Если пусто всё, null.
 */
export function pruneEmptySections(md: string): string | null {
  const lines = md
    .split('\n')
    // Раздел строкой «**Резюме** В этом разделе ничего не отмечено.»: жирная
    // подпись и заглушка в одном абзаце, без заголовка. Такая строка убирается
    .filter((line) => {
      const m = /^\s*(?:\*\*|__)([^*_]+)(?:\*\*|__)\s*:?\s+(.+)$/.exec(line);
      return !(m && isPlaceholder(m[2]));
    })
    // Строка таблицы, где осмысленна не больше одной ячейки из трёх и более
    // («Нет данных | Нет данных | Нет данных | цитата | Нет данных»): пустая
    .filter((line, i, all) => {
      if (!line.includes('|') || isTableSeparator(line) || (i + 1 < all.length && isTableSeparator(all[i + 1]))) return true;
      const cells = line.split('|').map((c) => c.trim()).filter(Boolean);
      if (cells.length < 3) return true;
      return cells.filter((c) => !isPlaceholder(c)).length > 1;
    });
  type Node = { level: number; start: number; end: number; children: Node[]; own: number[] };
  const root: Node = { level: 0, start: -1, end: lines.length, children: [], own: [] };
  const stack: Node[] = [root];
  lines.forEach((line, i) => {
    const h = /^(#{1,6})\s+\S/.exec(line);
    if (h) {
      const level = h[1].length;
      while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop()!.end = i;
      const node: Node = { level, start: i, end: lines.length, children: [], own: [] };
      stack[stack.length - 1].children.push(node);
      stack.push(node);
    } else {
      stack[stack.length - 1].own.push(i);
    }
  });

  const isSeparator = (l: string) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(l);
  const hasContent = (idx: number[]) =>
    idx.some((i) => {
      const line = lines[i];
      if (isSeparator(line)) return false;
      if (line.includes('|')) {
        // шапка таблицы (строка перед разделителем) содержанием не считается
        if (i + 1 < lines.length && isSeparator(lines[i + 1])) return false;
        return line
          .split('|')
          .map((c) => c.trim())
          .filter(Boolean)
          .some((c) => !isPlaceholder(c));
      }
      return !isPlaceholder(line);
    });

  const drop = new Set<number>();
  const empty = (node: Node): boolean => {
    const childEmpty = node.children.map(empty);
    const allChildrenEmpty = childEmpty.every(Boolean);
    const isEmpty = !hasContent(node.own) && allChildrenEmpty;
    if (isEmpty && node.level > 0) for (let i = node.start; i < node.end; i++) drop.add(i);
    return isEmpty;
  };
  empty(root);
  const kept = lines.filter((_, i) => !drop.has(i)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  // Остался только заголовок H1 без содержания: итогов фактически нет
  if (!kept || kept.split('\n').every((l) => /^#{1,6}\s/.test(l) || !l.trim())) return null;
  return kept;
}

/**
 * Приводит данные итогов из api_get_summary к Markdown.
 * Ядро хранит три формата: markdown, summary_json (блоки BlockNote) и старые секции.
 */
/**
 * Итоги для показа на странице встречи: без того, что уже есть в шапке. Срезаются
 * верхний заголовок H1, если он повторяет название встречи (модель начинает итоги
 * с названия), и строки «Дата:» и «Дата и время:» до первого раздела: дату шапка
 * берёт из записи, а модель её угадывает. Для копирования итоги остаются целыми.
 */
export function summaryForPage(md: string, title: string): string {
  const norm = (x: string) =>
    x
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/[«»"“”„'*_`.,:;!?()…-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const lines = md.split('\n');
  const firstSection = lines.findIndex((l) => /^#{2,6}\s/.test(l));
  const top = firstSection === -1 ? lines.length : firstSection;
  const out = lines.filter((line, i) => {
    if (i >= top) return true;
    const h1 = /^#\s+(.+)$/.exec(line);
    if (h1 && norm(h1[1]) === norm(title)) return false;
    if (/^\s*(\*\*|__)?(Дата( и время)?|Date( and time)?):?(\*\*|__)?:?\s/i.test(line)) return false;
    return true;
  });
  return out.join('\n').replace(/^\s*\n+/, '');
}

export function summaryToMarkdown(data: unknown): string | null {
  const md = rawSummaryToMarkdown(data);
  return md ? pruneEmptySections(md) : null;
}

function rawSummaryToMarkdown(data: unknown): string | null {
  let value = data;
  if (typeof data === 'string') {
    try {
      value = JSON.parse(data);
    } catch {
      return data.trim() ? data : null;
    }
  }
  if (!value || typeof value !== 'object') return null;
  const obj = value as Record<string, unknown>;

  if (typeof obj.markdown === 'string' && obj.markdown.trim()) return obj.markdown.trim();
  if (Array.isArray(obj.summary_json) && obj.summary_json.length) {
    const md = blocksToMarkdown(obj.summary_json as BlockNoteBlock[]).trim();
    if (md) return md;
  }

  // старый формат: { Секция: { title, blocks: [{ content }] } }
  const order = Array.isArray(obj._section_order) ? (obj._section_order as string[]) : Object.keys(obj);
  const parts: string[] = [];
  for (const key of order) {
    if (key === 'MeetingName' || key === '_section_order') continue;
    const section = obj[key] as { title?: string; blocks?: Array<{ content?: string }> } | undefined;
    const items = (section?.blocks ?? []).map((b) => b?.content?.trim()).filter(Boolean) as string[];
    if (!items.length) continue;
    parts.push(`## ${section?.title || key}\n${items.map((i) => `- ${i}`).join('\n')}`);
  }
  return parts.length ? parts.join('\n\n') : null;
}

/** Markdown → обычный текст для кнопки «Копировать». */
export function markdownToPlain(md: string): string {
  return md
    .split('\n')
    .filter((line) => !/^\s*\|?\s*:?-{3,}/.test(line)) // разделители таблиц
    .map((line) =>
      line
        .replace(/^#{1,6}\s+/, '')
        .replace(/^\s*[-*+]\s+\[( |x)\]\s+/i, (_m, c) => (c.trim() ? '✓ ' : '• '))
        .replace(/^(\s*)[-*+]\s+/, '$1• ')
        .replace(/^\s*\|(.*)\|\s*$/, (_m, row: string) => row.split('|').map((c) => c.trim()).join(' · '))
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(/__(.+?)__/g, '$1')
        .replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1$2')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'),
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------- ошибки ----------

export interface FriendlyError {
  message: string;
  raw: string;
}

/** Переводит текст ошибки ядра в понятную фразу; исходный текст остаётся в «Подробностях». */
export function friendlyError(error: unknown, fallback: string): FriendlyError {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const lower = raw.toLowerCase();
  let message = fallback;
  if (lower.includes('database is locked')) {
    message = t('errDbLocked');
  } else if (lower.includes('no rows returned') || lower.includes('model not configured') || lower.includes('not configured')) {
    message = t('errNoModel');
  } else if (lower.includes('connection refused') || lower.includes('ollama') || lower.includes('error sending request')) {
    message = t('errOllama');
  } else if (lower.includes('permission denied')) {
    message = t('errPermission');
  } else if (lower.includes('disk') || lower.includes('no space')) {
    message = t('errDisk');
  }
  return { message, raw };
}

// ---------- загрузка встречи ----------

interface MeetingMetadata {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  folder_path?: string | null;
}

interface TranscriptPage {
  transcripts: Transcript[];
  total_count: number;
  has_more: boolean;
}

interface SummaryResponse {
  status: string;
  data?: unknown;
  error?: string | null;
}

/** Отказ итогов: класс (summary-error.ts) решает текст и действие, сырая строка в «Подробностях». */
export interface SummaryFailure extends FriendlyError {
  cls: SummaryErrorClass;
}

/** Встроенная модель итогов не скачана, качается или загрузка упала: не ошибка итогов, а состояние с действием. */
export interface ModelWait {
  model: string;
  sizeMb: number;
  download: 'missing' | 'downloading' | 'failed';
  progress: number | null;
  raw?: string;
}

export type SummaryState =
  | { kind: 'loading' }
  | { kind: 'empty' }
  | { kind: 'processing' }
  | { kind: 'model'; wait: ModelWait }
  | { kind: 'ready'; markdown: string }
  | { kind: 'failed'; error: SummaryFailure };

/** Провайдер итогов из последней проверки: отличить Ollama от облака при сетевом отказе. */
let lastProvider: string | null = null;

export function summaryFailure(error: unknown, provider: string | null = lastProvider): SummaryFailure {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  return { cls: classifySummaryError(raw, { provider }), message: '', raw };
}

export type MeetingState =
  | { kind: 'loading' }
  | { kind: 'not-found' }
  | { kind: 'error'; error: FriendlyError }
  | { kind: 'ready'; meta: MeetingMetadata };

const PAGE = 200;

function summaryStateFrom(res: SummaryResponse | null): SummaryState {
  if (!res) return { kind: 'empty' };
  const status = (res.status || '').toLowerCase();
  if (PROCESSING.includes(status)) return { kind: 'processing' };
  if (status === 'completed') {
    const markdown = summaryToMarkdown(res.data);
    return markdown ? { kind: 'ready', markdown } : { kind: 'empty' };
  }
  if (status === 'failed' || status === 'error') {
    return { kind: 'failed', error: summaryFailure(res.error) };
  }
  // idle, cancelled и всё незнакомое: итогов нет
  const markdown = summaryToMarkdown(res.data);
  return markdown ? { kind: 'ready', markdown } : { kind: 'empty' };
}

function isNotFound(error: unknown) {
  return String(error).toLowerCase().includes('not found');
}

/** Весь текст встречи из ядра страницами (без открытой страницы встречи). */
export async function loadAllSegments(meetingId: string): Promise<Segment[]> {
  const all: Transcript[] = [];
  let from = 0;
  for (;;) {
    const page = await invoke<TranscriptPage>('api_get_meeting_transcripts', { meetingId, limit: 1000, offset: from });
    all.push(...(page.transcripts ?? []));
    from += page.transcripts?.length ?? 0;
    if (!page.has_more || !page.transcripts?.length) break;
  }
  return all.map(toSegment);
}

/**
 * Запустить сборку итогов в ядре: страница встречи («Подвести итоги») и пересборка после
 * «Услышан английский» (english-heard.ts). Готовность ядро сообщает статусом api_get_summary.
 */
/** run: чем делать итоги; без него выбирается так же, как у «Подвести итоги» (summary-model.ts). */
export async function startSummary(meetingId: string, segments?: Segment[], run?: { provider: string; model: string }): Promise<void> {
  const all = segments ?? (await loadAllSegments(meetingId));
  const texts = all.map((s) => (s.speaker ? `${s.speaker}: ${s.text}` : s.text));
  const text = texts.join('\n');
  if (!text.trim()) throw new Error('No transcript text');

  let config = run;
  if (!config) {
    const ready = await checkSummaryModel();
    // встроенная не скачана: ядро ответит «Model file not found», класс model_missing, «Повторить» скачает
    config = ready.kind === 'ready' ? ready : { provider: 'builtin-ai', model: ready.model };
  }

  let summaryLanguage: string | null = null;
  try {
    summaryLanguage =
      (await readMeetingSummaryLanguage(meetingId)).language ??
      (await readCachedDetectedSummaryLanguage(meetingId)) ??
      (await detectAndCacheSummaryLanguage(meetingId, texts)).language ??
      null;
  } catch {
    summaryLanguage = null; // ядро выберет язык само
  }

  await invoke('api_process_transcript', {
    text,
    model: config.provider,
    modelName: config.model,
    meetingId,
    chunkSize: 40000,
    overlap: 1000,
    customPrompt: '',
    templateId: 'standard_meeting',
    summaryLanguage,
  });
}

export function useMeeting(meetingId: string | null) {
  const [meeting, setMeeting] = useState<MeetingState>({ kind: 'loading' });
  const [segments, setSegments] = useState<Segment[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [duration, setDuration] = useState<number | null>(null);
  const [summary, setSummary] = useState<SummaryState>({ kind: 'loading' });
  const request = useRef(0);
  const offset = useRef(0);
  const poll = useRef<ReturnType<typeof setTimeout>>();
  // Запуск итогов с этой страницы: облако не ответило, значит итоги делает встроенная модель
  const activeRun = useRef<{ req: number; provider: string; local: boolean } | null>(null);
  const startedCb = useRef<(() => void) | undefined>(undefined);
  const toLocal = useRef<() => void>(() => {});

  const stopPolling = () => clearTimeout(poll.current);

  const fetchSummary = useCallback(async (id: string, req: number) => {
    try {
      const res = await invoke<SummaryResponse | null>('api_get_summary', { meetingId: id });
      if (req !== request.current) return;
      const next = summaryStateFrom(res);
      const run = activeRun.current;
      if (next.kind === 'failed' && run?.req === req && !run.local && run.provider !== 'builtin-ai' && fallsBackToLocal(next.error.cls)) {
        activeRun.current = null;
        toLocal.current();
        return;
      }
      setSummary(next);
      if (next.kind === 'processing') {
        poll.current = setTimeout(() => void fetchSummary(id, req), 2000);
      }
    } catch (error) {
      if (req !== request.current) return;
      setSummary({ kind: 'failed', error: summaryFailure(error) });
    }
  }, []);

  const load = useCallback(async () => {
    if (!meetingId) {
      setMeeting({ kind: 'not-found' });
      return;
    }
    const req = ++request.current;
    stopPolling();
    offset.current = 0;
    setMeeting({ kind: 'loading' });
    setSummary({ kind: 'loading' });
    setSegments([]);
    setDuration(null);

    try {
      const [meta, page] = await Promise.all([
        invoke<MeetingMetadata>('api_get_meeting_metadata', { meetingId }),
        invoke<TranscriptPage>('api_get_meeting_transcripts', { meetingId, limit: PAGE, offset: 0 }),
      ]);
      if (req !== request.current) return;
      const list = page.transcripts ?? [];
      setSegments(list.map(toSegment));
      setTotal(page.total_count ?? list.length);
      setHasMore(Boolean(page.has_more));
      offset.current = list.length;
      setMeeting({ kind: 'ready', meta });

      // длительность: длина файла звука (recording-duration.ts); если узнать нельзя, конец
      // последней реплики (для длинных встреч дочитываем одну последнюю)
      const recorded = recordedSeconds(meta?.folder_path);
      let last: Transcript | undefined = list[list.length - 1];
      if (page.has_more && page.total_count > list.length) {
        const tail = await invoke<TranscriptPage>('api_get_meeting_transcripts', {
          meetingId,
          limit: 1,
          offset: page.total_count - 1,
        }).catch(() => null);
        last = tail?.transcripts?.[0] ?? last;
      }
      const seconds = pickDuration(await recorded, last?.audio_end_time);
      if (req === request.current) setDuration(seconds);
    } catch (error) {
      if (req !== request.current) return;
      setMeeting(isNotFound(error) ? { kind: 'not-found' } : { kind: 'error', error: friendlyError(error, t('errMeetingOpen')) });
      return;
    }

    void fetchSummary(meetingId, req);
  }, [meetingId, fetchSummary]);

  useEffect(() => {
    void load();
    return () => {
      request.current++;
      stopPolling();
    };
  }, [load]);

  const loadMore = useCallback(async () => {
    if (!meetingId || loadingMore || !hasMore) return;
    const req = request.current;
    setLoadingMore(true);
    try {
      const page = await invoke<TranscriptPage>('api_get_meeting_transcripts', {
        meetingId,
        limit: PAGE,
        offset: offset.current,
      });
      if (req !== request.current) return;
      const list = page.transcripts ?? [];
      offset.current += list.length;
      setSegments((prev) => {
        const seen = new Set(prev.map((s) => s.id));
        return [...prev, ...list.map(toSegment).filter((s) => !seen.has(s.id))];
      });
      setHasMore(Boolean(page.has_more));
    } catch (error) {
      console.error('[shade] Не удалось дочитать транскрипт:', error);
      setHasMore(false);
    } finally {
      if (req === request.current) setLoadingMore(false);
    }
  }, [meetingId, loadingMore, hasMore]);

  /** Весь транскрипт целиком: для копирования и для генерации итогов. */
  const loadAll = useCallback(async (): Promise<Segment[]> => {
    if (!meetingId) return [];
    if (!hasMore) return segments;
    return loadAllSegments(meetingId);
  }, [meetingId, hasMore, segments]);

  /**
   * «Подвести итоги» и «Повторить». Сначала проверка модели: встроенная не скачана или качается -
   * состояние «модель» с действием, итоги начнутся сами после загрузки (summary-model.ts).
   * true: ядро приняло запуск (за итогами можно следить); false: не начались.
   */
  /**
   * «Подвести итоги» и «Повторить». Модель человек не выбирает: нет модели или ключа облака,
   * облако не ответило (local) значит встроенная модель; не скачана значит загрузка начинается
   * сама, итоги после неё. Карточка ошибки только когда сделать уже нечего.
   */
  const generateSummary = useCallback(async (onStarted?: () => void, opts: { local?: boolean } = {}): Promise<boolean> => {
    if (!meetingId) return false;
    const req = request.current;
    if (onStarted) startedCb.current = onStarted;
    setSummary({ kind: 'processing' });
    let provider: string | null = null;
    const fail = (error: unknown) => {
      const failure = summaryFailure(error, provider);
      reportSummaryFailure(failure.cls);
      if (req !== request.current) return false;
      if (!opts.local && provider !== 'builtin-ai' && fallsBackToLocal(failure.cls)) {
        toLocal.current();
        return false;
      }
      setSummary({ kind: 'failed', error: failure });
      return false;
    };
    try {
      const ready = await checkSummaryModel({ local: opts.local });
      if (req !== request.current) return false;
      provider = ready.kind === 'ready' ? ready.provider : 'builtin-ai';
      lastProvider = provider;
      if (ready.local === 'no-key') shadeToast.info(t('summaryLocalNoKey'));
      if (ready.local === 'cloud-failed') shadeToast.info(t('summaryLocalCloudFailed'));
      if (ready.kind !== 'ready') {
        const model = ready.model;
        const run = () => {
          void startSummary(meetingId, undefined, { provider: 'builtin-ai', model })
            .then(() => {
              announceSummaryStarted(meetingId);
              startedCb.current?.();
            })
            .catch((error) => reportSummaryFailure(summaryFailure(error, 'builtin-ai').cls));
        };
        await modelQueue.wait(meetingId, model, run);
        if (ready.kind === 'missing') void modelQueue.download(model);
        if (req === request.current) {
          setSummary({
            kind: 'model',
            wait: { model, sizeMb: ready.sizeMb, download: 'downloading', progress: ready.kind === 'downloading' ? ready.progress : null },
          });
        }
        return false;
      }
      await startSummary(meetingId, await loadAll(), { provider: ready.provider, model: ready.model });
      if (req !== request.current) return true;
      activeRun.current = { req, provider: ready.provider, local: !!opts.local };
      stopPolling();
      poll.current = setTimeout(() => void fetchSummary(meetingId, req), 1500);
      startedCb.current?.();
      return true;
    } catch (error) {
      return fail(error);
    }
  }, [meetingId, loadAll, fetchSummary]);
  toLocal.current = () => void generateSummary(undefined, { local: true });

  /** «Повторить» на карточке «модель не скачалась»: загрузка с того же места, итоги после неё. */
  const downloadModel = useCallback(() => {
    if (summary.kind !== 'model') return;
    const { wait } = summary;
    setSummary({ kind: 'model', wait: { ...wait, download: 'downloading', raw: undefined } });
    void modelQueue.download(wait.model, { manual: true });
  }, [summary]);

  // Ход загрузки модели и её отказ на странице; запуск итогов после загрузки приходит событием
  useEffect(() => {
    if (!meetingId) return;
    const offQueue = modelQueue.subscribe((state) => {
      setSummary((prev) => {
        if (prev.kind !== 'model') return prev;
        if (state.kind === 'downloading') return { kind: 'model', wait: { ...prev.wait, download: 'downloading', progress: state.progress } };
        if (state.kind === 'failed') return { kind: 'model', wait: { ...prev.wait, download: 'failed', raw: state.error } };
        return prev;
      });
    });
    const onStarted = (e: Event) => {
      if ((e as CustomEvent<{ meetingId?: string }>).detail?.meetingId !== meetingId) return;
      const req = request.current;
      setSummary({ kind: 'processing' });
      stopPolling();
      poll.current = setTimeout(() => void fetchSummary(meetingId, req), 1500);
    };
    window.addEventListener(SUMMARY_STARTED_EVENT, onStarted);
    return () => {
      offQueue();
      window.removeEventListener(SUMMARY_STARTED_EVENT, onStarted);
    };
  }, [meetingId, fetchSummary]);

  /** Новое название после переименования (команда в meeting-actions.ts). */
  const setTitle = useCallback((title: string) => {
    setMeeting((prev) => (prev.kind === 'ready' ? { kind: 'ready', meta: { ...prev.meta, title } } : prev));
  }, []);

  return {
    meeting,
    segments,
    setTitle,
    total,
    hasMore,
    loadingMore,
    loadMore,
    loadAll,
    duration,
    summary,
    generateSummary,
    downloadModel,
    retry: load,
  };
}
