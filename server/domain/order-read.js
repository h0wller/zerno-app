import { ADDRESS_LIMITS } from './address.js';
import { MAX_DELIVERY_SLOT_BYTES } from './delivery-hours.js';

// The normalized key groups historical separator variants with new canonical slots.
// Oversized or malformed historical values are never sent to public callers.
export const COMPACT_SLOT_SQL = "replace(replace(replace(slot,' ',''),char(9),''),'-','–')";
export const VALID_COMPACT_SLOT_SQL = `${COMPACT_SLOT_SQL} GLOB '[0-9][0-9].[0-9][0-9]|[0-9][0-9]:[0-9][0-9]–[0-9][0-9]:[0-9][0-9]'`;

// Select only a bounded address from SQLite, not a large legacy TEXT value
// subsequently shortened in JS. Preserve the original value on disk.
export const ORDER_READ_COLUMNS = `
  id,no,cid,name,phone,method,place,
  CASE WHEN length(addr)>${ADDRESS_LIMITS.addr} OR instr(addr,char(0))>0
    THEN substr(addr,1,${ADDRESS_LIMITS.addr - 1}) || '…' ELSE addr END AS addr,
  CASE WHEN length(addr)>${ADDRESS_LIMITS.addr} OR instr(addr,char(0))>0 THEN 1 ELSE 0 END AS address_truncated,
  CASE WHEN length(CAST(slot AS BLOB))>${MAX_DELIVERY_SLOT_BYTES} OR instr(slot,char(0))>0
    THEN substr(slot,1,${MAX_DELIVERY_SLOT_BYTES-1}) || '…' ELSE slot END AS slot,
  pay,comment,items,total,discount,discount_label,fee,gifts,is_preorder,preorder_date,
  status,created,updated,status_changed_at,client_order_id,request_hash,promo,promodiscount,eta,by_staff
`;
