// Sample data for a fresh demo: a sending subdomain, two mailboxes, templates, a team,
// an imported lead list and one customer already handed to an account manager. Then the
// first campaign goes out, so replies, opens, bounces and out-of-office notices start
// arriving within a minute.
import { run, get, setSettings } from '../src/db.js';
import { setupDomain, connectMainMailbox, checkServer } from '../src/setup.js';
import { importRows } from '../src/import/importer.js';
import { detectMapping } from '../src/import/columns.js';
import { enqueue } from '../src/mail/queue.js';
import { convertCompany } from '../src/team.js';
import { FATES } from './sim.js';

const HEAD = ['Email', 'First Name', 'Last Name', 'Title', 'Company', 'Website', 'Industry', 'Phone', 'City', 'Country'];
// email, first, last, title, company, website, industry, phone, city, country, outcome (what the simulated person does)
const PEOPLE = [
  ['olivia.bennett@northwind-retail.de', 'Olivia', 'Bennett', 'Head of Procurement', 'Northwind Retail GmbH', 'northwind-retail.de', 'Retail', '+49 40 5550 1820', 'Hamburg', 'Germany', 'reply_yes'],
  ['marcus.reed@northwind-retail.de', 'Marcus', 'Reed', 'Logistics Manager', 'Northwind Retail GmbH', 'northwind-retail.de', 'Retail', '', 'Hamburg', 'Germany', 'open'],
  ['erik.lindqvist@baltictimber.se', 'Erik', 'Lindqvist', 'Supply Chain Director', 'Baltic Timber AB', 'baltictimber.se', 'Building materials', '+46 8 555 0142', 'Stockholm', 'Sweden', 'ooo'],
  ['sanne.devries@rhinevalleyfoods.nl', 'Sanne', 'de Vries', 'Import Manager', 'Rhine Valley Foods BV', 'rhinevalleyfoods.nl', 'Food & beverage', '', 'Rotterdam', 'Netherlands', 'reply_no'],
  ['pieter.bakker@rhinevalleyfoods.nl', 'Pieter', 'Bakker', 'Operations Lead', 'Rhine Valley Foods BV', 'rhinevalleyfoods.nl', 'Food & beverage', '', 'Rotterdam', 'Netherlands', 'click'],
  ['james.whitaker@atlaspharma.co.uk', 'James', 'Whitaker', 'Distribution Manager', 'Atlas Pharma Distribution', 'atlaspharma.co.uk', 'Pharmaceuticals', '+44 161 555 0199', 'Manchester', 'United Kingdom', 'auto'],
  ['priya.shah@atlaspharma.co.uk', 'Priya', 'Shah', 'Procurement Analyst', 'Atlas Pharma Distribution', 'atlaspharma.co.uk', 'Pharmaceuticals', '', 'Manchester', 'United Kingdom', 'bounce_dsn'],
  ['lucia.romero@medinatextiles.es', 'Lucía', 'Romero', 'Purchasing Director', 'Medina Textiles SL', 'medinatextiles.es', 'Textiles', '+34 93 555 0170', 'Barcelona', 'Spain', 'click'],
  ['javier.ortega@medinatextiles.es', 'Javier', 'Ortega', 'Logistics Coordinator', 'Medina Textiles SL', 'medinatextiles.es', 'Textiles', '', 'Barcelona', 'Spain', 'left'],
  ['thomas.huber@alpinecomponents.ch', 'Thomas', 'Huber', 'Head of Supply Chain', 'Alpine Components AG', 'alpinecomponents.ch', 'Industrial parts', '+41 44 555 0110', 'Zurich', 'Switzerland', 'open'],
  ['nina.keller@alpinecomponents.ch', 'Nina', 'Keller', 'Buyer', 'Alpine Components AG', 'alpinecomponents.ch', 'Industrial parts', '', 'Zurich', 'Switzerland', 'unsub'],
  ['hannah.price@coastalceramics.co.uk', 'Hannah', 'Price', 'Managing Director', 'Coastal Ceramics Ltd', 'coastalceramics.co.uk', 'Homeware', '+44 1202 555 014', 'Poole', 'United Kingdom', 'reply_yes'],
  ['george.ward@coastalceramics.co.uk', 'George', 'Ward', 'Shipping Clerk', 'Coastal Ceramics Ltd', 'coastalceramics.co.uk', 'Homeware', '', 'Poole', 'United Kingdom', 'bounce_smtp'],
  ['adam.nowak@kestrelauto.pl', 'Adam', 'Nowak', 'Procurement Manager', 'Kestrel Auto Parts', 'kestrelauto.pl', 'Automotive', '', 'Poznań', 'Poland', 'none'],
  ['dev.patel@gmail.com', 'Dev', 'Patel', 'Independent importer', '', '', '', '+91 98200 55501', 'Pune', 'India', 'open'],
  // Not emailed yet: try sending to these yourself.
  ['zofia.wojcik@kestrelauto.pl', 'Zofia', 'Wójcik', 'Logistics Manager', 'Kestrel Auto Parts', 'kestrelauto.pl', 'Automotive', '', 'Poznań', 'Poland', 'reply_yes'],
  ['claire.martin@lumenelectronics.fr', 'Claire', 'Martin', 'Import Director', 'Lumen Electronics', 'lumenelectronics.fr', 'Electronics', '+33 1 55 50 12 34', 'Lyon', 'France', 'ooo'],
  ['hugo.laurent@lumenelectronics.fr', 'Hugo', 'Laurent', 'Supply Planner', 'Lumen Electronics', 'lumenelectronics.fr', 'Electronics', '', 'Lyon', 'France', 'click'],
  ['emma.schulz@greenleaf-garden.de', 'Emma', 'Schulz', 'Category Buyer', 'Greenleaf Garden Supplies', 'greenleaf-garden.de', 'Retail', '', 'Munich', 'Germany', 'reply_yes'],
  // An existing customer, handled by an account manager in Outlook.
  ['rohan.kapoor@harborline.in', 'Rohan', 'Kapoor', 'Director, Imports', 'Harbor Line Trading', 'harborline.in', 'Wholesale', '+91 22 5555 0180', 'Mumbai', 'India', 'reply_yes'],
  ['meera.nair@harborline.in', 'Meera', 'Nair', 'Accounts Payable', 'Harbor Line Trading', 'harborline.in', 'Wholesale', '', 'Mumbai', 'India', 'open'],
];
const NOT_YET = new Set(['zofia.wojcik@kestrelauto.pl', 'claire.martin@lumenelectronics.fr', 'hugo.laurent@lumenelectronics.fr', 'emma.schulz@greenleaf-garden.de', 'rohan.kapoor@harborline.in', 'meera.nair@harborline.in']);

