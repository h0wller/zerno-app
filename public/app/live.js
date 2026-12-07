/* public/app/live.js — Ф3.14b: живые обновления заказов/профиля (поллинги + zpush).
Было fix-views.js секция 12. */
(function(){
'use strict';
var lastMineSig='',lastProfileSig='';
function authAlive(){return !window.__ztAuthDead&&!!localStorage.getItem('zt_user');}
function sessionKey(){return JSON.stringify([Number(window.__authSessionRevision)||0,window.USER_TOKEN||null,window.me?.id??null]);}
function isCurrentSession(key){return authAlive()&&key===sessionKey();}

async function refreshOrdersLive(){
  if(document.visibilityState!=='visible'||!authAlive()||!window.me)return;
  var session=sessionKey();
  try{
    if(window.mode==='orders'&&window.me&&['cashier','admin','dispatch'].includes(window.me.role)){
      // orders.js owns the paginated snapshot and coalesces overlapping polls.
      if(typeof window.renderOrders==='function')await window.renderOrders(true);
      if(!isCurrentSession(session)||window.mode!=='orders')return;
    }
    var panel = document.getElementById('panel');
    var profileTab = document.getElementById('pvProfile');
    var profileVisible = panel && profileTab && !profileTab.hidden &&
      (window.innerWidth > 1180 || panel.classList.contains('open'));
    if(window.me&&profileVisible&&window.mode!=='cashier'&&window.mode!=='orders'){
      var mineUserKey=String(window.me.id||window.me.phone||'');
      var m=await api('/orders/mine');
      if(!isCurrentSession(session)||!window.me||mineUserKey!==String(window.me.id||window.me.phone||''))return;
      var orders=Array.isArray(m.orders)?m.orders:[];
      var msig=session+'|'+mineUserKey+'|'+orders.map(function(o){return o.no+':'+o.status;}).join(',');
      if(msig!==lastMineSig){
        lastMineSig=msig;
        if(typeof window.updateMyOrdersCache==='function')window.updateMyOrdersCache(orders);
        loadMyOrders();
      }
    }
  }catch(e){}
}

async function refreshProfileLive(){
  if(!authAlive()||!window.me||document.visibilityState!=='visible')return;
  var session=sessionKey();
  var notifyRevision=window.getNotifyRevision?.();
  try{
    var r=await api('/me');
    if(!isCurrentSession(session)||!r||!r.customer||String(r.customer.id)!==String(window.me.id)||notifyRevision!==window.getNotifyRevision?.())return;
    var sig=session+'|'+r.customer.verified+':'+r.customer.stamps+':'+r.customer.free+':'+r.customer.welcome+':'+r.customer.tg+':'+r.customer.notify_tg+':'+r.customer.notify_web;
    if(sig!==lastProfileSig || r.customer.notify_tg!==window.me.notify_tg || r.customer.notify_web!==window.me.notify_web){
      lastProfileSig=sig;
      window.me=r.customer;
      if(typeof window.syncNotifyAll==='function')window.syncNotifyAll();
      if(typeof renderProfile==='function')renderProfile();
      if(typeof renderVerifyNote==='function')renderVerifyNote();
    }
  }catch(e){}
}

if(window.ordersPoll){clearInterval(window.ordersPoll);window.ordersPoll=null;}
window.ordersPoll=setInterval(refreshOrdersLive,15000);
setInterval(refreshProfileLive,45000);

document.addEventListener('visibilitychange',function(){refreshOrdersLive();refreshProfileLive();});
addEventListener('focus',function(){refreshOrdersLive();refreshProfileLive();});
addEventListener('online',function(){refreshOrdersLive();refreshProfileLive();});
addEventListener('pageshow',function(e){
  if(e.persisted){
    refreshOrdersLive();
    refreshProfileLive();
    if(typeof window.syncBrandViews==='function')window.syncBrandViews();
  }
});

// Keep polling as a fallback, but let a push wake the UI immediately.
if(navigator.serviceWorker)navigator.serviceWorker.addEventListener('message',function(e){
  if(e.data&&e.data.type==='zpush'){refreshOrdersLive();refreshProfileLive();}
});
})();
