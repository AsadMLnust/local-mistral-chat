# Architecture

This document describes how Local Mistral Chat is put together: the components, the request
flows, and the specific design decisions that come from running a 24B model on hardware where
it doesn't fully fit in VRAM.

## Design principles

- **One server.** FastAPI serves both the static frontend and the JSON/streaming API from a
  single process on `127.0.0.1:8000`. There is nothing else to run.
- **One generation at a time.** The target hardware (RTX A3000 12GB + partial CPU offload) can't
  usefully run two concurrent `mistral-small:24b` generations, so the backend tracks a single
  global generation flag instead of a request queue or worker pool.
- **No hidden state.** Every piece of state that matters (conversations, messages, memories,
  settings) lives in one SQLite file. There's no cache layer, no session store, nothing to get
  out of sync.
- **Minimal dependencies.** The frontend is vanilla HTML/CSS/JS with a small hand-written
  Markdown renderer - no build step, no CDN calls, so the app has zero network dependencies at
  runtime beyond talking to Ollama itself.
- **Only the current conversation is ever sent to the model.** Past conversations are not
  replayed; a conservative character-based estimate keeps the current conversation's history
  inside the configured context window.

## Components

```mermaid
graph TD
    subgraph Browser["Browser - http://127.0.0.1:8000"]
        UI["index.html<br/>app.js (UI logic + streaming)<br/>markdown.js (safe renderer)"]
    end

    subgraph Backend["FastAPI backend (backend/)"]
        MAIN["main.py<br/>routes + streaming + generation state"]
        CTXMOD["context.py<br/>system prompt, memory injection,<br/>context trimming, title generator"]
        MODELS["models.py<br/>SQLite access layer"]
        CLIENT["ollama_client.py<br/>async streaming HTTP client<br/>+ error translation"]
    end

    SQLITE[("SQLite<br/>data/chat.db")]
    OLLAMA[("Ollama server<br/>127.0.0.1:11434<br/>mistral-small:24b")]

    UI -- "fetch + ReadableStream" --> MAIN
    MAIN --> CTXMOD
    MAIN --> MODELS
    MAIN --> CLIENT
    MODELS --> SQLITE
    CLIENT -- "POST /api/chat (stream)" --> OLLAMA
    OLLAMA -- "NDJSON token stream" --> CLIENT
```

### Backend modules

| File | Responsibility |
|---|---|
| `main.py` | All FastAPI routes, the streaming generators, and the single-generation lock (`generation_state`) |
| `config.py` | Loads `.env` / environment variables into typed constants (Ollama URL, model, defaults, timeouts) |
| `database.py` | SQLite schema (`CREATE TABLE IF NOT EXISTS ...`), connection helper, default settings seed |
| `models.py` | Every SQL statement in the app - parameterized queries only, one function per operation |
| `schemas.py` | Pydantic request/response models used for validation and OpenAPI docs |
| `context.py` | Builds the system prompt from base instructions + enabled memories, trims history to fit `num_ctx`, and generates chat titles locally (no LLM call) |
| `ollama_client.py` | Wraps `httpx` streaming calls to Ollama; every failure mode (offline, timeout, EOF, model missing) is caught here and turned into one human-readable string |

### Frontend modules

| File | Responsibility |
|---|---|
| `index.html` | Static layout: sidebar, chat area, Memory modal, Settings modal |
| `css/styles.css` | Dark theme, layout, message/markdown styling |
| `js/markdown.js` | Escapes the entire model response first, then applies a small set of Markdown transforms - raw HTML from a model reply can never reach the DOM |
| `js/app.js` | All state and event handling: conversation list, message rendering, streaming consumption, memory/settings CRUD, status polling |

## Request flow: sending a message

```mermaid
sequenceDiagram
    participant U as User
    participant FE as Frontend (app.js)
    participant BE as Backend (/api/chat)
    participant DB as SQLite
    participant OL as Ollama

    U->>FE: Type message, press Enter
    FE->>BE: POST /api/chat {conversation_id, content}
    BE->>DB: create conversation (if conversation_id is null)
    BE->>DB: insert user message
    alt first message in conversation
        BE->>BE: generate title locally (no LLM call)
        BE->>DB: save title
    end
    BE->>DB: load enabled memories + full message history
    BE->>BE: build system prompt, trim history to num_ctx budget
    BE-->>FE: {"type":"start","conversation_id","title"}
    BE->>OL: POST /api/chat {model, messages, stream:true, options}
    activate OL
    loop for each token
        OL-->>BE: {"message":{"content":"..."},"done":false}
        BE-->>FE: {"type":"chunk","content":"..."}
        FE->>FE: append text, renderMarkdown(), scroll to bottom
    end
    OL-->>BE: {"done":true,"eval_count","eval_duration",...}
    deactivate OL
    BE->>BE: compute tokens/sec
    BE->>DB: insert assistant message + stats
    BE-->>FE: {"type":"done","message_id","stats"}
    FE->>FE: refetch messages (real IDs), show stats, enable Copy/Regenerate
```

The frontend reads the response body as `application/x-ndjson`: one JSON object per line. This
lets the backend proxy Ollama's own token stream without buffering the full reply, and lets the
frontend render tokens as they arrive instead of faking a typewriter effect after the fact.

