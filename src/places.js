// Real places: every city in the world with 15,000 people or more (GeoNames, CC BY 4.0), with its
// region, country and IANA time zone. Used to pick your office location, and to find a company's
// time zone from the city in its address.
import { PLACES, COUNTRIES, ZONES } from './data/places.js';

export const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[’'`.]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

// Older or everyday names people still type.
const ALIASES = {
  bombay: 'mumbai', bangalore: 'bengaluru', calcutta: 'kolkata', madras: 'chennai', poona: 'pune', gurgaon: 'gurugram',
  baroda: 'vadodara', trivandrum: 'thiruvananthapuram', cochin: 'kochi', mysore: 'mysuru', saigon: 'ho chi minh city',
  peking: 'beijing', canton: 'guangzhou', kiev: 'kyiv', rangoon: 'yangon', nyc: 'new york city', 'new york': 'new york city',
  'washington dc': 'washington', 'washington d c': 'washington', sf: 'san francisco', 'frankfurt am main': 'frankfurt am main',
  bruxelles: 'brussels', munchen: 'munich', koln: 'cologne', wien: 'vienna', praha: 'prague', lisboa: 'lisbon', roma: 'rome',
  milano: 'milan', moskva: 'moscow', 'den haag': 'the hague', 'mexico city': 'mexico city', 'cdmx': 'mexico city',
};
const COUNTRY_ALIASES = {
  usa: 'US', us: 'US', 'united states of america': 'US', america: 'US', uk: 'GB', 'great britain': 'GB', britain: 'GB',
  england: 'GB', scotland: 'GB', wales: 'GB', 'northern ireland': 'GB', uae: 'AE', emirates: 'AE', ksa: 'SA',
  holland: 'NL', netherlands: 'NL', 'the netherlands': 'NL', korea: 'KR', 'republic of korea': 'KR', russia: 'RU',
  'russian federation': 'RU', 'czech republic': 'CZ', czechia: 'CZ', turkey: 'TR', turkiye: 'TR', vietnam: 'VN',
  'viet nam': 'VN', 'hong kong sar': 'HK', prc: 'CN', 'ivory coast': 'CI', burma: 'MM', persia: 'IR',
};

// Region codes people write in addresses ("Austin, TX", "Toronto, ON", "Sydney NSW").
const REGION_CODES = {
  US: 'AL Alabama|AK Alaska|AZ Arizona|AR Arkansas|CA California|CO Colorado|CT Connecticut|DE Delaware|DC District of Columbia|FL Florida|GA Georgia|HI Hawaii|ID Idaho|IL Illinois|IN Indiana|IA Iowa|KS Kansas|KY Kentucky|LA Louisiana|ME Maine|MD Maryland|MA Massachusetts|MI Michigan|MN Minnesota|MS Mississippi|MO Missouri|MT Montana|NE Nebraska|NV Nevada|NH New Hampshire|NJ New Jersey|NM New Mexico|NY New York|NC North Carolina|ND North Dakota|OH Ohio|OK Oklahoma|OR Oregon|PA Pennsylvania|RI Rhode Island|SC South Carolina|SD South Dakota|TN Tennessee|TX Texas|UT Utah|VT Vermont|VA Virginia|WA Washington|WV West Virginia|WI Wisconsin|WY Wyoming|PR Puerto Rico',
  CA: 'AB Alberta|BC British Columbia|MB Manitoba|NB New Brunswick|NL Newfoundland and Labrador|NS Nova Scotia|NT Northwest Territories|NU Nunavut|ON Ontario|PE Prince Edward Island|QC Quebec|SK Saskatchewan|YT Yukon',
  AU: 'ACT Australian Capital Territory|NSW New South Wales|NT Northern Territory|QLD Queensland|SA South Australia|TAS Tasmania|VIC Victoria|WA Western Australia',
};
const regionCodes = new Map(Object.entries(REGION_CODES).map(([cc, l]) => [cc, new Map(l.split('|').map((x) => [x.slice(0, x.indexOf(' ')).toLowerCase(), norm(x.slice(x.indexOf(' ') + 1))]))]));
/** "tx" for a place in Texas, United States, or "nsw" in New South Wales. */
const regionCode = (p, n) => regionCodes.get(p.cc)?.get(n) === p.rkey;

let data;
function load() {
  if (data) return data;
  const countries = new Map(COUNTRIES.split('\n').map((l) => l.split('|')));
  const byName = new Map([...countries].map(([cc, name]) => [norm(name), cc]));
  for (const [k, cc] of Object.entries(COUNTRY_ALIASES)) byName.set(k, cc);
  const places = PLACES.split('\n').map((l) => {
    const [name, ascii, region, cc, pop, tz] = l.split('|');
    return { name, region, cc, pop: Number(pop), tz, key: norm(name), key2: ascii ? norm(ascii) : '', rkey: norm(region) };
  });
  const byKey = new Map();
  for (const p of places) for (const k of new Set([p.key, p.key2].filter(Boolean))) { if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(p); }
  const zoneCountry = new Map(ZONES.split('\n').map((l) => l.split('|')));
  data = { countries, byName, places, byKey, zoneCountry };
  return data;
}

export const countryName = (cc) => load().countries.get(String(cc || '').toUpperCase()) || '';
/** A country code from a name ("India", "UAE", "The Netherlands") or a code ("IN"). */
export function countryCode(s) {
  const { byName, countries } = load();
  const n = norm(s);
  if (!n) return null;
  if (byName.has(n)) return byName.get(n);
  return /^[a-z]{2}$/.test(n) && countries.has(n.toUpperCase()) ? n.toUpperCase() : null;
}

const labelOf = (p) => [p.name, p.region && p.region !== p.name ? p.region : '', countryName(p.cc)].filter(Boolean).join(', ');
const view = (p) => ({ name: p.name, region: p.region, country: countryName(p.cc), cc: p.cc, tz: p.tz, label: labelOf(p) });

/** Does a typed part ("TX" is not a match, "Texas", "Maharashtra", "India", "IN") match this place's region or country? */
function partMatches(p, part) {
  const n = norm(part);
  if (!n) return true;
  if (p.rkey && (p.rkey === n || p.rkey.startsWith(n) || regionCode(p, n))) return true;
  const cn = norm(countryName(p.cc));
  return cn.startsWith(n) || countryCode(part) === p.cc;
}

/**
 * Places for "mumb", "portland, maine", "london, ca" or "springfield, il": the city first, then
 * optionally its region or country. Exact names first, then the biggest cities.
 */
export function searchPlaces(q, limit = 8) {
  const [first, ...rest] = String(q || '').split(',');
  let c = norm(first);
  if (c.length < 2) return [];
  c = ALIASES[c] || c;
  const exact = [], prefix = [], word = [];
  for (const p of load().places) {
    let bucket = null;
    if (p.key === c || p.key2 === c) bucket = exact;
    else if (p.key.startsWith(c) || p.key2.startsWith(c)) bucket = prefix;
    else if (c.length >= 3 && (` ${p.key}`.includes(` ${c}`) || ` ${p.key2}`.includes(` ${c}`))) bucket = word;
    if (!bucket || !rest.every((r) => partMatches(p, r))) continue;
    bucket.push(p);
    if (exact.length >= limit) break;
  }
  return [...exact, ...prefix, ...word].slice(0, limit).map(view);
}

/**
 * The city in an address split into parts (["Unit 5", "Marine Drive", "Mumbai", "India"]), if any:
 * a part that is a city's exact name. With a country, only cities there; a part that names the
 * city's region ("London, Ontario") picks between cities of the same name. Biggest city otherwise.
 */
export function findCity(parts, cc = null) {
  const { byKey } = load();
  const keys = parts.map((t) => { const n = norm(t); return ALIASES[n] || n; });
  for (let i = 0; i < keys.length; i++) {
    let found = byKey.get(keys[i]);
    if (!found) continue;
    if (cc) found = found.filter((p) => p.cc === cc);
    if (!found.length) continue;
    const others = parts.filter((_, j) => j !== i);
    // "ME 04101" is Maine: postcodes are left out.
    const regions = others.map((o) => norm(o).replace(/\b[a-z]?\d[a-z0-9]*\b/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    const inRegion = found.find((p) => p.rkey && regions.some((r) => r === p.rkey || regionCode(p, r)));
    return view(inRegion || found[0]);
  }
  return null;
}

/** Every time zone, with its country: [{ tz, cc, country }]. Offsets change with daylight saving, so the browser works them out. */
export function zoneList() {
  const { zoneCountry } = load();
  let all = [];
  try { all = Intl.supportedValuesOf('timeZone'); } catch { all = [...zoneCountry.keys()]; }
  return [...new Set([...all, ...zoneCountry.keys()])].filter((tz) => !/^(Etc|SystemV|US|Canada)\//.test(tz))
    .map((tz) => ({ tz, cc: zoneCountry.get(tz) || '', country: countryName(zoneCountry.get(tz)) }));
}
