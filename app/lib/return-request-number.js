// Нумерация заявок на возврат: короткий номер ЗВ-XXXXXX.
//
// Дата из номера убрана: последовательность уникальна, а дата создания
// видна рядом в списке. Тем же правилом перенумеровывает старые заявки
// миграция 020.
function buildReturnRequestNumber(sequence) {
  const value = Number(sequence);
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(
      'Номер заявки: последовательность должна быть целым положительным числом'
    );
  }
  return `ЗВ-${String(value).padStart(6, '0')}`;
}

module.exports = { buildReturnRequestNumber };
