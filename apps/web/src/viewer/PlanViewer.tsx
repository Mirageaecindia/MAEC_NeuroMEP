import {
  drawingScaleMetresPerUnit,
  measureMetres,
  pageMatchesSheet,
  SheetSizeSchema,
  twoPointMetresPerUnit,
  type Calibration,
  type PdfPlan,
  type PdfPoint,
  type SheetSize,
  orthogonal,
  nextRoutePoint,
} from '@neuromep/shared';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type Ref,
} from 'react';
import { useApi } from '../auth/AuthContext';
import { NumberInput } from '../components/fields';
import { loadSnapIndex, openPdf } from './pdf';
import { snapTolerance, type SnapIndex } from './snap';
import {
  fitToView,
  pdfToScreen,
  screenToPdf,
  zoomAround,
  type Affine,
  type ViewState,
} from './transform';
import './viewer.css';

type Mode = 'view' | 'calibrate' | 'verify' | 'scale';

/** A placed component drawn on the plan (#TASK-12): its symbol and tag at a PDF point. */
export interface PlanMarker {
  id: string;
  tag: string;
  /** Symbol image (data URL); a plain box when missing. */
  image: string | null;
  at: PdfPoint;
  /** Symbol size, 1 = standard; changed by dragging a corner of the selected symbol. */
  scale?: number;
  /** Symbol rotation, degrees clockwise (7 Nov 2026). */
  rotation?: number;
  /** Lines under the tag, e.g. an isolator's rating, poles, equipment and source (7 Nov 2026). */
  detail?: string[];
  /** Tag moved away from the symbol: PDF units from its standard place (29 Nov 2026). */
  labelOffset?: PdfPoint;
}

/** A cable drawn on the plan (#TASK-13): its tag and route in PDF points. */
export interface PlanCable {
  id: string;
  tag: string;
  points: PdfPoint[];
  /** A busbar feeder, drawn thicker than a cable. */
  busbar?: boolean;
  /** Equipment to its isolator ("Fed from", 6 Nov 2026): dashed, not a cable, not selectable. */
  link?: boolean;
}

/** Data type of a library item dragged onto the plan. */
export const LIBRARY_DRAG_TYPE = 'application/x-neuromep-item';
/**
 * Symbol size (user report 18 Nov 2026: symbols must zoom with the plan): a fixed part of the
 * sheet - 1.5 % of its longer side at scale 1 - so the placed symbols and the drawing keep their
 * proportions at every zoom. Clicks hit within at least HIT_PX of a symbol's centre.
 */
const SYMBOL_PAGE_FRACTION = 0.015;
/** Before the page is read (no size yet). */
const MARKER_PX = 32;
const HIT_PX = 20;
/** Corner handles of the selected symbol: size and grab distance (px); allowed scale range. */
const HANDLE_PX = 7;
const SCALE_MIN = 0.5;
const SCALE_MAX = 4;
/** Rotate handle (7 Nov 2026): a circle this far off the top-right corner, this radius (px). */
const ROTATE_OFFSET = 12;
const ROTATE_R = 7;

/** Driven from the shared toolbar (Zoom In / Zoom Out / Reset). */
export interface ViewerControls {
  zoomIn(): void;
  zoomOut(): void;
  fit(): void;
}
/**
 * The whole page is drawn at most this many pixels. Zoomed in beyond that, the visible part is
 * drawn again at the full zoom on its own canvas, so the plan stays sharp (user report 9 Nov 2026:
 * the plan looked pixelated when zoomed in).
 */
const MAX_CANVAS_PIXELS = 16_000_000;

/** pdf.js draws into a canvas off screen; the visible one is replaced only when it is done (no blank flash). */
function copyCanvas(target: HTMLCanvasElement | null, from: HTMLCanvasElement) {
  if (!target) return;
  target.width = from.width;
  target.height = from.height;
  target.getContext('2d')?.drawImage(from, 0, 0);
}

/**
 * Floor-plan viewer (FR-07) with two-point and drawing-scale calibration (FR-08).
 * Renders page 1 with pdf.js; wheel zooms; dragging pans (left button outside calibration, middle
 * button or Shift + right button always). Picked points are converted
 * to PDF page units, so zoom and pan never change a calibration. Clicks snap to the nearest
 * vector line endpoint within 10 screen pixels (can be turned off).
 */
