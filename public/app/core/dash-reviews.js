/* public/app/core/dash-reviews.js — owner-only order feedback pane. */

(function attachOrderReviewStylesheet() {
  if (document.getElementById('dashReviewsStyles')) return;
  const link = document.createElement('link');
  link.id = 'dashReviewsStyles';
  link.rel = 'stylesheet';
  link.href = '/app/ui/dash-reviews.css';
  document.head.appendChild(link);
})();

const reviewHost = document.getElementById('dashReviews');
const reviewFrom = document.getElementById('dashReviewFrom');
const reviewTo = document.getElementById('dashReviewTo');
const reviewRating = document.getElementById('dashReviewRating');
const reviewBrand = document.getElementById('dashReviewBrand');
const reviewApply = document.getElementById('dashReviewApply');
const reviewReset = document.getElementById('dashReviewReset');
const reviewStatus = document.getElementById('dashReviewsStatus');
const reviewSummary = document.getElementById('dashReviewSummary');
const reviewList = document.getElementById('dashReviewList');
const reviewMore = document.getElementById('dashReviewsMore');
const reviewDialog = document.getElementById('dashReviewDetailDialog');
const reviewDialogClose = document.getElementById('dashReviewDetailClose');
const reviewDialogContent = document.getElementById('dashReviewDetailContent');
const reviewDialogSubtitle = document.getElementById('dashReviewDetailSubtitle');

let reviewCursor = null;
let reviewLoading = false;
let reviewRevision = 0;
let reviewDetailRevision = 0;
let reviewAppliedQuery = null;
function reviewSession() {
  return JSON.stringify([window.__authSessionRevision || 0, window.USER_TOKEN || null, window.me?.id ?? null, window.me?.role ?? null]);
}
function reviewAuthorized() { return window.me?.role === 'admin' && document.documentElement.getAttribute('data-staff-role') === 'admin'; }

function formatReviewDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Дата неизвестна';
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kaliningrad',
  }).format(date);
}

function reviewStars(value) {
  const rating = Math.max(0, Math.min(5, Number(value) || 0));
  return '★'.repeat(rating) + '☆'.repeat(5 - rating);
}

function reviewQuery(includeCursor = false) {
  const params = new URLSearchParams();
  if (reviewFrom?.value) params.set('from', reviewFrom.value);
  if (reviewTo?.value) params.set('to', reviewTo.value);
  if (reviewRating?.value) params.set('rating', reviewRating.value);
  if (reviewBrand?.value) params.set('brand', reviewBrand.value);
  if (includeCursor && reviewCursor) {
    params.set('beforeAt', reviewCursor.beforeAt);
    params.set('beforeId', reviewCursor.beforeId);
  }
  return params.toString();
}

function renderReviewSummary(summary = {}) {
  if (!reviewSummary) return;
  const total = Number(summary.total) || 0;
  const average = summary.average === null || summary.average === undefined ? '—' : Number(summary.average).toFixed(2);
  const distribution = summary.distribution || {};
  const distributionText = [5, 4, 3, 2, 1].map(rating =>
    '<span class="dashReviewDistributionItem">' + rating + '★ <b>' + (Number(distribution[rating]) || 0) + '</b></span>'
  ).join('');
  reviewSummary.innerHTML =
    '<div class="dashReviewMetric"><strong>' + esc(average) + ' / 5</strong><span>Средняя оценка</span></div>' +
    '<div class="dashReviewMetric"><strong>' + total + '</strong><span>Учитываемых отзывов</span></div>' +
    '<div class="dashReviewMetric"><strong>' + (Number(distribution[1]) || 0) + ' / ' + (Number(distribution[2]) || 0) + '</strong><span>Оценки 1 и 2 звезды</span><div class="dashReviewDistribution">' + distributionText + '</div></div>';
}

