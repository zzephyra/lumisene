from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.modules.stories.styles import VisualStyle

AspectRatio = Literal["9:16", "16:9"]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class StoryInput(_Strict):
    title: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=4000)
    cover_upload_id: UUID | None = None
    visual_style: VisualStyle | None = None


class StoryCreate(StoryInput):
    aspect_ratio: AspectRatio | None = None


class StoryUpdate(StoryInput):
    """The frame ratio is fixed at creation, so it is not accepted here."""

    expected_version: int = Field(ge=1)


class StoryView(BaseModel):
    id: UUID
    project_id: UUID
    title: str
    description: str | None
    cover_upload_id: UUID | None
    cover_url: str | None
    visual_style: VisualStyle | None
    aspect_ratio: AspectRatio | None
    version: int
    created_at: datetime
    updated_at: datetime


class StoryPage(BaseModel):
    items: list[StoryView]
    next_cursor: str | None
