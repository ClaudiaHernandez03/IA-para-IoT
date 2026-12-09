/**
 * @file command-controller.js
 * @description Máquina de estados y árbitro de seguridad puro (sin DOM ni red).
 * Reutilizable e integrable en CONTROL (4.1) mediante inyección del despachador REST.
 *
 * Estados oficiales (Práctica 5.3):
 *   DESARMADO | GRABANDO | INTERPRETANDO | PROPUESTA | CONFIRMADO | ERROR
 */

import { APP_CONFIG, createLocalFallbackCatalog } from './config.js';

export const CONTROLLER_STATES = Object.freeze({
  DESARMADO: 'DESARMADO',
  GRABANDO: 'GRABANDO',
  INTERPRETANDO: 'INTERPRETANDO',
  PROPUESTA: 'PROPUESTA',
  CONFIRMADO: 'CONFIRMADO',
  ERROR: 'ERROR'
});

export const CONTROL_MODES = Object.freeze({
  LOCAL: 'LOCAL',
  RED: 'RED'
});

const FORBIDDEN_PATTERNS =
  /(https?:\/\/|\/api\/|select\s+|drop\s+|delete\s+|insert\s+|update\s+|<script|javascript:|--|;)/i;

const NEGATION_PATTERN =
  /\b(no\s+(avances|avanzar|retrocedas|retroceder|gires|girar|subas|subir|levantes|levantar|bajes|bajar|muevas|mover|enciendas|encender|prendas|prender|actives|activar|toques|tocar|hagas|hacer)|mejor\s+no|nunca|olvida(lo)?|cancel(a|ar)|espera\s+no)\b/i;

const MULTI_ORDER_PATTERN =
  /\b(y\s+luego|y\s+despues|y\s+tambien|despues\s+de\s+eso|primero\s+.+\s+luego)\b/i;

