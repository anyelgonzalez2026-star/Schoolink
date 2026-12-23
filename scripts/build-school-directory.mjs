#!/usr/bin/env node
/**
 * Builds data/school-directory.json and data/school-directory-meta.json from
 * public, authoritative education directories. No API keys are required.
 *
 * Sources:
 *  - US NCES Common Core of Data 2024-25 public school universe (ZIP/CSV)
 *  - UK DfE Get Information about Schools establishment extract (CSV)
 *  - Statistics Canada Open Database of Educational Facilities v3.0.1 (ZIP/CSV)
 *  - ACARA (Australia) School Location 2026 (XLSX)
 *  - Eurostat GISCO Education Services, compiled from national registers (CSV)
 *  - OpenStreetMap via Overpass API for countries without a bulk national file
 *
 * Requires: node 20+, curl, unzip, python3 (for the large CSV/XLSX parsing).
 * Downloads are cached in /tmp/schoolink-directory-cache.
 *
 * Usage: node scripts/build-school-directory.mjs [--skip-osm]
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = "/tmp/schoolink-directory-cache";
fs.mkdirSync(CACHE, { recursive: true });
fs.mkdirSync(path.join(ROOT, "data"), { recursive: true });

const UA = "SchoolinkDirectoryBuilder/1.0 (public school directory seed)";
const SKIP_OSM = process.argv.includes("--skip-osm");
const logs = [];

function log(...args) {
  const line = args.join(" ");
  logs.push(line);
  console.log(line);
}

const ALLOWED_TYPES = new Set([
  "Public school", "Private school", "Charter school", "Elementary school", "Middle school",
  "High school", "College", "University", "Vocational institution", "Adult education institution",
]);
const ALLOWED_LEVELS = ["Elementary", "Middle", "High", "Higher education", "Adult education", "Vocational"];
const LEVEL_ORDER = new Map(ALLOWED_LEVELS.map((v, i) => [v, i]));

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
  if (res.error) throw res.error;
  return res;
}

function download(url, filename, { minBytes = 2000, timeout = 240 } = {}) {
  const dest = path.join(CACHE, filename);
  try {
    if (fs.existsSync(dest) && fs.statSync(dest).size >= minBytes) return dest;
  } catch {}
  const tmp = `${dest}.part`;
  const res = run("curl", ["-sS", "-L", "-m", String(timeout), "-A", UA, "-o", tmp, "-w", "%{http_code}", url]);
  const code = (res.stdout || "").trim();
  if (res.status !== 0 || code !== "200" || !fs.existsSync(tmp) || fs.statSync(tmp).size < minBytes) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw new Error(`download failed (${code}) ${url}`);
  }
  fs.renameSync(tmp, dest);
  return dest;
}

function unzip(zipFile) {
  const res = run("unzip", ["-o", "-q", zipFile, "-d", CACHE]);
  if (res.status !== 0) throw new Error(`unzip failed: ${res.stderr}`);
}

function runPython(name, code, srcFile, outFile) {
  const scriptFile = path.join(CACHE, `extract_${name}.py`);
  fs.writeFileSync(scriptFile, code);
  const res = run("python3", [scriptFile, srcFile, outFile], { timeout: 240000 });
  if (res.status !== 0) throw new Error(`${name} extractor failed: ${res.stderr || res.stdout}`);
  return JSON.parse(fs.readFileSync(outFile, "utf8"));
}

/* ------------------------------------------------------------------ */
/* Shared helpers for derived rows                                     */
/* ------------------------------------------------------------------ */

function cleanName(value) {
  return String(value ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[\s,.;:–—-]+|[\s,;:–—-]+$/g, "");
}

