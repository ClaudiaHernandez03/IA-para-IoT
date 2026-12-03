# Práctica 5.3: IA para IoT

**Control por voz en lenguaje natural mediante IA multimodal (Gemini / Groq), REST y WebSockets en AWS**

* **Desarrolladora:** Claudia America Hernandez Jimenez (`L21200607`)
* **Asignatura:** Internet de las Cosas (IoT) · 2026
* **Vehículo de Pruebas:** Excavadora IoT CAT-320 (`id_vehiculo: 1`, ESP8266 — *hardware desconectado*)
* **Backend AWS Existente (21 APIs):** `https://vehiculo-iot-api.duckdns.org` (Swagger: `/docs`)
* **WebSocket AWS:** `wss://vehiculo-iot-api.duckdns.org/ws/vehiculos/1`
* **Sitio Público (GitHub Pages):** `https://claudiahernandez03.github.io/IA-para-IoT/`

---

## 📋 Descripción y Arquitectura

Aplicación web independiente, modular y responsiva construida con **HTML5, CSS3, Bootstrap 5 y JavaScript ES6+**, acompañada de un **servicio auxiliar independiente en Python/FastAPI**. Captura instrucciones de voz en español mediante micrófono, consulta a **Google Gemini** o **Groq (Whisper + Chat LLM)** en plan gratuito, valida estrictamente la propuesta JSON con **Pydantic** contra el catálogo real en MySQL RDS y exige **confirmación explícita** antes de despachar comandos a las 21 APIs existentes en AWS EC2.

```text
Usuario (voz / texto prueba)
   │
   ▼
frontend/ (GitHub Pages HTTPS)
   ├── audio-manager.js      (getUserMedia, MediaRecorder, onda Canvas, <= 8 s, <= 2 MB)
   ├── ai-client.js          (FormData HTTPS -> POST /voice/interpret)
   │        │
   │        ▼
   │   backend/ (FastAPI en EC2 127.0.0.1:8001 vía proxy HTTPS)
   │        ├── providers.py (Adaptadores Gemini google-genai / Groq Whisper + Chat)
   │        └── schemas.py   (Pydantic estricto, catálogo real, guardas de seguridad)
   │        │
   │        ▼ Propuesta JSON validada (nunca ejecuta movimientos)
   ├── command-controller.js (FSM: DESARMADO / GRABANDO / INTERPRETANDO / PROPUESTA / CONFIRMADO / ERROR)
   ├── api-client.js         (21 APIs AWS: GET /health, GET /comandos, POST /movimientos, POST /detener)
   ├── ws-client.js          (WSS nativo, reconexión limitada, filtrado por vehículo y correlación)
   └── ui.js / app.js        (Trazabilidad separada Propuesta vs HTTP vs WSS, textContent, consola)
```

---

## 🏛️ Árbol de Archivos

```text
practica-5-3-ia-iot/
├── .gitignore
├── index.html                        # Redirección relativa a ./frontend/ para GitHub Pages (/ root)
├── README.md                         # Documentación técnica principal
├── frontend/
│   ├── index.html                    # Interfaz responsiva accesible (Bootstrap 5 + Obsidian/Neon)
│   ├── favicon.svg                   # Ícono vectorial
│   ├── css/
│   │   └── styles.css                # Estilos alto contraste, foco visible y onda de audio
│   └── js/
│       ├── config.js                 # Contratos reales AWS, catálogo RDS y límites
│       ├── audio-manager.js          # Captura de micrófono, MIME isTypeSupported y onda
│       ├── ai-client.js              # Cliente FormData para POST /voice/interpret
│       ├── command-controller.js     # FSM pura, validación independiente y arbitraje STOP
│       ├── api-client.js             # Cliente REST modular (reutilizable con CONTROL 4.1)
│       ├── ws-client.js              # Cliente WSS con reconexión limitada y correlación
│       ├── ui.js                     # Renderizado reactivo seguro con textContent
│       └── app.js                    # Orquestador principal y atajos de teclado
├── backend/
│   ├── main.py                       # Servicio auxiliar FastAPI (POST /voice/interpret + /voice/health)
│   ├── providers.py                  # Adaptadores Gemini (google-genai) y Groq (Whisper + LLM)
│   ├── schemas.py                    # Modelos Pydantic estrictos y catálogo oficial
│   ├── requirements.txt              # Dependencias Python aisladas
│   └── .env.example                  # Plantilla de variables sin valores reales
├── docs/
│   ├── TUTORIAL_APIS_IA.md           # Guía de claves gratuitas Gemini/Groq, .env y Swagger
│   ├── DESPLIEGUE_EC2_HTTPS.md       # Systemd, Nginx HTTPS, GitHub Pages, Postman y móvil
│   └── INTEGRACION_CONTROL.md        # Integración futura con CONTROL (4.1), 5.1 y 5.2
└── tests/
    ├── frontend.test.mjs             # Pruebas unitarias JS (node:test)
    └── test_backend.py               # Pruebas unitarias y HTTP Python (unittest + TestClient)
```

---

## 🎙️ Tabla de Frases en Español y Catálogo Real

