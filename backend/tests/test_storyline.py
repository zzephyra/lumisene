import asyncio
import json
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from app.infrastructure.ai.models import TextCompletion
from app.infrastructure.ai.text_completion import TextCompletionService
from app.infrastructure.db.session import create_db_engine, create_session_factory
from app.modules.auth.service import AuthService
from app.modules.characters.service import CharacterService
from app.modules.projects.service import ProjectService
from app.modules.stories.service import StoryService
from app.modules.storyline.ai import PlotAIService
from app.modules.storyline.models import PlotJob
from app.modules.storyline.prompts import PROMPT_LIMIT, build_prompt
from app.modules.storyline.schemas import PlotGenerateInput
from app.modules.storyline.service import StorylineService
from app.modules.uploads.service import UploadService

from tests.test_identity_projects import PASSWORD, _create_user, _login, _mutation_headers
from tests.test_model_configs import _grant, _publish, api, migrated_database  # noqa: F401
from tests.test_text_completions import text_api  # noqa: F401


def setup(client, settings):
    owner = asyncio.run(_create_user(settings, "plot@example.com", PASSWORD))
    _login(client, settings, owner.email, PASSWORD)
    headers = _mutation_headers(client, settings)
    project = client.post("/api/v1/projects", json={"name": "Plot"}, headers=headers).json()["id"]
    base = f"/api/v1/projects/{project}"
    story = client.post(base + "/stories", json={"title": "雨夜"}, headers=headers).json()["id"]
    return owner, headers, base + f"/stories/{story}", project


def test_crud_references_versions_sort_and_cascade(api):  # noqa: F811
    client, settings = api
    owner, h, base, project = setup(client, settings)
    root = base + "/plot"
    assert client.get(root + "/chapters").json() == {"version": 1, "items": []}
    c = client.post(root + "/chapters", json={"title": "初遇"}, headers=h).json()
    other = client.post(root + "/chapters", json={"title": "秘密"}, headers=h).json()
    order = client.get(root + "/chapters").json()
    assert (
        client.put(
            root + "/chapters/order",
            json={"ids": [other["id"], c["id"]], "expected_version": order["version"]},
            headers=h,
        ).status_code
        == 204
    )
    assert (
        client.put(
            root + "/chapters/order",
            json={"ids": [c["id"], other["id"]], "expected_version": order["version"]},
            headers=h,
        ).status_code
        == 409
    )
    person = client.post(base + "/characters", json={"name": "林夏"}, headers=h).json()
    block = {
        "id": str(uuid4()),
        "type": "dialogue",
        "character_id": person["id"],
        "content": "好久不见",
    }
    payload = {"title": "咖啡馆", "character_ids": [person["id"]], "blocks": [block]}
    scene = client.post(root + f"/chapters/{c['id']}/scenes", json=payload, headers=h)
    assert scene.status_code == 201, scene.text
    scene = scene.json()
    url = root + "/scenes/" + scene["id"]
    assert (
        client.patch(
            url, json={**payload, "expected_version": 1, "title": "新标题"}, headers=h
        ).status_code
        == 200
    )
    assert client.patch(url, json={**payload, "expected_version": 1}, headers=h).status_code == 409
    assert (
        client.patch(
            url, json={**payload, "expected_version": 2, "character_ids": [str(uuid4())]}, headers=h
        ).status_code
        == 422
    )
    assert (
        client.delete(
            base + f"/characters/{person['id']}?expected_version=1", headers=h
        ).status_code
        == 204
    )
    assert client.patch(url, json={**payload, "expected_version": 2}, headers=h).status_code == 200
    assert client.get(url).json()["blocks"][0]["content"] == "好久不见"
    other_story = client.post(
        f"/api/v1/projects/{project}/stories", json={"title": "别的剧本"}, headers=h
    ).json()["id"]
    assert (
        client.get(
            f"/api/v1/projects/{project}/stories/{other_story}/plot/scenes/{scene['id']}"
        ).status_code
        == 404
    )
    assert (
        client.delete(root + f"/chapters/{c['id']}?expected_version=1", headers=h).status_code
        == 204
    )
    assert client.get(url).status_code == 404
    outsider = asyncio.run(_create_user(settings, "outsider-plot@example.com", PASSWORD))
    _login(client, settings, outsider.email, PASSWORD)
    assert client.get(root + "/chapters").status_code in [403, 404]


