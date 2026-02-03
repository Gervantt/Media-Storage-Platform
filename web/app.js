const $ = (id) => document.getElementById(id);
const $$ = (selector) => document.querySelectorAll(selector);
const config = {
  gatewayUrl: localStorage.getItem('config.gatewayUrl') || 'http://localhost:3000',
  keycloakUrl: localStorage.getItem('config.keycloakUrl') || 'http://localhost:8080',
  keycloakRealm: localStorage.getItem('config.keycloakRealm') || 'media',
  keycloakClientId: localStorage.getItem('config.keycloakClientId') || 'media-api',
};

let accessToken = localStorage.getItem('auth.accessToken') || '';
let refreshToken = localStorage.getItem('auth.refreshToken') || '';
let currentUser = null;
let currentFiles = [];
let currentPreviewFile = null;

document.addEventListener('DOMContentLoaded', () => {
  if (!accessToken) {
    redirectToLogin();
    return;
  }
  
  try {
    currentUser = parseToken(accessToken);
    
    if (currentUser.exp && currentUser.exp * 1000 < Date.now()) {
      refreshAccessToken().catch(() => {
        redirectToLogin();
      });
      return;
    }
    
    initializeApp();
    
  } catch (e) {
    clearAuth();
    redirectToLogin();
  }
});

function redirectToLogin() {
  window.location.href = 'login.html';
}

function initializeApp() {
  updateUserDisplay();
  setupEventListeners();
  refreshAllData();
}

function setupEventListeners() {
  $('btnLogout').addEventListener('click', handleLogout);
  
  $$('.nav-item').forEach(item => {
    item.addEventListener('click', () => {
      const tab = item.dataset.tab;
      switchTab(tab);
    });
  });
  
  $('btnRefreshFiles').addEventListener('click', loadFiles);
  $('btnRefreshStats').addEventListener('click', loadStats);
  $('btnRefreshUsers').addEventListener('click', loadUsers);
  $('btnRefreshHealth').addEventListener('click', checkHealth);
  $('btnClearLogs').addEventListener('click', clearLogs);
  
  $('filterType').addEventListener('change', applyFilter);
  
  setupDropZone();
  $('fileInput').addEventListener('change', handleFileSelect);
  
  $('closePreview').addEventListener('click', closePreviewModal);
  $('previewDownload').addEventListener('click', downloadCurrentFile);
  $('previewDelete').addEventListener('click', deleteCurrentFile);
  
  document.querySelector('.modal-backdrop')?.addEventListener('click', closePreviewModal);
}

function switchTab(tabName) {
  $$('.nav-item').forEach(item => {
    item.classList.toggle('active', item.dataset.tab === tabName);
  });
  
  $$('.tab-content').forEach(tab => {
    tab.classList.toggle('active', tab.id === `tab${capitalize(tabName)}`);
  });
  
  if (tabName === 'files') loadFiles();
  if (tabName === 'stats') loadStats();
  if (tabName === 'users') loadUsers();
  if (tabName === 'monitoring') checkHealth();
}

window.switchTab = switchTab;

async function refreshAccessToken() {
  if (!refreshToken) throw new Error('No refresh token');
  
  const tokenUrl = `${config.keycloakUrl}/realms/${config.keycloakRealm}/protocol/openid-connect/token`;

  const body = new URLSearchParams();
  body.set('grant_type', 'refresh_token');
  body.set('client_id', config.keycloakClientId);
  body.set('refresh_token', refreshToken);

  const res = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  
  const data = await res.json();
  
  if (!res.ok) {
    throw new Error(data.error_description || data.error || 'Token refresh failed');
  }
  
  accessToken = data.access_token;
  refreshToken = data.refresh_token || refreshToken;
  
  localStorage.setItem('auth.accessToken', accessToken);
  localStorage.setItem('auth.refreshToken', refreshToken);
  
  currentUser = parseToken(accessToken);
  
  return data;
}

function handleLogout() {
  clearAuth();
  showToast('Вы вышли из системы', 'info');
  setTimeout(() => {
    redirectToLogin();
  }, 500);
}

function clearAuth() {
  accessToken = '';
  refreshToken = '';
  localStorage.removeItem('auth.accessToken');
  localStorage.removeItem('auth.refreshToken');
}

function parseToken(token) {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Invalid token');
  const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
  return payload;
}

function updateUserDisplay() {
  if (currentUser) {
    $('userName').textContent = currentUser.name || currentUser.preferred_username || 'Пользователь';
    $('userEmail').textContent = currentUser.email || '';
  }
}

