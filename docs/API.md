# API Reference

All routes are served from the same FastAPI app as the frontend, bound to `127.0.0.1:8000` by
default. There is no authentication - this app is designed for single-user localhost use only
(see [ARCHITECTURE.md](ARCHITECTURE.md)).

Interactive OpenAPI docs are also available at `http://127.0.0.1:8000/docs` whenever the server
is running.

## Health & model status

| Method | Path | Description |
|---|---|---|
| GET | `/api/health` | Liveness check for the backend itself. Always `{"status":"ok"}` if the process is up. |
| GET | `/api/model/status` | Checks Ollama connectivity and whether the configured model is installed. |

`GET /api/model/status` response:

```json
{
  "ollama_online": true,
  "model_installed": true,
  "model": "mistral-small:24b",
  "base_url": "http://127.0.0.1:11434",
  "error": null
}
```

`error` is populated (and the other two booleans reflect the failure) whenever Ollama is
unreachable or the model isn't pulled - see the error table in
[ARCHITECTURE.md](ARCHITECTURE.md#error-handling).

## Conversations

| Method | Path | Body | Description |
|---|---|---|---|
| GET | `/api/conversations?search=` | - | List conversations, most recently updated first. `search` filters by title substring. |
| POST | `/api/conversations` | `{"title": null}` | Create a conversation. `title` defaults to `"New Chat"`. |
| GET | `/api/conversations/{id}` | - | Fetch one conversation. 404 if missing. |
| PATCH | `/api/conversations/{id}` | `{"title": "..."}` | Rename. |
| DELETE | `/api/conversations/{id}` | - | Delete the conversation and cascade-delete its messages. |
| GET | `/api/conversations/{id}/messages` | - | Full message history for one conversation, oldest first. |

## Messages

| Method | Path | Body | Description |
|---|---|---|---|
| PATCH | `/api/messages/{id}` | `{"content": "..."}` | Edit a **user** message and delete every later message in the same conversation (used for "edit and resend"). 400 if the message isn't a user message. |

## Chat (streaming)

| Method | Path | Body | Description |
|---|---|---|---|
| POST | `/api/chat` | `{"conversation_id": null or int, "content": "..."}` | Send a message. Creates a conversation if `conversation_id` is null. Streams the reply. |
| POST | `/api/chat/regenerate` | `{"conversation_id": int}` | Delete the trailing assistant message (if any) and generate a new one from the existing history. Streams the reply. |
| POST | `/api/chat/stop` | - | Signal the in-progress generation to stop. Returns `{"stopped": true|false}`. |

Both `/api/chat` and `/api/chat/regenerate` return `409 Conflict` if a generation is already in
progress - the app only ever runs one generation at a time (see
[ARCHITECTURE.md](ARCHITECTURE.md#concurrency-model)).

### Streaming response format

The response body is `application/x-ndjson`: one JSON object per line, flushed as soon as it's
available. The frontend reads it with `fetch()` + `ReadableStream`, splitting on `\n`.

| `type` | Fields | When |
|---|---|---|
| `start` | `conversation_id`, `title` (nullable) | First line of every stream. `title` is set only when this message just created the conversation's title. |
| `chunk` | `content` | One per generated token/fragment. Append to the running response text. |
| `done` | `message_id`, `stats` | Generation finished normally. The assistant message has been saved with id `message_id`. |
| `cancelled` | `message_id` (nullable) | `/api/chat/stop` was called. `message_id` is null if nothing had been generated yet, otherwise the partial reply was saved. |
| `error` | `message`, `message_id` (optional) | Something went wrong (see the error table in ARCHITECTURE.md). `message_id` is present only if a partial reply existed and was saved before the error. |

`stats` shape (all fields nullable if Ollama didn't report them):

```json
{
  "prompt_tokens": 77,
  "eval_tokens": 9,
  "prompt_eval_duration_ns": 842319000,
  "eval_duration_ns": 1423405000,
  "tokens_per_sec": 6.3
}
```

Example stream for `POST /api/chat`:

```
{"type": "start", "conversation_id": 1, "title": "Say hello in exactly 5 words"}
{"type": "chunk", "content": "Hello"}
{"type": "chunk", "content": "!"}
{"type": "chunk", "content": " How"}
{"type": "chunk", "content": " can"}
{"type": "chunk", "content": " I"}
{"type": "chunk", "content": " assist"}
{"type": "chunk", "content": " you"}
{"type": "chunk", "content": "?"}
{"type": "done", "message_id": 2, "stats": {"prompt_tokens": 77, "eval_tokens": 9, "prompt_eval_duration_ns": 842319000, "eval_duration_ns": 1423405000, "tokens_per_sec": 6.3}}
```

## Memories

| Method | Path | Body | Description |
|---|---|---|---|
| GET | `/api/memories` | - | List all memories, newest first. |
| POST | `/api/memories` | `{"content": "...", "enabled": true}` | Create a memory. |
| PATCH | `/api/memories/{id}` | `{"content"?: "...", "enabled"?: bool}` | Partial update. |
| DELETE | `/api/memories/{id}` | - | Delete one memory. |
| POST | `/api/memories/clear` | - | Delete every memory. |

Only **enabled** memories are injected into the system prompt - see
[ARCHITECTURE.md](ARCHITECTURE.md#context-window-management).

## Settings

| Method | Path | Body | Description |
|---|---|---|---|
| GET | `/api/settings` | - | Current settings plus read-only `model`/`base_url`/`allowed_num_ctx`. |
| PATCH | `/api/settings` | `{"num_ctx"?, "temperature"?, "keep_alive"?}` | Partial update. `num_ctx` must be one of `[2048, 4096, 8192]` (400 otherwise). |

`GET /api/settings` response:

```json
{
  "num_ctx": 4096,
  "temperature": 0.7,
  "keep_alive": "5m",
  "model": "mistral-small:24b",
  "base_url": "http://127.0.0.1:11434",
  "allowed_num_ctx": [2048, 4096, 8192]
}
```

`model` and `base_url` are always read from `config.py`/`.env` and are never accepted by the
`PATCH` body - changing the model requires editing `.env` directly (see the README).