## Request flow: stopping generation

```mermaid
sequenceDiagram
    participant U as User
    participant FE as Frontend
    participant BE as Backend
    participant OL as Ollama

    U->>FE: Click Stop
    FE->>BE: POST /api/chat/stop
    BE->>BE: cancel_event.set()
    Note over BE,OL: The streaming loop checks cancel_event<br/>after every line Ollama sends
    BE-->>FE: {"type":"cancelled","message_id"}
    BE->>BE: whatever text had already streamed is saved,<br/>so nothing generated is lost
```

Stopping is cooperative rather than a hard socket abort: the backend keeps reading Ollama's
stream but stops forwarding/accumulating tokens as soon as it notices the cancel flag, then
closes the connection. In practice this reacts within one token's generation time.

## Request flow: editing a previous message

```mermaid
sequenceDiagram
    participant U as User
    participant FE as Frontend
    participant BE as Backend
    participant DB as SQLite

    U->>FE: Edit an earlier user message, click "Save & Resend"
    FE->>BE: PATCH /api/messages/{id} {content}
    BE->>DB: update message content
    BE->>DB: delete every later message in the conversation
    BE-->>FE: updated message
    FE->>BE: POST /api/chat/regenerate {conversation_id}
    Note over BE: identical code path to a normal send -<br/>delete_trailing_assistant_message() is a no-op here<br/>since the reply was already deleted above
    BE-->>FE: new streamed assistant response
```

"Regenerate last response" and "edit and resend" intentionally share one backend code path
(`_generate_and_stream`): regenerate deletes the trailing assistant message and re-runs
generation; edit truncates everything after the edited message (which removes that same trailing
assistant message) and then calls the regenerate endpoint. There's only one place that talks to
Ollama.

## Context window management

```mermaid
flowchart TD
    A["Load enabled memories from DB"] --> B["Build system prompt:<br/>base instructions + memory bullet list"]
    B --> C["Load full message history for this conversation"]
    C --> D["budget = num_ctx * 0.75 - estimate_tokens(system_prompt)"]
    D --> E{"Walk history newest -> oldest,<br/>~4 characters per estimated token"}
    E -->|"fits in remaining budget"| F["Keep message, subtract cost"]
    E -->|"budget exceeded and at least one message already kept"| G["Stop - older messages are dropped"]
    F --> E
    G --> H["Reverse kept messages back to chronological order"]
    H --> I["[system, ...trimmed history] sent to Ollama"]
```

This is a deliberately simple heuristic (`context.py`), not a real tokenizer: roughly 4
characters per token, with 25% of the context window reserved for the model's own response. The
newest message is always kept even if it alone would exceed the budget, so the model always sees
at least the user's latest turn.

## Status indicator

```mermaid
stateDiagram-v2
    [*] --> Checking
    Checking --> Online: ollama_online && model_installed
    Checking --> Offline: !ollama_online
    Checking --> ModelMissing: ollama_online && !model_installed
    Online --> Generating: a message is sent
    Generating --> Online: response finished, cancelled, or errored
    Online --> Checking: every 15s
    Offline --> Checking: every 15s
    ModelMissing --> Checking: every 15s
```

The frontend polls `GET /api/model/status` every 15 seconds. While a generation is in progress
the poll result is ignored in favor of showing "Generating" - this avoids a slow health check
request competing with the single Ollama connection that matters.

## Error handling

Every failure mode is caught in `ollama_client.py` and translated into one sentence before it
ever reaches the browser; the backend's global exception handler (`main.py`) additionally
guarantees a Python stack trace is never sent to the client for any unrelated bug.

| Failure | Where it's detected | User sees |
|---|---|---|
| Ollama not running | `httpx.ConnectError` on `/api/tags` or `/api/chat` | "Cannot connect to Ollama. Is it running?" |
| Model not pulled | Ollama returns 404 with `"...not found..."` | "Model 'X' is not installed. Run: ollama pull X" |
| Connection dropped mid-stream (EOF) | `httpx.RemoteProtocolError` while reading the stream | "Connection to Ollama was interrupted (EOF). The model process may have crashed, run out of memory, or Ollama needs to be restarted." |
| Ollama slow to respond / model loading | `httpx.ReadTimeout` (600s read timeout) | "Ollama did not respond in time (the model may still be loading)." |
| Generation stopped by user | `cancel_event` set by `/api/chat/stop` | Partial response kept, marked cancelled, no error banner |
| Any unhandled backend exception | FastAPI `exception_handler(Exception)` | Generic "Internal server error." (full traceback goes to the server log only) |
| SQLite errors | Bubble up to the global exception handler | Same generic 500 - never a raw stack trace |

## Concurrency model

`generation_state` is a single module-level dict (`{"active": bool, "cancel_event": asyncio.Event}`)
in `main.py`. `/api/chat` and `/api/chat/regenerate` both reject a new request with `409` while a
generation is already active, and the frontend disables the input and swaps Send for Stop for the
same reason. This is intentional: the hardware this app targets cannot usefully serve two
simultaneous `mistral-small:24b` generations, so there is no queue - just one flag.
