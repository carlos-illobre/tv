'use strict';

/*
 * Control remoto para TVs LG webOS.
 * Habla con la API "SSAP" del TV por WebSocket cifrado (wss://IP:3001).
 *
 * El TV rechaza ("invalid origin") los WebSocket que vienen de una página web con
 * origen http/https, así que esta página corre dentro de la app Android (/android),
 * que le presta WebSockets nativos sin encabezado Origin (window.AndroidWS).
 *
 * Las flechas/OK/Atrás/Inicio van por un segundo socket ("pointer input socket")
 * que el TV entrega después de emparejar.
 */

const VERSION = '1.4.0';
const DEFAULT_IP = '192.168.0.15';

const APP_IDS = {
  youtube: 'youtube.leanback.v4',
  netflix: 'netflix',
  livetv: 'com.webos.app.livetv',
};

// Manifiesto de emparejamiento estándar de LG (el mismo que usan las librerías
// abiertas como aiowebostv / lgtv2). El TV muestra un cartel para aceptarlo.
const SIGNATURE =
  'eyJhbGdvcml0aG0iOiJSU0EtU0hBMjU2Iiwia2V5SWQiOiJ0ZXN0LXNpZ25pbmctY2VydCIsInNpZ25hdHVyZVZlcnNpb24iOjF9.' +
  'hrVRgjCwXVvE2OOSpDZ58hR+59aFNwYDyjQgKk3auukd7pcegmE2CzPCa0bJ0ZsRAcKkCTJrWo5iDzNhMBWRyaMOv5zWSrthlf7G128qvIlpMT0YNY+n/' +
  'FaOHE73uLrS/g7swl3/qH/BGFG2Hu4RlL48eb3lLKqTt2xKHdCs6Cd4RMfJPYnzgvI4BNrFUKsjkcu+WD4OO2A27Pq1n50cMchmcaXadJhGrOqH5YmHdOCj5NSHzJYrsW0HPlpuAx/' +
  'ECMeIZYDh6RMqaFM2DXzdKX9NmmyqzJ3o/0lkk/N97gfVRLW5hA29yeAwaCViZNCP8iC9aO0q9fQojoa7NQnAtw==';

const REGISTRATION_PAYLOAD = {
  forcePairing: false,
  pairingType: 'PROMPT',
  manifest: {
    appVersion: '1.1',
    manifestVersion: 1,
    // Solo lo que la app usa. Si alguien robara la clave de emparejamiento, no podría
    // leer la configuración, ver las apps instaladas, mostrar avisos en el TV, etc.
    permissions: [
      'LAUNCH',                         // abrir YouTube, Netflix, TV
      'CONTROL_AUDIO',                  // volumen y silencio
      'CONTROL_INPUT_TV',               // cambiar de canal
      'READ_TV_CHANNEL_LIST',           // lista de canales
      'READ_CURRENT_CHANNEL',           // canal actual
      'READ_RUNNING_APPS',              // qué app está abierta
      'CONTROL_POWER',                  // apagar
      'READ_POWER_STATE',               // saber si está prendido
      'READ_NETWORK_STATE',             // MAC, para poder prenderlo
      'CONTROL_INPUT_TEXT',             // escribir texto
      'CONTROL_MOUSE_AND_KEYBOARD',     // flechas, OK, Atrás, Inicio, Play/Pausa
    ],
    signatures: [{ signature: SIGNATURE, signatureVersion: 1 }],
    signed: {
      appId: 'com.lge.test',
      created: '20140509',
      localizedAppNames: { '': 'LG Remote App', 'ko-KR': '리모컨 앱', 'zxx-XX': 'ЛГ Rэмotэ AПП' },
      localizedVendorNames: { '': 'LG Electronics' },
      permissions: [
        'TEST_SECURE', 'CONTROL_INPUT_TEXT', 'CONTROL_MOUSE_AND_KEYBOARD', 'READ_INSTALLED_APPS',
        'READ_LGE_SDX', 'READ_NOTIFICATIONS', 'SEARCH', 'WRITE_SETTINGS', 'WRITE_NOTIFICATION_ALERT',
        'CONTROL_POWER', 'READ_CURRENT_CHANNEL', 'READ_RUNNING_APPS', 'READ_UPDATE_INFO',
        'UPDATE_FROM_REMOTE_APP', 'READ_LGE_TV_INPUT_EVENTS', 'READ_TV_CURRENT_TIME',
      ],
      serial: '2f930e2d2cfe083771f68e4fe7bb07',
      vendorId: 'com.lge',
    },
  },
};

