// Размер модели словами: «547 МБ», от 1000 МБ в гигабайтах («2,9 ГБ»).
import { locale } from '@/shade/lib/lang';
import { tf } from '@/shade/strings';

export function modelSize(mb: number): string {
  if (mb < 1000) return tf('modelSizeMb', { mb: Math.round(mb) });
  return tf('modelSizeGb', { gb: (mb / 1024).toLocaleString(locale(), { maximumFractionDigits: 1 }) });
}
