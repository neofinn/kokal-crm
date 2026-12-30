// The sales bot: drafts answers to leads' replies, writes campaign emails, scores leads (hot / warm / cold / not
// interested) with a next step, and a chat assistant that knows the CRM (Assistant page). It uses the CRM's AI
// connection (src/ai/llm.js). It never sends or changes anything by itself: drafts are approved and sent by a person,
// and the assistant's changes wait for an approval card.
import { all, get, run, getSettings, tx } from '../db.js';
import { aiReady, ask, askJson } from './llm.js';
import { defineAgent } from './agent.js';
import { enqueue } from '../mail/queue.js';
import { htmlToText } from '../util.js';

const clip = (s, n) => String(s || '').replace(/[ \t]+\n/g, '\n').slice(0, n);
const pitch = () => clip(getSettings().ai_company_pitch, 1500) || '(not given: keep it general and ask for a short call)';
const companyName = () => getSettings().company_name || '';

function replyContext(inboundId) {
  const i = get('SELECT * FROM inbound WHERE id = ?', inboundId);
  if (!i) throw Object.assign(new Error('No such reply'), { status: 404 });
  const c = i.contact_id ? get('SELECT * FROM contacts WHERE id = ?', i.contact_id) : null;
  const co = c?.company_id ? get('SELECT * FROM companies WHERE id = ?', c.company_id) : null;
  const sent = i.message_id ? get('SELECT subject, body FROM messages WHERE id = ?', i.message_id) : null;
  return { i, c, co, sent, text: `Our company: ${companyName()}\nWhat we sell: ${pitch()}

The lead: ${[c?.first_name, c?.last_name].filter(Boolean).join(' ') || i.from_name || i.from_email}${c?.title ? `, ${c.title}` : ''}${co ? ` at ${co.name}` : ''}${co?.industry ? ` (${co.industry})` : ''}${c?.country ? `, ${c.country}` : ''}

Our email to them:
Subject: ${sent?.subject || ''}
${clip(htmlToText(sent?.body || ''), 2500)}

Their reply:
Subject: ${i.subject || ''}
${clip(i.body || i.snippet, 4000)}` };
}

/** A suggested answer to a lead's reply, kept until a person sends or drops it. */
export async function draftReply(inboundId) {
  const { text } = replyContext(inboundId);
  const d = await askJson(`You are a B2B sales rep writing a reply to a lead, for a person to check before sending.
Short (under 120 words), warm, specific to what they wrote, one clear next step (a call time, a quote, the right person). Plain text, no placeholders like [Name].
If they are not interested, thank them briefly and close politely. If they asked a question you can't answer from the facts given, say a colleague will confirm.
JSON: {"subject": "Re: ...", "body": "..."}`, text, 800);
  const body = clip(d.body, 4000).trim();
  if (!body) throw Object.assign(new Error('The AI model didn\'t write a draft. Try again.'), { status: 502 });
  run('INSERT INTO ai_drafts (inbound_id, subject, body) VALUES (?, ?, ?) ON CONFLICT(inbound_id) DO UPDATE SET subject = excluded.subject, body = excluded.body, created_at = datetime(\'now\')',
    inboundId, clip(d.subject, 200), body);
  return get('SELECT * FROM ai_drafts WHERE inbound_id = ?', inboundId);
}

export const SCORES = { hot: 'Hot', warm: 'Warm', cold: 'Cold', not_interested: 'Not interested' };
/** Reads a reply and marks how interested the lead is, why, and what to do next. */
export async function scoreReply(inboundId) {
  const { i, c, text } = replyContext(inboundId);
  const d = await askJson(`You qualify B2B sales leads from their reply. Score: "hot" (wants to talk, buy or get a quote now), "warm" (interested, later or with questions),
"cold" (vague, not now), "not_interested" (no, unsubscribe, wrong person with no referral). Reason: one short sentence. Next: one concrete next step for the sales rep.
JSON: {"score": "hot|warm|cold|not_interested", "reason": "...", "next": "..."}`, text, 400);
  const score = SCORES[d.score] ? d.score : 'cold';
  tx(() => {
    if (c) run("UPDATE contacts SET ai_score = ?, ai_reason = ?, ai_next = ?, ai_scored_at = datetime('now') WHERE id = ?", score, clip(d.reason, 300), clip(d.next, 300), c.id);
    run('UPDATE inbound SET ai_scored = 1 WHERE id = ?', i.id);
  });
  return { score, label: SCORES[score], reason: clip(d.reason, 300), next: clip(d.next, 300) };
}

