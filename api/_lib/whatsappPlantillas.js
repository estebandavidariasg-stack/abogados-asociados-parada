// ───────────────────────────────────────────────────────────────────────────
// api/_lib/whatsappPlantillas.js
//
// Catálogo ÚNICO de las plantillas de WhatsApp de la plataforma: lo usa el
// servidor para enviarlas (nombre, idioma y orden de los {{n}}) y lo usa
// scripts/whatsapp-plantillas.mjs para crearlas en la cuenta de WhatsApp
// Business (WHATSAPP_WABA_ID) y ver su estado de revisión.
//
// Textos aprobados por Esteban el 2026-11-30. Reglas que respetan:
//   • sin dos puntos en lo que lee la persona; botones en Title Case;
//   • Meta no acepta un {{n}} al principio ni al final del cuerpo, ni dos
//     {{n}} seguidos; por eso dos textos se reordenaron sin cambiar el sentido
//     (gestor_codigo_usado, proyecto_resultado);
//   • las de código (AUTHENTICATION) tienen texto fijo de Meta: solo se elige
//     el aviso de seguridad, el vencimiento y el botón "Copiar código".
//
// `params` documenta qué va en cada {{n}} del cuerpo, en orden. `boton` dice
// si el botón lleva una parte variable al final de la URL (se pasa como
// botones: [{ tipo: 'url', indice: 0, valor }] a enviarPlantilla).
// Cambiar un texto aprobado = crear una plantilla con otro nombre o editarla
// en WhatsApp Manager (Meta la vuelve a revisar).
//
// 2026-11-30: Meta pasó a MARKETING nueva_consulta, consulta_sin_atender,
// gestor_consulta_avanza y admin_nueva_pqr (en marketing cuestan más y Meta
// puede no entregarlas). Se reemplazaron por consulta_recibida,
// consulta_pendiente_respuesta, gestor_consulta_en_curso y admin_pqr_radicada:
// mismos datos, contando el hecho, sin "nueva" ni "lo antes posible" (textos
// aprobados por Esteban). Las viejas se borraron de Meta el 2026-12-01.
//
// `video` (solo bienvenida_profesional): la plantilla lleva el video en el
// encabezado. `archivo` es el que scripts/whatsapp-plantillas.mjs sube a Meta
// como muestra al crearla; `url` es de donde Meta lo descarga en cada envío
// (el mismo archivo servido por paradabridge.com desde public/). Para cambiar
// el video basta con reemplazar ese archivo y desplegar: la plantilla no
// cambia.
// ───────────────────────────────────────────────────────────────────────────

export const IDIOMA_PLANTILLAS = 'es'

const SITIO = 'https://paradabridge.com'
const PANEL = `${SITIO}/?loginModal=true`
const PANEL_GESTOR = `${SITIO}/perfil-gestor`

// Componentes de una plantilla de utilidad: cuerpo con ejemplos + botón opcional.
function utilidad(cuerpo, ejemplo, boton) {
  const comps = [{ type: 'BODY', text: cuerpo, example: { body_text: [ejemplo] } }]
  if (boton) {
    const b = { type: 'URL', text: boton.texto, url: boton.url }
    if (boton.ejemplo) b.example = [boton.ejemplo]
    comps.push({ type: 'BUTTONS', buttons: [b] })
  }
  return comps
}

function codigo(minutos) {
  return [
    { type: 'BODY', add_security_recommendation: true },
    { type: 'FOOTER', code_expiration_minutes: minutos },
    { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: 'Copiar código' }] },
  ]
}

