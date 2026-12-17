const API_BASE = '/api';
const loginForm = document.getElementById('loginForm');
const loginError = document.getElementById('loginError');

// i18n init
_lang = detectLang();
document.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
document.documentElement.lang = _lang;

function showError(msg) {
    loginError.textContent = msg;
    loginError.classList.add('visible');
}

loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    loginError.classList.remove('visible');

    const formData = new FormData(loginForm);

    try {
        const response = await fetch(`${API_BASE}/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username: formData.get('username'),
                password: formData.get('password')
            })
        });

        if (!response.ok) {
            // A 5xx comes from nginx or the service worker while the API is down or the device is offline
            if (response.status >= 500 || response.headers.get('X-Ctrltab-Offline') === '1') {
                throw new Error(t('error.network'));
            }
            const err = await response.json().catch(() => ({}));
            // Prefer the translated text for a known error code
            const key = err.code ? `error.${err.code}` : null;
            throw new Error((key && t(key) !== key && t(key)) || err.error || t('error.login_failed'));
        }

        const data = await response.json();
        localStorage.setItem('ctrltab-token', data.token);
        localStorage.setItem('ctrltab-user', JSON.stringify(data.user));
        window.location.href = '/';
    } catch (err) {
        // fetch() itself failing means the server could not be reached
        showError(err instanceof TypeError ? t('error.network') : err.message);
    }
});

// If already logged in, redirect to app
(async function() {
    const token = localStorage.getItem('ctrltab-token');
    if (!token) return;

    try {
        const res = await fetch(`${API_BASE}/auth/verify`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        if (res.ok) window.location.href = '/';
    } catch {
        // Token invalid, stay on login page
    }
})();
