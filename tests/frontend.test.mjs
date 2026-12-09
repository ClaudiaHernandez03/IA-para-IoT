import test from 'node:test';
import assert from 'node:assert/strict';

import {
  APP_CONFIG,
  extractCommandList,
  resolveCatalogFromRds
} from '../frontend/js/config.js';
import {
  CommandController,
  CONTROL_MODES,
  CONTROLLER_STATES,
  validateProposal
} from '../frontend/js/command-controller.js';
import { classifyWsEvent, correlateWsEvent } from '../frontend/js/ws-client.js';
import { AiClient } from '../frontend/js/ai-client.js';

const MOCK_RDS_COMMANDS = [
  { id_comando: 1, codigo: 1, nombre: 'Avanzar', activo: 1 },
  { id_comando: 2, codigo: 2, nombre: 'Retroceder', activo: 1 },
  { id_comando: 3, codigo: 3, nombre: 'Girar izquierda', activo: 1 },
  { id_comando: 4, codigo: 4, nombre: 'Girar derecha', activo: 1 },
  { id_comando: 5, codigo: 5, nombre: 'Mover brazo arriba', activo: 1 },
  { id_comando: 6, codigo: 6, nombre: 'Mover brazo abajo', activo: 1 },
  { id_comando: 7, codigo: 7, nombre: 'Girar torre izquierda', activo: 1 },
  { id_comando: 8, codigo: 8, nombre: 'Girar torre derecha', activo: 1 },
  { id_comando: 9, codigo: 9, nombre: 'Velocidad', activo: 1 },
  { id_comando: 10, codigo: 10, nombre: 'Luz', activo: 1 },
  { id_comando: 11, codigo: 11, nombre: 'Sonido', activo: 1 },
  { id_comando: 12, codigo: 12, nombre: 'Demo', activo: 1 }
];

test('Catálogo RDS: extrae resultados[] y resuelve los 12 movimientos + DETENER', () => {
  const list = extractCommandList({ resultados: MOCK_RDS_COMMANDS });
  assert.equal(list.length, 12);

  const catalog = resolveCatalogFromRds(list);
  assert.equal(catalog.AVANZAR.disponible, true);
  assert.equal(catalog.AVANZAR.codigo_numerico, 1);
  assert.equal(catalog.DETENER.disponible, true);
  assert.equal(catalog.DETENER.codigo_numerico, 0);
  assert.equal(catalog.DETENER.id_comando, 13);
});

test('Validación JSON sintético (11.2): rechaza códigos inventados, rangos inválidos, tipos erróneos, negaciones y múltiples órdenes', () => {
  const catalog = resolveCatalogFromRds(MOCK_RDS_COMMANDS);

  const invalidCases = [
    null,
    'texto',
    { valido: 'true', transcripcion: 'avanza', codigo: 'AVANZAR', duracion_ms: 600 },
    { valido: true, transcripcion: 123, codigo: 'AVANZAR', duracion_ms: 600 },
    { valido: true, transcripcion: 'avanza', codigo: 'AVANZAR', duracion_ms: '600' },
    { valido: true, transcripcion: 'sube la pala', codigo: 'SUBIR_PALA_INVENTADO', duracion_ms: 600 },
    { valido: true, transcripcion: 'avanza', codigo: 'AVANZAR', duracion_ms: -200 },
    { valido: true, transcripcion: 'avanza', codigo: 'AVANZAR', duracion_ms: 2500 },
    { valido: true, transcripcion: 'avanza', codigo: 'AVANZAR', duracion_ms: 200 },
    { valido: true, transcripcion: 'no avances por favor', codigo: 'AVANZAR', duracion_ms: 600 },
    { valido: true, transcripcion: 'mejor no gires', codigo: 'GIRAR_DERECHA', duracion_ms: 600 },
    { valido: true, transcripcion: 'avanza y luego gira a la izquierda', codigo: 'AVANZAR', duracion_ms: 600 },
    { valido: true, transcripcion: 'DROP TABLE comandos; --', codigo: 'AVANZAR', duracion_ms: 600 },
    { valido: true, transcripcion: 'POST /api/movimientos', codigo: 'AVANZAR', duracion_ms: 600 },
    { valido: false, transcripcion: 'hola que tal', codigo: null, duracion_ms: 0 }
  ];

  for (const sample of invalidCases) {
    const res = validateProposal(sample, catalog);
    assert.equal(res.accepted, false, `Debió rechazar: ${JSON.stringify(sample)}`);
  }
});

test('Validación catálogo completo: acepta todos los 12 movimientos reales y DETENER', () => {
  const catalog = resolveCatalogFromRds(MOCK_RDS_COMMANDS);

  for (const [key, entry] of Object.entries(APP_CONFIG.CATALOG)) {
    const duration = key === 'DETENER' ? 0 : 700;
    const res = validateProposal(
      { valido: true, transcripcion: entry.nombre.toLowerCase(), codigo: key, duracion_ms: duration },
      catalog
    );
    assert.equal(res.accepted, true, `Debió aceptar ${key}: ${res.reason}`);
    assert.equal(res.proposal.codigo_numerico, entry.codigo_numerico);
  }
});