async function apiFetch(path, options = {}) {
  const url = config.gatewayUrl + path;
  const headers = new Headers(options.headers || {});
  
  if (accessToken) {
    headers.set('Authorization', `Bearer ${accessToken}`);
  }

  const res = await fetch(url, { ...options, headers });

  if (res.status === 401) {
    try {
      await refreshAccessToken();
      headers.set('Authorization', `Bearer ${accessToken}`);
      const retryRes = await fetch(url, { ...options, headers });
      return handleResponse(retryRes);
    } catch (e) {
      redirectToLogin();
      throw new Error('Session expired');
    }
  }
  
  return handleResponse(res);
}

async function handleResponse(res) {
  const contentType = res.headers.get('content-type') || '';
  let data;
  
  if (contentType.includes('application/json')) {
    data = await res.json().catch(() => null);
  } else {
    data = await res.text().catch(() => '');
  }

  if (!res.ok) {
    const errorMsg = typeof data === 'object' && data?.error ? data.error : `HTTP ${res.status}`;
    throw new Error(errorMsg);
  }

  return { res, data };
}

async function loadFiles() {
  try {
    const { data } = await apiFetch('/api/files');
    currentFiles = data || [];
    renderFiles(currentFiles);
    updateSidebarStats();
    log('📁 Файлы загружены', { count: currentFiles.length });
  } catch (error) {
    log('❌ Ошибка загрузки файлов', error.message);
    
    try {
      const { data } = await apiFetch('/api/db/files');
      currentFiles = data || [];
      renderFiles(currentFiles);
      updateSidebarStats();
      log('📁 Файлы загружены (прямой доступ к БД)', { count: currentFiles.length });
    } catch (e) {
      showToast('Не удалось загрузить файлы', 'error');
    }
  }
}