/** Writes a campaign email (first email or a follow-up) from a short brief, with merge fields. */
export async function writeEmail({ brief, step = 0, tone = 'friendly', current = null }) {
  const steps = ['first email', '1st follow-up', '2nd follow-up', '3rd follow-up', '4th follow-up', 'final reminder'];
  const d = await askJson(`You write cold B2B outreach emails that get replies and stay out of spam: short (60-120 words), one idea, one clear question, no hype words,
no images or links unless asked, plain text paragraphs. Personalise with merge fields exactly like {{first_name|there}}, {{company|your team}}, {{title}}, {{city}}.
Follow-ups are sent as replies in the same thread: no new subject needed (repeat the original), refer back briefly, add one new reason to reply.
Our company: ${companyName()}. What we sell: ${pitch()}.
JSON: {"subject": "...", "body": "..."}`, `Write the ${steps[step] || 'first email'}. Tone: ${tone}.\nBrief: ${clip(brief, 2000)}${current ? `\n\nImprove this draft instead of starting over:\nSubject: ${clip(current.subject, 200)}\n${clip(current.body, 3000)}` : ''}`, 900);
  return { subject: clip(d.subject, 200), body: clip(d.body, 4000) };
}

/** Background: new replies get a score and a draft (setting ai_auto_score), a few per round. */
export async function salesRound(limit = 5) {
  if (!aiReady() || getSettings().ai_auto_score !== '1') return 0;
  const rows = all(`SELECT id FROM inbound WHERE classification = 'reply' AND ai_scored = 0 AND created_at > datetime('now', '-7 days') ORDER BY id LIMIT ?`, limit);
  let n = 0;
  for (const r of rows) {
    try {
      const s = await scoreReply(r.id);
      if (s.score !== 'not_interested' && !get('SELECT 1 FROM ai_drafts WHERE inbound_id = ?', r.id)) await draftReply(r.id);
      n++;
    } catch { run('UPDATE inbound SET ai_scored = 1 WHERE id = ?', r.id); }   // don't retry it every round
  }
  return n;
}

// ---- The assistant: a chat that knows the CRM.
const READ_SQL = /^\s*(select|with)\b/i;
const WRITE_WORDS = /\b(insert|update|delete|replace|drop|alter|create|attach|detach|pragma|vacuum|reindex)\b/i;
const ids = (x) => (Array.isArray(x) ? x : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 2000);