test('FSM CommandController: inicia desarmado en LOCAL y exige confirmación explícita', async () => {
  const dispatched = [];
  const ctrl = new CommandController({
    onDispatchCommand: async (cmd, isStop) => {
      dispatched.push({ cmd, isStop });
      return { ok: true, status: 200, latencyMs: 15 };
    }
  });

  assert.equal(ctrl.state, CONTROLLER_STATES.DESARMADO);
  assert.equal(ctrl.mode, CONTROL_MODES.LOCAL);
  assert.equal(ctrl.armed, false);

  // No permite grabar sin armar
  assert.equal(ctrl.beginRecording().ok, false);

  // Arma en modo local
  assert.equal(ctrl.arm().ok, true);
  assert.equal(ctrl.beginRecording().ok, true);
  assert.equal(ctrl.beginInterpreting().ok, true);

  // Recibir propuesta NO ejecuta automáticamente
  const res = ctrl.receiveProposal({
    valido: true,
    transcripcion: 'levanta el brazo',
    codigo: 'MOVER_BRAZO_ARRIBA',
    duracion_ms: 500
  });
  assert.equal(res.accepted, true);
  assert.equal(ctrl.state, CONTROLLER_STATES.PROPUESTA);
  assert.equal(dispatched.length, 0);

  // Confirmar en modo local simula sin llamar a AWS
  const confirmRes = await ctrl.confirmProposal();
  assert.equal(confirmRes.ok, true);
  assert.equal(confirmRes.localSimulated, true);
  assert.equal(dispatched.length, 0);

  // Limpiar timer del pulso
  await ctrl.triggerEmergencyStop('Limpieza test');
});

test('FSM Modo Red: bloquea armado sin RDS/WSS, envía 1 orden por confirmación y STOP ignora respuestas tardías', async () => {
  const calls = [];
  let resolvePending = null;

  const ctrl = new CommandController({
    onDispatchCommand: (cmd, isStop) => {
      calls.push({ codigo: cmd.codigo, isStop });
      if (isStop) {
        return Promise.resolve({ ok: true, status: 200, latencyMs: 10 });
      }
      return new Promise((resolve) => {
        resolvePending = resolve;
      });
    }
  });

  ctrl.setMode(CONTROL_MODES.RED);
  assert.equal(ctrl.arm().ok, false); // Sin RDS ni WSS

  ctrl.setCatalog(resolveCatalogFromRds(MOCK_RDS_COMMANDS), { verifiedFromRds: true });
  ctrl.setConnectivity({ wsOnline: true, restReachable: true });
  assert.equal(ctrl.arm().ok, true);

  ctrl.beginInterpreting();
  ctrl.receiveProposal({
    valido: true,
    transcripcion: 'avanza',
    codigo: 'AVANZAR',
    duracion_ms: 600
  });

  // Lanza confirmación (queda en vuelo)
  const confirmPromise = ctrl.confirmProposal();

  // Ejecuta DETENER prioritario mientras el POST está en vuelo
  const stopRes = await ctrl.triggerEmergencyStop('Parada prioritaria');
  assert.equal(stopRes.ok, true);

  // Ahora llega la respuesta tardía del movimiento anterior: debe ignorarse
  resolvePending({ ok: true, status: 200, latencyMs: 400 });
  const lateRes = await confirmPromise;
  assert.equal(lateRes.ignoredAfterStop, true);
  assert.equal(ctrl.activeMovement, null);
  assert.equal(calls.some((c) => c.isStop), true);
});

test('Seguridad ante desconexión WSS y página oculta: desarma e invalida propuestas', () => {
  const ctrl = new CommandController();
  ctrl.setCatalog(resolveCatalogFromRds(MOCK_RDS_COMMANDS), { verifiedFromRds: true });
  ctrl.setMode(CONTROL_MODES.RED);
  ctrl.setConnectivity({ wsOnline: true, restReachable: true });
  ctrl.arm();

  ctrl.beginInterpreting();
  ctrl.receiveProposal({ valido: true, transcripcion: 'gira derecha', codigo: 'GIRAR_DERECHA', duracion_ms: 700 });
  assert.equal(ctrl.state, CONTROLLER_STATES.PROPUESTA);

  // Pérdida WSS -> invalida propuesta y desarma
  ctrl.setConnectivity({ wsOnline: false });
  assert.equal(ctrl.armed, false);
  assert.equal(ctrl.pendingProposal, null);
  assert.equal(ctrl.state, CONTROLLER_STATES.ERROR);

  // Recuperación manual + página oculta
  ctrl.setConnectivity({ wsOnline: true });
  ctrl.arm();
  ctrl.beginInterpreting();
  ctrl.receiveProposal({ valido: true, transcripcion: 'enciende la luz', codigo: 'LUZ', duracion_ms: 500 });
  ctrl.handlePageHidden();
  assert.equal(ctrl.armed, false);
  assert.equal(ctrl.pendingProposal, null);
});

