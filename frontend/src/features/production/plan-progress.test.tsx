import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { estimatedPlanProgress, PlanProgress } from "./plan-progress";
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
it("never presents an estimated task as complete and tolerates bad timestamps", () => {
  const start = "2026-10-29T00:00:00Z";
  const now = Date.parse(start);
  expect(estimatedPlanProgress("queued", start, now + 900000)).toBe(0);
  expect(estimatedPlanProgress("running", start, now)).toBe(10);
  expect(
    estimatedPlanProgress("running", start, now + 900000),
  ).toBeLessThanOrEqual(90);
  expect(estimatedPlanProgress("running", "invalid", now)).toBe(10);
  expect(estimatedPlanProgress("running", start, now - 10000)).toBe(10);
  expect(estimatedPlanProgress("succeeded", start, now)).toBe(100);
});
it("restores the estimate from the task timestamp and stops ticking on completion", () => {
  vi.useFakeTimers();
  const start = "2026-10-29T00:00:00Z";
  vi.setSystemTime(Date.parse(start) + 90000);
  const view = render(<PlanProgress status="running" createdAt={start} />);
  expect(screen.getByRole("progressbar")).toHaveAttribute("value", "60");
  act(() => {
    vi.advanceTimersByTime(90000);
  });
  expect(screen.getByRole("progressbar")).toHaveAttribute("value", "79");
  view.rerender(<PlanProgress status="succeeded" createdAt={start} />);
  expect(screen.getByRole("progressbar")).toHaveAttribute("value", "100");
  expect(vi.getTimerCount()).toBe(0);
});
