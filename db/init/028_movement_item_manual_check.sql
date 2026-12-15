-- Флаг ИИ-контролёра по конкретной позиции задания. Нужен, чтобы карточка
-- кабинета могла подсветить строку, требующую ручного решения сотрудника,
-- и чтобы гибридное правило статусов отличало сомнение ИИ от уверенной
-- недостачи/брака.
ALTER TABLE return_movement_item
  ADD COLUMN IF NOT EXISTS requires_manual_check boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN return_movement_item.requires_manual_check IS
  'ИИ-контролёр требует ручной проверки позиции (или заподозрил опечатку).';
