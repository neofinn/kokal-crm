// Works out a company's time zone from where its office is: city, state, country or a free-text
// location ("Austin, TX, United States"), and failing that from its website's country domain
// (.de, .co.uk, .in). Pure functions with no Node APIs, so the demo runs the same code.
import { findCity } from './places.js';

// Country (ISO 3166 code) → its main time zone. Countries with several zones get their business
// capital here; states and cities below pick the right zone inside them.
const COUNTRY_TZ = {
  AE: 'Asia/Dubai', AF: 'Asia/Kabul', AL: 'Europe/Tirane', AM: 'Asia/Yerevan', AO: 'Africa/Luanda', AR: 'America/Argentina/Buenos_Aires',
  AT: 'Europe/Vienna', AU: 'Australia/Sydney', AZ: 'Asia/Baku', BA: 'Europe/Sarajevo', BD: 'Asia/Dhaka', BE: 'Europe/Brussels',
  BG: 'Europe/Sofia', BH: 'Asia/Bahrain', BO: 'America/La_Paz', BR: 'America/Sao_Paulo', BY: 'Europe/Minsk', CA: 'America/Toronto',
  CH: 'Europe/Zurich', CI: 'Africa/Abidjan', CL: 'America/Santiago', CM: 'Africa/Douala', CN: 'Asia/Shanghai', CO: 'America/Bogota',
  CR: 'America/Costa_Rica', CY: 'Asia/Nicosia', CZ: 'Europe/Prague', DE: 'Europe/Berlin', DK: 'Europe/Copenhagen', DO: 'America/Santo_Domingo',
  DZ: 'Africa/Algiers', EC: 'America/Guayaquil', EE: 'Europe/Tallinn', EG: 'Africa/Cairo', ES: 'Europe/Madrid', ET: 'Africa/Addis_Ababa',
  FI: 'Europe/Helsinki', FR: 'Europe/Paris', GB: 'Europe/London', GE: 'Asia/Tbilisi', GH: 'Africa/Accra', GR: 'Europe/Athens',
  GT: 'America/Guatemala', HK: 'Asia/Hong_Kong', HR: 'Europe/Zagreb', HU: 'Europe/Budapest', ID: 'Asia/Jakarta', IE: 'Europe/Dublin',
  IL: 'Asia/Jerusalem', IN: 'Asia/Kolkata', IQ: 'Asia/Baghdad', IR: 'Asia/Tehran', IS: 'Atlantic/Reykjavik', IT: 'Europe/Rome',
  JM: 'America/Jamaica', JO: 'Asia/Amman', JP: 'Asia/Tokyo', KE: 'Africa/Nairobi', KH: 'Asia/Phnom_Penh', KR: 'Asia/Seoul',
  KW: 'Asia/Kuwait', KZ: 'Asia/Almaty', LB: 'Asia/Beirut', LK: 'Asia/Colombo', LT: 'Europe/Vilnius', LU: 'Europe/Luxembourg',
  LV: 'Europe/Riga', MA: 'Africa/Casablanca', MD: 'Europe/Chisinau', ME: 'Europe/Podgorica', MK: 'Europe/Skopje', MM: 'Asia/Yangon',
  MN: 'Asia/Ulaanbaatar', MO: 'Asia/Macau', MT: 'Europe/Malta', MU: 'Indian/Mauritius', MV: 'Indian/Maldives', MX: 'America/Mexico_City',
  MY: 'Asia/Kuala_Lumpur', MZ: 'Africa/Maputo', NG: 'Africa/Lagos', NL: 'Europe/Amsterdam', NO: 'Europe/Oslo', NP: 'Asia/Kathmandu',
  NZ: 'Pacific/Auckland', OM: 'Asia/Muscat', PA: 'America/Panama', PE: 'America/Lima', PH: 'Asia/Manila', PK: 'Asia/Karachi',
  PL: 'Europe/Warsaw', PR: 'America/Puerto_Rico', PT: 'Europe/Lisbon', PY: 'America/Asuncion', QA: 'Asia/Qatar', RO: 'Europe/Bucharest',
  RS: 'Europe/Belgrade', RU: 'Europe/Moscow', RW: 'Africa/Kigali', SA: 'Asia/Riyadh', SE: 'Europe/Stockholm', SG: 'Asia/Singapore',
  SI: 'Europe/Ljubljana', SK: 'Europe/Bratislava', SN: 'Africa/Dakar', TH: 'Asia/Bangkok', TN: 'Africa/Tunis', TR: 'Europe/Istanbul',
  TT: 'America/Port_of_Spain', TW: 'Asia/Taipei', TZ: 'Africa/Dar_es_Salaam', UA: 'Europe/Kyiv', UG: 'Africa/Kampala', US: 'America/New_York',
  UY: 'America/Montevideo', UZ: 'Asia/Tashkent', VE: 'America/Caracas', VN: 'Asia/Ho_Chi_Minh', ZA: 'Africa/Johannesburg', ZM: 'Africa/Lusaka',
  ZW: 'Africa/Harare',
};
const MULTI_ZONE = new Set(['US', 'CA', 'AU', 'BR', 'MX', 'RU', 'ID', 'KZ']);