| Frases de ejemplo en español | Código simbólico IA | Código real RDS | `id_comando` | Endpoint REST |
| :--- | :--- | :---: | :---: | :--- |
| *"avanza"*, *"ve hacia adelante"*, *"avanza un poco"* | `AVANZAR` | `9` | `9` | `POST /api/movimientos` |
| *"retrocede"*, *"ve para atrás"*, *"reversa"* | `RETROCEDER` | `11` | `11` | `POST /api/movimientos` |
| *"gira a la izquierda"*, *"dobla a la izquierda"* | `GIRAR_IZQUIERDA` | `2` | `2` | `POST /api/movimientos` |
| *"gira a la derecha"*, *"dobla a la derecha"* | `GIRAR_DERECHA` | `4` | `4` | `POST /api/movimientos` |
| *"sube el brazo"*, *"levanta la pala"* | `MOVER_BRAZO_ARRIBA` | `1` | `1` | `POST /api/movimientos` |
| *"baja el brazo"*, *"desciende la cuchara"* | `MOVER_BRAZO_ABAJO` | `3` | `3` | `POST /api/movimientos` |
| *"gira la torre a la izquierda"*, *"rota cabina izquierda"* | `GIRAR_TORRE_IZQUIERDA` | `10` | `10` | `POST /api/movimientos` |
| *"gira la torre a la derecha"*, *"rota cabina derecha"* | `GIRAR_TORRE_DERECHA` | `12` | `12` | `POST /api/movimientos` |
| *"cambia velocidad"*, *"velocidad"* | `VELOCIDAD` | `5` | `5` | `POST /api/movimientos` |
| *"toca el claxon"*, *"activa el sonido"* | `SONIDO` | `6` | `6` | `POST /api/movimientos` |
| *"inicia demo"*, *"modo demostración"* | `DEMO` | `7` | `7` | `POST /api/movimientos` |
| *"enciende la luz"*, *"prende las luces"* | `LUZ` | `8` | `8` | `POST /api/movimientos` |
| *"detente"*, *"alto"*, *"para"*, *"detén todos los movimientos"* | `DETENER` | `0` | `13` | `POST /api/vehiculos/1/detener` |

**Frases rechazadas automáticamente (`valido: false`, `codigo: null`, sin movimiento):** negaciones (*"no avances"*), ambiguas (*"muévete"*, *"gira"*), órdenes múltiples (*"avanza y luego gira"*), conversación casual, silencio, ruido, rutas HTTP o SQL.

---

## ⚙️ Contratos Reales Reutilizados (sin modificar las 21 APIs)

* **Diagnóstico API:** `GET /health` *(verifica el proceso FastAPI; no valida RDS)*.
* **Catálogo dinámico RDS:** `GET /api/vehiculos/1/comandos` *(valida disponibilidad real de RDS; mientras no responda, el indicador muestra `RDS: Sin verificar`)*.
* **Envío de movimiento:** `POST /api/movimientos` con `{ "id_vehiculo": 1, "id_comando": <int>, "origen": "VOICE_AI_APP" }`.
* **Parada prioritaria directa (sin IA):** `POST /api/vehiculos/1/detener` con `{ "origen": "VOICE_AI_APP", "esperar_confirmacion_ms": 120 }`.
* **WebSocket en tiempo real:** `wss://vehiculo-iot-api.duckdns.org/ws/vehiculos/1`.
* **Servicio auxiliar nuevo (separado):** `POST /voice/interpret` en `127.0.0.1:8001` (expuesto por HTTPS vía Nginx). Solo devuelve propuesta JSON; **nunca** ejecuta comandos ni modifica RDS.

---

## 🚀 Ejecución Local y Pruebas Automatizadas

### 1. Servicio auxiliar (Backend)
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
Copy-Item .env.example .env
# Agrega tu GEMINI_API_KEY o GROQ_API_KEY gratuita en .env
uvicorn main:app --host 127.0.0.1 --port 8001
```
Consulta los detalles en [docs/TUTORIAL_APIS_IA.md](docs/TUTORIAL_APIS_IA.md).

### 2. Frontend local
Abre `frontend/index.html` con **Live Server** (o ejecuta `python -m http.server 8080` en la raíz del proyecto y abre `http://localhost:8080`).

### 3. Pruebas automatizadas
```powershell
# Pruebas unitarias de frontend (Node.js nativo)
node --test tests/frontend.test.mjs

# Pruebas unitarias y HTTP de backend (con .venv activo)
.\backend\.venv\Scripts\python.exe -m unittest discover -s tests -p "test_*.py" -v
```

---

## 🛡️ Checklist de Seguridad y Documentación Adicional

- [x] Sin claves IA, AWS ni RDS en el frontend ni en Git (`.env` excluido en `.gitignore`).
- [x] Servicio auxiliar independiente en `127.0.0.1:8001` detrás de proxy HTTPS, con CORS acotado al origen de GitHub Pages, rate limit por IP y token opcional `X-Voice-Token`.
- [x] Validación estricta de audio (`<= 2 MB`, `<= 8 s`, MIME permitido, sin almacenamiento en disco).
- [x] Validación doble (Pydantic en servidor + `validateProposal` en cliente) contra el catálogo real; duración acotada `500–1000 ms`.
- [x] Inicio en **Modo Local** y estado **DESARMADO**; confirmación explícita obligatoria; **DETENER** directo sin IA accesible por teclado (`Esc` / `Espacio`).
- [x] Desarme automático ante pérdida WSS, error IA, HTTP 429, timeout, JSON inválido o pestaña oculta; sin reenvío automático al reconectar.
- [x] Sanitización estricta con `textContent` (sin `innerHTML` para datos remotos) y distinción explícita entre propuesta IA, aceptación HTTP y evento WSS.

### Guías complementarias
* [Tutorial de APIs gratuitas (Gemini y Groq)](docs/TUTORIAL_APIS_IA.md)
* [Despliegue HTTPS en EC2, GitHub Pages, Postman y Móvil](docs/DESPLIEGUE_EC2_HTTPS.md)
* [Integración futura con CONTROL (4.1), 5.1 y 5.2](docs/INTEGRACION_CONTROL.md)
