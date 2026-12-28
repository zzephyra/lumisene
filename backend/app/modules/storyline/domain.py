"""Plot rules that hold regardless of storage, transport or model provider."""

from datetime import UTC, datetime, timedelta

from app.core.errors import ValidationError, VersionConflictError

ACTIVE_STATUSES = ("queued", "running")
JOB_TIMEOUT = timedelta(minutes=15)
MAX_REPAIRS = 1
MAX_ITEMS = 300


def validate_summary_ranges(summary, references):
    previous_end = 0
    for reference in references:
        text = summary[reference.start : reference.end]
        if (
            reference.start < previous_end
            or reference.end > len(summary)
            or not text.strip()
            or text.splitlines() != [text]
        ):
            raise ValueError("引用必须按顺序排列且各自对应一段文字")
        previous_end = reference.end


def check_version(row, expected) -> None:
    if row.version != expected:
        raise VersionConflictError("内容已被更新，请保留草稿并重新载入")


def check_scene_people(payload, old, allowed: set[str]) -> None:
    """Deleted references may survive unchanged; newly introduced foreign IDs never may."""
    old_ids = set(old.character_ids) if old else set()
    old_blocks = {b["id"]: b for b in old.blocks} if old else {}
    if any(str(c) not in allowed | old_ids for c in payload.character_ids):
        raise ValidationError("出场人物必须属于当前剧本")
    check_summary_people(payload, old, allowed)
    for block in payload.blocks:
        if block.character_id and str(block.character_id) not in allowed:
            previous = old_blocks.get(str(block.id), {})
            if previous.get("character_id") != str(block.character_id):
                raise ValidationError("对白人物必须属于当前剧本")


def check_summary_people(payload, old, allowed: set[str]) -> None:
    old_mentions = {
        item["character_id"]
        for item in (old.summary_references if old else [])
        if item["kind"] == "character"
    }
    if any(
        ref.character_id and str(ref.character_id) not in allowed | old_mentions
        for ref in payload.summary_references
    ):
        raise ValidationError("正文引用的人物必须属于当前剧本")


def check_episode_request(request) -> None:
    if not request.episode_id or not request.expected_version or not request.scenes_version:
        raise ValidationError("请先保存本集大纲")
    if request.scene_id or request.block_id:
        raise ValidationError("分集规划不能指定局部场景")


def check_episode_ready(episode, request) -> None:
    if episode.kind != "episode" or not episode.summary.strip():
        raise ValidationError("分集规划需要一份已保存的大纲")
    check_version(episode, request.expected_version)
    if episode.scenes_version != request.scenes_version:
        raise VersionConflictError("本集场景已变化，请重新分析")


def check_scene_request(request, blocks: list[dict]) -> None:
    if request.operation == "inline_continue" and request.block_id:
        raise ValidationError("行内续写使用场景内容")
    if request.operation not in {"continue", "inline_continue"} and not request.block_id:
        raise ValidationError("请选择要修改的内容块")
    if request.block_id and find_block(blocks, request.block_id) is None:
        raise ValidationError("选中内容块不存在")


def find_block(blocks: list[dict], identity) -> int | None:
    return next((i for i, block in enumerate(blocks) if block["id"] == str(identity)), None)


def merge_blocks(blocks: list[dict], replacements: list[dict], request) -> list[dict]:
    """Append a continuation, or swap the selected block for its rewritten version."""
    merged = list(blocks)
    if request.operation == "continue":
        merged.extend(replacements)
        return merged
    index = find_block(merged, request.block_id)
    if index is None:
        raise VersionConflictError("原内容已不存在，请重新生成")
    merged[index : index + 1] = replacements
    return merged


def validate_result(result, request):
    if request.operation == "episode_plan":
        if len(result.chapters) != 1 or result.blocks or not result.chapters[0].scenes:
            raise ValueError("本集分场需要一组有序场景")
    elif request.operation == "outline":
        if len(result.chapters) != request.chapter_count or result.blocks:
            raise ValueError("章节数量或返回结构不符")
        if request.depth == "outline" and any(c.scenes for c in result.chapters):
            raise ValueError("大纲不得包含场景")
        if request.depth == "structure" and any(not c.scenes for c in result.chapters):
            raise ValueError("章节必须包含场景")
    elif not result.blocks or result.chapters:
        raise ValueError("局部生成必须只包含内容块")
    elif request.operation == "inline_continue" and (
        len(result.blocks) != 1
        or result.blocks[0].type != "narration"
        or not 1 <= len(result.blocks[0].content.strip()) <= 180
    ):
        raise ValueError("行内续写需要一段最多 180 字的短文")


def referenced_characters(result) -> set:
    scenes = [scene for chapter in result.chapters for scene in chapter.scenes]
    blocks = [*result.blocks, *(block for scene in scenes for block in scene.blocks)]
    return {identity for scene in scenes for identity in scene.character_ids} | {
        block.character_id for block in blocks if block.character_id
    }


def is_stalled(updated_at: datetime) -> bool:
    return updated_at < datetime.now(UTC) - JOB_TIMEOUT