function renderReviewRows(rows, append = false) {
  if (!reviewList) return;
  if (!append) reviewList.innerHTML = '';
  if (!rows.length && !append) {
    reviewList.innerHTML = '<div class="bt"><b>Пока нет отзывов</b><div class="btOwn">Когда клиент оценит выполненный заказ в Telegram, отзыв появится здесь.</div></div>';
    return;
  }
  const html = rows.map(row => {
    const comment = String(row.comment || '').trim();
    const rating = Number(row.rating) || 0;
    const brandLabel = row.brand === 'coffee' ? '…и кофе' : 'Пятница';
    const validity = Number(row.is_valid) === 1 && Number(row.is_counted) === 1 ? '' : '<span class="dashReviewMeta">Не учитывается в статистике</span>';
    return '<article class="dashReviewRow" data-review-id="' + esc(row.id) + '" data-rating="' + rating + '">' +
      '<div><h4>Заказ #' + esc(row.order_no) + ' · ' + esc(brandLabel) + '</h4>' +
        '<div class="dashReviewMeta">' + esc(formatReviewDate(row.rating_at)) + ' · ' + esc(String(row.order_method || '')) + '</div>' +
        '<div class="dashReviewStars" aria-label="' + rating + ' из 5 звёзд">' + reviewStars(rating) + '</div>' +
        (comment ? '<div class="dashReviewComment">' + esc(comment) + '</div>' : '<div class="dashReviewNoComment">Без текстового комментария</div>') +
        validity +
      '</div><button type="button" class="btn ghost" data-open-review="' + esc(row.id) + '">Заказ #' + esc(row.order_no) + '</button>' +
    '</article>';
  }).join('');
  reviewList.insertAdjacentHTML('beforeend', html);
}

async function loadOrderReviews(reset = true) {
  if (!reviewHost) return;
  if (!reviewAuthorized()) {
    reviewStatus.textContent = 'Просмотр отзывов доступен только владельцу.';
    return;
  }
  const filter = reviewQuery(false);
  if (!reset && filter !== reviewAppliedQuery) reset = true;
  if (!reset && (reviewLoading || !reviewCursor)) return;
  reviewLoading = true;
  const revision = ++reviewRevision, session = reviewSession();
  const isCurrent = () => revision === reviewRevision && session === reviewSession() && reviewAuthorized();
  reviewMore.disabled = true;
  if (reset) {
    reviewCursor = null;
    reviewAppliedQuery = null;
    reviewMore.hidden = true;
    reviewSummary.innerHTML = '';
    reviewList.innerHTML = '';
    reviewStatus.textContent = 'Загружаем отзывы…';
  } else {
    reviewMore.disabled = true;
  }

  try {
    const query = reviewQuery(!reset);
    const response = await api('/admin/reviews' + (query ? '?' + query : ''));
    if (!isCurrent()) return;
    if (filter !== reviewQuery(false)) {
      return loadOrderReviews(true);
    }
    reviewAppliedQuery = filter;
    const rows = Array.isArray(response.reviews) ? response.reviews : [];
    renderReviewSummary(response.summary || {});
    renderReviewRows(rows, !reset);
    reviewCursor = response.nextCursor || null;
    reviewMore.hidden = !response.hasMore;
    reviewStatus.textContent = rows.length
      ? (response.hasMore ? 'Отзывы загружены. Можно открыть следующую страницу.' : 'Показаны все отзывы по выбранным фильтрам.')
      : (reset ? 'По выбранным фильтрам отзывов нет.' : 'Больше отзывов нет.');
  } catch (error) {
    if (isCurrent()) {
      reviewStatus.textContent = 'Не удалось загрузить отзывы: ' + (error.message || 'ошибка запроса');
      if (reset) reviewList.innerHTML = '<div class="bt">Не удалось получить список. Проверьте соединение и повторите запрос.</div>';
    }
  } finally {
    if (isCurrent()) {
      reviewLoading = false;
      reviewMore.disabled = false;
    }
  }
}

