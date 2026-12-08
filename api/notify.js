import nodemailer from 'nodemailer'
import crypto from 'node:crypto'
import { renderEmailHtml, renderShell, infoBox, emailButton, codeBox, em, C, FONT_SERIF, FONT_SANS } from './_lib/emailTemplate.js'
import { renderTrazabilidadEmail, asuntoTrazabilidad } from './_lib/emailTrazabilidad.js'
import { getCallerProfile, lawyerAssignedToRoom, esProfesional } from './_lib/adminAuth.js'
// WhatsApp = copia de cada correo (plan B). Va después del sendMail y nunca
// lanza: si falla, el correo ya salió y la respuesta no cambia.
import { enviarAviso, avisarPanel, primerNombre, whatsappConfigurado } from './_lib/whatsapp.js'

const ADMIN_NOTIFY_EMAIL = process.env.ADMIN_NOTIFY_EMAIL || 'abogadosyasociados.parada@gmail.com'

// Cuenta de panel: 'superadmin' o 'admin'. El admin hace todo lo operativo;
// lo único exclusivo del superadmin es gestionar cuentas de panel y roles
// (crear_admin, editar_cuenta_panel, borrar_cuenta_panel), que NO usan esto.
const esPanel = (c) => c?.rol === 'superadmin' || c?.rol === 'admin'

// Escapa texto del usuario antes de meterlo en el HTML del correo (evita que
// un mensaje con < > rompa el layout o inyecte marcado).
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.GMAIL_USER,
    pass: process.env.GMAIL_PASS,
  },
})

const SITE_BASE = 'https://paradabridge.com'

const SUPABASE_URL =
  process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
// Un solo patron de correo para todo el archivo: tenerlo repetido en linea
// fue justo como se colo una version rota (sin las barras de escape).
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY

/* ── Resuelve email de profesional por su ID, usando service role ─────────
   El frontend ya NO descarga `email` en sus consultas de `profiles` (era un
   leak: cualquier visitante anónimo veía la lista completa de correos al
   abrir la home). Acá lo resolvemos server-side, sin tocar al cliente. */
async function resolveProfessionalEmail(lawyerId) {
  if (!lawyerId || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return null
  try {
    const url =
      `${SUPABASE_URL}/rest/v1/profiles` +
      `?id=eq.${encodeURIComponent(lawyerId)}` +
      `&select=email,nombre,apellido,rol,username,telefono&limit=1`
    const res = await fetch(url, {
      headers: {
        apikey:        SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      },
    })
    if (!res.ok) return null
    const rows = await res.json()
    return Array.isArray(rows) && rows[0] ? rows[0] : null
  } catch (err) {
    console.error('[notify] resolveProfessionalEmail failed:', err)
    return null
  }
}

// Lee nombre del cliente y área desde la sala (service role). Se usa para que
// las notificaciones al profesional muestren datos REALES de la BD y no lo que
// venga en el body (que en el flujo anónimo no es de confianza).
async function resolveRoomInfo(roomId) {
  if (!roomId || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return null
  try {
    const url =
      `${SUPABASE_URL}/rest/v1/chat_rooms` +
      `?id=eq.${encodeURIComponent(roomId)}` +
      `&select=client_nombre,area_derecho,created_at&limit=1`
    const res = await fetch(url, {
      headers: {
        apikey:        SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      },
    })
    if (!res.ok) return null
    const rows = await res.json()
    return Array.isArray(rows) && rows[0] ? rows[0] : null
  } catch (err) {
    console.error('[notify] resolveRoomInfo failed:', err)
    return null
  }
}

// CTA URL builder ──────────────────────────────────────────────────────────
function buildCtaUrl(recipientRole, codigoReferencia) {
  switch (recipientRole) {
    case 'lawyer':
      return `${SITE_BASE}/?loginModal=true`
    case 'client':
      return codigoReferencia
        ? `${SITE_BASE}/chat?ref=${encodeURIComponent(codigoReferencia)}`
        : `${SITE_BASE}/chat`
    case 'superadmin':
      return `${SITE_BASE}/admin`
    default:
      return SITE_BASE
  }
}

// {{2}} de la plantilla cuenta_aprobada ("Ya puedes entrar a tu panel y …").
function siguientePasoAprobacion(rol) {
  if (rol === 'firma')  return 'registrar a tu Director'
  if (rol === 'gestor') return 'esperar tu código de gestor'
  return 'empezar a recibir consultas'
}

// Saludo de WhatsApp: primer nombre, o el @usuario (gestores sin nombre).
function saludoDe(p) {
  return primerNombre(p?.nombre) || (p?.username ? `@${p.username}` : '')
}

function emailAbogado({ nombreAbogado, nombreCliente, area, ctaUrl }) {
  const subjectLine = `Nueva consulta pendiente: ${area}`
  return {
    subject: subjectLine,
    html: renderEmailHtml({
      subjectLine,
      preheader: `${esc(nombreCliente)} espera tu respuesta.`,
      greetingHtml: `Estimado/a <strong style="color:#6d3c1b;font-weight:700;">${esc(nombreAbogado)}</strong>,`,
      bodyHtml: `Tienes una nueva consulta pendiente por parte de <strong style="color:#6d3c1b;font-weight:700;">${esc(nombreCliente)}</strong> en el área de <strong style="color:#6d3c1b;font-weight:700;">${esc(area)}</strong>. Ingresa a la plataforma para atenderla a la brevedad posible.`,
      ctaLabel: 'Ver consulta',
      ctaUrl,
    }),
  }
}

function emailInactividad({ nombreAbogado, nombreCliente, area, createdAt, ctaUrl }) {
  const subjectLine = 'Consulta sin atender: acción requerida'
  const fechaCreacion = createdAt
    ? new Date(createdAt).toLocaleDateString('es-CO', {
        day: 'numeric', month: 'long', year: 'numeric',
      })
    : null
  return {
    subject: subjectLine,
    html: renderEmailHtml({
      subjectLine,
      preheader: `${esc(nombreCliente)} lleva +24 h sin respuesta.`,
      greetingHtml: `Estimado/a <strong style="color:#6d3c1b;font-weight:700;">${esc(nombreAbogado)}</strong>,`,
      bodyHtml:
        `Tienes una consulta de <strong style="color:#6d3c1b;font-weight:700;">${esc(nombreCliente)}</strong>` +
        (area ? ` en el área de <strong style="color:#6d3c1b;font-weight:700;">${esc(area)}</strong>` : '') +
        (fechaCreacion ? ` (abierta el ${fechaCreacion})` : '') +
        ` sin actividad por más de 24 horas. ` +
        `El equipo administrativo te solicita ingresar a la plataforma y dar respuesta lo antes posible. ` +
        `Si la consulta ya no requiere tu atención, márcala como cerrada.`,
      ctaLabel: 'Atender consulta',
      ctaUrl,
    }),
  }
}

function emailAprobado({ nombreAbogado, rol, ctaUrl }) {
  const rolLabel = rol === 'contador' ? 'contador' : rol === 'firma' ? 'firma' : 'abogado'
  const subjectLine = 'Tu cuenta fue aprobada'
  return {
    subject: subjectLine,
    html: renderEmailHtml({
      subjectLine,
      preheader: 'Ya apareces en la plataforma. Ingresa para empezar.',
      greetingHtml: `Estimado/a <strong style="color:#6d3c1b;font-weight:700;">${esc(nombreAbogado)}</strong>,`,
      bodyHtml:
        `Tu cuenta como <strong style="color:#6d3c1b;font-weight:700;">${rolLabel}</strong> en Parada Bridge ya fue aprobada. ` +
        `Desde ahora apareces en la plataforma y los clientes pueden encontrarte y escribirte. ` +
        `Ingresa para completar tu perfil y empezar a atender consultas.`,
      ctaLabel: 'Ingresar a mi cuenta',
      ctaUrl,
    }),
  }
}

// Aprobación con el COMPROMISO del profesional. Mismo texto que el mensaje
// que el panel deja en el chat interno; vive aquí para que el correo no
// dependa de lo que mande el navegador.
const TEXTO_COMPROMISO =
  'Fuiste aprobado en Parada Bridge. Tu compromiso: debes cobrar la consulta, ' +
  'no puedes enviar datos de contacto al cliente dentro del chat, y si vas a enviar ' +
  'un archivo o poder, adjúntalo por el chat de la plataforma.'

// Rango de la consulta, igual para abogado y contador. ESPEJO de COBRO_MINIMO
// y COBRO_MAXIMO de src/lib/cobroAsesoria.js (esta función no puede importar
// del front): si cambia uno, cambia el otro.
const COBRO_MINIMO = 50000
const COBRO_MAXIMO = 150000
const pesos = (n) => `$${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`
const RANGO_COBRO = `${pesos(COBRO_MINIMO)} a ${pesos(COBRO_MAXIMO)}`

function emailAprobacion({ nombre, rol, ctaUrl }) {
  const rolLabel = rol === 'contador' ? 'contador' : 'abogado'
  const subjectLine = 'Fuiste aprobado en Parada Bridge'
  const b = (t) => `<strong style="color:#6d3c1b;font-weight:700;">${t}</strong>`
  // La firma no atiende consultas ella misma: se le explica el paso que sigue
  // (mismo texto que le queda en el chat interno desde el panel).
  if (rol === 'firma') {
    const asunto = 'Tu firma fue aprobada en Parada Bridge'
    return {
      subject: asunto,
      html: renderEmailHtml({
        subjectLine: asunto,
        preheader: 'El siguiente paso es registrar a tu Director.',
        greetingHtml: `Hola ${b(esc(nombre))},`,
        bodyHtml:
          `${b('¡Bienvenido a Parada Bridge!')} Tu firma ya está aprobada.<br><br>` +
          `${b('Cómo sigue desde aquí')}<br><br>` +
          `&bull; ${b('Registra a tu Director.')} Es obligatorio y sin él la firma no aparece en el inicio.<br>` +
          `&bull; Luego registra a tus ${b('aliados y colaboradores')}. Son perfiles informativos que se muestran en la tarjeta de tu firma.<br>` +
          `&bull; ${b('Todas las consultas le llegan a la firma.')} Tú las atiendes y las cobras desde tu panel, con las reglas de cualquier profesional de la plataforma.<br><br>` +
          `Este mismo mensaje te queda en tu chat interno con la administración.`,
        ctaLabel: 'Entrar a mi firma',
        ctaUrl,
      }),
    }
  }
  // El gestor no atiende consultas: recibe solo la bienvenida (mismo texto que
  // le queda en el chat interno desde el panel de administración).
  if (rol === 'gestor') {
    const asunto = 'Bienvenido a Parada Bridge'
    return {
      subject: asunto,
      html: renderEmailHtml({
        subjectLine: asunto,
        preheader: 'Tu cuenta de gestor ya está activa.',
        greetingHtml: `Hola ${b(esc(nombre))},`,
        bodyHtml:
          `${b('¡Bienvenido a Parada Bridge!')} Tu cuenta de ${b('gestor')} ya está activa.<br><br>` +
          `${b('Cómo sigue desde aquí:')}<br><br>` +
          `&bull; La administración te asigna tu ${b('código de referencia')}.<br>` +
          `&bull; Lo verás en tu perfil junto a su ${b('código QR')}, listo para compartir.<br>` +
          `&bull; Cada consulta que llegue con tu código queda a tu nombre, y desde ahí sigues tus casos y tus comisiones.<br><br>` +
          `Este mismo mensaje te queda en tu chat interno con la administración.`,
        ctaLabel: 'Entrar a mi perfil',
        ctaUrl,
      }),
    }
  }
  return {
    subject: subjectLine,
    html: renderEmailHtml({
      subjectLine,
      preheader: 'Tu cuenta ya está activa. Lee tu compromiso antes de atender la primera consulta.',
      greetingHtml: `Estimado/a ${b(esc(nombre))},`,
      bodyHtml:
        `${b('¡Bienvenido a Parada Bridge!')} Tu cuenta como ${b(rolLabel)} ya está aprobada ` +
        `y tu perfil ya aparece en el inicio.<br><br>` +
        `${b('Tres acuerdos antes de tu primera consulta:')}<br><br>` +
        `&bull; ${b('Cobra la consulta.')} El valor va de ${b(RANGO_COBRO)}: tú lo defines dentro de ese rango y lo confirmas con el cliente antes de empezar.<br>` +
        `&bull; ${b('No compartas datos de contacto')} dentro del chat: ni teléfonos, ni correos, ni redes.<br>` +
        `&bull; ${b('Envía los archivos y poderes por el chat')} de la plataforma, así queda el respaldo.<br><br>` +
        `Este mismo mensaje te queda en tu chat interno con la administración.`,
      ctaLabel: 'Ingresar a mi cuenta',
      ctaUrl,
    }),
  }
}

// Cuenta de administración creada desde el panel: correo con la contraseña
// temporal. Solo se manda al correo recién creado (nunca vuelve al navegador).
function emailCuentaAdmin({ nombre, email, password, ctaUrl }) {
  const subjectLine = 'Tu cuenta de administración en Parada Bridge'
  const b = (t) => `<strong style="color:#6d3c1b;font-weight:700;">${t}</strong>`
  return {
    subject: subjectLine,
    html: renderEmailHtml({
      subjectLine,
      preheader: 'Ya puedes entrar al panel de administración con tu contraseña temporal.',
      greetingHtml: `Hola ${b(esc(nombre))},`,
      bodyHtml:
        `Te crearon una cuenta de ${b('superadministrador')} en Parada Bridge.<br><br>` +
        `Entra con tu correo ${b(esc(email))} y esta contraseña temporal:` +
        codeBox(esc(password)) +
        `Al ingresar, cámbiala por una propia desde ${b('¿Olvidaste tu contraseña?')} en la pantalla de acceso. ` +
        `Si no esperabas esta cuenta, escribe a gerencia@paradabridge.com.`,
      ctaLabel: 'Entrar al panel',
      ctaUrl,
    }),
  }
}

// Contraseña temporal: 12 caracteres de un alfabeto sin ambigüedades (sin
// 0/O, 1/l/I), con al menos una mayúscula, una minúscula y un dígito para
// pasar las reglas del formulario de acceso. CSPRNG (randomInt).
function passwordTemporal() {
  const MAY = 'ABCDEFGHJKLMNPQRSTUVWXYZ', MIN = 'abcdefghjkmnpqrstuvwxyz', DIG = '23456789'
  const ALL = MAY + MIN + DIG
  const pick = (s) => s[crypto.randomInt(0, s.length)]
  const chars = [pick(MAY), pick(MIN), pick(DIG)]
  while (chars.length < 12) chars.push(pick(ALL))
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]
  }
  return chars.join('')
}

