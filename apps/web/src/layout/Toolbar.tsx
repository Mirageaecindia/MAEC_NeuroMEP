import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { HideToolbarContext } from './Shell';
import { Icons, type StatusIcon } from './icons';

/** The toolbar buttons of the Figma design, in order (A-03), plus Undo / Redo. */
export type ToolKey =
  | 'open'
  | 'save'
  | 'clear'
  | 'undo'
  | 'redo'
  | 'zoomIn'
  | 'zoomOut'
  | 'reset'
  | 'bot'
  | 'smartAi'
  | 'building'
  | 'sync'
  | 'status'
  | 'back'
  | 'next'
  | 'guide';

const LABELS: Record<ToolKey, string> = {
  open: 'Open',
  save: 'Save',
  clear: 'Clear',
  undo: 'Undo',
  redo: 'Redo',
  zoomIn: 'Zoom In',
  zoomOut: 'Zoom Out',
  reset: 'Reset',
  bot: 'Bot',
  smartAi: 'Smart - AI',
  building: 'Building',
  sync: 'Sync',
  status: 'Status',
  back: 'Back',
  next: 'Next',
  guide: 'Help',
};

export type SaveStatus = 'unsaved' | 'saving' | 'saved';
const SAVE_LABELS: Record<SaveStatus, string> = {
  unsaved: 'Unsaved',
  saving: 'Saving…',
  saved: 'Saved',
};
const SAVE_TITLES: Record<SaveStatus, string> = {
  unsaved: 'In progress - changes not saved yet. Press Save.',
  saving: 'Saving…',
  saved: 'Saved - every change is on the server.',
};

export interface OpenMenuItem {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
}

export interface ToolbarProps {
  /** Buttons that can be pressed on this page; the rest are greyed (Figma per-page states). */
  enabled: ToolKey[];
  /** Buttons shown as pressed (e.g. Building in the Building tab). */
  pressed?: ToolKey[];
  /** Buttons not shown on this page. */
  hidden?: ToolKey[];
  onAction: (key: ToolKey) => void;
  /** When given, Open shows a menu instead of firing onAction('open'). */
  openMenu?: OpenMenuItem[];
  floorPicker: {
    options: { id: string; label: string; title?: string }[];
    value: string | null;
    onChange?: (id: string) => void;
    /** Rename the chosen floor (Technical Lead); absent = no pencil. */
    onRename?: (id: string, name: string) => void;
    enabled: boolean;
  };
  statusIcon?: StatusIcon;
  /**
   * Save state shown by Status (user request 9 Nov 2026): a moving bar while there are changes
   * not saved yet, a Saved mark once saved. Replaces the floor-status icon in the toolbar; floor
   * flags (A-08) stay in the Status dialog and the Building tab.
   */
  saveStatus?: SaveStatus;
  /** MECH / PHE lock chips (discipline layers). */
  locks?: { mech: boolean; phe: boolean };
}

function Tool(props: {
  k: ToolKey;
  enabled: boolean;
  pressed: boolean;
  onClick: () => void;
  icon: ReactNode;
  /** Text under the icon and its tooltip, when not the tool's name (Status shows the save state). */
  text?: string;
  title?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`tool${props.pressed ? ' pressed' : ''}${props.className ? ` ${props.className}` : ''}`}
      disabled={!props.enabled}
      aria-pressed={props.pressed || undefined}
      aria-label={props.text ? LABELS[props.k] : undefined}
      onClick={props.onClick}
      title={props.title ?? LABELS[props.k]}
    >
      {props.icon}
      <span>{props.text ?? LABELS[props.k]}</span>
    </button>
  );
}

