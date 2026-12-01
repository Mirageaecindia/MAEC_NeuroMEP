import {
  type SizingScope,
  categoryFactorsPending,
  parseLoadSheet,
  planLoadImport,
  type LoadImportPlan,
  finishRoute,
  capacitySummary,
  loadCategoryOf,
  EQUIPMENT_FEEDERS,
  type Element,
  isWarningCode,
  BUILDING_TAB_HIDDEN,
  loadSummaries,
  type CapacitySummary,
  connectionProblem,
  drawCable,
  fedFrom,
  isOutput,
  isPlaceable,
  itemOfElement,
  nextRoutePoint,
  portsOf,
  topologyCheck,
  unusualConnections,
  KIND_LABELS,
  sourceConnected,
  isFlagged,
  type CableConstruction,
  type ModelPoint,
  cloneComponents,
  copyComponents,
  drawBuildingFeeder,
  onPlanOf,
  sheetMapping,
  pfcRating,
  DisciplineSchema,
  typicalSet,
  LIBRARY_ITEMS,
  libraryItem,
  placeElement,
  planStatus,
  type Floor,
  type PdfPoint,
} from '@neuromep/shared';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { useApi, useUser } from '../../auth/AuthContext';
import { Modal } from '../../components/fields';
import { PanelResizer, usePanelWidth } from '../../components/PanelResizer';
import { DisciplineTabs, Shell, useNotice } from '../../layout/Shell';
import { Toolbar, type OpenMenuItem, type ToolKey } from '../../layout/Toolbar';
import { newAudit } from '../../workspace/formProps';
import { useCableSize } from '../../workspace/useCableSize';
import { LoadImportDialog } from './LoadImportDialog';
import { loadTemplate, readSheetRows } from './loadSheet';
import { isPdf, uploadPlanFile } from '../../workspace/planUpload';
import {
  LIBRARY_DRAG_TYPE,
  PlanViewer,
  type PlanCable,
  type PlanMarker,
  type ViewerControls,
} from '../../viewer/PlanViewer';
import { CableProperty } from './CableProperty';
import { SizingResult } from './SizingResult';
import { tooltipLines } from './tooltip';
import { issuesInScope, panelIssues, type PanelIssue } from './issues';
import {
  calcDefault,
  defaultPf,
  lengthRule,
  loadingLimitPct,
  powerFactors,
} from '../../workspace/projectDefaults';
import { ConstructionDialog } from './ConstructionDialog';
import { EngineeringProperty } from './EngineeringProperty';
import { LoadTable } from './LoadTable';
import { SaveBanner, useProjectToolbar, useWorkspace } from '../../workspace/ProjectWorkspace';
import { BuildingTab } from './BuildingTab';
import { FloorStatusDialog } from './FloorStatusDialog';
import { CloneDialog, ReplicateDialog, SelectionBar, replicate } from './SelectionTools';
import './floor.css';
import { openGuide, SECTION_OF_PAGE } from '../../guide/openGuide';

/** The last cable construction used in a project, kept in this browser (D-05). */
const constructionKey = (projectId: string) => `neuromep.construction.${projectId}`;
function loadConstruction(projectId: string): CableConstruction | null {
  try {
    const raw = localStorage.getItem(constructionKey(projectId));
    return raw ? (JSON.parse(raw) as CableConstruction) : null;
  } catch {
    return null;
  }
}
function saveConstruction(projectId: string, c: CableConstruction) {
  try {
    localStorage.setItem(constructionKey(projectId), JSON.stringify(c));
  } catch {
    /* a convenience only */
  }
}

