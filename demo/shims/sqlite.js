// node:sqlite's DatabaseSync API over sql.js (SQLite compiled to WebAssembly).
// The sql.js Database is created before the app modules load (see demo/boot.js).
const norm = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'bigint' ? Number(v) : v);

export class DatabaseSync {
  constructor() {
    this.raw = globalThis.__kokalSqlDb;
    this.cache = new Map();
    this.idStmt = null;
  }
  exec(sql) { this.raw.exec(sql); }
  stmt(sql) {
    let s = this.cache.get(sql);
    if (!s) { s = this.raw.prepare(sql); this.cache.set(sql, s); }
    return s;
  }
  /** sql.js export() frees every prepared statement: forget them. */
  invalidate() { this.cache.clear(); this.idStmt = null; }
  prepare(sql) {
    const self = this;
    const bind = (s, p) => {
      if (p.length === 1 && p[0] && typeof p[0] === 'object' && !Array.isArray(p[0]) && !(p[0] instanceof Uint8Array)) {
        s.bind(Object.fromEntries(Object.entries(p[0]).map(([k, v]) => [/^[:@$]/.test(k) ? k : `$${k}`, norm(v)])));
      } else s.bind(p.map(norm));
    };
    return {
      all(...p) {
        const s = self.stmt(sql);
        try { bind(s, p); const out = []; while (s.step()) out.push(s.getAsObject()); return out; } finally { s.reset(); }
      },
      get(...p) {
        const s = self.stmt(sql);
        try { bind(s, p); return s.step() ? s.getAsObject() : undefined; } finally { s.reset(); }
      },
      run(...p) {
        const s = self.stmt(sql);
        try { bind(s, p); while (s.step()) { /* drain */ } } finally { s.reset(); }
        const changes = self.raw.getRowsModified();
        if (!self.idStmt) self.idStmt = self.raw.prepare('SELECT last_insert_rowid() AS id');
        self.idStmt.step();
        const id = self.idStmt.getAsObject().id;
        self.idStmt.reset();
        return { changes, lastInsertRowid: id };
      },
    };
  }
  close() {}
}
