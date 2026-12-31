/* public/app/brands/registry.js — манифест брендов (данные, не код).
   Единственный источник брендового контента: логотип, тикер, чат, сплэш.
   Визуальные токены (цвета/геометрия) — public/app/ui/brand-tokens.css (СЛОЙ 2-данные).
   Правило: новый бренд = запись здесь + таблица токенов + ассеты, без правок компонентов. */
export const BRANDS = {
  coffee: {
    id: 'coffee',
    label: 'Кофейня',
    emoji: '🌊',
    tokensFrom: 'root',            /* палитра кофейни = :root дефолты theme/*.css (СЛОЙ 1) */
    menuSection: 'coffee',         /* семантический флаг вместо brand === '...' (Фаза D) */
    loyalty: 'stamps',
    logo: { src: '/andCoffee.svg', w: 42, h: 42, alt: '…и кофе' },
    authLogo: { src: '/andCoffee.svg', box: 66, wide: false },
    ticker: [
      'кофейня на берегу моря …и кофе',
      'каждый 10-й кофе — бесплатно',
      'п. Янтарный, Советская 70г',
      't.me/and_coffee39',
      'ежедневно с 8:00–21:00'
    ],
    chat: {
      greet: 'Привет! Я Ника, поддержка кофейни «…и кофе» 🌊 Спрашивайте — или позовите сотрудника.',
      hints: ['Где вы и часы работы?', 'Как копить штампы?', 'Куда ввести промокод?']
    },
    splash: { title: 'Кофейня', sub: 'меню, штампы и бонусы' }
  },
  delivery: {
    id: 'delivery',
    label: 'Пятница',
    emoji: '🍕',
    tokensFrom: 'brand-tokens',
    menuSection: 'delivery',
    loyalty: 'gifts',
    logo: { src: '/friday-logo.svg', w: 160, h: 40, alt: 'Пятница' },
    authLogo: { src: '/friday-logo.svg', box: 140, wide: true },
    ticker: [
      'Пятница — доставка пиццы и роллов',
      '__DELIVERY_HOURS__',
      'Доставка ~45 мин',
      'vk.ru/fridaypizza39'
    ],
    chat: {
      greet: 'Привет! Я Ника, поддержка доставки «Пятница» 🍕 Спрашивайте — или позовите диспетчера.',
      hints: ['Зоны и стоимость доставки', 'Сколько ждать заказ?', 'Какие сейчас акции?', 'Где мой заказ?']
    },
    splash: { title: 'Пятница', sub: 'доставка пиццы и роллов' }
  },
  test: {
    id: 'test',
    label: 'Тестовый бренд',
    emoji: '🧪',
    tokensFrom: 'brand-tokens',
    menuSection: 'coffee',
    loyalty: 'stamps',
    logo: { src: '/test-brand.svg', w: 60, h: 60, alt: 'Тестовый бренд' },
    authLogo: { src: '/test-brand.svg', box: 60, wide: false },
    ticker: [
      'Тестовый бренд — проверка масштабируемости Фазы D',
      'Палитра из brand-tokens.css',
      'Третий независимый контекст'
    ],
    chat: {
      greet: 'Привет! Я тестовый ассистент 🧪 Готов к проверке.',
      hints: ['Как дела?', 'Тест масштабирования', 'Проверка токенов']
    },
    splash: { title: 'Тестовый бренд', sub: 'демонстрация Фазы D' }
  }
};

export function deliveryHoursTickerText(date = new Date()) {
  const cutoff=typeof window !== 'undefined' && window.deliveryInfo?.today;
  const localDate=new Date(date.getTime()+2*3600000).toISOString().slice(0,10);
  if (cutoff && cutoff.date === localDate && Number.isInteger(cutoff.cutoffMinutes) && cutoff.cutoffMinutes >= 0 && cutoff.cutoffMinutes < 1440) {
    const time=String(Math.floor(cutoff.cutoffMinutes/60)).padStart(2,'0')+':'+String(cutoff.cutoffMinutes%60).padStart(2,'0');
    const next=window.deliveryInfo?.days?.find(day=>Number(day.offset)>1&&!day.closed);
    const nextText=next?' · Предзаказы на '+next.date.slice(8,10)+'.'+next.date.slice(5,7):'';
    return (cutoff.closed||cutoff.cutoffMinutes===0?'Сегодня не работаем':'Сегодня приём заказов до '+time)+nextText;
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Kaliningrad',
    month: 'numeric',
    weekday: 'short',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const month = Number(values.month);
  if (month >= 5 && month <= 9) return 'Ежедневно 11:00–22:00';

  const weekdayNames = {
    Mon: 'понедельник', Tue: 'вторник', Wed: 'среда', Thu: 'четверг',
    Fri: 'пятница', Sat: 'суббота', Sun: 'воскресенье',
  };
  const close = ['Mon', 'Tue', 'Wed', 'Thu'].includes(values.weekday) ? '21:00' : '22:00';
  return 'Сегодня, ' + weekdayNames[values.weekday] + ': 11:00–' + close;
}
export function brandConfig(id) {
  return BRANDS[id] || BRANDS.coffee;
}

/* window-шим для легаси-потребителей и инлайн-скриптов (контракт F1.3) */
if (typeof window !== 'undefined') {
  window.BRANDS = BRANDS;
  window.deliveryHoursTickerText = deliveryHoursTickerText;
  window.brandConfig = brandConfig;
}