def test_inline_summary_references_persist_with_scene_scope(api):  # noqa: F811
    client, settings = api
    _, headers, base, project = setup(client, settings)
    root = base + "/plot"
    chapter = client.post(root + "/chapters", json={"title": "雨夜"}, headers=headers).json()
    scene_list = root + f"/chapters/{chapter['id']}/scenes"
    person = client.post(base + "/characters", json={"name": "林夏"}, headers=headers).json()

    other = client.post(
        f"/api/v1/projects/{project}/stories", json={"title": "别的故事"}, headers=headers
    ).json()
    other_base = f"/api/v1/projects/{project}/stories/{other['id']}"
    foreign = client.post(other_base + "/characters", json={"name": "周远"}, headers=headers).json()
    person_ref = {"kind": "character", "start": 1, "end": 3, "character_id": person["id"]}
    place_ref = {"kind": "location", "start": 5, "end": 9, "character_id": None}
    payload = {
        "title": "重逢",
        "summary": "🌙林夏走进旧图书馆",
        "location": "咖啡馆",
        "time_of_day": "深夜",
    }
    foreign_refs = [{**person_ref, "character_id": foreign["id"]}]
    assert (
        client.post(
            scene_list, json={**payload, "summary_references": foreign_refs}, headers=headers
        ).status_code
        == 422
    )
    overlap = [person_ref, {**place_ref, "start": 2}]
    assert (
        client.post(
            scene_list, json={**payload, "summary_references": overlap}, headers=headers
        ).status_code
        == 422
    )

    refs = [person_ref, place_ref]
    response = client.post(
        scene_list, json={**payload, "summary_references": refs}, headers=headers
    )
    assert response.status_code == 201, response.text
    scene_url = root + f"/scenes/{response.json()['id']}"
    saved = client.get(scene_url).json()
    assert saved["summary_references"] == refs
    assert saved["summary"] == payload["summary"]
    assert saved["character_ids"] == []
    options = client.get(root + "/reference-options").json()
    assert set(options["locations"]) == {"咖啡馆", "旧图书馆"}
    assert options["times"] == ["深夜"]
    assert client.get(other_base + "/plot/reference-options").json() == {
        "locations": [],
        "times": [],
    }

    legacy_update = {**payload, "title": "新标题", "expected_version": saved["version"]}
    response = client.patch(scene_url, json=legacy_update, headers=headers)
    assert response.status_code == 200, response.text
    assert response.json()["summary_references"] == refs

    assert (
        client.delete(
            base + f"/characters/{person['id']}?expected_version=1", headers=headers
        ).status_code
        == 204
    )
    with_prefix = {
        **payload,
        "summary": "夜晚" + payload["summary"],
        "summary_references": [
            {**ref, "start": ref["start"] + 2, "end": ref["end"] + 2} for ref in refs
        ],
        "expected_version": response.json()["version"],
    }
    response = client.patch(scene_url, json=with_prefix, headers=headers)
    assert response.status_code == 200, response.text
    assert response.json()["summary_references"] == with_prefix["summary_references"]


class FakePlotClient:
    """Explicit test provider; never used by runtime."""

    def __init__(self, content):
        self.content = content

    async def complete(self, **kwargs):
        return self.content


async def execute(settings, job_id, result):
    engine = create_db_engine(settings)
    factory = create_session_factory(engine)
    projects = ProjectService(AuthService(settings))
    stories = StoryService(projects, UploadService(settings))
    service = TextCompletionService(settings, factory, FakePlotClient(json.dumps(result)))
    ai = PlotAIService(StorylineService(stories, CharacterService(projects, stories)), service)
    async with factory() as session:
        job = await session.get(PlotJob, UUID(job_id))
        completion = job.completion_id
    await service.execute(completion)
    await ai.collect(factory)
    await engine.dispose()


