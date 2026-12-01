import {
  CHANGEABLE_KINDS,
  itemOfElement,
  KIND_LABELS,
  lineKw,
  ownLines,
  usualConnections,
  type Element,
  type ElementKind,
  type LoadLine,
} from '@neuromep/shared';
import { useState } from 'react';
import { ElementFields } from './ElementFields';
import { LoadsDialog } from './LoadsDialog';

/**
 * "Engineering Property" card of the selected component (Figma 3.3): name, tag, description and
 * fed-from (from the cables). Equipment values (kVA, poles, loads …) are entered here with WBS
 * 1.3.4. Text is saved when the field is left.
 */
export function EngineeringProperty(props: {
  /** Change the type (manager feedback, 7 Nov 2026); absent = the type is shown only. */
  onChangeKind?: (kind: ElementKind) => void;
  /** Connections that differ from the usual ones (A-20): information only. */
  connectionNotes?: readonly string[];
  element: Element;
  editable: boolean;
  takenTags: string[];
  /** Tag(s) of the component feeding it, from the cables; null when nothing feeds it yet. */
  fedFrom: string | null;
  onChange: (patch: Record<string, unknown>) => void;
  onDelete: () => void;
  /** Clone it and its downstream onto a floor (28 Nov 2026); absent = no Clone button. */
  onClone?: () => void;
  /** Isolators / connection units equipment may be fed from. */
  feeders?: readonly { id: string; tag: string }[];
  /** FLS equipment it feeds while its own category is not FLS: it counts as FLS (6 Nov 2026). */
  flsEquipment?: readonly string[];
  /** Components a meter may measure. */
  meterTargets?: readonly { id: string; tag: string }[];
  /** Calculated values shown read-only (PFC bank kVAr per demand category, 10 Nov 2026). */
  calculated?: readonly string[];
  /** The system voltage the calculations use (rule pack, 400 V). */
  systemV?: number | null;
  /**
   * Nothing feeds it yet (22 Nov 2026): the components of every floor it can be fed from, and
   * what to do when one is chosen (a feeder is drawn; from another floor its length is asked).
   */
  feedSources?: readonly { id: string; tag: string; floor: string }[];
  onFeedFrom?: (sourceId: string) => void;
}) {
  const { element } = props;
  // Section 3 guidance (A-20): never a restriction.
  const usual = usualConnections(element.kind);
  const labels = (kinds: readonly ElementKind[]) =>
    kinds.length ? [...new Set(kinds.map((k) => KIND_LABELS[k]))].join(', ') : '-';
  const item = itemOfElement(element);
  const [tag, setTag] = useState(element.tag);
  const [description, setDescription] = useState(element.description);
  const [rotation, setRotation] = useState(String(element.rotationDeg ?? 0));
  const [editingLoads, setEditingLoads] = useState(false);
  // DBs carry their loads; panels and load points manual loads of unconnected ways; MCCs neither (10.3).
  const loadsKey =
    element.kind === 'db' ? 'loads' : 'manualLoads' in element ? 'manualLoads' : null;
  const lines = ownLines(element);
  const linesKw = lines.reduce(
    (s, l) => s + Object.values(lineKw(l)).reduce((a, b) => a + b, 0),
    0,
  );
  const taken = new Set(props.takenTags.map((t) => t.toLowerCase()));
  const tagError = !tag.trim()
    ? 'Enter a tag.'
    : taken.has(tag.trim().toLowerCase())
      ? 'Another component already has this tag.'
      : null;

  return (
    <section className="property-card" aria-label="Engineering Property">
      <h3>Engineering Property</h3>
      <dl>
        <dt>
          <label htmlFor="prop-kind">Name :</label>
        </dt>
        <dd>
          {props.onChangeKind && CHANGEABLE_KINDS.includes(element.kind) ? (
            <select
              id="prop-kind"
              className="pill-input"
              value={element.kind}
              disabled={!props.editable}
              title="Change the type; feeders, loads and matching properties are kept"
              onChange={(e) => props.onChangeKind?.(e.target.value as ElementKind)}
            >
              {CHANGEABLE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_LABELS[k]}
                </option>
              ))}
            </select>
          ) : (
            (item?.label ?? KIND_LABELS[element.kind])
          )}
        </dd>
        <dt>
          <label htmlFor="prop-tag">Tag :</label>
        </dt>
        <dd>
          <input
            id="prop-tag"
            className="pill-input"
            value={tag}
            disabled={!props.editable}
            aria-invalid={tagError !== null}
            onChange={(e) => setTag(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            onBlur={() => {
              if (tagError) setTag(element.tag);
              else if (tag.trim() !== element.tag) props.onChange({ tag: tag.trim() });
            }}
          />
          {tagError && <span className="field-error">{tagError}</span>}
        </dd>
        <dt>
          <label htmlFor="prop-description">Description :</label>
        </dt>
        <dd>
          <input
            id="prop-description"
            className="pill-input"
            value={description}
            disabled={!props.editable}
            onChange={(e) => setDescription(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            onBlur={() => {
              if (description !== element.description) props.onChange({ description });
            }}
          />
        </dd>
        <dt>
          <label htmlFor="prop-rotation">Rotation (°) :</label>
        </dt>
        <dd>
          <input
            id="prop-rotation"
            className="pill-input"
            type="number"
            min={0}
            max={359}
            step={1}
            value={rotation}
            disabled={!props.editable}
            onChange={(e) => setRotation(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            onBlur={() => {
              const deg = Number(rotation);
              if (rotation.trim() === '' || !Number.isFinite(deg)) {
                setRotation(String(element.rotationDeg ?? 0));
                return;
              }
              const to = ((Math.round(deg) % 360) + 360) % 360;
              setRotation(String(to));
              if (to !== (element.rotationDeg ?? 0)) props.onChange({ rotationDeg: to });
            }}
          />
        </dd>
        {element.kind !== 'equipment' && element.kind !== 'meter' && (
          <>
            <dt>Fed From :</dt>
            <dd>
              {props.fedFrom ??
                (props.editable && props.onFeedFrom && props.feedSources?.length ? (
                  <select
                    aria-label={`Fed from - connect ${element.tag} by a feeder`}
                    value=""
                    onChange={(e) => e.target.value && props.onFeedFrom!(e.target.value)}
                  >
                    <option value="">- connect a feeder from… -</option>
                    {[...new Set(props.feedSources.map((s) => s.floor))].map((floor) => (
                      <optgroup key={floor} label={floor}>
                        {props
                          .feedSources!.filter((s) => s.floor === floor)
                          .map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.tag}
                            </option>
                          ))}
                      </optgroup>
                    ))}
                  </select>
                ) : (
                  '-'
                ))}
            </dd>
          </>
        )}
        {loadsKey && (
          <>
            <dt>{loadsKey === 'loads' ? 'Loads :' : 'Manual loads :'}</dt>
            <dd>
              <span>
                {lines.length === 0
                  ? element.kind === 'db'
                    ? 'None entered (E1501)'
                    : 'None'
                  : `${lines.length} line${lines.length === 1 ? '' : 's'}, ${linesKw.toFixed(2)} kW`}
              </span>
              {props.editable && (
                <button className="btn-link" onClick={() => setEditingLoads(true)}>
                  Edit loads
                </button>
              )}
            </dd>
          </>
        )}
        <ElementFields
          element={element}
          editable={props.editable}
          feeders={props.feeders}
          meterTargets={props.meterTargets}
          onChange={props.onChange}
        />
        {element.kind === 'meter' && (!element.meterType || !element.meteredId) && (
          <p className="field-hint" role="note">
            Choose the meter type and the component whose supply it measures: the meter is then
            counted in the 1-Ph / 3-Ph / LV/HV columns of the schedules.
          </p>
        )}
        {'secondaryV' in element &&
          element.secondaryV != null &&
          props.systemV != null &&
          element.secondaryV !== props.systemV && (
            <p className="field-hint" role="note">
              W2803 Secondary voltage {element.secondaryV} V differs from the {props.systemV} V
              system voltage: Cable Size calculates at {props.systemV} V (rule pack).
            </p>
          )}
        {props.calculated && props.calculated.length > 0 && (
          <>
            <dt>Calculated :</dt>
            <dd>
              <ul className="calculated-lines" aria-label="Calculated">
                {props.calculated.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {props.flsEquipment && props.flsEquipment.length > 0 && (
          <p className="field-hint" role="note">
            Counts as FLS: it feeds FLS equipment {props.flsEquipment.join(', ')}
            {'fireRated' in element && !element.fireRated ? ' - tick Fire rated.' : '.'}
          </p>
        )}
        <dt>Symbol :</dt>
        <dd>{item ? `${item.cmpCode ?? 'no CMP code yet'} (draft)` : '-'}</dd>
      </dl>
      {element.kind !== 'equipment' && element.kind !== 'meter' && (
        <div className="usual-connections" role="note" aria-label="Usual connections">
          <p>
            <strong>Usually fed from:</strong> {labels(usual.fedFrom)}
            <br />
            <strong>Usually feeds:</strong> {labels(usual.feeds)}
          </p>
          <p className="muted">Guidance only - any connection can be drawn.</p>
          {(props.connectionNotes ?? []).map((n) => (
            <p key={n} className="connection-note">
              {n}
            </p>
          ))}
        </div>
      )}
      {editingLoads && loadsKey && (
        <LoadsDialog
          title={`${loadsKey === 'loads' ? 'Loads' : 'Manual loads (unconnected ways)'} - ${element.tag}`}
          lines={lines}
          onCancel={() => setEditingLoads(false)}
          onSave={(next: LoadLine[]) => {
            props.onChange({ [loadsKey]: next });
            setEditingLoads(false);
          }}
        />
      )}
      {props.editable && (
        <div className="property-actions">
          {props.onClone && (
            <button
              className="btn btn-sm"
              onClick={props.onClone}
              title="Copy this component and everything downstream of it onto a floor"
            >
              Clone
            </button>
          )}
          <button className="btn btn-sm btn-danger-outline" onClick={props.onDelete}>
            Delete component
          </button>
        </div>
      )}
    </section>
  );
}
