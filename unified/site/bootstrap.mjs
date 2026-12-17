// A deliberate entry boundary. Connected pages never import demo data or localStorage.
if (location.pathname === '/workspace/' || location.pathname === '/work.html') {
  document.querySelector('.labbar').hidden = true;
  document.querySelector('.labbar').style.display = 'none';
  document.body.dataset.concept = 'atlas';
  try { await import('./work-live.mjs'); }
  catch {
    document.querySelector('#root').textContent = 'Рабочее пространство недоступно. Обновите страницу или войдите заново.';
  }
} else {
  await import('./app.mjs');
}
