from __future__ import annotations

import http.client
import io
import json
import socket
import threading
import urllib.error
import urllib.request
import wave
from dataclasses import dataclass
from typing import Any

import numpy as np
import pytest

from server import (
    MAX_BODY_BYTES,
    SAMPLE_RATE,
    create_server,
    decode_audio_payload,
    strip_special_tokens,
)


@dataclass
class FakeResult:
    text: str
    lang: str = "<|zh|>"
    emotion: str = "<|NEUTRAL|>"
    event: str = "<|Speech|>"


class FakeStream:
    def __init__(self, result: FakeResult) -> None:
        self.result = result
        self.sample_rate: int | None = None
        self.samples: np.ndarray | None = None

    def accept_waveform(self, sample_rate: int, samples: np.ndarray) -> None:
        self.sample_rate = sample_rate
        self.samples = samples


class FakeRecognizer:
    def __init__(self, result: FakeResult | None = None) -> None:
        self.next_result = result or FakeResult(
            text="<|zh|><|NEUTRAL|><|Speech|><|withitn|>今天晚上吃什么。"
        )
        self.last_stream: FakeStream | None = None

    def create_stream(self) -> FakeStream:
        stream = FakeStream(self.next_result)
        self.last_stream = stream
        return stream

    def decode_stream(self, stream: FakeStream) -> None:
        assert stream.sample_rate == SAMPLE_RATE
        assert stream.samples is not None


def make_pcm16_bytes(num_samples: int = 16000) -> bytes:
    t = np.linspace(0, num_samples / SAMPLE_RATE, num_samples, endpoint=False)
    wave_i16 = (np.sin(2 * np.pi * 440.0 * t) * 12000).astype("<i2")
    return wave_i16.tobytes()


def make_wav_bytes(pcm_bytes: bytes, channels: int = 1, sample_rate: int = SAMPLE_RATE) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_bytes)
    return buf.getvalue()


@pytest.fixture
def stt_server() -> tuple[str, FakeRecognizer]:
    recognizer = FakeRecognizer()
    httpd = create_server("127.0.0.1", 0, recognizer, max_body_bytes=MAX_BODY_BYTES)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{port}", recognizer
    finally:
        httpd.shutdown()
        httpd.server_close()
        thread.join(timeout=2)


def http_request(
    url: str,
    method: str = "GET",
    data: bytes | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, Any]]:
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        return err.code, json.loads(err.read().decode("utf-8"))


def test_strip_special_tokens() -> None:
    assert strip_special_tokens("<|zh|><|NEUTRAL|><|Speech|>你好世界。") == "你好世界。"
    assert strip_special_tokens("  <|en|>Hello world!  ") == "Hello world!"
    assert strip_special_tokens("<|BGM|>") == ""


def test_health_returns_200_json(stt_server: tuple[str, FakeRecognizer]) -> None:
    base_url, _ = stt_server
    status, body = http_request(f"{base_url}/health")
    assert status == 200
    assert body == {
        "ok": True,
        "model": "sense-voice-small-int8",
        "sampleRate": 16000,
    }


def test_transcribe_raw_pcm16k_and_strips_tags(stt_server: tuple[str, FakeRecognizer]) -> None:
    base_url, recognizer = stt_server
    pcm = make_pcm16_bytes(16000)
    status, body = http_request(
        f"{base_url}/transcribe?language=auto&use_itn=1",
        method="POST",
        data=pcm,
        headers={"Content-Type": "audio/pcm"},
    )
    assert status == 200
    assert body["ok"] is True
    assert body["text"] == "今天晚上吃什么。"
    assert body["language"] == "zh"
    assert body["emotion"] == "NEUTRAL"
    assert body["event"] == "Speech"
    assert body["durationSec"] == pytest.approx(1.0, abs=0.01)
    assert isinstance(body["inferenceMs"], float)
    assert recognizer.last_stream is not None
    assert recognizer.last_stream.samples is not None
    assert recognizer.last_stream.samples.dtype == np.float32
    assert len(recognizer.last_stream.samples) == 16000


