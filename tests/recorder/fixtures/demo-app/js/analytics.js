const c = $('#bars').getContext('2d');
const data = [['Jan', 62], ['Feb', 71], ['Mar', 55], ['Apr', 88], ['May', 76], ['Jun', 94]];
c.fillStyle = '#4f46e5';
data.forEach(([m, v], i) => {
  c.fillRect(40 + i * 80, 220 - v * 2, 50, v * 2);
  c.fillStyle = '#0f172a';
  c.font = '14px sans-serif';
  c.fillText(m, 48 + i * 80, 242);
  c.fillStyle = '#4f46e5';
});
