"""Structural shot review. Same place with a new action is not a duplicate."""

import re
from difflib import SequenceMatcher

from app.modules.production.schemas import Board, Shot

_CLONE = re.compile(r"（\d+/\d+）$")


def find_duplicates(board: Board) -> list[str]:
    shots = [shot for scene in board.scenes for shot in scene.shots]
    notes: list[str] = []
    for index, left in enumerate(shots):
        for right_index, right in enumerate(shots[index + 1 :], index + 1):
            if _same_picture(left, right):
                notes.append(
                    f"镜头 {index + 1:02d} 与镜头 {right_index + 1:02d} 内容相似，建议检查。"
                    "请改写动作、合并镜头，或重新规划不同事件。"
                )
    return notes[:12]


def _same_picture(left: Shot, right: Shot) -> bool:
    left_motion = _motion(left)
    right_motion = _motion(right)
    description = SequenceMatcher(None, _text(left.description), _text(right.description)).ratio()
    action = SequenceMatcher(None, left_motion, right_motion).ratio()
    prompt = SequenceMatcher(None, _text(left.prompt), _text(right.prompt)).ratio()
    same_camera = _text(left.framing) == _text(right.framing) and _text(left.movement) == _text(
        right.movement
    )
    copied_prompt = len(_text(left.prompt)) >= 12 and prompt == 1
    copied_description = len(_text(left.description)) >= 8 and description == 1
    if left.narrative_role != right.narrative_role or _text(left.emotion) != _text(right.emotion):
        return False
    if not same_camera or _text(left.angle) != _text(right.angle):
        return False
    if left.action and right.action and _text(left.action) != _text(right.action):
        return False
    if copied_prompt and copied_description:
        return True
    if len(left_motion) < 8 or len(right_motion) < 8:
        return False
    # A shared location is not enough. The action has to stay essentially the same.
    return same_camera and action >= 0.72 and description >= 0.62


def _text(value: str) -> str:
    return _CLONE.sub("", "".join(value.split())).casefold()


def _motion(shot: Shot) -> str:
    return _text(shot.action + shot.description)


def preceding_continuation(board: Board, shot: Shot, settings: dict) -> Shot | None:
    """Resolve a continuation dependency, never infer a link across a scene cut."""
    from app.core.errors import ValidationError

    explicit = shot.transition == "continue"
    if shot.transition == "cut" or (
        not explicit and settings.get("scene_consistency", "continuous") == "independent"
    ):
        return None
    scene = next(c for c in board.scenes if any(s.id == shot.id for s in c.shots))
    index = next(i for i, s in enumerate(scene.shots) if s.id == shot.id)
    previous = scene.shots[index - 1] if index else None
    compatible = previous is not None and (
        previous.source_scene_id == shot.source_scene_id
        and set(previous.character_ids) == set(shot.character_ids)
        and previous.character_image_id == shot.character_image_id
        and _text(previous.environment) == _text(shot.environment)
        and _text(previous.framing) == _text(shot.framing)
        and _text(previous.angle) == _text(shot.angle)
        and not (shot.selected_image_id or shot.reference_asset_id or shot.reference_upload_id)
    )
    if explicit and not compatible:
        raise ValidationError(
            "连续镜头必须有同场景、同人物与机位的前镜，且不能另选首帧或环境参考；请改为切镜或调整配置"
        )
    return previous if compatible else None


def planned_frames(shot: Shot) -> int:
    return max(1, round(shot.duration * 30))


def require_clip_frames(shot: Shot, duration_ms: int | None) -> int:
    from app.core.errors import ValidationError

    if not duration_ms or int(duration_ms * 30 / 1000) < planned_frames(shot):
        raise ValidationError(
            "镜头视频短于计划时长，请重新生成或调整镜头时长；不会自动循环或冻结补足"
        )
    return planned_frames(shot)


def validate_continuous_take(board: Board, settings: dict) -> None:
    """An explicit long take cannot silently fall back to independent first frames."""
    from app.core.errors import ValidationError

    if settings.get("scene_consistency") != "continuous_take":
        return
    if len(board.scenes) != 1 or not board.scenes[0].shots:
        raise ValidationError("连续长镜头只能包含一个场景，请选择一个连续事件重新规划")
    shots = board.scenes[0].shots
    for index, shot in enumerate(shots):
        if not shot.start_state.strip() or not shot.end_state.strip():
            raise ValidationError("连续长镜头必须填写每段的起始与结束状态，请重新规划")
        if not index:
            if shot.transition == "continue":
                raise ValidationError("连续长镜头第一段没有前镜，请将第一段设为切镜")
            continue
        if shot.transition != "continue":
            raise ValidationError("连续长镜头中后续片段必须接前段尾帧，不能切镜；请重新规划")
        preceding_continuation(board, shot, settings)
        if _text(shot.start_state) != _text(shots[index - 1].end_state):
            raise ValidationError("后段起始状态必须与前段结束状态一致，请重新规划连续动作")
