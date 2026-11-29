/* server/routes/tg.js — module-08: Telegram bot webhook. */

import { Router } from 'express';
import { db } from '../db/connection.js';
import { tgSend, escapeTelegramHtml, TG_TOKEN, TG_WEBHOOK_SECRET, APP_URL } from '../services/telegram.js';
import { fmtPhone, ph10 } from '../utils/phone.js';
import { otpStore, consumeOtp } from '../utils/otp.js';
import { grantWelcome } from '../domain/loyalty.js';
import { grantBonusDetailed, findFreeDeliveryCode, QR_SOURCE } from '../domain/bonuses.js';
import { formatWelcomeBonusMessage } from '../domain/welcome-bonus-message.js';
import { formatTelegramBenefitsMessage } from '../domain/telegram-benefits-message.js';
import { cust, addHist, issueToken } from '../domain/helpers.js';
import { createCustomer } from '../domain/customers.js';
import { linkTelegram, findUniqueTelegramCustomer } from '../domain/telegram-link.js';
import { nowISO } from '../utils/id-time.js';
import { botIntent } from '../utils/bot-nlu.js';
import {
  applyOrderReviewRating,
  beginOrderReviewComment,
  skipOrderReviewComment,
  saveOrderReviewComment,
} from '../domain/order-reviews.js';

function getUniqueCustomerByTelegram(telegramId) {
  const result = findUniqueTelegramCustomer(db, telegramId);
  if (!result.ok) {
    console.error('[telegram] Duplicate Telegram ID detected; refusing ambiguous customer lookup.');
    return null;
  }
  return result.customer;
}

function telegramBenefitsMessage(customer) {
  let freeDeliveryCode = null;
  let deliveryStatus = 'known';
  try {
    freeDeliveryCode = findFreeDeliveryCode(customer.id);
  } catch (error) {
    deliveryStatus = 'unknown';
    console.error('[telegram] Failed to read personal delivery benefit status:', error.message);
  }
  return formatTelegramBenefitsMessage({ customer, freeDeliveryCode, deliveryStatus });
}

function welcomeKeyboard(c) {
  const rows = [
    [{ text: '☕ Кофейня — меню и штампы', web_app: { url: APP_URL + '/?src=tg&brand=coffee' } }],
    [{ text: '🍕 Пятница — доставка',     web_app: { url: APP_URL + '/?src=tg&brand=delivery' } }],
  ];
  if (c) {
    rows.push([
      { text: '📦 Мои заказы',    web_app: { url: APP_URL + '/?src=tg&brand=delivery&tab=orders' } },
      { text: '💬 Задать вопрос', callback_data: 'support_choose' },
    ]);
  } else {
    rows.push([{ text: '🔗 Привязать номер', callback_data: 'link_phone' }]);
  }
  return { inline_keyboard: rows };
}

