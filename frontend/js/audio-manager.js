/**
 * @file audio-manager.js
 * @description Módulo desacoplado de captura de audio mediante MediaDevices y MediaRecorder.
 * No manipula el DOM; notifica muestras de onda, progreso y resultado mediante callbacks.
 */

import { APP_CONFIG } from './config.js';

const PREFERRED_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
  'audio/mpeg'
];

/**
 * Comprueba si el navegador actual soporta captura de micrófono en contexto seguro.
 */
export function checkAudioSupport() {
  const isSecure =
    typeof window !== 'undefined' &&
    (window.isSecureContext ||
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1');

  const hasMediaDevices =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices) &&
    typeof navigator.mediaDevices.getUserMedia === 'function';

  const hasMediaRecorder = typeof MediaRecorder !== 'undefined';

  if (!isSecure) {
    return {
      supported: false,
      reason: 'Contexto no seguro: el micrófono requiere HTTPS (GitHub Pages) o localhost.'
    };
  }
  if (!hasMediaDevices || !hasMediaRecorder) {
    return {
      supported: false,
      reason: 'Este navegador no soporta MediaDevices/MediaRecorder. Usa la entrada de texto de prueba.'
    };
  }
  return { supported: true, reason: null };
}

/**
 * Selecciona el primer MIME soportado por MediaRecorder.isTypeSupported.
 */
export function selectSupportedMimeType() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  for (const mime of PREFERRED_MIME_TYPES) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

export class AudioManager {
  constructor({
    maxDurationMs = APP_CONFIG.MAX_AUDIO_DURATION_MS,
    maxBytes = APP_CONFIG.MAX_AUDIO_BYTES,
    onWaveform = null,
    onProgress = null,
    onComplete = null,
    onError = null
  } = {}) {
    this.maxDurationMs = maxDurationMs;
    this.maxBytes = maxBytes;
    this.onWaveform = onWaveform;
    this.onProgress = onProgress;
    this.onComplete = onComplete;
    this.onError = onError;

    this.stream = null;
    this.recorder = null;
    this.audioContext = null;
    this.analyser = null;
    this.rafId = null;
    this.progressTimerId = null;
    this.maxDurationTimerId = null;

    this.chunks = [];
    this.startedAt = 0;
    this.peakRms = 0;
    this.isRecording = false;
    this.wasCancelled = false;
    this.selectedMime = '';
  }

