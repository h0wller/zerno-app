const KALININGRAD_OFFSET = '+02:00';

export function getKaliningradDayStartIso(date) {
  const value = String(date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const instant = new Date(value + 'T00:00:00' + KALININGRAD_OFFSET);
  return Number.isNaN(instant.getTime()) ? null : instant.toISOString();
}

export function selectDelayAllOrders(db, today, dayStart) {
  if (!today || !dayStart) return [];
  return db.prepare(`
    SELECT * FROM orders
    WHERE status IN ('new','accept','cook','way')
      AND (
        (is_preorder=0 AND created>=?)
        OR (is_preorder=1 AND preorder_date=?)
      )
    ORDER BY no
  `).all(dayStart, today);
}

export function isDelayEligibleOrder(order, today, dayStart) {
  if (!order || !today || !dayStart) return false;
  if (!['new', 'accept', 'cook', 'way'].includes(String(order.status || ''))) return false;
  if (Number(order.is_preorder) === 1) return String(order.preorder_date || '') === today;
  return String(order.created || '') >= dayStart;
}
