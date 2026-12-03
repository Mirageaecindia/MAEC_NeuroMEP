import {
  downstreamOf,
  copyComponents,
  floorComponents,
  sheetMapping,
  isFlagged,
  typicalSet,
  DisciplineSchema,
  type Cable,
  type Discipline,
  type Element,
  type Floor,
  type Project,
} from '@neuromep/shared';
import { useState } from 'react';
import { Modal } from '../../components/fields';

/**
 * Bar above the floor plan (user request 7 Nov 2026): what is selected and what can be done with
 * it - Rotate 90°, Copy, Paste, Delete - and Replicate floor. Keyboard: Shift / Ctrl + click or
 * Shift + drag selects several, Ctrl + A all of your layer, R rotates, Ctrl + C / Ctrl + V copy
 * and paste, Delete removes.
 */
export function SelectionBar(props: {
  count: number;
  clipboard: number;
  canEdit: boolean;
  onRotate: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onDelete: () => void;
  onReplicate: () => void;
}) {
  const none = props.count === 0;
  return (
    <div className="selection-bar" role="toolbar" aria-label="Selection">
      <span className="muted">
        {none
          ? 'Shift + click or Shift + drag to select several'
          : `${props.count} component${props.count === 1 ? '' : 's'} selected`}
      </span>
      <button className="btn btn-sm" disabled={none || !props.canEdit} onClick={props.onRotate}>
        ⟳ Rotate 90°
      </button>
      <button className="btn btn-sm" disabled={none || !props.canEdit} onClick={props.onCopy}>
        Copy
      </button>
      <button
        className="btn btn-sm"
        disabled={props.clipboard === 0 || !props.canEdit}
        onClick={props.onPaste}
      >
        Paste{props.clipboard > 0 ? ` (${props.clipboard})` : ''}
      </button>
      <button className="btn btn-sm" disabled={none || !props.canEdit} onClick={props.onDelete}>
        Delete
      </button>
      <button className="btn btn-sm" disabled={!props.canEdit} onClick={props.onReplicate}>
        Replicate floor…
      </button>
    </div>
  );
}

type Choice = 'add' | 'replace' | 'skip';

/** What Replicate floor does: the copies and the components it removes first. */
export interface ReplicatePlan {
  elements: Element[];
  cables: Cable[];
  replaceIds: string[];
  floors: number;
}

/**
 * Replicate floor: copies the components of your layers on this floor (with the feeders between
 * them) to the floors ticked. A target that already has components of your layers asks what to
 * do: add alongside, replace them, or skip that floor (user decision 7 Nov 2026).
 */
export function replicate(
  project: Project,
  source: Floor,
  layers: readonly Discipline[],
  targets: { floorId: string; choice: Choice }[],
  newId: () => string,
): ReplicatePlan {
  const ids = floorComponents(project, source.id, layers).map((e) => e.id);
  let model = project.model;
  const result: ReplicatePlan = { elements: [], cables: [], replaceIds: [], floors: 0 };
  for (const t of targets) {
    if (t.choice === 'skip') continue;
    if (t.choice === 'replace') {
      const gone = floorComponents({ model }, t.floorId, layers).map((e) => e.id);
      result.replaceIds.push(...gone);
      const set = new Set(gone);
      model = {
        ...model,
        elements: model.elements.filter((e) => !set.has(e.id)),
        cables: model.cables.filter((c) => !set.has(c.from.elementId) && !set.has(c.to.elementId)),
      };
    }
    // Copied from the original floor; tags and feeder tags also avoid the copies made so far.
    // Same place on the sheet as on the source floor, in the target floor's calibration.
    const map = sheetMapping(
      source,
      project.building.floors.find((f) => f.id === t.floorId),
    );
    const copy = copyComponents(
      { building: project.building, model: { ...model, elements: [...model.elements] } },
      { ids, targetFloorId: t.floorId, newId, ...(map && { map }) },
    );
    model = {
      ...model,
      elements: [...model.elements, ...copy.elements],
      cables: [...model.cables, ...copy.cables],
    };
    result.elements.push(...copy.elements);
    result.cables.push(...copy.cables);
    result.floors += 1;
  }
  return result;
}

