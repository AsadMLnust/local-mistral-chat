"""Database access layer (plain sqlite3, parameterized queries only)."""

from datetime import datetime, timezone
from typing import Optional

from database import db_cursor


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


# ---------------------------------------------------------------- conversations

def create_conversation(title: str) -> int:
    ts = now_iso()
    with db_cursor() as cur:
        cur.execute(
            "INSERT INTO conversations (title, created_at, updated_at) VALUES (?, ?, ?)",
            (title, ts, ts),
        )
        return cur.lastrowid


def get_conversations(search: Optional[str] = None) -> list[dict]:
    with db_cursor() as cur:
        if search:
            cur.execute(
                "SELECT * FROM conversations WHERE title LIKE ? ORDER BY updated_at DESC",
                (f"%{search}%",),
            )
        else:
            cur.execute("SELECT * FROM conversations ORDER BY updated_at DESC")
        return [dict(row) for row in cur.fetchall()]


def get_conversation(conversation_id: int) -> Optional[dict]:
    with db_cursor() as cur:
        cur.execute("SELECT * FROM conversations WHERE id = ?", (conversation_id,))
        row = cur.fetchone()
        return dict(row) if row else None


def update_conversation_title(conversation_id: int, title: str) -> None:
    with db_cursor() as cur:
        cur.execute(
            "UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?",
            (title, now_iso(), conversation_id),
        )


def touch_conversation(conversation_id: int) -> None:
    with db_cursor() as cur:
        cur.execute(
            "UPDATE conversations SET updated_at = ? WHERE id = ?",
            (now_iso(), conversation_id),
        )


def delete_conversation(conversation_id: int) -> None:
    with db_cursor() as cur:
        cur.execute("DELETE FROM conversations WHERE id = ?", (conversation_id,))


# --------------------------------------------------------------------- messages

def add_message(
    conversation_id: int,
    role: str,
    content: str,
    prompt_tokens: Optional[int] = None,
    eval_tokens: Optional[int] = None,
    prompt_eval_duration_ns: Optional[int] = None,
    eval_duration_ns: Optional[int] = None,
) -> int:
    with db_cursor() as cur:
        cur.execute(
            """INSERT INTO messages
               (conversation_id, role, content, created_at, prompt_tokens, eval_tokens,
                prompt_eval_duration_ns, eval_duration_ns)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                conversation_id,
                role,
                content,
                now_iso(),
                prompt_tokens,
                eval_tokens,
                prompt_eval_duration_ns,
                eval_duration_ns,
            ),
        )
        return cur.lastrowid


def get_messages(conversation_id: int) -> list[dict]:
    with db_cursor() as cur:
        cur.execute(
            "SELECT * FROM messages WHERE conversation_id = ? ORDER BY id ASC",
            (conversation_id,),
        )
        return [dict(row) for row in cur.fetchall()]


def get_message(message_id: int) -> Optional[dict]:
    with db_cursor() as cur:
        cur.execute("SELECT * FROM messages WHERE id = ?", (message_id,))
        row = cur.fetchone()
        return dict(row) if row else None


def count_messages(conversation_id: int) -> int:
    with db_cursor() as cur:
        cur.execute(
            "SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ?",
            (conversation_id,),
        )
        return cur.fetchone()["c"]


def edit_message_and_truncate(message_id: int, content: str) -> Optional[dict]:
    """Update a message's content and delete every later message in the same conversation."""
    with db_cursor() as cur:
        cur.execute("SELECT * FROM messages WHERE id = ?", (message_id,))
        row = cur.fetchone()
        if not row:
            return None
        conversation_id = row["conversation_id"]
        cur.execute("UPDATE messages SET content = ? WHERE id = ?", (content, message_id))
        cur.execute(
            "DELETE FROM messages WHERE conversation_id = ? AND id > ?",
            (conversation_id, message_id),
        )
        cur.execute("SELECT * FROM messages WHERE id = ?", (message_id,))
        return dict(cur.fetchone())


def delete_trailing_assistant_message(conversation_id: int) -> None:
    """If the conversation's last message is an assistant reply, remove it (for regenerate)."""
    with db_cursor() as cur:
        cur.execute(
            "SELECT id, role FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 1",
            (conversation_id,),
        )
        row = cur.fetchone()
        if row and row["role"] == "assistant":
            cur.execute("DELETE FROM messages WHERE id = ?", (row["id"],))


# --------------------------------------------------------------------- memories

def create_memory(content: str, enabled: bool = True) -> int:
    ts = now_iso()
    with db_cursor() as cur:
        cur.execute(
            "INSERT INTO memories (content, enabled, created_at, updated_at) VALUES (?, ?, ?, ?)",
            (content, 1 if enabled else 0, ts, ts),
        )
        return cur.lastrowid


def get_memories() -> list[dict]:
    with db_cursor() as cur:
        cur.execute("SELECT * FROM memories ORDER BY created_at DESC")
        return [dict(row) for row in cur.fetchall()]


def get_enabled_memories() -> list[dict]:
    with db_cursor() as cur:
        cur.execute(
            "SELECT * FROM memories WHERE enabled = 1 ORDER BY created_at ASC"
        )
        return [dict(row) for row in cur.fetchall()]


def update_memory(
    memory_id: int, content: Optional[str] = None, enabled: Optional[bool] = None
) -> Optional[dict]:
    with db_cursor() as cur:
        cur.execute("SELECT * FROM memories WHERE id = ?", (memory_id,))
        row = cur.fetchone()
        if not row:
            return None
        new_content = content if content is not None else row["content"]
        new_enabled = int(enabled) if enabled is not None else row["enabled"]
        cur.execute(
            "UPDATE memories SET content = ?, enabled = ?, updated_at = ? WHERE id = ?",
            (new_content, new_enabled, now_iso(), memory_id),
        )
        cur.execute("SELECT * FROM memories WHERE id = ?", (memory_id,))
        return dict(cur.fetchone())


def delete_memory(memory_id: int) -> None:
    with db_cursor() as cur:
        cur.execute("DELETE FROM memories WHERE id = ?", (memory_id,))


def clear_memories() -> None:
    with db_cursor() as cur:
        cur.execute("DELETE FROM memories")


# --------------------------------------------------------------------- settings

def get_settings() -> dict:
    with db_cursor() as cur:
        cur.execute("SELECT key, value FROM settings")
        return {row["key"]: row["value"] for row in cur.fetchall()}


def set_setting(key: str, value: str) -> None:
    with db_cursor() as cur:
        cur.execute(
            "INSERT INTO settings (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )
