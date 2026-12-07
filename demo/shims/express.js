// Browser stand-in for Express: just enough Router to run Kokal's real route files
// (path params, middleware chains, async handlers, 4-argument error handlers).
function compile(path) {
  if (path instanceof RegExp) return { re: path, keys: [] };
  const keys = [];
  const src = path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+?)'; });
  return { re: new RegExp(`^${src}/?$`), keys };
}

export function Router() {
  const layers = [];
  const r = (req, res, next) => r.handle(req, res, next);
  for (const m of ['get', 'post', 'put', 'patch', 'delete']) {
    r[m] = (path, ...fns) => { const c = compile(path); for (const fn of fns.flat()) layers.push({ method: m.toUpperCase(), ...c, fn }); return r; };
  }
  r.use = (path, ...fns) => {
    if (typeof path !== 'string') { fns.unshift(path); path = ''; }
    for (const fn of fns.flat()) layers.push({ prefix: path.replace(/\/$/, ''), fn });
    return r;
  };
  r.handle = (req, res, out) => {
    let i = 0;
    let err;
    const next = (e) => {
      if (e !== undefined && e !== 'route') err = e;
      while (i < layers.length) {
        const L = layers[i++];
        let params = null;
        if (L.method) {
          if (L.method !== req.method) continue;
          const m = L.re.exec(req.path);
          if (!m) continue;
          params = Object.fromEntries(L.keys.map((k, n) => [k, decodeURIComponent(m[n + 1])]));
        } else if (L.prefix && !(req.path === L.prefix || req.path.startsWith(`${L.prefix}/`))) continue;
        const isErr = L.fn.length === 4;
        if (err ? !isErr : isErr) continue;
        if (!L.method && L.fn.handle) {
          const saved = req.path;
          req.path = saved.slice(L.prefix.length) || '/';
          return L.fn.handle(req, res, (e2) => { req.path = saved; next(e2); });
        }
        if (params) req.params = params;
        try {
          const p = err ? L.fn(err, req, res, next) : L.fn(req, res, next);
          if (p && typeof p.catch === 'function') p.catch(next);
        } catch (e2) { next(e2); }
        return;
      }
      out(err);
    };
    next();
  };
  return r;
}

const passthrough = () => (req, res, next) => next();
function express() { return Router(); }
express.Router = Router;
express.json = passthrough;
express.urlencoded = passthrough;
express.static = passthrough;
export default express;
