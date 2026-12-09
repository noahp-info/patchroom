import { useEffect, useId, useState } from 'react';
import type {
  MessagingPrefs,
  MessagingScan,
  SendAllowRule,
  SendDestination,
} from '../../ipc/types.ts';
import { destinationLabel } from '../chat/SendAsk.tsx';
import { getPrefsStore, usePrefs } from './store.ts';
import type { PrefsDm } from './types.ts';

const OFF: MessagingPrefs = {
  gate: false,
  extraTools: [],
  offDefaults: [],
  allow: [],
  dontAsk: [],
};

const APP: Record<SendDestination['provider'], string> = {
  slack: 'Slack',
  discord: 'Discord',
  other: 'Other',
};

const SOURCE: Record<string, string> = {
  user: 'your user settings',
  project: "a project's .mcp.json",
  local: 'your settings for one project',
  plugin: 'a plugin',
};

/** Same pattern rule as the backend: `mcp__` first, then letters, digits, `_ - . *`. */
const validPattern = (p: string) => /^mcp__[A-Za-z0-9_.*-]+$/.test(p) && p.length <= 160;

/**
 * Settings > Labs: features that are off until turned on. First: the agent send gate. When on,
 * every Slack or Discord send from an agent waits for a card in chat (owner decisions R4, R5,
 * R8). Only rules made here skip the card.
 */
export function LabsSection({ dms }: { dms: PrefsDm[] }) {
  const prefs = usePrefs();
  const store = getPrefsStore();
  const cur = prefs.messaging ?? OFF;
  const put = (patch: Partial<MessagingPrefs>) =>
    void store.update({ messaging: { ...cur, ...patch } });
  const [scan, setScan] = useState<MessagingScan | null>(null);
  const on = cur.gate;

  useEffect(() => {
    if (!on) return;
    let live = true;
    void (store.api.messagingDetect?.() ?? Promise.resolve({ servers: [], defaults: [] }))
      .then((s) => live && setScan(s))
      .catch(() => live && setScan({ servers: [], defaults: [] }));
    return () => {
      live = false;
    };
  }, [on, store]);

  return (
    <div className="pf-section" data-testid="prefs-labs">
      <h2>Labs</h2>
      <p className="pf-hint">Early features. Each one stays off until you turn it on.</p>

      <h3>Agent send gate</h3>
      <label className="chk" data-setting="labs.sendgate">
        <input
          type="checkbox"
          data-testid="labs-sendgate"
          checked={on}
          onChange={(e) => put({ gate: e.target.checked })}
        />
        <span>Ask before agents send to Slack or Discord</span>
      </label>
      <p className="pf-hint">
        Claude drafts. A message, reply, reaction or file goes to Slack or Discord only after you
        click Send on its card in chat. Starts with the next session you open or resume.
      </p>

      {on && (
        <>
          <Servers scan={scan} />
          <Tools cur={cur} defaults={scan?.defaults ?? []} put={put} />
          <Allowlist cur={cur} dms={dms} put={put} />
          <DontAsk cur={cur} put={put} />
        </>
      )}
    </div>
  );
}