// Names and common spellings → ISO code. Codes themselves also match ("DE", "UAE", "USA").
const COUNTRY_NAMES = {
  'united arab emirates': 'AE', uae: 'AE', emirates: 'AE', afghanistan: 'AF', albania: 'AL', armenia: 'AM', angola: 'AO', argentina: 'AR',
  austria: 'AT', australia: 'AU', azerbaijan: 'AZ', bosnia: 'BA', 'bosnia and herzegovina': 'BA', bangladesh: 'BD', belgium: 'BE',
  bulgaria: 'BG', bahrain: 'BH', bolivia: 'BO', brazil: 'BR', brasil: 'BR', belarus: 'BY', canada: 'CA', switzerland: 'CH',
  "cote d'ivoire": 'CI', 'ivory coast': 'CI', chile: 'CL', cameroon: 'CM', china: 'CN', prc: 'CN', colombia: 'CO', 'costa rica': 'CR',
  cyprus: 'CY', czechia: 'CZ', 'czech republic': 'CZ', germany: 'DE', deutschland: 'DE', denmark: 'DK', 'dominican republic': 'DO',
  algeria: 'DZ', ecuador: 'EC', estonia: 'EE', egypt: 'EG', spain: 'ES', espana: 'ES', ethiopia: 'ET', finland: 'FI', france: 'FR',
  'united kingdom': 'GB', uk: 'GB', 'great britain': 'GB', britain: 'GB', england: 'GB', scotland: 'GB', wales: 'GB', 'northern ireland': 'GB',
  georgia: 'GE', ghana: 'GH', greece: 'GR', guatemala: 'GT', 'hong kong': 'HK', croatia: 'HR', hungary: 'HU', indonesia: 'ID',
  ireland: 'IE', israel: 'IL', india: 'IN', iraq: 'IQ', iran: 'IR', iceland: 'IS', italy: 'IT', italia: 'IT', jamaica: 'JM', jordan: 'JO',
  japan: 'JP', kenya: 'KE', cambodia: 'KH', 'south korea': 'KR', korea: 'KR', 'republic of korea': 'KR', kuwait: 'KW', kazakhstan: 'KZ',
  lebanon: 'LB', 'sri lanka': 'LK', lithuania: 'LT', luxembourg: 'LU', latvia: 'LV', morocco: 'MA', moldova: 'MD', montenegro: 'ME',
  'north macedonia': 'MK', macedonia: 'MK', myanmar: 'MM', mongolia: 'MN', macau: 'MO', macao: 'MO', malta: 'MT', mauritius: 'MU',
  maldives: 'MV', mexico: 'MX', malaysia: 'MY', mozambique: 'MZ', nigeria: 'NG', netherlands: 'NL', 'the netherlands': 'NL', holland: 'NL',
  norway: 'NO', nepal: 'NP', 'new zealand': 'NZ', oman: 'OM', panama: 'PA', peru: 'PE', philippines: 'PH', pakistan: 'PK', poland: 'PL',
  'puerto rico': 'PR', portugal: 'PT', paraguay: 'PY', qatar: 'QA', romania: 'RO', serbia: 'RS', russia: 'RU', 'russian federation': 'RU',
  rwanda: 'RW', 'saudi arabia': 'SA', ksa: 'SA', sweden: 'SE', singapore: 'SG', slovenia: 'SI', slovakia: 'SK', senegal: 'SN',
  thailand: 'TH', tunisia: 'TN', turkey: 'TR', turkiye: 'TR', 'trinidad and tobago': 'TT', taiwan: 'TW', tanzania: 'TZ', ukraine: 'UA',
  uganda: 'UG', 'united states': 'US', 'united states of america': 'US', usa: 'US', us: 'US', america: 'US', uruguay: 'UY',
  uzbekistan: 'UZ', venezuela: 'VE', vietnam: 'VN', 'viet nam': 'VN', 'south africa': 'ZA', zambia: 'ZM', zimbabwe: 'ZW',
};