/* ---------- almacenamiento local (puede fallar en modo privado) ---------- */
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* sin almacenamiento */ } },
};

const NATIVE = typeof window.AndroidWS === 'object' && window.AndroidWS !== null;
const SECURE = !NATIVE && location.protocol === 'https:';
// La app Android siempre usa el puerto cifrado (ver TvTls.java); el navegador, solo si la página es https.
const TLS = NATIVE || SECURE;

const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

/*
 * WebSocket nativo de la app Android, con la misma forma que el WebSocket del navegador
 * (onopen/onmessage/onerror/onclose, send, close, readyState).
 */
class NativeSocket {
  constructor(url) {
    NativeSocket.count = (NativeSocket.count || 0) + 1;
    this.id = 'ws' + NativeSocket.count;
    this.readyState = 0;
    this.onopen = this.onmessage = this.onerror = this.onclose = null;
    NativeSocket.all.set(this.id, this);
    window.AndroidWS.open(this.id, url);
  }

  send(text) {
    if (this.readyState !== OPEN) throw new Error('No conectado');
    window.AndroidWS.send(this.id, String(text));
  }

  close() {
    if (this.readyState >= CLOSING) return;
    this.readyState = CLOSING;
    window.AndroidWS.close(this.id);
  }

  emit(type, data, code) {
    if (type === 'open') {
      this.readyState = OPEN;
      if (this.onopen) this.onopen({});
    } else if (type === 'message') {
      if (this.onmessage) this.onmessage({ data });
    } else if (type === 'error') {
      if (this.onerror) this.onerror({ message: data });
    } else if (type === 'close') {
      this.readyState = CLOSED;
      NativeSocket.all.delete(this.id);
      if (this.onclose) this.onclose({ code, reason: data || '' });
    }
  }
}
NativeSocket.all = new Map();
window.__nativeWs = {
  _emit(id, type, data, code) {
    if (type === 'wake') {   // resultado del Wake-on-LAN (ver MainActivity.wake)
      if (data !== 'ok') toast('No pude mandar la señal de encendido: ' + data);
      return;
    }
    if (type === 'discover') {   // TVs encontrados en la red (ver MainActivity.discover)
      try { onDiscovered(JSON.parse(data)); } catch { /* respuesta inválida: se ignora */ }
      return;
    }
    const sock = NativeSocket.all.get(id);
    if (sock) sock.emit(type, data, code);
  },
};

function openSocket(url) {
  return NATIVE ? new NativeSocket(url) : new WebSocket(url);
}

/* ---------- conexión con el TV ---------- */
class WebOSTV extends EventTarget {
  constructor() {
    super();
    this.ws = null;
    this.pointer = null;
    this.nextId = 1;
    this.pending = new Map();   // id -> {resolve, reject}
    this.subs = new Map();      // id -> callback
    this.state = 'off';
    this.everConnected = false;
  }

  get ip() { return store.get('tvIp') || DEFAULT_IP; }
  keyName() { return 'clientKey:' + this.ip; }

  setState(state, detail) {
    this.state = state;
    this.dispatchEvent(new CustomEvent('state', { detail: { state, ...detail } }));
  }

  connect() {
    this.close();
    const url = TLS ? `wss://${this.ip}:3001` : `ws://${this.ip}:3000`;
    this.setState('connecting');
    let ws;
    try { ws = openSocket(url); } catch (err) {
      this.setState('off', { error: err.message });
      return;
    }
    this.ws = ws;
    // Con el TV apagado la conexión puede quedar colgada: cortar a los 6 s.
    setTimeout(() => { if (this.ws === ws && this.state === 'connecting') this.drop(); }, 6000);
    ws.onopen = () => {
      this.everConnected = true;
      if (SECURE) store.set('certOk:' + this.ip, '1');
      this.register();
    };
    ws.onmessage = (ev) => this.onMessage(ev.data);
    ws.onclose = (ev) => {
      if (this.ws !== ws) return; // conexión vieja
      this.cleanup();
      if (ev && ev.reason === 'CERT_MISMATCH') {
        // La app Android cortó: el certificado no es el del TV que conoce (ver TvTls.java).
        this.ws = null;
        this.setState('blocked', {
          error: `Por seguridad no me conecté: el aparato en ${this.ip} no es el televisor que conozco. ` +
            'Si reseteaste o cambiaste el TV, entrá a Configuración y tocá "Olvidar emparejamiento".',
        });
        return;
      }
      this.setState('off');
    };
    ws.onerror = () => { /* onclose se encarga */ };
  }

