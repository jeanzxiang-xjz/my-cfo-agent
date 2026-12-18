"""可插拔的语音识别（ASR）后端。

对外只暴露 ``transcribe_wav(wav_bytes) -> str`` 与 ``asr_status() -> dict``。
前端统一在浏览器内重采样编码为 16kHz / 16-bit / 单声道标准 PCM WAV 后上传，
服务端直接用标准库 ``wave`` 解出波形，无需安装 ``ffmpeg`` 或 ``libsndfile``。

- sherpa：默认后端。基于 ``sherpa-onnx`` + 阿里通义 ``SenseVoiceSmall (INT8)``，
  本机 CPU 离线推理、永久免费、语音不出服务器，针对 2C4G 服务器限制推理线程并自带 ITN 数字规整。
- api：OpenAI 兼容 ``/audio/transcriptions`` 接口（默认预置硅基流动免费 ``FunAudioLLM/SenseVoiceSmall``），
  零本机内存占用，填 Key 即用。
"""

from __future__ import annotations

import argparse
from array import array
import importlib.util
import io
import json
import math
import os
import re
import shutil
import tarfile
import threading
import urllib.error
import urllib.request
import uuid
import wave
from pathlib import Path
from typing import Any

try:
    from cfo_agent_poc.accounts import default_home
except ModuleNotFoundError:  # Supports direct execution from cfo_agent_poc.
    from accounts import default_home


PROJECT_DIR = Path(__file__).resolve().parent
PROVIDERS = ("sherpa", "api")

MAX_AUDIO_BYTES = 4 * 1024 * 1024  # 16kHz 16-bit 单声道约 120 秒，足够兜住 60 秒上限
MIN_DURATION_SECONDS = 0.25
MAX_DURATION_SECONDS = 65.0
SILENCE_RMS_FLOOR = 0.0006
SILENCE_PEAK_FLOOR = 0.004

DEFAULT_API_BASE_URL = "https://api.siliconflow.cn/v1"
DEFAULT_API_MODEL = "FunAudioLLM/SenseVoiceSmall"
DEFAULT_API_TIMEOUT_SECONDS = 15.0

MODEL_DIR_NAME = "sense-voice"
MIN_TOKENS_BYTES = 10_000
MIN_ONNX_BYTES = 50_000_000

# 国内阿里云优先走魔搭与 HF 国内镜像直拉 INT8 单文件（~228MB，跳过 900MB FP32 模型），失败再回退官方源。
DIRECT_MODEL_MIRRORS: tuple[tuple[str, str], ...] = (
    (
        "ModelScope",
        "https://www.modelscope.cn/models/mariolux/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/master",
    ),
    (
        "HF-Mirror",
        "https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main",
    ),
    (
        "HuggingFace",
        "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main",
    ),
)
GITHUB_ARCHIVE_URL = (
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
    "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2"
)

_SENSEVOICE_TAG_RE = re.compile(r"<\|[^|>]*\|>")


class ASRError(RuntimeError):
    """语音识别失败。消息直接展示给网页用户，保持简明人话。"""

    def __init__(self, message: str, *, code: str = "asr_failed", status: int = 422):
        super().__init__(message)
        self.code = code
        self.status = status


def provider_name() -> str:
    """读取 CFO_ASR_PROVIDER，未设置时默认 sherpa。写错直接报错，不悄悄换后端。"""
    configured = os.environ.get("CFO_ASR_PROVIDER", "").strip().lower() or "sherpa"
    if configured not in PROVIDERS:
        raise ASRError(
            f"未知的语音识别后端 {configured!r}，CFO_ASR_PROVIDER 只支持 {' / '.join(PROVIDERS)}。",
            code="invalid_provider",
            status=500,
        )
    return configured


def clean_transcript(text: str | None) -> str:
    """去掉 SenseVoice 可能附带的语种/情绪/事件标签，并收紧多余空白。"""
    cleaned = _SENSEVOICE_TAG_RE.sub("", str(text or ""))
    return " ".join(cleaned.split()).strip()


