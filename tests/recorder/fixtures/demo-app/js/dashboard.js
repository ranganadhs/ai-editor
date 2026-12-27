// KPI cards and the activity list start as skeletons and fill in after a simulated load.
const KPIS = [['Students', '2,481'], ['Attendance', '94.2%'], ['Fees collected', '₹18.4L'], ['Open tickets', '37']];
const ACTIVITY = [
  ['Priya Sharma paid the semester fee', '2 min ago'],
  ['New admission: Rahul Verma', '14 min ago'],
  ['Timetable updated for Section B', '1 h ago'],
  ['Exam schedule published', '3 h ago'],
];
(async () => {
  await wait(1200);
  $$('.kpi').forEach((el, i) => {
    $('.label', el).classList.remove('skeleton');
    $('.value', el).classList.remove('skeleton');
    $('.value', el).textContent = KPIS[i][1];
  });
  $('#bar').style.width = '72%';
  await wait(500);
  $('#chart').innerHTML = `<svg viewBox="0 0 400 140" width="100%" height="160" role="img" aria-label="Enrolment trend">
    <polyline fill="none" stroke="#4f46e5" stroke-width="3" points="0,110 60,90 120,95 180,60 240,70 300,35 360,40 400,20"/>
    <g fill="#4f46e5"><circle cx="0" cy="110" r="4"/><circle cx="180" cy="60" r="4"/><circle cx="400" cy="20" r="4"/></g></svg>`;
  await wait(600);
  $('#activity').innerHTML = ACTIVITY.map(([t, w]) => `<div class="switch"><span>${t}</span><span class="hint">${w}</span></div>`).join('');
})();
