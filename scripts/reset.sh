#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

# В окружении может быть только docker-compose (v1/v2 standalone) без плагина
# `docker compose`. Выбираем доступный вариант автоматически.
if docker compose version >/dev/null 2>&1; then
    COMPOSE="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then
    COMPOSE="docker-compose"
else
    echo "Не найден Docker Compose (ни 'docker compose', ни 'docker-compose')." >&2
    exit 1
fi

echo "Останавливаю контейнер и удаляю том с данными..."
$COMPOSE down -v

echo "Создаю базу заново и пересобираю приложение..."
$COMPOSE up -d --build

echo "Готово. Проверка состояния:"
$COMPOSE ps
