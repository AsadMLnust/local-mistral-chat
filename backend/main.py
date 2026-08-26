"""FastAPI application: serves the frontend and the local chat API."""

import asyncio
import json
import logging

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

import config
import context as ctx
import models
import ollama_client
import schemas
from database import init_db

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger("main")

app = FastAPI(title="Local Mistral Chat")

# Single-generation state. This app targets one local user, so we only ever
# run one Ollama generation at a time (matches the hardware constraints).
generation_state = {"active": False, "cancel_event": None}


@app.on_event("startup")
def on_startup():
    init_db()
    logger.info("Database ready at %s", config.DB_PATH)


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    logger.exception("Unhandled exception on %s %s", request.method, request.url.path)
    return JSONResponse(status_code=500, content={"detail": "Internal server error."})


# --------------------------------------------------------------------- health

@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.get("/api/model/status", response_model=schemas.ModelStatusOut)
async def model_status():
    online, err = await ollama_client.check_health()
    if not online:
        return schemas.ModelStatusOut(
            ollama_online=False,
            model_installed=False,
            model=config.OLLAMA_MODEL,
            base_url=config.OLLAMA_BASE_URL,
            error=err,
        )
    installed, err2 = await ollama_client.check_model_installed()
    return schemas.ModelStatusOut(
        ollama_online=True,
        model_installed=installed,
        model=config.OLLAMA_MODEL,
        base_url=config.OLLAMA_BASE_URL,
        error=err2 if not installed and err2 else (
            None if installed else f"{config.OLLAMA_MODEL} is not installed."
        ),
    )


# ---------------------------------------------------------------- conversations

@app.get("/api/conversations", response_model=list[schemas.ConversationOut])
def list_conversations(search: str | None = None):
    return models.get_conversations(search=search)


@app.post("/api/conversations", response_model=schemas.ConversationOut)
def create_conversation(body: schemas.ConversationCreate):
    title = body.title or "New Chat"
    conv_id = models.create_conversation(title)
    return models.get_conversation(conv_id)


@app.get("/api/conversations/{conversation_id}", response_model=schemas.ConversationOut)
def get_conversation(conversation_id: int):
    conv = models.get_conversation(conversation_id)
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    return conv


@app.patch("/api/conversations/{conversation_id}", response_model=schemas.ConversationOut)
def rename_conversation(conversation_id: int, body: schemas.ConversationUpdate):
    conv = models.get_conversation(conversation_id)
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    models.update_conversation_title(conversation_id, body.title.strip())
    return models.get_conversation(conversation_id)


@app.delete("/api/conversations/{conversation_id}")
def delete_conversation(conversation_id: int):
    conv = models.get_conversation(conversation_id)
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    models.delete_conversation(conversation_id)
    return {"deleted": True}


@app.get("/api/conversations/{conversation_id}/messages", response_model=list[schemas.MessageOut])
def get_conversation_messages(conversation_id: int):
    conv = models.get_conversation(conversation_id)
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    return models.get_messages(conversation_id)


