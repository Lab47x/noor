import { useEffect, useRef, useState } from 'react';
import { useWs } from '../App';
import { AgentAvatar, ErrorBox, Icon, Loading, StateIcon, UserAvatar, useToast } from '../components/ui';
import { invalidate, post, put, useApi } from '../lib/api';
import { rel } from '../lib/format';
import { Link, href } from '../lib/router';
import { uiState, type ThreadStatus } from '../../shared/domain';
import { timecode } from '../../shared/filmPlayback';
import type { ProjectDetail } from './Project';
import type { FilmSelection } from './FilmPlayer';
import type { ReviewTarget } from './Handovers';
import { ChatWork } from './ChatWork';
import '../styles/conversation.css';

interface Ref { id: string; ref: string; title: string; status: ThreadStatus }
interface ChatMsg {
  id: string; author_kind: 'user' | 'coordinator' | 'system'; body: string; memory_path: string | null; created_at: string;
  user_name: string | null; user_initials: string | null; user_color: string | null; pinned_at: string | null; threads: Ref[];
  handover_id: string | null;
}
interface Props { p: ProjectDetail; visible: boolean; onClose?(): void; selection?: FilmSelection; onReview?(target: ReviewTarget): void }
type Target = Pick<FilmSelection, 'frame' | 'fps' | 'shot' | 'reviewKey'>;
const labels: Record<string, string> = { claude_code: 'Claude Code', anthropic: 'Claude', chatgpt: 'ChatGPT', openai: 'OpenAI' };

