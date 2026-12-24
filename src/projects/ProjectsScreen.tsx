// Projects: every carousel as a card (slide 1's thumbnail in the project's
// own aspect, name, "3 slides · 3:4" / "edited 2 h ago"), newest first. Tap opens it;
// long-press or ⋮ opens Rename / Duplicate / Delete. Delete hides the card at
// once and offers Undo for 5 s (see projects.ts). A damaged project says
// "Can't open" and only offers Delete.
// Photo dump and Templates, the ways to start from photos, have their own
// buttons over the cards (and under New when there are none).
//
// Tapping the title DEV_TAPS times in a row toggles developer mode.

import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { navigate, type Screen } from "../app/nav";
import type { ProjectSummary } from "../core/types";
import { tapTitle, useDevMode } from "../dev/devMode";
import type { PreviewSources } from "../editor/previewSources";
import { useEditor } from "../editor/store";
import { Icon } from "../ui/icons";
import { IconButton } from "../ui/IconButton";
import { Sheet } from "../ui/Sheet";
import { Snackbar } from "../ui/Snackbar";
import { cssAspect } from "./aspects";
import { cardSubtitle, nameProblem } from "./format";
import { NewProjectSheet } from "./NewProjectSheet";
import {
  commitPendingDelete,
  DELETE_UNDO_MS,
  deleteWithUndo,
  duplicate,
  loadThumbnails,
  openFromList,
  refreshProjects,
  rename,
  stopThumbnails,
  thumbKey,
  undoDelete,
  useProjects,
  visibleSummaries,
} from "./projects";

const LONG_PRESS_MS = 500;
/** A finger that moves further than this is scrolling, not pressing. */
const PRESS_SLOP_PX = 10;

export interface ProjectsScreenProps {
  sources: PreviewSources;
}

/** Long-press (and the context menu, which is how desktop and some WebViews report it). */
function useLongPress(onLongPress: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const start = useRef<[number, number] | null>(null);
  /** The press became a long-press: the click that follows is not a tap. */
  const fired = useRef(false);

  const cancel = () => {
    clearTimeout(timer.current);
    start.current = null;
  };
  const fire = () => {
    cancel();
    fired.current = true;
    onLongPress();
  };

  useEffect(() => () => clearTimeout(timer.current), []);

  return {
    fired,
    handlers: {
      onPointerDown: (e: ReactPointerEvent) => {
        fired.current = false;
        start.current = [e.clientX, e.clientY];
        clearTimeout(timer.current);
        timer.current = setTimeout(fire, LONG_PRESS_MS);
      },
      onPointerMove: (e: ReactPointerEvent) => {
        const s = start.current;
        if (s && Math.hypot(e.clientX - s[0], e.clientY - s[1]) > PRESS_SLOP_PX) cancel();
      },
      onPointerUp: cancel,
      onPointerCancel: cancel,
      onPointerLeave: cancel,
      onContextMenu: (e: ReactMouseEvent) => {
        e.preventDefault();
        if (!fired.current) fire();
      },
    },
  };
}

function ProjectCard({
  project,
  now,
  thumb,
  onOpen,
  onMenu,
}: {
  project: ProjectSummary;
  now: number;
  /** URL; null: none (placeholder); undefined: still loading. */
  thumb: string | null | undefined;
  onOpen(): void;
  onMenu(): void;
}) {
  const press = useLongPress(onMenu);
  const tap = () => {
    if (press.fired.current) {
      press.fired.current = false;
      return;
    }
    if (project.damaged) onMenu();
    else onOpen();
  };
  return (
    <div
      className={project.damaged ? "project-card damaged" : "project-card"}
      role="button"
      tabIndex={0}
      aria-label={project.damaged ? `${project.name}, can't open` : `Open ${project.name}`}
      onClick={tap}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          tap();
        }
      }}
      {...press.handlers}
    >
      <div className="project-thumb" style={{ aspectRatio: cssAspect(project.aspect) }}>
        {thumb ? (
          <img src={thumb} alt="" decoding="async" draggable={false} />
        ) : (
          <span className={thumb === undefined && !project.damaged ? "thumb-placeholder loading" : "thumb-placeholder"}>
            <Icon name="photos" size={28} />
          </span>
        )}
        {project.damaged && <span className="thumb-badge">Can't open</span>}
      </div>
      <div className="project-meta">
        <div className="project-name">{project.name}</div>
        {(project.damaged ? ["Can't open"] : cardSubtitle(project, now)).map((line) => (
          <div key={line} className="project-sub">
            {line}
          </div>
        ))}
        <IconButton
          icon="more"
          label={`More for ${project.name}`}
          className="project-more"
          // The card's own press handling must not see this button's press.
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onMenu();
          }}
        />
      </div>
    </div>
  );
}

/** Mounted per project (keyed by id), so the field starts with its name. */
function RenameSheet({ project, onClose }: { project: ProjectSummary; onClose(): void }) {
  const [value, setValue] = useState(project.name);
  const busy = useEditor((s) => s.busy !== null);

  const problem = nameProblem(value);
  const unchanged = value.trim() === project.name;
  const save = async () => {
    if (problem || unchanged) return;
    // Failed: the error is shown and the sheet stays for another try.
    if (await rename(project.id, value)) onClose();
  };

  return (
    <Sheet open onClose={onClose} title="Rename">
      <form
        className="rename-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input
          className="text-input"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label="Project name"
          aria-invalid={problem !== null}
          autoFocus
          enterKeyHint="done"
        />
        <div className="field-problem" role="alert">
          {problem}
        </div>
        <div className="sheet-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || problem !== null || unchanged}>
            Save
          </button>
        </div>
      </form>
    </Sheet>
  );
}

