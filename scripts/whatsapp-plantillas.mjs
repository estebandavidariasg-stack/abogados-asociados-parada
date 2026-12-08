/* ────────────────────────────────────────────────────────────────────────
   Plantillas de WhatsApp de la plataforma (catálogo en
   api/_lib/whatsappPlantillas.js) frente a las de la cuenta de WhatsApp
   Business de Meta.

   Uso:
     node scripts/whatsapp-plantillas.mjs
         → muestra el estado de cada plantilla del catálogo en Meta
           (APPROVED / PENDING / REJECTED + motivo, o "no creada").
     node scripts/whatsapp-plantillas.mjs --crear
         → crea en Meta las que faltan y las deja en revisión. No toca las
           que ya existen (para cambiar un texto aprobado se edita en
           WhatsApp Manager o se crea con otro nombre).
     node scripts/whatsapp-plantillas.mjs --crear consulta_recibida pqr_radicada
         → solo esas.

   Requiere WHATSAPP_TOKEN (usuario del sistema con
   whatsapp_business_management) y WHATSAPP_WABA_ID en .env / .env.local.
   Sirve igual para otra empresa: se cambian las variables.

   Plantilla con video en el encabezado (`video` en el catálogo): al crearla
   se sube el archivo a Meta como muestra (API de subida reanudable de la app;
   el id de la app sale del propio token, o de WHATSAPP_APP_ID si está).
──────────────────────────────────────────────────────────────────────── */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

// ── Carga simple de variables de un archivo .env (misma que send-test-emails) ──
function loadEnv(file) {
  const p = path.join(ROOT, file)
  if (!fs.existsSync(p)) return {}
  const out = {}
  for (const raw of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq === -1) continue
    const key = line.slice(0, eq).trim()
    let val = line.slice(eq + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    out[key] = val
  }
  return out
}
const env = { ...loadEnv('.env'), ...loadEnv('.env.local') }
for (const [k, v] of Object.entries(env)) if (process.env[k] === undefined) process.env[k] = v

const { PLANTILLAS, IDIOMA_PLANTILLAS } = await import('../api/_lib/whatsappPlantillas.js')

const TOKEN   = process.env.WHATSAPP_TOKEN || ''
const WABA    = process.env.WHATSAPP_WABA_ID || ''
const VERSION = process.env.WHATSAPP_GRAPH_VERSION || 'v25.0'
if (!TOKEN || !WABA) {
  console.error('Faltan WHATSAPP_TOKEN y/o WHATSAPP_WABA_ID en .env.local.')
  process.exit(1)
}

const args   = process.argv.slice(2)
const crear  = args.includes('--crear')
const solo   = args.filter((a) => !a.startsWith('--'))
const desconocidas = solo.filter((n) => !PLANTILLAS[n])
if (desconocidas.length) {
  console.error(`No están en el catálogo: ${desconocidas.join(', ')}`)
  process.exit(2)
}
const nombres = solo.length ? solo : Object.keys(PLANTILLAS)

async function graph(ruta, opciones = {}) {
  const res = await fetch(`https://graph.facebook.com/${VERSION}/${ruta}`, {
    ...opciones,
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', ...(opciones.headers || {}) },
  })
  const data = await res.json().catch(() => ({}))
  return { ok: res.ok, status: res.status, data }
}

