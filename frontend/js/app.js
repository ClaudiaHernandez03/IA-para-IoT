/**
 * @file app.js
 * @description Orquestador principal de la Práctica 5.3: IA para IoT.
 * Conecta AudioManager, AiClient, CommandController, ApiClient, WsClient y VoiceUI.
 */

import { APP_CONFIG, extractCommandList, resolveCatalogFromRds } from './config.js';
import { ApiClient } from './api-client.js';
import { WsClient, WS_STATES, classifyWsEvent, correlateWsEvent } from './ws-client.js';
import { AudioManager, checkAudioSupport } from './audio-manager.js';
import { AiClient } from './ai-client.js';
import { CommandController, CONTROL_MODES, CONTROLLER_STATES } from './command-controller.js';
import { VoiceUI } from './ui.js';

const STORAGE_KEYS = {
  AI_URL: 'p53_ai_service_url',
  AI_TOKEN: 'p53_ai_service_token',
  PROVIDER: 'p53_ai_provider'
};

class VoiceControlApp {
  constructor() {
    this.ui = new VoiceUI();
    this.lastDispatchedRequest = null;
    this.controlSessionId = `voice_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    this.selectedProvider = localStorage.getItem(STORAGE_KEYS.PROVIDER) || APP_CONFIG.AI_PROVIDERS.GEMINI;

    const savedAiUrl = localStorage.getItem(STORAGE_KEYS.AI_URL) || APP_CONFIG.DEFAULT_AI_SERVICE_URL;
    const savedAiToken = localStorage.getItem(STORAGE_KEYS.AI_TOKEN) || '';

    if (this.ui.el.aiUrlInput) this.ui.el.aiUrlInput.value = savedAiUrl;
    if (this.ui.el.aiTokenInput) this.ui.el.aiTokenInput.value = savedAiToken;
    this.ui.setSelectedProvider(this.selectedProvider);

    this.apiClient = new ApiClient({
      controlSessionId: this.controlSessionId,
      onLog: (msg, tag) => this.ui.appendLog(msg, tag)
    });

    this.aiClient = new AiClient({
      baseUrl: savedAiUrl,
      authToken: savedAiToken
    });

    this.controller = new CommandController({
      onDispatchCommand: (cmd, isStop) => this._dispatchToAws(cmd, isStop),
      onStateChange: (state, meta) => this.ui.renderControllerState(state, meta),
      onProposalChange: (proposal) => {
        if (!proposal) this.ui.renderProposal(null);
      },
      onKeepaliveChange: (active) => {
        if (active) {
          this.wsClient.startKeepalive();
        } else {
          this.wsClient.stopKeepalive();
        }
      },
      onLog: (msg, tag) => this.ui.appendLog(msg, tag)
    });

    this.wsClient = new WsClient({
      vehicleId: APP_CONFIG.VEHICLE_ID,
      controlSessionId: this.controlSessionId,
      onStateChange: (wsState) => this._handleWsState(wsState),
      onEvent: (event) => this._handleWsEvent(event),
      onLog: (msg, tag) => this.ui.appendLog(msg, tag)
    });

    this.audioManager = new AudioManager({
      onWaveform: (samples, rms) => this.ui.drawWaveform(samples, rms),
      onProgress: (elapsed, max) => this.ui.updateRecordingProgress(elapsed, max),
      onComplete: (audioData) => this._handleAudioCaptured(audioData),
      onError: (reason, code) => this._handleAudioError(reason, code)
    });

    this._bindEvents();
    this._init();
  }

  _init() {
    this.ui.setServiceBadge('ai', 'unverified', 'IA: Sin verificar');
    this.ui.setServiceBadge('api', 'unverified', 'API: Sin verificar');
    this.ui.setServiceBadge('wss', 'unverified', 'WSS: Desconectado');
    this.ui.setServiceBadge('rds', 'unverified', 'RDS: Sin verificar');

    this.ui.renderCatalog(this.controller.catalog);
    this.ui.renderControllerState(this.controller.state, {
      mode: this.controller.mode,
      armed: this.controller.armed
    });

    const audioSupport = checkAudioSupport();
    if (!audioSupport.supported) {
      this.ui.showFallbackNotice(audioSupport.reason);
      this.ui.appendLog(audioSupport.reason, 'warn');
    }

    this.ui.appendLog('Aplicación iniciada en Modo Local y estado DESARMADO. Hardware desconectado.', 'info');
    this.refreshInfrastructure();
  }

  _bindEvents() {
    this.ui.el.modeLocalBtn?.addEventListener('click', () => {
      this.audioManager.cancel();
      this.aiClient.abortPending();
      this.controller.setMode(CONTROL_MODES.LOCAL);
      this.ui.showAlert('Modo Local activo: las confirmaciones se simulan localmente sin enviar a AWS.', 'info');
    });

    this.ui.el.modeRedBtn?.addEventListener('click', () => {
      this.audioManager.cancel();
      this.aiClient.abortPending();
      this.controller.setMode(CONTROL_MODES.RED);
      this.ui.showAlert('Modo Red AWS seleccionado: requiere catálogo RDS verificado, WSS online y habilitación explícita.', 'warning');
      if (this.wsClient.state === WS_STATES.DISCONNECTED) {
        this.wsClient.connect();
      }
    });

    this.ui.el.armToggleBtn?.addEventListener('click', () => {
      if (this.controller.armed) {
        this.audioManager.cancel();
        this.aiClient.abortPending();
        this.controller.disarm('Desarme solicitado por el usuario');
      } else {
        const res = this.controller.arm();
        if (!res.ok) {
          this.ui.showAlert(`No se pudo armar: ${res.reason}`, 'danger');
        } else {
          this.ui.showAlert('', 'info');
        }
      }
    });

    const selectProvider = (provider) => {
      this.selectedProvider = provider;
      localStorage.setItem(STORAGE_KEYS.PROVIDER, this.selectedProvider);
      this.ui.setSelectedProvider(this.selectedProvider);
      this.ui.appendLog(`Proveedor IA seleccionado: ${this.selectedProvider.toUpperCase()}.`, 'info');
    };

    this.ui.el.providerSelect?.addEventListener('change', (e) => {
      selectProvider(e.target.value);
    });
    this.ui.el.providerGeminiBtn?.addEventListener('click', () => selectProvider(APP_CONFIG.AI_PROVIDERS.GEMINI));
    this.ui.el.providerGroqBtn?.addEventListener('click', () => selectProvider(APP_CONFIG.AI_PROVIDERS.GROQ));

    this.ui.el.saveAiCfgBtn?.addEventListener('click', () => {
      const url = this.ui.el.aiUrlInput?.value.trim() || APP_CONFIG.DEFAULT_AI_SERVICE_URL;
      const token = this.ui.el.aiTokenInput?.value.trim() || '';
      localStorage.setItem(STORAGE_KEYS.AI_URL, url);
      localStorage.setItem(STORAGE_KEYS.AI_TOKEN, token);
      this.aiClient.setBaseUrl(url);
      this.aiClient.setAuthToken(token);
      this.ui.appendLog(`Configuración de servicio auxiliar actualizada (${url}).`, 'info');
      this.checkAiHealth();
    });

    this.ui.el.reconnectBtn?.addEventListener('click', () => {
      this.refreshInfrastructure();
    });

    this.ui.el.btnRecord?.addEventListener('click', async () => {
      const gate = this.controller.beginRecording();
      if (!gate.ok) {
        this.ui.showAlert(gate.reason, 'warning');
        return;
      }
      this.ui.showAlert('', 'info');
      const started = await this.audioManager.start();
      if (!started) {
        this.controller.cancelCurrent('No se pudo iniciar la grabación.');
      } else {
        this.ui.appendLog('Micrófono activo. Grabando (máximo 8 s)...', 'info');
      }
    });

    this.ui.el.btnStopRecord?.addEventListener('click', () => {
      if (this.audioManager.isRecording) {
        this.audioManager.stop();
        this.ui.appendLog('Grabación finalizada por el usuario.', 'info');
      }
    });

    this.ui.el.btnCancel?.addEventListener('click', () => {
      this.audioManager.cancel();
      this.aiClient.abortPending();
      this.controller.cancelCurrent('Operación cancelada por el usuario.');
      this.ui.renderProposal(null);
    });

    this.ui.el.btnConfirm?.addEventListener('click', async () => {
      const result = await this.controller.confirmProposal();
      if (result?.localSimulated) {
        this.ui.renderHttpResult({
          ok: true,
          status: 200,
          message: `[SIMULACIÓN LOCAL] ${result.proposal.nombre_comando} (sin envío a AWS)`,
          latencyMs: 0
        });
      }
    });

    this.ui.el.btnRejectProposal?.addEventListener('click', () => {
      this.controller.cancelCurrent('Propuesta rechazada manualmente por el usuario.');
      this.ui.renderProposal(null);
    });

    this.ui.el.btnEmergencyStop?.addEventListener('click', () => {
      this._triggerImmediateStop('Botón DETENER prioritario presionado');
    });

    this.ui.el.btnSendFallback?.addEventListener('click', async () => {
      const text = this.ui.el.textFallbackInput?.value.trim() || '';
      if (!text) {
        this.ui.showAlert('Escribe una frase de prueba en español antes de enviar.', 'warning');
        return;
      }
      await this._interpretFallbackText(text);
    });

    this.ui.el.btnClearConsole?.addEventListener('click', () => {
      this.ui.clearConsole();
    });

    // Atajos de teclado accesibles: Escape o Espacio (fuera de campos de texto) -> DETENER prioritario
    document.addEventListener('keydown', (event) => {
      const tag = (event.target?.tagName || '').toLowerCase();
      const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select';
      if (event.key === 'Escape') {
        event.preventDefault();
        this._triggerImmediateStop('Tecla Escape (DETENER prioritario)');
      } else if (event.code === 'Space' && !isTyping) {
        event.preventDefault();
        this._triggerImmediateStop('Barra espaciadora (DETENER prioritario)');
      }
    });

    // Seguridad: cancelar y desarmar si se oculta o cierra la pestaña
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.audioManager.cancel();
        this.aiClient.abortPending();
        this.controller.handlePageHidden();
      }
    });

    window.addEventListener('pagehide', () => {
      this.wsClient.stopKeepalive();
      if (this.controller.activeMovement && this.controller.mode === CONTROL_MODES.RED) {
        const stopUrl = `${APP_CONFIG.API_BASE_URL}${APP_CONFIG.ENDPOINTS.VEHICULO_DETENER(APP_CONFIG.VEHICLE_ID)}`;
        try {
          fetch(stopUrl, {
            method: 'POST',
            keepalive: true,
            headers: {
              'Content-Type': 'application/json',
              'X-Control-Session': this.controlSessionId
            },
            body: JSON.stringify({
              origen: APP_CONFIG.COMMAND_ORIGIN,
              esperar_confirmacion_ms: 120,
              sesion_control: this.controlSessionId
            })
          });
        } catch {
          // Ignorar en cierre de pestaña
        }
      }
    });
  }

  async refreshInfrastructure() {
    this.ui.appendLog('Verificando infraestructura: servicio auxiliar IA, API AWS, catálogo RDS y WSS...', 'info');
    await Promise.all([this.checkAiHealth(), this.checkAwsAndRds()]);
    this.wsClient.connect();
  }

  async checkAiHealth() {
    const res = await this.aiClient.checkHealth();
    if (!res.ok) {
      this.ui.setServiceBadge('ai', 'error', 'IA: Sin conexión');
      this.ui.appendLog(`Servicio auxiliar IA no disponible: ${res.error}`, 'warn');
      return;
    }

    const gemOk = Boolean(res.data?.providers?.gemini?.configured);
    const groqOk = Boolean(res.data?.providers?.groq?.configured);
    if (gemOk || groqOk) {
      const activeList = [gemOk ? 'Gemini' : null, groqOk ? 'Groq' : null].filter(Boolean).join('/');
      this.ui.setServiceBadge('ai', 'ok', `IA: Lista (${activeList})`);
      this.ui.appendLog(`Servicio auxiliar IA disponible (${activeList}) en ${res.latencyMs} ms.`, 'ok');
    } else {
      this.ui.setServiceBadge('ai', 'warn', 'IA: Sin claves (.env)');
      this.ui.appendLog('Servicio auxiliar responde, pero faltan claves en backend/.env.', 'warn');
    }
  }

  async checkAwsAndRds() {
    const health = await this.apiClient.checkHealth();
    if (health.ok) {
      this.ui.setServiceBadge('api', 'ok', `API: Online (${health.latencyMs} ms)`);
      this.controller.setConnectivity({ restReachable: true });
    } else {
      this.ui.setServiceBadge('api', 'error', 'API: Fuera de línea');
      this.ui.setServiceBadge('rds', 'unverified', 'RDS: Sin verificar');
      this.controller.setConnectivity({ restReachable: false });
      this.ui.appendLog(`API AWS no respondió /health: ${health.error}`, 'error');
      return;
    }

    const cmdRes = await this.apiClient.getCommands(APP_CONFIG.VEHICLE_ID);
    if (!cmdRes.ok) {
      this.ui.setServiceBadge('rds', 'error', 'RDS: Error consulta');
      this.controller.setCatalog(null, { verifiedFromRds: false });
      this.ui.appendLog(`No se pudo consultar catálogo RDS: ${cmdRes.error}`, 'error');
      return;
    }

    const list = extractCommandList(cmdRes.data);
    if (list.length === 0) {
      this.ui.setServiceBadge('rds', 'warn', 'RDS: Catálogo vacío');
      this.controller.setCatalog(null, { verifiedFromRds: false });
      this.ui.appendLog('RDS respondió sin comandos activos.', 'warn');
      return;
    }

    const resolved = resolveCatalogFromRds(list);
    this.controller.setCatalog(resolved, { verifiedFromRds: true });
    this.ui.renderCatalog(resolved);
    this.ui.setServiceBadge('rds', 'ok', `RDS: Verificado (${list.length} cmd)`);
    this.ui.appendLog(`Catálogo real verificado desde RDS (${list.length} comandos en ${cmdRes.latencyMs} ms).`, 'ok');
  }

  _handleWsState(wsState) {
    if (wsState === WS_STATES.ONLINE) {
      this.ui.setServiceBadge('wss', 'ok', 'WSS: Conectado');
      this.controller.setConnectivity({ wsOnline: true });
    } else if (wsState === WS_STATES.CONNECTING) {
      this.ui.setServiceBadge('wss', 'warn', 'WSS: Conectando…');
    } else {
      this.ui.setServiceBadge('wss', 'error', 'WSS: Desconectado');
      this.controller.setConnectivity({ wsOnline: false });
    }
  }

  _handleWsEvent(rawEvent) {
    const classification = classifyWsEvent(rawEvent, APP_CONFIG.VEHICLE_ID);
    if (!classification.accepted) {
      this.ui.appendLog(`Evento WSS ignorado (${classification.reason}).`, 'warn');
      return;
    }

    const correlation = correlateWsEvent(rawEvent, this.lastDispatchedRequest);
    this.ui.renderWsEvent(rawEvent, correlation);
    this.ui.appendLog(
      `Evento WSS [${classification.type}] recibido${correlation.correlated ? ' — CORRELACIONADO con última orden HTTP' : ''}.`,
      'ws'
    );
  }

  async _handleAudioCaptured({ blob, mimeType, durationMs, peakRms }) {
    if (peakRms > 0 && peakRms < 0.008) {
      this.controller.cancelCurrent('Silencio detectado en la grabación; no se envió a IA.');
      this.ui.showAlert('Se detectó silencio o volumen demasiado bajo. Habla más cerca del micrófono.', 'warning');
      return;
    }

    const gate = this.controller.beginInterpreting();
    if (!gate.ok) return;

    this.ui.appendLog(
      `Enviando audio (${(blob.size / 1024).toFixed(1)} KB, ${(durationMs / 1000).toFixed(1)} s, ${mimeType}) a ${this.selectedProvider.toUpperCase()}...`,
      'info'
    );

    const aiRes = await this.aiClient.interpretAudio({
      blob,
      mimeType,
      durationMs,
      provider: this.selectedProvider
    });

    this._processAiResponse(aiRes);
  }

  async _interpretFallbackText(text) {
    const gate = this.controller.beginInterpreting();
    if (!gate.ok) {
      this.ui.showAlert(gate.reason, 'warning');
      return;
    }
    this.ui.showAlert('', 'info');
    this.ui.appendLog(`[TEXTO DE PRUEBA] Enviando frase "${text}" a ${this.selectedProvider.toUpperCase()}...`, 'info');

    const aiRes = await this.aiClient.interpretText({
      text,
      provider: this.selectedProvider
    });

    this._processAiResponse(aiRes);
  }

  _processAiResponse(aiRes) {
    if (!aiRes.ok) {
      if (aiRes.isQuotaError) {
        this.ui.showAlert('Cuota gratuita agotada (HTTP 429). No se activará facturación; cambia de proveedor o intenta más tarde.', 'danger');
      } else if (aiRes.isTimeout) {
        this.ui.showAlert('Timeout al consultar el servicio de IA. El sistema fue desarmado por seguridad.', 'danger');
      } else {
        this.ui.showAlert(`Error del servicio IA: ${aiRes.error}`, 'danger');
      }
      this.ui.renderProposal(null, aiRes.data, aiRes.latencyMs);
      this.controller.handleFault(aiRes.error || 'Fallo al interpretar con IA', { tryStopIfMoving: true });
      return;
    }

    const payload = aiRes.data;
    this.ui.renderTranscriptionOnly(payload?.transcripcion || '—');

    const validation = this.controller.receiveProposal(payload);
    if (!validation.accepted) {
      this.ui.renderProposal(null, payload, aiRes.latencyMs);
      this.ui.showAlert(`Propuesta rechazada: ${validation.reason}`, 'warning');
      return;
    }

    this.ui.renderProposal(validation.proposal, payload, aiRes.latencyMs);
    this.ui.showAlert('Propuesta validada. Confirma explícitamente para ejecutar o cancela.', 'success');
  }

  _handleAudioError(reason, code) {
    this.ui.appendLog(`Audio (${code}): ${reason}`, 'error');
    if (code === 'PERMISSION_DENIED' || code === 'NO_MICROPHONE' || code === 'UNSUPPORTED') {
      this.ui.showFallbackNotice(reason);
    }
    this.ui.showAlert(reason, 'warning');
    if (this.controller.state === CONTROLLER_STATES.GRABANDO) {
      this.controller.cancelCurrent(reason);
    }
  }

  async _dispatchToAws(command, isStop) {
    this.lastDispatchedRequest = {
      codigo_numerico: command.codigo_numerico,
      id_comando: command.id_comando,
      origen: APP_CONFIG.COMMAND_ORIGIN,
      sentAtEpochMs: Date.now()
    };

    const result = isStop
      ? await this.apiClient.stopVehicle(APP_CONFIG.VEHICLE_ID)
      : await this.apiClient.sendMovement(command.id_comando, APP_CONFIG.VEHICLE_ID);

    this.ui.renderHttpResult({
      ok: result.ok,
      status: result.status,
      message: result.ok
        ? `${command.nombre_comando || command.nombre} (#${command.codigo_numerico})`
        : result.error,
      latencyMs: result.latencyMs
    });

    return result;
  }

  async _triggerImmediateStop(reason) {
    this.audioManager.cancel();
    this.aiClient.abortPending();
    this.apiClient.abortPending();
    await this.controller.triggerEmergencyStop(reason);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__voiceApp = new VoiceControlApp();
});
