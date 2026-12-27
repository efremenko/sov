<script setup lang="ts">
// Футер с контактами автора. ЗАМЕНИТЬ ПЛЕЙСХОЛДЕРЫ на реальные данные.
const author = 'Ваше Имя'
const role = 'Системный аналитик / Solution Architect'
const telegram = '@your_telegram'
const telegramUrl = 'https://t.me/your_telegram'
const githubLabel = 'github.com/your-username'
const githubUrl = 'https://github.com/your-username'
const email = 'you@example.com'
</script>

<template>
  <footer class="sov-footer">
    <div class="sov-footer__inner">
      <div class="sov-footer__col">
        <div class="sov-footer__title">Автор</div>
        <div class="sov-footer__name">{{ author }}</div>
        <div class="sov-footer__role">{{ role }}</div>
      </div>

      <div class="sov-footer__col">
        <div class="sov-footer__title">Контакты</div>
        <ul class="sov-footer__links">
          <li><a :href="telegramUrl" target="_blank" rel="noopener nofollow">Telegram: {{ telegram }}</a></li>
          <li><a :href="githubUrl" target="_blank" rel="noopener nofollow">GitHub: {{ githubLabel }}</a></li>
          <li><a :href="`mailto:${email}`">E-mail: {{ email }}</a></li>
        </ul>
      </div>

      <div class="sov-footer__col">
        <div class="sov-footer__title">Документ</div>
        <p class="sov-footer__note">
          Проектная документация системы «СОВ». Сайт закрыт от индексации
          поисковыми системами (noindex, nofollow, noarchive).
        </p>
      </div>
    </div>
  </footer>
</template>
