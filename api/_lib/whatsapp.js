// ───────────────────────────────────────────────────────────────────────────
// api/_lib/whatsapp.js
//
// Envío de mensajes por WhatsApp. Es el "plan B" de los correos: cada código
// o aviso sigue saliendo por correo y, cuando hay celular, también por aquí.
// Por eso NUNCA lanza: si faltan credenciales, el celular no sirve o el
// proveedor responde error, devuelve { ok:false, error } y lo deja en los
// logs. El correo ya salió.
//
// Proveedor: la Cloud API de Meta directa (app "Parada Bridge"). Variables,
// las mismas que api/whatsapp-webhook.js:
//   WHATSAPP_TOKEN            token del usuario del sistema (o el temporal de 24 h)
//   WHATSAPP_PHONE_NUMBER_ID  identificador del número remitente (no el número)
//   WHATSAPP_GRAPH_VERSION    opcional, por defecto v25.0
//
// WhatsApp solo acepta texto libre (enviarTexto) dentro de las 24 h siguientes
// al último mensaje del destinatario. Fuera de esa ventana —códigos, avisos—
// hay que usar una PLANTILLA aprobada en WhatsApp Manager (enviarPlantilla),
// nombrada por nombre + idioma.
//
// Los avisos de la plataforma usan enviarAviso(clave, …) con las plantillas
// del catálogo (api/_lib/whatsappPlantillas.js) y avisarPanel(…) para las
// cuentas de administración. Se llaman DESPUÉS de mandar el correo y siempre
// con await: en Vercel lo que queda pendiente al responder se corta.
// ───────────────────────────────────────────────────────────────────────────

import { PLANTILLAS, IDIOMA_PLANTILLAS } from './whatsappPlantillas.js'

const TIMEOUT_MS = 10_000

// Se leen en cada llamada (no al importar) para que un script pueda cargar
// .env.local antes de usar el helper.
function credenciales() {
  return {
    token:   process.env.WHATSAPP_TOKEN || '',
    phoneId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
    version: process.env.WHATSAPP_GRAPH_VERSION || 'v25.0',
  }
}

export function whatsappConfigurado() {
  const { token, phoneId } = credenciales()
  return Boolean(token && phoneId)
}

// Celular → dígitos en formato internacional sin "+", como lo pide Meta.
//   '310 123 4567' / '+57 310…' / '57310…' / '0310…' / '0057310…' → '573101234567'
//   '+1 415 555 0100' → '14155550100' (otro país: se respeta tal cual)
// Devuelve null cuando no parece un número al que se pueda escribir.
export function aE164(celular) {
  let d = String(celular ?? '').replace(/\D/g, '')
  if (!d) return null
  if (d.startsWith('0057')) d = d.slice(4)
  else if (d.length === 11 && d[0] === '0') d = d.slice(1)
  if (d.length === 10 && d[0] === '3') return '57' + d
  if (d.length === 12 && d.startsWith('573')) return d
  if (d.length >= 11 && d.length <= 15 && d[0] !== '0') return d
  return null
}

// fetch con tiempo límite; devuelve { res, data } o lanza (lo atrapan los enviar*).
async function pedir(url, opciones) {
  const ctrl  = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const res  = await fetch(url, { ...opciones, signal: ctrl.signal })
    const data = await res.json().catch(() => ({}))
    return { res, data }
  } finally {
    clearTimeout(timer)
  }
}

function errorDeRed(err, quien) {
  const error = err?.name === 'AbortError'
    ? `${quien} no respondió en ${TIMEOUT_MS / 1000} s`
    : (err?.message || String(err))
  console.error(`[whatsapp] Falló la petición a ${quien}:`, error)
  return { ok: false, status: 0, error }
}

// ── Meta ────────────────────────────────────────────────────────────────────
async function enviarMeta(payload) {
  const { token, phoneId, version } = credenciales()
  try {
    const { res, data } = await pedir(`https://graph.facebook.com/${version}/${phoneId}/messages`, {
      method:  'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body:    JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...payload }),
    })
    if (!res.ok) {
      const e = data?.error || {}
      const error = [e.code, e.message, e.error_data?.details].filter(Boolean).join(' · ') || `HTTP ${res.status}`
      console.error('[whatsapp] Meta rechazó el envío:', error)
      return { ok: false, status: res.status, codigo: e.code ?? null, error }
    }
    return {
      ok:     true,
      status: res.status,
      id:     data?.messages?.[0]?.id   || null,
      waId:   data?.contacts?.[0]?.wa_id || null, // el número tal como Meta lo resolvió
    }
  } catch (err) {
    return errorDeRed(err, 'Meta')
  }
}

function sinCredenciales() {
  console.error('[whatsapp] Sin WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID; no se envía.')
  return { ok: false, status: 0, error: 'sin_credenciales' }
}

