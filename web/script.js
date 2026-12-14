// Test client for the disc back API. Connection settings stay in this browser.
// Backend routes, request and response shapes: <backend>/openapi.json

const $ = (id) => document.getElementById(id);
const store = {
  get: (key, fallback) => localStorage.getItem(`disc.${key}`) || fallback,
  set: (key, value) => localStorage.setItem(`disc.${key}`, value),
};

const DEFAULT_BASE_URL = 'http://localhost:3021';
for (const id of ['baseUrl', 'apiKey', 'adminToken']) {
  $(id).value = store.get(id, id === 'baseUrl' ? DEFAULT_BASE_URL : '');
  $(id).addEventListener('input', () => {
    store.set(id, $(id).value.trim());
    updateLinks();
  });
}

const base = () => $('baseUrl').value.trim().replace(/\/+$/, '');

function headers(admin = false) {
  if (admin) {
    const token = $('adminToken').value.trim();
    return token ? { 'X-Admin-Token': token } : {};
  }
  const key = $('apiKey').value.trim();
  return key ? { 'X-API-Key': key } : {};
}

function updateLinks() {
  $('openapiLink').href = `${base()}/openapi.json`;
  $('validateLink').href = `${base()}/openapi/validate`;
  const token = $('adminToken').value.trim();
  $('connectGoogle').href = token ? `${base()}/auth/google/start?token=${encodeURIComponent(token)}` : '#';
}
updateLinks();

function show(title, value) {
  $('out').textContent = `${title}\n\n${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}`;
}

async function run(title, fn) {
  try {
    show(title, await fn());
  } catch (err) {
    show(title, err.message);
  }
}

async function api(method, path, { admin = false, body, form } = {}) {
  const init = { method, headers: headers(admin) };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  if (form) init.body = form;
  const res = await fetch(base() + path, init);
  const text = await res.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = text;
  }
  if (!res.ok) {
    throw new Error(`${method} ${path} → HTTP ${res.status}: ${typeof payload === 'string' ? payload : payload.message}`);
  }
  return payload;
}

function humanBytes(bytes) {
  if (bytes === null || bytes === undefined) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function table(id, columns, rows) {
  const element = $(id);
  element.replaceChildren();
  const head = document.createElement('tr');
  for (const label of columns) {
    const th = document.createElement('th');
    th.textContent = label;
    head.append(th);
  }
  element.append(head);
  for (const cells of rows) {
    const tr = document.createElement('tr');
    for (const cell of cells) {
      const td = document.createElement('td');
      if (cell instanceof Node) td.append(cell);
      else td.textContent = cell ?? '';
      tr.append(td);
    }
    element.append(tr);
  }
}

function actionButton(label, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', () => run(label, onClick));
  return button;
}

function actions(...buttons) {
  const span = document.createElement('span');
  span.append(...buttons);
  return span;
}

async function listDiscs() {
  const { discs } = await api('GET', '/discs');
  table('discs', ['id', 'name', 'account', 'type / auth', 'status', 'free / total', 'actions'], discs.map((disc) => [
    disc.id,
    disc.name ?? '',
    disc.accEmail,
    `${disc.discType} / ${disc.authType}`,
    disc.status,
    `${humanBytes(disc.quota.freeBytes)} / ${humanBytes(disc.quota.totalBytes)}`,
    actions(
      actionButton('sync', async () => (await api('POST', `/discs/${disc.id}/sync`, { admin: true })).disc),
      actionButton('use', async () => {
        $('uploadForm').discId.value = String(disc.id);
        return `uploads from this page go to disc #${disc.id} until you clear the "disc id" field`;
      }),
    ),
  ]));
  return `${discs.length} disc(s)`;
}

async function listFiles() {
  const { files, total } = await api('GET', '/files?limit=100');
  table('files', ['file', 'size', 'path', 'visibility', 'disc', 'actions'], files.map((file) => [
    file.filename,
    humanBytes(file.sizeBytes),
    file.path,
    `${file.visibility}${file.status === 'active' ? '' : ` (${file.status})`}`,
    file.discId,
    actions(
      actionButton('download', () => download(file)),
      actionButton('delete', async () => {
        await api('DELETE', `/files/${file.publicId}`);
        return listFiles();
      }),
    ),
  ]));
  return `${total} file(s)`;
}

async function download(file) {
  const res = await fetch(`${base()}/files/${file.publicId}/download`, { headers: headers() });
  if (!res.ok) throw new Error(`download → HTTP ${res.status}`);
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = file.filename;
  link.click();
  URL.revokeObjectURL(url);
  return `saved ${file.filename} (${humanBytes(file.sizeBytes)})`;
}

$('check').addEventListener('click', () => run('GET /get-updates', () => api('GET', '/get-updates')));
$('listDiscs').addEventListener('click', () => run('GET /discs', listDiscs));
$('listFiles').addEventListener('click', () => run('GET /files', listFiles));

// empty path / discId fields are fine: the backend then uses "/" and picks the disc itself
$('uploadForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  await run('POST /files', () => api('POST', '/files', { form: new FormData(event.target) }));
});

$('keyForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  const name = form.name.value.trim();
  const host = form.host.value.trim();
  await run('POST /api-keys', async () => {
    const { apiKey, notice } = await api('POST', '/api-keys', { admin: true, body: { name, host } });
    return `${notice}\n\n${apiKey.key}`;
  });
});
