import type { Graph } from "../character-graph/api";
import type { SceneReference } from "./api";

export const referenceLabels = {
  character: "人物",
  location: "地点",
  time: "时间",
  setting: "内外景",
} satisfies Record<SceneReference["kind"], string>;

export type SummaryContent = {
  summary: string;
  summary_references: SceneReference[];
};

export type ReferencePerson = Pick<
  Graph["characters"][number],
  "id" | "name" | "avatar_url"
>;

export type ReferenceChoice = {
  label: string;
  kind: SceneReference["kind"];
  person?: ReferencePerson;
  custom?: boolean;
};

const caretSpacer = "\u200b";

function referenceKind(value?: string): value is SceneReference["kind"] {
  return !!value && Object.hasOwn(referenceLabels, value);
}

export function paintReference(
  chip: HTMLElement,
  person?: ReferenceChoice["person"],
) {
  const label =
    person?.name.replace(/[\r\n]+/g, " ").trim() ||
    chip.dataset.referenceText ||
    "";
  const avatar = person?.avatar_url ?? "";
  if (chip.dataset.caption === label && chip.dataset.avatar === avatar) return;

  chip.dataset.caption = label;
  chip.dataset.avatar = avatar;
  chip.title = label;
  chip.replaceChildren();
  if (avatar) {
    const img = document.createElement("img");
    img.src = avatar;
    img.alt = "";
    img.draggable = false;
    chip.append(img);
  } else {
    const icon = document.createElement("span");
    icon.className = "plot-reference-icon";
    icon.dataset.initial =
      chip.dataset.referenceKind === "character"
        ? (Array.from(label)[0] ?? "")
        : "#";
    icon.setAttribute("aria-hidden", "true");
    chip.append(icon);
  }
  chip.append(document.createTextNode(label));
}

function createReference(
  kind: SceneReference["kind"],
  label: string,
  characterId?: string | null,
) {
  const chip = document.createElement("span");
  chip.className = "plot-inline-reference";
  chip.setAttribute("contenteditable", "false");
  chip.dataset.referenceKind = kind;
  chip.dataset.referenceText = label;
  if (characterId) chip.dataset.characterId = characterId;
  return chip;
}

export function writeSummary(root: HTMLElement, value: SummaryContent) {
  const characters = Array.from(value.summary);
  const content = document.createDocumentFragment();
  let cursor = 0;
  for (const ref of value.summary_references) {
    if (
      !referenceKind(ref.kind) ||
      !Number.isInteger(ref.start) ||
      !Number.isInteger(ref.end) ||
      ref.start < cursor ||
      ref.end <= ref.start ||
      ref.end > characters.length
    )
      continue;
    content.append(characters.slice(cursor, ref.start).join(""));
    const chip = createReference(
      ref.kind,
      characters.slice(ref.start, ref.end).join(""),
      ref.character_id,
    );
    paintReference(chip);
    content.append(chip, caretSpacer);
    cursor = ref.end;
  }
  content.append(characters.slice(cursor).join(""));
  if (value.summary.endsWith("\n"))
    content.append(document.createElement("br"));
  root.replaceChildren(content);
}

export function readSummary(root: HTMLElement): SummaryContent {
  let summary = "";
  let length = 0;
  const summary_references: SceneReference[] = [];
  function append(value: string) {
    const text = value.replaceAll(caretSpacer, "");
    summary += text;
    length += Array.from(text).length;
  }
  function readChildren(parent: Node) {
    let previousBlock = false;
    parent.childNodes.forEach((node, index) => {
      const isBlock =
        node instanceof HTMLElement && ["DIV", "P"].includes(node.tagName);
      if (index && (previousBlock || isBlock)) append("\n");
      previousBlock = isBlock;
      if (node instanceof Text) {
        append(node.data);
      } else if (node instanceof HTMLBRElement) {
        if (node.nextSibling) append("\n");
      } else if (node instanceof HTMLElement) {
        const kind = node.dataset.referenceKind;
        const label = node.dataset.caption ?? node.dataset.referenceText;
        if (referenceKind(kind) && label) {
          const start = length;
          append(label);
          summary_references.push({
            kind,
            start,
            end: length,
            character_id: node.dataset.characterId ?? null,
          });
        } else {
          readChildren(node);
        }
      }
    });
  }
  readChildren(root);
  return { summary, summary_references };
}

export function insertReference(range: Range, option: ReferenceChoice) {
  const chip = createReference(option.kind, option.label, option.person?.id);
  paintReference(chip, option.person);
  const selection = window.getSelection();
  if (!selection) return;
  selection.removeAllRanges();
  selection.addRange(range);
  if (document.execCommand?.("insertHTML", false, chip.outerHTML + caretSpacer))
    return;

  range.deleteContents();
  const spacer = document.createTextNode(caretSpacer);
  const fragment = document.createDocumentFragment();
  fragment.append(chip, spacer);
  range.insertNode(fragment);
  selection.collapse(spacer, spacer.length);
}

export function insertPlainText(range: Range, text: string) {
  if (document.execCommand?.("insertText", false, text)) return;
  range.deleteContents();
  const node = document.createTextNode(text);
  range.insertNode(node);
  if (text.endsWith("\n") && !node.nextSibling)
    node.after(document.createElement("br"));
  window.getSelection()?.collapse(node, node.length);
}
