import { useId, useState } from 'react';
import type { PromptAnswer, SendAction, SendCard, SendDestination } from '../../ipc';
import { Markdown } from '../../lib/markdown';
import type { PromptState } from '../../state/chat';

/**
 * The send gate's card (Settings > Labs). An agent wants to post to Slack or Discord as the
 * person. Nothing goes out until they click Send; Send asks once more unless they chose "Don't
 * ask next time" for that destination. Edit changes the text first. Deny can say why.
 */
export interface SendAskProps {
  prompt: PromptState;
  onAnswer(answer: PromptAnswer): void;
  /** Remember "Don't ask next time" for this destination. */
  onDontAsk?(dest: SendDestination): void;
}

const PROVIDER: Record<SendDestination['provider'], string> = {
  slack: 'Slack',
  discord: 'Discord',
  other: 'a chat app',
};

const VERB: Record<SendAction, string> = {
  send: 'post in',
  reply: 'reply in a thread in',
  schedule: 'schedule a message in',
  react: 'add a reaction in',
  upload: 'share a file in',
  dm: 'send a direct message in',
  edit: 'edit a message in',
  delete: 'delete a message in',
  create: 'create a post in',
};

/** A Slack or Discord id, not a name a person typed. */
const looksLikeId = (s: string) => /^[A-Z][A-Z0-9]{6,}$/.test(s) || /^\d{6,}$/.test(s);

/** `#bots`, `@ana`, or the raw id, for the card and the confirm line. */
export function destinationLabel(d: SendDestination, action?: SendAction): string {
  const c = d.channel.trim();
  if (!c) return 'an unnamed channel';
  if (c.startsWith('#') || c.startsWith('@')) return c;
  if (action === 'dm') return looksLikeId(c) ? `user ${c}` : `@${c}`;
  return looksLikeId(c) ? `channel ${c}` : `#${c}`;
}

