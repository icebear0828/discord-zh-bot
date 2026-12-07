from __future__ import annotations

import io
import json
import os
import platform
import re
import signal
import sys
import time
import wave
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import numpy as np

SAMPLE_RATE = 16000
MAX_BODY_BYTES = 10 * 1024 * 1024  # 10 MiB hard guard
MODEL_LABEL = "sense-voice-small-int8"
DEFAULT_MODEL_NAME = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"

_SPECIAL_TOKEN_RE = re.compile(r"<\|[^|]*\|>")


def strip_special_tokens(text: str) -> str:
    return _SPECIAL_TOKEN_RE.sub("", text).strip()


def _clean_tag(raw: Any) -> str:
    if not isinstance(raw, str):
        return ""
    cleaned = raw.strip()
    if cleaned.startswith("<|") and cleaned.endswith("|>"):
        cleaned = cleaned[2:-2].strip()
    return cleaned


def decode_audio_payload(payload: bytes, content_type: str = "") -> tuple[np.ndarray, float]:
    """Decode raw 16kHz mono s16le PCM or RIFF 16-bit PCM WAV into float32 [-1, 1] samples."""
    if not payload:
        raise ValueError("empty audio payload")

    ct_lower = content_type.lower()
    is_wav = (
        "audio/wav" in ct_lower
        or "audio/x-wav" in ct_lower
        or (len(payload) >= 12 and payload[:4] == b"RIFF" and payload[8:12] == b"WAVE")
    )

    if is_wav:
        try:
            with wave.open(io.BytesIO(payload), "rb") as wf:
                sampwidth = wf.getsampwidth()
                nchannels = wf.getnchannels()
                framerate = wf.getframerate()
                nframes = wf.getnframes()
                frames = wf.readframes(nframes)
        except wave.Error as exc:
            raise ValueError(f"invalid WAV payload: {exc}") from exc

        if sampwidth != 2:
            raise ValueError(f"unsupported WAV sample width: {sampwidth * 8}-bit (expected 16-bit)")
        if nchannels not in (1, 2):
            raise ValueError(f"unsupported WAV channel count: {nchannels} (expected 1 or 2)")
        if nframes <= 0 or not frames:
            raise ValueError("empty WAV audio frames")

        pcm_i16 = np.frombuffer(frames, dtype="<i2")
        samples = pcm_i16.astype(np.float32) / 32768.0
        if nchannels == 2:
            samples = samples.reshape(-1, 2).mean(axis=1, dtype=np.float32)

        if framerate != SAMPLE_RATE:
            if framerate <= 0:
                raise ValueError(f"invalid WAV sample rate: {framerate}")
            target_len = max(1, int(round(len(samples) * SAMPLE_RATE / framerate)))
            x_old = np.linspace(0.0, 1.0, num=len(samples), endpoint=False)
            x_new = np.linspace(0.0, 1.0, num=target_len, endpoint=False)
            samples = np.interp(x_new, x_old, samples).astype(np.float32)
    else:
        if len(payload) < 2 or len(payload) % 2 != 0:
            raise ValueError("invalid 16-bit PCM byte length (must be non-empty even bytes)")
        samples = np.frombuffer(payload, dtype="<i2").astype(np.float32) / 32768.0

    if samples.size == 0:
        raise ValueError("empty audio samples")

    duration_sec = round(float(samples.size) / float(SAMPLE_RATE), 4)
    return samples, duration_sec


