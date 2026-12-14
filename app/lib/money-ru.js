const Decimal = require('decimal.js');

Decimal.set({
  precision: 24,
  rounding: Decimal.ROUND_HALF_UP,
});

function dec(value) {
  if (value instanceof Decimal) return value;
  if (value === null || value === undefined || value === '') return new Decimal(0);
  return new Decimal(value);
}

function money(value) {
  return dec(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

// Стоимость строки: округление до копеек после умножения.
function lineNet(qty, unitPrice) {
  return money(dec(unitPrice).times(dec(qty)));
}

function sum(values) {
  return values.reduce((acc, value) => acc.plus(dec(value)), new Decimal(0));
}

const UNITS_MASCULINE = [
  'ноль', 'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь',
  'восемь', 'девять',
];
const UNITS_FEMININE = [
  'ноль', 'одна', 'две', 'три', 'четыре', 'пять', 'шесть', 'семь',
  'восемь', 'девять',
];
const TEENS = [
  'десять', 'одиннадцать', 'двенадцать', 'тринадцать', 'четырнадцать',
  'пятнадцать', 'шестнадцать', 'семнадцать', 'восемнадцать', 'девятнадцать',
];
const TENS = [
  '', '', 'двадцать', 'тридцать', 'сорок', 'пятьдесят', 'шестьдесят',
  'семьдесят', 'восемьдесят', 'девяносто',
];
const HUNDREDS = [
  '', 'сто', 'двести', 'триста', 'четыреста', 'пятьсот', 'шестьсот',
  'семьсот', 'восемьсот', 'девятьсот',
];

const THOUSANDS_FORMS = ['тысяча', 'тысячи', 'тысяч'];
const MILLIONS_FORMS = ['миллион', 'миллиона', 'миллионов'];
const BILLIONS_FORMS = ['миллиард', 'миллиарда', 'миллиардов'];
const RUBLES_FORMS = ['рубль', 'рубля', 'рублей'];
const KOPECKS_FORMS = ['копейка', 'копейки', 'копеек'];

function pluralIndex(value, forms) {
  const n = Math.abs(Number(value)) % 100;
  if (n >= 11 && n <= 14) return forms[2];
  switch (n % 10) {
    case 1: return forms[0];
    case 2:
    case 3:
    case 4: return forms[1];
    default: return forms[2];
  }
}

function tripleToWords(value, feminine = false) {
  const units = feminine ? UNITS_FEMININE : UNITS_MASCULINE;
  const n = Number(value) % 1000;
  if (!n) return '';

  const words = [];
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  if (hundreds) words.push(HUNDREDS[hundreds]);

  if (rest >= 10 && rest < 20) {
    words.push(TEENS[rest - 10]);
  } else {
    const tens = Math.floor(rest / 10);
    const unit = rest % 10;
    if (tens) words.push(TENS[tens]);
    if (unit) words.push(units[unit]);
  }

  return words.join(' ');
}

function integerToWords(value) {
  let n = Math.trunc(Number(value));
  if (!Number.isFinite(n) || n < 0) {
    throw new Error('Сумма прописью поддерживает только неотрицательные числа');
  }
  if (n === 0) return 'ноль';

  const groups = [
    { size: 1_000_000_000, forms: BILLIONS_FORMS, feminine: false },
    { size: 1_000_000, forms: MILLIONS_FORMS, feminine: false },
    { size: 1_000, forms: THOUSANDS_FORMS, feminine: true },
    { size: 1, forms: null, feminine: false },
  ];

  const parts = [];
  for (const group of groups) {
    const count = Math.floor(n / group.size);
    n %= group.size;
    if (!count) continue;

    const words = tripleToWords(count, group.feminine);
    parts.push(group.forms ? `${words} ${pluralIndex(count, group.forms)}` : words);
  }

  return parts.join(' ');
}

function amountToWordsRu(value) {
  const amount = money(value);
  const negative = amount.isNegative();
  const absolute = amount.abs();

  let rubles = absolute.trunc();
  let kopecks = absolute.minus(rubles).times(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);

  // Защита от 99.999 -> 100 копеек.
  if (kopecks.greaterThanOrEqualTo(100)) {
    rubles = rubles.plus(1);
    kopecks = kopecks.minus(100);
  }

  const rublesNumber = Number(rubles.toString());
  const kopecksNumber = Number(kopecks.toString());

  const rublesWords = integerToWords(rublesNumber);
  const kopecksText = String(kopecksNumber).padStart(2, '0');

  const text =
    `${rublesWords} ${pluralIndex(rublesNumber, RUBLES_FORMS)} ` +
    `${kopecksText} ${pluralIndex(kopecksNumber, KOPECKS_FORMS)}`;

  const capitalized = text.charAt(0).toUpperCase() + text.slice(1);
  return negative ? `Минус ${capitalized.charAt(0).toLowerCase()}${capitalized.slice(1)}` : capitalized;
}

module.exports = {
  Decimal,
  dec,
  money,
  lineNet,
  sum,
  amountToWordsRu,
  integerToWords,
  pluralIndex,
};