export const PLANTILLAS = {
  // ── Códigos ──────────────────────────────────────────────────────────────
  codigo_verificacion: {
    categoria: 'AUTHENTICATION',
    params: ['código'],
    boton: 'código',          // el botón "Copiar código" repite el código
    componentes: codigo(10),
  },
  codigo_recuperacion: {
    categoria: 'AUTHENTICATION',
    params: ['código'],
    boton: 'código',
    componentes: codigo(60),
  },

  // ── Profesionales ────────────────────────────────────────────────────────
  // Al terminar el registro (abogado, contador o firma; el gestor no), con el
  // video del panel arriba del texto. {{2}} = 'abogado' | 'contador' | 'firma',
  // las mismas palabras de los correos.
  bienvenida_profesional: {
    categoria: 'UTILITY',
    params: ['nombre', 'rol (abogado / contador / firma)'],
    video: {
      archivo: 'public/whatsapp/bienvenida-profesional.mp4',
      url: `${SITIO}/whatsapp/bienvenida-profesional.mp4`,
    },
    componentes: utilidad(
      'Hola {{1}}, gracias por registrarte en Parada Bridge como {{2}}. Tu solicitud ya está en revisión y te avisaremos por aquí cuando sea aprobada. Mientras tanto te dejamos este video con lo que necesitas saber para empezar.',
      ['Laura', 'abogado'],
      { texto: 'Conocer Parada Bridge', url: SITIO },
    ),
  },
  cuenta_aprobada: {
    categoria: 'UTILITY',
    params: ['nombre', 'siguiente paso'],
    componentes: utilidad(
      'Hola {{1}}, tu cuenta de Parada Bridge fue aprobada. Ya puedes entrar a tu panel y {{2}}. Te enviamos los detalles a tu correo.',
      ['Laura', 'empezar a recibir consultas'],
      { texto: 'Entrar a Mi Panel', url: PANEL },
    ),
  },
  solicitud_no_aprobada: {
    categoria: 'UTILITY',
    params: ['nombre'],
    componentes: utilidad(
      'Hola {{1}}, revisamos tu solicitud de registro en Parada Bridge y por ahora no fue aprobada. Te enviamos los detalles a tu correo.',
      ['Laura'],
    ),
  },
  consulta_recibida: {
    categoria: 'UTILITY',
    params: ['nombre', 'cliente', 'área'],
    componentes: utilidad(
      'Hola {{1}}, recibiste la consulta de {{2}} sobre {{3}} en Parada Bridge. Queda en tu panel para que la respondas.',
      ['Laura', 'Carlos Pérez', 'Derecho laboral'],
      { texto: 'Ver Consulta', url: PANEL },
    ),
  },
  consulta_asignada: {
    categoria: 'UTILITY',
    params: ['nombre'],
    componentes: utilidad(
      'Hola {{1}}, se te asignó una consulta en Parada Bridge. Entra a tu panel para atenderla.',
      ['Laura'],
      { texto: 'Ver Consulta', url: PANEL },
    ),
  },
  consulta_pendiente_respuesta: {
    categoria: 'UTILITY',
    params: ['nombre', 'cliente'],
    componentes: utilidad(
      'Hola {{1}}, la consulta de {{2}} que tienes asignada sigue pendiente de respuesta desde hace más de 24 horas. Puedes responderla desde tu panel.',
      ['Laura', 'Carlos Pérez'],
      { texto: 'Ver Consulta', url: PANEL },
    ),
  },
  mensaje_administrador: {
    categoria: 'UTILITY',
    params: ['nombre'],
    componentes: utilidad(
      'Hola {{1}}, el equipo de Parada Bridge te escribió en el chat interno. Entra a tu panel para leer el mensaje.',
      ['Laura'],
      { texto: 'Entrar a Mi Panel', url: PANEL },
    ),
  },

  // ── Gestores ─────────────────────────────────────────────────────────────
  // Reemplaza a `gestor_codigo` ("tu código de gestor … es {{2}}"), que Meta
  // rechazó por INCORRECT_CATEGORY: un código en el texto le parece un OTP.
  // Este no lleva el valor; el gestor lo ve en su panel.
  gestor_qr_activo: {
    categoria: 'UTILITY',
    params: ['nombre'],
    componentes: utilidad(
      'Hola {{1}}, ya está activo tu QR de gestor en Parada Bridge. Encuéntralo en tu panel y compártelo con tus referidos para que lo usen al abrir su consulta.',
      ['Andrés'],
      { texto: 'Ver Mi QR', url: PANEL_GESTOR },
    ),
  },
  gestor_codigo_usado: {
    categoria: 'UTILITY',
    params: ['nombre', 'referido', 'área'],
    componentes: utilidad(
      'Hola {{1}}, tu código fue usado por {{2}} para abrir una consulta en el área de {{3}}. Te avisaremos cuando avance.',
      ['Andrés', 'Carlos', 'Derecho laboral'],
    ),
  },
  gestor_consulta_en_curso: {
    categoria: 'UTILITY',
    params: ['nombre', 'referido'],
    componentes: utilidad(
      'Hola {{1}}, la consulta de tu referido {{2}} ya está en curso con un profesional de Parada Bridge.',
      ['Andrés', 'Carlos'],
    ),
  },
  gestor_comision_disponible: {
    categoria: 'UTILITY',
    params: ['nombre', 'referido', 'monto'],
    componentes: utilidad(
      'Hola {{1}}, la consulta de {{2}} se cerró con éxito. Tu comisión de {{3}} ya está disponible en tu panel.',
      ['Andrés', 'Carlos', '$1.000'],
    ),
  },
  gestor_comision_pagada: {
    categoria: 'UTILITY',
    params: ['nombre', 'monto', 'referido'],
    componentes: utilidad(
      'Hola {{1}}, te pagamos la comisión de {{2}} por la consulta de {{3}}. El comprobante está disponible en tu panel.',
      ['Andrés', '$1.000', 'Carlos'],
      { texto: 'Ver Comprobante', url: PANEL_GESTOR },
    ),
  },
  gestor_consulta_rechazada: {
    categoria: 'UTILITY',
    params: ['nombre', 'referido'],
    componentes: utilidad(
      'Hola {{1}}, la consulta de {{2}} fue rechazada y no genera comisión.',
      ['Andrés', 'Carlos'],
    ),
  },
  gestor_consulta_sin_concretar: {
    categoria: 'UTILITY',
    params: ['nombre', 'referido'],
    componentes: utilidad(
      'Hola {{1}}, la consulta de {{2}} se cerró sin concretarse y no genera comisión.',
      ['Andrés', 'Carlos'],
    ),
  },

  // ── Clientes y votantes ──────────────────────────────────────────────────
  consulta_cambio_profesional: {
    categoria: 'UTILITY',
    params: ['nombre', 'profesional'],
    componentes: utilidad(
      'Hola {{1}}, tu consulta en Parada Bridge sigue en marcha. Ahora la atiende {{2}}, que te responderá en el chat.',
      ['Carlos', 'Laura Gómez'],
      { texto: 'Ir a Mi Consulta', url: `${SITIO}/#chat` },
    ),
  },
  pqr_radicada: {
    categoria: 'UTILITY',
    params: ['nombre', 'tipo (petición/queja/reclamo)', 'radicado'],
    componentes: utilidad(
      'Hola {{1}}, recibimos tu {{2}} con el radicado {{3}}. Te responderemos dentro de los 15 días hábiles que fija la ley.',
      ['Carlos', 'petición', 'PQR-20261130-001'],
    ),
  },
  opinion_experiencia: {
    categoria: 'UTILITY',
    params: ['nombre'],
    boton: 'token de la reseña',
    componentes: utilidad(
      'Hola {{1}}, gracias por usar Parada Bridge. ¿Nos cuentas cómo te fue? Calificar tu experiencia toma menos de un minuto.',
      ['Carlos'],
      { texto: 'Calificar', url: `${SITIO}/opinar?token={{1}}`, ejemplo: `${SITIO}/opinar?token=3f9a1c7e` },
    ),
  },
  proyecto_resultado: {
    categoria: 'UTILITY',
    params: ['nombre', 'número del proyecto', 'aprobado / no aprobado'],
    componentes: utilidad(
      'Hola {{1}}, el proyecto de ley {{2}} en el que votaste fue {{3}} y ya puedes consultar el resultado completo.',
      ['Carlos', '045 de 2026', 'aprobado'],
      { texto: 'Ver Resultado', url: `${SITIO}/proyectos-ley` },
    ),
  },

  // ── Administradores (a cada cuenta de panel con su celular) ──────────────
  // {{2}} lleva el artículo ("la petición", "la queja", "el reclamo"): con
  // "la" fijo en el texto quedaba "la reclamo".
  admin_pqr_radicada: {
    categoria: 'UTILITY',
    params: ['nombre', 'tipo con artículo (la petición / la queja / el reclamo)', 'radicado'],
    componentes: utilidad(
      'Hola {{1}}, se radicó {{2}} número {{3}} en Parada Bridge y quedó pendiente de revisión en el panel de administración.',
      ['Ronaldo', 'la queja', 'PQR-20261130-001'],
      { texto: 'Ir al Panel', url: `${SITIO}/admin` },
    ),
  },
  admin_solicitud_revision: {
    categoria: 'UTILITY',
    params: ['nombre', 'profesional', 'cliente'],
    componentes: utilidad(
      'Hola {{1}}, el profesional {{2}} pidió revisar la consulta de {{3}}. Entra al panel de administración para atenderla.',
      ['Ronaldo', 'Laura Gómez', 'Carlos Pérez'],
      { texto: 'Ir al Panel', url: `${SITIO}/admin` },
    ),
  },
}
