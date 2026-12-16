// Busca frutinovelas virales en TikTok con Apify y guarda el resultado del día en data/historial.json
import fs from 'node:fs';

const TOKEN = process.env.APIFY_TOKEN;
if (!TOKEN) {
  console.error('Falta el secreto APIFY_TOKEN en GitHub (Settings → Secrets and variables → Actions).');
  process.exit(1);
}

const API = 'https://api.apify.com/v2';
const ACTOR = 'clockworks~tiktok-scraper';
const cfg = JSON.parse(fs.readFileSync('config.json', 'utf8'));
const RUTA = 'data/historial.json';
const DIA = 86400000;
const espera = ms => new Promise(r => setTimeout(r, ms));

async function api(path, opt = {}) {
  const r = await fetch(`${API}${path}${path.includes('?') ? '&' : '?'}token=${TOKEN}`, opt);
  const txt = await r.text();
  if (!r.ok) throw new Error(`Apify ${r.status}: ${txt.slice(0, 300)}`);
  return JSON.parse(txt);
}

async function correr(input) {
  let run = (await api(`/acts/${ACTOR}/runs?waitForFinish=60`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input)
  })).data;
  const limite = Date.now() + 25 * 60000;
  while (!['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT'].includes(run.status)) {
    if (Date.now() > limite) throw new Error('La búsqueda tardó demasiado.');
    console.log('Apify sigue buscando… estado:', run.status);
    run = (await api(`/actor-runs/${run.id}?waitForFinish=60`)).data;
  }
  if (run.status !== 'SUCCEEDED') console.warn('La búsqueda terminó con estado', run.status, '(se usa lo que alcanzó a traer)');
  return api(`/datasets/${run.defaultDatasetId}/items?clean=true&limit=1000`);
}

// Si es un intento automático y hoy ya se buscó, no se vuelve a buscar (no gasta crédito)
{
  const diaSV = iso => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/El_Salvador' });
  let previo = [];
  try { previo = JSON.parse(fs.readFileSync('data/historial.json', 'utf8')); } catch {}
  if (process.env.GITHUB_EVENT_NAME === 'schedule' && previo[0] && diaSV(previo[0].fecha) === diaSV(Date.now())) {
    console.log('Hoy ya se hizo la búsqueda; este intento no hace nada.');
    process.exit(0);
  }
}

// 1) Videos recientes: búsqueda por palabra, solo de la última semana
let recientes = [];
if (cfg.busquedas?.length) {
  const base = { searchQueries: cfg.busquedas, resultsPerPage: cfg.videosPorBusqueda, videoSearchSorting: 'MOST_RELEVANT' };
  try {
    recientes = await correr({ ...base, videoSearchDateFilter: 'PAST_WEEK' });
  } catch (e) {
    console.warn('El filtro de última semana falló, se busca sin filtro:', e.message);
    recientes = await correr(base);
  }
}
// 2) Lo que está moviéndose ahora en los hashtags (incluye videos viejos que siguen virales)
const delHashtag = cfg.hashtags?.length ? await correr({ hashtags: cfg.hashtags, resultsPerPage: cfg.videosPorHashtag }) : [];

const ahora = Date.now();
const todos = new Map();
for (const v of [...recientes, ...delHashtag]) {
  if (!v || !v.webVideoUrl) continue;
  const id = String(v.id || v.webVideoUrl);
  if (todos.has(id)) continue;
  const subido = v.createTimeISO || (v.createTime ? new Date(v.createTime * 1000).toISOString() : null);
  todos.set(id, {
    id,
    url: v.webVideoUrl,
    autor: v.authorMeta?.name || '',
    texto: String(v.text || '').slice(0, 180),
    vistas: +v.playCount || 0,
    likes: +v.diggCount || 0,
    comentarios: +v.commentCount || 0,
    compartidos: +v.shareCount || 0,
    subido,
    portada: v.videoMeta?.coverUrl || v.videoMeta?.originalCoverUrl || ''
  });
}

let historial = [];
try { historial = JSON.parse(fs.readFileSync(RUTA, 'utf8')); } catch { historial = []; }
const yaVistos = new Set(historial.flatMap(d => [...(d.nuevos || []), ...(d.viejos || [])].map(v => v.id)));

const lista = [...todos.values()].map(v => ({ ...v, primeraVez: !yaVistos.has(v.id) }));
const edad = v => (v.subido ? (ahora - Date.parse(v.subido)) / DIA : Infinity);
const porVistas = (a, b) => b.vistas - a.vistas;

const nuevos = lista.filter(v => edad(v) <= cfg.diasParaSerNuevo).sort(porVistas).slice(0, cfg.maximoNuevos);
const viejos = lista.filter(v => edad(v) > cfg.diasParaSerNuevo && v.vistas >= cfg.minimoVistasViejos).sort(porVistas).slice(0, cfg.maximoViejos);

historial.unshift({ fecha: new Date(ahora).toISOString(), revisados: lista.length, nuevos, viejos });
historial = historial.slice(0, cfg.diasGuardados);

fs.mkdirSync('data', { recursive: true });
fs.writeFileSync(RUTA, JSON.stringify(historial, null, 1));
console.log(`Listo: ${lista.length} videos revisados, ${nuevos.length} nuevos de la semana, ${viejos.length} viejos que siguen virales.`);