defineAgent('assistant', {
  system: () => `You are the sales assistant inside Kokal CRM, an outreach CRM. Our company: ${companyName()}. What we sell: ${pitch()}.
Answer questions about contacts, companies, campaigns, replies and results; find leads; suggest next steps; draft emails. Be brief: lists and numbers.
Read with tools freely. Changes (making lists, adding people to campaigns, editing contacts) wait for the user's approval: say what you will do first.
Database (SQLite, read-only through query_crm):
contacts(id, company_id, email, first_name, last_name, title, department, seniority, phone, city, country, status, ai_score, ai_reason, ai_next, last_contacted_at, created_at)
companies(id, name, domain, website, industry, city, country, timezone)
campaigns(id, name, template_id, created_at); templates(id, name, subject, body, followup_step)
messages(id, campaign_id, contact_id, account_id, kind, step, to_email, subject, status, label, sent_at, first_opened_at, open_count, click_count, replied_at)
  label: queued, sent, opened, clicked, opened_no_reply, ignored, replied, bounced, unsubscribed, auto_reply, out_of_office, left_company
inbound(id, contact_id, message_id, from_email, subject, classification, sentiment, snippet, body, needs_response, received_at, created_at)
lists(id, name); list_contacts(list_id, contact_id); email_checks(email, status, checked_at) status: valid, invalid, catch_all, unknown, pending
Times are UTC text 'YYYY-MM-DD HH:MM:SS'. Use LIMIT.`,
  tools: [
    { name: 'query_crm', description: 'Run one read-only SQL SELECT on the CRM database. Returns up to 200 rows.',
      input_schema: { type: 'object', properties: { sql: { type: 'string' } }, required: ['sql'] },
      classify: (i) => (READ_SQL.test(i.sql || '') && !WRITE_WORDS.test(i.sql || '') && !/;\s*\S/.test(i.sql || '') ? { risk: 'read', auto: true } : { risk: 'blocked', reason: 'only one read-only SELECT' }),
      run: (i) => { const rows = all(String(i.sql).replace(/;\s*$/, '')).slice(0, 200); return rows.length ? rows : 'No rows.'; } },
    { name: 'draft_reply', description: 'Write a suggested answer to a lead\'s reply (inbound id). It appears in the Inbox for the user to send.',
      input_schema: { type: 'object', properties: { inbound_id: { type: 'integer' } }, required: ['inbound_id'] },
      classify: () => ({ risk: 'read', auto: true }),
      run: async (i) => draftReply(Number(i.inbound_id)) },
    { name: 'score_lead', description: 'Score a lead from their reply (inbound id): hot, warm, cold or not interested, with a next step.',
      input_schema: { type: 'object', properties: { inbound_id: { type: 'integer' } }, required: ['inbound_id'] },
      classify: () => ({ risk: 'read', auto: true }),
      run: async (i) => scoreReply(Number(i.inbound_id)) },
    { name: 'write_email', description: 'Write a campaign email (step 0 = first email, 1-5 = follow-ups) from a brief.',
      input_schema: { type: 'object', properties: { brief: { type: 'string' }, step: { type: 'integer' }, tone: { type: 'string' } }, required: ['brief'] },
      classify: () => ({ risk: 'read', auto: true }),
      run: async (i) => writeEmail(i) },
    { name: 'create_list', description: 'Make a contact list from contact ids.',
      input_schema: { type: 'object', properties: { name: { type: 'string' }, contact_ids: { type: 'array', items: { type: 'integer' } } }, required: ['name', 'contact_ids'] },
      classify: (i) => ({ risk: 'write', reason: `make the list "${String(i.name || '').slice(0, 80)}" with ${ids(i.contact_ids).length} contacts` }),
      run: (i) => tx(() => {
        const id = Number(run('INSERT INTO lists (name) VALUES (?)', String(i.name).slice(0, 120)).lastInsertRowid);
        for (const c of ids(i.contact_ids)) run('INSERT OR IGNORE INTO list_contacts (list_id, contact_id) SELECT ?, id FROM contacts WHERE id = ?', id, c);
        return `List ${id} made with ${get('SELECT COUNT(*) n FROM list_contacts WHERE list_id = ?', id).n} contacts.`;
      }) },
    { name: 'add_to_campaign', description: 'Queue the campaign\'s first email for these contacts (sent at the usual pace, in sending hours, verified addresses only).',
      input_schema: { type: 'object', properties: { campaign_id: { type: 'integer' }, contact_ids: { type: 'array', items: { type: 'integer' } } }, required: ['campaign_id', 'contact_ids'] },
      classify: (i) => ({ risk: 'write', reason: `queue campaign ${Number(i.campaign_id)} for ${ids(i.contact_ids).length} contacts` }),
      run: (i) => {
        const ca = get('SELECT * FROM campaigns WHERE id = ?', Number(i.campaign_id));
        if (!ca) throw new Error('No such campaign');
        const r = enqueue({ contactIds: ids(i.contact_ids), templateId: ca.template_id, accountId: ca.account_id, campaignName: ca.name });
        return r;
      } },
    { name: 'update_contact', description: 'Change a contact\'s notes or status (new, contacted, replied, interested, not_interested, do_not_contact).',
      input_schema: { type: 'object', properties: { contact_id: { type: 'integer' }, notes: { type: 'string' }, status: { type: 'string' } }, required: ['contact_id'] },
      classify: (i) => ({ risk: 'write', reason: `change contact ${Number(i.contact_id)}` }),
      run: (i) => {
        const c = get('SELECT * FROM contacts WHERE id = ?', Number(i.contact_id));
        if (!c) throw new Error('No such contact');
        if (i.notes != null) run("UPDATE contacts SET notes = ?, updated_at = datetime('now') WHERE id = ?", String(i.notes).slice(0, 4000), c.id);
        if (i.status) run("UPDATE contacts SET status = ?, updated_at = datetime('now') WHERE id = ?", String(i.status).slice(0, 40), c.id);
        return 'Saved.';
      } },
  ],
});
