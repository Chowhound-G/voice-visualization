from __future__ import annotations

import asyncio
import hmac
import logging
import math
import os
import tempfile
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any

from fastapi import (
    Depends,
    FastAPI,
    File,
    Form,
    HTTPException,
    Request,
    Security,
    UploadFile,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from faster_whisper import WhisperModel
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

DEFAULT_CORS_ORIGINS = (
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "https://living-transcript-studio.gguoxingg.chatgpt.site",
)
SUPPORTED_EXTENSIONS = {
    ".aac",
    ".flac",
    ".m4a",
    ".mka",
    ".mov",
    ".mp3",
    ".mp4",
    ".mpeg",
    ".mpga",
    ".ogg",
    ".opus",
    ".wav",
    ".webm",
}
SUPPORTED_CONTAINER_TYPES = {
    "video/mp4",
    "video/quicktime",
    "video/webm",
}
UPLOAD_CHUNK_BYTES = 1024 * 1024


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    normalized = raw.strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise RuntimeError(f"{name} must be true or false")


def _env_int(name: str, default: int, minimum: int = 0) -> int:
    raw = os.getenv(name)
    try:
        value = default if raw is None else int(raw)
    except ValueError as exc:
        raise RuntimeError(f"{name} must be an integer") from exc
    if value < minimum:
        raise RuntimeError(f"{name} must be at least {minimum}")
    return value


def _env_origins() -> tuple[str, ...]:
    raw = os.getenv("CORS_ALLOW_ORIGINS")
    if raw is None:
        return DEFAULT_CORS_ORIGINS
    origins = tuple(origin.strip().rstrip("/") for origin in raw.split(","))
    origins = tuple(origin for origin in origins if origin)
    if not origins:
        raise RuntimeError("CORS_ALLOW_ORIGINS must include at least one origin")
    if "*" in origins:
        raise RuntimeError("CORS_ALLOW_ORIGINS cannot contain a wildcard")
    return origins


@dataclass(frozen=True)
class Settings:
    model: str
    device: str
    device_index: int
    compute_type: str
    cpu_threads: int
    num_workers: int
    beam_size: int
    multilingual: bool
    vad_filter: bool
    vad_min_silence_ms: int
    max_upload_bytes: int
    max_concurrent_transcriptions: int
    download_root: str | None
    local_files_only: bool
    temp_dir: str | None
    cors_origins: tuple[str, ...]
    api_key: str | None
    log_level: str

    @classmethod
    def from_environment(cls) -> "Settings":
        device = os.getenv("WHISPER_DEVICE", "cuda").strip().lower()
        if device not in {"cuda", "cpu"}:
            raise RuntimeError("WHISPER_DEVICE must be cuda or cpu")

        default_compute_type = "float16" if device == "cuda" else "int8"
        max_upload_mb = _env_int("MAX_UPLOAD_MB", 100, minimum=1)
        download_root = os.getenv("WHISPER_DOWNLOAD_ROOT", "").strip() or None
        temp_dir = os.getenv("WHISPER_TEMP_DIR", "").strip() or None
        log_level = os.getenv("LOG_LEVEL", "INFO").strip().upper()
        if log_level not in {"CRITICAL", "ERROR", "WARNING", "INFO", "DEBUG"}:
            raise RuntimeError("LOG_LEVEL is invalid")

        return cls(
            model=os.getenv("WHISPER_MODEL", "small").strip() or "small",
            device=device,
            device_index=_env_int("WHISPER_DEVICE_INDEX", 0),
            compute_type=os.getenv(
                "WHISPER_COMPUTE_TYPE", default_compute_type
            ).strip(),
            cpu_threads=_env_int("WHISPER_CPU_THREADS", 0),
            num_workers=_env_int("WHISPER_NUM_WORKERS", 1, minimum=1),
            beam_size=_env_int("WHISPER_BEAM_SIZE", 5, minimum=1),
            multilingual=_env_bool("WHISPER_MULTILINGUAL", True),
            vad_filter=_env_bool("WHISPER_VAD_FILTER", True),
            vad_min_silence_ms=_env_int("WHISPER_VAD_MIN_SILENCE_MS", 500, minimum=0),
            max_upload_bytes=max_upload_mb * 1024 * 1024,
            max_concurrent_transcriptions=_env_int(
                "MAX_CONCURRENT_TRANSCRIPTIONS", 1, minimum=1
            ),
            download_root=download_root,
            local_files_only=_env_bool("WHISPER_LOCAL_FILES_ONLY", False),
            temp_dir=temp_dir,
            cors_origins=_env_origins(),
            api_key=os.getenv("WHISPER_API_KEY", "").strip() or None,
            log_level=log_level,
        )


settings = Settings.from_environment()
logging.basicConfig(
    level=getattr(logging, settings.log_level),
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)
logger = logging.getLogger("whisper_service")


class WordResult(BaseModel):
    word: str
    start: float = Field(ge=0)
    end: float = Field(ge=0)
    probability: float = Field(ge=0, le=1)


class TranscriptionResponse(BaseModel):
    text: str
    language: str
    language_probability: float = Field(ge=0, le=1)
    duration: float = Field(ge=0)
    duration_after_vad: float = Field(ge=0)
    words: list[WordResult]
    model: str
    device: str


class HealthResponse(BaseModel):
    status: str
    model: str
    device: str
    compute_type: str
    model_loaded: bool
    word_timestamps: bool
    max_upload_mb: int


class ModelLoadError(RuntimeError):
    pass


class TranscriptionError(RuntimeError):
    pass


app = FastAPI(
    title="Living Transcript Whisper Service",
    version="1.0.0",
    docs_url="/docs",
    redoc_url=None,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.cors_origins),
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)