async function answerCallback(cbId, text = '') {
  if (!cbId || !TG_TOKEN) return;
  const body = { callback_query_id: cbId };
  if (text) {
    body.text = String(text).slice(0, 180);
    body.show_alert = true;
  }
  await fetch(`https://api.telegram.org/bot${TG_TOKEN}/answerCallbackQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => {});
}
 server/routes/tg.js — module-08: Telegram bot webhook. */

import { Router } from 'express';
import { db } from '../db/connection.js';
import { tgSend, escapeTelegramHtml, TG_TOKEN, TG_WEBHOOK_SECRET, APP_URL } from '../services/telegram.js';
import { fmtPhone, ph10 } from '../utils/phone.js';
import { otpStore, consumeOtp } from '../utils/otp.js';
import { grantWelcome } from '../domain/loyalty.js';
import { grantBonusDetailed, findFreeDeliveryCode, QR_SOURCE } from '../domain/bonuses.js';
import { formatWelcomeBonusMessage } from '../domain/welcome-bonus-message.js';
import { formatTelegramBenefitsMessage } from '../domain/telegram-benefits-message.js';
import { cust, addHist, issueToken } from '../domain/helpers.js';
import { createCustomer } from '../domain/customers.js';
import { linkTelegram, findUniqueTelegramCustomer } from '../domain/telegram-link.js';
import { nowISO } from '../utils/id-time.js';
import { botIntent } from '../utils/bot-nlu.js';
import {
  applyOrderReviewRating,
  beginOrderReviewComment,
  skipOrderReviewComment,
  saveOrderReviewComment,
} from '../domain/order-reviews.js';

function getUniqueCustomerByTelegram(telegramId) {
  const result = findUniqueTelegramCustomer(db, telegramId);
  if (!result.ok) {
    console.error('[telegram] Duplicate Telegram ID detected; refusing ambiguous customer lookup.');
    return null;
  }
  return result.customer;
}

function telegramBenefitsMessage(customer) {
  let freeDeliveryCode = null;
  let deliveryStatus = 'known';
  try {
    freeDeliveryCode = findFreeDeliveryCode(customer.id);
  } catch (error) {
    deliveryStatus = 'unknown';
    console.error('[telegram] Failed to read personal delivery benefit status:', error.message);
  }
  return formatTelegramBenefitsMessage({ customer, freeDeliveryCode, deliveryStatus });
}

function welcomeKeyboard(c) {
  const rows = [
    [{ text: '☕ Кофейня — меню и штампы', web_app: { url: APP_URL + '/?src=tg&brand=coffee' } }],
    [{ text: '🍕 Пятница — доставка',     web_app: { url: APP_URL + '/?src=tg&brand=delivery' } }],
  ];
  if (c) {
    rows.push([
      { text: '📦 Мои заказы',    web_app: { url: APP_URL + '/?src=tg&brand=delivery&tab=orders' } },
      { text: '💬 Задать вопрос', callback_data: 'support_choose' },
    ]);
  } else {
    rows.push([{ text: '🔗 Привязать номер', callback_data: 'link_phone' }]);
  }
  return { inline_keyboard: rows };
}

async function answerCallback(cbId) {
  if (!cbId || !TG_TOKEN) return;
  await fetch(`https://api.telegram.org/bot${TG_TOKEN}/answerCallbackQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ callback_query_id: cbId }),
  }).catch(() => {});
}

function bonusKeyboard() {
  return { inline_keyboard: [
    [{ text: '☕ Открыть карту и QR', web_app: { url: APP_URL + '/?src=tg&brand=coffee&tab=bonus' } }],
    [{ text: '🍕 Открыть «Пятницу»', web_app: { url: APP_URL + '/?src=tg&brand=delivery' } }],
    [{ text: '🔄 Обновить статусы', callback_data: 'bonus' }],
  ]};
}

