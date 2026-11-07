import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadVideo, productionState, type Production } from "./api";
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe("成片下载与状态", () => {
  it("通过同源字节接口下载，不跳转 CDN", async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn()
      .mockResolvedValue({ ok: true, blob: async () => new Blob(["video"]) });
    vi.stubGlobal("fetch", fetcher);
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn(() => "blob:video"),
      revokeObjectURL: vi.fn(),
    });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        expect(this.download).toBe("我的老师.mp4");
        expect(this.href).toBe("blob:video");
        expect(this.target).toBe("");
      });
    await downloadVideo("project", "asset", "我的老师");
    expect(fetcher).toHaveBeenCalledWith(
      "/api/v1/projects/project/assets/asset/content?download=true",
      { credentials: "same-origin" },
    );
    expect(click).toHaveBeenCalledOnce();
    vi.runAllTimers();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:video");
  });
  it("下载失败不导航", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click");
    await expect(downloadVideo("p", "a", "视频")).rejects.toThrow(
      "视频下载失败",
    );
    expect(click).not.toHaveBeenCalled();
  });
  it("首帧成功不能把已失败的制作显示成草稿", () => {
    const p = {
      runs: [
        { kind: "image", status: "succeeded" },
        { kind: "execution", status: "failed" },
        { kind: "plan", status: "succeeded" },
      ],
    } as Production;
    expect(productionState(p)).toBe("failed");
  });
});