@app.middleware("http")
async def allow_legacy_private_network_preflight(request: Request, call_next: Any):
    response = await call_next(request)
    origin = request.headers.get("origin")
    requests_private_network = (
        request.headers.get("access-control-request-private-network", "").lower()
        == "true"
    )
    if requests_private_network and origin in settings.cors_origins:
        response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response


_model: WhisperModel | None = None
_model_lock = threading.Lock()
_transcription_slots = asyncio.Semaphore(settings.max_concurrent_transcriptions)
_bearer_scheme = HTTPBearer(auto_error=False)


def _model_is_loaded() -> bool:
    return _model is not None


def _get_model() -> WhisperModel:
    global _model
    if _model is not None:
        return _model

    with _model_lock:
        if _model is not None:
            return _model

        logger.info(
            "Loading Whisper model=%s device=%s compute_type=%s",
            settings.model,
            settings.device,
            settings.compute_type,
        )
        try:
            _model = WhisperModel(
                settings.model,
                device=settings.device,
                device_index=settings.device_index,
                compute_type=settings.compute_type,
                cpu_threads=settings.cpu_threads,
                num_workers=settings.num_workers,
                download_root=settings.download_root,
                local_files_only=settings.local_files_only,
            )
        except Exception as exc:
            logger.exception("Unable to load the Whisper model")
            raise ModelLoadError("The transcription model is unavailable") from exc

        logger.info("Whisper model loaded")
        return _model


def _finite_float(value: Any, fallback: float = 0.0) -> float:
    try:
        result = float(value)
    except (TypeError, ValueError):
        return fallback
    return result if math.isfinite(result) else fallback


def _transcribe_sync(path: Path, language: str | None) -> TranscriptionResponse:
    model = _get_model()
    vad_parameters = (
        {"min_silence_duration_ms": settings.vad_min_silence_ms}
        if settings.vad_filter
        else None
    )

    try:
        segments, info = model.transcribe(
            str(path),
            language=language,
            task="transcribe",
            beam_size=settings.beam_size,
            word_timestamps=True,
            multilingual=settings.multilingual,
            vad_filter=settings.vad_filter,
            vad_parameters=vad_parameters,
        )

        text_parts: list[str] = []
        words: list[WordResult] = []
        for segment in segments:
            if segment.text:
                text_parts.append(segment.text)
            for word in segment.words or ():
                normalized_word = str(word.word).strip()
                if not normalized_word:
                    continue
                start = max(0.0, _finite_float(word.start))
                end = max(start, _finite_float(word.end, fallback=start))
                probability = min(1.0, max(0.0, _finite_float(word.probability)))
                words.append(
                    WordResult(
                        word=normalized_word,
                        start=start,
                        end=end,
                        probability=probability,
                    )
                )
    except ModelLoadError:
        raise
    except Exception as exc:
        logger.exception("Whisper transcription failed")
        raise TranscriptionError(
            "The audio could not be transcribed. Verify that it is a valid media file."
        ) from exc

    duration = max(0.0, _finite_float(getattr(info, "duration", 0.0)))
    duration_after_vad = max(
        0.0,
        _finite_float(getattr(info, "duration_after_vad", duration), duration),
    )
    response = TranscriptionResponse(
        text="".join(text_parts).strip(),
        language=str(getattr(info, "language", "") or ""),
        language_probability=min(
            1.0,
            max(
                0.0,
                _finite_float(getattr(info, "language_probability", 0.0)),
            ),
        ),
        duration=duration,
        duration_after_vad=duration_after_vad,
        words=words,
        model=settings.model,
        device=settings.device,
    )
    logger.info(
        "Transcription complete duration=%.2fs words=%d language=%s",
        response.duration,
        len(response.words),
        response.language or "unknown",
    )
    return response


