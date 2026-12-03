"""
Servicio auxiliar FastAPI — Práctica 5.3: IA para IoT.

Responsabilidad única:
- Recibir audio corto (<= 2 MB, <= 8 s) o texto de prueba por HTTPS.
- Consultar el proveedor de IA seleccionado (Gemini o Groq) usando claves en `.env`.
- Devolver una propuesta JSON estrictamente validada contra el catálogo real.
- NUNCA ejecuta movimientos ni altera las 21 APIs existentes ni RDS.

Ejecución local/EC2:
    uvicorn main:app --host 127.0.0.1 --port 8001
"""

from __future__ import annotations

import asyncio
import hmac
import os
import time
from collections import defaultdict, deque
from pathlib import Path
from typing import Optional

from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, Header, HTTPException, Request, UploadFile, status
from fastapi.middleware.cors import CORSMiddleware

from providers import (
    GeminiVoiceProvider,
    GroqVoiceProvider,
    ProviderConfigError,
    ProviderQuotaExceededError,
    ProviderResponseError,
    enrich_with_catalog,
    get_provider,
)
from schemas import VoiceHealthResponse, VoiceInterpretResponse

# Cargar variables desde backend/.env sin sobrescribir entorno del sistema
ENV_PATH = Path(__file__).resolve().parent / ".env"
load_dotenv(dotenv_path=ENV_PATH, override=False)

ALLOWED_MIME_TYPES: frozenset[str] = frozenset(
    {
        "audio/webm",
        "audio/ogg",
        "audio/mp4",
        "audio/mpeg",
        "audio/wav",
        "audio/x-wav",
        "audio/flac",
    }
)


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except ValueError:
        return default


def _env_bool(name: str, default: bool = False) -> bool:
    return os.getenv(name, str(default)).strip().lower() in {"1", "true", "yes", "on"}


def _get_allowed_origins() -> list[str]:
    raw = os.getenv(
        "ALLOWED_ORIGINS",
        "https://claudiahernandez03.github.io,http://localhost:5500,http://127.0.0.1:5500,http://localhost:8080,http://127.0.0.1:8080",
    )
    return [origin.strip().rstrip("/") for origin in raw.split(",") if origin.strip()]


class SlidingWindowRateLimiter:
    """Limitador de tasa por IP en memoria para proteger cuotas gratuitas de IA."""

    def __init__(self, max_requests: int = 20, window_seconds: int = 60) -> None:
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def check(self, key: str) -> bool:
        now = time.monotonic()
        bucket = self._hits[key]
        cutoff = now - self.window_seconds
        while bucket and bucket[0] < cutoff:
            bucket.popleft()
        if len(bucket) >= self.max_requests:
            return False
        bucket.append(now)
        return True

    def reset(self) -> None:
        self._hits.clear()


rate_limiter = SlidingWindowRateLimiter(
    max_requests=_env_int("RATE_LIMIT_REQUESTS", 20),
    window_seconds=_env_int("RATE_LIMIT_WINDOW_SECONDS", 60),
)

app = FastAPI(
    title="Servicio Auxiliar de Voz IA — Práctica 5.3",
    description=(
        "Interpreta instrucciones en español mediante Gemini o Groq y devuelve "
        "propuestas JSON validadas contra el catálogo real de la Excavadora IoT CAT-320. "
        "No altera las 21 APIs existentes ni ejecuta movimientos."
    ),
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_get_allowed_origins(),
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Accept", "Content-Type", "X-Voice-Token"],
)


def _normalize_mime(raw_mime: Optional[str]) -> str:
    return (raw_mime or "").split(";")[0].strip().lower()


def _verify_auth_token(x_voice_token: Optional[str]) -> None:
    require_auth = _env_bool("REQUIRE_AUTH", False)
    expected = os.getenv("VOICE_SERVICE_TOKEN", "").strip()
    if not require_auth:
        return
    if not expected:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Autenticación obligatoria activa pero VOICE_SERVICE_TOKEN no está definido.",
        )
    if not x_voice_token or not hmac.compare_digest(x_voice_token.strip(), expected):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token de autenticación inválido o ausente (header X-Voice-Token).",
        )


