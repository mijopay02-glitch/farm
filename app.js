(function () {
  'use strict';
  var VERSION = 1;
  var BUTTONS = [
    ['UP','Haut','Num8'],['DOWN','Bas','Num2'],['LEFT','Gauche','Num4'],['RIGHT','Droite','Num6'],
    ['CIRCLE','Rond','ArrowRight'],['CROSS','Croix','ArrowDown'],['SQUARE','Carré','ArrowLeft'],['TRIANGLE','Triangle','ArrowUp'],
    ['START','Start','Enter'],['SELECT','Select','ShiftRight'],['L','L','CtrlLeft'],['R','R','Num0'],['HOME','Home','']
  ];
  var ANALOG_KEYS = { up: 'KeyD', down: 'Space', left: '', right: '' };
  var DEFAULTS = { addr: '', layout: 'standard', size: 100, dead: 0.15, sens: 1, vib: true, demo: false, keys: {}, analog: ANALOG_KEYS };
  BUTTONS.forEach(function (b) { DEFAULTS.keys[b[0]] = b[2]; });

  var $ = function (id) { return document.getElementById(id); };
  var cfg = load();
  var ws = null, wantConn = false, retry = 0, retryT = null, openT = null, pingT = null;
  var pressed = {};            // id -> pointerId
  var stickVal = { x: 0, y: 0 }, lastSent = { x: 0, y: 0 }, stickPid = null;

  function load() {
    var c = JSON.parse(JSON.stringify(DEFAULTS));
    try {
      var s = JSON.parse(localStorage.getItem('pspPad') || '{}');
      for (var k in s) { if (k === 'keys' || k === 'analog') { for (var j in s[k]) c[k][j] = s[k][j]; } else c[k] = s[k]; }
    } catch (e) {}
    return c;
  }
  function save() { try { localStorage.setItem('pspPad', JSON.stringify(cfg)); } catch (e) {} }

  /* ---------- état et journal ---------- */
  function setStatus(kind, text) { $('dot').className = kind; $('stxt').textContent = text; }
  function log(t) {
    var l = $('log'); l.textContent = t;
  }
  function refreshStatus() {
    if (cfg.demo) return setStatus('demo', 'Mode démo : rien n’est envoyé');
    if (ws && ws.readyState === 1) return setStatus('ok', 'Connecté au Chromebook');
    if (wantConn) return setStatus('wait', 'Connexion en cours…');
    setStatus('', 'Aucun récepteur connecté');
  }
  function say(m) { $('msg').textContent = m || ''; }

  /* ---------- envoi ---------- */
  function send(obj) {
    obj.t = Date.now();
    if (cfg.demo) { log('démo → ' + JSON.stringify(obj)); return true; }
    if (ws && ws.readyState === 1) { ws.send(JSON.stringify(obj)); return true; }
    log('Non envoyé : pas de connexion');
    return false;
  }

  /* ---------- boutons ---------- */
  function buzz() { if (cfg.vib && navigator.vibrate) { try { navigator.vibrate(12); } catch (e) {} } }
  function press(id, pid) {
    if (pressed[id] != null) return;
    pressed[id] = pid; buzz();
    document.querySelectorAll('[data-btn="' + id + '"]').forEach(function (e) { e.classList.add('down'); });
    send({ type: 'PRESS', button: id, key: cfg.keys[id] || '' });
  }
  function release(id) {
    if (pressed[id] == null) return;
    delete pressed[id];
    document.querySelectorAll('[data-btn="' + id + '"]').forEach(function (e) { e.classList.remove('down'); });
    send({ type: 'RELEASE', button: id, key: cfg.keys[id] || '' });
  }
  function releaseAll() {
    Object.keys(pressed).forEach(release);
    if (stickPid != null) { stickPid = null; setStick(0, 0); }
  }
  document.querySelectorAll('.pad').forEach(function (el) {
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

  /* ---------- joystick ---------- */
  var stick = $('stick'), knob = $('knob');
  function setStick(x, y) {
    stickVal.x = x; stickVal.y = y;
    var r = stick.clientWidth * 0.27;
    knob.style.transform = 'translate(' + (x * r) + 'px,' + (y * r) + 'px)';
    if (!sendQueued) { sendQueued = true; requestAnimationFrame(flushStick); }
  }
  var sendQueued = false;
  function flushStick() {
    sendQueued = false;
    var x = Math.round(stickVal.x * 100) / 100, y = Math.round(stickVal.y * 100) / 100;
    if (x === lastSent.x && y === lastSent.y) return;
    lastSent = { x: x, y: y };
    send({ type: 'ANALOG', x: x, y: y, keys: cfg.analog });
  }
  function moveStick(e) {
    var b = stick.getBoundingClientRect();
    var rad = b.width / 2;
    var dx = (e.clientX - (b.left + rad)) / rad, dy = (e.clientY - (b.top + rad)) / rad;
    var len = Math.sqrt(dx * dx + dy * dy);
    if (len > 1) { dx /= len; dy /= len; len = 1; }
    if (len < cfg.dead) return setStick(0, 0);
    var k = Math.min(1, ((len - cfg.dead) / (1 - cfg.dead)) * cfg.sens) / len;
    setStick(Math.max(-1, Math.min(1, dx * k)), Math.max(-1, Math.min(1, dy * k)));
  }
  stick.addEventListener('pointerdown', function (e) {
    e.preventDefault(); stickPid = e.pointerId;
    try { stick.setPointerCapture(e.pointerId); } catch (x) {}
    buzz(); moveStick(e);
  });
  stick.addEventListener('pointermove', function (e) { if (e.pointerId === stickPid) moveStick(e); });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (ev) {
    stick.addEventListener(ev, function (e) { if (e.pointerId === stickPid || ev === 'lostpointercapture') { stickPid = null; setStick(0, 0); } });
  });

  /* ---------- connexion WebSocket ---------- */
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
    document.documentElement.style.setProperty('--size', cfg.size);
    $('layout').value = cfg.layout; $('size').value = cfg.size; $('dead').value = cfg.dead; $('sens').value = cfg.sens;
    $('oSize').textContent = cfg.size + ' %'; $('oDead').textContent = cfg.dead; $('oSens').textContent = cfg.sens;
    $('vib').checked = !!cfg.vib; $('demo').checked = !!cfg.demo; $('addr').value = cfg.addr;
    refreshStatus();
  }
  function buildKeys() {
    var box = $('keys'); box.innerHTML = '';
    var rows = BUTTONS.map(function (b) { return ['k:' + b[0], b[1], cfg.keys[b[0]], b[0]]; });
    [['up', 'Joy haut'], ['down', 'Joy bas'], ['left', 'Joy gauche'], ['right', 'Joy droite']].forEach(function (a) {
      rows.push(['a:' + a[0], a[1], cfg.analog[a[0]], null, a[0]]);
    });
    rows.forEach(function (r) {
      var d = document.createElement('div'); d.className = 'krow';
      d.innerHTML = '<span>' + r[1] + '</span><input type="text" autocapitalize="off" autocorrect="off"><button type="button">Tester</button>';
      var inp = d.querySelector('input'); inp.value = r[2] || '';
      inp.addEventListener('input', function () {
        if (r[3]) cfg.keys[r[3]] = inp.value.trim(); else cfg.analog[r[4]] = inp.value.trim(); save();
      });
      d.querySelector('button').addEventListener('click', function () {
        if (r[3]) { send({ type: 'PRESS', button: r[3], key: inp.value.trim() }); setTimeout(function () { send({ type: 'RELEASE', button: r[3], key: inp.value.trim() }); }, 150); }
        else { send({ type: 'ANALOG', x: 0, y: 0, keys: cfg.analog, test: r[4] }); log('Test joystick : ' + r[4] + ' = ' + inp.value); }
      });
      box.appendChild(d);
    });
  }
  function bind(id, key, num) {
    $(id).addEventListener('input', function () { cfg[key] = num ? parseFloat(this.value) : this.value; save(); applyCfg(); });
  }
  bind('layout', 'layout'); bind('size', 'size', 1); bind('dead', 'dead', 1); bind('sens', 'sens', 1);
  $('vib').addEventListener('change', function () { cfg.vib = this.checked; save(); });
  $('demo').addEventListener('change', function () {
    cfg.demo = this.checked; save();
    if (cfg.demo) { disconnect(); } applyCfg();
  });
  $('addr').addEventListener('input', function () { cfg.addr = this.value.trim(); save(); });
  $('bGo').addEventListener('click', function () { connect(); });
  $('bStop').addEventListener('click', disconnect);
  $('bConn').addEventListener('click', function () { $('panel').hidden = false; });
  $('bSet').addEventListener('click', function () { $('panel').hidden = false; });
  $('bClose').addEventListener('click', function () { $('panel').hidden = true; });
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
  document.addEventListener('gesturestart', function (e) { e.preventDefault(); });

  applyCfg(); buildKeys();
  if (cfg.addr && !cfg.demo) { /* pas de connexion automatique au lancement : l’utilisateur appuie sur Connexion */ }
})();