export function ReplicateDialog(props: {
  project: Project;
  source: Floor;
  layers: readonly Discipline[];
  onCancel: () => void;
  onConfirm: (targets: { floorId: string; choice: Choice }[]) => void;
}) {
  const { project, source, layers } = props;
  const count = floorComponents(project, source.id, layers).length;
  const others = [...project.building.floors].reverse().filter((f) => f.id !== source.id);
  const blocked = (f: Floor) =>
    !f.plan?.calibration
      ? 'No calibrated plan'
      : layers.some((d) => isFlagged(project.model.floorFlags, f.id, d))
        ? 'Flagged done (locked)'
        : null;
  const existing = (f: Floor) => floorComponents(project, f.id, layers).length;
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [choices, setChoices] = useState<Record<string, Choice | ''>>({});
  const toggle = (id: string, on: boolean) =>
    setTicked((t) => {
      const n = new Set(t);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });
  const typical = typicalSet(project.building).filter((f) => f.id !== source.id && !blocked(f));
  const unanswered = [...ticked].some((id) => {
    const f = others.find((x) => x.id === id)!;
    return existing(f) > 0 && !choices[id];
  });

  return (
    <Modal
      title={`Replicate ${source.name}`}
      onClose={props.onCancel}
      actions={
        <>
          <button className="btn" onClick={props.onCancel}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={ticked.size === 0 || unanswered || count === 0}
            onClick={() =>
              props.onConfirm(
                others
                  .filter((f) => ticked.has(f.id))
                  .map((f) => ({
                    floorId: f.id,
                    choice: existing(f) > 0 ? (choices[f.id] as Choice) : 'add',
                  })),
              )
            }
          >
            Replicate to {ticked.size} floor{ticked.size === 1 ? '' : 's'}
          </button>
        </>
      }
    >
      <p>
        Copies the {count} component{count === 1 ? '' : 's'} of your layer
        {layers.length === 1 ? '' : 's'} on {source.name}, with the feeders between them, to the
        floors you tick - same positions and loads; DBs keep exactly the same names, other
        components take that floor's next tags. Risers and Cable Size results are not copied.
      </p>
      {typical.length > 0 && (
        <button
          className="btn btn-sm"
          onClick={() => setTicked(new Set([...ticked, ...typical.map((f) => f.id)]))}
        >
          Tick all typical floors ({typical.length})
        </button>
      )}
      <FloorRangeTick
        floors={project.building.floors}
        usable={(f) => f.id !== source.id && !blocked(f)}
        onTick={(ids) => setTicked(new Set([...ticked, ...ids]))}
      />
      <ul className="replicate-floors" aria-label="Floors to replicate to">
        {others.map((f) => {
          const reason = blocked(f);
          const n = existing(f);
          return (
            <li key={f.id}>
              <label>
                <input
                  type="checkbox"
                  checked={ticked.has(f.id)}
                  disabled={!!reason}
                  onChange={(e) => toggle(f.id, e.target.checked)}
                />{' '}
                {f.name}
                {reason && <span className="muted"> - {reason}</span>}
              </label>
              {ticked.has(f.id) && n > 0 && (
                <select
                  aria-label={`${f.name}: it has ${n} components`}
                  value={choices[f.id] ?? ''}
                  onChange={(e) => setChoices({ ...choices, [f.id]: e.target.value as Choice })}
                >
                  <option value="" disabled>
                    Has {n} component{n === 1 ? '' : 's'} - choose
                  </option>
                  <option value="add">Add alongside them</option>
                  <option value="replace">Replace them</option>
                  <option value="skip">Skip this floor</option>
                </select>
              )}
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}

/**
 * Clone (user request 28 Nov 2026): the component and everything downstream of it are copied onto
 * the floor chosen here - new ids, the tags of that floor, feeders between them included. Floors
 * without a calibrated plan, or flagged done for one of your layers, cannot be chosen.
 */
export function CloneDialog(props: {
  project: Project;
  element: Element;
  layers: readonly Discipline[];
  onCancel: () => void;
  onConfirm: (floorId: string) => void;
}) {
  const { project, element, layers } = props;
  const ids = downstreamOf(project.model, element.id);
  const byId = new Map(project.model.elements.map((e) => [e.id, e]));
  const mine = ids.filter((id) => layers.includes(byId.get(id)!.discipline));
  const skipped = ids.length - mine.length;
  const set = new Set(mine);
  const feeders = layers.includes('electrical')
    ? project.model.cables.filter((c) => set.has(c.from.elementId) && set.has(c.to.elementId))
        .length
    : 0;
  const floors = [...project.building.floors].reverse();
  const blocked = (f: Floor) =>
    !f.plan?.calibration
      ? 'No calibrated plan'
      : layers.some((d) => isFlagged(project.model.floorFlags, f.id, d))
        ? 'Flagged done (locked)'
        : null;
  const [target, setTarget] = useState<string>(
    floors.find((f) => f.id === element.floorId && !blocked(f))?.id ?? '',
  );
  return (
    <Modal
      title={`Clone ${element.tag}`}
      onClose={props.onCancel}
      actions={
        <>
          <button className="btn" onClick={props.onCancel}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={!target}
            onClick={() => props.onConfirm(target)}
          >
            Clone
          </button>
        </>
      }
    >
      <p>
        Copies <strong>{element.tag}</strong> and everything downstream of it: {mine.length}{' '}
        component{mine.length === 1 ? '' : 's'}
        {feeders ? ` and ${feeders} feeder${feeders === 1 ? '' : 's'}` : ''}. New ids and the tags
        of the floor chosen (e.g. DB-B1-01 becomes DB-GF-01); every property and load is kept. Each
        component lands at the same place on the sheet; onto its own floor 2 m down and right.
      </p>
      <p className="muted">
        The clone has no supply until you draw a feeder to the copy of {element.tag}. Risers are not
        cloned.
        {skipped > 0 &&
          ` ${skipped} component${skipped === 1 ? '' : 's'} of other layers (not yours) are left out.`}
      </p>
      <fieldset className="clone-floors">
        <legend>Clone onto floor</legend>
        {floors.map((f) => {
          const why = blocked(f);
          return (
            <label key={f.id} className={why ? 'muted' : undefined}>
              <input
                type="radio"
                name="clone-floor"
                aria-label={`Clone onto ${f.name}`}
                checked={target === f.id}
                disabled={why !== null}
                onChange={() => setTarget(f.id)}
              />{' '}
              {f.name} ({f.code}){f.id === element.floorId ? ' - this floor' : ''}
              {why ? ` - ${why}` : ''}
            </label>
          );
        })}
      </fieldset>
    </Modal>
  );
}

/**
 * Ticks a range of floors in one go (user request 2 Dec 2026: 40-floor buildings): From / To in
 * building order, bottom-up; floors that cannot be chosen are skipped.
 */
export function FloorRangeTick(props: {
  floors: readonly Floor[];
  usable: (f: Floor) => boolean;
  onTick: (ids: string[]) => void;
}) {
  const { floors } = props;
  const [from, setFrom] = useState(floors[0]?.id ?? '');
  const [to, setTo] = useState(floors[floors.length - 1]?.id ?? '');
  const range = () => {
    const a = floors.findIndex((f) => f.id === from);
    const b = floors.findIndex((f) => f.id === to);
    if (a < 0 || b < 0) return [];
    return floors.slice(Math.min(a, b), Math.max(a, b) + 1).filter(props.usable);
  };
  const pick = (label: string, value: string, set: (v: string) => void) => (
    <select aria-label={label} value={value} onChange={(e) => set(e.target.value)}>
      {floors.map((f) => (
        <option key={f.id} value={f.id}>
          {f.name}
        </option>
      ))}
    </select>
  );
  return (
    <div className="floor-range">
      Floors {pick('From floor', from, setFrom)} to {pick('To floor', to, setTo)}
      <button className="btn btn-sm" onClick={() => props.onTick(range().map((f) => f.id))}>
        Tick range
      </button>
    </div>
  );
}

/**
 * One plan on several floors (user request 2 Dec 2026; was the typical set only, A-19): after a
 * plan is opened on a floor, the floors ticked here take the same file and share its calibration,
 * so it is calibrated once. Floors flagged done are not offered. Plans already on a ticked floor
 * are replaced (their components stay where they are, in metres).
 */
export function SharePlanDialog(props: {
  project: Project;
  floor: Floor;
  fileName: string;
  onConfirm: (alsoFloorIds: string[]) => void;
}) {
  const { project, floor } = props;
  const flagged = (f: Floor) =>
    DisciplineSchema.options.some((d) => isFlagged(project.model.floorFlags, f.id, d));
  const usable = (f: Floor) => f.id !== floor.id && !flagged(f);
  const others = [...project.building.floors].reverse().filter((f) => f.id !== floor.id);
  const typical = typicalSet(project.building).filter(usable);
  // A typical floor starts with the rest of the typical set ticked (A-19); other floors none.
  const isTypical = typicalSet(project.building).some((f) => f.id === floor.id);
  const [ticked, setTicked] = useState<Set<string>>(
    new Set(isTypical ? typical.map((f) => f.id) : []),
  );
  const toggle = (id: string, on: boolean) =>
    setTicked((t) => {
      const n = new Set(t);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });
  const replaced = others.filter((f) => ticked.has(f.id) && f.plan);
  const ids = others.filter((f) => ticked.has(f.id)).map((f) => f.id);
  return (
    <Modal
      title="Use this plan on other floors too?"
      onClose={() => props.onConfirm([])}
      actions={
        <>
          <button className="btn" onClick={() => props.onConfirm([])}>
            {floor.name} only
          </button>
          <button
            className="btn btn-primary"
            disabled={ids.length === 0}
            onClick={() => props.onConfirm(ids)}
          >
            Use on {ids.length + 1} floors
          </button>
        </>
      }
    >
      <p>
        {props.fileName} is opened on {floor.name}. Tick the other floors that use the same plan:
        they share it and its calibration, so it is calibrated once. Then place the components on
        one floor and use Replicate floor to copy them.
      </p>
      <div className="floor-range-row">
        {typical.length > 0 && (
          <button
            className="btn btn-sm"
            onClick={() => setTicked(new Set([...ticked, ...typical.map((f) => f.id)]))}
          >
            Tick all typical floors ({typical.length})
          </button>
        )}
        <button className="btn btn-sm" onClick={() => setTicked(new Set())}>
          Untick all
        </button>
      </div>
      <FloorRangeTick
        floors={project.building.floors}
        usable={usable}
        onTick={(add) => setTicked(new Set([...ticked, ...add]))}
      />
      <ul className="replicate-floors" aria-label="Floors to use the plan on">
        {others.map((f) => (
          <li key={f.id}>
            <label>
              <input
                type="checkbox"
                checked={ticked.has(f.id)}
                disabled={!usable(f)}
                onChange={(e) => toggle(f.id, e.target.checked)}
              />{' '}
              {f.name}
              {flagged(f) ? (
                <span className="muted"> - Flagged done (locked)</span>
              ) : (
                f.plan && <span className="muted"> - has {f.plan.fileName}</span>
              )}
            </label>
          </li>
        ))}
      </ul>
      {replaced.length > 0 && (
        <p className="field-hint">
          The plan already on {replaced.length} ticked floor{replaced.length === 1 ? '' : 's'} is
          replaced; components there stay where they are.
        </p>
      )}
    </Modal>
  );
}
