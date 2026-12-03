"""
Adaptadores intercambiables de IA (Gemini y Groq) bajo el principio OCP/DIP.

- Gemini: procesamiento multimodal directo de audio a JSON con `google-genai`.
- Groq: transcripción con Whisper (`whisper-large-v3-turbo`) + interpretación JSON con chat LLM.
"""

from __future__ import annotations

import json
import os
import re
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Literal, Optional

from pydantic import ValidationError

from schemas import (
    ALLOWED_CODES,
    CATALOG_BY_CODE,
    MAX_DURATION_MS,
    MIN_DURATION_MS,
    RawAIProposal,
    apply_safety_guards,
)


class ProviderError(Exception):
    """Error base de los adaptadores de IA."""


class ProviderConfigError(ProviderError):
    """Falta configuración o API key del proveedor seleccionado."""


class ProviderQuotaExceededError(ProviderError):
    """El proveedor respondió 429 o cuota gratuita agotada."""


class ProviderResponseError(ProviderError):
    """El proveedor devolvió una respuesta vacía o JSON que incumple el contrato."""


@dataclass(frozen=True)
class ProviderResult:
    """Resultado normalizado devuelto por cualquier proveedor de IA."""

    valido: bool
    transcripcion: str
    codigo: Optional[str]
    duracion_ms: int
    proveedor: Literal["gemini", "groq"]
    modelo: str
    motivo_rechazo: Optional[str] = None


SYSTEM_INSTRUCTION = """
Eres un intérprete estricto de comandos de voz en español para una Excavadora IoT CAT-320.
Tu ÚNICA tarea es analizar una instrucción de voz en español y devolver EXCLUSIVAMENTE un objeto JSON válido con exactamente 4 claves:
{
  "valido": boolean,
  "transcripcion": string,
  "codigo": string | null,
  "duracion_ms": integer
}

CATÁLOGO AUTORIZADO (ÚNICOS códigos permitidos):
- "AVANZAR": mover orugas hacia adelante (ej. "avanza", "ve hacia adelante", "camina adelante")
- "RETROCEDER": mover orugas hacia atrás (ej. "retrocede", "ve para atrás", "reversa")
- "GIRAR_IZQUIERDA": girar orugas a la izquierda (ej. "gira a la izquierda", "dobla a la izquierda")
- "GIRAR_DERECHA": girar orugas a la derecha (ej. "gira a la derecha", "dobla a la derecha")
- "MOVER_BRAZO_ARRIBA": subir/levantar el brazo o pala (ej. "sube el brazo", "levanta la pala")
- "MOVER_BRAZO_ABAJO": bajar/descender el brazo o pala (ej. "baja el brazo", "desciende la cuchara")
- "GIRAR_TORRE_IZQUIERDA": girar cabina o torre a la izquierda (ej. "gira la torre a la izquierda", "rota la cabina a la izquierda")
- "GIRAR_TORRE_DERECHA": girar cabina o torre a la derecha (ej. "gira la torre a la derecha", "rota la cabina a la derecha")
- "VELOCIDAD": cambiar velocidad (ej. "cambia velocidad", "aumenta velocidad", "velocidad")
- "SONIDO": activar claxon o sonido (ej. "toca el claxon", "enciende el sonido", "pita")
- "DEMO": ejecutar secuencia demo (ej. "inicia demo", "modo demostración")
- "LUZ": encender o alternar luces (ej. "enciende la luz", "prende las luces")
- "DETENER": detener todo inmediatamente (ej. "detente", "para", "alto", "stop", "detén todos los movimientos")

REGLAS ESTRICTAS DE SEGURIDAD:
1. Interpreta ÚNICAMENTE un solo movimiento del catálogo autorizado.
2. Si el audio es silencio, ruido, conversación casual, incompleto o ajeno a la excavadora -> valido=false, codigo=null, duracion_ms=0.
3. Si contiene NEGACIONES ("no avances", "mejor no gires", "cancela") -> valido=false, codigo=null, duracion_ms=0.
4. Si es AMBIGUO ("muévete", "haz algo", "gira" sin decir dirección ni parte) -> valido=false, codigo=null, duracion_ms=0.
5. Si contiene MÚLTIPLES ÓRDENES ("avanza y gira", "sube el brazo y luego retrocede") -> valido=false, codigo=null, duracion_ms=0.
6. NUNCA inventes códigos, rutas HTTP, sentencias SQL ni código ejecutable.
7. Para movimientos válidos distintos de DETENER, duracion_ms debe ser un entero entre 500 y 1000 (usa 700 por defecto si el usuario no sugiere "un poco" = 500 o "más" = 1000).
8. Para DETENER o cuando valido=false, usa duracion_ms=0.
9. No agregues campos extra ni texto fuera del JSON.
""".strip()