async function openReviewDetails(id) {
  if (!reviewDialog || !id || !reviewAuthorized()) return;
  const revision = ++reviewDetailRevision, session = reviewSession();
  const isCurrent = () => revision === reviewDetailRevision && session === reviewSession() && reviewAuthorized() && reviewDialog.open;
  reviewDialogContent.innerHTML = '<p>Загружаем сведения о заказе…</p>';
  reviewDialogSubtitle.textContent = '';
  if (!reviewDialog.open) reviewDialog.showModal();
  try {
    const response = await api('/admin/reviews/' + encodeURIComponent(id));
    if (!isCurrent()) return;
    const review = response.review || {};
    const order = response.order || {};
    const items = Array.isArray(order.items) ? order.items : [];
    const itemHtml = items.map(item =>
      '<li>' + esc(item.qty || 1) + '× ' + esc(item.name || 'Позиция') +
      (item.opt ? ' (' + esc(item.opt) + ')' : '') + '</li>'
    ).join('');
    reviewDialogSubtitle.textContent = 'Заказ #' + String(review.order_no || order.no || '—') + ' · ' + formatReviewDate(review.rating_at);
    reviewDialogContent.innerHTML =
      '<section><b>Оценка</b><div class="dashReviewStars">' + reviewStars(review.rating) + '</div>' +
      (String(review.comment || '').trim()
        ? '<p class="dashReviewComment">' + esc(review.comment) + '</p>'
        : '<p class="dashReviewNoComment">Клиент оставил только оценку.</p>') +
      '</section><hr /><section><b>Сведения о заказе #' + esc(order.no || review.order_no) + '</b>' +
      '<p>Дата: ' + esc(formatReviewDate(order.created)) + '</p>' +
      '<p>Статус: ' + esc(order.status || 'неизвестен') + ' · Получение: ' + esc(order.method || '—') + '</p>' +
      '<p>Время: ' + esc(order.slot || '—') + '</p>' +
      '<p>Адрес: ' + esc([order.place, order.address].filter(Boolean).join(', ') || 'Самовывоз / не указан') + '</p>' +
      '<p><b>Сумма:</b> ' + esc(fmt(Number(order.total) || 0)) + '</p>' +
      (itemHtml ? '<ul class="reviewOrderItems">' + itemHtml + '</ul>' : '<p>Состав заказа недоступен.</p>') +
      (order.comment ? '<p><b>Комментарий к заказу:</b> ' + esc(order.comment) + '</p>' : '') +
      '</section>';
  } catch (error) {
    if (!isCurrent()) return;
    reviewDialogContent.innerHTML = '<p>Не удалось загрузить сведения: ' + esc(error.message || 'ошибка запроса') + '</p>';
  }
}

if (reviewHost) {
  reviewApply?.addEventListener('click', () => loadOrderReviews(true));
  reviewReset?.addEventListener('click', () => {
    if (reviewFrom) reviewFrom.value = '';
    if (reviewTo) reviewTo.value = '';
    if (reviewRating) reviewRating.value = '';
    if (reviewBrand) reviewBrand.value = '';
    loadOrderReviews(true);
  });
  reviewMore?.addEventListener('click', () => loadOrderReviews(false));
  reviewList?.addEventListener('click', event => {
    const button = event.target.closest('[data-open-review]');
    if (button) openReviewDetails(button.dataset.openReview);
  });
  reviewDialogClose?.addEventListener('click', () => reviewDialog.close());
  reviewDialog?.addEventListener('close', () => { if (!reviewDialog.open) reviewDetailRevision++; });
  reviewDialog?.addEventListener('click', event => {
    if (event.target === reviewDialog) reviewDialog.close();
  });
}

let lastReviewSession = reviewSession();
window.ztBus?.on('auth:user-changed', () => {
  if (lastReviewSession === reviewSession()) return;
  lastReviewSession = reviewSession();
  reviewRevision++;
  reviewDetailRevision++;
  reviewLoading = false;
  reviewCursor = null;
  reviewAppliedQuery = null;
  if (reviewHost) {
    reviewList.innerHTML = '';
    reviewSummary.innerHTML = '';
    reviewStatus.textContent = '';
    reviewMore.hidden = true;
    if (reviewDialog?.open) reviewDialog.close();
    reviewDialogContent.innerHTML = '';
    reviewDialogSubtitle.textContent = '';
  }
});
window.loadOrderReviews = loadOrderReviews;