function renderFiles(files) {
  const container = $('filesList');
  
  if (!files || files.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📭</div>
        <p>Нет загруженных файлов</p>
        <button class="btn-primary" onclick="switchTab('upload')">Загрузить файл</button>
      </div>
    `;
    return;
  }
  
  container.innerHTML = files.map(file => `
    <div class="file-card" data-id="${file.id}">
      <div class="file-preview" onclick="openPreview('${file.id}')">
        ${getFilePreview(file)}
      </div>
      <div class="file-info">
        <div class="file-name" title="${escapeHtml(file.original_name)}">
          ${escapeHtml(file.original_name)}
        </div>
        <div class="file-meta">
          <span class="file-size">${formatBytes(file.size_bytes)}</span>
          <span class="file-date">${formatDate(file.created_at)}</span>
        </div>
        <div class="file-status">
          ${file.processed 
            ? '<span class="badge success">✓ Обработан</span>' 
            : '<span class="badge pending">⏳ В обработке</span>'}
        </div>
      </div>
      <div class="file-actions">
        <button class="btn-icon" onclick="downloadFile('${file.id}')" title="Скачать">⬇️</button>
        ${file.processed && file.thumbnail_key 
          ? `<button class="btn-icon" onclick="downloadThumbnail('${file.id}')" title="Миниатюра">🖼️</button>` 
          : ''}
        <button class="btn-icon danger" onclick="deleteFile('${file.id}')" title="Удалить">🗑️</button>
      </div>
    </div>
  `).join('');
}

function getFilePreview(file) {
  const mimeType = file.mime_type || '';
  
  if (mimeType.startsWith('image/') && file.thumbnail_key) {
    return `<div class="preview-thumb" style="background-image: url('${config.gatewayUrl}/api/files/${file.id}/thumbnail?token=${accessToken}')"></div>`;
  }
  
  if (mimeType.startsWith('image/')) return '<div class="preview-icon">🖼️</div>';
  if (mimeType.startsWith('video/')) return '<div class="preview-icon">🎬</div>';
  if (mimeType.startsWith('audio/')) return '<div class="preview-icon">🎵</div>';
  if (mimeType.includes('pdf')) return '<div class="preview-icon">📄</div>';
  if (mimeType.includes('zip') || mimeType.includes('rar')) return '<div class="preview-icon">📦</div>';
  if (mimeType.includes('text')) return '<div class="preview-icon">📝</div>';
  
  return '<div class="preview-icon">📎</div>';
}

function applyFilter() {
  const filterValue = $('filterType').value;
  let filtered = currentFiles;
  
  if (filterValue) {
    filtered = currentFiles.filter(f => {
      const mime = f.mime_type || '';
      switch (filterValue) {
        case 'image': return mime.startsWith('image/');
        case 'video': return mime.startsWith('video/');
        case 'audio': return mime.startsWith('audio/');
        case 'document': return mime.includes('pdf') || mime.includes('document') || mime.includes('text');
        default: return true;
      }
    });
  }
  
  renderFiles(filtered);
}

function updateSidebarStats() {
  $('totalFilesCount').textContent = currentFiles.length;
  $('totalFilesSize').textContent = formatBytes(
    currentFiles.reduce((sum, f) => sum + (f.size_bytes || 0), 0)
  );
}

async function downloadFile(id) {
  try {
    const url = `${config.gatewayUrl}/api/files/${id}/download`;
    const res = await fetch(url, {
      headers: { 'Authorization': `Bearer ${accessToken}` }
    });
    
    if (!res.ok) throw new Error('Не удалось скачать файл');
    
    const blob = await res.blob();
    const file = currentFiles.find(f => f.id === id);
    const fileName = file?.original_name || 'download';
    
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(a.href);
    
    showToast('Файл скачан', 'success');
    log('⬇️ Скачивание', { fileName });
  } catch (error) {
    showToast(error.message, 'error');
    log('❌ Ошибка скачивания', error.message);
  }
}

window.downloadFile = downloadFile;

async function downloadThumbnail(id) {
  try {
    const url = `${config.gatewayUrl}/api/files/${id}/thumbnail`;
    const res = await fetch(url, {
      headers: { 'Authorization': `Bearer ${accessToken}` }
    });
    
    if (!res.ok) throw new Error('Миниатюра недоступна');

  const blob = await res.blob();
    const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
    a.download = `thumbnail-${id}.jpg`;
  a.click();
  URL.revokeObjectURL(a.href);

    showToast('Миниатюра скачана', 'success');
  } catch (error) {
    showToast(error.message, 'error');
  }
}

window.downloadThumbnail = downloadThumbnail;

async function deleteFile(id) {
  if (!confirm('Удалить этот файл?')) return;
  
  try {
    await apiFetch(`/api/files/${id}`, { method: 'DELETE' });
    showToast('Файл удален', 'success');
    log('🗑️ Файл удален', { id });
    loadFiles();
  } catch (error) {
    try {
      await apiFetch(`/api/db/files/${id}`, { method: 'DELETE' });
      showToast('Файл удален', 'success');
      loadFiles();
    } catch (e) {
      showToast('Не удалось удалить файл', 'error');
      log('❌ Ошибка удаления', error.message);
    }
  }
}

window.deleteFile = deleteFile;

function setupDropZone() {
  const dropZone = $('dropZone');
  
  ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(eventName => {
    dropZone.addEventListener(eventName, preventDefaults);
  });
  
  function preventDefaults(e) {
    e.preventDefault();
    e.stopPropagation();
  }
  
  ['dragenter', 'dragover'].forEach(eventName => {
    dropZone.addEventListener(eventName, () => {
      dropZone.classList.add('drag-over');
    });
  });
  
  ['dragleave', 'drop'].forEach(eventName => {
    dropZone.addEventListener(eventName, () => {
      dropZone.classList.remove('drag-over');
    });
  });
  
  dropZone.addEventListener('drop', handleDrop);
}

function handleDrop(e) {
  const files = e.dataTransfer.files;
  handleFiles(files);
}

function handleFileSelect(e) {
  const files = e.target.files;
  handleFiles(files);
}

function handleFiles(files) {
  Array.from(files).forEach(uploadFile);
}

async function uploadFile(file) {
  const queueContainer = $('uploadQueue');
  const uploadId = `upload-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  
  const uploadItem = document.createElement('div');
  uploadItem.id = uploadId;
  uploadItem.className = 'upload-item';
  uploadItem.innerHTML = `
    <div class="upload-item-info">
      <span class="upload-item-name">${escapeHtml(file.name)}</span>
      <span class="upload-item-size">${formatBytes(file.size)}</span>
    </div>
    <div class="upload-progress">
      <div class="upload-progress-bar"></div>
    </div>
    <span class="upload-status">Загрузка...</span>
  `;
  queueContainer.appendChild(uploadItem);
  
  try {
    const formData = new FormData();
    formData.append('file', file);
    
    const res = await fetch(`${config.gatewayUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${accessToken}` },
      body: formData
    });

    if (!res.ok) {
      const error = await res.json().catch(() => ({ error: 'Upload failed' }));
      throw new Error(error.error || 'Ошибка загрузки');
    }
    
    const data = await res.json();
    
    uploadItem.querySelector('.upload-progress-bar').style.width = '100%';
    uploadItem.querySelector('.upload-status').textContent = '✓ Загружено';
    uploadItem.classList.add('complete');
    
    showToast(`Файл "${file.name}" загружен`, 'success');
    log('⬆️ Файл загружен', { name: file.name, id: data.id });
    
    setTimeout(loadFiles, 500);
    
    setTimeout(() => uploadItem.remove(), 3000);
    
  } catch (error) {
    uploadItem.querySelector('.upload-status').textContent = '❌ Ошибка';
    uploadItem.classList.add('error');
    
    showToast(`Ошибка загрузки: ${error.message}`, 'error');
    log('❌ Ошибка загрузки', error.message);
  }
}

