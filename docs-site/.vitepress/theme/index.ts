import DefaultTheme from 'vitepress/theme'
import { h } from 'vue'
import type { Theme } from 'vitepress'
import Badge from './components/Badge.vue'
import SiteFooter from './components/SiteFooter.vue'
import DiagramZoom from './components/DiagramZoom.vue'
import './custom.css'

export default {
  extends: DefaultTheme,

  // Расширяем макет: добавляем футер с контактами и глобальный
  // просмотрщик диаграмм (lightbox/zoom), работающий на всех страницах.
  Layout() {
    return h(DefaultTheme.Layout, null, {
      'layout-bottom': () => [h(SiteFooter), h(DiagramZoom)]
    })
  },

  enhanceApp({ app }) {
    // Бейджи ключей и ограничений в таблицах атрибутов.
    app.component('Badge', Badge)
  }
} satisfies Theme
