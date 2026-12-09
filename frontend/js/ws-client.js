/**
 * @file ws-client.js
 * @description Cliente WebSocket seguro (WSS) con reconexión limitada, filtrado por vehículo
 * y correlación de eventos para la Excavadora IoT CAT-320.
 */

import { APP_CONFIG, buildWsUrl } from './config.js';

export const WS_STATES = Object.freeze({
  ONLINE: 'ONLINE',
  CONNECTING: 'CONNECTING',
  DISCONNECTED: 'DISCONNECTED'
});

export class WsClient {
  constructor({
    vehicleId = APP_CONFIG.VEHICLE_ID,
    controlSessionId = null,
    maxReconnectAttempts = APP_CONFIG.WS_MAX_RECONNECT_ATTEMPTS,
    onStateChange = null,
    onEvent = null,
    onLog = null
  } = {}) {
    this.vehicleId = vehicleId;
    this.controlSessionId = controlSessionId;
    this.maxReconnectAttempts = maxReconnectAttempts;
    this.onStateChange = onStateChange;
    this.onEvent = onEvent;
    this.onLog = onLog;

    this.socket = null;
    this.state = WS_STATES.DISCONNECTED;
    this.reconnectAttempts = 0;
    this.reconnectTimerId = null;
    this.keepaliveTimerId = null;
    this.manualClose = false;
  }

  connect() {
    this.clearReconnectTimer();
    this.manualClose = false;

    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const wsUrl = buildWsUrl(this.vehicleId);
    this.updateState(WS_STATES.CONNECTING, { url: wsUrl, attempt: this.reconnectAttempts + 1 });
    this.log(`Conectando a WSS: ${wsUrl}...`, 'ws');

    try {
      this.socket = new WebSocket(wsUrl);
    } catch (err) {
      this.updateState(WS_STATES.DISCONNECTED, { reason: err.message });
      this.scheduleReconnect();
      return;
    }

    this.socket.addEventListener('open', () => {
      this.reconnectAttempts = 0;
      this.updateState(WS_STATES.ONLINE, { url: wsUrl });
      if (this.controlSessionId) {
        this.socket.send(JSON.stringify({
          tipo: 'identificar',
          rol: 'controlador',
          sesion_control: this.controlSessionId,
          id_vehiculo: this.vehicleId
        }));
      }
      this.log('Sesión WSS abierta con AWS.', 'ws');
    });

    this.socket.addEventListener('message', (event) => {
      this.handleMessage(event.data);
    });

    this.socket.addEventListener('error', () => {
      this.log('Error detectado en canal WebSocket WSS.', 'error');
    });

    this.socket.addEventListener('close', (event) => {
      this.socket = null;
      this.stopKeepalive();
      this.updateState(WS_STATES.DISCONNECTED, { code: event.code, wasClean: event.wasClean });
      this.log(`WebSocket cerrado (código ${event.code}).`, 'ws');
      if (!this.manualClose) {
        this.scheduleReconnect();
      }
    });
  }

  handleMessage(rawData) {
    if (!rawData || typeof rawData !== 'string') return;
    try {
      const parsed = JSON.parse(rawData);
      if (typeof this.onEvent === 'function') {
        this.onEvent(parsed);
      }
    } catch {
      this.log('Trama WSS descartada por JSON inválido.', 'warn');
    }
  }

