/* Read the operational queue in bounded keyset pages. Never publish a partial snapshot. */
export async function loadActiveOrderQueue(readPage, isCurrent) {
  const orders = [];
  const seen = new Set();
  const cursors = new Set();
  let path = '/orders';
  let previousNo = null;
  while (isCurrent()) {
    const page = await readPage(path);
    if (!isCurrent()) return null;
    if (!Array.isArray(page?.orders)) throw new Error('Некорректный ответ очереди заказов');
    for (const order of page.orders) {
      if (seen.has(order.id)) continue;
      seen.add(order.id);
      orders.push(order);
    }
    const no = page.nextBeforeNo, id = page.nextBeforeId;
    if (no == null && id == null) return orders;
    const cursor = JSON.stringify([no, id]);
    if (!Number.isSafeInteger(no) || no <= 0 || typeof id !== 'string' || !id ||
        (previousNo !== null && no > previousNo) || cursors.has(cursor) || !page.orders.length) {
      throw new Error('Invalid order queue cursor');
    }
    cursors.add(cursor);
    previousNo = no;
    path = '/orders?beforeNo=' + encodeURIComponent(no) + '&beforeId=' + encodeURIComponent(id);
  }
  return null;
}
