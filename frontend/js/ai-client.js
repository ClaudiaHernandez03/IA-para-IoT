/**
 * @file ai-client.js
 * @description Cliente desacoplado para el servicio auxiliar FastAPI (POST /voice/interpret).
 * Nunca incluye claves de Gemini ni Groq; envía FormData por HTTPS con timeout y AbortController.
 */

import { APP_CONFIG } from './config.js';

export class AiClient {
  constructor({
    baseUrl = APP_CONFIG.DEFAULT_AI_SERVICE_URL,
    authToken = '',
    timeoutMs = APP_CONFIG.AI_TIMEOUT_MS,
    fetchImpl = typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null
  } = {}) {
    this.baseUrl = String(baseUrl || '').replace(/\/+$/, '');
    this.authToken = String(authToken || '').trim();
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
    this.activeController = null;
  }

  setBaseUrl(url) {
    this.baseUrl = String(url || '').trim().replace(/\/+$/, '');
  }

  setAuthToken(token) {
    this.authToken = String(token || '').trim();
  }

  _buildUrl(path) {
    return `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
  }

  async checkHealth() {
    if (typeof this.fetchImpl !== 'function') {
      return { ok: false, status: 0, data: null, error: 'Fetch no disponible.', latencyMs: 0 };
    }
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    const startedAt = performance.now();

    try {
      const response = await this.fetchImpl(this._buildUrl(APP_CONFIG.AI_ENDPOINTS.HEALTH), {
        method: 'GET',
        signal: controller.signal,
        headers: { Accept: 'application/json' }
      });
      clearTimeout(timeoutId);
      const latencyMs = Math.round(performance.now() - startedAt);
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) {
        return {
          ok: false,
          status: response.status,
          data,
          error: `Servicio IA no disponible (HTTP ${response.status}).`,
          latencyMs
        };
      }
      return { ok: true, status: response.status, data, error: null, latencyMs };
    } catch (err) {
      clearTimeout(timeoutId);
      return {
        ok: false,
        status: 0,
        data: null,
        error: err?.name === 'AbortError'
          ? 'Timeout al verificar el servicio auxiliar de IA.'
          : 'No se pudo conectar al servicio auxiliar de IA.',
        latencyMs: Math.round(performance.now() - startedAt)
      };
    }
  }

  async interpretAudio({ blob, mimeType = 'audio/webm', durationMs = 0, provider = 'gemini' }) {
    const ext = mimeType.includes('ogg')
      ? 'ogg'
      : mimeType.includes('mp4')
      ? 'mp4'
      : mimeType.includes('wav')
      ? 'wav'
      : 'webm';

    const formData = new FormData();
    formData.append('audio', blob, `comando.${ext}`);
    formData.append('provider', provider);
    if (durationMs > 0) {
      formData.append('duracion_audio_ms', String(Math.round(durationMs)));
    }

    return this._postForm(formData);
  }

  async interpretText({ text, provider = 'gemini' }) {
    const formData = new FormData();
    formData.append('texto_prueba', String(text || '').trim());
    formData.append('provider', provider);
    return this._postForm(formData);
  }

  async _postForm(formData) {
    if (typeof this.fetchImpl !== 'function') {
      return { ok: false, status: 0, data: null, error: 'Fetch no disponible.', latencyMs: 0 };
    }

    this.abortPending();
    const controller = new AbortController();
    this.activeController = controller;

    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);
    const startedAt = performance.now();

    const headers = { Accept: 'application/json' };
    if (this.authToken) {
      headers['X-Voice-Token'] = this.authToken;
    }

    try {
      const response = await this.fetchImpl(this._buildUrl(APP_CONFIG.AI_ENDPOINTS.INTERPRET), {
        method: 'POST',
        body: formData,
        headers,
        signal: controller.signal
      });

      clearTimeout(timeoutId);
      const latencyMs = Math.round(performance.now() - startedAt);
      const rawText = await response.text();

      let payload = null;
      try {
        payload = rawText ? JSON.parse(rawText) : null;
      } catch {
        return {
          ok: false,
          status: response.status,
          data: null,
          error: 'El servicio auxiliar devolvió JSON inválido.',
          isInvalidJson: true,
          latencyMs
        };
      }

      if (!response.ok) {
        const detail = payload?.detail || `HTTP ${response.status} ${response.statusText}`;
        return {
          ok: false,
          status: response.status,
          data: payload,
          error: String(detail),
          isQuotaError: response.status === 429,
          isAuthError: response.status === 401,
          isTimeout: response.status === 504,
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
    } catch (err) {
      clearTimeout(timeoutId);
      const latencyMs = Math.round(performance.now() - startedAt);
      const isTimeout = err?.name === 'AbortError';
      return {
        ok: false,
        status: 0,
        data: null,
        error: isTimeout
          ? `Tiempo de espera agotado (${this.timeoutMs} ms) al consultar el servicio de IA.`
          : String(err?.message || 'Error de red al consultar el servicio de IA.'),
        isTimeout,
        latencyMs
      };
    } finally {
      if (this.activeController === controller) {
        this.activeController = null;
      }
    }
  }

  abortPending() {
    if (this.activeController) {
      try {
        this.activeController.abort();
      } catch {
        // Ignorar
      }
      this.activeController = null;
    }
  }
}