function Meta({ card }: { card: SendCard }) {
  const d = card.destination;
  const rows: [string, string][] = [];
  rows.push(['To', destinationLabel(d, card.action)]);
  if (d.workspace) rows.push([d.provider === 'discord' ? 'Server' : 'Workspace', d.workspace]);
  if (card.thread) rows.push(['Thread', card.thread]);
  if (card.when) rows.push(['When', card.when]);
  if (card.emoji) rows.push(['Reaction', card.emoji]);
  rows.push(['From', card.session.name || 'this session']);
  return (
    <dl className="send-meta">
      {rows.map(([k, v]) => (
        <div key={k} className="send-meta-row">
          <dt>{k}</dt>
          <dd title={v}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function doneText(p: PromptState): string | null {
  if (!p.resolved) return null;
  if (p.send?.auto) return 'Sent by your rule';
  if (p.resolved.by !== 'chat') return 'Not sent';
  if (p.answer?.kind === 'send')
    return p.answer.text !== undefined ? 'Sent with your edit' : 'Sent';
  if (p.answer?.kind === 'deny') return 'Not sent';
  return 'Answered';
}

type Stage = 'idle' | 'edit' | 'confirm' | 'deny';

export function SendAsk({ prompt, onAnswer, onDontAsk }: SendAskProps) {
  const card = prompt.send;
  const gid = useId();
  const pending = !prompt.resolved;
  const busy = prompt.sending === true;
  const [stage, setStage] = useState<Stage>('idle');
  const [draft, setDraft] = useState(card?.text ?? '');
  const [edited, setEdited] = useState(false);
  const [reason, setReason] = useState('');
  const [dontAsk, setDontAsk] = useState(false);
  if (!card) return null;
  const provider = PROVIDER[card.destination.provider];
  const dest = destinationLabel(card.destination, card.action);
  const done = doneText(prompt);
  const sentText =
    prompt.answer?.kind === 'send' && prompt.answer.text !== undefined
      ? prompt.answer.text
      : card.text;
  const shownText = pending && edited ? draft : sentText;
  const canEdit = !!card.textField && card.text !== undefined;

  const send = () => {
    if (dontAsk && onDontAsk) onDontAsk(card.destination);
    onAnswer(edited && draft !== card.text ? { kind: 'send', text: draft } : { kind: 'send' });
  };
  // Send always takes a click; the confirm step is skipped only when the person said so.
  const askToSend = () => (card.dontAsk ? send() : setStage('confirm'));

  return (
    <div
      className="ask send-ask"
      data-kind="send"
      data-state={pending ? 'pending' : 'resolved'}
      data-stage={pending ? stage : undefined}
      role="group"
      aria-label={`Claude wants to ${VERB[card.action]} ${provider}`}
    >
      <div className="ask-h">
        <span className="ask-title">
          Claude wants to {VERB[card.action]} {provider}
        </span>
        {done ? (
          <span className="ask-done" data-by={prompt.resolved?.by} role="status">
            {done}
          </span>
        ) : (
          <span className="needs-pill">Needs you</span>
        )}
      </div>
      <Meta card={card} />
      {pending && stage === 'edit' ? (
        <div className="send-edit">
          <label className="send-label" htmlFor={`${gid}-text`}>
            Message
          </label>
          <textarea
            id={`${gid}-text`}
            className="send-text"
            value={draft}
            rows={Math.min(10, Math.max(3, draft.split('\n').length + 1))}
            autoFocus
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
          />
        </div>
      ) : shownText !== undefined && shownText !== '' ? (
        <div className="send-msg" tabIndex={0} aria-label="Message">
          <Markdown text={shownText} />
        </div>
      ) : null}
      {card.attachments.length > 0 && (
        <ul className="send-files" aria-label="Attachments">
          {card.attachments.map((a, i) => (
            <li key={i} title={a}>
              {a}
            </li>
          ))}
        </ul>
      )}
      {prompt.error && (
        <div className="ask-err" role="alert">
          {prompt.error}
        </div>
      )}
      {!pending && card.auto && (
        <div className="ask-f" data-auto="true">
          <span className="hint">
            Sent without asking: your rule for{' '}
            {card.auto.scope === 'folder' ? 'this folder' : 'this session'} and {dest}. Change it in
            Settings &gt; Labs.
          </span>
        </div>
      )}
      {pending && stage === 'idle' && (
        <div className="ask-f">
          <span className="hint">Nothing goes out until you click Send.</span>
          <button
            type="button"
            className="btn sec"
            disabled={busy}
            onClick={() => setStage('deny')}
          >
            Deny
          </button>
          {canEdit && (
            <button
              type="button"
              className="btn sec"
              disabled={busy}
              onClick={() => {
                setDraft(edited ? draft : (card.text ?? ''));
                setStage('edit');
              }}
            >
              Edit
            </button>
          )}
          <button type="button" className="btn pri" disabled={busy} onClick={askToSend}>
            Send
          </button>
        </div>
      )}
      {pending && stage === 'edit' && (
        <div className="ask-f">
          <span className="hint">Your text replaces Claude&apos;s.</span>
          <button
            type="button"
            className="btn sec"
            disabled={busy}
            onClick={() => {
              setEdited(false);
              setDraft(card.text ?? '');
              setStage('idle');
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn pri"
            disabled={busy || draft.trim() === ''}
            onClick={() => {
              setEdited(true);
              if (card.dontAsk) {
                onAnswer(draft !== card.text ? { kind: 'send', text: draft } : { kind: 'send' });
              } else setStage('confirm');
            }}
          >
            Send
          </button>
        </div>
      )}
      {pending && stage === 'confirm' && (
        <div className="ask-f send-confirm">
          <span className="send-confirm-q">
            Send to {dest} in {provider} now?
          </span>
          <label className="chk send-dontask">
            <input
              type="checkbox"
              checked={dontAsk}
              disabled={busy}
              onChange={(e) => setDontAsk(e.target.checked)}
            />
            <span>Don&apos;t ask next time for {dest}</span>
          </label>
          <button
            type="button"
            className="btn sec"
            disabled={busy}
            onClick={() => setStage(edited ? 'edit' : 'idle')}
          >
            Back
          </button>
          <button type="button" className="btn pri" disabled={busy} autoFocus onClick={send}>
            Yes, send
          </button>
        </div>
      )}
      {pending && stage === 'deny' && (
        <div className="ask-f send-deny">
          <input
            type="text"
            className="send-reason"
            value={reason}
            autoFocus
            disabled={busy}
            placeholder="Tell Claude why (optional)"
            aria-label="Reason for Claude (optional)"
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter')
                onAnswer({ kind: 'deny', message: reason.trim() || undefined });
            }}
          />
          <button
            type="button"
            className="btn sec"
            disabled={busy}
            onClick={() => setStage('idle')}
          >
            Back
          </button>
          <button
            type="button"
            className="btn pri"
            disabled={busy}
            onClick={() => onAnswer({ kind: 'deny', message: reason.trim() || undefined })}
          >
            Don&apos;t send
          </button>
        </div>
      )}
    </div>
  );
}
