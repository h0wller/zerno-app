/* public/app/menu-editor.js — Ф3.6: редактор меню (openEditor, exitEdit, editorFields) */
(function(){
'use strict';
let editorSaving = false;
const createScope = section => 'menu-create:' + section;
function menuIntent(section) {
  try { return window.adminIntent.read(createScope(section)); }
  catch (error) { toast(error.message, '⚠️'); return null; }
}
function syncEditorSaveLabel() {
  const button = document.getElementById('emSave');
  button.textContent = !edit?.id && menuIntent(brand) ? 'Повторить создание' : 'Сохранить';
}
async function saveMenuPayload(payload, section) {
  if (payload.id) return api('/menu/' + encodeURIComponent(payload.id), { method: 'PUT', body: payload });
  return window.adminIntent.send(createScope(section), '/menu', 'POST', payload, result => typeof result.id === 'string' && !!result.id);
}

var DCATSL = (typeof window !== 'undefined' && window.DCATS)
  ? window.DCATS
  : [
      ['pizza', '🍕', 'Пиццы'],
      ['rolls', '🍣', 'Роллы'],
      ['sets', '🍱', 'Сеты'],
      ['drinks', '🥤', 'Напитки'],
      ['sauces', '🥫', 'Допы и соусы']
    ].map(function (c) { return { id: c[0], e: c[1], l: c[2] }; });

function editorFields(){
  var isDeliv=(brand==='delivery');
  var isPizza=isDeliv&&edit&&edit.cat==='pizza';
  var pL=document.getElementById('emPrice').closest('label');
  var vL=document.getElementById('emVol').closest('label');
  var cL=document.getElementById('emCoffee').closest('label');
  if(pL)pL.style.display=isPizza?'none':'';
  if(vL)vL.style.display=isPizza?'none':'';
  if(cL)cL.style.display=isDeliv?'none':'';
  var ob=document.getElementById('emOptsBox');
  if(ob)ob.hidden=!isPizza;
}

/* Стоп-лист: админ — оба раздела, кассир — кофейня, диспетчер — доставка. */
function canStopMenu(targetBrand){
  if(!me || (mode!=='admin' && mode!=='guest'))return false;
  var section=targetBrand||brand;
  if(section==='test')section='coffee';
  if(me.role==='admin')return true;
  if(me.role==='cashier')return section==='coffee';
  if(me.role==='dispatch')return section==='delivery';
  return false;
}
/* Редактировать позиции (✏️, добавить, сохранить, удалить, порядок) может только админ; сервер проверяет то же. */
function canEditMenu(){
  return !!(me && me.role==='admin' && (mode==='admin'||mode==='guest'));
}
window.canStopMenu=canStopMenu;
window.canEditMenu=canEditMenu;

function openEditor(id){
  if(!canEditMenu() || editorSaving)return;
  var pool=(brand==='delivery')?DMENU:MENU;
  var src=id?pool.find(function(x){return x.id===id;}):null;
  const pending = !src && menuIntent(brand);
  edit=src?clone(src):pending?clone(pending.payload):{
    cat:brand==='delivery'?'pizza':'coffee',
    e:brand==='delivery'?'🍕':'☕',
    name:'',desc:'',comp:[],vol:'',price:0,tag:'',coffee:0,
    on:1,img:'',
    section:brand==='delivery'?'delivery':'coffee',
    opts:[]
  };
  document.getElementById('emTitle').textContent=src?'Редактировать позицию':pending?'Незавершённое создание':'Новая позиция';
  syncEditorSaveLabel();
  document.getElementById('emCat').innerHTML=(brand==='delivery'?DCATSL:CATS).map(function(c){
    return '<option value="'+c.id+'">'+c.e+' '+c.l+'</option>';
  }).join('');
  document.getElementById('emName').value=edit.name;
  document.getElementById('emCat').value=edit.cat;
  document.getElementById('emPrice').value=edit.price||'';
  document.getElementById('emVol').value=edit.vol||'';
  document.getElementById('emDesc').value=edit.desc||'';
  document.getElementById('emComp').value=(edit.comp||[]).join(', ');
  document.getElementById('emTag').value=edit.tag||'';
  document.getElementById('emEmoji').value=edit.e||'';
  document.getElementById('emCoffee').checked=!!edit.coffee;
  document.getElementById('emOn').checked=!!edit.on;
  document.getElementById('emDel').style.display=src?'':'none';
  document.getElementById('emDup').style.display=src?'':'none';
  var os=edit.opts||[];
  for(var i=0;i<4;i++){
    var w=document.getElementById('emOpt'+i+'w'),pp=document.getElementById('emOpt'+i+'p');
    if(w)w.value=os[i]?os[i].w.replace(' г',''):'';
    if(pp)pp.value=os[i]?os[i].p:'';
  }
  editorFields();
  renderZone();
  document.getElementById('emModal').classList.add('show');
  syncOverlay();
  setTimeout(function(){document.getElementById('emName').focus();},150);
}

function exitEdit(){
  if(!editMode)return;
  editMode=false;
  document.body.classList.remove('editing');
  var b=document.getElementById('editToggle');
  b.textContent='✏️ Редактировать';
  b.classList.remove('on');
  if(brand==='delivery')renderDeliveryMenu();
  else renderMenu();
}

// Экспорт глобалов
window.openEditor = openEditor;
window.exitEdit = exitEdit;

// Обработчики UI
document.getElementById('emCat').addEventListener('change',function(){
  if(edit)edit.cat=this.value;
  editorFields();
});

document.getElementById('emSave').onclick=async function(){
  if(editorSaving || !edit || !canEditMenu() || !document.getElementById('emModal').classList.contains('show'))return;
  const target=edit, section=brand, session=window.__authSessionRevision;
  const isCurrent=()=>edit===target && brand===section && window.__authSessionRevision===session && canEditMenu() && document.getElementById('emModal').classList.contains('show');
  const saveButton=document.getElementById('emSave');
  edit.name=document.getElementById('emName').value.trim()||'Без названия';
  edit.vol=document.getElementById('emVol').value.trim();
  edit.desc=document.getElementById('emDesc').value.trim();
  edit.comp=document.getElementById('emComp').value.split(',').map(function(s){return s.trim();}).filter(Boolean);
  edit.tag=document.getElementById('emTag').value;
  edit.e=document.getElementById('emEmoji').value.trim()||(brand==='delivery'?'🍕':'☕');
  edit.coffee=document.getElementById('emCoffee').checked?1:0;
  edit.on=document.getElementById('emOn').checked?1:0;
  edit.cat=document.getElementById('emCat').value;

  // ПРЕДОХРАНИТЕЛЬ: блокировка сохранения Base64 в базу
  if(edit.img && String(edit.img).startsWith('data:image')){
    toast('Нельзя сохранять фото как Base64! Дождитесь загрузки WebP на сервер.', '⚠️');
    return;
  }

  editorSaving=true;
  saveButton.disabled=true;
  try {
  if(brand==='delivery'){
    edit.section='delivery';
    if(edit.cat==='pizza'){
      var defs=[['25 см, пышное',25],['35 см, пышное',35],['25 см, тонкое',25],['35 см, тонкое',35]];
      edit.opts=defs.map(function(dd,i){
        var w=document.getElementById('emOpt'+i+'w').value.trim()||'0';
        var p=+document.getElementById('emOpt'+i+'p').value||0;
        return {l:dd[0],w:w+' г',p:p,sz:dd[1]};
      });
      edit.price='0';
    }else{
      edit.opts=[];
      edit.price=String(+document.getElementById('emPrice').value||0);
    }
    const payload=clone(target);
    const result=await saveMenuPayload(payload, section);
    if(!payload.id && result?.id)target.id=result.id;
    if(!isCurrent())return;
    dcat=payload.cat;
    await loadDelivery();
    if(isCurrent()){
      closeEditor();
      toast('«'+esc(payload.name)+'» сохранено · меню доставки обновлено','✅');
    }
    return;
  }

  var priceRaw=document.getElementById('emPrice').value.trim();
  edit.price=priceRaw.includes('/')?priceRaw:String(Math.max(0,Math.round(Number(priceRaw)||0)));
  edit.section='coffee';
  const payload=clone(target);
  const result=await saveMenuPayload(payload, section);
  if(!payload.id && result?.id)target.id=result.id;
  if(!isCurrent())return;
  cat=payload.cat;
  query='';
  document.getElementById('searchInput').value='';
  renderRail();
  await loadMenu();
  if(isCurrent()){
    closeEditor();
    toast('«'+esc(payload.name)+'» сохранено · меню обновлено для гостей','✅');
  }
  }catch(err){if(isCurrent())toast(err.message,'⚠️');}
  finally{editorSaving=false;saveButton.disabled=false;if(isCurrent())syncEditorSaveLabel();}
};

document.getElementById('editToggle').onclick=function(){
  editMode=!editMode;
  document.body.classList.toggle('editing',editMode);
  var b=document.getElementById('editToggle');
  b.textContent=editMode?'✔ Готово':(canEditMenu()?'✏️ Редактировать':'⛔ Стоп-лист');
  b.classList.toggle('on',editMode);
  if(brand==='delivery')renderDeliveryMenu();
  else renderMenu();
  if(editMode){
    toast(canEditMenu()?'Режим редактирования: ✏️ на карточке или тумблер «в меню»':'Стоп-лист: тумблер «в меню» на карточке','✏️');
    // F3.70: HTML5 DnD не работает на тач-устройствах — предупреждаем сразу при включении режима
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
      toast('Перетаскивание карточек — мышью на десктопе; на телефоне меняйте порядок на ПК', 'ℹ️');
    }
  }
};

})();
function canToggleStopList() { return !!(window.me && ['admin', 'cashier', 'dispatch'].includes(window.me.role)); }
window.canToggleStopList = canToggleStopList;