def test_inline_continuation_leaves_the_scene_unchanged_until_editor_save(text_api):  # noqa: F811
    client, settings = text_api
    owner, headers, base, _ = setup(client, settings)
    asyncio.run(_grant(settings, owner.email))
    model = _publish(client, settings, model_name="gpt-4o", capability="text_generation")
    assert (
        client.put(
            "/api/v1/admin/model-assignments/text_generation",
            json={"model_config_id": model["id"]},
            headers=headers,
        ).status_code
        == 200
    )
    root = base + "/plot"
    chapter = client.post(root + "/chapters", json={"title": "初遇"}, headers=headers).json()
    original = client.post(
        root + f"/chapters/{chapter['id']}/scenes",
        json={"title": "雨夜", "summary": "林夏推开门。"},
        headers=headers,
    ).json()
    response = client.post(
        root + "/jobs",
        json={
            "idea": "继续场景",
            "operation": "inline_continue",
            "scene_id": original["id"],
            "expected_version": original["version"],
        },
        headers={**headers, "Idempotency-Key": "inline-continue"},
    )
    assert response.status_code == 202, response.text
    identity = response.json()["id"]
    result = {
        "chapters": [],
        "blocks": [
            {"id": str(uuid4()), "type": "narration", "content": "角落里传来一阵轻响。"},
        ],
    }
    asyncio.run(execute(settings, identity, result))
    job = client.get(root + "/jobs").json()[0]
    assert job["status"] == "succeeded"
    assert job["result"]["blocks"][0]["content"] == result["blocks"][0]["content"]
    url = root + f"/scenes/{original['id']}"
    assert client.get(url).json() == original
    assert (
        client.post(
            root + f"/jobs/{identity}/apply",
            json={"result": result},
            headers=headers,
        ).status_code
        == 422
    )
    assert client.get(url).json() == original


def test_ai_preview_idempotence_and_explicit_append(text_api):  # noqa: F811
    client, settings = text_api
    owner, h, base, _ = setup(client, settings)
    asyncio.run(_grant(settings, owner.email))
    model = _publish(client, settings, model_name="gpt-4o", capability="text_generation")
    assert (
        client.put(
            "/api/v1/admin/model-assignments/text_generation",
            json={"model_config_id": model["id"]},
            headers=h,
        ).status_code
        == 200
    )
    root = base + "/plot"
    payload = {"idea": "雨夜重逢", "chapter_count": 1, "depth": "structure"}
    headers = {**h, "Idempotency-Key": "plot-1"}
    response = client.post(root + "/jobs", json=payload, headers=headers)
    assert response.status_code == 202, response.text
    job = response.json()
    assert client.post(root + "/jobs", json=payload, headers=headers).json()["id"] == job["id"]
    result = {
        "chapters": [
            {"title": "初遇", "summary": "雨夜", "scenes": [{"title": "咖啡馆", "summary": "重逢"}]}
        ],
        "blocks": [],
    }
    asyncio.run(execute(settings, job["id"], result))
    assert client.get(root + "/jobs").json()[0]["status"] == "succeeded"
    assert client.get(root + "/chapters").json()["items"] == []
    apply = root + f"/jobs/{job['id']}/apply"
    response = client.post(apply, json={"result": result}, headers=h)
    assert response.status_code == 200, response.text
    assert client.post(apply, json={"result": result}, headers=h).status_code == 200
    assert len(client.get(root + "/chapters").json()["items"]) == 1


