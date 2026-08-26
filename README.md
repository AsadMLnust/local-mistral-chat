# Local Mistral Chat

A private, ChatGPT-style chat application that runs entirely on your own computer using
[Ollama](https://ollama.com) and `mistral-small:24b`. No cloud APIs, no accounts, no data
leaving your machine.

## Screenshots

_(Add screenshots here once you've run the app - e.g. `docs/screenshots/chat.png`,
`docs/screenshots/memory.png`, `docs/screenshots/settings.png`.)_

## Features

- Chat with `mistral-small:24b` via a local Ollama server, with real token-by-token streaming
- Multiple conversations: create, rename, delete, search
- Full conversation history persisted locally in SQLite
- Edit a previous message and regenerate the conversation from that point
- Regenerate the last assistant response
- Stop generation mid-stream
- Copy assistant responses
- Optional persistent "Memory" - facts/preferences you explicitly save, injected into every
  conversation's system prompt
- Configurable context window (`num_ctx`), temperature, and `keep_alive`
- Live Ollama/model status indicator (Online / Offline / Generating / model missing)
- Markdown rendering (headings, lists, tables, links, bold/italic, fenced code blocks) with
  output escaped so a model response can never inject raw HTML/scripts
- Clear, human-readable errors for every local-LLM failure mode (Ollama offline, model not
  installed, connection dropped mid-stream/EOF, timeout, generation cancelled)

## Documentation

This README covers installing and running the app. For how it's built:

| Doc | Covers |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Components, sequence diagrams for send/stop/edit, context-window trimming, error handling, concurrency model |
| [docs/API.md](docs/API.md) | Every HTTP endpoint, request/response shapes, the NDJSON streaming protocol |
| [docs/DATABASE.md](docs/DATABASE.md) | SQLite schema, ER diagram, cascade behavior |

## Architecture at a glance

```mermaid
graph LR
    Browser["Browser<br/>(vanilla HTML/CSS/JS)"] -- "http://127.0.0.1:8000" --> FastAPI
    FastAPI["FastAPI backend<br/>(single process)"] --> SQLite[("SQLite<br/>data/chat.db")]
    FastAPI -- "streamed HTTP" --> Ollama[("Ollama<br/>127.0.0.1:11434<br/>mistral-small:24b")]
```

One process (FastAPI) serves the frontend and the API and is the only thing that talks to
Ollama; everything persists to one SQLite file. Full diagrams and request flows are in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Project structure

```
Local-Mistral-Chat/
├── backend/
│   ├── main.py            FastAPI app - all HTTP routes, serves the frontend
│   ├── config.py          Env-based configuration
│   ├── database.py        SQLite schema + connection helper
│   ├── models.py          DB access functions (plain sqlite3, parameterized queries)
│   ├── schemas.py         Pydantic request/response models
│   ├── context.py         System prompt + memory injection + context-window trimming,
│   │                      and the local (non-LLM) chat title generator
│   └── ollama_client.py   Async streaming client for Ollama's /api/chat, with translated
│                          error messages for every failure mode
├── frontend/
│   ├── index.html
│   ├── css/styles.css
│   └── js/
│       ├── app.js         All UI logic (vanilla JS, no framework)
│       └── markdown.js    Small dependency-free Markdown -> safe HTML renderer
├── data/
│   └── chat.db             SQLite database (created on first run, gitignored)
├── docs/
│   ├── ARCHITECTURE.md
│   ├── API.md
│   └── DATABASE.md
├── requirements.txt
├── .env.example
├── run.ps1                 One-command launcher (venv + install + run)
└── README.md
```

## Requirements

- Windows 10/11
- [Python 3.10+](https://www.python.org/downloads/) on PATH
- [Ollama](https://ollama.com/download) installed and able to run locally
- Enough disk space and RAM/VRAM for `mistral-small:24b` (~14 GB on disk; expect partial
  CPU/RAM offload if you have less than ~16-24 GB of free VRAM)

## Installing Ollama and the model

1. Install Ollama from https://ollama.com/download and make sure it's running (it normally
   starts automatically and listens on `http://127.0.0.1:11434`).
2. Pull the model this app is configured to use:

   ```
   ollama pull mistral-small:24b
   ```

   Do not substitute a different model name - the app is hardcoded to expect exactly
   `mistral-small:24b` unless you change `OLLAMA_MODEL` yourself (see Configuration below).

## Running the application

From the project root, in PowerShell:

```powershell
./run.ps1
```

This will:

1. Check that Python is available.
2. Create a `.venv` virtual environment if one doesn't already exist.
3. Install `requirements.txt` into it (only when the file has changed).
4. Start the FastAPI server bound to `127.0.0.1:8000`.

Then open **http://127.0.0.1:8000** in your browser.

The server is bound to `127.0.0.1` only - it is not reachable from other devices on your
network, and it never proxies Ollama's API externally either.

## Configuration

Copy `.env.example` to `.env` in the project root to override any default (this file is
gitignored, so local tweaks never get committed):

| Variable | Default | Notes |
|---|---|---|
| `OLLAMA_BASE_URL` | `http://127.0.0.1:11434` | Where Ollama is listening |
| `OLLAMA_MODEL` | `mistral-small:24b` | Change only if you intend to use a different model |
| `OLLAMA_NUM_CTX` | `4096` | Startup default; also editable from Settings (2048/4096/8192) |
| `OLLAMA_TEMPERATURE` | `0.7` | Startup default; also editable from Settings |
| `OLLAMA_KEEP_ALIVE` | `5m` | How long Ollama keeps the model loaded after a request |
| `APP_HOST` / `APP_PORT` | `127.0.0.1` / `8000` | The web server's own bind address |

`num_ctx`, `temperature`, and `keep_alive` can also be changed at runtime from the **Settings**
panel in the app; changes are persisted in the `settings` table in SQLite and take effect on the
next message. See [docs/DATABASE.md](docs/DATABASE.md) for the schema and
[docs/API.md](docs/API.md) for the settings endpoint.

## Memory

Memory here is a small, explicit list of facts/preferences you save yourself (e.g. "I prefer
concise answers") - it is **not** automatically extracted from your conversations. Every
*enabled* memory is added to the system prompt for every conversation, so the model can use it
without you repeating yourself. Manage memories from the **Memory** panel: add, edit, delete,
toggle on/off, or clear everything. Nothing here talks to any external service - it's just rows
in `data/chat.db` (see [docs/DATABASE.md](docs/DATABASE.md#memories)).

The architecture keeps memory extraction cleanly separable (it's just inserts into the
`memories` table) so automatic extraction could be layered on top later without changing the
storage or injection logic - it wasn't built in initially to keep the first version simple and
predictable.

## Troubleshooting

**"Ollama offline"** - Ollama isn't running or isn't reachable at the configured
`OLLAMA_BASE_URL`. Start Ollama and make sure `http://127.0.0.1:11434/api/tags` responds in a
browser.

**"mistral-small:24b is not installed"** - Run `ollama pull mistral-small:24b`. The app will
never download a model for you.

**`EOF` / "Connection to Ollama was interrupted"** - The connection to Ollama dropped mid
response. This usually means the Ollama process crashed or was killed while generating (often
due to running out of memory - see below). Check the Ollama logs, restart Ollama, and try again.
Any partial response the model had already produced is still saved to your conversation.

**CUDA / GPU driver issues** - If Ollama falls back to CPU-only or fails to initialize CUDA,
check `ollama ps` and the Ollama server logs for driver/CUDA errors, and confirm your NVIDIA
driver is up to date. This app makes no GPU-specific assumptions; it only calls Ollama's HTTP
API, so any GPU/CPU split is entirely controlled by your Ollama installation.

**Out-of-memory errors** - `mistral-small:24b` is a 24B-parameter model and will not fully fit
in 12 GB of VRAM; Ollama will offload part of it to system RAM automatically. If you still hit
OOM errors, try lowering `num_ctx` in Settings (2048 uses noticeably less memory than 8192), and
make sure no other GPU-heavy applications are running.

**Generation is slow** - On a hybrid CPU/GPU setup, a 24B model can run at only a few tokens per
second. Check the tokens/sec figure shown under each response for a concrete number in your
environment. This is expected for hardware with less VRAM than the model needs.

## Notes on scope

- Context management uses a conservative character-based token estimate (roughly 4 characters
  per token), not a real tokenizer - see
  [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#context-window-management). It's intentionally
  simple and errs on the side of trimming a bit early rather than overflowing the context window.
- Markdown rendering is a small hand-written renderer with no external dependencies, so the app
  has zero network dependencies at runtime beyond talking to Ollama. It does not do real
  syntax-highlighting tokenization for code blocks (that would require a full grammar per
  language); code blocks are rendered in a monospaced block with a language label instead.