export function registerFates() {
  for (const p of PEOPLE) FATES[p[0]] = p[10];
  // Colleagues named in auto-replies, and how they respond when Kokal writes to them.
  FATES['erik.lindqvist@baltictimber.se#alt'] = 'karin.holm@baltictimber.se';
  FATES['karin.holm@baltictimber.se'] = 'reply_yes';
  FATES['javier.ortega@medinatextiles.es#alt'] = 'compras@medinatextiles.es';
  FATES['compras@medinatextiles.es'] = 'open';
  FATES['claire.martin@lumenelectronics.fr#alt'] = 'julien.bernard@lumenelectronics.fr';
  FATES['julien.bernard@lumenelectronics.fr'] = 'reply_yes';
}

export async function seed(request) {
  const call = async (method, url, body) => {
    const r = await request(method, `/api${url}`, body);
    const j = await r.json();
    if (!r.ok) throw new Error(`${method} ${url}: ${j.error}`);
    return j;
  };
  setSettings({ physical_address: 'Kokal Logistics, Mumbai, India' });
  // Demo: sending hours open every day at any hour so you can watch it work whenever you visit.
  // Change them in Settings → Sending hours and new emails wait for your office's working hours
  // (Mumbai time, from the office location), or each client's if you choose that.
  setSettings({ office_location: 'Mumbai, India', shift_start: '00:00', shift_end: '00:00', shift_first_day: '0', shift_last_day: '6' });

  // Email setup, the way a user does it: main domain in; three sending subdomains, the reply
  // inbox and every DNS record out. Replies are also forwarded to the team's Outlook mailbox,
  // which is connected for answering replies from inside Kokal.
  await setupDomain({ mainDomain: 'kokallogistics.com', count: 3, senderName: 'Kokal Logistics', serverIp: '203.0.113.24', forwardTo: 'team@kokallogistics.com', timezone: 'UTC' });
  run("UPDATE sending_domains SET created_at = datetime('now', '-21 days')");
  await checkServer();
  connectMainMailbox({ email: 'team@kokallogistics.com', password: 'demo-password', name: 'Kokal Logistics' });
  // Demo pace: seconds between emails instead of minutes, all day, every day.
  run(`UPDATE mail_accounts SET min_delay_sec = 2, max_delay_sec = 4, per_minute = 20, daily_limit = 300, warmup_enabled = 0,
    window_start = '00:00', window_end = '23:59', send_days = '0,1,2,3,4,5,6', provider_caps = ? WHERE role = 'outreach'`, JSON.stringify({ microsoft: 300, google: 300, other: 300 }));

  const intro = await call('POST', '/templates', { name: 'Intro: India–Europe freight', subject: '{{company|your}} shipments to Europe',
    body: 'Hi {{first_name|there}},\n\nKokal Logistics moves FCL and LCL freight between India and Europe with door-to-door tracking. Importers like {{company|yours}} usually save 8–12% on ocean freight with us.\n\nWould a 15-minute call to compare your current lanes be useful? Our routes are here: https://kokallogistics.com/routes\n\nBest regards,\nKokal Logistics' });
  await call('POST', '/templates', { name: 'Follow-up', subject: 'Re: {{company|your}} shipments to Europe',
    body: 'Hi {{first_name|there}},\n\nJust following up on my note last week. If freight costs to Europe are on your list this quarter, I can send a quick rate comparison for your top lanes.\n\nBest regards,\nKokal Logistics' });
  const referral = await call('POST', '/templates', { name: 'Colleague referral', subject: 'Freight to Europe for {{company|your team}}',
    body: 'Hi {{first_name|there}},\n\nI wrote to your colleague about ocean freight between India and Europe, and their auto-reply pointed me to you.\n\nKokal Logistics handles FCL and LCL with door-to-door tracking. Would a short call this week make sense?\n\nBest regards,\nKokal Logistics' });
  setSettings({ referral_template_id: String(referral.id) });

  const maya = await call('POST', '/team', { name: 'Maya Chen', email: 'maya@kokallogistics.com', role: 'account_manager', capacity: 20 });
  await call('POST', '/team', { name: 'Arjun Mehta', email: 'arjun@kokallogistics.com', role: 'account_manager', capacity: 15 });
  await call('POST', '/team', { name: 'Sara Iyer', email: 'sara@kokallogistics.com', role: 'sales', capacity: 10 });

  const rows = PEOPLE.map((p) => Object.fromEntries(HEAD.map((h, i) => [h, p[i]])));
  const imp = importRows(rows, detectMapping(HEAD), { listName: 'EU importers: December', sourceFile: 'eu-importers-december.xlsx' });

  const harbor = get("SELECT id FROM companies WHERE domain = 'harborline.in'");
  if (harbor) convertCompany(harbor.id, { memberId: maya.id, note: 'Signed annual contract: 40 TEU a month' });

  const ids = PEOPLE.filter((p) => !NOT_YET.has(p[0])).map((p) => get('SELECT id FROM contacts WHERE email = ?', p[0])?.id).filter(Boolean);
  enqueue({ contactIds: ids, templateId: intro.id, accountId: 'rotate', campaignName: 'December intro: EU importers', listId: imp.list_id });
}
