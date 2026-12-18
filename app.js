(function () {
  'use strict';
  var VERSION = 1;
  var BUTTONS = [
    ['UP','Haut','Num8'],['DOWN','Bas','Num2'],['LEFT','Gauche','Num4'],['RIGHT','Droite','Num6'],
    ['CIRCLE','Rond','ArrowRight'],['CROSS','Croix','ArrowDown'],['SQUARE','Carré','ArrowLeft'],['TRIANGLE','Triangle','ArrowUp'],
    ['START','Start','Enter'],['SELECT','Select','ShiftRight'],['L','L','CtrlLeft'],['R','R','Num0'],['HOME','Home','']
  ];
  var ANALOG_KEYS = { up: 'KeyD', down: 'Space', left: '', right: '' };
  var DEFAULTS = { addr: '', layout: 'standard', size: 100, ssize: 100, dead: 0.12, sens: 1, vib: true, float: true, demo: false, keys: {}, analog: ANALOG_KEYS };
  BUTTONS.forEach(function (b) { DEFAULTS.keys[b[0]] = b[2]; });
  var SEND_GAP = 8;            // ms mini entre deux messages joystick (~125 Hz)
  var TRAVEL = 0.31;           // course du doigt pour 100 % = 31 % du diamètre de l'anneau

  var $ = function (id) { return document.getElementById(id); };
  var cfg = load();
  var ws = null, wantConn = false, retry = 0, retryT = null, openT = null, pingT = null;
  var pressed = {};            // id -> pointerId
  var tracks = {};             // pointerId -> {cluster, ids[]}

  function load() {
    var c = JSON.parse(JSON.stringify(DEFAULTS));
    try {
      var s = JSON.parse(localStorage.getItem('pspPad') || '{}');
      for (var k in s) { if (k === 'keys' || k === 'analog') { for (var j in s[k]) c[k][j] = s[k][j]; } else c[k] = s[k]; }
    } catch (e) {}
    return c;
  }
  function save() { try { localStorage.setItem('pspPad', JSON.stringify(cfg)); } catch (e) {} }
  function setU() { document.documentElement.style.setProperty('--u', (window.innerHeight / 100) + 'px'); }

  /* ---------- état et journal ---------- */
  function setStatus(kind, text) { $('dot').className = kind; $('stxt').textContent = text; }
  function log(t) { $('log').textContent = t; }
  function refreshStatus() {
    if (cfg.demo) return setStatus('demo', 'Mode démo : rien n’est envoyé');
    if (ws && ws.readyState === 1) return setStatus('ok', 'Connecté au Chromebook');
    if (wantConn) return setStatus('wait', 'Connexion en cours…');
    setStatus('', 'Aucun récepteur connecté');
  }
  function say(m) { $('msg').textContent = m || ''; }

  /* ---------- envoi (protocole inchangé) ---------- */
  function send(obj) {
    obj.t = Date.now();
    if (cfg.demo) { log('démo → ' + JSON.stringify(obj)); return true; }
    if (ws && ws.readyState === 1) { ws.send(JSON.stringify(obj)); return true; }
    log('Non envoyé : pas de connexion');
    return false;
  }

  /* ---------- boutons ---------- */
  function buzz() { if (cfg.vib && navigator.vibrate) { try { navigator.vibrate(10); } catch (e) {} } }
  function mark(id, on) {
    var n = document.querySelectorAll('[data-btn="' + id + '"]');
    for (var i = 0; i < n.length; i++) n[i].classList[on ? 'add' : 'remove']('down');
  }
  function press(id, pid) {
    if (pressed[id] != null) return false;
    pressed[id] = pid; buzz(); mark(id, true);
    send({ type: 'PRESS', button: id, key: cfg.keys[id] || '' });
    return true;
  }
  function release(id) {
    if (pressed[id] == null) return;
    delete pressed[id]; mark(id, false);
    send({ type: 'RELEASE', button: id, key: cfg.keys[id] || '' });
  }
  function releaseAll() {
    Object.keys(pressed).forEach(release);
    tracks = {};
    stickEnd(true);
  }

  // Boutons simples : L, R, Select, Start
  Array.prototype.forEach.call(document.querySelectorAll('.pad'), function (el) {
    if (el.parentNode.getAttribute('data-cluster')) return;
    var id = el.getAttribute('data-btn');
    el.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch (x) {}
      press(id, e.pointerId);
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (ev) {
      el.addEventListener(ev, function () { release(id); });
    });
    el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  });

  // Croix directionnelle et boutons ○✕□△ : un doigt peut glisser d'un bouton à l'autre
  function resolveDpad(el, e) {
    var b = el.getBoundingClientRect(), hw = b.width / 2;
    var dx = (e.clientX - (b.left + hw)) / hw, dy = (e.clientY - (b.top + b.height / 2)) / hw;
    if (Math.sqrt(dx * dx + dy * dy) < 0.16) return [];
    var ax = Math.abs(dx), ay = Math.abs(dy), r = [];
    if (ay >= ax * 0.45) r.push(dy < 0 ? 'UP' : 'DOWN');
    if (ax >= ay * 0.45) r.push(dx < 0 ? 'LEFT' : 'RIGHT');
    return r;
  }
  function resolveFaces(el, e) {
    var btns = el.children, best = null, bd = 1e9, reach = 0;
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i].getBoundingClientRect(), cx = b.left + b.width / 2, cy = b.top + b.height / 2;
      var d = Math.sqrt((e.clientX - cx) * (e.clientX - cx) + (e.clientY - cy) * (e.clientY - cy));
      reach = b.width * 0.8;
      if (d < bd) { bd = d; best = btns[i]; }
    }
    return best && bd < reach ? [best.getAttribute('data-btn')] : [];
  }
  function bindCluster(el, resolver) {
    function update(e) {
      var t = tracks[e.pointerId]; if (!t) return;
      var now = resolver(el, e), keep = [];
      t.ids.forEach(function (id) { if (now.indexOf(id) < 0) release(id); else keep.push(id); });
      now.forEach(function (id) { if (keep.indexOf(id) < 0 && press(id, e.pointerId)) keep.push(id); });
      t.ids = keep;
    }
    function end(e) {
      var t = tracks[e.pointerId]; if (!t || t.el !== el) return;
      t.ids.forEach(release); delete tracks[e.pointerId];
    }
    el.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch (x) {}
      tracks[e.pointerId] = { el: el, ids: [] }; update(e);
    });
    el.addEventListener('pointermove', update);
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (ev) { el.addEventListener(ev, end); });
    el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  }
  bindCluster($('dpad'), resolveDpad);
  bindCluster($('faces'), resolveFaces);

  /* ---------- joystick ---------- */
  var zone = $('stickZone'), ring = $('stick'), knob = $('knob');
  var sp = null;                       // {pid, ox, oy, T}
  var lastSent = { x: 0, y: 0 }, lastT = 0, pend = null, pendT = null;

  function placeRing(cx, cy) {
    var w = ring.offsetWidth;
    ring.style.left = (cx - w / 2) + 'px'; ring.style.top = (cy - w / 2) + 'px';
  }
  function homeRing() { placeRing(zone.clientWidth / 2, zone.clientHeight / 2); }
  function r2(v) { return (v < 0 ? -1 : 1) * Math.round(Math.abs(v) * 100) / 100; }

  function emit(x, y, force) {
    x = r2(x); y = r2(y);
    if (x === lastSent.x && y === lastSent.y) { pend = null; return; }
    var now = Date.now();
    if (!force && now - lastT < SEND_GAP) {
      pend = { x: x, y: y };
      if (!pendT) pendT = setTimeout(function () { pendT = null; if (pend) { var p = pend; pend = null; emit(p.x, p.y, true); } }, SEND_GAP - (now - lastT));
      return;
    }
    if (pendT) { clearTimeout(pendT); pendT = null; } pend = null;
    lastT = now; lastSent = { x: x, y: y };
    send({ type: 'ANALOG', x: x, y: y, keys: cfg.analog });
  }
  function stickMove(e) {
    var dx = (e.clientX - sp.ox) / sp.T, dy = (e.clientY - sp.oy) / sp.T;
    var len = Math.sqrt(dx * dx + dy * dy), L = Math.min(1, len);
    var ux = len > 0 ? dx / len : 0, uy = len > 0 ? dy / len : 0;
    knob.style.transform = 'translate(' + (ux * L * sp.T) + 'px,' + (uy * L * sp.T) + 'px)';   // le bouton suit le doigt 1:1
    var m = 0;
    if (L > cfg.dead) m = Math.min(1, ((L - cfg.dead) / (1 - cfg.dead)) * cfg.sens);
    emit(ux * m, uy * m, false);                                                                // même calcul dans toutes les directions
  }
  function stickEnd(force) {
    if (!sp && !force) return;
    sp = null; ring.classList.remove('on');
    knob.classList.add('ease'); knob.style.transform = 'translate(0,0)';
    if (cfg.float) { ring.classList.add('ease'); homeRing(); }
    emit(0, 0, true);
  }
  zone.addEventListener('pointerdown', function (e) {
    if (sp) return;
    e.preventDefault();
    try { zone.setPointerCapture(e.pointerId); } catch (x) {}
    var zr = zone.getBoundingClientRect(), w = ring.offsetWidth, h = w / 2, ox, oy;
    if (cfg.float) {
      ox = Math.max(zr.left + h, Math.min(zr.right - h, e.clientX)); oy = Math.max(zr.top + h, Math.min(zr.bottom - h, e.clientY));
      ring.classList.remove('ease'); placeRing(ox - zr.left, oy - zr.top);
    } else { var rr = ring.getBoundingClientRect(); ox = rr.left + h; oy = rr.top + h; }
    sp = { pid: e.pointerId, ox: ox, oy: oy, T: w * TRAVEL };
    knob.classList.remove('ease'); ring.classList.add('on'); buzz(); stickMove(e);
  });
  // écoute au niveau de la fenêtre : aucun mouvement rapide ne se perd
  window.addEventListener('pointermove', function (e) { if (sp && e.pointerId === sp.pid) stickMove(e); });
  ['pointerup', 'pointercancel'].forEach(function (ev) {
    window.addEventListener(ev, function (e) { if (sp && e.pointerId === sp.pid) stickEnd(); });
  });
  zone.addEventListener('lostpointercapture', function (e) { if (sp && e.pointerId === sp.pid) stickEnd(); });

  /* ---------- connexion WebSocket (inchangée) ---------- */
  function url() {
    var a = (cfg.addr || '').trim().replace(/^wss?:\/\//, '');
    if (!a) return null;
    if (a.indexOf(':') < 0) a += ':8765';
    return 'ws://' + a;
  }
  function connect() {
    var u = url();
    if (cfg.demo) { say('Désactive le mode démo pour te connecter.'); return; }
    if (!u) { say('Saisis l’adresse du Chromebook, par exemple 192.168.1.20:8765.'); return; }
    wantConn = true; clearTimeout(retryT); closeSock();
    if (location.protocol === 'https:') say('Cette page est en HTTPS : le navigateur peut refuser ws://. Ouvre-la en http://.');
    else say('');
    refreshStatus();
    try { ws = new WebSocket(u); } catch (e) { say('Adresse invalide.'); return scheduleRetry(); }
    var sock = ws;
    openT = setTimeout(function () {
      if (sock.readyState !== 1) { say('Chromebook inaccessible à ' + u + '. Vérifie le Wi-Fi, l’adresse et que le récepteur est lancé.'); sock.close(); }
    }, 4000);
    sock.onopen = function () {
      clearTimeout(openT); retry = 0; say('');
      lastSent = { x: 0, y: 0 };
      send({ type: 'HELLO', client: 'universal-web-gamepad', version: VERSION });
      pingT = setInterval(function () { if (sock.readyState === 1) sock.send(JSON.stringify({ type: 'PING', t: Date.now() })); }, 1000);
      refreshStatus();
    };
    sock.onmessage = function (m) { try { var d = JSON.parse(m.data); if (d.type === 'HELLO_ACK') log('Récepteur : ' + (d.receiver || 'ok')); } catch (e) {} };
    sock.onclose = function () {
      clearInterval(pingT); clearTimeout(openT);
      if (sock !== ws) return;
      releaseAll(); refreshStatus();
      if (wantConn) scheduleRetry();
    };
    sock.onerror = function () {};
  }
  function closeSock() { if (ws) { var s = ws; ws = null; clearInterval(pingT); try { s.onclose = null; s.close(); } catch (e) {} } }
  function scheduleRetry() {
    retry++; var d = Math.min(5000, 800 * retry);
    clearTimeout(retryT); retryT = setTimeout(function () { if (wantConn) connect(); }, d);
  }
  function disconnect() {
    if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify({ type: 'RELEASE_ALL' })); } catch (e) {} }
    wantConn = false; clearTimeout(retryT); closeSock(); releaseAll(); say(''); refreshStatus();
  }

  /* ---------- réglages ---------- */
  function applyCfg() {
    document.body.classList.toggle('inverse', cfg.layout === 'inverse');
    var s = document.documentElement.style;
    s.setProperty('--size', cfg.size); s.setProperty('--ssize', cfg.ssize);
    $('layout').value = cfg.layout; $('size').value = cfg.size; $('ssize').value = cfg.ssize; $('dead').value = cfg.dead; $('sens').value = cfg.sens;
    $('oSize').textContent = cfg.size + ' %'; $('oSsz').textContent = cfg.ssize + ' %'; $('oDead').textContent = cfg.dead; $('oSens').textContent = cfg.sens;
    $('vib').checked = !!cfg.vib; $('float').checked = !!cfg.float; $('demo').checked = !!cfg.demo; $('addr').value = cfg.addr;
    ring.classList.remove('ease'); homeRing();
    refreshStatus();
  }
  function buildKeys() {
    var box = $('keys'); box.innerHTML = '';
    var rows = BUTTONS.map(function (b) { return [b[1], cfg.keys[b[0]], b[0]]; });
    [['up', 'Joy haut'], ['down', 'Joy bas'], ['left', 'Joy gauche'], ['right', 'Joy droite']].forEach(function (a) {
      rows.push([a[1], cfg.analog[a[0]], null, a[0]]);
    });
    rows.forEach(function (r) {
      var d = document.createElement('div'); d.className = 'krow';
      d.innerHTML = '<span>' + r[0] + '</span><input type="text" autocapitalize="off" autocorrect="off"><button type="button">Tester</button>';
      var inp = d.querySelector('input'); inp.value = r[1] || '';
      inp.addEventListener('input', function () {
        if (r[2]) cfg.keys[r[2]] = inp.value.trim(); else cfg.analog[r[3]] = inp.value.trim(); save();
      });
      d.querySelector('button').addEventListener('click', function () {
        if (r[2]) { send({ type: 'PRESS', button: r[2], key: inp.value.trim() }); setTimeout(function () { send({ type: 'RELEASE', button: r[2], key: inp.value.trim() }); }, 150); }
        else { send({ type: 'ANALOG', x: 0, y: 0, keys: cfg.analog, test: r[3] }); log('Test joystick : ' + r[3] + ' = ' + inp.value); }
      });
      box.appendChild(d);
    });
  }
  function bind(id, key, num) {
    $(id).addEventListener('input', function () { cfg[key] = num ? parseFloat(this.value) : this.value; save(); applyCfg(); });
  }
  bind('layout', 'layout'); bind('size', 'size', 1); bind('ssize', 'ssize', 1); bind('dead', 'dead', 1); bind('sens', 'sens', 1);
  $('vib').addEventListener('change', function () { cfg.vib = this.checked; save(); });
  $('float').addEventListener('change', function () { cfg.float = this.checked; save(); applyCfg(); });
  $('demo').addEventListener('change', function () {
    cfg.demo = this.checked; save();
    if (cfg.demo) disconnect();
    applyCfg();
  });
  $('addr').addEventListener('input', function () { cfg.addr = this.value.trim(); save(); });
  $('bGo').addEventListener('click', connect);
  $('bStop').addEventListener('click', disconnect);
  $('bConn').addEventListener('click', function () { $('panel').hidden = false; });
  $('bSet').addEventListener('click', function () { $('panel').hidden = false; });
  $('bClose').addEventListener('click', function () { $('panel').hidden = true; applyCfg(); });
  $('bReset').addEventListener('click', function () {
    cfg.keys = JSON.parse(JSON.stringify(DEFAULTS.keys)); cfg.analog = JSON.parse(JSON.stringify(ANALOG_KEYS)); save(); buildKeys();
  });
  $('bFs').addEventListener('click', function () {
    var el = document.documentElement, rq = el.requestFullscreen || el.webkitRequestFullscreen;
    if (document.fullscreenElement || document.webkitFullscreenElement) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else if (rq) { try { var p = rq.call(el); if (p && p.then) p.then(function () { if (screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(function () {}); }, function () {}); } catch (e) {} }
    else log('Plein écran indisponible : sur iPhone, utilise « Sur l’écran d’accueil ».');
  });

  /* ---------- sécurité : jamais de touche bloquée ---------- */
  document.addEventListener('visibilitychange', function () { if (document.hidden) releaseAll(); });
  window.addEventListener('blur', releaseAll);
  window.addEventListener('pagehide', releaseAll);
  window.addEventListener('resize', function () { setU(); if (!sp) { ring.classList.remove('ease'); homeRing(); } });
  window.addEventListener('orientationchange', function () { setTimeout(function () { setU(); homeRing(); }, 250); });
  document.addEventListener('gesturestart', function (e) { e.preventDefault(); });

  setU(); applyCfg(); buildKeys();
})();
