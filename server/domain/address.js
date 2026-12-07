/* server/domain/address.js — Серверный реестр улиц и валидация адреса (сгенерировано fetch-streets) */

export const DELIVERY_SEEDS = {
  "янтарный": [
    "аллея Парковая",
    "б-р Юбилейный",
    "Балебина",
    "Береговая",
    "Вишневая",
    "Вокзальная",
    "Гвардейская",
    "Железнодорожная",
    "Заозерная",
    "Зелёная",
    "Курортная",
    "Лесная",
    "Луговая",
    "Майская",
    "Мира",
    "Морская",
    "Новая",
    "Облепиховая",
    "Обогатительная",
    "Озёрная",
    "Парковая",
    "пер. Балебина",
    "пер. Балтийский",
    "пер. Вокзальный",
    "пер. Донской",
    "пер. Карьерный",
    "пер. Клинический",
    "пер. Лермонтова",
    "пер. Лесной",
    "пер. Малый",
    "пер. Озёрный",
    "пер. Парковый",
    "пер. Почтовый",
    "пер. Пушкина",
    "пер. Сельский",
    "пер. Советский",
    "пер. Спортивный",
    "пер. Школьный",
    "пер. Энергетический",
    "пер. Южный",
    "Песочная",
    "Полевая",
    "пр-д Парковый",
    "Приморская",
    "Садовая",
    "Светлая",
    "Серп и Молот",
    "Советская",
    "Солнечная",
    "Сосновая",
    "Спортивная",
    "Центральная",
    "Юбилейная",
    "Ягодная",
    "Янтарная"
  ],
  "синявино": [
    "Балтийская",
    "Береговая",
    "Верхняя",
    "Зелёная",
    "Лесная",
    "Морская",
    "Озёрная",
    "пер. Лесной",
    "Песочная",
    "Садовая",
    "Синявинская",
    "Солнечная",
    "Центральная",
    "Школьная"
  ],
  "покровское": [
    "Балтийская",
    "Дорожная",
    "Луговая",
    "Озёрная",
    "пер. Балтийский",
    "Покровская",
    "Советская",
    "Школьная"
  ],
  "донское": [
    "Комсомольская",
    "Лесная",
    "пер. Садовый",
    "пер. Школьный",
    "Пионерская",
    "Приморская",
    "Садовая",
    "Степанова",
    "Школьная",
    "Янтарная"
  ],
  "прислово": [
    "(без улицы)",
    "Дорожная",
    "Лесная",
    "Морская",
    "Новая"
  ],
  "красноторовка": [
    "Заречная",
    "Зелёная",
    "Калининградская",
    "Мира",
    "Октябрьская",
    "пер. Школьный",
    "Садовая",
    "Центральная",
    "Школьная"
  ],
  "русское": [
    "Дорожная",
    "Каштановая",
    "Молодёжная",
    "Новая",
    "Победы",
    "Полевая",
    "Пролетарская",
    "Садовая",
    "Советская",
    "Сосновая",
    "Школьная"
  ],
  "поваровка": [
    "Дорожная",
    "Заречная",
    "Зелёная",
    "Лесная",
    "Летняя",
    "пер. Каштановый",
    "Полевая",
    "Центральная"
  ],
  "охотное": [
    "Дорожная",
    "Заречная",
    "Центральная"
  ],
  "кленовое": [
    "(без улицы)",
    "Кленовая",
    "Лесная",
    "Молодёжная",
    "Новая",
    "Центральная",
    "Школьная"
  ],
  "морозовка": [
    "(без улицы)",
    "Зелёная",
    "Кузнецкая",
    "Молодёжная",
    "Новая",
    "Садовая",
    "Центральная"
  ],
  "янтаровка": [
    "(без улицы)",
    "Лесная",
    "Новая",
    "Центральная",
    "Школьная",
    "Янтарная"
  ],
  "ягодное": [
    "(без улицы)",
    "Садовая",
    "Ягодная"
  ]
};

export function normPlace(str) {
  return String(str || '').toLowerCase().trim()
    .replace(/^(пгт\.?|пос\.?|поселок|г\.?|город|с\.?|село|д\.?)\s+/i, '')
    .trim();
}

export function normStreet(str) {
  const TYPE_WORDS = /(^|[\s,.\-])(ул\.?|улиц[а-я]*|пер\.?|переул[а-я]*|пр-д|проезд|ш\.?|шоссе|туп\.?|тупик|алле[яи]|бульвар|б-р)(?=[\s,.\-]|$)/gi;
  return String(str || '').toLowerCase().trim()
    .replace(TYPE_WORDS, ' ')
    .replace(/^[.,\s\-]+|[.,\s\-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function getDeliveryStreets(place) {
  const cityKey = normPlace(place);
  if (!Object.hasOwn(DELIVERY_SEEDS, cityKey)) return null;
  const streets = DELIVERY_SEEDS[cityKey];
  return Array.isArray(streets) ? streets : null;
}

export function getStreetSuggestions(place, query) {
  const streets = getDeliveryStreets(place) || [];
  const q = normStreet(query);
  if (!q) return streets.slice(0, 15);
  return streets.filter(s => normStreet(s).includes(q)).slice(0, 15);
}

export const ADDRESS_LIMITS = Object.freeze({ street: 120, house: 20, addr: 500 });

export function validateAddressLength(fields) {
  for (const [field, label] of [['street','Улица'],['house','Номер дома'],['addr','Адрес']]) {
    const value = fields[field];
    if (value != null && typeof value !== 'string') return label + ': ожидается текст';
    if (String(value ?? '').length > ADDRESS_LIMITS[field]) return label + ': максимум ' + ADDRESS_LIMITS[field] + ' символов';
  }
  return null;
}

export function validateDeliveryAddress(place, street, house) {
  if (typeof place === 'object' && place !== null) {
    const obj = place;
    if (obj.method === 'pickup') return null;
    place = obj.place;
    street = obj.street;
    house = obj.house;
    const lengthError = validateAddressLength(obj);
    if (lengthError) return lengthError;
    if (!street && obj.addr) return null;
  }

  const lengthError = validateAddressLength({ street, house });
  if (lengthError) return lengthError;
  const streets = getDeliveryStreets(place);
  if (!streets) return null;
  const sNorm = normStreet(street);
  const matched = streets.find(s => normStreet(s) === sNorm || s === '(без улицы)');
  if (!matched && sNorm !== '(без улицы)' && sNorm !== 'без улицы') {
    return `Улица «${street}» не найдена в зоне доставки (${place}). Выберите из подсказок.`;
  }

  if (!String(house || '').trim()) {
    return 'Укажите номер дома';
  }

  return null;
}
