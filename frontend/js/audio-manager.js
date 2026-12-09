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
    this.autoStopOnSilence = false;
    this.hasSpoken = false;
    this.lastSpeechAt = 0;
    this.silenceAutoStopTriggered = false;
  }

  async start({ autoStopOnSilence = false } = {}) {
    if (this.isRecording) return false;

    const support = checkAudioSupport();
    if (!support.supported) {
      this._emitError(support.reason, 'UNSUPPORTED');
      return false;
    }

    this.chunks = [];
    this.peakRms = 0;
    this.wasCancelled = false;
    this.autoStopOnSilence = Boolean(autoStopOnSilence);
    this.hasSpoken = false;
    this.lastSpeechAt = performance.now();
    this.silenceAutoStopTriggered = false;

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

        if (this.autoStopOnSilence && !this.silenceAutoStopTriggered) {
          const now = performance.now();
          const elapsed = now - this.startedAt;
          if (rms >= 0.015) {
            this.hasSpoken = true;
            this.lastSpeechAt = now;
          } else if (this.hasSpoken && rms >= 0.011) {
            this.lastSpeechAt = now;
          }

          const silenceElapsed = now - this.lastSpeechAt;
          if (this.hasSpoken && elapsed >= 700 && silenceElapsed >= 1100) {
            this.silenceAutoStopTriggered = true;
            this.stop();
            return;
          }
          if (!this.hasSpoken && elapsed >= 4800) {
            this.silenceAutoStopTriggered = true;
            this.stop();
            return;
          }
        }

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

const WAKE_WORD_REGEX = /\b(excavadora?|escavadora?|ex\s*cabadora|es\s*cavadora)\b/i;
const DIRECT_STOP_REGEX = /\b(para|parar|detente|detener|deten|alto|stop)\b/i;

function normalizeSpeech(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export function checkWakeWordSupport() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

/**
 * Reproduce una confirmación hablada corta ("Te escucho") y un tono discreto.
 */
export function speakConfirmation(text = 'Te escucho') {
  return new Promise((resolve) => {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(660, ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12);
        gain.gain.setValueAtTime(0.08, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.18);
        setTimeout(() => {
          try { ctx.close(); } catch {}
        }, 250);
      }
    } catch {
      // Ignorar si AudioContext no está disponible
    }

    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setTimeout(resolve, 250);
      return;
    }

    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'es-MX';
      utterance.rate = 1.08;
      utterance.pitch = 1.02;

      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      utterance.onend = done;
      utterance.onerror = done;
      setTimeout(done, 1400);
      window.speechSynthesis.speak(utterance);
    } catch {
      resolve();
    }
  });
}

/**
 * Escucha continua tipo Alexa basada en micrófono real (getUserMedia + AnalyserNode VAD)
 * + MediaRecorder. Anima la onda en tiempo real y solo captura fragmentos cuando detecta voz,
 * evitando depender de webkitSpeechRecognition del navegador.
 */
export class WakeWordListener {
  constructor({
    onUtterance = null,
    onWaveform = null,
    onSpeechStart = null,
    onStatusChange = null,
    onDeviceInfo = null,
    onError = null
  } = {}) {
    this.onUtterance = onUtterance;
    this.onWaveform = onWaveform;
    this.onSpeechStart = onSpeechStart;
    this.onStatusChange = onStatusChange;
    this.onDeviceInfo = onDeviceInfo;
    this.onError = onError;

    this.active = false;
    this.paused = false;
    this.stream = null;
    this.audioContext = null;
    this.analyser = null;
    this.rafId = null;

    this.recorder = null;
    this.chunks = [];
    this.isCapturing = false;
    this.captureStartedAt = 0;
    this.lastSpeechAt = 0;
    this.speechFrames = 0;
    this.peakRms = 0;
    this.noiseFloor = 0.003;
    this.zeroFrames = 0;
    this.retriedRawAudio = false;
    this.selectedMime = '';
  }

  async start({ rawAudio = false } = {}) {
    if (this.active) return true;
    const support = checkAudioSupport();
    if (!support.supported) {
      this.onError?.(support.reason, 'UNSUPPORTED');
      return false;
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: rawAudio
          ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
          : { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
    } catch (err) {
      const name = err?.name || 'Error';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        this.onError?.('Permiso de micrófono denegado. Habilítalo en el navegador.', 'PERMISSION_DENIED');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        this.onError?.('No se detectó ningún micrófono disponible.', 'NO_MICROPHONE');
      } else {
        this.onError?.(`No fue posible acceder al micrófono (${name}): ${err?.message || ''}`, 'MIC_ERROR');
      }
      return false;
    }

    this.selectedMime = selectSupportedMimeType();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      this._releaseStream();
      this.onError?.('Este navegador no soporta AudioContext para detección de voz.', 'UNSUPPORTED');
      return false;
    }

