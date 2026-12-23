// The text sheet: text, font, weight, size, colour, alignment, effects
// (lane L3). Mounted once by EditorScreen; shows nothing until opened. Every
// control edits the sheet's draft (`editDraft`); the layer follows once the
// core has fitted its box. Done, back and the backdrop all close it as Done.
//
// Compact, so the slide stays in view above it: the text box, then one tab
// per control group with that group in a single row that scrolls sideways.
// Its backdrop is clear: it still ends the session on a tap and keeps canvas
// gestures off, but the text being styled is not dimmed.
//
// The soft keyboard: the activity is edge-to-edge and sets no
// windowSoftInputMode, so the WebView may be resized (the sheet's
// `bottom: 0` is then above the keyboard already) or overlaid (only the
// visual viewport shrinks). `useKeyboardInset` covers the second case by
// lifting the sheet by the part of the page the keyboard hides.
//
// Either way the sheet and the keyboard cover the bottom of the canvas, so
// `useRevealText` pans the view (view.ts `reveal`) until the text being
// edited sits above them, whenever the sheet, the keyboard, the canvas or the
// text's box changes, and puts the view back when the sheet closes.

import { type ChangeEvent, type RefObject, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { layerWorldBounds } from "../../core/geometry";
import type { FontFamily, Rgba8, TextAlign, TextKind } from "../../core/types";
import { Icon, type IconName } from "../../ui/icons";
import { Sheet } from "../../ui/Sheet";
import { useEditor } from "../store";
import { type TextEffect, textEffect, withColor, withEffect, withFont, withFontSize } from "../textOps";
import { areaAbove, useView } from "../view";
import { closeTextSheet, editDraft, loadFonts, useTextSheet } from "./textTool";
import "./fonts.css";
import "./TextSheet.css";

const SIZE_MIN = 24;
const SIZE_MAX = 400;

const SWATCHES: readonly Rgba8[] = [
  { r: 255, g: 255, b: 255, a: 255 },
  { r: 20, g: 20, b: 20, a: 255 },
  { r: 255, g: 59, b: 48, a: 255 },
  { r: 255, g: 149, b: 0, a: 255 },
  { r: 255, g: 214, b: 10, a: 255 },
  { r: 52, g: 199, b: 89, a: 255 },
  { r: 48, g: 176, b: 199, a: 255 },
  { r: 10, g: 132, b: 255, a: 255 },
  { r: 175, g: 82, b: 222, a: 255 },
  { r: 255, g: 45, b: 85, a: 255 },
];

const WEIGHT_NAMES: Record<number, string> = {
  100: "Thin",
  200: "Extra light",
  300: "Light",
  400: "Regular",
  500: "Medium",
  600: "Semibold",
  700: "Bold",
  800: "Extra bold",
  900: "Black",
};

const ALIGNS: readonly { align: TextAlign; icon: IconName; label: string }[] = [
  { align: "left", icon: "alignLeft", label: "Align left" },
  { align: "center", icon: "alignCenter", label: "Align centre" },
  { align: "right", icon: "alignRight", label: "Align right" },
];

type TextTab = "font" | "weight" | "size" | "color" | "style";

const TABS: readonly { tab: TextTab; label: string }[] = [
  { tab: "font", label: "Font" },
  { tab: "weight", label: "Weight" },
  { tab: "size", label: "Size" },
  { tab: "color", label: "Colour" },
  { tab: "style", label: "Style" },
];

const EFFECTS: readonly { effect: TextEffect; label: string }[] = [
  { effect: "none", label: "None" },
  { effect: "outline", label: "Outline" },
  { effect: "shadow", label: "Shadow" },
  { effect: "both", label: "Both" },
];

const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, "0");
const toHex = (c: Rgba8) => `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;
const sameRgb = (a: Rgba8, b: Rgba8) => a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;

function fromHex(hex: string): Rgba8 | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  return m ? { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16), a: 255 } : null;
}

/** Px of the page hidden under the keyboard when it overlays the WebView instead of resizing it. */
function keyboardInset(vv: VisualViewport): number {
  return Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
}

/**
 * While `active`, publish `--keyboard-inset` (`keyboardInset`) and
 * `--visual-height` (the visible height) on the root element.
 */
function useKeyboardInset(active: boolean) {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!active || !vv) return;
    const root = document.documentElement.style;
    const update = () => {
      const inset = keyboardInset(vv);
      root.setProperty("--keyboard-inset", `${Math.round(inset)}px`);
      root.setProperty("--visual-height", `${Math.round(vv.height)}px`);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      root.removeProperty("--keyboard-inset");
      root.removeProperty("--visual-height");
    };
  }, [active]);
}

/**
 * While the sheet is open on layer `layerId`, keep that text in the part of
 * the canvas (`stage`, the element the canvas fills) that the sheet (found
 * from `inside`, an element in it) and the keyboard leave visible: one
 * `reveal` per frame in which the sheet's height, the visual viewport, the
 * canvas box or the layer's box changed. On close, `unreveal`.
 */
function useRevealText(
  open: boolean,
  layerId: string | null,
  stage: RefObject<HTMLElement | null> | undefined,
  inside: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const sheet = inside.current?.closest<HTMLElement>(".sheet");
    if (!open || !layerId || !stage || !sheet) return;
    const vv = window.visualViewport;
    let frame = 0;
    const run = () => {
      frame = 0;
      const canvas = stage.current;
      const layer = useEditor.getState().project?.layers.find((l) => l.id === layerId);
      if (!canvas || !layer) return;
      const c = canvas.getBoundingClientRect();
      // The sheet's place in the layout (its `bottom` is the keyboard inset),
      // not on screen, where its slide-up animation still moves it.
      const sheetTop = window.innerHeight - (vv ? keyboardInset(vv) : 0) - sheet.offsetHeight;
      const avail = areaAbove(c.top, c.width, c.height, sheetTop, vv?.offsetTop ?? 0);
      useView.getState().reveal(layerWorldBounds(layer.transform), avail);
    };
    const request = () => {
      if (!frame) frame = requestAnimationFrame(run);
    };

    const resized = new ResizeObserver(request);
    resized.observe(sheet);
    vv?.addEventListener("resize", request);
    vv?.addEventListener("scroll", request);
    const offView = useView.subscribe((s, prev) => {
      if (s.box !== prev.box) request();
    });
    const offEditor = useEditor.subscribe((s, prev) => {
      const t = s.project?.layers.find((l) => l.id === layerId)?.transform;
      if (t !== prev.project?.layers.find((l) => l.id === layerId)?.transform) request();
    });
    request();
    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
      vv?.removeEventListener("resize", request);
      vv?.removeEventListener("scroll", request);
      offView();
      offEditor();
      useView.getState().unreveal();
    };
  }, [open, layerId, stage, inside]);
}

function useFonts(open: boolean): FontFamily[] {
  const [list, setList] = useState<FontFamily[]>([]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    void loadFonts().then((f) => {
      if (live) setList(f);
    });
    return () => {
      live = false;
    };
  }, [open]);
  return list;
}

export interface TextSheetProps {
  /** The element the canvas fills: the text being edited is kept in view inside it. */
  stage?: RefObject<HTMLElement | null>;
}

export function TextSheet({ stage }: TextSheetProps = {}) {
  const { open, isNew, draft, layerId } = useTextSheet(
    useShallow((s) => ({ open: s.open, isNew: s.isNew, draft: s.draft, layerId: s.layerId })),
  );
  const fonts = useFonts(open);
  const controls = useRef<HTMLDivElement>(null);
  useKeyboardInset(open);
  useRevealText(open, layerId, stage, controls);
  const title = (
    <>
      <span className="text-sheet-title">{isNew ? "Add text" : "Edit text"}</span>
      <button type="button" className="btn btn-quiet text-sheet-done" onClick={closeTextSheet}>
        Done
      </button>
    </>
  );
  return (
    <Sheet open={open} onClose={closeTextSheet} title={title} className="text-sheet" backdrop="clear">
      {draft && <TextControls draft={draft} fonts={fonts} rootRef={controls} />}
    </Sheet>
  );
}

function TextControls({
  draft,
  fonts,
  rootRef,
}: {
  draft: TextKind;
  fonts: FontFamily[];
  rootRef: RefObject<HTMLDivElement | null>;
}) {
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [tab, setTab] = useState<TextTab>("font");
  // Focus once, caret at the end, so the keyboard comes up ready to type.
  useEffect(() => {
    const el = textRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  // Families from the core; a font it does not list (an old file) still shows.
  const families = fonts.some((f) => f.family === draft.font)
    ? fonts
    : [...fonts, { family: draft.font, weights: [draft.weight] }];
  const weights = families.find((f) => f.family === draft.font)?.weights ?? [draft.weight];
  const effect = textEffect(draft);
  const sizeMax = Math.max(SIZE_MAX, Math.ceil(draft.fontSize));

  const onSize = (e: ChangeEvent<HTMLInputElement>) => {
    const size = Number(e.target.value);
    if (Number.isFinite(size) && size > 0 && size !== Math.round(draft.fontSize)) {
      editDraft((t) => withFontSize(t, size));
    }
  };
  const onCustomColor = (e: ChangeEvent<HTMLInputElement>) => {
    const c = fromHex(e.target.value);
    if (c) editDraft((t) => withColor(t, c));
  };

  return (
    <div className="text-controls" ref={rootRef}>
      <textarea
        ref={textRef}
        className="text-sheet-input"
        rows={2}
        value={draft.text}
        placeholder="Type your text"
        aria-label="Text"
        onChange={(e) => {
          const text = e.target.value;
          editDraft((t) => ({ ...t, text }));
        }}
      />

      <div className="text-tabs" role="tablist" aria-label="Text style">
        {TABS.map((t) => (
          <button
            key={t.tab}
            type="button"
            role="tab"
            id={`text-tab-${t.tab}`}
            aria-selected={t.tab === tab}
            aria-controls="text-tab-panel"
            className={t.tab === tab ? "text-tab selected" : "text-tab"}
            onClick={() => setTab(t.tab)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="text-row" id="text-tab-panel" role="tabpanel" aria-labelledby={`text-tab-${tab}`}>
        {tab === "font" && (
          <div className="text-chips" role="radiogroup" aria-labelledby="text-tab-font">
            {families.map((f) => (
              <button
                key={f.family}
                type="button"
                role="radio"
                aria-checked={f.family === draft.font}
                className={f.family === draft.font ? "text-chip font-label selected" : "text-chip font-label"}
                data-family={f.family}
                onClick={() => editDraft((t) => (t.font === f.family ? t : withFont(t, f)))}
              >
                {f.family}
              </button>
            ))}
          </div>
        )}

        {tab === "weight" && (
          <div className="text-chips" role="radiogroup" aria-labelledby="text-tab-weight">
            {weights.map((w) => (
              <button
                key={w}
                type="button"
                role="radio"
                aria-checked={w === draft.weight}
                className={w === draft.weight ? "text-chip selected" : "text-chip"}
                style={{ fontWeight: w }}
                onClick={() => editDraft((t) => (t.weight === w ? t : { ...t, weight: w }))}
              >
                {WEIGHT_NAMES[w] ?? String(w)}
              </button>
            ))}
          </div>
        )}

        {tab === "size" && (
          <div className="text-size">
            <input
              type="range"
              min={SIZE_MIN}
              max={sizeMax}
              step={1}
              value={Math.round(draft.fontSize)}
              aria-labelledby="text-tab-size"
              onChange={onSize}
            />
            <output className="text-size-value">{Math.round(draft.fontSize)}</output>
          </div>
        )}

        {tab === "color" && (
          <div className="text-chips" role="radiogroup" aria-labelledby="text-tab-color">
            {SWATCHES.map((c) => (
              <button
                key={toHex(c)}
                type="button"
                role="radio"
                aria-checked={sameRgb(c, draft.color)}
                aria-label={toHex(c)}
                className={sameRgb(c, draft.color) ? "text-swatch selected" : "text-swatch"}
                style={{ background: toHex(c) }}
                onClick={() => editDraft((t) => (sameRgb(t.color, c) ? t : withColor(t, c)))}
              />
            ))}
            <label className="text-swatch text-swatch-custom" title="Custom colour">
              <input type="color" value={toHex(draft.color)} aria-label="Custom colour" onChange={onCustomColor} />
            </label>
          </div>
        )}

        {tab === "style" && (
          <div className="text-chips">
            <div className="text-chip-group" role="radiogroup" aria-label="Alignment">
              {ALIGNS.map((a) => (
                <button
                  key={a.align}
                  type="button"
                  role="radio"
                  aria-checked={a.align === draft.align}
                  aria-label={a.label}
                  title={a.label}
                  className={
                    a.align === draft.align ? "text-chip text-icon-chip selected" : "text-chip text-icon-chip"
                  }
                  onClick={() => editDraft((t) => (t.align === a.align ? t : { ...t, align: a.align }))}
                >
                  <Icon name={a.icon} />
                </button>
              ))}
            </div>
            <div className="text-chip-group" role="radiogroup" aria-label="Effect">
              {EFFECTS.map((e) => (
                <button
                  key={e.effect}
                  type="button"
                  role="radio"
                  aria-checked={e.effect === effect}
                  className={e.effect === effect ? "text-chip selected" : "text-chip"}
                  onClick={() => editDraft((t) => (textEffect(t) === e.effect ? t : withEffect(t, e.effect)))}
                >
                  {e.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
