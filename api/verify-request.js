/* ────────────────────────────────────────────────────────────────────────
   POST /api/verify-request
   El abogado, el contador o la firma pulsa "Verificar" → registra la solicitud
   de revisión.
   Seguridad: valida que el que llama sea un profesional ASIGNADO a esa sala.

   Hace 3 cosas (service-role):
     1. Inserta una notificación `verificacion` (la ve el admin en la campanita)
     2. Postea el mensaje en `mensajes_internos` (sigue visible en el chat interno)
     3. Envía correo al admin (ADMIN_NOTIFY_EMAIL)
   Body: { roomId, clientNombre?, area? }
──────────────────────────────────────────────────────────────────────── */

import {
  SUPABASE_URL, serviceHeaders, getCallerProfile,
  lawyerAssignedToRoom, getAdminId, esProfesional,
} from './_lib/adminAuth.js'
import { sendVerificationEmail } from './_lib/mailer.js'
import { avisarPanel } from './_lib/whatsapp.js'

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }
  // clientNombre/area del body se IGNORAN a propósito: el nombre del cliente y
  // el área se leen de la BD (abajo) usando el roomId, para que la
  // notificación/correo al admin reflejen los datos reales y no lo que el
  // cliente haya podido manipular en la petición.
  const { roomId } = req.body || {}
  if (!roomId) return res.status(400).json({ error: 'Falta roomId.' })

  // 1) Autorización: profesional asignado a la sala.
  const caller = await getCallerProfile(req)
  if (!esProfesional(caller)) {
    return res.status(401).json({ error: 'No autorizado.' })
  }
  if (!(await lawyerAssignedToRoom(caller.id, roomId))) {
    return res.status(403).json({ error: 'No estás asignado a esta sala.' })
  }

  // Nombre del profesional — ya viene en getCallerProfile (antes se releía la
  // misma fila de profiles en una segunda query).
  const nombreAbogado = `${caller.nombre || ''} ${caller.apellido || ''}`.trim() || 'profesional'

  // Datos reales del cliente y del área desde la propia sala (fuente de verdad).
  let cliente = 'Anónimo'
  let areaTxt = 'Consulta'
  try {
    const rr = await fetch(
      `${SUPABASE_URL}/rest/v1/chat_rooms?id=eq.${encodeURIComponent(roomId)}` +
      `&select=client_nombre,area_derecho&limit=1`,
      { headers: serviceHeaders() },
    )
    if (rr.ok) {
      const rows = await rr.json()
      if (Array.isArray(rows) && rows[0]) {
        cliente = rows[0].client_nombre || 'Anónimo'
        areaTxt = rows[0].area_derecho || 'Consulta'
      }
    }
  } catch { /* si falla la lectura, se usan los valores por defecto */ }

  // ¿Ya pidió revisión de esta sala en la última hora? Entonces la campanita
  // y el correo siguen como siempre, pero el WhatsApp a los administradores no
  // se repite (pulsar "Verificar" varias veces no les llena el celular).
  let repetida = false
  try {
    const desde = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    const rv = await fetch(
      `${SUPABASE_URL}/rest/v1/notificaciones?tipo=eq.verificacion` +
      `&room_id=eq.${encodeURIComponent(roomId)}&lawyer_id=eq.${encodeURIComponent(caller.id)}` +
      `&created_at=gte.${encodeURIComponent(desde)}&select=id&limit=1`,
      { headers: serviceHeaders() },
    )
    const filas = rv.ok ? await rv.json() : []
    repetida = Array.isArray(filas) && filas.length > 0
  } catch { /* sin el chequeo se avisa igual */ }

  // 2) Notificación para la campanita.
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/notificaciones`, {
      method: 'POST',
      headers: serviceHeaders({ Prefer: 'return=minimal' }),
      body: JSON.stringify({
        tipo: 'verificacion', room_id: roomId, lawyer_id: caller.id,
        client_nombre: cliente, area: areaTxt,
        mensaje: `${nombreAbogado} solicita revisión del proceso.`,
      }),
    })
    if (!r.ok) throw new Error('insert notificacion')
  } catch (e) {
    return res.status(500).json({ error: 'No se pudo registrar la solicitud.' })
  }

  // 3) Mensaje en el chat interno (como hoy).
  const adminId = await getAdminId()
  if (adminId) {
    try {
      await fetch(`${SUPABASE_URL}/rest/v1/mensajes_internos`, {
        method: 'POST',
        headers: serviceHeaders({ Prefer: 'return=minimal' }),
        // Formato en líneas (Campo: valor). La primera línea es el marcador que
        // el chat interno usa para renderizarlo como tarjeta estructurada; se
        // conserva legible como texto por si algún cliente antiguo lo muestra.
        body: JSON.stringify({
          from_id: caller.id, to_id: adminId,
          mensaje:
            `Solicitud de revisión de proceso\n` +
            `Profesional: ${nombreAbogado}\n` +
            `Cliente: ${cliente}\n` +
            `Áreas de derecho: ${areaTxt}\n` +
            // La sala permite al admin saltar directo a la conversación desde
            // la tarjeta del chat interno (botón "Ver conversación").
            `Sala: ${roomId}`,
        }),
      })
    } catch { /* no bloquea */ }
  }

  // 4) Correo al admin (best-effort: si falla, la solicitud ya quedó registrada).
  try {
    const base = process.env.VITE_APP_URL || 'https://paradabridge.com'
    await sendVerificationEmail({
      nombreAbogado, nombreCliente: cliente, area: areaTxt,
      ctaUrl: `${base}/admin?tab=chats&room=${roomId}`,
    })
  } catch (e) {
    console.error('[verify-request] correo falló:', e?.message || e)
  }

  // 5) WhatsApp a cada cuenta de panel con celular (nunca lanza).
  if (!repetida) {
    await avisarPanel('admin_solicitud_revision', (c) => [c.nombreSaludo, nombreAbogado, cliente])
  }

  return res.status(200).json({ ok: true })
}