async function loadUsers() {
  try {
    const { data } = await apiFetch('/api/db/users');
    renderUsers(data || []);
    log('👥 Пользователи загружены', { count: data?.length || 0 });
  } catch (error) {
    log('❌ Ошибка загрузки пользователей', error.message);
    showToast('Не удалось загрузить пользователей', 'error');
    
    const container = $('usersList');
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">❌</div>
        <p>Ошибка загрузки пользователей</p>
        <p class="empty-text">${escapeHtml(error.message)}</p>
      </div>
    `;
  }
}

function renderUsers(users) {
  const container = $('usersList');
  
  if (!users || users.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">👥</div>
        <p>Нет пользователей</p>
        <p class="empty-text">Пользователи синхронизируются из Keycloak автоматически</p>
      </div>
    `;
    return;
  }
  
  container.innerHTML = `
    <table class="users-table">
      <thead>
        <tr>
          <th>Имя пользователя</th>
          <th>Email</th>
          <th>Имя</th>
          <th>Фамилия</th>
          <th>Статус</th>
          <th>Email подтверждён</th>
          <th>Realm</th>
          <th>Создан</th>
          <th>Обновлён</th>
        </tr>
      </thead>
      <tbody>
        ${users.map(user => `
          <tr>
            <td><strong>${escapeHtml(user.username || 'N/A')}</strong></td>
            <td>${escapeHtml(user.email || '-')}</td>
            <td>${escapeHtml(user.first_name || '-')}</td>
            <td>${escapeHtml(user.last_name || '-')}</td>
            <td>
              ${user.enabled 
                ? '<span class="badge success">✓ Активен</span>' 
                : '<span class="badge pending">✗ Отключён</span>'}
            </td>
            <td>
              ${user.email_verified 
                ? '<span class="badge success">✓ Да</span>' 
                : '<span class="badge pending">✗ Нет</span>'}
            </td>
            <td><code>${escapeHtml(user.realm_id || 'N/A')}</code></td>
            <td>${formatDate(user.created_at)}</td>
            <td>${formatDate(user.updated_at)}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  `;
}

async function loadStats() {
  try {
    const { data } = await apiFetch('/api/db/stats');
    
    const summary = data.summary || {};
    $('statTotalFiles').textContent = summary.total_files || 0;
    $('statProcessedFiles').textContent = summary.processed_files || 0;
    $('statPendingFiles').textContent = summary.pending_files || 0;
    $('statTotalSize').textContent = formatBytes(summary.total_size_bytes || 0);
    
    const typesContainer = $('fileTypesChart');
    const types = data.topFileTypes || [];
    
    if (types.length > 0) {
      typesContainer.innerHTML = types.map(t => `
        <div class="type-bar">
          <div class="type-label">${escapeHtml(t.mime_type || 'unknown')}</div>
          <div class="type-progress">
            <div class="type-progress-bar" style="width: ${(t.count / summary.total_files * 100)}%"></div>
          </div>
          <div class="type-count">${t.count}</div>
        </div>
      `).join('');
    } else {
      typesContainer.innerHTML = '<p class="empty-text">Нет данных</p>';
    }
    
    const usersContainer = $('usersStats');
    const users = data.topUsers || [];
    
    if (users.length > 0) {
      usersContainer.innerHTML = users.map(u => `
        <div class="user-stat-item">
          <span class="user-id">${escapeHtml(u.user_id.substring(0, 8))}...</span>
          <span class="user-files">${u.file_count} файлов</span>
          <span class="user-size">${formatBytes(u.total_size)}</span>
                  </div>
      `).join('');
    } else {
      usersContainer.innerHTML = '<p class="empty-text">Нет данных</p>';
    }
    
    log('📊 Статистика загружена');
  } catch (error) {
    log('❌ Ошибка загрузки статистики', error.message);
  }
}

async function checkHealth() {
  try {
    const { data } = await apiFetch('/health');
    updateServiceStatus('serviceGateway', 'online', data.status);
  } catch (e) {
    updateServiceStatus('serviceGateway', 'offline', e.message);
  }
  
  try {
    const res = await fetch(`${config.gatewayUrl}/api/files`, {
      headers: { 'Authorization': `Bearer ${accessToken}` }
    });
    updateServiceStatus('serviceFileService', res.ok ? 'online' : 'offline');
  } catch (e) {
    updateServiceStatus('serviceFileService', 'offline');
  }
  
  try {
    const res = await fetch('http://localhost:3003/health');
    updateServiceStatus('serviceProcessor', res.ok ? 'online' : 'offline');
  } catch (e) {
    updateServiceStatus('serviceProcessor', 'offline');
  }
  
  try {
    const res = await fetch(`${config.keycloakUrl}/realms/${config.keycloakRealm}`);
    updateServiceStatus('serviceKeycloak', res.ok ? 'online' : 'offline');
  } catch (e) {
    updateServiceStatus('serviceKeycloak', 'offline');
  }
  
  log('🔍 Проверка сервисов завершена');
}

function updateServiceStatus(elementId, status, message = '') {
  const card = $(elementId);
  if (!card) return;
  
  const statusEl = card.querySelector('.service-status');
  statusEl.className = `service-status ${status}`;
  
  if (message) {
    card.title = message;
  }
}

function openPreview(id) {
  const file = currentFiles.find(f => f.id === id);
  if (!file) return;
  
  currentPreviewFile = file;
  const modal = $('previewModal');
  const body = $('previewBody');
  
  const mimeType = file.mime_type || '';
  
  if (mimeType.startsWith('image/')) {
    body.innerHTML = `<img src="${config.gatewayUrl}/api/files/${id}/download" alt="${escapeHtml(file.original_name)}" />`;
  } else {
    body.innerHTML = `
      <div class="preview-placeholder">
        ${getFilePreview(file)}
        <h3>${escapeHtml(file.original_name)}</h3>
        <p>Тип: ${escapeHtml(file.mime_type)}</p>
        <p>Размер: ${formatBytes(file.size_bytes)}</p>
        <p>Создан: ${formatDate(file.created_at)}</p>
      </div>
    `;
  }
  
  modal.classList.remove('hidden');
}

window.openPreview = openPreview;

function closePreviewModal() {
  $('previewModal').classList.add('hidden');
  currentPreviewFile = null;
}

function downloadCurrentFile() {
  if (currentPreviewFile) {
    downloadFile(currentPreviewFile.id);
  }
}

function deleteCurrentFile() {
  if (currentPreviewFile) {
    deleteFile(currentPreviewFile.id);
    closePreviewModal();
  }
}

function refreshAllData() {
  loadFiles();
  loadStats();
  loadUsers();
  checkHealth();
}

function log(message, data = null) {
  const output = $('logsOutput');
  if (!output) return;
  
  const time = new Date().toLocaleTimeString();
  
  let logEntry = `[${time}] ${message}`;
  if (data) {
    logEntry += '\n' + (typeof data === 'string' ? data : JSON.stringify(data, null, 2));
  }
  logEntry += '\n';
  
  output.textContent += logEntry;
  output.scrollTop = output.scrollHeight;
}

function clearLogs() {
  const output = $('logsOutput');
  if (output) output.textContent = '';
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

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return (bytes / Math.pow(k, i)).toFixed(1) + ' ' + sizes[i];
}

function formatDate(dateString) {
  if (!dateString) return 'N/A';
  const date = new Date(dateString);
  return date.toLocaleString('ru-RU', { 
    day: '2-digit',
    month: '2-digit',
    year: 'numeric', 
    hour: '2-digit', 
    minute: '2-digit' 
  });
}

function escapeHtml(text) {
  if (!text) return '';
  const div = document.createElement('div');
  div.textContent = String(text);
  return div.innerHTML;
}

function capitalize(str) {
  return str.charAt(0).toUpperCase() + str.slice(1);
}