// El administrador escribió por el chat interno → aviso al profesional.
function emailMensajeInterno({ nombreProfesional, ctaUrl }) {
  const subjectLine = 'El administrador te escribió en Parada Bridge'
  return {
    subject: subjectLine,
    html: renderEmailHtml({
      subjectLine,
      preheader: 'Tienes un mensaje nuevo en tu chat interno.',
      greetingHtml: `Estimado/a <strong style="color:#6d3c1b;font-weight:700;">${esc(nombreProfesional)}</strong>,`,
      bodyHtml:
        `El equipo administrativo de Parada Bridge te envió un mensaje por el ` +
        `<strong style="color:#6d3c1b;font-weight:700;">chat interno</strong> de la plataforma. ` +
        `Ingresa a tu perfil para leerlo y responder.`,
      ctaLabel: 'Leer mensaje',
      ctaUrl,
    }),
  }
}

function emailRechazado({ nombreAbogado, rol, ctaUrl, cuentaEliminada }) {
  const rolLabel = rol === 'contador' ? 'contador' : rol === 'gestor' ? 'gestor' : rol === 'firma' ? 'firma' : 'abogado'
  const subjectLine = 'Sobre tu solicitud de registro'
  return {
    subject: subjectLine,
    html: renderEmailHtml({
      subjectLine,
      preheader: 'Ya revisamos tu cuenta; te contamos el resultado.',
      greetingHtml: `Estimado/a <strong style="color:#6d3c1b;font-weight:700;">${esc(nombreAbogado)}</strong>,`,
      bodyHtml:
        `Revisamos tu solicitud de registro como <strong style="color:#6d3c1b;font-weight:700;">${rolLabel}</strong> en Parada Bridge y, por ahora, no fue aprobada. ` +
        (cuentaEliminada
          ? `Si hubo un error en los datos, puedes <strong style="color:#6d3c1b;font-weight:700;">registrarte de nuevo con el mismo correo</strong> corrigiendo la información. `
          : '') +
        `Si consideras que se trata de un error o deseas enviar información adicional, puedes escribirnos por los canales oficiales que encuentras en nuestro sitio.`,
      ctaLabel: 'Visitar el sitio',
      ctaUrl,
    }),
  }
}

// El gestor acaba de recibir su código de referencia. Lleva el código bien
// visible, el QR (si el cliente de correo carga imágenes; si no, el código de
// arriba basta) y el enlace al panel para descargar la tarjeta imprimible.
function emailGestorCodigo({ nombre, codigo }) {
  const subjectLine = `Tu código de gestor: ${codigo}`
  const destino = `${SITE_BASE}/#chat?codigo=${encodeURIComponent(codigo)}`
  const qr = `https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=${encodeURIComponent(destino)}&color=1A1A2E&bgcolor=FAFAFA&margin=2&qzone=1`
  const saludo = nombre ? `Estimado/a ${em(esc(nombre))},` : 'Estimado/a gestor,'

  const caja =
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 8px;">
       <tr>
         <td align="center" style="background-color:#fcf6f1;border:2px solid ${C.gold};border-radius:12px;padding:20px 14px;">
           <div style="font-family:${FONT_SANS};font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:${C.muted};margin-bottom:8px;">Tu código</div>
           <div style="font-family:${FONT_SERIF};font-size:24px;font-weight:700;color:${C.navy};letter-spacing:3px;line-height:1.2;white-space:nowrap;">${esc(codigo)}</div>
         </td>
       </tr>
     </table>`

  const qrBloque =
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 4px;">
       <tr>
         <td align="center">
           <img src="${qr}" width="160" height="160" alt="Código QR de ${esc(codigo)}"
                style="display:block;border:1px solid #e9dfd3;border-radius:10px;background-color:#fafafa;" />
           <div style="font-family:${FONT_SANS};font-size:12px;color:${C.muted};margin-top:10px;">
             Al escanearlo, la persona entra a la consulta con tu código ya puesto.
           </div>
         </td>
       </tr>
     </table>`

  const inner =
    `<p style="margin:0 0 16px;font-size:16px;line-height:1.6;color:${C.navy};">${saludo}</p>
     <h1 style="margin:0 0 12px;font-family:${FONT_SANS};font-size:19px;font-weight:700;color:${C.navy};line-height:1.35;">Ya tienes tu código de gestor</h1>
     <div style="margin:0 0 4px;font-size:15px;line-height:1.75;color:${C.body};text-align:justify;">
       Este es tu código de referencia. Cada consulta que entre con él queda a tu nombre y genera tu comisión.
     </div>
     ${caja}
     ${qrBloque}
     <div style="margin:18px 0 0;font-size:15px;line-height:1.75;color:${C.body};text-align:justify;">
       En tu panel puedes descargar la tarjeta lista para imprimir y seguir, una por una, las consultas que entren por tu código.
     </div>
     <div style="text-align:center;margin-top:26px;">${emailButton('Ir a mi panel', `${SITE_BASE}/perfil-gestor`)}</div>`

  return {
    subject: subjectLine,
    html: renderShell({ subjectLine, preheader: `Tu código es ${codigo}`, innerHtml: inner }),
  }
}

// Confirmación al CLIENTE con su número de radicado. Los datos salen de la
// fila `pqr` (resuelta server-side por radicado), nunca del navegador.
function emailPqrRadicado({ tipo, radicado, mensaje, fecha }) {
  const tipoLabel = tipo === 'queja' ? 'Queja' : tipo === 'reclamo' ? 'Reclamo' : 'Petición'
  const subjectLine = `Radicado ${radicado} · ${tipoLabel} recibida`
  const campo = (label, value) =>
    `<p style="margin:0 0 2px;font-size:11px;letter-spacing:0.06em;text-transform:uppercase;color:${C.muted};">${label}</p>
     <p style="margin:0 0 12px;font-size:14px;color:${C.navy};font-weight:600;">${esc(value) || '—'}</p>`
  const inner =
    `<p style="margin:0 0 18px;font-size:15px;line-height:1.7;color:${C.body};text-align:center;">
       Recibimos tu ${tipoLabel.toLowerCase()}. Este es tu número de radicado para hacer seguimiento:
     </p>
     ${codeBox(radicado)}
     ${infoBox(
       campo('Tipo de solicitud', tipoLabel) +
       campo('Fecha de radicación', fecha) +
       `<p style="margin:6px 0 2px;font-size:11px;letter-spacing:0.06em;text-transform:uppercase;color:${C.muted};">Resumen</p>
        <p style="margin:0;font-size:14px;line-height:1.6;color:${C.body};white-space:pre-wrap;">${esc(mensaje)}</p>`
     )}
     <p style="margin:22px 0 0;font-size:13px;line-height:1.7;color:${C.muted};text-align:center;">
       Nuestro equipo la revisará y te responderá por este mismo correo. Conserva el radicado para cualquier consulta.
     </p>`
  return {
    subject: subjectLine,
    html: renderShell({ subjectLine, preheader: `Tu radicado es ${radicado}.`, innerHtml: inner }),
  }
}

// PQR del cliente al equipo administrativo. Ficha con los datos + el mensaje.
function emailPqr({ tipo, clientNombre, clientEmail, codigoReferencia, radicado, mensaje, ctaUrl }) {
  const tipoLabel = tipo === 'queja' ? 'Queja' : tipo === 'reclamo' ? 'Reclamo' : 'Petición'
  const subjectLine = `Nueva PQR: ${tipoLabel}`
  const campo = (label, value) =>
    `<p style="margin:0 0 2px;font-size:11px;letter-spacing:0.06em;text-transform:uppercase;color:${C.muted};">${label}</p>
     <p style="margin:0 0 12px;font-size:14px;color:${C.navy};font-weight:600;">${esc(value) || '—'}</p>`
  const inner =
    `<p style="margin:0 0 22px;font-size:15px;line-height:1.7;color:${C.body};text-align:center;">
       Un cliente envió una <strong style="color:#6d3c1b;font-weight:700;">${tipoLabel.toLowerCase()}</strong> desde la plataforma.
     </p>
     ${infoBox(
       (radicado ? campo('Radicado', radicado) : '') +
       campo('Cliente', clientNombre) +
       campo('Correo', clientEmail) +
       (codigoReferencia ? campo('Referencia', codigoReferencia) : '') +
       `<p style="margin:6px 0 2px;font-size:11px;letter-spacing:0.06em;text-transform:uppercase;color:${C.muted};">Mensaje</p>
        <p style="margin:0;font-size:14px;line-height:1.6;color:${C.body};white-space:pre-wrap;">${esc(mensaje)}</p>`
     )}
     <div style="text-align:center;margin:26px 0 0;">${emailButton('Ver en el panel', ctaUrl)}</div>`
  return {
    subject: subjectLine,
    html: renderShell({ subjectLine, preheader: `${tipoLabel} de ${clientNombre || 'un cliente'}.`, innerHtml: inner }),
  }
}

// ── Ficha de contacto (antes en api/send-contact-card.js) ──────────────────
// Se consolidó aquí para no superar el límite de 12 Serverless Functions del
// plan Hobby de Vercel. Mismo comportamiento: dos correos cruzados con los
// datos de la otra parte (cliente ↔ abogado).

// Sanitiza un celular colombiano a sus 10 dígitos para armar https://wa.me/57…
function sanitizeColPhone(raw = '') {
  let digits = String(raw).replace(/\D/g, '')
  if (digits.startsWith('57') && digits.length > 10) digits = digits.slice(2)
  return digits
}

