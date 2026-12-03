# Tutorial de APIs de IA Gratuitas (Gemini y Groq)

Esta guía documenta cómo configurar ambos proveedores de IA en **plan gratuito sin facturación** para el servicio auxiliar `backend/` de la Práctica 5.3.

> **Aviso sobre cuotas:** Tanto Google AI Studio como Groq Free Plan imponen límites gratuitos por minuto y por día. No ofrecen uso ilimitado ni garantía permanente de condiciones. Si aparece **HTTP 429**, el servicio informa cuota agotada y **no** debes habilitar facturación ni cambiar a planes de pago.

---

## 1. Google Gemini (Audio multimodal directo → JSON)

1. Consulta la documentación oficial vigente:
   - Precios y capa gratuita: `https://ai.google.dev/gemini-api/docs/pricing`
   - Entrada de audio: `https://ai.google.dev/gemini-api/docs/audio`
2. Ingresa a Google AI Studio: `https://aistudio.google.com/apikey`.
3. Inicia sesión con tu cuenta de Google y crea una **API Key** en un proyecto **sin facturación habilitada**.
4. Verifica en AI Studio qué modelo con soporte de **audio + JSON** está disponible en tu capa gratuita (por ejemplo `gemini-2.5-flash`).
5. Guarda en `backend/.env`:
   ```env
   GEMINI_API_KEY=tu_clave_gratuita_de_ai_studio
   GEMINI_MODEL=gemini-2.5-flash
   ```

---

## 2. Groq (Whisper STT + Chat LLM JSON)

1. Consulta la documentación oficial vigente:
   - Speech-to-Text: `https://console.groq.com/docs/speech-to-text`
   - Límites del plan gratuito: `https://console.groq.com/docs/rate-limits`
2. Ingresa a `https://console.groq.com/keys` usando **Free Plan** (**no** contrates Developer).
3. Crea una clave nueva y confirma en la consola qué modelo de chat gratuito admite `response_format={"type": "json_object"}` (por ejemplo `llama-3.3-70b-versatile`).
4. Guarda en `backend/.env`:
   ```env
   GROQ_API_KEY=tu_clave_gratuita_de_groq
   GROQ_STT_MODEL=whisper-large-v3-turbo
   GROQ_CHAT_MODEL=llama-3.3-70b-versatile
   ```

---

## 3. Instalación y ejecución local del servicio auxiliar

### Windows (PowerShell)
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
Copy-Item .env.example .env
# Edita .env con tus claves reales (nunca lo subas a Git)
uvicorn main:app --host 127.0.0.1 --port 8001
```

### Linux / AWS EC2 (bash)
```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
cp .env.example .env
nano .env
uvicorn main:app --host 127.0.0.1 --port 8001
```

---

## 4. Pruebas en Swagger (`/docs`) antes de conectar el frontend

1. Abre `http://127.0.0.1:8001/docs` en tu navegador.
2. Ejecuta **`GET /voice/health`** y confirma que el proveedor elegido aparezca con `"configured": true`.
3. Ejecuta **`POST /voice/interpret`**:
   - **Con audio:** sube un `.webm`, `.ogg`, `.mp3` o `.wav` menor a 2 MB y <= 8 s, seleccionando `provider = gemini` o `groq`.
   - **Con texto de prueba:** deja `audio` vacío y escribe `texto_prueba = levanta el brazo`.
4. Verifica que la respuesta contenga `valido`, `transcripcion`, `codigo`, `duracion_ms`, `codigo_numerico` e `id_comando`, y que frases negadas (`"no avances"`), ambiguas (`"haz algo"`) o múltiples (`"avanza y luego gira"`) devuelvan `"valido": false` y `"codigo": null`.