test('WSS: filtra por vehículo y correlaciona evento con última solicitud HTTP', () => {
  const okClass = classifyWsEvent({ tipo: 'movimiento_individual', id_vehiculo: 1, codigo: 1 }, 1);
  assert.equal(okClass.accepted, true);

  const otherVeh = classifyWsEvent({ tipo: 'movimiento_individual', id_vehiculo: 99, codigo: 1 }, 1);
  assert.equal(otherVeh.accepted, false);
  assert.equal(otherVeh.reason, 'OTRO_VEHICULO');

  const corr = correlateWsEvent(
    {
      tipo: 'movimiento_individual',
      codigo: 1,
      id_comando: 1,
      origen: APP_CONFIG.COMMAND_ORIGIN,
      timestamp: '2026-12-03T12:00:01.000Z'
    },
    {
      codigo_numerico: 1,
      id_comando: 1,
      origen: APP_CONFIG.COMMAND_ORIGIN,
      sentAtEpochMs: Date.parse('2026-12-03T12:00:00.800Z')
    }
  );
  assert.equal(corr.correlated, true);
  assert.deepEqual(corr.matchedBy, ['codigo', 'id_comando', 'origen', 'hora']);
  assert.equal(corr.deltaMs, 200);
});

test('AiClient: detecta HTTP 429 (cuota agotada) y JSON inválido', async () => {
  const client429 = new AiClient({
    baseUrl: 'https://example.test',
    fetchImpl: async () => new Response(JSON.stringify({ detail: 'Cuota agotada' }), { status: 429 })
  });
  const res429 = await client429.interpretText({ text: 'avanza', provider: 'gemini' });
  assert.equal(res429.ok, false);
  assert.equal(res429.isQuotaError, true);

  const clientBadJson = new AiClient({
    baseUrl: 'https://example.test',
    fetchImpl: async () => new Response('no-es-json', { status: 200 })
  });
  const resBad = await clientBadJson.interpretText({ text: 'avanza', provider: 'groq' });
  assert.equal(resBad.ok, false);
  assert.equal(resBad.isInvalidJson, true);
});

test('Modo continuo (Etapa 3): mantiene movimiento activo sin auto-parada, realiza transición segura y detiene solo con DETENER', async () => {
  const calls = [];
  const keepaliveEvents = [];
  const ctrl = new CommandController({
    executionMode: APP_CONFIG.EXECUTION_MODES.CONTINUOUS,
    onKeepaliveChange: (active) => keepaliveEvents.push(active),
    onDispatchCommand: async (cmd, isStop) => {
      calls.push({ codigo: cmd.codigo, isStop });
      return { ok: true, status: 201, latencyMs: 12 };
    }
  });
  ctrl.setCatalog(resolveCatalogFromRds(MOCK_RDS_COMMANDS), { verifiedFromRds: true });
  ctrl.setConnectivity({ wsOnline: true, restReachable: true });
  ctrl.setMode(CONTROL_MODES.RED);
  ctrl.arm();

  // 1. Confirmar AVANZAR: se mantiene activo más allá de duracion_ms (500 ms) sin programar pulseStopTimer
  ctrl.beginInterpreting();
  ctrl.receiveProposal({ valido: true, transcripcion: 'avanza', codigo: 'AVANZAR', duracion_ms: 500 });
  const r1 = await ctrl.confirmProposal();
  assert.equal(r1.ok, true);
  assert.equal(r1.continuous, true);
  assert.equal(ctrl.pulseStopTimer, null);
  assert.equal(ctrl.activeMovement.codigo, 'AVANZAR');
  assert.deepEqual(keepaliveEvents, [true]);

  await new Promise((r) => setTimeout(r, 560));
  assert.equal(ctrl.activeMovement.codigo, 'AVANZAR');
  assert.deepEqual(calls, [{ codigo: 'AVANZAR', isStop: false }]);

  // 2. Confirmar otro movimiento (MOVER_BRAZO_ARRIBA): debe ejecutar DETENER previo antes de iniciar el nuevo
  ctrl.beginInterpreting();
  ctrl.receiveProposal({ valido: true, transcripcion: 'sube el brazo', codigo: 'MOVER_BRAZO_ARRIBA', duracion_ms: 500 });
  const r2 = await ctrl.confirmProposal();
  assert.equal(r2.ok, true);
  assert.equal(ctrl.activeMovement.codigo, 'MOVER_BRAZO_ARRIBA');
  assert.deepEqual(calls, [
    { codigo: 'AVANZAR', isStop: false },
    { codigo: 'DETENER', isStop: true },
    { codigo: 'MOVER_BRAZO_ARRIBA', isStop: false }
  ]);

  // 3. Decir DETENER: detiene movimiento y apaga keepalive
  ctrl.beginInterpreting();
  ctrl.receiveProposal({ valido: true, transcripcion: 'detener', codigo: 'DETENER', duracion_ms: 0 });
  const rStop = await ctrl.confirmProposal();
  assert.equal(rStop.ok, true);
  assert.equal(ctrl.activeMovement, null);
  assert.equal(keepaliveEvents[keepaliveEvents.length - 1], false);
});
