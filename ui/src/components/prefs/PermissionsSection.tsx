import { useEffect, useRef, useState } from 'react';
import type { PermissionMode, PermissionModePrefs } from '../../ipc/types.ts';
import { BYPASS, MODES, modeLabel, modesOf } from '../../lib/modes.ts';
import { useOverlay } from '../../state/overlays';
import { getPrefsStore, usePrefs } from './store.ts';
import type { PrefsSection } from './types.ts';

/** A change that waits on the bypass confirm: where it goes, and what it says. */
interface Pending {
  where: string;
  apply(): void;
}

/**
 * Settings > Permissions: the mode new sessions start in, with overrides per folder and per
 * section. Patchroom passes it as Claude Code's own `--permission-mode`. Bypass needs a confirm.
 */
export function PermissionsSection({ sections = [] }: { sections?: PrefsSection[] }) {
  const prefs = usePrefs();
  const store = getPrefsStore();
  const modes = modesOf(prefs);
  const [pending, setPending] = useState<Pending | null>(null);
  const save = (next: PermissionModePrefs) => void store.update({ permissionModes: next });

  /** Apply a choice; bypass first asks. */
  const choose = (mode: string, where: string, apply: () => void) => {
    if (mode === BYPASS) setPending({ where, apply });
    else apply();
  };

  const setDefault = (mode: string) =>
    choose(mode, 'Every new session', () =>
      save({ ...modes, default: (mode || null) as PermissionMode | null }),
    );

  return (
    <div className="pf-section" data-testid="prefs-permissions">
      <h2>Permissions</h2>
      <p className="pf-hint">
        The permission mode a new session starts in. Patchroom launches Claude Code with its own
        --permission-mode flag. Switch a running session from the mode chip in the status bar, or
        with Shift+Tab in the composer.
      </p>

      <label className="pf pm-default" data-setting="permissions.default">
        <span>New sessions start in</span>
        <select
          data-testid="pm-default"
          value={modes.default ?? ''}
          onChange={(e) => setDefault(e.target.value)}
        >
          <option value="">Claude Code&#8217;s own default</option>
          {MODES.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      <p className="pf-hint" data-testid="pm-default-why">
        {modes.default
          ? `${modeLabel(modes.default)}: ${MODES.find((m) => m.id === modes.default)?.hint}.`
          : 'No flag: Claude Code starts in the mode its own settings choose.'}
      </p>

      {sections.length > 0 && (
        <>
          <h3 data-setting="permissions.scope">Per folder and section</h3>
          <p className="pf-hint">
            A section&#8217;s mode wins, then its folder&#8217;s, then the default above. It applies
            to sessions started from now on.
          </p>
          <div className="mb-scope" data-setting="permissions.scope">
            {sections.map((s) => {
              const map = s.folder ? modes.perFolder : modes.perSection;
              const key = s.folder ?? s.id;
              const put = (mode: string) => {
                const next = { ...map };
                if (mode) next[key] = mode as PermissionMode;
                else delete next[key];
                save(s.folder ? { ...modes, perFolder: next } : { ...modes, perSection: next });
              };
              return (
                <label key={s.id} className="mb-scope__row" data-pm-scope={s.id}>
                  <span className="mb-scope__name">
                    {s.name}
                    {s.folder ? <span className="mb-scope__kind"> folder</span> : null}
                  </span>
                  <select
                    aria-label={`Starting mode for ${s.name}`}
                    value={map[key] ?? ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      choose(v, `Every new session in ${s.name}`, () => put(v));
                    }}
                  >
                    <option value="">Use the default</option>
                    {MODES.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </label>
              );
            })}
          </div>
        </>
      )}

      {pending && (
        <BypassConfirm
          where={pending.where}
          onCancel={() => setPending(null)}
          onConfirm={() => {
            pending.apply();
            setPending(null);
          }}
        />
      )}
    </div>
  );
}

/** The confirm before bypass becomes a starting mode. Cancel is the default button. */
function BypassConfirm({
  where,
  onCancel,
  onConfirm,
}: {
  where: string;
  onCancel(): void;
  onConfirm(): void;
}) {
  useOverlay('bypass-confirm');
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dlg = ref.current;
    if (dlg && !dlg.open) dlg.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="restart pm-confirm"
      aria-labelledby="pm-confirm-title"
      aria-describedby="pm-confirm-risk"
      data-testid="pm-bypass-confirm"
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
    >
      <h2 id="pm-confirm-title">Start sessions in Bypass permissions?</h2>
      <p className="restart__lede" id="pm-confirm-risk">
        {where} would run every tool without asking: file edits, deletes, shell commands and network
        calls. Nothing stops a wrong or injected instruction.
      </p>
      <p className="restart__why">
        Claude Code recommends it only in a sandbox with no internet access, such as a container or
        VM you can throw away. Claude Code also asks you to accept it in the terminal the first
        time.
      </p>
      <div className="restart__foot">
        <button
          type="button"
          className="btn sec"
          autoFocus
          data-testid="pm-bypass-cancel"
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          className="btn pm-danger"
          data-testid="pm-bypass-ok"
          onClick={onConfirm}
        >
          Use Bypass permissions
        </button>
      </div>
    </dialog>
  );
}
