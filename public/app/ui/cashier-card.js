/* Ф3.4: перенесено из fix-views.js (закрытие карточки гостя) */
(function(){
  var acts=document.querySelector('#custCard .acts');
  if(!acts||document.getElementById('custClose'))return;
  var b=document.createElement('button');b.id='custClose';b.className='btn ghost';b.textContent='✕ Закрыть карточку';
  b.onclick=function(){if(typeof window.clearCustomerCard==='function')window.clearCustomerCard();};
  acts.appendChild(b);
})();