def parse_wav_pcm16(wav_bytes: bytes) -> tuple[Any, int]:
    """校验并解码 16-bit PCM WAV，返回 ``(float32_mono_samples, sample_rate)``。"""
    if not wav_bytes:
        raise ASRError("没有收到语音数据，请再录一次。", code="empty_audio", status=400)
    if len(wav_bytes) > MAX_AUDIO_BYTES:
        raise ASRError("录音文件过大，单条口述请控制在 60 秒以内。", code="audio_too_large", status=413)

    try:
        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            comptype = wf.getcomptype()
            channels = wf.getnchannels()
            sampwidth = wf.getsampwidth()
            sample_rate = wf.getframerate()
            nframes = wf.getnframes()
            if comptype != "NONE" or sampwidth != 2 or channels not in (1, 2):
                raise ASRError("不支持的音频编码格式，请使用 16-bit PCM WAV。", code="unsupported_wav", status=400)
            if not (8000 <= sample_rate <= 48000):
                raise ASRError(f"不支持的音频采样率：{sample_rate}Hz。", code="unsupported_sample_rate", status=400)
            raw_frames = wf.readframes(nframes)
    except ASRError:
        raise
    except Exception as exc:
        raise ASRError("音频格式无法解析，请刷新页面后重试。", code="invalid_wav", status=400) from exc

    frame_count = len(raw_frames) // (2 * channels)
    duration = frame_count / float(sample_rate) if sample_rate else 0.0
    if duration < MIN_DURATION_SECONDS:
        raise ASRError("说话时间太短了，请完整说出账单后再结束。", code="audio_too_short", status=400)
    if duration > MAX_DURATION_SECONDS:
        raise ASRError("单条口述最长 60 秒，请缩短后再试。", code="audio_too_long", status=400)

    try:
        import numpy as np

        pcm = np.frombuffer(raw_frames[: frame_count * 2 * channels], dtype="<i2").astype(np.float32) / 32768.0
        if channels == 2:
            pcm = pcm.reshape(-1, 2).mean(axis=1)
        rms = float(np.sqrt(np.mean(pcm * pcm))) if pcm.size else 0.0
        peak = float(np.max(np.abs(pcm))) if pcm.size else 0.0
        samples: Any = pcm
    except ImportError:
        shorts = array("h")
        shorts.frombytes(raw_frames[: frame_count * 2 * channels])
        if os.sys.byteorder != "little":
            shorts.byteswap()
        if channels == 2:
            mono = [(shorts[i] + shorts[i + 1]) / 65536.0 for i in range(0, len(shorts), 2)]
        else:
            mono = [sample / 32768.0 for sample in shorts]
        rms = math.sqrt(sum(val * val for val in mono) / len(mono)) if mono else 0.0
        peak = max((abs(val) for val in mono), default=0.0)
        samples = mono

    if rms < SILENCE_RMS_FLOOR and peak < SILENCE_PEAK_FLOOR:
        raise ASRError("没有听清声音，请检查麦克风或靠近一点再说。", code="silent_audio", status=400)

    return samples, sample_rate


def resolve_model_dir() -> Path:
    custom = os.environ.get("CFO_ASR_MODEL_DIR", "").strip()
    if custom:
        return Path(custom).expanduser()
    return default_home() / "models" / MODEL_DIR_NAME


def _find_model_files(model_dir: Path) -> tuple[Path, Path] | None:
    """在目录（或解压出的一层子目录）里寻找 SenseVoice 的 onnx 模型与 tokens.txt。"""
    if not model_dir.is_dir():
        return None
    candidates = [model_dir, *(child for child in sorted(model_dir.iterdir()) if child.is_dir())]
    for folder in candidates:
        tokens = folder / "tokens.txt"
        if not (tokens.is_file() and tokens.stat().st_size >= MIN_TOKENS_BYTES):
            continue
        for onnx_name in ("model.int8.onnx", "model.onnx"):
            onnx_file = folder / onnx_name
            if onnx_file.is_file() and onnx_file.stat().st_size >= MIN_ONNX_BYTES:
                return onnx_file, tokens
    return None


def _auto_download_enabled() -> bool:
    raw = os.environ.get("CFO_ASR_AUTO_DOWNLOAD", "").strip().lower()
    if raw in {"1", "true", "yes", "on"}:
        return True
    if raw in {"0", "false", "no", "off"}:
        return False
    # Demo 试玩默认不静默拉 200MB 模型，正式部署默认允许首次自动拉取
    return os.environ.get("CFO_DEMO") != "1"