// States and provinces in countries with several time zones.
const US = { Eastern: 'America/New_York', Central: 'America/Chicago', Mountain: 'America/Denver', Arizona: 'America/Phoenix', Pacific: 'America/Los_Angeles', Alaska: 'America/Anchorage', Hawaii: 'Pacific/Honolulu' };
const US_STATES = {
  AL: ['alabama', US.Central], AK: ['alaska', US.Alaska], AZ: ['arizona', US.Arizona], AR: ['arkansas', US.Central], CA: ['california', US.Pacific],
  CO: ['colorado', US.Mountain], CT: ['connecticut', US.Eastern], DE: ['delaware', US.Eastern], DC: ['district of columbia', US.Eastern],
  FL: ['florida', US.Eastern], GA: ['georgia', US.Eastern], HI: ['hawaii', US.Hawaii], ID: ['idaho', US.Mountain], IL: ['illinois', US.Central],
  IN: ['indiana', 'America/Indiana/Indianapolis'], IA: ['iowa', US.Central], KS: ['kansas', US.Central], KY: ['kentucky', US.Eastern],
  LA: ['louisiana', US.Central], ME: ['maine', US.Eastern], MD: ['maryland', US.Eastern], MA: ['massachusetts', US.Eastern],
  MI: ['michigan', 'America/Detroit'], MN: ['minnesota', US.Central], MS: ['mississippi', US.Central], MO: ['missouri', US.Central],
  MT: ['montana', US.Mountain], NE: ['nebraska', US.Central], NV: ['nevada', US.Pacific], NH: ['new hampshire', US.Eastern],
  NJ: ['new jersey', US.Eastern], NM: ['new mexico', US.Mountain], NY: ['new york', US.Eastern], NC: ['north carolina', US.Eastern],
  ND: ['north dakota', US.Central], OH: ['ohio', US.Eastern], OK: ['oklahoma', US.Central], OR: ['oregon', US.Pacific],
  PA: ['pennsylvania', US.Eastern], RI: ['rhode island', US.Eastern], SC: ['south carolina', US.Eastern], SD: ['south dakota', US.Central],
  TN: ['tennessee', US.Central], TX: ['texas', US.Central], UT: ['utah', US.Mountain], VT: ['vermont', US.Eastern], VA: ['virginia', US.Eastern],
  WA: ['washington', US.Pacific], WV: ['west virginia', US.Eastern], WI: ['wisconsin', US.Central], WY: ['wyoming', US.Mountain],
};
const REGIONS = {
  CA: { BC: ['british columbia', 'America/Vancouver'], AB: ['alberta', 'America/Edmonton'], SK: ['saskatchewan', 'America/Regina'],
    MB: ['manitoba', 'America/Winnipeg'], ON: ['ontario', 'America/Toronto'], QC: ['quebec', 'America/Toronto'], NB: ['new brunswick', 'America/Halifax'],
    NS: ['nova scotia', 'America/Halifax'], PE: ['prince edward island', 'America/Halifax'], NL: ['newfoundland', 'America/St_Johns'] },
  AU: { NSW: ['new south wales', 'Australia/Sydney'], VIC: ['victoria', 'Australia/Melbourne'], QLD: ['queensland', 'Australia/Brisbane'],
    WA: ['western australia', 'Australia/Perth'], SA: ['south australia', 'Australia/Adelaide'], TAS: ['tasmania', 'Australia/Hobart'],
    ACT: ['australian capital territory', 'Australia/Sydney'], NT: ['northern territory', 'Australia/Darwin'] },
};

