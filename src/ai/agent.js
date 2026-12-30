// A chat with the AI model that can use tools, like RelayDock's agent: read-only tools run straight away, changes wait
// for an approval card unless the tool says otherwise, destructive ones always ask (a second tap in the page), blocked
// ones are refused. Runs in the background; the page reads the thread (GET) to follow it. Used by the technician and
// the sales assistant, each with its own tools and instructions.
import { all, get, run, currentWorkspace, inWorkspace } from '../db.js';
import { chat } from './llm.js';

const MAX_STEPS = 14;
const kinds = new Map();   // kind → { system(), tools: [{ name, description, input_schema, classify(input), run(input, ctx) }] }
export function defineAgent(kind, spec) { kinds.set(kind, spec); }

const parse = (s, d = null) => { try { return JSON.parse(s); } catch { return d; } };
const toolsOf = (kind) => kinds.get(kind).tools;

/** The thread for this kind (and user for the assistant), made if missing. fresh: start a new one. */
export function threadFor(kind, userId = null, { fresh = false } = {}) {
  const t = !fresh && get('SELECT * FROM ai_threads WHERE kind = ? AND COALESCE(user_id, 0) = ? ORDER BY id DESC LIMIT 1', kind, userId || 0);
  if (t) return t;
  const id = Number(run('INSERT INTO ai_threads (kind, user_id) VALUES (?, ?)', kind, userId || null).lastInsertRowid);
  return get('SELECT * FROM ai_threads WHERE id = ?', id);
}

/** The thread for the page: messages (text and tool cards) and actions waiting for a decision. */
export function threadView(threadId) {
  const t = get('SELECT * FROM ai_threads WHERE id = ?', threadId);
  if (!t) return null;
  const actions = all('SELECT * FROM ai_actions WHERE thread_id = ? ORDER BY id', threadId);
  const byUse = new Map(actions.map((a) => [a.tool_use_id, a]));
  const items = [];
  for (const m of all('SELECT * FROM ai_messages WHERE thread_id = ? ORDER BY id', threadId)) {
    for (const b of parse(m.content, [])) {
      if (b.type === 'text' && b.text?.trim() && !m.hidden) items.push({ type: 'text', role: m.role, text: b.text, at: m.created_at });
      if (b.type === 'tool_use') {
        const a = byUse.get(b.id);
        items.push({ type: 'action', id: a?.id, name: b.name, input: b.input, risk: a?.risk, reason: a?.reason, status: a?.status || 'done',
          result: a?.result ? String(a.result).slice(0, 6000) : null, note: a?.note, decided_by: a?.decided_by });
      }
    }
  }
  return { id: t.id, kind: t.kind, status: t.status, error: t.error, items, waiting: actions.filter((a) => a.status === 'pending').length };
}

function addMessage(threadId, role, content, hidden = 0) {
  return Number(run('INSERT INTO ai_messages (thread_id, role, content, hidden) VALUES (?, ?, ?, ?)', threadId, role, JSON.stringify(content), hidden).lastInsertRowid);
}
const setStatus = (id, status, error = null) => run("UPDATE ai_threads SET status = ?, error = ?, updated_at = datetime('now') WHERE id = ?", status, error, id);

/** The model's view of the thread: every message, as stored. */
function history(threadId) {
  return all('SELECT role, content FROM ai_messages WHERE thread_id = ? ORDER BY id', threadId).map((m) => ({ role: m.role, content: parse(m.content, []) }));
}

async function runTool(kind, a, ctx) {
  const tool = toolsOf(kind).find((t) => t.name === a.name);
  try {
    const out = await tool.run(parse(a.input, {}), ctx);
    const text = typeof out === 'string' ? out : JSON.stringify(out, null, 1);
    run("UPDATE ai_actions SET status = 'done', result = ? WHERE id = ?", text.slice(0, 20000), a.id);
  } catch (e) {
    run("UPDATE ai_actions SET status = 'failed', result = ? WHERE id = ?", `Error: ${e.message}`, a.id);
  }
}

/** When every action of the last assistant message is decided, hand the results to the model. */
function resultsReady(threadId) {
  const last = get("SELECT id FROM ai_messages WHERE thread_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1", threadId);
  if (!last) return false;
  const acts = all('SELECT * FROM ai_actions WHERE message_id = ? ORDER BY id', last.id);
  if (!acts.length || acts.some((a) => a.status === 'pending')) return false;
  const already = get("SELECT id FROM ai_messages WHERE thread_id = ? AND id > ? AND role = 'user'", threadId, last.id);
  if (already) return false;
  addMessage(threadId, 'user', acts.map((a) => ({ type: 'tool_result', tool_use_id: a.tool_use_id,
    content: a.status === 'denied' ? `The admin declined this.${a.note ? ` Their note: ${a.note}` : ''}` : a.status === 'refused' ? `Refused: ${a.reason}` : String(a.result || '(no output)') })), 1);
  return true;
}

