/**
 * @file config.js
 * @description Configuración centralizada para la Práctica 5.3: IA para IoT.
 * Reutiliza los contratos reales de AWS (21 APIs FastAPI + Amazon RDS MySQL + WSS)
 * y apunta al servicio auxiliar independiente POST /voice/interpret.
 */

const isLocalHost =
  typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

export const APP_CONFIG = Object.freeze({
  PROJECT_NAME: 'IA para IoT · Práctica 5.3',
  PROJECT_SUBTITLE: 'Control por voz en lenguaje natural mediante IA, REST y WebSockets en AWS',
  DEVELOPER_NAME: 'Claudia America Hernandez Jimenez',
  DEVELOPER_ID: 'L21200607',
  ACADEMIC_YEAR: 2026,
  APP_VERSION: '1.0.0',
  COMMAND_ORIGIN: 'VOICE_AI_APP',

  // 1. Infraestructura AWS existente (21 APIs — sin modificar)
  API_BASE_URL: 'https://vehiculo-iot-api.duckdns.org',
  WS_BASE_URL: 'wss://vehiculo-iot-api.duckdns.org',
  SWAGGER_URL: 'https://vehiculo-iot-api.duckdns.org/docs',
  OPENAPI_URL: 'https://vehiculo-iot-api.duckdns.org/openapi.json',

  // 2. Servicio auxiliar independiente de IA (POST /voice/interpret)
  //    En localhost apunta al uvicorn local (127.0.0.1:8001); en GitHub Pages usa HTTPS en EC2.
  DEFAULT_AI_SERVICE_URL: isLocalHost
    ? 'http://127.0.0.1:8001'
    : 'https://vehiculo-iot-api.duckdns.org',
  AI_ENDPOINTS: Object.freeze({
    HEALTH: '/voice/health',
    INTERPRET: '/voice/interpret'
  }),

  // 3. Vehículo de pruebas asignado (hardware desconectado)
  VEHICLE_ID: 1,
  VEHICLE_DEFAULTS: Object.freeze({
    id_vehiculo: 1,
    nombre: 'Excavadora IoT',
    modelo: 'CAT-320',
    microcontrolador: 'ESP8266',
    descripcion: 'Excavadora IoT con 12 movimientos (hardware desconectado)'
  }),

  // 4. Contratos reales de las 21 APIs y WebSocket
  ENDPOINTS: Object.freeze({
    HEALTH: '/health',
    VEHICULO_DETALLE: (id = 1) => `/api/vehiculos/${encodeURIComponent(id)}`,
    VEHICULO_COMANDOS: (id = 1) => `/api/vehiculos/${encodeURIComponent(id)}/comandos`,
    VEHICULO_ESTADO: (id = 1) => `/api/vehiculos/${encodeURIComponent(id)}/estado`,
    VEHICULO_HISTORIAL: (id = 1) => `/api/vehiculos/${encodeURIComponent(id)}/historial`,
    MOVIMIENTOS: '/api/movimientos',
    VEHICULO_DETENER: (id = 1) => `/api/vehiculos/${encodeURIComponent(id)}/detener`,
    WS_VEHICULO: (id = 1) => `/ws/vehiculos/${encodeURIComponent(id)}`
  }),

  // 5. Catálogo real de comandos (clave simbólica IA <-> código real en RDS)
  CATALOG: Object.freeze({
    AVANZAR:               { codigo: 'AVANZAR',               codigo_numerico: 1,  id_comando: 1,  nombre: 'Avanzar',               tipo: 'desplazamiento' },
    RETROCEDER:            { codigo: 'RETROCEDER',            codigo_numerico: 2,  id_comando: 2,  nombre: 'Retroceder',            tipo: 'desplazamiento' },
    GIRAR_IZQUIERDA:       { codigo: 'GIRAR_IZQUIERDA',       codigo_numerico: 3,  id_comando: 3,  nombre: 'Girar izquierda',       tipo: 'desplazamiento' },
    GIRAR_DERECHA:         { codigo: 'GIRAR_DERECHA',         codigo_numerico: 4,  id_comando: 4,  nombre: 'Girar derecha',         tipo: 'desplazamiento' },
    MOVER_BRAZO_ARRIBA:    { codigo: 'MOVER_BRAZO_ARRIBA',    codigo_numerico: 5,  id_comando: 5,  nombre: 'Mover brazo arriba',    tipo: 'mecanismo' },
    MOVER_BRAZO_ABAJO:     { codigo: 'MOVER_BRAZO_ABAJO',     codigo_numerico: 6,  id_comando: 6,  nombre: 'Mover brazo abajo',     tipo: 'mecanismo' },
    GIRAR_TORRE_IZQUIERDA: { codigo: 'GIRAR_TORRE_IZQUIERDA', codigo_numerico: 7,  id_comando: 7,  nombre: 'Girar torre izquierda', tipo: 'mecanismo' },
    GIRAR_TORRE_DERECHA:   { codigo: 'GIRAR_TORRE_DERECHA',   codigo_numerico: 8,  id_comando: 8,  nombre: 'Girar torre derecha',   tipo: 'mecanismo' },
    VELOCIDAD:             { codigo: 'VELOCIDAD',             codigo_numerico: 9,  id_comando: 9,  nombre: 'Velocidad',             tipo: 'auxiliar' },
    LUZ:                   { codigo: 'LUZ',                   codigo_numerico: 10, id_comando: 10, nombre: 'Luz',                   tipo: 'mecanismo' },
    SONIDO:                { codigo: 'SONIDO',                codigo_numerico: 11, id_comando: 11, nombre: 'Sonido',                tipo: 'mecanismo' },
    DEMO:                  { codigo: 'DEMO',                  codigo_numerico: 12, id_comando: 12, nombre: 'Demo',                  tipo: 'secuencia' },
    DETENER:               { codigo: 'DETENER',               codigo_numerico: 0,  id_comando: 13, nombre: 'Detener',               tipo: 'seguridad' }
  }),

  // 6. Límites de audio, propuesta IA y red
  EXECUTION_MODES: Object.freeze({
    CONTINUOUS: 'CONTINUOUS',
    BOUNDED_PULSE: 'BOUNDED_PULSE'
  }),
  EXECUTION_MODE: 'CONTINUOUS',
  WS_KEEPALIVE_INTERVAL_MS: 5000,
  MAX_AUDIO_BYTES: 2 * 1024 * 1024,
  MAX_AUDIO_DURATION_MS: 8000,
  MIN_AUDIO_DURATION_MS: 300,
  MIN_PROPOSAL_DURATION_MS: 500,
  MAX_PROPOSAL_DURATION_MS: 1000,
  PROPOSAL_TTL_MS: 20000,
  HTTP_TIMEOUT_MS: 6000,
  AI_TIMEOUT_MS: 18000,
  WS_RECONNECT_BASE_MS: 1500,
  WS_RECONNECT_MAX_MS: 15000,
  WS_MAX_RECONNECT_ATTEMPTS: 8,

  // 7. Tipos de evento WSS reconocidos por la aplicación
  WS_EVENT_TYPES: Object.freeze([
    'estado_inicial', 'estado_inicial_global', 'movimiento_individual', 'detener',
    'estado_actualizado', 'historial_registrado', 'detencion_confirmada',
    'demo_inicio', 'demo_paso', 'demo_fin', 'demo_cancelada',
    'identificado', 'pong', 'error'
  ]),

  // 8. Proveedores IA soportados
  AI_PROVIDERS: Object.freeze({
    GEMINI: 'gemini',
    GROQ: 'groq'
  }),
  DEFAULT_PROVIDER: 'groq',
  WAKE_WORD_LABEL: 'excavadora'
});