def test_episode_plan_keeps_original_chapters_and_applies_only_after_review(text_api):  # noqa: F811
    client, settings = text_api
    owner, headers, base, project = setup(client, settings)
    asyncio.run(_grant(settings, owner.email))
    model = _publish(client, settings, model_name="gpt-4o", capability="text_generation")
    assert (
        client.put(
            "/api/v1/admin/model-assignments/text_generation",
            json={"model_config_id": model["id"]},
            headers=headers,
        ).status_code
        == 200
    )
    root = base + "/plot"
    original = client.post(root + "/chapters", json={"title": "原章节"}, headers=headers).json()
    person = client.post(base + "/characters", json={"name": "林夏"}, headers=headers).json()
    body = {
        "kind": "episode",
        "title": "雨夜来信",
        "summary": "林夏进入实验楼",
        "source_chapter_ids": [original["id"]],
        "summary_references": [
            {"kind": "character", "start": 0, "end": 2, "character_id": person["id"]},
            {"kind": "location", "start": 4, "end": 7},
        ],
    }
    saved = client.post(root + "/chapters", json=body, headers=headers)
    assert saved.status_code == 201, saved.text
    episode = saved.json()
    assert [c["id"] for c in client.get(root + "/chapters").json()["items"]] == [original["id"]]
    assert client.get(root + "/chapters?kind=episode").json()["items"] == [episode]
    assert "实验楼" in client.get(root + "/reference-options").json()["locations"]
    scene_path = root + f"/chapters/{episode['id']}/scenes"
    request = {
        "idea": "分析本集",
        "operation": "episode_plan",
        "episode_id": episode["id"],
        "expected_version": episode["version"],
        "scenes_version": client.get(scene_path).json()["version"],
    }
    queued = client.post(
        root + "/jobs", json=request, headers={**headers, "Idempotency-Key": "episode-plan"}
    )
    assert queued.status_code == 202, queued.text
    job = queued.json()
    script = "林夏攥着纸条推开实验楼的门。\n林夏：有人在吗？"
    reply = {
        "episode_title": "雨夜来信",
        "scene_count": 1,
        "scenes": [
            {
                "sequence": 1,
                "title": "实验楼入口",
                "script": script,
                "location": {"asset_id": None, "name": "实验楼"},
                "time": "雨夜",
                "environment_type": "mixed",
                "characters": [
                    {"asset_id": person["id"], "name": "林夏"},
                    {"asset_id": None, "name": "保安"},
                ],
                "props": [{"asset_id": None, "name": "纸条"}],
                "dialogues": [{"sequence": 1, "content": "有人在吗？", "emotion": "nervous"}],
            }
        ],
        "ending_hook": "灯突然熄灭",
        "warnings": ["补了前往实验楼的动机。"],
    }
    asyncio.run(execute(settings, job["id"], reply))
    result = client.get(root + "/jobs").json()[0]["result"]
    assert result["notes"] == ["补了前往实验楼的动机。", "结尾悬念：灯突然熄灭"]
    assert result["props"] == [{"name": "纸条", "usage": "用于：实验楼入口"}]
    [proposed] = result["chapters"][0]["scenes"]
    assert proposed["summary"] == script
    assert (proposed["location"], proposed["time_of_day"]) == ("实验楼", "雨夜")
    assert proposed["setting"] == ""
    assert proposed["character_ids"] == [person["id"]]
    episode_jobs = client.get(root + "/jobs", params={"episode_id": episode["id"]}).json()
    assert [item["id"] for item in episode_jobs] == [job["id"]]
    assert episode_jobs[0]["result"]["props"] == result["props"]
    assert client.get(scene_path).json()["items"] == []
    apply = root + f"/jobs/{job['id']}/apply"
    assert client.post(apply, json={"result": result}, headers=headers).status_code == 200
    assert client.post(apply, json={"result": result}, headers=headers).status_code == 200
    assert [s["title"] for s in client.get(scene_path).json()["items"]] == ["实验楼入口"]
    assert client.get(root + f"/chapters/{original['id']}/scenes").json()["items"] == []
    production = client.post(
        f"/api/v1/projects/{project}/productions",
        json={
            "story_id": base.split("/")[-1],
            "title": episode["title"],
            "selections": [{"chapter_id": episode["id"]}],
        },
        headers=headers,
    )
    assert production.status_code == 201, production.text
    selected = production.json()["snapshot"]["chapters"]
    assert [c["id"] for c in selected] == [episode["id"]]
    assert selected[0]["scenes"][0]["title"] == "实验楼入口"


def breakdown_context(**episode):
    return {
        "story": {"title": "我的老师", "description": None},
        "characters": [{"id": "c1", "name": "周远", "profile": {"personality": {"核心": "冷静"}}}],
        "relationships": [],
        "chapters": [],
        "episode": {
            "number": 2,
            "title": "雨夜",
            "outline": "大纲里的 {{characters}} 与 {花括号}",
            "references": [],
            "source_chapters": [],
            "previous_episode": None,
            "next_episode": None,
            "existing_scenes": [],
            **episode,
        },
    }


