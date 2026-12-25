import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { Plus } from "lucide-react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  insertPlainText,
  insertReference,
  paintReference,
  readSummary,
  referenceLabels,
  writeSummary,
  type ReferenceChoice,
  type ReferencePerson,
  type SummaryContent,
} from "./scene-summary-dom";

const referenceButtons = [
  { group: "people", label: "添加人物", placeholder: "搜索人物" },
  { group: "locations", label: "添加地点", placeholder: "搜索或输入地点" },
  { group: "timing", label: "时间与内外景", placeholder: "搜索或输入时间" },
] as const;
type ToolbarGroup = (typeof referenceButtons)[number]["group"];
type Trigger = { query: string; range: Range } & (
  | { source: "shortcut"; group: "people" | "details" }
  | { source: "toolbar"; group: ToolbarGroup; button: HTMLButtonElement }
);
const maxLength = 4000;
const continuationIdleMs = 1500;

function currentTrigger(editor: HTMLElement): Trigger | undefined {
  const selection = window.getSelection();
  if (
    !selection?.isCollapsed ||
    !(selection.anchorNode instanceof Text) ||
    !editor.contains(selection.anchorNode) ||
    selection.anchorNode.parentElement?.closest("[data-reference-kind]")
  )
    return;

  let text = selection.anchorNode.data.slice(0, selection.anchorOffset);
  let first = selection.anchorNode;
  while (text.length <= 240 && first.previousSibling instanceof Text) {
    first = first.previousSibling;
    text = first.data + text;
  }
  const match =
    /([@＠#＃])([^\s@＠#＃\u200b，。！？、；：,.!?;:]{0,120})$/u.exec(text);
  if (!match) return;

  const range = document.createRange();
  let startOffset = match.index;
  while (
    first !== selection.anchorNode &&
    startOffset >= first.length &&
    first.nextSibling instanceof Text
  ) {
    startOffset -= first.length;
    first = first.nextSibling;
  }
  range.setStart(first, startOffset);
  range.setEnd(selection.anchorNode, selection.anchorOffset);
  return {
    source: "shortcut",
    group: /[@＠]/.test(match[1]) ? "people" : "details",
    query: match[2],
    range,
  };
}

function popupPosition(editor: HTMLElement, trigger: Trigger): CSSProperties {
  const end = trigger.range.cloneRange();
  end.collapse(false);
  const editorRect = editor.getBoundingClientRect();
  const anchor =
    trigger.source === "toolbar"
      ? trigger.button.getBoundingClientRect()
      : (end.getBoundingClientRect?.() ?? editorRect);
  const viewport = window.visualViewport;
  const visibleTop = viewport?.offsetTop ?? 0;
  const visibleLeft = viewport?.offsetLeft ?? 0;
  const visibleRight = visibleLeft + (viewport?.width ?? window.innerWidth);
  const visibleBottom = visibleTop + (viewport?.height ?? window.innerHeight);
  const width = Math.min(
    320,
    editorRect.width,
    visibleRight - visibleLeft - 16,
  );
  const left = Math.max(
    visibleLeft + 8,
    Math.min(
      trigger.source === "toolbar" ? anchor.right - width : anchor.left,
      visibleRight - width - 8,
    ),
  );
  const below = visibleBottom - anchor.bottom - 8;
  const above = anchor.top - visibleTop - 8;
  return below >= 208 || below >= above
    ? {
        top: anchor.bottom + 4,
        left,
        width,
        maxHeight: Math.max(64, Math.min(240, below)),
      }
    : {
        bottom: window.innerHeight - anchor.top + 4,
        left,
        width,
        maxHeight: Math.max(64, Math.min(240, above)),
      };
}

function focusAtEnd(root: HTMLElement): Range {
  root.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(root);
  range.collapse(false);
  if (root.lastChild instanceof HTMLBRElement) {
    range.setStartBefore(root.lastChild);
    range.collapse(true);
  }
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return range;
}

export function SceneSummaryEditor({
  content,
  people,
  details,
  peopleStatus,
  detailsStatus,
  continuation,
  retry,
  onChange,
}: {
  content: SummaryContent;
  people: ReferencePerson[];
  details: ReferenceChoice[];
  peopleStatus: "pending" | "error" | "success";
  detailsStatus: "pending" | "error" | "success";
  continuation?: {
    pending: boolean;
    busy: boolean;
    suggestion: string;
    error: string;
    request: () => Promise<void>;
    dismiss: () => void;
  };
  retry: (group: "people" | "details") => void;
  onChange: (value: SummaryContent) => void;
}) {
  const editor = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const lastCaret = useRef<Range | undefined>(undefined);
  const latest = useRef(content);
  const composing = useRef(false);
  const labelId = useId(),
    hintId = useId(),
    menuId = useId();
  const [trigger, setTrigger] = useState<Trigger>();
  const [active, setActive] = useState(0);
  const [position, setPosition] = useState<CSSProperties>();
  const [limitReached, setLimitReached] = useState(false);
  const [continuationDueAt, setContinuationDueAt] = useState<number>();
  const continuationEnabled = !!continuation;
  const automaticContinuationReady =
    continuationEnabled && !continuation.busy && !trigger;
  const latestContinuation = useRef(continuation);
  latestContinuation.current = continuation;
  const previouslyEnabled = useRef(continuationEnabled);

  useEffect(() => {
    if (continuationEnabled && !previouslyEnabled.current && editor.current) {
      focusAtEnd(editor.current);
      setContinuationDueAt(Date.now());
    }
    if (!continuationEnabled) setContinuationDueAt(undefined);
    previouslyEnabled.current = continuationEnabled;
  }, [continuationEnabled]);

  useEffect(() => {
    if (continuationDueAt === undefined || !automaticContinuationReady) return;
    const timer = window.setTimeout(
      () => {
        setContinuationDueAt(undefined);
        if (
          document.activeElement === editor.current &&
          !document.hidden &&
          !composing.current &&
          !latestContinuation.current?.busy
        ) {
          void latestContinuation.current?.request();
        }
      },
      Math.max(0, continuationDueAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [continuationDueAt, automaticContinuationReady]);

  useLayoutEffect(() => {
    const root = editor.current;
    if (!root) return;
    if (
      (!root.hasChildNodes() && content.summary) ||
      latest.current.summary !== content.summary ||
      latest.current.summary_references !== content.summary_references
    ) {
      writeSummary(root, content);
      latest.current = content;
    }
    const byId = new Map(people.map((person) => [person.id, person]));
    root
      .querySelectorAll<HTMLElement>("[data-reference-kind]")
      .forEach((chip) => {
        paintReference(chip, byId.get(chip.dataset.characterId ?? ""));
      });
  }, [content, people]);

  useLayoutEffect(() => {
    const root = editor.current;
    if (!trigger || !root) return;
    const reposition = () => setPosition(popupPosition(root, trigger));
    const checkSelection = () => {
      const selection = window.getSelection();
      if (
        !selection?.isCollapsed ||
        selection.anchorNode !== trigger.range.endContainer ||
        selection.anchorOffset !== trigger.range.endOffset
      )
        setTrigger(undefined);
    };
    const dismissOnOutside = (event: PointerEvent) => {
      if (trigger.source !== "toolbar" || !(event.target instanceof Node))
        return;
      if (
        !popup.current?.contains(event.target) &&
        !trigger.button.contains(event.target)
      )
        setTrigger(undefined);
    };
    reposition();
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", reposition);
    viewport?.addEventListener("scroll", reposition);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    if (trigger.source === "shortcut")
      document.addEventListener("selectionchange", checkSelection);
    else document.addEventListener("pointerdown", dismissOnOutside);
    return () => {
      viewport?.removeEventListener("resize", reposition);
      viewport?.removeEventListener("scroll", reposition);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      document.removeEventListener("selectionchange", checkSelection);
      document.removeEventListener("pointerdown", dismissOnOutside);
    };
  }, [trigger]);

  const searchText = trigger?.query.trim() ?? "";
  const query = searchText.toLocaleLowerCase();
  const all: ReferenceChoice[] =
    trigger?.group === "people"
      ? people.map((person) => ({
          kind: "character",
          label: person.name,
          person,
        }))
      : details.filter((item) => {
          if (trigger?.group === "locations") return item.kind === "location";
          if (trigger?.group === "timing")
            return item.kind === "time" || item.kind === "setting";
          return true;
        });
  const matches = all.filter(
    (item) =>
      item.label.toLocaleLowerCase().includes(query) ||
      referenceLabels[item.kind].includes(query),
  );
  const options =
    trigger?.source === "shortcut" ? matches.slice(0, 8) : matches;
  if (
    trigger?.group !== "people" &&
    query &&
    !all.some((item) => item.label.toLocaleLowerCase() === query)
  ) {
    options.push({
      kind: trigger?.group === "timing" ? "time" : "location",
      label: searchText,
      custom: true,
    });
  }
  const optionIndex = Math.min(active, options.length - 1);
  const selectedId = optionIndex >= 0 ? `${menuId}-${optionIndex}` : undefined;
  const dataGroup = trigger?.group === "people" ? "people" : "details";
  const status = dataGroup === "people" ? peopleStatus : detailsStatus;
  const toolbar =
    trigger?.source === "toolbar"
      ? referenceButtons.find((item) => item.group === trigger.group)
      : undefined;

  function rememberCaret() {
    const root = editor.current;
    const selection = window.getSelection();
    if (!root || !selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return;
    const caret = range.cloneRange();
    caret.collapse(false);
    const node = caret.startContainer;
    const chip = (node instanceof Element ? node : node.parentElement)?.closest(
      "[data-reference-kind]",
    );
    if (chip) caret.setStartAfter(chip);
    lastCaret.current = caret;
  }

  function openToolbar(button: HTMLButtonElement, group: ToolbarGroup) {
    const root = editor.current;
    if (!root) return;
    if (trigger?.source === "toolbar" && trigger.button === button) {
      setTrigger(undefined);
      return;
    }

    rememberCaret();
    const remembered = lastCaret.current;
    const range =
      remembered && root.contains(remembered.startContainer)
        ? remembered.cloneRange()
        : document.createRange();
    if (!root.contains(range.startContainer)) {
      range.selectNodeContents(root);
      range.collapse(false);
      if (root.lastChild instanceof HTMLBRElement)
        range.setStartBefore(root.lastChild);
    }
    const next = {
      source: "toolbar" as const,
      group,
      query: "",
      range,
      button,
    };
    setActive(0);
    setPosition(popupPosition(root, next));
    setTrigger(next);
  }

  useEffect(() => {
    if (trigger && selectedId)
      document
        .getElementById(selectedId)
        ?.scrollIntoView?.({ block: "nearest" });
  }, [trigger, selectedId]);

  function sync() {
    const root = editor.current;
    if (!root || composing.current) return;
    const next = readSummary(root);
    if (Array.from(next.summary).length > maxLength) {
      writeSummary(root, latest.current);
      window.getSelection()?.collapse(root, root.childNodes.length);
      setLimitReached(true);
      setContinuationDueAt(undefined);
      setTrigger(undefined);
      return;
    }
    setLimitReached(false);
    if (
      latest.current.summary !== next.summary ||
      JSON.stringify(latest.current.summary_references) !==
        JSON.stringify(next.summary_references)
    ) {
      latest.current = next;
      onChange(next);
      setContinuationDueAt(
        continuation && next.summary.trim()
          ? Date.now() + continuationIdleMs
          : undefined,
      );
    }
    rememberCaret();
    setActive(0);
    setTrigger(currentTrigger(root));
  }

  function choose(choice: ReferenceChoice) {
    if (!trigger || !editor.current?.contains(trigger.range.startContainer))
      return;
    editor.current.focus({ preventScroll: true });
    insertReference(trigger.range, choice);
    sync();
    setTrigger(undefined);
  }

  function acceptContinuation() {
    const root = editor.current;
    if (!root || !continuation?.suggestion) return;
    const range = focusAtEnd(root);
    insertPlainText(range, continuation.suggestion);
    continuation.dismiss();
    sync();
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (composing.current || event.nativeEvent.isComposing) return;
    if (!trigger) {
      if (!continuation) return;
      if (event.key === "Enter" && event.altKey) {
        event.preventDefault();
        if (!continuation.busy) setContinuationDueAt(undefined);
        void continuation.request();
      } else if (
        continuation.suggestion &&
        event.key === "Tab" &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        event.preventDefault();
        acceptContinuation();
      } else if (continuation.suggestion && event.key === "Escape") {
        event.preventDefault();
        continuation.dismiss();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      if (trigger.source === "toolbar") trigger.button.focus();
      setTrigger(undefined);
    } else if (
      options.length &&
      (event.key === "ArrowDown" || event.key === "ArrowUp")
    ) {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setActive((optionIndex + direction + options.length) % options.length);
    } else if (event.key === "Enter" && !event.shiftKey && optionIndex >= 0) {
      event.preventDefault();
      choose(options[optionIndex]);
    }
  }

  return (
    <div className="plot-scene-summary-field">
      <div className="plot-summary-header">
        <span id={labelId}>场景内容</span>
        <div
          className="plot-reference-actions"
          role="group"
          aria-label="插入场景引用"
        >
          {referenceButtons.map(({ group, label }) => {
            const open =
              trigger?.source === "toolbar" && trigger.group === group;
            return (
              <Button
                key={group}
                variant="ghost"
                aria-label={label}
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-controls={open ? menuId : undefined}
                onPointerDown={rememberCaret}
                onClick={(event) => openToolbar(event.currentTarget, group)}
              >
                <Plus size={14} aria-hidden="true" />
                {label.replace(/^添加/, "")}
              </Button>
            );
          })}
        </div>
      </div>
      <div
        ref={editor}
        className="plot-summary-editor"
        role="textbox"
        contentEditable
        suppressContentEditableWarning
        aria-labelledby={labelId}
        aria-describedby={
          continuation ? `${hintId} ${hintId}-continuation` : hintId
        }
        aria-errormessage={limitReached ? `${hintId}-limit` : undefined}
        aria-invalid={limitReached || undefined}
        aria-multiline="true"
        aria-autocomplete="list"
        aria-controls={trigger?.source === "shortcut" ? menuId : undefined}
        aria-activedescendant={
          trigger?.source === "shortcut" ? selectedId : undefined
        }
        aria-placeholder="写下场景内容"
        data-placeholder="写下场景内容"
        data-empty={!content.summary}
        data-continuation={continuation?.suggestion || undefined}
        onInput={sync}
        onBlur={() => {
          rememberCaret();
          setContinuationDueAt(undefined);
          setTrigger((current) =>
            current?.source === "toolbar" ? current : undefined,
          );
        }}
        onCompositionStart={() => {
          composing.current = true;
          setContinuationDueAt(undefined);
          setTrigger(undefined);
        }}
        onCompositionEnd={() => {
          composing.current = false;
          sync();
        }}
        onKeyDown={onKeyDown}
        onDrop={(event) => event.preventDefault()}
        onPaste={(event) => {
          event.preventDefault();
          const selection = window.getSelection();
          if (!selection?.rangeCount) return;
          const range = selection.getRangeAt(0);
          if (!editor.current?.contains(range.commonAncestorContainer)) return;
          const text = event.clipboardData
            .getData("text/plain")
            .replace(/\r\n?/g, "\n");
          if (text) {
            insertPlainText(range, text);
            sync();
          }
        }}
      />
      <p id={hintId} className="plot-summary-hint">
        输入 @ 引用人物，输入 # 引用地点、时间或内外景
      </p>
      {continuation && (
        <div className="plot-continuation-actions">
          <p
            id={`${hintId}-continuation`}
            role="status"
            className="plot-summary-hint"
          >
            {continuation.pending
              ? "正在准备续写建议…"
              : continuation.suggestion
                ? "Tab 接受 · Esc 忽略"
                : "停顿约 1.5 秒自动续写 · Alt + Enter 立即请求"}
          </p>
          {continuation.suggestion && (
            <Button variant="ghost" onClick={acceptContinuation}>
              接受建议
            </Button>
          )}
        </div>
      )}
      {continuation?.error && (
        <p className="plot-summary-hint" role="alert">
          {continuation.error}
        </p>
      )}
      {limitReached && (
        <p id={`${hintId}-limit`} role="alert">
          场景内容最多 4000 字。
        </p>
      )}
      {trigger &&
        position &&
        createPortal(
          <div
            ref={popup}
            className="plot-reference-menu"
            style={position}
            onPointerDown={(event) => {
              if (trigger.source === "shortcut") event.preventDefault();
            }}
            onBlur={(event) => {
              if (
                trigger.source === "toolbar" &&
                event.relatedTarget &&
                !event.currentTarget.contains(event.relatedTarget) &&
                event.relatedTarget !== trigger.button
              ) {
                setTrigger(undefined);
              }
            }}
          >
            {toolbar && (
              <div className="plot-reference-search">
                <Input
                  role="combobox"
                  aria-label={toolbar.placeholder}
                  aria-autocomplete="list"
                  aria-expanded="true"
                  aria-controls={menuId}
                  aria-activedescendant={selectedId}
                  placeholder={toolbar.placeholder}
                  value={trigger.query}
                  maxLength={
                    toolbar.group === "locations"
                      ? 200
                      : toolbar.group === "timing"
                        ? 80
                        : 120
                  }
                  autoFocus
                  onChange={(event) => {
                    setActive(0);
                    setTrigger({ ...trigger, query: event.target.value });
                  }}
                  onKeyDown={onKeyDown}
                />
              </div>
            )}
            <div
              id={menuId}
              role="listbox"
              aria-label={
                toolbar?.label ??
                (dataGroup === "people" ? "人物引用" : "场景标记")
              }
            >
              {options.map((option, index) => (
                <div
                  key={option.person?.id ?? `${option.kind}:${option.label}`}
                  id={`${menuId}-${index}`}
                  role="option"
                  aria-selected={index === optionIndex}
                  className="plot-reference-option"
                  onPointerDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => choose(option)}
                >
                  {option.person?.avatar_url ? (
                    <img src={option.person.avatar_url} alt="" />
                  ) : (
                    <span
                      className="plot-reference-icon"
                      aria-hidden="true"
                      data-initial={
                        option.kind === "character"
                          ? Array.from(option.label)[0]
                          : "#"
                      }
                    />
                  )}
                  <span className="plot-reference-label">
                    {option.custom
                      ? `插入${referenceLabels[option.kind]}「${option.label}」`
                      : option.label}
                  </span>
                  <span className="plot-reference-kind">
                    {referenceLabels[option.kind]}
                  </span>
                </div>
              ))}
            </div>
            {status === "pending" && <p role="status">正在加载引用选项…</p>}
            {status === "error" && (
              <p role="alert">
                引用选项加载失败{" "}
                <Button variant="ghost" onClick={() => retry(dataGroup)}>
                  重试
                </Button>
              </p>
            )}
            {status === "success" && !options.length && (
              <p role="status">没有匹配的引用</p>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
