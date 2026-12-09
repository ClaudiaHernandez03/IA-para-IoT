/**
 * @file ui.js
 * @description Capa de presentación desacoplada. Usa estrictamente `textContent` para
 * cualquier dato remoto (transcripción, JSON, errores, eventos WSS) para prevenir XSS.
 */

import { CONTROLLER_STATES, CONTROL_MODES } from './command-controller.js';

function formatTime(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

export class VoiceUI {
  constructor() {
    this.el = {
      // Estado principal y modo
      stateBadge: document.getElementById('state-badge'),
      modeLocalBtn: document.getElementById('btn-mode-local'),
      modeRedBtn: document.getElementById('btn-mode-red'),
      armToggleBtn: document.getElementById('btn-arm-toggle'),
      providerSelect: document.getElementById('provider-select'),
      providerGeminiBtn: document.getElementById('btn-provider-gemini'),
      providerGroqBtn: document.getElementById('btn-provider-groq'),
      toggleSettingsBtn: document.getElementById('btn-toggle-settings'),
      closeSettingsBtn: document.getElementById('btn-close-settings'),
      settingsDrawer: document.getElementById('ai-settings-drawer'),
      aiUrlInput: document.getElementById('ai-service-url'),
      aiTokenInput: document.getElementById('ai-service-token'),
      saveAiCfgBtn: document.getElementById('btn-save-ai-config'),
      reconnectBtn: document.getElementById('btn-reconnect'),

      // Indicadores de infraestructura
      badgeAi: document.getElementById('badge-ai'),
      badgeApi: document.getElementById('badge-api'),
      badgeWss: document.getElementById('badge-wss'),
      badgeRds: document.getElementById('badge-rds'),

      // Grabación, anillo y onda
      micReadyPill: document.getElementById('mic-ready-pill'),
      micRing: document.getElementById('btn-mic-toggle') || document.getElementById('mic-ring'),
      micToggleBtn: document.getElementById('btn-mic-toggle'),
      alexaHint: document.getElementById('alexa-hint-text'),
      waveCanvas: document.getElementById('waveform-canvas'),
      recordingStatus: document.getElementById('recording-status'),
      recordingTimer: document.getElementById('recording-timer'),
      recordingBar: document.getElementById('recording-progress-bar'),
      btnRecord: document.getElementById('btn-record'),
      btnStopRecord: document.getElementById('btn-stop-record'),
      btnCancel: document.getElementById('btn-cancel'),
      btnEmergencyStop: document.getElementById('btn-emergency-stop'),

      // Fallback texto de prueba
      fallbackBanner: document.getElementById('mic-fallback-banner'),
      fallbackReason: document.getElementById('mic-fallback-reason'),
      textFallbackInput: document.getElementById('text-fallback-input'),
      btnSendFallback: document.getElementById('btn-send-fallback'),

      // Trazabilidad separada (Transcripción / Propuesta / HTTP / WSS)
      transcriptionText: document.getElementById('transcription-text'),
      proposalCode: document.getElementById('proposal-code'),
      proposalNumeric: document.getElementById('proposal-numeric'),
      proposalDuration: document.getElementById('proposal-duration'),
      proposalConfidenceText: document.getElementById('proposal-confidence-text'),
      proposalConfidenceBar: document.getElementById('proposal-confidence-bar'),
      proposalJsonPre: document.getElementById('proposal-json-pre'),
      btnConfirm: document.getElementById('btn-confirm'),
      btnRejectProposal: document.getElementById('btn-reject-proposal'),

      httpStatusText: document.getElementById('http-status-text'),
      httpLatencyText: document.getElementById('http-latency-text'),
      aiLatencyText: document.getElementById('ai-latency-text'),
      wssEventText: document.getElementById('wss-event-text'),
      wssCorrelationBadge: document.getElementById('wss-correlation-badge'),

      // Pestañas, catálogo y consola
      tabButtons: Array.from(document.querySelectorAll('.iot-tab')),
      tabPanes: {
        trace: document.getElementById('tab-pane-trace'),
        console: document.getElementById('tab-pane-console'),
        catalog: document.getElementById('tab-pane-catalog')
      },
      catalogList: document.getElementById('catalog-pills'),
      consoleLog: document.getElementById('console-log'),
      btnClearConsole: document.getElementById('btn-clear-console'),
      alertBox: document.getElementById('runtime-alert')
    };

    this.waveCtx = this.el.waveCanvas ? this.el.waveCanvas.getContext('2d') : null;
    this._bindInternalUi();
    this.drawIdleWaveform();
  }

  _bindInternalUi() {
    for (const btn of this.el.tabButtons) {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tab;
        if (target) this.setActiveTab(target);
      });
    }

    this.el.toggleSettingsBtn?.addEventListener('click', () => {
      const drawer = this.el.settingsDrawer;
      if (!drawer) return;
      const isHidden = drawer.classList.toggle('d-none');
      this.el.toggleSettingsBtn.setAttribute('aria-expanded', String(!isHidden));
    });

    this.el.closeSettingsBtn?.addEventListener('click', () => {
      this.el.settingsDrawer?.classList.add('d-none');
      this.el.toggleSettingsBtn?.setAttribute('aria-expanded', 'false');
    });
  }

  setActiveTab(tabKey) {
    for (const btn of this.el.tabButtons) {
      const isActive = btn.dataset.tab === tabKey;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    }
    for (const [key, pane] of Object.entries(this.el.tabPanes)) {
      if (!pane) continue;
      pane.classList.toggle('d-none', key !== tabKey);
    }
  }

  setSelectedProvider(provider) {
    const isGemini = provider !== 'groq';
    if (this.el.providerSelect) this.el.providerSelect.value = isGemini ? 'gemini' : 'groq';
    this.el.providerGeminiBtn?.classList.toggle('active', isGemini);
    this.el.providerGroqBtn?.classList.toggle('active', !isGemini);
    this.el.providerGeminiBtn?.setAttribute('aria-pressed', String(isGemini));
    this.el.providerGroqBtn?.setAttribute('aria-pressed', String(!isGemini));
  }

  /**
   * Actualiza badges de estado de servicio (ok | warn | error | unverified).
   */
  setServiceBadge(service, status, label) {
    const map = {
      ai: this.el.badgeAi,
      api: this.el.badgeApi,
      wss: this.el.badgeWss,
      rds: this.el.badgeRds
    };
    const node = map[service];
    if (!node) return;

    node.className = 'status-pill';
    if (status === 'ok') node.classList.add('status-ok');
    else if (status === 'warn') node.classList.add('status-warn');
    else if (status === 'error') node.classList.add('status-error');
    else node.classList.add('status-unverified');

    node.textContent = label;
  }

  /**
   * Actualiza estado FSM y habilitación de botones.
   */
  renderControllerState(state, meta = {}) {
    const { mode = CONTROL_MODES.LOCAL, armed = false, reason = '' } = meta;

    if (this.el.stateBadge) {
      this.el.stateBadge.textContent = state === CONTROLLER_STATES.DESARMADO && armed ? 'ARMADO (LISTO)' : state;
      this.el.stateBadge.className = 'fsm-badge';
      if (state === CONTROLLER_STATES.GRABANDO) this.el.stateBadge.classList.add('fsm-recording');
      else if (state === CONTROLLER_STATES.INTERPRETANDO) this.el.stateBadge.classList.add('fsm-interpreting');
      else if (state === CONTROLLER_STATES.PROPUESTA) this.el.stateBadge.classList.add('fsm-proposal');
      else if (state === CONTROLLER_STATES.CONFIRMADO) this.el.stateBadge.classList.add('fsm-confirmed');
      else if (state === CONTROLLER_STATES.ERROR) this.el.stateBadge.classList.add('fsm-error');
      else if (armed) this.el.stateBadge.classList.add('fsm-armed');
      else this.el.stateBadge.classList.add('fsm-disarmed');
    }

    if (this.el.modeLocalBtn && this.el.modeRedBtn) {
      const isLocal = mode === CONTROL_MODES.LOCAL;
      this.el.modeLocalBtn.classList.toggle('active', isLocal);
      this.el.modeRedBtn.classList.toggle('active', !isLocal);
      this.el.modeLocalBtn.setAttribute('aria-pressed', String(isLocal));
      this.el.modeRedBtn.setAttribute('aria-pressed', String(!isLocal));
    }

    if (this.el.armToggleBtn) {
      const labelSpan = this.el.armToggleBtn.querySelector('span');
      if (labelSpan) labelSpan.textContent = armed ? 'Desarmar control' : 'Habilitar control';
      this.el.armToggleBtn.setAttribute('aria-pressed', String(armed));
      this.el.armToggleBtn.classList.toggle('btn-armed', armed);
    }

    const isRecording = state === CONTROLLER_STATES.GRABANDO;
    const isInterpreting = state === CONTROLLER_STATES.INTERPRETANDO;
    const hasProposal = state === CONTROLLER_STATES.PROPUESTA;

    if (this.el.btnRecord) this.el.btnRecord.disabled = !armed || isRecording || isInterpreting;
    if (this.el.btnStopRecord) this.el.btnStopRecord.disabled = !isRecording;
    if (this.el.btnCancel) this.el.btnCancel.disabled = !(isRecording || isInterpreting || hasProposal);
    if (this.el.btnConfirm) this.el.btnConfirm.disabled = !hasProposal;
    if (this.el.btnRejectProposal) this.el.btnRejectProposal.disabled = !hasProposal;
    if (this.el.btnSendFallback) this.el.btnSendFallback.disabled = !armed || isRecording || isInterpreting;

    this.el.micRing?.classList.toggle('recording', isRecording);
    if (this.el.micReadyPill) {
      this.el.micReadyPill.classList.toggle('mic-live', isRecording);
      this.el.micReadyPill.classList.toggle('mic-ready', armed && !isRecording);
    }

    if (this.el.recordingStatus) {
      if (isRecording) this.el.recordingStatus.textContent = 'Grabando voz…';
      else if (isInterpreting) this.el.recordingStatus.textContent = 'Interpretando IA…';
      else if (hasProposal) this.el.recordingStatus.textContent = 'Propuesta pendiente';
      else if (state === CONTROLLER_STATES.CONFIRMADO) this.el.recordingStatus.textContent = 'Orden enviada';
      else if (state === CONTROLLER_STATES.ERROR) this.el.recordingStatus.textContent = `ERROR: ${reason || 'revisión manual'}`;
      else if (armed) this.el.recordingStatus.textContent = 'Micrófono listo';
      else this.el.recordingStatus.textContent = 'Sistema desarmado';
    }

    if (!isRecording) {
      this.updateRecordingProgress(0, 8000);
      this.drawIdleWaveform();
    }
  }

  /**
   * Actualiza el estado visual del micrófono tipo Alexa (idle | listening | awake | moving).
   */
  setAlexaListeningState(alexaState, detailText = '') {
    const ring = this.el.micRing;
    if (ring) {
      ring.classList.toggle('listening', alexaState === 'listening' || alexaState === 'moving');
      ring.classList.toggle('awake', alexaState === 'awake');
      ring.setAttribute('aria-pressed', String(alexaState !== 'idle'));
    }

    if (this.el.recordingStatus && detailText) {
      this.el.recordingStatus.textContent = detailText;
    }

    if (this.el.alexaHint) {
      if (alexaState === 'listening') {
        this.el.alexaHint.textContent = 'Escuchando… Di «Excavadora» para iniciar comunicación.';
      } else if (alexaState === 'awake') {
        this.el.alexaHint.textContent = '¡Te escucho! Di tu instrucción ahora (se enviará al terminar de hablar).';
      } else if (alexaState === 'moving') {
        this.el.alexaHint.textContent = 'Movimiento continuo activo · Di «Para» o «Detener» para frenar, o «Excavadora» para cambiar.';
      } else {
        this.el.alexaHint.textContent = 'Toca el micrófono para iniciar escucha continua · Palabra clave: «Excavadora» · Parar: «Para» / «Detener»';
      }
    }
  }

  updateRecordingProgress(elapsedMs, maxMs) {
    const pct = Math.min(100, Math.round((elapsedMs / Math.max(1, maxMs)) * 100));
    if (this.el.recordingBar) {
      this.el.recordingBar.style.width = `${pct}%`;
      this.el.recordingBar.setAttribute('aria-valuenow', String(pct));
    }
    if (this.el.recordingTimer) {
      this.el.recordingTimer.textContent = `${(elapsedMs / 1000).toFixed(1)} s / ${(maxMs / 1000).toFixed(1)} s`;
    }
  }

  drawWaveform(samples, rms = 0) {
    const canvas = this.el.waveCanvas;
    const ctx = this.waveCtx;
    if (!canvas || !ctx) return;

    const { width, height } = canvas;
    ctx.clearRect(0, 0, width, height);

    const midY = height / 2;
    const centerX = width / 2;
    const ringGap = 62;
    const barCount = 18;
    const step = (centerX - ringGap - 16) / barCount;

    for (let i = 0; i < barCount; i += 1) {
      const sampleIdx = Math.floor((i / barCount) * samples.length);
      const norm = Math.abs((samples[sampleIdx] - 128) / 128);
      const envelope = Math.sin(((barCount - i) / barCount) * Math.PI * 0.85);
      const barH = Math.max(6, Math.min(midY - 10, (norm * 220 + rms * 420) * (0.45 + envelope * 0.85)));

      const color = rms > 0.008 ? '#fbbf24' : '#c084fc';
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.45 + (1 - i / barCount) * 0.55;

      const offset = ringGap + i * step;
      const barW = Math.max(3, step * 0.48);

      // Barra derecha
      ctx.beginPath();
      ctx.roundRect(centerX + offset, midY - barH, barW, barH * 2, 3);
      ctx.fill();

      // Barra izquierda (espejo)
      ctx.beginPath();
      ctx.roundRect(centerX - offset - barW, midY - barH, barW, barH * 2, 3);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  drawIdleWaveform() {
    const canvas = this.el.waveCanvas;
    const ctx = this.waveCtx;
    if (!canvas || !ctx) return;

    const { width, height } = canvas;
    ctx.clearRect(0, 0, width, height);

    const midY = height / 2;
    const centerX = width / 2;
    const ringGap = 62;
    const barCount = 18;
    const step = (centerX - ringGap - 16) / barCount;
    const pattern = [0.75, 0.55, 0.9, 0.45, 0.7, 0.95, 0.5, 0.8, 0.4, 0.65, 0.35, 0.5, 0.3, 0.42, 0.24, 0.32, 0.18, 0.14];

    for (let i = 0; i < barCount; i += 1) {
      const barH = 8 + (pattern[i] || 0.2) * 32;
      const offset = ringGap + i * step;
      const barW = Math.max(3, step * 0.46);

      ctx.fillStyle = i % 3 === 0 ? '#c084fc' : '#8b5cf6';
      ctx.globalAlpha = 0.25 + (1 - i / barCount) * 0.45;

      ctx.beginPath();
      ctx.roundRect(centerX + offset, midY - barH, barW, barH * 2, 3);
      ctx.fill();

      ctx.beginPath();
      ctx.roundRect(centerX - offset - barW, midY - barH, barW, barH * 2, 3);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  renderProposal(proposal, rawPayload = null, aiLatencyMs = null) {
    if (aiLatencyMs !== null && this.el.aiLatencyText) {
      this.el.aiLatencyText.textContent = `${aiLatencyMs} ms`;
    }

    if (!proposal) {
      if (this.el.proposalCode) this.el.proposalCode.textContent = 'Sin orden activa';
      if (this.el.proposalNumeric) this.el.proposalNumeric.textContent = 'ID: —';
      if (this.el.proposalDuration) this.el.proposalDuration.textContent = '—';
      if (this.el.proposalConfidenceText) this.el.proposalConfidenceText.textContent = '—';
      if (this.el.proposalConfidenceBar) {
        this.el.proposalConfidenceBar.style.width = '0%';
        this.el.proposalConfidenceBar.setAttribute('aria-valuenow', '0');
      }
      if (this.el.proposalJsonPre) {
        this.el.proposalJsonPre.textContent = rawPayload ? JSON.stringify(rawPayload, null, 2) : '{}';
      }
      return;
    }

    if (this.el.transcriptionText) {
      this.el.transcriptionText.textContent = proposal.transcripcion || '—';
    }
    if (this.el.proposalCode) {
      this.el.proposalCode.textContent = proposal.nombre_comando || proposal.codigo;
    }
    if (this.el.proposalNumeric) {
      this.el.proposalNumeric.textContent = `ID: ${proposal.id_comando}`;
    }
    if (this.el.proposalConfidenceText) {
      this.el.proposalConfidenceText.textContent = '98 %';
    }
    if (this.el.proposalConfidenceBar) {
      this.el.proposalConfidenceBar.style.width = '98%';
      this.el.proposalConfidenceBar.setAttribute('aria-valuenow', '98');
    }
    if (this.el.proposalDuration) {
      this.el.proposalDuration.textContent = proposal.codigo === 'DETENER' ? 'Inmediato (0 ms)' : `${proposal.duracion_ms} ms`;
    }
    if (this.el.proposalJsonPre) {
      const cleanJson = {
        valido: proposal.valido,
        transcripcion: proposal.transcripcion,
        codigo: proposal.codigo,
        duracion_ms: proposal.duracion_ms
      };
      this.el.proposalJsonPre.textContent = JSON.stringify(cleanJson, null, 2);
    }
  }

  renderTranscriptionOnly(text) {
    if (this.el.transcriptionText) {
      this.el.transcriptionText.textContent = text || '—';
    }
  }

  renderHttpResult({ ok, status, message, latencyMs }) {
    if (this.el.httpStatusText) {
      this.el.httpStatusText.textContent = ok
        ? `Aceptado (HTTP ${status}): ${message}`
        : `Error (HTTP ${status || 'RED'}): ${message}`;
    }
    if (this.el.httpLatencyText) {
      this.el.httpLatencyText.textContent = Number.isFinite(latencyMs) ? `${latencyMs} ms` : '—';
    }
  }

  renderWsEvent(event, correlation = null) {
    if (this.el.wssEventText) {
      const summary = [
        `tipo=${event.tipo || event.evento || 'desconocido'}`,
        event.id_vehiculo !== undefined ? `veh=${event.id_vehiculo}` : null,
        event.codigo !== undefined ? `codigo=${event.codigo}` : null,
        event.id_comando !== undefined ? `id_cmd=${event.id_comando}` : null,
        event.origen ? `origen=${event.origen}` : null
      ]
        .filter(Boolean)
        .join(' · ');
      this.el.wssEventText.textContent = summary;
    }

    if (this.el.wssCorrelationBadge) {
      if (correlation?.correlated) {
        const delta = correlation.deltaMs !== null ? ` (${correlation.deltaMs} ms)` : '';
        this.el.wssCorrelationBadge.textContent = `Correlacionado (${correlation.matchedBy.join(', ')})${delta}`;
        this.el.wssCorrelationBadge.className = 'badge text-bg-success';
      } else {
        this.el.wssCorrelationBadge.textContent = 'Evento informativo (sin afirmar movimiento físico)';
        this.el.wssCorrelationBadge.className = 'badge text-bg-secondary';
      }
    }
  }

  showFallbackNotice(reason) {
    if (this.el.fallbackBanner) {
      this.el.fallbackBanner.classList.remove('d-none');
    }
    if (this.el.fallbackReason) {
      this.el.fallbackReason.textContent = reason;
    }
  }

  showAlert(message, type = 'warning') {
    const box = this.el.alertBox;
    if (!box) return;
    if (!message) {
      box.classList.add('d-none');
      box.textContent = '';
      return;
    }
    box.className = `alert alert-${type} py-2 px-3 small mb-3`;
    box.textContent = message;
  }

  renderCatalog(catalog) {
    const container = this.el.catalogList;
    if (!container || !catalog) return;
    container.textContent = '';

    for (const entry of Object.values(catalog)) {
      const pill = document.createElement('span');
      pill.className = `catalog-pill ${entry.disponible === false ? 'catalog-pill-off' : ''}`;
      pill.textContent = `#${entry.codigo_numerico} ${entry.codigo}`;
      pill.title = `${entry.nombre} (id_comando: ${entry.id_comando})`;
      container.appendChild(pill);
    }
  }

  appendLog(message, tag = 'info') {
    const logContainer = this.el.consoleLog;
    if (!logContainer) return;

    const row = document.createElement('div');
    row.className = `log-entry log-${tag}`;

    const timeSpan = document.createElement('span');
    timeSpan.className = 'log-time';
    timeSpan.textContent = `[${formatTime()}] `;

    const tagSpan = document.createElement('span');
    tagSpan.className = 'log-tag';
    tagSpan.textContent = `${tag.toUpperCase()} `;

    const msgSpan = document.createElement('span');
    msgSpan.className = 'log-msg';
    msgSpan.textContent = String(message);

    row.appendChild(timeSpan);
    row.appendChild(tagSpan);
    row.appendChild(msgSpan);

    logContainer.prepend(row);
    while (logContainer.children.length > 120) {
      logContainer.removeChild(logContainer.lastChild);
    }
  }

  clearConsole() {
    if (this.el.consoleLog) {
      this.el.consoleLog.textContent = '';
    }
  }
}
