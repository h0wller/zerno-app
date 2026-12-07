import { db } from '../db/connection.js';
import { addHist, logEv, cust } from './helpers.js';
import { verifyPendingGuestOwnership } from './customers.js';
import { sendPush } from '../services/push.js';
import { APP_URL } from '../services/telegram.js';
import { stampBar, cupWord, splitStamps, LOYALTY_STAMP_GOAL } from '../utils/loyalty-helpers.js';

export { stampBar, cupWord };

export function grant(cid, by, afterCommit = action => action()) {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(cid);
  if (!c) return null;
  c.stamps++; c.cups++;
  db.prepare('UPDATE customers SET stamps=?,cups=? WHERE id=?').run(c.stamps, c.cups, cid);
  addHist(cid, `Штамп ${c.stamps} из ${LOYALTY_STAMP_GOAL}`, by);
  let ten = false;
  if (c.stamps >= LOYALTY_STAMP_GOAL) {
    c.stamps = 0; c.free++; ten = true;
    db.prepare('UPDATE customers SET stamps=?,free=? WHERE id=?').run(0, c.free, cid);
    addHist(cid, '🎉 10-й кофе — подарок начислен', 'Система');
  }
  logEv(c.name, ten ? '10-й кофе — подарок начислен' : `+1 штамп → ${c.stamps} из ${LOYALTY_STAMP_GOAL}`);
  const f = db.prepare('SELECT * FROM customers WHERE id=?').get(cid);
  const baseAppUrl = APP_URL || 'https://friday.andcoffee.online';
  const bonusKb = {
    inline_keyboard: [[
      { text: '☕ Открыть карту штампов', web_app: { url: baseAppUrl + '/?src=tg&brand=coffee&tab=bonus' } }
    ]]
  };

  afterCommit(() => {
  if (ten) {
    sendPush(
      cid,
      { title: '🎁 Бесплатный кофе ваш!', text: `${stampBar(LOYALTY_STAMP_GOAL, LOYALTY_STAMP_GOAL)} ${LOYALTY_STAMP_GOAL}/${LOYALTY_STAMP_GOAL}\n\nВы собрали ${LOYALTY_STAMP_GOAL} штампов. Следующий, 10-й кофе — за наш счёт! Покажите QR кассиру ☕🎉` },
      {
        inline_keyboard: [[
          { text: '📱 Показать QR кассиру', web_app: { url: baseAppUrl + '/?src=tg&brand=coffee&tab=bonus' } }
        ]]
      }
    );
  } else if (f.stamps === LOYALTY_STAMP_GOAL - 1) {
    sendPush(
      cid,
      { title: '🔥 Ещё один оплаченный кофе до подарка!', text: `${stampBar(f.stamps, LOYALTY_STAMP_GOAL)} ${f.stamps}/${LOYALTY_STAMP_GOAL}\n\nДо бесплатного кофе осталось 2 кофе: ещё один оплаченный кофе со штампом, затем 10-й кофе — за наш счёт! 🌊` },
      bonusKb
    );
  } else {
    const paidCoffeesLeft = LOYALTY_STAMP_GOAL - f.stamps;
    const totalCoffeesLeft = paidCoffeesLeft + 1;
    sendPush(
      cid,
      { title: '☕ Вам начислен штамп!', text: `${stampBar(f.stamps, LOYALTY_STAMP_GOAL)} ${f.stamps}/${LOYALTY_STAMP_GOAL}\n\nДо бесплатного кофе осталось ${totalCoffeesLeft} кофе: ещё ${paidCoffeesLeft} ${cupWord(paidCoffeesLeft)} с покупкой, затем следующий кофе — за наш счёт 🌊` },
      bonusKb
    );
  }
  });
  return { customer: cust(f), ten, msg: ten ? '10-й кофе — бесплатный подарок начислен' : `+1 штамп → ${f.stamps} из ${LOYALTY_STAMP_GOAL}` };
  
}
/**
 * Ядро начисления штампов: один UPDATE и расчёт подарков.
 * Не пишет историю/журнал и не открывает транзакцию — это делает вызывающий,
 * чтобы составное начисление (например, приветственный бонус) осталось одной атомарной операцией.
 * @param {string} cid - id клиента.
 * @param {number} n - сколько штампов начислить.
 * @returns {{ten: boolean, addedFree: number, stamps: number, free: number, name: string, added: number}|null}
 *   null, если клиента нет или n <= 0.
 */
