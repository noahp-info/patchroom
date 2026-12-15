import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';
import type {
  ChatItem,
  MarkInfo,
  PromptAnswer,
  SendDestination,
  SessionInfo,
  SubagentItem,
} from '../../ipc';
import { emojiName } from '../../lib/emoji';
import { itemText } from '../../lib/itemText';
import { buildRows, queuedRows } from '../../lib/rows';
import {
  inTerminalDialog,
  type AppStore,
  type ModeSwitch,
  type ModelSwitch,
} from '../../state/store';
import type { ModelCatalog } from '../../ipc';
import { hintPlace, type HintId } from '../../lib/hints';
import { Hint } from '../Hint';
import { ChatContext } from './ChatContext';
import { ChatLog, type ScrollState } from './ChatLog';
import { Composer } from './Composer';
import { dictationPrefs } from '../../lib/dictation';
import { getDictation } from '../../state/dictation';
import { Floating } from '../Floating';
import { Icon } from '../Icon';
import { MarkList } from '../MarkList';
import type { Decor, RowActions } from './RowView';
import { MirrorBanner, TerminalWaitBanner, mirrorWhere } from './Banners';
import { StatusStrip } from './StatusStrip';
import { WorkingRow } from './WorkingRow';
import { copyText } from '../../lib/clipboard';
import { clearComments, paintComments } from '../../lib/commentHighlight';
import { ThreadPane } from './ThreadPane';
import { chatOverride, chatOverrideVars } from '../../theme/typeface';

export interface ChatViewProps {
  store: AppStore;
  session: SessionInfo;
  /** Chat is the visible view. Hidden, it stays mounted so scroll and drafts survive. */
  visible: boolean;
  /** Where the chat tools (find, pins, reactions) render: a slot in the conversation header. */
  toolSlot?: HTMLElement | null;
  unread: number;
  thread: ReturnType<AppStore['getSnapshot']>['thread'];
  /** The global prefs, for the status strip layout. */
  prefs: ReturnType<AppStore['getSnapshot']>['prefs'];
  /** Every pin, saved item and reaction; this view reads the ones for its DM. */
  marks: MarkInfo[];
  /** The first-time hint on screen; this view shows the ones placed by the strip or the log. */
  hint?: HintId | null;
  hintVars?: Record<string, string> | null;
  /** A model switch in progress for this DM. */
  modelSwitch?: ModelSwitch;
  /** A permission mode switch in progress for this DM. */
  modeSwitch?: ModeSwitch;
  catalog?: ModelCatalog;
}

/** Hands back the previous object while a row's decoration is unchanged, so memoized rows hold. */
class DecorCache {
  private readonly map = new Map<string, { sig: string; decor: Decor }>();
  reuse(key: string, d: Decor): Decor {
    const sig = JSON.stringify(d);
    const have = this.map.get(key);
    if (have && have.sig === sig) return have.decor;
    this.map.set(key, { sig, decor: d });
    return d;
  }
}

