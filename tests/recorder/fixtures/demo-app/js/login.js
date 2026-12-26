const form = document.getElementById('login');
const field = (id) => document.getElementById(id);
function check() {
  let ok = true;
  const email = field('email').value.trim();
  const pw = field('password').value;
  field('email-err').textContent = '';
  field('password-err').textContent = '';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { field('email-err').textContent = 'Enter a valid email address.'; ok = false; }
  if (pw.length < 8) { field('password-err').textContent = 'Password must be at least 8 characters.'; ok = false; }
  return ok;
}
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!check()) return;
  const btn = field('signin');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>Signing in…';
  await new Promise((r) => setTimeout(r, 700));
  sessionStorage.setItem('user', field('email').value.trim());
  location.href = 'dashboard.html';
});
field('toggle-password').addEventListener('click', () => {
  const p = field('password');
  p.type = p.type === 'password' ? 'text' : 'password';
});
