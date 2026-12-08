// The DNS records from Email setup as a printable A4 PDF, built in the browser with no library:
// the standard PDF fonts (Helvetica, Courier) need no embedding, so a small writer is enough.

const W = 595.28, H = 841.89, M = 40; // A4 in points, margin
// Helvetica advance widths (per 1000 em) for ASCII 32-126, from the standard AFM metrics.
const HELV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722,
  667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556,
  333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];

/** Only characters the built-in fonts can show (WinAnsi); the rest become close ASCII. */
const clean = (s) => String(s ?? '').replace(/[→⇒]/g, '->').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...')
  .replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
const pdfStr = (s) => `(${clean(s).replace(/[\\()]/g, (c) => `\\${c}`)})`;
const width = (s, size, font) => {
  if (font === 'F3') return clean(s).length * 0.6 * size;
  const k = font === 'F2' ? 1.1 : 1; // bold runs a little wider
  let w = 0;
  for (const ch of clean(s)) { const c = ch.charCodeAt(0); w += (c >= 32 && c <= 126 ? HELV[c - 32] : 556) * k; }
  return (w * size) / 1000;
};

/** Break text into lines that fit `max` points; long unbroken values (DKIM keys) are cut anywhere. */
function wrap(text, max, size, font) {
  const out = [];
  for (const para of String(text ?? '').split('\n')) {
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      if (width(line + word, size, font) <= max) { line += word; continue; }
      if (line.trim()) { out.push(line.trimEnd()); line = ''; }
      let w = word.trimStart();
      while (width(w, size, font) > max) {
        let n = Math.max(1, Math.floor((max / width(w, size, font)) * w.length));
        while (n > 1 && width(w.slice(0, n), size, font) > max) n--;
        out.push(w.slice(0, n)); w = w.slice(n);
      }
      line = w;
    }
    out.push(line.trimEnd());
  }
  return out;
}

/**
 * @param {object} ov  the Email setup overview (GET /api/setup)
 * @param {{brand?: string, color?: string}} opts
 * @returns {Uint8Array} the PDF file
 */
