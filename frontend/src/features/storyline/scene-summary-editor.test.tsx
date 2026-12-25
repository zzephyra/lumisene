import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { SceneSummaryEditor } from "./scene-summary-editor";
import { readSummary, type SummaryContent } from "./scene-summary-dom";

type Continuation = ComponentProps<typeof SceneSummaryEditor>["continuation"];

function renderEditor(initial: SummaryContent, continuation?: Continuation) {
  function Harness() {
    const [content, setContent] = useState(initial);
    return (
      <SceneSummaryEditor
        content={content}
        people={[
          { id: "lin", name: "林夏", avatar_url: "/avatar.png" },
          ...Array.from({ length: 10 }, (_, index) => ({
            id: `person-${index}`,
            name: `人物 ${index + 1}`,
          })),
        ]}
        details={[{ kind: "location", label: "工作室" }]}
        peopleStatus="success"
        detailsStatus="success"
        continuation={continuation}
        retry={() => undefined}
        onChange={setContent}
      />
    );
  }
  render(<Harness />);
  return screen.getByRole("textbox", { name: "场景内容" });
}

it("inserts a person with an avatar at a Unicode offset and restores the tag", async () => {
  const user = userEvent.setup();
  const initial = { summary: "🌙 ", summary_references: [] };
  const field = renderEditor(initial);
  field.focus();
  const prefix = field.firstChild!;
  prefix.after(document.createTextNode("@"), document.createTextNode("林"));
  window.getSelection()?.collapse(field.lastChild!, 1);
  fireEvent.input(field);
  expect(screen.getByRole("option", { name: /林夏/ })).toBeInTheDocument();
  await user.keyboard("{Enter}");
  const content = readSummary(field);
  expect(content).toEqual({
    summary: "🌙 林夏",
    summary_references: [
      { kind: "character", start: 2, end: 4, character_id: "lin" },
    ],
  });
  expect(field.querySelector("[data-character-id='lin'] img")).toHaveAttribute(
    "src",
    "/avatar.png",
  );
});

it("restores existing plain text, newlines, and saved tags without interpreting HTML", () => {
  const content: SummaryContent = {
    summary: "工作室\n<img>\n",
    summary_references: [
      { kind: "location", start: 0, end: 3, character_id: null },
    ],
  };
  const field = renderEditor(content);
  expect(
    field.querySelector("[data-reference-kind='location']"),
  ).toHaveTextContent("工作室");
  expect(field.querySelector("img")).toBeNull();
  expect(readSummary(field)).toEqual(content);
});

it("lists all people and inserts the chosen reference at the last caret", async () => {
  const user = userEvent.setup();
  const field = renderEditor({ summary: "门打开了。", summary_references: [] });
  field.focus();
  window.getSelection()?.collapse(field.firstChild!, 1);
  await user.click(screen.getByRole("button", { name: "添加人物" }));
  const list = screen.getByRole("listbox", { name: "添加人物" });
  expect(within(list).getAllByRole("option")).toHaveLength(11);
  await user.click(within(list).getByRole("option", { name: /^人物 10/ }));
  expect(readSummary(field)).toEqual({
    summary: "门人物 10打开了。",
    summary_references: [
      { kind: "character", start: 1, end: 6, character_id: "person-9" },
    ],
  });
});

it("inserts an existing place or a typed place from the location picker", async () => {
  const user = userEvent.setup();
  const field = renderEditor({ summary: "", summary_references: [] });
  const button = screen.getByRole("button", { name: "添加地点" });
  await user.click(button);
  await user.click(screen.getByRole("option", { name: /^工作室/ }));
  await user.click(button);
  await user.type(
    screen.getByRole("combobox", { name: "搜索或输入地点" }),
    "旧图书馆",
  );
  await user.keyboard("{Enter}");
  expect(readSummary(field)).toEqual({
    summary: "工作室旧图书馆",
    summary_references: [
      { kind: "location", start: 0, end: 3, character_id: null },
      { kind: "location", start: 3, end: 7, character_id: null },
    ],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

it("requests one continuation after the most recent 1.5 seconds of inactivity", () => {
  vi.useFakeTimers();
  const request = vi.fn(async () => undefined);
  const field = renderEditor(
    { summary: "门打开了。", summary_references: [] },
    {
      busy: false,
      pending: false,
      suggestion: "",
      error: "",
      request,
      dismiss: vi.fn(),
    },
  );
  field.focus();

  field.textContent = "门打开了。她停在门口。";
  fireEvent.input(field);
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  expect(request).not.toHaveBeenCalled();

  field.textContent += "她向屋内看去。";
  fireEvent.input(field);
  act(() => {
    vi.advanceTimersByTime(1499);
  });
  expect(request).not.toHaveBeenCalled();
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(request).toHaveBeenCalledTimes(1);
  act(() => {
    vi.advanceTimersByTime(4500);
  });
  expect(request).toHaveBeenCalledTimes(1);
});

it("waits for committed IME text and clears the timer when the editor loses focus", () => {
  vi.useFakeTimers();
  const request = vi.fn(async () => undefined);
  const field = renderEditor(
    { summary: "门打开了。", summary_references: [] },
    {
      busy: false,
      pending: false,
      suggestion: "",
      error: "",
      request,
      dismiss: vi.fn(),
    },
  );
  field.focus();
  fireEvent.compositionStart(field);
  field.textContent += "她";
  fireEvent.input(field);
  act(() => {
    vi.advanceTimersByTime(1600);
  });
  expect(request).not.toHaveBeenCalled();
  fireEvent.compositionEnd(field);
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  act(() => field.blur());
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  expect(request).not.toHaveBeenCalled();

  field.focus();
  field.textContent += "向前走了两步。";
  fireEvent.input(field);
  act(() => {
    vi.advanceTimersByTime(1500);
  });
  expect(request).toHaveBeenCalledTimes(1);
});
