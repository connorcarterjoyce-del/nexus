// Extra integrations: travel times (free OpenStreetMap routing), Spotify, Home Assistant.

/* ---------------- Travel ---------------- */
async function geocode(place) {
  const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=gb,ie&q=${encodeURIComponent(place)}`);
  let j = await r.json();
  if (!j.length) j = await (await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(place)}`)).json();
  if (!j.length) throw new Error(`I couldn't find "${place}" on the map.`);
  return { lat: +j[0].lat, lon: +j[0].lon, name: j[0].display_name.split(',').slice(0, 3).join(',') };
}
function here() {
  return new Promise((res, rej) => navigator.geolocation ? navigator.geolocation.getCurrentPosition((p) => res({ lat: p.coords.latitude, lon: p.coords.longitude, name: 'your location' }), () => rej(new Error('Location is off. Tell me where you are starting from, or set a home address in Settings.')), { timeout: 8000, maximumAge: 3e5 }) : rej(new Error('No location available.')));
}
const PROFILE = { driving: 'routed-car', walking: 'routed-foot', cycling: 'routed-bike' };
export async function travelTime({ from, to, mode = 'driving' }) {
  const home = localStorage.nxHome;
  const a = from ? (/^(home)$/i.test(from) && home ? await geocode(home) : await geocode(from)) : await here().catch(async (e) => { if (home) return geocode(home); throw e; });
  const b = /^(home)$/i.test(to) && home ? await geocode(home) : await geocode(to);
  const prof = PROFILE[mode] || PROFILE.driving;
  const j = await (await fetch(`https://routing.openstreetmap.de/${prof}/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=false`)).json();
  const r = j.routes?.[0]; if (!r) throw new Error('No route found.');
  let mins = r.duration / 60;
  if (mode === 'driving') mins *= 1.15; // free routing has no live traffic: add a margin
  return { from: a.name, to: b.name, mode, minutes: Math.round(mins), miles: +(r.distance / 1609.34).toFixed(1), note: mode === 'driving' ? 'Estimate without live traffic (15% margin added).' : undefined,
    maps: `https://www.google.com/maps/dir/?api=1&origin=${a.lat},${a.lon}&destination=${b.lat},${b.lon}&travelmode=${mode === 'cycling' ? 'bicycling' : mode}` };
}

