"""Builds the message list sent to Ollama: system prompt + memories + trimmed history.

Also contains the local (non-LLM) chat title generator.
"""

import re

BASE_SYSTEM_PROMPT = (
    "You are a helpful, concise local AI assistant running entirely on the "
    "user's own computer via Ollama. Format responses with Markdown when useful."
)

# Very conservative character-per-token estimate. Good enough for a soft budget
# without pulling in a real tokenizer.
CHARS_PER_TOKEN = 4

# Fraction of the context window reserved for the model's own response plus
# a small safety margin, so the prompt never crowds out generation entirely.
RESPONSE_RESERVE_RATIO = 0.25


def build_system_prompt(enabled_memories: list[str]) -> str:
    if not enabled_memories:
        return BASE_SYSTEM_PROMPT
    memory_block = "\n".join(f"- {m}" for m in enabled_memories)
    return (
        f"{BASE_SYSTEM_PROMPT}\n\n"
        "The user has saved the following facts/preferences about themselves. "
        "Use them silently to tailor your answers; do not repeat them back "
        "unless relevant:\n"
        f"{memory_block}"
    )


def estimate_tokens(text: str) -> int:
    return max(1, len(text) // CHARS_PER_TOKEN)


def trim_history(messages: list[dict], num_ctx: int, system_prompt: str) -> list[dict]:
    """Keep the most recent messages that fit inside the context budget.

    `messages` is ordered oldest -> newest, each a dict with role/content.
    Always keeps at least the most recent user message.
    """
    budget = int(num_ctx * (1 - RESPONSE_RESERVE_RATIO))
    budget -= estimate_tokens(system_prompt)
    budget = max(budget, 256)

    kept: list[dict] = []
    used = 0
    for msg in reversed(messages):
        cost = estimate_tokens(msg["content"])
        if kept and used + cost > budget:
            break
        used += cost
        kept.append(msg)
    kept.reverse()
    return kept


_FILLER_PATTERNS = [
    r"^please\s+",
    r"^can you\s+",
    r"^could you\s+",
    r"^would you\s+",
    r"^i want to\s+",
    r"^i need to\s+",
    r"^i'd like to\s+",
    r"^help me\s+",
    r"^write me\s+",
    r"^write a\s+",
    r"^build me\s+",
    r"^build a\s+",
    r"^create a\s+",
    r"^create me\s+",
    r"^make me\s+",
    r"^make a\s+",
    r"^how do i\s+",
    r"^how to\s+",
    r"^what is\s+",
    r"^what's\s+",
    r"^explain\s+",
    r"^tell me\s+",
]

_MAX_TITLE_LEN = 50


def generate_title(first_message: str) -> str:
    """Derive a short chat title from the first user message, no LLM call."""
    text = first_message.strip().splitlines()[0].strip() if first_message.strip() else ""
    if not text:
        return "New Chat"

    lowered = text
    for pattern in _FILLER_PATTERNS:
        new_lowered = re.sub(pattern, "", lowered, flags=re.IGNORECASE)
        if new_lowered != lowered:
            lowered = new_lowered
            break

    title = lowered.strip().strip("?.! ")
    if not title:
        title = text.strip("?.! ")
    if not title:
        return "New Chat"

    title = title[0].upper() + title[1:]

    if len(title) > _MAX_TITLE_LEN:
        truncated = title[:_MAX_TITLE_LEN].rsplit(" ", 1)[0]
        title = (truncated or title[:_MAX_TITLE_LEN]).rstrip() + "..."

    return title