def _api_key() -> str:
    return (
        os.environ.get("CFO_ASR_API_KEY", "").strip()
        or os.environ.get("SILICONFLOW_API_KEY", "").strip()
    )


def asr_status() -> dict[str, Any]:
    """不触发下载与模型加载的轻量状态探测，供前端决定是否走浏览器原生语音兜底。"""
    try:
        provider = provider_name()
    except ASRError as exc:
        return {"ok": False, "provider": "invalid", "ready": False, "reason": str(exc)}

    if provider == "api":
        has_key = bool(_api_key())
        return {
            "ok": True,
            "provider": "api",
            "ready": has_key,
            "model_cached": False,
            "reason": None if has_key else "missing_api_key",
        }

    has_pkg = importlib.util.find_spec("sherpa_onnx") is not None
    cached = _find_model_files(resolve_model_dir()) is not None
    can_auto_fetch = _auto_download_enabled()
    ready = has_pkg and (cached or can_auto_fetch)
    reason = None
    if not has_pkg:
        reason = "missing_sherpa_onnx"
    elif not cached and not can_auto_fetch:
        reason = "missing_model_files"
    return {
        "ok": True,
        "provider": "sherpa",
        "ready": ready,
        "model_cached": cached,
        "auto_download": can_auto_fetch,
        "reason": reason,
    }


def transcribe_wav(wav_bytes: bytes) -> str:
    """把一段 WAV 音频识别为中文文本。"""
    provider = provider_name()
    samples, sample_rate = parse_wav_pcm16(wav_bytes)
    if provider == "sherpa":
        raw_text = _transcribe_sherpa(samples, sample_rate)
    else:
        raw_text = _transcribe_api(wav_bytes)

    text = clean_transcript(raw_text)
    if not text:
        raise ASRError("没有识别到清晰语音，请再说一次。", code="no_speech", status=422)
    return text


def warm_up() -> bool:
    """服务启动后台预热：模型已在本地时提前建好会话，第一句语音无需等待加载。"""
    if provider_name() != "sherpa":
        return False
    if importlib.util.find_spec("sherpa_onnx") is None:
        return False
    model_dir = resolve_model_dir()
    # 启动预热只在模型已落盘，或管理员显式开启预下载时运行，避免无网环境卡住日志
    preload = os.environ.get("CFO_ASR_PRELOAD_DOWNLOAD", "").strip() == "1"
    if _find_model_files(model_dir) is None and not preload:
        return False
    with _sherpa_lock:
        recognizer = _sherpa_recognizer()
        stream = recognizer.create_stream()
        stream.accept_waveform(16000, [0.0] * 3200)
        recognizer.decode_stream(stream)
    return True


# --------------------------------------------------------------------------
# sherpa-onnx + SenseVoiceSmall INT8（默认本机离线后端）
# --------------------------------------------------------------------------

_sherpa_lock = threading.Lock()
_download_lock = threading.Lock()
_recognizer: Any = None


def _sherpa_threads() -> int:
    raw = os.environ.get("CFO_ASR_THREADS", "").strip()
    try:
        threads = int(raw) if raw else 0
    except ValueError:
        threads = 0
    if threads > 0:
        return threads
    # 2C4G 机器用满 2 核最快；多核开发机封顶 4 线程避免过度竞争
    return max(1, min(os.cpu_count() or 1, 4))