// Lo que ya hay en Meta, por nombre + idioma.
async function existentes() {
  const mapa = new Map()
  let ruta = `${WABA}/message_templates?fields=name,language,status,category,rejected_reason&limit=200`
  while (ruta) {
    const r = await graph(ruta)
    if (!r.ok) {
      const e = r.data?.error || {}
      throw new Error(`No se pudieron leer las plantillas (${e.code ?? r.status} · ${e.message ?? ''})`)
    }
    for (const t of r.data.data || []) mapa.set(`${t.name}|${t.language}`, t)
    const sig = r.data.paging?.next
    ruta = sig ? sig.replace(/^https:\/\/graph\.facebook\.com\/v[\d.]+\//, '') : null
  }
  return mapa
}

// Sube un archivo con la API de subida reanudable y devuelve el "handle" que
// Meta pide como ejemplo del encabezado de una plantilla con video o imagen.
async function subirMuestra(rutaRelativa, tipo) {
  const archivo = path.join(ROOT, rutaRelativa)
  if (!fs.existsSync(archivo)) throw new Error(`No existe ${rutaRelativa}`)
  const bytes = fs.readFileSync(archivo)

  let appId = process.env.WHATSAPP_APP_ID || ''
  if (!appId) {
    const d = await graph(`debug_token?input_token=${encodeURIComponent(TOKEN)}`)
    appId = d.data?.data?.app_id || ''
    if (!appId) throw new Error('No se pudo saber el id de la app (pon WHATSAPP_APP_ID en .env.local)')
  }

  const q = new URLSearchParams({ file_name: path.basename(archivo), file_length: String(bytes.length), file_type: tipo })
  const sesion = await graph(`${appId}/uploads?${q}`, { method: 'POST' })
  if (!sesion.ok || !sesion.data?.id) {
    const e = sesion.data?.error || {}
    throw new Error(`No se abrió la subida (${e.code ?? sesion.status} · ${e.message ?? ''})`)
  }
  const res = await fetch(`https://graph.facebook.com/${VERSION}/${sesion.data.id}`, {
    method: 'POST',
    headers: { Authorization: `OAuth ${TOKEN}`, file_offset: '0' },
    body: bytes,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.h) {
    const e = data?.error || {}
    throw new Error(`Meta no recibió el archivo (${e.code ?? res.status} · ${e.message ?? ''})`)
  }
  return data.h
}

const ESTADO = {
  APPROVED: 'aprobada', PENDING: 'en revisión', REJECTED: 'RECHAZADA',
  PAUSED: 'pausada', DISABLED: 'desactivada', IN_APPEAL: 'en apelación',
}

const hay = await existentes()
let fallas = 0

for (const nombre of nombres) {
  const def   = PLANTILLAS[nombre]
  const clave = `${nombre}|${IDIOMA_PLANTILLAS}`
  const ya    = hay.get(clave)

  if (ya) {
    const motivo = ya.rejected_reason && ya.rejected_reason !== 'NONE' ? ` · motivo ${ya.rejected_reason}` : ''
    const cat = ya.category && ya.category !== def.categoria ? ` · Meta la puso en ${ya.category}` : ''
    console.log(`${nombre.padEnd(32)} ${ESTADO[ya.status] || ya.status}${cat}${motivo}`)
    continue
  }
  if (!crear) {
    console.log(`${nombre.padEnd(32)} no creada`)
    continue
  }

  let componentes = def.componentes
  if (def.video) {
    try {
      const handle = await subirMuestra(def.video.archivo, 'video/mp4')
      componentes = [{ type: 'HEADER', format: 'VIDEO', example: { header_handle: [handle] } }, ...componentes]
    } catch (err) {
      fallas++
      console.log(`${nombre.padEnd(32)} NO se creó · ${err.message}`)
      continue
    }
  }

  const r = await graph(`${WABA}/message_templates`, {
    method: 'POST',
    body: JSON.stringify({
      name: nombre,
      language: IDIOMA_PLANTILLAS,
      category: def.categoria,
      components: componentes,
    }),
  })
  if (r.ok) {
    console.log(`${nombre.padEnd(32)} creada → ${ESTADO[r.data.status] || r.data.status}${r.data.category && r.data.category !== def.categoria ? ` · Meta la puso en ${r.data.category}` : ''}`)
  } else {
    fallas++
    const e = r.data?.error || {}
    console.log(`${nombre.padEnd(32)} NO se creó · ${[e.code, e.error_subcode, e.error_user_title, e.error_user_msg || e.message].filter(Boolean).join(' · ')}`)
  }
}

if (!crear) console.log('\n(Para crear las que faltan: node scripts/whatsapp-plantillas.mjs --crear)')
process.exitCode = fallas ? 1 : 0