// Plantilla aprobada.
//   nombre      → nombre de la plantilla (p. ej. 'hello_world', 'codigo_verificacion')
//   idioma      → código de idioma con el que se aprobó ('es', 'es_CO', 'en_US'…)
//   parametros  → valores de {{1}}, {{2}}… del cuerpo, en orden
//   botones     → [{ tipo: 'url' | 'copiar' | 'respuesta', indice: 0, valor: '…' }]
//                 'copiar' es el botón "Copiar código" de las plantillas de
//                 autenticación (Meta lo envía como botón url con el código).
//   video       → URL pública del video del encabezado, si la plantilla lo lleva
//   componentes → arreglo crudo de Meta, por si algo no lo cubre lo anterior
export async function enviarPlantilla({ to, nombre, idioma = 'es', parametros = [], botones = [], video, componentes }) {
  const destino = aE164(to)
  if (!destino) return { ok: false, status: 0, error: `celular inválido: ${to}` }
  if (!whatsappConfigurado()) return sinCredenciales()
  if (!nombre) return { ok: false, status: 0, error: 'plantilla sin nombre' }
  const comps = componentes || [
    ...(video
      ? [{ type: 'header', parameters: [{ type: 'video', video: { link: String(video) } }] }]
      : []),
    ...(parametros.length
      ? [{ type: 'body', parameters: parametros.map((t) => ({ type: 'text', text: String(t) })) }]
      : []),
    ...botones.map((b) => ({
      type:     'button',
      sub_type: b.tipo === 'respuesta' ? 'quick_reply' : 'url',
      index:    String(b.indice ?? 0),
      parameters: [
        b.tipo === 'respuesta'
          ? { type: 'payload', payload: String(b.valor) }
          : { type: 'text',    text:    String(b.valor) },
      ],
    })),
  ]

  return enviarMeta({
    to:   destino,
    type: 'template',
    template: {
      name:     nombre,
      language: { code: idioma },
      ...(comps.length ? { components: comps } : {}),
    },
  })
}

// Texto libre: solo llega dentro de la ventana de 24 h (ver cabecera).
export async function enviarTexto({ to, texto, vistaPrevia = false }) {
  const destino = aE164(to)
  if (!destino) return { ok: false, status: 0, error: `celular inválido: ${to}` }
  const body = String(texto ?? '').trim().slice(0, 4096)
  if (!body) return { ok: false, status: 0, error: 'texto vacío' }

  if (!whatsappConfigurado()) return sinCredenciales()
  return enviarMeta({ to: destino, type: 'text', text: { body, preview_url: vistaPrevia } })
}

// ── Avisos del catálogo ─────────────────────────────────────────────────────
// Meta rechaza un parámetro vacío, con saltos de línea o tabulaciones, o con
// más de cuatro espacios seguidos: se aplana y un vacío pasa a "—".
function parametroSeguro(v) {
  const t = String(v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim()
  return (t || '—').slice(0, 1000)
}

// clave  → nombre de la plantilla en PLANTILLAS
// to     → celular en cualquier formato que entienda aE164 (o vacío: no manda)
// params → valores de {{1}}, {{2}}… en el orden de PLANTILLAS[clave].params
// boton  → parte variable de la URL del botón, si la plantilla la tiene
// Sin celular o sin credenciales vuelve en silencio: antes de configurar
// WhatsApp en Vercel cada correo dejaría un error en los logs.
export async function enviarAviso(clave, { to, params = [], boton } = {}) {
  const def = PLANTILLAS[clave]
  if (!def) {
    console.error(`[whatsapp] Plantilla desconocida: ${clave}`)
    return { ok: false, status: 0, error: 'plantilla_desconocida' }
  }
  if (!to) return { ok: false, status: 0, error: 'sin_celular' }
  if (!whatsappConfigurado()) return { ok: false, status: 0, error: 'sin_credenciales' }
  return enviarPlantilla({
    to,
    nombre: clave,
    idioma: IDIOMA_PLANTILLAS,
    parametros: params.map(parametroSeguro),
    botones: boton != null && boton !== '' ? [{ tipo: 'url', indice: 0, valor: String(boton) }] : [],
    video: def.video?.url,
  })
}

// Aviso a TODAS las cuentas de panel (superadmin y admin) con celular en
// profiles.telefono: puede haber varias y cada una tiene el suyo.
// paramsDe(cuenta) arma los parámetros con el nombre de cada una.
export async function avisarPanel(clave, paramsDe) {
  if (!whatsappConfigurado()) return { enviados: 0 }
  const url  = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const llave = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !llave) return { enviados: 0 }
  let cuentas = []
  try {
    const res = await fetch(
      `${url}/rest/v1/profiles?rol=in.(superadmin,admin)&telefono=not.is.null&select=nombre,apellido,username,telefono`,
      { headers: { apikey: llave, Authorization: `Bearer ${llave}` } },
    )
    cuentas = res.ok ? await res.json() : []
  } catch (err) {
    console.error('[whatsapp] No se pudieron leer las cuentas de panel:', err?.message || err)
    return { enviados: 0 }
  }
  const resultados = await Promise.allSettled(
    (Array.isArray(cuentas) ? cuentas : []).map((c) => {
      const nombre = (c.nombre || '').trim() || (c.username ? `@${c.username}` : 'equipo')
      return enviarAviso(clave, { to: c.telefono, params: paramsDe({ ...c, nombreSaludo: nombre }) })
    }),
  )
  return { enviados: resultados.filter((r) => r.status === 'fulfilled' && r.value?.ok).length }
}

// Primer nombre para saludar ("Laura Gómez" → "Laura").
export function primerNombre(...partes) {
  const t = partes.map((x) => String(x || '').trim()).find(Boolean) || ''
  return t.split(/\s+/)[0] || ''
}