// HTML de la ficha de contacto. `recipient` es el rol del DESTINATARIO y
// `contact` son los datos de la OTRA parte (el contenido de la ficha).
function renderContactCardHtml({ recipient, contact, codigoReferencia }) {
  const otraParte = recipient === 'cliente' ? 'abogado' : 'cliente'
  const fullName  = `${contact.nombre || ''}${contact.apellido ? ' ' + contact.apellido : ''}`.trim()
  const waPhone   = sanitizeColPhone(contact.celular)
  const waUrl     = waPhone ? `https://wa.me/57${waPhone}` : ''

  const cardInner =
    `<div style="text-align:center;">
       <div style="font-family:${FONT_SERIF};font-size:20px;font-weight:700;color:${C.navy};letter-spacing:0.01em;margin-bottom:${contact.email || waUrl ? '12px' : '0'};">
         ${esc(fullName) || '—'}
       </div>` +
    (contact.email
      ? `<a href="mailto:${esc(contact.email)}" style="color:${C.navy};font-size:14px;text-decoration:underline;display:block;margin-bottom:${waUrl ? '18px' : '0'};">${esc(contact.email)}</a>`
      : '') +
    (waUrl
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto;"><tr>
           <td align="center" bgcolor="#128C4B" style="border-radius:8px;background-color:#128C4B;">
             <a href="${waUrl}" target="_blank" style="display:inline-block;padding:12px 26px;font-size:14px;font-weight:700;color:#ffffff;border-radius:8px;letter-spacing:0.02em;">Escribir por WhatsApp</a>
           </td>
         </tr></table>`
      : '') +
    `</div>`

  const inner =
    `<p style="margin:0 0 22px;font-size:15px;line-height:1.7;color:${C.body};text-align:center;">
       Estos son los datos de contacto de tu ${otraParte}:
     </p>
     ${infoBox(cardInner)}` +
    (codigoReferencia
      ? `<p style="margin:18px 0 0;text-align:center;font-size:12px;color:${C.muted};">Ref. consulta: ${esc(codigoReferencia)}</p>`
      : '')

  return renderShell({
    subjectLine: 'Ficha de contacto',
    preheader: `Datos de contacto de tu ${otraParte}.`,
    innerHtml: inner,
  })
}

// ── Integración Alegra (Sub-proyecto B) ─────────────────────────────────────
// Emite la factura de la COMISIÓN que el profesional le paga a la empresa.
// Cuenta DEMO: se crea la factura de venta en Alegra (sin forzar timbre DIAN);
// cuando se habilite facturación electrónica, la misma factura se emite FE.
// Todo best-effort: si Alegra falla, el pago YA quedó registrado en Supabase.
const ALEGRA_EMAIL = process.env.ALEGRA_EMAIL
const ALEGRA_TOKEN = process.env.ALEGRA_TOKEN
const ALEGRA_BASE  = 'https://api.alegra.com/api/v1'
const ALEGRA_ITEM_NAME = 'Comisión de plataforma'

function svcHeaders(extra = {}) {
  return {
    apikey:        SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
    'Content-Type': 'application/json',
    ...extra,
  }
}

// "petición" / "queja" / "reclamo", como va dentro de una frase de WhatsApp.
function tipoPqrTexto(tipo) {
  return tipo === 'queja' ? 'queja' : tipo === 'reclamo' ? 'reclamo' : 'petición'
}
// Con su artículo, para "se radicó {{2}} número…" (reclamo es masculino).
function tipoPqrConArticulo(tipo) {
  return tipo === 'reclamo' ? 'el reclamo' : `la ${tipoPqrTexto(tipo)}`
}

// Fila de la PQR si el radicado existe y se creó hace menos de 15 minutos;
// si no, null. Ancla en la base los avisos que dispara el cliente anónimo.
async function pqrReciente(radicado) {
  const r = String(radicado || '').trim()
  if (!/^PQR-\d{8}-\d{3,6}$/.test(r) || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return null
  try {
    const desde = new Date(Date.now() - 15 * 60 * 1000).toISOString()
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/pqr?radicado=eq.${encodeURIComponent(r)}` +
      `&created_at=gte.${encodeURIComponent(desde)}&select=radicado,tipo,room_id&limit=1`,
      { headers: svcHeaders() }
    )
    const filas = res.ok ? await res.json() : []
    return Array.isArray(filas) && filas[0] ? filas[0] : null
  } catch { return null }
}

// Celular de una cuenta de panel (avisos de administración por WhatsApp).
// '' lo borra; otra cosa tiene que ser un celular colombiano. Devuelve
// { ok } o { error } para que el llamador decida si eso bloquea o no.
function celularPanel(raw) {
  let d = String(raw ?? '').replace(/\D/g, '')
  if (d.length > 10 && d.startsWith('57')) d = d.slice(2)
  if (!d) return { valor: null }
  return /^3\d{9}$/.test(d) ? { valor: d } : { error: 'Revisa el celular (10 dígitos, empieza por 3).' }
}

async function guardarCelularPanel(id, valor) {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: svcHeaders({ Prefer: 'return=minimal' }),
      body: JSON.stringify({ telefono: valor }),
    })
    if (!r.ok) console.error('[notify] celular de panel:', r.status, await r.text().catch(() => ''))
    return r.ok
  } catch (e) {
    console.error('[notify] celular de panel:', e?.message || e)
    return false
  }
}

// Celular que el cliente dejó al abrir la consulta (opcional).
async function celularClienteDeSala(roomId) {
  if (!roomId || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return null
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/chat_rooms?id=eq.${encodeURIComponent(roomId)}&select=client_celular&limit=1`,
      { headers: svcHeaders() }
    )
    const filas = res.ok ? await res.json() : []
    return (Array.isArray(filas) && filas[0]?.client_celular) || null
  } catch { return null }
}

function alegraHeaders() {
  const auth = Buffer.from(`${ALEGRA_EMAIL}:${ALEGRA_TOKEN}`).toString('base64')
  return { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json', Accept: 'application/json' }
}

// Llamada genérica a Alegra. Lanza Error con el mensaje de la API si falla.
async function alegra(path, opts = {}) {
  const res  = await fetch(`${ALEGRA_BASE}${path}`, { ...opts, headers: { ...alegraHeaders(), ...(opts.headers || {}) } })
  const text = await res.text()
  let body; try { body = text ? JSON.parse(text) : null } catch { body = text }
  if (!res.ok) {
    const msg = body?.message || body?.error || `Alegra HTTP ${res.status}`
    // Adjuntamos la ruta, el status y el cuerpo COMPLETO al error: Alegra suele
    // devolver el detalle real en body (validaciones, campo faltante, etc.) y su
    // `message` genérico ("Ha ocurrido un error inesperado") no basta para
    // diagnosticar. Se loguea donde se atrapa el error.
    const e = new Error(typeof msg === 'string' ? msg : JSON.stringify(msg))
    e.alegraPath   = path
    e.alegraStatus = res.status
    e.alegraBody   = (typeof body === 'string' ? body : JSON.stringify(body || {})).slice(0, 600)
    throw e
  }
  return body
}

// Asegura el contacto (profesional) en Alegra: lo busca por cédula, o lo crea.
async function alegraEnsureContact({ nombre, apellido, cedula, email }) {
  const name = `${nombre || ''} ${apellido || ''}`.trim() || 'Profesional'
  if (cedula) {
    const found = await alegra(`/contacts?identification=${encodeURIComponent(cedula)}&limit=1`)
    if (Array.isArray(found) && found.length) return found[0].id
  }
  const created = await alegra('/contacts', {
    method: 'POST',
    body: JSON.stringify({ name, identification: cedula || undefined, email: email || undefined, type: 'client' }),
  })
  return created.id
}

// Asegura el ítem/servicio de la comisión (sin IVA). Lo busca por nombre o lo crea.
async function alegraEnsureItem() {
  const found = await alegra(`/items?query=${encodeURIComponent(ALEGRA_ITEM_NAME)}&limit=30`)
  if (Array.isArray(found)) {
    const exact = found.find(i => (i.name || '').toLowerCase() === ALEGRA_ITEM_NAME.toLowerCase())
    if (exact) return exact.id
  }
  const created = await alegra('/items', {
    method: 'POST',
    body: JSON.stringify({ name: ALEGRA_ITEM_NAME, price: 0, type: 'service' }),
  })
  return created.id
}

// Crea la factura de venta (comisión) SIN IVA (tax: []).
async function alegraCreateInvoice({ contactId, itemId, monto }) {
  const today = new Date().toISOString().slice(0, 10)
  return alegra('/invoices', {
    method: 'POST',
    body: JSON.stringify({
      date: today,
      dueDate: today,
      client: { id: contactId },
      items: [{
        id: itemId,
        price: Number(monto) || 0,
        quantity: 1,
        tax: [],
        description: 'Comisión de plataforma por asesoría',
      }],
    }),
  })
}

// Lee el pago (service role) para validar dueño + estado antes de facturar.
async function getPagoProfesional(id) {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return null
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/pagos_profesional?id=eq.${encodeURIComponent(id)}` +
      `&select=id,profesional_id,monto,estado,alegra_factura_id,alegra_factura_numero&limit=1`,
      { headers: svcHeaders() }
    )
    const rows = await res.json()
    return Array.isArray(rows) && rows[0] ? rows[0] : null
  } catch { return null }
}

// Perfil del profesional para facturar (nombre, cédula, correo).
async function getProfileForAlegra(id) {
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(id)}&select=nombre,apellido,cedula,email&limit=1`,
      { headers: svcHeaders() }
    )
    const rows = await res.json()
    return Array.isArray(rows) && rows[0] ? rows[0] : null
  } catch { return null }
}

// Emite la factura de la comisión en Alegra para un pago dado (reutilizable por
// la rama autenticada y por el webhook de Wompi). Best-effort.
async function emitirFacturaAlegra(pagoId) {
  if (!ALEGRA_EMAIL || !ALEGRA_TOKEN) return { ok: false, skipped: 'not_configured' }
  const pago = await getPagoProfesional(pagoId)
  if (!pago) return { ok: false, error: 'pago_no_encontrado' }
  if (pago.alegra_factura_id) return { ok: true, already: true, numero: pago.alegra_factura_numero }
  const prof = await getProfileForAlegra(pago.profesional_id)
  const contactId = await alegraEnsureContact({
    nombre: prof?.nombre, apellido: prof?.apellido, cedula: prof?.cedula, email: prof?.email,
  })
  const itemId  = await alegraEnsureItem()
  const invoice = await alegraCreateInvoice({ contactId, itemId, monto: pago.monto })
  const numero  = invoice?.numberTemplate?.fullNumber || invoice?.number || `#${invoice?.id}`
  if (invoice?.id && SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY) {
    await fetch(`${SUPABASE_URL}/rest/v1/pagos_profesional?id=eq.${encodeURIComponent(pagoId)}`, {
      method: 'PATCH',
      headers: svcHeaders({ Prefer: 'return=minimal' }),
      body: JSON.stringify({ alegra_factura_id: String(invoice.id), alegra_factura_numero: numero }),
    })
  }
  return { ok: true, id: invoice?.id, numero }
}

// ── Pasarela Wompi (Fase 2) ─────────────────────────────────────────────────
const WOMPI_PUBLIC_KEY       = process.env.WOMPI_PUBLIC_KEY
const WOMPI_INTEGRITY_SECRET = process.env.WOMPI_INTEGRITY_SECRET
const WOMPI_EVENTS_SECRET    = process.env.WOMPI_EVENTS_SECRET

// Webhook de Wompi: valida el checksum firmado y, si la transacción fue
// APROBADA, confirma el pago (service-role) y emite la factura en Alegra.
// El cuerpo trae { event, data.transaction, signature:{checksum,properties}, timestamp }.
async function handleWompiWebhook(req, res) {
  if (!WOMPI_EVENTS_SECRET) return res.status(200).json({ ok: false, skipped: 'not_configured' })
  const body = req.body || {}
  const props = body.signature?.properties || []
  // Concatena los valores de las rutas indicadas (dentro de `data`) + timestamp + secret.
  let concat = ''
  for (const p of props) {
    const val = String(p).split('.').reduce((o, k) => (o == null ? undefined : o[k]), body.data)
    concat += (val == null ? '' : String(val))
  }
  concat += String(body.timestamp)
  concat += WOMPI_EVENTS_SECRET
  const digest = crypto.createHash('sha256').update(concat).digest('hex').toLowerCase()
  const given  = String(body.signature?.checksum || '').toLowerCase()
  // Comparación en TIEMPO CONSTANTE: con `!==` (corto-circuito byte a byte) un
  // atacante podría recuperar el checksum correcto por diferencias de tiempo y
  // forjar un pago APPROVED. timingSafeEqual exige misma longitud.
  const firmaOk =
    digest.length === given.length &&
    crypto.timingSafeEqual(Buffer.from(digest), Buffer.from(given))
  if (!firmaOk) {
    return res.status(401).json({ error: 'firma inválida' })
  }

  const tx = body.data?.transaction || {}
  if (body.event === 'transaction.updated' && tx.status === 'APPROVED') {
    const ref = String(tx.reference || '')
    // Prefijo de marca: solo procesamos referencias de ESTA plataforma
    // (Parada Bridge). Si la cuenta Wompi es compartida con otra marca, sus
    // eventos (otro prefijo) se ignoran aquí sin tocarlos.
    const m = ref.match(/^pb_pp_([0-9a-fA-F-]{36})$/)
    if (m && SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY) {
      const pagoId = m[1]
      const pago = await getPagoProfesional(pagoId)
      // Cross-check del monto firmado por Wompi contra el pago (defensa extra).
      if (pago && Math.round(Number(pago.monto) * 100) === Number(tx.amount_in_cents)) {
        try {
          await fetch(`${SUPABASE_URL}/rest/v1/rpc/confirmar_pago_wompi`, {
            method: 'POST',
            headers: svcHeaders(),
            body: JSON.stringify({ p_pago_id: pagoId, p_tx_id: String(tx.id) }),
          })
          try { await emitirFacturaAlegra(pagoId) } catch (e) {
            console.error('[notify] alegra tras wompi:', e?.message || e,
              '| path:', e?.alegraPath, '| status:', e?.alegraStatus, '| body:', e?.alegraBody)
          }
        } catch (e) {
          console.error('[notify] confirmar_pago_wompi failed:', e?.message || e)
        }
      }
    }
  }
  // Siempre 200 en eventos con firma válida (evita reintentos infinitos de Wompi).
  return res.status(200).json({ ok: true })
}

