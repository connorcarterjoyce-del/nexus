// Google integration: Gmail, Calendar, Drive & Docs, Tasks, plus the Obsidian vault folder in Drive.
// Uses Google Identity Services in the browser. You supply your own OAuth Client ID (see README).

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/tasks',
  'https://www.googleapis.com/auth/contacts.readonly',
  'https://www.googleapis.com/auth/contacts.other.readonly',
].join(' ');

let tokenClient = null, token = null, expiry = 0, pending = null;
const listeners = new Set();
export const onAuthChange = (fn) => listeners.add(fn);
const emit = () => listeners.forEach((f) => f(isConnected()));

// Connor's Nexus sign-in ID (public, not a secret); can be overridden in Settings.
const DEFAULT_CLIENT_ID = '1058948629191-gc5sorgbehkh6q63qddjsjlc6ecrttn5.apps.googleusercontent.com';
export const clientId = () => localStorage.nxClientId || DEFAULT_CLIENT_ID;
export const isConfigured = () => !!clientId();
export const isConnected = () => !!token && Date.now() < expiry - 60_000;

// Full-page sign-in (used in the Android app, where sign-in pop-ups don't work): Google sends us back with the token in the URL.
const REDIRECT = location.origin + location.pathname.replace(/index\.html$/, '');
const inApp = () => matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || document.referrer.startsWith('android-app://') || /; wv\)/.test(navigator.userAgent);
(function fromRedirect() {
  if (!location.hash.includes('access_token=')) return;
  const p = new URLSearchParams(location.hash.slice(1));
  if (p.get('state') === sessionStorage.nxOAuthState || p.get('state') === localStorage.nxOAuthState) {
    token = p.get('access_token'); expiry = Date.now() + (+p.get('expires_in') || 3600) * 1000;
    sessionStorage.nxTok = JSON.stringify({ token, expiry }); if (inApp()) localStorage.nxTok = sessionStorage.nxTok; localStorage.nxGoogleOn = '1';
  }
  localStorage.removeItem('nxOAuthState');
  history.replaceState(null, '', location.pathname + location.search);
})();
function redirectSignIn() {
  const state = Math.random().toString(36).slice(2); sessionStorage.nxOAuthState = state; localStorage.nxOAuthState = state;
  location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: clientId(), redirect_uri: REDIRECT, response_type: 'token', scope: SCOPES, include_granted_scopes: 'true', state,
    prompt: localStorage.nxGoogleOn ? 'select_account' : 'consent',
  });
  return new Promise(() => {}); // the page is leaving
}
(function restore() {
  try {
    const s = JSON.parse(sessionStorage.nxTok || localStorage.nxTok || 'null');
    if (s && Date.now() < s.expiry - 60_000) { token = s.token; expiry = s.expiry; }
  } catch {}
})();

function loadGIS() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = res; s.onerror = () => rej(new Error('Could not load Google sign-in'));
    document.head.appendChild(s);
  });
}

export const preload = () => loadGIS().catch(() => {});

// Must be called from a tap/click (browsers block the pop-up otherwise).
export async function connect({ silent = false } = {}) {
  if (!isConfigured()) throw new Error('Add your Google OAuth Client ID in Settings first.');
  if (inApp() || localStorage.nxRedirectSignIn === 'on') return redirectSignIn();
  try { await loadGIS(); } catch { return redirectSignIn(); }
  if (!tokenClient) {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: clientId(), scope: SCOPES, callback: () => {},
    });
  }
  return new Promise((resolve, reject) => {
    tokenClient.callback = (r) => {
      if (r.error) { reject(new Error(r.error_description || r.error)); return; }
      token = r.access_token; expiry = Date.now() + (r.expires_in || 3600) * 1000;
      sessionStorage.nxTok = JSON.stringify({ token, expiry }); if (inApp()) localStorage.nxTok = sessionStorage.nxTok;
      localStorage.nxGoogleOn = '1';
      emit(); resolve(true);
    };
    tokenClient.error_callback = (e) => reject(new Error(e?.message || e?.type || 'Sign-in closed'));
    tokenClient.requestAccessToken({ prompt: silent ? '' : (localStorage.nxGoogleOn ? '' : 'consent') });
  });
}

