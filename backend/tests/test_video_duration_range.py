from types import SimpleNamespace

import pytest
from app.core.errors import ValidationError
from app.infrastructure.ai.video_parameters import validate_video_parameters, video_options


def config(durations):
    return SimpleNamespace(model_name="test-video", parameters_schema={"durations": durations})


def test_range_and_legacy():
    assert video_options(config({"min": 2, "max": 30}), None)["duration"] == list(range(2, 31))
    assert video_options(config([5, 10]), None)["duration"] == [5, 10]
    assert (
        validate_video_parameters(config({"min": 2, "max": 30}), None, {"duration": 30})["duration"]
        == 30
    )
    with pytest.raises(ValidationError):
        validate_video_parameters(config({"min": 2, "max": 30}), None, {"duration": 31})


@pytest.mark.parametrize(
    "bounds",
    [
        {"min": -1, "max": 30},
        {"min": 30, "max": 2},
        {"min": True, "max": 30},
        {"min": 2},
        {"min": 2, "max": 121},
    ],
)
def test_invalid_range(bounds):
    with pytest.raises(ValidationError):
        video_options(config(bounds), None)
