import crypto from 'node:crypto';
import { fmtPhone, ph10 } from './phone.js';

// Same lifetime as the in-memory registration store: process restarts invalidate
// outstanding invitations. Encrypt phone/Telegram identity rather than exposing
// them in a deep link; the entire start payload fits Telegram's 64-character limit.
const key = crypto.randomBytes(32);
const pollKey = crypto.randomBytes(32);
const AAD = Buffer.from('zerno:telegram-registration:v2');
const TTL_MS = 10 * 60 * 1000;
const pollFor = token => crypto.createHmac('sha256',pollKey).update(token).digest('hex');

export function issueRegistrationFallback({phone,src='',returnUrl=null,expectedTelegramId=null}, now=Date.now()) {
  const digits=ph10(phone);
  if (!/^\d{10}$/.test(digits)) return null;
  let expected=0n;
  try {
    if (expectedTelegramId !== null) {
      if (!/^[0-9]{1,17}$/.test(String(expectedTelegramId))) return null;
      expected=BigInt(expectedTelegramId);
      if (expected<=0n || expected>=2n**56n) return null;
    }
  } catch { return null; }
  const payload=Buffer.alloc(17);
  payload.writeUIntBE(Number(digits),0,5);
  payload.writeUInt32BE(Math.floor((now+TTL_MS)/1000),5);
  let flags=src==='qr'?1:0;
  if (returnUrl) flags|=new URL(returnUrl).searchParams.get('brand')==='delivery'?4:2;
  payload[9]=flags;
  const tg=Buffer.alloc(8);
  tg.writeBigUInt64BE(expected);
  tg.copy(payload,10,1);
  const nonce=crypto.randomBytes(12);
  const cipher=crypto.createCipheriv('aes-256-gcm',key,nonce);
  cipher.setAAD(AAD);
  const encrypted=Buffer.concat([cipher.update(payload),cipher.final()]);
  const token=Buffer.concat([nonce,encrypted,cipher.getAuthTag()]).toString('base64url');
  return {token,pollToken:pollFor(token),expires:payload.readUInt32BE(5)*1000};
}

export function readRegistrationFallback(token,appUrl,now=Date.now()) {
  if (typeof token!=='string' || !/^[A-Za-z0-9_-]{60}$/.test(token)) return null;
  try {
    const raw=Buffer.from(token,'base64url');
    if (raw.length!==45 || raw.toString('base64url')!==token) return null;
    const decipher=crypto.createDecipheriv('aes-256-gcm',key,raw.subarray(0,12));
    decipher.setAAD(AAD);
    decipher.setAuthTag(raw.subarray(29));
    const data=Buffer.concat([decipher.update(raw.subarray(12,29)),decipher.final()]);
    const expires=data.readUInt32BE(5)*1000;
    if (now>=expires || expires-now>TTL_MS) return null;
    const flags=data[9];
    const tg=Buffer.alloc(8);
    data.copy(tg,1,10);
    const expected=tg.readBigUInt64BE();
    const digits=String(data.readUIntBE(0,5)).padStart(10,'0');
    if (digits.length!==10) return null;
    const brand=flags&4?'delivery':flags&2?'coffee':null;
    const returnUrl=brand?new URL('/?src=tg&brand='+brand+'&tab=profile',appUrl).toString():null;
    return {phone:fmtPhone('+7'+digits),src:flags&1?'qr':'',expectedTelegramId:expected?String(expected):null,
      returnUrl,pollToken:pollFor(token),expires};
  } catch { return null; }
}
