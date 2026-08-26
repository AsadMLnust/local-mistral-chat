# Database

A single SQLite file at `data/chat.db`, created automatically on first run by
`backend/database.py`. There is no ORM - every query in the app lives in `backend/models.py` as
a parameterized `sqlite3` statement.

## Schema

```mermaid
erDiagram
    CONVERSATIONS ||--o{ MESSAGES : "has many"
    CONVERSATIONS {
        integer id PK
        text title
        text created_at
        text updated_at
    }
    MESSAGES {
        integer id PK
        integer conversation_id FK
        text role "user | assistant | system"
        text content
        text created_at
        integer prompt_tokens "nullable, assistant only"
        integer eval_tokens "nullable, assistant only"
        integer prompt_eval_duration_ns "nullable, assistant only"
        integer eval_duration_ns "nullable, assistant only"
    }
    MEMORIES {
        integer id PK
        text content
        integer enabled "0 or 1"
        text created_at
        text updated_at
    }
    SETTINGS {
        text key PK
        text value
    }
```

`MEMORIES` and `SETTINGS` have no foreign-key relationship to anything else - memories are
global (injected into every conversation's system prompt), and settings are a flat key/value
store.

## Tables

### `conversations`

| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER PK | autoincrement |
| `title` | TEXT | starts as `"New Chat"`, replaced by the locally-generated title after the first message, or by a manual rename |
| `created_at` | TEXT | ISO 8601 UTC |
| `updated_at` | TEXT | bumped on every new message or rename - drives the sidebar's "most recent first" ordering |

### `messages`

| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER PK | autoincrement |
| `conversation_id` | INTEGER FK | `ON DELETE CASCADE` - deleting a conversation deletes its messages |
| `role` | TEXT | `CHECK(role IN ('system','user','assistant'))` |
| `content` | TEXT | raw text/Markdown; never pre-rendered before storage |
| `created_at` | TEXT | ISO 8601 UTC |
| `prompt_tokens` | INTEGER, nullable | Ollama's `prompt_eval_count`, set only on assistant messages |
| `eval_tokens` | INTEGER, nullable | Ollama's `eval_count` |
| `prompt_eval_duration_ns` | INTEGER, nullable | Ollama's `prompt_eval_duration` (nanoseconds) |
| `eval_duration_ns` | INTEGER, nullable | Ollama's `eval_duration` (nanoseconds) - used to compute tokens/sec |

Indexed on `conversation_id` (`idx_messages_conversation_id`) since every message load and the
context-trimming pass filter by conversation.

### `memories`

| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER PK | autoincrement |
| `content` | TEXT | a single fact/preference, e.g. "I prefer concise answers." |
| `enabled` | INTEGER | 0/1 - only enabled memories are injected into the system prompt |
| `created_at` / `updated_at` | TEXT | ISO 8601 UTC |

Rows are only ever created by an explicit user action in the Memory panel - nothing in the app
writes to this table automatically. See [ARCHITECTURE.md](ARCHITECTURE.md) for how memories flow
into the system prompt.

### `settings`

| Column | Type | Notes |
|---|---|---|
| `key` | TEXT PK | `num_ctx`, `temperature`, `keep_alive` |
| `value` | TEXT | stored as text, parsed to `int`/`float` where needed |

Seeded with defaults (`num_ctx=4096`, `temperature=0.7`, `keep_alive=5m`) on first startup via
`INSERT OR IGNORE`, so an existing `.env`-configured default is never silently overwritten by a
later code change. The model name and Ollama base URL are **not** stored here - they come from
`config.py`/`.env` only, so they can never be changed from the UI (see
[ARCHITECTURE.md](ARCHITECTURE.md#design-principles)).

## Cascade behavior

`PRAGMA foreign_keys = ON` is set on every connection (`database.py`). Deleting a conversation
(`DELETE /api/conversations/{id}`) relies on `ON DELETE CASCADE` to remove its messages in the
same statement - there is no separate application-level cleanup step.