/**
 * Construye URL HTTPS hacia las 21 APIs existentes.
 */
export function buildApiUrl(path) {
  const cleanPath = String(path || '').startsWith('/') ? path : `/${path}`;
  const cleanBase = APP_CONFIG.API_BASE_URL.replace(/\/+$/, '');
  return `${cleanBase}${cleanPath}`;
}

/**
 * Construye URL WSS para el vehículo.
 */
export function buildWsUrl(vehicleId = APP_CONFIG.VEHICLE_ID) {
  const cleanBase = APP_CONFIG.WS_BASE_URL.replace(/\/+$/, '');
  return `${cleanBase}${APP_CONFIG.ENDPOINTS.WS_VEHICULO(vehicleId)}`;
}

/**
 * Extrae la lista de comandos de `GET /api/vehiculos/{id}/comandos`.
 */
export function extractCommandList(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.resultados)) return data.resultados;
  return [];
}

/**
 * Resuelve el catálogo vigente a partir de los comandos devueltos por RDS.
 * Cada entrada toma `id_comando`, `codigo_numerico` y `nombre` reales de RDS.
 */
export function resolveCatalogFromRds(rdsCommands = []) {
  const byNumericCode = new Map();
  for (const item of Array.isArray(rdsCommands) ? rdsCommands : []) {
    const code = Number(item?.codigo);
    const id = Number(item?.id_comando);
    if (Number.isInteger(code) && code > 0 && Number.isInteger(id) && id > 0 && Number(item.activo) !== 0) {
      byNumericCode.set(code, item);
    }
  }

  const resolved = {};
  for (const [key, fallback] of Object.entries(APP_CONFIG.CATALOG)) {
    if (fallback.codigo_numerico === 0) {
      resolved[key] = { ...fallback, disponible: true };
      continue;
    }
    const live = byNumericCode.get(Number(fallback.codigo_numerico));
    resolved[key] = live
      ? {
          codigo: fallback.codigo,
          codigo_numerico: Number(live.codigo),
          id_comando: Number(live.id_comando),
          nombre: String(live.nombre || fallback.nombre),
          tipo: fallback.tipo,
          disponible: true
        }
      : { ...fallback, disponible: false };
  }
  return Object.freeze(resolved);
}

/**
 * Crea un catálogo local de respaldo (solo válido en Modo Local).
 */
export function createLocalFallbackCatalog() {
  const localCatalog = {};
  for (const [key, entry] of Object.entries(APP_CONFIG.CATALOG)) {
    localCatalog[key] = { ...entry, disponible: true };
  }
  return Object.freeze(localCatalog);
}