def _download_file(url: str, target: Path, *, min_bytes: int, timeout: float = 120.0) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    part = target.with_name(f".{target.name}.{uuid.uuid4().hex[:8]}.part")
    req = urllib.request.Request(url, headers={"User-Agent": "my-cfo-agent/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp, part.open("wb") as out:
            shutil.copyfileobj(resp, out, length=256 * 1024)
        size = part.stat().st_size
        if size < min_bytes:
            raise OSError(f"下载文件体积异常（{size} bytes < {min_bytes} bytes）")
        os.replace(part, target)
    except Exception:
        part.unlink(missing_ok=True)
        raise


def _download_from_tar_archive(url: str, model_dir: Path, *, timeout: float = 180.0) -> None:
    model_dir.mkdir(parents=True, exist_ok=True)
    archive_part = model_dir / f".sensevoice-{uuid.uuid4().hex[:8]}.tar.bz2"
    req = urllib.request.Request(url, headers={"User-Agent": "my-cfo-agent/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp, archive_part.open("wb") as out:
            shutil.copyfileobj(resp, out, length=256 * 1024)
        with tarfile.open(archive_part, mode="r:bz2") as tar:
            wanted = {"model.int8.onnx": MIN_ONNX_BYTES, "tokens.txt": MIN_TOKENS_BYTES}
            for member in tar.getmembers():
                if not member.isfile():
                    continue
                basename = Path(member.name).name
                if basename not in wanted:
                    continue
                extracted = tar.extractfile(member)
                if extracted is None:
                    continue
                part = model_dir / f".{basename}.part"
                with part.open("wb") as out:
                    shutil.copyfileobj(extracted, out, length=256 * 1024)
                if part.stat().st_size < wanted[basename]:
                    part.unlink(missing_ok=True)
                    raise OSError(f"压缩包内 {basename} 体积不完整")
                os.replace(part, model_dir / basename)
    finally:
        archive_part.unlink(missing_ok=True)


def ensure_sensevoice_model(model_dir: Path | None = None, *, allow_download: bool = True) -> tuple[Path, Path]:
    """确保 SenseVoiceSmall INT8 模型存在；允许下载时自动按国内镜像优先拉取。"""
    target_dir = model_dir or resolve_model_dir()
    found = _find_model_files(target_dir)
    if found is not None:
        return found

    if not allow_download:
        raise ASRError(
            f"本地语音模型尚未下载（目录：{target_dir}）。请先执行：python3 cfo_agent_poc/asr_providers.py --download",
            code="missing_model_files",
            status=503,
        )

    with _download_lock:
        found = _find_model_files(target_dir)
        if found is not None:
            return found

        errors: list[str] = []
        for mirror_name, base_url in DIRECT_MODEL_MIRRORS:
            try:
                print(f"[CFO] 正在从 {mirror_name} 下载 SenseVoiceSmall INT8 语音模型到 {target_dir} …", flush=True)
                _download_file(f"{base_url}/tokens.txt", target_dir / "tokens.txt", min_bytes=MIN_TOKENS_BYTES, timeout=30.0)
                _download_file(
                    f"{base_url}/model.int8.onnx",
                    target_dir / "model.int8.onnx",
                    min_bytes=MIN_ONNX_BYTES,
                    timeout=240.0,
                )
                found = _find_model_files(target_dir)
                if found is not None:
                    print(f"[CFO] SenseVoiceSmall INT8 语音模型下载完成（{mirror_name}）。", flush=True)
                    return found
            except Exception as exc:
                errors.append(f"{mirror_name}: {type(exc).__name__}: {exc}")

        try:
            print(f"[CFO] 正在从 GitHub Release 下载 SenseVoiceSmall INT8 压缩包到 {target_dir} …", flush=True)
            _download_from_tar_archive(GITHUB_ARCHIVE_URL, target_dir)
            found = _find_model_files(target_dir)
            if found is not None:
                print("[CFO] SenseVoiceSmall INT8 语音模型解压完成。", flush=True)
                return found
        except Exception as exc:
            errors.append(f"GitHub: {type(exc).__name__}: {exc}")

        detail = "；".join(errors[-2:]) if errors else "网络不可达"
        raise ASRError(
            f"自动下载离线语音模型失败（{detail}）。可在服务器执行 python3 cfo_agent_poc/asr_providers.py --download 重试，或改配 CFO_ASR_PROVIDER=api。",
            code="model_download_failed",
            status=503,
        )


def _sherpa_recognizer() -> Any:
    """懒加载单例，调用方须持有 ``_sherpa_lock``。"""
    global _recognizer
    if _recognizer is not None:
        return _recognizer

    try:
        import sherpa_onnx
    except ImportError as exc:
        raise ASRError(
            "缺少离线语音引擎 sherpa-onnx。请先执行：pip install -r cfo_agent_poc/requirements.txt",
            code="missing_sherpa_onnx",
            status=503,
        ) from exc

    model_path, tokens_path = ensure_sensevoice_model(
        resolve_model_dir(),
        allow_download=_auto_download_enabled(),
    )
    language = os.environ.get("CFO_ASR_LANGUAGE", "").strip() or "auto"
    _recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=str(model_path),
        tokens=str(tokens_path),
        num_threads=_sherpa_threads(),
        use_itn=True,
        language=language,
        debug=False,
        provider="cpu",
    )
    return _recognizer


def _transcribe_sherpa(samples: Any, sample_rate: int) -> str:
    with _sherpa_lock:
        recognizer = _sherpa_recognizer()
        try:
            stream = recognizer.create_stream()
            stream.accept_waveform(sample_rate, samples)
            recognizer.decode_stream(stream)
            return str(getattr(stream.result, "text", "") or "")
        except Exception as exc:
            raise ASRError(f"离线语音识别失败：{type(exc).__name__}: {str(exc)[:160]}", code="sherpa_decode_failed") from exc


# --------------------------------------------------------------------------
# OpenAI 兼容 /audio/transcriptions（默认硅基流动免费 SenseVoiceSmall）
# --------------------------------------------------------------------------


def _build_multipart_wav(wav_bytes: bytes, *, model: str, language: str = "") -> tuple[bytes, str]:
    boundary = f"----CfoVoiceBoundary{uuid.uuid4().hex}"
    parts: list[bytes] = []

    def add_field(name: str, value: str) -> None:
        parts.append(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="{name}"\r\n\r\n'
            f"{value}\r\n".encode("utf-8")
        )

    add_field("model", model)
    if language and language != "auto":
        add_field("language", language)
    parts.append(
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="voice.wav"\r\n'
        f"Content-Type: audio/wav\r\n\r\n".encode("utf-8")
        + wav_bytes
        + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def _transcribe_api(wav_bytes: bytes) -> str:
    api_key = _api_key()
    if not api_key:
        raise ASRError(
            "尚未配置语音识别 API Key。请在 cfo_agent_poc/.env 中设置 CFO_ASR_API_KEY，或切回离线模式 CFO_ASR_PROVIDER=sherpa。",
            code="missing_api_key",
            status=503,
        )
    base_url = (os.environ.get("CFO_ASR_BASE_URL", "").strip() or DEFAULT_API_BASE_URL).rstrip("/")
    model = os.environ.get("CFO_ASR_MODEL", "").strip() or DEFAULT_API_MODEL
    language = os.environ.get("CFO_ASR_LANGUAGE", "").strip()
    try:
        timeout = float(os.environ.get("CFO_ASR_TIMEOUT_SECONDS", "").strip() or DEFAULT_API_TIMEOUT_SECONDS)
    except ValueError:
        timeout = DEFAULT_API_TIMEOUT_SECONDS

    body, content_type = _build_multipart_wav(wav_bytes, model=model, language=language)
    req = urllib.request.Request(
        f"{base_url}/audio/transcriptions",
        data=body,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": content_type,
            "User-Agent": "my-cfo-agent/1.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            raw = response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:200]
        raise ASRError(
            f"语音识别接口返回 HTTP {exc.code}，请检查 CFO_ASR_API_KEY 或模型配置（{detail}）。",
            code="asr_api_http_error",
            status=502,
        ) from exc
    except Exception as exc:
        raise ASRError(f"语音识别接口请求失败：{exc}", code="asr_api_failed", status=502) from exc

    try:
        payload = json.loads(raw)
        if isinstance(payload, dict):
            return str(payload.get("text") or "")
    except json.JSONDecodeError:
        return raw.strip()
    return ""


def main() -> None:
    parser = argparse.ArgumentParser(description="检查或预下载 CFO Agent 离线语音识别模型（SenseVoiceSmall INT8）。")
    parser.add_argument("--download", action="store_true", help="下载 SenseVoiceSmall INT8 模型到数据目录")
    parser.add_argument("--warm-up", action="store_true", help="加载模型并跑一次空音频自检")
    args = parser.parse_args()

    if args.download:
        onnx_path, tokens_path = ensure_sensevoice_model(resolve_model_dir(), allow_download=True)
        print(f"模型已就绪：{onnx_path}（tokens: {tokens_path}）")
    if args.warm_up:
        with _sherpa_lock:
            rec = _sherpa_recognizer()
            stream = rec.create_stream()
            stream.accept_waveform(16000, [0.0] * 3200)
            rec.decode_stream(stream)
        print("sherpa-onnx SenseVoiceSmall 推理自检通过。")
    if not args.download and not args.warm_up:
        print(json.dumps(asr_status(), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
