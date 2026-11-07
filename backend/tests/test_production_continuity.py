"""Continuity policy and real FFmpeg boundary pixels; no external model calls."""

from io import BytesIO
from uuid import uuid4

import pytest
from app.core.errors import ValidationError
from app.infrastructure.media.render import extract_frame
from app.modules.production.continuity import preceding_continuation, require_clip_frames
from app.modules.production.prompts import shot_prompt
from app.modules.production.schemas import Board, ProductionScene, Shot
from PIL import Image

from tests.test_video_editor import sample


def board_pair():
    first = Shot(description="拿起杯子", end_state="杯子已到嘴边", duration=1)
    second = Shot(description="喝水", start_state="杯子在嘴边", duration=5)
    board = Board(scenes=[ProductionScene(title="厨房", shots=[first, second])])
    return board, first, second


def test_continuation_boundaries_and_explicit_conflicts():
    board, first, second = board_pair()
    assert preceding_continuation(board, first, {}) is None
    assert preceding_continuation(board, second, {}) is first
    assert preceding_continuation(board, second, {"scene_consistency": "independent"}) is None
    for field, value in [
        ("framing", "特写"),
        ("angle", "俯视"),
        ("environment", "室外"),
        ("character_ids", [uuid4()]),
        ("selected_image_id", uuid4()),
        ("reference_upload_id", uuid4()),
        ("source_scene_id", uuid4()),
    ]:
        changed = second.model_copy(update={field: value})
        board.scenes[0].shots[1] = changed
        assert preceding_continuation(board, changed, {}) is None
        changed.transition = "continue"
        with pytest.raises(ValidationError):
            preceding_continuation(board, changed, {})
    board.scenes[0].shots = [first]
    board.scenes.append(ProductionScene(title="街道", shots=[second]))
    assert preceding_continuation(board, second, {}) is None
    second.transition = "continue"
    with pytest.raises(ValidationError):
        preceding_continuation(board, second, {})


def test_prompt_cannot_bypass_continuity_and_short_output_is_rejected():
    board, first, second = board_pair()
    second.prompt = "缓缓喝水" * 200
    result = shot_prompt(board, board.scenes[0], second, [], continuing=True)
    assert len(result) <= 800
    assert "实际保留的最后一帧" in result and "缓缓喝水" in result
    assert "杯子在嘴边" in result
    assert require_clip_frames(first, 3000) == 30
    with pytest.raises(ValidationError):
        require_clip_frames(second, 3000)


@pytest.mark.asyncio
async def test_reference_is_last_kept_frame_not_raw_video_end(tmp_path):
    path = tmp_path / "source.mp4"
    await sample(path)
    # Source: red for 1s, then blue. A 1s editorial cut must pass red to the next clip.
    cut = Image.open(BytesIO(await extract_frame(path, 29))).getpixel((160, 120))
    raw_end = Image.open(BytesIO(await extract_frame(path, 89))).getpixel((160, 120))
    assert cut[0] > 200 and cut[2] < 30
    assert raw_end[2] > 200 and raw_end[0] < 30
    with pytest.raises(ValueError):
        await extract_frame(path, 100)


def test_portrait_is_not_the_scene_still_source():
    from app.modules.production.prompts import appearance_prose, still_operation

    character, portrait = uuid4(), uuid4()
    shot = Shot(
        character_ids=[character],
        reference_character_id=character,
        character_image_id=portrait,
        description="站在公寓门口",
    )
    scene = ProductionScene(title="公寓", shots=[shot])
    assert still_operation(scene, shot, {"character_consistency": "reference"}) == "text_to_image"
    assert appearance_prose({"概述": "黑色齐肩短发"}) == "黑色齐肩短发"
    shot.reference_asset_id = uuid4()
    assert still_operation(scene, shot, {}) == "image_to_image"


def test_scene_still_prioritizes_edit_and_start_state_not_video_actions():
    from app.modules.production.prompts import shot_image_prompt

    character = uuid4()
    shot = Shot(
        description="检查桌子然后走到窗前",
        start_state="蹲在书桌前，双手空着",
        prompt="打开抽屉，然后起身走向窗边" * 40,
        character_image_id=uuid4(),
        reference_character_id=character,
        character_ids=[character],
    )
    scene = ProductionScene(title="公寓书房", shots=[shot])
    prompt = shot_image_prompt(Board(scenes=[scene]), scene, shot, [], {})
    assert prompt.startswith("生成当前场景的完整电影首帧")
    assert "蹲在书桌前" in prompt and "公寓书房" in prompt
    assert "修改参考图" not in prompt
    assert "然后起身" not in prompt
    assert len(prompt) <= 800