function Servers({ scan }: { scan: MessagingScan | null }) {
  return (
    <>
      <h3 data-setting="labs.servers">Found in your Claude Code settings</h3>
      {scan === null ? (
        <p className="pf-hint" role="status">
          Looking…
        </p>
      ) : scan.servers.length === 0 ? (
        <p className="pf-empty" data-testid="labs-servers-empty">
          No Slack or Discord server or plugin found. If you add one later, its send tools wait for
          a card too.
        </p>
      ) : (
        <ul className="lab-list" data-testid="labs-servers">
          {scan.servers.map((s) => (
            <li key={`${s.source}:${s.prefix}`} className="lab-row">
              <div className="lab-row__name">
                {APP[s.provider]}: <code>{s.name}</code>
                <span className="lab-row__meta"> from {SOURCE[s.source] ?? s.source}</span>
              </div>
              <div className="lab-row__tools" title={s.gated.join('\n')}>
                {s.gated.length} send tools gated, such as <code>{s.gated[0]}</code>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="pf-hint">Read only: Patchroom never changes these files.</p>
    </>
  );
}

function Tools({
  cur,
  defaults,
  put,
}: {
  cur: MessagingPrefs;
  defaults: string[];
  put(p: Partial<MessagingPrefs>): void;
}) {
  const [draft, setDraft] = useState('');
  const [open, setOpen] = useState(false);
  const fid = useId();
  const add = () => {
    const p = draft.trim();
    if (!validPattern(p) || cur.extraTools.includes(p)) return;
    put({ extraTools: [...cur.extraTools, p] });
    setDraft('');
  };
  const bad = draft.trim() !== '' && !validPattern(draft.trim());
  const kept = defaults.filter((d) => !cur.offDefaults.includes(d)).length;
  return (
    <>
      <h3 data-setting="labs.tools">Gated tools</h3>
      <p className="pf-hint">
        Read tools, such as search and read channel, always run. {kept} of {defaults.length} known
        send tools are gated.
      </p>
      <details className="lab-details" onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>Known send tools</summary>
        {/* Rendered only while open: closed content keeps layout boxes the QA checks would see. */}
        {open && (
          <ul className="lab-list lab-list--tight">
            {defaults.map((d) => (
              <li key={d}>
                <label className="chk">
                  <input
                    type="checkbox"
                    checked={!cur.offDefaults.includes(d)}
                    onChange={(e) =>
                      put({
                        offDefaults: e.target.checked
                          ? cur.offDefaults.filter((x) => x !== d)
                          : [...cur.offDefaults, d],
                      })
                    }
                  />
                  <code>{d}</code>
                </label>
              </li>
            ))}
          </ul>
        )}
      </details>
      {cur.extraTools.length > 0 && (
        <ul className="lab-list" data-testid="labs-extra">
          {cur.extraTools.map((t) => (
            <li key={t} className="lab-row lab-row--line">
              <code className="lab-row__grow">{t}</code>
              <button
                type="button"
                className="btn quiet"
                onClick={() => put({ extraTools: cur.extraTools.filter((x) => x !== t) })}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="pf-row">
        <label className="pf" htmlFor={fid}>
          Add a tool
          <input
            id={fid}
            data-testid="labs-tool-field"
            value={draft}
            placeholder="mcp__teams__post_message"
            spellCheck={false}
            aria-invalid={bad}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && add()}
          />
        </label>
        <button
          type="button"
          className="btn sec"
          disabled={!validPattern(draft.trim())}
          onClick={add}
        >
          Add tool
        </button>
      </div>
      <p className={bad ? 'pf-err' : 'pf-hint'} role={bad ? 'alert' : undefined}>
        A tool name starts with mcp__. Use * for any run of characters.
      </p>
    </>
  );
}

function ruleText(r: SendAllowRule, dms: PrefsDm[]): string {
  const who =
    r.scope === 'folder'
      ? `Sessions in ${r.target}`
      : (dms.find((d) => d.id === r.target)?.name ?? r.label ?? 'A closed session');
  const where = `${destinationLabel(r.destination)} in ${APP[r.destination.provider]}`;
  return `${who} → ${where}${r.destination.workspace ? ` (${r.destination.workspace})` : ''}`;
}

function Allowlist({
  cur,
  dms,
  put,
}: {
  cur: MessagingPrefs;
  dms: PrefsDm[];
  put(p: Partial<MessagingPrefs>): void;
}) {
  const [scope, setScope] = useState<'session' | 'folder'>('session');
  const [session, setSession] = useState('');
  const [folder, setFolder] = useState('');
  const [provider, setProvider] = useState<'slack' | 'discord'>('slack');
  const [channel, setChannel] = useState('');
  const [workspace, setWorkspace] = useState('');
  const gid = useId();
  const target = scope === 'session' ? session || dms[0]?.id || '' : folder.trim();
  const ready =
    target !== '' && channel.trim() !== '' && (scope === 'session' || target.startsWith('/'));
  const add = () => {
    if (!ready) return;
    const rule: SendAllowRule = {
      scope,
      target,
      label: scope === 'session' ? dms.find((d) => d.id === target)?.name : undefined,
      destination: {
        provider,
        channel: channel.trim(),
        ...(workspace.trim() ? { workspace: workspace.trim() } : {}),
      },
    };
    put({ allow: [...cur.allow, rule] });
    setChannel('');
    setWorkspace('');
  };
  return (
    <>
      <h3 data-setting="labs.allow">Send without asking</h3>
      <p className="pf-hint">
        Nothing is on this list until you add it. A rule lets one session, or every session in a
        folder, post to one channel with no card. Each message it sends still shows in chat.
      </p>
      {cur.allow.length > 0 && (
        <ul className="lab-list" data-testid="labs-allow">
          {cur.allow.map((r, i) => (
            <li key={i} className="lab-row lab-row--line">
              <span className="lab-row__grow">{ruleText(r, dms)}</span>
              <button
                type="button"
                className="btn quiet"
                onClick={() => put({ allow: cur.allow.filter((_, j) => j !== i) })}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="pf-row lab-form">
        <div className="pf">
          From
          <div className="pf-seg" role="radiogroup" aria-label="Rule covers">
            {(['session', 'folder'] as const).map((s) => (
              <label key={s} className="pf-seg__opt">
                <input
                  type="radio"
                  name={`${gid}-scope`}
                  checked={scope === s}
                  onChange={() => setScope(s)}
                />
                <span>{s === 'session' ? 'Session' : 'Folder'}</span>
              </label>
            ))}
          </div>
        </div>
        {scope === 'session' ? (
          <label className="pf">
            Session
            <select
              data-testid="labs-allow-session"
              value={target}
              onChange={(e) => setSession(e.target.value)}
            >
              {dms.length === 0 && <option value="">No sessions open</option>}
              {dms.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label className="pf">
            Folder
            <input
              data-testid="labs-allow-folder"
              value={folder}
              placeholder="/Users/alex/project"
              spellCheck={false}
              onChange={(e) => setFolder(e.target.value)}
            />
          </label>
        )}
        <label className="pf">
          App
          <select
            value={provider}
            onChange={(e) => setProvider(e.target.value as 'slack' | 'discord')}
          >
            <option value="slack">Slack</option>
            <option value="discord">Discord</option>
          </select>
        </label>
        <label className="pf">
          Channel
          <input
            data-testid="labs-allow-channel"
            value={channel}
            placeholder="#bots or C0123ABC"
            spellCheck={false}
            onChange={(e) => setChannel(e.target.value)}
          />
        </label>
        <label className="pf">
          {provider === 'discord' ? 'Server (optional)' : 'Workspace (optional)'}
          <input
            value={workspace}
            spellCheck={false}
            onChange={(e) => setWorkspace(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="btn sec"
          data-testid="labs-allow-add"
          disabled={!ready}
          onClick={add}
        >
          Add rule
        </button>
      </div>
      <p className="pf-hint">
        The channel must match what Claude passes: a name such as #bots, or an id such as C0123ABC.
      </p>
    </>
  );
}

function DontAsk({ cur, put }: { cur: MessagingPrefs; put(p: Partial<MessagingPrefs>): void }) {
  return (
    <>
      <h3 data-setting="labs.dontask">Skip the confirm step</h3>
      <p className="pf-hint">
        Send still takes one click on the card. These places skip the second question. Add one with
        Don&#8217;t ask next time on a card.
      </p>
      {cur.dontAsk.length === 0 ? (
        <p className="pf-hint" data-testid="labs-dontask-empty">
          None yet.
        </p>
      ) : (
        <ul className="lab-list" data-testid="labs-dontask">
          {cur.dontAsk.map((d, i) => (
            <li key={i} className="lab-row lab-row--line">
              <span className="lab-row__grow">
                {destinationLabel(d)} in {APP[d.provider]}
                {d.workspace ? ` (${d.workspace})` : ''}
              </span>
              <button
                type="button"
                className="btn quiet"
                onClick={() => put({ dontAsk: cur.dontAsk.filter((_, j) => j !== i) })}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
