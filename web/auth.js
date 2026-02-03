const $ = (id) => document.getElementById(id);

const config = {
  gatewayUrl: localStorage.getItem('config.gatewayUrl') || 'http://localhost:3000',
  keycloakUrl: localStorage.getItem('config.keycloakUrl') || 'http://localhost:8080',
  keycloakRealm: localStorage.getItem('config.keycloakRealm') || 'media',
  keycloakClientId: localStorage.getItem('config.keycloakClientId') || 'media-api',
};

document.addEventListener('DOMContentLoaded', () => {
  const accessToken = localStorage.getItem('auth.accessToken');
  if (accessToken) {
    try {
      const payload = parseToken(accessToken);
      if (payload.exp && payload.exp * 1000 > Date.now()) {
        window.location.href = 'index.html';
        return;
      }
    } catch (e) {
      clearAuth();
    }
  }
  
  loadConfig();
  setupEventListeners();
});

function loadConfig() {
  if ($('gatewayUrl')) $('gatewayUrl').value = config.gatewayUrl;
  if ($('keycloakUrl')) $('keycloakUrl').value = config.keycloakUrl;
  if ($('keycloakRealm')) $('keycloakRealm').value = config.keycloakRealm;
  if ($('keycloakClientId')) $('keycloakClientId').value = config.keycloakClientId;
}

function saveConfig() {
  if ($('gatewayUrl')) config.gatewayUrl = $('gatewayUrl').value.replace(/\/$/, '');
  if ($('keycloakUrl')) config.keycloakUrl = $('keycloakUrl').value.replace(/\/$/, '');
  if ($('keycloakRealm')) config.keycloakRealm = $('keycloakRealm').value;
  if ($('keycloakClientId')) config.keycloakClientId = $('keycloakClientId').value;
  
  localStorage.setItem('config.gatewayUrl', config.gatewayUrl);
  localStorage.setItem('config.keycloakUrl', config.keycloakUrl);
  localStorage.setItem('config.keycloakRealm', config.keycloakRealm);
  localStorage.setItem('config.keycloakClientId', config.keycloakClientId);
}

function setupEventListeners() {
  if ($('btnLogin')) {
    $('btnLogin').addEventListener('click', handleLogin);
    $('loginPassword').addEventListener('keypress', (e) => {
      if (e.key === 'Enter') handleLogin();
    });
  }
  
  if ($('btnRegister')) {
    $('btnRegister').addEventListener('click', (e) => {
      e.preventDefault();
      handleKeycloakRegistration();
    });
  }
}

async function handleLogin() {
  saveConfig();
  
  const username = $('loginUsername').value.trim();
  const password = $('loginPassword').value;
  
  if (!username || !password) {
    showToast('Введите имя пользователя и пароль', 'error');
    return;
  }
  
  try {
    $('btnLogin').disabled = true;
    $('btnLogin').textContent = 'Вход...';
    
    const tokenUrl = `${config.keycloakUrl}/realms/${config.keycloakRealm}/protocol/openid-connect/token`;
    
    const body = new URLSearchParams();
    body.set('grant_type', 'password');
    body.set('client_id', config.keycloakClientId);
    body.set('username', username);
    body.set('password', password);
    body.set('scope', 'openid');
    
    const res = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    
    const data = await res.json();
    
    if (!res.ok) {
      throw new Error(data.error_description || data.error || 'Ошибка авторизации');
    }
    
    storeAuth(data.access_token, data.refresh_token);
    
    showToast('Успешный вход!', 'success');
    setTimeout(() => {
      window.location.href = 'index.html';
    }, 500);
    
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    if ($('btnLogin')) {
      $('btnLogin').disabled = false;
      $('btnLogin').textContent = 'Войти';
    }
  }
}

function handleKeycloakRegistration() {
  saveConfig();
  
  const redirectUri = encodeURIComponent(window.location.origin + window.location.pathname.replace('login.html', 'index.html'));
  const registrationUrl = `${config.keycloakUrl}/realms/${config.keycloakRealm}/protocol/openid-connect/registrations?client_id=${config.keycloakClientId}&response_type=code&scope=openid&redirect_uri=${redirectUri}`;
  
  window.location.href = registrationUrl;
}

function storeAuth(accessToken, refreshToken) {
  localStorage.setItem('auth.accessToken', accessToken);
  localStorage.setItem('auth.refreshToken', refreshToken);
}

function clearAuth() {
  localStorage.removeItem('auth.accessToken');
  localStorage.removeItem('auth.refreshToken');
}

function parseToken(token) {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Invalid token');
  const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
  return payload;
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function showToast(message, type = 'info') {
  const container = $('toastContainer');
  if (!container) return;
  
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  
  container.appendChild(toast);
  
  setTimeout(() => toast.classList.add('show'), 10);
  
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 300);
  }, 3000);
}