export function disconnect() {
  if (token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(token, () => {});
  token = null; expiry = 0; sessionStorage.removeItem('nxTok'); localStorage.removeItem('nxTok'); localStorage.removeItem('nxGoogleOn'); emit();
}

export class NeedsGoogle extends Error {}

async function api(url, opts = {}, raw = false) {
  if (!isConnected()) throw new NeedsGoogle('Google is not connected.');
  const r = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + token, ...(opts.headers || {}) } });
  if (r.status === 401) { token = null; sessionStorage.removeItem('nxTok'); localStorage.removeItem('nxTok'); emit(); throw new NeedsGoogle('Google sign-in expired.'); }
  if (!r.ok) {
    let msg = r.status + ' ' + r.statusText;
    try { msg = (await r.json()).error?.message || msg; } catch {}
    throw new Error(msg);
  }
  if (raw) return r;
  return r.status === 204 ? null : r.json();
}
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== '')).toString();

/* ---------------- Gmail ---------------- */
const G = 'https://gmail.googleapis.com/gmail/v1/users/me';
const hdr = (m, n) => (m.payload?.headers || []).find((h) => h.name.toLowerCase() === n.toLowerCase())?.value || '';
const b64d = (s) => { try { return new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))); } catch { return ''; } };
const b64e = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function gmailList(q = 'in:inbox', max = 8) {
  const l = await api(`${G}/messages?${qs({ q, maxResults: max })}`);
  const ids = (l.messages || []).map((m) => m.id);
  const msgs = await Promise.all(ids.map((id) => api(`${G}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`)));
  return msgs.map((m) => ({
    id: m.id, threadId: m.threadId, from: hdr(m, 'From'), subject: hdr(m, 'Subject') || '(no subject)',
    date: new Date(+m.internalDate), snippet: decodeEntities(m.snippet || ''), unread: (m.labelIds || []).includes('UNREAD'),
  }));
}

function bodyText(p) {
  if (!p) return '';
  if (p.mimeType === 'text/plain' && p.body?.data) return b64d(p.body.data);
  for (const part of p.parts || []) { const t = bodyText(part); if (t) return t; }
  if (p.mimeType === 'text/html' && p.body?.data) return htmlToText(b64d(p.body.data));
  return '';
}
export async function gmailRead(id) {
  const m = await api(`${G}/messages/${id}?format=full`);
  return { id, threadId: m.threadId, from: hdr(m, 'From'), to: hdr(m, 'To'), subject: hdr(m, 'Subject'), messageId: hdr(m, 'Message-ID'),
    date: new Date(+m.internalDate), body: bodyText(m.payload).replace(/\n{3,}/g, '\n\n').trim().slice(0, 6000) };
}

export async function gmailDraft({ to, subject, body, threadId, inReplyTo }) {
  const lines = [`To: ${to}`, `Subject: ${subject}`, 'Content-Type: text/plain; charset="UTF-8"'];
  if (inReplyTo) lines.push(`In-Reply-To: ${inReplyTo}`, `References: ${inReplyTo}`);
  const raw = b64e(lines.join('\r\n') + '\r\n\r\n' + body);
  return api(`${G}/drafts`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: { raw, threadId } }) });
}
export const gmailSendDraft = (draftId) => api(`${G}/drafts/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: draftId }) });
export async function inboxUnread() { const l = await api(`${G}/labels/INBOX`); return l.threadsUnread ?? l.messagesUnread ?? 0; }
export async function gmailIds(q, max = 200) {
  const ids = []; let pageToken;
  do { const r = await api(`${G}/messages?${qs({ q, maxResults: Math.min(100, max - ids.length), pageToken })}`); ids.push(...(r.messages || []).map((m) => m.id)); pageToken = r.nextPageToken; } while (pageToken && ids.length < max);
  return ids;
}
let labelCache = null;
export async function gmailLabels(refresh) { if (!labelCache || refresh) labelCache = (await api(`${G}/labels`)).labels || []; return labelCache; }
export async function gmailLabelId(name, create) {
  const want = name.trim().toLowerCase(); let l = (await gmailLabels()).find((x) => x.name.toLowerCase() === want || x.id.toLowerCase() === want);
  if (!l && create) { l = await api(`${G}/labels`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name.trim(), labelListVisibility: 'labelShow', messageListVisibility: 'show' }) }); labelCache = null; }
  return l?.id;
}
// Add/remove labels on many messages at once (archive = remove INBOX, bin = add TRASH, read = remove UNREAD…)
export async function gmailModify(ids, add = [], remove = []) {
  for (let i = 0; i < ids.length; i += 1000) await api(`${G}/messages/batchModify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: ids.slice(i, i + 1000), addLabelIds: add, removeLabelIds: remove }) });
}
export const gmailDeleteDraft = (draftId) => api(`${G}/drafts/${draftId}`, { method: 'DELETE' });

