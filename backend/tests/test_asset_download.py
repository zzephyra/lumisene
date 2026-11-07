from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from app.api.generation import serve_asset_content


@pytest.mark.asyncio
async def test_download_returns_bytes_instead_of_cross_origin_redirect():
    asset = SimpleNamespace(
        object_key="projects/p/video.mp4", mime="video/mp4", storage_provider="qiniu", kind="VIDEO"
    )
    storage = SimpleNamespace(
        provider_name="qiniu",
        signed_download_url=AsyncMock(return_value="https://cdn.example/video"),
        get_object=AsyncMock(return_value=b"video-bytes"),
    )
    uow = SimpleNamespace(commit=AsyncMock())
    service = SimpleNamespace(storage=storage)
    playback = await serve_asset_content(asset, uow, service, None)
    assert playback.status_code == 302
    storage.get_object.assert_not_called()
    response = await serve_asset_content(asset, uow, service, None, download=True)
    assert response.status_code == 200
    assert response.body == b"video-bytes"
    assert "location" not in response.headers
    storage.signed_download_url.assert_awaited_once()