  close() {
    const ws = this.ws;
    this.ws = null;
    if (ws) { try { ws.close(); } catch { /* ya cerrado */ } }
    this.cleanup();
  }

  cleanup() {
    for (const p of this.pending.values()) p.reject(new Error('Conexión cerrada'));
    this.pending.clear();
    this.subs.clear();
    if (this.pointer) { try { this.pointer.close(); } catch { /* ya cerrado */ } }
    this.pointer = null;
  }

  sendRaw(msg) {
    if (!this.ws || this.ws.readyState !== OPEN) throw new Error('No conectado');
    this.ws.send(JSON.stringify(msg));
  }

  register() {
    const payload = { ...REGISTRATION_PAYLOAD };
    const key = store.get(this.keyName());
    if (key) payload['client-key'] = key;
    this.sendRaw({ type: 'register', id: 'register_0', payload });
  }

  onMessage(data) {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }

    if (msg.id === 'register_0') {
      if (msg.type === 'registered') {
        store.set(this.keyName(), msg.payload['client-key']);
        this.onReady();
      } else if (msg.type === 'response' && msg.payload && msg.payload.pairingType === 'PROMPT') {
        this.setState('pairing');
      } else if (msg.type === 'error') {
        // Clave vieja o rechazada en el TV: olvidarla y volver a pedir.
        store.del(this.keyName());
        this.setState('off', { error: 'El TV rechazó el emparejamiento: ' + (msg.error || '') });
      }
      return;
    }

    const sub = this.subs.get(msg.id);
    if (sub) { if (msg.type === 'response') sub(msg.payload); return; }

    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (msg.type === 'error' || (msg.payload && msg.payload.returnValue === false)) {
      p.reject(new Error(msg.error || (msg.payload && msg.payload.errorText) || 'Error del TV'));
    } else {
      p.resolve(msg.payload || {});
    }
  }

  request(uri, payload) {
    return new Promise((resolve, reject) => {
      const id = 'req_' + this.nextId++;
      const ws = this.ws;
      this.pending.set(id, { resolve, reject });
      try {
        this.sendRaw({ type: 'request', id, uri, payload: payload || {} });
      } catch (err) {
        this.pending.delete(id);
        reject(err);
        return;
      }
      setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new Error('El TV no respondió'));
          // Sin respuesta = el TV se apagó o se cayó la red, aunque el socket no lo sepa.
          if (this.ws === ws) this.drop();
        }
      }, 8000);
    });
  }

  /** Corta la conexión y avisa que quedó desconectado. */
  drop() {
    if (this.state === 'off' && !this.ws) return;
    this.close();
    this.setState('off');
  }

  subscribe(uri, cb) {
    const id = 'sub_' + this.nextId++;
    this.subs.set(id, cb);
    try { this.sendRaw({ type: 'subscribe', id, uri, payload: {} }); } catch { this.subs.delete(id); }
  }

  async onReady() {
    this.setState('ready');
    this.openPointer().catch(() => { /* se reintenta al tocar una flecha */ });
    // Detectar el TV apagado con el control: en la app Android lo hace OkHttp con un ping
    // nativo cada 10 s (sin despertar JavaScript). En el navegador, un latido desde acá.
    clearInterval(this.heartbeat);
    if (NATIVE) return;
    const ws = this.ws;
    this.heartbeat = setInterval(() => {
      if (this.ws !== ws || this.state !== 'ready') { clearInterval(this.heartbeat); return; }
      this.request('ssap://com.webos.service.tvpower/power/getPowerState').catch(() => {});
    }, 10000);
  }

  async openPointer() {
    if (this.pointer && this.pointer.readyState <= OPEN) return this.pointerReady;
    const { socketPath } = await this.request('ssap://com.webos.service.networkinput/getPointerInputSocket');
    // Por el puerto 3000 el TV devuelve ws://IP:3000/...; cifrado hay que usar wss://IP:3001/...
    const url = TLS ? socketPath.replace(/^ws:\/\/([^/:]+):3000/, 'wss://$1:3001') : socketPath;
    const sock = openSocket(url);
    this.pointer = sock;
    this.pointerReady = new Promise((resolve, reject) => {
      sock.onopen = () => resolve();
      sock.onerror = () => reject(new Error('No se pudo abrir el canal de botones'));
    });
    sock.onclose = () => { if (this.pointer === sock) this.pointer = null; };
    return this.pointerReady;
  }

  async button(name) {
    await this.openPointer();
    this.pointer.send(`type:button\nname:${name}\n\n`);
  }

  launch(id) { return this.request('ssap://system.launcher/launch', { id }); }
}

