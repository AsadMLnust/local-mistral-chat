"""Centralized configuration loaded from environment variables / .env."""

import os
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
FRONTEND_DIR = BASE_DIR / "frontend"
DB_PATH = DATA_DIR / "chat.db"

load_dotenv(BASE_DIR / ".env")


def _get_bool(name: str, default: bool) -> bool:
    val = os.getenv(name)
    if val is None:
        return default
    return val.strip().lower() in ("1", "true", "yes", "on")


OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "mistral-small:24b")
OLLAMA_NUM_CTX_DEFAULT = int(os.getenv("OLLAMA_NUM_CTX", "4096"))
OLLAMA_TEMPERATURE_DEFAULT = float(os.getenv("OLLAMA_TEMPERATURE", "0.7"))
OLLAMA_KEEP_ALIVE_DEFAULT = os.getenv("OLLAMA_KEEP_ALIVE", "5m")

HOST = os.getenv("APP_HOST", "127.0.0.1")
PORT = int(os.getenv("APP_PORT", "8000"))

ALLOWED_NUM_CTX = (2048, 4096, 8192)

# Ollama can be slow to load a 24B model from disk on first request.
OLLAMA_CONNECT_TIMEOUT = 10.0
OLLAMA_READ_TIMEOUT = 600.0
OLLAMA_HEALTH_TIMEOUT = 3.0