def test_scene_breakdown_prompt_fills_inputs_without_expanding_story_text():
    request = PlotGenerateInput(idea="补齐动机", operation="episode_plan")
    prompt = build_prompt(request, breakdown_context())
    assert "本集原始大纲：大纲里的 {{characters}} 与 {花括号}" in prompt
    assert "当前集数：2" in prompt and "冷静" in prompt and "补齐动机" in prompt
    assert "故事类型：未提供" in prompt
    assert '"dialogue_sequences": [1]' in prompt
    assert "{{project_name}}" not in prompt


def test_scene_breakdown_prompt_drops_oldest_scenes_before_the_outline():
    request = PlotGenerateInput(idea="分场", operation="episode_plan")
    scenes = [f"场景{i}：" + "雨" * 170 for i in range(200)]
    prompt = build_prompt(request, breakdown_context(outline="完整大纲", existing_scenes=scenes))
    assert len(prompt) <= PROMPT_LIMIT
    assert "完整大纲" in prompt and "场景199：" in prompt and "场景0：" not in prompt


def test_other_operations_keep_their_own_instructions():
    context = breakdown_context()
    context.pop("episode")
    prompt = build_prompt(PlotGenerateInput(idea="续写", operation="inline_continue"), context)
    assert "inline_continue 紧接 scene.summary" in prompt
    assert "智能分场" not in prompt


def test_invalid_output_is_repaired_once(text_api):  # noqa: F811
    client, settings = text_api
    owner, h, base, _ = setup(client, settings)
    asyncio.run(_grant(settings, owner.email))
    model = _publish(client, settings, model_name="gpt-4o", capability="text_generation")
    client.put(
        "/api/v1/admin/model-assignments/text_generation",
        json={"model_config_id": model["id"]},
        headers=h,
    )
    root = base + "/plot"
    job = client.post(
        root + "/jobs",
        json={"idea": "故事", "chapter_count": 1},
        headers={**h, "Idempotency-Key": "bad"},
    ).json()
    asyncio.run(execute(settings, job["id"], {"bad": True}))
    assert client.get(root + "/jobs").json()[0]["status"] == "queued"
    asyncio.run(execute(settings, job["id"], {"bad": True}))
    assert client.get(root + "/jobs").json()[0]["status"] == "failed"
    assert client.get(root + "/chapters").json()["items"] == []


def test_ai_local_apply_rejects_newer_human_edit(text_api):  # noqa: F811
    client, settings = text_api
    owner, h, base, _ = setup(client, settings)
    asyncio.run(_grant(settings, owner.email))
    model = _publish(client, settings, model_name="gpt-4o", capability="text_generation")
    client.put(
        "/api/v1/admin/model-assignments/text_generation",
        json={"model_config_id": model["id"]},
        headers=h,
    )
    root = base + "/plot"
    chapter = client.post(root + "/chapters", json={"title": "初遇"}, headers=h).json()
    block = {"id": str(uuid4()), "type": "action", "content": "走进咖啡馆"}
    payload = {"title": "雨夜", "blocks": [block]}
    scene = client.post(root + f"/chapters/{chapter['id']}/scenes", json=payload, headers=h).json()
    request = {
        "idea": "丰富动作",
        "operation": "action",
        "scene_id": scene["id"],
        "block_id": block["id"],
        "expected_version": 1,
    }
    job = client.post(
        root + "/jobs", json=request, headers={**h, "Idempotency-Key": "local"}
    ).json()
    result = {
        "chapters": [],
        "blocks": [{"id": str(uuid4()), "type": "action", "content": "她推开门，抖落肩上的雨水。"}],
    }
    asyncio.run(execute(settings, job["id"], result))
    assert (
        client.patch(
            root + "/scenes/" + scene["id"],
            json={**payload, "title": "人工修改", "expected_version": 1},
            headers=h,
        ).status_code
        == 200
    )
    assert (
        client.post(
            root + f"/jobs/{job['id']}/apply", json={"result": result}, headers=h
        ).status_code
        == 409
    )
    assert client.get(root + "/scenes/" + scene["id"]).json()["title"] == "人工修改"
    assert not client.get(root + "/jobs").json()[0]["applied"]