function MenuSheet({
  project,
  onClose,
  onRename,
}: {
  project: ProjectSummary | null;
  onClose(): void;
  onRename(p: ProjectSummary): void;
}) {
  if (!project) return null;
  const act = (fn: () => void) => () => {
    onClose();
    fn();
  };
  return (
    <Sheet open onClose={onClose} title={project.name}>
      <div className="menu-list">
        {!project.damaged && (
          <>
            <button type="button" className="menu-item" onClick={act(() => onRename(project))}>
              <Icon name="text" /> Rename
            </button>
            <button type="button" className="menu-item" onClick={act(() => void duplicate(project.id))}>
              <Icon name="duplicate" /> Duplicate
            </button>
          </>
        )}
        <button type="button" className="menu-item danger" onClick={act(() => void deleteWithUndo(project))}>
          <Icon name="trash" /> Delete
        </button>
      </div>
    </Sheet>
  );
}

/** The two ways to start from photos, each with its own screen. */
function StartButtons({ disabled, onGo }: { disabled: boolean; onGo(to: Screen): void }) {
  return (
    <div className="start-buttons">
      <button type="button" className="btn" disabled={disabled} onClick={() => onGo({ name: "dump" })}>
        <Icon name="photoDump" /> Photo dump
      </button>
      <button type="button" className="btn" disabled={disabled} onClick={() => onGo({ name: "templates" })}>
        <Icon name="templates" /> Templates
      </button>
    </div>
  );
}

export function ProjectsScreen({ sources }: ProjectsScreenProps) {
  const all = useProjects((s) => s.summaries);
  const pending = useProjects((s) => s.pendingDelete);
  const summaries = useMemo(() => visibleSummaries(all, pending), [all, pending]);
  const thumbs = useProjects((s) => s.thumbs);
  const busy = useEditor((s) => s.busy !== null);
  const devOn = useDevMode((s) => s.on);

  const [menuFor, setMenuFor] = useState<ProjectSummary | null>(null);
  const [renaming, setRenaming] = useState<ProjectSummary | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Listed on arrival: the editor's project is closed by then (leave guard),
  // so no card shows a `.session` of its own.
  useEffect(() => {
    void refreshProjects();
  }, []);

  useEffect(() => {
    if (!summaries) return;
    void loadThumbnails(summaries);
    return stopThumbnails;
  }, [summaries]);

  // Ages are relative to when the list was drawn.
  const now = useMemo(() => Date.now(), [summaries]);

  const open = (p: ProjectSummary) => {
    if (!busy) void openFromList(p.id, sources);
  };
  /** Undo is only offered here, so a delete waiting for it is carried out first. */
  const go = async (to: Screen) => {
    await commitPendingDelete();
    await navigate(to);
  };
  const onTitle = () => {
    if (tapTitle()) setToast(devOn ? "Developer mode off" : "Developer mode on");
  };

  return (
    <main className="screen projects-screen">
      <header className="screen-header">
        <h1 className="screen-title" onClick={onTitle}>
          Carousel Studio
        </h1>
      </header>

      <div className="projects-body">
        {summaries && summaries.length === 0 && (
          <div className="empty-state">
            <p className="empty-text">Lay photos across slides that swipe as one picture.</p>
            <button type="button" className="btn btn-primary btn-big" disabled={busy} onClick={() => setNewOpen(true)}>
              <Icon name="plus" /> New carousel
            </button>
            <StartButtons disabled={busy} onGo={(to) => void go(to)} />
          </div>
        )}
        {summaries && summaries.length > 0 && <StartButtons disabled={busy} onGo={(to) => void go(to)} />}
        {summaries && summaries.length > 0 && (
          <div className="project-grid">
            {summaries.map((p) => (
              <ProjectCard
                key={p.id}
                project={p}
                now={now}
                thumb={thumbs[thumbKey(p)]}
                onOpen={() => open(p)}
                onMenu={() => setMenuFor(p)}
              />
            ))}
          </div>
        )}
      </div>

      {summaries && summaries.length > 0 && (
        <button
          type="button"
          // Lifted over the snackbar while one shows.
          className={pending || toast ? "fab raised" : "fab"}
          disabled={busy}
          onClick={() => setNewOpen(true)}
        >
          <Icon name="plus" /> New
        </button>
      )}

      <MenuSheet project={menuFor} onClose={() => setMenuFor(null)} onRename={setRenaming} />
      {renaming && <RenameSheet key={renaming.id} project={renaming} onClose={() => setRenaming(null)} />}
      <NewProjectSheet open={newOpen} onClose={() => setNewOpen(false)} sources={sources} />

      {pending ? (
        <Snackbar
          key={pending.id}
          message={`Deleted ${pending.name}`}
          actionLabel="Undo"
          onAction={undoDelete}
          onDismiss={() => void commitPendingDelete()}
          durationMs={DELETE_UNDO_MS}
        />
      ) : (
        <Snackbar message={toast} onDismiss={() => setToast(null)} />
      )}
    </main>
  );
}