    try {
      this.audioContext = new AudioCtx();
      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
      }
      const source = this.audioContext.createMediaStreamSource(this.stream);
      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 256;
      source.connect(this.analyser);
    } catch (err) {
      this._releaseAll();
      this.onError?.(`No se pudo iniciar el analizador de audio: ${err?.message || err}`, 'MIC_ERROR');
      return false;
    }

    this.active = true;
    this.paused = false;
    this.zeroFrames = 0;
    const trackLabel = this.stream.getAudioTracks()[0]?.label || 'Micrófono predeterminado';
    this.onDeviceInfo?.(trackLabel, rawAudio);
    this._startMonitorLoop();
    this.onStatusChange?.('listening');
    return true;
  }

  pause() {
    this.paused = true;
    this._abortCapture();
  }

  resume() {
    if (!this.active) return;
    this.paused = false;
    this.speechFrames = 0;
  }

  stop() {
    this.active = false;
    this.paused = false;
    this._abortCapture();
    this._releaseAll();
    this.onStatusChange?.('idle');
  }

  _startMonitorLoop() {
    const buffer = new Uint8Array(this.analyser.frequencyBinCount);
    const tick = () => {
      if (!this.active || !this.analyser) return;
      this.analyser.getByteTimeDomainData(buffer);

      let sumSquares = 0;
      for (let i = 0; i < buffer.length; i += 1) {
        const centered = (buffer[i] - 128) / 128;
        sumSquares += centered * centered;
      }
      const rms = Math.sqrt(sumSquares / buffer.length);

      if (!this.paused) {
        this.onWaveform?.(buffer, rms);
        if (rms < 0.0002) {
          this.zeroFrames += 1;
          if (this.zeroFrames === 90 && !this.retriedRawAudio) {
            this.retriedRawAudio = true;
            this._switchToRawAudio();
            return;
          }
          if (this.zeroFrames === 180) {
            const label = this.stream?.getAudioTracks()[0]?.label || 'Micrófono';
            this.onError?.(
              `El micrófono "${label}" está enviando silencio total (0%). Revisa que no esté silenciado en Windows o selecciona otro dispositivo.`,
              'MIC_MUTED'
            );
          }
        } else {
          this.zeroFrames = 0;
        }
        this._processVadSample(rms);
      }

      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  async _switchToRawAudio() {
    this._abortCapture();
    this._releaseAll();
    this.active = false;
    await this.start({ rawAudio: true });
  }

  _processVadSample(rms) {
    const now = performance.now();
    const speechThreshold = Math.max(0.0065, Math.min(0.022, this.noiseFloor * 2.4));
    const sustainThreshold = Math.max(0.0045, Math.min(0.015, this.noiseFloor * 1.7));

    if (!this.isCapturing) {
      if (rms >= speechThreshold) {
        this.speechFrames += 1;
        if (this.speechFrames >= 2) {
          this.speechFrames = 0;
          this._beginCapture(rms);
        }
      } else {
        this.speechFrames = 0;
        this.noiseFloor = Math.max(0.0015, Math.min(0.012, this.noiseFloor * 0.96 + rms * 0.04));
      }
      return;
    }

    if (rms > this.peakRms) this.peakRms = rms;
    if (rms >= sustainThreshold) {
      this.lastSpeechAt = now;
    }

    const elapsed = now - this.captureStartedAt;
    const silenceElapsed = now - this.lastSpeechAt;
    if ((elapsed >= 550 && silenceElapsed >= 800) || elapsed >= 4500) {
      this._finishCapture();
    }
  }

  _beginCapture(initialRms) {
    if (!this.stream || this.isCapturing) return;
    this.chunks = [];
    this.peakRms = initialRms;
    this.captureStartedAt = performance.now();
    this.lastSpeechAt = this.captureStartedAt;
    this.isCapturing = true;

    try {
      this.recorder = this.selectedMime
        ? new MediaRecorder(this.stream, { mimeType: this.selectedMime })
        : new MediaRecorder(this.stream);
    } catch {
      this.isCapturing = false;
      return;
    }

    this.recorder.addEventListener('dataavailable', (event) => {
      if (event.data && event.data.size > 0) {
        this.chunks.push(event.data);
      }
    });

    this.recorder.addEventListener('stop', () => {
      const wasActive = this.active && !this.paused;
      const durationMs = Math.max(0, Math.round(performance.now() - this.captureStartedAt));
      const mimeType = this.recorder?.mimeType || this.selectedMime || 'audio/webm';
      const chunksCopy = [...this.chunks];
      const peakRms = this.peakRms;
      this.recorder = null;
      this.chunks = [];
      this.isCapturing = false;

      if (!wasActive || chunksCopy.length === 0 || durationMs < 350) {
        return;
      }

      const blob = new Blob(chunksCopy, { type: mimeType });
      if (blob.size === 0 || blob.size > APP_CONFIG.MAX_AUDIO_BYTES) return;

      this.pause();
      this.onUtterance?.({
        blob,
        mimeType: mimeType.split(';')[0].trim(),
        durationMs,
        peakRms
      });
    });

    this.onSpeechStart?.();
    this.recorder.start(200);
  }

  _finishCapture() {
    if (!this.isCapturing || !this.recorder) return;
    if (this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        this.isCapturing = false;
      }
    }
  }

  _abortCapture() {
    this.isCapturing = false;
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        // Ignorar
      }
    }
    this.recorder = null;
    this.chunks = [];
  }

  _releaseStream() {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try { track.stop(); } catch {}
      }
      this.stream = null;
    }
  }

  _releaseAll() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this._releaseStream();
    if (this.audioContext) {
      try { this.audioContext.close(); } catch {}
      this.audioContext = null;
    }
    this.analyser = null;
  }
}

export function matchesWakeWord(text) {
  return WAKE_WORD_REGEX.test(normalizeSpeech(text));
}

export function matchesStopWord(text) {
  return DIRECT_STOP_REGEX.test(normalizeSpeech(text));
}