def test_transcribe_riff_wav_mono_and_stereo(stt_server: tuple[str, FakeRecognizer]) -> None:
    base_url, recognizer = stt_server
    pcm = make_pcm16_bytes(8000)
    wav_data = make_wav_bytes(pcm, channels=1, sample_rate=16000)

    status, body = http_request(
        f"{base_url}/transcribe",
        method="POST",
        data=wav_data,
        headers={"Content-Type": "audio/wav"},
    )
    assert status == 200
    assert body["ok"] is True
    assert body["durationSec"] == pytest.approx(0.5, abs=0.01)
    assert recognizer.last_stream is not None
    assert recognizer.last_stream.samples is not None
    assert len(recognizer.last_stream.samples) == 8000

    # Stereo WAV downmixes to mono cleanly
    stereo_pcm = np.column_stack(
        [np.frombuffer(pcm, dtype="<i2"), np.frombuffer(pcm, dtype="<i2")]
    ).tobytes()
    stereo_wav = make_wav_bytes(stereo_pcm, channels=2, sample_rate=16000)
    samples, dur = decode_audio_payload(stereo_wav, "audio/wav")
    assert len(samples) == 8000
    assert dur == pytest.approx(0.5, abs=0.01)


def test_transcribe_rejects_empty_audio_with_400(stt_server: tuple[str, FakeRecognizer]) -> None:
    base_url, _ = stt_server
    status, body = http_request(
        f"{base_url}/transcribe",
        method="POST",
        data=b"",
        headers={"Content-Type": "audio/pcm"},
    )
    assert status == 400
    assert body["ok"] is False
    assert "empty" in body["error"].lower()


def test_transcribe_rejects_payload_over_10mb_with_413() -> None:
    recognizer = FakeRecognizer()
    # Verify default MAX_BODY_BYTES is strictly 10 MiB
    assert MAX_BODY_BYTES == 10 * 1024 * 1024

    # Use a small cap in the test server so we verify HTTP 413 cleanly without allocating >10 MiB twice
    small_limit = 4096
    httpd = create_server("127.0.0.1", 0, recognizer, max_body_bytes=small_limit)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        oversized = b"\x00" * (small_limit + 2)
        status, body = http_request(
            f"http://127.0.0.1:{port}/transcribe",
            method="POST",
            data=oversized,
            headers={"Content-Type": "audio/pcm"},
        )
        assert status == 413
        assert body["ok"] is False
        assert "large" in body["error"].lower()
    finally:
        httpd.shutdown()
        httpd.server_close()
        thread.join(timeout=2)


def test_transcribe_rejects_odd_byte_pcm_and_unknown_route(
    stt_server: tuple[str, FakeRecognizer],
) -> None:
    base_url, _ = stt_server
    status, body = http_request(
        f"{base_url}/transcribe",
        method="POST",
        data=b"\x01\x02\x03",
        headers={"Content-Type": "audio/pcm"},
    )
    assert status == 400
    assert body["ok"] is False

    status_404, body_404 = http_request(f"{base_url}/unknown")
    assert status_404 == 404
    assert body_404["ok"] is False


def test_transcribe_413_closes_http11_keepalive_connection() -> None:
    recognizer = FakeRecognizer()
    small_limit = 512
    httpd = create_server("127.0.0.1", 0, recognizer, max_body_bytes=small_limit)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        # Send HTTP/1.1 keep-alive POST with unread oversized body bytes
        with socket.create_connection(("127.0.0.1", port), timeout=5) as sock:
            raw_req = (
                b"POST /transcribe HTTP/1.1\r\n"
                b"Host: 127.0.0.1\r\n"
                b"Connection: keep-alive\r\n"
                b"Content-Type: audio/pcm\r\n"
                + f"Content-Length: {small_limit + 128}\r\n\r\n".encode("ascii")
                + (b"X" * (small_limit + 128))
            )
            sock.sendall(raw_req)
            sock.settimeout(2.0)
            chunks: list[bytes] = []
            while True:
                data = sock.recv(4096)
                if not data:
                    break
                chunks.append(data)
            raw_resp = b"".join(chunks)

        assert b"HTTP/1.1 413" in raw_resp
        assert b"Connection: close" in raw_resp
        # Must contain exactly ONE HTTP response (server closed socket instead of reparsing unread body)
        assert raw_resp.count(b"HTTP/1.1 ") == 1

        # Server remains healthy for subsequent connections
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        try:
            conn.request("GET", "/health")
            resp = conn.getresponse()
            assert resp.status == 200
            assert json.loads(resp.read().decode("utf-8"))["ok"] is True
        finally:
            conn.close()
    finally:
        httpd.shutdown()
        httpd.server_close()
        thread.join(timeout=2)