/* ---------------- Calendar ---------------- */
const C = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const CAL = 'https://www.googleapis.com/calendar/v3';
let cals = null;
export const calCount = () => cals?.length || 1;
async function calendars() {
  if (cals) return cals;
  try {
    const r = await api(`${CAL}/users/me/calendarList?${qs({ minAccessRole: 'reader', maxResults: 50 })}`);
    cals = (r.items || []).filter((c) => c.selected !== false && !c.hidden).map((c) => ({ id: c.id, name: c.summaryOverride || c.summary, primary: !!c.primary }));
  } catch (e) { if (e instanceof NeedsGoogle) throw e; cals = [{ id: 'primary', name: 'Calendar', primary: true }]; }
  if (!cals.length) cals = [{ id: 'primary', name: 'Calendar', primary: true }];
  setTimeout(() => (cals = null), 10 * 6e4);
  return cals;
}
// Events from every calendar you show in Google Calendar (not just the main one).
export async function calList(from, to, q) {
  const list = await calendars();
  const res = await Promise.all(list.map(async (c) => {
    try {
      const r = await api(`${CAL}/calendars/${encodeURIComponent(c.id)}/events?${qs({ timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: true, orderBy: 'startTime', maxResults: 25, q })}`);
      return (r.items || []).filter((e) => e.status !== 'cancelled').map((e) => ({ id: e.id, calId: c.id, title: e.summary || '(busy)', start: new Date(e.start.dateTime || e.start.date + 'T00:00'), end: new Date(e.end.dateTime || e.end.date + 'T00:00'),
        allDay: !e.start.dateTime, where: e.location || '', link: e.htmlLink, cal: list.length > 1 && !c.primary ? c.name : '' }));
    } catch (e) { if (e instanceof NeedsGoogle) throw e; return []; }
  }));
  return res.flat().sort((a, b) => a.start - b.start);
}
export async function calCreate({ title, start, end, allDay }) {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const ymd = (d) => d.toLocaleDateString('en-CA');
  const body = allDay ? { summary: title, start: { date: ymd(start) }, end: { date: ymd(new Date(+start + 864e5)) } }
    : { summary: title, start: { dateTime: start.toISOString(), timeZone: tz }, end: { dateTime: end.toISOString(), timeZone: tz } };
  return api(C, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}
export const calDelete = (id, calId = 'primary') => api(`${CAL}/calendars/${encodeURIComponent(calId)}/events/${id}`, { method: 'DELETE' });
export async function calUpdate(id, { title, start, end, allDay, location }, calId = 'primary') {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone, ymd = (d) => d.toLocaleDateString('en-CA'), body = {};
  if (title) body.summary = title; if (location !== undefined) body.location = location;
  if (start) {
    if (allDay) { body.start = { date: ymd(start) }; body.end = { date: ymd(end || new Date(+start + 864e5)) }; }
    else { body.start = { dateTime: start.toISOString(), timeZone: tz }; body.end = { dateTime: (end || new Date(+start + 36e5)).toISOString(), timeZone: tz }; }
  }
  return api(`${CAL}/calendars/${encodeURIComponent(calId)}/events/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

/* ---------------- Tasks (Google Keep has no public API; reminders go to Google Tasks) ---------------- */
const T = 'https://tasks.googleapis.com/tasks/v1';
export async function tasksList() {
  const r = await api(`${T}/lists/@default/tasks?${qs({ showCompleted: false, maxResults: 50 })}`);
  return (r.items || []).filter((t) => t.title).map((t) => ({ id: t.id, title: t.title, due: t.due ? new Date(t.due) : null, notes: t.notes || '' }));
}
export const tasksAdd = ({ title, due, notes }) => api(`${T}/lists/@default/tasks`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ title, notes, due: due ? new Date(Date.UTC(due.getFullYear(), due.getMonth(), due.getDate())).toISOString() : undefined }) });
export const tasksComplete = (id) => api(`${T}/lists/@default/tasks/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'completed' }) });
export const tasksDelete = (id) => api(`${T}/lists/@default/tasks/${id}`, { method: 'DELETE' });

/* ---------------- Drive & Docs ---------------- */
const D = 'https://www.googleapis.com/drive/v3/files';
const DU = 'https://www.googleapis.com/upload/drive/v3/files';
const esc = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