/* ---------- interfaz ---------- */
const $ = (s) => document.querySelector(s);
const tv = new WebOSTV();

const statusEl = $('#status');
const statusText = $('#statusText');
const banner = $('#banner');

let foregroundApp = '';
let channels = [];
let currentChannelId = '';
let muted = false;
let playing = true;
let retryTimer = null;
let retryDelay = 2000;

const STATE_TEXT = {
  off: 'Desconectado',
  connecting: 'Conectando…',
  pairing: 'Aceptá en el TV',
  ready: 'Conectado',
  blocked: 'Bloqueado',
};

function toast(text) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

function buzz() { if (navigator.vibrate) navigator.vibrate(12); }

/** Para meter texto que no escribimos nosotros (lo que manda el TV, la IP guardada) dentro de HTML. */
function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** html: solo texto fijo de esta app; todo dato externo pasa antes por escapeHtml. */
function showBanner(html) {
  if (!html) { banner.hidden = true; banner.innerHTML = ''; return; }
  banner.innerHTML = html;
  banner.hidden = false;
}

function certHelp() {
  const ip = escapeHtml(tv.ip);
  const url = `https://${ip}:3001`;
  return `
    <b>No pude conectarme al TV (${ip}).</b>
    <ol>
      <li>Verificá que el TV esté prendido y en la misma WiFi.</li>
      <li>Si es la primera vez en este celular, autorizá el certificado del TV:
        tocá el botón, en la advertencia elegí <i>Configuración avanzada → Continuar</i>
        y volvé a esta pestaña.</li>
      <li>Si el navegador pregunta por acceso a la red local, permitilo.</li>
    </ol>
    <a class="banner-btn" href="${url}" target="_blank" rel="noopener">Autorizar el TV</a>`;
}

tv.addEventListener('state', (ev) => {
  const { state, error } = ev.detail;
  statusEl.dataset.state = state;
  statusText.textContent = STATE_TEXT[state] || state;
  $('#powerBtn').classList.toggle('on', state === 'ready');
  disarmPower();

  if (state === 'pairing') {
    showBanner('<b>Mirá el televisor:</b> apareció un cartel para permitir esta app. Aceptalo con el control remoto.');
  } else if (state === 'ready') {
    showBanner('');
    retryDelay = 2000;
    afterReady();
  } else if (state === 'blocked') {
    showBanner(escapeHtml(error));
  } else if (state === 'off') {
    if (error) showBanner(escapeHtml(error));
    else if (!NATIVE) showBanner('<b>Esta pantalla funciona dentro de la app Android.</b> El TV no acepta conexiones directas desde el navegador.');
    else if (SECURE && !store.get('certOk:' + tv.ip)) showBanner(certHelp());
    else if (Date.now() < wakingUntil) showBanner('<b>Encendiendo el TV…</b>');
    else showBanner(`<b>El TV está apagado o sin conexión (${escapeHtml(tv.ip)}).</b> Tocá el botón de encendido para prenderlo.`);
    scheduleRetry();
    maybeDiscover();
  }
});

