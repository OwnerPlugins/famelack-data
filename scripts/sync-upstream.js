// Sincronizza i dati dall'upstream famelack/famelack-data e applica gli override locali.
//
// Dal 10/11/2026 l'upstream pubblica solo la nuova struttura:
//   <media>/countries/*.json, <media>/categories/*.json, <media>/*_metadata.json
// (le vecchie cartelle raw/ e compressed/ sono state eliminate).
//
// Questo script:
//   1. copia la nuova struttura dell'upstream così com'è (tv/, radio/, webcams/);
//   2. la rispecchia anche in <media>/raw/... per compatibilità con il plugin;
//   3. applica ogni override overrides/<media>/<sub>/<nome>.json sia a
//      <media>/raw/<sub>/<nome>.json sia a <media>/<sub>/<nome>.json
//      (gli override stanno fuori da raw/ perché TVGarden elenca come categoria
//      ogni .json presente in <media>/raw/categories)
//      (a parità di nanoid vince la voce locale, le voci solo locali vengono aggiunte);
//   4. aggiorna channelCount in countries_metadata.json per i paesi con override.
//
// Prerequisito: `git fetch upstream main` (usa il ref upstream/main).
// I file in raw/ che non esistono nell'upstream (es. tv/raw/categories/webcam.json) non vengono toccati.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');

const REF = process.env.UPSTREAM_REF || 'upstream/main';
const MEDIA = ['tv', 'radio', 'webcams'];

const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJson = (p, d) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(d, null, 2) + '\n');
};

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

// 1) Estrae l'upstream in una cartella temporanea
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'famelack-upstream-'));
execSync(`git archive ${REF} ${MEDIA.join(' ')} | tar -x -C "${tmp}"`, { stdio: 'inherit' });

for (const media of MEDIA) {
  const src = path.join(tmp, media);
  if (!fs.existsSync(path.join(src, 'countries'))) {
    throw new Error(`Struttura upstream inattesa: manca ${media}/countries su ${REF}`);
  }

  // 2a) Nuova struttura: sostituisce tutto tranne raw/ e compressed/
  for (const e of fs.readdirSync(media, { withFileTypes: true })) {
    if (e.name === 'raw' || e.name === 'compressed') continue;
    fs.rmSync(path.join(media, e.name), { recursive: true, force: true });
  }
  const files = walk(src);
  for (const f of files) {
    const rel = path.relative(src, f);
    const dst = path.join(media, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(f, dst);
  }

  // 2b) Copia compatibile in raw/
  for (const f of files) {
    const rel = path.relative(src, f);
    const dst = path.join(media, 'raw', rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(f, dst);
  }

  // 3) Override locali
  const ovDir = path.join('overrides', media);
  const overrides = walk(ovDir).filter(f => f.endsWith('.json'));
  const countsChanged = {};
  for (const ov of overrides) {
    const local = readJson(ov);
    const relRaw = path.relative(ovDir, ov);
    for (const target of [path.join(media, 'raw', relRaw), path.join(media, relRaw)]) {
      const base = fs.existsSync(target) ? readJson(target) : [];
      const localById = new Map(local.map(c => [c.nanoid, c]));
      const baseIds = new Set(base.map(c => c.nanoid));
      const merged = base.map(c => localById.get(c.nanoid) || c);
      for (const c of local) if (!baseIds.has(c.nanoid)) merged.push(c);
      writeJson(target, merged);
      if (relRaw.startsWith('countries' + path.sep)) {
        countsChanged[path.basename(relRaw, '.json').toUpperCase()] = merged.length;
      }
    }
    console.log(`[override] ${ov}: ${local.length} voci`);
  }

  // 4) channelCount aggiornato per i paesi con override
  for (const metaPath of [path.join(media, 'countries_metadata.json'), path.join(media, 'raw', 'countries_metadata.json')]) {
    if (!fs.existsSync(metaPath) || !Object.keys(countsChanged).length) continue;
    const meta = readJson(metaPath);
    for (const [cc, n] of Object.entries(countsChanged)) {
      if (meta[cc]) { meta[cc].channelCount = n; meta[cc].hasChannels = n > 0; }
    }
    writeJson(metaPath, meta);
  }

  console.log(`[sync] ${media}: ${files.length} file dall'upstream`);
}

fs.rmSync(tmp, { recursive: true, force: true });