// Business cities whose time zone isn't named after them (cities that are, like Berlin or Dubai,
// come from the time zone list itself).
const CITIES = {
  mumbai: 'Asia/Kolkata', bombay: 'Asia/Kolkata', delhi: 'Asia/Kolkata', 'new delhi': 'Asia/Kolkata', bangalore: 'Asia/Kolkata', bengaluru: 'Asia/Kolkata',
  chennai: 'Asia/Kolkata', hyderabad: 'Asia/Kolkata', pune: 'Asia/Kolkata', ahmedabad: 'Asia/Kolkata', gurgaon: 'Asia/Kolkata', gurugram: 'Asia/Kolkata',
  noida: 'Asia/Kolkata', 'navi mumbai': 'Asia/Kolkata', surat: 'Asia/Kolkata', jaipur: 'Asia/Kolkata', kochi: 'Asia/Kolkata', cochin: 'Asia/Kolkata',
  'abu dhabi': 'Asia/Dubai', sharjah: 'Asia/Dubai', ajman: 'Asia/Dubai', 'jebel ali': 'Asia/Dubai', 'ras al khaimah': 'Asia/Dubai',
  jeddah: 'Asia/Riyadh', dammam: 'Asia/Riyadh', 'al khobar': 'Asia/Riyadh', manama: 'Asia/Bahrain', doha: 'Asia/Qatar', 'kuwait city': 'Asia/Kuwait',
  'san francisco': US.Pacific, 'san jose': US.Pacific, seattle: US.Pacific, 'san diego': US.Pacific, 'palo alto': US.Pacific, 'mountain view': US.Pacific,
  portland: US.Pacific, 'las vegas': US.Pacific, 'los angeles': US.Pacific, 'salt lake city': US.Mountain, austin: US.Central, dallas: US.Central,
  houston: US.Central, 'san antonio': US.Central, minneapolis: US.Central, 'st. louis': US.Central, 'kansas city': US.Central, nashville: US.Central,
  'new orleans': US.Central, boston: US.Eastern, atlanta: US.Eastern, miami: US.Eastern, washington: US.Eastern, philadelphia: US.Eastern,
  pittsburgh: US.Eastern, charlotte: US.Eastern, orlando: US.Eastern, tampa: US.Eastern, baltimore: US.Eastern, newark: US.Eastern, 'new york city': US.Eastern, nyc: US.Eastern,
  montreal: 'America/Toronto', ottawa: 'America/Toronto', calgary: 'America/Edmonton', 'quebec city': 'America/Toronto',
  manchester: 'Europe/London', birmingham: 'Europe/London', edinburgh: 'Europe/London', glasgow: 'Europe/London', leeds: 'Europe/London', bristol: 'Europe/London', liverpool: 'Europe/London',
  munich: 'Europe/Berlin', münchen: 'Europe/Berlin', frankfurt: 'Europe/Berlin', hamburg: 'Europe/Berlin', cologne: 'Europe/Berlin', köln: 'Europe/Berlin', düsseldorf: 'Europe/Berlin', dusseldorf: 'Europe/Berlin', stuttgart: 'Europe/Berlin',
  rotterdam: 'Europe/Amsterdam', 'the hague': 'Europe/Amsterdam', eindhoven: 'Europe/Amsterdam', utrecht: 'Europe/Amsterdam', antwerp: 'Europe/Brussels', ghent: 'Europe/Brussels',
  milan: 'Europe/Rome', milano: 'Europe/Rome', turin: 'Europe/Rome', naples: 'Europe/Rome', genoa: 'Europe/Rome', barcelona: 'Europe/Madrid', valencia: 'Europe/Madrid', seville: 'Europe/Madrid', bilbao: 'Europe/Madrid',
  lyon: 'Europe/Paris', marseille: 'Europe/Paris', toulouse: 'Europe/Paris', geneva: 'Europe/Zurich', basel: 'Europe/Zurich', bern: 'Europe/Zurich', lausanne: 'Europe/Zurich',
  porto: 'Europe/Lisbon', gothenburg: 'Europe/Stockholm', malmo: 'Europe/Stockholm', aarhus: 'Europe/Copenhagen', krakow: 'Europe/Warsaw', gdansk: 'Europe/Warsaw', wroclaw: 'Europe/Warsaw',
  'st petersburg': 'Europe/Moscow', 'saint petersburg': 'Europe/Moscow', ankara: 'Europe/Istanbul', izmir: 'Europe/Istanbul', 'tel aviv': 'Asia/Jerusalem', haifa: 'Asia/Jerusalem',
  beijing: 'Asia/Shanghai', shenzhen: 'Asia/Shanghai', guangzhou: 'Asia/Shanghai', hangzhou: 'Asia/Shanghai', ningbo: 'Asia/Shanghai', qingdao: 'Asia/Shanghai', xiamen: 'Asia/Shanghai', tianjin: 'Asia/Shanghai',
  osaka: 'Asia/Tokyo', yokohama: 'Asia/Tokyo', nagoya: 'Asia/Tokyo', busan: 'Asia/Seoul', 'ho chi minh city': 'Asia/Ho_Chi_Minh', saigon: 'Asia/Ho_Chi_Minh', hanoi: 'Asia/Ho_Chi_Minh',
  lahore: 'Asia/Karachi', islamabad: 'Asia/Karachi', chittagong: 'Asia/Dhaka', penang: 'Asia/Kuala_Lumpur', cebu: 'Asia/Manila', surabaya: 'Asia/Jakarta', bali: 'Asia/Makassar',
  'cape town': 'Africa/Johannesburg', durban: 'Africa/Johannesburg', pretoria: 'Africa/Johannesburg', abuja: 'Africa/Lagos', mombasa: 'Africa/Nairobi', alexandria: 'Africa/Cairo',
  'rio de janeiro': 'America/Sao_Paulo', 'são paulo': 'America/Sao_Paulo', brasilia: 'America/Sao_Paulo', manaus: 'America/Manaus', guadalajara: 'America/Mexico_City', monterrey: 'America/Monterrey', tijuana: 'America/Tijuana',
  melbourne: 'Australia/Melbourne', brisbane: 'Australia/Brisbane', perth: 'Australia/Perth', adelaide: 'Australia/Adelaide', canberra: 'Australia/Sydney', wellington: 'Pacific/Auckland', christchurch: 'Pacific/Auckland',
};

