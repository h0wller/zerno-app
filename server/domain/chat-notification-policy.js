// Keep staff chat alerts limited to explicitly human-supported conversations.
export function shouldNotifyStaffForGuestMessage({
  humanRequested = false,
  activeHumanRequest = false,
  staffConnected = false,
} = {}) {
  return Boolean(humanRequested || activeHumanRequest || staffConnected);
}

export function staffRolesForChatContext(context) {
  if (context === 'delivery') return ['dispatch', 'admin'];
  if (context === 'coffee') return ['cashier', 'admin'];
  return [];
}

export function formatStaffChatNotification(context, messageText, { urgent = false } = {}) {
  const brand = context === 'delivery' ? '🍕 ПЯТНИЦА' : '☕ …и кофе';
  const text = ('Гость: ' + String(messageText || '').trim()).slice(0, 200);
  return {
    title: context === 'delivery' && urgent ? brand + ' · НОВОЕ СООБЩЕНИЕ' : brand + ' · Гость написал',
    text,
  };
}