const running = new Set();
/** Runs the model until it answers without tools, or an action waits for a decision. In the background. */
export function startRun(threadId, ctx = {}) {
  const ws = currentWorkspace();
  const job = () => loop(threadId, ctx);
  const p = (ws ? inWorkspace(ws, job) : job()).catch(() => {});
  return ctx.wait ? p : undefined;
}

async function loop(threadId, ctx) {
  if (running.has(threadId)) return;
  running.add(threadId);
  const t = get('SELECT * FROM ai_threads WHERE id = ?', threadId);
  const spec = kinds.get(t.kind);
  setStatus(threadId, 'running');
  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const res = await chat({ system: spec.system(ctx), messages: history(threadId), tools: spec.tools.map(({ name, description, input_schema }) => ({ name, description, input_schema })), maxTokens: 2500 });
      const msgId = addMessage(threadId, 'assistant', res.content.length ? res.content : [{ type: 'text', text: '(no answer)' }]);
      if (!res.toolUses.length) { setStatus(threadId, 'idle'); return; }
      let waiting = false;
      for (const u of res.toolUses) {
        const tool = spec.tools.find((x) => x.name === u.name);
        const c = tool ? tool.classify(u.input, ctx) : { risk: 'blocked', reason: 'no such tool' };
        const status = c.risk === 'blocked' ? 'refused' : c.auto ? 'running' : 'pending';
        const id = Number(run('INSERT INTO ai_actions (thread_id, message_id, tool_use_id, name, input, risk, reason, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          threadId, msgId, u.id, u.name, JSON.stringify(u.input || {}), c.risk, c.reason || null, status).lastInsertRowid);
        if (status === 'running') await runTool(t.kind, get('SELECT * FROM ai_actions WHERE id = ?', id), ctx);
        if (status === 'pending') waiting = true;
      }
      if (waiting) { setStatus(threadId, 'waiting'); return; }
      resultsReady(threadId);
    }
    addMessage(threadId, 'assistant', [{ type: 'text', text: 'I stopped here to check in: tell me to carry on if you want more.' }]);
    setStatus(threadId, 'idle');
  } catch (e) {
    setStatus(threadId, 'error', e.message);
  } finally { running.delete(threadId); }
}

/** A new message from a person. Actions still waiting are declined (as in RelayDock). */
export function sendMessage(threadId, text, ctx = {}) {
  const t = get('SELECT * FROM ai_threads WHERE id = ?', threadId);
  if (!t) throw Object.assign(new Error('No such chat'), { status: 404 });
  if (t.status === 'running' || running.has(threadId)) throw Object.assign(new Error('Still working on the last message.'), { status: 409 });
  run("UPDATE ai_actions SET status = 'denied', note = 'You sent a new message instead.' WHERE thread_id = ? AND status = 'pending'", threadId);
  resultsReady(threadId);
  // The new text joins the tool results if those were just added, else it is its own message.
  const last = get('SELECT * FROM ai_messages WHERE thread_id = ? ORDER BY id DESC LIMIT 1', threadId);
  const text_ = String(text || '').trim().slice(0, 8000);
  if (!text_) throw Object.assign(new Error('Write a message'), { status: 400 });
  if (last && last.role === 'user') {
    const content = [...parse(last.content, []), { type: 'text', text: text_ }];
    run('UPDATE ai_messages SET content = ?, hidden = 0 WHERE id = ?', JSON.stringify(content), last.id);
  } else addMessage(threadId, 'user', [{ type: 'text', text: text_ }]);
  return startRun(threadId, ctx);
}

/** An admin's decision on a waiting action. approve: run it (a destructive one needs confirm: true). */
export async function decide(actionId, { approve, note = '', by = 'admin', confirm = false }, ctx = {}) {
  const a = get('SELECT * FROM ai_actions WHERE id = ?', actionId);
  if (!a || a.status !== 'pending') throw Object.assign(new Error('That action was already decided.'), { status: 409 });
  if (approve && a.risk === 'destructive' && !confirm) throw Object.assign(new Error('This one is destructive: confirm it once more.'), { status: 400 });
  const t = get('SELECT * FROM ai_threads WHERE id = ?', a.thread_id);
  if (approve) {
    run("UPDATE ai_actions SET status = 'running', decided_by = ? WHERE id = ?", by, a.id);
    await runTool(t.kind, get('SELECT * FROM ai_actions WHERE id = ?', a.id), ctx);
  } else {
    run("UPDATE ai_actions SET status = 'denied', decided_by = ?, note = ? WHERE id = ?", by, String(note).slice(0, 500) || null, a.id);
  }
  if (resultsReady(a.thread_id)) return startRun(a.thread_id, ctx);
  return undefined;
}

/** Starts a chat over (the old one is kept in the database). */
export function resetThread(kind, userId = null) {
  return threadFor(kind, userId, { fresh: true });
}
