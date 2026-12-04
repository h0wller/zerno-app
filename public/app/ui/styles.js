/* public/app/ui/styles.js — Ф3.2/P3: Runtime CSS-инжекции.
   Базовые компоненты вынесены в theme/*.css.
   Здесь остаются runtime-инспекции (z-index, адаптивные сетки и пульсы).
   MutationObserver panel-open перенесён в views.js (Ф5.70). */
(function () {
  "use strict";

  /* ── 1. Runtime-слои: z-index и layout ── */
  var css = document.createElement("style");
  css.id = "runtimeStyles";
  css.textContent =
    ".chat-fab{z-index:95!important}" +
    "@media(max-width:820px){body.panel-open .chat-fab{display:none}}" +
    ".modal{z-index:340!important}#orderTrackModal{z-index:1010!important}#qrModal{z-index:10005!important}";
  document.head.appendChild(css);

  /* ── 2. Пульс и активные состояния подсказок чата ── */
  var cssChat = document.createElement("style");
  cssChat.id = "chatPulseStyles";
  cssChat.textContent =
    ".pulse{animation:chatHintPulse 1.3s ease-in-out infinite;background:var(--tint-warm,#F3E2CE)!important;border-color:var(--flame)!important;color:#6B2A0E!important;font-weight:700}" +
    "@keyframes chatHintPulse{0%,100%{transform:scale(1);box-shadow:0 0 0 0 rgba(180,85,45,.45)}50%{transform:scale(1.05);box-shadow:0 0 0 10px rgba(180,85,45,0)}}" +
    "#chatHintsBar .chatHint.pulse{animation:hintPulse 1.2s ease-in-out 3}" +
    "@keyframes hintPulse{0%,100%{transform:scale(1)}50%{transform:scale(1.06);background:#FDE8E8;border-color:var(--status-danger)}}" +
    '#chatHintsBar .chatHint.armed,#chatHintsBar .chatHint[data-arm="1"]{background:var(--tint-danger)!important;border-color:var(--status-danger)!important;color:var(--status-danger)!important;font-weight:700}' +
    '#chatsToggle.chat-needs-attention[data-chat-brand="coffee"],#chatsToggle2.chat-needs-attention[data-chat-brand="coffee"]{border:2px solid #123A6B!important;background:#EAF2FA!important;color:#123A6B!important;font-weight:900!important;box-shadow:0 0 0 3px rgba(18,58,107,.14)}' +
    '#chatsToggleD.chat-needs-attention[data-chat-brand="delivery"],#chatsToggle2.chat-needs-attention[data-chat-brand="delivery"]{border:2px solid #C03B2A!important;background:#FCEBE7!important;color:#8E281E!important;font-weight:900!important;box-shadow:0 0 0 3px rgba(192,59,42,.16)}' +
    '#chatsToggle2.chat-needs-attention[data-chat-brand="all"]{border:2px solid #C03B2A!important;background:#FFF3D6!important;color:#3A2A1C!important;font-weight:900!important}' +
    '.chat-needs-attention.chat-new-signal{animation:staffChatIncoming 1.4s ease-in-out 1}' +
    '@keyframes staffChatIncoming{0%,100%{transform:translateY(0)}35%{transform:translateY(-3px);box-shadow:0 0 0 7px rgba(192,59,42,.16)}70%{transform:translateY(0)}}' +
    '@media(prefers-reduced-motion:reduce){.pulse,#chatHintsBar .chatHint.pulse,.chat-needs-attention.chat-new-signal{animation:none!important}}';
  document.head.appendChild(cssChat);
})();