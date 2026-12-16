// Enda källan för huvudmenyn: samma val på desktop, surfplatta och mobil, både i SPA:n (web/index.html)
// och i de serverrenderade sidorna (seo-pages.ts). Ändra bara här. scripts/check-nav.mjs kontrollerar live-sajten.
export const NAV_ITEMS: { href: string; label: string; primary: boolean }[] = [
  { href: "/", label: "Auktioner", primary: true },
  { href: "/slutar-snart", label: "Slutar snart", primary: true },
  { href: "/#prisberakning", label: "Prisberäkning", primary: true },
  { href: "/#auktionshus", label: "Auktionshus", primary: true },
  { href: "/guide", label: "Guider", primary: true },
  { href: "/varde", label: "Vad är det värt?", primary: false },
  { href: "/statistik", label: "Prisstatistik", primary: false },
  { href: "/#faq", label: "Vanliga frågor", primary: false },
  { href: "/api", label: "API", primary: false },
  { href: "/mcp", label: "MCP", primary: false },
];
const a = (i: { href: string; label: string }) => `<a href="${i.href}">${i.label}</a>`;
/** Desktop (≥1100 px): vanliga val i listen, resten under "Mer". Samma uppsättning som mobilmenyn. */
export const navBarHtml = (): string =>
  `<div class="ds-navlinks">${NAV_ITEMS.filter((i) => i.primary).map(a).join("")}<details class="ds-more"><summary>Mer</summary><div class="ds-more-menu">${NAV_ITEMS.filter((i) => !i.primary).map(a).join("")}</div></details></div>`;
/** Surfplatta + mobil (<1100 px): hela listan i hamburgarmenyn. */
export const navMobileHtml = (): string =>
  `<div class="ds-mnav" id="dsMNav" aria-label="Mobilnavigering">${NAV_ITEMS.map(a).join("")}</div>`;
export const menuBtnHtml = (): string =>
  `<button class="ds-menubtn" id="dsMenuBtn" type="button" aria-expanded="false" aria-controls="dsMNav" aria-label="Öppna meny"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>`;
export const NAV_CSS = `
.ds-navlinks{display:flex;align-items:center;gap:22px;margin:0 auto 0 28px}
.ds-navlinks>a,.ds-more>summary{font-size:14px;font-weight:600;letter-spacing:.1px;color:var(--ds-variant,#555);white-space:nowrap;cursor:pointer;list-style:none}
.ds-navlinks>a:hover,.ds-more>summary:hover{color:var(--ds-primary,#1d4ed8)}
.ds-more{position:relative}.ds-more>summary::-webkit-details-marker{display:none}
.ds-more>summary::after{content:" ▾";font-size:11px}
.ds-more-menu{position:absolute;top:calc(100% + 10px);left:-10px;min-width:210px;display:flex;flex-direction:column;background:#fff;border:1px solid #e6e4de;border-radius:10px;box-shadow:0 14px 28px -14px rgba(0,0,0,.3);padding:6px;z-index:60}
.ds-more-menu a{padding:9px 12px;font-size:14px;font-weight:600;color:#1c1a16;border-radius:6px;white-space:nowrap}
.ds-more-menu a:hover{background:#f3f2ee}
.ds-menubtn{display:none}.ds-mnav{display:none}
@media(max-width:1099px){
  .ds-navlinks{display:none!important}
  .ds-menubtn{display:inline-flex!important;align-items:center;justify-content:center;width:40px;height:40px;flex:none;margin-left:auto;border:1px solid var(--ds-outline-variant,#d8d6cf);border-radius:8px;background:var(--ds-lowest,#fff);color:var(--ds-primary,#1d4ed8);cursor:pointer}
  .ds-menubtn svg{width:20px;height:20px}
  .ds-mnav.open{display:flex!important;flex-direction:column;gap:2px;border-top:1px solid var(--ds-outline-variant,#d8d6cf);background:var(--ds-surface,#fff);padding:12px max(16px,env(safe-area-inset-left,0px));max-height:calc(100dvh - 56px);overflow-y:auto}
  .ds-mnav a{padding:10px 0;font-size:15px;font-weight:600;color:var(--ds-on-surface,#1c1a16)}
}`;
export const NAV_JS = `(function(){var b=document.getElementById('dsMenuBtn'),m=document.getElementById('dsMNav');if(!b||!m||b.dataset.nav)return;b.dataset.nav=1;b.addEventListener('click',function(){var o=m.classList.toggle('open');b.setAttribute('aria-expanded',String(o));b.setAttribute('aria-label',o?'Stäng meny':'Öppna meny')});m.addEventListener('click',function(e){if(e.target.closest('a')){m.classList.remove('open');b.setAttribute('aria-expanded','false')}});document.addEventListener('click',function(e){var d=document.querySelector('.ds-more[open]');if(d&&!d.contains(e.target))d.removeAttribute('open')})})();`;