function cleanText(value) {
  return String(value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function cleanWebsite(value) {
  let v = cleanText(value);
  if (!v) return null;
  if (/^(not applicable|none|n\/a|-|no website)$/i.test(v)) return null;
  v = v.split(/[\s,;]+/)[0];
  if (!/^https?:\/\//i.test(v)) {
    if (/^[\w-]+(\.[\w-]+)+(\/[^\s]*)?$/i.test(v)) v = `https://${v}`;
    else return null;
  }
  try {
    const url = new URL(v);
    if (!["http:", "https:"].includes(url.protocol)) return null;
    if (!url.hostname.includes(".") || url.hostname.length < 4) return null;
    return url.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

function normalizeLevels(levels) {
  const set = new Set((Array.isArray(levels) ? levels : []).filter((l) => ALLOWED_LEVELS.includes(l)));
  if (!set.size) return null;
  const ordered = [...set].sort((a, b) => LEVEL_ORDER.get(a) - LEVEL_ORDER.get(b));
  if (ordered.includes("Higher education") || ordered.includes("Vocational") || ordered.includes("Adult education")) {
    return ordered.slice(0, 3);
  }
  return ordered.slice(0, 3);
}

function pickEvenly(list, n) {
  if (n <= 0 || !list.length) return [];
  if (list.length <= n) return list.slice();
  if (n === 1) return [list[0]];
  const out = [];
  const used = new Set();
  for (let i = 0; i < n; i++) {
    let idx = Math.round((i * (list.length - 1)) / (n - 1));
    while (used.has(idx) && idx < list.length - 1) idx++;
    while (used.has(idx) && idx > 0) idx--;
    used.add(idx);
    out.push(list[idx]);
  }
  return out;
}

function slugId(sourceKey, sourceId) {
  const hash = crypto.createHash("sha1").update(`${sourceKey}:${sourceId}`).digest("hex").slice(0, 16);
  return `dir-${hash}`;
}

function normalizeEntry(raw) {
  const name = cleanName(raw.name);
  const country = cleanText(raw.country);
  const countryCode = cleanText(raw.country_code).toUpperCase();
  const city = cleanText(raw.city);
  const type = ALLOWED_TYPES.has(raw.school_type) ? raw.school_type : null;
  const levels = normalizeLevels(raw.levels);
  if (!name || name.length < 2 || name.length > 150) return null;
  if (!country || !/^[A-Z]{2}$/.test(countryCode) || !city || !type || !levels) return null;
  if (/^(test|test school|lorem ipsum|unknown|unknown school|unnamed|tbd|none|null|n\/a|school name|example( school)?)$/i.test(name)) return null;
  if (/lorem ipsum/i.test(name)) return null;
  const sourceName = cleanText(raw.source_name);
  const sourceId = cleanText(raw.source_id);
  if (!sourceName || !sourceId) return null;
  return {
    id: slugId(sourceName, sourceId),
    name,
    country,
    country_code: countryCode,
    region: cleanText(raw.region) || null,
    city,
    school_type: type,
    levels,
    website: cleanWebsite(raw.website),
    source_name: sourceName,
    source_url: cleanText(raw.source_url) || null,
    source_id: sourceId,
    verified: raw.verified === true,
  };
}

/* ------------------------------------------------------------------ */
/* 1. US NCES CCD                                                      */
/* ------------------------------------------------------------------ */

const NCES_URL = "https://nces.ed.gov/ccd/Data/zip/ccd_sch_029_2425_w_1a_073025.zip";
const NCES_SOURCE_URL = "https://nces.ed.gov/ccd/psu_rev.asp";
const NCES_SOURCE = "NCES Common Core of Data 2024-25";

const NCES_PY = String.raw`
import csv, json, re, sys
src, out = sys.argv[1], sys.argv[2]

def clean(v):
    v = (v or '').replace('\xa0', ' ')
    return re.sub(r'\s+', ' ', v).strip()

def pick(arr, n):
    if n <= 0 or not arr: return []
    if len(arr) <= n: return list(arr)
    if n == 1: return [arr[0]]
    used = set(); out = []
    for i in range(n):
        idx = round(i * (len(arr) - 1) / (n - 1))
        while idx in used and idx < len(arr) - 1: idx += 1
        while idx in used and idx > 0: idx -= 1
        used.add(idx); out.append(arr[idx])
    return out

states = {}
with open(src, encoding='latin-1', newline='') as f:
    for row in csv.DictReader(f):
        if clean(row.get('SY_STATUS_TEXT')) not in ('Open', 'New'): continue
        name = clean(row.get('SCH_NAME'))
        city = clean(row.get('LCITY')) or clean(row.get('MCITY'))
        st = clean(row.get('STATENAME'))
        if not name or not city or not st or len(name) < 2: continue
        states.setdefault(st, []).append(row)

selected = []
for st in sorted(states):
    group = sorted(states[st], key=lambda r: r.get('NCESSCH', ''))
    chosen = pick(group, 38)
    extra = []
    charter = [r for r in group if clean(r.get('CHARTER_TEXT')) == 'Yes']
    extra += pick(charter, 4)
    voc = [r for r in group if clean(r.get('SCH_TYPE')) == '3']
    extra += pick(voc, 2)
    seen = set(); merged = []
    for r in chosen + extra:
        k = r.get('NCESSCH')
        if k not in seen:
            seen.add(k); merged.append(r)
    selected += merged

entries = []
for row in selected:
    name = clean(row.get('SCH_NAME'))
    city = clean(row.get('LCITY')) or clean(row.get('MCITY'))
    state = clean(row.get('STATENAME'))
    level = clean(row.get('LEVEL'))
    sch_type = clean(row.get('SCH_TYPE'))
    charter = clean(row.get('CHARTER_TEXT')) == 'Yes'
    adult = level == 'Adult Education'
    if charter:
        stype = 'Charter school'
    elif sch_type == '3' or adult:
        stype = 'Vocational institution' if sch_type == '3' else 'Adult education institution'
    else:
        stype = 'Public school'
    if stype == 'Vocational institution':
        levels = ['Vocational']
    elif stype == 'Adult education institution':
        levels = ['Adult education']
    elif level == 'Elementary':
        levels = ['Elementary']
    elif level == 'Middle':
        levels = ['Middle']
    elif level == 'High':
        levels = ['High']
    elif level == 'Secondary':
        levels = ['Middle', 'High']
    elif level == 'Prekindergarten':
        levels = ['Elementary']
    else:
        levels = ['Elementary', 'Middle', 'High']
    entries.append({
        'name': name,
        'country': 'United States',
        'country_code': 'US',
        'region': state,
        'city': city,
        'school_type': stype,
        'levels': levels,
        'website': clean(row.get('WEBSITE')) or None,
        'source_name': 'NCES Common Core of Data 2024-25',
        'source_url': 'https://nces.ed.gov/ccd/psu_rev.asp',
        'source_id': clean(row.get('NCESSCH')),
        'verified': True,
    })
json.dump(entries, open(out, 'w'))
print('nces candidates', len(entries))
`;

/* ------------------------------------------------------------------ */
/* 2. UK GIAS                                                          */
/* ------------------------------------------------------------------ */

const GIAS_URL = "https://ea-edubase-api-prod.azurewebsites.net/edubase/downloads/public/edubasealldata20261021.csv";
const GIAS_SOURCE_URL = "https://get-information-schools.service.gov.uk/";
const GIAS_SOURCE = "DfE Get Information about Schools (Oct 2026)";

const GIAS_PY = String.raw`
import csv, json, re, sys
from collections import defaultdict
src, out = sys.argv[1], sys.argv[2]

def clean(v):
    v = (v or '').replace('\xa0', ' ')
    return re.sub(r'\s+', ' ', v).strip()

def pick(arr, n):
    if n <= 0 or not arr: return []
    if len(arr) <= n: return list(arr)
    if n == 1: return [arr[0]]
    used = set(); out = []
    for i in range(n):
        idx = round(i * (len(arr) - 1) / (n - 1))
        while idx in used and idx < len(arr) - 1: idx += 1
        while idx in used and idx > 0: idx -= 1
        used.add(idx); out.append(arr[idx])
    return out

buckets = defaultdict(list)
with open(src, encoding='utf-8-sig', newline='', errors='replace') as f:
    for row in csv.DictReader(f):
        if clean(row.get('EstablishmentStatus (name)')) != 'Open': continue
        name = clean(row.get('EstablishmentName'))
        town = clean(row.get('Town')) or clean(row.get('Locality')) or clean(row.get('Address3'))
        postcode = clean(row.get('Postcode'))
        if not name or len(name) < 2: continue
        if not town and postcode:
            town = postcode.split()[0]
        if not town: continue
        phase = clean(row.get('PhaseOfEducation (name)'))
        tgroup = clean(row.get('EstablishmentTypeGroup (name)'))
        if phase in ('Primary', 'Middle deemed primary'):
            cat = 'primary'
        elif phase == 'Secondary' or phase == 'Middle deemed secondary':
            cat = 'secondary'
        elif phase == 'All-through':
            cat = 'allthrough'
        elif phase == '16 plus':
            cat = '16plus'
        elif phase == 'Not applicable' and tgroup in ('Colleges', 'Universities'):
            cat = 'college'
        else:
            continue
        if tgroup == 'Special schools':
            continue
        region = clean(row.get('GOR (name)'))
        if not region or region == 'Not Applicable':
            region = clean(row.get('LA (name)')) or 'England'
        if region.startswith('Wales'):
            region = 'Wales'
        if region == 'England' and tgroup == 'Welsh schools':
            region = 'Wales'
        buckets[(cat, tgroup == 'Independent schools', region)].append(row)

regions = sorted({k[2] for k in buckets})
chosen = []
for region in regions:
    def take(cat, independent, n):
        rows = buckets.get((cat, independent, region), [])
        if not rows:
            rows = []
            for (c, ind, reg), lst in buckets.items():
                if c == cat and ind == independent and reg == region:
                    rows = lst
        rows = sorted(rows, key=lambda r: (0 if clean(r.get('SchoolWebsite')) else 1, clean(r.get('URN'))))
        return pick(rows, n)
    chosen += take('primary', False, 30)
    chosen += take('primary', True, 5)
    chosen += take('secondary', False, 28)
    chosen += take('secondary', True, 5)
    chosen += take('allthrough', False, 4)
    chosen += take('allthrough', True, 2)
    chosen += take('16plus', False, 10)
    chosen += take('16plus', True, 2)
    chosen += take('college', False, 8)
    chosen += take('college', True, 2)

seen = set(); entries = []
for row in chosen:
    urn = clean(row.get('URN'))
    if urn in seen: continue
    seen.add(urn)
    name = clean(row.get('EstablishmentName'))
    phase = clean(row.get('PhaseOfEducation (name)'))
    tgroup = clean(row.get('EstablishmentTypeGroup (name)'))
    town = clean(row.get('Town')) or clean(row.get('Locality')) or clean(row.get('Address3'))
    if not town:
        pc = clean(row.get('Postcode'))
        town = pc.split()[0] if pc else ''
    if not town: continue
    region = clean(row.get('GOR (name)'))
    if not region or region == 'Not Applicable':
        region = clean(row.get('LA (name)')) or 'England'
    if region.startswith('Wales') or tgroup == 'Welsh schools':
        region = 'Wales'
    if tgroup == 'Independent schools':
        stype = 'Private school'
    elif tgroup == 'Free Schools':
        stype = 'Charter school'
    elif tgroup == 'Universities' or phase == 'Not applicable':
        stype = 'University' if tgroup == 'Universities' else 'College'
    elif phase == '16 plus':
        stype = 'Adult education institution' if clean(row.get('FurtherEducationType (name)')) not in ('', 'Not applicable', 'Further education') else 'College'
    else:
        stype = 'Public school'
    if stype == 'University':
        levels = ['Higher education']
    elif stype == 'College':
        levels = ['Higher education'] if phase == 'Not applicable' else ['High']
    elif stype == 'Adult education institution':
        levels = ['Adult education']
    elif phase in ('Primary', 'Middle deemed primary'):
        levels = ['Elementary']
    elif phase in ('Secondary', 'Middle deemed secondary'):
        levels = ['Middle', 'High']
    elif phase == 'All-through':
        levels = ['Elementary', 'Middle', 'High']
    else:
        levels = ['High']
    web = clean(row.get('SchoolWebsite'))
    entries.append({
        'name': name,
        'country': 'United Kingdom',
        'country_code': 'GB',
        'region': region,
        'city': town,
        'school_type': stype,
        'levels': levels,
        'website': web or None,
        'source_name': 'DfE Get Information about Schools (Oct 2026)',
        'source_url': 'https://get-information-schools.service.gov.uk/',
        'source_id': urn,
        'verified': True,
    })
json.dump(entries, open(out, 'w'))
print('gias candidates', len(entries), 'regions', len(regions))
`;

/* ------------------------------------------------------------------ */
/* 3. Canada ODEF                                                      */
/* ------------------------------------------------------------------ */

const ODEF_URL = "https://www150.statcan.gc.ca/n1/en/pub/37-26-0001/2022001/ODEF_v3.0.zip";
const ODEF_SOURCE_URL = "https://www150.statcan.gc.ca/n1/pub/37-26-0001/372600012022001-eng.htm";
const ODEF_SOURCE = "Statistics Canada Open Database of Educational Facilities v3.0.1";

const ODEF_PY = String.raw`
import csv, json, re, sys
from collections import defaultdict
src, out = sys.argv[1], sys.argv[2]

PROV = {
    'ON': 'Ontario', 'QC': 'Quebec', 'AB': 'Alberta', 'BC': 'British Columbia',
    'MB': 'Manitoba', 'SK': 'Saskatchewan', 'NS': 'Nova Scotia', 'NB': 'New Brunswick',
    'NL': 'Newfoundland and Labrador', 'PE': 'Prince Edward Island',
    'NT': 'Northwest Territories', 'NU': 'Nunavut', 'YT': 'Yukon',
}
TARGET = {'ON': 135, 'QC': 95, 'AB': 85, 'BC': 85, 'MB': 42, 'SK': 42, 'NS': 36,
          'NB': 32, 'NL': 28, 'PE': 14, 'NT': 14, 'NU': 14, 'YT': 14}

def clean(v):
    v = (v or '').replace('\xa0', ' ')
    return re.sub(r'\s+', ' ', v).strip()

def pick(arr, n):
    if n <= 0 or not arr: return []
    if len(arr) <= n: return list(arr)
    if n == 1: return [arr[0]]
    used = set(); out = []
    for i in range(n):
        idx = round(i * (len(arr) - 1) / (n - 1))
        while idx in used and idx < len(arr) - 1: idx += 1
        while idx in used and idx > 0: idx -= 1
        used.add(idx); out.append(arr[idx])
    return out

def classify(row):
    ft = clean(row.get('facility_type'))
    low = ft.lower()
    if any(x in low for x in ['child day-care', 'hospital', 'youth custody', 'siège', 'regroupement',
                              'administratif', 'long term', 'miscellaneous', 'regroupement légal']):
        return None, None
    is_university = any(x in low for x in ['university', 'université', 'degree granting', 'degree-granting', 'theological'])
    is_college = any(x in low for x in ['college', 'junior college', 'post-secondary', 'public post-secondary',
                                        'continuing ed', 'nursing'])
    is_vocational = any(x in low for x in ['technical and vocational', 'vocational'])
    isced_hi = row.get('ISCED4Plus') == '1'
    levels = []
    if row.get('ISCED1') == '1' or row.get('ISCED010') == '1' and row.get('ISCED1') == '1':
        levels.append('Elementary')
    if row.get('ISCED2') == '1':
        levels.append('Middle')
    if row.get('ISCED3') == '1':
        levels.append('High')
    if not levels and not (isced_hi or is_university or is_college or is_vocational):
        # fall back to grade range
        def g(v):
            v = clean(v).lower()
            if v in ('k', 'kg', 'kindergarten'): return 0
            m = re.search(r'\d+', v)
            return int(m.group()) if m else None
        lo, hi = g(row.get('min_grade')), g(row.get('max_grade'))
        if lo is not None or hi is not None:
            lo = 0 if lo is None else lo
            hi = 12 if hi is None else hi
            if lo <= 5: levels.append('Elementary')
            if 5 <= hi and lo <= 9: levels.append('Middle')
            if hi >= 9: levels.append('High')
    if isced_hi or is_university or is_college or is_vocational:
        if is_university and not is_college and not is_vocational:
            stype = 'University'
        elif is_vocational and not is_university and not any(x in low for x in ['college', 'post-secondary']):
            stype = 'Vocational institution'
        else:
            stype = 'College'
        return stype, (['Vocational'] if stype == 'Vocational institution' else ['Higher education'])
    if not levels:
        return None, None
    if 'charter' in low:
        stype = 'Charter school'
    elif any(x in low for x in ['private', 'privé', 'privée', 'independent', 'ecs private']):
        stype = 'Private school'
    elif any(x in low for x in ['public', 'catholic', 'separate', 'standard', 'k12', 'francophone',
                                'provincial', 'federal', 'band', 'gouvernemental', 'alternate', 'district']):
        stype = 'Public school'
    else:
        stype = 'Public school'
    return stype, levels

by_prov = defaultdict(list)
with open(src, encoding='utf-8-sig', newline='') as f:
    for row in csv.DictReader(f):
        prov = clean(row.get('province_code'))
        if prov not in PROV: continue
        name = clean(row.get('facility_name'))
        city = clean(row.get('addressLocality')) or clean(row.get('csdname'))
        if not name or len(name) < 2 or not city: continue
        stype, levels = classify(row)
        if not stype: continue
        by_prov[prov].append((row, stype, levels))

entries = []
for prov in sorted(by_prov):
    items = sorted(by_prov[prov], key=lambda x: clean(x[0].get('unique_id')))
    target = TARGET.get(prov, 20)
    primary = [x for x in items if x[1] not in ('University', 'College', 'Vocational institution')]
    post = [x for x in items if x[1] in ('University', 'College', 'Vocational institution')]
    picked = pick(primary, max(1, target - 8)) + pick(post, min(10, max(0, len(post))))
    seen = set()
    for row, stype, levels in picked:
        uid = clean(row.get('unique_id'))
        if uid in seen: continue
        seen.add(uid)
        entries.append({
            'name': clean(row.get('facility_name')),
            'country': 'Canada',
            'country_code': 'CA',
            'region': PROV[prov],
            'city': clean(row.get('addressLocality')) or clean(row.get('csdname')),
            'school_type': stype,
            'levels': levels,
            'website': None,
            'source_name': 'Statistics Canada Open Database of Educational Facilities v3.0.1',
            'source_url': 'https://www150.statcan.gc.ca/n1/pub/37-26-0001/372600012022001-eng.htm',
            'source_id': uid,
            'verified': True,
        })
json.dump(entries, open(out, 'w'))
print('odef candidates', len(entries))
`;

/* ------------------------------------------------------------------ */
/* 4. Australia ACARA                                                  */
/* ------------------------------------------------------------------ */

const ACARA_URL = "https://dataandreporting.blob.core.windows.net/anrdataportal/Data-Access-Program/School%20Location%202026.xlsx";
const ACARA_SOURCE_URL = "https://www.acara.edu.au/contact-us/acara-data-access";
const ACARA_SOURCE = "ACARA School Location 2026";

const ACARA_PY = String.raw`
import json, re, sys, zipfile
from collections import defaultdict
src, out = sys.argv[1], sys.argv[2]

STATE = {'NSW': 'New South Wales', 'VIC': 'Victoria', 'QLD': 'Queensland', 'WA': 'Western Australia',
         'SA': 'South Australia', 'TAS': 'Tasmania', 'ACT': 'Australian Capital Territory', 'NT': 'Northern Territory'}
TARGET = {'NSW': 62, 'VIC': 56, 'QLD': 50, 'WA': 44, 'SA': 38, 'TAS': 28, 'ACT': 26, 'NT': 26}

def clean(v):
    return re.sub(r'\s+', ' ', (v or '').replace('\xa0', ' ')).strip()

def pick(arr, n):
    if n <= 0 or not arr: return []
    if len(arr) <= n: return list(arr)
    if n == 1: return [arr[0]]
    used = set(); out = []
    for i in range(n):
        idx = round(i * (len(arr) - 1) / (n - 1))
        while idx in used and idx < len(arr) - 1: idx += 1
        while idx in used and idx > 0: idx -= 1
        used.add(idx); out.append(arr[idx])
    return out

z = zipfile.ZipFile(src)
ss = []
if 'xl/sharedStrings.xml' in z.namelist():
    sx = z.read('xl/sharedStrings.xml').decode('utf-8')
    for si in re.findall(r'<si>(.*?)</si>', sx, re.S):
        ss.append(''.join(re.findall(r'<t[^>]*>(.*?)</t>', si, re.S)))
sx = z.read('xl/worksheets/sheet2.xml').decode('utf-8')
rows_xml = re.findall(r'<row[^>]*>(.*?)</row>', sx, re.S)

def col_index(ref):
    m = re.match(r'([A-Z]+)', ref or '')
    if not m: return 0
    n = 0
    for ch in m.group(1):
        n = n * 26 + (ord(ch) - 64)
    return n - 1

def parse_row(xml):
    cells = {}
    for attrs, body in re.findall(r'<c([^>]*)>(.*?)</c>', xml, re.S):
        ref = re.search(r'r="([A-Z]+\d+)"', attrs)
        idx = col_index(ref.group(1) if ref else 'A1')
        t = re.search(r't="([^"]*)"', attrs)
        t = t.group(1) if t else None
        v = re.search(r'<v>(.*?)</v>', body, re.S)
        val = v.group(1) if v else ''
        if t == 's' and val != '':
            val = ss[int(val)]
        elif t == 'inlineStr':
            val = ''.join(re.findall(r'<t[^>]*>(.*?)</t>', body, re.S))
        cells[idx] = val
    return cells

header = parse_row(rows_xml[0])
H = {name: idx for idx, name in header.items()}
def col(row, name):
    return clean(str(row.get(H.get(name, -1), '')))
# header keys are column names via dict above; rebuild by name
by_name = {v: k for k, v in header.items()}
def get(row, name):
    return clean(str(row.get(by_name.get(name, -1), '')))

rows = []
for x in rows_xml[1:]:
    r = parse_row(x)
    if get(r, 'Calendar Year') != '2026': continue
    name = get(r, 'School Name')
    state = get(r, 'State')
    suburb = get(r, 'Suburb') or get(r, 'Local Government Area Name')
    stype = get(r, 'School Type')
    sector = get(r, 'School Sector')
    if not name or len(name) < 2 or state not in STATE or not suburb: continue
    rows.append((get(r, 'ACARA SML ID'), r))

by_state = defaultdict(list)
for sid, r in rows:
    by_state[get(r, 'State')].append((sid, r))

entries = []
for state in sorted(by_state):
    items = sorted(by_state[state], key=lambda x: x[0])
    target = TARGET.get(state, 25)
    buckets = defaultdict(list)
    for sid, r in items:
        t = get(r, 'School Type') or 'Combined'
        buckets[t].append((sid, r))
    quotas = [('Primary', round(target * 0.42)), ('Secondary', round(target * 0.30)),
              ('Combined', round(target * 0.23)), ('Special', max(1, round(target * 0.05)))]
    picked = []
    for t, q in quotas:
        picked += pick(buckets.get(t, []), q)
    if len(picked) < target:
        rest = [x for x in items if x not in picked]
        picked += pick(rest, target - len(picked))
    seen = set()
    for sid, r in picked[:target + 2]:
        if sid in seen: continue
        seen.add(sid)
        name = get(r, 'School Name')
        state_name = STATE[get(r, 'State')]
        suburb = get(r, 'Suburb') or get(r, 'Local Government Area Name')
        stype = get(r, 'School Type')
        sector = get(r, 'School Sector')
        if sector == 'Government':
            school_type = 'Public school'
        else:
            school_type = 'Private school'
        if stype == 'Primary':
            levels = ['Elementary']
        elif stype == 'Secondary':
            levels = ['Middle', 'High']
        else:
            levels = ['Elementary', 'Middle', 'High']
        entries.append({
            'name': name,
            'country': 'Australia',
            'country_code': 'AU',
            'region': state_name,
            'city': suburb,
            'school_type': school_type,
            'levels': levels,
            'website': None,
            'source_name': 'ACARA School Location 2026',
            'source_url': 'https://www.acara.edu.au/contact-us/acara-data-access',
            'source_id': sid,
            'verified': True,
        })
json.dump(entries, open(out, 'w'))
print('acara candidates', len(entries))
`;

/* ------------------------------------------------------------------ */
/* 5. Eurostat GISCO education services (Europe)                       */
/* ------------------------------------------------------------------ */

const GISCO_URL = "https://gisco-services.ec.europa.eu/pub/education/last/csv/EU.csv";
const GISCO_SOURCE_URL = "https://ec.europa.eu/eurostat/web/gisco/geodata/basic-services";
const GISCO_SOURCE = "Eurostat GISCO Education Services (national registers, 2026)";

const GISCO_PY = String.raw`
import csv, json, re, sys
from collections import defaultdict
src, out = sys.argv[1], sys.argv[2]

COUNTRY = {
    'FR': 'France', 'IT': 'Italy', 'ES': 'Spain', 'PL': 'Poland', 'RO': 'Romania', 'HU': 'Hungary',
    'EL': 'Greece', 'BE': 'Belgium', 'CZ': 'Czechia', 'SK': 'Slovakia', 'PT': 'Portugal',
    'LT': 'Lithuania', 'NL': 'Netherlands', 'SE': 'Sweden', 'AT': 'Austria', 'IE': 'Ireland',
    'BG': 'Bulgaria', 'NO': 'Norway', 'DK': 'Denmark', 'AL': 'Albania', 'FI': 'Finland',
    'EE': 'Estonia', 'HR': 'Croatia', 'LV': 'Latvia', 'CY': 'Cyprus', 'SI': 'Slovenia',
    'LU': 'Luxembourg', 'MT': 'Malta',
}
QUOTA = 26

def clean(v):
    v = (v or '').replace('\xa0', ' ')
    return re.sub(r'\s+', ' ', v).strip()

def pick(arr, n):
    if n <= 0 or not arr: return []
    if len(arr) <= n: return list(arr)
    if n == 1: return [arr[0]]
    used = set(); out = []
    for i in range(n):
        idx = round(i * (len(arr) - 1) / (n - 1))
        while idx in used and idx < len(arr) - 1: idx += 1
        while idx in used and idx > 0: idx -= 1
        used.add(idx); out.append(arr[idx])
    return out

def classify(row):
    lvraw = clean(row.get('levels'))
    if not lvraw or lvraw.upper() == 'X': return None, None
    nums = {int(x) for x in re.findall(r'\d+', lvraw)}
    k12 = [n for n in (1, 2, 3) if n in nums]
    higher = [n for n in (4, 5, 6, 7) if n in nums]
    if not k12 and not higher: return None, None
    if higher and not k12:
        ft = clean(row.get('facility_type')).upper()
        if 6 in nums or 7 in nums or any(x in ft for x in ['UNIVERSIT', 'UNIVERSIDAD', 'UNIVERSITÀ', 'UNIVERSITEIT', 'UNIVERZITA', 'UNIWERSYTET']):
            stype = 'University'
        elif any(x in ft for x in ['VOCATIONAL', 'VOCAZIONALE', 'BERUFS', 'PROFESSIONAL', 'TECHNIC', 'TECHNIK', 'AMMATT']):
            stype = 'Vocational institution'
        else:
            stype = 'College'
        return stype, (['Vocational'] if stype == 'Vocational institution' else ['Higher education'])
    levels = []
    if 1 in nums: levels.append('Elementary')
    if 2 in nums: levels.append('Middle')
    if 3 in nums: levels.append('High')
    if not levels: return None, None
    pp = clean(row.get('public_private')).upper()
    ft = clean(row.get('facility_type')).upper()
    if 'PRIVATE' in pp or 'PRIVAT' in pp or 'PRIVATE' in ft or 'PRIVADO' in ft or 'PRIVÉ' in clean(row.get('facility_type')).upper():
        stype = 'Private school'
    else:
        stype = 'Public school'
    return stype, levels

by_country = defaultdict(list)
with open(src, encoding='utf-8-sig', newline='') as f:
    for row in csv.DictReader(f):
        cc = clean(row.get('cntr_id')).upper()
        if cc not in COUNTRY: continue
        name = clean(row.get('name'))
        city = clean(row.get('city'))
        if not name or len(name) < 3 or len(name) > 140 or not city: continue
        low = name.lower()
        if low in ('ecole', 'école', 'escuela', 'scuola', 'school', 'schule', 'szkoła', 'skola', 'škola'):
            continue
        stype, levels = classify(row)
        if not stype: continue
        by_country[cc].append((row, stype, levels))

entries = []
for cc in sorted(by_country):
    items = sorted(by_country[cc], key=lambda x: clean(x[0].get('id')))
    with_url = [x for x in items if clean(x[0].get('url'))]
    without = [x for x in items if not clean(x[0].get('url'))]
    picked = pick(with_url, QUOTA)
    if len(picked) < QUOTA:
        picked += pick(without, QUOTA - len(picked))
    seen = set()
    for row, stype, levels in picked:
        rid = clean(row.get('id'))
        if rid in seen: continue
        seen.add(rid)
        entries.append({
            'name': clean(row.get('name')),
            'country': COUNTRY[cc],
            'country_code': 'GR' if cc == 'EL' else cc,
            'region': None,
            'city': clean(row.get('city')),
            'school_type': stype,
            'levels': levels,
            'website': clean(row.get('url')) or None,
            'source_name': 'Eurostat GISCO Education Services (national registers, 2026)',
            'source_url': 'https://ec.europa.eu/eurostat/web/gisco/geodata/basic-services',
            'source_id': rid,
            'verified': True,
        })
json.dump(entries, open(out, 'w'))
print('gisco candidates', len(entries), 'countries', len(by_country))
`;

/* ------------------------------------------------------------------ */
/* 6. OpenStreetMap (global gap coverage via Overpass)                 */
/* ------------------------------------------------------------------ */

const OSM_MIRRORS = [
  "https://overpass.openstreetmap.fr/api/interpreter",
  "https://overpass-api.de/api/interpreter",
];

// Country -> region group + a few major cities (lat, lon). City bounding boxes keep
// Overpass queries fast and give a reliable locality for entries that omit addr:city.
const OSM_COUNTRIES = [
  // Latin America & Caribbean
  { code: "BR", country: "Brazil", cities: [["São Paulo", -23.55, -46.63], ["Rio de Janeiro", -22.91, -43.20], ["Brasília", -15.79, -47.88], ["Salvador", -12.97, -38.50]] },
  { code: "MX", country: "Mexico", cities: [["Mexico City", 19.43, -99.13], ["Guadalajara", 20.67, -103.35], ["Monterrey", 25.67, -100.31]] },
  { code: "AR", country: "Argentina", cities: [["Buenos Aires", -34.60, -58.38], ["Córdoba", -31.42, -64.18], ["Rosario", -32.95, -60.65]] },
  { code: "CO", country: "Colombia", cities: [["Bogotá", 4.71, -74.07], ["Medellín", 6.24, -75.58], ["Cali", 3.45, -76.53]] },
  { code: "CL", country: "Chile", cities: [["Santiago", -33.45, -70.67], ["Valparaíso", -33.05, -71.62], ["Concepción", -36.82, -73.05]] },
  { code: "PE", country: "Peru", cities: [["Lima", -12.05, -77.04], ["Arequipa", -16.40, -71.53], ["Cusco", -13.53, -71.97]] },
  { code: "EC", country: "Ecuador", cities: [["Quito", -0.18, -78.47], ["Guayaquil", -2.17, -79.92]] },
  { code: "CR", country: "Costa Rica", cities: [["San José", 9.93, -84.08], ["Alajuela", 10.02, -84.21]] },
  { code: "UY", country: "Uruguay", cities: [["Montevideo", -34.90, -56.16], ["Salto", -31.38, -57.96]] },
  { code: "BO", country: "Bolivia", cities: [["La Paz", -16.50, -68.15], ["Santa Cruz de la Sierra", -17.78, -63.18]] },
  { code: "PY", country: "Paraguay", cities: [["Asunción", -25.26, -57.58]] },
  { code: "PA", country: "Panama", cities: [["Panama City", 8.98, -79.52]] },
  { code: "GT", country: "Guatemala", cities: [["Guatemala City", 14.63, -90.51]] },
  { code: "DO", country: "Dominican Republic", cities: [["Santo Domingo", 18.49, -69.93], ["Santiago de los Caballeros", 19.45, -70.70]] },
  { code: "JM", country: "Jamaica", cities: [["Kingston", 18.02, -76.80]] },
  { code: "TT", country: "Trinidad and Tobago", cities: [["Port of Spain", 10.66, -61.51]] },
  // Asia
  { code: "IN", country: "India", cities: [["Delhi", 28.61, 77.21], ["Mumbai", 19.08, 72.88], ["Bengaluru", 12.97, 77.59], ["Kolkata", 22.57, 88.36]] },
  { code: "CN", country: "China", cities: [["Beijing", 39.90, 116.40], ["Shanghai", 31.23, 121.47], ["Guangzhou", 23.13, 113.26]] },
  { code: "JP", country: "Japan", cities: [["Tokyo", 35.68, 139.69], ["Osaka", 34.69, 135.50], ["Kyoto", 35.01, 135.77]] },
  { code: "KR", country: "South Korea", cities: [["Seoul", 37.57, 126.98], ["Busan", 35.18, 129.08]] },
  { code: "ID", country: "Indonesia", cities: [["Jakarta", -6.21, 106.85], ["Surabaya", -7.25, 112.75], ["Bandung", -6.92, 107.61]] },
  { code: "PH", country: "Philippines", cities: [["Manila", 14.60, 120.98], ["Cebu City", 10.32, 123.89], ["Davao City", 7.19, 125.46]] },
  { code: "VN", country: "Vietnam", cities: [["Hanoi", 21.03, 105.85], ["Ho Chi Minh City", 10.78, 106.70], ["Da Nang", 16.05, 108.20]] },
  { code: "TH", country: "Thailand", cities: [["Bangkok", 13.76, 100.50], ["Chiang Mai", 18.79, 98.98]] },
  { code: "MY", country: "Malaysia", cities: [["Kuala Lumpur", 3.14, 101.69], ["George Town", 5.41, 100.33], ["Johor Bahru", 1.49, 103.74]] },
  { code: "SG", country: "Singapore", cities: [["Singapore", 1.35, 103.82]] },
  { code: "PK", country: "Pakistan", cities: [["Karachi", 24.86, 67.01], ["Lahore", 31.52, 74.36], ["Islamabad", 33.68, 73.05]] },
  { code: "BD", country: "Bangladesh", cities: [["Dhaka", 23.81, 90.41], ["Chattogram", 22.36, 91.78]] },
  { code: "LK", country: "Sri Lanka", cities: [["Colombo", 6.93, 79.86], ["Kandy", 7.29, 80.64]] },
  { code: "NP", country: "Nepal", cities: [["Kathmandu", 27.72, 85.32], ["Pokhara", 28.21, 83.99]] },
  { code: "TW", country: "Taiwan", cities: [["Taipei", 25.03, 121.57], ["Kaohsiung", 22.63, 120.30]] },
  { code: "KZ", country: "Kazakhstan", cities: [["Almaty", 43.24, 76.89], ["Astana", 51.17, 71.43]] },
  { code: "UZ", country: "Uzbekistan", cities: [["Tashkent", 41.30, 69.24], ["Samarkand", 39.65, 66.96]] },
  { code: "MN", country: "Mongolia", cities: [["Ulaanbaatar", 47.89, 106.91]] },
  { code: "GE", country: "Georgia", cities: [["Tbilisi", 41.72, 44.78]] },
  { code: "AM", country: "Armenia", cities: [["Yerevan", 40.18, 44.51]] },
  { code: "AZ", country: "Azerbaijan", cities: [["Baku", 40.41, 49.87]] },
  // Africa
  { code: "NG", country: "Nigeria", cities: [["Lagos", 6.52, 3.38], ["Abuja", 9.06, 7.49], ["Kano", 12.00, 8.52]] },
  { code: "KE", country: "Kenya", cities: [["Nairobi", -1.29, 36.82], ["Mombasa", -4.04, 39.67], ["Kisumu", -0.10, 34.76]] },
  { code: "ZA", country: "South Africa", cities: [["Johannesburg", -26.20, 28.05], ["Cape Town", -33.92, 18.42], ["Durban", -29.86, 31.02]] },
  { code: "GH", country: "Ghana", cities: [["Accra", 5.60, -0.19], ["Kumasi", 6.69, -1.62]] },
  { code: "EG", country: "Egypt", cities: [["Cairo", 30.04, 31.24], ["Alexandria", 31.20, 29.92]] },
  { code: "MA", country: "Morocco", cities: [["Casablanca", 33.57, -7.59], ["Rabat", 34.02, -6.84], ["Marrakesh", 31.63, -8.01]] },
  { code: "ET", country: "Ethiopia", cities: [["Addis Ababa", 9.03, 38.74], ["Dire Dawa", 9.59, 41.87]] },
  { code: "TZ", country: "Tanzania", cities: [["Dar es Salaam", -6.79, 39.21], ["Arusha", -3.37, 36.68]] },
  { code: "UG", country: "Uganda", cities: [["Kampala", 0.35, 32.58], ["Gulu", 2.77, 32.30]] },
  { code: "RW", country: "Rwanda", cities: [["Kigali", -1.94, 30.06]] },
  { code: "SN", country: "Senegal", cities: [["Dakar", 14.72, -17.47], ["Thiès", 14.79, -16.93]] },
  { code: "TN", country: "Tunisia", cities: [["Tunis", 36.81, 10.18], ["Sfax", 34.74, 10.76]] },
  { code: "DZ", country: "Algeria", cities: [["Algiers", 36.75, 3.06], ["Oran", 35.70, -0.63]] },
  { code: "ZM", country: "Zambia", cities: [["Lusaka", -15.39, 28.32], ["Ndola", -12.97, 28.63]] },
  { code: "ZW", country: "Zimbabwe", cities: [["Harare", -17.83, 31.05], ["Bulawayo", -20.15, 28.58]] },
  { code: "CM", country: "Cameroon", cities: [["Douala", 4.05, 9.70], ["Yaoundé", 3.85, 11.50]] },
  { code: "CI", country: "Côte d'Ivoire", cities: [["Abidjan", 5.36, -4.01], ["Yamoussoukro", 6.83, -5.29]] },
  { code: "MZ", country: "Mozambique", cities: [["Maputo", -25.97, 32.58], ["Beira", -19.83, 34.84]] },
  { code: "BW", country: "Botswana", cities: [["Gaborone", -24.63, 25.90], ["Francistown", -21.17, 27.51]] },
  { code: "NA", country: "Namibia", cities: [["Windhoek", -22.56, 17.08], ["Walvis Bay", -22.96, 14.51]] },
  { code: "MW", country: "Malawi", cities: [["Lilongwe", -13.96, 33.79], ["Blantyre", -15.79, 35.00]] },
  { code: "MG", country: "Madagascar", cities: [["Antananarivo", -18.88, 47.51]] },
  // Middle East
  { code: "AE", country: "United Arab Emirates", cities: [["Dubai", 25.20, 55.27], ["Abu Dhabi", 24.47, 54.37], ["Sharjah", 25.35, 55.42]] },
  { code: "SA", country: "Saudi Arabia", cities: [["Riyadh", 24.71, 46.68], ["Jeddah", 21.49, 39.19], ["Dammam", 26.43, 50.10]] },
  { code: "JO", country: "Jordan", cities: [["Amman", 31.95, 35.93], ["Irbid", 32.56, 35.85]] },
  { code: "LB", country: "Lebanon", cities: [["Beirut", 33.89, 35.50], ["Tripoli", 34.44, 35.83]] },
  { code: "IL", country: "Israel", cities: [["Tel Aviv", 32.08, 34.78], ["Jerusalem", 31.77, 35.21], ["Haifa", 32.79, 34.99]] },
  { code: "QA", country: "Qatar", cities: [["Doha", 25.28, 51.52]] },
  { code: "KW", country: "Kuwait", cities: [["Kuwait City", 29.37, 47.98]] },
  { code: "OM", country: "Oman", cities: [["Muscat", 23.59, 58.41], ["Salalah", 17.02, 54.09]] },
  { code: "BH", country: "Bahrain", cities: [["Manama", 26.23, 50.58]] },
  { code: "TR", country: "Turkey", cities: [["Istanbul", 41.01, 28.98], ["Ankara", 39.92, 32.85], ["Izmir", 38.42, 27.14]] },
  { code: "IQ", country: "Iraq", cities: [["Baghdad", 33.31, 44.36], ["Erbil", 36.19, 44.01]] },
  { code: "IR", country: "Iran", cities: [["Tehran", 35.69, 51.39], ["Isfahan", 32.65, 51.67], ["Mashhad", 36.30, 59.61]] },
  // Europe (not covered by GISCO, plus UK nations outside GIAS)
  { code: "DE", country: "Germany", cities: [["Berlin", 52.52, 13.40], ["Munich", 48.14, 11.58], ["Hamburg", 53.55, 9.99]] },
  { code: "CH", country: "Switzerland", cities: [["Zurich", 47.38, 8.54], ["Geneva", 46.20, 6.14], ["Bern", 46.95, 7.45]] },
  { code: "GB-SCT", country: "United Kingdom", region: "Scotland", cities: [["Glasgow", 55.86, -4.25], ["Edinburgh", 55.95, -3.19], ["Aberdeen", 57.15, -2.09]] },
  { code: "GB-WLS", country: "United Kingdom", region: "Wales", cities: [["Cardiff", 51.48, -3.18], ["Swansea", 51.62, -3.94], ["Wrexham", 53.05, -2.99]] },
  { code: "GB-NIR", country: "United Kingdom", region: "Northern Ireland", cities: [["Belfast", 54.60, -5.93], ["Derry", 54.99, -7.31]] },
  { code: "UA", country: "Ukraine", cities: [["Kyiv", 50.45, 30.52], ["Lviv", 49.84, 24.03], ["Odesa", 46.48, 30.73]] },
  { code: "RS", country: "Serbia", cities: [["Belgrade", 44.82, 20.46], ["Novi Sad", 45.25, 19.83]] },
  { code: "BA", country: "Bosnia and Herzegovina", cities: [["Sarajevo", 43.86, 18.41], ["Banja Luka", 44.77, 17.19]] },
  { code: "IS", country: "Iceland", cities: [["Reykjavik", 64.15, -21.94]] },
  { code: "MK", country: "North Macedonia", cities: [["Skopje", 42.00, 21.43]] },
  { code: "MD", country: "Moldova", cities: [["Chisinau", 47.01, 28.86]] },
  { code: "BY", country: "Belarus", cities: [["Minsk", 53.90, 27.57]] },
  { code: "RU", country: "Russia", cities: [["Moscow", 55.76, 37.62], ["Saint Petersburg", 59.93, 30.34]] },
  // Oceania
  { code: "NZ", country: "New Zealand", cities: [["Auckland", -36.85, 174.76], ["Wellington", -41.29, 174.78], ["Christchurch", -43.53, 172.64]] },
  { code: "FJ", country: "Fiji", cities: [["Suva", -18.14, 178.44]] },
  { code: "PG", country: "Papua New Guinea", cities: [["Port Moresby", -9.44, 147.18]] },
  { code: "WS", country: "Samoa", cities: [["Apia", -13.83, -171.76]] },
  { code: "TO", country: "Tonga", cities: [["Nuku'alofa", -21.14, -175.20]] },
  { code: "VU", country: "Vanuatu", cities: [["Port Vila", -17.73, 168.32]] },
  { code: "SB", country: "Solomon Islands", cities: [["Honiara", -9.43, 159.95]] },
  { code: "NC", country: "New Caledonia", cities: [["Noumea", -22.28, 166.46]] },
];

const REGION_GROUPS = {
  "Northern America": new Set(["US", "CA"]),
  "Latin America & Caribbean": new Set(["MX", "BR", "AR", "CO", "CL", "PE", "EC", "CR", "UY", "BO", "PY", "PA", "GT", "DO", "JM", "TT"]),
  "Europe": new Set(["GB", "FR", "IT", "ES", "PL", "RO", "HU", "GR", "BE", "CZ", "SK", "PT", "LT", "NL", "SE", "AT", "IE", "BG", "NO", "DK", "AL", "FI", "EE", "HR", "LV", "CY", "SI", "LU", "MT", "DE", "CH", "UA", "RS", "BA", "IS", "MK", "MD", "BY", "RU"]),
  "Asia": new Set(["IN", "CN", "JP", "KR", "ID", "PH", "VN", "TH", "MY", "SG", "PK", "BD", "LK", "NP", "TW", "KZ", "UZ", "MN", "GE", "AM", "AZ"]),
  "Africa": new Set(["NG", "KE", "ZA", "GH", "EG", "MA", "ET", "TZ", "UG", "RW", "SN", "TN", "DZ", "ZM", "ZW", "CM", "CI", "MZ", "BW", "NA", "MW", "MG"]),
  "Middle East": new Set(["AE", "SA", "JO", "LB", "IL", "QA", "KW", "OM", "BH", "TR", "IQ", "IR"]),
  "Oceania": new Set(["AU", "NZ", "FJ", "PG", "WS", "TO", "VU", "SB", "NC"]),
};

function regionGroupFor(code) {
  const cc = code.startsWith("GB") ? "GB" : code;
  for (const [group, set] of Object.entries(REGION_GROUPS)) {
    if (set.has(cc)) return group;
  }
  return "Other";
}

function slugCity(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24);
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const osmTasks = [];
for (const c of OSM_COUNTRIES) {
  for (const [city, lat, lon] of c.cities) {
    osmTasks.push({ country: c, city, lat, lon, file: path.join(CACHE, `osm_${c.code.toLowerCase()}_${slugCity(city)}.json`) });
  }
}

function parseOsmFile(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed && Array.isArray(parsed.elements)) return parsed.elements;
  } catch {}
  return null;
}

function buildOsmQuery(lat, lon, limit) {
  const dLat = 0.13;
  const dLon = Math.min(0.22, 0.16 / Math.max(0.35, Math.cos((lat * Math.PI) / 180)));
  const bbox = `${(lat - dLat).toFixed(4)},${(lon - dLon).toFixed(4)},${(lat + dLat).toFixed(4)},${(lon + dLon).toFixed(4)}`;
  return `[out:json][timeout:35];nwr["amenity"~"^(school|college|university)$"](${bbox});out center tags ${limit};`;
}

function fetchOsmTask(task) {
  // Use cached result when present (even an empty element list from a valid response).
  const cached = parseOsmFile(task.file);
  if (cached) return cached;
  const query = buildOsmQuery(task.lat, task.lon, 45);
  for (let attempt = 0; attempt < 4; attempt++) {
    const mirror = OSM_MIRRORS[attempt % OSM_MIRRORS.length];
    const res = run("curl", [
      "-sS", "-m", "55", "-A", UA, "--data-urlencode", `data=${query}`, mirror,
    ]);
    if (res.status === 0 && res.stdout) {
      try {
        const parsed = JSON.parse(res.stdout);
        if (parsed && Array.isArray(parsed.elements) && parsed.elements.length > 0) {
          fs.writeFileSync(task.file, JSON.stringify(parsed));
          return parsed.elements;
        }
      } catch {}
    }
    sleep(700 * (attempt + 1));
  }
  return null;
}

function osmLevelsFromTags(tags) {
  const isced = String(tags["isced:level"] || "");
  const school = String(tags.school || "").toLowerCase();
  const nums = new Set((isced.match(/\d+/g) || []).map(Number));
  const levels = [];
  if (nums.has(0) && nums.size === 1) return { skip: true };
  if (nums.has(1)) levels.push("Elementary");
  if (nums.has(2)) levels.push("Middle");
  if (nums.has(3)) levels.push("High");
  if (nums.has(4) || nums.has(5) || nums.has(6) || nums.has(7)) levels.push("Higher education");
  if (!levels.length) {
    if (/primary|elementary|grundschule|primaria|primaire|escuela/.test(school)) levels.push("Elementary");
    else if (/middle|junior|sekundarstufe i/.test(school)) levels.push("Middle");
    else if (/high|secondary|upper|gymnasium|lycee|lycée|secundaria|bachillerato/.test(school)) levels.push("Middle", "High");
    else if (/vocational|technical|beruf|profession/.test(school)) levels.push("Vocational");
    else if (/adult|further|continuing/.test(school)) levels.push("Adult education");
  }
  return { levels, school };
}

function classifyOsm(tags) {
  const amenity = String(tags.amenity || "").toLowerCase();
  const school = String(tags.school || "").toLowerCase();
  const op = String(tags["operator:type"] || "").toLowerCase();
  const { levels: rawLevels } = osmLevelsFromTags(tags);
  let levels = normalizeLevels(rawLevels);
  if (!levels) {
    if (amenity === "university") levels = ["Higher education"];
    else if (amenity === "college") levels = ["Higher education"];
    else levels = ["Elementary", "Middle", "High"];
  }
  let type = null;
  if (amenity === "university") type = "University";
  else if (amenity === "college") {
    type = /voc|tech|prof/.test(school) || levels.length === 1 && levels[0] === "Vocational" ? "Vocational institution" : "College";
    if (type === "Vocational institution") levels = ["Vocational"];
    else levels = ["Higher education"];
  } else if (levels.includes("Higher education") && !levels.includes("Elementary") && !levels.includes("High")) {
    type = "College";
  } else if (levels.length === 1 && levels[0] === "Vocational") {
    type = "Vocational institution";
  } else if (levels.length === 1 && levels[0] === "Adult education") {
    type = "Adult education institution";
  } else {
    if (op === "private" || op === "independent" || tags["operator:type"] === "private") type = "Private school";
    else if (/charter/.test(school) || op === "charter") type = "Charter school";
    else if (levels.length === 1 && levels[0] === "Elementary") type = "Elementary school";
    else if (levels.length === 1 && levels[0] === "Middle") type = "Middle school";
    else if (levels.length === 1 && levels[0] === "High") type = "High school";
    else if (/primary|elementary/.test(school)) type = "Elementary school";
    else if (/middle/.test(school)) type = "Middle school";
    else if (/high|secondary|upper/.test(school)) type = "High school";
    else if (/vocational|technical/.test(school)) { type = "Vocational institution"; levels = ["Vocational"]; }
    else if (/adult|further|continuing/.test(school)) { type = "Adult education institution"; levels = ["Adult education"]; }
    else if (levels.length === 1 && levels[0] === "High") type = "High school";
    else type = "Public school";
  }
  if (!ALLOWED_TYPES.has(type)) return null;
  levels = normalizeLevels(levels);
  if (!levels) return null;
  return { type, levels };
}

function osmEntryFromElement(el, task) {
  const tags = el.tags || {};
  const name = cleanName(tags.name || tags["name:en"] || "");
  if (!name || name.length < 2 || name.length > 150) return null;
  if (/^(school|high school|primary school|secondary school|college|university|academy|kindergarten|preschool)$/i.test(name)) return null;
  if (/lorem ipsum|^test\b/i.test(name)) return null;
  const cls = classifyOsm(tags);
  if (!cls) return null;
  const city = cleanText(tags["addr:city"] || tags["addr:town"] || tags["addr:suburb"] || tags["addr:village"] || task.city);
  if (!city) return null;
  const region = cleanText(tags["addr:state"] || tags["addr:province"] || task.country.region || "") || null;
  const website = tags.website || tags["contact:website"] || tags.url || tags["contact:url"] || null;
  const sourceId = `${el.type}/${el.id}`;
  return {
    name,
    country: task.country.country,
    country_code: task.country.code.startsWith("GB") ? "GB" : task.country.code,
    region,
    city,
    school_type: cls.type,
    levels: cls.levels,
    website,
    source_name: "OpenStreetMap",
    source_url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
    source_id: sourceId,
    verified: false,
    _hasWebsite: !!cleanWebsite(website),
    _hasCityTag: !!(tags["addr:city"] || tags["addr:town"] || tags["addr:suburb"]),
  };
}

function buildOsmEntries() {
  if (SKIP_OSM) return [];
  log(`Fetching OpenStreetMap data for ${osmTasks.length} city areas (${OSM_COUNTRIES.length} countries)...`);
  const results = new Map();
  let index = 0;
  const CONCURRENCY = 3;
  let failed = 0;
  function worker() {
    while (index < osmTasks.length) {
      const task = osmTasks[index++];
      const elements = fetchOsmTask(task);
      if (!elements) {
        failed++;
        log(`  OSM query failed: ${task.country.country} / ${task.city}`);
        continue;
      }
      results.set(task.file, { task, elements });
      if (results.size % 15 === 0) log(`  OSM progress ${results.size}/${osmTasks.length} (failed ${failed})`);
      sleep(150);
    }
  }
  for (let i = 0; i < CONCURRENCY; i++) worker();
  log(`OSM city queries fetched: ${results.size}/${osmTasks.length}, failed: ${failed}`);

  // Group by country, round-robin across that country's cities, cap 60 per country.
  const byCountry = new Map();
  for (const { task, elements } of results.values()) {
    const list = byCountry.get(task.country.code) || { country: task.country, cityLists: [] };
    const entries = [];
    for (const el of elements) {
      const e = osmEntryFromElement(el, task);
      if (e) entries.push(e);
    }
    entries.sort((a, b) => (Number(b._hasWebsite) - Number(a._hasWebsite)) || (Number(b._hasCityTag) - Number(a._hasCityTag)) || a.source_id.localeCompare(b.source_id));
    list.cityLists.push(entries);
    byCountry.set(task.country.code, list);
  }

  const out = [];
  for (const { country, cityLists } of byCountry.values()) {
    const seen = new Set();
    const merged = [];
    let round = 0;
    while (merged.length < 60) {
      let added = false;
      for (const list of cityLists) {
        if (round < list.length && merged.length < 60) {
          const e = list[round];
          if (!seen.has(e.source_id)) {
            seen.add(e.source_id);
            merged.push(e);
          }
          added = true;
        }
      }
      if (!added) break;
      round++;
    }
    out.push(...merged);
    log(`  OSM ${country.country}: ${merged.length}`);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

const all = [];
const sourceCounts = new Map();

function addSource(label, entries) {
  const valid = [];
  for (const raw of entries) {
    const e = normalizeEntry(raw);
    if (e) valid.push(e);
  }
  // source label override for meta
  const srcName = valid[0]?.source_name || label;
  sourceCounts.set(srcName, (sourceCounts.get(srcName) || 0) + valid.length);
  all.push(...valid);
  log(`${label}: ${valid.length} normalized entries`);
}

try {
  // 1. NCES
  try {
    const zip = download(NCES_URL, "nces.zip", { minBytes: 1_000_000 });
    unzip(zip);
    const csvFile = path.join(CACHE, "ccd_sch_029_2425_w_1a_073025.csv");
    if (!fs.existsSync(csvFile)) throw new Error("NCES CSV missing after unzip");
    const rows = runPython("nces", NCES_PY, csvFile, path.join(CACHE, "out_nces.json"));
    addSource(NCES_SOURCE, rows);
  } catch (error) {
    log(`US NCES source failed: ${error.message}`);
  }

  // 2. GIAS
  try {
    const csv = download(GIAS_URL, "gias.csv", { minBytes: 5_000_000, timeout: 280 });
    const rows = runPython("gias", GIAS_PY, csv, path.join(CACHE, "out_gias.json"));
    addSource(GIAS_SOURCE, rows);
  } catch (error) {
    log(`UK GIAS source failed: ${error.message}`);
  }

  // 3. StatCan ODEF
  try {
    const zip = download(ODEF_URL, "odef.zip", { minBytes: 500_000 });
    unzip(zip);
    const csvFile = path.join(CACHE, "ODEF_v3.0.1", "odef_v3_0_1.csv");
    if (!fs.existsSync(csvFile)) throw new Error("ODEF CSV missing after unzip");
    const rows = runPython("odef", ODEF_PY, csvFile, path.join(CACHE, "out_odef.json"));
    addSource(ODEF_SOURCE, rows);
  } catch (error) {
    log(`Canada ODEF source failed: ${error.message}`);
  }

  // 4. ACARA
  try {
    const xlsx = download(ACARA_URL, "acara.xlsx", { minBytes: 500_000 });
    const rows = runPython("acara", ACARA_PY, xlsx, path.join(CACHE, "out_acara.json"));
    addSource(ACARA_SOURCE, rows);
  } catch (error) {
    log(`Australia ACARA source failed: ${error.message}`);
  }

  // 5. GISCO
  try {
    const csv = download(GISCO_URL, "gisco.csv", { minBytes: 5_000_000, timeout: 280 });
    const rows = runPython("gisco", GISCO_PY, csv, path.join(CACHE, "out_gisco.json"));
    addSource(GISCO_SOURCE, rows);
  } catch (error) {
    log(`Eurostat GISCO source failed: ${error.message}`);
  }

  // 6. OSM
  try {
    const rows = buildOsmEntries();
    addSource("OpenStreetMap", rows);
  } catch (error) {
    log(`OpenStreetMap source failed: ${error.message}`);
  }

  /* Merge, dedupe, sort */
  const byKey = new Map();
  const byWebsite = new Map();
  const idSeen = new Set();
  const deduped = [];
  let duplicates = 0;
  // Official verified sources were added first; OSM comes last.
  for (const e of all) {
    const key = `${e.name.toLowerCase()}|${e.city.toLowerCase()}|${e.country_code}`;
    const wkey = e.website
      ? e.website.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "")
      : null;
    if (byKey.has(key) || (wkey && byWebsite.has(wkey)) || idSeen.has(e.id)) {
      duplicates++;
      continue;
    }
    byKey.set(key, e);
    if (wkey) byWebsite.set(wkey, e);
    idSeen.add(e.id);
    deduped.push(e);
  }

  deduped.sort((a, b) =>
    a.country.localeCompare(b.country) ||
    (a.region || "").localeCompare(b.region || "") ||
    a.city.localeCompare(b.city) ||
    a.name.localeCompare(b.name)
  );

  const finalEntries = deduped.map((e) => {
    const clean = { ...e };
    return {
      id: clean.id,
      name: clean.name,
      country: clean.country,
      country_code: clean.country_code,
      region: clean.region,
      city: clean.city,
      school_type: clean.school_type,
      levels: clean.levels,
      website: clean.website,
      source_name: clean.source_name,
      source_url: clean.source_url,
      source_id: clean.source_id,
      verified: clean.verified,
    };
  });

  /* Validation */
  const errors = [];
  const ids = new Set();
  const keys = new Set();
  const countries = new Map();
  const regionsSet = new Set();
  const byType = {};
  const byLevel = {};
  const bySource = {};
  const byRegionGroup = {};
  let websiteCount = 0;
  let verifiedCount = 0;

  for (const e of finalEntries) {
    if (Object.keys(e).length !== 13) errors.push(`bad key count: ${e.id}`);
    if (!e.id || !e.name || !e.country || !e.country_code || !e.city) errors.push(`missing field: ${e.id}`);
    if (!ALLOWED_TYPES.has(e.school_type)) errors.push(`bad type: ${e.school_type} (${e.id})`);
    if (!Array.isArray(e.levels) || !e.levels.length || e.levels.some((l) => !ALLOWED_LEVELS.includes(l))) errors.push(`bad levels: ${e.id}`);
    if (e.website && !/^https?:\/\/[^\s]+\.[^\s]+/i.test(e.website)) errors.push(`bad website: ${e.website}`);
    if (ids.has(e.id)) errors.push(`duplicate id: ${e.id}`);
    ids.add(e.id);
    const key = `${e.name.toLowerCase()}|${e.city.toLowerCase()}|${e.country_code}`;
    if (keys.has(key)) errors.push(`duplicate key: ${key}`);
    keys.add(key);
    countries.set(e.country, (countries.get(e.country) || 0) + 1);
    const group = regionGroupFor(e.country_code);
    regionsSet.add(group);
    byRegionGroup[group] = (byRegionGroup[group] || 0) + 1;
    byType[e.school_type] = (byType[e.school_type] || 0) + 1;
    for (const l of e.levels) byLevel[l] = (byLevel[l] || 0) + 1;
    bySource[e.source_name] = (bySource[e.source_name] || 0) + 1;
    if (e.website) websiteCount++;
    if (e.verified) verifiedCount++;
  }

  if (finalEntries.length < 3500) errors.push(`too few entries: ${finalEntries.length}`);
  if (countries.size < 25) errors.push(`too few countries: ${countries.size}`);
  if (Object.keys(byType).length < 6) errors.push(`too few school types: ${Object.keys(byType).length}`);
  if (Object.keys(byLevel).length < 5) errors.push(`too few levels: ${Object.keys(byLevel).length}`);
  for (const required of ["Northern America", "Latin America & Caribbean", "Europe", "Asia", "Africa", "Middle East", "Oceania"]) {
    if (!byRegionGroup[required]) errors.push(`missing region group: ${required}`);
  }
  if (errors.length) {
    console.error("VALIDATION FAILED:");
    for (const e of errors.slice(0, 40)) console.error(" -", e);
    console.error(`Total validation errors: ${errors.length}`);
    process.exitCode = 1;
  }

  const outPath = path.join(ROOT, "data", "school-directory.json");
  const metaPath = path.join(ROOT, "data", "school-directory-meta.json");
  fs.writeFileSync(outPath, `[\n${finalEntries.map((e) => JSON.stringify(e)).join(",\n")}\n]\n`);
  const generatedAt = new Date().toISOString();

  const sourceUrlByName = {
    [NCES_SOURCE]: NCES_SOURCE_URL,
    [GIAS_SOURCE]: GIAS_SOURCE_URL,
    [ODEF_SOURCE]: ODEF_SOURCE_URL,
    [ACARA_SOURCE]: ACARA_SOURCE_URL,
    [GISCO_SOURCE]: GISCO_SOURCE_URL,
    "OpenStreetMap": "https://www.openstreetmap.org/",
  };
  const sourceList = Object.entries(bySource)
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => ({ name, url: sourceUrlByName[name] || null, count }));

  const meta = {
    generated_at: generatedAt,
    total: finalEntries.length,
    countries: countries.size,
    by_country: Object.fromEntries([...countries.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
    by_region_group: Object.fromEntries(Object.entries(byRegionGroup).sort((a, b) => a[0].localeCompare(b[0]))),
    by_type: Object.fromEntries(Object.entries(byType).sort((a, b) => b[1] - a[1])),
    by_level: Object.fromEntries(Object.entries(byLevel).sort((a, b) => b[1] - a[1])),
    sources: sourceList,
    verified_entries: verifiedCount,
    entries_with_website: websiteCount,
    duplicates_removed: duplicates,
    notes: [
      "Entries come only from public, key-free datasets and OpenStreetMap; no institutions were invented.",
      "Verified=true marks entries from official government/statistical/ACARA or official national-register compilations. OpenStreetMap entries are marked verified=false for review.",
      "Names are trimmed and whitespace-normalized only; official spelling and diacritics are preserved.",
      "Deduplication key: lowercase(name)|lowercase(city)|country_code; entries sharing the same website host/path are also treated as duplicates.",
      "Sampling is deterministic (evenly spaced picks per state/province/country) so the directory spans every region while keeping the file a practical size.",
      "US: NCES CCD public school universe 2024-25; UK: DfE GIAS open establishments (England plus Welsh schools; Scotland, Wales and Northern Ireland supplemented through OpenStreetMap); Canada: Statistics Canada ODEF v3.0.1; Australia: ACARA School Location 2026; Europe: Eurostat GISCO education services compiled from national registers; other regions: OpenStreetMap via Overpass (city bounding boxes).",
      "OpenStreetMap data is (c) OpenStreetMap contributors, available under the Open Database License (ODbL).",
    ],
  };
  fs.writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`);

  log(`\nTOTAL entries: ${finalEntries.length}`);
  log(`Countries: ${countries.size}`);
  log(`Region groups: ${JSON.stringify(byRegionGroup)}`);
  log(`Types: ${JSON.stringify(byType)}`);
  log(`Levels: ${JSON.stringify(byLevel)}`);
  log(`Sources: ${JSON.stringify(bySource, null, 2)}`);
  log(`Verified: ${verifiedCount}, with website: ${websiteCount}, duplicates removed: ${duplicates}`);
  log(`Wrote ${outPath}`);
  log(`Wrote ${metaPath}`);
  if (errors.length) process.exit(1);
} catch (error) {
  console.error("Build failed:", error.stack || error.message);
  process.exit(1);
}