/* ---------- el TV cambió de IP ---------- */
// Después de un corte de luz o de internet el router puede darle otra IP al TV. Si no
// contesta en la guardada, se lo busca en la red (ver TvDiscovery.java) y, si es el mismo
// televisor (mismo certificado), se pasa todo a la IP nueva sin pedir nada.
const DISCOVERY_EVERY_MS = 30000;   // como mucho una búsqueda cada 30 s, y solo con la app abierta
let lastDiscovery = 0;

function maybeDiscover() {
  if (!NATIVE || !window.AndroidWS.discover || paused) return;
  if (Date.now() - lastDiscovery < DISCOVERY_EVERY_MS) return;
  lastDiscovery = Date.now();
  window.AndroidWS.discover(tv.ip);
}

function moveTvTo(newIp) {
  const oldIp = tv.ip;
  for (const prefix of ['clientKey:', 'macs:', 'channels:']) {
    const value = store.get(prefix + oldIp);
    if (value !== null) { store.set(prefix + newIp, value); store.del(prefix + oldIp); }
  }
  store.set('tvIp', newIp);
  return oldIp;
}

function onDiscovered(tvs) {
  if (tv.state === 'ready' || paused || !Array.isArray(tvs)) return;
  const same = tvs.find((t) => t.same && t.ip !== tv.ip);
  // Nunca emparejado en esta IP y hay un solo TV: es ese (el TV igual pide aceptar el cartel).
  const firstTime = !store.get(tv.keyName()) && tvs.length === 1 && tvs[0].ip !== tv.ip ? tvs[0] : null;
  const target = same || firstTime;
  if (!target) return;
  const oldIp = moveTvTo(target.ip);
  toast(same ? `El TV cambió de dirección (${oldIp} → ${target.ip}). Ya lo encontré.` : `Encontré el TV en ${target.ip}`);
  retryDelay = 2000;
  clearTimeout(retryTimer);
  tv.connect();
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  if (paused || document.hidden) return;
  retryTimer = setTimeout(() => tv.connect(), retryDelay);
  // Mientras está encendiéndose, reintentar seguido.
  if (Date.now() >= wakingUntil) retryDelay = Math.min(retryDelay * 1.6, 15000);
}

/* ---------- encendido / apagado ---------- */
let wakingUntil = 0;
let powerArmTimer = null;

function disarmPower() {
  clearTimeout(powerArmTimer);
  powerArmTimer = null;
  $('#powerBtn').classList.remove('armed');
}

function macsKey() { return 'macs:' + tv.ip; }

async function rememberMacs() {
  try {
    const info = await tv.request('ssap://com.webos.service.connectionmanager/getinfo');
    const macs = [info.wiredInfo, info.wifiInfo]
      .map((i) => i && i.macAddress)
      .filter((m) => m && m !== '00:00:00:00:00:00');
    if (macs.length) store.set(macsKey(), macs.join(','));
  } catch { /* no es grave: se puede cargar a mano */ }
}

function wakeTv() {
  if (!NATIVE) { toast('Encender solo funciona desde la app Android'); return; }
  const macs = store.get(macsKey());
  if (!macs) {
    toast('Todavía no conozco la MAC del TV: conectate una vez con el TV prendido o cargala en Configuración');
    return;
  }
  window.AndroidWS.wake(macs, tv.ip);
  wakingUntil = Date.now() + 40000;
  retryDelay = 2000;
  showBanner('<b>Encendiendo el TV…</b>');
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => tv.connect(), 3000);
}

$('#powerBtn').addEventListener('click', () => {
  buzz();
  if (tv.state !== 'ready') { wakeTv(); return; }
  // Apagar pide un segundo toque, para que no se apague por accidente.
  if (!powerArmTimer) {
    $('#powerBtn').classList.add('armed');
    toast('Tocá de nuevo para apagar el TV');
    powerArmTimer = setTimeout(disarmPower, 3000);
    return;
  }
  disarmPower();
  run(async () => {
    await tv.request('ssap://system/turnOff');
    toast('Apagando el TV');
    setTimeout(() => tv.drop(), 1500);
  });
});

/* ---------- segundo plano: cero actividad ---------- */
// Al salir de la app (pantalla apagada, otra app) se cierra todo: sockets, reintentos y
// timers. La app Android avisa con onAppPause/onAppResume; el navegador, con visibilitychange.
let paused = false;