export async function driveSearch(text, max = 6) {
  const q = `trashed=false and (name contains '${esc(text)}' or fullText contains '${esc(text)}')`;
  const r = await api(`${D}?${qs({ q, pageSize: max, orderBy: 'modifiedTime desc', fields: 'files(id,name,mimeType,modifiedTime,webViewLink)' })}`);
  return (r.files || []).map((f) => ({ ...f, modified: new Date(f.modifiedTime) }));
}
export const driveGet = (id) => api(`${D}/${id}?fields=id,name,mimeType,webViewLink`);
export async function driveRecent(max = 6) {
  const r = await api(`${D}?${qs({ q: "trashed=false and mimeType!='application/vnd.google-apps.folder'", pageSize: max, orderBy: 'viewedByMeTime desc', fields: 'files(id,name,mimeType,modifiedTime,webViewLink)' })}`);
  return (r.files || []).map((f) => ({ ...f, modified: new Date(f.modifiedTime) }));
}
export async function driveReadText(file) {
  const g = 'application/vnd.google-apps.';
  let r;
  if (file.mimeType === g + 'document' || file.mimeType === g + 'presentation') r = await api(`${D}/${file.id}/export?mimeType=text/plain`, {}, true);
  else if (file.mimeType === g + 'spreadsheet') r = await api(`${D}/${file.id}/export?mimeType=text/csv`, {}, true);
  else if (/^text\/|json|markdown/.test(file.mimeType)) r = await api(`${D}/${file.id}?alt=media`, {}, true);
  else return '';
  return (await r.text()).slice(0, 8000);
}

/* ---------------- Contacts ---------------- */
const P = 'https://people.googleapis.com/v1';
let warmed = false;
export async function contactsSearch(query) {
  if (!warmed) { warmed = true; await Promise.all([api(`${P}/people:searchContacts?${qs({ query: '', readMask: 'names' })}`).catch(() => {}), api(`${P}/otherContacts:search?${qs({ query: '', readMask: 'names' })}`).catch(() => {})]); }
  const mask = 'names,emailAddresses,phoneNumbers,birthdays,organizations,addresses';
  const [a, b] = await Promise.all([
    api(`${P}/people:searchContacts?${qs({ query, readMask: mask, pageSize: 10 })}`).catch(() => ({})),
    api(`${P}/otherContacts:search?${qs({ query, readMask: 'names,emailAddresses,phoneNumbers', pageSize: 10 })}`).catch(() => ({})),
  ]);
  const fmt = (p) => ({ name: p.names?.[0]?.displayName || '', emails: (p.emailAddresses || []).map((e) => e.value), phones: (p.phoneNumbers || []).map((e) => e.value),
    birthday: p.birthdays?.[0]?.date ? [p.birthdays[0].date.day, p.birthdays[0].date.month, p.birthdays[0].date.year].filter(Boolean).join('/') : undefined,
    work: p.organizations?.[0] ? [p.organizations[0].title, p.organizations[0].name].filter(Boolean).join(', ') : undefined, address: p.addresses?.[0]?.formattedValue });
  return [...(a.results || []).map((r) => fmt(r.person)), ...(b.results || []).map((r) => fmt(r.person))].filter((p) => p.name || p.emails.length).slice(0, 10);
}

/* ---------------- Docs, Sheets and Drive housekeeping ---------------- */
export async function docCreate(title, text) {
  const boundary = 'nx' + Math.random().toString(36).slice(2);
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: title, mimeType: 'application/vnd.google-apps.document' })}\r\n--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${text}\r\n--${boundary}--`;
  return api(`${DU}?uploadType=multipart&fields=id,name,webViewLink`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
}
export async function docAppend(id, text) {
  const d = await api(`https://docs.googleapis.com/v1/documents/${id}?fields=body.content(endIndex)`);
  const end = Math.max(1, (d.body?.content?.at(-1)?.endIndex || 2) - 1);
  await api(`https://docs.googleapis.com/v1/documents/${id}:batchUpdate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requests: [{ insertText: { location: { index: end }, text: '\n' + text } }] }) });
}
const S = 'https://sheets.googleapis.com/v4/spreadsheets';
export async function sheetCreate(title, rows) {
  const s = await api(S, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ properties: { title } }) });
  if (rows?.length) await sheetAppend(s.spreadsheetId, rows);
  return { id: s.spreadsheetId, url: s.spreadsheetUrl };
}
export async function sheetRead(id, range) {
  const r = await api(`${S}/${id}/values/${encodeURIComponent(range || 'A1:Z200')}`);
  return r.values || [];
}
export const sheetAppend = (id, rows, range = 'A1') => api(`${S}/${id}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values: rows }) });
export async function driveUpdate(id, { name, folderId, trash }) {
  const meta = await api(`${D}/${id}?fields=parents,name,webViewLink`);
  const params = folderId ? `?addParents=${folderId}&removeParents=${(meta.parents || []).join(',')}` : '';
  const body = {}; if (name) body.name = name; if (trash !== undefined) body.trashed = trash;
  return api(`${D}/${id}${params}${params ? '&' : '?'}fields=id,name,webViewLink`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}
export async function driveFolder(name) {
  const r = await api(`${D}?${qs({ q: `name='${esc(name)}' and mimeType='application/vnd.google-apps.folder' and trashed=false`, fields: 'files(id,name)', pageSize: 1 })}`);
  if (r.files?.[0]) return r.files[0].id;
  return (await api(D, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder' }) })).id;
}
export const driveShare = (id, email, role = 'reader') => api(`${D}/${id}/permissions?sendNotificationEmail=true`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'user', role, emailAddress: email }) });