export function createTgRouter({ appKb }) {
  const tgRouter = Router();

  async function sendBonusInfo(targetChatId) {
    const c = getUniqueCustomerByTelegram(targetChatId);
    if (!c) {
      await tgSend(targetChatId, 'Сначала привяжите номер — нажмите кнопку ниже 👇', appKb());
      return;
    }
    await tgSend(targetChatId,
      '🎁 <b>Ваши преимущества</b>\n\n' + telegramBenefitsMessage(c),
      bonusKeyboard()
    );
  }

  async function sendLinkPhonePrompt(targetChatId) {
    await tgSend(targetChatId,
      'Привяжите номер телефона, чтобы видеть свою карту штампов и доступные предложения.\n\n' +
      'Если у вас <b>уже есть профиль</b> в приложении — нажмите кнопку ниже и поделитесь номером 👇',
      appKb()
    );
    await tgSend(targetChatId,
      'Если профиля ещё нет — создайте его в приложении (10 секунд):',
      { inline_keyboard: [[{ text: '📝 Создать профиль', web_app: { url: APP_URL + '/?src=tg&brand=coffee' } }]] }
    );
  }

  async function sendSupportMenu(targetChatId) {
    await tgSend(targetChatId, '💬 Служба заботы на связи. По какой теме вопрос?', {
      inline_keyboard: [
        [{ text: '🍕 Доставка — «Пятница»', callback_data: 'support_delivery' }],
        [{ text: '☕ Кофейня — «…и кофе»',  callback_data: 'support_coffee' }],
      ]
    });
  }

  async function sendMenuButtons(targetChatId) {
    await tgSend(targetChatId, 'Меню открывается прямо в Telegram 🍕☕', {
      inline_keyboard: [
        [{ text: '☕ Кофейня', web_app: { url: APP_URL + '/?src=tg&brand=coffee' } }],
        [{ text: '🍕 Доставка', web_app: { url: APP_URL + '/?src=tg&brand=delivery' } }],
      ],
    });
  }

  async function sendSupportChatLink(targetChatId, ctx, msgIdToEdit = null) {
    const label = ctx === 'delivery' ? '🍕 Доставка' : '☕ Кофейня';
    const openBtn = {
      inline_keyboard: [[
        { text: '💬 Открыть чат с поддержкой', web_app: { url: APP_URL + '/?src=tg&brand=' + ctx + '&tab=chat&ctx=' + ctx } }
      ]]
    };
    if (msgIdToEdit && TG_TOKEN) {
      await fetch('https://api.telegram.org/bot' + TG_TOKEN + '/editMessageText', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: targetChatId,
          message_id: msgIdToEdit,
          text: 'Открываю чат: ' + label,
          reply_markup: openBtn,
        }),
      }).catch(() => {});
    } else {
      await tgSend(targetChatId, 'Открываю чат: ' + label, openBtn);
    }
  }

  async function handleOrderReviewCallback(callback, data, chatId) {
    if (!data.startsWith('orv:') && !data.startsWith('orc:') && !data.startsWith('ors:')) return false;
    const senderId = String(callback.from?.id || '');
    const privateChat = callback.message?.chat?.type === 'private' &&
      senderId && senderId === chatId;
    if (!privateChat) {
      await answerCallback(callback.id, 'Оценить заказ может только получатель этого сообщения.');
      return true;
    }

    const ratingMatch = /^orv:([a-f0-9]{24}):([1-5])$/.exec(data);
    if (ratingMatch) {
      const [, token, value] = ratingMatch;
      const result = applyOrderReviewRating(db, token, senderId, Number(value), new Date());
      const feedback = {
        forbidden: 'Эта оценка предназначена другому получателю.',
        expired: 'Срок действия оценки истёк.',
        already_rated: 'Оценка этого заказа уже сохранена. Спасибо!',
        not_ready: 'Этот опрос больше недоступен.',
        not_found: 'Опрос не найден или уже недоступен.',
        invalid_rating: 'Выберите оценку от 1 до 5.',
      };
      if (result.status !== 'accepted') {
        await answerCallback(callback.id, feedback[result.status] || 'Не удалось сохранить оценку.');
        return true;
      }

      await answerCallback(callback.id, 'Спасибо за оценку!');
      await tgSend(chatId,
        'Спасибо за оценку! Хотите рассказать подробнее, что понравилось или что можно улучшить?',
        {
          inline_keyboard: [
            [{ text: 'Написать комментарий', callback_data: 'orc:' + token }],
            [{ text: 'Пропустить', callback_data: 'ors:' + token }],
          ],
        }
      );
      return true;
    }

    const commentMatch = /^orc:([a-f0-9]{24})$/.exec(data);
    if (commentMatch) {
      const result = beginOrderReviewComment(db, commentMatch[1], senderId, new Date());
      const feedback = {
        forbidden: 'Это действие доступно только получателю заказа.',
        expired: 'Срок действия отзыва истёк.',
        not_found: 'Опрос не найден.',
        closed: 'Этот шаг уже завершён.',
      };
      if (result.status !== 'accepted') {
        await answerCallback(callback.id, feedback[result.status] || 'Не удалось открыть поле комментария.');
        return true;
      }
      await answerCallback(callback.id, 'Напишите сообщение в ответ этому боту.');
      await tgSend(chatId, 'Напишите одним сообщением, что понравилось или что можно улучшить. Комментарий необязателен.');
      return true;
    }

    const skipMatch = /^ors:([a-f0-9]{24})$/.exec(data);
    if (skipMatch) {
      const result = skipOrderReviewComment(db, skipMatch[1], senderId, new Date());
      const feedback = {
        forbidden: 'Это действие доступно только получателю заказа.',
        expired: 'Срок действия отзыва истёк.',
        not_found: 'Опрос не найден.',
        closed: 'Этот шаг уже завершён.',
      };
      if (result.status !== 'skipped') {
        await answerCallback(callback.id, feedback[result.status] || 'Не удалось завершить опрос.');
        return true;
      }
      await answerCallback(callback.id, 'Спасибо! Оценка сохранена.');
      await tgSend(chatId, 'Спасибо! Будем рады видеть вас снова.');
      return true;
    }
    return false;
  }

  async function sendOrdersInfo(targetChatId) {
    const c = getUniqueCustomerByTelegram(targetChatId);
    if (!c) {
      await tgSend(targetChatId, 'Сначала привяжите профиль 👇', appKb());
      return;
    }
    await tgSend(targetChatId,
      '📦 Мои заказы открываются в приложении — статусы, состав и повтор одним тапом:',
      { inline_keyboard: [[{ text: '📦 Открыть мои заказы', web_app: { url: APP_URL + '/?src=tg&brand=delivery&tab=orders' } }]] }
    );
  }

  tgRouter.post('/api/tg/webhook', async (req, res) => {
    // Без секрета вебхук открыт для подделки подтверждений номера, поэтому без него не работаем вовсе.
    if (!TG_WEBHOOK_SECRET) {
      console.log('[tg] webhook отклонён: не задан TG_WEBHOOK_SECRET');
      return res.status(503).json({ error: 'webhook secret not configured' });
    }
    if (req.header('x-telegram-bot-api-secret-token') !== TG_WEBHOOK_SECRET)
      return res.status(403).json({ error: 'bad secret' });

    const u = req.body;
    res.json({ ok: true });
    if (!u) return;

    try {
      var _kind = u.callback_query ? 'callback' : (u.message ? (u.message.contact ? 'contact' : 'message') : 'other');
      var _body = u.callback_query ? (u.callback_query.data || '') : (u.message ? (u.message.text || (u.message.contact ? 'phone' : '')) : '');
      // В логах не пишем номера телефонов: маскируем всё, что похоже на телефон.
      const _safeBody = JSON.stringify(_body)
        .replace(/orv:[a-f0-9]{24}:[1-5]|orc:[a-f0-9]{24}|ors:[a-f0-9]{24}/g, '[order-review-callback]')
        .replace(/\+?\d[\d\s()-]{8,}\d/g, '[phone]').slice(0, 200);
      console.log('[tg] in  kind=' + _kind + '  body=' + _safeBody + '  from=' + (u.message ? u.message.chat.id : (u.callback_query ? u.callback_query.from.id : '?')));
    } catch (e) {}

    /* ────────────────────────── CALLBACK QUERY ────────────────────────── */
    if (u.callback_query) {
      const cb = u.callback_query;
      const chatId = String(cb.message?.chat?.id || cb.from?.id || '');
      const data = String(cb.data || '');
      if (!chatId) return;
      if (await handleOrderReviewCallback(cb, data, chatId)) return;
      await answerCallback(cb.id);

      if (data === 'bonus') {
        await sendBonusInfo(chatId);
        return;
      }
      if (data === 'orders') {
        await sendOrdersInfo(chatId);
        return;
      }
      if (data.startsWith('reorder_')) {
        const orderId = data.slice(8);
        await tgSend(chatId, 'Открываю корзину с тем же составом 🛒', {
          inline_keyboard: [[{ text: '🛒 Открыть корзину', web_app: { url: `${APP_URL}/?src=tg&brand=delivery&reorder=${orderId}` } }]],
        });
        return;
      }
      if (data.startsWith('call_')) {
        const orderId = data.slice(5);
        await tgSend(chatId, 'Открываю чат поддержки 💬', {
          inline_keyboard: [[{ text: '💬 Открыть чат', web_app: { url: `${APP_URL}/?src=tg&tab=chat&no=${orderId}` } }]],
        });
        return;
      }
      if (data === 'support_choose') {
        await sendSupportMenu(chatId);
        return;
      }
      if (data === 'support_delivery' || data === 'support_coffee') {
        await sendSupportChatLink(chatId, data === 'support_delivery' ? 'delivery' : 'coffee', cb.message?.message_id);
        return;
      }
      if (data === 'link_phone') {
        await sendLinkPhonePrompt(chatId);
        return;
      }
      return;
    }

    /* ────────────────────────── ОБЫЧНЫЕ СООБЩЕНИЯ ────────────────────────── */
    if (!u.message) return;
    const chatId = String(u.message.chat.id);
    const text = String(u.message.text || '').trim();

    const senderId = String(u.message.from?.id || '');
    const privateMessage = String(u.message.chat?.type || '') === 'private' && senderId === chatId;
    if (privateMessage && text && !text.startsWith('/')) {
      const savedReview = saveOrderReviewComment(db, senderId, text, new Date());
      if (savedReview.status === 'saved') {
        await tgSend(chatId, 'Спасибо за отзыв! Мы передали его команде «Пятницы».');
        return;
      }
    }

    if (text === 'link_phone' || text === 'bonus' || text === 'orders' ||
        text === 'support_choose' || text === 'support_delivery' || text === 'support_coffee') {
      const cbChatId = String(u.message.chat.id);

      if (text === 'support_choose') {
        await sendSupportMenu(cbChatId);
        return;
      }
      if (text === 'support_delivery' || text === 'support_coffee') {
        await sendSupportChatLink(cbChatId, text === 'support_delivery' ? 'delivery' : 'coffee');
        return;
      }
      if (text === 'link_phone') {
        await sendLinkPhonePrompt(cbChatId);
        return;
      }
      if (text === 'bonus') {
        await sendBonusInfo(cbChatId);
        return;
      }
      if (text === 'orders') {
        await sendOrdersInfo(cbChatId);
        return;
      }
    }

    if (text.startsWith('/start activate_')) {
      const token = text.slice(16).trim();
      const senderId = String(u.message.from?.id || '');
      const chatType = String(u.message.chat?.type || '');
      const challenge = otpStore.get('tgactivate:' + token);
      if (chatType !== 'private' || !senderId || senderId !== chatId) {
        await tgSend(chatId, 'Ссылку активации можно открыть только в личном чате с ботом.');
        return;
      }
      if (!challenge || !/^[a-f0-9]{48}$/.test(token)) {
        await tgSend(chatId, 'Ссылка активации устарела. Вернитесь в приложение и запросите новую.');
        return;
      }
      otpStore.set('tgactivate-chat:' + chatId, {
        token,
        customerId: String(challenge.customerId),
        phone: challenge.phone,
        expires: challenge.expires
      });
      await tgSend(chatId,
        'Чтобы активировать профиль, поделитесь своим номером кнопкой ниже. Он должен совпадать с номером, указанным в приложении.',
        appKb()
      );
      return;
    }

    if (text.startsWith('/start reg_')) {
      const token = text.slice(11).trim();
      if (String(u.message.chat?.type || '') !== 'private' || chatId !== String(u.message.from?.id || '')) {
        await tgSend(chatId, 'Регистрацию можно завершить только в личном чате с ботом.');
        return;
      }
      const st = otpStore.get('regtg:' + token);
      if (!st || Date.now() > st.expires) {
        tgSend(chatId, 'Ссылка для подтверждения устарела ⏳\nНажмите «Зарегистрироваться через Telegram» в приложении ещё раз.');
        return;
      }
      otpStore.set('regchat:' + chatId, {
        token, pollToken: st.pollToken || null, phone: st.phone,
        name: st.name || '', pin: st.pin || '', src: st.src || '', returnUrl: st.returnUrl || null,
        expires: st.expires
      });
      await tgSend(chatId, 'Чтобы завершить регистрацию, поделитесь своим номером кнопкой ниже 👇', appKb());
      return;
    }

    if (text === '/start') {
      const c = getUniqueCustomerByTelegram(chatId);
      const hello = c
        ? `С возвращением, <b>${escapeTelegramHtml(c.name)}</b>!\n\n` + telegramBenefitsMessage(c)
        : '☕ Привет! Я бот «…и кофе» и доставки «Пятница» 🌊🍕\n\n' +
          'Привяжите номер и создайте профиль. Доступные преимущества зависят от состояния профиля и условий акций; после подтверждения я покажу, что доступно.\n\n' +
          'Меню, профиль, заказы и чат поддержки — всё здесь 👇';
      await tgSend(chatId, hello, welcomeKeyboard(c));
      return;
    }

    if (text === '/menu') {
      await sendMenuButtons(chatId);
      return;
    }

    if (text === '/bonus') {
      await sendBonusInfo(chatId);
      return;
    }

    if (text === '/orders') {
      await sendOrdersInfo(chatId);
      return;
    }

    if (text === '/help') {
      await tgSend(chatId,
        '🤖 <b>Чем я могу помочь:</b>\n\n' +
        '• <b>Команды:</b>\n' +
        '/menu — меню кофейни и доставки\n' +
        '/bonus — мои штампы и подарки\n' +
        '/orders — мои заказы и статус\n' +
        '/start — главное меню\n\n' +
        '• <b>Или просто спросите меня словами:</b>\n' +
        '— «Сколько у меня штампов?»\n' +
        '— «Где мой заказ?»\n' +
        '— «Часы работы и адрес»\n' +
        '— «Позови оператора»',
        welcomeKeyboard(getUniqueCustomerByTelegram(chatId))
      );
      return;
    }

    if (u.message.contact) {
      const activation = otpStore.get('tgactivate-chat:' + chatId);
      if (activation) {
        const senderId = String(u.message.from?.id || '');
        const ownContact = !!senderId &&
          senderId === chatId &&
          String(u.message.contact.user_id || '') === senderId;
        if (!ownContact) {
          await tgSend(chatId, 'Нужно поделиться именно своим контактом через кнопку ниже.');
          return;
        }

        const contactPhone = fmtPhone(u.message.contact.phone_number);
        if (contactPhone !== fmtPhone(activation.phone)) {
          await tgSend(chatId, 'Номер не совпадает с номером профиля. Проверьте контакт и отправьте свой номер ещё раз.');
          return;
        }

        const challenge = consumeOtp(
          'tgactivate:' + activation.token,
          entry => String(entry.customerId) === String(activation.customerId) &&
            fmtPhone(entry.phone) === contactPhone
        );
        if (!challenge) {
          otpStore.delete('tgactivate-chat:' + chatId);
          await tgSend(chatId, 'Ссылка активации устарела. Вернитесь в приложение и запросите новую.');
          return;
        }

        const targetCust = db.prepare('SELECT * FROM customers WHERE id=?').get(challenge.customerId);
        if (!targetCust || targetCust.role !== 'guest' || fmtPhone(targetCust.phone) !== contactPhone) {
          otpStore.delete('tgactivate-chat:' + chatId);
          await tgSend(chatId, 'Не удалось найти ожидающий профиль. Запросите новую ссылку в приложении или обратитесь к кассиру.');
          return;
        }

        const linked = linkTelegram(db, targetCust.id, chatId);
        if (!linked.ok) {
          otpStore.delete('tgactivate-chat:' + chatId);
          await tgSend(chatId, 'Этот Telegram уже привязан к другому профилю или профиль связан с другим Telegram. Обратитесь к кассиру.');
          return;
        }

        const activationResult = db.prepare(
          'UPDATE customers SET verified=1, actcode=NULL WHERE id=? AND verified=0'
        ).run(targetCust.id);
        let bonusOutcome = { status: 'unknown' };
        if (activationResult.changes > 0) {
          // Preserve the existing activation eligibility rules; suppress the standalone push
          // because the complete, state-aware Telegram confirmation is sent below.
          bonusOutcome = grantBonusDetailed(
            targetCust.id,
            targetCust.src === QR_SOURCE ? 'qr' : 'signup',
            { notify: false }
          );
          addHist(targetCust.id, '✅ Профиль активирован через Telegram', 'Telegram');
        }

        otpStore.delete('tgactivate-chat:' + chatId);
        const userKey = 'tgactivate-user:' + String(targetCust.id);
        const userRequest = otpStore.get(userKey);
        if (userRequest?.token === activation.token) otpStore.delete(userKey);

        const refreshedCustomer = db.prepare('SELECT * FROM customers WHERE id=?').get(targetCust.id);
        const activationSummary = activationResult.changes > 0
          ? formatWelcomeBonusMessage(bonusOutcome)
          : 'Профиль был активирован ранее. Повторное начисление не выполнялось.';
        const benefitDetails = refreshedCustomer
          ? telegramBenefitsMessage(refreshedCustomer)
          : 'Не удалось загрузить состояние преимуществ. Откройте профиль в приложении и проверьте данные.';

        await tgSend(chatId,
          '✅ Номер подтверждён, профиль активирован.\n\n' +
          activationSummary + '\n\n' + benefitDetails,
          { remove_keyboard: true }
        );
        await tgSend(chatId, 'Вернитесь в приложение — вы вернётесь в свой профиль:', {
          inline_keyboard: [[
            { text: 'Вернуться в приложение', url: challenge.returnUrl }
          ]]
        });
        return;
      }

      const pend = otpStore.get('regchat:' + chatId);
      // Подтверждать номер может только тот, кто прислал СВОЙ контакт (user_id совпадает с отправителем).
      const ownContact = String(u.message.contact.user_id || '') === String(u.message.from?.id || '') && !!u.message.from?.id;
      if (pend && Date.now() < pend.expires && ownContact && String(u.message.chat?.type || '') === 'private' && chatId === String(u.message.from?.id || '')) {
        const contactPhone = fmtPhone(u.message.contact.phone_number);
        if (contactPhone === fmtPhone(pend.phone)) {
          const targetCust = db.prepare('SELECT * FROM customers WHERE phone=?').get(contactPhone);
          let bonusOutcome = { status: 'unknown' };
          if (targetCust) {
            const linked = linkTelegram(db, targetCust.id, String(chatId));
            if (!linked.ok) {
              await tgSend(chatId, 'Этот Telegram уже привязан к другому профилю. Напишите администратору, чтобы безопасно разобраться с аккаунтами.');
              return;
            }
            db.prepare('UPDATE customers SET verified=1 WHERE id=?').run(targetCust.id);
            if (!targetCust.welcome) grantWelcome(targetCust.id, 'Telegram');
            bonusOutcome = grantBonusDetailed(targetCust.id, targetCust.src === QR_SOURCE ? 'qr' : 'signup');
            addHist(targetCust.id, 'Вход через Telegram-подтверждение', 'Telegram');
          } else {
            const tgUserName = [u.message.from?.first_name, u.message.from?.last_name].filter(Boolean).join(' ');
            const newName = pend.name || tgUserName || 'Гость';
            const r = createCustomer(newName, contactPhone, pend.pin || '');
            if (!r.err && r.customer) {
              if (pend.src === QR_SOURCE) db.prepare('UPDATE customers SET src=? WHERE id=?').run(QR_SOURCE, r.customer.id);
              const linked = linkTelegram(db, r.customer.id, String(chatId));
              if (!linked.ok) {
                db.prepare('DELETE FROM customers WHERE id=?').run(r.customer.id);
                await tgSend(chatId, 'Не удалось привязать Telegram к новому профилю. Обратитесь к администратору.');
                return;
              }
              db.prepare('UPDATE customers SET verified=1, consent=? WHERE id=?').run(nowISO() + ' v1', r.customer.id);
              grantWelcome(r.customer.id, 'Telegram');
              bonusOutcome = grantBonusDetailed(r.customer.id, pend.src === QR_SOURCE ? 'qr' : 'signup');
              addHist(r.customer.id, 'Регистрация через Telegram', 'Telegram');
            }
          }

          const finalCust = db.prepare('SELECT * FROM customers WHERE phone=?').get(contactPhone);
          const sessionToken = finalCust ? issueToken(finalCust.id) : null;
          const custObj = finalCust ? cust(finalCust) : null;

          // Phone-keyed state is used only by signed Telegram initData linking.
          // Browser registration receives the session through its per-attempt pollToken.
          otpStore.set('reg:' + contactPhone, {
            code: null,
            confirmed: true,
            tgChat: chatId,
            expires: Date.now() + 10 * 60 * 1000
          });
          if (pend.pollToken && sessionToken && custObj) {
            otpStore.set('regpoll:' + pend.pollToken, {
              confirmed: true,
              token: sessionToken,
              customer: custObj,
              expires: Date.now() + 10 * 60 * 1000
            });
          }
          otpStore.delete('regchat:' + chatId);
          otpStore.delete('regtg:' + pend.token);

          await tgSend(chatId, '👍 Номер подтверждён', { remove_keyboard: true });
          // Browser registration completes through the one-time poll; never put the session token into its return URL.
          const authQuery = pend.returnUrl
            ? ''
            : (sessionToken ? '?auth_token=' + encodeURIComponent(sessionToken) : '?src=tg');
          const returnKeyboard = pend.returnUrl
            ? [[{ text: 'Вернуться в приложение', url: pend.returnUrl }]]
            : [
                [{ text: '☕ Открыть карту и QR', web_app: { url: APP_URL + authQuery + '&brand=coffee&tab=bonus' } }],
                [{ text: '🍕 Открыть «Пятницу»', web_app: { url: APP_URL + authQuery + '&brand=delivery' } }],
              ];

          const benefitDetails = finalCust
            ? telegramBenefitsMessage(finalCust)
            : 'Не удалось загрузить состояние преимуществ. Откройте профиль в приложении и проверьте данные.';
          await tgSend(chatId,
            '🎉 <b>Профиль готов, ' + escapeTelegramHtml(custObj ? custObj.name : '') + '!</b>\n\n' +
            formatWelcomeBonusMessage(bonusOutcome) + '\n\n' + benefitDetails +
            (pend.returnUrl
              ? '\n\nРегистрация завершена. Вернитесь в приложение по кнопке ниже.'
              : '\n\nВ браузере вход выполнился автоматически. Кнопки ниже открывают нужный раздел 👇'),
            { inline_keyboard: returnKeyboard }
          );
        } else {
          await tgSend(chatId, 'Номер не совпадает с указанным в приложении ⚠️ Нажмите кнопку ещё раз.');
        }
        return;
      }
    }

    const isPhoneInput = !!u.message.contact || (text && ph10(text).length === 10);
    if (isPhoneInput) {
      if (u.message.contact) {
        await tgSend(chatId, '👍 Номер получен', { remove_keyboard: true });
      }
      const rawPhone = u.message.contact ? u.message.contact.phone_number : text;
      const formatted = fmtPhone(rawPhone);
      // Привязывать Telegram к профилю можно только по СВОЕМУ контакту. Набранный номер не доказывает владение.
      const ownShare = !!(u.message.contact && u.message.from?.id &&
        String(u.message.contact.user_id || '') === String(u.message.from.id));
      if (!ownShare) {
        await tgSend(chatId, 'Чтобы привязать номер, нажмите «Поделиться номером» — так мы подтверждаем, что номер ваш.');
        return;
      }
      const c = db.prepare('SELECT * FROM customers WHERE phone=?').get(formatted);
      if (c) {
        const linked = linkTelegram(db, c.id, String(chatId));
        if (!linked.ok) {
          await tgSend(chatId, 'Этот Telegram уже привязан к другому профилю. Напишите администратору, чтобы безопасно разобраться с аккаунтами.');
          return;
        }
        let grantSummary = '';
        if (!c.welcome) {
          grantWelcome(c.id, 'Telegram');
          const bonusOutcome = grantBonusDetailed(c.id, c.src === QR_SOURCE ? 'qr' : 'signup');
          grantSummary = formatWelcomeBonusMessage(bonusOutcome) + '\n\n';
        }
        const refreshedCustomer = db.prepare('SELECT * FROM customers WHERE id=?').get(c.id);
        const benefitDetails = refreshedCustomer
          ? telegramBenefitsMessage(refreshedCustomer)
          : 'Не удалось загрузить состояние преимуществ. Откройте профиль в приложении и проверьте данные.';
        await tgSend(chatId,
          '✅ Готово, ' + escapeTelegramHtml(c.name) + '! Профиль привязан.\n\n' +
          grantSummary + benefitDetails,
          bonusKeyboard()
        );
      } else if (u.message.contact) {
        await tgSend(chatId,
          'Профиль с таким номером не найден ⚠️\n\nСоздайте его в приложении — займёт 10 секунд:',
          { inline_keyboard: [[{ text: '📝 Создать профиль', web_app: { url: APP_URL + '/?src=tg&brand=coffee' } }]] }
        );
      } else {
        await tgSend(chatId,
          'Профиль с номером ' + formatted + ' не найден ⚠️\n\nСоздайте его в приложении за 10 секунд. Возможность приветственных бонусов зависит от условий акции и настроек заведения.',
          { inline_keyboard: [[{ text: '📝 Создать профиль', web_app: { url: APP_URL + '/?src=tg&brand=coffee' } }]] }
        );
      }
      return;
    }

    const lower = text.toLowerCase();

    // F3.71: классификация намерений вынесена в чистый модуль server/utils/bot-nlu.js (юнит-тестируется без БД/сети)
    const intent = botIntent(lower);

    if (intent === 'support') {
      await sendSupportMenu(chatId);
      return;
    }

    if (intent === 'bonus') {
      await sendBonusInfo(chatId);
      return;
    }

    if (intent === 'orders') {
      await sendOrdersInfo(chatId);
      return;
    }

    if (intent === 'address') {
      await tgSend(chatId,
        '📍 <b>Наши заведения в пгт Янтарный:</b>\n\n' +
        '🌊 <b>Кофейня «…и кофе»</b>\n' +
        'Советская ул., 70г (на берегу моря)\n' +
        '⏰ Май–сентябрь: 8:00–21:00\n' +
        '⏰ Октябрь–апрель: 8:00–20:00\n\n' +
        '🍕 <b>Доставка пиццы «Пятница»</b>\n' +
        'Советская ул., 38А\n' +
        '⏰ Май–сентябрь: ежедневно 11:00–22:00\n' +
        '⏰ Октябрь–апрель: пн–чт 11:00–21:00, пт–вс 11:00–22:00 (~45 мин)\n' +
        '🛍 При самовывозе скидка −10%',
        {
          inline_keyboard: [
            [{ text: '☕ Меню кофейни', web_app: { url: APP_URL + '/?src=tg&brand=coffee' } }],
            [{ text: '🍕 Заказать доставку', web_app: { url: APP_URL + '/?src=tg&brand=delivery' } }],
          ]
        }
      );
      return;
    }

    if (intent === 'menu') {
      await sendMenuButtons(chatId);
      return;
    }

    const custCur = getUniqueCustomerByTelegram(chatId);
    await tgSend(chatId,
      'Я подскажу по меню, заказам и бонусам 🌊\nВыберите действие в меню ниже или напишите свой вопрос:',
      welcomeKeyboard(custCur)
    );
  });

  return tgRouter;
}
