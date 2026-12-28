import asyncio
from types import SimpleNamespace
from uuid import uuid4

from app.infrastructure.db.session import create_db_engine, create_session_factory
from app.modules.characters.images import character_sheet_source, merge_sheet_fields
from app.modules.stories.styles import STYLE_NAMES, VisualStyle
from app.modules.uploads.models import UploadFile

from tests.test_identity_projects import PASSWORD, _create_user, _login, _mutation_headers
from tests.test_model_configs import api, migrated_database  # noqa: F401


def test_story_crud_order_cover_and_project_scope(api):  # noqa: F811
    client, settings = api
    owner = asyncio.run(_create_user(settings, f"story-{uuid4()}@example.com", PASSWORD))
    _login(client, settings, owner.email, PASSWORD)
    headers = _mutation_headers(client, settings)
    project = client.post("/api/v1/projects", json={"name": "剧本空间"}, headers=headers)
    project = project.json()["id"]
    other = client.post("/api/v1/projects", json={"name": "其他空间"}, headers=headers)
    other = other.json()["id"]
    root = f"/api/v1/projects/{project}"
    first = client.post(root + "/stories", json={"title": " 第一集 "}, headers=headers)
    assert first.status_code == 201, first.text
    first = first.json()
    assert first["title"] == "第一集"
    assert first["cover_url"] is None
    second = client.post(
        root + "/stories",
        json={"title": "第二集", "description": "雨夜重逢"},
        headers=headers,
    ).json()
    listed = client.get(root + "/stories?limit=1").json()
    assert listed["items"][0]["id"] == second["id"]
    assert listed["next_cursor"]
    edited = client.patch(
        root + "/stories/" + first["id"],
        json={"title": "第一集", "description": "改过的介绍", "expected_version": 1},
        headers=headers,
    )
    assert edited.status_code == 200, edited.text
    assert (
        client.patch(
            root + "/stories/" + first["id"],
            json={"title": "第一集", "expected_version": 1},
            headers=headers,
        ).status_code
        == 409
    )
    ordered = client.get(root + "/stories").json()["items"]
    assert [item["title"] for item in ordered] == ["第一集", "第二集"]
    assert client.get(f"/api/v1/projects/{other}/stories/{first['id']}").status_code == 404
    cover = asyncio.run(_image(settings, owner.id))
    other_user = asyncio.run(_create_user(settings, f"cover-{uuid4()}@example.com", PASSWORD))
    stranger = asyncio.run(_image(settings, other_user.id))
    covered = client.patch(
        root + "/stories/" + second["id"],
        json={
            "title": "第二集",
            "cover_upload_id": str(cover),
            "expected_version": second["version"],
        },
        headers=headers,
    )
    assert covered.status_code == 200, covered.text
    assert covered.json()["cover_url"] == "https://cdn.example/cover.png"
    assert (
        client.post(
            root + "/stories",
            json={"title": "无效封面", "cover_upload_id": str(stranger)},
            headers=headers,
        ).status_code
        == 404
    )
    assert (
        client.delete(
            root + "/stories/" + first["id"] + "?expected_version=2", headers=headers
        ).status_code
        == 204
    )
    assert client.get(root + "/stories/" + first["id"]).status_code == 404


def test_story_format_is_fixed_and_used_by_productions(api):  # noqa: F811
    client, settings = api
    owner = asyncio.run(_create_user(settings, f"format-{uuid4()}@example.com", PASSWORD))
    _login(client, settings, owner.email, PASSWORD)
    headers = _mutation_headers(client, settings)
    project = client.post("/api/v1/projects", json={"name": "风格空间"}, headers=headers).json()
    root = f"/api/v1/projects/{project['id']}"
    chosen = {"title": "雨夜回声", "visual_style": "chinese_3d", "aspect_ratio": "16:9"}
    created = client.post(root + "/stories", json=chosen, headers=headers)
    assert created.status_code == 201, created.text
    story = created.json()
    assert (story["visual_style"], story["aspect_ratio"]) == ("chinese_3d", "16:9")

    for invalid in ({"visual_style": "unknown"}, {"aspect_ratio": "1:1"}):
        rejected = client.post(root + "/stories", json={**chosen, **invalid}, headers=headers)
        assert rejected.status_code == 422

    path = root + "/stories/" + story["id"]
    locked = client.patch(
        path,
        json={"title": "雨夜回声", "aspect_ratio": "9:16", "expected_version": 1},
        headers=headers,
    )
    assert locked.status_code == 422
    renamed = client.patch(
        path, json={"title": "雨夜", "expected_version": 1}, headers=headers
    ).json()
    assert (renamed["visual_style"], renamed["aspect_ratio"]) == ("chinese_3d", "16:9")

    production = client.post(
        root + "/productions",
        json={"story_id": story["id"], "title": "成片", "settings": {"aspect_ratio": "9:16"}},
        headers=headers,
    )
    assert production.status_code == 201, production.text
    production = production.json()
    assert production["settings"]["aspect_ratio"] == "16:9"
    assert production["settings"]["visual_style"] == "国漫3D"
    saved = client.put(
        root + f"/productions/{production['id']}/settings",
        json={
            "expected_version": production["version"],
            "settings": {"aspect_ratio": "1:1", "visual_style": "手绘胶片感"},
        },
        headers=headers,
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["settings"]["aspect_ratio"] == "16:9"
    assert saved.json()["settings"]["visual_style"] == "手绘胶片感"


def test_story_without_format_keeps_production_choices(api):  # noqa: F811
    client, settings = api
    owner = asyncio.run(_create_user(settings, f"legacy-{uuid4()}@example.com", PASSWORD))
    _login(client, settings, owner.email, PASSWORD)
    headers = _mutation_headers(client, settings)
    project = client.post("/api/v1/projects", json={"name": "旧故事"}, headers=headers).json()
    root = f"/api/v1/projects/{project['id']}"
    story = client.post(root + "/stories", json={"title": "旧故事"}, headers=headers).json()
    assert story["visual_style"] is None and story["aspect_ratio"] is None
    production = client.post(
        root + "/productions",
        json={"story_id": story["id"], "title": "成片", "settings": {"aspect_ratio": "1:1"}},
        headers=headers,
    ).json()
    assert production["settings"]["aspect_ratio"] == "1:1"
    assert production["settings"]["visual_style"] == ""


def test_character_sheet_uses_the_story_style():
    character = SimpleNamespace(name="林夏", title="", occupation="", profile_data={})
    styled = SimpleNamespace(description="一场雨。", visual_style="ink_wash")
    source = character_sheet_source(character, styled, "")
    assert merge_sheet_fields(source, {"visual_style": "写实"})["visual_style"] == "中国水墨"


def test_every_style_has_a_name():
    assert set(STYLE_NAMES) == set(VisualStyle)


async def _image(settings, user_id):
    engine = create_db_engine(settings)
    try:
        async with create_session_factory(engine)() as session:
            upload = UploadFile(
                user_id=user_id,
                bucket="media",
                object_key=f"image/{user_id}/{uuid4()}.png",
                url="https://cdn.example/cover.png",
                original_filename="cover.png",
                content_type="image/png",
                size=128,
                category="image",
                status="uploaded",
                provider="qiniu",
            )
            session.add(upload)
            await session.commit()
            return upload.id
    finally:
        await engine.dispose()
