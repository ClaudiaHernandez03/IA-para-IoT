"""
Pruebas unitarias y funcionales del servicio auxiliar FastAPI (Práctica 5.3).
Valida Pydantic estricto, guardas de seguridad, adaptadores y límites HTTP sin
requerir claves reales ni consumir cuotas de Gemini/Groq.
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest.mock import patch

BACKEND_DIR = Path(__file__).resolve().parent.parent / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import httpx  # noqa: E402

import main  # noqa: E402
from providers import (  # noqa: E402
    ProviderQuotaExceededError,
    ProviderResult,
    parse_and_validate_ai_json,
)
from schemas import CATALOG_BY_CODE  # noqa: E402


class TestAIJsonValidation(unittest.TestCase):
    """Pruebas de validación estricta del contrato JSON (requisito 11.2)."""

    def test_accepts_all_catalog_codes(self) -> None:
        for code, meta in CATALOG_BY_CODE.items():
            duration = 0 if code == "DETENER" else 700
            raw = (
                f'{{"valido": true, "transcripcion": "{meta["nombre"]}", '
                f'"codigo": "{code}", "duracion_ms": {duration}}}'
            )
            res = parse_and_validate_ai_json(raw, "gemini", "gemini-2.5-flash")
            self.assertTrue(res.valido, f"Debió aceptar {code}: {res.motivo_rechazo}")
            self.assertEqual(res.codigo, code)

    def test_rejects_unknown_code(self) -> None:
        raw = '{"valido": true, "transcripcion": "salta", "codigo": "SALTAR", "duracion_ms": 600}'
        res = parse_and_validate_ai_json(raw, "gemini", "gemini-2.5-flash")
        self.assertFalse(res.valido)
        self.assertIsNone(res.codigo)

    def test_rejects_out_of_range_duration(self) -> None:
        for bad_dur in (-50, 0, 200, 1500):
            raw = f'{{"valido": true, "transcripcion": "avanza", "codigo": "AVANZAR", "duracion_ms": {bad_dur}}}'
            res = parse_and_validate_ai_json(raw, "groq", "llama-3.3-70b-versatile")
            self.assertFalse(res.valido, f"Debió rechazar duracion_ms={bad_dur}")

    def test_rejects_negation_and_multi_order(self) -> None:
        neg = '{"valido": true, "transcripcion": "no avances por favor", "codigo": "AVANZAR", "duracion_ms": 600}'
        self.assertFalse(parse_and_validate_ai_json(neg, "gemini", "test").valido)

        multi = (
            '{"valido": true, "transcripcion": "avanza y luego gira a la derecha", '
            '"codigo": "AVANZAR", "duracion_ms": 600}'
        )
        self.assertFalse(parse_and_validate_ai_json(multi, "gemini", "test").valido)

    def test_rejects_sql_and_routes(self) -> None:
        sql = '{"valido": true, "transcripcion": "SELECT * FROM usuarios;", "codigo": "AVANZAR", "duracion_ms": 600}'
        self.assertFalse(parse_and_validate_ai_json(sql, "gemini", "test").valido)


class TestVoiceInterpretEndpoint(unittest.IsolatedAsyncioTestCase):
    """Pruebas del endpoint POST /voice/interpret mediante ASGI AsyncClient."""

    async def asyncSetUp(self) -> None:
        main.rate_limiter.reset()
        self.transport = httpx.ASGITransport(app=main.app)
        self.client = httpx.AsyncClient(transport=self.transport, base_url="http://testserver")

    async def asyncTearDown(self) -> None:
        await self.client.aclose()

    async def test_health_endpoint_does_not_leak_secrets(self) -> None:
        resp = await self.client.get("/voice/health")
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["status"], "ok")
        self.assertIn("gemini", body["providers"])
        self.assertIn("groq", body["providers"])
        self.assertNotIn("GEMINI_API_KEY", resp.text)
        self.assertNotIn("GROQ_API_KEY", resp.text)

    async def test_rejects_invalid_mime(self) -> None:
        resp = await self.client.post(
            "/voice/interpret",
            data={"provider": "gemini"},
            files={"audio": ("evil.exe", b"MZ1234", "application/octet-stream")},
        )
        self.assertEqual(resp.status_code, 415)

    async def test_rejects_oversized_audio(self) -> None:
        big_bytes = b"0" * (2 * 1024 * 1024 + 10)
        resp = await self.client.post(
            "/voice/interpret",
            data={"provider": "gemini"},
            files={"audio": ("grande.webm", big_bytes, "audio/webm")},
        )
        self.assertEqual(resp.status_code, 413)

    async def test_rejects_excessive_duration(self) -> None:
        resp = await self.client.post(
            "/voice/interpret",
            data={"provider": "gemini", "duracion_audio_ms": "12000"},
            files={"audio": ("largo.webm", b"fake-audio", "audio/webm")},
        )
        self.assertEqual(resp.status_code, 400)

    async def test_returns_validated_proposal_with_catalog_metadata(self) -> None:
        fake_result = ProviderResult(
            valido=True,
            transcripcion="levanta el brazo",
            codigo="MOVER_BRAZO_ARRIBA",
            duracion_ms=600,
            proveedor="gemini",
            modelo="gemini-2.5-flash",
            motivo_rechazo=None,
        )

        class FakeProvider:
            def interpret_audio(self, audio_bytes: bytes, mime_type: str) -> ProviderResult:
                return fake_result

        with patch.object(main, "get_provider", return_value=FakeProvider()):
            resp = await self.client.post(
                "/voice/interpret",
                data={"provider": "gemini", "duracion_audio_ms": "1500"},
                files={"audio": ("cmd.webm", b"fake-webm-bytes", "audio/webm")},
            )

        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertTrue(body["valido"])
        self.assertEqual(body["codigo"], "MOVER_BRAZO_ARRIBA")
        self.assertEqual(body["codigo_numerico"], 5)
        self.assertEqual(body["id_comando"], 5)
        self.assertEqual(body["duracion_ms"], 600)

    async def test_handles_provider_429_gracefully(self) -> None:
        class QuotaProvider:
            def interpret_text(self, text: str) -> ProviderResult:
                raise ProviderQuotaExceededError("Cuota gratuita agotada")

        with patch.object(main, "get_provider", return_value=QuotaProvider()):
            resp = await self.client.post(
                "/voice/interpret",
                data={"provider": "groq", "texto_prueba": "avanza"},
            )

        self.assertEqual(resp.status_code, 429)
        self.assertIn("Cuota", resp.json()["detail"])


if __name__ == "__main__":
    unittest.main()