function pauseApp() {
  if (paused) return;
  paused = true;
  clearTimeout(retryTimer);
  retryTimer = null;
  clearInterval(tv.heartbeat);
  disarmPower();
  tv.close();
  tv.state = 'paused';
}

function resumeApp() {
  if (!paused) return;
  paused = false;
  retryDelay = 2000;
  lastDiscovery = 0;   // al volver, si el TV no está en la IP guardada, buscarlo enseguida
  clearTimeout(retryTimer);
  tv.connect();
}

window.onAppPause = pauseApp;
window.onAppResume = resumeApp;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pauseApp();
  else resumeApp();
});

async function afterReady() {
  tv.subscribe('ssap://com.webos.applicationManager/getForegroundAppInfo', (p) => {
    foregroundApp = p.appId || '';
    document.querySelectorAll('.app').forEach((b) => {
      b.classList.toggle('active', APP_IDS[b.dataset.app] === foregroundApp);
    });
  });
  tv.subscribe('ssap://tv/getCurrentChannel', (p) => {
    if (!p || !p.channelNumber) return;
    currentChannelId = p.channelId;
    $('#currentChannel').textContent = `${channelLabel(p.channelNumber)} ${p.channelName || ''}`.trim();
    markCurrentChannel();
  });
  tv.subscribe('ssap://audio/getStatus', (p) => {
    if (typeof p.mute === 'boolean') { muted = p.mute; $('#muteBtn').classList.toggle('on', muted); }
  });
  loadChannels();
  rememberMacs();
}

function channelsKey() { return 'channels:' + tv.ip; }

// La lista se guarda en el celular: al abrir la app aparece al instante, sin esperar al TV.
function loadCachedChannels() {
  try {
    const cached = JSON.parse(store.get(channelsKey()) || 'null');
    if (Array.isArray(cached) && cached.length) { channels = cached; renderChannels(); }
  } catch { /* caché dañada: se vuelve a pedir al TV */ }
}

function renderChannels() {
  const list = $('#channelList');
  if (!channels.length) { list.innerHTML = '<p class="muted">El TV no tiene canales sintonizados.</p>'; return; }
  const frag = document.createDocumentFragment();
  for (const c of channels) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.channelId = c.channelId;
    const num = document.createElement('b');
    num.textContent = channelLabel(c.channelNumber);
    const name = document.createElement('span');
    name.textContent = c.channelName || '';
    b.append(num, name);
    b.addEventListener('click', () => goToChannel(c));
    frag.appendChild(b);
  }
  list.replaceChildren(frag);
  markCurrentChannel();
}

async function loadChannels() {
  try {
    const res = await tv.request('ssap://tv/getChannelList');
    const fresh = (res.channelList || [])
      .filter((c) => !c.Invisible && !c.invisible)
      .map((c) => ({ channelId: c.channelId, channelNumber: c.channelNumber, channelName: c.channelName || '' }));
    const json = JSON.stringify(fresh);
    if (json === store.get(channelsKey()) && channels.length) return;   // sin cambios: no redibujar
    channels = fresh;
    store.set(channelsKey(), json);
    renderChannels();
  } catch (err) {
    if (channels.length) return;   // queda la lista guardada
    const list = $('#channelList');
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'No pude leer los canales: ' + err.message;
    list.replaceChildren(p);
  }
}

// "7-0" -> "7", "7-1" -> "7.1"
function channelLabel(n) {
  return String(n).replace(/[-,]/g, '.').replace(/\.0$/, '');
}

