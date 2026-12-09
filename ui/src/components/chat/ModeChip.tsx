import { useState, type ReactNode } from 'react';
import type { SessionStatus, StatusChips } from '../../ipc';
import { BYPASS, MODES, modeLabel, modeOf } from '../../lib/modes';
import { modeText } from '../../lib/statusBar';
import type { AppStore, ModeSwitch } from '../../state/store';
import { Floating } from '../Floating';
import { Icon } from '../Icon';

export interface ModeChipProps {
  store: AppStore;
  sessionId: string;
  chips: StatusChips;
  status: SessionStatus;
  /** The user's label for the module, if any. */
  label?: ReactNode;
  switching?: ModeSwitch;
}

/**
 * The status strip's permission mode. Always shown: "default" when Claude reports nothing. It
 * opens a picker; a choice sends Shift+Tab one step at a time, only while the session is idle,
 * and checks each step against the mode Claude reports.
 */
export function ModeChip({ store, sessionId, chips, status, label, switching }: ModeChipProps) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const session = store.getSnapshot().sessions.find((s) => s.id === sessionId);
  const current = modeOf(chips);
  const idle = status === 'idle';
  const pending = switching?.state === 'pending';
  const bypass = store.bypassAllowed(sessionId);
  const shown = MODES.filter((m) => m.id !== BYPASS || bypass);
  const close = () => {
    setRect(null);
    if (switching?.state === 'error') store.clearModeSwitch(sessionId);
  };
  const why = session?.mirror
    ? 'This session runs in another terminal. Switch modes there.'
    : status === 'exited'
      ? 'The session has ended. Resume it to switch modes.'
      : !idle
        ? 'Switch when Claude is idle. A switch never interrupts a turn.'
        : null;

  return (
    <>
      <button
        type="button"
        className="sc mode"
        data-chip="mode"
        data-testid="mode-chip"
        data-state={switching?.state}
        aria-haspopup="dialog"
        aria-expanded={rect !== null}
        title={
          switching?.state === 'error'
            ? switching.message
            : `Permission mode: ${modeLabel(current)}. Shift+Tab in the composer cycles it.`
        }
        onClick={(e) => (rect ? close() : setRect(e.currentTarget.getBoundingClientRect()))}
      >
        {label}
        {pending ? `to ${modeText(switching.target)}` : modeText(current)}
      </button>
      {rect && (
        <Floating
          anchor={rect}
          label="Permission mode"
          className="pop mpick mopick"
          onClose={close}
        >
          <div className="mpick__head">
            <h3 className="pop__h">Permission mode</h3>
            <button
              type="button"
              className="btn sec mpick__manage"
              data-testid="mopick-settings"
              onClick={() => {
                close();
                store.openPrefs({ tab: 'permissions', setting: 'permissions.default' });
              }}
            >
              Starting mode
            </button>
          </div>
          <div className="mpick__list" role="listbox" aria-label="Permission modes">
            {shown.map((m) => {
              const on = m.id === current;
              const can = idle && !pending && !on && !session?.mirror;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="option"
                  aria-selected={on}
                  className="mpick__opt mopick__opt"
                  data-mode={m.id}
                  disabled={!can && !on}
                  onClick={() => {
                    if (on) return;
                    void store.switchMode(sessionId, m.id);
                  }}
                >
                  <span className="mopick__txt">
                    <span className="mpick__name">{m.label}</span>
                    <span className="mopick__hint">{m.hint}</span>
                  </span>
                  <span className="mpick__meta">{on && <Icon name="check" />}</span>
                </button>
              );
            })}
          </div>
          {why && (
            <p className="mpick__note" data-testid="mopick-busy">
              {why}
            </p>
          )}
          {switching && (
            <p
              className={`mpick__note${switching.state === 'error' ? ' mpick__err' : ''}`}
              role={switching.state === 'error' ? 'alert' : 'status'}
              data-testid="mopick-switch"
            >
              {switching.state === 'pending'
                ? `Switching to ${modeLabel(switching.target)}: Shift+Tab ${switching.step ?? 1} of ${switching.steps ?? 1}.`
                : switching.message}
            </p>
          )}
          <p className="mpick__note mopick__foot">
            <kbd>Shift</kbd> <kbd>Tab</kbd> in the composer cycles modes, as in the terminal.
          </p>
        </Floating>
      )}
    </>
  );
}