_MIME_TO_EXTENSION = {
    "audio/webm": "webm",
    "audio/ogg": "ogg",
    "audio/mp4": "mp4",
    "audio/mpeg": "mp3",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/flac": "flac",
}


def strip_markdown_json_fence(raw_text: str) -> str:
    """Limpia bloques ```json ... ``` en caso de que el modelo los incluya."""
    text = (raw_text or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
        text = re.sub(r"\s*```$", "", text)
    return text.strip()


def parse_and_validate_ai_json(
    raw_text: str,
    provider_name: Literal["gemini", "groq"],
    model_name: str,
    fallback_transcript: Optional[str] = None,
) -> ProviderResult:
    """Parsea JSON de IA con json.loads + Pydantic estricto + guardas de seguridad."""
    cleaned = strip_markdown_json_fence(raw_text)
    if not cleaned:
        raise ProviderResponseError("El proveedor IA devolvió una respuesta vacía.")

    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError as exc:
        raise ProviderResponseError(f"JSON inválido devuelto por {provider_name}: {exc.msg}") from exc

    if not isinstance(parsed, dict):
        raise ProviderResponseError("La respuesta de IA no es un objeto JSON.")

    if fallback_transcript and not parsed.get("transcripcion"):
        parsed["transcripcion"] = fallback_transcript

    # Normalizar duracion_ms si el modelo devolvió valido=false con null o negativo
    if parsed.get("valido") is False:
        parsed["codigo"] = None
        parsed["duracion_ms"] = 0

    try:
        proposal = RawAIProposal.model_validate(parsed)
    except ValidationError as exc:
        # Si la IA propuso un código fuera del catálogo o rango inválido, rechazar de forma segura
        first_err = exc.errors()[0] if exc.errors() else {"msg": "Error de validación"}
        field = ".".join(str(p) for p in first_err.get("loc", []))
        msg = first_err.get("msg", "Contrato JSON incumplido")
        transcript_safe = str(parsed.get("transcripcion") or fallback_transcript or "")[:300]
        return ProviderResult(
            valido=False,
            transcripcion=transcript_safe,
            codigo=None,
            duracion_ms=0,
            proveedor=provider_name,
            modelo=model_name,
            motivo_rechazo=f"Propuesta rechazada por validación estricta ({field or 'json'}): {msg}",
        )

    approved, rejection_reason = apply_safety_guards(proposal)
    if not approved:
        return ProviderResult(
            valido=False,
            transcripcion=proposal.transcripcion,
            codigo=None,
            duracion_ms=0,
            proveedor=provider_name,
            modelo=model_name,
            motivo_rechazo=rejection_reason,
        )

    return ProviderResult(
        valido=True,
        transcripcion=proposal.transcripcion,
        codigo=proposal.codigo,
        duracion_ms=proposal.duracion_ms,
        proveedor=provider_name,
        modelo=model_name,
        motivo_rechazo=None,
    )


def _is_quota_error(exc: Exception) -> bool:
    """Detecta errores HTTP 429 / cuota agotada en ambos SDKs."""
    status_code = getattr(exc, "status_code", None) or getattr(exc, "code", None)
    if status_code == 429:
        return True
    text = str(exc).lower()
    return (
        "429" in text
        or "resource_exhausted" in text
        or "rate limit" in text
        or "quota" in text
        or "too many requests" in text
    )


class VoiceAIProvider(ABC):
    """Interfaz común para proveedores intercambiables de interpretación de voz."""

    name: Literal["gemini", "groq"]

    @abstractmethod
    def is_configured(self) -> bool:
        """Indica si el proveedor tiene clave configurada en entorno."""

    @abstractmethod
    def get_model_summary(self) -> str:
        """Devuelve el nombre del modelo activo."""

    @abstractmethod
    def interpret_audio(self, audio_bytes: bytes, mime_type: str) -> ProviderResult:
        """Interpreta audio directamente y devuelve una propuesta validada."""

    @abstractmethod
    def interpret_text(self, text: str) -> ProviderResult:
        """Interpreta una frase de texto de prueba (fallback sin micrófono)."""


class GeminiVoiceProvider(VoiceAIProvider):
    """Adaptador multimodal de Google Gemini usando el SDK oficial `google-genai`."""

    name: Literal["gemini", "groq"] = "gemini"

    def __init__(self) -> None:
        self.api_key = os.getenv("GEMINI_API_KEY", "").strip()
        self.model = os.getenv("GEMINI_MODEL", "gemini-2.5-flash").strip() or "gemini-2.5-flash"

    def is_configured(self) -> bool:
        return bool(self.api_key) and not self.api_key.startswith("REEMPLAZA_")

    def get_model_summary(self) -> str:
        return self.model

    def _create_client(self):
        if not self.is_configured():
            raise ProviderConfigError(
                "GEMINI_API_KEY no está configurada en el servidor (.env)."
            )
        from google import genai  # Importación diferida para desacoplar pruebas

        return genai.Client(api_key=self.api_key)

    def interpret_audio(self, audio_bytes: bytes, mime_type: str) -> ProviderResult:
        from google.genai import types

        client = self._create_client()
        try:
            response = client.models.generate_content(
                model=self.model,
                contents=[
                    SYSTEM_INSTRUCTION,
                    types.Part.from_bytes(data=audio_bytes, mime_type=mime_type),
                ],
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    temperature=0.0,
                ),
            )
        except Exception as exc:
            if _is_quota_error(exc):
                raise ProviderQuotaExceededError(
                    "Cuota gratuita de Gemini agotada (HTTP 429). No se activará facturación; intenta más tarde o cambia de proveedor."
                ) from exc
            raise ProviderResponseError(f"Error al consultar Gemini: {exc}") from exc

        return parse_and_validate_ai_json(
            raw_text=getattr(response, "text", "") or "",
            provider_name="gemini",
            model_name=self.model,
        )

    def interpret_text(self, text: str) -> ProviderResult:
        from google.genai import types

        client = self._create_client()
        try:
            response = client.models.generate_content(
                model=self.model,
                contents=[
                    SYSTEM_INSTRUCTION,
                    f"Instrucción del usuario (texto de prueba): {text}",
                ],
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    temperature=0.0,
                ),
            )
        except Exception as exc:
            if _is_quota_error(exc):
                raise ProviderQuotaExceededError(
                    "Cuota gratuita de Gemini agotada (HTTP 429). No se activará facturación."
                ) from exc
            raise ProviderResponseError(f"Error al consultar Gemini: {exc}") from exc

        return parse_and_validate_ai_json(
            raw_text=getattr(response, "text", "") or "",
            provider_name="gemini",
            model_name=self.model,
            fallback_transcript=text,
        )