  sendPing() {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({
        tipo: 'ping',
        rol: 'controlador',
        sesion_control: this.controlSessionId || undefined
      }));
      return true;
    }
    return false;
  }

  startKeepalive(intervalMs = APP_CONFIG.WS_KEEPALIVE_INTERVAL_MS || 5000) {
    this.stopKeepalive();
    this.sendPing();
    this.keepaliveTimerId = setInterval(() => {
      this.sendPing();
    }, intervalMs);
  }

  stopKeepalive() {
    if (this.keepaliveTimerId) {
      clearInterval(this.keepaliveTimerId);
      this.keepaliveTimerId = null;
    }
  }

  disconnect() {
    this.manualClose = true;
    this.stopKeepalive();
    this.clearReconnectTimer();
    if (this.socket) {
      try {
        this.socket.close(1000, 'Cierre solicitado por cliente');
      } catch {
        // Ignorar
      }
      this.socket = null;
    }
    this.updateState(WS_STATES.DISCONNECTED, { reason: 'Desconexión manual' });
  }

  scheduleReconnect() {
    this.clearReconnectTimer();
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.log(`Límite de reconexión WSS alcanzado (${this.maxReconnectAttempts} intentos). Reconecta manualmente.`, 'error');
      return;
    }
    this.reconnectAttempts += 1;
    const delayMs = Math.min(
      APP_CONFIG.WS_RECONNECT_BASE_MS * Math.pow(1.5, this.reconnectAttempts - 1),
      APP_CONFIG.WS_RECONNECT_MAX_MS
    );
    this.log(`Reintentando WSS en ${(delayMs / 1000).toFixed(1)} s (intento ${this.reconnectAttempts}/${this.maxReconnectAttempts})...`, 'ws');
    this.reconnectTimerId = setTimeout(() => this.connect(), delayMs);
  }

  clearReconnectTimer() {
    if (this.reconnectTimerId) {
      clearTimeout(this.reconnectTimerId);
      this.reconnectTimerId = null;
    }
  }

  updateState(newState, meta = {}) {
    this.state = newState;
    if (typeof this.onStateChange === 'function') {
      this.onStateChange(this.state, meta);
    }
  }

  log(msg, tag = 'ws') {
    if (typeof this.onLog === 'function') {
      this.onLog(msg, tag);
    }
  }
}

/**
 * Filtra un evento WSS por estructura, tipo reconocido y vehículo asignado.
 */
export function classifyWsEvent(event, vehicleId = APP_CONFIG.VEHICLE_ID) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    return { accepted: false, reason: 'FORMATO_INVALIDO', type: null };
  }
  const type = typeof event.tipo === 'string' ? event.tipo : (typeof event.evento === 'string' ? event.evento : null);
  if (!type || !APP_CONFIG.WS_EVENT_TYPES.includes(type)) {
    return { accepted: false, reason: 'TIPO_NO_RECONOCIDO', type };
  }
  if (event.id_vehiculo !== undefined && event.id_vehiculo !== null && Number(event.id_vehiculo) !== Number(vehicleId)) {
    return { accepted: false, reason: 'OTRO_VEHICULO', type };
  }
  return { accepted: true, reason: null, type };
}

/**
 * Correlaciona un evento WSS con la última orden HTTP aceptada.
 * Nota: un evento correlacionado confirma publicación en el backend; NO afirma ejecución física.
 */
export function correlateWsEvent(event, request) {
  const none = { correlated: false, matchedBy: [], deltaMs: null };
  if (!event || !request) return none;
  if (event.tipo !== 'movimiento_individual' && event.tipo !== 'detener') return none;

  const matchedBy = [];
  if (event.codigo === undefined || Number(event.codigo) !== Number(request.codigo_numerico)) return none;
  matchedBy.push('codigo');

  if (event.id_comando !== undefined && request.id_comando !== undefined) {
    if (Number(event.id_comando) !== Number(request.id_comando)) return none;
    matchedBy.push('id_comando');
  }

  if (event.origen !== undefined && request.origen !== undefined) {
    if (event.origen !== request.origen) return none;
    matchedBy.push('origen');
  }

  let deltaMs = null;
  const eventMs = Date.parse(event.timestamp);
  if (Number.isFinite(eventMs) && Number.isFinite(request.sentAtEpochMs)) {
    deltaMs = Math.round(eventMs - request.sentAtEpochMs);
    matchedBy.push('hora');
  }

  return { correlated: true, matchedBy, deltaMs };
}
