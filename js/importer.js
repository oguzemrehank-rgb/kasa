// Import logins from browser password exports (CSV).
// Supported: Chrome, Opera, Edge, Brave (name,url,username,password,note),
// Firefox (url,username,password,...), Bitwarden (name,login_uri,login_username,...).

import { uid } from './util.js';
import { parseOtp } from './totp.js';

export function parseCsv(text) {
  const src = String(text).replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (c !== '\r') {
      field += c;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

const COLUMNS = {
  title: ['name', 'title'],
  url: ['url', 'login_uri', 'website', 'origin_url'],
  username: ['username', 'login_username', 'user', 'login'],
  password: ['password', 'login_password'],
  note: ['note', 'notes', 'extra'],
  totp: ['login_totp', 'totp', 'otpauth'],
};

export function parseLogins(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('Dosyada kayıt bulunamadı.');
  const head = rows[0].map((x) => x.trim().toLowerCase());
  const col = {};
  for (const [key, names] of Object.entries(COLUMNS)) col[key] = head.findIndex((x) => names.includes(x));
  if (col.password < 0 || (col.url < 0 && col.title < 0)) {
    throw new Error('Bu bir tarayıcı şifre dosyasına benzemiyor (password ve url sütunları yok).');
  }
  const get = (r, key) => (col[key] >= 0 ? String(r[col[key]] || '').trim() : '');
  return rows.slice(1)
    .map((r) => ({
      title: get(r, 'title'),
      url: get(r, 'url'),
      username: get(r, 'username'),
      password: col.password >= 0 ? String(r[col.password] || '') : '',
      note: get(r, 'note'),
      totp: get(r, 'totp'),
    }))
    .filter((x) => x.password || x.username);
}

function hostOf(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.hostname.replace(/^www\./, '') : '';
  } catch {
    return '';
  }
}

// Identity of a login, used to skip entries that are already in the vault.
function loginKey(site, user, pass) {
  return [String(site).toLowerCase(), String(user).toLowerCase(), pass].join('\u0000');
}

function recordKey(r) {
  let site = '';
  let user = '';
  let pass = '';
  for (const f of r.fields || []) {
    if (!site && f.kind === 'url') site = hostOf(f.value) || f.value;
    if (!user && (f.kind === 'text' || f.kind === 'email') && /kullan|e-posta|user|mail/i.test(f.label)) user = f.value;
    if (!pass && f.kind === 'secret') pass = f.value;
  }
  return loginKey(site || r.title, user, pass);
}

export function guessTag(fileName) {
  const n = String(fileName || '').toLowerCase();
  for (const b of ['chrome', 'opera', 'edge', 'firefox', 'brave', 'bitwarden', 'vivaldi', 'yandex']) {
    if (n.includes(b)) return b;
  }
  return 'içe-aktarıldı';
}

export function toRecords(logins, existing, tag) {
  const seen = new Set(existing.map(recordKey));
  const out = [];
  let duplicates = 0;
  for (const l of logins) {
    const host = hostOf(l.url);
    const key = loginKey(host || l.url || l.title, l.username, l.password);
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key);

    const fields = [];
    if (l.username) {
      const isMail = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(l.username);
      fields.push({ id: uid(), label: isMail ? 'E-posta' : 'Kullanıcı adı', kind: isMail ? 'email' : 'text', value: l.username });
    }
    if (l.password) fields.push({ id: uid(), label: 'Şifre', kind: 'secret', value: l.password });
    if (host) fields.push({ id: uid(), label: 'Web sitesi', kind: 'url', value: l.url });
    else if (l.url) fields.push({ id: uid(), label: 'Uygulama', kind: 'text', value: l.url });
    if (l.totp && parseOtp(l.totp)) fields.push({ id: uid(), label: '2FA anahtarı', kind: 'totp', value: l.totp });

    out.push({
      type: 'account',
      title: l.title || host || l.url || 'İsimsiz hesap',
      fields,
      notes: l.note || '',
      tags: tag ? [tag] : [],
    });
  }
  return { records: out, duplicates };
}
