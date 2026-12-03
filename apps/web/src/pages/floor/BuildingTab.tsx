import {
  completenessIssues,
  riserBoards,
  scenarioSupply,
  suppliedIn,
  supplyBreaks,
  type Scenario,
  riserOf,
  addRiser,
  removeRiser,
  riserConnected,
  distributionOf,
  type Distribution,
  riserRows,
  riserSources,
  setBoardRiser,
  setRiser,
  sourceConnected,
  onPlanOf,
  nextRoutePoint,
  finishRoute,
  itemOfElement,
  usuallyFeeds,
  KIND_LABELS,
  isWarningCode,
  hiddenInBuildingTab,
  floorStatus,
  type Element,
  type Project,
  type Floor,
  type Riser,
  type Discipline,
  buildingHeight,
  floorHeightM,
  riserLengthM,
  typeHeightM,
} from '@neuromep/shared';
import {
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type Ref,
} from 'react';
import type { EngineReply } from '../../workspace/engineRun';
import { Modal, NumberInput } from '../../components/fields';
import { PanelResizer, usePanelWidth } from '../../components/PanelResizer';
import { StatusMark } from '../../layout/icons';
import { useNotice } from '../../layout/Shell';
import { DemandFactorsDialog } from './DemandFactorsDialog';
import { STATUS_ICON } from './FloorStatusDialog';
import type { PanelIssue } from './issues';
import {
  boardGap,
  connections,
  FILTER_LABEL,
  isGreyed,
  type FloorFilter,
  type ViewOverride,
} from './buildingFilter';

/** Height between floors in the riser diagram (doubled 8 Nov 2026: 70 was congested). */
const ROW = 140;
const TOP = 40;
/** x of the n-th busbar riser (any number since 22 Nov 2026, added with "Add busbar riser"). */
const riserX = (i: number) => 330 + i * 22;
const BOARD_X = 760;
const SOURCE_X = 16;
const SOURCE_W = 78;
const SOURCE_GAP = 92;
const FILTER_W = 104;

/**
 * Building tab (Figma 3.5 - 3.8, FR-19 / FR-20): floors stacked top-down (A-13) with the risers on
 * the left. Click a riser to choose what feeds it (transformer or LV panel / MDB), click a floor
 * board to choose the riser feeding it; both are stored in the project. Building Summary with
 * floor status, Busbar Riser Design, Cable Size Calculator (enabled once a transformer feeds something; was: a riser leads back to a
 * transformer, A-07) with the riser Cost (busbar rating x 2.2 AED per riser, 3 Nov 2026),
 * Save / Cancel.
 */
type Pt = { x: number; y: number };
/** A feeder corner tied to the layout (`Cable.buildingPath`, 18 Nov 2026). */
export type BuildingCorner = { floorId: string; dy: number; slot: number };

/**
 * The drawn path held horizontal / vertical (18 Nov 2026): leaves the start component up or down,
 * reaches every later point along the floor first, so it always ends on the component.
 */
function squared(pts: Pt[]): Pt[] {
  const out: Pt[] = [pts[0]!];
  for (let k = 1; k < pts.length; k++) {
    const p = out.at(-1)!;
    const q = pts[k]!;
    if (p.x !== q.x && p.y !== q.y) out.push(k === 1 ? { x: p.x, y: q.y } : { x: q.x, y: p.y });
    out.push(q);
  }
  return out;
}

