<script setup lang="ts">
// Бейджи для таблиц атрибутов БД: PK, FK, NOT NULL, UNIQUE, INDEX.
defineProps<{
  type: 'pk' | 'fk' | 'nn' | 'uq' | 'idx'
}>()

const labels: Record<string, string> = {
  pk: 'PK',
  fk: 'FK',
  nn: 'NOT NULL',
  uq: 'UNIQUE',
  idx: 'INDEX'
}
</script>

<template>
  <span class="attr-badge" :class="`attr-badge--${type}`">{{ labels[type] }}</span>
</template>
