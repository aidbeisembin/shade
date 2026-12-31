'use client';

// Свой значок у каждой модели распознавания (владелец 28.12.2026), по тому, чем она отличается:
// быстрая, любые языки, попугай (Parakeet), большая, лёгкая и так далее. Только украшение: то же
// сказано названием и описанием.
import { Atom, Bird, Feather, Flask, GlobeHemisphereWest, Leaf, Lightning, Mountains, Scales, type Icon } from '@phosphor-icons/react';
import type { ModelId } from '@/shade/lib/speech-choice';

const ICONS: Record<ModelId, Icon> = {
  gigaam: Lightning,
  'whisper-turbo': GlobeHemisphereWest,
  tinyasr: Leaf,
  parakeet: Bird,
  'whisper-large': Mountains,
  'whisper-medium': Scales,
  'whisper-small': Feather,
  'whisper-base': Flask,
  'whisper-tiny': Atom,
};

export function ModelIcon({ id, className = 'size-5' }: { id: ModelId; className?: string }) {
  const Glyph = ICONS[id];
  return <Glyph className={className} aria-hidden />;
}
