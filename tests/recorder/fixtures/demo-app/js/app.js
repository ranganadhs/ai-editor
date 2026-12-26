// Shared by every page of the demo app: sign-in guard, dropdowns, toast, modal helpers.
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
if (!location.pathname.endsWith('/index.html') && location.pathname !== '/' && !sessionStorage.getItem('user')) location.replace('index.html');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function toast(msg, ms = 1600) {
  const t = $('#toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), ms);
}
function openModal(id) { $('#' + id).classList.add('open'); }
function closeModal(id) { $('#' + id).classList.remove('open'); }
document.addEventListener('DOMContentLoaded', () => {
  const user = sessionStorage.getItem('user');
  const who = $('#who');
  if (who && user) who.textContent = user;
  const here = location.pathname.split('/').pop();
  $$('.side nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === here));
  const bell = $('#bell');
  if (bell) bell.addEventListener('click', (e) => { e.stopPropagation(); $('#notes').classList.toggle('open'); });
  document.addEventListener('click', () => $('#notes')?.classList.remove('open'));
  $('#signout')?.addEventListener('click', () => { sessionStorage.removeItem('user'); location.href = 'index.html'; });
});