export function applyStamps(cid, n) {
  const add = Math.floor(Number(n) || 0);
  const c = db.prepare('SELECT id, name, stamps, free FROM customers WHERE id=?').get(cid);
  if (!c || add <= 0) return null;
  const r = splitStamps(c.stamps, c.free, add);
  db.prepare('UPDATE customers SET stamps=?, free=? WHERE id=?').run(r.stamps, r.free, cid);
  return { ten: r.gotFree, addedFree: r.addedFree, stamps: r.stamps, free: r.free, name: c.name, added: add };
}

/**
 * Начисляет n штампов одним UPDATE в транзакции: 9 и больше — складываются в подарки,
 * остаток остаётся на карте. cups не трогает (это счётчик реально выпитых чашек, его пишет grant).
 * Пишет ровно одну запись в историю и НЕ отправляет пуш: текст уведомления знает только вызывающий.
 * @param {string} cid - id клиента.
 * @param {number} n - сколько штампов начислить.
 * @param {string} [by] - автор операции для истории.
 * @returns {{customer: object, ten: boolean, addedFree: number}|null} null, если клиента нет или n <= 0.
 */
export function grantStamps(cid, n, by = 'Система') {
  let r = null;
  const apply = db.transaction(() => {
    r = applyStamps(cid, n);
    if (!r) return;
    addHist(cid, `Начислено ${r.added} шт. → ${r.stamps}/${LOYALTY_STAMP_GOAL}${r.addedFree ? `, подарок(ов): +${r.addedFree}` : ''}`, by);
    logEv(r.name, `+${r.added} штампов → ${r.stamps}/${LOYALTY_STAMP_GOAL}`);
  });
  apply();
  if (!r) return null;
  return { customer: cust(db.prepare('SELECT * FROM customers WHERE id=?').get(cid)), ten: r.ten, addedFree: r.addedFree };
}

export function redeem(cid, by, item, afterCommit = action => action()) {
  // Условное уменьшение в одной транзакции исключает двойное списание
  // последнего подарка при конкурентных запросах из кассы и профиля гостя.
  const updatedCustomer = db.transaction(() => {
    const changed = db.prepare(
      'UPDATE customers SET free=free-1 WHERE id=? AND free>0'
    ).run(cid);
    if (!changed.changes) return null;

    const c = db.prepare('SELECT * FROM customers WHERE id=?').get(cid);
    if (!c) return null;
    addHist(cid, `🎁 Списан бесплатный кофе: ${item || 'классика'} (осталось ${c.free})`, by);
    logEv(c.name, 'списан бесплатный кофе: ' + (item || 'классика'));
    return cust(db.prepare('SELECT * FROM customers WHERE id=?').get(cid));
  })();
  if (!updatedCustomer) return null;

  const baseAppUrl = APP_URL || 'https://friday.andcoffee.online';
  const leftFree = Number(updatedCustomer.free) || 0;
  const freeText = leftFree > 0 ? `\nДоступных подарков: ${leftFree}` : '';
  afterCommit(() => sendPush(
    cid,
    { title: '🎁 Бесплатный кофе получен!', text: `Списан подарок: ${item || 'кофе'}.${freeText}\nСпасибо, что вы с нами 🌊` },
    {
      inline_keyboard: [[
        { text: '☕ Открыть меню', web_app: { url: baseAppUrl + '/?src=tg&brand=coffee' } }
      ]]
    }
  ));
  return { customer: updatedCustomer };
}

export function grantWelcome(cid, _by) {
  return db.transaction(() => {
    const c = db.prepare('SELECT * FROM customers WHERE id=?').get(cid);
    if (!c) return null;
    if (c.role === 'guest') verifyPendingGuestOwnership(db,cid);
    if (c.welcome) return null;
    db.prepare('UPDATE customers SET welcome=1, verified=1 WHERE id=?').run(cid);
    // Приветственные бонусы (9 оплаченных штампов = напиток, первая доставка бесплатно) выдаёт grantBonus по настройке админа.
    return { customer: cust(db.prepare('SELECT * FROM customers WHERE id=?').get(cid)) };
  }).immediate();
}