// ── Handler principal ──────────────────────────────────────────────────────
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  try {
    // Webhook de Wompi: su cuerpo trae `event` + `signature`, no `type`.
    // Se detecta y procesa antes del dispatch por `type` (no lleva auth).
    if (req.body?.event && req.body?.signature?.checksum) {
      return await handleWompiWebhook(req, res)
    }

    const { type, data, recipientRole, codigoReferencia } = req.body
    const ctaUrl = buildCtaUrl(recipientRole, codigoReferencia)

    // ── Bienvenida por WhatsApp con el video del panel, al terminar el registro ──
    // La pide RegisterModal con la sesión temporal de quien se acaba de
    // registrar, al cerrar el paso de documentos. Solo abogado, contador o
    // firma, sin aprobar, con el perfil creado hace menos de 30 min, y UNA vez
    // por cuenta: la marca queda en app_metadata del usuario de acceso (sin
    // columna nueva), para que nadie la use para mandar el video una y otra
    // vez al celular que registró. No hay correo equivalente: es solo WhatsApp.
    if (type === 'bienvenida_registro') {
      const caller = await getCallerProfile(req)
      if (!esProfesional(caller) || caller.aprobado) {
        return res.status(401).json({ error: 'No autorizado.' })
      }
      if (!whatsappConfigurado()) return res.status(200).json({ ok: true, enviado: false })
      const rp = await fetch(
        `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(caller.id)}&select=nombre,username,rol,telefono,created_at`,
        { headers: svcHeaders() },
      )
      const perfil = rp.ok ? (await rp.json().catch(() => []))[0] : null
      const creado = perfil?.created_at ? new Date(perfil.created_at).getTime() : 0
      if (!perfil?.telefono || !(Date.now() - creado < 30 * 60 * 1000)) {
        return res.status(200).json({ ok: true, enviado: false })
      }
      const urlUsuario = `${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(caller.id)}`
      const ru = await fetch(urlUsuario, { headers: svcHeaders() })
      const usuario = ru.ok ? await ru.json().catch(() => null) : null
      if (!usuario || usuario.app_metadata?.bienvenida_wa_en) {
        return res.status(200).json({ ok: true, enviado: false })
      }
      // La marca va ANTES del envío: sin ella, dos llamadas seguidas mandarían dos videos.
      const marca = await fetch(urlUsuario, {
        method: 'PUT',
        headers: svcHeaders(),
        body: JSON.stringify({ app_metadata: { ...usuario.app_metadata, bienvenida_wa_en: new Date().toISOString() } }),
      })
      if (!marca.ok) {
        console.error('[notify] bienvenida_registro: no se pudo marcar la cuenta', marca.status)
        return res.status(200).json({ ok: true, enviado: false })
      }
      // La firma se saluda con su nombre completo ("Hola Lexcorp Abogados", no "Hola Lexcorp").
      const saludo = perfil.rol === 'firma' ? (perfil.nombre || '').trim() : saludoDe(perfil)
      const r = await enviarAviso('bienvenida_profesional', {
        to: perfil.telefono,
        params: [saludo, perfil.rol === 'contador' ? 'contador' : perfil.rol === 'firma' ? 'firma' : 'abogado'],
      })
      return res.status(200).json({ ok: true, enviado: !!r.ok })
    }

    // ── Aviso al profesional cuando el admin aprueba su cuenta ──
    // Acción sensible (suplantable para phishing): exige cuenta de panel.
    if (type === 'account_approved') {
      const caller = await getCallerProfile(req)
      if (!esPanel(caller)) {
        return res.status(401).json({ error: 'No autorizado.' })
      }
      const { lawyerId } = data || {}
      if (!lawyerId) {
        return res.status(400).json({ error: 'Falta lawyerId.' })
      }
      const pro = await resolveProfessionalEmail(lawyerId)
      if (!pro?.email) {
        return res.status(400).json({ error: 'No se pudo resolver el correo del profesional.' })
      }
      const { subject, html } = emailAprobado({
        nombreAbogado: `${pro.nombre || ''} ${pro.apellido || ''}`.trim() || 'profesional',
        rol: pro.rol,
        ctaUrl: `${SITE_BASE}/?loginModal=true`,
      })
      await transporter.sendMail({
        from: `"Parada Bridge" <${process.env.GMAIL_USER}>`,
        to: pro.email,
        subject,
        html,
      })
      await enviarAviso('cuenta_aprobada', {
        to: pro.telefono,
        params: [saludoDe(pro), siguientePasoAprobacion(pro.rol)],
      })
      return res.status(200).json({ ok: true, sent: 'account_approved' })
    }

    // ── Aprobación + compromiso (lo dispara el panel al aprobar) ──
    // Solo cuenta de panel; el correo del profesional se resuelve server-side.
    if (type === 'aprobacion') {
      const caller = await getCallerProfile(req)
      if (!esPanel(caller)) {
        return res.status(401).json({ error: 'No autorizado.' })
      }
      const { lawyerId } = data || {}
      if (!lawyerId) {
        return res.status(400).json({ error: 'Falta lawyerId.' })
      }
      const pro = await resolveProfessionalEmail(lawyerId)
      if (!pro?.email) {
        return res.status(400).json({ error: 'No se pudo resolver el correo del profesional.' })
      }
      const { subject, html } = emailAprobacion({
        // Los gestores suelen no tener nombre: se saluda por su usuario.
        nombre: `${pro.nombre || ''} ${pro.apellido || ''}`.trim()
          || (pro.username ? `@${pro.username}` : (pro.rol === 'gestor' ? 'gestor' : 'profesional')),
        rol: pro.rol,
        ctaUrl: `${SITE_BASE}/?loginModal=true`,
      })
      await transporter.sendMail({
        from: `"Parada Bridge" <${process.env.GMAIL_USER}>`,
        to: pro.email,
        subject,
        html,
      })
      await enviarAviso('cuenta_aprobada', {
        to: pro.telefono,
        params: [saludoDe(pro), siguientePasoAprobacion(pro.rol)],
      })
      return res.status(200).json({ ok: true, sent: 'aprobacion' })
    }

    // ── El superadmin crea una cuenta de administración desde el panel ──
    // 1) usuario en Auth (Admin API, correo confirmado, contraseña temporal),
    // 2) perfil con rol + aprobado vía RPC admin_alta_cuenta (service-role;
    //    docs/sql/admin-roles-2026-09-17.sql), 3) correo con la contraseña.
    // Si el perfil falla, se borra el usuario recién creado (sin huérfanos).
    // ── Borrar una cuenta de panel (admin o superadmin) ──
    //  Solo superadmin. Se niega a dejar la plataforma sin ningun superadmin:
    //  esa es la invariante que protegia la "cuenta maestra", y vale aunque la
    //  cuenta que se borra sea la maestra o la propia.
    // ── Editar una cuenta de panel ──
    //  Correo y contrasena viven en auth.users, no en profiles, asi que se
    //  cambian con la API de administracion y DESPUES se sincroniza el perfil.
    //  Hacerlo solo en profiles dejaria a la persona sin poder entrar.
    if (type === 'editar_cuenta_panel') {
      const caller = await getCallerProfile(req)
      if (caller?.rol !== 'superadmin') return res.status(401).json({ error: 'No autorizado.' })

      const id = String(data?.id || '').trim()
      if (!id) return res.status(400).json({ error: 'Falta el id.' })
      const filas = await fetch(
        `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(id)}&select=id,rol,email,username`,
        { headers: svcHeaders() }
      ).then(r => r.json()).catch(() => [])
      const actual = Array.isArray(filas) ? filas[0] : null
      if (!actual) return res.status(404).json({ error: 'La cuenta no existe.' })
      if (!['superadmin', 'admin'].includes(actual.rol)) {
        return res.status(400).json({ error: 'Esa cuenta no es de panel.' })
      }

      const nombre   = String(data?.nombre   || '').trim().slice(0, 60)
      const apellido = String(data?.apellido || '').trim().slice(0, 60)
      const username = String(data?.username || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '')
      const email    = String(data?.email    || '').trim().toLowerCase()
      const password = String(data?.password || '')
      // Celular: solo se toca si el formulario lo manda (uno viejo no lo trae).
      const cel = data && 'telefono' in data ? celularPanel(data.telefono) : null
      if (cel?.error) return res.status(400).json({ error: cel.error })

      if (!nombre) return res.status(400).json({ error: 'El nombre no puede quedar vacío.' })
      if (username.length < 3) {
        return res.status(400).json({ error: 'Usuario inválido (mínimo 3 caracteres, sin espacios).' })
      }
      if (!EMAIL_RE.test(email)) {
        return res.status(400).json({ error: 'Escribe un correo válido.' })
      }
      // La contrasena es opcional: vacia significa "dejala como esta".
      if (password) {
        const pwOk = password.length >= 8 && /[a-z]/.test(password) &&
                     /[A-Z]/.test(password) && /[0-9]/.test(password)
        if (!pwOk) {
          return res.status(400).json({ error: 'La contraseña necesita 8 caracteres, una mayúscula, una minúscula y un número.' })
        }
      }

      // Choques, comprobados ANTES de tocar nada (excluyendo la propia fila).
      const choque = await fetch(
        `${SUPABASE_URL}/rest/v1/profiles?id=neq.${encodeURIComponent(id)}` +
        `&or=(username.eq.${encodeURIComponent(username)},email.eq.${encodeURIComponent(email)})&select=username,email&limit=1`,
        { headers: svcHeaders() }
      ).then(r => r.json()).catch(() => [])
      if (Array.isArray(choque) && choque.length > 0) {
        const c = choque[0]
        return res.status(409).json({
          error: c.username === username ? 'Ese nombre de usuario ya está tomado.' : 'Ese correo ya tiene una cuenta.',
        })
      }

      // 1. auth.users: correo y/o contrasena.
      const cambiosAuth = {}
      if (email !== (actual.email || '').toLowerCase()) {
        cambiosAuth.email = email
        cambiosAuth.email_confirm = true   // no se le pide reconfirmar
      }
      if (password) cambiosAuth.password = password
      if (Object.keys(cambiosAuth).length > 0) {
        const au = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(id)}`, {
          method: 'PUT', headers: svcHeaders(), body: JSON.stringify(cambiosAuth),
        })
        if (!au.ok) {
          const t = await au.text().catch(() => '')
          console.error('[notify] editar_cuenta_panel auth:', au.status, t)
          return res.status(au.status === 422 ? 409 : 500).json({
            error: au.status === 422 ? 'Ese correo ya está en uso.' : 'No se pudo actualizar el acceso.',
          })
        }
      }

      // 2. profiles, via la RPC que ya sabe saltarse el disparador.
      const rp = await fetch(`${SUPABASE_URL}/rest/v1/rpc/admin_alta_cuenta`, {
        method: 'POST', headers: svcHeaders(),
        body: JSON.stringify({
          p_id: id, p_email: email, p_username: username,
          p_nombre: nombre, p_apellido: apellido, p_rol: actual.rol,
        }),
      })
      if (!rp.ok) {
        const j = await rp.json().catch(() => ({}))
        console.error('[notify] editar_cuenta_panel perfil:', rp.status, j?.message)
        return res.status(500).json({ error: 'El acceso se actualizó, pero el perfil no. Revísalo.' })
      }
      if (cel && !(await guardarCelularPanel(id, cel.valor))) {
        return res.status(500).json({ error: 'Se guardó todo menos el celular. Inténtalo de nuevo.' })
      }
      return res.status(200).json({ ok: true, cambioAcceso: Object.keys(cambiosAuth).length > 0 })
    }

    if (type === 'borrar_cuenta_panel') {
      const caller = await getCallerProfile(req)
      if (caller?.rol !== 'superadmin') {
        return res.status(401).json({ error: 'No autorizado.' })
      }
      const id = String(data?.id || '').trim()
      if (!id) return res.status(400).json({ error: 'Falta el id.' })

      const perfiles = await fetch(
        `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(id)}&select=id,rol,email`,
        { headers: svcHeaders() }
      ).then(r => r.json()).catch(() => [])
      const perfil = Array.isArray(perfiles) ? perfiles[0] : null
      if (!perfil) return res.status(404).json({ error: 'La cuenta no existe.' })
      if (!['superadmin', 'admin'].includes(perfil.rol)) {
        return res.status(400).json({ error: 'Esa cuenta no es de panel; bórrala desde su pestaña.' })
      }

      if (perfil.rol === 'superadmin') {
        const otros = await fetch(
          `${SUPABASE_URL}/rest/v1/profiles?rol=eq.superadmin&id=neq.${encodeURIComponent(id)}&select=id&limit=1`,
          { headers: svcHeaders() }
        ).then(r => r.json()).catch(() => [])
        if (!Array.isArray(otros) || otros.length === 0) {
          return res.status(409).json({
            error: 'Es el único superadministrador. Crea otro antes de borrar este, o nadie podrá gestionar roles.',
          })
        }
      }

      await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(id)}`, {
        method: 'DELETE', headers: svcHeaders({ Prefer: 'return=minimal' }),
      })
      const delAuth = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(id)}`, {
        method: 'DELETE', headers: svcHeaders(),
      })
      return res.status(200).json({ ok: true, authBorrado: delAuth.ok, propia: id === caller.id })
    }

    if (type === 'crear_admin') {
      const caller = await getCallerProfile(req)
      if (caller?.rol !== 'superadmin') {
        return res.status(401).json({ error: 'No autorizado.' })
      }
      const nombre   = String(data?.nombre   || '').trim().slice(0, 60)
      const apellido = String(data?.apellido || '').trim().slice(0, 60)
      const email    = String(data?.email    || '').trim().toLowerCase()
      // Dos roles de panel: 'superadmin' gestiona roles, 'admin' no.
      const rol = ['superadmin', 'admin'].includes(data?.rol) ? data.rol : ''
      if (!nombre || !EMAIL_RE.test(email) || !rol) {
        return res.status(400).json({ error: 'Faltan datos: nombre, correo válido y rol.' })
      }
      // Celular opcional (avisos de administración por WhatsApp). Se valida
      // antes de crear nada para no dejar una cuenta a medias.
      const cel = celularPanel(data?.telefono)
      if (cel.error) return res.status(400).json({ error: cel.error })
      // La contrasena la elige el superadmin en el formulario. Se revalida
      // aqui: el navegador no es una frontera de confianza.
      const password = String(data?.password || '')
      const pwOk = password.length >= 8 && /[a-z]/.test(password) &&
                   /[A-Z]/.test(password) && /[0-9]/.test(password)
      if (!pwOk) {
        return res.status(400).json({ error: 'La contraseña necesita 8 caracteres, una mayúscula, una minúscula y un número.' })
      }
      // El usuario lo escribe quien crea la cuenta y es obligatorio; se
      // revalida aqui porque el navegador no es frontera de confianza.
      const username = String(data?.username || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '')
      if (username.length < 3) {
        return res.status(400).json({ error: 'Escribe un nombre de usuario (mínimo 3 caracteres, sin espacios).' })
      }
      // La columna es unica: avisar ANTES de crear el usuario en Auth evita
      // dejar una cuenta huerfana que luego hay que borrar.
      const yaExiste = await fetch(
        `${SUPABASE_URL}/rest/v1/profiles?username=eq.${encodeURIComponent(username)}&select=id&limit=1`,
        { headers: svcHeaders() }
      ).then(r => r.json()).catch(() => [])
      if (Array.isArray(yaExiste) && yaExiste.length > 0) {
        return res.status(409).json({ error: 'Ese nombre de usuario ya está tomado.' })
      }

      const au = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
        method: 'POST',
        headers: svcHeaders(),
        body: JSON.stringify({
          email, password, email_confirm: true,
          user_metadata: { nombre, apellido, username, rol },
        }),
      })
      const user = await au.json().catch(() => ({}))
      if (!au.ok || !user?.id) {
        const msg = String(user?.msg || user?.message || user?.error_description || '')
        if (au.status === 422 || /already|registered|exists/i.test(msg)) {
          return res.status(409).json({ error: 'Ese correo ya tiene una cuenta. Cámbiale el rol desde la tabla.' })
        }
        console.error('[notify] crear_admin auth:', au.status, msg)
        return res.status(500).json({ error: 'No se pudo crear el usuario.' })
      }

      const rp = await fetch(`${SUPABASE_URL}/rest/v1/rpc/admin_alta_cuenta`, {
        method: 'POST',
        headers: svcHeaders(),
        body: JSON.stringify({ p_id: user.id, p_email: email, p_username: username, p_nombre: nombre, p_apellido: apellido, p_rol: rol }),
      })
      if (!rp.ok) {
        const j = await rp.json().catch(() => ({}))
        console.error('[notify] crear_admin perfil:', rp.status, j?.message)
        await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${user.id}`, { method: 'DELETE', headers: svcHeaders() }).catch(() => {})
        const falta = /could not find the function/i.test(String(j?.message || ''))
        return res.status(500).json({ error: falta ? 'Falta aplicar docs/sql/admin-roles-2026-09-17.sql en Supabase.' : 'No se pudo crear el perfil.' })
      }
      // Si el celular no se guarda la cuenta igual queda bien: se corrige
      // editándola. No vale la pena deshacer el alta por esto.
      if (cel.valor) await guardarCelularPanel(user.id, cel.valor)

      const { subject, html } = emailCuentaAdmin({
        nombre, email, password, ctaUrl: `${SITE_BASE}/?loginModal=true`,
      })
      try {
        await transporter.sendMail({ from: `"Parada Bridge" <${process.env.GMAIL_USER}>`, to: email, subject, html })
      } catch (e) {
        console.error('[notify] crear_admin correo:', e?.message)
        return res.status(200).json({ ok: true, id: user.id, sent: false })
      }
      return res.status(200).json({ ok: true, id: user.id, sent: true })
    }

    /* ══════════════ FIRMA: eliminar su cuenta ══════════════
       Lo pide la propia firma desde su panel. Su equipo son fichas
       informativas (firma_miembros) y se borran; la fila de profiles NO se
       borra: pagos_profesional y otras tablas cuelgan de ella con ON DELETE
       CASCADE y el admin conserva el historial de consultas y pagos. La base
       la marca (cuenta_eliminada_en) y aquí se borra el usuario de acceso.
       Requiere docs/sql/perfil-firma-v2-2026-10-05.sql. */
    if (type === 'firma_eliminar_cuenta') {
      const caller = await getCallerProfile(req)
      if (caller?.rol !== 'firma') {
        return res.status(401).json({ error: 'No autorizado.' })
      }
      const rp = await fetch(`${SUPABASE_URL}/rest/v1/rpc/firma_cerrar_cuenta`, {
        method: 'POST', headers: svcHeaders(), body: JSON.stringify({ p_firma: caller.id }),
      })
      if (!rp.ok) {
        const j = await rp.json().catch(() => ({}))
        const msg = String(j?.message || '')
        console.error('[notify] firma_eliminar_cuenta rpc:', rp.status, j?.code, msg)
        return res.status(500).json({
          error: /could not find the function|schema cache/i.test(msg)
            ? 'Falta aplicar docs/sql/perfil-firma-v2-2026-10-05.sql en Supabase.'
            : 'No se pudo eliminar la cuenta. Intenta de nuevo o escríbenos por el chat interno.',
        })
      }
      const delAuth = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(caller.id)}`, {
        method: 'DELETE', headers: svcHeaders(),
      })
      if (!delAuth.ok) {
        // La fila ya quedó marcada: la cuenta no vuelve a aparecer en ningún
        // lado, pero el acceso sigue vivo. Se registra para revisarlo a mano.
        console.error('[notify] firma_eliminar_cuenta auth:', delAuth.status)
      }
      return res.status(200).json({ ok: true, acceso_borrado: delAuth.ok })
    }


    // ── "El administrador te escribió" (chat interno) ──
    // Exige cuenta de panel (superadmin o admin: los dos escriben en el chat
    // interno). Throttle server-side: máx. 1 correo por hora por
    // destinatario — si en la última hora el admin ya le había escrito otro
    // mensaje, se asume avisado y NO se reenvía (el chat interno es de ráfagas).
    if (type === 'internal_message') {
      const caller = await getCallerProfile(req)
      if (!esPanel(caller)) {
        return res.status(401).json({ error: 'No autorizado.' })
      }
      const { toId } = data || {}
      if (!toId) return res.status(400).json({ error: 'Falta toId.' })

      try {
        const desde = new Date(Date.now() - 60 * 60 * 1000).toISOString()
        const r = await fetch(
          `${SUPABASE_URL}/rest/v1/mensajes_internos` +
          `?from_id=eq.${encodeURIComponent(caller.id)}&to_id=eq.${encodeURIComponent(toId)}` +
          `&created_at=gte.${encodeURIComponent(desde)}&select=id&limit=2`,
          { headers: svcHeaders() }
        )
        const rows = await r.json()
        // El mensaje recién insertado ya cuenta: >1 = ya hubo aviso reciente.
        if (Array.isArray(rows) && rows.length > 1) {
          return res.status(200).json({ ok: true, throttled: true })
        }
      } catch { /* si el chequeo falla, se envía igual (best-effort) */ }

      const pro = await resolveProfessionalEmail(toId)
      if (!pro?.email) return res.status(200).json({ ok: true, sent: false })
      const { subject, html } = emailMensajeInterno({
        nombreProfesional: `${pro.nombre || ''} ${pro.apellido || ''}`.trim() || 'profesional',
        ctaUrl: `${SITE_BASE}/?loginModal=true`,
      })
      await transporter.sendMail({
        from: `"Parada Bridge" <${process.env.GMAIL_USER}>`,
        to: pro.email,
        subject,
        html,
      })
      // Mismo límite que el correo: el throttle de arriba ya cortó las ráfagas.
      await enviarAviso('mensaje_administrador', { to: pro.telefono, params: [saludoDe(pro)] })
      return res.status(200).json({ ok: true, sent: 'internal_message' })
    }

    // ── Aviso al profesional cuando el admin rechaza su solicitud ──
    // También sensible → exige cuenta de panel. Con `data.eliminarCuenta: true`
    // (rechazo de una SOLICITUD PENDIENTE), además borra el perfil y el
    // usuario de auth con la service-role: así el correo queda libre y la
    // persona puede registrarse de nuevo corrigiendo sus datos. Defensa:
    // NUNCA se borra una cuenta con aprobado=true (revocar ≠ rechazar).
    if (type === 'account_rejected') {
      const caller = await getCallerProfile(req)
      if (!esPanel(caller)) {
        return res.status(401).json({ error: 'No autorizado.' })
      }
      const { lawyerId, eliminarCuenta } = data || {}
      if (!lawyerId) {
        return res.status(400).json({ error: 'Falta lawyerId.' })
      }

      // Perfil completo (incluye aprobado) con service-role.
      let perfil = null
      try {
        const r = await fetch(
          `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(lawyerId)}` +
          `&select=id,email,nombre,apellido,username,rol,aprobado,telefono&limit=1`,
          { headers: svcHeaders() }
        )
        const rows = await r.json()
        perfil = Array.isArray(rows) && rows[0] ? rows[0] : null
      } catch { /* perfil queda null */ }
      if (!perfil) {
        return res.status(404).json({ error: 'Perfil no encontrado.' })
      }
      // Las cuentas de panel no se rechazan ni se borran por aquí: quitarlas es
      // gestión de roles (borrar_cuenta_panel, solo superadmin). Sin este
      // candado un admin podría eliminar a un superadmin por esta vía.
      if (perfil.rol === 'superadmin' || perfil.rol === 'admin') {
        return res.status(403).json({ error: 'Las cuentas de administración se gestionan desde Roles.' })
      }

      // Correo de rechazo (best-effort: si no hay email, el borrado igual procede).
      // El superadmin puede eliminar TAMBIÉN cuentas ya aprobadas (quitar a
      // alguien de la plataforma): antes solo se borraban las pendientes y la
      // cuenta aprobada quedaba en la base con aprobado=false.
      const borrar = eliminarCuenta === true
      if (perfil.email) {
        try {
          const { subject, html } = emailRechazado({
            nombreAbogado:
              `${perfil.nombre || ''} ${perfil.apellido || ''}`.trim() ||
              (perfil.username ? `@${perfil.username}` : 'profesional'),
            rol: perfil.rol,
            ctaUrl: SITE_BASE,
            cuentaEliminada: borrar,
          })
          await transporter.sendMail({
            from: `"Parada Bridge" <${process.env.GMAIL_USER}>`,
            to: perfil.email,
            subject,
            html,
          })
        } catch (e) {
          console.error('[notify] correo de rechazo falló:', e?.message || e)
        }
      }
      // El perfil ya está en memoria: el aviso sale aunque abajo se borre.
      await enviarAviso('solicitud_no_aprobada', { to: perfil.telefono, params: [saludoDe(perfil)] })

      // Borrado de la cuenta rechazada (perfil + usuario de auth).
      let deleted = false
      if (borrar) {
        try {
          // GESTOR: su código/QR NO se borra, se INHABILITA. La fila conserva
          // el código y los datos con los que se emitió, así las consultas que
          // ya llegaron por ese QR siguen siendo rastreables. Se desliga del
          // perfil (gestor_id = null) para que el borrado de abajo no arrastre
          // la fila ni choque con la llave foránea.
          if (perfil.rol === 'gestor') {
            const rc = await fetch(
              `${SUPABASE_URL}/rest/v1/codigos_referencia?gestor_id=eq.${encodeURIComponent(lawyerId)}`,
              {
                method: 'PATCH',
                headers: svcHeaders({ Prefer: 'return=minimal' }),
                body: JSON.stringify({ activo: false, gestor_id: null }),
              }
            )
            if (!rc.ok) console.error('[notify] inhabilitar códigos del gestor falló:', rc.status)
          }
          // FIRMA: su equipo son fichas (firma_miembros) que cuelgan de la
          // firma con ON DELETE CASCADE: se van con ella.
          const delPerfil = await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(lawyerId)}`, {
            method: 'DELETE',
            headers: svcHeaders({ Prefer: 'return=minimal' }),
          })
          if (!delPerfil.ok) {
            console.error('[notify] borrar perfil falló:', delPerfil.status, await delPerfil.text().catch(() => ''))
          }
          const delAuth = await fetch(
            `${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(lawyerId)}`,
            { method: 'DELETE', headers: svcHeaders() }
          )
          deleted = delAuth.ok
          if (!delAuth.ok) {
            console.error('[notify] borrar auth user falló:', delAuth.status)
          }
        } catch (e) {
          console.error('[notify] eliminar cuenta rechazada falló:', e?.message || e)
        }
      }

      return res.status(200).json({ ok: true, sent: 'account_rejected', deleted })
    }

    // ── PQR del cliente → correo al equipo administrativo ──
    // Disparado tras el insert anónimo del PQR. Solo notifica al correo fijo
    // del admin (no a destinatarios arbitrarios), así que el peor abuso es
    // ruido en una sola bandeja.
    if (type === 'pqr_received') {
      const { tipo, clientNombre, clientEmail, codigoReferencia, radicado, mensaje } = data || {}
      if (!tipo || !mensaje) {
        return res.status(400).json({ error: 'Faltan datos de la PQR.' })
      }
      const { subject, html } = emailPqr({
        tipo,
        clientNombre,
        clientEmail,
        codigoReferencia,
        radicado: radicado ? String(radicado).slice(0, 40) : null,
        mensaje: String(mensaje).slice(0, 2000),
        ctaUrl: `${SITE_BASE}/admin`,
      })
      await transporter.sendMail({
        from: `"Parada Bridge" <${process.env.GMAIL_USER}>`,
        to: ADMIN_NOTIFY_EMAIL,
        subject,
        html,
      })
      // WhatsApp a las cuentas de panel. Esta llamada es anónima, así que solo
      // sale si el radicado existe y la PQR es de los últimos 15 minutos, y con
      // el tipo leído de la base: nadie puede usarla para mandarles mensajes.
      const pqrReal = await pqrReciente(radicado)
      if (pqrReal) {
        await avisarPanel('admin_pqr_radicada', (c) => [c.nombreSaludo, tipoPqrConArticulo(pqrReal.tipo), pqrReal.radicado])
      }
      return res.status(200).json({ ok: true, sent: 'pqr_received' })
    }

    // ── Confirmación de radicado al CLIENTE que envió la PQR ──
    // El cuerpo solo trae el `radicado`: el destinatario y el contenido se
    // resuelven server-side desde la fila de `pqr` con el service role. Así
    // este endpoint no puede usarse como relé para enviar correo a una
    // dirección arbitraria (mismo criterio que `new_consultation`).
    // ── El admin le creó su código al gestor ──
    // Solo superadmin. Del navegador llega el id del gestor y nada más: el
    // código y el correo se resuelven server-side, así que este endpoint no
    // sirve para mandar correos a direcciones arbitrarias.
    if (type === 'gestor_codigo') {
      const gestorId = String(data?.gestorId || '').trim()
      if (!/^[0-9a-fA-F-]{36}$/.test(gestorId)) {
        return res.status(400).json({ error: 'Gestor inválido.' })
      }
      const caller = await getCallerProfile(req)
      if (!esPanel(caller)) {
        return res.status(401).json({ error: 'No autorizado.' })
      }
      if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
        return res.status(200).json({ ok: false, skipped: 'not_configured' })
      }

      const svcUno = async (pathQuery) => {
        try {
          const r = await fetch(`${SUPABASE_URL}/rest/v1/${pathQuery}`, { headers: svcHeaders() })
          if (!r.ok) return null
          const filas = await r.json()
          return Array.isArray(filas) && filas[0] ? filas[0] : null
        } catch { return null }
      }

      const gestor = await svcUno(
        `profiles?id=eq.${encodeURIComponent(gestorId)}&rol=eq.gestor&select=email,nombre,apellido,username,telefono&limit=1`
      )
      if (!gestor?.email) return res.status(200).json({ ok: false, skipped: 'sin_email' })

      const fila = await svcUno(
        `codigos_referencia?gestor_id=eq.${encodeURIComponent(gestorId)}&select=codigo&order=created_at.desc&limit=1`
      )
      if (!fila?.codigo) return res.status(200).json({ ok: false, skipped: 'sin_codigo' })

      const nombre = [gestor.nombre, gestor.apellido].filter(Boolean).join(' ').trim()
        || (gestor.username ? `@${gestor.username}` : '')
      const { subject, html } = emailGestorCodigo({ nombre, codigo: fila.codigo })

      await transporter.sendMail({
        from: `"Parada Bridge" <${process.env.GMAIL_USER}>`,
        to: gestor.email,
        subject,
        html,
      })
      // Sin el código en el texto: Meta rechaza una plantilla de utilidad que
      // "comparte un código" (lo toma por OTP). El gestor lo ve en su panel.
      await enviarAviso('gestor_qr_activo', { to: gestor.telefono, params: [saludoDe(gestor)] })
      return res.status(200).json({ ok: true, sent: 'gestor_codigo' })
    }

    if (type === 'pqr_radicado') {
      const radicado = String(data?.radicado || '').trim()
      if (!/^PQR-\d{8}-\d{3,6}$/.test(radicado)) {
        return res.status(400).json({ error: 'Radicado inválido.' })
      }
      if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
        return res.status(500).json({ error: 'Configuración del servidor incompleta.' })
      }
      let fila = null
      try {
        const r = await fetch(
          `${SUPABASE_URL}/rest/v1/pqr?radicado=eq.${encodeURIComponent(radicado)}` +
          `&select=tipo,mensaje,client_email,client_nombre,room_id,created_at&limit=1`,
          {
            headers: {
              apikey: SUPABASE_SERVICE_ROLE_KEY,
              Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
            },
          }
        )
        const rows = await r.json().catch(() => [])
        fila = Array.isArray(rows) ? rows[0] : null
      } catch (e) {
        console.error('[notify] pqr_radicado lookup falló:', e?.message || e)
      }
      // WhatsApp al cliente si dejó celular al abrir la consulta. Va antes del
      // correo porque un cliente sin correo igual puede tener celular. Esta
      // llamada es anónima: solo sale para una PQR de los últimos 15 minutos.
      if (fila && await pqrReciente(radicado)) {
        await enviarAviso('pqr_radicada', {
          to: await celularClienteDeSala(fila.room_id),
          params: [primerNombre(fila.client_nombre) || 'cliente', tipoPqrTexto(fila.tipo), radicado],
        })
      }
      // Sin fila o sin correo del cliente no hay a quién escribirle; no es un
      // error del usuario (la PQR ya quedó registrada).
      if (!fila?.client_email) {
        return res.status(200).json({ ok: true, sent: false })
      }
      const fecha = new Date(fila.created_at || Date.now()).toLocaleString('es-CO', {
        timeZone: 'America/Bogota', dateStyle: 'long', timeStyle: 'short',
      })
      const { subject, html } = emailPqrRadicado({
        tipo: fila.tipo,
        radicado,
        mensaje: String(fila.mensaje || '').slice(0, 2000),
        fecha,
      })
      await transporter.sendMail({
        from: `"Parada Bridge" <${process.env.GMAIL_USER}>`,
        to: fila.client_email,
        subject,
        html,
      })
      return res.status(200).json({ ok: true, sent: 'pqr_radicado' })
    }

    // ── Ficha de contacto cruzada (cliente ↔ abogado) ──
    // Acción sensible (envía datos personales) → exige cuenta de panel.
    if (type === 'contact_card') {
      const caller = await getCallerProfile(req)
      if (!esPanel(caller)) {
        return res.status(403).json({ error: 'No autorizado.' })
      }
      const { lawyerData, clientData } = req.body || {}
      if (!lawyerData?.email || !clientData?.email) {
        return res.status(400).json({ error: 'Faltan correos de destino.' })
      }
      const from = `"Parada Bridge" <${process.env.GMAIL_USER}>`
      try {
        await Promise.all([
          // El cliente recibe la ficha del ABOGADO.
          transporter.sendMail({
            from,
            to: clientData.email,
            subject: 'Ficha de contacto',
            html: renderContactCardHtml({ recipient: 'cliente', contact: lawyerData, codigoReferencia }),
          }),
          // El abogado recibe la ficha del CLIENTE.
          transporter.sendMail({
            from,
            to: lawyerData.email,
            subject: 'Ficha de contacto',
            html: renderContactCardHtml({ recipient: 'abogado', contact: clientData, codigoReferencia }),
          }),
        ])
        return res.status(200).json({ ok: true, success: true, sent: 'contact_card' })
      } catch (_err) {
        // Sin loggear emails/teléfonos: solo error genérico.
        return res.status(500).json({ error: 'No se pudieron enviar los correos.' })
      }
    }

    // ── Resultado de un proyecto de ley → correo a quienes votaron ──
    // Acción sensible: envía correo de marca a direcciones arbitrarias del body
    // + adjunta un PDF. Exige cuenta de panel (igual que contact_card).
    if (type === 'proyecto_resultado') {
      const caller = await getCallerProfile(req)
      if (!esPanel(caller)) {
        return res.status(401).json({ error: 'No autorizado.' })
      }

      const { proyecto, pdf, recipients } = req.body || {}

      // Validación del payload.
      const estado = proyecto?.estado
      if (!proyecto?.nombre || (estado !== 'aprobado' && estado !== 'rechazado')) {
        return res.status(400).json({ error: 'Datos del proyecto inválidos (nombre y estado aprobado|rechazado requeridos).' })
      }
      if (!Array.isArray(recipients) || recipients.length === 0) {
        return res.status(400).json({ error: 'Falta la lista de destinatarios.' })
      }
      // El cliente debe batchear (≤ ~30). Defensa dura del servidor.
      if (recipients.length > 60) {
        return res.status(400).json({ error: 'Demasiados destinatarios en un solo lote (máx. 60).' })
      }
      // Procesamos como mucho 40 por llamada (el cliente controla el batching).
      const lote = recipients.slice(0, 40)

      const estadoLabel = estado === 'aprobado'
        ? 'Proyecto de ley APROBADO'
        : 'Proyecto de ley NO aprobado'
      const pillColor = estado === 'aprobado' ? '#2e7d5b' : '#b4442f'
      const subject = `${estadoLabel} · ${esc(proyecto.numero || proyecto.nombre)}`.slice(0, 180)

      // Adjunto construido UNA sola vez (si viene PDF).
      const attachments = pdf?.base64
        ? [{
            filename: pdf.filename || 'resultados-proyecto.pdf',
            content: Buffer.from(pdf.base64, 'base64'),
            contentType: 'application/pdf',
          }]
        : []

      // Ficha etiqueta/valor (mismo patrón que emailPqr).
      const campo = (label, value) =>
        `<p style="margin:0 0 2px;font-size:11px;letter-spacing:0.06em;text-transform:uppercase;color:${C.muted};">${label}</p>
         <p style="margin:0 0 12px;font-size:14px;color:${C.navy};font-weight:600;">${esc(value) || '—'}</p>`

      // Formatea una fecha ISO a es-CO si parece ISO; si no, la deja tal cual.
      const fmtFecha = (raw) => {
        if (!raw) return ''
        const s = String(raw)
        if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
          const d = new Date(s)
          if (!isNaN(d.getTime())) {
            return d.toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric' })
          }
        }
        return s
      }

      const fechaResultado = proyecto.fecha ? fmtFecha(proyecto.fecha) : ''
      const from = `"Parada Bridge" <${process.env.GMAIL_USER}>`

      // Arma el HTML para un destinatario concreto.
      const buildHtml = (r) => {
        const votoLabel   = esc(r.voto)
        const fechaVoto   = esc(fmtFecha(r.fecha))
        const proyectoStr = esc(proyecto.nombre) + (proyecto.numero ? ` (${esc(proyecto.numero)})` : '')

        const pill =
          `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto 22px;">
             <tr>
               <td align="center" bgcolor="${pillColor}" style="border-radius:8px;background-color:${pillColor};padding:11px 26px;font-family:${FONT_SERIF};font-size:15px;font-weight:700;letter-spacing:0.04em;color:#ffffff;">
                 ${esc(estadoLabel)}
               </td>
             </tr>
           </table>`

        const enlace = proyecto.enlace
          ? emailButton('Ver el proyecto de ley', esc(proyecto.enlace))
          : emailButton('Ver el debate', `${SITE_BASE}/proyectos-ley`)

        const inner =
          `<p style="margin:0 0 18px;font-size:16px;line-height:1.6;color:${C.navy};text-align:center;">
             Estimado/a <strong style="color:#6d3c1b;font-weight:700;">${esc(r.nombre) || 'ciudadano/a'}</strong>,
           </p>
           ${pill}
           <p style="margin:0 0 22px;font-size:15px;line-height:1.7;color:${C.body};text-align:center;">
             El proyecto de ley en el que participaste ya tiene un resultado. A continuación encuentras el detalle de tu participación.
           </p>
           ${infoBox(
             campo('Proyecto', proyectoStr) +
             campo('Tu voto', votoLabel) +
             campo('Fecha de tu participación', fechaVoto) +
             campo('Nombre', r.nombre) +
             campo('Cédula', r.cedula) +
             (fechaResultado ? campo('Fecha del resultado', fechaResultado) : '')
           )}` +
          (proyecto.notas
            ? `<p style="margin:22px 0 0;font-size:14px;line-height:1.6;color:${C.body};white-space:pre-wrap;text-align:center;">${esc(proyecto.notas)}</p>`
            : '') +
          `<div style="text-align:center;margin:26px 0 0;">${enlace}</div>` +
          (attachments.length
            ? `<p style="margin:22px 0 0;font-size:12px;line-height:1.6;color:${C.muted};text-align:center;">Adjuntamos el documento completo con los resultados del proyecto en formato PDF.</p>`
            : '')

        return renderShell({
          subjectLine: estadoLabel,
          preheader: `${estadoLabel}: ${esc(proyecto.nombre)}`,
          innerHtml: inner,
        })
      }

      // Un correo por destinatario con email válido. allSettled: un correo malo
      // no aborta el resto.
      const results = await Promise.allSettled(
        lote
          .filter((r) => r?.correo && String(r.correo).includes('@'))
          .map((r) =>
            transporter.sendMail({
              from,
              to: r.correo,
              subject,
              html: buildHtml(r),
              attachments,
            })
          )
      )

      const sent   = results.filter((x) => x.status === 'fulfilled').length
      const failed = results.filter((x) => x.status === 'rejected').length

      // WhatsApp a quienes dejaron celular al votar (proyectosLey.js lo manda
      // en cada destinatario). Mismo lote que los correos.
      const numeroProyecto = String(proyecto.numero || proyecto.nombre || '').slice(0, 120)
      const estadoTexto = estado === 'aprobado' ? 'aprobado' : 'no aprobado'
      await Promise.allSettled(
        lote
          .filter((r) => r?.celular)
          .map((r) => enviarAviso('proyecto_resultado', {
            to: r.celular,
            params: [primerNombre(r.nombre) || 'ciudadano', numeroProyecto, estadoTexto],
          }))
      )

      return res.status(200).json({ ok: true, sent, failed })
    }

    // ── Trazabilidad del gestor (correo por etapa del referido) ──
    // 4 eventos: inicio (alguien usó el QR) · en_curso (el profesional tomó el
    // caso) · cierre (el admin definió el cobro → comisión disponible) · pago
    // (el admin pagó la comisión). El correo del gestor se resuelve SIEMPRE
    // server-side desde la sala/cobro real (nada del body se refleja en el
    // correo). Dedupe por sala con chat_rooms.traza_gestor: cada etapa se
    // envía UNA sola vez y nunca hacia atrás.
    if (type === 'gestor_trazabilidad') {
      const { evento, roomId, cobroId } = data || {}
      const ETAPAS = { inicio: 0, en_curso: 1, cierre: 2, rechazado: 2, no_exitoso: 2, pago: 3 }
      // 'cierre' (exitosa), 'rechazado' y 'no_exitoso' comparten nivel: son tres
      // finales excluyentes de la misma etapa, y el dedupe por sala impide que
      // el gestor reciba dos desenlaces contradictorios.
      if (!(evento in ETAPAS)) {
        return res.status(400).json({ error: 'Evento inválido.' })
      }
      if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
        return res.status(200).json({ ok: false, skipped: 'not_configured' })
      }

      // Autorización por evento:
      //  · cierre: cuenta de panel, o el profesional de la sala si su cobro ya existe.
      //  · pago/rechazado/no_exitoso: solo cuenta de panel.
      //  · en_curso: profesional autenticado Y asignado a esa sala.
      //  · inicio: flujo ANÓNIMO del cliente (igual que new_consultation); el
      //    dedupe por sala limita el abuso a 1 correo por sala real con código.
      if (evento === 'cierre' || evento === 'pago' || evento === 'rechazado' || evento === 'no_exitoso') {
        const caller = await getCallerProfile(req)
        /* 'cierre' también lo pide el PROFESIONAL de la consulta: desde
           2026-10-07 su cobro nace solo cuando confirma el pago del cliente y
           ya no hay un admin delante que dispare este correo. Solo vale si es
           el asignado a la sala Y el cobro de esa sala existe de verdad: así
           nadie le anuncia al gestor un caso exitoso que no lo es. */
        let esElProfesionalConCobro = false
        if (!esPanel(caller) && evento === 'cierre' && esProfesional(caller) && roomId
            && await lawyerAssignedToRoom(caller.id, roomId)) {
          try {
            const r = await fetch(
              `${SUPABASE_URL}/rest/v1/pagos_profesional?room_id=eq.${encodeURIComponent(roomId)}` +
              `&estado=in.(pendiente,pagado)&select=id&limit=1`,
              { headers: svcHeaders() }
            )
            const filas = r.ok ? await r.json() : []
            esElProfesionalConCobro = Array.isArray(filas) && filas.length > 0
          } catch { /* sin confirmación del cobro no se autoriza */ }
        }
        if (!esPanel(caller) && !esElProfesionalConCobro) {
          return res.status(401).json({ error: 'No autorizado.' })
        }
      } else if (evento === 'en_curso') {
        const caller = await getCallerProfile(req)
        if (!esProfesional(caller)) {
          return res.status(401).json({ error: 'No autorizado.' })
        }
        if (!roomId || !(await lawyerAssignedToRoom(caller.id, roomId))) {
          return res.status(403).json({ error: 'El profesional no está asignado a esa sala.' })
        }
      }

      const svcGetOne = async (pathQuery) => {
        try {
          const r = await fetch(`${SUPABASE_URL}/rest/v1/${pathQuery}`, { headers: svcHeaders() })
          if (!r.ok) return null
          const rows = await r.json()
          return Array.isArray(rows) && rows[0] ? rows[0] : null
        } catch { return null }
      }

      // Evento 'pago': parte del cobro (gestor_cobros), no de la sala.
      let cobro = null
      let rid = roomId || null
      if (evento === 'pago') {
        if (!cobroId) return res.status(400).json({ error: 'Falta cobroId.' })
        cobro = await svcGetOne(
          `gestor_cobros?id=eq.${encodeURIComponent(cobroId)}&select=id,room_id,gestor_id,monto,codigo&limit=1`
        )
        if (!cobro) return res.status(404).json({ error: 'Cobro no encontrado.' })
        rid = cobro.room_id || rid
      } else if (!rid) {
        return res.status(400).json({ error: 'Falta roomId.' })
      }

      const room = rid
        ? await svcGetOne(
            `chat_rooms?id=eq.${encodeURIComponent(rid)}` +
            `&select=id,codigo_referencia,client_nombre,area_derecho,traza_gestor,tipo_profesional&limit=1`
          )
        : null
      if (evento !== 'pago') {
        if (!room) return res.status(404).json({ error: 'Sala no encontrada.' })
        if (!room.codigo_referencia) {
          return res.status(200).json({ ok: false, skipped: 'sin_gestor' })
        }
        // Dedupe/orden: nunca repetir ni retroceder de etapa.
        const previa = room.traza_gestor
        if (previa != null && ETAPAS[previa] != null && ETAPAS[previa] >= ETAPAS[evento]) {
          return res.status(200).json({ ok: true, skipped: 'ya_notificado' })
        }
      }

      // Gestor dueño del código (o del cobro).
      let gestorId = cobro?.gestor_id || null
      const codigo = cobro?.codigo || room?.codigo_referencia || null
      if (!gestorId && codigo) {
        const c = await svcGetOne(
          `codigos_referencia?codigo=eq.${encodeURIComponent(codigo)}&select=gestor_id&limit=1`
        )
        gestorId = c?.gestor_id || null
      }
      if (!gestorId) return res.status(200).json({ ok: false, skipped: 'sin_gestor' })
      const gestor = await svcGetOne(
        `profiles?id=eq.${encodeURIComponent(gestorId)}&select=email,username,nombre,apellido,telefono&limit=1`
      )
      if (!gestor?.email) return res.status(200).json({ ok: false, skipped: 'sin_email' })

      // Profesional asignado (mejor esfuerzo, para el cuerpo del correo).
      let prof = null
      if (rid) {
        const asg = await svcGetOne(
          `chat_room_lawyers?room_id=eq.${encodeURIComponent(rid)}&select=lawyer_id,status&order=status.asc&limit=1`
        )
        if (asg?.lawyer_id) prof = await resolveProfessionalEmail(asg.lawyer_id)
      }

      // Comisión (cierre: el cupón recién creado de la sala; pago: el cobro).
      let comision = cobro?.monto ?? null
      if (evento === 'cierre' && comision == null && rid) {
        const gc = await svcGetOne(
          `gestor_cobros?room_id=eq.${encodeURIComponent(rid)}&select=monto&limit=1`
        )
        comision = gc?.monto ?? null
      }
      const comisionFmt = comision != null
        ? new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 })
            .format(Number(comision) || 0)
        : null

      // Solo el primer nombre del cliente (privacidad).
      const referido = room?.client_nombre
        ? String(room.client_nombre).trim().split(/\s+/)[0]
        : 'Tu referido'

      const payload = {
        gestorNombre: gestor.username
          ? `@${gestor.username}`
          : [gestor.nombre, gestor.apellido].filter(Boolean).join(' ') || null,
        referido,
        profesional: prof ? `${prof.nombre || ''} ${prof.apellido || ''}`.trim() : '',
        profesionalRol: prof?.rol || room?.tipo_profesional || 'abogado',
        area: room?.area_derecho || '',
        estado: evento,
        resultado: evento === 'cierre' ? 'exitosa' : null,
        codigo: codigo || undefined,
        comision: comisionFmt || undefined,
      }

      await transporter.sendMail({
        from: `"Parada Bridge" <${process.env.GMAIL_USER}>`,
        to: gestor.email,
        subject: asuntoTrazabilidad(payload),
        html: renderTrazabilidadEmail(payload),
      })

      // WhatsApp de la misma etapa. Solo llega aquí si el correo salió (el
      // dedupe de arriba ya cortó las repeticiones).
      {
        const saludo = saludoDe(gestor)
        const ref = room?.client_nombre ? referido : 'tu referido'
        const monto = comisionFmt || 'este caso'
        const AVISO = {
          inicio:     ['gestor_codigo_usado', [saludo, ref, room?.area_derecho || 'consulta general']],
          en_curso:   ['gestor_consulta_en_curso', [saludo, ref]],
          cierre:     ['gestor_comision_disponible', [saludo, ref, monto]],
          pago:       ['gestor_comision_pagada', [saludo, monto, ref]],
          rechazado:  ['gestor_consulta_rechazada', [saludo, ref]],
          no_exitoso: ['gestor_consulta_sin_concretar', [saludo, ref]],
        }[evento]
        if (AVISO) await enviarAviso(AVISO[0], { to: gestor.telefono, params: AVISO[1] })
      }

      // Sella la etapa en la sala (best-effort; 'pago' es por cobro, no por sala,
      // pero también se sella para que el orden quede registrado).
      if (rid) {
        try {
          await fetch(`${SUPABASE_URL}/rest/v1/chat_rooms?id=eq.${encodeURIComponent(rid)}`, {
            method: 'PATCH',
            headers: svcHeaders({ Prefer: 'return=minimal' }),
            body: JSON.stringify({ traza_gestor: evento }),
          })
        } catch { /* noop */ }
      }

      return res.status(200).json({ ok: true, sent: `gestor_${evento}` })
    }

    // ── Notificación al abogado cuando llega consulta nueva ──
    // Solo `lawyerId`: el correo se resuelve server-side con service role.
    // (El fallback legacy `lawyerEmail` se eliminó — permitía usar este
    // endpoint sin auth como relay de correo hacia direcciones arbitrarias,
    // arriesgando la suspensión de la cuenta Gmail de la firma.)
    if (type === 'new_consultation') {
      const { lawyerId, roomId } = data || {}

      if (!lawyerId || !roomId) {
        return res.status(400).json({ error: 'Faltan lawyerId o roomId.' })
      }
      // Este aviso lo dispara el flujo ANÓNIMO del cliente, así que no hay
      // sesión que validar. En su lugar exigimos que el profesional esté
      // REALMENTE asignado a esa sala; si no, no enviamos nada. Así el endpoint
      // no puede usarse como relay para spamear a cualquier profesional: solo
      // avisa a alguien que en efecto tiene asignada la consulta indicada.
      if (!(await lawyerAssignedToRoom(lawyerId, roomId))) {
        return res.status(403).json({ error: 'El profesional no está asignado a esa sala.' })
      }
      const pro = await resolveProfessionalEmail(lawyerId)
      if (!pro?.email) {
        return res.status(400).json({ error: 'No se pudo resolver el correo del profesional.' })
      }
      // Nombre del cliente y área desde la BD (no del body): el contenido del
      // correo refleja la sala real, no texto arbitrario del que llama.
      const room = await resolveRoomInfo(roomId)

      const { subject, html } = emailAbogado({
        nombreAbogado: `${pro.nombre || ''} ${pro.apellido || ''}`.trim() || 'profesional',
        nombreCliente: room?.client_nombre || 'un cliente',
        area:          room?.area_derecho || '',
        ctaUrl,
      })

      await transporter.sendMail({
        from: `"Parada Bridge" <${process.env.GMAIL_USER}>`,
        to: pro.email,
        subject,
        html,
      })

      // Llamada anónima: el WhatsApp solo sale para una sala recién creada
      // (30 min), así repetir la llamada más tarde no le llena el celular.
      const creada = room?.created_at ? new Date(room.created_at).getTime() : 0
      if (creada && Date.now() - creada < 30 * 60 * 1000) {
        await enviarAviso('consulta_recibida', {
          to: pro.telefono,
          params: [saludoDe(pro), room?.client_nombre || 'un cliente', room?.area_derecho || 'un tema general'],
        })
      }

      return res.status(200).json({ ok: true, sent: 'lawyer' })
    }

    // ── Notificación al profesional sobre chat inactivo ──
    // Disparado manualmente por el superadmin desde AdminPage > tab Alertas
    // cuando un chat lleva +24h sin actividad. Resuelve el correo del
    // profesional con service role (no se expone en el cliente).
    if (type === 'chat_inactivity') {
      // Acción de admin (tab Alertas): envía correo al profesional Y sella
      // notificado_at (ancla la barrera de 4h). Debe exigir cuenta de panel — antes
      // era invocable sin auth, permitiendo manipular el reloj de reasignación.
      const caller = await getCallerProfile(req)
      if (!esPanel(caller)) {
        return res.status(401).json({ error: 'No autorizado.' })
      }
      const { lawyerId, roomId, clientNombre, area, createdAt } = data || {}
      if (!lawyerId) {
        return res.status(400).json({ error: 'Falta lawyerId.' })
      }
      const pro = await resolveProfessionalEmail(lawyerId)
      if (!pro?.email) {
        return res.status(400).json({ error: 'No se pudo resolver el correo del profesional.' })
      }
      const nombreAbogado = `${pro.nombre || ''} ${pro.apellido || ''}`.trim() || 'profesional'

      const { subject, html } = emailInactividad({
        nombreAbogado,
        nombreCliente: clientNombre || 'un cliente',
        area:          area || '',
        createdAt,
        ctaUrl,
      })

      await transporter.sendMail({
        from: `"Parada Bridge" <${process.env.GMAIL_USER}>`,
        to: pro.email,
        subject,
        html,
      })
      await enviarAviso('consulta_pendiente_respuesta', {
        to: pro.telefono,
        params: [saludoDe(pro), clientNombre || 'un cliente'],
      })

      // Ancla la barrera de 4h: sella `notificado_at` en la(s) notificación(es)
      // de inactividad sin atender de esta sala, SOLO si aún no tienen sello
      // (`notificado_at=is.null`) — así un reenvío no reinicia el reloj de la
      // barrera. Best-effort: si el PATCH falla no rompemos el correo (que ya
      // se envió). Requiere `data.roomId`; con solo `lawyerId` se omite.
      let stamped = false
      if (roomId && SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY) {
        try {
          const nowIso = new Date().toISOString()
          const patchRes = await fetch(
            `${SUPABASE_URL}/rest/v1/notificaciones` +
            `?room_id=eq.${encodeURIComponent(roomId)}` +
            `&tipo=eq.inactividad&atendida=eq.false&notificado_at=is.null`,
            {
              method: 'PATCH',
              headers: {
                apikey:          SUPABASE_SERVICE_ROLE_KEY,
                Authorization:   `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
                'Content-Type':  'application/json',
                Prefer:          'return=minimal',
              },
              body: JSON.stringify({ notificado_at: nowIso }),
            }
          )
          stamped = patchRes.ok
        } catch (err) {
          console.error('[notify] stamp notificado_at failed:', err?.message || err)
        }
      }

      return res.status(200).json({ ok: true, sent: 'lawyer_inactivity', stamped })
    }

    // ── Emitir factura de la comisión en Alegra (Sub-proyecto B) ──
    // La dispara MisPagos tras un pago exitoso (pagar_pago). Autenticada: solo
    // el profesional dueño del pago. Best-effort: si Alegra falla, responde 200
    // con ok:false para NO romper el flujo de pago (que ya quedó registrado).
    if (type === 'alegra_factura') {
      const caller = await getCallerProfile(req)
      if (!esProfesional(caller)) {
        return res.status(401).json({ error: 'No autorizado.' })
      }
      if (!ALEGRA_EMAIL || !ALEGRA_TOKEN) {
        // Aún no configurada: no es un error para el usuario.
        return res.status(200).json({ ok: false, skipped: 'not_configured' })
      }
      const { pagoId } = data || {}
      if (!pagoId) return res.status(400).json({ error: 'Falta pagoId.' })

      const pago = await getPagoProfesional(pagoId)
      if (!pago) return res.status(404).json({ error: 'Pago no encontrado.' })
      if (pago.profesional_id !== caller.id) return res.status(403).json({ error: 'No autorizado.' })
      if (pago.estado !== 'pagado') return res.status(400).json({ error: 'El pago no está confirmado.' })
      if (pago.alegra_factura_id) {
        return res.status(200).json({ ok: true, already: true, numero: pago.alegra_factura_numero })
      }

      try {
        const result = await emitirFacturaAlegra(pagoId)
        return res.status(200).json(result)
      } catch (err) {
        console.error('[notify] alegra_factura failed:', err?.message || err,
          '| path:', err?.alegraPath, '| status:', err?.alegraStatus, '| body:', err?.alegraBody)
        // 200 + ok:false: el pago ya está hecho; la factura se puede reintentar.
        return res.status(200).json({ ok: false, error: 'No se pudo emitir la factura en Alegra.' })
      }
    }

    // ── Firma de integridad para abrir el Widget de Wompi (Fase 2) ──
    // Autenticada: solo el profesional dueño del pago pendiente. Devuelve la
    // referencia + monto + firma para que MisPagos abra el widget. La firma se
    // calcula server-side (el integrity secret NUNCA va al navegador).
    if (type === 'wompi_firma') {
      const caller = await getCallerProfile(req)
      if (!esProfesional(caller)) {
        return res.status(401).json({ error: 'No autorizado.' })
      }
      if (!WOMPI_PUBLIC_KEY || !WOMPI_INTEGRITY_SECRET) {
        return res.status(200).json({ ok: false, skipped: 'not_configured' })
      }
      const { pagoId } = data || {}
      if (!pagoId) return res.status(400).json({ error: 'Falta pagoId.' })

      const pago = await getPagoProfesional(pagoId)
      if (!pago) return res.status(404).json({ error: 'Pago no encontrado.' })
      if (pago.profesional_id !== caller.id) return res.status(403).json({ error: 'No autorizado.' })
      if (pago.estado !== 'pendiente') return res.status(400).json({ error: 'El pago no está pendiente.' })

      // Prefijo de marca (pb_ = Parada Bridge) para diferenciar en una cuenta
      // Wompi compartida con otra marca (misma empresa/NIT).
      const reference     = `pb_pp_${pagoId}`
      const amountInCents = Math.round(Number(pago.monto) * 100)
      const currency      = 'COP'
      const integrity = crypto
        .createHash('sha256')
        .update(`${reference}${amountInCents}${currency}${WOMPI_INTEGRITY_SECRET}`)
        .digest('hex')

      // Guarda la referencia (best-effort) para conciliar en el webhook.
      if (SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY) {
        try {
          await fetch(`${SUPABASE_URL}/rest/v1/pagos_profesional?id=eq.${encodeURIComponent(pagoId)}`, {
            method: 'PATCH',
            headers: svcHeaders({ Prefer: 'return=minimal' }),
            body: JSON.stringify({ wompi_reference: reference }),
          })
        } catch { /* noop */ }
      }

      return res.status(200).json({ ok: true, publicKey: WOMPI_PUBLIC_KEY, reference, amountInCents, currency, integrity })
    }

    // (La rama 'lawyer_joined' se eliminó: era código muerto — ningún flujo
    // del frontend la llamaba — y aceptaba un correo de destino arbitrario
    // del body sin auth, es decir, un relay de spam con la marca de la firma.)

    return res.status(400).json({ error: 'Tipo de notificación no reconocido' })

  } catch (err) {
    console.error('Error enviando email:', err)
    // Sin filtrar detalles internos (SMTP/credenciales) al cliente.
    return res.status(500).json({ error: 'No se pudo enviar la notificación.' })
  }
}
