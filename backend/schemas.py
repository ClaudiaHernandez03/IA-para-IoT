"""
Esquemas Pydantic estrictos y catálogo oficial de comandos de la Excavadora IoT CAT-320.

La IA únicamente propone una intención; este módulo valida tipos, catálogo real,
rango de duración simulada y reglas de seguridad independientemente del modelo.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

# Catálogo real verificado contra GET /api/vehiculos/1/comandos (RDS MySQL)
CATALOG_BY_CODE: dict[str, dict[str, object]] = {
    "AVANZAR": {
        "codigo": "AVANZAR",
        "codigo_numerico": 1,
        "id_comando": 1,
        "nombre": "Avanzar",
        "tipo": "desplazamiento",
    },
    "RETROCEDER": {
        "codigo": "RETROCEDER",
        "codigo_numerico": 2,
        "id_comando": 2,
        "nombre": "Retroceder",
        "tipo": "desplazamiento",
    },
    "GIRAR_IZQUIERDA": {
        "codigo": "GIRAR_IZQUIERDA",
        "codigo_numerico": 3,
        "id_comando": 3,
        "nombre": "Girar izquierda",
        "tipo": "desplazamiento",
    },
    "GIRAR_DERECHA": {
        "codigo": "GIRAR_DERECHA",
        "codigo_numerico": 4,
        "id_comando": 4,
        "nombre": "Girar derecha",
        "tipo": "desplazamiento",
    },
    "MOVER_BRAZO_ARRIBA": {
        "codigo": "MOVER_BRAZO_ARRIBA",
        "codigo_numerico": 5,
        "id_comando": 5,
        "nombre": "Mover brazo arriba",
        "tipo": "mecanismo",
    },
    "MOVER_BRAZO_ABAJO": {
        "codigo": "MOVER_BRAZO_ABAJO",
        "codigo_numerico": 6,
        "id_comando": 6,
        "nombre": "Mover brazo abajo",
        "tipo": "mecanismo",
    },
    "GIRAR_TORRE_IZQUIERDA": {
        "codigo": "GIRAR_TORRE_IZQUIERDA",
        "codigo_numerico": 7,
        "id_comando": 7,
        "nombre": "Girar torre izquierda",
        "tipo": "mecanismo",
    },
    "GIRAR_TORRE_DERECHA": {
        "codigo": "GIRAR_TORRE_DERECHA",
        "codigo_numerico": 8,
        "id_comando": 8,
        "nombre": "Girar torre derecha",
        "tipo": "mecanismo",
    },
    "VELOCIDAD": {
        "codigo": "VELOCIDAD",
        "codigo_numerico": 9,
        "id_comando": 9,
        "nombre": "Velocidad",
        "tipo": "auxiliar",
    },
    "LUZ": {
        "codigo": "LUZ",
        "codigo_numerico": 10,
        "id_comando": 10,
        "nombre": "Luz",
        "tipo": "mecanismo",
    },
    "SONIDO": {
        "codigo": "SONIDO",
        "codigo_numerico": 11,
        "id_comando": 11,
        "nombre": "Sonido",
        "tipo": "mecanismo",
    },
    "DEMO": {
        "codigo": "DEMO",
        "codigo_numerico": 12,
        "id_comando": 12,
        "nombre": "Demo",
        "tipo": "secuencia",
    },
    "DETENER": {
        "codigo": "DETENER",
        "codigo_numerico": 0,
        "id_comando": 13,
        "nombre": "Detener",
        "tipo": "seguridad",
    },
}

ALLOWED_CODES: frozenset[str] = frozenset(CATALOG_BY_CODE.keys())
MIN_DURATION_MS = 500
MAX_DURATION_MS = 1000

# Patrones de seguridad independientes del modelo IA
_FORBIDDEN_PAYLOAD_RE = re.compile(
    r"(https?://|/api/|select\s+|drop\s+|delete\s+|insert\s+|update\s+|<script|javascript:|--|;)",
    re.IGNORECASE,
)

_NEGATION_RE = re.compile(
    r"\b(no\s+(avances|avanzar|retrocedas|retroceder|gires|girar|subas|subir|levantes|levantar|"
    r"bajes|bajar|muevas|mover|enciendas|encender|prendas|prender|actives|activar|toques|tocar|"
    r"hagas|hacer)|mejor\s+no|nunca|olvida(lo)?|cancel(a|ar)|espera\s+no)\b",
    re.IGNORECASE,
)

_MULTI_ORDER_RE = re.compile(
    r"\b(y\s+luego|y\s+despues|y\s+tambien|despues\s+de\s+eso|primero\s+.+\s+luego|luego\s+(gira|avanza|retrocede|sube|baja|deten|enciende|apaga))\b",
    re.IGNORECASE,
)


def normalize_text(text: str) -> str:
    """Normaliza espacios y remueve acentos para reglas deterministas de seguridad."""
    cleaned = " ".join((text or "").strip().split())
    decomposed = unicodedata.normalize("NFD", cleaned)
    return "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")


class RawAIProposal(BaseModel):
    """Contrato JSON estricto que deben devolver Gemini y Groq."""

    model_config = ConfigDict(extra="forbid", strict=True)

    valido: bool
    transcripcion: str = Field(max_length=300)
    codigo: Optional[str] = Field(default=None, max_length=40)
    duracion_ms: int = Field(ge=0, le=5000)

    @field_validator("transcripcion")
    @classmethod
    def sanitize_transcription(cls, value: str) -> str:
        cleaned = " ".join(value.strip().split())
        return cleaned[:300]

    @field_validator("codigo")
    @classmethod
    def validate_code(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        normalized = value.strip().upper()
        if not normalized:
            return None
        if _FORBIDDEN_PAYLOAD_RE.search(normalized):
            raise ValueError("El código contiene patrones prohibidos.")
        if normalized not in ALLOWED_CODES:
            raise ValueError(f"Código no autorizado por el catálogo: {normalized}")
        return normalized

    @model_validator(mode="after")
    def enforce_business_rules(self) -> "RawAIProposal":
        if not self.valido:
            self.codigo = None
            self.duracion_ms = 0
            return self

        if self.codigo is None:
            raise ValueError("Una propuesta válida debe incluir un código autorizado.")

        if self.codigo == "DETENER":
            self.duracion_ms = 0
            return self

        if not (MIN_DURATION_MS <= self.duracion_ms <= MAX_DURATION_MS):
            raise ValueError(
                f"duracion_ms debe estar entre {MIN_DURATION_MS} y {MAX_DURATION_MS} ms."
            )

        return self


class VoiceInterpretResponse(BaseModel):
    """Respuesta pública del servicio auxiliar POST /voice/interpret."""

    valido: bool
    transcripcion: str
    codigo: Optional[str] = None
    duracion_ms: int = 0
    codigo_numerico: Optional[int] = None
    id_comando: Optional[int] = None
    nombre_comando: Optional[str] = None
    proveedor: Literal["gemini", "groq"]
    modelo: str
    origen_entrada: Literal["audio", "texto_prueba"] = "audio"
    motivo_rechazo: Optional[str] = None
    latencia_ms: int = Field(ge=0)


class VoiceHealthResponse(BaseModel):
    """Diagnóstico del servicio auxiliar sin exponer claves ni secretos."""

    status: Literal["ok"]
    service: str
    providers: dict[str, dict[str, object]]
    limits: dict[str, int]
    auth_required: bool


def apply_safety_guards(proposal: RawAIProposal) -> tuple[bool, Optional[str]]:
    """
    Aplica filtros deterministas independientes del modelo IA.
    Devuelve (aprobado, motivo_rechazo).
    """
    if not proposal.valido:
        return False, "Instrucción rechazada por el modelo por ambigüedad, negación o fuera de catálogo."

    if not proposal.transcripcion:
        return False, "No se detectó voz o transcripción útil."

    if _FORBIDDEN_PAYLOAD_RE.search(proposal.transcripcion):
        return False, "Contenido rechazado por contener patrones prohibidos (rutas, SQL o código)."

    norm = normalize_text(proposal.transcripcion)

    if _NEGATION_RE.search(norm):
        return False, "Orden negada detectada; ningún movimiento fue propuesto."

    if _MULTI_ORDER_RE.search(norm):
        return False, "Se detectaron múltiples órdenes en una sola frase; indique solo una."

    if proposal.codigo not in ALLOWED_CODES:
        return False, "El código propuesto no pertenece al catálogo autorizado."

    return True, None
