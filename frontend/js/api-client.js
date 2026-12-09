/**
 * @file api-client.js
 * @description Cliente REST modular para las 21 APIs existentes en AWS EC2.
 * Reutilizable como adaptador de comandos junto a CONTROL (Práctica 4.1).
 */

import { APP_CONFIG, buildApiUrl } from './config.js';

export class ApiClient {
  /**
   * @param {object} [options]
   * @param {number} [options.timeoutMs=APP_CONFIG.HTTP_TIMEOUT_MS]
   * @param {typeof fetch} [options.fetchImpl]
   * @param {(msg: string, tag?: string) => void} [options.onLog]
   */
  constructor({
    timeoutMs = APP_CONFIG.HTTP_TIMEOUT_MS,
    fetchImpl = typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null,
    controlSessionId = null,
    onLog = null
  } = {}) {
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
    this.controlSessionId = controlSessionId;
    this.onLog = onLog;
    this.activeControllers = new Set();
  }

  /**
   * Ejecuta una solicitud HTTP con timeout, AbortController y parseo JSON seguro.
   * Nota: abortar en cliente no garantiza cancelar una orden ya procesada en el servidor.
   */
  async request(endpoint, options = {}) {
    if (typeof this.fetchImpl !== 'function') {
      return { ok: false, status: 0, data: null, error: 'Fetch API no disponible.', latencyMs: 0 };
    }

    const url = buildApiUrl(endpoint);
    const controller = new AbortController();
    this.activeControllers.add(controller);

    const timeoutMs = options.timeoutMs || this.timeoutMs;
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = performance.now();

    try {
      const response = await this.fetchImpl(url, {
        ...options,
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(options.headers || {})
        }
      });

      clearTimeout(timeoutId);
      const latencyMs = Math.round(performance.now() - startedAt);
      const rawText = await response.text();

      let payload = null;
      if (rawText) {
        try {
          payload = JSON.parse(rawText);
        } catch {
          return {
            ok: false,
            status: response.status,
            data: null,
            error: 'Respuesta JSON inválida desde la API AWS.',
            latencyMs
          };
        }
      } else {
        payload = {};
      }

      if (!response.ok) {
        const detail = payload?.detail || payload?.mensaje || `HTTP ${response.status} ${response.statusText}`;
        return {
          ok: false,
          status: response.status,
          data: payload,
          error: String(detail),
          latencyMs
        };
      }

      return {
        ok: true,
        status: response.status,
        data: payload,
        error: null,
        latencyMs
      };
    } catch (error) {
      clearTimeout(timeoutId);
      const latencyMs = Math.round(performance.now() - startedAt);
      const isAbort = error?.name === 'AbortError';
      return {
        ok: false,
        status: 0,
        data: null,
        error: isAbort
          ? `Tiempo de espera agotado (${timeoutMs} ms) o solicitud abortada al contactar AWS.`
          : String(error?.message || 'Error de red al contactar AWS.'),
        aborted: isAbort,
        latencyMs
      };
    } finally {
      this.activeControllers.delete(controller);
    }
  }

  /** Verifica disponibilidad del proceso FastAPI (no valida RDS). */
  async checkHealth() {
    return this.request(APP_CONFIG.ENDPOINTS.HEALTH, { method: 'GET', timeoutMs: 4000 });
  }

  /** Consulta detalle del vehículo en RDS. */
  async getVehicle(vehicleId = APP_CONFIG.VEHICLE_ID) {
    return this.request(APP_CONFIG.ENDPOINTS.VEHICULO_DETALLE(vehicleId), { method: 'GET' });
  }

  /** Consulta catálogo real de comandos en RDS. */
  async getCommands(vehicleId = APP_CONFIG.VEHICLE_ID) {
    return this.request(APP_CONFIG.ENDPOINTS.VEHICULO_COMANDOS(vehicleId), { method: 'GET' });
  }

  /** Consulta estado actual del vehículo en RDS. */
  async getVehicleState(vehicleId = APP_CONFIG.VEHICLE_ID) {
    return this.request(APP_CONFIG.ENDPOINTS.VEHICULO_ESTADO(vehicleId), { method: 'GET' });
  }

  /** Envía un movimiento autorizado mediante POST /api/movimientos (nunca GET). */
  async sendMovement(commandId, vehicleId = APP_CONFIG.VEHICLE_ID) {
    const idComando = Number(commandId);
    const idVehiculo = Number(vehicleId);
    if (!Number.isInteger(idComando) || idComando <= 0) {
      throw new Error(`id_comando inválido: ${commandId}`);
    }
    if (!Number.isInteger(idVehiculo) || idVehiculo <= 0) {
      throw new Error(`id_vehiculo inválido: ${vehicleId}`);
    }

    const sessionHeaders = this.controlSessionId ? { 'X-Control-Session': this.controlSessionId } : {};
    return this.request(APP_CONFIG.ENDPOINTS.MOVIMIENTOS, {
      method: 'POST',
      headers: sessionHeaders,
      body: JSON.stringify({
        id_vehiculo: idVehiculo,
        id_comando: idComando,
        origen: APP_CONFIG.COMMAND_ORIGIN,
        ...(this.controlSessionId ? { sesion_control: this.controlSessionId } : {})
      })
    });
  }

  /** Envía parada prioritaria directa sin IA mediante POST /api/vehiculos/{id}/detener. */
  async stopVehicle(vehicleId = APP_CONFIG.VEHICLE_ID) {
    const sessionHeaders = this.controlSessionId ? { 'X-Control-Session': this.controlSessionId } : {};
    return this.request(APP_CONFIG.ENDPOINTS.VEHICULO_DETENER(vehicleId), {
      method: 'POST',
      timeoutMs: 4000,
      headers: sessionHeaders,
      body: JSON.stringify({
        origen: APP_CONFIG.COMMAND_ORIGIN,
        esperar_confirmacion_ms: 120,
        ...(this.controlSessionId ? { sesion_control: this.controlSessionId } : {})
      })
    });
  }

  /** Aborta peticiones en curso (no garantiza cancelar ejecución ya iniciada en servidor). */
  abortPending() {
    for (const controller of this.activeControllers) {
      try {
        controller.abort();
      } catch {
        // Ignorar
      }
    }
    this.activeControllers.clear();
  }
}