// Country domains used for real countries (not .io, .ai, .co, .me, .tv and other "generic" ones).
const TLD = {
  ae: 'AE', ar: 'AR', at: 'AT', au: 'AU', be: 'BE', bg: 'BG', bh: 'BH', br: 'BR', ca: 'CA', ch: 'CH', cl: 'CL', cn: 'CN', cz: 'CZ',
  de: 'DE', dk: 'DK', ee: 'EE', eg: 'EG', es: 'ES', fi: 'FI', fr: 'FR', gr: 'GR', hk: 'HK', hr: 'HR', hu: 'HU', id: 'ID', ie: 'IE',
  il: 'IL', in: 'IN', it: 'IT', jp: 'JP', ke: 'KE', kr: 'KR', kw: 'KW', lk: 'LK', lt: 'LT', lu: 'LU', lv: 'LV', ma: 'MA', mx: 'MX',
  my: 'MY', ng: 'NG', nl: 'NL', no: 'NO', nz: 'NZ', om: 'OM', pe: 'PE', ph: 'PH', pk: 'PK', pl: 'PL', pt: 'PT', qa: 'QA', ro: 'RO',
  rs: 'RS', ru: 'RU', sa: 'SA', se: 'SE', sg: 'SG', si: 'SI', sk: 'SK', th: 'TH', tr: 'TR', tw: 'TW', ua: 'UA', uk: 'GB', vn: 'VN', za: 'ZA',
};

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9.' ]+/g, ' ').replace(/\s+/g, ' ').trim();

