const MAX_OTP_ENTRIES = 5000;
const FLOW_CAPACITY = Object.freeze({ registrationLaunch:1200, registrationProof:800, activation:1500, login:1500 });
const MAX_REGISTRATION_LAUNCH_PER_NETWORK=8;

function flowOf(key) {
  if (key.startsWith('regtg:')) return 'registrationLaunch';
  if (/^(reg:|regchat:|regpoll:)/.test(key)) return 'registrationProof';
  if (/^tgactivate(?:-chat|-user)?:/.test(key)) return 'activation';
  return 'login';
}
const MAX_OTP_ENTRY_BYTES = 8192;
const SWEEP_INTERVAL_MS = 10 * 1000;

/**
 * Хранилище краткоживущих OTP/poll-сессий.
 * Коды и pollToken остаются только в памяти; записи очищаются по expires и ограничены по размеру.
 */
class ExpiringOtpStore extends Map {
  constructor() {
    super();
    this.nextSweepAt = 0;
  }

  prune(now = Date.now(), force = false) {
    if (!force && now < this.nextSweepAt && this.size < MAX_OTP_ENTRIES) return;
    for (const [key, entry] of super.entries()) {
      if (Number.isFinite(entry?.expires) && now >= entry.expires) super.delete(key);
    }
    this.nextSweepAt = now + SWEEP_INTERVAL_MS;
  }

  get(key) {
    const entry = super.get(key);
    if (Number.isFinite(entry?.expires) && Date.now() >= entry.expires) {
      super.delete(key);
      return undefined;
    }
    this.prune();
    return entry;
  }

  has(key) {
    const entry = super.get(key);
    if (Number.isFinite(entry?.expires) && Date.now() >= entry.expires) {
      super.delete(key);
      return false;
    }
    this.prune();
    return super.has(key);
  }

  canFit(keys) {
    const now = Date.now();
    this.prune(now);
    const distinct = new Set(keys);
    const fits = () => {
      const added = [...distinct].filter(key => !super.has(key));
      if (this.size + added.length > MAX_OTP_ENTRIES) return false;
      const counts = {registrationLaunch:0,registrationProof:0,activation:0,login:0};
      for (const key of added) counts[flowOf(key)]++;
      for (const key of super.keys()) counts[flowOf(key)]++;
      return Object.keys(FLOW_CAPACITY).every(flow => counts[flow] <= FLOW_CAPACITY[flow]);
    };
    if (fits()) return true;
    this.prune(now, true);
    return fits();
  }

  tryRegistrationLaunch(key,value,network) {
    this.prune(Date.now(),true);
    let count=0;
    for (const [storedKey,entry] of super.entries()) {
      if (storedKey.startsWith('regtg:') && entry.network===network) count++;
    }
    if (count>=MAX_REGISTRATION_LAUNCH_PER_NETWORK) return false;
    return this.trySetMany([[key,{...value,network}]]);
  }

  // Allocate all keys for a logical operation or none. Never evict live state.
  trySetMany(entries) {
    if (entries.some(([key,value]) => typeof key !== 'string' ||
      Buffer.byteLength(key,'utf8') + Buffer.byteLength(JSON.stringify(value) ?? '','utf8') > MAX_OTP_ENTRY_BYTES)) return false;
    if (!this.canFit(entries.map(([key]) => key))) return false;
    for (const [key, value] of entries) super.set(key, value);
    return true;
  }

  set(key, value) {
    if (!this.trySetMany([[key, value]])) throw new RangeError('OTP store capacity reached');
    return this;
  }
}

export const otpStore = new ExpiringOtpStore();

/** Проверяет, что OTP-состояние существует и ещё не истекло. */
export function isOtpLive(entry, now = Date.now()) {
  return !!entry && Number.isFinite(entry.expires) && now < entry.expires;
}

/**
 * Одноразово получает и удаляет OTP-состояние, только если оно актуально
 * и удовлетворяет условию проверки.
 */
export function consumeOtp(key, predicate, now = Date.now()) {
  // Read the raw Map entry so an explicit test/verification timestamp controls
  // expiry instead of ExpiringOtpStore.get() silently substituting Date.now().
  const entry = Map.prototype.get.call(otpStore, key);
  if (!isOtpLive(entry, now) || !predicate(entry)) return null;
  Map.prototype.delete.call(otpStore, key);
  return entry;
}
