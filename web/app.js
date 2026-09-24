(function () {
  'use strict';

  var POLL_MS = 2000;
  var QR_POLL_MS = 2000;

  var el = {
    badge: document.getElementById('statusBadge'),
    statusText: document.getElementById('statusText'),
    phoneRow: document.getElementById('phoneRow'),
    phone: document.getElementById('phone'),
    qrBlock: document.getElementById('qrBlock'),
    qrMessages: document.getElementById('qrMessages'),
    qrContainer: document.getElementById('qrContainer'),
    errorRow: document.getElementById('errorRow'),
    errorText: document.getElementById('errorText'),
    uptime: document.getElementById('uptime'),
    btnReconnect: document.getElementById('btnReconnect'),
    btnDisconnect: document.getElementById('btnDisconnect'),
    events: document.getElementById('events'),
    pageError: document.getElementById('pageError'),
  };

  var latestState = null;
  var qrTimer = null;

  var SOURCE_LABELS = {
    whatsapp: 'WhatsApp',
    api: 'Contrôle',
    queue: 'File',
    realtime: 'Realtime',
    boot: 'Système',
  };

  function fmtUptime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '—';
    var h = Math.floor(seconds / 3600);
    var m = Math.floor((seconds % 3600) / 60);
    var s = Math.floor(seconds % 60);
    var parts = [];
    if (h) parts.push(h + 'h');
    if (m || h) parts.push(m + 'm');
    parts.push(s + 's');
    return parts.join(' ');
  }

  function fmtPhone(phone) {
    if (!phone) return '—';
    var digits = String(phone).replace(/\D/g, '');
    if (digits.length === 11 && digits.startsWith('216')) {
      return '+216 ' + digits.slice(3, 5) + ' ' + digits.slice(5, 8) + ' ' + digits.slice(8);
    }
    return '+216 ' + phone;
  }

  function fmtTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    return d.toLocaleTimeString();
  }

  function render(state) {
    latestState = state;
    el.badge.className = 'badge ' + 'badge-' + badgeColor(state.state);
    el.statusText.textContent = labelFor(state.state);

    el.phoneRow.classList.toggle('hidden', !state.connected || !state.phone);
    el.phone.textContent = fmtPhone(state.phone);

    el.errorRow.classList.toggle('hidden', !state.lastError);
    el.errorText.textContent = state.lastError || '—';

    el.uptime.textContent = fmtUptime(state.uptimeSeconds);

    // Reconnect is only offered when the line is fully down AND the Worker is
    // not already retrying on its own. Never shown while connected.
    el.btnReconnect.classList.toggle(
      'hidden',
      !(state.state === 'disconnected' || state.state === 'error' || state.state === 'conflict'),
    );
    // Disconnect is offered whenever the Worker is (or is trying to be) online.
    el.btnDisconnect.classList.toggle(
      'hidden',
      !(state.state === 'connected' || state.state === 'connecting' || state.state === 'reconnecting'),
    );

    // QR is only relevant while the Worker is *starting a new connection* and
    // actually waiting for a scan. In every other state the block is hidden and
    // no /api/qr call is made.
    if (state.state === 'connecting') {
      el.qrBlock.classList.remove('hidden');
      renderQrWait();
      startQrPolling();
    } else {
      el.qrBlock.classList.add('hidden');
      stopQrPolling();
      el.qrContainer.innerHTML = '';
    }

    renderEvents(state.events || []);
  }

  function badgeColor(state) {
    switch (state) {
      case 'connected':
        return 'green';
      case 'connecting':
      case 'reconnecting':
        return 'amber';
      case 'disconnected':
        return 'gray';
      case 'conflict':
        return 'red';
      default:
        return 'red';
    }
  }

  function labelFor(state) {
    switch (state) {
      case 'connected':
        return 'Connecté';
      case 'connecting':
        return 'Connexion en cours…';
      case 'reconnecting':
        return 'Reconnexion automatique…';
      case 'disconnected':
        return 'Déconnecté';
      case 'conflict':
        return 'Conflit de session';
      case 'error':
        return 'Erreur';
      default:
        return 'État inconnu';
    }
  }

  function startQrPolling() {
    if (qrTimer) return;
    fetchQr();
    qrTimer = setInterval(fetchQr, QR_POLL_MS);
  }

  function stopQrPolling() {
    if (qrTimer) {
      clearInterval(qrTimer);
      qrTimer = null;
    }
  }

  function renderQrWait() {
    el.qrMessages.innerHTML =
      '<p class="qr-wait">Session existante — restauration de la connexion en cours…</p>';
    el.qrContainer.innerHTML = '';
  }

  function fetchQr() {
    fetch('/api/qr')
      .then(function (r) {
        return r.json();
      })
      .then(function (data) {
        if (data && data.qr) {
          el.qrMessages.innerHTML =
            '<p class="qr-hint">Scannez ce code avec votre téléphone&nbsp;: WhatsApp → Paramètres → Appareils connectés → Connecter un appareil.</p>';
          renderQr(data.qr);
        } else if (latestState && latestState.state === 'connecting') {
          // No QR yet: an existing session is being restored, not an error.
          renderQrWait();
        }
      })
      .catch(function () {
        /* status poll reports connectivity */
      });
  }

  function renderQr(text) {
    try {
      var typeNumber = 0; // auto-detect
      var errorCorrectionLevel = 'M';
      var qr = qrcode(typeNumber, errorCorrectionLevel);
      qr.addData(text);
      qr.make();
      el.qrContainer.innerHTML = qr.createImgTag(6, 12);
    } catch (err) {
      el.qrMessages.innerHTML =
        '<p class="qr-error">QR temporairement indisponible — nouvel essai automatique…</p>';
    }
  }

  function renderEvents(events) {
    if (!events || !events.length) {
      el.events.innerHTML = '<li class="ev ev-idle">Aucun événement enregistré pour l’instant.</li>';
      return;
    }
    var nodes = events
      .map(function (e) {
        var label = SOURCE_LABELS[e.source] || e.source || 'Inconnu';
        return (
          '<li class="ev">' +
          '<span class="ev-time">' + fmtTime(e.at) + '</span> ' +
          '<span class="ev-source">' + label + '</span> ' +
          '<span class="ev-msg">' + esc(e.message) + '</span>' +
          '</li>'
        );
      })
      .join('');
    el.events.innerHTML = nodes;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showPageError(msg) {
    el.pageError.textContent = msg;
    el.pageError.classList.remove('hidden');
  }

  function clearPageError() {
    el.pageError.classList.add('hidden');
  }

  function pollStatus() {
    fetch('/api/status')
      .then(function (r) {
        return r.json();
      })
      .then(function (state) {
        clearPageError();
        render(state);
      })
      .catch(function () {
        el.badge.className = 'badge badge-gray';
        el.statusText.textContent = 'Worker injoignable';
        el.uptime.textContent = '—';
        showPageError(
          "Impossible de joindre le Worker via /api/status. Le Worker est-il démarré et la page servie par l'outil de dev (Vercel ou local-server) ?",
        );
      });
  }

  function postControl(path, done) {
    fetch(path, { method: 'POST' })
      .then(function (r) {
        return r.json();
      })
      .then(function (data) {
        clearPageError();
        if (data && data.ok === false) showPageError(data.error || 'Action refusée');
        if (done) done();
      })
      .catch(function () {
        showPageError('Action impossible : Worker injoignable.');
        if (done) done();
      });
  }

  el.btnReconnect.addEventListener('click', function () {
    if (latestState && (latestState.state === 'connected' || latestState.state === 'connecting')) {
      return;
    }
    el.btnReconnect.disabled = true;
    el.statusText.textContent = 'Reconnexion demandée…';
    postControl('/api/reconnect', function () {
      el.btnReconnect.disabled = false;
    });
  });

  el.btnDisconnect.addEventListener('click', function () {
    if (!window.confirm('Déconnecter WhatsApp ? Aucune reconnexion automatique ne sera lancée ; un nouveau scan QR sera requis pour se reconnecter.')) return;
    el.btnDisconnect.disabled = true;
    postControl('/api/disconnect', function () {
      el.btnDisconnect.disabled = false;
    });
  });

  pollStatus();
  setInterval(pollStatus, POLL_MS);
})();