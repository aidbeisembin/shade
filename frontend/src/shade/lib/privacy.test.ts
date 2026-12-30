import { describe, expect, it } from 'bun:test';
import { combinePrivacy, privacyNote, summaryPrivacy, transcriptPrivacy } from './privacy';

const note = (transcript: string | null, summary: string | null, ollama?: string | null, custom?: string | null) => {
  const a = transcriptPrivacy(transcript);
  const b = summaryPrivacy(summary, ollama, custom);
  const level = combinePrivacy(a.level, b.level);
  return { level, ...privacyNote({ level, transcript: a, summary: b }) };
};

describe('щит: что уходит с компьютера', () => {
  it('всё локально: сказано, и что будет, если подключить облако', () => {
    const n = note('gigaam', 'builtin-ai');
    expect(n.level).toBe('local');
    expect(n.title).toBe('Всё остаётся на этом компьютере');
    expect(n.note).toContain('Claude');
  });
  it('итоги у Claude: уходит текст, звук остаётся', () => {
    const n = note('gigaam', 'claude');
    expect(n.level).toBe('cloud');
    expect(n.title).toBe('Текст встреч уходит в Claude');
    expect(n.text).toContain('Звук остаётся');
  });
  it('облачное распознавание: первым говорим про звук', () => {
    expect(note('deepgram', 'claude').title).toBe('Звук встреч уходит в Deepgram');
  });
  it('Ollama и свой сервер: на этом компьютере локально, по чужому адресу уходит', () => {
    expect(note('gigaam', 'ollama', null).level).toBe('local');
    expect(note('gigaam', 'ollama', 'http://10.0.0.5:11434').title).toBe('Текст встреч уходит на ваш сервер');
    expect(note('gigaam', 'custom-openai', null, 'http://localhost:1234/v1').level).toBe('local');
    expect(note('gigaam', 'custom-openai', null, 'https://llm.example.com/v1').title).toBe('Текст встреч уходит на ваш сервер');
  });
  it('адрес или настройки не прочитались: не обещаем, что всё локально', () => {
    expect(note('gigaam', 'custom-openai').level).toBe('unknown');
    expect(note(null, null).title).toBe('Непонятно, где обрабатываются встречи');
  });
});
