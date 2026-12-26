const frame = $('#widget');
frame.src = (window.WIDGET_ORIGIN || '') + '/widget.html';
$$('.acc-head').forEach((h) => h.addEventListener('click', () => h.nextElementSibling.classList.toggle('open')));
// a closed shadow root: rrweb cannot see inside it
class XSecret extends HTMLElement {
  connectedCallback() {
    const r = this.attachShadow({ mode: 'closed' });
    r.innerHTML = '<p style="margin:0;color:#64748b">Support PIN: <b>4821</b></p>';
  }
}
customElements.define('x-secret', XSecret);