def _client_key(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    if forwarded:
        return forwarded
    return request.client.host if request.client else "unknown"


@app.get("/voice/health", response_model=VoiceHealthResponse, tags=["Diagnóstico"])
async def voice_health() -> VoiceHealthResponse:
    """Informa disponibilidad del servicio auxiliar y qué proveedores tienen clave cargada."""
    gemini = GeminiVoiceProvider()
    groq = GroqVoiceProvider()
    return VoiceHealthResponse(
        status="ok",
        service="practica-5-3-voice-ai-auxiliary",
        providers={
            "gemini": {
                "configured": gemini.is_configured(),
                "model": gemini.get_model_summary(),
            },
            "groq": {
                "configured": groq.is_configured(),
                "model": groq.get_model_summary(),
            },
        },
        limits={
            "max_audio_bytes": _env_int("MAX_AUDIO_BYTES", 2 * 1024 * 1024),
            "max_audio_duration_ms": _env_int("MAX_AUDIO_DURATION_MS", 8000),
            "ai_timeout_seconds": _env_int("AI_TIMEOUT_SECONDS", 15),
        },
        auth_required=_env_bool("REQUIRE_AUTH", False),
    )


@app.post("/voice/interpret", response_model=VoiceInterpretResponse, tags=["Interpretación IA"])
async def interpret_voice(
    request: Request,
    provider: str = Form(default="gemini"),
    audio: Optional[UploadFile] = File(default=None),
    texto_prueba: Optional[str] = Form(default=None),
    duracion_audio_ms: Optional[int] = Form(default=None),
    x_voice_token: Optional[str] = Header(default=None, alias="X-Voice-Token"),
) -> VoiceInterpretResponse:
    """
    Recibe un archivo de audio corto o una frase de texto de prueba y devuelve una
    propuesta JSON validada. Nunca almacena el audio ni ejecuta comandos en AWS RDS.
    """
    _verify_auth_token(x_voice_token)

    if not rate_limiter.check(_client_key(request)):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Demasiadas solicitudes al servicio de IA. Espera un momento antes de reintentar.",
        )

    max_audio_bytes = _env_int("MAX_AUDIO_BYTES", 2 * 1024 * 1024)
    max_duration_ms = _env_int("MAX_AUDIO_DURATION_MS", 8000)
    ai_timeout_s = _env_int("AI_TIMEOUT_SECONDS", 15)

    try:
        ai_provider = get_provider(provider)
    except ProviderConfigError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    started = time.perf_counter()

    # Caso 1: Entrada por audio real (principal)
    if audio is not None:
        if duracion_audio_ms is not None:
            if duracion_audio_ms <= 0 or duracion_audio_ms > max_duration_ms:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Duración de audio fuera de rango permitido (1 a {max_duration_ms} ms).",
                )

        mime_type = _normalize_mime(audio.content_type)
        if mime_type not in ALLOWED_MIME_TYPES:
            raise HTTPException(
                status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                detail=(
                    f"Formato MIME no permitido: '{mime_type or 'desconocido'}'. "
                    f"Permitidos: {', '.join(sorted(ALLOWED_MIME_TYPES))}."
                ),
            )

        # Leer en chunks acotados para rechazar > 2 MB sin saturar memoria
        audio_bytes = await audio.read(max_audio_bytes + 1)
        await audio.close()

        if not audio_bytes:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="El archivo de audio está vacío.",
            )
        if len(audio_bytes) > max_audio_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                detail=f"El archivo excede el límite máximo de {max_audio_bytes} bytes (2 MB).",
            )

        try:
            result = await asyncio.wait_for(
                asyncio.to_thread(ai_provider.interpret_audio, audio_bytes, mime_type),
                timeout=ai_timeout_s,
            )
        except asyncio.TimeoutError as exc:
            raise HTTPException(
                status_code=status.HTTP_504_GATEWAY_TIMEOUT,
                detail=f"Tiempo de espera agotado ({ai_timeout_s} s) al consultar {provider}.",
            ) from exc
        except ProviderQuotaExceededError as exc:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=str(exc),
            ) from exc
        except ProviderConfigError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=str(exc),
            ) from exc
        except ProviderResponseError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=str(exc),
            ) from exc

        elapsed_ms = int((time.perf_counter() - started) * 1000)
        catalog_meta = enrich_with_catalog(result)
        return VoiceInterpretResponse(
            valido=result.valido,
            transcripcion=result.transcripcion,
            codigo=result.codigo,
            duracion_ms=result.duracion_ms,
            codigo_numerico=catalog_meta["codigo_numerico"],
            id_comando=catalog_meta["id_comando"],
            nombre_comando=catalog_meta["nombre_comando"],
            proveedor=result.proveedor,
            modelo=result.modelo,
            origen_entrada="audio",
            motivo_rechazo=result.motivo_rechazo,
            latencia_ms=elapsed_ms,
        )

    # Caso 2: Fallback de texto de prueba (cuando no hay micrófono o permiso denegado)
    if texto_prueba is not None:
        cleaned_text = " ".join(texto_prueba.strip().split())
        if not cleaned_text:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="El texto de prueba está vacío.",
            )
        if len(cleaned_text) > 300:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="El texto de prueba excede el máximo de 300 caracteres.",
            )

        try:
            result = await asyncio.wait_for(
                asyncio.to_thread(ai_provider.interpret_text, cleaned_text),
                timeout=ai_timeout_s,
            )
        except asyncio.TimeoutError as exc:
            raise HTTPException(
                status_code=status.HTTP_504_GATEWAY_TIMEOUT,
                detail=f"Tiempo de espera agotado ({ai_timeout_s} s) al consultar {provider}.",
            ) from exc
        except ProviderQuotaExceededError as exc:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=str(exc),
            ) from exc
        except ProviderConfigError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=str(exc),
            ) from exc
        except ProviderResponseError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=str(exc),
            ) from exc

        elapsed_ms = int((time.perf_counter() - started) * 1000)
        catalog_meta = enrich_with_catalog(result)
        return VoiceInterpretResponse(
            valido=result.valido,
            transcripcion=result.transcripcion,
            codigo=result.codigo,
            duracion_ms=result.duracion_ms,
            codigo_numerico=catalog_meta["codigo_numerico"],
            id_comando=catalog_meta["id_comando"],
            nombre_comando=catalog_meta["nombre_comando"],
            proveedor=result.proveedor,
            modelo=result.modelo,
            origen_entrada="texto_prueba",
            motivo_rechazo=result.motivo_rechazo,
            latencia_ms=elapsed_ms,
        )

    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="Debes enviar un archivo de audio ('audio') o una frase ('texto_prueba').",
    )
