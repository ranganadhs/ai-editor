$$('.tab').forEach((t) => t.addEventListener('click', () => {
  $$('.tab').forEach((x) => x.classList.toggle('active', x === t));
  $$('.panel').forEach((p) => p.classList.toggle('active', p.id === t.dataset.panel));
}));
$$('.toggle').forEach((t) => t.addEventListener('click', () => t.setAttribute('aria-checked', t.getAttribute('aria-checked') === 'true' ? 'false' : 'true')));
$$('.acc-head').forEach((h) => h.addEventListener('click', () => h.nextElementSibling.classList.toggle('open')));
$('#save-settings').addEventListener('click', () => toast('Settings saved'));
// an open shadow root: rrweb can record this
class XBadge extends HTMLElement {
  connectedCallback() {
    const r = this.attachShadow({ mode: 'open' });
    r.innerHTML = '<style>span{background:#e0e7ff;color:#3730a3;border-radius:20px;padding:3px 12px;font-weight:600;font-size:13px}</style><span><slot></slot></span>';
  }
}
customElements.define('x-badge', XBadge);