function ChatBar({
  store,
  session,
  pins,
  reactions,
  filter,
  onFilter,
}: {
  store: AppStore;
  session: SessionInfo;
  pins: MarkInfo[];
  reactions: Map<string, number>;
  filter: string | null;
  onFilter(emoji: string | null): void;
}) {
  const [open, setOpen] = useState<null | { kind: 'pins' | 'react'; rect: DOMRect }>(null);
  return (
    <div className="chatbar" role="toolbar" aria-label="Conversation tools">
      <button
        type="button"
        className="chatbar__btn"
        onClick={() => store.setPanel('search', 'dm')}
        title={'Find in this session (\u2318F)'}
      >
        <Icon name="search" />
        <span className="sr-only">Find in this session</span>
      </button>
      <button
        type="button"
        className="chatbar__btn"
        aria-haspopup="dialog"
        aria-expanded={open?.kind === 'pins'}
        title="Pins in this session"
        data-testid="pins-btn"
        onClick={(e) => setOpen({ kind: 'pins', rect: e.currentTarget.getBoundingClientRect() })}
      >
        <Icon name="pin" />
        <span className="sr-only">Pins</span>
        {pins.length > 0 && <span className="ct">{pins.length}</span>}
      </button>
      {/* No reactions yet: nothing to filter, so the button waits until there is. */}
      {(reactions.size > 0 || filter !== null) && (
        <button
          type="button"
          className="chatbar__btn"
          aria-haspopup="dialog"
          aria-expanded={open?.kind === 'react'}
          aria-pressed={filter !== null}
          title="Show messages with a reaction"
          data-testid="reaction-filter-btn"
          onClick={(e) => setOpen({ kind: 'react', rect: e.currentTarget.getBoundingClientRect() })}
        >
          <Icon name="smile" />
          <span className="sr-only">Reactions</span>
        </button>
      )}
      {filter && (
        <span className="chatbar__filter" data-testid="reaction-filter-on">
          Showing <b>:{emojiName(filter)}:</b> {filter}
          <button type="button" onClick={() => onFilter(null)} aria-label="Clear reaction filter">
            <Icon name="x" />
          </button>
        </span>
      )}
      {open?.kind === 'pins' && (
        <Floating
          anchor={open.rect}
          label={`Pins in ${session.name}`}
          onClose={() => setOpen(null)}
          className="pop"
        >
          <h3 className="pop__h">Pins in {session.name}</h3>
          <MarkList
            marks={pins}
            sessions={[session]}
            store={store}
            showDm={false}
            empty="No pins yet. Hover a message and choose Pin."
            onJump={() => setOpen(null)}
            testId="pins-list"
          />
        </Floating>
      )}
      {open?.kind === 'react' && (
        <Floating
          anchor={open.rect}
          label="Filter by reaction"
          onClose={() => setOpen(null)}
          className="pop"
          role="menu"
        >
          <h3 className="pop__h">Show messages with</h3>
          <div className="pop__list">
            {[...reactions].map(([e, n]) => (
              <button
                key={e}
                type="button"
                role="menuitemradio"
                aria-checked={filter === e}
                className="ctxmenu__item"
                data-emoji={e}
                onClick={() => {
                  onFilter(e);
                  setOpen(null);
                }}
              >
                <span aria-hidden="true">{e}</span> :{emojiName(e)}: <span className="ct">{n}</span>
              </button>
            ))}
            {filter && (
              <button
                type="button"
                role="menuitem"
                className="ctxmenu__item sep"
                onClick={() => {
                  onFilter(null);
                  setOpen(null);
                }}
              >
                Show all messages
              </button>
            )}
          </div>
        </Floating>
      )}
    </div>
  );
}

