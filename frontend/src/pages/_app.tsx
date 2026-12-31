// Отдельные маленькие окна (сейчас одно: плашка созвона, call.tsx). Живут в Pages Router, чтобы
// не тянуть корневую разметку главного окна (app/layout.tsx) с записью, подписками и статистикой.
import type { AppProps } from 'next/app';
import '@/shade/styles/globals.css';

export default function SmallWindowApp({ Component, pageProps }: AppProps) {
  return <Component {...pageProps} />;
}
