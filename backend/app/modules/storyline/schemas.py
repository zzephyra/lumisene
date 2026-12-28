"""Versioned storyline documents; dialogue stores IDs rather than duplicated names."""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.modules.storyline.domain import validate_summary_ranges


class PlotTextInput(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    summary: str = Field(default="", max_length=4000)
    status: Literal["draft", "completed"] = "draft"


class SceneBlock(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: UUID
    type: Literal["action", "dialogue", "narration"]
    content: str = Field(max_length=10000)
    character_id: UUID | None = None

    @model_validator(mode="after")
    def reference(self):
        if self.type == "dialogue" and self.character_id is None:
            raise ValueError("对白必须选择人物")
        if self.type != "dialogue":
            self.character_id = None
        return self


class SceneSummaryReference(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["character", "location", "time", "setting"]
    start: int = Field(ge=0)
    end: int = Field(ge=1)
    character_id: UUID | None = None

    @model_validator(mode="after")
    def validate_reference(self):
        if self.end <= self.start:
            raise ValueError("引用范围必须包含文字")
        if (self.kind == "character") != (self.character_id is not None):
            raise ValueError("人物引用必须提供人物 ID")
        return self


class SceneReferenceOptions(BaseModel):
    locations: list[str]
    times: list[str]


class ChapterInput(PlotTextInput):
    kind: Literal["chapter", "episode"] = "chapter"
    summary_references: list[SceneSummaryReference] = Field(default_factory=list, max_length=4000)
    source_chapter_ids: list[UUID] = Field(default_factory=list, max_length=12)

    @model_validator(mode="after")
    def validate_episode_outline(self):
        validate_summary_ranges(self.summary, self.summary_references)
        if len(set(self.source_chapter_ids)) != len(self.source_chapter_ids):
            raise ValueError("来源章节不可重复")
        return self


class ChapterUpdate(ChapterInput):
    expected_version: int = Field(ge=1)


class ChapterView(ChapterInput):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    version: int
    order_index: int
    scene_count: int = 0
    created_at: datetime
    updated_at: datetime


class SceneInput(PlotTextInput):
    location: str = Field(default="", max_length=200)
    time_of_day: str = Field(default="", max_length=80)
    setting: Literal["", "interior", "exterior"] = ""
    character_ids: list[UUID] = Field(default_factory=list, max_length=100)
    summary_references: list[SceneSummaryReference] = Field(default_factory=list, max_length=4000)
    schema_version: Literal[1] = 1
    blocks: list[SceneBlock] = Field(default_factory=list, max_length=300)

    @model_validator(mode="after")
    def validate_summary_references(self):
        validate_summary_ranges(self.summary, self.summary_references)
        return self

    @model_validator(mode="after")
    def unique_blocks(self):
        if len({b.id for b in self.blocks}) != len(self.blocks):
            raise ValueError("内容块 ID 不能重复")
        if sum(len(b.content) for b in self.blocks) > 100000:
            raise ValueError("场景正文超过 100000 字符")
        return self


class SceneUpdate(SceneInput):
    expected_version: int = Field(ge=1)


class SceneView(SceneInput):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    chapter_id: UUID
    version: int
    order_index: int
    created_at: datetime
    updated_at: datetime


class ReorderInput(BaseModel):
    ids: list[UUID] = Field(max_length=1000)
    expected_version: int = Field(ge=1)


class ChapterList(BaseModel):
    version: int
    items: list[ChapterView]


class SceneList(BaseModel):
    version: int
    items: list[SceneView]


class GeneratedChapter(PlotTextInput):
    scenes: list[SceneInput] = Field(default_factory=list, max_length=10)


class EpisodeProp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=80)
    usage: str = Field(default="", max_length=180)


class PlotResult(BaseModel):
    model_config = ConfigDict(extra="forbid")
    chapters: list[GeneratedChapter] = Field(default_factory=list, max_length=10)
    blocks: list[SceneBlock] = Field(default_factory=list, max_length=100)
    notes: list[Annotated[str, Field(max_length=300)]] = Field(default_factory=list, max_length=8)
    props: list[EpisodeProp] = Field(default_factory=list, max_length=12)


class PlotGenerateInput(BaseModel):
    idea: str = Field(min_length=1, max_length=3000)
    chapter_count: int = Field(default=3, ge=1, le=10)
    style: str = Field(default="", max_length=120)
    depth: Literal["outline", "structure"] = "structure"
    operation: Literal[
        "outline",
        "episode_plan",
        "continue",
        "inline_continue",
        "polish",
        "action",
        "dialogue",
        "rewrite",
    ] = "outline"
    episode_id: UUID | None = None
    scenes_version: int | None = Field(default=None, ge=1)
    scene_id: UUID | None = None
    block_id: UUID | None = None
    expected_version: int | None = Field(default=None, ge=1)


class PlotJobView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    status: Literal["queued", "running", "succeeded", "failed", "canceled"]
    error: str | None
    result: PlotResult | None
    applied: bool
    request: PlotGenerateInput
    created_at: datetime


class ApplyPlotInput(BaseModel):
    result: PlotResult
