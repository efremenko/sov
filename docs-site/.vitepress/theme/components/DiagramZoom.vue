<script setup lang="ts">
// Просмотрщик диаграмм: по клику на картинку или Mermaid-схему открывает
// её на весь экран. Работает через делегирование событий, поэтому не мешает
// асинхронному рендерингу Mermaid и клиентской навигации VitePress.
import { onBeforeUnmount, onMounted } from 'vue'

let overlay: HTMLDivElement | null = null

function ensureOverlay(): HTMLDivElement {
  if (overlay) return overlay

  overlay = document.createElement('div')
  overlay.className = 'diagram-lightbox'
  overlay.setAttribute('role', 'dialog')
  overlay.setAttribute('aria-modal', 'true')
  overlay.setAttribute('aria-label', 'Просмотр диаграммы')

  const stage = document.createElement('div')
  stage.className = 'diagram-lightbox__stage'
  overlay.appendChild(stage)

  const hint = document.createElement('div')
  hint.className = 'diagram-lightbox__hint'
  hint.textContent = 'Клик или Esc — закрыть'
  overlay.appendChild(hint)

  overlay.addEventListener('click', () => close())
  document.body.appendChild(overlay)
  return overlay
}

function open(node: Node, isSvg: boolean) {
  const box = ensureOverlay()
  const stage = box.querySelector('.diagram-lightbox__stage') as HTMLDivElement

  if (isSvg) {
    const svg = (node as SVGElement).cloneNode(true) as SVGElement
    svg.removeAttribute('width')
    svg.removeAttribute('height')
    svg.style.width = '100%'
    svg.style.height = '100%'
    svg.style.maxWidth = '95vw'
    svg.style.maxHeight = '92vh'
    stage.replaceChildren(svg)
  } else {
    const src = (node as HTMLImageElement).currentSrc || (node as HTMLImageElement).src
    const img = document.createElement('img')
    img.src = src
    img.alt = (node as HTMLImageElement).alt || 'Диаграмма'
    img.className = 'diagram-lightbox__img'
    stage.replaceChildren(img)
  }

  box.classList.add('is-open')
  document.documentElement.classList.add('diagram-lightbox-open')
}

function close() {
  if (!overlay) return
  overlay.classList.remove('is-open')
  document.documentElement.classList.remove('diagram-lightbox-open')
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') close()
}

function onClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null
  if (!target) return

  // Mermaid-схема: клик по SVG внутри контейнера .mermaid.
  const svg = target.closest('.mermaid svg')
  if (svg) {
    event.preventDefault()
    open(svg, true)
    return
  }

  // Обычные изображения в контенте страницы.
  const img = target.closest('.vp-doc img') as HTMLImageElement | null
  if (img) {
    event.preventDefault()
    open(img, false)
  }
}

onMounted(() => {
  document.addEventListener('click', onClick)
  document.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('click', onClick)
  document.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <!-- Компонент не имеет собственной разметки: служит контроллером lightbox. -->
  <span class="diagram-zoom-anchor" aria-hidden="true"></span>
</template>