let zoneCities = null;
/** City part of every IANA zone ("Europe/Berlin" → berlin), so any capital or big city named in a zone matches. */
function zoneCity(name) {
  if (!zoneCities) {
    zoneCities = new Map();
    let zones = [];
    try { zones = Intl.supportedValuesOf('timeZone'); } catch { zones = Object.values(COUNTRY_TZ); }
    for (const z of [...zones, ...Object.values(COUNTRY_TZ)]) {
      if (!/^(Africa|America|Asia|Atlantic|Australia|Europe|Indian|Pacific)\//.test(z)) continue;
      zoneCities.set(norm(z.split('/').pop().replace(/_/g, ' ')), z);
    }
  }
  return zoneCities.get(name) || null;
}

/** Is this a real IANA time zone this runtime knows? */
export function isTimeZone(tz) {
  if (!tz) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

const code = (s) => String(s || '').trim().toUpperCase().replace(/\./g, '');
/** Country from a name ("Germany", "UAE") or, when `codes` is true, a 2-letter code ("DE"). */
const countryOf = (s, codes = true) => {
  const n = norm(s);
  if (!n) return null;
  if (COUNTRY_NAMES[n]) return COUNTRY_NAMES[n];
  const up = code(s);
  return codes && up.length === 2 && COUNTRY_TZ[up] ? up : null;
};
/** A state or province of a multi-zone country, by code ("TX", "NSW") or by name ("Texas"). Codes win. */
function regionZone(cc, tokens) {
  const table = cc === 'US' ? US_STATES : REGIONS[cc];
  if (!table) return null;
  for (const t of tokens) if (table[code(t)]) return table[code(t)][1];
  for (const t of tokens) for (const [name, tz] of Object.values(table)) if (norm(t) === name) return tz;
  return null;
}
const cityZone = (token) => { const n = norm(token); return n ? CITIES[n] || zoneCity(n) : null; };

/**
 * Best guess at a company's time zone. Fields can be empty. Returns { tz, from } where `from` says
 * what it was found from (city, state, country or website), or null when nothing gives it away.
 */
export function guessTimeZone({ city, state, country, location, website, email } = {}) {
  const tokens = [city, state, ...String(location || '').split(/[,;|/]|\s+-\s+/), country].map((t) => String(t || '').trim()).filter(Boolean);
  const firstCity = tokens.length ? cityZone(tokens[0]) : null;
  // Country: the explicit field first, then any part of the location. In a location, "CA" or "IN"
  // is read as a US state, not Canada or India, and "Georgia" as the state, not the country.
  let cc = countryOf(country);
  if (!cc) {
    for (const t of [...tokens].reverse()) {
      if (norm(t) === 'georgia') continue;
      cc = countryOf(t, !US_STATES[code(t)]);
      if (cc) break;
    }
  }
  // "Austin, TX" with no country is the US, unless the city says otherwise ("Perth, WA").
  if (!cc && regionZone('US', tokens.slice(1)) && (!firstCity || firstCity.startsWith('America/'))) cc = 'US';

  // A real city in the address (34,000 cities worldwide), in that country if we know it.
  const place = findCity(tokens, cc);
  if (place) return { tz: place.tz, from: 'city' };
  if (cc && !MULTI_ZONE.has(cc)) return { tz: COUNTRY_TZ[cc], from: 'country' };
  if (cc) {
    const region = regionZone(cc, tokens.slice(1)) || regionZone(cc, tokens.slice(0, 1));
    if (region) return { tz: region, from: 'state' };
    for (const t of tokens) {
      const z = cityZone(t);
      if (z && (z.startsWith(COUNTRY_TZ[cc].split('/')[0]) || cc === 'RU' || cc === 'ID')) return { tz: z, from: 'city' };
    }
    return { tz: COUNTRY_TZ[cc], from: 'country' };
  }
  for (const t of tokens) { const z = cityZone(t); if (z) return { tz: z, from: 'city' }; }
  // Website or email domain: .de, .co.uk, .com.au …
  for (const d of [website, email]) {
    const host = String(d || '').toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^.*@/, '').replace(/[/:?#].*$/, '');
    const tld = host.split('.').pop();
    if (TLD[tld]) return { tz: COUNTRY_TZ[TLD[tld]], from: 'website' };
  }
  return null;
}

/** The current local time in a zone, as "14:05". */
export function localTime(tz, now = new Date()) {
  try { return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now); } catch { return ''; }
}
