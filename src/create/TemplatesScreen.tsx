// Templates: the gallery, and a sheet with one template up close. A template
// is shown with stand-in photos (placeholders.ts); "Choose photos" fills it
// with the user's own and opens the result in the editor. No project exists
// until then.
//
// Only cards near the visible part hold a canvas. The sheet's preview has its
// own layer ids: the sources keep one bitmap per layer id, and the card's are
// small.

import { type RefObject, useCallback, useMemo, useRef, useState } from "react";

import { goBack } from "../app/nav";
import type { Aspect } from "../core/types";
import { pickPhotos } from "../editor/actions";
import { useElementSize } from "../editor/Canvas";
import type { PreviewSources } from "../editor/previewSources";
import { facesSettled, withFacesFramed } from "../editor/seam/faces";
import { useEditor } from "../editor/store";
import { pageFromScroll, paintWindow } from "../preview/pager";
import { ASPECT_RATIO, DEFAULT_ASPECT } from "../projects/aspects";
import { createFromDraft } from "../projects/projects";
import { buildTemplate, photoSlots, withStableIds } from "../templates/build";
import { FAMILIES, TEMPLATES } from "../templates/catalog";
import type { TemplateSpec } from "../templates/types";
import { IconButton } from "../ui/IconButton";
import { Sheet } from "../ui/Sheet";
import { AspectChoice } from "./AspectChoice";
import { chooseLabel, type FamilyFilter, repeatHint, templateMeta, templatesIn } from "./createOps";
import { Dots } from "./Dots";
import { useJob, useNear } from "./hooks";
import { placeholderPhotos, withPlaceholders } from "./placeholders";
import { SlidesCanvas } from "./SlidesCanvas";
import "./create.css";

/** A page of the sheet's preview: this much of the width, so the next slide peeks in. */
const PAGE_WIDTH = 0.8;
/** …and at most this much of the window's height, so the button stays in view. */
const PAGE_HEIGHT = 0.46;

const FILTERS: readonly { family: FamilyFilter; label: string }[] = [{ family: "all", label: "All" }, ...FAMILIES];

interface TemplateProps {
  spec: TemplateSpec;
  aspect: Aspect;
  sources: PreviewSources;
}

/** Sources that draw stand-in photos, at the scale asked. */
function usePlaceholderSources(sources: PreviewSources) {
  return useCallback((k: number) => withPlaceholders(sources.forScale(k)), [sources]);
}

function CardStrip({ spec, aspect, sources, box }: TemplateProps & { box: { width: number; height: number } }) {
  const project = useMemo(() => buildTemplate(spec, aspect, placeholderPhotos(spec, aspect)), [spec, aspect]);
  const drawSources = usePlaceholderSources(sources);
  const [w, h] = ASPECT_RATIO[aspect];
  return (
    <SlidesCanvas
      project={project}
      first={0}
      count={spec.slides}
      slideWidth={Math.min(box.width / spec.slides, (box.height * w) / h)}
      sources={sources}
      drawSources={drawSources}
      seams
    />
  );
}

function TemplateCard({
  spec,
  aspect,
  sources,
  scroller,
  onOpen,
}: TemplateProps & { scroller: RefObject<HTMLElement | null>; onOpen(): void }) {
  const strip = useRef<HTMLSpanElement>(null);
  const box = useElementSize(strip);
  const near = useNear(strip, scroller);
  const [w, h] = ASPECT_RATIO[aspect];
  return (
    <button type="button" className="template-card" onClick={onOpen}>
      <span ref={strip} className="template-strip" style={{ aspectRatio: `${w * spec.slides} / ${h}` }}>
        {near && box.width > 0 && <CardStrip spec={spec} aspect={aspect} sources={sources} box={box} />}
      </span>
      <span className="template-name">{spec.label}</span>
      <span className="template-meta">{templateMeta(spec)}</span>
    </button>
  );
}