def transcribe_samples(
    recognizer: Any,
    samples: np.ndarray,
    duration_sec: float,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    stream = recognizer.create_stream()
    stream.accept_waveform(SAMPLE_RATE, samples)
    recognizer.decode_stream(stream)
    inference_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    result = stream.result
    raw_text = str(getattr(result, "text", "") or "")
    clean_text = strip_special_tokens(raw_text)
    language = _clean_tag(getattr(result, "lang", ""))
    emotion = _clean_tag(getattr(result, "emotion", ""))
    event = _clean_tag(getattr(result, "event", ""))

    return {
        "ok": True,
        "text": clean_text,
        "language": language,
        "emotion": emotion,
        "event": event,
        "durationSec": duration_sec,
        "inferenceMs": inference_ms,
    }


def create_server(
    host: str,
    port: int,
    recognizer: Any,
    max_body_bytes: int = MAX_BODY_BYTES,
) -> ThreadingHTTPServer:
    class SttRequestHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:
            # Keep logs quiet unless explicitly enabled via STT_ACCESS_LOG=1
            if os.environ.get("STT_ACCESS_LOG") == "1":
                super().log_message(format, *args)

        def _send_json(
            self,
            status: HTTPStatus | int,
            payload: dict[str, Any],
            *,
            close_connection: bool = False,
        ) -> None:
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(int(status))
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            if close_connection:
                self.close_connection = True
                self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            if parsed.path == "/health":
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "model": MODEL_LABEL,
                        "sampleRate": SAMPLE_RATE,
                    },
                )
                return
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "not found"})

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            if parsed.path != "/transcribe":
                self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "not found"})
                return

            length_header = self.headers.get("Content-Length")
            if length_header is None:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"ok": False, "error": "missing Content-Length header"},
                    close_connection=True,
                )
                return

            try:
                content_length = int(length_header)
            except ValueError:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"ok": False, "error": "invalid Content-Length header"},
                    close_connection=True,
                )
                return

            if content_length <= 0:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"ok": False, "error": "empty audio payload"},
                )
                return

            if content_length > max_body_bytes:
                self._send_json(
                    HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                    {
                        "ok": False,
                        "error": f"payload too large ({content_length} > {max_body_bytes} bytes)",
                    },
                    close_connection=True,
                )
                return

            body = self.rfile.read(content_length)
            if not body:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"ok": False, "error": "empty audio payload"},
                )
                return

            content_type = self.headers.get("Content-Type", "")
            try:
                samples, duration_sec = decode_audio_payload(body, content_type)
            except ValueError as exc:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"ok": False, "error": str(exc)},
                )
                return

            try:
                result_payload = transcribe_samples(recognizer, samples, duration_sec)
            except Exception as exc:  # noqa: BLE001
                self._send_json(
                    HTTPStatus.INTERNAL_SERVER_ERROR,
                    {"ok": False, "error": f"inference failed: {exc}"},
                )
                return

            self._send_json(HTTPStatus.OK, result_payload)

    class ReusableThreadingHTTPServer(ThreadingHTTPServer):
        allow_reuse_address = True
        daemon_threads = True

    return ReusableThreadingHTTPServer((host, port), SttRequestHandler)


def resolve_default_model_dir() -> Path:
    env_dir = os.environ.get("STT_MODEL_DIR", "").strip()
    if env_dir:
        return Path(env_dir).expanduser()
    if platform.system() == "Darwin":
        return Path.home() / ".cache" / "zh-stt" / "models" / DEFAULT_MODEL_NAME
    return Path("/opt/zh-stt/models") / DEFAULT_MODEL_NAME


def load_sense_voice_recognizer(
    model_dir: Path,
    num_threads: int = 4,
    language: str = "auto",
    use_itn: bool = True,
) -> Any:
    import sherpa_onnx  # local import so unit tests do not require model weights

    model_file = model_dir / "model.int8.onnx"
    tokens_file = model_dir / "tokens.txt"
    if not model_file.is_file():
        raise FileNotFoundError(f"SenseVoice int8 model file not found: {model_file}")
    if not tokens_file.is_file():
        raise FileNotFoundError(f"SenseVoice tokens file not found: {tokens_file}")

    return sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=str(model_file),
        tokens=str(tokens_file),
        num_threads=num_threads,
        sample_rate=SAMPLE_RATE,
        use_itn=use_itn,
        language=language,
        provider="cpu",
    )


def main() -> None:
    host = os.environ.get("STT_HOST", "127.0.0.1").strip() or "127.0.0.1"
    port = int(os.environ.get("STT_PORT", "18765"))
    num_threads = int(os.environ.get("STT_NUM_THREADS", "4"))
    language = os.environ.get("STT_LANGUAGE", "auto").strip() or "auto"
    use_itn = os.environ.get("STT_USE_ITN", "true").strip().lower() not in ("0", "false", "no")
    model_dir = resolve_default_model_dir()

    t0 = time.perf_counter()
    recognizer = load_sense_voice_recognizer(
        model_dir=model_dir,
        num_threads=num_threads,
        language=language,
        use_itn=use_itn,
    )
    load_ms = round((time.perf_counter() - t0) * 1000.0, 1)
    httpd = create_server(host, port, recognizer, max_body_bytes=MAX_BODY_BYTES)

    def _shutdown_handler(signum: int, _frame: Any) -> None:
        print(f"[zh-stt] received signal {signum}, shutting down...", flush=True)
        # Shutdown from a helper thread so serve_forever() unblocks cleanly
        import threading

        threading.Thread(target=httpd.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _shutdown_handler)
    signal.signal(signal.SIGINT, _shutdown_handler)

    print(
        f"[zh-stt] listening on http://{host}:{port} model={MODEL_LABEL} "
        f"threads={num_threads} loadMs={load_ms}",
        flush=True,
    )
    try:
        httpd.serve_forever()
    finally:
        httpd.server_close()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        print(f"[zh-stt] fatal startup error: {exc}", file=sys.stderr, flush=True)
        sys.exit(1)
