# Куски 2-8 с из FLEURS dev (ru_ru, en_us) и синтезированные наборы; манифест path<TAB>label<TAB>set<TAB>sec
import csv, os, subprocess, sys
root = sys.argv[1]; out = os.path.join(root, 'chunks'); os.makedirs(out, exist_ok=True)
LENS = [2, 3, 4, 6, 8]
rows = []
def cut(src, dst, start, dur):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', f'{start:.3f}', '-t', f'{dur:.3f}', '-i', src, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', dst], check=True)
for lang, label in [('ru_ru', 'ru'), ('en_us', 'en')]:
    i = 0
    with open(os.path.join(root, 'fleurs', f'{lang}-dev.tsv')) as f:
        for r in csv.reader(f, delimiter='\t', quoting=csv.QUOTE_NONE):
            wav = os.path.join(root, 'fleurs', lang, 'dev', r[1])
            if not os.path.exists(wav): continue
            dur = int(r[5]) / 16000
            L = LENS[i % len(LENS)]
            if dur < L + 0.4:
                L = max([x for x in LENS if x + 0.4 <= dur], default=None)
                if L is None: continue
            start = (dur - L) / 2
            dst = os.path.join(out, f'{label}_{i:04d}_{L}s.wav')
            cut(wav, dst, start, L)
            rows.append((dst, label, f'fleurs_{label}', L)); i += 1
# Синтез: русская речь с парой английских терминов и английская речь русским голосом
RU_TERMS = [
 'Давайте обсудим deadline по этому проекту на следующей неделе.',
 'Я отправил pull request, посмотрите его, пожалуйста, до вечера.',
 'У нас сегодня daily, потом созвон с командой по дизайну.',
 'Надо обновить roadmap и показать его на встрече в пятницу.',
 'Клиент просит добавить dark mode в мобильное приложение.',
 'Этот feedback от пользователей очень важен для нас.',
 'Мы запускаем новую фичу через feature flag для части пользователей.',
 'Сделай, пожалуйста, review макетов в Figma до обеда.',
 'Бюджет на marketing в этом квартале вырос на десять процентов.',
 'Сейчас главная метрика это retention на седьмой день.',
 'Давайте я расшарю экран и покажу dashboard с цифрами.',
 'Тестировщики нашли critical bug в форме оплаты.',
 'Мы переносим релиз, потому что backend ещё не готов.',
 'Напиши мне в Slack, когда закончишь с этой задачей.',
 'Это early access, поэтому возможны небольшие ошибки.',
 'Учитель сказал, что Present Perfect мы повторим завтра.',
 'Откройте учебник, упражнение называется Reading comprehension.',
 'Моя любимая книга это Harry Potter, я читала её три раза.',
 'Слово awesome значит потрясающий, запишите его в словарь.',
 'Вчера мы смотрели сериал Friends без субтитров.',
]
EN_ACCENT = [
 'I have lived in Moscow for five years.',
 'My favourite subject at school was history.',
 'Could you repeat the question, please?',
 'I think the weather will be better tomorrow.',
 'She has never been to London before.',
 'We usually have dinner at seven o clock.',
 'What does this word mean in English?',
 'I would like to order a cup of coffee.',
 'They are going to visit their grandparents next weekend.',
 'If I had more time, I would learn to play the guitar.',
 'The meeting has been moved to Thursday afternoon.',
 'How long have you been studying English?',
 'I am sorry, I did not understand the last sentence.',
 'My brother works as a software engineer in a big company.',
 'Last summer we travelled around Italy by train.',
 'Can I ask you a question about the homework?',
 'I agree with you, but I see the problem differently.',
 'Reading books helps me to improve my vocabulary.',
 'We need to finish this report by the end of the week.',
 'Please open your books on page twenty three.',
]
def synth(text, voice, dst):
    aiff = dst + '.aiff'
    subprocess.run(['say', '-v', voice, '-o', aiff, text], check=True)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', aiff, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', dst], check=True)
    os.remove(aiff)
    out_ = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', dst], capture_output=True, text=True).stdout
    return float(out_)
for i, t in enumerate(RU_TERMS):
    dst = os.path.join(out, f'ruterms_{i:02d}.wav'); rows.append((dst, 'ru', 'synth_ru_terms', round(synth(t, 'Milena', dst), 1)))
for i, t in enumerate(EN_ACCENT):
    dst = os.path.join(out, f'enaccent_{i:02d}.wav'); rows.append((dst, 'en', 'synth_en_ru_voice', round(synth(t, 'Milena', dst), 1)))
with open(os.path.join(out, 'manifest.tsv'), 'w') as f:
    for r in rows: f.write('\t'.join(map(str, r)) + '\n')
from collections import Counter
print(Counter(r[2] for r in rows)); print(Counter((r[1], r[3]) for r in rows if r[2].startswith('fleurs')))
