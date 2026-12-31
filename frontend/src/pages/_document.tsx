// Оболочка маленьких окон: тема до первой отрисовки, как в главном окне, и прозрачная страница -
// фон и скругление рисует сама плашка.
import { Head, Html, Main, NextScript } from 'next/document';
import { themeScript } from '@/shade/lib/theme';

export default function SmallWindowDocument() {
  return (
    <Html lang="ru" className="shade-small-window">
      <Head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </Head>
      <body className="shade-font font-sans antialiased">
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