def test_scene_recomposition_rejects_near_unchanged_reference():
    from app.infrastructure.ai.image_codec import png
    from app.modules.generation.service import scene_edit_unchanged

    original = Image.new("RGB", (512, 512), (60, 90, 110))
    reencoded = Image.new("RGB", (512, 512), (62, 92, 112))
    new_scene = Image.new("RGB", (512, 512), (140, 160, 100))
    assert scene_edit_unchanged(png(original), png(original))
    assert scene_edit_unchanged(png(original), png(reencoded))
    assert not scene_edit_unchanged(png(original), png(new_scene))


def test_long_take_requires_a_complete_chain_not_just_matching_style():
    from app.modules.production.continuity import validate_continuous_take

    board, first, second = board_pair()
    settings = {"scene_consistency": "continuous_take"}
    first.start_state = "手在桌边"
    second.start_state = first.end_state
    second.end_state = "放下杯子"
    second.transition = "continue"
    validate_continuous_take(board, settings)
    for field, value in [
        ("transition", "cut"),
        ("start_state", "重新拿起杯子"),
        ("selected_image_id", uuid4()),
        ("environment", "另一间房"),
    ]:
        changed = board.model_copy(deep=True)
        setattr(changed.scenes[0].shots[1], field, value)
        with pytest.raises(ValidationError):
            validate_continuous_take(changed, settings)
    board.scenes.append(ProductionScene(title="另一地点", shots=[]))
    with pytest.raises(ValidationError):
        validate_continuous_take(board, settings)
    # Existing editorial projects are never reinterpreted as long takes.
    validate_continuous_take(board, {"scene_consistency": "continuous"})


def test_long_take_prompt_keeps_one_event_and_exact_boundary_states():
    from app.modules.production.prompts import plan_prompt

    snapshot = {"story": {"title": "故事"}, "chapters": []}
    prompt = plan_prompt(snapshot, "", {"scene_consistency": "continuous_take"})
    assert "只能输出一个场景" in prompt
    assert "逐字复制前段end_state" in prompt
    assert "未覆盖的剧情" in prompt
    ordinary = plan_prompt(snapshot, "", {"scene_consistency": "continuous"})
    assert "本次为连续长镜头" not in ordinary


@pytest.mark.asyncio
async def test_long_take_does_not_reuse_video_without_actual_tail_provenance():
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from app.modules.production.media import ProductionMedia

    board, first, second = board_pair()
    first.start_state = "手在桌边"
    second.start_state = first.end_state
    second.end_state = "喝完水"
    second.transition = "continue"
    first.selected_video_id, second.selected_video_id = uuid4(), uuid4()
    row = SimpleNamespace(settings={"scene_consistency": "continuous_take"})
    service = SimpleNamespace(runs=AsyncMock(return_value=[]))
    media = ProductionMedia(service)
    with pytest.raises(ValidationError, match="没有尾帧续接记录"):
        await media.validate_continuation_versions(None, None, row, board)
    source = {"shot_id": str(first.id), "asset_id": str(first.selected_video_id), "frame": 29}
    service.runs.return_value = [
        SimpleNamespace(kind="video", shot_id=second.id, request={"continuation": source})
    ]
    service.run_view = AsyncMock(
        return_value=SimpleNamespace(output_asset_ids=[second.selected_video_id])
    )
    await media.validate_continuation_versions(None, None, row, board)
    first.selected_video_id = uuid4()
    with pytest.raises(ValidationError, match="前镜版本"):
        await media.validate_continuation_versions(None, None, row, board)


def test_text_scene_mode_does_not_reuse_portrait_or_emit_edit_instructions():
    from app.modules.production.prompts import continuity_frame, shot_image_prompt

    board, first, second = board_pair()
    first.character_image_id = second.character_image_id = uuid4()
    first.selected_image_id = uuid4()
    second.start_state = "坐在厨房桌旁"
    settings = {"character_consistency": "text"}
    assert continuity_frame(board.scenes[0], second, settings) is None
    prompt = shot_image_prompt(board, board.scenes[0], second, [], settings)
    assert "生成当前场景的完整电影首帧" in prompt
    assert "坐在厨房桌旁" in prompt
    assert "修改参考图" not in prompt
    assert second.character_image_id is not None  # Switching strategy preserves stored references.
