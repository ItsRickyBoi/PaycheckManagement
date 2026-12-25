const form = document.getElementById('login-form');
const userEl = document.getElementById('username');
const passEl = document.getElementById('password');
const errEl = document.getElementById('login-error');
const submitBtn = document.getElementById('login-submit');
const themeBtn = document.getElementById('login-theme-toggle');

if (themeBtn && window.AppTheme) {
  themeBtn.addEventListener('click', () => {
    window.AppTheme.toggle();
  });
}

if (window.AppMotion) {
  window.AppMotion.animateEntrance('[data-login-anim]', { y: 14, stagger: 0.07, duration: 0.44 });
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  errEl.hidden = true;
  errEl.textContent = '';

  const username = userEl.value.trim();
  const password = passEl.value;
  if (!username || !password) {
    errEl.textContent = 'Enter your username and password.';
    errEl.hidden = false;
    return;
  }

  submitBtn.disabled = true;
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      errEl.textContent = data.message || 'Invalid username or password';
      errEl.hidden = false;
      return;
    }
    window.location.href = '/';
  } catch (_err) {
    errEl.textContent = 'Network error. Please try again.';
    errEl.hidden = false;
  } finally {
    submitBtn.disabled = false;
  }
});