/** Shared toolbar (Figma): Open, Save, floor picker, Clear | Zoom | Bot ... Status | Back, Next, Guide. */
export function Toolbar(props: ToolbarProps) {
  const [menu, setMenu] = useState(false);
  const hideToolbar = useContext(HideToolbarContext);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [menu]);

  const tool = (k: ToolKey, icon: ReactNode) =>
    props.hidden?.includes(k) ? null : (
      <Tool
        key={k}
        k={k}
        icon={icon}
        enabled={props.enabled.includes(k)}
        pressed={props.pressed?.includes(k) ?? false}
        onClick={() => props.onAction(k)}
      />
    );

  const fp = props.floorPicker;
  return (
    <div className="toolbar" role="toolbar" aria-label="Tools">
      <div className="tool-group">
        <div className="open-wrap" ref={menuRef}>
          <Tool
            k="open"
            icon={Icons.open()}
            enabled={props.enabled.includes('open')}
            pressed={menu}
            onClick={() => (props.openMenu ? setMenu((m) => !m) : props.onAction('open'))}
          />
          {menu && props.openMenu && (
            <ul className="open-menu" role="menu">
              {props.openMenu.map((item) => (
                <li key={item.label}>
                  <button
                    role="menuitem"
                    disabled={item.disabled}
                    onClick={() => {
                      setMenu(false);
                      item.onSelect();
                    }}
                  >
                    {item.label}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {tool('save', Icons.save())}
        <div className={`floor-box${fp.enabled ? '' : ' disabled'}`}>
          <label className="floor-pick">
            <span className="muted">Floor: </span>
            <select
              aria-label="Floor"
              disabled={!fp.enabled || fp.options.length === 0}
              value={fp.value ?? ''}
              onChange={(e) => fp.onChange?.(e.target.value)}
            >
              {fp.options.length === 0 && <option value="">-</option>}
              {fp.options.map((o) => (
                <option key={o.id} value={o.id} title={o.title}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          {fp.enabled && fp.onRename && fp.value && (
            <FloorRename
              key={fp.value}
              name={
                fp.options.find((o) => o.id === fp.value)?.label.replace(/ \(no plan\)$/, '') ?? ''
              }
              onRename={(name) => fp.onRename!(fp.value!, name)}
            />
          )}
          <div className="lock-chips">
            <span className={`lock-chip${props.locks?.mech === false ? ' off' : ''}`}>
              MECH Locked
            </span>
            <span className={`lock-chip${props.locks?.phe === false ? ' off' : ''}`}>
              PHE Locked
            </span>
          </div>
        </div>
        {tool('clear', Icons.clear())}
        {tool('undo', Icons.undo())}
        {tool('redo', Icons.redo())}
      </div>
      <div className="tool-group">
        {tool('zoomIn', Icons.zoomIn())}
        {tool('zoomOut', Icons.zoomOut())}
        {tool('reset', Icons.reset())}
      </div>
      <div className="tool-group">
        {tool('bot', Icons.bot())}
        {tool('smartAi', Icons.smartAi())}
        {tool('building', Icons.building())}
        {tool('sync', Icons.sync())}
        {props.saveStatus && !props.hidden?.includes('status') ? (
          <Tool
            k="status"
            icon={props.saveStatus === 'saved' ? Icons.saved() : Icons.saving()}
            text={SAVE_LABELS[props.saveStatus]}
            title={`Status: ${SAVE_TITLES[props.saveStatus]}`}
            className={`save-status ${props.saveStatus}`}
            enabled={props.enabled.includes('status')}
            pressed={false}
            onClick={() => props.onAction('status')}
          />
        ) : (
          tool('status', Icons[props.statusIcon ?? 'pill']())
        )}
      </div>
      <div className="tool-group nav-group">
        {tool('back', Icons.back())}
        {tool('next', Icons.next())}
        {tool('guide', Icons.guide())}
        {/* Not on All Projects, where the whole toolbar is greyed (Figma). */}
        {hideToolbar && props.enabled.length > 0 && (
          // Hide (user request 9 Nov 2026): more room for the plan; Unhide brings it back.
          <button
            type="button"
            className="tool"
            title="Hide the toolbar for more drawing space"
            onClick={hideToolbar}
          >
            {Icons.hide()}
            <span>Hide</span>
          </button>
        )}
      </div>
    </div>
  );
}

/** Pencil beside the floor picker: edit the chosen floor's name in place (3 Dec 2026). */
function FloorRename(props: { name: string; onRename: (name: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  const finish = () => {
    // Empty = back to the PDF file name.
    if (text !== null && text.trim() !== props.name) props.onRename(text.trim());
    setText(null);
  };
  return text === null ? (
    <button
      type="button"
      className="floor-rename"
      aria-label="Rename this floor"
      title="Rename this floor"
      onClick={() => setText(props.name)}
    >
      ✎
    </button>
  ) : (
    <input
      className="floor-rename-input"
      aria-label="Floor name"
      value={text}
      autoFocus
      onChange={(e) => setText(e.target.value)}
      onBlur={finish}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish();
        if (e.key === 'Escape') setText(null);
      }}
    />
  );
}