  async start() {
    if (this.isRecording) return false;

    const support = checkAudioSupport();
    if (!support.supported) {
      this._emitError(support.reason, 'UNSUPPORTED');
      return false;
    }

    this.chunks = [];
    this.peakRms = 0;
    this.wasCancelled = false;

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
    } catch (err) {
      const name = err?.name || 'Error';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        this._emitError(
          'Permiso de micrófono denegado. Habilítalo en el navegador o utiliza la entrada de texto de prueba.',
          'PERMISSION_DENIED'
        );
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        this._emitError(
          'No se detectó ningún micrófono disponible. Utiliza la entrada de texto de prueba.',
          'NO_MICROPHONE'
        );
      } else {
        this._emitError(`No fue posible acceder al micrófono (${name}): ${err?.message || ''}`, 'MIC_ERROR');
      }
      return false;
    }

    this.selectedMime = selectSupportedMimeType();
    try {
      this.recorder = this.selectedMime
        ? new MediaRecorder(this.stream, { mimeType: this.selectedMime })
        : new MediaRecorder(this.stream);
    } catch (err) {
      this._releaseResources();
      this._emitError(`No se pudo iniciar MediaRecorder: ${err?.message || err}`, 'RECORDER_ERROR');
      return false;
    }

    this.recorder.addEventListener('dataavailable', (event) => {
      if (event.data && event.data.size > 0) {
        this.chunks.push(event.data);
      }
    });

    this.recorder.addEventListener('error', () => {
      this._releaseResources();
      this._emitError('Error durante la grabación de audio.', 'RECORDER_RUNTIME_ERROR');
    });

    this.recorder.addEventListener('stop', () => {
      const durationMs = Math.max(0, Math.round(performance.now() - this.startedAt));
      const cancelled = this.wasCancelled;
      const mimeType = this.recorder?.mimeType || this.selectedMime || 'audio/webm';
      const chunksCopy = [...this.chunks];
      const peakRms = this.peakRms;

      this._releaseResources();

      if (cancelled) return;

      const blob = new Blob(chunksCopy, { type: mimeType });
      if (blob.size === 0 || durationMs < APP_CONFIG.MIN_AUDIO_DURATION_MS) {
        this._emitError(
          'La grabación fue demasiado corta o vacía. Mantén la voz al menos 0.3 s.',
          'TOO_SHORT'
        );
        return;
      }

      if (blob.size > this.maxBytes) {
        this._emitError(
          `El audio grabado (${(blob.size / (1024 * 1024)).toFixed(2)} MB) supera el límite de 2 MB.`,
          'TOO_LARGE'
        );
        return;
      }

      if (typeof this.onComplete === 'function') {
        this.onComplete({
          blob,
          mimeType: mimeType.split(';')[0].trim(),
          durationMs: Math.min(durationMs, this.maxDurationMs),
          peakRms
        });
      }
    });

    this._startWaveformMonitor(this.stream);
    this.startedAt = performance.now();
    this.isRecording = true;
    this.recorder.start(250);

    this.progressTimerId = setInterval(() => {
      if (!this.isRecording) return;
      const elapsed = Math.min(this.maxDurationMs, Math.round(performance.now() - this.startedAt));
      if (typeof this.onProgress === 'function') {
        this.onProgress(elapsed, this.maxDurationMs);
      }
    }, 100);

    this.maxDurationTimerId = setTimeout(() => {
      if (this.isRecording) {
        this.stop();
      }
    }, this.maxDurationMs);

    return true;
  }

  stop() {
    if (!this.isRecording || !this.recorder) return;
    this.isRecording = false;
    this._clearTimers();
    if (this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        this._releaseResources();
      }
    } else {
      this._releaseResources();
    }
  }

  cancel() {
    this.wasCancelled = true;
    if (this.recorder && this.recorder.state !== 'inactive') {
      this.isRecording = false;
      this._clearTimers();
      try {
        this.recorder.stop();
      } catch {
        this._releaseResources();
      }
    } else {
      this._releaseResources();
    }
  }

  _startWaveformMonitor(stream) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    try {
      this.audioContext = new AudioCtx();
      const source = this.audioContext.createMediaStreamSource(stream);
      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 256;
      source.connect(this.analyser);

      const buffer = new Uint8Array(this.analyser.frequencyBinCount);
      const tick = () => {
        if (!this.analyser || !this.isRecording) return;
        this.analyser.getByteTimeDomainData(buffer);

        let sumSquares = 0;
        for (let i = 0; i < buffer.length; i += 1) {
          const centered = (buffer[i] - 128) / 128;
          sumSquares += centered * centered;
        }
        const rms = Math.sqrt(sumSquares / buffer.length);
        if (rms > this.peakRms) this.peakRms = rms;

        if (typeof this.onWaveform === 'function') {
          this.onWaveform(buffer, rms);
        }
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    } catch {
      // Continuar sin onda visual
    }
  }

  _clearTimers() {
    if (this.progressTimerId) {
      clearInterval(this.progressTimerId);
      this.progressTimerId = null;
    }
    if (this.maxDurationTimerId) {
      clearTimeout(this.maxDurationTimerId);
      this.maxDurationTimerId = null;
    }
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  _releaseResources() {
    this.isRecording = false;
    this._clearTimers();

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignorar
        }
      }
      this.stream = null;
    }

    if (this.audioContext) {
      try {
        this.audioContext.close();
      } catch {
        // Ignorar
      }
      this.audioContext = null;
    }
    this.analyser = null;
    this.recorder = null;
    this.chunks = [];
  }

  _emitError(message, code) {
    if (typeof this.onError === 'function') {
      this.onError(message, code);
    }
  }
}
