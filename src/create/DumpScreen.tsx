// Photo dump: choose 5–20 photos, swipe through ready arrangements of them,
// open one in the editor. No project exists until "Use this one".
//
// A scroll-snap pager with one page per arrangement; only the page shown and
// its neighbours (`paintWindow`) hold canvases, one per row of slides.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { goBack } from "../app/nav";
import type { Aspect } from "../core/types";
import { pickPhotos } from "../editor/actions";
import { useElementSize } from "../editor/Canvas";
import type { PreviewSources } from "../editor/previewSources";
import { facesSettled, withFacesFramed } from "../editor/seam/faces";
import { newLayerId } from "../editor/store";
import { pageFromScroll, paintWindow } from "../preview/pager";
import { DEFAULT_ASPECT } from "../projects/aspects";
import { createFromDraft } from "../projects/projects";
import { withStableIds } from "../templates/build";
import { DUMP_MAX_PHOTOS, DUMP_MIN_PHOTOS, dumpVariants } from "../templates/dumpLayouts";
import type { DumpVariant, ImageSource } from "../templates/types";
import { Icon } from "../ui/icons";
import { IconButton } from "../ui/IconButton";
import { AspectChoice } from "./AspectChoice";
import { afterPick, dumpMeta, rowsIn, slideRatio } from "./createOps";
import { Dots } from "./Dots";
import { useJob } from "./hooks";
import { SlidesCanvas } from "./SlidesCanvas";
import "./create.css";

/** Between two rows of slides, CSS px. */
const ROW_GAP = 8;
/** Twenty photos on a slow phone; until then the photos are framed by their middle. */
const ALL_FACES_WAIT_MS = 20_000;

/** All slides of `variant`, as large as the page allows. */
function VariantSlides({ variant, sources }: { variant: DumpVariant; sources: PreviewSources }) {
  const ref = useRef<HTMLDivElement>(null);
  const box = useElementSize(ref);
  const { project } = variant;
  const { perRow, slideWidth, rows } = rowsIn(box, project.slideCount, slideRatio(project), ROW_GAP);
  // The sources themselves, not `forScale`: a photo first shown small in one
  // arrangement is loaded again, sharper, for one that shows it large.
  const drawSources = useCallback(
    (k: number) => {
      sources.pxPerWorld = k;
      return sources;
    },
    [sources],
  );
  return (
    <div className="dump-slides" ref={ref}>
      {slideWidth > 0 && (
        <div className="dump-rows" style={{ width: slideWidth * perRow, gap: ROW_GAP }}>
          {rows.map((r) => (
            <SlidesCanvas
              key={r.first}
              project={project}
              first={r.first}
              count={r.count}
              slideWidth={slideWidth}
              sources={sources}
              drawSources={drawSources}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function DumpScreen({ sources }: { sources: PreviewSources }) {
  const [aspect, setAspect] = useState<Aspect>(DEFAULT_ASPECT);
  const [photos, setPhotos] = useState<readonly ImageSource[]>([]);
  /** The photos whose faces are known: arrangements show at once, and are framed again once, when this catches up. */
  const [looked, setLooked] = useState<readonly ImageSource[] | null>(null);
  const [seed, setSeed] = useState(0);
  const [page, setPage] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const { locked, start } = useJob();
  const pager = useRef<HTMLDivElement>(null);

  // Own layer ids each time: the sources keep the last bitmap of a layer id,
  // which must not show up in another arrangement.
  const variants = useMemo(() => {
    if (photos.length === 0) return [];
    const run = newLayerId();
    return dumpVariants(photos, aspect, seed).map((v) => ({
      ...v,
      project: withStableIds(looked === photos ? withFacesFramed(v.project) : v.project, `dump-${run}-${v.id}-`),
    }));
  }, [photos, aspect, seed, looked]);
  const current = Math.min(page, Math.max(0, variants.length - 1));
  const live = paintWindow(current, variants.length);
  const shown: DumpVariant | undefined = variants[current];

  useEffect(() => {
    let current = true;
    if (photos.length > 0) {
      void facesSettled(
        photos.map((p) => p.asset),
        ALL_FACES_WAIT_MS,
      ).then(() => current && setLooked(photos));
    }
    return () => {
      current = false;
    };
  }, [photos]);

  useEffect(() => {
    // The editor sets its own scale when it mounts; put it back anyway, as the swipe preview does.
    const saved = sources.pxPerWorld;
    return () => {
      sources.pxPerWorld = saved;
    };
  }, [sources]);

  const choose = () =>
    start(async (alive) => {
      setMessage(null);
      const picked = await pickPhotos(sources, DUMP_MAX_PHOTOS);
      if (!alive()) return;
      const next = afterPick(photos, picked);
      setMessage(next.message);
      if (!next.changed) return;
      setPhotos(next.photos);
      setPage(0);
      if (pager.current) pager.current.scrollLeft = 0;
    });
  const use = (v: DumpVariant) =>
    start(async () => {
      await facesSettled(photos.map((p) => p.asset));
      await createFromDraft(withFacesFramed(v.project));
    });

  return (
    <main className="screen create-screen">
      <header className="screen-header">
        <IconButton icon="back" label="Back to projects" onClick={goBack} />
        <h1 className="screen-title">Photo dump</h1>
      </header>
      <div className="create-options">
        <AspectChoice value={aspect} onChange={setAspect} disabled={locked} />
      </div>
      {message && (
        <p className="create-message" role="alert">
          {message}
        </p>
      )}

      {photos.length === 0 ? (
        <div className="create-body dump-start">
          <p className="create-note">
            Choose {DUMP_MIN_PHOTOS} to {DUMP_MAX_PHOTOS} photos, and they are laid out for you in the order you chose
            them.
          </p>
          <button type="button" className="btn btn-primary btn-big" disabled={locked} onClick={choose}>
            <Icon name="photos" /> Choose photos
          </button>
        </div>
      ) : (
        <>
          {variants.length === 0 ? (
            <div className="create-body dump-start">
              <p className="create-note">There is no arrangement for these photos yet. Try other photos.</p>
            </div>
          ) : (
            <>
              <div
                ref={pager}
                className="dump-pager"
                tabIndex={0}
                role="group"
                aria-label="Arrangements"
                onScroll={() => {
                  const el = pager.current;
                  if (el) setPage(pageFromScroll(el.scrollLeft, el.clientWidth, variants.length));
                }}
              >
                {variants.map((v, i) => (
                  <section key={i} className="dump-page" aria-label={`${v.label}, ${i + 1} of ${variants.length}`}>
                    <h2 className="dump-label">{v.label}</h2>
                    <p className="dump-meta">{dumpMeta(v.project)}</p>
                    {live.includes(i) && <VariantSlides variant={v} sources={sources} />}
                  </section>
                ))}
              </div>
              <Dots count={variants.length} current={current} />
            </>
          )}
          <div className="dump-actions">
            <button type="button" className="btn" disabled={locked || !shown} onClick={() => setSeed((n) => n + 1)}>
              <Icon name="shuffle" size={20} /> Shuffle
            </button>
            <button type="button" className="btn" disabled={locked} onClick={choose}>
              <Icon name="photos" size={20} /> Choose other photos
            </button>
            <button
              type="button"
              className="btn btn-primary dump-use"
              disabled={locked || !shown}
              onClick={() => shown && use(shown)}
            >
              Use this one
            </button>
          </div>
        </>
      )}
    </main>
  );
}