/** The chat for one DM: log, composer and status strip, plus the subagent thread pane. */
export function ChatView({
  store,
  session,
  visible,
  unread,
  thread,
  prefs,
  marks,
  toolSlot = null,
  hint = null,
  hintVars = null,
  modelSwitch,
  modeSwitch,
  catalog,
}: ChatViewProps) {
  const id = session.id;
  const model = store.chat(id);
  const snap = useSyncExternalStore(model.subscribe, model.getSnapshot);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const root = useRef<HTMLDivElement>(null);

  // Highlight-to-comment: the quoted words stay marked while their line waits, and the one
  // being edited stays in view. Rows mount and unmount as the log scrolls, so repaint on change.
  const revealed = useRef<string | null>(null);
  useEffect(() => {
    const el = root.current;
    if (!visible || !el) return;
    const { comments, activeComment } = snap;
    if (comments.length === 0) {
      clearComments();
      revealed.current = null;
      return;
    }
    const paint = () => {
      const active = paintComments(el, comments, activeComment);
      if (!active || revealed.current === activeComment) return;
      const scroller = el.querySelector<HTMLElement>('.vlog');
      if (!scroller) return;
      const r = active.getBoundingClientRect();
      const box = scroller.getBoundingClientRect();
      revealed.current = activeComment;
      if (r.top >= box.top + 8 && r.bottom <= box.bottom - 8) return;
      scroller.scrollTop += r.top - box.top - box.height / 3;
    };
    paint();
    if (!activeComment) revealed.current = null;
    const mo = new MutationObserver(paint);
    mo.observe(el.querySelector('.vlog') ?? el, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [visible, snap]);

  useEffect(() => {
    void model.ensureLoaded();
    void model.loadDraft();
    // Leaving the DM writes any draft still waiting on its debounce.
    return () => store.flushDraft(id);
  }, [model, store, id]);

  // On screen means read. Needs-you is never touched here.
  useEffect(() => {
    if (unread > 0 && visible && document.visibilityState === 'visible') store.markRead(id);
  }, [store, id, unread, visible]);

  // Opening the chat puts the cursor in the composer.
  useEffect(() => {
    if (!visible) return;
    const ta = root.current?.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]');
    const active = document.activeElement;
    if (ta && !ta.disabled && (!active || active === document.body || active.closest('.term')))
      ta.focus();
  }, [visible, id]);

  const mine = useMemo(() => marks.filter((m) => m.conversationId === id), [marks, id]);
  const pins = useMemo(() => mine.filter((m) => m.kind === 'pin'), [mine]);
  const reactionCounts = useMemo(() => {
    const out = new Map<string, number>();
    for (const m of mine)
      if (m.kind === 'reaction' && m.emoji) out.set(m.emoji, (out.get(m.emoji) ?? 0) + 1);
    return out;
  }, [mine]);

  const filter = snap.reactionFilter;
  const rows = useMemo(() => {
    // Queued messages sit below the live turn until their transcript entry replaces them.
    if (!filter) return [...buildRows(snap.items, snap.prompts), ...queuedRows(snap.queued)];
    const keep = new Set(
      mine.filter((m) => m.kind === 'reaction' && m.emoji === filter).map((m) => m.itemKey),
    );
    return buildRows(
      snap.items.filter((it: ChatItem) => keep.has(it.key)),
      [],
    );
  }, [snap.items, snap.prompts, snap.queued, filter, mine]);

  // Row decorations keep their identity while unchanged, so memoized rows do not repaint.
  const [decorCache] = useState(() => new DecorCache());
  const decor = useMemo(() => {
    const by = new Map<string, MarkInfo[]>();
    for (const m of mine) by.set(m.itemKey, [...(by.get(m.itemKey) ?? []), m]);
    if (snap.hit && !by.has(snap.hit)) by.set(snap.hit, []);
    const commented = new Set(snap.comments.map((c) => c.key).filter((k): k is string => !!k));
    for (const k of commented) if (!by.has(k)) by.set(k, []);
    const out: Record<string, Decor> = {};
    for (const [key, list] of by) {
      const d: Decor = {
        hit: key === snap.hit,
        commented: commented.has(key),
        pinned: list.some((m) => m.kind === 'pin'),
        saved: list.some((m) => m.kind === 'saved'),
        reactions: list.filter((m) => m.kind === 'reaction' && m.emoji).map((m) => m.emoji!),
      };
      out[key] = decorCache.reuse(key, d);
    }
    return out;
  }, [mine, snap.hit, snap.comments, decorCache]);
  const pending = snap.prompts.filter((p) => !p.resolved).length;

  const actions = useMemo<RowActions>(
    () => ({
      store,
      sessionId: id,
      toggle: (key) => {
        model.toggleExpanded(key);
        bump();
      },
      openThread: (item: SubagentItem) =>
        store.openThread({ sessionId: id, toolUseId: item.toolUseId, title: item.description }),
      showTerminal: () => store.setView(id, 'terminal'),
      handoff: (promptId: string) => {
        void model.handoff(promptId);
        store.setView(id, 'terminal');
      },
      answer: (promptId: string, answer: PromptAnswer) => void model.answer(promptId, answer),
      dontAsk: (dest: SendDestination) => {
        const cur = store.getSnapshot().prefs?.messaging ?? {
          gate: false,
          extraTools: [],
          offDefaults: [],
          allow: [],
          dontAsk: [],
        };
        const same = (d: SendDestination) =>
          d.provider === dest.provider &&
          d.channel === dest.channel &&
          (d.workspace ?? null) === (dest.workspace ?? null);
        if (cur.dontAsk.some(same)) return;
        void store.setPrefs({ messaging: { ...cur, dontAsk: [...cur.dontAsk, dest] } });
      },
      toggleMark: (itemKey, kind, emoji) => void store.toggleMark(id, itemKey, kind, emoji),
      copy: (item: ChatItem) => copyText(itemText(item)),
    }),
    [store, id, model],
  );

  const lastScroll = useRef(0);
  const onScrollState = useCallback(
    (s: ScrollState) => {
      lastScroll.current = performance.now();
      model.setScroll(s);
    },
    [model],
  );
  const onLoadOlder = useCallback(() => void model.loadOlder(), [model]);
  // The first pause offers the hint once scrolling has settled, so it never costs a frame mid-scroll.
  const pauseTimer = useRef(0);
  const onPause = useCallback(() => {
    if (store.getSnapshot().prefs?.hints?.seen?.includes('scroll.paused')) return;
    window.clearTimeout(pauseTimer.current);
    const settle = () => {
      const quiet = performance.now() - lastScroll.current;
      if (quiet < 900) pauseTimer.current = window.setTimeout(settle, 900 - quiet);
      else store.showHint('scroll.paused');
    };
    pauseTimer.current = window.setTimeout(settle, 900);
  }, [store]);
  useEffect(() => () => window.clearTimeout(pauseTimer.current), []);
  // Settings: After I send a message. "Jump to latest" bumps `latest`; the log jumps and says
  // whether the view moved. The first jump that moved it offers the setting once.
  const [latest, setLatest] = useState(0);
  const [sendHintWaits, setSendHintWaits] = useState(false);
  const onSend = useCallback(
    async (text: string) => {
      const r = await store.sendText(id, text);
      const after = store.getSnapshot().prefs?.chat?.afterSend ?? 'latest';
      if ((r === 'sent' || r === 'queued') && after === 'latest') setLatest((n) => n + 1);
      return r;
    },
    [store, id],
  );
  const onLatest = useCallback(
    (moved: boolean) => {
      if (!moved) return;
      window.clearTimeout(pauseTimer.current);
      const s = store.getSnapshot();
      if (s.prefs?.hints?.seen?.includes('send.jump')) return;
      // "Auto-scroll paused" is no longer true once the send jumped: this hint takes its place.
      if (s.hint === 'scroll.paused') store.dismissHint();
      if (!store.showHint('send.jump')) setSendHintWaits(true);
    },
    [store],
  );
  // Another hint holds the one slot: show it when the slot frees. Subscribed only while waiting,
  // so the log's scroll path stays off the app store.
  useEffect(() => {
    if (!visible || !sendHintWaits) return;
    const tryShow = () => {
      if (store.getSnapshot().hint !== null) return;
      setSendHintWaits(false);
      store.showHint('send.jump');
    };
    const off = store.subscribe(tryShow);
    const t = window.setTimeout(tryShow, 0);
    return () => {
      off();
      window.clearTimeout(t);
    };
  }, [store, visible, sendHintWaits]);
  // The first send card ever: say where to make sends skip the card (Settings > Labs).
  // Another hint may hold the one slot: try again when it frees. Subscribed to the app store
  // only while a send card waits, so the log's scroll path stays off it.
  const sendCard = snap.prompts.some((p) => p.kind === 'send' && !p.resolved);
  const hintSub = useCallback(
    (fn: () => void) => (sendCard ? store.subscribe(fn) : () => undefined),
    [store, sendCard],
  );
  const hintFree = useSyncExternalStore(
    hintSub,
    () => sendCard && store.getSnapshot().hint === null,
  );
  useEffect(() => {
    if (visible && sendCard && hintFree) store.showHint('messaging.gate');
  }, [store, visible, sendCard, hintFree]);
  // The model chip's one-time hints: a newer model in the bundle, or a label for a new model.
  const chipModel = snap.statusline?.chips.modelId;
  useEffect(() => {
    if (visible && chipModel) store.noteChipModel(id, chipModel);
  }, [store, id, visible, chipModel, prefs]);
  const placed = (where: 'strip' | 'log') =>
    visible && hint && hintPlace(hint) === where ? (
      <div className="chat-hint-slot">
        <Hint store={store} id={hint} vars={hintVars} />
      </div>
    ) : null;
  const ended = session.status === 'exited';
  const mirrored = !!session.mirror;
  const dialog = !mirrored && inTerminalDialog(session);
  // Shift+Tab in the composer reaches Claude only when Claude is running here with no dialog up.
  const live = !ended && !mirrored && !dialog;

  const ctx = useMemo(() => ({ store, sessionId: id }), [store, id]);

  return (
    <ChatContext.Provider value={ctx}>
      <div
        ref={root}
        className={`chat${visible ? '' : ' chat--hidden'}`}
        // A section's or this session's own chat font (sidebar menu, Chat font...).
        style={chatOverrideVars(chatOverride(prefs?.fonts, id, session.sectionId)) as CSSProperties}
        data-testid="chat"
        aria-hidden={!visible}
        inert={!visible}
      >
        <div className="chat-main">
          {/* The tools live in the conversation header, in flow, so they never cover the log. */}
          {visible &&
            toolSlot &&
            createPortal(
              <ChatBar
                store={store}
                session={session}
                pins={pins}
                reactions={reactionCounts}
                filter={filter}
                onFilter={(e) => model.setReactionFilter(e)}
              />,
              toolSlot,
            )}
          {mirrored && (
            <MirrorBanner
              session={session}
              onArm={(on) => void store.takeoverWhenClosed(id, on)}
              onReveal={() => store.revealMirror(id)}
              onEnd={() => store.endMirror(id)}
            />
          )}
          {dialog && (
            <TerminalWaitBanner
              wait={session.terminalWait!}
              onShowTerminal={() =>
                store.openFallback(id, 'Answer it here. Esc or \u2318J returns to chat.')
              }
            />
          )}
          {snap.error && (
            <div className="banner" role="alert">
              <span>{snap.error}</span>
              <button type="button" onClick={() => void model.reload()}>
                Retry
              </button>
            </div>
          )}
          <ChatLog
            rows={rows}
            actions={actions}
            expanded={model.expanded}
            initial={model.scroll}
            onScrollState={onScrollState}
            hasMore={snap.hasMore}
            loading={snap.loading}
            onLoadOlder={onLoadOlder}
            label={`Conversation with ${session.name}`}
            waiting={pending}
            decor={decor}
            focus={snap.focus}
            onFocusDone={(n) => model.consumeFocus(n)}
            detached={snap.detached}
            onJumpLatest={() => model.reload()}
            autoScroll={prefs?.chat?.autoScroll ?? true}
            onPause={onPause}
            latest={latest}
            onLatest={onLatest}
            empty={
              <div className="logempty" data-testid="chat-empty">
                {snap.loaded ? (
                  <>
                    <b>No messages yet.</b>
                    {mirrored ? (
                      <span>
                        Nothing has been said in this session yet. It is read-only here. Messages
                        appear as they are sent from {mirrorWhere(session) || 'the other terminal'}.
                      </span>
                    ) : (
                      <span>
                        Say something below. <kbd>&#8984;J</kbd> shows the terminal.
                      </span>
                    )}
                  </>
                ) : (
                  <span>Loading the conversation</span>
                )}
              </div>
            }
          />
          {placed('log')}
          <WorkingRow session={session} />
          <div className="sr-only" role="status" aria-live="polite">
            {pending > 0
              ? `${pending} ${pending === 1 ? 'request needs' : 'requests need'} your answer`
              : ''}
          </div>
          <Composer
            model={model}
            name={session.name}
            busy={session.status === 'busy'}
            ended={ended}
            onResume={() => void store.resume(session)}
            readOnly={
              mirrored ? `Read-only: open in ${mirrorWhere(session) || 'another terminal'}` : null
            }
            blocked={dialog}
            notice={snap.notice}
            onShot={() => void store.startShot()}
            onRevealLink={(link, quote) => store.revealComment(link, quote)}
            onBlocked={() =>
              model.setNotice({
                kind: 'blocked',
                text: 'Claude is showing something in the terminal. Nothing was sent. Your message stays in the box.',
              })
            }
            onOpenTerminal={() =>
              store.openFallback(id, 'Answer it here. Esc or \u2318J returns to chat.')
            }
            onSend={onSend}
            onCycleMode={live ? () => store.cycleMode(id) : undefined}
            onStop={() => store.stopTurn(id)}
            onPasteImage={(f) => store.pasteImage(id, f)}
            dictation={{
              controller: getDictation(store.ipc),
              owner: id,
              prefs: dictationPrefs(prefs?.dictation),
              active: visible,
              onUsed: () => store.showHint('dictation.settings'),
            }}
            history={
              prefs?.chat?.upHistory === false
                ? undefined
                : {
                    entries: () => model.historyEntries(),
                    pullQueued: () => store.pullQueued(id),
                  }
            }
          />
          {placed('strip')}
          <StatusStrip
            store={store}
            sessionId={id}
            status={session.status}
            modelSwitch={modelSwitch}
            modeSwitch={modeSwitch}
            catalog={catalog}
            prefs={prefs}
            statusline={snap.statusline}
            cwd={session.cwd}
          />
        </div>
        {thread && thread.sessionId === id && (
          <ThreadPane
            key={thread.toolUseId}
            model={model}
            thread={thread}
            actions={actions}
            expanded={model.expanded}
            onClose={() => store.openThread(null)}
          />
        )}
      </div>
    </ChatContext.Provider>
  );
}