function normalizeSpanish(text) {
  return String(text || '')
    .trim()
    .replace(/\s+/g, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * Valida estrictamente una propuesta JSON de IA independientemente del modelo y del servidor.
 * Función pura (testeable en aislamiento).
 *
 * @param {unknown} rawProposal
 * @param {Record<string, object>} catalog
 * @returns {{ accepted: boolean, reason: string|null, proposal: object|null }}
 */
export function validateProposal(rawProposal, catalog = APP_CONFIG.CATALOG) {
  if (!rawProposal || typeof rawProposal !== 'object' || Array.isArray(rawProposal)) {
    return { accepted: false, reason: 'La propuesta IA no es un objeto JSON válido.', proposal: null };
  }

  const { valido, transcripcion, codigo, duracion_ms: duracionMs } = rawProposal;

  if (typeof valido !== 'boolean') {
    return { accepted: false, reason: 'Campo "valido" ausente o con tipo incorrecto (debe ser booleano).', proposal: null };
  }
  if (typeof transcripcion !== 'string') {
    return { accepted: false, reason: 'Campo "transcripcion" ausente o con tipo incorrecto.', proposal: null };
  }
  if (typeof duracionMs !== 'number' || !Number.isInteger(duracionMs)) {
    return { accepted: false, reason: 'Campo "duracion_ms" debe ser un número entero.', proposal: null };
  }

  const cleanTranscript = transcripcion.trim().replace(/\s+/g, ' ');

  if (!valido) {
    return {
      accepted: false,
      reason: rawProposal.motivo_rechazo || 'La IA rechazó la instrucción (ambigua, negada o fuera de catálogo).',
      proposal: null
    };
  }

  if (!cleanTranscript) {
    return { accepted: false, reason: 'Transcripción vacía; no se permite confirmar sin texto reconocido.', proposal: null };
  }

  if (FORBIDDEN_PATTERNS.test(cleanTranscript) || (typeof codigo === 'string' && FORBIDDEN_PATTERNS.test(codigo))) {
    return { accepted: false, reason: 'Propuesta rechazada por contener rutas, SQL o código prohibido.', proposal: null };
  }

  const normalized = normalizeSpanish(cleanTranscript);
  if (NEGATION_PATTERN.test(normalized)) {
    return { accepted: false, reason: 'Se detectó una negación en la frase; ningún comando fue aceptado.', proposal: null };
  }
  if (MULTI_ORDER_PATTERN.test(normalized)) {
    return { accepted: false, reason: 'Se detectaron múltiples órdenes en una sola frase; indique solo una.', proposal: null };
  }

  if (typeof codigo !== 'string' || !codigo.trim()) {
    return { accepted: false, reason: 'Propuesta válida sin código de comando.', proposal: null };
  }

  const normalizedCode = codigo.trim().toUpperCase();
  const catalogEntry = catalog?.[normalizedCode];
  if (!catalogEntry) {
    return { accepted: false, reason: `Código desconocido fuera del catálogo: "${normalizedCode}".`, proposal: null };
  }

  if (catalogEntry.disponible === false) {
    return {
      accepted: false,
      reason: `El comando "${normalizedCode}" no está activo/disponible en el catálogo real de RDS.`,
      proposal: null
    };
  }

  const isStop = normalizedCode === 'DETENER';
  if (!isStop) {
    if (duracionMs < APP_CONFIG.MIN_PROPOSAL_DURATION_MS || duracionMs > APP_CONFIG.MAX_PROPOSAL_DURATION_MS) {
      return {
        accepted: false,
        reason: `duracion_ms (${duracionMs}) fuera de rango permitido (${APP_CONFIG.MIN_PROPOSAL_DURATION_MS}–${APP_CONFIG.MAX_PROPOSAL_DURATION_MS} ms).`,
        proposal: null
      };
    }
  } else if (duracionMs < 0 || duracionMs > APP_CONFIG.MAX_PROPOSAL_DURATION_MS) {
    return { accepted: false, reason: `duracion_ms inválido para DETENER (${duracionMs}).`, proposal: null };
  }

  return {
    accepted: true,
    reason: null,
    proposal: Object.freeze({
      valido: true,
      transcripcion: cleanTranscript,
      codigo: normalizedCode,
      codigo_numerico: catalogEntry.codigo_numerico,
      id_comando: catalogEntry.id_comando,
      nombre_comando: catalogEntry.nombre,
      tipo: catalogEntry.tipo,
      duracion_ms: isStop ? 0 : duracionMs,
      proveedor: rawProposal.proveedor || null,
      modelo: rawProposal.modelo || null,
      origen_entrada: rawProposal.origen_entrada || 'audio',
      createdAt: Date.now()
    })
  };
}

export class CommandController {
  /**
   * @param {object} [options]
   * @param {(command: object, isStop: boolean) => Promise<{ ok: boolean, status?: number, data?: any, error?: string, latencyMs?: number }>} [options.onDispatchCommand]
   * @param {(state: string, meta?: object) => void} [options.onStateChange]
   * @param {(proposal: object|null, meta?: object) => void} [options.onProposalChange]
   * @param {(msg: string, tag?: string) => void} [options.onLog]
   * @param {number} [options.proposalTtlMs=APP_CONFIG.PROPOSAL_TTL_MS]
   */
  constructor({
    onDispatchCommand = null,
    onStateChange = null,
    onProposalChange = null,
    onKeepaliveChange = null,
    onLog = null,
    proposalTtlMs = APP_CONFIG.PROPOSAL_TTL_MS,
    executionMode = APP_CONFIG.EXECUTION_MODE
  } = {}) {
    this.onDispatchCommand = onDispatchCommand;
    this.onStateChange = onStateChange;
    this.onProposalChange = onProposalChange;
    this.onKeepaliveChange = onKeepaliveChange;
    this.onLog = onLog;
    this.proposalTtlMs = proposalTtlMs;
    this.executionMode = executionMode;

    this.mode = CONTROL_MODES.LOCAL;
    this.state = CONTROLLER_STATES.DESARMADO;
    this.armed = false;

    this.catalog = createLocalFallbackCatalog();
    this.rdsVerified = false;
    this.wsOnline = false;
    this.restReachable = false;

    this.pendingProposal = null;
    this.proposalExpireTimer = null;
    this.activeMovement = null;
    this.pulseStopTimer = null;
    this.inFlightRequest = false;
    this.stopEpoch = 0;
  }

  setCatalog(resolvedCatalog, { verifiedFromRds = false } = {}) {
    this.catalog = resolvedCatalog || createLocalFallbackCatalog();
    this.rdsVerified = Boolean(verifiedFromRds);
  }

  setConnectivity({ wsOnline, restReachable } = {}) {
    if (typeof wsOnline === 'boolean') {
      const wasOnline = this.wsOnline;
      this.wsOnline = wsOnline;
      if (wasOnline && !wsOnline && this.mode === CONTROL_MODES.RED) {
        this.handleFault('Pérdida de conexión WebSocket WSS.', { tryStopIfMoving: true });
      }
    }
    if (typeof restReachable === 'boolean') {
      this.restReachable = restReachable;
    }
  }

  /**
   * Cambia entre Modo Local (predeterminado) y Modo Red (AWS).
   * Siempre invalida propuestas y desarma al conmutar.
   */
  setMode(newMode) {
    if (newMode !== CONTROL_MODES.LOCAL && newMode !== CONTROL_MODES.RED) return false;
    if (this.mode === newMode) return true;

    const hadActiveNetworkMove = this.mode === CONTROL_MODES.RED && Boolean(this.activeMovement);
    this._clearPendingProposal('Cambio de modo de operación');
    this._clearPulseTimer();
    this.armed = false;
    this.mode = newMode;
    this._setState(CONTROLLER_STATES.DESARMADO, { reason: `Modo cambiado a ${newMode}` });
    this._log(`Modo cambiado a ${newMode}. Sistema desarmado por seguridad.`, 'warn');

    if (hadActiveNetworkMove && this.restReachable) {
      this._dispatchStopInternal('Cambio de modo con movimiento activo');
    } else {
      this.activeMovement = null;
    }
    return true;
  }

  /**
   * Habilitación explícita del control por voz.
   */
  arm() {
    if (this.mode === CONTROL_MODES.RED) {
      if (!this.rdsVerified) {
        this._log('No se puede armar en Modo Red: catálogo RDS sin verificar.', 'error');
        return { ok: false, reason: 'Catálogo RDS no verificado.' };
      }
      if (!this.wsOnline) {
        this._log('No se puede armar en Modo Red: WebSocket WSS desconectado.', 'error');
        return { ok: false, reason: 'WebSocket WSS desconectado.' };
      }
    }

    this.armed = true;
    this._clearPendingProposal();
    this._setState(CONTROLLER_STATES.DESARMADO, { armed: true, reason: 'Control habilitado manualmente' });
    this._log(`Control de voz HABILITADO (${this.mode}). Listo para grabar.`, 'ok');
    return { ok: true, reason: null };
  }

  /**
   * Desarme manual o por seguridad; invalida cualquier propuesta vigente.
   */
  disarm(reason = 'Desarme manual') {
    this.armed = false;
    this._clearPendingProposal(reason);
    this._clearPulseTimer();
    this.activeMovement = null;
    this._setState(CONTROLLER_STATES.DESARMADO, { armed: false, reason });
    this._log(`Sistema DESARMADO: ${reason}.`, 'warn');
  }

  /**
   * Transición a GRABANDO (exige habilitación previa).
   */
  beginRecording() {
    if (!this.armed) {
      return { ok: false, reason: 'Habilita el control explícitamente antes de grabar.' };
    }
    if (this.inFlightRequest) {
      return { ok: false, reason: 'Hay una orden HTTP en curso; espera o presiona DETENER.' };
    }
    this._clearPendingProposal('Nueva grabación iniciada');
    this._setState(CONTROLLER_STATES.GRABANDO, { reason: 'Grabación activa' });
    return { ok: true, reason: null };
  }

  /**
   * Cancela grabación o propuesta vigente sin desarmar necesariamente.
   */
  cancelCurrent(reason = 'Cancelado por el usuario') {
    this._clearPendingProposal(reason);
    if (this.state === CONTROLLER_STATES.GRABANDO || this.state === CONTROLLER_STATES.PROPUESTA || this.state === CONTROLLER_STATES.INTERPRETANDO) {
      this._setState(CONTROLLER_STATES.DESARMADO, { armed: this.armed, reason });
    }
    this._log(reason, 'info');
  }

  /**
   * Transición a INTERPRETANDO cuando se envía el audio o texto al servicio auxiliar.
   */
  beginInterpreting() {
    if (!this.armed) {
      return { ok: false, reason: 'Sistema desarmado.' };
    }
    this._clearPendingProposal();
    this._setState(CONTROLLER_STATES.INTERPRETANDO, { reason: 'Consultando servicio auxiliar IA' });
    return { ok: true, reason: null };
  }

  /**
   * Recibe y valida una propuesta JSON del servicio auxiliar IA.
   * Nunca ejecuta automáticamente: pasa a PROPUESTA para confirmación explícita.
   */
  receiveProposal(rawProposal) {
    if (!this.armed) {
      this._log('Propuesta descartada porque el sistema ya fue desarmado.', 'warn');
      return { accepted: false, reason: 'Sistema desarmado.', proposal: null };
    }

    const validation = validateProposal(rawProposal, this.catalog);
    if (!validation.accepted) {
      this._clearPendingProposal(validation.reason);
      this._setState(CONTROLLER_STATES.DESARMADO, { armed: this.armed, reason: validation.reason });
      this._log(`Propuesta rechazada: ${validation.reason}`, 'warn');
      return validation;
    }

    this.pendingProposal = validation.proposal;
    this._scheduleProposalExpiration();
    this._setState(CONTROLLER_STATES.PROPUESTA, { proposal: this.pendingProposal });
    if (typeof this.onProposalChange === 'function') {
      this.onProposalChange(this.pendingProposal, { expired: false });
    }
    this._log(
      `Propuesta lista para confirmar: ${this.pendingProposal.codigo} (#${this.pendingProposal.codigo_numerico}, ${this.pendingProposal.duracion_ms} ms).`,
      'info'
    );
    return validation;
  }

  /**
   * Confirmación explícita del usuario para ejecutar UNA sola orden vigente.
   */
  async confirmProposal() {
    if (!this.armed || this.state !== CONTROLLER_STATES.PROPUESTA || !this.pendingProposal) {
      return { ok: false, error: 'No existe una propuesta vigente para confirmar.' };
    }
    if (this.inFlightRequest) {
      return { ok: false, error: 'Ya existe una solicitud HTTP en vuelo.' };
    }
    if (this.activeMovement && this.pendingProposal.codigo !== 'DETENER') {
      if (this.executionMode !== APP_CONFIG.EXECUTION_MODES.CONTINUOUS) {
        return { ok: false, error: 'Ya existe un movimiento activo. Espera a que concluya o presiona DETENER.' };
      }
      // Transición segura en modo continuo: detener el movimiento previo antes de iniciar el nuevo
      this.onKeepaliveChange?.(false);
      this.activeMovement = null;
      if (this.mode === CONTROL_MODES.RED && this.restReachable && typeof this.onDispatchCommand === 'function') {
        const stopPrev = await this._dispatchStopInternal('Transición segura entre órdenes de voz');
        if (!stopPrev?.ok) {
          return stopPrev;
        }
      }
    }

    const proposal = this.pendingProposal;
    this._clearPendingProposal('Propuesta confirmada por el usuario');

    const isStop = proposal.codigo === 'DETENER';
    if (isStop) {
      return this.triggerEmergencyStop('Confirmación de comando de voz DETENER');
    }

    const requestEpoch = this.stopEpoch;
    this.inFlightRequest = true;
    this._setState(CONTROLLER_STATES.CONFIRMADO, { proposal });

    // Modo Local: simula ejecución sin transmitir a AWS
    if (this.mode === CONTROL_MODES.LOCAL) {
      this.inFlightRequest = false;
      this.activeMovement = proposal;
      if (this.executionMode === APP_CONFIG.EXECUTION_MODES.CONTINUOUS) {
        this._log(
          `[MODO LOCAL] Movimiento continuo activo: ${proposal.nombre_comando} (código ${proposal.codigo_numerico}). Di "Detener" o "Para" para frenar.`,
          'ok'
        );
      } else {
        this._log(
          `[MODO LOCAL] Comando simulado: ${proposal.nombre_comando} (código ${proposal.codigo_numerico}, ${proposal.duracion_ms} ms). Sin transmisión a AWS.`,
          'ok'
        );
        this._schedulePulseEnd(proposal, requestEpoch);
      }
      return {
        ok: true,
        localSimulated: true,
        continuous: this.executionMode === APP_CONFIG.EXECUTION_MODES.CONTINUOUS,
        proposal,
        status: 200,
        latencyMs: 0
      };
    }

    // Modo Red: despacha por REST mediante adaptador inyectado
    if (typeof this.onDispatchCommand !== 'function') {
      this.inFlightRequest = false;
      this.handleFault('No hay adaptador REST configurado.');
      return { ok: false, error: 'Sin adaptador REST.' };
    }

    const result = await this.onDispatchCommand(proposal, false);
    this.inFlightRequest = false;

    // Si ocurrió STOP mientras la solicitud estaba en vuelo, ignorar respuesta tardía
    if (requestEpoch !== this.stopEpoch) {
      this._log('Respuesta HTTP tardía ignorada porque se ejecutó DETENER previamente.', 'warn');
      return { ok: false, ignoredAfterStop: true, error: 'Respuesta ignorada tras STOP.' };
    }

    if (!result?.ok) {
      this.handleFault(`Fallo HTTP al enviar ${proposal.codigo}: ${result?.error || 'Error desconocido'}`, {
        tryStopIfMoving: false
      });
      return result || { ok: false, error: 'Fallo HTTP.' };
    }

    this.activeMovement = proposal;
    if (this.executionMode === APP_CONFIG.EXECUTION_MODES.CONTINUOUS) {
      this.onKeepaliveChange?.(true);
      this._log(
        `HTTP ${result.status} aceptado para ${proposal.nombre_comando} (#${proposal.codigo_numerico}, ${result.latencyMs ?? 0} ms). Movimiento continuo activo hasta decir "Detener".`,
        'ok'
      );
    } else {
      this._log(
        `HTTP ${result.status} aceptado para ${proposal.nombre_comando} (#${proposal.codigo_numerico}, ${result.latencyMs ?? 0} ms). Esperando evento WSS.`,
        'ok'
      );
      this._schedulePulseEnd(proposal, requestEpoch);
    }
    return { ...result, continuous: this.executionMode === APP_CONFIG.EXECUTION_MODES.CONTINUOUS, proposal };
  }

  /**
   * Parada prioritaria directa SIN pasar por IA.
   * Incrementa stopEpoch para ignorar respuestas tardías y no reanudar automáticamente.
   */
  async triggerEmergencyStop(reason = 'DETENER prioritario accionado') {
    this.stopEpoch += 1;
    this._clearPendingProposal(reason);
    this._clearPulseTimer();
    this.onKeepaliveChange?.(false);
    this.activeMovement = null;
    this.inFlightRequest = false;

    if (this.mode === CONTROL_MODES.LOCAL) {
      this._setState(CONTROLLER_STATES.DESARMADO, { armed: this.armed, reason });
      this._log(`[MODO LOCAL] DETENER simulado (${reason}).`, 'warn');
      return { ok: true, localSimulated: true, status: 200, latencyMs: 0 };
    }

    return this._dispatchStopInternal(reason);
  }

  /**
   * Maneja fallos críticos (pérdida WSS, error IA, 429, timeout, JSON inválido, pestaña oculta).
   * Invalida propuestas, desarma e intenta STOP solo si había movimiento activo y REST es accesible.
   */
  handleFault(reason, { tryStopIfMoving = true, enterErrorState = true } = {}) {
    const hadActiveMove = Boolean(this.activeMovement);
    this.stopEpoch += 1;
    this._clearPendingProposal(reason);
    this._clearPulseTimer();
    this.onKeepaliveChange?.(false);
    this.armed = false;
    this.activeMovement = null;
    this.inFlightRequest = false;

    const targetState = enterErrorState ? CONTROLLER_STATES.ERROR : CONTROLLER_STATES.DESARMADO;
    this._setState(targetState, { armed: false, reason });
    this._log(`Seguridad activada — desarmado: ${reason}`, 'error');

    if (tryStopIfMoving && hadActiveMove && this.mode === CONTROL_MODES.RED && this.restReachable) {
      this._dispatchStopInternal(`STOP automático por fallo (${reason})`);
    }
  }

  /**
   * Cancela propuestas y desarma cuando el usuario oculta la pestaña o minimiza la app.
   */
  handlePageHidden() {
    if (this.pendingProposal || this.activeMovement || this.state === CONTROLLER_STATES.GRABANDO || this.state === CONTROLLER_STATES.INTERPRETANDO) {
      this.handleFault('Página oculta o en segundo plano.', {
        tryStopIfMoving: true,
        enterErrorState: false
      });
    }
  }

  async _dispatchStopInternal(reason) {
    if (typeof this.onDispatchCommand !== 'function') {
      this._setState(CONTROLLER_STATES.ERROR, { armed: false, reason: 'Sin adaptador REST para DETENER.' });
      return { ok: false, error: 'Sin adaptador REST.' };
    }

    const stopCmd = this.catalog.DETENER || APP_CONFIG.CATALOG.DETENER;
    const result = await this.onDispatchCommand(stopCmd, true);

    if (!result?.ok) {
      this.armed = false;
      this._setState(CONTROLLER_STATES.ERROR, {
        armed: false,
        reason: `Fallo al enviar DETENER: ${result?.error || 'Sin respuesta'}`
      });
      this._log(`ERROR al enviar DETENER a AWS: ${result?.error || 'Sin respuesta'}`, 'error');
      return result || { ok: false, error: 'Fallo al enviar DETENER.' };
    }

    this._setState(CONTROLLER_STATES.DESARMADO, { armed: this.armed, reason });
    this._log(`DETENER enviado a AWS (HTTP ${result.status}, ${result.latencyMs ?? 0} ms) — ${reason}.`, 'warn');
    return result;
  }

  _schedulePulseEnd(proposal, requestEpoch) {
    this._clearPulseTimer();
    const duration = proposal.duracion_ms || APP_CONFIG.MIN_PROPOSAL_DURATION_MS;
    this.pulseStopTimer = setTimeout(async () => {
      this.pulseStopTimer = null;
      if (requestEpoch !== this.stopEpoch) return;
      if (!this.activeMovement) return;

      this.activeMovement = null;
      if (this.mode === CONTROL_MODES.RED && this.restReachable && typeof this.onDispatchCommand === 'function') {
        await this._dispatchStopInternal(`Fin de pulso simulado (${duration} ms)`);
      } else {
        this._setState(CONTROLLER_STATES.DESARMADO, {
          armed: this.armed,
          reason: `Pulso simulado completado (${duration} ms)`
        });
        this._log(`[MODO LOCAL] Fin de pulso simulado (${duration} ms) + DETENER.`, 'info');
      }
    }, duration);
  }

  _scheduleProposalExpiration() {
    this._clearProposalTimer();
    this.proposalExpireTimer = setTimeout(() => {
      if (this.pendingProposal) {
        this._clearPendingProposal('Propuesta expirada por tiempo de espera');
        this._setState(CONTROLLER_STATES.DESARMADO, { armed: this.armed, reason: 'Propuesta expirada' });
        this._log('La propuesta expiró sin confirmación y fue descartada.', 'warn');
      }
    }, this.proposalTtlMs);
  }

  _clearPendingProposal(reason = null) {
    this._clearProposalTimer();
    if (this.pendingProposal) {
      this.pendingProposal = null;
      if (typeof this.onProposalChange === 'function') {
        this.onProposalChange(null, { reason });
      }
    }
  }

  _clearProposalTimer() {
    if (this.proposalExpireTimer) {
      clearTimeout(this.proposalExpireTimer);
      this.proposalExpireTimer = null;
    }
  }

  _clearPulseTimer() {
    if (this.pulseStopTimer) {
      clearTimeout(this.pulseStopTimer);
      this.pulseStopTimer = null;
    }
  }

  _setState(nextState, meta = {}) {
    this.state = nextState;
    if (typeof this.onStateChange === 'function') {
      this.onStateChange(this.state, {
        mode: this.mode,
        armed: this.armed,
        activeMovement: this.activeMovement,
        ...meta
      });
    }
  }

  _log(msg, tag = 'info') {
    if (typeof this.onLog === 'function') {
      this.onLog(msg, tag);
    }
  }
}