function markCurrentChannel() {
  document.querySelectorAll('#channelList button').forEach((b) => {
    b.classList.toggle('current', b.dataset.channelId === currentChannelId);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ensureLiveTv() {
  if (foregroundApp === APP_IDS.livetv) return;
  await tv.launch(APP_IDS.livetv);
  await sleep(1500);
}

async function goToChannel(c) {
  await run(async () => {
    await ensureLiveTv();
    await tv.request('ssap://tv/openChannel', c.channelId ? { channelId: c.channelId } : { channelNumber: c.channelNumber });
  });
}

/* Ejecuta una acción mostrando el error si falla. */
async function run(fn) {
  if (tv.state !== 'ready') { toast('Todavía no estoy conectado al TV'); return; }
  try { await fn(); } catch (err) { toast(err.message); }
}

const COMMANDS = {
  volup: () => tv.request('ssap://audio/volumeUp'),
  voldown: () => tv.request('ssap://audio/volumeDown'),
  mute: () => tv.request('ssap://audio/setMute', { mute: !muted }),
  chup: async () => { await ensureLiveTv(); return tv.request('ssap://tv/channelUp'); },
  chdown: async () => { await ensureLiveTv(); return tv.request('ssap://tv/channelDown'); },
  playpause: () => { playing = !playing; return tv.button(playing ? 'PLAY' : 'PAUSE'); },
  backspace: () => tv.request('ssap://com.webos.service.ime/deleteCharacters', { count: 1 }),
  enter: () => tv.request('ssap://com.webos.service.ime/sendEnterKey'),
};

function actionFor(btn) {
  if (btn.dataset.key) return () => tv.button(btn.dataset.key);
  if (btn.dataset.cmd) return COMMANDS[btn.dataset.cmd];
  if (btn.dataset.app) return () => tv.launch(APP_IDS[btn.dataset.app]);
  return null;
}

// Botones con repetición al mantener apretado (flechas, volumen).
document.querySelectorAll('[data-key],[data-cmd],[data-app]').forEach((btn) => {
  const action = actionFor(btn);
  if (!action) return;

  if (!('repeat' in btn.dataset)) {
    btn.addEventListener('click', () => { buzz(); run(action); });
    return;
  }

  let delay = null;
  let interval = null;
  const stop = () => {
    clearTimeout(delay); clearInterval(interval);
    delay = interval = null;
    btn.classList.remove('pressed');
  };
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    stop();
    btn.classList.add('pressed');
    buzz();
    run(action);
    delay = setTimeout(() => {
      interval = setInterval(() => run(action), 140);
    }, 450);
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => btn.addEventListener(t, stop));
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
});

$('#channelForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const value = $('#channelInput').value.trim().replace(',', '.');
  if (!value) return;
  const match = channels.find((c) => channelLabel(c.channelNumber) === channelLabel(value));
  goToChannel(match || { channelNumber: value.replace('.', '-') });
  $('#channelInput').blur();
});

$('#textForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('#textInput');
  const text = input.value;
  if (!text) return;
  run(async () => {
    await tv.request('ssap://com.webos.service.ime/insertText', { text, replace: false });
    input.value = '';
  });
});

/* ---------- configuración ---------- */
const dialog = $('#settings');
$('#versionInfo').textContent = `Versión ${VERSION} · ${TLS ? 'conexión cifrada (puerto 3001)' : 'conexión sin cifrar (puerto 3000)'}`;

$('#settingsBtn').addEventListener('click', () => {
  $('#ipInput').value = tv.ip;
  $('#macInput').value = store.get(macsKey()) || '';
  dialog.showModal();
});

dialog.addEventListener('close', () => {
  if (dialog.returnValue !== 'save') return;
  const ip = $('#ipInput').value.trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) { toast('Esa IP no es válida'); return; }
  const macs = $('#macInput').value.split(',').map((m) => m.trim().toUpperCase()).filter(Boolean);
  if (macs.some((m) => !/^([0-9A-F]{2}[:-]){5}[0-9A-F]{2}$/.test(m))) { toast('Esa MAC no es válida (ej. AA:BB:CC:11:22:33)'); return; }
  store.set('tvIp', ip);
  channels = [];
  $('#channelList').replaceChildren();
  loadCachedChannels();
  if (macs.length) store.set(macsKey(), macs.join(','));
  retryDelay = 2000;
  tv.connect();
});

$('#forgetBtn').addEventListener('click', () => {
  store.del(tv.keyName());
  if (NATIVE && window.AndroidWS.forgetPin) window.AndroidWS.forgetPin(tv.ip);
  dialog.close('cancel');
  toast('Emparejamiento olvidado');
  tv.connect();
});

// Botones físicos de volumen del celular (los manda la app Android).
window.onHardwareKey = (cmd) => {
  if (COMMANDS[cmd]) { buzz(); run(COMMANDS[cmd]); }
};

loadCachedChannels();
tv.connect();
