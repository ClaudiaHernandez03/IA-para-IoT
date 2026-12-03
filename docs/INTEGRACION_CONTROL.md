# Guía de Integración Futura con CONTROL (Práctica 4.1)

La Práctica 5.3 se diseñó como un módulo completamente independiente sin modificar `CONTROL (4.1)`, `Visión (5.1)` ni `Sensores (5.2)`. Esta guía documenta cómo integrarla posteriormente en una arquitectura multimodal única.

---

## 1. Reutilización directa de módulos (SOLID / DIP)

Los módulos de `frontend/js/` están desacoplados del DOM y de la red:
- `audio-manager.js`: encapsula `getUserMedia`, `MediaRecorder`, `AnalyserNode`, límite de 8 s y liberación de pistas.
- `ai-client.js`: encapsula el envío `FormData` hacia `POST /voice/interpret` y el manejo de `429`/timeouts.
- `command-controller.js`: máquina de estados pura (`DESARMADO`, `GRABANDO`, `INTERPRETANDO`, `PROPUESTA`, `CONFIRMADO`, `ERROR`) que recibe el despachador REST por inyección de dependencias (`onDispatchCommand`).

Para integrarlo en `CONTROL (4.1)`:
1. Inyectar en `CommandController` el cliente REST existente de `CONTROL` (`command.dispatcher.js`) sin duplicar contratos ni endpoints.
2. Compartir el catálogo ya cargado desde `GET /api/vehiculos/1/comandos` mediante `controller.setCatalog(resolvedCatalog, { verifiedFromRds: true })`.

---

## 2. Arbitraje exclusivo de fuentes de control

Al combinar las 4 fuentes (`JOYSTICK_4_1`, `VISION_5_1`, `SENSORES_5_2`, `VOZ_5_3`), `CONTROL` debe aplicar un **selector de fuente exclusiva**:

1. Solo una fuente puede estar armada a la vez.
2. Al cambiar de fuente activa, `CONTROL` debe:
   - Enviar **`POST /api/vehiculos/1/detener`** prioritario (sin IA).
   - Cancelar cualquier grabación, cámara, lectura sensorial o propuesta pendiente.
   - Desarmar la fuente saliente antes de permitir habilitar la fuente entrante.
3. El botón **DETENER PRIORITARIO** permanece global y siempre activo sin importar qué fuente esté seleccionada.

---

## 3. Requisitos obligatorios antes de conectar hardware físico (ESP8266)

En la Práctica 5.3 el hardware permanece **desconectado**. Antes de energizar motores reales:
- Implementar un **watchdog de tiempo muerto** en el firmware del ESP8266 que detenga todos los actuadores si deja de recibir trama válida o ante caída de Wi-Fi/WSS.
- Contar con una **parada física de emergencia independiente** (interruptor de corte de potencia / hardware stop) que no dependa del navegador ni de AWS.
- Mantener la confirmación explícita de propuestas de voz y pulsos acotados (`500–1000 ms`).