/** Floor Setup (Figma 3.1 - 3.8): floor plan canvas, and the Building tab via the toolbar. */
export function FloorSetupPage() {
  const { editor, project, floorId, setFloorId } = useWorkspace();
  const api = useApi();
  const user = useUser();
  const notice = useNotice();
  const cableSize = useCableSize();
  const [params, setParams] = useSearchParams();
  const building = params.get('tab') === 'building';
  const [tab, setTab] = useState<'All' | 'Electrical' | 'Mechanical' | 'PHE'>('All');
  const [zoom, setZoom] = useState(1);
  const [replace, setReplace] = useState<{ floor: Floor; file: File } | null>(null);
  const [uploading, setUploading] = useState(false);
  const viewer = useRef<ViewerControls>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const sheetInput = useRef<HTMLInputElement>(null);
  /** DB load upload being previewed (FR-35). */
  const [loadImport, setLoadImport] = useState<{
    fileName: string;
    plan: LoadImportPlan;
    problems: { row: number; message: string }[];
  } | null>(null);

  async function readLoadSheet(file: File) {
    try {
      const { rows, problems } = parseLoadSheet(await readSheetRows(file));
      setLoadImport({
        fileName: file.name,
        plan: planLoadImport(project.model.elements, rows),
        problems,
      });
    } catch {
      notice('This file could not be read as an Excel workbook (.xlsx).');
    }
  }

  async function downloadTemplate() {
    const dbs = project.model.elements.filter((e) => e.kind === 'db');
    const url = URL.createObjectURL(await loadTemplate(dbs));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'NeuroMEP_DB_loads.xlsx';
    a.click();
    URL.revokeObjectURL(url);
  }

  const openMenu: OpenMenuItem[] = [
    {
      label: 'Floor plan (PDF)…',
      onSelect: () =>
        floor
          ? fileInput.current?.click()
          : notice('Set the number of floors on Import File first.'),
    },
    {
      label: 'DB loads from Excel…',
      onSelect: () => sheetInput.current?.click(),
      disabled: !editor.layers.includes('electrical'),
    },
    { label: 'Download the DB load template', onSelect: () => void downloadTemplate() },
  ];
  const floor = project.building.floors.find((f) => f.id === floorId) ?? null;

  // ----- components (#TASK-11 / #TASK-12) -----
  const [symbols, setSymbols] = useState<Map<string, string>>(new Map());
  const [armed, setArmed] = useState<string | null>(null);
  /** Right panel width, dragged by its left edge (18 Nov 2026). */
  const rightPanel = usePanelWidth('floor-right', 232);
  /**
   * "Fed from" chosen on a component with no supply (22 Nov 2026): the feeder waiting for its
   * cable construction (first feeder of the session) or, between floors, for its length.
   */
  const [connecting, setConnecting] = useState<{
    from: Element;
    to: Element;
    step: 'construction' | 'length';
  } | null>(null);
  const [connectLength, setConnectLength] = useState('');
  /** A component or feeder to show on the plan (an issue clicked; `n` counts the requests). */
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  /** Selected components (several with Shift / Ctrl + click or a box), or one feeder. */
  const [selection, setSelection] = useState<string[]>([]);
  const selectedId = selection.length === 1 ? selection[0]! : null;
  const setSelectedId = (id: string | null) => setSelection(id ? [id] : []);
  /** Copied components (Ctrl + C) and how many times they were pasted on their own floor. */
  const clipboard = useRef<{ ids: string[]; floorId: string; pasted: number } | null>(null);
  const [clipCount, setClipCount] = useState(0);
  const [replicating, setReplicating] = useState(false);
  /** Component whose Clone dialog is open (28 Nov 2026). */
  const [cloning, setCloning] = useState<string | null>(null);
  /** A plan just uploaded on a typical floor: offer it to the whole typical set. */
  const [sharePlan, setSharePlan] = useState<{
    floor: Floor;
    plan: Awaited<ReturnType<typeof uploadPlanFile>>;
    others: Floor[];
  } | null>(null);
  const [clearing, setClearing] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  // A-08: a layer flagged done on this floor is locked until the Lead reopens it.
  const lockedLayers = floor
    ? editor.layers.filter((d) => isFlagged(project.model.floorFlags, floor.id, d))
    : [];
  const canPlace = editor.layers.includes('electrical') && !lockedLayers.includes('electrical');
  const calibration = floor?.plan?.calibration ?? null;
  const onFloor = floor ? project.model.elements.filter((e) => e.floorId === floor.id) : [];
  const selected = onFloor.find((e) => e.id === selectedId) ?? null;
  // Feeders drawn on this plan; feeders between floors are drawn in the Building tab.
  const floorCables = floor
    ? project.model.cables.filter((c) => onPlanOf(c, project.model.elements, floor.id))
    : [];
  const selectedCable = floorCables.find((c) => c.id === selectedId) ?? null;

  // ----- cables (#TASK-13) -----
  const [construction, setConstruction] = useState<CableConstruction | null>(() =>
    loadConstruction(project.id),
  );
  /** Construction dialog: before the cable tool, or to change a selected cable. */
  const [constructionFor, setConstructionFor] = useState<'tool' | string | null>(null);
  /** The cable being drawn: its source port and route so far (metres). */
  const [draft, setDraft] = useState<{
    from: { elementId: string; port: 'out' };
    points: ModelPoint[];
  } | null>(null);
  const length = lengthRule(project);

  /** Building tab: steps its feeder being drawn back; whether one is being drawn. */
  const buildingStepBack = useRef<(() => boolean) | null>(null);
  const [buildingDrawing, setBuildingDrawing] = useState(false);
  /** A feeder being drawn goes back to the point clicked before; from its start it is cancelled. */
  function stepBack() {
    if (!draft) return;
    setDraft(draft.points.length > 1 ? { ...draft, points: draft.points.slice(0, -1) } : null);
  }

  function cableClick(at: PdfPoint, componentId: string | null, square = false) {
    if (!floor || !calibration || !construction) {
      notice('Calibrate the plan before drawing cables (E0701).');
      return;
    }
    const m = calibration.metresPerUnit;
    const point = { x: at.x * m, y: at.y * m };
    const target = componentId ? onFloor.find((e) => e.id === componentId) : undefined;
    if (target?.kind === 'equipment') {
      return notice(
        `${target.tag} is linked to its isolator or connection unit through Fed from in its Engineering Property, not by a feeder.`,
      );
    }
    if (target?.kind === 'meter') {
      return notice(
        `${target.tag} is a meter: choose the component it measures under Measures in its Engineering Property, not by a feeder.`,
      );
    }
    if (!draft) {
      if (!target) return notice('Click the component the cable starts from.');
      setDraft({ from: { elementId: target.id, port: 'out' }, points: [target.position] });
      return;
    }
    if (!target) {
      setDraft({
        ...draft,
        points: [...draft.points, nextRoutePoint(draft.points.at(-1)!, point, square)],
      });
      return;
    }
    const source = onFloor.find((e) => e.id === draft.from.elementId)!;
    // Any component may feed any other (A-20). An ATS takes its normal input first, then standby.
    const inputs = portsOf(target).filter((p) => !isOutput(p));
    const fed = new Set(
      project.model.cables.filter((c) => c.to.elementId === target.id).map((c) => c.to.port),
    );
    const port = inputs.find((p) => !fed.has(p)) ?? inputs[0];
    const problem = port
      ? connectionProblem({ element: source, port: 'out' }, { element: target, port })
      : `${target.tag} has no incoming port.`;
    if (problem || !port) return notice(problem ?? '');
    // Only a loop is refused (E1401): Cable Size cannot calculate a circular network.
    const topology = topologyCheck(project.model, source, target, port);
    if (!topology.ok) return notice(`${topology.message} (${topology.code})`);
    const cable = drawCable({
      id: crypto.randomUUID(),
      cables: project.model.cables,
      from: { element: source, port: 'out' },
      to: { element: target, port },
      route: finishRoute(draft.points, target.position, square),
      floorCode: floor.code,
      construction,
    });
    editor.dispatch({ type: 'addCable', cable });
    setDraft(null);
    setArmed(null);
    setSelectedId(cable.id);
  }

  useEffect(() => {
    api.symbols().then(
      (r) =>
        setSymbols(
          new Map(
            r.symbols.map((s) => [
              s.key,
              `data:image/svg+xml;charset=utf-8,${encodeURIComponent(s.svg)}`,
            ]),
          ),
        ),
      () => undefined, // components then show as plain boxes
    );
  }, [api]);

  // Delete removes the selection; Escape drops the armed item and the selection; Ctrl + C / V
  // copy and paste, Ctrl + A selects your components on the floor, R rotates 90 degrees.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement | null)?.closest?.('input, textarea, select');
      const ctrl = e.ctrlKey || e.metaKey;
      if (typing || building) {
        if (e.key === 'Escape') setDraft(null);
        // Building tab: Ctrl+Z / Ctrl+Y undo / redo changes when no feeder is being drawn (the
        // tab itself steps a feeder being drawn back).
        if (!typing && !buildingDrawing && ctrl) {
          const k = e.key.toLowerCase();
          if (k === 'z' && !e.shiftKey && editor.canUndo) {
            e.preventDefault();
            editor.undo();
          } else if ((k === 'y' || (k === 'z' && e.shiftKey)) && editor.canRedo) {
            e.preventDefault();
            editor.redo();
          }
        }
        return;
      }
      if (e.key === 'Escape') {
        setArmed(null);
        setSelectedId(null);
        setDraft(null);
      } else if ((e.key === 'Backspace' || (ctrl && e.key.toLowerCase() === 'z')) && draft) {
        // While drawing, Backspace / Ctrl+Z take back the last point clicked (1 Dec 2026).
        e.preventDefault();
        stepBack();
      } else if (ctrl && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (editor.canUndo) editor.undo();
      } else if (
        ctrl &&
        (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))
      ) {
        e.preventDefault();
        if (editor.canRedo) editor.redo();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selection.length > 0) {
        e.preventDefault();
        removeSelection();
      } else if (ctrl && e.key.toLowerCase() === 'c' && selection.length > 0) {
        e.preventDefault();
        copySelection();
      } else if (ctrl && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        paste();
      } else if (ctrl && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setSelection(mine.map((x) => x.id));
      } else if (!ctrl && e.key.toLowerCase() === 'r' && selection.length > 0) {
        e.preventDefault();
        rotateSelection();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  /** The selected components of your layers (others are read-only). */
  const ownSelected = () =>
    selection.filter((id) =>
      project.model.elements.some((e) => e.id === id && editor.layers.includes(e.discipline)),
    );
  function removeSelection() {
    const isCable =
      selection.length === 1 && project.model.cables.some((c) => c.id === selection[0]);
    if (isCable) editor.dispatch({ type: 'removeCables', ids: selection });
    else editor.dispatch({ type: 'removeElements', ids: ownSelected() });
    setSelectedId(null);
  }
  function rotateSelection(to?: number) {
    const ids = ownSelected();
    if (ids.length)
      editor.dispatch({ type: 'rotateElements', ids, ...(to === undefined ? { by: 90 } : { to }) });
  }
  function copySelection() {
    const ids = ownSelected();
    if (!floor || ids.length === 0) {
      notice('Select components of your layer to copy.');
      return;
    }
    clipboard.current = { ids, floorId: floor.id, pasted: 0 };
    setClipCount(ids.length);
    notice(
      `${ids.length} component${ids.length === 1 ? '' : 's'} copied. Choose a floor and Paste (Ctrl + V).`,
    );
  }
  function paste() {
    const clip = clipboard.current;
    if (!clip || !floor) return;
    if (!calibration) {
      notice('Calibrate the plan before placing components (E0701).');
      return;
    }
    const ids = clip.ids.filter((id) => project.model.elements.some((e) => e.id === id));
    if (ids.length === 0) {
      notice('The copied components no longer exist.');
      return;
    }
    // On its own floor a paste lands 2 m further down and right each time; on another floor at
    // the same place on the sheet (its own calibration, user request 8 Nov 2026).
    const same = clip.floorId === floor.id;
    const step = same ? 2 * (clip.pasted + 1) : 0;
    const map = same
      ? null
      : sheetMapping(
          project.building.floors.find((f) => f.id === clip.floorId),
          floor,
        );
    const copy = copyComponents(project, {
      ids,
      targetFloorId: floor.id,
      offset: { x: step, y: step },
      newId: () => crypto.randomUUID(),
      ...(map && { map }),
    });
    const cables = editor.layers.includes('electrical') ? copy.cables : [];
    editor.dispatch({ type: 'pasteComponents', elements: copy.elements, cables });
    if (clip.floorId === floor.id) clip.pasted += 1;
    setSelection(copy.elements.map((e) => e.id));
    notice(
      `Pasted ${copy.elements.length} component${copy.elements.length === 1 ? '' : 's'}` +
        (cables.length ? ` and ${cables.length} feeder${cables.length === 1 ? '' : 's'}` : '') +
        ` on ${floor.name}.`,
    );
  }

  function place(at: PdfPoint, key: string | null) {
    if (!key || !floor) return;
    if (!calibration) {
      notice('Calibrate the plan before placing components (E0701).');
      return;
    }
    const item = libraryItem(key);
    if (!item || !isPlaceable(item)) return;
    const element = placeElement(item, {
      id: crypto.randomUUID(),
      floorId: floor.id,
      floorCode: floor.code,
      position: { x: at.x * calibration.metresPerUnit, y: at.y * calibration.metresPerUnit },
      taken: project.model.elements.map((e) => e.tag),
    });
    editor.dispatch({ type: 'placeElement', element });
    setSelectedId(element.id);
    setArmed(null);
  }

  /**
   * PFC bank rating (10.15, user request 10 Nov 2026): live from the demand of the panel feeding
   * it, per demand category, at the target power factor (Lead override, else rule pack).
   */
  function pfcLines(id: string): string[] {
    const target = calcDefault(project, 'targetPowerFactor');
    const r = pfcRating(project, id, powerFactors(project), target);
    const panel = project.model.elements.find((e) => e.id === r.panelId);
    if (!panel) return ['Rating: - (draw a feeder from the panel it corrects)'];
    if (r.missingPf.length) {
      return [`Rating: - (power factor missing on ${r.missingPf.join(', ')}, E2003)`];
    }
    if (r.kvar === null) return ['Rating: - (no target power factor)'];
    return [
      `Rating: ${r.kvar.toFixed(1)} kVAr (calculated; standard bank sizes OI-20)`,
      `Panel ${panel.tag} to pf ${target}`,
      ...r.rows.map(
        (x) =>
          `${x.category === 'none' ? 'No category' : x.category}: ${x.demandKw.toFixed(1)} kW demand, ${x.kvar.toFixed(1)} kVAr`,
      ),
    ];
  }

  // Positions are stored in metres; the plan shows them through its calibration.
  const markers: PlanMarker[] = calibration
    ? onFloor.map((e) => ({
        id: e.id,
        tag: e.tag,
        image: symbols.get(itemOfElement(e)?.key ?? '') ?? null,
        scale: e.symbolScale,
        rotation: e.rotationDeg,
        // The tag only (user request 29 Nov 2026: the rating / poles / source lines under load
        // points crowded the plan; they stay in the tooltip and the Engineering Property).
        ...(e.labelOffset && {
          labelOffset: {
            x: e.labelOffset.x / calibration.metresPerUnit,
            y: e.labelOffset.y / calibration.metresPerUnit,
          },
        }),
        at: {
          x: e.position.x / calibration.metresPerUnit,
          y: e.position.y / calibration.metresPerUnit,
        },
      }))
    : [];
  const mine = onFloor.filter((e) => editor.layers.includes(e.discipline));
  const toPdf = (p: ModelPoint) =>
    calibration ? { x: p.x / calibration.metresPerUnit, y: p.y / calibration.metresPerUnit } : p;
  const planCables: PlanCable[] = calibration
    ? [
        ...floorCables.map((c) => ({
          id: c.id,
          tag: c.tag,
          points: c.route.map(toPdf),
          busbar: c.feederType === 'busbar',
        })),
        // Equipment to the isolator it is fed from, a meter to what it measures (dashed), when
        // both are on this floor.
        ...onFloor.flatMap((e) => {
          const linkId =
            e.kind === 'equipment' ? e.fedFromId : e.kind === 'meter' ? e.meteredId : null;
          const to = linkId && onFloor.find((x) => x.id === linkId);
          return to
            ? [
                {
                  id: `link-${e.id}`,
                  tag: `${e.tag} - ${to.tag}`,
                  points: [e.position, to.position].map(toPdf),
                  link: true,
                },
              ]
            : [];
        }),
      ]
    : [];

  /**
   * Engineering Property of a component or feeder, anywhere in the project: the Floor Setup right
   * panel and the Building tab (user request 18 Nov 2026) show the same card.
   */
  function propertyCard(id: string | null): ReactNode {
    const cableOf = id ? (project.model.cables.find((c) => c.id === id) ?? null) : null;
    const el = id ? (project.model.elements.find((e) => e.id === id) ?? null) : null;
    return cableOf ? (
      <CableProperty
        key={`${cableOf.id}:${cableOf.version}`}
        cable={cableOf}
        elements={project.model.elements}
        length={length}
        editable={editor.layers.includes('electrical')}
        takenTags={project.model.cables.filter((c) => c.id !== cableOf.id).map((c) => c.tag)}
        onChange={(patch) => editor.dispatch({ type: 'updateCable', id: cableOf.id, patch })}
        onEditConstruction={() => setConstructionFor(cableOf.id)}
        onDelete={() => {
          editor.dispatch({ type: 'removeCables', ids: [cableOf.id] });
          setSelectedId(null);
        }}
      />
    ) : (
      el && (
        <EngineeringProperty
          key={`${el.id}:${el.version}`}
          element={el}
          editable={editor.layers.includes(el.discipline)}
          takenTags={project.model.elements.filter((e) => e.id !== el.id).map((e) => e.tag)}
          onChange={(patch) => editor.dispatch({ type: 'updateElement', id: el.id, patch })}
          fedFrom={fedFrom(el, project.model)}
          connectionNotes={unusualConnections(project.model, el)}
          onChangeKind={(kind) => {
            editor.dispatch({ type: 'changeKind', id: el.id, kind });
            notice(
              `${el.tag} is now ${/^[AEIOU]/.test(KIND_LABELS[kind]) ? 'an' : 'a'} ${KIND_LABELS[kind]}; its feeders and loads are kept.`,
            );
          }}
          flsEquipment={
            'loadCategory' in el &&
            el.loadCategory !== 'fls' &&
            loadCategoryOf(el, project.model.elements) === 'fls'
              ? project.model.elements
                  .filter((e) => e.kind === 'equipment' && e.fedFromId === el.id && e.fls)
                  .map((e) => e.tag)
              : []
          }
          feeders={project.model.elements
            .filter((e) => EQUIPMENT_FEEDERS.includes(e.kind))
            .map((e) => ({ id: e.id, tag: e.tag }))
            .sort((a, b) => a.tag.localeCompare(b.tag, undefined, { numeric: true }))}
          meterTargets={
            el.kind === 'meter'
              ? project.model.elements
                  .filter(
                    (e) =>
                      e.discipline === 'electrical' &&
                      e.kind !== 'meter' &&
                      e.kind !== 'eb-utility',
                  )
                  .map((e) => ({ id: e.id, tag: e.tag }))
                  .sort((a, b) => a.tag.localeCompare(b.tag, undefined, { numeric: true }))
              : undefined
          }
          calculated={el.kind === 'pfc-bank' ? pfcLines(el.id) : undefined}
          feedSources={
            el.kind === 'equipment' || el.kind === 'meter'
              ? undefined
              : project.building.floors.flatMap((f) =>
                  project.model.elements
                    .filter(
                      (x) =>
                        x.floorId === f.id &&
                        x.id !== el.id &&
                        x.discipline === 'electrical' &&
                        x.kind !== 'meter' &&
                        portsOf(x).some(isOutput),
                    )
                    .sort((a, b) => a.tag.localeCompare(b.tag, undefined, { numeric: true }))
                    .map((x) => ({ id: x.id, tag: x.tag, floor: f.name })),
                )
          }
          onFeedFrom={(sourceId) => {
            const from = project.model.elements.find((x) => x.id === sourceId);
            if (from) connectFeeder(from, el);
          }}
          systemV={calcDefault(project, 'supplyVoltageLineV')}
          onDelete={() => {
            editor.dispatch({ type: 'removeElements', ids: [el.id] });
            setSelectedId(null);
          }}
          onClone={() => setCloning(el.id)}
        />
      )
    );
  }

  /** The free incoming port of a component (an ATS: normal first, then standby). */
  function freeInput(target: Element) {
    const inputs = portsOf(target).filter((p) => !isOutput(p));
    const fed = new Set(
      project.model.cables.filter((c) => c.to.elementId === target.id).map((c) => c.to.port),
    );
    return inputs.find((p) => !fed.has(p)) ?? inputs[0];
  }
  /**
   * A feeder from "Fed from": on the same floor a straight line on the plan (its length measured
   * like any feeder), between floors a feeder of the Building tab with the typed length (A-21).
   */
  function connectFeeder(
    from: Element,
    to: Element,
    c: CableConstruction | null = construction,
    lengthM?: number,
  ) {
    if (!c) return setConnecting({ from, to, step: 'construction' });
    const topology = topologyCheck(project.model, from, to);
    if (!topology.ok) return notice(`${topology.message} (${topology.code})`);
    const sourceFloor = project.building.floors.find((f) => f.id === from.floorId);
    if (from.floorId !== to.floorId) {
      if (lengthM === undefined) {
        setConnectLength('');
        return setConnecting({ from, to, step: 'length' });
      }
      const cable = drawBuildingFeeder({
        id: crypto.randomUUID(),
        cables: project.model.cables,
        from,
        to,
        lengthM,
        floorCode: sourceFloor?.code ?? '',
        construction: c,
      });
      editor.dispatch({ type: 'addCable', cable });
      setConnecting(null);
      return notice(
        `Feeder ${cable.tag} from ${from.tag} (${sourceFloor?.name ?? ''}) to ${to.tag}, ${lengthM} m - drawn in the Building tab.`,
      );
    }
    const port = freeInput(to);
    const problem = port
      ? connectionProblem({ element: from, port: 'out' }, { element: to, port })
      : `${to.tag} has no incoming port.`;
    if (problem || !port) return notice(problem ?? '');
    const cable = drawCable({
      id: crypto.randomUUID(),
      cables: project.model.cables,
      from: { element: from, port: 'out' },
      to: { element: to, port },
      route: [from.position, to.position],
      floorCode: sourceFloor?.code ?? '',
      construction: c,
    });
    editor.dispatch({ type: 'addCable', cable });
    setConnecting(null);
    notice(
      `Feeder ${cable.tag} from ${from.tag} to ${to.tag}, drawn straight on the plan: select it to see its length, or draw it again along its route.`,
    );
  }

  async function upload(target: Floor, file: File) {
    setUploading(true);
    try {
      const plan = await uploadPlanFile(api, project.id, file, user.id);
      // A typical floor: the other typical floors (not flagged done) may take the same plan.
      const set = typicalSet(project.building);
      const others = set.filter(
        (f) =>
          f.id !== target.id &&
          !DisciplineSchema.options.some((d) => isFlagged(project.model.floorFlags, f.id, d)),
      );
      if (set.some((f) => f.id === target.id) && others.length > 0) {
        setSharePlan({ floor: target, plan, others });
      } else {
        editor.dispatch({
          type: 'planUploaded',
          floorId: target.id,
          plan,
          now: new Date().toISOString(),
        });
      }
    } catch (e) {
      notice((e as Error).message);
    } finally {
      setUploading(false);
    }
  }

  function chosen(file: File | undefined) {
    if (!file || !floor) return;
    if (!isPdf(file)) {
      notice('Only PDF files can be uploaded (E0602).');
      return;
    }
    if (floor.plan) setReplace({ floor, file });
    else void upload(floor, file);
  }

  const zoomBy = (f: number) => setZoom((z) => Math.min(4, Math.max(0.25, z * f)));
  const toolbar = useProjectToolbar('floor', {
    open: () =>
      floor ? fileInput.current?.click() : notice('Set the number of floors on Import File first.'),
    zoomIn: () => (building ? zoomBy(1.25) : viewer.current?.zoomIn()),
    zoomOut: () => (building ? zoomBy(1 / 1.25) : viewer.current?.zoomOut()),
    reset: () => (building ? setZoom(1) : viewer.current?.fit()),
    building: () => setParams(building ? {} : { tab: 'building' }),
    guide: () => openGuide(building ? SECTION_OF_PAGE.building : SECTION_OF_PAGE.floor),
    status: () =>
      floor ? setStatusOpen(true) : notice('Set the number of floors on Import File first.'),
    // While a feeder is being drawn, Undo takes back its last point, not the last change.
    undo: () =>
      building ? buildingStepBack.current?.() || editor.undo() : draft ? stepBack() : editor.undo(),
    clear: () =>
      mine.length > 0
        ? setClearing(true)
        : notice('There is nothing of yours to clear on this floor.'),
  });

  const all: ToolKey[] = [
    'open',
    'save',
    'clear',
    'undo',
    'redo',
    'zoomIn',
    'zoomOut',
    'reset',
    'bot',
    'smartAi',
    'building',
    'sync',
    'status',
    'back',
    'next',
    'guide',
  ];
  const enabled = all.filter(
    (k) =>
      // Plans and the model: the Technical Lead and the engineers of the project (Section 2).
      !(!editor.canEdit && (k === 'open' || k === 'save' || k === 'clear')) &&
      !(k === 'open' && uploading) &&
      !(k === 'undo' && !editor.canUndo && !(building ? buildingDrawing : draft)) &&
      !(k === 'redo' && !editor.canRedo),
  );

  return (
    <Shell
      tab="floor"
      projectId={project.id}
      sidebar={
        <div className={building ? 'library building' : 'library'} aria-label="Component Library">
          <p className="sidebar-title">Component Library</p>
          <DisciplineTabs value={tab} onChange={setTab} disabled={building} />
          <div className="library-chips">
            {LIBRARY_ITEMS.filter(
              (i) =>
                (tab === 'All' || i.discipline === tab.toLowerCase()) &&
                // The Building tab leaves out the items after the Feeder (18 Nov 2026).
                !(building && BUILDING_TAB_HIDDEN.has(i.key)),
            ).map((item) => (
              <button
                key={item.key}
                className={`lib-chip${armed === item.key ? ' armed' : ''}`}
                // The Building tab keeps only the Feeder: between floors (8 Nov 2026).
                disabled={(building && item.key !== 'cable') || !canPlace}
                aria-pressed={armed === item.key}
                // Icons only (user request 9 Nov 2026): the symbol carries its name; the label
                // stays for the tooltip and screen readers.
                aria-label={item.label}
                draggable={!building && canPlace && isPlaceable(item)}
                title={
                  isPlaceable(item)
                    ? `${item.label} (${item.cmpCode ?? 'no CMP code yet'}, draft symbol): drag onto the plan, or click it and then click the plan`
                    : 'Feeder: draw a cable or busbar between two components'
                }
                onDragStart={(e) => {
                  e.dataTransfer.setData(LIBRARY_DRAG_TYPE, item.key);
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                onClick={() => {
                  setDraft(null);
                  if (isPlaceable(item)) setArmed((k) => (k === item.key ? null : item.key));
                  else if (armed === 'cable') setArmed(null);
                  else if (construction) {
                    setArmed('cable');
                    if (building) {
                      notice(
                        'Click the component the feeder starts from, then the one it feeds - on any floor.',
                      );
                    }
                  } else setConstructionFor('tool');
                }}
              >
                <span className="lib-icon" aria-hidden>
                  {symbols.get(item.key) ? (
                    <img src={symbols.get(item.key)} alt="" draggable={false} />
                  ) : item.key === 'cable' ? (
                    // Blue like the other symbols (user request 9 Nov 2026).
                    <svg viewBox="0 0 24 24">
                      <path d="M3 18h7V6h11" fill="none" stroke="#1d4ed8" strokeWidth="2" />
                    </svg>
                  ) : null}
                </span>
              </button>
            ))}
            {tab !== 'All' && tab !== 'Electrical' && (
              <p className="muted">No {tab.toLowerCase()} components yet.</p>
            )}
          </div>
        </div>
      }
      toolbar={
        <Toolbar
          {...toolbar}
          enabled={enabled}
          openMenu={openMenu}
          pressed={building ? ['building'] : []}
          // Status shows the save state, also in the Building tab (9 Nov 2026).
        />
      }
    >
      <SaveBanner />
      {!building && floor && lockedLayers.length > 0 && (
        <div className="banner banner-info" role="status">
          {floor.name} is flagged done for {lockedLayers.join(', ')} and locked (E1003). Only the
          Technical Lead can reopen it.
        </div>
      )}
      {building ? (
        <BuildingTab
          floors={project.building.floors}
          model={project.model}
          zoom={zoom}
          readOnly={!editor.layers.includes('electrical')}
          onRisers={(risers, distribution) =>
            editor.dispatch({ type: 'risers', risers, distribution })
          }
          issues={panelIssues(project).filter((i) => i.floorId === null)}
          onRename={
            editor.readOnly
              ? undefined
              : (floorId, name) => editor.dispatch({ type: 'renameFloor', floorId, name })
          }
          onSave={() => void editor.save()}
          feederArmed={armed === 'cable'}
          stepBackRef={buildingStepBack}
          onDrawing={setBuildingDrawing}
          symbols={symbols}
          onFeeder={(from, to, lengthM, path) => {
            if (!construction)
              return 'Choose the cable construction first (Feeder in the library).';
            const topology = topologyCheck(project.model, from, to);
            if (!topology.ok) return `${topology.message} (${topology.code})`;
            const sourceFloor = project.building.floors.find((f) => f.id === from.floorId);
            const cable = drawBuildingFeeder({
              id: crypto.randomUUID(),
              cables: project.model.cables,
              from,
              to,
              lengthM,
              floorCode: sourceFloor?.code ?? '',
              construction,
              buildingPath: path,
            });
            editor.dispatch({ type: 'addCable', cable });
            setArmed(null);
            notice(`Feeder ${cable.tag} from ${from.tag} to ${to.tag}, ${lengthM} m.`);
            return null;
          }}
          onFeederLength={(id, lengthM) =>
            editor.dispatch(
              lengthM === null
                ? { type: 'removeCables', ids: [id] }
                : { type: 'updateCable', id, patch: { manualLengthM: lengthM } },
            )
          }
          onCableSize={() =>
            cableSize.run({ kind: 'project' }, 'the whole project').then((r) => r?.reply ?? null)
          }
          properties={(id) => (
            <>
              {propertyCard(id)}
              <SizingResult project={project} id={id} />
            </>
          )}
        />
      ) : (
        <div className="floor-layout" style={{ ['--right-w' as string]: `${rightPanel.width}px` }}>
          <section className="panel floor-canvas" aria-label="Floor view">
            {!floor ? (
              <p className="canvas-empty muted">
                Set the number of floors on Import File to start.
              </p>
            ) : floor.plan ? (
              <>
                <SelectionBar
                  count={selection.filter((id) => onFloor.some((e) => e.id === id)).length}
                  clipboard={clipCount}
                  canEdit={editor.layers.length > 0}
                  onRotate={() => rotateSelection()}
                  onCopy={copySelection}
                  onPaste={paste}
                  onDelete={removeSelection}
                  onReplicate={() =>
                    mine.length > 0
                      ? setReplicating(true)
                      : notice(
                          `There are no components of your layer on ${floor.name} to replicate.`,
                        )
                  }
                />
                <PlanViewer
                  key={`${floor.id}:${floor.plan.fileId}`}
                  controls={viewer}
                  projectId={project.id}
                  plan={floor.plan}
                  floorLabel={floor.name}
                  readOnly={!editor.canEdit || lockedLayers.includes('electrical')}
                  userId={user.id}
                  onCalibration={(calibration) =>
                    editor.dispatch({ type: 'calibration', floorId: floor.id, calibration })
                  }
                  markers={markers}
                  focus={focus}
                  selectedId={selectedId}
                  selectedIds={selection}
                  onSelectBox={(ids) => setSelection([...new Set([...selection, ...ids])])}
                  onMoveGroup={(ids, delta) => {
                    if (!calibration) return;
                    const m = calibration.metresPerUnit;
                    const own = ids.filter((id) =>
                      project.model.elements.some(
                        (e) => e.id === id && editor.layers.includes(e.discipline),
                      ),
                    );
                    editor.dispatch({
                      type: 'moveElements',
                      ids: own,
                      delta: { x: delta.x * m, y: delta.y * m },
                    });
                  }}
                  placing={armed !== null && armed !== 'cable'}
                  cables={planCables}
                  cableMode={armed === 'cable'}
                  drawingPoints={draft ? draft.points.map(toPdf) : null}
                  onCableClick={cableClick}
                  onPlace={(at, key) => (canPlace ? place(at, key ?? armed) : undefined)}
                  onSelect={(id, add) => {
                    const isCable = !!id && project.model.cables.some((c) => c.id === id);
                    if (!add || !id || isCable) return setSelectedId(id);
                    const onlyComponents = selection.filter(
                      (x) => !project.model.cables.some((c) => c.id === x),
                    );
                    setSelection(
                      onlyComponents.includes(id)
                        ? onlyComponents.filter((x) => x !== id)
                        : [...onlyComponents, id],
                    );
                  }}
                  tooltip={(id) =>
                    tooltipLines(
                      project,
                      loadSummaries(project, powerFactors(project)),
                      length ?? { allowancePct: 0, additionM: null },
                      id,
                    )
                  }
                  onRotate={(id, deg) =>
                    editor.dispatch({ type: 'rotateElements', ids: [id], to: deg })
                  }
                  onResize={(id, symbolScale) =>
                    editor.dispatch({ type: 'updateElement', id, patch: { symbolScale } })
                  }
                  onMove={(id, at) => {
                    if (!calibration) return;
                    const m = calibration.metresPerUnit;
                    editor.dispatch({
                      type: 'moveElement',
                      id,
                      position: { x: at.x * m, y: at.y * m },
                    });
                  }}
                  onMoveLabel={(id, offset) => {
                    // Tag moved away from its symbol (drawing only, 29 Nov 2026); own layers only.
                    const el = project.model.elements.find((x) => x.id === id);
                    if (!calibration || !el || !editor.layers.includes(el.discipline)) return;
                    const m = calibration.metresPerUnit;
                    editor.dispatch({
                      type: 'updateElement',
                      id,
                      patch: {
                        labelOffset: offset ? { x: offset.x * m, y: offset.y * m } : undefined,
                      },
                    });
                  }}
                />
              </>
            ) : (
              <p className="canvas-empty muted">
                No plan for {floor.name} yet. Use <strong>Open</strong> to upload its PDF (one page,
                up to 20 MB).
              </p>
            )}
          </section>
          <PanelResizer
            label="Resize the right panel"
            width={rightPanel.width}
            min={rightPanel.min}
            max={rightPanel.max}
            onWidth={rightPanel.setWidth}
          />
          <RightPanel
            floor={floor}
            selectedId={selectedId}
            onLocate={(issue) => {
              if (!issue.floorId) {
                notice(
                  `${issue.label} is a feeder between floors: it is drawn in the Building tab, not on a plan.`,
                );
                return;
              }
              if (issue.floorId !== floor?.id) setFloorId(issue.floorId);
              setSelectedId(issue.targetId);
              setFocus((f) => ({ id: issue.targetId, n: (f?.n ?? 0) + 1 }));
            }}
            property={propertyCard(selectedCable?.id ?? selected?.id ?? null)}
          />
        </div>
      )}
      <input
        ref={fileInput}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        aria-label="Floor plan PDF"
        onChange={(e) => {
          chosen(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {connecting?.step === 'construction' && (
        <ConstructionDialog
          title="Cable construction"
          initial={construction}
          onCancel={() => setConnecting(null)}
          onConfirm={(c) => {
            setConstruction(c);
            saveConstruction(project.id, c);
            connectFeeder(connecting.from, connecting.to, c);
          }}
        />
      )}
      {connecting?.step === 'length' &&
        (() => {
          const typed = Number(connectLength);
          const ok = connectLength.trim() !== '' && Number.isFinite(typed) && typed > 0;
          const floorName = (e: Element) =>
            project.building.floors.find((f) => f.id === e.floorId)?.name ?? '';
          const done = () =>
            ok && connectFeeder(connecting.from, connecting.to, construction, typed);
          return (
            <Modal
              title="Feeder length"
              onClose={() => setConnecting(null)}
              actions={
                <>
                  <button className="btn" onClick={() => setConnecting(null)}>
                    Cancel
                  </button>
                  <button className="btn btn-primary" disabled={!ok} onClick={done}>
                    Connect
                  </button>
                </>
              }
            >
              <p>
                {connecting.from.tag} ({floorName(connecting.from)}) to {connecting.to.tag} (
                {floorName(connecting.to)}).
              </p>
              <label className="feeder-length">
                Total length (m) - horizontal runs and the rise between floors
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={connectLength}
                  autoFocus
                  aria-label="Feeder length (m)"
                  onChange={(e) => setConnectLength(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && done()}
                />
              </label>
              <p className="muted">
                Nothing can be measured between floors, so Cable Size uses this length as it is.
              </p>
            </Modal>
          );
        })()}
      {constructionFor && (
        <ConstructionDialog
          title={constructionFor === 'tool' ? 'Cable construction' : 'Change cable construction'}
          initial={
            constructionFor === 'tool'
              ? construction
              : (project.model.cables.find((c) => c.id === constructionFor)?.construction ??
                construction)
          }
          onCancel={() => setConstructionFor(null)}
          onConfirm={(c) => {
            if (constructionFor === 'tool') {
              setConstruction(c);
              saveConstruction(project.id, c);
              setArmed('cable');
            } else {
              editor.dispatch({
                type: 'updateCable',
                id: constructionFor,
                patch: { construction: c },
              });
            }
            setConstructionFor(null);
          }}
        />
      )}
      <input
        ref={sheetInput}
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        hidden
        aria-label="DB load sheet"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void readLoadSheet(file);
        }}
      />
      {loadImport && (
        <LoadImportDialog
          fileName={loadImport.fileName}
          plan={loadImport.plan}
          problems={loadImport.problems}
          onCancel={() => setLoadImport(null)}
          onImport={() => {
            const changes = loadImport.plan.matched
              .filter((m) => m.changed)
              .map((m) => ({
                id: m.element.id,
                tag: m.element.tag,
                loads: m.lines,
                beforeKw: m.beforeKw,
                afterKw: m.afterKw,
              }));
            editor.dispatch({ type: 'loadImport', changes, audit: newAudit(user) });
            notice(`Loads of ${changes.length} DB${changes.length === 1 ? '' : 's'} imported.`);
            setLoadImport(null);
          }}
        />
      )}
      {statusOpen && floor && (
        <FloorStatusDialog
          floor={floor}
          project={project}
          layers={editor.layers}
          isLead={user.role === 'TECHNICAL_LEAD'}
          onFlag={(discipline) => {
            const flag = { by: user.id, at: new Date().toISOString() };
            editor.dispatch({ type: 'floorFlag', floorId: floor.id, discipline, flag });
            void editor.save(); // flagged = saved and locked (A-08)
            notice(`${floor.name} flagged done for ${discipline}.`);
          }}
          onReopen={(discipline) => {
            editor.dispatch({ type: 'floorFlag', floorId: floor.id, discipline, flag: null });
            notice(`${floor.name} reopened for ${discipline}.`);
          }}
          onClose={() => setStatusOpen(false)}
        />
      )}
      {cloning &&
        (() => {
          const el = project.model.elements.find((e) => e.id === cloning);
          if (!el) return null;
          return (
            <CloneDialog
              project={project}
              element={el}
              layers={editor.layers}
              onCancel={() => setCloning(null)}
              onConfirm={(targetFloorId) => {
                const r = cloneComponents(project, {
                  rootId: el.id,
                  targetFloorId,
                  layers: editor.layers,
                  withFeeders: editor.layers.includes('electrical'),
                  newId: () => crypto.randomUUID(),
                });
                editor.dispatch({
                  type: 'pasteComponents',
                  elements: r.elements,
                  cables: r.cables,
                });
                setCloning(null);
                const to = project.building.floors.find((f) => f.id === targetFloorId);
                const n = r.elements.length;
                notice(
                  `${el.tag} cloned onto ${to?.name ?? 'the floor'}: ${n} component${n === 1 ? '' : 's'}` +
                    (r.cables.length
                      ? ` and ${r.cables.length} feeder${r.cables.length === 1 ? '' : 's'}`
                      : '') +
                    (r.elements[0] ? ` - ${r.elements[0].tag} has no supply yet.` : '.'),
                );
                if (floor && targetFloorId === floor.id) setSelection(r.elements.map((e) => e.id));
              }}
            />
          );
        })()}
      {replicating && floor && (
        <ReplicateDialog
          project={project}
          source={floor}
          layers={editor.layers}
          onCancel={() => setReplicating(false)}
          onConfirm={(targets) => {
            const plan = replicate(project, floor, editor.layers, targets, () =>
              crypto.randomUUID(),
            );
            const cables = editor.layers.includes('electrical') ? plan.cables : [];
            editor.dispatch({
              type: 'pasteComponents',
              elements: plan.elements,
              cables,
              replaceIds: plan.replaceIds,
            });
            setReplicating(false);
            notice(
              `${floor.name} replicated to ${plan.floors} floor${plan.floors === 1 ? '' : 's'}: ` +
                `${plan.elements.length} components, ${cables.length} feeders.`,
            );
          }}
        />
      )}
      {sharePlan && (
        <Modal
          title="Use this plan for all typical floors?"
          onClose={() => setSharePlan(null)}
          actions={
            <>
              <button
                className="btn"
                onClick={() => {
                  editor.dispatch({
                    type: 'planUploaded',
                    floorId: sharePlan.floor.id,
                    plan: sharePlan.plan,
                    now: new Date().toISOString(),
                  });
                  setSharePlan(null);
                }}
              >
                {sharePlan.floor.name} only
              </button>
              <button
                className="btn btn-primary"
                onClick={() => {
                  editor.dispatch({
                    type: 'planUploaded',
                    floorId: sharePlan.floor.id,
                    plan: sharePlan.plan,
                    now: new Date().toISOString(),
                    alsoFloorIds: sharePlan.others.map((f) => f.id),
                  });
                  notice(
                    `The plan is used on ${sharePlan.others.length + 1} typical floors. Calibrate it once; the calibration applies to all of them.`,
                  );
                  setSharePlan(null);
                }}
              >
                All {sharePlan.others.length + 1} typical floors
              </button>
            </>
          }
        >
          <p>
            {sharePlan.floor.name} is a typical floor. Typical floors are identical, so the same
            plan can be used for {sharePlan.others.map((f) => f.name).join(', ')} as well. Plans
            already on those floors are replaced. Mechanical floors keep their own plan.
          </p>
        </Modal>
      )}
      {clearing && floor && (
        <Modal
          title={`Clear ${floor.name}?`}
          onClose={() => setClearing(false)}
          actions={
            <>
              <button className="btn" onClick={() => setClearing(false)}>
                Cancel
              </button>
              <button
                className="btn btn-danger-outline"
                onClick={() => {
                  editor.dispatch({ type: 'removeElements', ids: mine.map((e) => e.id) });
                  setSelectedId(null);
                  setClearing(false);
                }}
              >
                Clear {mine.length} component{mine.length === 1 ? '' : 's'}
              </button>
            </>
          }
        >
          <p>
            This removes the {mine.length} component{mine.length === 1 ? '' : 's'} of your
            discipline on {floor.name}, with their cables. The plan and its calibration stay.
          </p>
        </Modal>
      )}
      {replace && (
        <Modal
          title={`Replace the plan of ${replace.floor.name}?`}
          onClose={() => setReplace(null)}
          actions={
            <>
              <button className="btn" onClick={() => setReplace(null)}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                onClick={() => {
                  void upload(replace.floor, replace.file);
                  setReplace(null);
                }}
              >
                Replace plan
              </button>
            </>
          }
        >
          <p>
            {replace.file.name} replaces {replace.floor.plan?.fileName}. The floor must be
            calibrated again; components placed on it are kept (FR-09).
          </p>
        </Modal>
      )}
    </Shell>
  );
}

/**
 * Each transformer's maximum demand against its rating x the loading limit (W2801) and the whole
 * project's against the plot allocation (W2802) - briefing page 9, design doc 10.15.
 */
function CapacityChecks({ capacity }: { capacity: CapacitySummary }) {
  const { transformers, plot, limitPct } = capacity;
  if (transformers.length === 0 && !plot?.over) return null;
  return (
    <ul className="capacity-checks" aria-label="Transformer loading">
      {transformers.map((t) => (
        <li key={t.id} className={t.over ? 'over' : undefined}>
          {t.over && <strong>W2801 </strong>}
          {t.tag}:{' '}
          {t.ratingKva === null
            ? 'enter its kVA rating'
            : `${Math.round(t.demandKva ?? 0)} of ${t.ratingKva} kVA (${Math.round(t.loadedPct ?? 0)} %)`}
          {t.over && ` - above the ${limitPct} % limit (${Math.round(t.limitKva!)} kVA)`}
        </li>
      ))}
      {plot?.over && (
        <li className="over">
          <strong>W2802 </strong>Project demand {Math.round(plot.demand)} {plot.unit} is above the
          plot allocation of {plot.allocation} {plot.unit}
        </li>
      )}
    </ul>
  );
}

/**
 * Issues of the floor or the selected item (18 Nov 2026): one short line each - code, component
 * or feeder (from -> to), a few words; the full message on hover. A click shows it on the plan.
 * W1803 (briefing page 9), W2701 / W2702 fire-rated flags (live), blocked feeders and failing
 * checks of the last Cable Size.
 */
function IssueList(props: { issues: PanelIssue[]; onLocate: (issue: PanelIssue) => void }) {
  if (props.issues.length === 0) return null;
  return (
    <ul className="issue-list" aria-label="Issues">
      {props.issues.map((i) => (
        <li key={i.key}>
          <button
            type="button"
            className={`issue ${isWarningCode(i.code) || /^C\d/.test(i.code) ? 'warning' : 'error'}`}
            title={`${i.detail}

Click to show it on the plan.`}
            aria-label={`${i.code} ${i.label}: ${i.text}. Show on the plan`}
            onClick={() => props.onLocate(i)}
          >
            <span className="issue-code">{i.code}</span>
            <span className="issue-label">{i.label}</span>
            <span className="issue-text">{i.text}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Right panel (Figma 3.1 - 3.3): transformer capacity and connected load; Cable Size (A-07). */
function RightPanel(props: {
  floor: Floor | null;
  selectedId: string | null;
  property: ReactNode;
  /** An issue clicked: show its component or feeder on the plan. */
  onLocate: (issue: PanelIssue) => void;
}) {
  const { project, editor } = useWorkspace();
  const cableSize = useCableSize();
  // Live loads (FR-18, 10.2 step 2 only) and transformer loading / plot allocation (10.15).
  const summaries = loadSummaries(project, powerFactors(project));
  const capacity = capacitySummary(project, summaries, {
    limitPct: loadingLimitPct(project),
    defaultPf: defaultPf(project),
  });
  const loaded = Math.round(capacity.loadedPct ?? 0);
  const warn =
    capacity.transformers.some((t) => t.over) ||
    !!capacity.plot?.over ||
    loaded > capacity.limitPct;

  // The table: below the selected board, else the components of this floor.
  const selected = project.model.elements.find((e) => e.id === props.selectedId);
  const below = (id: string): string[] =>
    project.model.cables
      .filter((c) => c.from.elementId === id)
      .flatMap((c) => [c.to.elementId, ...below(c.to.elementId)]);
  const scope =
    selected &&
    summaries.get(selected.id)!.connectedKw > 0 &&
    project.model.cables.some((c) => c.from.elementId === selected.id)
      ? {
          title: `LOAD TABLE - below ${selected.tag}`,
          ids: new Set([selected.id, ...below(selected.id)]),
          tops: [selected],
        }
      : props.floor
        ? (() => {
            const onFloor = project.model.elements.filter((e) => e.floorId === props.floor!.id);
            const ids = new Set(onFloor.map((e) => e.id));
            const fedOnFloor = new Set(
              project.model.cables
                .filter((c) => ids.has(c.from.elementId))
                .map((c) => c.to.elementId),
            );
            return {
              title: `LOAD TABLE - ${props.floor!.name}`,
              ids,
              tops: onFloor.filter((e) => !fedOnFloor.has(e.id)),
            };
          })()
        : null;
  const rows = scope
    ? project.model.elements
        .filter((e) => scope.ids.has(e.id))
        .map((element) => ({ element, summary: summaries.get(element.id)! }))
        .filter((r) => r.summary.connectedKw > 0)
    : [];
  const tops = scope ? scope.tops.map((e) => summaries.get(e.id)!) : [];
  const fedFromSource = sourceConnected(project.model);
  // Cable Size scope (FR-21, decision 1 Nov 2026): the selected component or feeder, else the floor.
  const selectedItem =
    selected ?? project.model.cables.find((c) => c.id === props.selectedId) ?? null;
  const sizingScope: SizingScope | null = selectedItem
    ? { kind: 'element', id: selectedItem.id }
    : props.floor
      ? { kind: 'floor', floorId: props.floor.id }
      : null;
  const scopeName = selectedItem?.tag ?? props.floor?.name;
  const canSize =
    fedFromSource &&
    sizingScope !== null &&
    editor.layers.includes('electrical') &&
    !cableSize.running;
  return (
    <aside className="panel right-panel" aria-label="Right panel">
      <div className="capacity">
        <div className="capacity-head">
          <strong>TRANSFORMER CAPACITY &amp; CONNECTED LOAD SCHEDULE</strong>
          <span
            className={`loaded-badge${warn ? ' over' : ''}`}
            title="Maximum demand / installed transformer kVA (10.15)"
          >
            {loaded}%<small>Loaded</small>
          </span>
        </div>
        <div className="capacity-values">
          <span>
            Connected: <strong>{Math.round(capacity.connectedKva)} kVA</strong>
          </span>
          <span>
            Demand: <strong>{Math.round(capacity.demandKva)} kVA</strong>
          </span>
          <span
            title={`Installed transformer kVA x loading limit ${capacity.limitPct} % - the transformers' capacity, not a load`}
          >
            Allowable:{' '}
            <strong>
              {capacity.allowableKva === null ? '-' : `${Math.round(capacity.allowableKva)} kVA`}
            </strong>
          </span>
        </div>
        {capacity.notConnected.count > 0 && (
          <p className="capacity-note">
            Not connected yet: {Math.round(capacity.notConnected.kva)} kVA on{' '}
            {capacity.notConnected.count} component
            {capacity.notConnected.count === 1 ? '' : 's'} with no supply - not in Connected or
            Loaded.
          </p>
        )}
        <CapacityChecks capacity={capacity} />
      </div>
      <div className="right-body">
        {props.floor && props.floor.plan && planStatus(props.floor) !== 'Calibrated' && (
          <p className="field-hint">Calibrate the plan before placing components (E0701).</p>
        )}
        {props.property}
        <IssueList
          issues={issuesInScope(project, panelIssues(project), {
            selectedId: selectedItem?.id ?? null,
            floorId: props.floor?.id ?? null,
          })}
          onLocate={props.onLocate}
        />
        {selectedItem && <SizingResult project={project} id={selectedItem.id} />}
        {scope && (
          <LoadTable
            title={scope.title}
            rows={rows}
            total={{
              connectedKw: tops.reduce((s, x) => s + x.connectedKw, 0),
              maxDemandKw: tops.reduce((s, x) => s + x.maxDemandKw, 0),
            }}
            tbcFactors={rows.some((r) => r.summary.tbcFactors.length > 0)}
            categoriesPending={categoryFactorsPending(project)}
          />
        )}
      </div>
      <button
        className="btn btn-primary cable-size"
        aria-label={scopeName ? `Cable Size ${scopeName}` : 'Cable Size'}
        disabled={!canSize}
        title={
          fedFromSource
            ? `Size ${scopeName ?? ''}`
            : 'Connect the transformer first: draw a feeder from it (a busbar riser is optional)'
        }
        onClick={() => {
          if (sizingScope) void cableSize.run(sizingScope, scopeName ?? 'the floor');
        }}
      >
        {cableSize.running ? 'Sizing…' : 'Cable Size'}
        {scopeName && <small className="cable-size-scope">{scopeName}</small>}
      </button>
    </aside>
  );
}