export function BuildingTab(props: {
  floors: Floor[];
  model: Project['model'];
  zoom: number;
  readOnly: boolean;
  /** Risers changed; with `distribution` when the Connection Type changes (22 Nov 2026). */
  onRisers: (risers: Riser[], distribution?: Distribution) => void;
  /** Floor heights per type and the mechanical floors (A-40, 3 Dec 2026). */
  heights?: Pick<Project['building'], 'floorHeights' | 'mechanicalFloorIds'>;
  /** A floor's own height typed beside its name; null = its type's height (A-40). */
  onFloorHeight?: (floorId: string, heightM: number | null) => void;
  /** Rename a floor (Technical Lead; user request 7 Nov 2026); absent = names read-only. */
  onRename?: (floorId: string, name: string) => void;
  onSave: () => void;
  /** Cable Size Calculator: Cable Size for the whole project (FR-21, A-07); null if it failed. */
  onCableSize: () => Promise<EngineReply | null>;
  /**
   * Feeder tool armed in the Building tab (user request 8 Nov 2026): click a component on one
   * floor, then one on another, and type the feeder's length.
   */
  feederArmed?: boolean;
  /**
   * Set to a function taking back the last point of the feeder being drawn (true when there was
   * one): the toolbar Undo uses it (1 Dec 2026).
   */
  stepBackRef?: Ref<() => boolean>;
  /** Told when a feeder starts or stops being drawn (Undo is enabled while drawing). */
  onDrawing?: (drawing: boolean) => void;
  /** A new feeder between two components with the length typed; returns why it cannot be. */
  onFeeder?: (from: Element, to: Element, lengthM: number, path: BuildingCorner[]) => string | null;
  /** Library symbols by item key (data URLs), drawn as in the Component Library (9 Nov 2026). */
  symbols?: Map<string, string>;
  /** A feeder's typed length changed, or the feeder removed (null). */
  onFeederLength?: (cableId: string, lengthM: number | null) => void;
  /**
   * Properties of a clicked component or feeder, shown in the Building Summary below Save /
   * Cancel (user request 18 Nov 2026) - the same cards as the Floor Setup right panel.
   */
  properties?: (id: string) => ReactNode;
  /**
   * Warnings of feeders between floors (22 Nov 2026: the plan's own warnings stay in Floor Setup,
   * the ones across floors are shown here only).
   */
  issues?: PanelIssue[];
}) {
  const notice = useNotice();
  const { model } = props;
  /** Building Summary width, dragged by its left edge (18 Nov 2026). */
  const side = usePanelWidth('building-summary', 240);
  const risers = riserRows(model.risers);
  /** Busbar risers or feeders between floors (Connection Type, 22 Nov 2026). */
  const riserMode = distributionOf(model) === 'busbar-riser';
  /** Last line of the floor rows: right of the last riser (at least three slots wide). */
  const lastRiserX = riserX(Math.max(3, risers.length) - 1);
  /** A deletion that cuts supplies, waiting for the engineer to confirm (22 Nov 2026). */
  const [confirm, setConfirm] = useState<{
    title: string;
    lines: string[];
    action: string;
    run: () => void;
  } | null>(null);
  /** What a riser connects, in words: its source and the boards on its tap-offs. */
  const riserLinks = (r: Riser, n: number) =>
    `Riser ${n}: ${r.fedFromId ? `fed from ${model.elements.find((e) => e.id === r.fedFromId)?.tag ?? '?'}` : 'no source'}${
      r.feeds.length
        ? `; tap-offs to ${r.feeds.map((id) => model.elements.find((e) => e.id === id)?.tag ?? '?').join(', ')}`
        : ''
    }`;
  /** Deletes a riser; asks first when it is connected to components. */
  function deleteRiser(r: Riser) {
    const n = risers.findIndex((x) => x.id === r.id) + 1;
    const run = () => {
      change(removeRiser(model.risers, r.id));
      setSelected(null);
      notice(`Riser ${n} deleted.`);
    };
    if (!riserConnected(r)) return run();
    setConfirm({
      title: `Delete Riser ${n}?`,
      lines: [riserLinks(r, n)],
      action: 'Delete busbar riser',
      run,
    });
  }
  /** Connection Type: switching to feeders deletes the risers - asked first when connected. */
  function chooseDistribution(next: Distribution) {
    if (next === 'busbar-riser') {
      props.onRisers(risers.length ? risers : addRiser([]), 'busbar-riser');
      setSized(false);
      return;
    }
    const run = () => {
      props.onRisers([], 'feeder');
      setSized(false);
      setSelected(null);
    };
    const linked = risers.flatMap((r, i) => (riserConnected(r) ? [riserLinks(r, i + 1)] : []));
    if (linked.length === 0) return run();
    setConfirm({
      title: 'Use feeders instead of busbar risers?',
      lines: linked,
      action: `Delete ${risers.length === 1 ? 'the busbar riser' : `${risers.length} busbar risers`}`,
      run,
    });
  }
  /** Risers as they were when the tab opened (Cancel). */
  const [opened] = useState(model.risers);
  const [sized, setSized] = useState(false);
  const [running, setRunning] = useState(false);
  const [cost, setCost] = useState<Pick<
    EngineReply,
    'risers' | 'feeders' | 'risersAed' | 'feedersAed' | 'totalAed'
  > | null>(null);
  const [dfOpen, setDfOpen] = useState(false);
  const [scenario, setScenario] = useState<Scenario>('normal');
  /** The riser whose source is being chosen (click a component on any floor). */
  const [picking, setPicking] = useState<string | null>(null);
  /** The component or feeder clicked: its properties are shown in the Building Summary. */
  const [selected, setSelected] = useState<string | null>(null);
  /** An item shown from the warnings (flashes for a moment). */
  const [flash, setFlash] = useState<string | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => clearTimeout(flashTimer.current ?? undefined), []);
  /** A warning clicked: select its item, bring it into view and flash it (22 Nov 2026). */
  function locate(id: string) {
    setSelected(id);
    setFlash(id);
    clearTimeout(flashTimer.current ?? undefined);
    flashTimer.current = setTimeout(() => setFlash(null), 2600);
    svgRef.current
      ?.querySelector(`[data-id="${CSS.escape(id)}"]`)
      ?.scrollIntoView?.({ block: 'center', inline: 'center', behavior: 'smooth' });
  }
  useEffect(() => {
    if (!picking) return;
    const onKey = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && setPicking(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picking]);
  /** What feeds each component by a feeder (cable-fed boards are drawn greyed). */
  const cableFrom = new Map(
    model.cables.map((c) => [
      c.to.elementId,
      model.elements.find((e) => e.id === c.from.elementId)?.tag,
    ]),
  );
  /** The floor whose name is being edited, and the name typed so far. */
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const finishRename = () => {
    if (renaming && renaming.name.trim()) props.onRename?.(renaming.id, renaming.name);
    setRenaming(null);
  };
  const change = (next: Riser[]) => {
    props.onRisers(next);
    setSized(false);
  };

  // ----- view filters (user request 15 Nov 2026): view only, not stored in the project -----
  const [filters, setFilters] = useState<Record<string, FloorFilter>>({});
  const [overrides, setOverrides] = useState<Record<string, ViewOverride>>({});
  /** Per floor, the component whose Hide Reverse greyed the rest of it (its menu: Show Reverse). */
  const [reversed, setReversed] = useState<Record<string, string>>({});
  /** The floor whose filter menu is open. */
  const [floorMenu, setFloorMenu] = useState<string | null>(null);
  /** The component under the mouse: its Hide / Hide Reverse menu is shown. */
  const [hovered, setHovered] = useState<string | null>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keepMenu = () => {
    if (leaveTimer.current) clearTimeout(leaveTimer.current);
    leaveTimer.current = null;
  };
  /** Leaving the component or its menu: closes the menu unless the mouse moves into the other. */
  const leaveMenu = () => {
    keepMenu();
    leaveTimer.current = setTimeout(() => setHovered(null), 200);
  };
  useEffect(() => keepMenu, []);
  useEffect(() => {
    if (!floorMenu) return;
    const onKey = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && setFloorMenu(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [floorMenu]);
  const linked = connections({ ...model, risers });
  /** Items below the Feeder in the library: always greyed here, no actions (18 Nov 2026). */
  const fixedGrey = (e: Element) => hiddenInBuildingTab(e);
  const greyed = (e: Element) =>
    fixedGrey(e) || isGreyed(e, filters[e.floorId] ?? 'all', overrides[e.id], linked);
  /** A floor's filter: its components' own Hide / Show are cleared. */
  function chooseFilter(floorId: string, filter: FloorFilter) {
    setFilters((f) => ({ ...f, [floorId]: filter }));
    setReversed(({ [floorId]: _, ...rest }) => rest);
    setOverrides((o) =>
      Object.fromEntries(
        Object.entries(o).filter(
          ([id]) => model.elements.find((e) => e.id === id)?.floorId !== floorId,
        ),
      ),
    );
    setFloorMenu(null);
  }
  /**
   * Hide Reverse: only this component stays on its floor, every other one on that floor is
   * greyed (other floors untouched, 15 Nov 2026). Its menu then offers Show Reverse: every other
   * component on the floor shown again, this one left as it is.
   */
  function reverse(e: Element, show: boolean) {
    const others = model.elements.filter((x) => x.floorId === e.floorId && x.id !== e.id);
    setOverrides((o) => ({
      ...o,
      ...Object.fromEntries(others.map((x) => [x.id, show ? 'shown' : 'hidden'])),
      ...(show ? {} : { [e.id]: 'shown' }),
    }));
    setReversed(({ [e.floorId]: _, ...rest }) => (show ? rest : { ...rest, [e.floorId]: e.id }));
    setHovered(null);
  }
  const anyGreyed = model.elements.some((e) => !fixedGrey(e) && greyed(e));

  // Top floor first, then Ground, basements at the bottom - as in the building section (A-13).
  const rows = useMemo(() => [...props.floors].reverse(), [props.floors]);
  const floorY = (i: number) => TOP + i * ROW + 40;
  const bottomY = floorY(rows.length - 1);
  const boards = rows.map((f) => riserBoards(model, f.id));
  /** Wide enough for the longest tag, so neighbouring names never overlap (15 Nov 2026). */
  const gap = boardGap(boards.flat().map((b) => b.tag));
  const width = BOARD_X + Math.max(1, ...boards.map((b) => b.length)) * gap + 40;
  /** Where each component is drawn (left of its box, floor line), for the feeders between them. */
  const boxAt = new Map(
    boards.flatMap((list, i) =>
      list.map((b, k) => [b.id, { x: BOARD_X + k * gap, y: floorY(i) }] as const),
    ),
  );
  /** Centre of a component's symbol: where its feeders start and end. */
  const centreOf = (id: string): Pt | null => {
    const b = boxAt.get(id);
    return b ? { x: b.x + 16, y: b.y - 1 } : null;
  };
  /** A diagram point tied to the layout: nearest floor line, offset, component slots. */
  const toCorner = (p: Pt): BuildingCorner => {
    let i = 0;
    rows.forEach((_, k) => {
      if (Math.abs(p.y - floorY(k)) < Math.abs(p.y - floorY(i))) i = k;
    });
    return { floorId: rows[i]!.id, dy: p.y - floorY(i), slot: (p.x - BOARD_X - 16) / gap };
  };
  const fromCorner = (c: BuildingCorner): Pt | null => {
    const i = rows.findIndex((f) => f.id === c.floorId);
    return i < 0 ? null : { x: BOARD_X + 16 + c.slot * gap, y: floorY(i) + c.dy };
  };
  // Floor heights and the building height (A-40): a riser without a typed length is as long as
  // the building.
  const heightBuilding = {
    floors: props.floors,
    mechanicalFloorIds: props.heights?.mechanicalFloorIds ?? [],
    floorHeights: props.heights?.floorHeights,
  };
  const height = buildingHeight(heightBuilding);
  const lengthOf = (r: Riser) => riserLengthM(heightBuilding, r);
  const maxLen = Math.max(0, ...risers.map((r) => lengthOf(r) ?? 0));
  const tag = (id: string | null) => model.elements.find((e) => e.id === id)?.tag ?? null;

  /**
   * Drawn from the lowest floor up to its length, floor by floor at the floor heights (A-40); while
   * a floor has no height, up to the highest floor it feeds, else in proportion to its length.
   */
  function riserTop(r: Riser) {
    const len = lengthOf(r);
    if (len && height.heightM) {
      let below = 0;
      for (let i = rows.length - 1; i >= 0; i--) {
        const h = floorHeightM(heightBuilding, rows[i]!)!;
        if (len <= below + h) return floorY(i) - ((len - below) / h) * ROW;
        below += h;
      }
      return floorY(0) - ROW + 8;
    }
    const fed = rows.flatMap((_, i) => (boards[i]!.some((b) => r.feeds.includes(b.id)) ? [i] : []));
    if (fed.length > 0) return floorY(Math.min(...fed)) - 34;
    return len && maxLen ? bottomY - ((bottomY - TOP + 20) * len) / maxLen : bottomY;
  }

  /**
   * Click a riser, then the component that feeds it, on any floor (manager feedback, 7 Nov
   * 2026: the transformer, LV panels and MDBs are drawn on their floors). Clicking the riser
   * again removes its source; Escape cancels.
   */
  function chooseSource(r: Riser, n: number) {
    if (props.readOnly) return;
    if (riserSources(model).length === 0) {
      notice('Place a transformer or an LV panel / MDB in Floor Setup to feed the risers.');
      return;
    }
    setPicking(r.id);
    notice(
      `Click the component that feeds Riser ${n} - usually the transformer, an LV panel or an MDB - on any floor. Escape cancels.`,
    );
  }

  function pickSource(board: Element) {
    const n = risers.findIndex((r) => r.id === picking) + 1;
    change(setRiser(model.risers, picking!, { fedFromId: board.id }));
    setPicking(null);
    notice(`Riser ${n} is fed from ${board.tag}.`);
  }

  /** A click on a component: riser source or feeder end while choosing / drawing, else select it. */
  function boardClick(board: Element) {
    if (fixedGrey(board)) return;
    if (!props.readOnly && picking) return pickSource(board);
    if (!props.readOnly && props.feederArmed) return feederClick(board);
    setSelected(board.id);
  }
  const selectedItem =
    model.elements.find((e) => e.id === selected) ??
    model.cables.find((c) => c.id === selected) ??
    null;
  /** A busbar riser clicked: its properties, source, tap-offs and Delete (22 Nov 2026). */
  const selectedRiser = risers.find((r) => r.id === selected) ?? null;
  /** Risers with a length: the tap-offs a board can be put on. */
  const usableRisers = risers.flatMap((r, i) => (lengthOf(r) ? [{ id: r.id, n: i + 1 }] : []));

  // ----- feeders between floors (user request 8 Nov 2026; path drawn by hand, 9 Nov 2026) -----
  /** Feeder being drawn: its start component and the corners so far (diagram units). */
  const [draft, setDraft] = useState<{ from: Element; points: Pt[] } | null>(null);
  const [pointer, setPointer] = useState<Pt | null>(null);
  const [askLength, setAskLength] = useState<{
    from: Element;
    to: Element;
    route: Pt[];
  } | null>(null);
  const [lengthText, setLengthText] = useState('');
  const svgRef = useRef<SVGSVGElement>(null);
  // A feeder being drawn counts only while the Feeder tool is armed.
  const drawing = props.feederArmed ? draft : null;
  const floorName = (e: Element) => props.floors.find((f) => f.id === e.floorId)?.name ?? '';
  /** Diagram point under the mouse. */
  const at = (e: ReactMouseEvent): Pt => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / props.zoom, y: (e.clientY - r.top) / props.zoom };
  };
  /** Back to the point clicked before; from the start point the feeder is cancelled. */
  const stepBack = () => {
    if (!drawing) return false;
    setDraft(
      drawing.points.length > 1 ? { ...drawing, points: drawing.points.slice(0, -1) } : null,
    );
    return true;
  };
  useImperativeHandle(props.stepBackRef, () => stepBack);
  const isDrawing = drawing !== null;
  const { onDrawing } = props;
  useEffect(() => onDrawing?.(isDrawing), [isDrawing, onDrawing]);
  // Escape cancels the feeder being drawn; Backspace / Ctrl+Z take back the last point.
  useEffect(() => {
    if (!drawing) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select')) return;
      if (e.key === 'Escape') setDraft(null);
      const undo = (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z';
      if (e.key === 'Backspace' || undo) {
        e.preventDefault();
        setDraft(
          drawing.points.length > 1 ? { ...drawing, points: drawing.points.slice(0, -1) } : null,
        );
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawing]);
  function feederClick(board: Element) {
    if (board.kind === 'equipment') {
      notice(`${board.tag} is linked to its isolator through Fed from, not by a feeder.`);
      return;
    }
    if (board.kind === 'meter') {
      notice(`${board.tag} is a meter: choose what it measures in its Engineering Property.`);
      return;
    }
    const centre = centreOf(board.id);
    if (!centre) return;
    if (!drawing) {
      setDraft({ from: board, points: [centre] });
      notice(
        `Feeder from ${board.tag} (${floorName(board)}): click on the diagram to make each corner (kept horizontal or vertical), then click the component it feeds. Escape cancels, Backspace removes the last corner.`,
      );
      return;
    }
    if (drawing.from.id === board.id) {
      setDraft(null);
      return;
    }
    // Horizontal / vertical legs here (18 Nov 2026): a corner keeps the last leg square.
    const route = finishRoute(drawing.points, centre, true).slice(1, -1);
    setLengthText('');
    setAskLength({ from: drawing.from, to: board, route });
  }
  /** A click on the diagram while drawing adds a corner, kept horizontal or vertical. */
  function diagramClick(e: ReactMouseEvent) {
    if (!drawing || props.readOnly) return;
    const p = nextRoutePoint(drawing.points.at(-1)!, at(e), true);
    setDraft({ ...drawing, points: [...drawing.points, p] });
  }
  const finishFeeder = () => {
    if (!askLength) return;
    const problem = props.onFeeder?.(
      askLength.from,
      askLength.to,
      typedLength,
      askLength.route.map(toCorner),
    );
    if (problem) notice(problem);
    setAskLength(null);
    setDraft(null);
  };
  const typedLength = Number(lengthText);
  const lengthOk = lengthText.trim() !== '' && Number.isFinite(typedLength) && typedLength > 0;
  /** Feeders not drawn on a floor plan: between floors, or drawn here with a typed length. */
  const buildingFeeders = model.cables.filter((c) => {
    const from = model.elements.find((e) => e.id === c.from.elementId);
    return from && !onPlanOf(c, model.elements, from.floorId);
  });

  const symbol = (e: Element) => props.symbols?.get(itemOfElement(e)?.key ?? '') ?? null;
  const status = (f: Floor, d: Discipline) => STATUS_ICON[floorStatus(model, f.id, d)];
  const connected = sourceConnected({ ...model, risers });
  const fedRisers = risers.flatMap((r, i) => (lengthOf(r) && r.fedFromId ? [i] : []));
  /** One box per source, in riser order; a source with no supply of its own is marked. */
  const sources = [...new Set(fedRisers.map((i) => risers[i]!.fedFromId!))];
  const supplied = new Set([
    ...suppliedIn({ ...model, risers }, 'normal'),
    ...suppliedIn({ ...model, risers }, 'standby'),
  ]);
  const whyNotReady = connected
    ? null
    : 'Connect the transformer: draw a feeder from it on its floor plan, or here with Feeder to a component on another floor. A busbar riser is optional - if you use one, feed it from the transformer or from a board fed from it.';

  /** Filter button beside the floor name, clear of the first component on the floor. */
  const filterX = (f: Floor) =>
    Math.min((lastRiserX + BOARD_X) / 2 + f.name.length * 2.9 + 8, BOARD_X - FILTER_W - 22);

  return (
    <div className="building-tab" style={{ ['--side-w' as string]: `${side.width}px` }}>
      <div
        className="building-canvas"
        aria-label="Building view"
        // A click on empty space closes the properties (18 Nov 2026); components and feeders stop
        // their own clicks, so only a click elsewhere gets here.
        onClick={() => !drawing && setSelected(null)}
      >
        <NetworkCheck
          model={{ ...model, risers }}
          floors={props.floors}
          scenario={scenario}
          onScenario={setScenario}
          issues={props.issues ?? []}
          onLocate={locate}
        />
        {anyGreyed && (
          <p className="building-greyed">
            Some components are greyed (view only).{' '}
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                setFilters({});
                setOverrides({});
                setReversed({});
              }}
            >
              Show all
            </button>
          </p>
        )}
        <svg
          width={width * props.zoom}
          height={(bottomY + 50) * props.zoom}
          viewBox={`0 0 ${width} ${bottomY + 50}`}
          role="img"
          aria-label="Riser diagram"
          ref={svgRef}
          className={drawing ? 'drawing-feeder' : undefined}
          onClick={diagramClick}
          onMouseMove={(e) => drawing && setPointer(at(e))}
        >
          {/* Feeders between floors, under the symbols (9 Nov 2026: the path the engineer drew). */}
          {buildingFeeders.map((c, i) => {
            const a = centreOf(c.from.elementId);
            const b = centreOf(c.to.elementId);
            if (!a || !b) return null;
            const lane = BOARD_X - 12 - (i % 8) * 6;
            // The corners move with the layout (18 Nov 2026); older ones are plain diagram points.
            const corners = c.buildingPath?.length
              ? c.buildingPath.flatMap((k) => fromCorner(k) ?? [])
              : (c.buildingRoute ?? []);
            const pts: Pt[] = corners.length
              ? squared([a, ...corners, b])
              : // No corners drawn: an automatic lane left of the boards.
                [
                  a,
                  { x: a.x, y: a.y - 22 },
                  { x: lane, y: a.y - 22 },
                  { x: lane, y: b.y - 22 },
                  { x: b.x, y: b.y - 22 },
                  b,
                ];
            const d = pts.map((p, k) => `${k ? 'L' : 'M'} ${p.x} ${p.y}`).join(' ');
            // Greyed with its two ends.
            const ends = [c.from.elementId, c.to.elementId].map((id) =>
              model.elements.find((e) => e.id === id),
            );
            const faded = ends.every((e) => e && greyed(e));
            // Label on the longest leg.
            const legs = pts.slice(1).map((p, k) => [pts[k]!, p] as const);
            const len = (l: readonly [Pt, Pt]) => Math.hypot(l[1].x - l[0].x, l[1].y - l[0].y);
            const [p, q] = legs.reduce((best, l) => (len(l) > len(best) ? l : best));
            return (
              <g
                key={c.id}
                className={`building-feeder${faded ? ' greyed' : ''}${selected === c.id ? ' selected' : ''}${flash === c.id ? ' flash' : ''}`}
                data-id={c.id}
                role="button"
                aria-label={`Feeder ${c.tag}, ${c.manualLengthM ?? '?'} m`}
                aria-pressed={selected === c.id}
                onClick={(e) => {
                  if (drawing) return;
                  e.stopPropagation();
                  setLengthText(String(c.manualLengthM ?? ''));
                  setSelected(c.id);
                }}
              >
                <path d={d} className="building-feeder-hit" />
                <path d={d} />
                <text
                  x={(p.x + q.x) / 2 - 3}
                  y={(p.y + q.y) / 2 - 3}
                  className="building-feeder-tag"
                >
                  {c.tag} · {c.manualLengthM ?? '?'} m
                </text>
              </g>
            );
          })}
          {drawing && (
            <polyline
              className="building-feeder-draft"
              points={[
                ...drawing.points,
                ...(pointer ? [nextRoutePoint(drawing.points.at(-1)!, pointer, true)] : []),
              ]
                .map((p) => `${p.x},${p.y}`)
                .join(' ')}
            />
          )}
          {rows.map((f, i) => {
            const y = floorY(i);
            const onFloor = boards[i]!;
            return (
              <g key={f.id}>
                <line x1={lastRiserX + 24} y1={y} x2={BOARD_X} y2={y} className="floor-line" />
                {/* Floor height beside the name (A-40): empty = its floor type's height. */}
                <foreignObject x={lastRiserX + 30} y={y + 3} width={150} height={20}>
                  <label className="floor-height">
                    <NumberInput
                      className="floor-height-input"
                      ariaLabel={`Height of ${f.name} (m)`}
                      value={f.heightM && f.heightM > 0 ? f.heightM : null}
                      placeholder={String(typeHeightM(heightBuilding, f) ?? '-')}
                      disabled={props.readOnly || !props.onFloorHeight}
                      commit="blur"
                      onChange={(v) => {
                        if (v !== null && v <= 0) {
                          notice('A floor height is more than 0 m.');
                          return;
                        }
                        props.onFloorHeight?.(f.id, v);
                      }}
                    />
                    m
                    {f.heightM && f.heightM > 0
                      ? ''
                      : floorHeightM(heightBuilding, f)
                        ? ' (type)'
                        : ''}
                  </label>
                </foreignObject>
                {renaming?.id === f.id ? (
                  <foreignObject
                    x={lastRiserX + 30}
                    y={y - 24}
                    width={BOARD_X - lastRiserX - 36}
                    height={22}
                  >
                    <input
                      className="floor-name-input"
                      aria-label={`Name of ${f.name}`}
                      value={renaming.name}
                      autoFocus
                      onChange={(e) => setRenaming({ id: f.id, name: e.target.value })}
                      onBlur={finishRename}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') finishRename();
                        if (e.key === 'Escape') setRenaming(null);
                      }}
                    />
                  </foreignObject>
                ) : (
                  <text
                    x={(lastRiserX + BOARD_X) / 2}
                    y={y - 5}
                    className={`floor-label${props.onRename ? ' editable' : ''}`}
                    {...(props.onRename && {
                      role: 'button',
                      tabIndex: 0,
                      'aria-label': `Rename ${f.name}`,
                      onClick: () => setRenaming({ id: f.id, name: f.name }),
                      onKeyDown: (e: KeyboardEvent) =>
                        e.key === 'Enter' && setRenaming({ id: f.id, name: f.name }),
                    })}
                  >
                    {f.name}
                    {props.onRename && <title>Click to rename this floor</title>}
                  </text>
                )}
                {/* Filter beside the floor name (user request 15 Nov 2026). */}
                {renaming?.id !== f.id && (
                  <foreignObject
                    x={filterX(f)}
                    y={y - 19}
                    width={FILTER_W}
                    height={17}
                    className="floor-filter"
                  >
                    <button
                      type="button"
                      className={`floor-filter-btn${(filters[f.id] ?? 'all') !== 'all' ? ' on' : ''}`}
                      aria-label={`Filter ${f.name}: ${FILTER_LABEL[filters[f.id] ?? 'all']}`}
                      aria-haspopup="menu"
                      aria-expanded={floorMenu === f.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        setFloorMenu(floorMenu === f.id ? null : f.id);
                      }}
                    >
                      {FILTER_LABEL[filters[f.id] ?? 'all']} ▾
                    </button>
                  </foreignObject>
                )}
                {onFloor.length === 0 ? (
                  <g
                    className="floor-board empty"
                    role="button"
                    aria-label={`${f.name} board`}
                    onClick={() =>
                      notice(`Place a board on ${f.name} in Floor Setup to connect it.`)
                    }
                  >
                    <rect x={BOARD_X} y={y - 9} width="32" height="16" />
                    <line x1={BOARD_X} y1={y + 7} x2={BOARD_X + 32} y2={y - 9} />
                  </g>
                ) : (
                  onFloor.map((b, k) => {
                    const x = BOARD_X + k * gap;
                    const riser = risers.findIndex((r) => r.feeds.includes(b.id));
                    const main = usuallyFeeds(b.kind, 'busbar');
                    const byCable = cableFrom.get(b.id);
                    const source = risers.some((r) => r.fedFromId === b.id);
                    const kind = [
                      main ? 'main' : '',
                      byCable && riser < 0 ? 'cable-fed' : '',
                      source ? 'riser-source' : '',
                      picking ? 'picking' : '',
                      drawing?.from.id === b.id ? 'feeder-from' : '',
                      props.feederArmed ? 'feeding' : '',
                      b.kind === 'equipment' || b.kind === 'meter' ? 'equipment' : '',
                      greyed(b) ? 'greyed' : '',
                      fixedGrey(b) ? 'fixed-grey' : '',
                      selected === b.id ? 'selected' : '',
                      flash === b.id ? 'flash' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');
                    return (
                      <g key={b.id}>
                        {riser >= 0 && (
                          <path
                            className={`riser-link${greyed(b) ? ' greyed' : ''}`}
                            d={`M ${riserX(riser) + 6} ${y - 28} H ${x + 16} V ${y - 8}`}
                          />
                        )}
                        <g
                          className={`floor-board ${kind}`}
                          role="button"
                          aria-label={`${b.tag} board`}
                          data-id={b.id}
                          aria-disabled={fixedGrey(b) || undefined}
                          aria-pressed={selected === b.id}
                          data-greyed={greyed(b) || undefined}
                          onClick={(e) => {
                            e.stopPropagation();
                            boardClick(b);
                          }}
                          {...(!fixedGrey(b) && {
                            onMouseEnter: () => {
                              keepMenu();
                              setHovered(b.id);
                            },
                            onMouseLeave: leaveMenu,
                          })}
                        >
                          <title>
                            {`${b.tag} - ${KIND_LABELS[b.kind]}${byCable ? `, fed from ${byCable} by a feeder` : ''}${riser >= 0 ? `, on Riser ${riser + 1}` : ''}${source ? ', feeds a riser' : ''}`}
                          </title>
                          {/* The whole board and its tag take the click (no gaps). */}
                          <rect
                            className="board-hit"
                            x={x + 16 - (gap - 8) / 2}
                            y={y - 19}
                            width={gap - 8}
                            height={50}
                          />
                          {/* The symbol of the Component Library (9 Nov 2026). */}
                          <rect
                            className="board-frame"
                            x={x - 1}
                            y={y - 18}
                            width="34"
                            height="34"
                            rx="4"
                          />
                          {symbol(b) ? (
                            <image href={symbol(b)!} x={x} y={y - 17} width="32" height="32" />
                          ) : (
                            <>
                              <rect x={x} y={y - 9} width="32" height="16" />
                              <line x1={x} y1={y + 7} x2={x + 32} y2={y - 9} />
                            </>
                          )}
                          {/* The gap fits the longest tag: all tags on one line. */}
                          <text x={x + 16} y={y + 28} className="floor-label">
                            {b.tag}
                          </text>
                        </g>
                      </g>
                    );
                  })
                )}
              </g>
            );
          })}
          {risers.map((r, idx) =>
            lengthOf(r) ? (
              <rect
                key={r.id}
                className={`riser${picking === r.id ? ' picking' : ''}${selected === r.id ? ' selected' : ''}${flash === r.id ? ' flash' : ''}`}
                role="button"
                data-id={r.id}
                x={riserX(idx)}
                y={riserTop(r)}
                width="9"
                height={bottomY - riserTop(r)}
                aria-label={`Riser ${idx + 1}`}
                aria-pressed={selected === r.id}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!drawing) setSelected(r.id);
                }}
              >
                <title>
                  {`${lengthOf(r)} m${r.lengthM === null ? ' (building height)' : ''}. `}
                  {r.fedFromId
                    ? `Riser ${idx + 1}: fed from ${tag(r.fedFromId)} - click for its properties`
                    : `Riser ${idx + 1}: no source - click it to choose what feeds it`}
                </title>
              </rect>
            ) : null,
          )}
          {risers.map((r, idx) =>
            lengthOf(r) ? (
              <text
                key={`label-${r.id}`}
                x={riserX(idx) + 4.5}
                y={riserTop(r) - 4}
                className={`riser-label${r.fedFromId ? '' : ' unfed'}`}
              >
                R{idx + 1}
              </text>
            ) : null,
          )}
          {sources.map((id, k) => {
            const x = SOURCE_X + k * SOURCE_GAP;
            const source = model.elements.find((e) => e.id === id);
            const dead = source?.kind !== 'transformer' && !supplied.has(id);
            const label = tag(id) ?? '?';
            const fed = fedRisers.filter((i) => risers[i]!.fedFromId === id);
            return (
              <g key={id} aria-label={`Source ${label}`}>
                {fed.map((i) => (
                  <path
                    key={i}
                    className={`source-link${dead ? ' dead' : ''}`}
                    d={`M ${x + SOURCE_W / 2} ${bottomY + 16} V ${bottomY + 24 + k * 6} H ${riserX(i) + 4.5} V ${bottomY}`}
                  />
                ))}
                <rect
                  x={x}
                  y={bottomY - 16}
                  width={SOURCE_W}
                  height="32"
                  rx="6"
                  className={`tx-box${dead ? ' dead' : ''}`}
                >
                  <title>
                    {dead
                      ? `${label} has no supply itself: draw a feeder to it from the transformer in Floor Setup.`
                      : `${label} feeds ${fed.map((i) => `Riser ${i + 1}`).join(', ')}`}
                  </title>
                </rect>
                <text
                  x={x + SOURCE_W / 2}
                  y={bottomY + 4}
                  className="tx-text"
                  {...(label.length > 10
                    ? { textLength: SOURCE_W - 8, lengthAdjust: 'spacingAndGlyphs' }
                    : {})}
                >
                  {label}
                </text>
                {dead && (
                  <text x={x + SOURCE_W / 2} y={bottomY - 21} className="source-warning">
                    no supply
                  </text>
                )}
              </g>
            );
          })}
          {/* Menus last, so they are drawn over the components next to them. */}
          {floorMenu &&
            (() => {
              const i = rows.findIndex((f) => f.id === floorMenu);
              const f = rows[i];
              if (!f) return null;
              const current = filters[f.id] ?? 'all';
              // The second choice changes: Power Required, then Disconnected (Figma).
              const next: FloorFilter =
                current === 'power-required' ? 'disconnected' : 'power-required';
              return (
                <foreignObject x={filterX(f)} y={floorY(i)} width={190} height={46}>
                  <div
                    className="building-menu"
                    role="menu"
                    aria-label={`Filter ${f.name}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button type="button" role="menuitem" onClick={() => chooseFilter(f.id, 'all')}>
                      Show All Components
                    </button>
                    <button type="button" role="menuitem" onClick={() => chooseFilter(f.id, next)}>
                      {next === 'power-required'
                        ? 'Show Power Required'
                        : 'Show Disconnected Components'}
                    </button>
                  </div>
                </foreignObject>
              );
            })()}
          {hovered &&
            !drawing &&
            !picking &&
            (() => {
              const e = model.elements.find((x) => x.id === hovered);
              const at = boxAt.get(hovered);
              if (!e || !at) return null;
              const grey = greyed(e);
              return (
                <foreignObject x={at.x + 35} y={at.y - 18} width={92} height={40}>
                  <div
                    className="building-menu"
                    role="menu"
                    aria-label={`View ${e.tag}`}
                    onMouseEnter={keepMenu}
                    onMouseLeave={leaveMenu}
                    onClick={(ev) => ev.stopPropagation()}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOverrides((o) => ({ ...o, [e.id]: grey ? 'shown' : 'hidden' }));
                        setHovered(null);
                      }}
                    >
                      {grey ? 'Show' : 'Hide'}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => reverse(e, reversed[e.floorId] === e.id)}
                    >
                      {reversed[e.floorId] === e.id ? 'Show Reverse' : 'Hide Reverse'}
                    </button>
                  </div>
                </foreignObject>
              );
            })()}
        </svg>
      </div>

      <PanelResizer
        label="Resize the Building Summary"
        width={side.width}
        min={side.min}
        max={side.max}
        onWidth={side.setWidth}
      />
      <aside className="building-summary" aria-label="Building Summary">
        <h2>Building Summary</h2>
        <p className="summary-count">
          <strong>Number of Floors :</strong> {props.floors.length}
          {props.floors.length > 0 && (
            <span className="muted">
              {' '}
              (
              {[
                ['basement', 'basement'],
                ['ground', 'ground'],
                ['podium', 'podium'],
                ['typical', 'upper'],
              ]
                .map(([type, label]) => [label, props.floors.filter((f) => f.type === type).length])
                .filter(([, n]) => n)
                .map(([label, n]) => `${n} ${label}`)
                .join(', ')}
              )
            </span>
          )}
        </p>
        <hr />
        <table className="summary-status">
          <thead>
            <tr>
              <th />
              <th>Elect</th>
              <th>Mech</th>
              <th>PHE</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((f) => (
              <tr key={f.id}>
                <th scope="row">{f.name} :</th>
                <td>
                  <StatusMark status={status(f, 'electrical')} size={16} />
                </td>
                <td>
                  <StatusMark status={status(f, 'mechanical')} size={16} />
                </td>
                <td>
                  <StatusMark status={status(f, 'phe')} size={16} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <hr />
        <h3>Connection Type</h3>
        <div className="connection-type" role="radiogroup" aria-label="Power between floors">
          {(
            [
              ['busbar-riser', 'Busbar riser'],
              ['feeder', 'Feeder'],
            ] as const
          ).map(([value, label]) => (
            <label key={value}>
              <input
                type="radio"
                name="distribution"
                checked={(riserMode ? 'busbar-riser' : 'feeder') === value}
                disabled={props.readOnly}
                onChange={() => chooseDistribution(value)}
              />{' '}
              {label}
            </label>
          ))}
        </div>
        {riserMode ? (
          <>
            <h3>Busbar Riser Design</h3>
            <table className="riser-design">
              <thead>
                <tr>
                  <th />
                  <th>Length (m)</th>
                  <th>Width (m)</th>
                </tr>
              </thead>
              <tbody>
                {risers.map((r, i) => (
                  <tr key={r.id}>
                    <th scope="row">Riser {i + 1}</th>
                    {(['lengthM', 'widthM'] as const).map((k) => (
                      <td key={k}>
                        <NumberInput
                          className="riser-input"
                          ariaLabel={`Riser ${i + 1} ${k === 'lengthM' ? 'length' : 'width'}`}
                          value={r[k]}
                          placeholder={
                            k === 'lengthM' && height.heightM !== null
                              ? String(height.heightM)
                              : undefined
                          }
                          disabled={props.readOnly}
                          onChange={(v) => {
                            if (v !== null && v <= 0) {
                              notice('Riser length and width are more than 0 m.');
                              return;
                            }
                            change(setRiser(model.risers, r.id, { [k]: v }));
                          }}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="summary-hint building-height">
              Building height:{' '}
              {height.heightM !== null
                ? `${height.heightM} m - the length of a riser left empty`
                : `- (no height for ${height.missing.length} floor${height.missing.length === 1 ? '' : 's'}: enter the floor heights on Import File or beside the floor names)`}
            </p>
            {risers.length === 0 && <p className="summary-hint">No busbar risers yet.</p>}
            {!props.readOnly && (
              <button
                type="button"
                className="summary-btn add-riser"
                onClick={() => {
                  const next = addRiser(model.risers);
                  change(next);
                  setSelected(next.at(-1)!.id);
                }}
              >
                + Add busbar riser
              </button>
            )}
          </>
        ) : (
          <p className="summary-hint">
            Floors are connected by feeders: draw them here with Feeder, or choose Fed from on a
            component.
          </p>
        )}
        <button
          className={`summary-btn${connected ? ' ready' : ''}`}
          disabled={!connected || props.readOnly || running}
          title={whyNotReady ?? undefined}
          onClick={async () => {
            setRunning(true);
            const reply = await props.onCableSize();
            setRunning(false);
            if (!reply) return;
            setCost(reply);
            setSized(true);
          }}
        >
          {running ? 'Sizing…' : 'Cable Size Calculator'}
        </button>
        {whyNotReady && !props.readOnly && <p className="summary-hint">{whyNotReady}</p>}
        {/* Cost (8 Nov 2026): busbar risers at their rating and every feeder at its breaker
            rating In, x 2.2 AED per ampere. */}
        <p
          className="summary-cost"
          title={
            cost ? [...cost.risers, ...cost.feeders].map((r) => r.detail).join('\n') : undefined
          }
        >
          <strong>Cost :</strong>{' '}
          {sized && cost ? (cost.totalAed === null ? '-' : formatAed(cost.totalAed)) : ''} AED
        </p>
        {sized && cost && (
          <p className="summary-hint" aria-label="Cost breakdown">
            Busbar risers: {cost.risersAed === null ? '-' : formatAed(cost.risersAed)} AED (
            {cost.risers.length}) · Feeders:{' '}
            {cost.feedersAed === null ? '-' : formatAed(cost.feedersAed)} AED ({cost.feeders.length}
            ) - rating (A) x 2.2 AED each
          </p>
        )}
        {sized && cost && cost.totalAed === null && (
          <div className="summary-hint" aria-label="Why there is no cost">
            <p>No total yet - every riser and feeder needs a rating:</p>
            <ul>
              {[...cost.risers, ...cost.feeders]
                .flatMap((r) => r.reasons)
                .slice(0, 12)
                .map((why) => (
                  <li key={why}>{why}</li>
                ))}
            </ul>
          </div>
        )}
        <hr />
        <div className="summary-actions">
          <button
            className={`summary-btn${sized ? ' ready' : ''}`}
            disabled={!sized}
            onClick={props.onSave}
          >
            Save
          </button>
          <button className="summary-btn" disabled={props.readOnly} onClick={() => change(opened)}>
            Cancel
          </button>
        </div>
        {sized && (
          <button className="summary-btn demand-btn" onClick={() => setDfOpen(true)}>
            Demand Factors
          </button>
        )}
        {selectedRiser &&
          (() => {
            const n = risers.findIndex((r) => r.id === selectedRiser.id) + 1;
            return (
              <section className="building-selection" aria-label="Selected in the Building tab">
                <div className="building-selection-head">
                  <strong>Riser {n}</strong>
                  <button
                    type="button"
                    className="link-btn"
                    aria-label="Close the properties"
                    onClick={() => setSelected(null)}
                  >
                    ×
                  </button>
                </div>
                <dl className="riser-props">
                  <dt>Length :</dt>
                  <dd>
                    {lengthOf(selectedRiser) === null
                      ? '-'
                      : `${lengthOf(selectedRiser)} m${selectedRiser.lengthM === null ? ' (building height)' : ''}`}
                  </dd>
                  <dt>Width :</dt>
                  <dd>{selectedRiser.widthM === null ? '-' : `${selectedRiser.widthM} m`}</dd>
                  <dt>Tap-offs :</dt>
                  <dd>
                    {selectedRiser.feeds.length
                      ? selectedRiser.feeds.map((id) => tag(id) ?? '?').join(', ')
                      : 'None - select a board and choose this riser'}
                  </dd>
                </dl>
                <label className="feeder-length">
                  Fed from
                  <select
                    aria-label={`Source of Riser ${n}`}
                    disabled={props.readOnly}
                    value={selectedRiser.fedFromId ?? ''}
                    onChange={(e) =>
                      change(
                        setRiser(model.risers, selectedRiser.id, {
                          fedFromId: e.target.value || null,
                        }),
                      )
                    }
                  >
                    <option value="">None</option>
                    {riserSources(model).map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.tag}
                      </option>
                    ))}
                  </select>
                </label>
                {!props.readOnly && (
                  <div className="summary-actions">
                    <button
                      type="button"
                      className="summary-btn"
                      onClick={() => chooseSource(selectedRiser, n)}
                    >
                      Pick on the diagram
                    </button>
                    <button
                      type="button"
                      className="summary-btn danger"
                      onClick={() => deleteRiser(selectedRiser)}
                    >
                      Delete busbar riser
                    </button>
                  </div>
                )}
              </section>
            );
          })()}
        {selectedItem && (
          <section className="building-selection" aria-label="Selected in the Building tab">
            <div className="building-selection-head">
              <strong>
                {'kind' in selectedItem ? selectedItem.tag : `Feeder ${selectedItem.tag}`}
              </strong>
              <button
                type="button"
                className="link-btn"
                aria-label="Close the properties"
                onClick={() => setSelected(null)}
              >
                ×
              </button>
            </div>
            {'kind' in selectedItem ? (
              <label className="feeder-length">
                Riser tap-off
                <select
                  aria-label={`Riser tap-off of ${selectedItem.tag}`}
                  disabled={props.readOnly || usableRisers.length === 0}
                  value={riserOf(risers, selectedItem.id)?.id ?? ''}
                  onChange={(e) =>
                    change(setBoardRiser(model.risers, selectedItem.id, e.target.value || null))
                  }
                >
                  <option value="">None</option>
                  {usableRisers.map((r) => (
                    <option key={r.id} value={r.id}>
                      Riser {r.n}
                    </option>
                  ))}
                </select>
                {usableRisers.length === 0 && (
                  <span className="muted">
                    Type a riser length in Busbar Riser Design, or give every floor a height, first.
                  </span>
                )}
              </label>
            ) : (
              <>
                <label className="feeder-length">
                  Total length (m) - between floors
                  <input
                    type="number"
                    min={0}
                    step="any"
                    value={lengthText}
                    disabled={props.readOnly}
                    aria-label="Feeder length (m)"
                    onChange={(e) => setLengthText(e.target.value)}
                  />
                </label>
                {!props.readOnly && (
                  <div className="summary-actions">
                    <button
                      className="summary-btn ready"
                      disabled={!lengthOk || typedLength === selectedItem.manualLengthM}
                      onClick={() => props.onFeederLength?.(selectedItem.id, typedLength)}
                    >
                      Save length
                    </button>
                    <button
                      className="summary-btn"
                      onClick={() => {
                        props.onFeederLength?.(selectedItem.id, null);
                        setSelected(null);
                      }}
                    >
                      Delete feeder
                    </button>
                  </div>
                )}
              </>
            )}
            {props.properties?.(selectedItem.id)}
          </section>
        )}
        {confirm && (
          <Modal
            title={confirm.title}
            onClose={() => setConfirm(null)}
            actions={
              <>
                <button className="btn" onClick={() => setConfirm(null)}>
                  Cancel
                </button>
                <button
                  className="btn btn-danger-outline"
                  onClick={() => {
                    confirm.run();
                    setConfirm(null);
                  }}
                >
                  {confirm.action}
                </button>
              </>
            }
          >
            <p>
              {confirm.lines.length === 1
                ? 'This busbar riser is connected to components:'
                : 'These busbar risers are connected to components:'}
            </p>
            <ul>
              {confirm.lines.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
            <p className="muted">
              Deleting {confirm.lines.length === 1 ? 'it' : 'them'} leaves those boards without this
              supply (W1801) until you connect them by feeders or another riser.
            </p>
          </Modal>
        )}
        {askLength && (
          <Modal
            title="Feeder length"
            onClose={() => {
              setAskLength(null);
              setDraft(null);
            }}
            actions={
              <>
                <button
                  className="btn"
                  onClick={() => {
                    setAskLength(null);
                    setDraft(null);
                  }}
                >
                  Cancel
                </button>
                <button className="btn btn-primary" disabled={!lengthOk} onClick={finishFeeder}>
                  Connect
                </button>
              </>
            }
          >
            <p>
              {askLength.from.tag} ({floorName(askLength.from)}) to {askLength.to.tag} (
              {floorName(askLength.to)}).
            </p>
            <label className="feeder-length">
              Total length (m) - horizontal runs and the rise between floors
              <input
                type="number"
                min={0}
                step="any"
                value={lengthText}
                autoFocus
                aria-label="Feeder length (m)"
                onChange={(e) => setLengthText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && lengthOk) finishFeeder();
                }}
              />
            </label>
            <p className="muted">
              Nothing can be measured between floors, so Cable Size uses this length as it is.
            </p>
          </Modal>
        )}
        {dfOpen && (
          <DemandFactorsDialog onClose={() => setDfOpen(false)} onChanged={() => setSized(false)} />
        )}
      </aside>
    </div>
  );
}

const formatAed = (aed: number) =>
  aed.toLocaleString('en-US', { maximumFractionDigits: 2, useGrouping: false });

/**
 * Network check above the riser diagram (FR-20, WBS 1.4.3): the scenario switch and, for normal
 * supply, the completeness warnings (W1801 / W1802); for standby, what the generator supplies.
 */
function NetworkCheck(props: {
  model: Parameters<typeof completenessIssues>[0];
  floors: Floor[];
  scenario: Scenario;
  onScenario: (s: Scenario) => void;
  /** Warnings of feeders between floors (fire-rated, blocked, failing checks). */
  issues: PanelIssue[];
  /** A warning clicked: show its component, riser or feeder. */
  onLocate: (id: string) => void;
}) {
  // The building's own warnings (22 Nov 2026): where the supply chain breaks (W1801), floors with
  // boards but no tap-off (W1802), feeders between floors. A plan's warnings stay in Floor Setup.
  const floorIssues = completenessIssues(props.model, props.floors).filter(
    (i) => i.code === 'W1802',
  );
  const breaks = supplyBreaks(props.model);
  const count = floorIssues.length + breaks.length + props.issues.length;
  const standby = scenarioSupply(props.model, 'standby');
  const riserIds = props.model.risers.map((r) => r.id);
  return (
    <section className="network-check" aria-label="Network check">
      <div className="scenario-switch" role="radiogroup" aria-label="Scenario">
        {(['normal', 'standby'] as const).map((s) => (
          <button
            key={s}
            role="radio"
            aria-checked={props.scenario === s}
            className={props.scenario === s ? 'on' : ''}
            onClick={() => props.onScenario(s)}
          >
            {s === 'normal' ? 'Normal' : 'Standby'}
          </button>
        ))}
      </div>
      {props.scenario === 'normal' ? (
        count === 0 ? (
          <p className="muted">
            Every component has a path to a source; fire-rated feeders are where needed.
          </p>
        ) : (
          <ul className="issue-list network-issues" aria-label="Network warnings">
            {breaks.map((b) => {
              const id = b.at.kind === 'riser' ? riserIds[b.at.index - 1] : b.at.id;
              const label = b.at.kind === 'riser' ? `Riser ${b.at.index}` : b.at.tag;
              const below = b.cutOff.length;
              const full = `${b.message}${below ? ` - ${below} component${below === 1 ? '' : 's'} below it ${below === 1 ? 'has' : 'have'} no supply: ${b.cutOff.join(', ')}` : ''}. ${b.fix}`;
              return (
                <li key={b.at.kind === 'riser' ? `riser-${b.at.index}` : b.at.id}>
                  <button
                    type="button"
                    className="issue warning"
                    title={`${full}\n\nClick to show it.`}
                    aria-label={`W1801 ${label}: ${full}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (id) props.onLocate(id);
                    }}
                  >
                    <span className="issue-code">W1801</span>
                    <span className="issue-label">{label}</span>
                    <span className="issue-text">
                      {b.at.kind === 'riser' ? 'no source' : 'no incoming feeder'}
                      {below > 0 && ` - ${below} below without supply`}
                    </span>
                  </button>
                </li>
              );
            })}
            {props.issues.map((i) => (
              <li key={i.key}>
                <button
                  type="button"
                  className={`issue ${isWarningCode(i.code) || /^C\d/.test(i.code) ? 'warning' : 'error'}`}
                  title={`${i.detail}\n\nClick to show it.`}
                  aria-label={`${i.code} ${i.label}: ${i.text}. Show it`}
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onLocate(i.targetId);
                  }}
                >
                  <span className="issue-code">{i.code}</span>
                  <span className="issue-label">{i.label}</span>
                  <span className="issue-text">{i.text}</span>
                </button>
              </li>
            ))}
            {floorIssues.map((i) => (
              <li key={`${i.code}-${i.floorId}`}>
                <span
                  className="issue warning static"
                  title={`${i.message} Select a board on that floor and choose its riser tap-off.`}
                >
                  <span className="issue-code">{i.code}</span>
                  <span className="issue-text">{i.message}</span>
                </span>
              </li>
            ))}
          </ul>
        )
      ) : (
        <p className="muted">
          On generator supply: {standby.supplied.length} of{' '}
          {standby.supplied.length + standby.notSupplied.length} components
          {standby.notSupplied.length > 0 &&
            ` - not on standby: ${standby.notSupplied.map((e) => e.tag).join(', ')}`}
          . Which loads must be on standby is open (OI-11).
        </p>
      )}
    </section>
  );
}