class GroqVoiceProvider(VoiceAIProvider):
    """Adaptador en 2 etapas de Groq: Whisper STT + LLM Chat con salida JSON."""

    name: Literal["gemini", "groq"] = "groq"

    def __init__(self) -> None:
        self.api_key = os.getenv("GROQ_API_KEY", "").strip()
        self.stt_model = (
            os.getenv("GROQ_STT_MODEL", "whisper-large-v3-turbo").strip()
            or "whisper-large-v3-turbo"
        )
        self.chat_model = (
            os.getenv("GROQ_CHAT_MODEL", "llama-3.3-70b-versatile").strip()
            or "llama-3.3-70b-versatile"
        )

    def is_configured(self) -> bool:
        return bool(self.api_key) and not self.api_key.startswith("REEMPLAZA_")

    def get_model_summary(self) -> str:
        return f"{self.stt_model} + {self.chat_model}"

    def _create_client(self):
        if not self.is_configured():
            raise ProviderConfigError(
                "GROQ_API_KEY no está configurada en el servidor (.env)."
            )
        from groq import Groq  # Importación diferida

        return Groq(api_key=self.api_key)

    def interpret_audio(self, audio_bytes: bytes, mime_type: str) -> ProviderResult:
        client = self._create_client()
        ext = _MIME_TO_EXTENSION.get(mime_type, "webm")
        safe_filename = f"comando.{ext}"

        try:
            transcription = client.audio.transcriptions.create(
                file=(safe_filename, audio_bytes),
                model=self.stt_model,
                language="es",
                response_format="json",
            )
        except Exception as exc:
            if _is_quota_error(exc):
                raise ProviderQuotaExceededError(
                    "Cuota gratuita de Groq Whisper agotada (HTTP 429). No se activará plan Developer."
                ) from exc
            raise ProviderResponseError(f"Error en transcripción Groq Whisper: {exc}") from exc

        transcript_text = (getattr(transcription, "text", "") or "").strip()
        if not transcript_text:
            return ProviderResult(
                valido=False,
                transcripcion="",
                codigo=None,
                duracion_ms=0,
                proveedor="groq",
                modelo=self.get_model_summary(),
                motivo_rechazo="Silencio o audio sin voz reconocible por Whisper.",
            )

        return self._interpret_transcript(client, transcript_text)

    def interpret_text(self, text: str) -> ProviderResult:
        client = self._create_client()
        return self._interpret_transcript(client, text)

    def _interpret_transcript(self, client, transcript_text: str) -> ProviderResult:
        try:
            completion = client.chat.completions.create(
                model=self.chat_model,
                messages=[
                    {"role": "system", "content": SYSTEM_INSTRUCTION},
                    {"role": "user", "content": transcript_text},
                ],
                response_format={"type": "json_object"},
                temperature=0.0,
            )
        except Exception as exc:
            if _is_quota_error(exc):
                raise ProviderQuotaExceededError(
                    "Cuota gratuita de Groq Chat agotada (HTTP 429). No se activará plan Developer."
                ) from exc
            raise ProviderResponseError(f"Error en interpretación Groq Chat: {exc}") from exc

        raw_content = ""
        if getattr(completion, "choices", None):
            raw_content = getattr(completion.choices[0].message, "content", "") or ""

        return parse_and_validate_ai_json(
            raw_text=raw_content,
            provider_name="groq",
            model_name=self.get_model_summary(),
            fallback_transcript=transcript_text,
        )


def get_provider(provider_name: str) -> VoiceAIProvider:
    """Factory de proveedores IA soportados."""
    normalized = (provider_name or "gemini").strip().lower()
    if normalized == "gemini":
        return GeminiVoiceProvider()
    if normalized == "groq":
        return GroqVoiceProvider()
    raise ProviderConfigError(
        f"Proveedor IA no soportado: '{provider_name}'. Usa 'gemini' o 'groq'."
    )


def enrich_with_catalog(result: ProviderResult) -> dict[str, object]:
    """Asocia el código simbólico validado con los metadatos reales del catálogo RDS."""
    entry = CATALOG_BY_CODE.get(result.codigo) if (result.valido and result.codigo) else None
    return {
        "codigo_numerico": entry["codigo_numerico"] if entry else None,
        "id_comando": entry["id_comando"] if entry else None,
        "nombre_comando": entry["nombre"] if entry else None,
    }
