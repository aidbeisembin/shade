// Словарь уведомлений общих хуков: каждая английская строка, которую живой код отдаёт в toast.*,
// показывается по-русски, и в словаре нет строк, которые уже никто не присылает.
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { TOAST_TEXTS, translate } from './legacy-i18n';

const SRC = join(import.meta.dir, '../..');

/** Не переводятся с самого начала: поправить их значит изменить вид, это отдельное решение. */
const UNTRANSLATED = [
  'Model is now ready to use',
  'The imported meeting was saved, but the default summary language was not applied.',
];
/** Не показываются совсем (SUPPRESSED и REDUNDANT_ACTIONS в toasts.tsx). */
const HIDDEN = ['Recording saved successfully!', '🔴 Recording Started', 'View Meeting', '7 transcript segments saved.'];
/** Приходит из ядра текстом ошибки импорта (description), в коде окна его нет. */
const FROM_CORE = ['Import cancelled'];

/** Строки из вызовов toast.*: сам текст, description и label. `${…}` заменяется на 7. */
function toastTexts(file: string): string[] {
  const out: string[] = [];
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const collect = (n: ts.Node | undefined): void => {
    if (!n) return;
    if (ts.isStringLiteralLike(n)) out.push(n.text);
    else if (ts.isTemplateExpression(n)) out.push(n.head.text + n.templateSpans.map((s) => `7${s.literal.text}`).join(''));
    else if (ts.isConditionalExpression(n)) [n.whenTrue, n.whenFalse].forEach(collect);
    else if (ts.isObjectLiteralExpression(n))
      for (const p of n.properties)
        if (ts.isPropertyAssignment(p) && ['description', 'label', 'action'].includes(p.name.getText())) collect(p.initializer);
  };
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && /^toast(\.(success|error|info|warning|message|loading))?$/.test(n.expression.getText())) n.arguments.forEach(collect);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const files = readdirSync(SRC, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name))
  .map((e) => join(e.parentPath, e.name))
  .filter((f) => !/^(shade|dev)\//.test(relative(SRC, f)) && /from ['"]sonner['"]/.test(readFileSync(f, 'utf8')));
const sent = [...new Set(files.flatMap(toastTexts))];

describe('уведомления общих хуков', () => {
  test('строки нашлись: разбор не сломан', () => {
    expect(sent.length).toBeGreaterThan(25);
    expect(sent).toContain('Failed to save meeting');
  });
  test('каждая строка переведена, исключения названы поимённо', () => {
    expect(sent.filter((s) => translate(s) === null && !HIDDEN.includes(s)).sort()).toEqual([...UNTRANSLATED].sort());
  });
  test('лишних строк в словаре нет', () => {
    const known = new Set([...sent, ...FROM_CORE]);
    expect(TOAST_TEXTS.filter((s) => !known.has(s))).toEqual([]);
  });
});

describe('строки с подстановкой и ошибки ядра', () => {
  test.each([
    ['Model gemma3:1b downloaded!', 'Модель gemma3:1b скачана'],
    ['Download failed: gemma3:1b', 'Не удалось скачать gemma3:1b'],
    ['Failed to download model: timeout', 'Не получилось: model: timeout'],
    ['Failed to delete meeting: locked', 'Не получилось: meeting: locked'],
    ['Supported formats: MP3, WAV', 'Подходят: MP3, WAV'],
    ['Microphone switched to AirPods for this meeting.', 'Микрофон сменился: теперь пишу с «AirPods»'],
    ['Microphone fallback failed for AirPods: busy', 'Не удалось переключиться на «AirPods»'],
    ["Microphone 'AirPods' could not be recovered — recording continues without a microphone. Stop and restart to fix.", 'Микрофон «AirPods» отключился. Запись идёт без него. Остановите и начните заново'],
    ['Unknown error', 'Неизвестная ошибка'],
  ])('%s', (text, shown) => {
    expect(translate(text)).toBe(shown);
  });
  test('незнакомая строка показывается как есть', () => {
    expect(translate('database is locked')).toBeNull();
  });
});
