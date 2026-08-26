"""Thin async client around Ollama's HTTP API.

Handles the specific failure modes we care about on a local machine:
Ollama not running, model not installed, the connection dropping mid-stream
(EOF), timeouts, and generic model-load/OOM failures.
"""

import asyncio
import json
import logging
from typing import AsyncIterator, Optional

import httpx

import config

logger = logging.getLogger("ollama_client")


class OllamaError(Exception):
    """Human-readable error meant to be shown directly in the UI."""


async def check_health() -> tuple[bool, Optional[str]]:
    """Returns (online, error_message)."""
    try:
        async with httpx.AsyncClient(timeout=config.OLLAMA_HEALTH_TIMEOUT) as client:
            resp = await client.get(f"{config.OLLAMA_BASE_URL}/api/tags")
            resp.raise_for_status()
            return True, None
    except httpx.ConnectError:
        return False, "Cannot connect to Ollama. Is it running?"
    except httpx.TimeoutException:
        return False, "Ollama did not respond in time."
    except httpx.HTTPStatusError as e:
        return False, f"Ollama returned an error (HTTP {e.response.status_code})."
    except Exception as e:  # pragma: no cover - defensive
        logger.exception("Unexpected error checking Ollama health")
        return False, f"Unexpected error contacting Ollama: {e}"


async def check_model_installed() -> tuple[bool, Optional[str]]:
    """Returns (installed, error_message). error_message set only on connection failure."""
    try:
        async with httpx.AsyncClient(timeout=config.OLLAMA_HEALTH_TIMEOUT) as client:
            resp = await client.get(f"{config.OLLAMA_BASE_URL}/api/tags")
            resp.raise_for_status()
            data = resp.json()
            names = {m.get("name") for m in data.get("models", [])}
            return config.OLLAMA_MODEL in names, None
    except httpx.ConnectError:
        return False, "Cannot connect to Ollama. Is it running?"
    except httpx.TimeoutException:
        return False, "Ollama did not respond in time."
    except Exception as e:  # pragma: no cover - defensive
        logger.exception("Unexpected error checking installed models")
        return False, f"Unexpected error contacting Ollama: {e}"


def _translate_exception(e: Exception) -> str:
    if isinstance(e, httpx.ConnectError):
        return (
            f"Cannot connect to Ollama at {config.OLLAMA_BASE_URL}. "
            "Make sure Ollama is running."
        )
    if isinstance(e, httpx.ReadTimeout):
        return "Ollama did not respond in time (the model may still be loading)."
    if isinstance(e, httpx.RemoteProtocolError):
        return (
            "Connection to Ollama was interrupted (EOF). The model process may "
            "have crashed, run out of memory, or Ollama needs to be restarted."
        )
    if isinstance(e, (httpx.ReadError, httpx.WriteError, httpx.ConnectTimeout)):
        return "Connection to Ollama was interrupted. Please try again."
    return f"Unexpected error communicating with Ollama: {e}"


async def stream_chat(
    messages: list[dict],
    num_ctx: int,
    temperature: float,
    keep_alive: str,
    cancel_event: asyncio.Event,
) -> AsyncIterator[dict]:
    """Stream a chat completion from Ollama.

    Yields dicts of the form:
      {"type": "chunk", "content": str}
      {"type": "done", "stats": {...}}
      {"type": "error", "message": str}
      {"type": "cancelled"}
    """
    payload = {
        "model": config.OLLAMA_MODEL,
        "messages": messages,
        "stream": True,
        "keep_alive": keep_alive,
        "options": {
            "num_ctx": num_ctx,
            "temperature": temperature,
        },
    }

    timeout = httpx.Timeout(
        connect=config.OLLAMA_CONNECT_TIMEOUT,
        read=config.OLLAMA_READ_TIMEOUT,
        write=30.0,
        pool=30.0,
    )

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            async with client.stream(
                "POST", f"{config.OLLAMA_BASE_URL}/api/chat", json=payload
            ) as response:
                if response.status_code != 200:
                    body = await response.aread()
                    try:
                        err = json.loads(body).get("error", body.decode(errors="ignore"))
                    except Exception:
                        err = body.decode(errors="ignore")
                    if "not found" in str(err).lower():
                        yield {
                            "type": "error",
                            "message": (
                                f"Model '{config.OLLAMA_MODEL}' is not installed. "
                                f"Run: ollama pull {config.OLLAMA_MODEL}"
                            ),
                        }
                    else:
                        yield {"type": "error", "message": f"Ollama error: {err}"}
                    return

                async for line in response.aiter_lines():
                    if cancel_event.is_set():
                        yield {"type": "cancelled"}
                        return
                    if not line.strip():
                        continue
                    try:
                        data = json.loads(line)
                    except json.JSONDecodeError:
                        continue

                    if data.get("error"):
                        yield {"type": "error", "message": f"Ollama error: {data['error']}"}
                        return

                    message = data.get("message") or {}
                    content = message.get("content", "")
                    if content:
                        yield {"type": "chunk", "content": content}

                    if data.get("done"):
                        eval_count = data.get("eval_count")
                        eval_duration = data.get("eval_duration")
                        tokens_per_sec = None
                        if eval_count and eval_duration:
                            tokens_per_sec = round(eval_count / (eval_duration / 1e9), 1)
                        yield {
                            "type": "done",
                            "stats": {
                                "prompt_tokens": data.get("prompt_eval_count"),
                                "eval_tokens": eval_count,
                                "prompt_eval_duration_ns": data.get("prompt_eval_duration"),
                                "eval_duration_ns": eval_duration,
                                "tokens_per_sec": tokens_per_sec,
                            },
                        }
                        return
    except asyncio.CancelledError:
        raise
    except Exception as e:
        logger.exception("Error streaming from Ollama")
        yield {"type": "error", "message": _translate_exception(e)}