export function dnsPdf(ov, { brand = 'Kokal CRM', color = '#1240e0' } = {}) {
  const [cr, cg, cb] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255 || 0);
  const accent = `${cr.toFixed(3)} ${cg.toFixed(3)} ${cb.toFixed(3)}`;
  const pages = [];
  let ops, y;
  const newPage = () => { ops = []; pages.push(ops); y = H - M; };
  const text = (x, yy, s, size = 10, font = 'F1', gray = 0) => ops.push(`BT /${font} ${size} Tf ${gray} g ${x.toFixed(2)} ${yy.toFixed(2)} Td ${pdfStr(s)} Tj ET`);
  const para = (s, size = 10, font = 'F1', gray = 0, x = M, max = W - 2 * M) => {
    for (const l of wrap(s, max, size, font)) { if (y < M + 30) newPage(); text(x, y - size, l, size, font, gray); y -= size * 1.35; }
  };
  newPage();

  // Title band
  ops.push(`${accent} rg ${M} ${H - M - 4} ${W - 2 * M} 4 re f`);
  y -= 14;
  text(M, y - 18, `DNS settings for ${ov.main_domain}`, 18, 'F2'); y -= 26;
  text(M, y - 10, `${brand} · made ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}`, 10, 'F1', 0.4); y -= 26;

  const srv = ov.server || {};
  const steps = [
    `1. Open the DNS editor for ${ov.main_domain} (wherever its nameservers point: Hostinger, Microsoft, GoDaddy, Cloudflare...).`,
    '2. ADD every record below. Do not edit or delete records that are already there: they run your normal email (Outlook).',
    '   "Host" is what the DNS editor asks for; it is relative to the domain. Tick each box as you go.',
    `   Long DKIM keys are easy to mistype: copy them from Email setup in ${brand} (Copy button) rather than typing them.`,
    srv.shared ? `3. The mail server ${srv.mail_host} is run for you: nothing to set on a server.`
      : `3. In your VPS panel (Hostinger: VPS > Settings > Reverse DNS), set the server IP ${srv.ip || ''} to ${srv.mail_host}.`,
    `4. Back in ${brand}, open Email setup and press "Check everything". DNS changes usually show within an hour.`,
  ];
  for (const s of steps) para(s, 10);
  y -= 6;
  para(`Every email says Reply-To ${srv.reply_to || ''}, so replies and bounces come back to ${brand}. Outreach is never sent from ${ov.main_domain} itself.`, 9, 'F1', 0.35);
  y -= 10;

  // Columns: box, type, host, value
  const cx = { box: M, type: M + 18, host: M + 58, value: M + 178 }, valueW = W - M - cx.value;
  const header = () => {
    ops.push(`0.93 g ${M} ${y - 16} ${W - 2 * M} 16 re f`);
    text(cx.type, y - 11.5, 'Type', 8.5, 'F2', 0.25); text(cx.host, y - 11.5, 'Host', 8.5, 'F2', 0.25); text(cx.value, y - 11.5, 'Value', 8.5, 'F2', 0.25);
    y -= 20;
  };
  const section = (title, sub, recs) => {
    if (y < M + 110) newPage();
    text(M, y - 13, title, 12.5, 'F2'); if (sub) text(M + width(title, 12.5, 'F2') + 12, y - 13, sub, 9, 'F1', 0.4);
    y -= 22;
    header();
    for (const r of recs) {
      const ptr = r.type === 'PTR'; // set in the VPS panel: its purpose says so
      const value = `${r.priority != null ? `${r.priority} ` : ''}${r.value}`;
      const vl = wrap(value, valueW, 8, 'F3');
      const hl = wrap(ptr ? r.name : r.host, cx.value - cx.host - 8, 8.5, 'F3');
      const pl = r.purpose ? wrap(r.purpose, valueW, 7.5, 'F1') : [];
      const h = Math.max(vl.length * 10.5 + pl.length * 9.5, hl.length * 11) + 8;
      if (y - h < M + 20) { newPage(); header(); }
      ops.push(`0.5 G 0.8 w ${cx.box + 1} ${y - 11} 9 9 re S`);
      text(cx.type, y - 9, r.type, 9, 'F2');
      hl.forEach((l, i) => text(cx.host, y - 9 - i * 11, l, 8.5, 'F3'));
      vl.forEach((l, i) => text(cx.value, y - 9 - i * 10.5, l, 8, 'F3'));
      pl.forEach((l, i) => text(cx.value, y - 9 - vl.length * 10.5 - i * 9.5, l, 7.5, 'F1', 0.45));
      y -= h;
      ops.push(`0.85 G 0.5 w ${M} ${y + 3} m ${W - M} ${y + 3} l S`);
    }
    y -= 12;
  };
  if (srv.records?.length) section(srv.shared ? 'Reply inbox' : 'Mail server and reply inbox', `${srv.mail_host || ''}${srv.ip ? ` · ${srv.ip}` : ''}`, srv.records);
  for (const d of ov.subdomains || []) if (!d.served) section(d.domain, `sends as ${d.mailbox}`, d.records);

  // Page numbers
  pages.forEach((p, i) => p.push(`BT /F1 8 Tf 0.5 g ${M} 24 Td ${pdfStr(`${ov.main_domain} DNS settings · page ${i + 1} of ${pages.length}`)} Tj ET`));

  // Assemble: catalog, pages tree, fonts, then a page + content stream per page.
  const objs = [];
  const add = (body) => { objs.push(body); return objs.length; };
  const catalog = add(''), tree = add('');
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const f3 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>');
  const kids = pages.map((p) => {
    const stream = p.join('\n');
    const c = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    return add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R /F3 ${f3} 0 R >> >> /Contents ${c} 0 R >>`);
  });
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R >>`;
  objs[tree - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offs = objs.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff; // every character is one byte (Latin-1)
  return bytes;
}
