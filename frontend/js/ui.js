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
      aiUrlInput: document.getElementById('ai-service-url'),
      aiTokenInput: document.getElementById('ai-service-token'),
      saveAiCfgBtn: document.getElementById('btn-save-ai-config'),
      reconnectBtn: document.getElementById('btn-reconnect'),

      // Indicadores de infraestructura
      badgeAi: document.getElementById('badge-ai'),
      badgeApi: document.getElementById('badge-api'),
      badgeWss: document.getElementById('badge-wss'),
      badgeRds: document.getElementById('badge-rds'),

      // Grabación y onda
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
      proposalJsonPre: document.getElementById('proposal-json-pre'),
      btnConfirm: document.getElementById('btn-confirm'),
      btnRejectProposal: document.getElementById('btn-reject-proposal'),

      httpStatusText: document.getElementById('http-status-text'),
      httpLatencyText: document.getElementById('http-latency-text'),
      aiLatencyText: document.getElementById('ai-latency-text'),
      wssEventText: document.getElementById('wss-event-text'),
      wssCorrelationBadge: document.getElementById('wss-correlation-badge'),

      // Catálogo y consola
      catalogList: document.getElementById('catalog-pills'),
      consoleLog: document.getElementById('console-log'),
      btnClearConsole: document.getElementById('btn-clear-console'),
      alertBox: document.getElementById('runtime-alert')
    };

    this.waveCtx = this.el.waveCanvas ? this.el.waveCanvas.getContext('2d') : null;
    this.drawIdleWaveform();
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
      this.el.armToggleBtn.textContent = armed ? 'Desarmar control' : 'Habilitar control (Armar)';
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

    if (this.el.recordingStatus) {
      if (isRecording) this.el.recordingStatus.textContent = 'Grabando voz… habla claramente una sola orden.';
      else if (isInterpreting) this.el.recordingStatus.textContent = 'Interpretando audio en el servicio auxiliar IA…';
      else if (hasProposal) this.el.recordingStatus.textContent = 'Propuesta recibida. Revisa y confirma explícitamente.';
      else if (state === CONTROLLER_STATES.CONFIRMADO) this.el.recordingStatus.textContent = 'Orden confirmada y enviada.';
      else if (state === CONTROLLER_STATES.ERROR) this.el.recordingStatus.textContent = `Estado de seguridad ERROR: ${reason || 'requiere revisión manual.'}`;
      else if (armed) this.el.recordingStatus.textContent = 'Control habilitado. Pulsa "Grabar" para capturar voz.';
      else this.el.recordingStatus.textContent = 'Sistema desarmado. Habilita el control antes de grabar.';
    }

    if (!isRecording) {
      this.updateRecordingProgress(0, 8000);
      this.drawIdleWaveform();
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
    ctx.fillStyle = '#0c101b';
    ctx.fillRect(0, 0, width, height);

    // Línea central
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, height / 2);
    ctx.lineTo(width, height / 2);
    ctx.stroke();

    // Onda activa
    ctx.strokeStyle = rms > 0.03 ? '#c084fc' : '#38bdf8';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    const sliceWidth = width / samples.length;
    let x = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const v = samples[i] / 128.0;
      const y = (v * height) / 2;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      x += sliceWidth;
    }
    ctx.lineTo(width, height / 2);
    ctx.stroke();
  }

  drawIdleWaveform() {
    const canvas = this.el.waveCanvas;
    const ctx = this.waveCtx;
    if (!canvas || !ctx) return;
    const { width, height } = canvas;
    ctx.fillStyle = '#0c101b';
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = 'rgba(168, 85, 247, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, height / 2);
    ctx.lineTo(width, height / 2);
    ctx.stroke();
  }

  renderProposal(proposal, rawPayload = null, aiLatencyMs = null) {
    if (aiLatencyMs !== null && this.el.aiLatencyText) {
      this.el.aiLatencyText.textContent = `${aiLatencyMs} ms`;
    }

    if (!proposal) {
      if (this.el.proposalCode) this.el.proposalCode.textContent = 'Sin propuesta vigente';
      if (this.el.proposalNumeric) this.el.proposalNumeric.textContent = '—';
      if (this.el.proposalDuration) this.el.proposalDuration.textContent = '—';
      if (rawPayload && this.el.proposalJsonPre) {
        this.el.proposalJsonPre.textContent = JSON.stringify(rawPayload, null, 2);
      } else if (this.el.proposalJsonPre) {
        this.el.proposalJsonPre.textContent = '{}';
      }
      return;
    }

    if (this.el.transcriptionText) {
      this.el.transcriptionText.textContent = proposal.transcripcion || '—';
    }
    if (this.el.proposalCode) {
      this.el.proposalCode.textContent = `${proposal.codigo} (${proposal.nombre_comando})`;
    }
    if (this.el.proposalNumeric) {
      this.el.proposalNumeric.textContent = `Código real #${proposal.codigo_numerico} · id_comando ${proposal.id_comando}`;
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
