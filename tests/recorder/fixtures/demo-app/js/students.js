const ROWS = [
  ['Priya Sharma', 'priya.sharma@acme.test', '+91 98765 43210', 'Computer Science', 'Active'],
  ['Arjun Rao', 'arjun.rao@acme.test', '+91 91234 56780', 'Mechanical', 'Active'],
  ['Meera Nair', 'meera.nair@acme.test', '+91 99887 77665', 'Civil', 'On leave'],
  ['Sanjay Kumar', 'sanjay.kumar@acme.test', '+91 90000 11122', 'Computer Science', 'Active'],
  ['Ananya Iyer', 'ananya.iyer@acme.test', '+91 98450 12345', 'Electronics', 'Active'],
  ['Vikram Singh', 'vikram.singh@acme.test', '+91 97000 54321', 'Mechanical', 'On leave'],
  ['Kavya Reddy', 'kavya.reddy@acme.test', '+91 96666 88899', 'Civil', 'Active'],
  ['Rohit Das', 'rohit.das@acme.test', '+91 95555 00011', 'Electronics', 'Active'],
];
const PER = 5;
let query = '', asc = true, page = 0, loaded = false;
const body = $('#rows');
function view() {
  let rows = ROWS.filter((r) => r[0].toLowerCase().includes(query) || r[1].toLowerCase().includes(query));
  rows = rows.sort((a, b) => (asc ? 1 : -1) * a[0].localeCompare(b[0]));
  const pages = Math.max(1, Math.ceil(rows.length / PER));
  page = Math.min(page, pages - 1);
  body.innerHTML = rows.slice(page * PER, page * PER + PER).map((r) =>
    `<tr><td><input type="checkbox" aria-label="select ${r[0]}" style="width:auto"></td><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td><td>${r[3]}</td><td><span class="pill ${r[4] === 'Active' ? 'ok' : 'warn'}">${r[4]}</span></td></tr>`).join('');
  $('#count').textContent = `${rows.length} students · page ${page + 1} of ${pages}`;
}
(async () => {
  await wait(1500);
  $('#skeleton-rows').remove();
  loaded = true;
  view();
})();
$('#search').addEventListener('input', (e) => { query = e.target.value.toLowerCase(); page = 0; if (loaded) view(); });
$('#sort-name').addEventListener('click', () => { asc = !asc; if (loaded) view(); });
// paging changes the address without loading a new document (a single-page-app style route)
$('#next').addEventListener('click', () => { page++; history.pushState({}, '', '?page=' + (page + 1)); if (loaded) view(); });
$('#prev').addEventListener('click', () => { page = Math.max(0, page - 1); history.pushState({}, '', '?page=' + (page + 1)); if (loaded) view(); });
$('#add-student').addEventListener('click', () => openModal('modal-add'));
$('#cancel-add').addEventListener('click', () => closeModal('modal-add'));
$('#save-student').addEventListener('click', () => {
  const name = $('#s-name').value.trim();
  const email = $('#s-email').value.trim();
  $('#s-name-err').textContent = name ? '' : 'Name is required.';
  if (!name) return;
  ROWS.unshift([name, email || `${name.toLowerCase().replace(/\s+/g, '.')}@acme.test`, '+91 90000 00000', $('#s-course').selectedOptions[0].text, 'Active']);
  closeModal('modal-add');
  view();
  toast(`Added ${name}`);
});
