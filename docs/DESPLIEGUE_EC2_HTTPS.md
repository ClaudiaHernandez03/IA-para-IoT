# Despliegue HTTPS en AWS EC2 y Publicación en GitHub Pages

Esta guía explica cómo publicar el **servicio auxiliar FastAPI** en tu instancia EC2 existente mediante HTTPS (sin exponer el puerto `8001` ni modificar las 21 APIs) y cómo desplegar el **frontend** en GitHub Pages.

---

## 1. Servicio auxiliar en AWS EC2 (puerto interno `127.0.0.1:8001`)

1. Clona o copia únicamente la carpeta `backend/` en EC2 (por ejemplo en `/home/ubuntu/practica-5-3-voice-ai/backend`).
2. Crea su entorno virtual independiente e instala dependencias:
   ```bash
   cd /home/ubuntu/practica-5-3-voice-ai/backend
   python3 -m venv .venv
   source .venv/bin/activate
   python -m pip install -r requirements.txt
   cp .env.example .env
   nano .env
   ```
3. Configura en `.env`:
   - `GEMINI_API_KEY` y/o `GROQ_API_KEY`
   - `ALLOWED_ORIGINS=https://claudiahernandez03.github.io`
   - Opcionalmente activa autenticación dedicada: `REQUIRE_AUTH=true` y un `VOICE_SERVICE_TOKEN` robusto.
4. Crea un servicio `systemd` independiente (`/etc/systemd/system/voice-ai-53.service`):
   ```ini
   [Unit]
   Description=Servicio Auxiliar IA Voz - Practica 5.3
   After=network.target

   [Service]
   User=ubuntu
   WorkingDirectory=/home/ubuntu/practica-5-3-voice-ai/backend
   ExecStart=/home/ubuntu/practica-5-3-voice-ai/backend/.venv/bin/uvicorn main:app --host 127.0.0.1 --port 8001
   Restart=always
   RestartSec=3

   [Install]
   WantedBy=multi-user.target
   ```
   Actívalo:
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now voice-ai-53
   sudo systemctl status voice-ai-53
   ```

---

## 2. Proxy inverso HTTPS en Nginx (sin alterar las 21 APIs)

Agrega únicamente este bloque dentro del `server { ... }` HTTPS existente de `vehiculo-iot-api.duckdns.org` (antes de `location /`), manteniendo intactas las 21 APIs y el WebSocket `/ws/`:

```nginx
location ^~ /voice/ {
    proxy_pass http://127.0.0.1:8001;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 3M;
    proxy_read_timeout 25s;
}
```

Valida y recarga Nginx:
```bash
sudo nginx -t && sudo systemctl reload nginx
```

Verifica desde fuera por HTTPS:
```bash
curl https://vehiculo-iot-api.duckdns.org/voice/health
```

> **Importante:** No abras el puerto `8001` en el Security Group de EC2. Todo tráfico entra por HTTPS `443`.

---

## 3. Publicación en GitHub Pages

1. Abre el repositorio en GitHub: `https://github.com/ClaudiaHernandez03/IA-para-IoT`.
2. Ve a **Settings → Pages**.
3. En **Build and deployment**, selecciona:
   - **Source:** `Deploy from a branch`
   - **Branch:** `main`
   - **Folder:** `/ (root)`
4. Pulsa **Save** y espera la publicación en:
   `https://claudiahernandez03.github.io/IA-para-IoT/`
   *(El `index.html` raíz redirige automáticamente a `./frontend/` con rutas relativas, manteniendo `backend/` fuera de la app web.)*

---

## 4. Comprobación independiente en Postman (WSS) y Móvil

1. Abre **Postman → New → WebSocket**.
2. Conecta a `wss://vehiculo-iot-api.duckdns.org/ws/vehiculos/1` (con el ESP8266 desconectado).
3. Abre `https://claudiahernandez03.github.io/IA-para-IoT/` desde tu teléfono (Android Chrome o iOS Safari).
4. Cambia a **Modo Red AWS**, pulsa **Habilitar control (Armar)**, concede permiso de micrófono, pronuncia cada comando del catálogo y pulsa **Confirmar**.
5. Compara en la app y en Postman: `id_vehiculo`, `codigo`, `id_comando`, `origen` (`VOICE_AI_APP`) y `timestamp`. Comprueba también **DETENER PRIORITARIO**.

### Notas de compatibilidad móvil (Android / iOS)
- **HTTPS obligatorio:** Tanto Chrome Android como Safari iOS bloquean `getUserMedia` en orígenes HTTP (salvo `localhost`).
- **Formato de audio:** Chrome Android suele usar `audio/webm;codecs=opus`; Safari iOS suele usar `audio/mp4`. `audio-manager.js` selecciona automáticamente el primer MIME válido mediante `MediaRecorder.isTypeSupported()`.
- **Sin micrófono o permiso denegado:** Se muestra el aviso y queda habilitada la **entrada de texto de prueba** claramente identificada.
