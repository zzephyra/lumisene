import { describe, expect, it } from "vitest";
import { modelResolutions } from "./settings-form";
import type { Capability } from "./api";
const capability = (parameters: Capability["parameters"]): Capability => ({
  negative_prompt: false,
  last_frame: false,
  max_reference_images: 1,
  operation: "image_to_video",
  available: true,
  parameters,
});
describe("模型分辨率", () => {
  it("只提供图生视频模型支持的输出规格", () => {
    expect(modelResolutions([capability({ resolution: ["720P"] })])).toEqual([
      "720",
    ]);
    expect(
      modelResolutions([capability({ resolution: ["1080p", "720P"] })]),
    ).toEqual(["720", "1080"]);
  });
  it("支持尺寸型模型并拒绝虚构可用分辨率", () => {
    expect(
      modelResolutions([capability({ size: ["1280*720", "720*1280"] })]),
    ).toEqual(["720"]);
    expect(modelResolutions([])).toEqual([]);
    expect(modelResolutions([capability({})])).toEqual([]);
    expect(
      modelResolutions([
        { ...capability({ resolution: ["720P"] }), available: false },
      ]),
    ).toEqual([]);
  });
});