/* ---------------- Vault (Markdown files in Drive, synced to Obsidian) ---------------- */
const folderCache = {};
async function folder(name, parent) {
  const key = (parent || 'root') + '/' + name;
  if (folderCache[key]) return folderCache[key];
  const q = `name='${esc(name)}' and mimeType='application/vnd.google-apps.folder' and trashed=false and '${parent || 'root'}' in parents`;
  const r = await api(`${D}?${qs({ q, fields: 'files(id)', pageSize: 1 })}`);
  let id = r.files?.[0]?.id;
  if (!id) id = (await api(D, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parent || 'root'] }) })).id;
  return (folderCache[key] = id);
}
export async function vaultFolder(sub) {
  const root = await folder(localStorage.nxVaultName || 'Nexus');
  return sub ? folder(sub, root) : root;
}
export const resetFolderCache = () => { for (const k in folderCache) delete folderCache[k]; };

export async function vaultList(sub) {
  const parent = await vaultFolder(sub);
  const files = []; let pageToken;
  do {
    const r = await api(`${D}?${qs({ q: `'${parent}' in parents and trashed=false and name contains '.md'`, pageSize: 200, pageToken, fields: 'nextPageToken,files(id,name,modifiedTime)' })}`);
    files.push(...(r.files || [])); pageToken = r.nextPageToken;
  } while (pageToken);
  return files.map((f) => ({ ...f, modified: +new Date(f.modifiedTime) }));
}
export async function vaultChildren(id) {
  const out = []; let pageToken;
  do {
    const r = await api(`${D}?${qs({ q: `'${id}' in parents and trashed=false`, pageSize: 200, pageToken, fields: 'nextPageToken,files(id,name,mimeType,modifiedTime)' })}`);
    out.push(...(r.files || [])); pageToken = r.nextPageToken;
  } while (pageToken);
  return out;
}
export async function vaultRootFile(name) {
  const root = await vaultFolder();
  const r = await api(`${D}?${qs({ q: `'${root}' in parents and name='${esc(name)}' and trashed=false`, fields: 'files(id)', pageSize: 1 })}`);
  const id = r.files?.[0]?.id; return id ? { id, text: await vaultRead(id) } : null;
}
export async function vaultRead(id) { return (await api(`${D}/${id}?alt=media`, {}, true)).text(); }

function multipart(meta, text) {
  const boundary = 'nx' + Math.random().toString(36).slice(2);
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: text/markdown; charset=UTF-8\r\n\r\n${text}\r\n--${boundary}--`;
  return { headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body };
}
export async function vaultWrite({ id, sub, name, text }) {
  if (id) {
    try {
      const r = await api(`${DU}/${id}?uploadType=multipart&fields=id,modifiedTime,trashed`, { method: 'PATCH', ...multipart({ name }, text) });
      if (!r.trashed) return { id: r.id, modified: +new Date(r.modifiedTime) };
    } catch (e) { if (!/404|not found/i.test(e.message)) throw e; }
  }
  const parent = await vaultFolder(sub);
  const r = await api(`${DU}?uploadType=multipart&fields=id,modifiedTime`, { method: 'POST', ...multipart({ name, parents: [parent], mimeType: 'text/markdown' }, text) });
  return { id: r.id, modified: +new Date(r.modifiedTime) };
}
export async function vaultTrash(id) {
  try { await api(`${D}/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) }); }
  catch (e) { if (!/404|not found/i.test(e.message)) throw e; }
}

/* ---------------- helpers ---------------- */
function decodeEntities(s) { const t = document.createElement('textarea'); t.innerHTML = s; return t.value; }
function htmlToText(h) {
  const d = new DOMParser().parseFromString(h, 'text/html');
  d.querySelectorAll('script,style').forEach((n) => n.remove());
  return (d.body?.innerText || d.body?.textContent || '').trim();
}
