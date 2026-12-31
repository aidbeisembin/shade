// Щит в сайдбаре: уходит ли что-то с компьютера. Знак, а не кнопка (владелец 28.12.2026): подложки
// при наведении и нажатия нет, при наведении и с клавиатуры короткая подсказка.
'use client';

import type { SyntheticEvent } from 'react';
import { Cloud, ShieldCheck, ShieldWarning } from '@phosphor-icons/react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/shade/components/ui/tooltip';
import { privacyNote, type PrivacyInfo } from '@/shade/lib/privacy';
import { typo } from '@/shade/lib/typograph';
import { t } from '@/shade/strings';
import { useLang } from '@/shade/lib/lang';

const ICON = { local: ShieldCheck, cloud: Cloud, unknown: ShieldWarning } as const;

/** Radix закрывает подсказку по нажатию: здесь нажимать нечего, пусть остаётся. */
const keepOpen = (e: SyntheticEvent | Event) => e.preventDefault();

export function PrivacyChip({ privacy }: { privacy: PrivacyInfo }) {
  useLang();
  const Icon = ICON[privacy.level];
  const { title, text, note } = privacyNote(privacy);
  return (
    <Tooltip delayDuration={150}>
      <TooltipTrigger asChild>
        <span
          role="img"
          tabIndex={0}
          onPointerDown={keepOpen}
          onClick={keepOpen}
          className="flex size-12 cursor-default items-center justify-center rounded-full text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={`${t('privacy')}: ${title}. ${text}`}
        >
          <Icon className="size-5" aria-hidden />
        </span>
      </TooltipTrigger>
      <TooltipContent side="right" align="center" onPointerDownOutside={keepOpen} className="w-[280px] p-4 text-[13px] leading-5 [text-wrap:pretty]">
        <p className="text-sm font-medium leading-5">{typo(title)}</p>
        <p className="mt-1">{typo(text)}</p>
        {note && <p className="mt-2 text-muted-foreground">{typo(note)}</p>}
      </TooltipContent>
    </Tooltip>
  );
}