def _validate_upload(upload: UploadFile) -> str:
    suffix = Path(upload.filename or "").suffix.lower()
    content_type = (upload.content_type or "").split(";", 1)[0].lower().strip()
    supported_type = content_type.startswith("audio/") or (
        content_type in SUPPORTED_CONTAINER_TYPES
    )
    if content_type == "application/octet-stream":
        supported_type = suffix in SUPPORTED_EXTENSIONS
    if not supported_type and suffix not in SUPPORTED_EXTENSIONS:
        raise HTTPException(
            status_code=415,
            detail="Unsupported media type. Upload an audio file or a supported audio container.",
        )
    return suffix if suffix in SUPPORTED_EXTENSIONS else ".audio"


async def _save_upload(upload: UploadFile, suffix: str) -> Path:
    if settings.temp_dir:
        Path(settings.temp_dir).mkdir(parents=True, exist_ok=True)

    temporary = tempfile.NamedTemporaryFile(
        mode="wb",
        prefix="whisper-upload-",
        suffix=suffix,
        dir=settings.temp_dir,
        delete=False,
    )
    path = Path(temporary.name)
    total = 0

    try:
        while chunk := await upload.read(UPLOAD_CHUNK_BYTES):
            total += len(chunk)
            if total > settings.max_upload_bytes:
                raise HTTPException(
                    status_code=413,
                    detail=(
                        "Upload is too large. The configured limit is "
                        f"{settings.max_upload_bytes // (1024 * 1024)} MB."
                    ),
                )
            temporary.write(chunk)

        if total == 0:
            raise HTTPException(status_code=400, detail="The uploaded file is empty.")

        temporary.flush()
        return path
    except Exception:
        temporary.close()
        path.unlink(missing_ok=True)
        raise
    finally:
        temporary.close()


@app.exception_handler(Exception)
async def unexpected_error_handler(_request: Request, exc: Exception) -> JSONResponse:
    logger.error(
        "Unhandled API error",
        exc_info=(type(exc), exc, exc.__traceback__),
    )
    return JSONResponse(
        status_code=500,
        content={"detail": "An unexpected transcription service error occurred."},
    )


@app.get("/health", response_model=HealthResponse)
async def health() -> HealthResponse:
    return HealthResponse(
        status="ok",
        model=settings.model,
        device=settings.device,
        compute_type=settings.compute_type,
        model_loaded=_model_is_loaded(),
        word_timestamps=True,
        max_upload_mb=settings.max_upload_bytes // (1024 * 1024),
    )


async def require_api_key(
    credentials: Annotated[
        HTTPAuthorizationCredentials | None,
        Security(_bearer_scheme),
    ],
) -> None:
    if settings.api_key is None:
        return

    valid = (
        credentials is not None
        and credentials.scheme.lower() == "bearer"
        and hmac.compare_digest(credentials.credentials, settings.api_key)
    )
    if not valid:
        raise HTTPException(
            status_code=401,
            detail="Invalid or missing API key.",
            headers={"WWW-Authenticate": "Bearer"},
        )


@app.post(
    "/transcribe",
    response_model=TranscriptionResponse,
    dependencies=[Depends(require_api_key)],
)
async def transcribe(
    file: Annotated[UploadFile, File(description="Audio or video file")],
    language: Annotated[
        str | None,
        Form(description="Optional Whisper language code, e.g. en or zh"),
    ] = None,
) -> TranscriptionResponse:
    temporary_path: Path | None = None
    try:
        suffix = _validate_upload(file)
        requested_language = language.strip() if language and language.strip() else None
        if requested_language and requested_language.lower() in {"auto", "detect"}:
            requested_language = None
        if requested_language and len(requested_language) > 32:
            raise HTTPException(status_code=400, detail="language is invalid")

        temporary_path = await _save_upload(file, suffix)
        async with _transcription_slots:
            try:
                return await run_in_threadpool(
                    _transcribe_sync, temporary_path, requested_language
                )
            except ModelLoadError as exc:
                raise HTTPException(status_code=503, detail=str(exc)) from exc
            except TranscriptionError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
    finally:
        await file.close()
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)
