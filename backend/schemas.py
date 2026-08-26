"""Pydantic request/response models."""

from typing import Optional

from pydantic import BaseModel, Field


class ConversationCreate(BaseModel):
    title: Optional[str] = None


class ConversationUpdate(BaseModel):
    title: str = Field(min_length=1, max_length=200)


class ConversationOut(BaseModel):
    id: int
    title: str
    created_at: str
    updated_at: str


class MessageOut(BaseModel):
    id: int
    conversation_id: int
    role: str
    content: str
    created_at: str
    prompt_tokens: Optional[int] = None
    eval_tokens: Optional[int] = None
    prompt_eval_duration_ns: Optional[int] = None
    eval_duration_ns: Optional[int] = None


class MessageEdit(BaseModel):
    content: str = Field(min_length=1)


class ChatRequest(BaseModel):
    conversation_id: Optional[int] = None
    content: str = Field(min_length=1)


class RegenerateRequest(BaseModel):
    conversation_id: int


class MemoryCreate(BaseModel):
    content: str = Field(min_length=1, max_length=2000)
    enabled: bool = True


class MemoryUpdate(BaseModel):
    content: Optional[str] = Field(default=None, min_length=1, max_length=2000)
    enabled: Optional[bool] = None


class MemoryOut(BaseModel):
    id: int
    content: str
    enabled: bool
    created_at: str
    updated_at: str


class SettingsOut(BaseModel):
    num_ctx: int
    temperature: float
    keep_alive: str
    model: str
    base_url: str
    allowed_num_ctx: list[int]


class SettingsUpdate(BaseModel):
    num_ctx: Optional[int] = None
    temperature: Optional[float] = Field(default=None, ge=0.0, le=2.0)
    keep_alive: Optional[str] = None


class ModelStatusOut(BaseModel):
    ollama_online: bool
    model_installed: bool
    model: str
    base_url: str
    error: Optional[str] = None
