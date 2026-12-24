/** @type {import('next').NextConfig} */
const nextConfig = {
  // Выключен и так и останется, пока подписки записи не проверены на двойное монтирование:
  // включение меняет поведение в разработке, а не только проверяет код
  reactStrictMode: false,
  // Shade: @phosphor-icons/react экспортирует ~1500 иконок одним индексом. Без
  // оптимизации dev компилирует их все (холодный старт ~40 с, ChunkLoadError
  // в окне Tauri), с ней берутся только используемые модули.
  experimental: {
    optimizePackageImports: ['@phosphor-icons/react'],
  },
  output: 'export',
  images: {
    unoptimized: true,
  },
  // Add basePath configuration
  basePath: '',
  assetPrefix: '/',

  // Флаг веб-демо всегда подставляется строкой при сборке, чтобы без него
  // ветка с заглушками в src/dev/mock-tauri/bootstrap.ts была мёртвой
  // и не попадала в бандл десктопного приложения.
  env: {
    NEXT_PUBLIC_DEMO: process.env.NEXT_PUBLIC_DEMO === '1' ? '1' : '0',
  },

  // Add webpack configuration for Tauri
  webpack: (config, { isServer }) => {
    // Экран «Лицензии открытого ПО» читает THIRD_PARTY_NOTICES.md из корня репозитория
    // строкой: один источник правды для файла и приложения (src/shade/lib/notices.ts).
    config.module.rules.push({ test: /THIRD_PARTY_NOTICES\.md$/, type: 'asset/source' });

    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
        path: false,
        os: false,
      };
    }
    return config;
  },
}

module.exports = nextConfig
