"""What the model returns, kept apart from the API schemas it is translated into."""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.modules.storyline.schemas import (
    EpisodeProp,
    GeneratedChapter,
    PlotGenerateInput,
    PlotResult,
    SceneInput,
)


class BreakdownCharacter(BaseModel):
    asset_id: UUID | None = None


class BreakdownAsset(BaseModel):
    name: str = ""


class BreakdownScene(BaseModel):
    title: str
    script: str = Field(min_length=1)
    location: BreakdownAsset = Field(default_factory=BreakdownAsset)
    time: str = ""
    environment_type: Literal["interior", "exterior", "mixed"] = "mixed"
    characters: list[BreakdownCharacter] = Field(default_factory=list)
    props: list[BreakdownAsset] = Field(default_factory=list)


class SceneBreakdown(BaseModel):
    """The part of the scene breakdown reply that a stored scene can hold."""

    scenes: list[BreakdownScene] = Field(min_length=1, max_length=10)
    ending_hook: str = ""
    warnings: list[str] = Field(default_factory=list)

    def to_plot_result(self, title: str) -> PlotResult:
        usage: dict[str, list[str]] = {}
        for scene in self.scenes:
            for prop in scene.props:
                if name := prop.name.strip()[:80]:
                    usage.setdefault(name, []).append(scene.title)
        notes = [note.strip()[:300] for note in self.warnings if note.strip()][:7]
        if self.ending_hook.strip():
            notes.append(("结尾悬念：" + self.ending_hook.strip())[:300])
        return PlotResult(
            chapters=[
                GeneratedChapter(
                    title=title,
                    scenes=[
                        SceneInput(
                            title=scene.title,
                            summary=scene.script,
                            location=scene.location.name[:200],
                            time_of_day=scene.time[:80],
                            setting=""
                            if scene.environment_type == "mixed"
                            else scene.environment_type,
                            character_ids=list(
                                dict.fromkeys(c.asset_id for c in scene.characters if c.asset_id)
                            ),
                        )
                        for scene in self.scenes
                    ],
                )
            ],
            notes=notes,
            props=[
                EpisodeProp(name=name, usage=("用于：" + "、".join(dict.fromkeys(titles)))[:180])
                for name, titles in list(usage.items())[:12]
            ],
        )


def parse_result(content: str, request: PlotGenerateInput) -> PlotResult:
    """Translate a model reply into the preview shape stored on the job."""
    if request.operation == "episode_plan":
        return SceneBreakdown.model_validate_json(content).to_plot_result("本集分场")
    return PlotResult.model_validate_json(content)