export function ProjectChat({ p, selection, visible, onClose, onReview }: Props) {
  const { ws } = useWs();
  const toast = useToast();
  const path = '/api/projects/' + p.id;
  const { data, error } = useApi<ChatMsg[]>(visible ? path + '/messages' : null);
  const providers = useApi<{ providers: { capability: string; provider: string; model: string; stub: boolean }[] }>(visible ? '/api/providers' : null);
  const llm = providers.data?.providers.find(x => x.capability === 'llm' && !x.stub);
  const [text, setText] = useState('');
  const [sending, setSending] = useState('');
  const [showPins, setShowPins] = useState(false);
  const [scope, setScope] = useState<'project' | 'pin' | 'revision' | 'continuity'>(selection ? 'revision' : 'project');
  const [target, setTarget] = useState<Target>();
  const [reply, setReply] = useState<Ref>();
  const [opened, setOpened] = useState<string | null>();
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const pins = data?.filter(m => m.pinned_at) || [];
  const canEdit = p.role !== 'viewer';
  const id = selection ? 'film-chat-in' : 'chat-in';
  const scoped = selection && !reply && (scope === 'revision' || scope === 'continuity');
  const frame = scoped ? target || selection : undefined;
  const last = data?.at(-1);
  // Only standalone navigation commands are local. Preserve directions, frame notes and specialist replies verbatim.
  const reviewCommand = onReview && !reply && scope === 'project' &&
    text.trim().match(/^(?:(?:open|show|review|approve|reopen) (?:the |my )?(storyboard|prototype)(?: review)?|(?:show |open )?(?:stage reviews|handovers))[.!?]?$/i);
  const current = opened === undefined && last?.threads.length === 1 ? last.id + last.threads[0].id : opened;
  useEffect(() => {
    if (visible) box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [last?.id, visible, sending]);
  const warn = (e: unknown) => toast({ title: 'Unable to save', body: (e as Error).message, kind: 'error' });
  const pin = async (m: ChatMsg) => {
    try { await put(path + '/messages/' + m.id + '/pin', { pinned: !m.pinned_at }); invalidate(); }
    catch (e) { warn(e); }
  };
  function freeze() {
    if (!selection || !scoped) return;
    selection.pause();
    if (!target) setTarget({ frame: selection.frame, shot: selection.shot, fps: selection.fps, reviewKey: selection.reviewKey });
  }
  async function send(raw: string) {
    const body = raw.trim();
    if (!body || sending || selection?.preview) return;
    if (reviewCommand && body === text.trim()) {
      const stage = reviewCommand[1]?.toLowerCase();
      onReview?.(stage === 'storyboard' || stage === 'prototype' ? { stage } : {});
      setText('');
      return;
    }
    if (frame && selection) {
      selection.pause();
      if (frame.reviewKey !== selection.reviewKey) return warn(new Error('The cut changed. Select the frame again.'));
      if (selection.localEdit(body, frame.frame)) {
        setText(''); setTarget(undefined); return;
      }
    }
    setSending(body); setText('');
    try {
      if (frame) {
        await post(path + '/film-notes', { cut_key: frame.reviewKey, frame: frame.frame, body, assign: scope });
      } else {
        await post(path + '/messages', { body, thread_id: reply?.id, pin: scope === 'pin' && !reply ? true : undefined });
      }
      invalidate(); setOpened(undefined); setReply(undefined); setTarget(undefined);
      if (scope === 'pin') setScope(selection ? 'revision' : 'project');
    } catch (e) { setText(body); warn(e); }
    finally { setSending(''); }
  }
  const coord = <AgentAvatar abbrev="N" color="#e5a03c" name="Noor" />;
  return <aside className="chat noor-chat" aria-label="Project conversation">
    <div className="chat-h">{coord}<b>Noor</b>
      {llm ? <span className="dimmer" title={llm.model}>{labels[llm.provider] || llm.provider}</span> :
        <Link className="dimmer" to={href.page(ws.slug, 'settings')} title="Connect a writing model in Accounts">Offline mode</Link>}
      <span className="grow" />
      <button className="btn ghost sm" aria-expanded={showPins} onClick={() => setShowPins(!showPins)}><Icon name="brain" sm />Pinned · {pins.length}</button>
      {onClose && <button className="ib sm" aria-label="Hide conversation" onClick={onClose}><Icon name="x" sm /></button>}
    </div>
    {showPins && <div className="chat-pins">
      <p>Creative directions for future writing and image prompts. Pin only instructions you want sent to connected models.</p>
      {pins.map(m => <div key={m.id}>{m.body}{canEdit && <button className="btn ghost sm" onClick={() => pin(m)}>Unpin</button>}</div>)}
      {canEdit && <button className="btn sm" onClick={() => {
        setShowPins(false); setReply(undefined); setScope('pin'); setTarget(undefined); input.current?.focus();
      }}>Add direction</button>}
    </div>}
    <div className="chat-b" ref={box}>
      {error ? <ErrorBox error={error} /> : !data ? <Loading /> : !data.length &&
        <div className="chat-intro"><b>What would you like to make?</b><p>Describe your idea, ask for a script or pin a direction for the whole film.</p></div>}
      {data?.map(m => <div className="msg" key={m.id}>
        <span>{m.author_kind === 'user' ? <UserAvatar initials={m.user_initials} color={m.user_color} name={m.user_name} /> :
          m.author_kind === 'system' ? <Icon name="sliders-horizontal" sm /> : coord}</span>
        <div>
          <div className="hd"><b>{m.author_kind === 'user' ? m.user_name : m.author_kind === 'system' ? 'Project' : 'Noor'}</b><span>{rel(m.created_at)}</span>
            {m.author_kind === 'user' && canEdit && <button className="chat-pin" title="Use this direction for future writing and image prompts"
              aria-pressed={!!m.pinned_at} onClick={() => pin(m)}>{m.pinned_at ? 'Pinned' : 'Pin'}</button>}
          </div>
          <div className="tx">{m.body}</div>
          {m.handover_id && onReview && <button className="btn sm" onClick={() => onReview({ id: m.handover_id! })}>View saved review</button>}
          {m.threads.map(t => {
            const key = m.id + t.id;
            return <div key={key}>
              <button className="tref" aria-expanded={current === key} onClick={() => setOpened(current === key ? null : key)}>
                <StateIcon state={uiState(t.status)} /><span className="mono dimmer">{t.ref}</span>
                <span className="ttl" title={t.title}>{t.title}</span><span>{current === key ? '−' : '+'}</span>
              </button>
              {current === key && <ChatWork id={t.id} canEdit={canEdit} reply={() => {
                setReply(t); setTarget(undefined); if (scope === 'pin') setScope('project'); input.current?.focus();
              }} />}
            </div>;
          })}
          {m.memory_path && <Link className="tref" to={href.project(ws.slug, p.key, 'memory')}><Icon name="brain" sm />{m.memory_path}</Link>}
        </div>
      </div>)}
      {sending && <div className="msg"><span>{coord}</span><div><div className="tx">{sending}</div>
        <span className="typing" aria-label="Working"><i /><i /><i /></span></div></div>}
    </div>
    {canEdit && <div className="chat-f">
      {selection?.preview || <>
        <div className="chat-actions">
          {reply ? <button className="btn sm" onClick={() => setReply(undefined)}>Reply to {reply.ref} <Icon name="x" sm /></button> :
            <select className="chat-scope" aria-label="Message target" value={scope} onChange={e => {
              setScope(e.target.value as typeof scope); setTarget(undefined);
            }}>
              {selection && <><option value="revision">Frame note</option><option value="continuity">Check continuity</option></>}
              <option value="project">Project</option><option value="pin">Pin direction</option>
            </select>}
          {frame && <span className="mono">{frame.shot && 'Shot ' + frame.shot + ' · '}{timecode(frame.frame, frame.fps)}</span>}
          {frame && selection && target && frame.frame !== selection.frame && <button className="btn sm" onClick={() => setTarget(undefined)}>Use playhead</button>}
          {!reply && scope === 'project' && !text && <button className="chip btnish" onClick={() => send('What needs me right now?')}>What needs me?</button>}
          {onReview && !reply && scope === 'project' && !text && <button className="chip btnish" onClick={() => onReview({})}>Stage reviews</button>}
          {frame && frame.shot && !text && <button className="chip btnish" onClick={() => send('Hold this shot ½s longer')}>Hold this shot ½s longer</button>}
        </div>
        <form className="composer" onSubmit={e => { e.preventDefault(); void send(text); }}>
          <label className="sr" htmlFor={id}>Message Noor</label>
          <textarea ref={input} id={id} rows={2} value={text} disabled={!!sending} onFocus={freeze}
            placeholder={reply ? 'What should change?' : frame ? 'Change the timing or leave a note…' :
              scope === 'pin' ? 'Keep the reveal until the last shot…' : 'Direct your film or ask a question…'}
            onChange={e => { if (e.target.value) freeze(); else setTarget(undefined); setText(e.target.value); }}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(text); } }} />
          <div className="bar"><span className="dimmer">{reviewCommand ? 'Opens review · No credits' : reply || frame ? 'No generation on send' : scope === 'pin' ? 'For future model prompts' : llm ? 'Uses connected model' : 'Local routing'}</span>
            <span className="grow" /><button className="btn pri sm" type="submit" disabled={!text.trim() || !!sending}>
              <Icon name="arrow-up" sm />{scope === 'pin' && !reply ? 'Pin' : 'Send'}</button></div>
        </form>
      </>}
    </div>}
  </aside>;
}