/** The slides large, one page each; neighbours touch, so what crosses a cut reads as one picture. */
function TemplatePager({ spec, aspect, sources }: TemplateProps) {
  const frame = useRef<HTMLDivElement>(null);
  const pager = useRef<HTMLDivElement>(null);
  const box = useElementSize(frame);
  const [page, setPage] = useState(0);
  const drawSources = usePlaceholderSources(sources);
  const project = useMemo(
    () => withStableIds(buildTemplate(spec, aspect, placeholderPhotos(spec, aspect)), `tpl-large-${spec.id}-${aspect}-`),
    [spec, aspect],
  );
  const [w, h] = ASPECT_RATIO[aspect];
  const pageWidth = Math.floor(Math.min(box.width * PAGE_WIDTH, (window.innerHeight * PAGE_HEIGHT * w) / h));
  // Never wider than a page and its two peeks, which is all that is painted.
  const width = Math.min(box.width, pageWidth / PAGE_WIDTH);
  const side = (width - pageWidth) / 2;
  const live = paintWindow(page, spec.slides);
  return (
    <div className="template-pager-frame" ref={frame}>
      <div
        ref={pager}
        className="template-pager"
        style={{ width, height: (pageWidth * h) / w }}
        tabIndex={0}
        role="group"
        aria-label={`${spec.label}, ${templateMeta(spec)}`}
        onScroll={() => {
          if (pager.current) setPage(pageFromScroll(pager.current.scrollLeft, pageWidth, spec.slides));
        }}
      >
        <span className="template-pager-side" style={{ width: side }} />
        {Array.from({ length: spec.slides }, (_, i) => (
          <div key={i} className="template-page" style={{ width: pageWidth }}>
            {pageWidth > 0 && live.includes(i) && (
              <SlidesCanvas
                project={project}
                first={i}
                count={1}
                slideWidth={pageWidth}
                sources={sources}
                drawSources={drawSources}
              />
            )}
          </div>
        ))}
        <span className="template-pager-side" style={{ width: side }} />
      </div>
      <Dots count={spec.slides} current={page} />
    </div>
  );
}

/** Mounted while open: closing it while the picker is up drops the pick. */
function TemplateSheet({ spec, aspect, sources, onClose }: TemplateProps & { onClose(): void }) {
  const { locked, start } = useJob();
  const slots = photoSlots(spec);
  const hint = repeatHint(slots);
  const choose = () =>
    start(async (alive) => {
      const photos = await pickPhotos(sources, slots);
      if (photos.length === 0 || !alive()) return;
      await facesSettled(photos.map((p) => p.asset));
      await createFromDraft(withFacesFramed(buildTemplate(spec, aspect, photos)));
    });
  return (
    <Sheet open onClose={onClose} title={spec.label}>
      <p className="create-note">{templateMeta(spec)}</p>
      <TemplatePager spec={spec} aspect={aspect} sources={sources} />
      {hint && <p className="create-note">{hint}</p>}
      <button type="button" className="btn btn-primary btn-block" disabled={locked} onClick={choose}>
        {chooseLabel(slots)}
      </button>
    </Sheet>
  );
}

export function TemplatesScreen({ sources }: { sources: PreviewSources }) {
  const [aspect, setAspect] = useState<Aspect>(DEFAULT_ASPECT);
  const [family, setFamily] = useState<FamilyFilter>("all");
  const [open, setOpen] = useState<TemplateSpec | null>(null);
  const busy = useEditor((s) => s.busy !== null);
  const list = useRef<HTMLDivElement>(null);
  const shown = templatesIn(TEMPLATES, family);

  return (
    <main className="screen create-screen">
      <header className="screen-header">
        <IconButton icon="back" label="Back to projects" onClick={goBack} />
        <h1 className="screen-title">Templates</h1>
      </header>
      <div className="create-options">
        <AspectChoice value={aspect} onChange={setAspect} disabled={busy} />
      </div>
      <div className="family-chips" role="radiogroup" aria-label="Kind of template">
        {FILTERS.map((f) => (
          <button
            key={f.family}
            type="button"
            role="radio"
            aria-checked={f.family === family}
            className={f.family === family ? "family-chip selected" : "family-chip"}
            onClick={() => {
              setFamily(f.family);
              if (list.current) list.current.scrollTop = 0;
            }}
          >
            {f.label}
          </button>
        ))}
      </div>
      <div className="create-body template-list" ref={list}>
        {shown.map((t) => (
          <TemplateCard
            key={t.id}
            spec={t}
            aspect={aspect}
            sources={sources}
            scroller={list}
            onOpen={() => {
              if (!busy) setOpen(t);
            }}
          />
        ))}
        {shown.length === 0 && <p className="create-note">No templates here yet.</p>}
      </div>
      {open && (
        <TemplateSheet key={open.id} spec={open} aspect={aspect} sources={sources} onClose={() => setOpen(null)} />
      )}
    </main>
  );
}