def block_job(text_api, operation):  # noqa: F811
    """A scene with two saved blocks and one queued job against its first block."""
    client, settings = text_api
    owner, h, base, _ = setup(client, settings)
    asyncio.run(_grant(settings, owner.email))
    model = _publish(client, settings, model_name="gpt-4o", capability="text_generation")
    client.put(
        "/api/v1/admin/model-assignments/text_generation",
        json={"model_config_id": model["id"]},
        headers=h,
    )
    root = base + "/plot"
    chapter = client.post(root + "/chapters", json={"title": "初遇"}, headers=h).json()
    blocks = [{"id": str(uuid4()), "type": "action", "content": text} for text in ("推门", "落座")]
    scene = client.post(
        root + f"/chapters/{chapter['id']}/scenes",
        json={"title": "雨夜", "location": "咖啡馆", "blocks": blocks},
        headers=h,
    ).json()
    request = {
        "idea": "丰富动作",
        "operation": operation,
        "scene_id": scene["id"],
        "expected_version": 1,
        **({} if operation == "continue" else {"block_id": blocks[0]["id"]}),
    }
    job = client.post(root + "/jobs", json=request, headers={**h, "Idempotency-Key": "b"}).json()
    return client, settings, h, root, scene, job


@pytest.mark.parametrize(
    ("operation", "expected"),
    [("polish", ["新内容", "落座"]), ("continue", ["推门", "落座", "新内容"])],
)
def test_block_results_replace_the_selection_or_append(text_api, operation, expected):  # noqa: F811
    client, settings, h, root, scene, job = block_job(text_api, operation)
    result = {"blocks": [{"id": str(uuid4()), "type": "action", "content": "新内容"}]}
    asyncio.run(execute(settings, job["id"], result))
    response = client.post(root + f"/jobs/{job['id']}/apply", json={"result": result}, headers=h)
    assert response.status_code == 200, response.text
    saved = client.get(root + "/scenes/" + scene["id"]).json()
    assert [b["content"] for b in saved["blocks"]] == expected
    assert (saved["title"], saved["location"], saved["version"]) == ("雨夜", "咖啡馆", 2)


def test_result_naming_an_unknown_character_is_repaired_then_rejected(text_api):  # noqa: F811
    client, settings, _, root, _, job = block_job(text_api, "continue")
    line = {"id": str(uuid4()), "type": "dialogue", "content": "你好"}
    result = {"blocks": [{**line, "character_id": str(uuid4())}]}
    asyncio.run(execute(settings, job["id"], result))
    assert client.get(root + "/jobs").json()[0]["status"] == "queued"
    asyncio.run(execute(settings, job["id"], result))
    failed = client.get(root + "/jobs").json()[0]
    assert (failed["status"], failed["result"]) == ("failed", None)
    assert "已修复一次" in failed["error"]


@pytest.mark.parametrize(
    ("completion", "minutes", "status"),
    [("running", 1, "running"), ("running", 16, "failed"), ("failed", 1, "failed")],
)
def test_job_follows_its_text_completion(text_api, completion, minutes, status):  # noqa: F811
    client, settings, _, root, _, job = block_job(text_api, "polish")

    async def follow():
        engine = create_db_engine(settings)
        factory = create_session_factory(engine)
        projects = ProjectService(AuthService(settings))
        stories = StoryService(projects, UploadService(settings))
        plots = StorylineService(stories, CharacterService(projects, stories))
        async with factory() as session:
            row = await session.get(PlotJob, UUID(job["id"]))
            text = await session.get(TextCompletion, row.completion_id)
            text.status = completion
            text.updated_at = datetime.now(UTC) - timedelta(minutes=minutes)
            await session.commit()
        await PlotAIService(plots, TextCompletionService(settings, factory)).collect(factory)
        await engine.dispose()

    asyncio.run(follow())
    current = client.get(root + "/jobs").json()[0]
    assert current["status"] == status
    assert bool(current["error"]) == (status == "failed")
