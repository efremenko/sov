import { defineConfig } from 'vitepress'
import { withMermaid } from 'vitepress-plugin-mermaid'

export default withMermaid(
  defineConfig({
    lang: 'ru-RU',
    title: 'СОВ — проектная документация',
    description:
      'Проектная документация системы СОВ: управление неликвидами и возвратами в ритейле, ИИ-аудит расхождений, формирование СОВ для ЭДО.',
    // Поддомен docs.tefremenko.ru: базовый путь от корня хоста, все ассеты локальные.
    base: '/',
    srcDir: 'docs',
    outDir: 'dist',
    cleanUrls: true,
    lastUpdated: false,
    // Строгий запрет индексации: мета-тег на каждой странице.
    head: [
      ['meta', { name: 'robots', content: 'noindex, nofollow, noarchive' }],
      ['meta', { name: 'googlebot', content: 'noindex, nofollow, noarchive' }],
      ['meta', { name: 'yandex', content: 'noindex, nofollow, noarchive' }],
      ['meta', { name: 'referrer', content: 'no-referrer' }]
    ],

    themeConfig: {
      siteTitle: 'СОВ · документация',

      outline: {
        level: [2, 3],
        label: 'На этой странице'
      },

      nav: [
        { text: 'Главная', link: '/' },
        { text: 'Solution Architecture', link: '/arch-c4' },
        { text: 'System Analysis', link: '/sa-bpmn' }
      ],

      sidebar: [
        {
          text: 'Solution Architecture',
          collapsed: false,
          items: [
            { text: 'Архитектурный обзор (C4 Model)', link: '/arch-c4' },
            { text: 'Модель данных (ERD)', link: '/arch-data-model' },
            { text: 'Sequence Diagram (ключевые потоки)', link: '/arch-sequence' },
            { text: 'Интеграционный контракт (ИИ-контролёр)', link: '/arch-contracts' },
            { text: 'Архитектурные решения (ADR)', link: '/arch-adr' },
            { text: 'NFR и отказоустойчивость', link: '/arch-nfr' }
          ]
        },
        {
          text: 'System Analysis',
          collapsed: false,
          items: [
            { text: 'Бизнес-процесс AS-IS / TO-BE (BPMN)', link: '/sa-bpmn' },
            { text: 'Диаграммы состояний (State Machine)', link: '/sa-state-machine' },
            { text: 'Каталог бизнес-правил', link: '/sa-business-rules' },
            { text: 'Матрица ролей и доступов (RBAC)', link: '/sa-rbac' },
            { text: 'User Stories, Gherkin и Edge Cases', link: '/sa-user-stories' }
          ]
        }
      ],

      search: {
        provider: 'local',
        options: {
          translations: {
            button: { buttonText: 'Поиск', buttonAriaLabel: 'Поиск по документации' },
            modal: {
              noResultsText: 'Ничего не найдено',
              resetButtonTitle: 'Сбросить',
              footer: {
                selectText: 'выбрать',
                navigateText: 'перейти',
                closeText: 'закрыть'
              }
            }
          }
        }
      },

      darkModeSwitchLabel: 'Тема',
      lightModeSwitchTitle: 'Включить светлую тему',
      darkModeSwitchTitle: 'Включить тёмную тему',
      sidebarMenuLabel: 'Меню',
      returnToTopLabel: 'Наверх',
      docFooter: {
        prev: 'Предыдущий раздел',
        next: 'Следующий раздел'
      },

      // Плейсхолдеры контактов автора — заменить на реальные.
      socialLinks: [
        { icon: 'github', link: 'https://github.com/your-username', ariaLabel: 'GitHub автора' }
      ],

      footer: {
        message: 'Плейсхолдер: замените на имя автора и ссылки',
        copyright: '© 2026 · Системный аналитик / Solution Architect'
      }
    },

    mermaid: {
      securityLevel: 'loose',
      theme: 'neutral',
      c4: {
        diagramMarginX: 24,
        diagramMarginY: 10,
        c4ShapeMargin: 20,
        c4ShapePadding: 12,
        width: 180,
        height: 64,
        personFontSize: 17,
        external_personFontSize: 17,
        systemFontSize: 17,
        external_systemFontSize: 17,
        system_dbFontSize: 17,
        containerFontSize: 17,
        external_containerFontSize: 17,
        messageFontSize: 13,
        boundaryFontSize: 16
      }
    },
    mermaidPlugin: {
      class: 'mermaid'
    }
  })
)