@app.patch("/api/messages/{message_id}", response_model=schemas.MessageOut)
def edit_message(message_id: int, body: schemas.MessageEdit):
    existing = models.get_message(message_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Message not found.")
    if existing["role"] != "user":
        raise HTTPException(status_code=400, detail="Only user messages can be edited.")
    updated = models.edit_message_and_truncate(message_id, body.content.strip())
    return updated


# --------------------------------------------------------------------------- chat

def _build_messages_for_ollama(conversation_id: int) -> list[dict]:
    enabled_memories = [m["content"] for m in models.get_enabled_memories()]
    system_prompt = ctx.build_system_prompt(enabled_memories)

    settings = models.get_settings()
    num_ctx = int(settings.get("num_ctx", config.OLLAMA_NUM_CTX_DEFAULT))

    history = [
        {"role": m["role"], "content": m["content"]}
        for m in models.get_messages(conversation_id)
    ]
    trimmed = ctx.trim_history(history, num_ctx, system_prompt)
    return [{"role": "system", "content": system_prompt}] + trimmed


async def _generate_and_stream(conversation_id: int):
    """Shared streaming generator used by /api/chat and /api/chat/regenerate."""
    settings = models.get_settings()
    num_ctx = int(settings.get("num_ctx", config.OLLAMA_NUM_CTX_DEFAULT))
    temperature = float(settings.get("temperature", config.OLLAMA_TEMPERATURE_DEFAULT))
    keep_alive = settings.get("keep_alive", config.OLLAMA_KEEP_ALIVE_DEFAULT)

    ollama_messages = _build_messages_for_ollama(conversation_id)

    cancel_event = asyncio.Event()
    generation_state["active"] = True
    generation_state["cancel_event"] = cancel_event

    full_text = ""
    try:
        async for event in ollama_client.stream_chat(
            ollama_messages, num_ctx, temperature, keep_alive, cancel_event
        ):
            if event["type"] == "chunk":
                full_text += event["content"]
                yield json.dumps({"type": "chunk", "content": event["content"]}) + "\n"

            elif event["type"] == "done":
                stats = event["stats"]
                msg_id = models.add_message(
                    conversation_id,
                    "assistant",
                    full_text,
                    prompt_tokens=stats.get("prompt_tokens"),
                    eval_tokens=stats.get("eval_tokens"),
                    prompt_eval_duration_ns=stats.get("prompt_eval_duration_ns"),
                    eval_duration_ns=stats.get("eval_duration_ns"),
                )
                models.touch_conversation(conversation_id)
                yield json.dumps({"type": "done", "message_id": msg_id, "stats": stats}) + "\n"

            elif event["type"] == "cancelled":
                if full_text:
                    msg_id = models.add_message(conversation_id, "assistant", full_text)
                    models.touch_conversation(conversation_id)
                    yield json.dumps({"type": "cancelled", "message_id": msg_id}) + "\n"
                else:
                    yield json.dumps({"type": "cancelled", "message_id": None}) + "\n"

            elif event["type"] == "error":
                if full_text:
                    msg_id = models.add_message(conversation_id, "assistant", full_text)
                    models.touch_conversation(conversation_id)
                    yield json.dumps(
                        {"type": "error", "message": event["message"], "message_id": msg_id}
                    ) + "\n"
                else:
                    yield json.dumps({"type": "error", "message": event["message"]}) + "\n"
    finally:
        generation_state["active"] = False
        generation_state["cancel_event"] = None


@app.post("/api/chat")
async def chat(body: schemas.ChatRequest):
    if generation_state["active"]:
        raise HTTPException(status_code=409, detail="A generation is already in progress.")

    if body.conversation_id is not None:
        conv = models.get_conversation(body.conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found.")
        conversation_id = body.conversation_id
    else:
        conversation_id = models.create_conversation("New Chat")

    is_first_message = models.count_messages(conversation_id) == 0
    models.add_message(conversation_id, "user", body.content.strip())

    new_title = None
    if is_first_message:
        new_title = ctx.generate_title(body.content)
        models.update_conversation_title(conversation_id, new_title)
    models.touch_conversation(conversation_id)

    async def full_stream():
        yield json.dumps(
            {"type": "start", "conversation_id": conversation_id, "title": new_title}
        ) + "\n"
        async for line in _generate_and_stream(conversation_id):
            yield line

    return StreamingResponse(full_stream(), media_type="application/x-ndjson")


@app.post("/api/chat/regenerate")
async def regenerate(body: schemas.RegenerateRequest):
    if generation_state["active"]:
        raise HTTPException(status_code=409, detail="A generation is already in progress.")

    conv = models.get_conversation(body.conversation_id)
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found.")

    models.delete_trailing_assistant_message(body.conversation_id)

    async def full_stream():
        yield json.dumps({"type": "start", "conversation_id": body.conversation_id, "title": None}) + "\n"
        async for line in _generate_and_stream(body.conversation_id):
            yield line

    return StreamingResponse(full_stream(), media_type="application/x-ndjson")


@app.post("/api/chat/stop")
def stop_generation():
    cancel_event = generation_state.get("cancel_event")
    if cancel_event and generation_state["active"]:
        cancel_event.set()
        return {"stopped": True}
    return {"stopped": False}


# ------------------------------------------------------------------------ memories

@app.get("/api/memories", response_model=list[schemas.MemoryOut])
def list_memories():
    return [dict(m, enabled=bool(m["enabled"])) for m in models.get_memories()]


@app.post("/api/memories", response_model=schemas.MemoryOut)
def create_memory(body: schemas.MemoryCreate):
    memory_id = models.create_memory(body.content.strip(), body.enabled)
    m = next(x for x in models.get_memories() if x["id"] == memory_id)
    return dict(m, enabled=bool(m["enabled"]))


@app.patch("/api/memories/{memory_id}", response_model=schemas.MemoryOut)
def update_memory(memory_id: int, body: schemas.MemoryUpdate):
    updated = models.update_memory(
        memory_id,
        content=body.content.strip() if body.content is not None else None,
        enabled=body.enabled,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Memory not found.")
    return dict(updated, enabled=bool(updated["enabled"]))


@app.delete("/api/memories/{memory_id}")
def delete_memory(memory_id: int):
    models.delete_memory(memory_id)
    return {"deleted": True}


@app.post("/api/memories/clear")
def clear_all_memories():
    models.clear_memories()
    return {"cleared": True}


# ------------------------------------------------------------------------ settings

@app.get("/api/settings", response_model=schemas.SettingsOut)
def get_settings():
    s = models.get_settings()
    return schemas.SettingsOut(
        num_ctx=int(s.get("num_ctx", config.OLLAMA_NUM_CTX_DEFAULT)),
        temperature=float(s.get("temperature", config.OLLAMA_TEMPERATURE_DEFAULT)),
        keep_alive=s.get("keep_alive", config.OLLAMA_KEEP_ALIVE_DEFAULT),
        model=config.OLLAMA_MODEL,
        base_url=config.OLLAMA_BASE_URL,
        allowed_num_ctx=list(config.ALLOWED_NUM_CTX),
    )


@app.patch("/api/settings", response_model=schemas.SettingsOut)
def update_settings(body: schemas.SettingsUpdate):
    if body.num_ctx is not None:
        if body.num_ctx not in config.ALLOWED_NUM_CTX:
            raise HTTPException(
                status_code=400,
                detail=f"num_ctx must be one of {config.ALLOWED_NUM_CTX}.",
            )
        models.set_setting("num_ctx", str(body.num_ctx))
    if body.temperature is not None:
        models.set_setting("temperature", str(body.temperature))
    if body.keep_alive is not None:
        models.set_setting("keep_alive", body.keep_alive.strip())
    return get_settings()


# --------------------------------------------------------------------------- static

app.mount("/css", StaticFiles(directory=str(config.FRONTEND_DIR / "css")), name="css")
app.mount("/js", StaticFiles(directory=str(config.FRONTEND_DIR / "js")), name="js")


@app.get("/")
def index():
    return FileResponse(str(config.FRONTEND_DIR / "index.html"))


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host=config.HOST, port=config.PORT, reload=False)