export function PlanViewer(props: {
  projectId: string;
  plan: PdfPlan;
  floorLabel: string;
  readOnly: boolean;
  userId: string;
  onCalibration: (c: Calibration) => void;
  controls?: Ref<ViewerControls>;
  /** Components on this floor (#TASK-12). */
  markers?: PlanMarker[];
  selectedId?: string | null;
  /** Every selected component (several with Shift / Ctrl + click or a Shift + drag box). */
  selectedIds?: readonly string[];
  /** A library item is armed: the next click on the plan places it. */
  placing?: boolean;
  /** A click while placing, or a library item dropped (itemKey). */
  onPlace?: (at: PdfPoint, itemKey?: string) => void;
  /** A click on a component or feeder (`add`: Shift / Ctrl held - add it or take it out). */
  onSelect?: (id: string | null, add?: boolean) => void;
  /** Shift + drag on the empty plan: the components inside the box. */
  onSelectBox?: (ids: string[]) => void;
  onMove?: (id: string, at: PdfPoint) => void;
  /** A tag dragged away from its symbol (offset in PDF units), or null = back under it. */
  onMoveLabel?: (id: string, offset: PdfPoint | null) => void;
  /** Several selected components dragged together by `delta` (PDF units). */
  onMoveGroup?: (ids: string[], delta: PdfPoint) => void;
  /** Hover tooltip lines of a component or feeder (FR-36). */
  tooltip?: (id: string) => string[] | null;
  /** A selected component resized by a corner handle. */
  onResize?: (id: string, scale: number) => void;
  /** A selected component turned to `deg` degrees with its rotate handle (7 Nov 2026). */
  onRotate?: (id: string, deg: number) => void;
  /** Cables on this floor (#TASK-13); selectable like components. */
  cables?: PlanCable[];
  /** Cable tool armed: clicks go to onCableClick instead of selecting or panning. */
  cableMode?: boolean;
  /** Route of the cable being drawn so far; a preview leg follows the pointer. */
  drawingPoints?: PdfPoint[] | null;
  /** square: Shift held - the leg is kept horizontal or vertical. */
  onCableClick?: (at: PdfPoint, componentId: string | null, square: boolean) => void;
  /**
   * Show a component or feeder (18 Nov 2026: an issue clicked in the right panel): the plan is
   * centred on it and it flashes. `n` changes on every request, so the same item can be shown again.
   */
  focus?: { id: string; n: number } | null;
}) {
  const { plan } = props;
  const api = useApi();
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  /** The visible part of the plan at the full zoom, when the whole page would be too large. */
  const detailCanvas = useRef<HTMLCanvasElement>(null);
  /** Scale the whole page was last drawn at. */
  const baseScale = useRef(0);
  /** The view and canvas size the sharp part was drawn for. */
  const [detail, setDetail] = useState<{
    zoom: number;
    panX: number;
    panY: number;
    /** Screen rectangle drawn: the part of the sheet inside the viewer at that view. */
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);
  const [page, setPage] = useState<{
    proxy: PDFPageProxy;
    transform: Affine;
    width: number;
    height: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<ViewState>({ zoom: 1, panX: 0, panY: 0 });
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [mode, setMode] = useState<Mode>(
    props.plan.calibration || props.readOnly ? 'view' : 'calibrate',
  );
  const [points, setPoints] = useState<PdfPoint[]>([]);
  const [distance, setDistance] = useState<number | null>(null);
  const [scaleDen, setScaleDen] = useState<number | null>(100);
  const [sheet, setSheet] = useState<SheetSize>('A1');
  const pan = useRef<{ x: number; y: number; view: ViewState } | null>(null);
  const [panning, setPanning] = useState(false);
  /** A component being dragged: where it is now (PDF point), until the mouse is released. */
  const drag = useRef<{
    id: string;
    moved: boolean;
    /** Dragging a selection of several: their ids and where the drag started. */
    group?: string[];
    start?: PdfPoint;
  } | null>(null);
  /** A tag being dragged away from its symbol: its offset so far (PDF units). */
  const labelDrag = useRef<{ id: string; start: PdfPoint; from: PdfPoint; moved: boolean } | null>(
    null,
  );
  const [labelAt, setLabelAt] = useState<{ id: string; offset: PdfPoint } | null>(null);
  const [dragAt, setDragAt] = useState<{
    id: string;
    at: PdfPoint;
    group?: string[];
    start?: PdfPoint;
  } | null>(null);
  /** Shift + drag selection box, in screen pixels. */
  const [box, setBox] = useState<{
    a: { x: number; y: number };
    b: { x: number; y: number };
  } | null>(null);
  /** Corner resize of the selected component in progress, and its scale so far. */
  const [resizing, setResizing] = useState<{ id: string; scale: number } | null>(null);
  /** Rotation with the handle: the angle so far, and the pointer / symbol angles at the start. */
  const [rotating, setRotating] = useState<{
    id: string;
    deg: number;
    from: number;
    start: number;
  } | null>(null);
  const [overHandle, setOverHandle] = useState(false);
  const [overRotate, setOverRotate] = useState(false);
  /** Component or feeder under the pointer and where (FR-36 tooltip). */
  const [hovered, setHovered] = useState<{ id: string; x: number; y: number } | null>(null);
  const [snapIndex, setSnapIndex] = useState<SnapIndex | null>(null);
  const [snapOn, setSnapOn] = useState(true);
  /** Snap target under the cursor while picking points. */
  const [hover, setHover] = useState<PdfPoint | null>(null);

  // Load the PDF.
  useEffect(() => {
    // The parent remounts this viewer per file, so state starts empty for each plan.
    let doc: PDFDocumentProxy | null = null;
    let live = true;
    (async () => {
      try {
        doc = await openPdf(await api.downloadPlan(props.projectId, plan.fileId));
        const proxy = await doc.getPage(1);
        const vp = proxy.getViewport({ scale: 1 });
        if (!live) return;
        setPage({
          proxy,
          transform: vp.transform as unknown as Affine,
          width: vp.width,
          height: vp.height,
        });
        const el = container.current;
        if (el) setView(fitToView(vp, { width: el.clientWidth, height: el.clientHeight }));
        loadSnapIndex(proxy).then(
          (index) => live && setSnapIndex(index),
          () => undefined, // snapping is optional; free clicks still work
        );
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : 'The plan could not be opened.');
      }
    })();
    return () => {
      live = false;
      void doc?.loadingTask.destroy();
    };
  }, [api, props.projectId, plan.fileId]);

  // Track the viewer size.
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const ro = new ResizeObserver(() =>
      setSize({ width: el.clientWidth, height: el.clientHeight }),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fit = useCallback(() => {
    if (page && size.width > 0) setView(fitToView(page, size));
  }, [page, size]);

  useImperativeHandle(
    props.controls,
    () => ({
      zoomIn: () => setView((v) => zoomAround(v, 1.25, { x: size.width / 2, y: size.height / 2 })),
      zoomOut: () =>
        setView((v) => zoomAround(v, 1 / 1.25, { x: size.width / 2, y: size.height / 2 })),
      fit,
    }),
    [fit, size],
  );

  // Render at the current zoom (debounced) - vector, so it stays sharp when zoomed. The whole page
  // is capped at MAX_CANVAS_PIXELS; above that the sharp part below takes over.
  useEffect(() => {
    if (!page) return;
    let task: RenderTask | null = null;
    const t = setTimeout(() => {
      const dpr = window.devicePixelRatio || 1;
      let scale = view.zoom * dpr;
      const pixels = page.width * page.height * scale * scale;
      if (pixels > MAX_CANVAS_PIXELS) scale *= Math.sqrt(MAX_CANVAS_PIXELS / pixels);
      if (Math.abs(scale - baseScale.current) < 1e-6) return;
      const viewport = page.proxy.getViewport({ scale });
      const off = document.createElement('canvas');
      off.width = Math.floor(viewport.width);
      off.height = Math.floor(viewport.height);
      task = page.proxy.render({ canvas: off, viewport });
      task.promise.then(
        () => {
          copyCanvas(canvas.current, off);
          baseScale.current = scale;
        },
        () => undefined,
      );
    }, 120);
    return () => {
      clearTimeout(t);
      task?.cancel();
    };
  }, [page, view.zoom]);

  // The visible part at the full zoom, when the whole page is capped (9 Nov 2026).
  useEffect(() => {
    if (!page) return;
    let task: RenderTask | null = null;
    const t = setTimeout(() => {
      const dpr = window.devicePixelRatio || 1;
      const scale = view.zoom * dpr;
      if (page.width * page.height * scale * scale <= MAX_CANVAS_PIXELS) {
        setDetail(null);
        return;
      }
      // Only the part of the sheet inside the viewer, drawn on white like the whole page (a
      // transparent background turned some plans black, 9 Nov 2026).
      const x = Math.max(0, view.panX);
      const y = Math.max(0, view.panY);
      const width = Math.min(size.width, view.panX + page.width * view.zoom) - x;
      const height = Math.min(size.height, view.panY + page.height * view.zoom) - y;
      if (width <= 0 || height <= 0) {
        setDetail(null);
        return;
      }
      const viewport = page.proxy.getViewport({
        scale,
        offsetX: (view.panX - x) * dpr,
        offsetY: (view.panY - y) * dpr,
      });
      const off = document.createElement('canvas');
      off.width = Math.ceil(width * dpr);
      off.height = Math.ceil(height * dpr);
      task = page.proxy.render({ canvas: off, viewport });
      task.promise.then(
        () => {
          copyCanvas(detailCanvas.current, off);
          setDetail({ ...view, x, y, width, height });
        },
        () => undefined,
      );
    }, 180);
    return () => {
      clearTimeout(t);
      task?.cancel();
    };
  }, [page, view, size]);

  // Wheel zoom (non-passive listener so the page does not scroll).
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      setView((v) =>
        zoomAround(v, e.deltaY < 0 ? 1.15 : 1 / 1.15, {
          x: e.clientX - r.left,
          y: e.clientY - r.top,
        }),
      );
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Escape leaves a tool.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMode('view');
        setPoints([]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const picking = mode === 'calibrate' || mode === 'verify';
  const snapTarget = (p: PdfPoint): PdfPoint | null =>
    snapOn && snapIndex ? snapIndex.nearest(p, snapTolerance(view.zoom)) : null;

  /** Calibration points: snapped, and B kept on a horizontal or vertical line from A. */
  const pickAt = (free: PdfPoint): PdfPoint => {
    const p = snapTarget(free) ?? free;
    return points.length === 1 ? orthogonal(points[0]!, p) : p;
  };

  const local = (e: ReactMouseEvent) => {
    const r = container.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const markers = props.markers ?? [];
  const cables = props.cables ?? [];
  /** The item being shown after a focus request (flashes for a moment). */
  const [flash, setFlash] = useState<string | null>(null);
  const focusPoint = (id: string): PdfPoint | null => {
    const m = markers.find((x) => x.id === id);
    if (m) return m.at;
    const c = cables.find((x) => x.id === id);
    if (!c || c.points.length === 0) return null;
    // The middle of the route's middle leg.
    const i = Math.max(0, Math.floor((c.points.length - 1) / 2));
    const a = c.points[i]!;
    const b = c.points[Math.min(i + 1, c.points.length - 1)]!;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  const focusN = props.focus?.n;
  useEffect(() => {
    if (!props.focus || !page) return;
    const at = focusPoint(props.focus.id);
    if (!at) return;
    const id = props.focus.id;
    let t: ReturnType<typeof setTimeout> | undefined;
    // After the frame is laid out (the viewer's size is known on a newly opened floor).
    const frame = requestAnimationFrame(() => {
      setView((v) => {
        const s = pdfToScreen(at, v, page.transform);
        return { ...v, panX: v.panX + size.width / 2 - s.x, panY: v.panY + size.height / 2 - s.y };
      });
      setFlash(id);
      t = setTimeout(() => setFlash(null), 2600);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(t);
    };
    // Runs per request (focusN) and once the page is read; markers / cables are read as they are.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusN, page]);
  /** Pointer position while drawing a cable (preview leg). */
  const [pointer, setPointer] = useState<PdfPoint | null>(null);
  /** Shift held while drawing a feeder: the preview leg is horizontal or vertical. */
  const [square, setSquare] = useState(false);
  /** The cable under a screen point (within 6 px of a leg), if any. */
  const hitCable = (s: { x: number; y: number }) =>
    page
      ? cables.find(
          (c) =>
            !c.link &&
            c.points.slice(1).some((b, i) => {
              const a = pdfToScreen(c.points[i]!, view, page.transform);
              const q = pdfToScreen(b, view, page.transform);
              return distanceToSegment(s, a, q) <= 6;
            }),
        )
      : undefined;
  /** Size of a standard symbol on screen now (px): a fixed part of the sheet, zoomed with it. */
  const symbolPx = page
    ? SYMBOL_PAGE_FRACTION * Math.max(page.width, page.height) * view.zoom
    : MARKER_PX;
  const half = (m: PlanMarker) => (symbolPx * (m.scale ?? 1)) / 2;
  /** The component under a screen point, if any. */
  const hit = (s: { x: number; y: number }) =>
    page
      ? markers.find((m) => {
          const p = pdfToScreen(m.at, view, page.transform);
          return Math.hypot(p.x - s.x, p.y - s.y) <= Math.max(HIT_PX, half(m));
        })
      : undefined;
  /**
   * The component whose symbol itself is under a screen point - no margin around it. A feeder
   * connects only when the click is on the symbol, not near it (user request 1 Dec 2026).
   */
  const hitSymbol = (s: { x: number; y: number }) =>
    page
      ? markers.find((m) => {
          const p = pdfToScreen(m.at, view, page.transform);
          const r = Math.max(half(m), 4);
          return Math.abs(p.x - s.x) <= r && Math.abs(p.y - s.y) <= r;
        })
      : undefined;
  /** Where a marker's tag is drawn on screen (centre of its text) and its size. */
  const labelBox = (m: PlanMarker, offset = m.labelOffset) => {
    const c = pdfToScreen(m.at, view, page!.transform);
    const size = symbolPx * (m.scale ?? 1);
    const tagPx = size * 0.31;
    const o = offset
      ? (() => {
          const a = pdfToScreen(
            { x: m.at.x + offset.x, y: m.at.y + offset.y },
            view,
            page!.transform,
          );
          return { x: a.x - c.x, y: a.y - c.y };
        })()
      : { x: 0, y: 0 };
    return {
      x: c.x + o.x,
      y: c.y + size / 2 + tagPx * 0.75 + o.y,
      w: Math.max(tagPx, m.tag.length * tagPx * 0.6),
      h: tagPx * 1.2,
      tagPx,
    };
  };
  /** The marker whose tag is under a screen point (tags can be dragged, 29 Nov 2026). */
  const hitLabel = (s: { x: number; y: number }) =>
    page && props.onMoveLabel
      ? markers.find((m) => {
          const b = labelBox(m);
          return Math.abs(s.x - b.x) <= b.w / 2 && Math.abs(s.y - b.y) <= b.h / 2;
        })
      : undefined;
  /** The selected component, when a screen point is on one of its corner handles. */
  const onHandle = (s: { x: number; y: number }) => {
    const m = markers.find((x) => x.id === props.selectedId);
    if (!m || !page || !props.onResize || (props.selectedIds?.length ?? 0) > 1) return undefined;
    const c = pdfToScreen(m.at, view, page.transform);
    const h = half(m) + 4;
    const near = (a: number, b: number) => Math.abs(a - b) <= HANDLE_PX;
    return (near(s.x, c.x - h) || near(s.x, c.x + h)) && (near(s.y, c.y - h) || near(s.y, c.y + h))
      ? m
      : undefined;
  };

  /** Where the rotate handle of a marker sits on screen: off its top-right corner. */
  const rotateHandleAt = (m: PlanMarker) => {
    const c = pdfToScreen(m.at, view, page!.transform);
    const h = half(m) + 4;
    return { x: c.x + h + ROTATE_OFFSET, y: c.y - h - ROTATE_OFFSET, c };
  };
  /** The selected component, when a screen point is on its rotate handle. */
  const onRotateHandle = (s: { x: number; y: number }) => {
    const m = markers.find((x) => x.id === props.selectedId);
    if (!m || !page || !props.onRotate || (props.selectedIds?.length ?? 0) > 1) return undefined;
    const r = rotateHandleAt(m);
    return Math.hypot(s.x - r.x, s.y - r.y) <= ROTATE_R + 3 ? m : undefined;
  };
  const pointerAngle = (s: { x: number; y: number }, c: { x: number; y: number }) =>
    (Math.atan2(s.y - c.y, s.x - c.x) * 180) / Math.PI;

  function onMouseDown(e: ReactMouseEvent) {
    // A field being typed in (e.g. the Engineering Property) saves on blur; the plan's handlers
    // call preventDefault, which would keep the focus there, so the typed value was lost when
    // another component was selected (user report 1 Dec 2026). Blur it first: it saves to the
    // component it belongs to before the selection changes.
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.matches('input, textarea, select')) active.blur();
    // Outside calibration the left button places (armed item), selects / moves a component, or
    // pans the empty plan. Middle or Shift + right button always pan.
    if (e.button === 0 && !picking && page) {
      const s = local(e);
      if (props.cableMode) {
        props.onCableClick?.(
          screenToPdf(s, view, page.transform),
          hitSymbol(s)?.id ?? null,
          e.shiftKey,
        );
        return;
      }
      if (props.placing) {
        props.onPlace?.(screenToPdf(s, view, page.transform));
        return;
      }
      const turn = onRotateHandle(s);
      if (turn) {
        e.preventDefault();
        const from = turn.rotation ?? 0;
        setRotating({
          id: turn.id,
          deg: from,
          from,
          start: pointerAngle(s, rotateHandleAt(turn).c),
        });
        return;
      }
      const corner = onHandle(s);
      if (corner) {
        e.preventDefault();
        setResizing({ id: corner.id, scale: corner.scale ?? 1 });
        return;
      }
      // A tag: select its component and drag the tag away from the symbol.
      // (the symbol's own square wins; its wider click radius does not cover its tag)
      const onSymbol = markers.some((x) => {
        const p = pdfToScreen(x.at, view, page.transform);
        return Math.abs(p.x - s.x) <= half(x) && Math.abs(p.y - s.y) <= half(x);
      });
      const tagged = onSymbol ? undefined : hitLabel(s);
      if (tagged && !(e.shiftKey || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        props.onSelect?.(tagged.id);
        labelDrag.current = {
          id: tagged.id,
          start: screenToPdf(s, view, page.transform),
          from: tagged.labelOffset ?? { x: 0, y: 0 },
          moved: false,
        };
        return;
      }
      const m = hit(s);
      const c = m ? undefined : hitCable(s);
      const add = e.shiftKey || e.ctrlKey || e.metaKey;
      if (m && add) {
        e.preventDefault();
        props.onSelect?.(m.id, true);
        return;
      }
      if (!m && !c && e.shiftKey && props.onSelectBox) {
        e.preventDefault();
        setBox({ a: s, b: s });
        return;
      }
      const group = props.selectedIds ?? [];
      const inGroup = !!m && group.length > 1 && group.includes(m.id);
      if (!inGroup) props.onSelect?.(m?.id ?? c?.id ?? null);
      if (c) return;
      if (m && inGroup && props.onMoveGroup) {
        e.preventDefault();
        const start = screenToPdf(s, view, page.transform);
        drag.current = { id: m.id, moved: false, group: [...group], start };
        return;
      }
      if (m && props.onMove) {
        e.preventDefault();
        drag.current = { id: m.id, moved: false };
        return;
      }
    }
    const panStart =
      e.button === 1 || (e.button === 2 && e.shiftKey) || (e.button === 0 && !picking);
    if (panStart) {
      e.preventDefault();
      pan.current = { ...local(e), view };
      setPanning(true);
      return;
    }
    if (e.button !== 0 || !page || !picking) return;
    if (points.length >= 2) return;
    const picked = pickAt(screenToPdf(local(e), view, page.transform));
    setPoints((p) => [...p, picked]);
    setPointer(null);
  }
  function onMouseMove(e: ReactMouseEvent) {
    if (box) {
      setBox({ ...box, b: local(e) });
      return;
    }
    if ((props.drawingPoints || picking) && page) {
      setPointer(screenToPdf(local(e), view, page.transform));
      setSquare(e.shiftKey);
    }
    if (rotating && page) {
      const m = markers.find((x) => x.id === rotating.id);
      if (!m) return;
      // Any angle; Shift snaps to 15 degree steps.
      const raw = rotating.from + pointerAngle(local(e), rotateHandleAt(m).c) - rotating.start;
      const step = e.shiftKey ? 15 : 1;
      const deg = (((Math.round(raw / step) * step) % 360) + 360) % 360;
      setRotating({ ...rotating, deg });
      return;
    }
    if (resizing && page) {
      const m = markers.find((x) => x.id === resizing.id);
      if (!m) return;
      const c = pdfToScreen(m.at, view, page.transform);
      const p = local(e);
      const reach = Math.max(Math.abs(p.x - c.x), Math.abs(p.y - c.y)) - 4;
      const scale = Math.min(SCALE_MAX, Math.max(SCALE_MIN, (2 * reach) / symbolPx));
      setResizing({ id: m.id, scale: Math.round(scale * 20) / 20 });
      return;
    }
    if (!pan.current && !drag.current && page) {
      const s = local(e);
      setOverHandle(!!onHandle(s));
      setOverRotate(!!onRotateHandle(s));
      const id = picking ? undefined : (hit(s)?.id ?? hitCable(s)?.id);
      setHovered(id ? { id, ...s } : null);
    } else setHovered(null);
    if (labelDrag.current && page) {
      const d = labelDrag.current;
      const p = screenToPdf(local(e), view, page.transform);
      d.moved = true;
      setLabelAt({
        id: d.id,
        offset: { x: d.from.x + p.x - d.start.x, y: d.from.y + p.y - d.start.y },
      });
      return;
    }
    if (drag.current && page) {
      drag.current.moved = true;
      setDragAt({
        id: drag.current.id,
        at: screenToPdf(local(e), view, page.transform),
        group: drag.current.group,
        start: drag.current.start,
      });
      return;
    }
    if (!pan.current) {
      if (picking && page && points.length < 2) {
        setHover(snapTarget(screenToPdf(local(e), view, page.transform)));
      }
      return;
    }
    const p = local(e);
    const start = pan.current;
    setView({
      ...start.view,
      panX: start.view.panX + p.x - start.x,
      panY: start.view.panY + p.y - start.y,
    });
  }

  function endPan() {
    if (box && page) {
      const [x1, x2] = [Math.min(box.a.x, box.b.x), Math.max(box.a.x, box.b.x)];
      const [y1, y2] = [Math.min(box.a.y, box.b.y), Math.max(box.a.y, box.b.y)];
      const inside = markers.filter((m) => {
        const p = pdfToScreen(m.at, view, page.transform);
        return p.x >= x1 && p.x <= x2 && p.y >= y1 && p.y <= y2;
      });
      props.onSelectBox?.(inside.map((m) => m.id));
      setBox(null);
    }
    if (labelDrag.current?.moved && labelAt) props.onMoveLabel?.(labelAt.id, labelAt.offset);
    labelDrag.current = null;
    setLabelAt(null);
    if (rotating && rotating.deg !== rotating.from) props.onRotate?.(rotating.id, rotating.deg);
    setRotating(null);
    if (resizing) props.onResize?.(resizing.id, resizing.scale);
    setResizing(null);
    const d = drag.current;
    if (d?.moved && dragAt && d.group && d.start) {
      props.onMoveGroup?.(d.group, { x: dragAt.at.x - d.start.x, y: dragAt.at.y - d.start.y });
    } else if (d?.moved && dragAt) props.onMove?.(dragAt.id, dragAt.at);
    drag.current = null;
    setDragAt(null);
    pan.current = null;
    setPanning(false);
  }

  function onDrop(e: React.DragEvent) {
    const key = e.dataTransfer.getData(LIBRARY_DRAG_TYPE);
    if (!key || !page || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    e.preventDefault();
    const r = container.current!.getBoundingClientRect();
    props.onPlace?.(
      screenToPdf({ x: e.clientX - r.left, y: e.clientY - r.top }, view, page.transform),
      key,
    );
  }

  function startMode(m: Mode) {
    setMode(m);
    setPoints([]);
    setDistance(null);
    setHover(null);
  }

  const calibration = plan.calibration;
  const now = () => new Date().toISOString();

  function applyTwoPoint() {
    const [a, b] = points;
    if (!a || !b || distance === null) return;
    try {
      props.onCalibration({
        method: 'two-point',
        pointA: a,
        pointB: b,
        realDistanceM: distance,
        metresPerUnit: twoPointMetresPerUnit(a, b, distance),
        calibratedAt: now(),
        calibratedBy: props.userId,
      });
      startMode('view');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function saveVerification(measuredM: number) {
    const [a, b] = points;
    if (!a || !b || calibration?.method !== 'two-point') return;
    props.onCalibration({
      ...calibration,
      verification: { pointA: a, pointB: b, measuredM, at: now() },
    });
    startMode('view');
  }

  function applyScale() {
    if (scaleDen === null || !(scaleDen > 0)) return;
    props.onCalibration({
      method: 'drawing-scale',
      scaleDenominator: scaleDen,
      sheetSize: sheet,
      metresPerUnit: drawingScaleMetresPerUnit(scaleDen),
      calibratedAt: now(),
      calibratedBy: props.userId,
    });
    startMode('view');
  }

  const toScreen = (p: PdfPoint) => (page ? pdfToScreen(p, view, page.transform) : { x: 0, y: 0 });
  // A saved calibration shows no A / B; Recalibrate picks them again.
  const shownLine =
    picking && points.length === 1 && pointer ? [points[0]!, pickAt(pointer)] : points;
  /** Length of the line being picked: metres on a calibrated plan, else millimetres on the sheet. */
  const lineLength = (() => {
    if (shownLine.length !== 2) return null;
    const [a, b] = shownLine as [PdfPoint, PdfPoint];
    if (calibration) return `${measureMetres(a, b, calibration.metresPerUnit).toFixed(2)} m`;
    return `${((Math.hypot(b.x - a.x, b.y - a.y) * 25.4) / 72).toFixed(1)} mm on the sheet`;
  })();
  const measured =
    mode === 'verify' && points.length === 2 && calibration
      ? measureMetres(points[0]!, points[1]!, calibration.metresPerUnit)
      : null;

  return (
    <div className="viewer">
      {picking && (
        <div className={`viewer-guidance${view.zoom < 1 ? ' low-zoom' : ''}`}>
          <span>
            <strong>Zoom in for accurate calibration.</strong> At {Math.round(view.zoom * 100)} %
            one screen pixel is about {(25.4 / 72 / view.zoom).toFixed(2)} mm on the sheet.
          </span>
          <label className="check">
            <input
              type="checkbox"
              checked={snapOn}
              onChange={(e) => {
                setSnapOn(e.target.checked);
                setHover(null);
              }}
            />
            Snap to line ends{snapIndex ? '' : ' (loading…)'}
          </label>
          {hover && <span className="tag tag-ok">Snapped to a line end</span>}
        </div>
      )}
      {mode === 'calibrate' && (
        <div className="viewer-panel">
          {points.length < 2 ? (
            <span>
              <strong>Calibrate this plan</strong> - components can be placed only on a calibrated
              plan (E0701). Click point <strong>{points.length === 0 ? 'A' : 'B'}</strong> on a
              known dimension (for example the distance between two grid lines).{' '}
              <button className="btn-link" onClick={() => startMode('scale')}>
                Use the drawing scale instead
              </button>
            </span>
          ) : (
            <>
              <label htmlFor="real-distance">Real distance A–B (m)</label>
              <div style={{ width: 120 }}>
                <NumberInput
                  id="real-distance"
                  value={distance}
                  onChange={setDistance}
                  placeholder="e.g. 8.4"
                />
              </div>
              <button
                className="btn btn-sm btn-primary"
                disabled={!(distance !== null && distance > 0)}
                onClick={applyTwoPoint}
              >
                Apply calibration
              </button>
              <button className="btn btn-sm" onClick={() => startMode('calibrate')}>
                Pick again
              </button>
            </>
          )}
        </div>
      )}
      {mode === 'verify' && (
        <div className="viewer-panel">
          {measured === null ? (
            <span>Click two points of another known distance to check the calibration.</span>
          ) : (
            <>
              <span>
                Measured: <strong>{measured.toFixed(3)} m</strong> – does this match the drawing?
              </span>
              {calibration?.method === 'two-point' && (
                <button
                  className="btn btn-sm btn-primary"
                  onClick={() => saveVerification(measured)}
                >
                  Record check
                </button>
              )}
              <button className="btn btn-sm" onClick={() => startMode('verify')}>
                Measure again
              </button>
            </>
          )}
        </div>
      )}
      {mode === 'scale' && (
        <div className="viewer-panel">
          <span className="tag tag-tbc">Less reliable</span>
          <label htmlFor="scale-den">Scale 1 :</label>
          <div style={{ width: 90 }}>
            <NumberInput id="scale-den" value={scaleDen} onChange={setScaleDen} />
          </div>
          <label htmlFor="sheet">Sheet</label>
          <select
            id="sheet"
            className="select"
            style={{ width: 80 }}
            value={sheet}
            onChange={(e) => setSheet(e.target.value as SheetSize)}
          >
            {SheetSizeSchema.options.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <button
            className="btn btn-sm btn-primary"
            disabled={!(scaleDen !== null && scaleDen > 0)}
            onClick={applyScale}
          >
            Apply
          </button>
          {!pageMatchesSheet(plan.page, sheet) && (
            <span className="field-error">
              The PDF page is not {sheet} size, so it was probably scaled – prefer two-point
              calibration.
            </span>
          )}
        </div>
      )}

      <div
        ref={container}
        className={`viewer-canvas${picking || props.placing || props.cableMode ? ' picking' : ''}${panning ? ' panning' : ''}${overHandle || resizing ? ' resizing' : ''}${overRotate || rotating ? ' rotating' : ''}`}
        onMouseDown={onMouseDown}
        onDoubleClick={(e) => {
          // Double-click a moved tag: back under its symbol (29 Nov 2026).
          if (!page) return;
          const m = hitLabel(local(e));
          if (m?.labelOffset) props.onMoveLabel?.(m.id, null);
        }}
        onMouseMove={onMouseMove}
        onMouseUp={endPan}
        onMouseLeave={() => {
          endPan();
          setHovered(null);
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes(LIBRARY_DRAG_TYPE)) e.preventDefault();
        }}
        onDrop={onDrop}
        onContextMenu={(e) => e.preventDefault()}
      >
        {error && <div className="banner banner-error viewer-error">{error}</div>}
        {!page && !error && <div className="viewer-empty muted">Loading plan…</div>}
        <canvas
          ref={canvas}
          className="viewer-page"
          style={
            page
              ? {
                  left: view.panX,
                  top: view.panY,
                  width: page.width * view.zoom,
                  height: page.height * view.zoom,
                }
              : { display: 'none' }
          }
        />
        {/* Drawn for an earlier view while a new one renders: moved and scaled to match. */}
        <canvas
          ref={detailCanvas}
          className="viewer-page-detail"
          aria-hidden
          style={
            page && detail
              ? {
                  left: view.panX + ((detail.x - detail.panX) * view.zoom) / detail.zoom,
                  top: view.panY + ((detail.y - detail.panY) * view.zoom) / detail.zoom,
                  width: (detail.width * view.zoom) / detail.zoom,
                  height: (detail.height * view.zoom) / detail.zoom,
                }
              : { display: 'none' }
          }
        />
        {page && (
          <svg className="viewer-overlay" width={size.width} height={size.height}>
            {cables.map((c) => {
              const pts = c.points.map(toScreen);
              const selected = c.id === props.selectedId;
              const label = longestLegMiddle(pts);
              return (
                <g
                  key={c.id}
                  className={`plan-cable${c.busbar ? ' busbar' : ''}${c.link ? ' link' : ''}${selected ? ' selected' : ''}`}
                  role="img"
                  aria-label={
                    c.link ? `Link ${c.tag}` : `Cable ${c.tag}${selected ? ' (selected)' : ''}`
                  }
                >
                  <polyline points={pts.map((p) => `${p.x},${p.y}`).join(' ')} />
                  <text x={label.x} y={label.y - 5} textAnchor="middle" className="cable-tag">
                    {c.tag}
                  </text>
                </g>
              );
            })}
            {props.drawingPoints && props.drawingPoints.length > 0 && (
              <polyline
                className="cable-preview"
                points={[
                  ...props.drawingPoints,
                  ...(pointer
                    ? [nextRoutePoint(props.drawingPoints.at(-1)!, pointer, square)]
                    : []),
                ]
                  .map(toScreen)
                  .map((p) => `${p.x},${p.y}`)
                  .join(' ')}
              />
            )}
            {markers.map((m) => {
              const start = dragAt?.start;
              const moving = !!start && !!dragAt.group?.includes(m.id);
              const s = toScreen(
                moving
                  ? { x: m.at.x + dragAt.at.x - start.x, y: m.at.y + dragAt.at.y - start.y }
                  : dragAt?.id === m.id
                    ? dragAt.at
                    : m.at,
              );
              const selected =
                m.id === props.selectedId || (props.selectedIds ?? []).includes(m.id);
              const angle = rotating?.id === m.id ? rotating.deg : m.rotation;
              const turn = angle ? `rotate(${angle} ${s.x} ${s.y})` : undefined;
              const size = symbolPx * (resizing?.id === m.id ? resizing.scale : (m.scale ?? 1));
              // Tag and detail lines scale with the symbol (were a fixed 10 / 8 px).
              const tagPx = size * 0.31;
              const detailPx = size * 0.25;
              return (
                <g
                  key={m.id}
                  className={`plan-marker${selected ? ' selected' : ''}`}
                  role="img"
                  aria-label={`${m.tag}${selected ? ' (selected)' : ''}`}
                >
                  {selected && (
                    <rect
                      x={s.x - size / 2 - 4}
                      y={s.y - size / 2 - 4}
                      width={size + 8}
                      height={size + 8}
                      rx={4}
                      className="marker-selection"
                    />
                  )}
                  {m.id === props.selectedId &&
                    (props.selectedIds?.length ?? 0) <= 1 &&
                    props.onResize &&
                    [-1, 1].flatMap((dx) =>
                      [-1, 1].map((dy) => (
                        <rect
                          key={`${dx}${dy}`}
                          className="marker-handle"
                          x={s.x + dx * (size / 2 + 4) - HANDLE_PX / 2}
                          y={s.y + dy * (size / 2 + 4) - HANDLE_PX / 2}
                          width={HANDLE_PX}
                          height={HANDLE_PX}
                        />
                      )),
                    )}
                  {m.id === props.selectedId &&
                    (props.selectedIds?.length ?? 0) <= 1 &&
                    props.onRotate &&
                    (() => {
                      const hx = s.x + size / 2 + 4 + ROTATE_OFFSET;
                      const hy = s.y - size / 2 - 4 - ROTATE_OFFSET;
                      const deg = rotating?.id === m.id ? rotating.deg : (m.rotation ?? 0);
                      return (
                        <g className="marker-rotate" aria-label={`Rotate ${m.tag}`}>
                          <line
                            x1={s.x + size / 2 + 4}
                            y1={s.y - size / 2 - 4}
                            x2={hx}
                            y2={hy}
                            className="marker-rotate-stem"
                          />
                          <circle cx={hx} cy={hy} r={ROTATE_R} />
                          {/* a circular arrow */}
                          <path
                            d={`M ${hx + 3.5} ${hy - 1.5} A 3.6 3.6 0 1 0 ${hx + 1.2} ${hy + 3.4}`}
                            className="marker-rotate-arrow"
                          />
                          <path
                            d={`M ${hx + 4.6} ${hy - 4.2} L ${hx + 3.6} ${hy - 1.2} L ${hx + 0.8} ${hy - 2.2}`}
                            className="marker-rotate-arrow"
                          />
                          {rotating?.id === m.id && (
                            <text x={hx + ROTATE_R + 3} y={hy + 3} className="marker-rotate-deg">
                              {deg}°
                            </text>
                          )}
                          <title>Drag to rotate (Shift: 15° steps)</title>
                        </g>
                      );
                    })()}
                  {m.image ? (
                    <image
                      href={m.image}
                      x={s.x - size / 2}
                      y={s.y - size / 2}
                      width={size}
                      height={size}
                      transform={turn}
                    />
                  ) : (
                    <rect
                      x={s.x - size / 2}
                      y={s.y - size / 4}
                      width={size}
                      height={size / 2}
                      className="marker-fallback"
                      transform={turn}
                    />
                  )}
                  {(() => {
                    const offset = labelAt?.id === m.id ? labelAt.offset : m.labelOffset;
                    const moved = !!offset && (offset.x !== 0 || offset.y !== 0);
                    const o = moved
                      ? (() => {
                          const a = pdfToScreen(m.at, view, page!.transform);
                          const b = pdfToScreen(
                            { x: m.at.x + offset!.x, y: m.at.y + offset!.y },
                            view,
                            page!.transform,
                          );
                          return { x: b.x - a.x, y: b.y - a.y };
                        })()
                      : { x: 0, y: 0 };
                    const tx = s.x + o.x;
                    const ty = s.y + size / 2 + tagPx * 1.1 + o.y;
                    return (
                      <>
                        {moved && (
                          <line
                            className="marker-leader"
                            {...(() => {
                              // From the edge of the symbol towards the tag.
                              const dx = tx - s.x;
                              const dy = ty - tagPx * 0.35 - s.y;
                              const k = Math.min(
                                1,
                                size / 2 / Math.max(Math.abs(dx), Math.abs(dy), 1),
                              );
                              return { x1: s.x + dx * k, y1: s.y + dy * k };
                            })()}
                            x2={tx}
                            y2={ty - tagPx * 0.35}
                            style={{ strokeWidth: Math.max(1, size * 0.03) }}
                          />
                        )}
                        <text
                          x={tx}
                          y={ty}
                          textAnchor="middle"
                          className={`marker-tag${props.onMoveLabel ? ' movable' : ''}`}
                          style={{ fontSize: tagPx, strokeWidth: tagPx * 0.3 }}
                        >
                          {m.tag}
                          {props.onMoveLabel && (
                            <title>
                              Drag the tag to move it away from the symbol; double-click to put it
                              back
                            </title>
                          )}
                        </text>
                      </>
                    );
                  })()}
                  {m.detail?.map((line, i) => (
                    <text
                      key={i}
                      x={s.x}
                      y={s.y + size / 2 + tagPx * 1.1 + detailPx * 1.15 * (i + 1)}
                      textAnchor="middle"
                      className="marker-detail"
                      style={{ fontSize: detailPx, strokeWidth: detailPx * 0.35 }}
                    >
                      {line}
                    </text>
                  ))}
                </g>
              );
            })}
            {box && (
              <rect
                className="selection-box"
                x={Math.min(box.a.x, box.b.x)}
                y={Math.min(box.a.y, box.b.y)}
                width={Math.abs(box.b.x - box.a.x)}
                height={Math.abs(box.b.y - box.a.y)}
              />
            )}
            {shownLine.length === 2 && (
              <line
                x1={toScreen(shownLine[0]!).x}
                y1={toScreen(shownLine[0]!).y}
                x2={toScreen(shownLine[1]!).x}
                y2={toScreen(shownLine[1]!).y}
                className="cal-line"
              />
            )}
            {lineLength && (
              <text
                className="cal-length"
                x={(toScreen(shownLine[0]!).x + toScreen(shownLine[1]!).x) / 2 + 6}
                y={(toScreen(shownLine[0]!).y + toScreen(shownLine[1]!).y) / 2 - 6}
              >
                {lineLength}
              </text>
            )}
            {shownLine.map((p, i) => {
              const s = toScreen(p);
              return (
                <g key={i} className="cal-point">
                  <circle cx={s.x} cy={s.y} r={5} />
                  <text x={s.x + 8} y={s.y - 8}>
                    {i === 0 ? 'A' : 'B'}
                  </text>
                </g>
              );
            })}
            {picking && hover && (
              <circle className="snap-ring" cx={toScreen(hover).x} cy={toScreen(hover).y} r={9} />
            )}
            {flash &&
              (() => {
                const m = markers.find((x) => x.id === flash);
                if (m) {
                  const c = toScreen(m.at);
                  return (
                    <circle
                      className="focus-flash"
                      aria-label={`Shown: ${m.tag}`}
                      cx={c.x}
                      cy={c.y}
                      r={half(m) + 10}
                    />
                  );
                }
                const cable = cables.find((x) => x.id === flash);
                return cable ? (
                  <polyline
                    className="focus-flash"
                    aria-label={`Shown: ${cable.tag}`}
                    points={cable.points
                      .map(toScreen)
                      .map((p) => `${p.x},${p.y}`)
                      .join(' ')}
                  />
                ) : null;
              })()}
          </svg>
        )}
        {hovered && props.tooltip?.(hovered.id) && (
          <div
            className="plan-tooltip"
            role="tooltip"
            style={{ left: hovered.x + 14, top: hovered.y + 14 }}
          >
            {props.tooltip(hovered.id)!.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </div>
        )}
        <span className="viewer-hint">
          Zoom: {Math.round(view.zoom * 100)}% · Wheel to zoom ·{' '}
          {picking ? 'Middle button or Shift + right-drag to pan' : 'Drag to pan'}
        </span>
      </div>
      <div className="viewer-status">
        {calibration ? (
          <>
            <span className="tag tag-ok">Calibrated</span>{' '}
            {calibration.method === 'two-point'
              ? `Two points, ${calibration.realDistanceM} m`
              : `Drawing scale 1:${calibration.scaleDenominator} on ${calibration.sheetSize} (less reliable)`}
            {' · '}
            {(calibration.metresPerUnit * 1000).toPrecision(5)} mm per PDF unit
            {calibration.method === 'two-point' && calibration.verification && (
              <> · checked: {calibration.verification.measuredM.toFixed(3)} m</>
            )}
            {!props.readOnly && mode === 'view' && (
              <span className="viewer-actions">
                <button className="btn-link" onClick={() => startMode('verify')}>
                  Verify
                </button>
                <button className="btn-link" onClick={() => startMode('calibrate')}>
                  Recalibrate
                </button>
              </span>
            )}
          </>
        ) : (
          <>
            <span className="tag tag-tbc">Uncalibrated</span> Calibrate the scale before modelling
            this floor.
            {!props.readOnly && mode === 'view' && (
              <button className="btn-link viewer-actions" onClick={() => startMode('calibrate')}>
                Calibrate
              </button>
            )}
            {plan.replaced &&
              ' The plan was replaced – re-calibrate it; alignment to the previous plan follows in Floor Modelling (FR-09).'}
          </>
        )}
      </div>
    </div>
  );
}

type ScreenPoint = { x: number; y: number };

/** Distance from a point to a line segment (screen px), for selecting cables. */
function distanceToSegment(p: ScreenPoint, a: ScreenPoint, b: ScreenPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Middle of the longest leg of a polyline: where the cable tag is written. */
function longestLegMiddle(pts: ScreenPoint[]): ScreenPoint {
  let best = { len: -1, mid: pts[0] ?? { x: 0, y: 0 } };
  pts.slice(1).forEach((b, i) => {
    const a = pts[i]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > best.len) best = { len, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  });
  return best.mid;
}