/* ---------------- Spotify (needs a free Spotify developer app; playback control needs Premium) ---------------- */
const SP_SCOPES = 'user-read-playback-state user-modify-playback-state user-read-currently-playing playlist-read-private user-library-read';
const spRedirect = () => location.origin + location.pathname.replace(/index\.html$/, '');
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const spotifyConfigured = () => !!localStorage.nxSpotifyId;
export const spotifyConnected = () => !!localStorage.nxSpotifyRefresh;
export async function spotifyConnect() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  localStorage.nxSpVerifier = verifier; const state = 'sp_' + Math.random().toString(36).slice(2); localStorage.nxSpState = state;
  location.href = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({ client_id: localStorage.nxSpotifyId, response_type: 'code', redirect_uri: spRedirect(), code_challenge_method: 'S256', code_challenge: challenge, scope: SP_SCOPES, state });
}
async function spToken(body) {
  const r = await fetch('https://accounts.spotify.com/api/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: localStorage.nxSpotifyId, ...body }) });
  const j = await r.json(); if (!r.ok) throw new Error(j.error_description || 'Spotify sign-in failed');
  localStorage.nxSpotifyAccess = j.access_token; localStorage.nxSpotifyExp = Date.now() + j.expires_in * 1000 - 60000;
  if (j.refresh_token) localStorage.nxSpotifyRefresh = j.refresh_token;
}
// Called on page load: finishes the Spotify sign-in redirect.
export async function spotifyFinish() {
  const p = new URLSearchParams(location.search);
  if (!p.get('code') || !(p.get('state') || '').startsWith('sp_')) return false;
  history.replaceState(null, '', location.pathname);
  if (p.get('state') !== localStorage.nxSpState) return false;
  await spToken({ grant_type: 'authorization_code', code: p.get('code'), redirect_uri: spRedirect(), code_verifier: localStorage.nxSpVerifier });
  return true;
}
async function sp(path, opts = {}) {
  if (!spotifyConnected()) throw new Error('Spotify is not connected. Connect it in Settings.');
  if (!(Date.now() < +localStorage.nxSpotifyExp)) await spToken({ grant_type: 'refresh_token', refresh_token: localStorage.nxSpotifyRefresh });
  const r = await fetch('https://api.spotify.com/v1' + path, { ...opts, headers: { Authorization: 'Bearer ' + localStorage.nxSpotifyAccess, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  if (r.status === 204) return {};
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const msg = j.error?.message || r.status; throw new Error(/NO_ACTIVE_DEVICE|No active device/i.test(msg) || r.status === 404 ? 'No active Spotify device. Open Spotify on your phone or computer and play anything once, then ask again.' : /premium/i.test(msg) ? 'Controlling playback needs Spotify Premium.' : 'Spotify: ' + msg); }
  return j;
}
export async function spotify({ action, query, type = 'track', volume }) {
  switch (action) {
    case 'now_playing': { const j = await sp('/me/player'); if (!j.item) return { playing: false }; return { playing: j.is_playing, track: j.item.name, artist: j.item.artists?.map((a) => a.name).join(', '), device: j.device?.name, volume: j.device?.volume_percent }; }
    case 'pause': await sp('/me/player/pause', { method: 'PUT' }); return { paused: true };
    case 'resume': await sp('/me/player/play', { method: 'PUT' }); return { playing: true };
    case 'next': await sp('/me/player/next', { method: 'POST' }); return { skipped: true };
    case 'previous': await sp('/me/player/previous', { method: 'POST' }); return { previous: true };
    case 'volume': await sp(`/me/player/volume?volume_percent=${Math.max(0, Math.min(100, volume ?? 50))}`, { method: 'PUT' }); return { volume };
    case 'play': {
      if (!query) { await sp('/me/player/play', { method: 'PUT' }); return { playing: true }; }
      const t = ['track', 'album', 'artist', 'playlist'].includes(type) ? type : 'track';
      const s = await sp(`/search?type=${t}&limit=1&q=${encodeURIComponent(query)}`); const hit = s[t + 's']?.items?.[0];
      if (!hit) return { error: `Nothing found on Spotify for "${query}".` };
      await sp('/me/player/play', { method: 'PUT', body: JSON.stringify(t === 'track' ? { uris: [hit.uri] } : { context_uri: hit.uri }) });
      return { playing: hit.name, by: hit.artists?.map((a) => a.name).join(', ') || hit.owner?.display_name };
    }
  }
  return { error: 'Unknown Spotify action' };
}

/* ---------------- Home Assistant (lights, heating, plugs, anything it controls) ---------------- */
export const haConfigured = () => !!(localStorage.nxHaUrl && localStorage.nxHaToken);
async function ha(path, opts = {}) {
  if (!haConfigured()) throw new Error('Home Assistant is not set up. Add its address and a token in Settings.');
  const r = await fetch(localStorage.nxHaUrl.replace(/\/$/, '') + '/api' + path, { ...opts, headers: { Authorization: 'Bearer ' + localStorage.nxHaToken, 'Content-Type': 'application/json' } });
  if (!r.ok) throw new Error('Home Assistant: ' + r.status);
  return r.json();
}
export async function homeDevices(filter) {
  const all = await ha('/states'); const f = (filter || '').toLowerCase();
  return all.filter((s) => /^(light|switch|climate|fan|cover|lock|media_player|scene|script|sensor|binary_sensor|vacuum)\./.test(s.entity_id))
    .filter((s) => !f || s.entity_id.includes(f) || (s.attributes.friendly_name || '').toLowerCase().includes(f))
    .slice(0, 60).map((s) => ({ id: s.entity_id, name: s.attributes.friendly_name, state: s.state, unit: s.attributes.unit_of_measurement, temp: s.attributes.current_temperature }));
}
export async function homeControl({ entity_id, service, data }) {
  const domain = entity_id.split('.')[0];
  await ha(`/services/${domain}/${service}`, { method: 'POST', body: JSON.stringify({ entity_id, ...(data || {}) }) });
  return { done: true, entity_id, service };
}
