
import { useState, useEffect, useRef, lazy, Suspense } from 'react'
import { createPortal } from 'react-dom'
import { motion, useInView, useReducedMotion } from 'framer-motion'
import { supabase, ensureChatToken } from '../../lib/supabase'
import styles from './ChatSection.module.css'
import AudioPlayer from './AudioPlayer'
import TriagePanel from './TriagePanel'
import {
  ChatImage, ChatLightbox, downloadChatFile, VisorArchivo, MiniaturaAdjunto, subirArchivoChat,
  parseFichas, FichasContacto,
  validarAdjuntoChat, CHAT_FILE_ACCEPT, prepararAdjuntoChat, nombreArchivoSeguro, describirErrorSubida,
  crearGrabadorAudio, extAudio, mimeAudioLimpio, describirErrorMicrofono, AUDIO_CONSTRAINTS,
  revisarContactoArchivo, crearTranscriptor, AVISO_AUDIO_SIN_REVISAR, PdfVisor, ImagenZoom,
  precalentarPdf, descargarDesdeUrl,
  // Visto (✓/✓✓) y presencia del profesional (Conectado / Ausente).
  Visto, Presencia, usePresencia, hayNoLeidosDeOtro, marcarLeidos, aplicarLeidoLocal,
  nuevoIdMensaje, fusionarMensajes, useFirmasEstado,
} from '../../lib/chatFiles'
// Términos de uso y política de datos, leídos en el visor sin salir del flujo.
import { EnlaceLegal } from '../shared/DocumentosLegales'
// Código OTP al correo antes de crear la sala (mismo paso que el registro).
const VerificationStep = lazy(() => import('../auth/VerificationStep'))
import {
  COP, fetchCobroCliente, clienteMarcoPago, subirComprobanteCliente, generarReciboPDF,
  AVISO_COBRO_CLIENTE, AVISO_COSTO_ANTES,
} from '../../lib/cobroAsesoria'
// Lazy: arrastra ~30 kB de datos geográficos (32 departamentos + ~1.100
// municipios) que solo se usan en el paso del formulario, nunca en el
// primer render de la home.
const UbicacionSelector = lazy(() => import('../profile/UbicacionSelector'))
// Firma del cliente: lazy para que pdf-lib/recaptcha NO entren al bundle público.
const FirmaClienteChat = lazy(() => import('../firma/FirmaClienteChat'))
function parseFirma(content) {
  try { const o = JSON.parse(content); return o?.t === 'firma' ? o : null } catch { return null }
}
// Renderiza **negrilla** conservando saltos de línea (los maneja el CSS del bubble).
function renderMensaje(text) {
  if (text == null) return text
  return String(text).split(/(\*\*[^*\n]+\*\*)/g).map((parte, i) => {
    const m = parte.match(/^\*\*([^*\n]+)\*\*$/)
    return m ? <strong key={i}>{m[1]}</strong> : parte
  })
}
function parseFirmaOk(content) {
  try { const o = JSON.parse(content); return o?.t === 'firma_ok' ? o : null } catch { return null }
}
import { IconPaperclip, IconMic, IconFirma, IconDownload, IconUpload } from '../shared/Icons'
import { validarCelular, validarCorreo, normalizarCelular, contieneContacto, contieneContactoHablado, contieneContactoEstricto, formatCedula, esDeptoBogota } from '../../lib/validaciones'
import { sondear } from '../../utils/sondeo'
import { AREAS_DERECHO } from '../../lib/areasDerecho'
import { AREAS_CONTADURIA } from '../../lib/areasContaduria'

// Detecta si el archivo es imagen para renderizar preview inline (WhatsApp style).
function isImage(name) {
  return /\.(jpe?g|png|webp|gif|bmp|svg)$/i.test(name || '')
}


const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL
const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY

// Texto legado del aviso de cobro: algunas salas lo tienen guardado como
// mensaje de sistema. Se oculta del hilo porque ahora se pinta como banner.
const AVISO_COBRO_LEGADO =
  'Esta consulta tiene cobro obligatorio. El profesional definirá el valor antes de asesorarte, ' +
  'lo verás aquí mismo en el chat y el pago se hace directamente a él.'

// Ícono del aviso de cobro (moneda). Inline aquí y en los dashboards para no
// acoplar módulos grandes solo por un banner.
const IconCobro = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="9" />
    <path d="M14.5 9.2a2.6 2.6 0 0 0-2.5-1.6c-1.4 0-2.4.8-2.4 1.9 0 2.5 5 1.4 5 3.9 0 1.2-1.1 2-2.6 2a2.7 2.7 0 0 1-2.6-1.7" />
    <path d="M12 6.2v1.4M12 16.4v1.4" />
  </svg>
)

// ─────────────────────────────────────────────────────────────────────────
// Card design system — scoped to ChatSection.
// Hover states require CSS rules (can't be expressed via inline styles
// without adding state), so we ship a single <style> block alongside the
// cards. Tokens align with the brand palette already declared in the CSS
// module (--ivory / --navy / --gold).
// ─────────────────────────────────────────────────────────────────────────
const AAP_CARD_STYLES = `
  /* ─── Reset/common ────────────────────────────────────────── */
  .aap-card-feature,
  .aap-card-cedula,
  .aap-card-form,
  .aap-card-rating,
  .aap-card-pqr,
  .aap-card-tipo,
  .aap-card-lawyer {
    box-sizing: border-box;
    position: relative;
  }

  /* ─── Keyframes ───────────────────────────────────────────── */
  @keyframes aap-fade-up {
    from { opacity: 0; transform: translateY(18px); }
    to   { opacity: 1; transform: translateY(0); }
  }
  /* aap-float eliminado — framer-motion gestiona el float de las cards */

  /* Major panels: gold accent bar at the top edge */
  .aap-card-cedula,
  .aap-card-form,
  .aap-card-rating { overflow: hidden; }
  .aap-card-cedula::before,
  .aap-card-form::before,
  .aap-card-rating::before {
    content: '';
    position: absolute;
    top: 0; left: 0; right: 0;
    height: 3px;
    background: linear-gradient(
      90deg,
      transparent 0%,
      rgba(201, 168, 76, 0.55) 18%,
      rgba(201, 168, 76, 0.95) 50%,
      rgba(201, 168, 76, 0.55) 82%,
      transparent 100%
    );
    pointer-events: none;
  }

  /* ─── Side feature cards — navy + gold, dramatically scattered ─ */
  .aap-card-feature {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    background:
      radial-gradient(ellipse at 50% 0%, rgba(255, 255, 255, 0.07) 0%, transparent 60%),
      linear-gradient(165deg, #6b3d15 0%, #6d3c1b 50%, #442408 100%);
    border: 1px solid rgba(201, 168, 76, 0.38);
    border-radius: 18px;
    padding: 32px 18px 26px;
    overflow: visible;
    box-shadow:
      0 1px 2px rgba(0, 0, 0, 0.22),
      0 12px 28px rgba(109,60,27, 0.30),
      0 30px 60px rgba(109,60,27, 0.32),
      0 0 0 1px rgba(201, 168, 76, 0.14),
      0 0 42px rgba(201, 168, 76, 0.16),
      inset 0 1px 0 rgba(255, 255, 255, 0.10);
    transition:
      box-shadow 380ms cubic-bezier(0.2, 0.8, 0.2, 1),
      border-color 380ms ease,
      filter 380ms ease;
  }
  .aap-card-feature:hover {
    z-index: 4;
    filter: brightness(1.1) saturate(1.12);
    border-color: rgba(201, 168, 76, 0.85);
    box-shadow:
      0 2px 4px rgba(0, 0, 0, 0.30),
      0 24px 48px rgba(109,60,27, 0.40),
      0 56px 110px rgba(109,60,27, 0.45),
      0 0 0 5px rgba(201, 168, 76, 0.20),
      0 0 70px rgba(201, 168, 76, 0.34),
      inset 0 1px 0 rgba(255, 255, 255, 0.18);
  }

  /* Posicionamiento estático — framer-motion gestiona x/y/rotate en el componente */
  .aap-card-feature[data-side]:first-child       { margin-top: -160px; }
  .aap-card-feature[data-side]:not(:last-child)  { margin-bottom: 30px; }

  /* Icon container — gold gradient chip, navy strokes, outer glow ring */
  .aap-card-feature > div:first-child {
    width: 66px;
    height: 66px;
    border-radius: 18px;
    background: linear-gradient(145deg, #f2d580 0%, #c9a84c 50%, #9a7a2c 100%);
    border: 1px solid rgba(255, 255, 255, 0.25);
    box-shadow:
      0 0 0 3px rgba(201, 168, 76, 0.18),
      0 4px 16px rgba(201, 168, 76, 0.45),
      inset 0 1px 0 rgba(255, 255, 255, 0.65),
      inset 0 -1px 0 rgba(0, 0, 0, 0.18);
    color: #6d3c1b;
    margin: 0 auto 18px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .aap-card-feature > div:first-child svg {
    width: 30px;
    height: 30px;
    stroke-width: 1.8;
  }
  /* Title — white, Cinzel inherited */
  .aap-card-feature h4 {
    font-size: 0.84rem;
    letter-spacing: 0.14em;
    line-height: 1.3;
    color: #ffffff;
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
    margin: 0;
    text-align: center;
  }
  .aap-card-feature h4::after {
    content: '';
    display: block;
    margin: 10px auto 12px;
    width: 34px;
    height: 2px;
    background: linear-gradient(
      90deg,
      rgba(201, 168, 76, 0.25),
      rgba(232, 196, 110, 1.0),
      rgba(201, 168, 76, 0.25)
    );
    border-radius: 2px;
    box-shadow: 0 0 10px rgba(201, 168, 76, 0.45);
  }
  .aap-card-feature p {
    font-size: 0.76rem;
    line-height: 1.7;
    color: rgba(255, 255, 255, 0.78);
    margin: 0;
  }

  /* ─── Major panels: cedula, form, rating ──────────────────── */
  .aap-card-cedula,
  .aap-card-form,
  .aap-card-rating {
    background: linear-gradient(180deg, #ffffff 0%, #fbf9ef 100%);
    border: 1px solid rgba(109,60,27, 0.10);
    border-radius: 18px;
    padding: 40px 36px 32px;
    box-shadow:
      0 1px 3px rgba(109,60,27, 0.05),
      0 12px 28px rgba(109,60,27, 0.08),
      0 28px 64px rgba(109,60,27, 0.10),
      inset 0 1px 0 rgba(255, 255, 255, 0.9);
    transition:
      box-shadow 360ms cubic-bezier(0.2, 0.8, 0.2, 1),
      border-color 360ms ease;
    animation: aap-fade-up 560ms cubic-bezier(0.2, 0.8, 0.2, 1) backwards;
  }
  .aap-card-cedula:hover,
  .aap-card-rating:hover {
    border-color: rgba(109,60,27, 0.16);
    box-shadow:
      0 2px 4px rgba(109,60,27, 0.06),
      0 16px 36px rgba(109,60,27, 0.10),
      0 36px 72px rgba(109,60,27, 0.12),
      inset 0 1px 0 rgba(255, 255, 255, 0.95);
  }
  /* Title — centered, larger, with centered gold rule beneath */
  .aap-card-cedula > p:first-of-type,
  .aap-card-rating > p:first-of-type {
    font-size: 1.45rem;
    letter-spacing: 0.05em;
    color: #6d3c1b;
    margin: 0;
    text-align: center;
  }
  .aap-card-cedula > p:first-of-type::after,
  .aap-card-rating > p:first-of-type::after {
    content: '';
    display: block;
    margin: 14px auto 18px;
    width: 56px;
    height: 2px;
    background: linear-gradient(
      90deg,
      rgba(201, 168, 76, 0.25),
      rgba(201, 168, 76, 0.95),
      rgba(201, 168, 76, 0.25)
    );
    border-radius: 2px;
  }
  /* Hint paragraph below the title — also centered */
  .aap-card-cedula > p:nth-of-type(2),
  .aap-card-rating > p:nth-of-type(2) {
    font-size: 0.95rem;
    color: #604d3d;
    line-height: 1.65;
    margin: 0 0 28px;
    text-align: center;
  }

  /* ─── Tipo selector (Abogado / Contador) ──────────────────── */
  .aap-card-tipo {
    background: linear-gradient(180deg, #ffffff 0%, #fafaf2 100%);
    border: 1px solid rgba(109,60,27, 0.10);
    border-radius: 14px;
    padding: 24px 18px;
    overflow: hidden;
    box-shadow:
      0 1px 2px rgba(109,60,27, 0.05),
      0 4px 12px rgba(109,60,27, 0.07);
    transition:
      transform 240ms cubic-bezier(0.2, 0.8, 0.2, 1),
      border-color 240ms ease,
      box-shadow 240ms ease,
      background 240ms ease;
    cursor: pointer;
    animation: aap-fade-up 420ms cubic-bezier(0.2, 0.8, 0.2, 1) backwards;
  }
  .aap-card-tipo:nth-child(1) { animation-delay: 60ms; }
  .aap-card-tipo:nth-child(2) { animation-delay: 140ms; }
  .aap-card-tipo:hover {
    transform: translateY(-3px);
    border-color: rgba(201, 168, 76, 0.45);
    box-shadow:
      0 2px 6px rgba(109,60,27, 0.08),
      0 14px 30px rgba(109,60,27, 0.12);
  }
  .aap-card-tipo[data-selected="true"] {
    background: linear-gradient(180deg, rgba(201, 168, 76, 0.14) 0%, rgba(201, 168, 76, 0.03) 100%);
    border-color: rgba(201, 168, 76, 0.70);
    box-shadow:
      0 2px 6px rgba(109,60,27, 0.06),
      0 14px 36px rgba(201, 168, 76, 0.24),
      inset 0 1px 0 rgba(255, 255, 255, 0.7);
  }
  .aap-card-tipo[data-selected="true"]::before {
    content: '';
    position: absolute;
    top: 0;
    left: 14%;
    right: 14%;
    height: 3px;
    background: linear-gradient(90deg, transparent, rgba(201, 168, 76, 1), transparent);
    border-radius: 0 0 2px 2px;
  }
  .aap-card-tipo[data-selected="true"]:hover {
    transform: translateY(-3px);
    border-color: rgba(201, 168, 76, 0.85);
    box-shadow:
      0 2px 8px rgba(109,60,27, 0.08),
      0 16px 40px rgba(201, 168, 76, 0.30);
  }

  /* ─── Lawyer / Contador list cards ────────────────────────── */
  .aap-card-lawyer {
    background: linear-gradient(180deg, #ffffff 0%, #fcfbf4 100%);
    border: 1px solid rgba(109,60,27, 0.09);
    border-radius: 14px;
    padding: 18px 20px;
    box-shadow:
      0 1px 2px rgba(109,60,27, 0.04),
      0 4px 10px rgba(109,60,27, 0.06);
    transition:
      transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1),
      border-color 220ms ease,
      box-shadow 220ms ease,
      background 220ms ease;
    cursor: pointer;
    animation: aap-fade-up 380ms cubic-bezier(0.2, 0.8, 0.2, 1) backwards;
  }
  /* Cascading entrance for lists of professionals */
  .aap-card-lawyer:nth-child(1) { animation-delay: 0ms; }
  .aap-card-lawyer:nth-child(2) { animation-delay: 60ms; }
  .aap-card-lawyer:nth-child(3) { animation-delay: 120ms; }
  .aap-card-lawyer:nth-child(4) { animation-delay: 180ms; }
  .aap-card-lawyer:nth-child(5) { animation-delay: 240ms; }
  .aap-card-lawyer:nth-child(n+6) { animation-delay: 300ms; }
  .aap-card-lawyer:hover {
    transform: translateY(-2px);
    border-color: rgba(201, 168, 76, 0.38);
    box-shadow:
      0 2px 4px rgba(109,60,27, 0.05),
      0 12px 28px rgba(109,60,27, 0.12);
  }
  .aap-card-lawyer[data-selected="true"] {
    background: linear-gradient(180deg, rgba(201, 168, 76, 0.10) 0%, rgba(201, 168, 76, 0.02) 100%);
    border-color: rgba(201, 168, 76, 0.65);
    box-shadow:
      0 2px 4px rgba(109,60,27, 0.05),
      0 10px 24px rgba(201, 168, 76, 0.20);
  }
  .aap-card-lawyer[data-selected="true"]:hover {
    transform: translateY(-2px);
    border-color: rgba(201, 168, 76, 0.85);
    box-shadow:
      0 2px 6px rgba(109,60,27, 0.07),
      0 14px 32px rgba(201, 168, 76, 0.26);
  }
  /* Avatar — gold ring on hover/selected for a premium touch */
  .aap-card-lawyer img {
    box-shadow: 0 2px 8px rgba(109,60,27, 0.14);
    border: 2px solid #ffffff;
    outline: 1px solid rgba(109,60,27, 0.10);
    transition: outline-color 220ms ease, box-shadow 220ms ease;
  }
  .aap-card-lawyer:hover img {
    outline-color: rgba(201, 168, 76, 0.45);
  }
  .aap-card-lawyer[data-selected="true"] img {
    outline: 2px solid rgba(201, 168, 76, 0.70);
    box-shadow: 0 2px 12px rgba(201, 168, 76, 0.30);
  }

  /* ─── PQR feedback card ───────────────────────────────────── */
  .aap-card-pqr {
    background: linear-gradient(180deg, #ffffff 0%, #fbfaf3 100%);
    border: 1px solid rgba(109,60,27, 0.10);
    border-left: 4px solid rgba(201, 168, 76, 0.80);
    border-radius: 14px;
    padding: 26px 26px 24px;
    box-shadow:
      0 1px 3px rgba(109,60,27, 0.05),
      0 8px 22px rgba(109,60,27, 0.08);
    transition:
      box-shadow 280ms cubic-bezier(0.2, 0.8, 0.2, 1),
      border-color 280ms ease;
    animation: aap-fade-up 480ms cubic-bezier(0.2, 0.8, 0.2, 1) backwards;
  }
  .aap-card-pqr:hover {
    border-left-color: rgba(201, 168, 76, 0.95);
    box-shadow:
      0 2px 4px rgba(109,60,27, 0.06),
      0 14px 30px rgba(109,60,27, 0.12);
  }

  /* ─── Tablets / narrow desktop — moderate the outward push so the
     side cards don't fall off the viewport on smaller screens ────── */
  @media (max-width: 1180px) {
    .aap-card-feature[data-side]:first-child { margin-top: -110px; }
    .aap-card-feature[data-side="left"]:nth-child(1)  { --aap-x: -28px; }
    .aap-card-feature[data-side="left"]:nth-child(2)  { --aap-x: -10px; }
    .aap-card-feature[data-side="left"]:nth-child(3)  { --aap-x: -22px; }
    .aap-card-feature[data-side="right"]:nth-child(1) { --aap-x: 28px;  }
    .aap-card-feature[data-side="right"]:nth-child(2) { --aap-x: 10px;  }
    .aap-card-feature[data-side="right"]:nth-child(3) { --aap-x: 22px;  }
  }
  @media (max-width: 900px) {
    .aap-card-feature[data-side]:first-child { margin-top: -60px; }
  }

  /* ─── Mobile ──────────────────────────────────────────────── */
  @media (max-width: 640px) {
    .aap-card-feature[data-side]:nth-child(n) {
      --aap-x: 0px; --aap-y: 0px; --aap-y-mid: -6px; --aap-r: 0deg;
    }
    .aap-card-feature {
      padding: 22px 14px 18px;
      border-radius: 16px;
    }
    .aap-card-feature > div:first-child {
      width: 44px;
      height: 44px;
      border-radius: 12px;
      margin-bottom: 12px;
    }
    .aap-card-feature > div:first-child svg {
      width: 20px;
      height: 20px;
    }
    .aap-card-cedula,
    .aap-card-form,
    .aap-card-rating {
      padding: 28px 22px 24px;
      border-radius: 16px;
    }
    .aap-card-cedula > p:first-of-type,
    .aap-card-rating > p:first-of-type {
      font-size: 1.2rem;
    }
    .aap-card-pqr {
      padding: 22px 20px;
      border-radius: 12px;
    }
    .aap-card-tipo {
      padding: 20px 14px;
      border-radius: 12px;
    }
    .aap-card-lawyer {
      padding: 14px 16px;
      border-radius: 12px;
    }
  }

  /* ─── Respeta reduced-motion ─────────────────────────────── */
  @media (prefers-reduced-motion: reduce) {
    .aap-card-feature,
    .aap-card-cedula,
    .aap-card-form,
    .aap-card-rating,
    .aap-card-pqr,
    .aap-card-tipo,
    .aap-card-lawyer {
      animation: none !important;
      transition-duration: 0ms !important;
    }
  }
`


// La IA devuelve un área detallada (ej. "Derecho Laboral - Despido sin causa").
// La mapeamos a los chips canónicos para que el formulario muestre la selección
// correcta. Si no hay coincidencia, conserva el texto de la IA como única área.
function normalizarAreas(detectada, tipo) {
  const lista = tipo === 'contador' ? AREAS_CONTADURIA : AREAS_DERECHO
  const low = String(detectada || '').toLowerCase()
  const matches = lista.filter(a => low.includes(a.toLowerCase()))
  if (matches.length) return matches.slice(0, 3)
  return detectada ? [detectada] : []
}

// SVG inline para no depender de assets externos
const TIPO_OPTIONS = [
  {
    value: 'abogado',
    label: 'Abogado',
    descripcion: 'Asesoría jurídica',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" width="34" height="34">
        <path d="M12 3v18M5 7h14"/>
        <path d="M3 13l2-6 2 6a3 3 0 1 1-4 0z"/>
        <path d="M17 13l2-6 2 6a3 3 0 1 1-4 0z"/>
        <path d="M7 21h10"/>
      </svg>
    ),
  },
  {
    value: 'contador',
    label: 'Contador',
    descripcion: 'Asesoría contable y fiscal',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" width="34" height="34">
        <rect x="5" y="3" width="14" height="18" rx="2"/>
        <rect x="8" y="6" width="8" height="3" rx="0.5"/>
        <circle cx="9"  cy="13" r="0.6" fill="currentColor"/>
        <circle cx="12" cy="13" r="0.6" fill="currentColor"/>
        <circle cx="15" cy="13" r="0.6" fill="currentColor"/>
        <circle cx="9"  cy="16" r="0.6" fill="currentColor"/>
        <circle cx="12" cy="16" r="0.6" fill="currentColor"/>
        <circle cx="15" cy="16" r="0.6" fill="currentColor"/>
        <circle cx="9"  cy="19" r="0.6" fill="currentColor"/>
        <circle cx="12" cy="19" r="0.6" fill="currentColor"/>
        <circle cx="15" cy="19" r="0.6" fill="currentColor"/>
      </svg>
    ),
  },
]

async function hashCedula(cedula) {
  const data = new TextEncoder().encode(cedula.trim())
  const buf  = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2,'0')).join('')
}

// ── Columnas no-PII de chat_rooms accesibles por el cliente anon ───────
// El rol `anon` en BD tiene REVOKE SELECT sobre las columnas con datos
// personales (client_email, client_celular, client_nombre). Esta lista
// debe coincidir con el GRANT SELECT (...) ON public.chat_rooms TO anon.
// Si agregas una columna nueva PÚBLICA, inclúyela aquí Y en el GRANT.
const ANON_ROOM_COLS =
  'id,area_derecho,status,codigo_referencia,tipo_profesional,created_at,updated_at,client_token,client_cedula'

// ── Acceso del cliente a sus salas ─────────────────────────────────────────
// El cliente consulta chat_rooms con su JWT (claim client_token, ver
// ensureChatToken): las políticas RLS v2 acotan las filas a SUS salas. El
// filtro .eq('client_cedula', hash) queda redundante pero inofensivo.
async function fetchMisSalas(hash) {
  const { data } = await supabase.from('chat_rooms')
    .select(ANON_ROOM_COLS).eq('client_cedula', hash).order('created_at', { ascending: false })
  if (Array.isArray(data) && data.length) return data
  // Fallback: si el select directo no ve nada (p. ej. el JWT del cliente no se
  // pudo emitir y la RLS oculta las salas), la RPC mis_salas (SECURITY DEFINER)
  // devuelve las salas del hash igual. Crítico para el tope multi-chat.
  const { ok, data: viaRpc } = await rpcCliente('mis_salas', { p_client_token: hash })
  return ok && Array.isArray(viaRpc) ? viaRpc : (data || [])
}

// Estado de una sala del cliente (acotada por RLS con el JWT del cliente).
// Fallback: RPC estado_sala (SECURITY DEFINER) cuando el select directo no ve
// la fila (JWT ausente).
async function fetchEstadoSala(hash, roomId) {
  const { data } = await supabase.from('chat_rooms').select('status').eq('id', roomId).maybeSingle()
  if (data?.status) return data.status
  const { ok, data: viaRpc } = await rpcCliente('estado_sala', { p_client_token: hash, p_room_id: roomId })
  const fila = Array.isArray(viaRpc) ? viaRpc[0] : viaRpc
  return (ok && fila?.status) || null
}

// Mensajes de la sala del cliente con respaldo por RPC. El SELECT directo usa
// el JWT del cliente; si falta, mis_mensajes (SECURITY DEFINER) devuelve lo
// mismo validando el hash — sin esto el chat se veía VACÍO (ni el mensaje
// inicial) cuando /api/chat_token no estaba disponible.
async function fetchMensajesCliente(hash, roomId, limit = 300) {
  const { data } = await supabase.from('chat_messages').select('*')
    .eq('room_id', roomId).order('created_at', { ascending: false }).limit(limit)
  if (Array.isArray(data) && data.length) return data
  const { ok, data: viaRpc } = await rpcCliente('mis_mensajes', {
    p_client_token: hash, p_room_id: roomId, p_limit: limit,
  })
  if (ok && Array.isArray(viaRpc)) return viaRpc
  return Array.isArray(data) ? data : []
}

// Crea la sala del cliente. Mantiene el manejo de colisión de codigo_referencia
// (UNIQUE legacy). Devuelve { room, error }.
async function crearSalaCliente(hash, baseRoom, codigoRef) {
  let { data: inserted, error } = await supabase.from('chat_rooms')
    .insert({ ...baseRoom, codigo_referencia: codigoRef })
    .select(ANON_ROOM_COLS).single()
  if (error?.code === '23505') {
    console.warn('[crearSalaCliente] codigo_referencia colisiona con UNIQUE — reintentando sin él')
    const retry = await supabase.from('chat_rooms')
      .insert({ ...baseRoom, codigo_referencia: null })
      .select(ANON_ROOM_COLS).single()
    inserted = retry.data
    error    = retry.error
  }
  return { room: inserted, error }
}

// Creación ROBUSTA de la sala: intenta el INSERT directo (rápido, usa el JWT
// del cliente) y, si la RLS lo rechaza (JWT ausente/expirado — p. ej.
// /api/chat_token caído), cae a la RPC crear_sala_completa (SECURITY DEFINER)
// que crea sala + asignación + primer mensaje en una sola llamada y hace
// cumplir el tope de 5 casos en el servidor.
async function crearSalaRobusta(hash, baseRoom, codigoRef, lawyerId, mensaje) {
  const { room, error } = await crearSalaCliente(hash, baseRoom, codigoRef)
  if (room && !error) return { room, viaRpc: false, error: null }
  console.warn('[crearSalaRobusta] INSERT directo rechazado — usando RPC crear_sala_completa:', error?.message)
  const { ok, data, errText } = await rpcCliente('crear_sala_completa', {
    p_client_token:      hash,
    p_area_derecho:      baseRoom.area_derecho,
    p_client_email:      baseRoom.client_email,
    p_client_nombre:     baseRoom.client_nombre,
    p_client_celular:    baseRoom.client_celular,
    p_client_genero:     baseRoom.client_genero,
    p_tipo_profesional:  baseRoom.tipo_profesional,
    p_codigo_referencia: codigoRef,
    p_lawyer_id:         lawyerId || null,
    p_mensaje:           mensaje || null,
  })
  if (ok && data?.id) return { room: data, viaRpc: true, error: null }
  if ((errText || '').includes('tope_casos_abiertos')) {
    return { room: null, viaRpc: false, error: { message: 'tope_casos_abiertos' } }
  }
  return { room: null, viaRpc: false, error: error || { message: 'No se pudo crear la sala' } }
}

// ── Multi-chat del cliente ─────────────────────────────────────────────────
// Un cliente puede tener hasta 5 casos abiertos a la vez; para abrir otro
// debe eliminar (cerrar) alguno. Las RPC nuevas viven en
// docs/sql/correcciones-2026-09-03.sql; hay fallback si aún no están aplicadas.
const MAX_CASOS_ABIERTOS = 5
const esSalaAbierta = s => s === 'waiting' || s === 'active' || s === 'open'

// El insert directo del cliente en chat_messages lo rechaza la política
// "Enviar mensajes" (ver docs/sql/registro-2026-09-17.sql). Tras el primer
// rechazo de la visita se va directo al RPC: cada mensaje se ahorra un viaje
// de ida y vuelta que ya se sabe que falla.
let insertDirectoRechazado = false

async function rpcCliente(fn, body) {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      return { ok: false, data: null, errText }
    }
    return { ok: true, data: await res.json().catch(() => null), errText: '' }
  } catch { return { ok: false, data: null, errText: 'red' } }
}

// Casos del cliente CON el profesional asignado (nombre/foto/áreas) y la fecha
// del último mensaje. Fallback: listado plano sin profesional.
async function fetchMisSalasDetalle(hash) {
  const { ok, data } = await rpcCliente('mis_salas_detalle', { p_client_token: hash })
  if (ok && Array.isArray(data)) return data
  const rooms = await fetchMisSalas(hash)
  return (rooms || []).map(r => ({
    ...r, prof_nombre: null, prof_foto: null, prof_areas: null,
    last_msg_at: r.updated_at || r.created_at,
  }))
}

// El cliente elimina (cierra) una conversación para liberar cupo.
async function cerrarSalaComoCliente(hash, roomId) {
  const { ok, data } = await rpcCliente('cerrar_sala_cliente', { p_client_token: hash, p_room_id: roomId })
  return ok && data === true
}

// Datos personales del cliente guardados tras su primera consulta — así una
// nueva consulta con otro profesional no obliga a rellenar todo de nuevo.
function guardarDatosCliente(form) {
  try {
    const { nombre, apellido, ciudad, departamento, barrio, correo, celular, genero } = form
    localStorage.setItem('chat_form_data', JSON.stringify({ nombre, apellido, ciudad, departamento, barrio, correo, celular, genero }))
    if (form.descripcion) localStorage.setItem('chat_last_desc', form.descripcion)
  } catch { /* almacenamiento lleno/privado: sin drama */ }
}
function leerDatosCliente() {
  try { return JSON.parse(localStorage.getItem('chat_form_data') || 'null') } catch { return null }
}

function formatSize(bytes) {
  if (!bytes) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1048576) return `${(bytes/1024).toFixed(1)} KB`
  return `${(bytes/1048576).toFixed(1)} MB`
}

// Quita el "orientativo, no vinculante" que la IA suele anexar al costo — la
// nota debajo ya lo aclara, así el número se muestra limpio.
function limpiarCosto(v) {
  return String(v || '').replace(/[,;.\s]*orientativ[oa][\s\S]*$/i, '').trim() || String(v || '')
}

async function notificarAbogado({ lawyerId, roomId }) {
  // Pasa lawyerId + roomId. El endpoint resuelve server-side el email, el
  // nombre del cliente y el área DESDE la sala (no confía en datos del body) y
  // verifica que el profesional esté asignado a esa sala antes de enviar el
  // correo — así no se puede usar como relay para spamear a cualquiera.
  try {
    await fetch('/api/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'new_consultation', data: { lawyerId, roomId } }),
    })
  } catch (err) { console.error('Error notificando abogado:', err) }
}

// Trazabilidad del gestor — etapa 'inicio' (alguien usó su código QR). El
// endpoint resuelve el gestor desde la sala real y dedupea por sala, así que
// es fire-and-forget e inofensivo si la sala no trae código.
function notificarGestorInicio(roomId) {
  try {
    fetch('/api/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'gestor_trazabilidad', data: { evento: 'inicio', roomId } }),
    }).catch(() => {})
  } catch { /* noop */ }
}

const CARDS_LEFT = [
  {
    icon: (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>),
    title: 'Cifrado seguro',
    text: 'Tu información viaja protegida con encriptación de extremo a extremo.',
    xOffset: -64, yFloat: [0, -12, 0], rotate: -3.5,
    floatDuration: 4.8, floatDelay: 0, entranceDelay: 0,
  },
  {
    icon: (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>),
    title: 'Identidad anónima',
    text: 'Tu cédula se convierte en un código único. Nadie sabrá quién eres.',
    xOffset: -28, yFloat: [0, 11, 0], rotate: 2.5,
    floatDuration: 5.2, floatDelay: 0.3, entranceDelay: 0.1,
  },
  {
    icon: (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>),
    title: 'Cobertura nacional e internacional',
    text: 'Abogados en Colombia y en el exterior, listos para atender tu caso.',
    xOffset: -50, yFloat: [0, -14, 0], rotate: -1.5,
    floatDuration: 4.5, floatDelay: 0.6, entranceDelay: 0.2,
  },
]
const CARDS_RIGHT = [
  {
    icon: (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>),
    title: 'Especialistas verificados',
    text: 'Abogados y contadores con credenciales comprobadas en tu área.',
    xOffset: 64, yFloat: [0, -11, 0], rotate: 3.5,
    floatDuration: 5.0, floatDelay: 0.15, entranceDelay: 0.05,
  },
  {
    icon: (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>),
    title: 'Respuesta rápida',
    text: 'Recibe orientación legal en minutos desde cualquier dispositivo.',
    xOffset: 28, yFloat: [0, 13, 0], rotate: -2.5,
    floatDuration: 4.3, floatDelay: 0.45, entranceDelay: 0.15,
  },
  {
    icon: (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 8v4l3 3"/></svg>),
    title: 'Atención oportuna',
    text: 'Un profesional disponible toma tu caso lo antes posible.',
    xOffset: 50, yFloat: [0, -15, 0], rotate: 1.5,
    floatDuration: 5.4, floatDelay: 0.75, entranceDelay: 0.25,
  },
]

const FM_EASE = [0.16, 1, 0.3, 1]

function FeatureCardItem({ card, side, triggered, live, prefersReduced }) {
  const xStart = (side === 'left' ? -90 : 90) + card.xOffset
  // Los bucles (flotar + halo) solo corren cuando la tarjeta ya entró Y sigue
  // visible. Fuera de viewport se apagan para no repintar/componer en vano.
  const floating = triggered && live && !prefersReduced

  return (
    <motion.div
      className={`${styles.featureCard} aap-card-feature`}
      data-side={side}
      initial={{ opacity: 0, x: xStart, rotate: card.rotate }}
      animate={triggered ? {
        opacity: 1,
        x: card.xOffset,
        rotate: card.rotate,
        y: floating ? card.yFloat : 0,
      } : {
        opacity: 0,
        x: xStart,
        rotate: card.rotate,
      }}
      transition={{
        opacity: { duration: 0.72, ease: FM_EASE, delay: card.entranceDelay },
        x:       { duration: 0.88, ease: FM_EASE, delay: card.entranceDelay },
        rotate:  { duration: 0 },
        y: floating ? {
          duration: card.floatDuration,
          repeat: Infinity,
          ease: 'easeInOut',
          delay: card.entranceDelay + 0.9,
          times: [0, 0.5, 1],
        } : { duration: 0.6, ease: 'easeOut' },
      }}
      whileHover={prefersReduced ? {} : {
        scale: 1.07,
        transition: { type: 'spring', stiffness: 260, damping: 18 },
      }}
    >
      {/* Icon chip — halo dorado "respirando". Animamos opacity/scale de una
          capa compuesta (GPU); antes se animaba box-shadow, que repinta cada
          frame en el hilo principal y trababa el scroll. */}
      <div className={styles.cardIconWrap}>
        <motion.span
          className={styles.cardIconGlow}
          aria-hidden="true"
          animate={floating
            ? { opacity: [0.35, 0.85, 0.35], scale: [1, 1.14, 1] }
            : { opacity: prefersReduced ? 0.5 : 0.45, scale: 1 }}
          transition={floating ? {
            duration: 2.6,
            repeat: Infinity,
            ease: 'easeInOut',
            delay: card.entranceDelay + 1.4,
          } : { duration: 0.4 }}
        />
        {card.icon}
      </div>
      <h4 className={styles.cardTitle}>{card.title}</h4>
      <p className={styles.cardText}>{card.text}</p>
    </motion.div>
  )
}

function SideCards({ cards, side }) {
  const ref = useRef(null)
  // Entrada: una sola vez. `live`: visibilidad en vivo que apaga los bucles
  // cuando la sección sale de pantalla (clave para que no trabe el scroll).
  const entered = useInView(ref, { once: true, amount: 0.25 })
  const live = useInView(ref, { amount: 0 })
  const prefersReduced = useReducedMotion()

  return (
    <div ref={ref} className={styles.sideCards}>
      {cards.map((card) => (
        <FeatureCardItem
          key={card.title}
          card={card}
          side={side}
          triggered={entered}
          live={live}
          prefersReduced={prefersReduced}
        />
      ))}
    </div>
  )
}

function StarRating({ value, onChange }) {
  const [hovered, setHovered] = useState(0)
  return (
    <div style={{ display:'flex', gap:8 }}>
      {[1,2,3,4,5].map(star => (
        <span key={star} onClick={() => onChange(star)}
          onMouseEnter={() => setHovered(star)} onMouseLeave={() => setHovered(0)}
          style={{ fontSize:'2.4rem', cursor:'pointer',
            color: star <= (hovered||value) ? 'var(--gold)' : '#2a2a2a',
            transition:'color 0.15s, transform 0.1s',
            transform: star <= (hovered||value) ? 'scale(1.15)' : 'scale(1)',
            lineHeight:1, userSelect:'none' }}>★</span>
      ))}
    </div>
  )
}

function RatingPanel({ roomId, onDone }) {
  const [lawyers, setLawyers]       = useState([])
  const [ratings, setRatings]       = useState({})
  const [comentario, setComentario] = useState('')
  const [redSocial, setRedSocial]   = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted]   = useState(false)

  useEffect(() => {
    async function load() {
      const { data: assignments } = await supabase.from('chat_room_lawyers').select('lawyer_id').eq('room_id', roomId)
      if (!assignments) return
      const profiles = []
      for (const { lawyer_id } of assignments) {
        const { data: p } = await supabase.from('profiles').select('id, nombre, apellido, foto_url').eq('id', lawyer_id).single()
        if (p) profiles.push(p)
      }
      setLawyers(profiles)
    }
    load()
  }, [roomId])

  async function handleSubmit() {
    setSubmitting(true)
    for (const [lawyer_id, rating] of Object.entries(ratings)) {
      await supabase.from('chat_ratings').insert({ room_id: roomId, lawyer_id, rating, comentario: comentario.trim() || null })
    }
    // Además de la calificación privada (chat_ratings), enviamos la reseña a la
    // tabla `resenas` vía RPC SECURITY DEFINER (misma anon key que OpinarPage).
    // Best-effort: si falla no bloquea la UI ni el onDone.
    try {
      const vals = Object.values(ratings)
      if (vals.length > 0) {
        const promedio = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length)
        const pRating = Math.min(5, Math.max(1, promedio))
        await fetch(`${SUPABASE_URL}/rest/v1/rpc/enviar_resena_directa`, {
          method: 'POST',
          headers: {
            apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            p_room_id: roomId,
            p_rating: pRating,
            p_texto: comentario.trim() || null,
            p_red_social: redSocial.trim() || null,
            // Prueba de que es el cliente de esta sala (mismo hash que se guardó
            // como client_token al crear la sala). La función lo exige ahora.
            p_client_token: localStorage.getItem('chat_cedula_hash'),
          }),
        })
      }
    } catch { /* best-effort */ }
    setSubmitted(true)
    setTimeout(onDone, 2000)
    setSubmitting(false)
  }

  if (submitted) return (
    <div className={`${styles.ratingCard} aap-card-rating`}>
      <p className={styles.ratingTitle}>¡Gracias por tu calificación!</p>
      <p className={styles.ratingSubtitle}>Redirigiendo…</p>
    </div>
  )

  return (
    <div className={`${styles.ratingCard} aap-card-rating`}>
      <p className={styles.ratingTitle}>¿Cómo fue tu experiencia?</p>
      <p className={styles.ratingSubtitle}>Califica el servicio de los abogados que te atendieron.</p>
      <div style={{ display:'flex', flexDirection:'column', gap:24, margin:'28px 0' }}>
        {lawyers.length === 0 && (
          <div style={{ textAlign:'center' }}>
            <p style={{ color:'#666', fontSize:'0.8rem', marginBottom:12 }}>Calificación general</p>
            <div style={{ display:'flex', justifyContent:'center' }}>
              <StarRating value={ratings['general']||0} onChange={v => setRatings({ general: v })} />
            </div>
          </div>
        )}
        {lawyers.map(l => {
          const nombre = `${l.nombre||''} ${l.apellido||''}`.trim()
          return (
            <div key={l.id} style={{ display:'flex', flexDirection:'column', alignItems:'center', gap:10 }}>
              <div style={{ display:'flex', alignItems:'center', justifyContent:'center', gap:12 }}>
                <img
                  src={l.foto_url || `https://ui-avatars.com/api/?name=${encodeURIComponent(nombre)}&background=1a1a1a&color=c9a84c`}
                  alt={nombre}
                  width="40"
                  height="40"
                  loading="lazy"
                  decoding="async"
                  style={{ width:40, height:40, borderRadius:'50%', objectFit:'cover', flexShrink:0 }}
                />
                <p style={{ color:'#6d3c1b', fontWeight:700, fontSize:'0.95rem', margin:0 }}>{nombre}</p>
              </div>
              <StarRating value={ratings[l.id]||0} onChange={v => setRatings(r => ({ ...r, [l.id]: v }))} />
            </div>
          )
        })}
      </div>
      <div style={{ marginBottom:20, display:'flex', flexDirection:'column', gap:10 }}>
        <label className={styles.label}>Comentario opcional</label>
        <textarea className={styles.textarea} value={comentario}
          onChange={e => setComentario(e.target.value)}
          placeholder="¿Algo que quieras compartir sobre la atención?" rows={3} />
      </div>
      <div style={{ marginBottom:20, display:'flex', flexDirection:'column', gap:6 }}>
        <label className={styles.label}>Red social (opcional)</label>
        <input className={styles.input} type="url" value={redSocial}
          onChange={e => setRedSocial(e.target.value)}
          placeholder="https://instagram.com/tu_usuario" />
        <p className={styles.redSocialHelp}>Déjanos el link de tu red social (opcional). Ayuda a mostrar en las reseñas que eres una persona real.</p>
      </div>
      <div style={{ display:'flex', gap:10 }}>
        <button className={styles.btnGold} style={{ flex:1 }} onClick={handleSubmit} disabled={submitting}>
          {submitting ? 'Enviando…' : 'Enviar calificación'}
        </button>
        <button className={styles.btnOutline} onClick={onDone}>Omitir</button>
      </div>
    </div>
  )
}

function StepCedula({ onNew, onCasos }) {
  const urlParams = new URLSearchParams(window.location.hash.split('?')[1] || '')
  const codigoURL = urlParams.get('codigo') || ''
  // Deep-link desde LawyerCard: #chat?abogado=<id>&tipo=<abogado|contador>.
  // Cuando viene, tras la cédula saltamos al formulario con ese profesional
  // pre-seleccionado (sin pasar por el paso de método/IA ni por la lista).
  const abogadoURL = urlParams.get('abogado') || ''
  // Miembro de una firma: #chat?firma=<id>&miembro=<id>&tipo=<rol>. La
  // consulta es con la firma; el miembro queda como destinatario.
  const firmaURL   = urlParams.get('firma') || ''
  const miembroURL = urlParams.get('miembro') || ''
  const tipoURL    = urlParams.get('tipo') === 'contador' ? 'contador' : 'abogado'
  const [cedula, setCedula] = useState('')
  const [codigo, setCodigo] = useState(codigoURL)
  const [acepta, setAcepta] = useState(false)
  const [error, setError]   = useState('')
  const [loading, setLoading] = useState(false)

  async function handleSubmit() {
    const rawCedula = cedula.trim()
    if (!/^\d{6,12}$/.test(rawCedula)) { setError('Ingresa un número de cédula válido (6–12 dígitos).'); return }
    if (!acepta) { setError('Debes aceptar los términos y condiciones y la política de privacidad para continuar.'); return }
    setLoading(true); setError('')
    const hash = await hashCedula(rawCedula)
    localStorage.setItem('chat_cedula_hash', hash)
    // La cédula EN CLARO se guarda solo en este navegador para mostrarla (en
    // negrilla) al profesional asignado dentro del primer mensaje del chat.
    // El identificador anónimo (client_cedula) sigue siendo el hash SHA-256.
    localStorage.setItem('chat_cedula_raw', rawCedula)
    if (codigo.trim()) localStorage.setItem('chat_codigo_ref', codigo.trim().toUpperCase())
    else localStorage.removeItem('chat_codigo_ref')
    // Emite el JWT del cliente (claim client_token) para acotar chat_rooms/
    // chat_messages por RLS. Best-effort: si falla, sigue con la anon key.
    await ensureChatToken(hash)
    const rooms = await fetchMisSalas(hash)
    const abiertas = (rooms || []).filter(r => esSalaAbierta(r.status))
    // Releer el deep-link en el momento del envío: si el cliente pulsó una
    // tarjeta de profesional mientras estaba en este paso, el hash ya cambió
    // aunque el componente no se haya re-renderizado.
    const p = new URLSearchParams(window.location.hash.split('?')[1] || '')
    const abg = p.get('abogado') || abogadoURL
    const fir = p.get('firma') || firmaURL
    const mie = p.get('miembro') || miembroURL
    const tp  = (p.get('tipo') || tipoURL) === 'contador' ? 'contador' : 'abogado'
    const deepLink = abg ? { abogadoId: abg, tipo: tp }
      : fir ? { firmaId: fir, miembroId: mie, tipo: tp } : null
    // Con casos abiertos → lista de casos (multi-chat, máx 5). Sin casos →
    // flujo normal de nueva consulta.
    if (abiertas.length > 0) onCasos(deepLink)
    else onNew(deepLink)
    setLoading(false)
  }

  return (
    <div className={`${styles.card} aap-card-cedula`}>
      <p className={styles.cedulaTitle}>Identificación</p>
      <p className={styles.cedulaHint}>Ingresa tu cédula para iniciar o retomar una consulta.</p>
      <div className={styles.field} style={{ marginBottom:16 }}>
        <label className={styles.label}>Número de cédula <span className={styles.required}>*</span></label>
        <input className={styles.input} value={cedula}
          onChange={e => { setCedula(e.target.value.replace(/\D/g,'')); setError('') }}
          onKeyDown={e => e.key==='Enter' && handleSubmit()} placeholder="Ej: 1234567890" maxLength={12} />
      </div>
      <div className={styles.field}>
        <label className={styles.label}>
          Código de referencia
          <span style={{ color:'rgba(109,60,27,0.45)', fontWeight:400, marginLeft:8 }}>(opcional)</span>
        </label>
        <input className={styles.input} value={codigo}
          onChange={e => setCodigo(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g,''))}
          onKeyDown={e => e.key==='Enter' && handleSubmit()}
          placeholder="Ej: PB-A3KX72" maxLength={10} style={{ letterSpacing:'2px', fontWeight:600 }} />
        <p style={{ fontSize:'0.75rem', color:'rgba(109,60,27,0.55)', marginTop:8, marginBottom:0 }}>
          Si un gestor te dio un código, ingrésalo aquí.
        </p>
      </div>

      {/* Aceptación de términos y política de privacidad */}
      <label style={{
        display:'flex', alignItems:'flex-start', gap:10, marginTop:20,
        cursor:'pointer', fontSize:'0.82rem', lineHeight:1.5, color:'#634f3d',
      }}>
        <input
          type="checkbox"
          checked={acepta}
          onChange={e => { setAcepta(e.target.checked); setError('') }}
          style={{ width:17, height:17, marginTop:1, accentColor:'#c9a84c', flexShrink:0, cursor:'pointer' }}
        />
        {/* pretty: no deja una palabra sola ("datos.") en la última línea */}
        <span style={{ textWrap: 'pretty' }}>
          Acepto los{' '}
          <EnlaceLegal doc="terminos" style={{ color:'#6d3c1b', fontWeight:700 }}>términos de uso</EnlaceLegal>
          {', '}la{' '}
          <EnlaceLegal doc="datos" style={{ color:'#6d3c1b', fontWeight:700 }}>política de tratamiento de datos</EnlaceLegal>
          {/* Notificaciones obligatorias (2026-11-30): llegan al celular que
              deje en el formulario de la consulta. */}
          {' '}y autorizo que Parada Bridge me envíe los avisos de mi consulta por correo y por WhatsApp.
        </span>
      </label>

      {error && <p className={styles.formError} style={{ marginTop:8 }}>{error}</p>}
      <button className={styles.btnGold} style={{ marginTop:20, width:'100%' }}
        onClick={handleSubmit} disabled={loading || !cedula || !acepta}>
        {loading ? 'Verificando…' : 'Continuar'}
      </button>
    </div>
  )
}

// ── Modal "Nueva consulta" (multi-chat) ────────────────────────────────────
// Aparece cuando el cliente, con casos abiertos, elige otro profesional desde
// la página. Muestra al profesional (áreas incluidas) y deja conservar o
// editar la descripción del caso antes de abrir la nueva conversación.
// `tipo`: 'abogado' | 'contador' de la consulta nueva (decide si hay piso de precio).
function NuevaConsultaModal({ prof, tipo, sending, error, onCancel, onConfirm }) {
  const [desc, setDesc] = useState(() => {
    try { return localStorage.getItem('chat_last_desc') || '' } catch { return '' }
  })
  const nombre = `${prof.nombre || ''} ${prof.apellido || ''}`.trim()
  return (
    <div role="dialog" aria-modal="true" aria-label={`Nueva consulta con ${nombre}`}
      onClick={e => { if (e.target === e.currentTarget && !sending) onCancel() }}
      style={{ position:'fixed', inset:0, zIndex:1000, display:'flex', alignItems:'center', justifyContent:'center', background:'rgba(30,20,10,0.55)', padding:16 }}>
      <div style={{ background:'#fffef7', borderRadius:18, padding:'22px 20px', maxWidth:440, width:'100%', boxShadow:'0 18px 50px rgba(0,0,0,0.3)', maxHeight:'88vh', overflowY:'auto' }}>
        <h4 style={{ margin:'0 0 14px', color:'#6d3c1b', fontSize:'1.02rem' }}>Nueva consulta</h4>

        {/* Profesional elegido */}
        <div style={{ display:'flex', alignItems:'center', gap:12, padding:'12px 14px', borderRadius:14, background:'rgba(201,168,76,0.1)', border:'1px solid rgba(201,168,76,0.35)' }}>
          <img
            src={prof.foto_url || `https://ui-avatars.com/api/?name=${encodeURIComponent(nombre)}&background=0d2d5e&color=c9a84c`}
            alt={nombre} width="52" height="52" loading="lazy" decoding="async"
            style={{ width:52, height:52, borderRadius:'50%', objectFit:'cover', flexShrink:0 }}
          />
          <div style={{ minWidth:0 }}>
            <p style={{ margin:0, fontWeight:700, color:'#6d3c1b', fontSize:'0.92rem' }}>{nombre}</p>
            {prof.area_derecho && (
              <p style={{ margin:'3px 0 0', fontSize:'0.74rem', color:'rgba(109,60,27,0.7)', lineHeight:1.4 }}>
                {prof.area_derecho}
              </p>
            )}
            {(prof.ciudad || prof.departamento) && (
              <p style={{ margin:'2px 0 0', fontSize:'0.7rem', color:'rgba(109,60,27,0.55)' }}>
                {[prof.ciudad, prof.departamento].filter(Boolean).join(', ')}
              </p>
            )}
          </div>
        </div>

        {/* Descripción del caso: dejar la anterior o editarla */}
        <label style={{ display:'block', margin:'16px 0 6px', fontSize:'0.76rem', fontWeight:700, color:'#6d3c1b', letterSpacing:'0.03em' }}>
          Descripción del caso
        </label>
        <textarea
          value={desc}
          onChange={e => setDesc(e.target.value)}
          rows={4}
          placeholder="Cuéntale brevemente tu caso a este profesional…"
          style={{ width:'100%', boxSizing:'border-box', borderRadius:12, border:'1px solid rgba(109,60,27,0.25)', padding:'10px 12px', fontSize:'0.85rem', fontFamily:'inherit', resize:'vertical', minHeight:90, background:'#fff' }}
        />
        <p style={{ margin:'6px 0 0', fontSize:'0.7rem', color:'rgba(109,60,27,0.55)' }}>
          Puedes dejar la descripción de tu caso anterior o escribir una nueva.
        </p>

        {error && <p style={{ margin:'10px 0 0', color:'#8f2f22', fontSize:'0.8rem' }}>{error}</p>}

        {/* El cliente que repite también decide aquí: cada consulta se cobra
            aparte, no queda cubierta por la que ya pagó. */}
          <div className={`${styles.avisoCosto} ${styles.avisoCostoSuelto}`} style={{ marginTop: 16 }}>
            <span className={styles.avisoCostoIcono} aria-hidden="true">
              <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor"
                strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="8.5" />
                <path d="M14.4 9.3a2.8 2.8 0 0 0-2.4-1.1c-1.5 0-2.4.8-2.4 1.8 0 2.4 5 1 5 3.6 0 1.1-1 1.9-2.6 1.9a2.9 2.9 0 0 1-2.5-1.2" />
                <path d="M12 6.6v1.6M12 15.6v1.6" />
              </svg>
            </span>
            <span className={styles.avisoCostoCuerpo}>
              <span className={styles.avisoCostoCifra}><strong>{AVISO_COSTO_ANTES.cifra}</strong> <span className={styles.avisoCostoSufijo}>{AVISO_COSTO_ANTES.sufijo}</span></span>
              <span className={styles.avisoCostoTexto}>{AVISO_COSTO_ANTES.texto}</span>
            </span>
          </div>

        <div style={{ display:'flex', gap:8, justifyContent:'flex-end', marginTop:18 }}>
          <button type="button" disabled={sending} onClick={onCancel}
            style={{ border:'1px solid rgba(109,60,27,0.3)', background:'none', borderRadius:10, padding:'10px 14px', cursor:'pointer', fontSize:'0.8rem', fontWeight:600, color:'#6d3c1b' }}>
            Cancelar
          </button>
          <button type="button" disabled={sending}
            onClick={() => onConfirm(desc)}
            className={undefined}
            style={{ border:'none', background:'linear-gradient(135deg,#f2d580,#c9a84c 55%,#9a7a2c)', color:'#5a3d12', borderRadius:10, padding:'10px 16px', cursor: sending ? 'wait' : 'pointer', fontSize:'0.82rem', fontWeight:700 }}>
            {sending ? 'Creando consulta…' : 'Iniciar consulta'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── Visor SOLO-LECTURA de documentos del profesional ───────────────────────
// Muestra tarjeta profesional / certificados dentro de un modal sin
// affordances de descarga: PDFs en iframe sin toolbar; imágenes sin menú
// contextual ni arrastre. (La URL firmada expira en 10 minutos.)
function VisorDocumento({ titulo, url, onClose }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = '' }
  }, [onClose])
  const esPdf = /\.pdf(\?|$)/i.test((url || '').split('#')[0])
  // Portado a <body> como ChatLightbox y VisorArchivo: si algún día un ancestro
  // gana un backdrop-filter o un transform, ese ancestro pasa a ser el bloque
  // contenedor del `position: fixed` y el visor se abriría recortado dentro de
  // la burbuja en vez de a pantalla completa.
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={titulo}
      onClick={e => { if (e.target === e.currentTarget) onClose() }}
      onContextMenu={e => e.preventDefault()}
      // Overlay OPACO (antes 0.78 dejaba ver el navbar/logo del sitio detrás).
      style={{ position:'fixed', inset:0, zIndex:'var(--z-visor)', background:'rgba(18,12,6,0.94)', display:'flex', flexDirection:'column' }}>

      {/* Barra superior sólida: ícono ojo + título (1 línea) + botón X */}
      <div style={{
        display:'flex', alignItems:'center', gap:12,
        padding:'12px 14px', background:'#472f29', color:'#fdf6e3',
        borderBottom:'2px solid rgba(201,168,76,0.45)', flexShrink:0,
      }}>
        <span aria-hidden="true" style={{ display:'grid', placeItems:'center', width:34, height:34, borderRadius:10, background:'rgba(201,168,76,0.18)', color:'#f2d580', flexShrink:0 }}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" /><circle cx="12" cy="12" r="3" />
          </svg>
        </span>
        <div style={{ minWidth:0, flex:1 }}>
          <p style={{ margin:0, fontWeight:700, fontSize:'0.9rem', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
            {titulo}
          </p>
          <p style={{ margin:0, fontSize:'0.68rem', color:'rgba(253,246,227,0.6)' }}>Solo lectura</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Cerrar visor"
          style={{ flexShrink:0, display:'grid', placeItems:'center', width:36, height:36, borderRadius:10, background:'rgba(255,255,255,0.12)', border:'none', color:'#fdf6e3', cursor:'pointer' }}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* Documento */}
      <div style={{ flex:1, minHeight:0, padding:12, display:'flex', alignItems:'center', justifyContent:'center', userSelect:'none' }}>
        {esPdf ? (
          // Rasterizado a imágenes: el <iframe> deja el PDF en blanco (o lo
          // manda a descargar) en los navegadores móviles.
          <div style={{ width:'100%', height:'100%' }}>
            <PdfVisor url={url} titulo={titulo} />
          </div>
        ) : (
          <div style={{ width:'100%', height:'100%' }}>
            <ImagenZoom src={url} alt={titulo} onFondo={onClose} />
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}

// Tarjeta de cobro de la consulta (cliente). Aparece dentro del chat cuando el
// profesional fija el valor. El pago es MANUAL y directo al profesional —
// Parada Bridge no intermedia el dinero.
function CobroClienteCard({ roomId, clientToken, profesionalNombre, profesionalCedula, dirigidaA, area, onVerCertificado }) {
  const [cobro, setCobro]   = useState(null)
  // El detalle del pago va en un modal: la tarjeta completa tapaba el chat.
  const [detalleAbierto, setDetalleAbierto] = useState(false)
  // Comprobante de pago del cliente (obligatorio antes de confirmar).
  const [comprobanteFile, setComprobanteFile] = useState(null)
  const [comprobanteError, setComprobanteError] = useState('')
  const [miniatura, setMiniatura] = useState(null)   // vista previa, si es imagen
  const comprobanteRef = useRef(null)
  /* Qué está pasando al confirmar: null | 'subiendo' | 'registrando' | 'listo'.
     Mientras tiene valor, un velo tapa el modal y lo dice; en 'listo' el modal
     se cierra solo y la persona queda de vuelta en el chat. Antes el botón
     decía "Confirmando…" y después el modal seguía abierto, casi igual: no se
     sabía si había pasado algo ni que ya se podía volver a la conversación. */
  const [fase, setFase] = useState(null)
  const volverRef = useRef(null)
  /* El recibo (pago ya confirmado). Antes era una pastilla verde de 12 px con
     un enlace "Descargar recibo" que nadie veía, y el PDF bajaba sin haberlo
     visto. Ahora se abre en un modal: se genera, se muestra y desde ahí se
     descarga o se comparte. */
  const [reciboAbierto, setReciboAbierto] = useState(false)
  const [recibo, setRecibo] = useState(null)          // { url, archivo, huella }
  const [reciboError, setReciboError] = useState(false)
  const [reciboIntento, setReciboIntento] = useState(0)
  const [hojaLista, setHojaLista] = useState(false)   // la página ya está pintada
  const [bajando, setBajando] = useState(false)
  const reciboUrlRef = useRef(null)

  useEffect(() => {
    if (!roomId || !clientToken) return
    let cancel = false
    const load = () => fetchCobroCliente(roomId, clientToken).then(c => { if (!cancel) setCobro(c) })
    load()
    const parar = sondear(load, 8000)
    return () => { cancel = true; parar() }
  }, [roomId, clientToken])

  useEffect(() => () => clearTimeout(volverRef.current), [])

  // Miniatura del archivo elegido: se ve de un vistazo si es el correcto.
  useEffect(() => {
    if (!comprobanteFile || !comprobanteFile.type.startsWith('image/')) { setMiniatura(null); return }
    const u = URL.createObjectURL(comprobanteFile)
    setMiniatura(u)
    return () => URL.revokeObjectURL(u)
  }, [comprobanteFile])

  /* Cada modal es de UN estado del cobro. Si el estado cambia por debajo (el
     profesional confirma mientras el cliente tiene abierto el pago), el modal
     se cierra: si no, dejaba de pintarse pero seguía "abierto" y la página de
     atrás se quedaba sin poder desplazarse. */
  const estado = cobro?.estado
  useEffect(() => {
    if (estado !== 'pendiente') setDetalleAbierto(false)
    if (estado !== 'pagado') setReciboAbierto(false)
    // Con el pago confirmado se adelanta el visor de PDF (en reposo), para que
    // abrir el recibo no espere a que baje.
    if (estado === 'pagado') precalentarPdf()
  }, [estado])
  const hayModal = detalleAbierto || reciboAbierto

  // Con un modal abierto la página de atrás no se desplaza, y Escape lo
  // cierra. Solo si es la ventana de ENCIMA: con la cuenta bancaria abierta
  // sobre él, Escape es del visor y el pago se queda donde iba.
  useEffect(() => {
    if (!hayModal) return
    const onKey = (e) => {
      if (e.key !== 'Escape' || fase) return
      if (document.querySelectorAll('[role="dialog"][aria-modal="true"]').length > 1) return
      setDetalleAbierto(false); setReciboAbierto(false)
    }
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
    }
  }, [hayModal, fase])

  /* El recibo se genera al abrirlo. La huella junta lo que va impreso: si el
     nombre del profesional llega después (lo resuelve el servidor), el
     siguiente "Ver Recibo" lo vuelve a generar en vez de mostrar el viejo. */
  const huellaRecibo = [cobro?.recibo_num, cobro?.monto, cobro?.confirmado_at, profesionalNombre, profesionalCedula, dirigidaA, area].join('|')
  useEffect(() => {
    if (!reciboAbierto || !cobro) return
    if (recibo && recibo.huella === huellaRecibo) return
    let vivo = true
    setReciboError(false); setHojaLista(false)
    // "PRUEBA PRUEBA (Aliado/Colaborador · AG BUFFETE)" → nombre y cargo.
    const partes = /^(.*?)\s*\(([^·)]+)/.exec(dirigidaA || '')
    let nombreCliente = '', cedulaCliente = ''
    try {
      nombreCliente = localStorage.getItem('chat_nombre') || ''
      cedulaCliente = localStorage.getItem('chat_cedula_raw') || ''
    } catch { /* modo privado: el recibo sale sin esos dos datos */ }
    generarReciboPDF({
      reciboNum: cobro.recibo_num,
      monto: cobro.monto,
      nota: cobro.nota,
      fecha: cobro.confirmado_at,
      area,
      cliente: { nombre: nombreCliente, cedula: cedulaCliente },
      profesional: {
        nombre: profesionalNombre,
        cedula: profesionalCedula,
        dirigidaA: partes ? partes[1].trim() : (dirigidaA || ''),
        cargo: partes ? partes[2].trim() : '',
      },
    }).then(bytes => {
      if (!vivo) return
      const archivo = new File([bytes], `recibo-${cobro.recibo_num || 'asesoria'}.pdf`, { type: 'application/pdf' })
      if (reciboUrlRef.current) URL.revokeObjectURL(reciboUrlRef.current)
      const url = URL.createObjectURL(archivo)
      reciboUrlRef.current = url
      setRecibo({ url, archivo, huella: huellaRecibo })
    }).catch(err => {
      console.error('[recibo] no se pudo generar:', err)
      if (vivo) setReciboError(true)
    })
    return () => { vivo = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reciboAbierto, reciboIntento, huellaRecibo])
  useEffect(() => () => { if (reciboUrlRef.current) URL.revokeObjectURL(reciboUrlRef.current) }, [])
  // Si el visor no llega a pintar la página (un navegador sin pdf.js), el
  // boceto no se queda para siempre: se retira y deja ver lo que haya.
  useEffect(() => {
    if (!recibo || hojaLista) return
    const t = setTimeout(() => setHojaLista(true), 12000)
    return () => clearTimeout(t)
  }, [recibo, hojaLista])

  if (!cobro) return null

  const marcar = async () => {
    if (fase) return
    if (!comprobanteFile) { setComprobanteError('Adjunta el comprobante de tu pago para continuar.'); return }
    setFase('subiendo'); setComprobanteError('')
    try {
      const path = await subirComprobanteCliente(roomId, comprobanteFile, clientToken)
      if (!path) { setComprobanteError('No se pudo subir el comprobante. Intenta de nuevo.'); setFase(null); return }
      setFase('registrando')
      const ok = await clienteMarcoPago(roomId, clientToken, path)
      const c = await fetchCobroCliente(roomId, clientToken)
      if (!ok && !c?.marcado_cliente_at) throw new Error('pago no registrado')
      // Si la relectura falló no se espera al sondeo: el pago ya quedó informado.
      setCobro(prev => c || { ...prev, marcado_cliente_at: new Date().toISOString(), comprobante_path: path })
      setFase('listo')
      // De vuelta al chat sin que la persona tenga que cerrar nada.
      volverRef.current = setTimeout(() => {
        setDetalleAbierto(false); setFase(null); setComprobanteFile(null)
      }, 1700)
    } catch {
      setComprobanteError('No se pudo registrar tu pago. Intenta de nuevo.')
      setFase(null)
    }
  }
  const onComprobanteChange = (e) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    const allowed = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp']
    if (!allowed.includes(f.type)) { setComprobanteError('Usa PDF, PNG, JPG o WEBP.'); return }
    if (f.size / (1024 * 1024) > 10) { setComprobanteError('El comprobante no puede superar 10 MB.'); return }
    setComprobanteError('')
    setComprobanteFile(f)
  }
  const cerrar = () => { if (!fase) setDetalleAbierto(false) }
  const abrirRecibo = () => { setHojaLista(false); setReciboAbierto(true) }
  const bajarRecibo = async () => {
    if (!recibo || bajando) return
    setBajando(true)
    try { await descargarDesdeUrl(recibo.url, recibo.archivo.name) } finally { setBajando(false) }
  }
  // Compartir el archivo (a WhatsApp, al correo…) donde el navegador lo permite:
  // en el celular es lo que de verdad se hace con un comprobante.
  const puedeCompartir = !!recibo && typeof navigator !== 'undefined' &&
    typeof navigator.canShare === 'function' && navigator.canShare({ files: [recibo.archivo] })
  const compartirRecibo = async () => {
    try { await navigator.share({ files: [recibo.archivo], title: 'Recibo de pago' }) } catch { /* cancelado por la persona */ }
  }

  // Consultas antiguas sin valor registrado: no se muestra tarjeta de cobro.
  if (cobro.estado === 'gratuita') return null

  if (cobro.estado === 'pagado') {
    const valor = COP.format(Number(cobro.monto) || 0)
    const modalRecibo = reciboAbierto && (
      <div
        className={styles.pagoFondo}
        onClick={(e) => { if (e.target === e.currentTarget) setReciboAbierto(false) }}
        role="dialog" aria-modal="true" aria-labelledby="reciboPagoTitulo"
      >
        <div className={`${styles.pagoTarjeta} ${styles.reciboTarjeta}`}>
          <div className={styles.pagoCab}>
            <h3 id="reciboPagoTitulo" className={styles.pagoTitulo}>Recibo de pago</h3>
            <button type="button" className={styles.pagoX} onClick={() => setReciboAbierto(false)} aria-label="Cerrar y volver al chat">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
                strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
          {/* El recibo es una imagen para quien no ve la pantalla: lo esencial
              va también en texto. */}
          <p className={styles.reciboSub}>
            {valor}{cobro.recibo_num ? ` · N.° ${cobro.recibo_num}` : ''}
          </p>

          {/* La mesa: el recibo (el PDF de verdad, el mismo que se descarga) y,
              debajo, la franja donde vive el zoom del visor. */}
          <div className={styles.reciboMesa}>
            {recibo && !reciboError && (
              <div className={styles.reciboHoja} data-listo={hojaLista ? 'si' : 'no'}>
                <PdfVisor url={recibo.url} titulo="Recibo de pago" maxPaginas={1} fondo="#efe5d3"
                  onInfo={() => setHojaLista(true)} />
              </div>
            )}
            {reciboError ? (
              <div className={styles.reciboAviso} role="alert">
                <p>No se pudo preparar el recibo.</p>
                <button type="button" className="aap-accion aap-accion--neutra"
                  onClick={() => { setRecibo(null); setReciboIntento(n => n + 1) }}>
                  Reintentar
                </button>
              </div>
            ) : !hojaLista && (
              /* El boceto tiene la forma del recibo que viene: así la espera
                 ya muestra dónde va a quedar cada cosa. */
              <div className={styles.reciboEspera} role="status">
                <div className={styles.reciboBoceto} aria-hidden="true">
                  <i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i />
                </div>
                <p><span className={styles.reciboGiro} aria-hidden="true" /> Preparando tu recibo</p>
              </div>
            )}
          </div>

          <div className={styles.reciboAcciones}>
            {puedeCompartir && (
              <button type="button" className="aap-accion aap-accion--neutra" onClick={compartirRecibo}>
                Compartir
              </button>
            )}
            <button type="button" className="aap-accion aap-accion--primaria" onClick={bajarRecibo} disabled={!recibo || bajando}>
              <IconDownload size={14} /> {bajando ? 'Descargando…' : 'Descargar PDF'}
            </button>
          </div>
        </div>
      </div>
    )
    // Pago cerrado: una barra que se ve (café y dorado, la misma del cobro) y
    // el recibo a un toque.
    return (
      <>
        <div className={styles.pagadoBarra}>
          <svg className={styles.pagadoSello} viewBox="0 0 56 56" aria-hidden="true">
          <circle cx="28" cy="28" r="26" fill="#472f29" />
          <path d="m17.5 28.5 7.2 7.2 14-14.4" fill="none" stroke="#f2d580" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
          <span className={styles.pagadoTexto}>
            <strong>Asesoría pagada</strong>
            <span>{valor}{cobro.recibo_num ? ` · Recibo ${cobro.recibo_num}` : ''}</span>
          </span>
          <button type="button" className="aap-accion aap-accion--tinta" onClick={abrirRecibo}>
            Ver Recibo
          </button>
        </div>
        {modalRecibo && typeof document !== 'undefined' ? createPortal(modalRecibo, document.body) : modalRecibo}
      </>
    )
  }

  // Pendiente: en el chat va solo una barra compacta; el detalle del pago se
  // abre en un modal para no tapar la conversación.
  const informado = !!cobro.marcado_cliente_at
  const monto = COP.format(Number(cobro.monto) || 0)

  const barra = (
    <div style={{
      margin: '10px 16px', padding: '10px 14px', borderRadius: 12,
      display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
      border: '1.5px solid rgba(201,168,76,0.6)',
      background: 'linear-gradient(180deg,#fffdf4 0%,#faf2dd 100%)',
      boxShadow: '0 3px 14px -6px rgba(154,122,44,0.45)',
      color: '#5a3d12', fontSize: '0.84rem',
    }}>
      <span style={{ display: 'flex', alignItems: 'baseline', gap: 8, flex: '1 1 auto', minWidth: 0 }}>
        <strong style={{ color: '#7a5a12', fontWeight: 800 }}>
          {informado ? 'Pago informado' : 'Pago de la asesoría'}
        </strong>
        <span style={{ fontWeight: 800, fontSize: '1rem', color: '#472F29' }}>
          {monto}
        </span>
      </span>
      <button type="button" onClick={() => setDetalleAbierto(true)}
        className={informado ? 'aap-accion aap-accion--neutra' : 'aap-accion aap-accion--primaria'}
        style={{ flexShrink: 0 }}>
        {informado ? 'Ver Detalle del Pago' : 'Pagar la Asesoría'}
      </button>
    </div>
  )

  if (!detalleAbierto) return barra

  // Modal con el detalle del pago (portal a <body>: el chat tiene contenedores
  // con overflow y transform que recortarían un position:fixed anidado).
  const modal = (
    <div
      className={styles.pagoFondo}
      onClick={(e) => { if (e.target === e.currentTarget) cerrar() }}
      role="dialog" aria-modal="true" aria-labelledby="pagoAsesoriaTitulo"
    >
      <div className={styles.pagoTarjeta}>
        <div className={styles.pagoCab}>
          <h3 id="pagoAsesoriaTitulo" className={styles.pagoTitulo}>Pago de la asesoría</h3>
          <button type="button" className={styles.pagoX} onClick={cerrar} disabled={!!fase} aria-label="Cerrar y volver al chat">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
              strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
        <p className={styles.pagoMonto}>{monto}</p>
        <p className={styles.pagoNota}>
          El pago es directo al profesional. Parada Bridge no intermedia el dinero.
        </p>

        {informado ? (
          <>
            <div className={styles.pagoEstado}>
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor"
                strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
              </svg>
              <div>
                <strong>Pago informado con comprobante</strong>
                <span>
                  Esperando que el profesional lo confirme. Cuando lo haga podrás
                  descargar tu recibo desde el chat.
                </span>
              </div>
            </div>
            <div className={styles.pagoPie}>
              {/* El visor se abre ENCIMA de este modal (--z-visor), así que al
                  cerrarlo el cliente sigue aquí. */}
              {onVerCertificado && (
                <button type="button" onClick={onVerCertificado} className="aap-accion aap-accion--neutra">
                  Ver Cuenta Bancaria
                </button>
              )}
              <button type="button" onClick={cerrar} className="aap-accion aap-accion--primaria">
                Volver al Chat
              </button>
            </div>
          </>
        ) : (
          <>
            {/* Dos pasos, en el orden en que se hacen: consignar y adjuntar. */}
            <ol className={styles.pagoPasos}>
              <li className={styles.pagoPaso}>
                <span className={styles.pagoNum} aria-hidden="true">1</span>
                <div>
                  {/* La cuenta para consignar es la del certificado bancario del
                      profesional (documento verificado). Ya no hay un campo de
                      texto libre con "datos de pago". */}
                  <p className={styles.pagoPasoTitulo}>Consigna a la cuenta del certificado bancario del profesional</p>
                  {onVerCertificado ? (
                    /* El visor se abre ENCIMA de este modal (--z-visor), así que al
                       cerrarlo el cliente sigue en el pago y no pierde lo que llevaba. */
                    <button type="button" onClick={onVerCertificado}
                      className="aap-accion aap-accion--neutra aap-accion--ancha">
                      Ver Cuenta Bancaria Certificada
                    </button>
                  ) : (
                    <p className={styles.pagoPasoTexto}>
                      El profesional aún no ha cargado su certificado bancario. Pídele la cuenta por el chat antes de pagar.
                    </p>
                  )}
                </div>
              </li>
              <li className={styles.pagoPaso}>
                <span className={styles.pagoNum} aria-hidden="true">2</span>
                <div>
                  {/* Comprobante obligatorio: transparencia para ambas partes */}
                  <p className={styles.pagoPasoTitulo}>Adjunta el comprobante de tu pago</p>
                  {comprobanteFile ? (
                    <div className={styles.pagoArchivo}>
                      {/* Se abre en grande, con zoom: que sea el comprobante correcto. */}
                      <MiniaturaAdjunto file={comprobanteFile} preview={miniatura} />
                      <span className={styles.pagoArchivoDatos}>
                        <span className={styles.pagoArchivoNombre} title={comprobanteFile.name}>{comprobanteFile.name}</span>
                        <span className={styles.pagoArchivoPeso}>{formatSize(comprobanteFile.size)}</span>
                      </span>
                      <button type="button" className={styles.pagoCambiar} onClick={() => comprobanteRef.current?.click()}>
                        Cambiar
                      </button>
                    </div>
                  ) : (
                    <button type="button" className={styles.pagoAdjuntar} onClick={() => comprobanteRef.current?.click()}>
                      <IconUpload size={15} /> Adjuntar Comprobante de Pago
                    </button>
                  )}
                  <input ref={comprobanteRef} type="file"
                    accept="application/pdf,image/png,image/jpeg,image/webp"
                    style={{ display: 'none' }} onChange={onComprobanteChange} />
                  {comprobanteError
                    ? <p className={styles.pagoError} role="alert">{comprobanteError}</p>
                    : <p className={styles.pagoAyuda}>PDF, PNG, JPG o WEBP de hasta 10 MB</p>}
                </div>
              </li>
            </ol>
            <button type="button" onClick={marcar} disabled={!!fase || !comprobanteFile}
              className={`aap-accion aap-accion--primaria aap-accion--ancha ${styles.pagoConfirmar}`}>
              Confirmar Pago
            </button>
          </>
        )}

        {/* El letrero de carga: tapa el modal mientras se envía y, al terminar,
            lo dice y devuelve a la persona al chat. */}
        {fase && (
          <div className={styles.pagoVelo} role="status" aria-live="polite">
            {fase === 'listo' ? (
              <svg className={styles.pagoHecho} viewBox="0 0 56 56" aria-hidden="true">
                <circle cx="28" cy="28" r="26" />
                <path d="m17.5 28.5 7.2 7.2 14-14.4" />
              </svg>
            ) : (
              <span className={styles.pagoGiro} aria-hidden="true" />
            )}
            <p className={styles.pagoVeloTitulo}>
              {fase === 'subiendo' ? 'Subiendo tu comprobante'
                : fase === 'registrando' ? 'Registrando tu pago'
                : 'Pago informado'}
            </p>
            <p className={styles.pagoVeloTexto}>
              {fase === 'listo' ? 'Te llevamos de vuelta al chat' : 'Un momento, no cierres esta ventana'}
            </p>
          </div>
        )}
      </div>
    </div>
  )

  return (
    <>
      {barra}
      {typeof document !== 'undefined' ? createPortal(modal, document.body) : modal}
    </>
  )
}

export default function ChatSection() {
  const [step, setStep]         = useState('cedula')
  const [triageResumen, setTriageResumen] = useState('')   // resumen de la IA → primer mensaje de la sala
  const [solicitudAbierta, setSolicitudAbierta] = useState(false) // flujo "publicar" (no hay profesional del área)
  const [areasBloqueadas, setAreasBloqueadas] = useState(false)   // área pre-detectada por la IA → no editable
  const [desdeIA, setDesdeIA] = useState(false)            // flujo guiado por IA → form reducido + directo al chat
  const [profesionalIA, setProfesionalIA] = useState(null) // profesional recomendado por la IA (para notificar)
  const [costoIA, setCostoIA] = useState('')               // costo sugerido por la IA (recordatorio en el form)
  const [profesionalDeepLink, setProfesionalDeepLink] = useState(null) // profesional pre-seleccionado desde LawyerCard
  // ── Multi-chat: casos abiertos del cliente (máx 5) ──
  const [misCasos, setMisCasos]           = useState([])
  const [casosLoading, setCasosLoading]   = useState(false)
  const [casoEliminando, setCasoEliminando] = useState(null)  // caso a confirmar eliminación
  const [eliminandoBusy, setEliminandoBusy] = useState(false)
  const [nuevaConsulta, setNuevaConsulta] = useState(null)    // { prof, tipo } → modal de nueva consulta
  const prefersReducedMotion = useReducedMotion()
  const [form, setForm]         = useState({
    nombre:'', apellido:'', ciudad:'', departamento:'', barrio:'',
    areas:[], correo:'', celular:'', descripcion:'',
    tipo_profesional: 'abogado',
    genero: '',
  })
  /* Telefono, correo, cuenta o llave de pago dentro de la descripcion del
     caso. Se calcula en cada render (es una regex sobre dos frases, no cuesta
     nada) en vez de guardarse en estado, que habria que mantener en sincronia
     con el texto. */
  const descripcionConContacto =
    form.descripcion.trim().length > 0 && contieneContactoEstricto(form.descripcion)

  const [correoTouched,  setCorreoTouched]  = useState(false)
  const [celularTouched, setCelularTouched] = useState(false)
  const [formError, setFormError]   = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [lawyers, setLawyers]       = useState({ cercanos:[], porArea:[] })
  const [picked, setPicked]         = useState([])
  const [loadingL, setLoadingL]     = useState(false)
  const [roomId, setRoomId]         = useState(null)
  const [roomStatus, setRoomStatus] = useState('waiting')
  const [roomArea, setRoomArea]     = useState('')
  const [roomCodigo, setRoomCodigo] = useState('')          // ← código de referencia visible
  const [profesionalNombre, setProfesionalNombre] = useState('') // nombre del profesional que tomó la consulta
  const [messages, setMessages]     = useState([])
  const [input, setInput]           = useState('')
  const [sending, setSending]       = useState(false)
  const [uploading, setUploading]   = useState(false)
  const [uploadPct, setUploadPct]   = useState(0)      // % real de subida (XHR)
  const [revisando, setRevisando]   = useState(false)  // revisión de contacto previa a la subida
  // id del mensaje cuyo archivo se está descargando (botón "Descargar").
  const [descargando, setDescargando] = useState(null)
  // Archivo abierto DENTRO de la plataforma: imagen y PDF se ven aquí mismo,
  // cualquier otro tipo se descarga solo. Nunca se abre una pestaña con la URL.
  const [verArchivo, setVerArchivo] = useState(null)
  // Adjunto EN ESPERA de confirmación: seleccionar → previsualizar → enviar.
  // Evita mandar un documento por equivocación. { file, preview }
  const [pendingFile, setPendingFile] = useState(null)

  // ── Lightbox para ver imágenes en grande — ChatLightbox maneja Escape internamente
  const [lightbox, setLightbox] = useState(null)
  const [firmaCliente, setFirmaCliente] = useState(null)
  const [dragging, setDragging] = useState(false)

  // ── Contacto bloqueado (modal) ────────────────────────────────────────────
  const [contactoWarning, setContactoWarning] = useState(false)

  // ── Verificación del correo (OTP) antes de crear la sala ─────────────────
  // Tras el formulario se envía un código de 6 dígitos al correo y solo al
  // verificarlo se sigue con la creación de la sala. "Verificado" se recuerda
  // en sessionStorage (misma visita) para no pedirlo en cada consulta.
  const [otpEmail, setOtpEmail] = useState('')
  const [otpError, setOtpError] = useState('')
  const [otpBusy,  setOtpBusy]  = useState(false)
  // Código ya aceptado y la consulta creándose: el paso lo dice ("Código
  // correcto · Preparando tu consulta…") en vez de quedarse como si nada.
  const [otpListo, setOtpListo] = useState(false)
  const otpContinuarRef = useRef(null)   // qué hacer al verificar (crear sala / buscar profesionales)
  const OTP_SESSION_KEY = 'chat_correo_verificado'
  const correoVerificadoEnSesion = (correo) => {
    try { return !!correo && sessionStorage.getItem(OTP_SESSION_KEY) === correo.trim().toLowerCase() } catch { return false }
  }
  const marcarCorreoVerificado = (correo) => {
    try { sessionStorage.setItem(OTP_SESSION_KEY, correo.trim().toLowerCase()) } catch { /* modo privado */ }
  }
  async function enviarOtpConsulta(correo) {
    const res = await fetch('/api/send-verification-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: correo.trim(), tipoRegistro: 'consulta' }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.error || 'No se pudo enviar el código. Intenta de nuevo.')
    }
  }
  // Envía el código y muestra el paso de verificación; `continuar` corre al verificar.
  async function pedirVerificacionCorreo(correo, continuar) {
    otpContinuarRef.current = continuar
    setOtpEmail(correo.trim()); setOtpError('')
    /* La pantalla cambia YA, sin esperar al correo.

       Enviarlo tarda entre uno y tres segundos, y no es culpa de la base: es
       el saludo TLS contra el SMTP de Gmail, que se abre entero en cada
       envío. Antes se esperaba a que terminara para cambiar de paso, así que
       la persona se quedaba mirando el formulario sin saber si había pasado
       algo. Ahora entra al paso del código de inmediato y el envío termina
       por detrás; si falla, el error sale ahí mismo con el botón de reenviar
       al lado, que es justo lo que haría falta. */
    setFormError('')
    setStep('verificar')
    try {
      await enviarOtpConsulta(correo)
    } catch (err) {
      setOtpError(err.message || 'No se pudo enviar el código. Pulsa «Reenviar» para intentarlo de nuevo.')
    }
  }
  // Corregir SOLO el correo sin volver al formulario. Es la errata que se
  // descubre al no recibir nada: antes tocaba rehacer todo el formulario.
  // Si el reenvío falla no se toca nada, para no dejar el paso apuntando a
  // un correo al que nunca salió un código.
  async function cambiarCorreoConsulta(nuevo) {
    const limpio = (nuevo || '').trim().toLowerCase()
    const v = validarCorreo(limpio)
    if (v.valid !== true) throw new Error(v.msg || 'Escribe un correo válido.')
    if (limpio === (otpEmail || '').trim().toLowerCase()) {
      throw new Error('Ese es el mismo correo que ya tienes.')
    }
    await enviarOtpConsulta(limpio)
    setOtpEmail(limpio)
    setOtpError('')
    setForm(f => {
      const actualizado = { ...f, correo: limpio }
      guardarDatosCliente(actualizado)
      return actualizado
    })
  }

  async function verificarOtpConsulta(code) {
    if (otpBusy) return
    setOtpBusy(true); setOtpError('')
    try {
      const res = await fetch('/api/verify-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: otpEmail, code }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Código inválido o expirado')
      }
      marcarCorreoVerificado(otpEmail)
      const continuar = otpContinuarRef.current
      otpContinuarRef.current = null
      // El código ya pasó. Lo que sigue (crear la sala o buscar profesionales)
      // tarda uno o varios segundos: el paso se queda en "Código correcto ·
      // Preparando tu consulta…" hasta que la pantalla cambie. Antes se
      // apagaba la carga aquí y la persona veía el formulario del código
      // quieto, como si no hubiera pasado nada.
      setOtpListo(true)
      try {
        if (continuar) await continuar(otpEmail)
      } catch {
        setFormError('No se pudo iniciar la consulta. Revisa tu conexión e intenta de nuevo.')
      } finally {
        setOtpBusy(false); setOtpListo(false)
        // Si lo que seguía falló, el motivo se muestra en el formulario: no
        // se deja a la persona frente a un código que ya se usó. El correo
        // queda verificado, así que al reintentar no se pide otro código.
        setStep(s => (s === 'verificar' ? 'form' : s))
      }
    } catch (err) {
      setOtpError(err.message || 'Código inválido o expirado')
      setOtpBusy(false)
    }
  }

  // Aviso ligero de fallo de envío/adjunto (se autolimpia) — antes esos
  // errores eran silenciosos y el cliente perdía el mensaje sin enterarse.
  const [sendError, setSendError] = useState('')
  /* Se enciende cuando una nota de voz sale sin transcribir (Android,
     Firefox, iOS). Se va sola a los 8 s (tocarla la cierra antes): fija
     tapaba la conversación. 8 y no 4 como los errores porque son tres
     renglones que hay que alcanzar a leer. */
  const [avisoAudio, setAvisoAudio] = useState(false)
  useEffect(() => {
    if (!sendError) return
    // 6 s: los errores de subida dicen QUÉ hacer (buscar señal, descargar el
    // archivo de Drive primero…) y en 4 s no alcanzaban a leerse.
    const t = setTimeout(() => setSendError(''), 6000)
    return () => clearTimeout(t)
  }, [sendError])
  useEffect(() => {
    if (!avisoAudio) return
    const t = setTimeout(() => setAvisoAudio(false), 8000)
    return () => clearTimeout(t)
  }, [avisoAudio])

  // Al desmontar con una grabación activa: libera el micrófono y el timer
  // (sin esto el indicador de mic del navegador quedaba encendido).
  useEffect(() => () => {
    clearInterval(recordingTimerRef.current)
    const r = mediaRecorderRef.current
    if (r && r.state !== 'inactive') {
      r.onstop = null   // evita disparar la subida de un audio parcial
      try { r.stream.getTracks().forEach(t => t.stop()); r.stop() } catch (_) { /* noop */ }
    }
  }, [])
  useEffect(() => {
    if (!contactoWarning) return
    const onKey = (e) => { if (e.key === 'Escape') setContactoWarning(false) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [contactoWarning])

  // ── Abogados excluidos (inactividad) ─────────────────────────────────────
  const [excludedLawyerIds, setExcludedLawyerIds] = useState([])
  const [closedRoomId, setClosedRoomId]           = useState(null)

  // ── PQR (peticiones / quejas / reclamos) tras cierre del chat ────────────
  const [pqrTipo,       setPqrTipo]       = useState('')        // peticion | queja | reclamo
  const [pqrMensaje,    setPqrMensaje]    = useState('')
  const [pqrSubmitting, setPqrSubmitting] = useState(false)
  const [pqrSent,       setPqrSent]       = useState(false)
  const [pqrError,      setPqrError]      = useState('')
  const [pqrYaExiste,   setPqrYaExiste]   = useState(false)     // si ya envió uno para este room
  const [pqrRadicado,   setPqrRadicado]   = useState('')        // PQR-AAAAMMDD-NNNN
  const [pqrCorreo,     setPqrCorreo]     = useState('')        // correo al que se envió

  // ── Voz ──────────────────────────────────────────────────────────────────
  const [recording, setRecording]         = useState(false)
  const [recordingTime, setRecordingTime] = useState(0)
  const mediaRecorderRef  = useRef(null)
  const audioChunksRef    = useRef([])
  const recordingTimerRef = useRef(null)
  const descartarGrabacionRef = useRef(false)   // true = la grabación se canceló (no subir)
  // true cuando la política de chat_messages rechazó el INSERT directo de un
  // adjunto: los siguientes van directo al RPC (ahorra una ida y vuelta).
  const insertDirectoRechazadoRef = useRef(false)

  // refs para evitar stale closures en callbacks del sondeo
  const formRef    = useRef(form)
  const roomAreaRef = useRef(roomArea)
  const roomStatusRef = useRef(roomStatus)
  // Evita procesar el cierre de la sala más de una vez (el sondeo puede ver
  // 'closed' en varios ticks antes de detenerse).
  const closedHandledRef = useRef(false)
  useEffect(() => { formRef.current = form }, [form])
  useEffect(() => { roomAreaRef.current = roomArea }, [roomArea])
  useEffect(() => { roomStatusRef.current = roomStatus }, [roomStatus])

  const fileRef     = useRef(null)
  const messagesRef = useRef(null)
  const lawyersRef  = useRef(null)
  const chatWrapRef = useRef(null)

  useEffect(() => {
    if (messagesRef.current) messagesRef.current.scrollTop = messagesRef.current.scrollHeight
  }, [messages])

  // ── Chat pantalla completa en móvil: mantener el compositor sobre el teclado.
  // En iOS Safari un overlay `position:fixed` NO se encoge cuando aparece el
  // teclado (el `dvh` no lo refleja), así que el campo quedaría tapado. Con
  // visualViewport medimos la ventana REAL visible y fijamos la altura del chat
  // (`--chat-vh`) y su desplazamiento superior. Solo actúa en móvil (≤600px) y
  // mientras el paso es 'chat'; en escritorio se limpia y manda el CSS normal.
  useEffect(() => {
    if (step !== 'chat') return
    const vv = window.visualViewport
    const el = chatWrapRef.current
    if (!vv || !el) return
    const aplicar = () => {
      if (window.innerWidth > 600) {
        el.style.removeProperty('--chat-vh')
        el.style.removeProperty('top')
        return
      }
      el.style.setProperty('--chat-vh', `${Math.round(vv.height)}px`)
      el.style.top = `${Math.round(vv.offsetTop)}px`
      // Mantener el último mensaje a la vista al abrir/cerrar el teclado.
      if (messagesRef.current) messagesRef.current.scrollTop = messagesRef.current.scrollHeight
    }
    aplicar()
    vv.addEventListener('resize', aplicar)
    vv.addEventListener('scroll', aplicar)
    window.addEventListener('orientationchange', aplicar)
    return () => {
      vv.removeEventListener('resize', aplicar)
      vv.removeEventListener('scroll', aplicar)
      window.removeEventListener('orientationchange', aplicar)
      if (el) { el.style.removeProperty('--chat-vh'); el.style.removeProperty('top') }
    }
  }, [step])

  // QR del gestor / de la plataforma / deep-links: el hash llega como
  // "#chat?codigo=PB-XXXX" y el navegador NO encuentra un ancla con ese
  // nombre, así que la página se quedaba arriba. El código ya viene
  // prellenado desde ese mismo hash (lo lee StepCedula).
  useEffect(() => {
    if (!window.location.hash.startsWith('#chat')) return

    // Quien escanea el QR viene a escribir su cédula, así que hay que dejarlo
    // EN la tarjeta de identificación. Dos cosas lo impedían:
    //
    //   · El tope lo ocupan DOS barras fijas (navbar y subnavbar) cuyo alto
    //     cambia con el ancho y con el scroll, y scrollIntoView las ignora.
    //   · La página sigue creciendo mientras el scroll viaja (imágenes del
    //     hero, videos, reveals), así que cualquier destino calculado una vez
    //     queda obsoleto: en un móvil con red lenta el salto se quedaba corto
    //     y el usuario aterrizaba en una sección vacía.
    //
    // Por eso no se salta una vez: se CORRIGE hasta que la tarjeta queda en
    // su sitio y el layout deja de moverse, con tope de tiempo y abortando si
    // la persona toca la pantalla (nunca pelear contra su scroll).

    let cancelado = false
    let estables = 0

    const barrasArriba = () => {
      let base = 0
      for (const el of document.querySelectorAll('nav, header')) {
        const cs = getComputedStyle(el)
        if (cs.position !== 'fixed' && cs.position !== 'sticky') continue
        const r = el.getBoundingClientRect()
        if (r.top <= 140 && r.height > 24) base = Math.max(base, r.bottom)
      }
      return base || 80
    }

    const abortar = () => { cancelado = true }
    const eventos = ['wheel', 'touchstart', 'keydown', 'mousedown']
    eventos.forEach(ev => window.addEventListener(ev, abortar, { passive: true, once: true }))

    const corregir = () => {
      if (cancelado) return true
      const tarjeta = document.querySelector('.aap-card-cedula')
      if (!tarjeta) return false           // aún no está montada: seguir esperando
      const arriba = tarjeta.getBoundingClientRect().top
      const objetivo = barrasArriba() + 16
      if (Math.abs(arriba - objetivo) <= 4) {
        estables += 1
        return estables >= 3               // tres vueltas quieto = layout asentado
      }
      estables = 0
      window.scrollTo({
        top: Math.max(0, window.scrollY + arriba - objetivo),
        // Suave la primera vez (se ve el recorrido); instantáneo después, para
        // que las correcciones no se peleen con la animación en curso.
        behavior: window.scrollY === 0 ? 'smooth' : 'auto',
      })
      return false
    }

    const inicio = Date.now()
    const timer = setInterval(() => {
      if (corregir() || Date.now() - inicio > 6000) clearInterval(timer)
    }, 220)

    return () => {
      cancelado = true
      clearInterval(timer)
      eventos.forEach(ev => window.removeEventListener(ev, abortar))
    }
  }, [])

  // Cuando se abre el listado, el cierre del chat o la pantalla de espera,
  // llevar la vista a la sección correspondiente.
  useEffect(() => {
    if ((step === 'lawyers' || step === 'choose_another' || step === 'post_chat' || step === 'esperando') && lawyersRef.current) {
      lawyersRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [step])

  // Al navegar a un paso "de tarjeta" (método, formulario, mis casos) aterrizar
  // en la TARJETA, justo bajo el navbar — no en el título "Consulta Privada".
  // Cada uno de esos pasos lleva id="consulta-form"; mismo offset (-80) y
  // corrección en dos fases que el botón del hero (los reveals de framer-motion
  // mueven el alto mientras el scroll viaja). No incluye 'cedula' para no
  // autoscrollear en la carga inicial del home, ni 'chat' (overlay a pantalla
  // completa en móvil).
  const primerRenderRef = useRef(true)
  useEffect(() => {
    if (primerRenderRef.current) { primerRenderRef.current = false; return }
    // 'verificar' entra aquí: el formulario es largo y el panel del código es
    // corto, así que al cambiar de paso la página se quedaba donde estaba el
    // pie del formulario y el campo del código aparecía fuera de la pantalla.
    if (!['metodo', 'form', 'casos', 'verificar'].includes(step)) return
    // El panel del código es corto: pegado al navbar quedaba solo, sin el
    // título de la sección y con media pantalla vacía debajo, y la persona
    // sentía que la página la había soltado "muy abajo". Ahí se ancla el
    // ENCABEZADO de la sección ("Consulta Privada") si título + panel caben
    // enteros en la pantalla; si no caben (pantallas muy bajas), el panel.
    const destino = (target) => {
      const navH = 80
      const cardTop = target.getBoundingClientRect().top + window.scrollY
      if (step !== 'verificar') return cardTop - navH
      const head = document.querySelector('#chat > div')   // el bloque del título
      if (!head) return cardTop - navH
      const headTop = head.getBoundingClientRect().top + window.scrollY
      const cardBottom = cardTop + target.getBoundingClientRect().height
      const cabe = cardBottom - headTop <= window.innerHeight - navH - 24
      return (cabe ? headTop : cardTop) - navH - (cabe ? 8 : 0)
    }
    // Si la persona toca la pantalla mientras se acomoda, no se le pelea.
    let tocado = false
    const soltar = () => { tocado = true }
    const eventos = ['wheel', 'touchstart', 'keydown', 'mousedown']
    eventos.forEach(ev => window.addEventListener(ev, soltar, { passive: true, once: true }))
    const posicionar = (behavior) => {
      if (tocado) return
      const target = document.getElementById('consulta-form')
      if (!target) return
      window.scrollTo({ top: Math.max(0, destino(target)), behavior })
    }
    const t1 = setTimeout(() => posicionar('smooth'), 60)
    const t2 = setTimeout(() => posicionar('auto'), 760)
    // El panel del código llega en un trozo aparte (lazy): con datos móviles
    // puede tardar más de 760 ms y cambiar el alto. Una corrección más.
    const t3 = step === 'verificar' ? setTimeout(() => posicionar('auto'), 1600) : null
    return () => {
      clearTimeout(t1); clearTimeout(t2); if (t3) clearTimeout(t3)
      eventos.forEach(ev => window.removeEventListener(ev, soltar))
    }
  }, [step])

  // Al entrar a post_chat, verificar si ya hay un PQR para esta sala —
  // así el formulario aparece UNA sola vez por consulta.
  useEffect(() => {
    if (step !== 'post_chat' || !closedRoomId) return
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(
          `${SUPABASE_URL}/rest/v1/pqr?room_id=eq.${closedRoomId}&select=id&limit=1`,
          { headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` } }
        )
        const data = await res.json()
        if (!cancelled && Array.isArray(data) && data.length > 0) setPqrYaExiste(true)
      } catch { /* si falla, mostramos el form igual — no bloqueamos al cliente */ }
    })()
    return () => { cancelled = true }
  }, [step, closedRoomId])

  async function handleSendPqr() {
    if (!pqrTipo)            { setPqrError('Selecciona el tipo (petición, queja o reclamo).'); return }
    if (!pqrMensaje.trim())  { setPqrError('Describe tu situación.'); return }
    if (pqrMensaje.trim().length < 15) { setPqrError('El mensaje es muy corto, por favor amplíalo un poco.'); return }
    setPqrSubmitting(true); setPqrError('')
    // Al entrar desde "Mis casos" el formulario no se llenó en esta sesión:
    // se usan los datos guardados del último formulario. Si tampoco están, el
    // RPC los completa desde la sala (ver docs/sql/pqr-radicado-2026-09-17.sql).
    const guardados = leerDatosCliente() || {}
    const nombreCliente =
      `${form.nombre || guardados.nombre || ''} ${form.apellido || guardados.apellido || ''}`.trim()
    const correoCliente = form.correo || guardados.correo || ''
    try {
      // Camino preferido: RPC que inserta y DEVUELVE el radicado (anon no
      // puede leer `pqr`). Si el RPC aún no está aplicado, se cae al INSERT
      // directo de siempre y el PQR queda registrado igual, sin número.
      const { ok: rpcOk, data: radicadoRpc } = await rpcCliente('crear_pqr', {
        p_room_id:           closedRoomId || null,
        p_codigo_referencia: roomCodigo || null,
        p_client_nombre:     nombreCliente || null,
        p_client_email:      correoCliente || null,
        p_tipo:              pqrTipo,
        p_mensaje:           pqrMensaje.trim(),
      })
      const radicado = rpcOk && typeof radicadoRpc === 'string' ? radicadoRpc : ''
      if (rpcOk) {
        setPqrRadicado(radicado); setPqrCorreo(correoCliente)
        notificarPqr({ radicado, nombreCliente, correoCliente })
        setPqrSent(true)
        return
      }

      const res = await fetch(`${SUPABASE_URL}/rest/v1/pqr`, {
        method: 'POST',
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json',
          // return=minimal — sin esto, PostgREST hace SELECT del row insertado
          // y necesita SELECT permission. Anon no tiene SELECT en `pqr` (solo
          // superadmin la lee), así que el SELECT post-INSERT falla con 42501
          // aunque el INSERT mismo haya pasado. La response no se usa, así que
          // minimal es lo correcto.
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({
          room_id:           closedRoomId || null,
          codigo_referencia: roomCodigo || null,
          client_nombre:     nombreCliente || null,
          client_email:      correoCliente || null,
          tipo:              pqrTipo,
          mensaje:           pqrMensaje.trim(),
        }),
      })
      if (!res.ok) {
        const detail = await res.text().catch(() => '')
        throw new Error(detail || `HTTP ${res.status}`)
      }
      notificarPqr({ radicado: '', nombreCliente, correoCliente })
      setPqrSent(true)
    } catch (err) {
      setPqrError('No se pudo enviar tu PQR: ' + (err.message || 'error desconocido'))
    } finally {
      setPqrSubmitting(false)
    }
  }

  // Correos de la PQR (best-effort, no bloquean la UI):
  //   · al equipo administrativo, con el detalle de la solicitud;
  //   · al cliente, con su número de radicado (el servidor resuelve el correo
  //     y el contenido desde la fila del radicado, no desde el navegador).
  function notificarPqr({ radicado, nombreCliente, correoCliente }) {
    fetch('/api/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'pqr_received',
        data: {
          tipo: pqrTipo,
          clientNombre: nombreCliente || null,
          clientEmail: correoCliente || null,
          codigoReferencia: roomCodigo || null,
          radicado: radicado || null,
          mensaje: pqrMensaje.trim(),
        },
      }),
    }).catch(() => {})
    if (radicado) {
      fetch('/api/notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'pqr_radicado', data: { radicado } }),
      }).catch(() => {})
    }
  }

  // Maneja el cierre de la sala (por el profesional o el admin): guarda el
  // roomId cerrado, excluye a los profesionales que ya atendieron y arranca el
  // flujo de cierre (rating → PQR → elegir otro). Idempotente vía closedHandledRef.
  async function handleRoomClosed(rid) {
    if (closedHandledRef.current) return
    closedHandledRef.current = true
    setClosedRoomId(rid)
    const { data: assignments } = await supabase
      .from('chat_room_lawyers').select('lawyer_id').eq('room_id', rid)
    const excluded = (assignments || []).map(a => a.lawyer_id)
    setExcludedLawyerIds(excluded)
    const areas = formRef.current.areas.length > 0
      ? formRef.current.areas
      : roomAreaRef.current.split(', ').map(a => a.trim()).filter(Boolean)
    const dept = formRef.current.departamento || ''
    if (areas.length > 0) {
      const rol = formRef.current.tipo_profesional || 'abogado'
      await fetchLawyers(areas, dept, excluded, rol)
    }
    // Flujo de cierre: 1° rating → 2° PQR → 3° opción de elegir otro.
    setStep('rating')
  }

  // Al entrar a una sala nueva, reinicia el guardia de cierre y carga el historial.
  useEffect(() => {
    if (!roomId) return
    closedHandledRef.current = false
    loadMessages(roomId)
  }, [roomId])

  // Cuando la consulta pasa a 'active', resolvemos el nombre del profesional que
  // la tomó (chat_room_lawyers → profiles) para mostrarlo en el header. Si no
  // está activa, limpiamos el nombre (p.ej. al iniciar otra consulta).
  useEffect(() => {
    if (roomStatus !== 'active' || !roomId) { setProfesionalNombre(''); return }
    let cancel = false
    ;(async () => {
      try {
        const { data: asigs } = await supabase.from('chat_room_lawyers')
          .select('lawyer_id').eq('room_id', roomId).limit(1)
        const lid = asigs?.[0]?.lawyer_id
        if (!lid) return
        const { data: prof } = await supabase.from('profiles')
          .select('nombre,apellido').eq('id', lid).single()
        if (!cancel && prof) setProfesionalNombre(`${prof.nombre || ''} ${prof.apellido || ''}`.trim())
      } catch { /* si falla, el header muestra "Chat activo" sin nombre */ }
    })()
    return () => { cancel = true }
  }, [roomStatus, roomId])

  // ── Transporte del chat del cliente: SONDEO (no WebSocket) ────────────────
  // El cliente anónimo no usa Realtime: bajo la RLS con claim de JWT el canal
  // postgres_changes no entrega de forma fiable (y ensuciaba la consola con
  // errores de WebSocket). En su lugar sondeamos por REST (acotado por el JWT
  // del cliente) cada 3 s: estado de la sala + mensajes nuevos + detección de
  // cierre. Se pausa con la pestaña oculta para no gastar recursos. Los
  // profesionales sí conservan su Realtime propio (autenticado) para ver al
  // instante lo que envía el cliente.
  /* Pulso ADAPTATIVO (2026-09-30). A 3 s fijos, un mensaje del profesional
     tardaba hasta 3 s en verse, más el viaje a Oregón, y las dos consultas
     (estado y mensajes) iban una detrás de otra. Ahora:
       · conversación viva (hubo un mensaje en los últimos 30 s) → 1,2 s
       · chat abierto pero callado                               → 3 s
       · más de 2 minutos sin nada                               → 5 s
       · pestaña oculta                                          → nada
     y estado + mensajes salen EN PARALELO. Solo se acelera mientras de
     verdad se conversa, así que el costo en reposo es menor que antes.
     `sondeoYaRef` permite pedir un pulso inmediato (tras enviar). */
  const actividadRef = useRef(Date.now())
  const sondeoYaRef = useRef(null)
  useEffect(() => {
    if (!roomId || roomStatus === 'closed') return
    const hash = localStorage.getItem('chat_cedula_hash')
    let stop = false
    let timer = null
    let enCurso = false
    async function tick() {
      const [status, data] = await Promise.all([
        fetchEstadoSala(hash, roomId),
        fetchMensajesCliente(hash, roomId, 50),
      ])
      if (stop) return
      if (status) {
        setRoomStatus(status)
        if (status === 'active') setStep(s => s === 'esperando' ? 'chat' : s)
        if (status === 'closed') { await handleRoomClosed(roomId); return }
      }
      if (!Array.isArray(data) || !data.length) return
      // Trae los mensajes nuevos Y el `leido_en` que el profesional va
      // poniendo en los míos (✓✓ gris → dorado). Misma referencia si nada
      // cambió: el hilo no se re-renderiza en cada pulso.
      setMessages(prev => {
        const sig = fusionarMensajes(prev, [...data].reverse())
        if (sig !== prev && sig.length > prev.length) actividadRef.current = Date.now()
        return sig
      })
    }
    const programar = () => {
      clearTimeout(timer)
      if (stop) return
      const quieto = Date.now() - actividadRef.current
      const ms = document.hidden ? 4000 : quieto < 30_000 ? 1200 : quieto < 120_000 ? 3000 : 5000
      timer = setTimeout(correr, ms)
    }
    async function correr() {
      if (stop) return
      if (!document.hidden && !enCurso) {
        enCurso = true
        try { await tick() } catch { /* red: el siguiente pulso reintenta */ } finally { enCurso = false }
      }
      programar()
    }
    sondeoYaRef.current = () => { clearTimeout(timer); correr() }
    const alVolver = () => { if (!document.hidden) { actividadRef.current = Date.now(); clearTimeout(timer); correr() } }
    document.addEventListener('visibilitychange', alVolver)
    correr()  // primer pulso inmediato
    return () => {
      stop = true
      clearTimeout(timer)
      sondeoYaRef.current = null
      document.removeEventListener('visibilitychange', alVolver)
    }
  }, [roomId, roomStatus])

  // ── Visto: marcar como leídos los mensajes del profesional ─────────────
  // Cuando hay mensajes suyos sin `leido_en` y el chat está a la vista, se
  // avisa una sola vez por tanda (la RPC solo toca los pendientes) y se deja
  // puesto en local para no repetir. Con la pestaña oculta no se marca nada:
  // al volver (visibilitychange) se reintenta.
  useEffect(() => {
    if (!roomId || step !== 'chat' || !hayNoLeidosDeOtro(messages, 'client')) return
    let vivo = true
    const hash = localStorage.getItem('chat_cedula_hash')
    async function marcar() {
      if (document.hidden) return
      const ok = await marcarLeidos(roomId, { clientToken: hash })
      if (ok && vivo) setMessages(prev => aplicarLeidoLocal(prev, 'client'))
    }
    marcar()
    document.addEventListener('visibilitychange', marcar)
    return () => { vivo = false; document.removeEventListener('visibilitychange', marcar) }
  }, [roomId, step, messages])

  // ── Documentos enviados a firma: ¿ya los firmé? ────────────────────────
  // El estado sale de la base (no de un mensaje del hilo). `firmadasLocal`
  // lo adelanta en esta pantalla en cuanto termina la firma, sin esperar a
  // la siguiente consulta.
  const firmasEstado = useFirmasEstado(messages, { anonimo: true })
  const [firmadasLocal, setFirmadasLocal] = useState(() => new Set())

  // ── Presencia del profesional (Conectado / Ausente) en el encabezado ───
  const presenciaPro = usePresencia(roomId, {
    activo: step === 'chat' && roomStatus === 'active',
    clientToken: localStorage.getItem('chat_cedula_hash'),
  })

  // ── Documentos de confianza del profesional (solo-ver) ───────────────────
  // Tarjeta profesional, cuenta bancaria certificada y certificado
  // disciplinario + cédula. URLs firmadas de 10 min vía /api/solicitudes.
  const [docsInfo, setDocsInfo]   = useState(null)
  const [docViewer, setDocViewer] = useState(null)   // { titulo, url }
  const [docCargando, setDocCargando] = useState('') // key del documento que se está abriendo
  const docsFetchedAt = useRef(0)
  const docsRoomRef   = useRef(null)

  const docsReintentoRef = useRef(null)
  // Por qué no hay documentos, para poder DECIRLO en vez de no pintar nada.
  // Antes cualquier fallo aquí era invisible: la fila de credenciales
  // desaparecía sin más y el botón "Ver cuenta bancaria" no hacía nada al
  // pulsarlo, sin un solo mensaje ni en pantalla ni en consola.
  const [docsFallo, setDocsFallo] = useState('')

  // Las URLs vienen firmadas a 10 minutos, así que la caché dura menos: con 8
  // una abierta al filo llegaba al visor ya vencida y el documento salía en
  // blanco. Con 5 siempre quedan al menos 5 minutos de margen.
  const DOCS_CACHE_MS = 5 * 60 * 1000

  async function cargarDocsProfesional(force = false, intento = 0) {
    if (!roomId) return null
    const fresco = docsInfo && docsRoomRef.current === roomId &&
      Date.now() - docsFetchedAt.current < DOCS_CACHE_MS
    if (!force && fresco) return docsInfo
    try {
      const cedulaHash = localStorage.getItem('chat_cedula_hash')
      if (!cedulaHash) { setDocsFallo('falta_cedula'); return null }
      const res = await fetch('/api/solicitudes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion: 'docs_profesional', cedulaHash, roomId }),
      })
      const crudo = await res.text()
      let data = null
      try { data = JSON.parse(crudo) } catch { /* no es JSON: ver abajo */ }
      if (data?.ok) {
        docsFetchedAt.current = Date.now()
        docsRoomRef.current = roomId
        setDocsFallo('')
        setDocsInfo(data)
        return data
      }
      // Si la respuesta no es JSON casi siempre es el HTML del SPA: las
      // funciones de api/ solo existen con `vercel dev` o en producción, y con
      // `npm run dev`/`preview` cualquier /api/... cae en el fallback del index.
      // Se distingue a propósito: el síntoma (no salen los documentos) es el
      // mismo que un fallo real y antes no había forma de diferenciarlos.
      if (!data) {
        const esHtml = /^\s*</.test(crudo)
        console.warn(
          esHtml
            ? '[chat] /api/solicitudes devolvió HTML, no JSON. Las funciones de api/ no están corriendo: usa `vercel dev` o pruébalo en producción.'
            : `[chat] /api/solicitudes respondió algo ilegible (HTTP ${res.status}): ${crudo.slice(0, 200)}`
        )
        setDocsFallo(esHtml ? 'api_no_disponible' : 'respuesta_invalida')
        return null
      }
      const motivo = data?.motivo || data?.error || `HTTP ${res.status}`
      console.warn('[chat] no se pudieron cargar los documentos del profesional:', res.status, data)
      setDocsFallo(motivo)
      // Todavía sin profesional asignado. En una consulta publicada es el
      // estado normal y hay que esperar a que alguien la tome; en una sala
      // recien creada es solo desfase, así que se reintenta un rato corto.
      if (data?.motivo === 'sin_profesional' && intento < 4) {
        const sala = roomId
        clearTimeout(docsReintentoRef.current)
        docsReintentoRef.current = setTimeout(() => {
          if (docsRoomRef.current !== sala) cargarDocsProfesional(true, intento + 1)
        }, 700 * (intento + 1))
      }
    } catch (err) {
      console.warn('[chat] documentos del profesional: la petición falló', err)
      setDocsFallo('red')
    }
    return null
  }

  // Se piden en cuanto hay sala, SIN esperar a que la sala pase a 'active'.
  // El profesional queda asignado al elegirlo (fila en chat_room_lawyers con
  // status 'invited'), así que sus credenciales ya se pueden consultar; exigir
  // 'active' obligaba al cliente a esperar a que el otro se conectara justo
  // cuando más necesita decidir si confía en él. El endpoint ya acepta una
  // asignación 'invited', y si no hay nadie asignado todavía (caso de consulta
  // publicada) responde `sin_profesional` y la fila no se pinta.
  // `roomStatus` sigue en las dependencias para recargar cuando alguien toma
  // una consulta publicada.
  useEffect(() => {
    if (step === 'chat' && roomId) cargarDocsProfesional(true)
    else if (!roomId) setDocsInfo(null)
    return () => clearTimeout(docsReintentoRef.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, roomStatus, step])

  // Siempre con `force`: la URL firmada dura 10 minutos y el cliente puede
  // llevar media hora en el chat. Antes reusaba la de la caché y, si estaba
  // vencida (o si la petición había fallado), la función terminaba en el
  // `if (url)` sin abrir nada ni avisar: por fuera parecía un botón muerto.
  async function abrirDoc(key, titulo) {
    setDocCargando(key)
    try {
      const d = await cargarDocsProfesional(true)
      const url = d?.docs?.[key]
      if (url) { setDocViewer({ titulo, url }); return }
      setSendError(
        docsFallo === 'sin_profesional'
          ? 'Todavía no hay un profesional asignado a esta consulta.'
          : `No se pudo abrir ${titulo.toLowerCase()}. Intenta de nuevo en un momento.`
      )
    } finally {
      setDocCargando('')
    }
  }

  /* Soltar al profesional que venía preelegido desde su tarjeta del home.

     CAUSA del comportamiento raro: "Elegir yo mismo" limpiaba el modo IA
     (desdeIA, profesionalIA, areasBloqueadas) pero NO `profesionalDeepLink`
     ni `picked`. Así, quien entraba por la tarjeta de un profesional, se
     devolvía, pasaba por IA Parada y volvía a "elegir yo", seguía atado al
     primero sin manera de quitarlo: el rótulo decía "elige tú" y la elección
     ya estaba hecha. */
  function soltarProfesionalElegido() {
    setProfesionalDeepLink(null)
    setPicked([])
    setAreasBloqueadas(false)
    limpiarDeepLinkHash()
  }

  // ── Multi-chat: lista de casos abiertos del cliente ──────────────────────
  async function cargarCasos() {
    const hash = localStorage.getItem('chat_cedula_hash')
    if (!hash) return []
    setCasosLoading(true)
    const casos = await fetchMisSalasDetalle(hash)
    const abiertos = (casos || []).filter(c => esSalaAbierta(c.status))
    setMisCasos(abiertos)
    setCasosLoading(false)
    return abiertos
  }

  // Entrada al paso 'casos' (desde la cédula). Si además viene un profesional
  // por deep-link, abre el modal de nueva consulta con él.
  async function abrirMisCasos(deepLink) {
    setStep('casos')
    const abiertos = await cargarCasos()
    if (deepLink?.abogadoId || deepLink?.firmaId) {
      limpiarDeepLinkHash()
      const prof = await resolverDeepLink(deepLink)
      if (!prof) return
      const tipo = (prof.rol || deepLink.tipo) === 'contador' ? 'contador' : 'abogado'
      // ¿Ya hay una conversación abierta con ESTE profesional? → retomarla
      // (nunca dos consultas con el mismo profesional). Compara por id y, si
      // la RPC vieja no trae prof_id, por nombre.
      const nombreProf = `${prof.nombre || ''} ${prof.apellido || ''}`.trim().toLowerCase()
      const dup = abiertos.find(c =>
        (c.prof_id && String(c.prof_id) === String(prof.id)) ||
        (nombreProf && c.prof_nombre && c.prof_nombre.trim().toLowerCase() === nombreProf)
      )
      if (dup) { handleResume(dup); return }
      if (abiertos.length >= MAX_CASOS_ABIERTOS) return   // el aviso de tope lo pinta la lista
      setNuevaConsulta({ prof, tipo })
    }
  }

  // Volver del chat a la lista de casos (sin perder nada).
  function volverAMisCasos() {
    setRoomId(null); setMessages([]); setRoomStatus('waiting'); setRoomArea(''); setRoomCodigo('')
    setStep('casos')
    cargarCasos()
  }

  // Resuelve un profesional aprobado por id (CDN → fallback directo a Supabase).
  async function resolverProfesional(abogadoId, tipo) {
    let prof = null
    try {
      const res = await fetch(`/api/professionals?rol=${tipo}`)
      if (res.ok) {
        const lista = await res.json()
        prof = (Array.isArray(lista) ? lista : []).find(p => String(p.id) === String(abogadoId)) || null
      }
    } catch { /* cae al fallback directo */ }
    if (!prof) {
      try {
        const { data } = await supabase.from('profiles')
          .select('id,nombre,apellido,rol,area_derecho,foto_url,video_url,descripcion,ciudad,departamento,experiencia,universidad,instagram,linkedin,facebook,twitter,whatsapp,tiktok')
          .eq('id', abogadoId).eq('rol', tipo).eq('aprobado', true).single()
        if (data && data.id) prof = data
      } catch { /* prof queda null */ }
    }
    return prof
  }

  // Una FIRMA como profesional de la consulta. Es la firma quien atiende
  // (la sala se asigna a su id, ella cobra y manda sus fichas de contacto);
  // el miembro que el cliente tocó en la tarjeta viaja como destinatario
  // (`miembro`) y da la profesión y las áreas del caso.
  async function resolverFirma(firmaId, miembroId, tipo) {
    try {
      const res = await fetch('/api/professionals?rol=firma')
      const lista = res.ok ? await res.json() : []
      const firma = (Array.isArray(lista) ? lista : []).find(x => String(x.id) === String(firmaId))
      if (!firma) return null
      const equipo = [firma.director, ...(firma.miembros || [])].filter(Boolean)
      const miembro = equipo.find(m => String(m.id) === String(miembroId)) || firma.director || null
      return {
        id: firma.id,
        nombre: firma.nombre,
        apellido: '',
        rol: miembro?.rol || tipo,
        foto_url: firma.foto_url || null,
        area_derecho: miembro?.area_derecho || firma.area_derecho || '',
        esFirma: true,
        miembro: miembro ? { id: miembro.id, nombre: miembro.nombre, apellido: miembro.apellido, cargo: miembro.cargo, rol: miembro.rol } : null,
      }
    } catch { return null }
  }
  const resolverDeepLink = (dl) => (dl?.firmaId
    ? resolverFirma(dl.firmaId, dl.miembroId, dl.tipo === 'contador' ? 'contador' : 'abogado')
    : resolverProfesional(dl.abogadoId, dl.tipo === 'contador' ? 'contador' : 'abogado'))

  // Tras la cédula: si viene un profesional por deep-link (LawyerCard →
  // #chat?abogado=<id>&tipo=<rol>, o una firma con #chat?firma=…&miembro=…),
  // lo buscamos en la lista pública (cacheada en el CDN, misma data del home)
  // y saltamos al formulario con él bloqueado. Si no existe / no está
  // aprobado, caemos al flujo normal de método.
  async function handleNew(deepLink) {
    if (!deepLink?.abogadoId && !deepLink?.firmaId) { setProfesionalDeepLink(null); setStep('metodo'); return }
    const prof = await resolverDeepLink(deepLink)
    const tipo = (prof?.rol || deepLink.tipo) === 'contador' ? 'contador' : 'abogado'

    if (!prof) {
      // El profesional ya no existe o no está aprobado → limpiar el param y
      // seguir con el flujo normal (elección de método), sin romper nada.
      limpiarDeepLinkHash()
      setStep('metodo')
      return
    }

    // El cliente eligió explícitamente a este profesional (desde su tarjeta):
    // dejamos un flujo manual limpio con él pre-seleccionado. Si venía de la IA
    // (u otra selección), descartamos ese estado para no arrastrar el resumen /
    // recomendación anteriores.
    setDesdeIA(false); setProfesionalIA(null); setTriageResumen(''); setCostoIA('')
    setSolicitudAbierta(false)
    setProfesionalDeepLink(prof)
    setPicked([prof.id])
    // El profesional ya fue elegido: sus áreas/especialidades se conocen, así
    // que las fijamos y bloqueamos (el cliente no vuelve a seleccionarlas).
    const areasProf = normalizarAreas(prof.area_derecho || '', tipo)
    setAreasBloqueadas(areasProf.length > 0)
    setForm(f => ({
      ...f,
      tipo_profesional: tipo,
      areas: areasProf.length ? areasProf : f.areas,
    }))
    // Ya consumimos el deep-link: limpiamos los params para que un reinicio del
    // flujo (resetToStart) no vuelva a dispararlo. #chat se conserva.
    limpiarDeepLinkHash()
    setStep('form')
  }

  // Quita solo los params abogado/tipo del hash conservando #chat (para que el
  // ancla siga funcionando) — se usa al entrar al form o al fallar el fetch.
  function limpiarDeepLinkHash() {
    try {
      const params = new URLSearchParams(window.location.hash.split('?')[1] || '')
      if (params.has('abogado') || params.has('tipo') || params.has('firma') || params.has('miembro')) {
        params.delete('abogado'); params.delete('tipo'); params.delete('firma'); params.delete('miembro')
        const qs = params.toString()
        history.replaceState(null, '', `#chat${qs ? `?${qs}` : ''}`)
      }
    } catch { /* noop */ }
  }

  // Deep-link "en caliente": si el cliente ya pasó la cédula y, estando en el
  // paso de método / IA / selección, pulsa "Iniciar consulta" en una tarjeta de
  // profesional (del carrusel o de un testimonio), el hash cambia a
  // #chat?abogado=<id>. Sin esto se quedaba clavado en la IA. Aquí saltamos
  // directo al formulario con ese profesional ya elegido, sin importar el paso.
  useEffect(() => {
    const REDIRIGIBLES = new Set(['metodo', 'triage', 'form', 'lawyers', 'choose_another'])
    // Con casos abiertos (o dentro de un chat), elegir otro profesional abre el
    // modal de nueva consulta (multi-chat) en lugar de rehacer el flujo.
    const MULTICHAT = new Set(['casos', 'chat', 'esperando'])
    function onHashChange() {
      const params = new URLSearchParams(window.location.hash.split('?')[1] || '')
      const abg = params.get('abogado')
      if (!abg) return
      const tipo = params.get('tipo') === 'contador' ? 'contador' : 'abogado'
      if (MULTICHAT.has(step)) {
        abrirMisCasos({ abogadoId: abg, tipo })
        return
      }
      if (!REDIRIGIBLES.has(step)) return
      handleNew({ abogadoId: abg, tipo })
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step])

  function handleResume(room) {
    setRoomId(room.id)
    setRoomStatus(room.status)
    setRoomArea(room.area_derecho)
    setRoomCodigo(room.codigo_referencia || '')
    setStep('chat')
  }

  function resetToStart() {
    setStep('cedula'); setRoomId(null); setRoomStatus('waiting'); setRoomArea(''); setRoomCodigo('')
    setMessages([]); setForm({ nombre:'', apellido:'', ciudad:'', departamento:'', barrio:'', areas:[], correo:'', celular:'', descripcion:'', tipo_profesional:'abogado', genero:'' })
    setPicked([])
    setExcludedLawyerIds([]); setClosedRoomId(null)
    setPqrTipo(''); setPqrMensaje(''); setPqrSent(false); setPqrError(''); setPqrYaExiste(false); setPqrRadicado(''); setPqrCorreo('')
    setTriageResumen(''); setSolicitudAbierta(false); setAreasBloqueadas(false)
    setDesdeIA(false); setProfesionalIA(null); setCostoIA('')
    setProfesionalDeepLink(null)
    setMisCasos([]); setNuevaConsulta(null); setCasoEliminando(null)
    localStorage.removeItem('chat_cedula_hash'); localStorage.removeItem('chat_cedula_raw'); localStorage.removeItem('chat_nombre'); localStorage.removeItem('chat_codigo_ref')
    localStorage.removeItem('chat_form_data'); localStorage.removeItem('chat_last_desc')
  }

  async function handleFormSubmit() {
    const { nombre, apellido, ciudad, departamento, areas, correo, celular, descripcion } = form
    if (!nombre.trim())                    { setFormError('Ingresa tu nombre.'); return }
    if (!apellido.trim())                  { setFormError('Ingresa tu apellido.'); return }
    if (!departamento)                     { setFormError('Selecciona tu departamento.'); return }
    if (!ciudad)                           { setFormError(esDeptoBogota(departamento) ? 'Selecciona tu localidad.' : 'Selecciona tu ciudad.'); return }
    // El correo es obligatorio: ahí llega el código que confirma la consulta.
    if (!correo.trim() || validarCorreo(correo).valid !== true) {
      setFormError('Ingresa un correo válido: te enviaremos un código para confirmar tu consulta.'); return
    }
    if (celular.trim() && !validarCelular(celular).valid) { setFormError('Revisa el número de celular.'); return }
    // En el flujo guiado por IA el área y la descripción ya vienen del asistente,
    // así que no se piden de nuevo (el form es reducido). Solo se validan en el
    // flujo manual.
    if (!desdeIA) {
      if (areas.length < 1)      { setFormError('Selecciona al menos un área.'); return }
      if (!descripcion.trim())   { setFormError('Describe brevemente tu caso.'); return }
      /* La descripción la leen profesionales que aún no han sido contratados.
         Un teléfono, un correo, una cuenta o una llave de pago ahí dentro es
         un canal por fuera de la plataforma, así que no sale del navegador. */
      if (contieneContactoEstricto(descripcion)) {
        setFormError('Quita de la descripción los teléfonos, correos, cuentas o llaves de pago. Los datos de contacto se comparten dentro del chat cuando corresponda.')
        return
      }
    }
    setSubmitting(true); setFormError('')
    localStorage.setItem('chat_nombre', `${nombre.trim()} ${apellido.trim()}`)
    // Guardar los datos APENAS pasan la validación (no solo al crear la sala):
    // así una nueva consulta con otro profesional nunca pide rellenar todo.
    guardarDatosCliente(form)

    // Correo ya verificado en esta visita → sigue de una. Si no, código OTP y
    // el resto del flujo (crear sala / buscar profesionales) corre al verificar.
    if (correoVerificadoEnSesion(correo)) { await continuarTrasFormulario(); return }
    await pedirVerificacionCorreo(correo, continuarTrasFormulario)
    setSubmitting(false)
  }

  // Lo que pasa DESPUÉS del formulario (y del código OTP): según el flujo,
  // publica la solicitud, entra directo al chat o va a la lista de profesionales.
  async function continuarTrasFormulario() {
    const { areas, departamento } = form
    setSubmitting(true); setFormError('')

    // Flujo "solicitud abierta": no hay profesional del área → publicar directo
    // y pasar a la pantalla de espera (sin paso de selección ni segundo botón).
    if (solicitudAbierta) {
      setSubmitting(false)
      await publicarSolicitud()
      return
    }

    // Guiado por IA con profesional ya recomendado → entra directo al chat,
    // sin repetir el paso de elegir profesional.
    if (desdeIA && picked.length) {
      setSubmitting(false)
      await startChat()
      return
    }

    // Deep-link desde LawyerCard: profesional ya elegido y bloqueado → entra
    // directo al chat con él, sin pasar por la lista de selección.
    if (profesionalDeepLink && picked.length) {
      setSubmitting(false)
      await startChat()
      return
    }

    await fetchLawyers(areas, departamento, excludedLawyerIds, form.tipo_profesional)
    setStep('lawyers'); setSubmitting(false)
  }

  async function fetchLawyers(areas, departamento, excluded = [], rol = 'abogado') {
    setLoadingL(true)
    // Lista cacheada en el CDN (api/professionals.js) — misma data pública que
    // el home; evita pegar a Supabase por cada cliente que llega a este paso.
    let data = []
    try {
      const res = await fetch(`/api/professionals?rol=${rol}`)
      if (res.ok) data = await res.json()
    } catch { /* sin lista → arreglo vacío */ }
    const filtrados = (data || []).filter(l =>
      !excluded.includes(l.id) &&
      areas.some(a => l.area_derecho?.toLowerCase().includes(a.toLowerCase()))
    )
    setLawyers({
      cercanos: filtrados.filter(l => l.departamento === departamento),
      porArea:  filtrados.filter(l => l.departamento !== departamento),
    })
    setLoadingL(false)
  }

  function toggleLawyer(id) {
    // Selección única: si ya está seleccionado se deselecciona, si no se reemplaza
    setPicked(prev => prev.includes(id) ? [] : [id])
  }

  // overrides: { form, picked, profDirecto } — usados por el modal de nueva
  // consulta (multi-chat), donde el estado de React aún no se ha asentado.
  async function startChat(overrides = {}) {
    const formData  = overrides.form   || form
    const pickedIds = overrides.picked || picked
    if (!pickedIds.length) return
    setSending(true)
    const hash      = localStorage.getItem('chat_cedula_hash')
    const codigoRef = localStorage.getItem('chat_codigo_ref') || null
    const { nombre, apellido, areas, descripcion, ciudad, departamento, barrio, correo, celular, genero } = formData
    const ubicacionTxt = barrio ? `${ciudad} - ${barrio}, ${departamento}` : `${ciudad}, ${departamento}`

    // Multi-chat: cada consulta abre SU sala. Tope de 5 casos abiertos — para
    // hablar con otro profesional hay que eliminar alguna conversación.
    const detalleSalas = await fetchMisSalasDetalle(hash)
    const abiertas = (detalleSalas || []).filter(r => esSalaAbierta(r.status))
    if (abiertas.length >= MAX_CASOS_ABIERTOS) {
      setFormError('Ya tienes 5 casos abiertos. Si quieres hablar con más profesionales, tienes que eliminar alguna conversación de los casos abiertos.')
      setSending(false)
      return
    }
    // Nunca DOS consultas con el MISMO profesional: si ya hay una abierta con
    // él, se retoma esa conversación en vez de crear un duplicado. Compara por
    // id y, como respaldo, por nombre del profesional elegido.
    const profElegido = overrides.profDirecto || profesionalDeepLink || profesionalIA ||
      [...lawyers.cercanos, ...lawyers.porArea].find(l => l.id === pickedIds[0]) || null
    const nombreElegido = profElegido
      ? `${profElegido.nombre || ''} ${profElegido.apellido || ''}`.trim().toLowerCase() : ''
    const dup = pickedIds[0] && abiertas.find(c =>
      (c.prof_id && String(c.prof_id) === String(pickedIds[0])) ||
      (nombreElegido && c.prof_nombre && c.prof_nombre.trim().toLowerCase() === nombreElegido)
    )
    if (dup) {
      setSending(false); setNuevaConsulta(null); setFormError('')
      handleResume(dup)
      cargarCasos()
      return
    }
    // ── Primer mensaje del cliente (se arma ANTES de crear la sala: el
    //    respaldo por RPC lo necesita en la misma llamada) ──────────────────
    // En el flujo guiado por IA la descripción YA es el resumen del asistente,
    // así que solo adjuntamos el bloque de resumen cuando aporta algo distinto.
    const resumenBloque = (triageResumen && triageResumen.trim() && triageResumen.trim() !== descripcion.trim())
      ? `\n\n📋 Resumen del asistente IA:\n${triageResumen}`
      : ''
    // Cédula en claro, en negrilla, con separador de miles colombiano (12.345.678).
    // Solo va en el cuerpo del mensaje para que el profesional asignado la vea; el
    // identificador anónimo (client_cedula) sigue siendo el hash SHA-256.
    const cedulaRaw   = localStorage.getItem('chat_cedula_raw') || ''
    const cedulaLinea = cedulaRaw ? `\n**Cédula: ${formatCedula(cedulaRaw)}**` : ''
    // Consulta con una firma: se deja escrito para quién era (la firma la
    // atiende, pero sabe a qué miembro buscaba el cliente).
    const dirigida = profElegido?.esFirma && profElegido.miembro
      ? `\n**Consulta dirigida a:** ${`${profElegido.miembro.nombre || ''} ${profElegido.miembro.apellido || ''}`.trim()} (${profElegido.miembro.cargo === 'director' ? 'Director' : 'Aliado/Colaborador'} · ${profElegido.nombre})`
      : ''
    const primerMensaje =
      `Hola, mi nombre es ${nombre} ${apellido}.${cedulaLinea}${dirigida}\n\n**Ubicación:** ${ubicacionTxt}\n**Área(s):** ${areas.join(', ')}\n\n**Descripción del caso:**\n${descripcion}${resumenBloque}`

    const baseRoom = {
      area_derecho:     areas.join(', '),
      client_token:     hash,
      client_cedula:    hash,
      client_email:     correo || null,
      client_nombre:    `${nombre} ${apellido}`,
      client_celular:   celular || null,
      client_genero:    genero || null,
      tipo_profesional: formData.tipo_profesional || 'abogado',
      status:           'waiting',
    }

    // INSERT directo (con el JWT del cliente) o, si la RLS lo rechaza, la RPC
    // crear_sala_completa — que crea sala + asignación + mensaje de una vez.
    const { room, viaRpc, error } = await crearSalaRobusta(
      hash, baseRoom, codigoRef, pickedIds[0] || null, primerMensaje
    )

    if (error || !room) {
      console.error('[startChat] Error creando la sala:', error)
      setFormError(error?.message === 'tope_casos_abiertos'
        ? 'Ya tienes 5 casos abiertos. Si quieres hablar con más profesionales, tienes que eliminar alguna conversación de los casos abiertos.'
        : `No se pudo crear la consulta: ${error?.message || 'error desconocido'}. Revisa la consola.`)
      setSending(false)
      return
    }

    // Camino directo: asignación + primer mensaje van por REST (el respaldo
    // por RPC ya los dejó escritos server-side).
    if (!viaRpc) {
      await supabase.from('chat_room_lawyers').insert(pickedIds.map(lid => ({ room_id: room.id, lawyer_id: lid, status:'invited' })))
      await supabase.from('chat_messages').insert({
        room_id: room.id, sender_type:'client', lawyer_id: null,
        content: primerMensaje,
      })
    }
    // El aviso de cobro NO se guarda como mensaje: la RLS no deja al cliente
    // escribir mensajes de sistema. Se pinta como banner en los tres chats.
    // En el flujo guiado por IA no pasamos por la lista (`lawyers` queda vacío),
    // así que sumamos el profesional recomendado por la IA para poder notificarlo.
    const todosAbogados = [...lawyers.cercanos, ...lawyers.porArea]
    if (profesionalIA && !todosAbogados.some(l => l.id === profesionalIA.id)) {
      todosAbogados.push(profesionalIA)
    }
    // Flujo deep-link: el profesional no vino por la lista, así que lo sumamos
    // para que /api/notify lo avise igual que en el flujo IA.
    if (profesionalDeepLink && !todosAbogados.some(l => l.id === profesionalDeepLink.id)) {
      todosAbogados.push(profesionalDeepLink)
    }
    // Modal de nueva consulta (multi-chat): profesional pasado por override.
    if (overrides.profDirecto && !todosAbogados.some(l => l.id === overrides.profDirecto.id)) {
      todosAbogados.push(overrides.profDirecto)
    }
    for (const abogado of todosAbogados.filter(l => pickedIds.includes(l.id))) {
      // El email lo resuelve /api/notify server-side a partir del lawyerId,
      // así el browser nunca descarga correos de profesionales.
      await notificarAbogado({ lawyerId: abogado.id, roomId: room.id })
    }
    // Correo de trazabilidad al gestor: su QR fue usado (solo si trae código).
    if (room.codigo_referencia) notificarGestorInicio(room.id)
    // Recuerda los datos del cliente: la próxima consulta no repite el formulario.
    guardarDatosCliente({ ...formData, descripcion })
    setRoomId(room.id); setRoomStatus(room.status || 'waiting'); setRoomArea(areas.join(', '))
    setRoomCodigo(codigoRef || ''); setPicked([])
    setNuevaConsulta(null)
    setStep('chat'); setSending(false)
    cargarCasos()   // refresca la lista (habilita la flecha de volver a los casos)
  }

  // Confirmación del modal de nueva consulta (multi-chat): crea la sala con el
  // profesional elegido usando los datos guardados del cliente + la descripción
  // que dejó/edito en el modal. Si no hay datos guardados, cae al formulario
  // completo con el profesional bloqueado.
  async function confirmarNuevaConsulta(descripcion) {
    if (!nuevaConsulta?.prof) return
    const { prof, tipo } = nuevaConsulta
    const saved = leerDatosCliente()
    const areasProf = normalizarAreas(prof.area_derecho || '', tipo)

    if (!saved?.nombre) {
      // Sin datos previos → formulario completo (profesional pre-seleccionado).
      setNuevaConsulta(null)
      setDesdeIA(false); setProfesionalIA(null); setTriageResumen(''); setCostoIA('')
      setSolicitudAbierta(false)
      setProfesionalDeepLink(prof)
      setPicked([prof.id])
      setAreasBloqueadas(areasProf.length > 0)
      setForm(f => ({
        ...f, tipo_profesional: tipo,
        areas: areasProf.length ? areasProf : f.areas,
        descripcion: descripcion || f.descripcion,
      }))
      setStep('form')
      return
    }

    const fd = {
      ...saved,
      tipo_profesional: tipo,
      areas: areasProf.length ? areasProf : ['Consulta general'],
      descripcion: (descripcion || '').trim() || 'El cliente inicia una nueva consulta.',
    }
    setForm(f => ({ ...f, ...fd }))
    // Datos guardados de otra visita: el correo se verifica igual antes de
    // crear la sala (una vez por visita). Sin correo guardado → formulario.
    if (!correoVerificadoEnSesion(fd.correo)) {
      setNuevaConsulta(null)
      if (!fd.correo || validarCorreo(fd.correo).valid !== true) {
        setProfesionalDeepLink(prof); setPicked([prof.id]); setAreasBloqueadas(areasProf.length > 0)
        setStep('form'); setFormError('Confirma tu correo para continuar.')
        return
      }
      await pedirVerificacionCorreo(fd.correo, (correoOk) =>
        startChat({ form: { ...fd, correo: correoOk || fd.correo }, picked: [prof.id], profDirecto: prof }))
      return
    }
    await startChat({ form: fd, picked: [prof.id], profDirecto: prof })
  }

  // ── Publicar "solicitud abierta" (modelo claim tipo Uber/DiDi) ──────────
  // Se usa SOLO como respaldo cuando no hay ningún profesional del área.
  // Crea la sala con status='open' (sin profesional asignado) y deja al
  // cliente en estado "esperando"; el primer profesional que la tome la
  // pasa a 'active' (lo detecta el realtime de chat_rooms más abajo).
  async function publicarSolicitud() {
    setSending(true); setFormError('')
    const hash      = localStorage.getItem('chat_cedula_hash')
    const codigoRef = localStorage.getItem('chat_codigo_ref') || null

    // Mismo tope de 5 casos abiertos que en startChat.
    const existentes = await fetchMisSalas(hash)
    if ((existentes || []).filter(r => esSalaAbierta(r.status)).length >= MAX_CASOS_ABIERTOS) {
      setFormError('Ya tienes 5 casos abiertos. Si quieres hablar con más profesionales, tienes que eliminar alguna conversación de los casos abiertos.')
      setSending(false)
      return
    }
    const { nombre, apellido, areas, descripcion, ciudad, departamento, barrio, correo, celular, genero } = form
    const ubicacionTxt = barrio ? `${ciudad} - ${barrio}, ${departamento}` : `${ciudad}, ${departamento}`

    // La sala 'open' + su mensaje de intro se crean en el servidor con
    // service-role (api/publicar-solicitud). Así el mensaje queda garantizado:
    // la RLS de chat_messages no deja al cliente anónimo escribir en una sala
    // sin profesional asignado. El profesional que la tome ve el caso completo.
    try {
      const res = await fetch('/api/solicitudes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accion: 'publicar',
          cedulaHash: hash, codigoRef,
          tipoProfesional: form.tipo_profesional || 'abogado',
          nombre, apellido, areas, descripcion,
          ubicacion: ubicacionTxt,
          correo: correo || null, celular: celular || null, genero: genero || null,
          resumen: triageResumen || '',
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.roomId) {
        setFormError(data?.error || 'No se pudo publicar la consulta. Intenta de nuevo.')
        setSending(false)
        return
      }
      // Trazabilidad al gestor también en el flujo de solicitud abierta.
      if (codigoRef) notificarGestorInicio(data.roomId)
      guardarDatosCliente(form)
      setRoomId(data.roomId); setRoomStatus('open'); setRoomArea(areas.join(', '))
      setRoomCodigo(codigoRef || ''); setPicked([])
      setStep('esperando'); setSending(false)
    } catch {
      setFormError('No se pudo publicar la consulta. Revisa tu conexión.')
      setSending(false)
    }
  }

  async function loadMessages(rid) {
    // Últimos 300 en vez del historial completo (salas largas/reabiertas).
    // Con respaldo por RPC si el select directo no ve nada (JWT ausente).
    const hash = localStorage.getItem('chat_cedula_hash')
    const data = await fetchMensajesCliente(hash, rid, 300)
    if (Array.isArray(data)) setMessages([...data].reverse())
  }

  async function sendMessage() {
    if (!input.trim() || !roomId) return
    const content = input.trim()
    // ── Bloqueo de datos de contacto (teléfono / correo) ──────────────────
    if (contieneContacto(content)) {
      setContactoWarning(true)
      return
    }
    setInput('')
    // Envío optimista: el mensaje aparece YA con ✓ (enviando) y el id viaja
    // en el insert, así la confirmación y el sondeo traen la MISMA fila.
    // Antes no se pintaba hasta el siguiente sondeo: hasta 3 s de silencio
    // después de pulsar Enviar.
    const rid = roomId
    const id = nuevoIdMensaje()
    const local = {
      id, room_id: rid, sender_type: 'client', lawyer_id: null, content,
      message_type: 'text', created_at: new Date().toISOString(),
      leido_en: null, _enviando: true, _nuevo: true,
    }
    setMessages(prev => [...prev, local])
    actividadRef.current = Date.now()
    const confirmar = (fila) => setMessages(prev => fusionarMensajes(prev, [fila]))

    if (!insertDirectoRechazado) {
      const { error } = await supabase.from('chat_messages').insert({ id, room_id: rid, sender_type:'client', lawyer_id: null, content })
      if (!error) { confirmar({ ...local, _enviando: false }); setTimeout(() => sondeoYaRef.current?.(), 900); return }
      insertDirectoRechazado = true
    }

    // Respaldo por RPC (SECURITY DEFINER): cubre el caso sin JWT de cliente.
    // La RPC genera su propio id: se cambia el local por la fila devuelta.
    const hash = localStorage.getItem('chat_cedula_hash')
    const { ok, data } = await rpcCliente('enviar_mensaje_cliente', {
      p_client_token: hash, p_room_id: rid, p_content: content,
    })
    const fila = Array.isArray(data) ? data[0] : data
    if (ok) {
      setMessages(prev => {
        const sin = prev.filter(m => m.id !== id)
        // `_key` conserva la identidad de la burbuja: el RPC devuelve la fila
        // con SU id, y sin esto React la desmontaría y volvería a animarla.
        return fila?.id ? fusionarMensajes(sin, [{ ...fila, _key: id }], { nuevos: false }) : sin
      })
      if (!fila?.id) sondeoYaRef.current?.()
      return
    }
    // Antes el texto desaparecía en silencio si el insert fallaba (red móvil,
    // sala recién cerrada). Se quita la burbuja, se restaura el texto (si no
    // escribió otra cosa) y se avisa.
    setMessages(prev => prev.filter(m => m.id !== id))
    setInput(prev => prev ? prev : content)
    setSendError('No se pudo enviar el mensaje. Revisa tu conexión e intenta de nuevo.')
  }

  // Seleccionar archivo → NO se envía; queda en espera para revisar y confirmar.
  function handleFile(e) {
    const file = e.target.files?.[0]
    if (fileRef.current) fileRef.current.value = ''
    if (file) prepararAdjunto(file)
  }

  // Deja el archivo en espera con una previsualización (miniatura si es imagen).
  function prepararAdjunto(file) {
    if (!file) return
    // Validar YA (tipo/tamaño) para no descubrir el error al pulsar Enviar.
    const invalido = validarAdjuntoChat(file)
    if (invalido) { setSendError(invalido); return }
    setSendError('')
    const esImg = /^image\//.test(file.type)
    setPendingFile(prev => {
      if (prev?.preview) URL.revokeObjectURL(prev.preview)
      return { file, preview: esImg ? URL.createObjectURL(file) : null, preparando: esImg }
    })
    // Trabajo adelantado mientras el usuario revisa: comprimir la imagen o
    // copiar el documento a memoria (ver prepararAdjuntoChat) y renovar el
    // JWT del chat. Al pulsar Enviar solo queda la subida.
    ensureChatToken(localStorage.getItem('chat_cedula_hash')).catch(() => {})
    prepararAdjuntoChat(file).then(listo => {
      setPendingFile(prev => (prev && prev.file === file) ? { ...prev, file: listo, preparando: false } : prev)
    })
  }

  function descartarAdjunto() {
    setPendingFile(prev => { if (prev?.preview) URL.revokeObjectURL(prev.preview); return null })
  }

  // Confirmar → recién ahora sube y envía el adjunto en espera.
  async function confirmarAdjunto() {
    if (!pendingFile?.file) return
    const file = pendingFile.file
    await subirArchivo(file)
    descartarAdjunto()
  }

  // Sube un archivo al chat (reutilizado por el input y por arrastrar-soltar).
  // Registra el mensaje de un adjunto ya subido. Igual que el texto: INSERT
  // directo con el JWT del cliente y, si la política lo rechaza, respaldo por
  // RPC SECURITY DEFINER (enviar_adjunto_cliente, docs/sql/registro-2026-09-17.sql).
  // Si ambos fallan, se borra el archivo del bucket (sin mensaje fantasma) y
  // el error lleva el detalle real de la BD para poder diagnosticarlo.
  //
  // Con red mala una llamada puede LLEGAR al servidor aunque el teléfono la dé
  // por fallida (el INSERT corta a los 15 s). El 2026-09-27 un PDF quedó dos
  // veces así: el INSERT llegó tarde y el respaldo por RPC lo repitió. Peor
  // aún, si el RPC "fallaba" igual se borraba el archivo y quedaba un mensaje
  // apuntando a la nada. Por eso, ante un fallo de RED (no una respuesta de la
  // BD), antes de repetir o de borrar se mira si el mensaje ya está.
  async function adjuntoYaRegistrado(path) {
    const lista = await fetchMensajesCliente(localStorage.getItem('chat_cedula_hash'), roomId, 30)
    return Array.isArray(lista) && lista.some(m => m.file_url === path)
  }

  async function registrarAdjuntoCliente(campos) {
    // Si la política ya rechazó el INSERT directo en esta sesión, no gastar
    // otra ida y vuelta en cada adjunto: ir directo al RPC.
    let insErr = null
    if (!insertDirectoRechazadoRef.current) {
      ;({ error: insErr } = await supabase.from('chat_messages').insert({
        room_id: roomId, sender_type: 'client', lawyer_id: null, ...campos,
      }))
      if (!insErr) return
      // Un Error (timeout, red caída, respuesta que no es JSON) = no se supo qué
      // pasó; un objeto de PostgREST = la política lo rechazó de verdad.
      const falloDeRed = insErr instanceof Error
      if (falloDeRed && await adjuntoYaRegistrado(campos.file_url)) return
      if (!falloDeRed) insertDirectoRechazadoRef.current = true
      console.error('[chat] insert directo del adjunto no se completó:', insErr)
    }
    const { ok, errText } = await rpcCliente('enviar_adjunto_cliente', {
      p_client_token: localStorage.getItem('chat_cedula_hash'),
      p_room_id:      roomId,
      p_content:      campos.content,
      p_file_url:     campos.file_url,
      p_file_name:    campos.file_name,
      p_file_size:    campos.file_size,
      p_message_type: campos.message_type,
      // SIEMPRE se manda p_transcripcion (null si no hay). En la BD quedaron DOS
      // versiones de la RPC (la de 7 argumentos y la nueva de 8), así que una
      // llamada con 7 era ambigua: PostgREST respondía 300 "Could not choose the
      // best candidate function" y el adjunto se descartaba. Con los 8 solo
      // encaja la nueva. El SQL pendiente borra además la versión vieja.
      p_transcripcion: campos.transcripcion || null,
    })
    if (ok) return
    // 'red' = el teléfono no vio la respuesta, pero el RPC pudo ejecutarse.
    if (errText === 'red' && await adjuntoYaRegistrado(campos.file_url)) return
    console.error('[chat] RPC enviar_adjunto_cliente falló:', errText)
    await supabase.storage.from('chat-files').remove(campos.file_url).catch(() => {})
    let detalle = insErr?.message || ''
    try { detalle = JSON.parse(errText || '{}')?.message || detalle } catch { /* texto plano */ }
    throw Object.assign(new Error(detalle || 'insert'), { fase: 'insert', detalle })
  }

  //
  // CAUSA del error anterior: la política del bucket chat-files (hardening
  // 2026-09-04) solo acepta subidas bajo `chats/…` y con sesión o con el JWT
  // del cliente. Este código subía a `<room>/<uuid>` (sin `chats/`) y el
  // helper de Storage mandaba la anon key (ignoraba el JWT del cliente) →
  // 403 en cada intento. Además subía la foto original (lenta) y guardaba una
  // URL firmada de 7 días (moría). Ahora: ruta `chats/<room>/…`, JWT del
  // cliente vigente, imagen comprimida, se guarda el PATH y, si el insert
  // falla, se borra el archivo (sin mensajes fantasma).
  async function subirArchivo(fileOriginal) {
    if (!fileOriginal || !roomId) return
    const invalido = validarAdjuntoChat(fileOriginal)
    if (invalido) { setSendError(invalido); return }
    setUploading(true); setUploadPct(0); setSendError('')
    let path = null
    try {
      const file = await prepararAdjuntoChat(fileOriginal)   // ya viene comprimida desde prepararAdjunto
      // ── Datos de contacto en el archivo (PDF/imagen): mismo bloqueo que el texto ──
      // Tarda un par de segundos, así que se avisa en vez de dejar la barra en 0 %.
      setRevisando(true)
      const revision = await revisarContactoArchivo(file, { roomId })
      setRevisando(false)
      if (revision.contiene) { setContactoWarning(true); return }
      // Si el revisor no pudo leerlo, NO se envía. Dejarlo pasar convertía
      // cualquier fallo del filtro en una vía libre para datos de contacto.
      if (!revision.revisado) { setSendError('No pudimos revisar este archivo, así que no se envió. Intenta de nuevo en un momento.'); return }
      // El bucket exige el JWT del cliente: renovarlo si expiró (se reusa si sigue vigente).
      await ensureChatToken(localStorage.getItem('chat_cedula_hash'))
      path = `chats/${roomId}/${Date.now()}_${nombreArchivoSeguro(file.name)}`
      const { error } = await subirArchivoChat({
        path, file, contentType: file.type || 'application/octet-stream', onProgress: setUploadPct,
      })
      if (error) throw Object.assign(new Error(error.message || 'upload'), { status: error.status, fase: 'upload' })

      await registrarAdjuntoCliente({
        content: file.name, file_url: path, file_name: file.name, file_size: file.size,
        message_type: 'file',
      })
      await loadMessages(roomId)
    } catch (err) {
      setSendError(describirErrorSubida(err, err?.fase || 'upload'))
    } finally {
      setUploading(false)
    }
  }

  async function fixAudioDuration(blob) {
    return new Promise(resolve => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        try { URL.revokeObjectURL(audio.src) } catch {}
        resolve(blob)
      }
      // Firefox a veces no dispara `timeupdate` tras el seek a 1e101 — sin
      // este timeout la promesa se cuelga para siempre y uploadAudio nunca
      // se ejecuta.
      const timer = setTimeout(finish, 1500)

      const audio = document.createElement('audio')
      audio.preload = 'metadata'
      audio.src = URL.createObjectURL(blob)
      audio.onloadedmetadata = () => {
        if (audio.duration === Infinity || isNaN(audio.duration)) {
          audio.currentTime = 1e101
          audio.ontimeupdate = () => {
            audio.ontimeupdate = null
            audio.currentTime = 0
            clearTimeout(timer)
            finish()
          }
        } else {
          clearTimeout(timer)
          finish()
        }
      }
      audio.onerror = () => { clearTimeout(timer); finish() }
    })
  }

  // mimeType compatible por navegador (webm/opus en Chrome, mp4 en Safari) y
  // fallback al formato por defecto si el elegido es rechazado; errores del
  // micrófono visibles en el chat (antes: alert genérico).
  async function startRecording() {
    setSendError('')
    let stream = null
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('MediaRecorder no disponible')
      stream = await navigator.mediaDevices.getUserMedia(AUDIO_CONSTRAINTS)
      const recorder = crearGrabadorAudio(stream)
      mediaRecorderRef.current = recorder; audioChunksRef.current = []
      descartarGrabacionRef.current = false
      recorder.ondataavailable = e => { if (e.data.size > 0) audioChunksRef.current.push(e.data) }
      recorder.onerror = () => setSendError('La grabación se interrumpió. Intenta de nuevo.')
      // Transcripción gratis en el navegador (Web Speech API), en paralelo a la grabación.
      const transcriptor = crearTranscriptor()
      recorder.onstop = async () => {
        stream.getTracks().forEach(t => t.stop())
        const texto = await transcriptor.stop()
        const actualType = recorder.mimeType || 'audio/webm'
        const blob = new Blob(audioChunksRef.current, { type: actualType })
        // Cancelada con el botón del micrófono: se descarta sin subir.
        if (descartarGrabacionRef.current) { descartarGrabacionRef.current = false; audioChunksRef.current = []; return }
        if (blob.size > 0) { const fixedBlob = await fixAudioDuration(blob); await uploadAudio(fixedBlob, actualType, texto, transcriptor.exigeTexto) }
        else setSendError('La nota de voz quedó vacía. Mantén la grabación al menos un segundo.')
      }
      recorder.start(100); transcriptor.start(); setRecording(true); setRecordingTime(0)
      recordingTimerRef.current = setInterval(() => setRecordingTime(t => t+1), 1000)
    } catch (err) {
      stream?.getTracks().forEach(t => t.stop())
      setSendError(describirErrorMicrofono(err))
    }
  }

  // enviar=true → el botón Enviar manda la nota; false → el micrófono la cancela.
  function stopRecording(enviar = true) {
    descartarGrabacionRef.current = !enviar
    try { mediaRecorderRef.current?.stop() } catch { /* ya detenido */ }
    clearInterval(recordingTimerRef.current)
    setRecording(false); setRecordingTime(0)
  }

  // CAUSA del fallo anterior: subía con la anon key (el bucket exige el JWT
  // del cliente desde el hardening) y los errores iban solo a la consola.
  // `transcripcion`: texto de la nota de voz cuando exista (pendiente de decidir
  // el motor de transcripción). Se revisa con contieneContacto igual que un
  // mensaje de texto y se guarda en chat_messages.transcripcion.
  async function uploadAudio(blob, mimeType = 'audio/webm', transcripcion = '', exigirTexto = false) {
    if (!roomId) return
    const texto = String(transcripcion || '').trim()
    /* Cuando el navegador SÍ transcribe, la nota se revisa como un texto y se
       bloquea igual. Cuando no puede (Android se queda el micrófono, Firefox e
       iOS no tienen el motor) la nota se envía de todos modos y queda marcada
       «sin revisar» para el profesional y el administrador: exigir la
       transcripción dejaba las notas de voz inservibles en casi todo teléfono.
       Ver `audioSinRevisar` en chatFiles.jsx. */
    // Los números dichos en palabras ("tres uno cero…") también cuentan.
    if (texto && contieneContactoHablado(texto)) { setContactoWarning(true); return }
    // En un computador con reconocimiento de voz, sin texto no hubo revisión:
    // la nota no sale (ver crearTranscriptor.exigeTexto en chatFiles).
    if (!texto && exigirTexto) { setSendError(AVISO_AUDIO_SIN_REVISAR); return }
    if (!texto) setAvisoAudio(Date.now())   // la marca de tiempo reinicia los 8 s en cada nota
    setUploading(true); setSendError('')
    let path = null
    try {
      const ext       = extAudio(mimeType)
      const cleanMime = mimeAudioLimpio(mimeType)
      path = `chats/${roomId}/audio_${Date.now()}.${ext}`
      await ensureChatToken(localStorage.getItem('chat_cedula_hash'))
      // Misma subida que los adjuntos: reintenta si la señal se corta.
      const { error } = await subirArchivoChat({ path, file: blob, contentType: cleanMime })
      if (error) throw Object.assign(new Error(error.message || 'upload'), { status: error.status, fase: 'upload' })
      // Guardamos el path (no el signed URL) para que el audio NO expire.
      // AudioPlayer firma on-demand al reproducir.
      await registrarAdjuntoCliente({
        content:'Mensaje de voz', file_url: path,
        file_name:`voz_${Date.now()}.${ext}`, file_size: blob.size, message_type:'audio',
        ...(texto ? { transcripcion: texto } : {}),
      })
      await loadMessages(roomId)
    } catch (err) {
      setSendError(describirErrorSubida(err, err?.fase || 'upload').replace('el archivo', 'la nota de voz'))
    } finally { setUploading(false) }
  }

  const allLawyers = [...(lawyers.cercanos||[]), ...(lawyers.porArea||[])]

  // ── JSX compartido para lista de abogados (reutilizado en lawyers y choose_another) ──
  function LawyerList({ onStart, startLabel }) {
    return (
      <>
        {loadingL ? <p className={styles.loadingText}>Buscando abogados disponibles…</p>
          : allLawyers.length === 0 ? (
            <div className={styles.emptyLawyers}>
              <div className={styles.openCard}>
                <span className={styles.openBadge}>Sin profesional disponible</span>
                <p className={styles.openTitle}>
                  No hay un {form.tipo_profesional === 'contador' ? 'contador' : 'abogado'} de esta {form.tipo_profesional === 'contador' ? 'especialidad' : 'área'} disponible ahora mismo.
                </p>
                <p className={styles.openText}>
                  Publica tu consulta y te atenderá el <b>primer profesional disponible</b> que la tome — como pedir un servicio. Entrarás al chat automáticamente apenas alguien la acepte.
                </p>
                <button className={styles.btnPublicar} onClick={publicarSolicitud} disabled={sending}>
                  {sending ? 'Publicando…' : 'Publicar mi consulta'}
                </button>
                <button className={styles.btnBack} onClick={resetToStart} style={{ paddingTop: 14, paddingBottom: 0 }}>Volver al inicio</button>
              </div>
            </div>
          ) : (
            <>
              {lawyers.cercanos.length > 0 && (
                <>
                  <div className={styles.sectionLabel}>
                    <span className={styles.sectionLabelDot}/>
                    {form.tipo_profesional === 'contador' ? 'Contadores cerca de ti' : 'Abogados cerca de ti'} — {form.ciudad}, {form.departamento}
                  </div>
                  <div className={styles.lawyersList}>
                    {lawyers.cercanos.map(l => {
                      const sel = picked.includes(l.id)
                      const nombre = `${l.nombre||''} ${l.apellido||''}`.trim()
                      return (
                        <div key={l.id} className={`${sel ? styles.lawyerCardSelected : styles.lawyerCard} aap-card-lawyer`} data-selected={sel ? 'true' : 'false'} onClick={() => toggleLawyer(l.id)}>
                          <img className={styles.lawyerAvatar} src={l.foto_url || `https://ui-avatars.com/api/?name=${encodeURIComponent(nombre)}&background=1a1a1a&color=c9a84c`} alt={nombre} width="48" height="48" loading="lazy" decoding="async" />
                          <div className={styles.lawyerInfo}>
                            <p className={sel ? styles.lawyerNameSelected : styles.lawyerName}>{nombre}</p>
                            <p className={styles.lawyerArea}>{l.area_derecho}</p>
                            {l.ciudad && <p className={styles.lawyerCity}>{l.ciudad}{l.departamento ? `, ${l.departamento}` : ''}</p>}
                          </div>
                          <div className={sel ? styles.checkCircleSelected : styles.checkCircle}>{sel && <span className={styles.checkMark}>✓</span>}</div>
                        </div>
                      )
                    })}
                  </div>
                </>
              )}
              {lawyers.porArea.length > 0 && (
                <>
                  <div className={styles.sectionLabel} style={{ marginTop: lawyers.cercanos.length > 0 ? 32 : 0 }}>
                    <span className={styles.sectionLabelDot}/>
                    {form.tipo_profesional === 'contador' ? 'Contadores por especialidad' : 'Abogados por área'} — resto del país
                  </div>
                  <div className={styles.lawyersList}>
                    {lawyers.porArea.map(l => {
                      const sel = picked.includes(l.id)
                      const nombre = `${l.nombre||''} ${l.apellido||''}`.trim()
                      return (
                        <div key={l.id} className={`${sel ? styles.lawyerCardSelected : styles.lawyerCard} aap-card-lawyer`} data-selected={sel ? 'true' : 'false'} onClick={() => toggleLawyer(l.id)}>
                          <img className={styles.lawyerAvatar} src={l.foto_url || `https://ui-avatars.com/api/?name=${encodeURIComponent(nombre)}&background=1a1a1a&color=c9a84c`} alt={nombre} width="48" height="48" loading="lazy" decoding="async" />
                          <div className={styles.lawyerInfo}>
                            <p className={sel ? styles.lawyerNameSelected : styles.lawyerName}>{nombre}</p>
                            <p className={styles.lawyerArea}>{l.area_derecho}</p>
                            {l.ciudad && <p className={styles.lawyerCity}>{l.ciudad}{l.departamento ? `, ${l.departamento}` : ''}</p>}
                          </div>
                          <div className={sel ? styles.checkCircleSelected : styles.checkCircle}>{sel && <span className={styles.checkMark}>✓</span>}</div>
                        </div>
                      )
                    })}
                  </div>
                </>
              )}
            </>
          )
        }
        {picked.length > 0 && (
          <button className={styles.btnGold} style={{ marginTop:24 }} onClick={onStart} disabled={sending}>
            {sending
              ? 'Iniciando chat…'
              : startLabel || `Iniciar chat con el ${form.tipo_profesional === 'contador' ? 'contador' : 'abogado'}`}
          </button>
        )}
      </>
    )
  }

  // Nombre del profesional para el header del chat: si ya lo tomó alguien
  // (activo) usamos ese; si el cliente lo eligió (deep-link) o lo sugirió la IA,
  // lo mostramos ya desde "Esperando profesional" para que el header diga a
  // quién le está escribiendo. Profesión = abogado/contador.
  // `docsInfo.profesional` va antes que el deep-link y la IA porque lo resuelve
  // el servidor desde la asignación real de la sala: si hubo reasignación, es
  // el nombre correcto. Además cubre al cliente que eligió de la lista manual,
  // que antes veía el encabezado sin nombre mientras esperaba.
  const profNombreHeader =
    (roomStatus === 'active' && profesionalNombre)
      ? profesionalNombre
      : docsInfo?.ok && docsInfo.profesional
        ? docsInfo.profesional
        : profesionalDeepLink
          ? `${profesionalDeepLink.nombre || ''} ${profesionalDeepLink.apellido || ''}`.trim()
          : profesionalIA
            ? `${profesionalIA.nombre || ''} ${profesionalIA.apellido || ''}`.trim()
            : ''
  const profProfesionHeader = form.tipo_profesional === 'contador' ? 'Contador' : 'Abogado'

  return (
    <section className={styles.section} id="chat">
      <style>{AAP_CARD_STYLES}</style>

      <div className={styles.header}>
        <h2 className={styles.title}>Consulta <span className={styles.titleGold}>Privada</span></h2>
        <p className={styles.subtitle}>
          Describe tu situación y conecta con profesionales verificados de forma rápida y segura.
        </p>
      </div>

      {/* ── Layout 3 columnas ── */}
      {(step === 'cedula' || step === 'chat') && (
        <div className={styles.floatingLayout}>
          <SideCards cards={CARDS_LEFT} side="left" />

          <div className={styles.centerContent} id="consulta-form" style={{ scrollMarginTop: '90px' }}>
            {step === 'cedula' && (
              <StepCedula onNew={handleNew} onCasos={abrirMisCasos} />
            )}

            {step === 'chat' && (
              <div className={styles.chatWrap} ref={chatWrapRef}>

                <div className={styles.chatHeader}>
                  <div className={styles.chatHeadRow}>
                    {/* Volver a la lista de casos (multi-chat) sin perder nada.
                        Solo la flecha, igual que en el panel del profesional: la
                        pastilla dorada con rótulo competía con el título por la
                        mirada, y el destino ya lo dice el `aria-label`. */}
                    {misCasos.length > 0 && (
                      <button
                        type="button"
                        onClick={volverAMisCasos}
                        aria-label="Volver a mis casos"
                        title="Volver a mis casos"
                        className={styles.chatBackBtn}
                      >
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                          <path d="M15 18l-6-6 6-6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/>
                        </svg>
                      </button>
                    )}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      {/* Título = "Consulta con <profesional>" (a quién le hablas),
                          o solo "Consulta" si aún no hay uno elegido. Una línea. */}
                      {/* En mayúsculas el texto ensancha y un nombre largo recorta
                          antes; el `title` deja leerlo entero al pasar el cursor. */}
                      <p className={styles.chatTitle}
                        title={profNombreHeader ? `Consulta con ${profNombreHeader}` : 'Consulta'}>
                        {profNombreHeader ? `Consulta con ${profNombreHeader}` : 'Consulta'}
                      </p>
                      {/* Estado compacto: punto + profesión + estado + área (1 línea).
                          Con la consulta activa, el estado es la PRESENCIA real
                          del profesional (late cada 30 s mientras tiene este chat
                          a la vista): Conectado / Ausente · hace X min. */}
                      <p className={styles.chatStatus}>
                        {roomStatus === 'active' && presenciaPro.disponible ? (
                          <span className={styles.chatStatusEstado}>
                            {profProfesionHeader} · <Presencia {...presenciaPro} />
                          </span>
                        ) : (
                          <>
                            <span
                              aria-hidden="true"
                              className={styles.chatStatusDot}
                              style={{ background: roomStatus === 'active' ? '#43c465' : roomStatus === 'waiting' ? '#e0b53c' : 'rgba(253,246,227,0.4)' }}
                            />
                            <span className={styles.chatStatusEstado}>
                              {profProfesionHeader} · {roomStatus === 'waiting' ? 'Esperando profesional'
                                : roomStatus === 'active' ? 'En línea'
                                : 'Finalizada'}
                            </span>
                          </>
                        )}
                        {(roomArea || form.areas.join(', ')) && (
                          <span className={styles.chatStatusArea}> · {roomArea || form.areas.join(', ')}</span>
                        )}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Valores orientativos (debajo del encabezado). Colapsable en
                    móvil para no saturar la vista del chat. Dice el rango de
                    la consulta (el aviso de cobro del hilo se va con el scroll
                    y este queda a mano en la cabecera). */}
                <details className={styles.chatAviso}>
                  <summary className={styles.chatAvisoSummary}>
                    <strong style={{ color:'#6d3c1b' }}>Valores orientativos</strong>
                    <span className={styles.chatAvisoChevron} aria-hidden="true">
                      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
                    </span>
                  </summary>
                  <p className={styles.chatAvisoTexto}>
                    <strong style={{ color:'#6d3c1b' }}>{AVISO_COSTO_ANTES.cifra} {AVISO_COSTO_ANTES.sufijo}.</strong>{' '}
                    {AVISO_COSTO_ANTES.texto} Ver{' '}
                    <EnlaceLegal doc="terminos" style={{ color:'#6d3c1b', fontWeight:700 }}>términos de uso</EnlaceLegal>.
                  </p>
                </details>

                {/* ── Confianza: documentos del profesional (solo-ver) + cédula.
                    Desplegable para no saturar la cabecera del chat. ── */}
                {/* Si la carga falla, la sección NO se esconde: se muestra con el
                    motivo y un botón de reintentar. Desaparecer sin decir nada
                    dejaba al cliente creyendo que el profesional no tiene
                    papeles. La única ausencia legítima es que todavía no haya
                    nadie asignado (consulta publicada). */}
                {docsFallo && docsFallo !== 'sin_profesional' && !docsInfo?.ok && (
                  <div className={styles.confianzaWrap} style={{ padding: '10px 12px' }}>
                    <p style={{ margin: 0, fontSize: '0.8rem', color: '#6d3c1b' }}>
                      {docsFallo === 'api_no_disponible'
                        ? 'Los documentos del profesional no se pueden cargar aquí: las funciones del servidor no están activas en este entorno. '
                        : 'No se pudieron cargar los documentos del profesional. '}
                      <button type="button" onClick={() => cargarDocsProfesional(true)}
                        style={{ background: 'none', border: 'none', padding: 0, color: '#6d3c1b',
                                 fontWeight: 700, textDecoration: 'underline', cursor: 'pointer', font: 'inherit' }}>
                        Reintentar
                      </button>
                    </p>
                  </div>
                )}

                {docsInfo?.ok &&
                  (docsInfo.docs?.tarjeta || docsInfo.docs?.certBancario || docsInfo.docs?.certDisciplinario || docsInfo.cedula) && (
                  <details className={styles.confianzaWrap}>
                    <summary className={styles.confianzaSummary}>
                      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="#2f855a" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
                        <path d="M9 12l2 2 4-4" /><path d="M12 3l7 4v5c0 4.5-3 7-7 8-4-1-7-3.5-7-8V7z" />
                      </svg>
                      <strong>Profesional verificado</strong>
                      <span className={styles.chatAvisoChevron} aria-hidden="true">
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
                      </span>
                    </summary>
                    <div className={styles.confianzaBody}>
                      {[
                        docsInfo.docs?.tarjeta          && { key: 'tarjeta',          label: 'Tarjeta profesional' },
                        docsInfo.docs?.certBancario     && { key: 'certBancario',     label: 'Cuenta bancaria certificada' },
                        docsInfo.docs?.certDisciplinario && { key: 'certDisciplinario', label: 'Certificado disciplinario' },
                      ].filter(Boolean).map(d => (
                        <button key={d.key} type="button" className={styles.confianzaChip}
                          onClick={() => abrirDoc(d.key, d.label)} title={`Ver ${d.label}`}
                          disabled={!!docCargando}>
                          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, color: '#8a6a28' }}>
                            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" /><circle cx="12" cy="12" r="3" />
                          </svg>
                          <span>{docCargando === d.key ? 'Abriendo…' : d.label}</span>
                        </button>
                      ))}
                      {docsInfo.cedula && (
                        <span className={styles.confianzaCedula}>
                          C.C. {formatCedula(docsInfo.cedula)}
                        </span>
                      )}
                    </div>
                  </details>
                )}

                {/* Cobro de la asesoría (manual, directo al profesional) */}
                <CobroClienteCard
                  roomId={roomId}
                  clientToken={localStorage.getItem('chat_cedula_hash')}
                  /* El mismo nombre de la cabecera del chat (lo resuelve el
                     servidor desde la asignación real). `profesionalNombre` a
                     secas solo existe con la sala en 'active': con una firma
                     el recibo salía con "Profesional —". */
                  profesionalNombre={profNombreHeader || profesionalNombre}
                  profesionalCedula={docsInfo?.ok ? docsInfo.cedula : null}
                  dirigidaA={(/\*\*Consulta dirigida a:\*\*\s*([^\n]+)/.exec(
                    messages.find(m => (m.content || '').includes('**Consulta dirigida a:**'))?.content || ''
                  ) || [])[1] || ''}
                  area={roomArea}
                  onVerCertificado={docsInfo?.docs?.certBancario
                    ? () => abrirDoc('certBancario', 'Cuenta bancaria certificada')
                    : null}
                />

                <div
                  className={styles.chatMessages}
                  ref={messagesRef}
                  onDragOver={(e) => { e.preventDefault(); if (!dragging) setDragging(true) }}
                  onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false) }}
                  onDrop={(e) => {
                    e.preventDefault(); setDragging(false)
                    const f = e.dataTransfer?.files?.[0]
                    if (f) prepararAdjunto(f)   // a revisión, no se envía solo
                  }}
                >
                  {dragging && (
                    <div className={styles.dropOverlay} aria-hidden="true">
                      <div className={styles.dropInner}>
                        <IconPaperclip size={26} />
                        <span>Suelta el archivo para enviarlo</span>
                      </div>
                    </div>
                  )}
                  {messages.length === 0 && (
                    <div className={styles.chatEmpty}>
                      <p className={styles.chatEmptyText}>Puedes presentar tu consulta.</p>
                      <p className={styles.chatEmptyHint}>Un abogado se unirá en breve.</p>
                    </div>
                  )}
                  {/* Aviso destacado: toda consulta tiene cobro, con el mismo
                      rango para abogado y contador. */}
                  <div className={styles.avisoCobro} role="note">
                    <IconCobro />
                    <span>
                      <strong>{AVISO_COBRO_CLIENTE.titulo}</strong>{' '}
                      {AVISO_COBRO_CLIENTE.texto}
                    </span>
                  </div>
                  {messages.map(msg => {
                    // El aviso ya se muestra arriba: se oculta si alguna sala
                    // lo tiene guardado como mensaje de sistema.
                    if (msg.message_type === 'system' && msg.content === AVISO_COBRO_LEGADO) return null
                    const mine = msg.sender_type === 'client'
                    // Fichas de contacto: mensaje de sistema con las dos
                    // tarjetas, insertado al confirmarse el pago.
                    if (msg.message_type === 'system') {
                      const fichas = parseFichas(msg.content)
                      if (fichas) return <FichasContacto key={msg.id} data={fichas} />
                    }
                    // Mensajes de sistema (cierres de sala, notas, etc.) se
                    // pintan como notificación centrada, no como burbuja.
                    if (msg.message_type === 'system') {
                      return (
                        <div key={msg.id} className={styles.systemMsg}>
                          <span>{msg.content}</span>
                          <span className={styles.systemMsgTime}>
                            {new Date(msg.created_at).toLocaleTimeString('es-CO', { hour:'2-digit', minute:'2-digit' })}
                          </span>
                        </div>
                      )
                    }
                    // Documento para firmar (enviado por el profesional). No es una
                    // burbuja más: es una tarjeta con UNA acción. Con `titulo` es el
                    // contrato de prestación de servicios (ya verificado contra la
                    // plantilla). Si ya se firmó, lo dice y retira el botón.
                    const firma = msg.message_type === 'firma' ? parseFirma(msg.content) : null
                    if (firma) {
                      const firmado = firmasEstado[firma.solicitudId] === 'firmado' || firmadasLocal.has(firma.solicitudId)
                      const esContrato = !!firma.titulo
                      return (
                        <div key={msg.id} className={`${styles.msgRowOther}${msg._nuevo ? ' aapMsgIn' : ''}`}>
                          <div className={`${styles.firmaCard} ${firmado ? styles.firmaCardOk : ''}`}>
                            <div className={styles.firmaCardHead}>
                              <span className={styles.firmaCardIcono} aria-hidden="true">
                                {firmado ? (
                                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M20 6 9 17l-5-5" />
                                  </svg>
                                ) : <IconFirma size={18} />}
                              </span>
                              <div className={styles.firmaCardTexto}>
                                <strong>
                                  {firmado
                                    ? (esContrato ? 'Contrato firmado' : 'Documento firmado')
                                    : (esContrato ? firma.titulo : 'Documento para firmar')}
                                </strong>
                                <span>
                                  {firmado
                                    ? 'Tu firma quedó registrada. Tu profesional ya puede verlo.'
                                    : esContrato
                                      ? 'Léelo y fírmalo aquí mismo antes de iniciar el servicio.'
                                      : 'Tu profesional te pide firmarlo. Léelo y fírmalo aquí mismo.'}
                                </span>
                              </div>
                            </div>
                            {!firmado && (
                              <>
                                <button type="button" className={styles.firmaCardBtn} onClick={() => setFirmaCliente(firma)}>
                                  <IconFirma size={15} />
                                  {esContrato ? 'Leer y firmar el contrato' : 'Leer y firmar'}
                                </button>
                                <p className={styles.firmaCardNota}>Sin costo · Firma electrónica, Ley 527 de 1999</p>
                              </>
                            )}
                            <p className={styles.firmaCardMeta}>
                              {profProfesionHeader} · {new Date(msg.created_at).toLocaleTimeString('es-CO', { hour:'2-digit', minute:'2-digit' })}
                            </p>
                          </div>
                        </div>
                      )
                    }
                    // Confirmación de firma (el cliente ya firmó).
                    if (msg.message_type === 'firma_ok' && parseFirmaOk(msg.content)) {
                      return (
                        <div key={msg.id} className={styles.msgRowMine}>
                          <div className={styles.msgBubbleMine}>
                            <p className={styles.msgText}>✅ <strong>Firmaste el documento</strong></p>
                            <p className={styles.msgMetaMine}>
                              {new Date(msg.created_at).toLocaleTimeString('es-CO', { hour:'2-digit', minute:'2-digit' })}
                              <Visto leidoEn={msg.leido_en} />
                            </p>
                          </div>
                        </div>
                      )
                    }
                    const isAudio = msg.message_type === 'audio' && msg.file_url
                    const isImageMsg = !isAudio && !!msg.file_url && isImage(msg.file_name)
                    return (
                      <div key={msg._key || msg.id} className={`${mine ? styles.msgRowMine : styles.msgRowOther}${msg._nuevo ? ' aapMsgIn' : ''}`}>
                        <div className={`${mine ? styles.msgBubbleMine : styles.msgBubbleOther} ${isAudio ? styles.msgBubbleAudio : ''} ${isImageMsg ? styles.msgBubbleImg : ''}`}>
                          {isAudio ? (
                            // Color por rol: cliente (mine) → player dorado (theme dark);
                            // profesional → player navy (theme light).
                            <AudioPlayer src={msg.file_url} mine={true} theme={mine ? 'dark' : 'light'} />
                          ) : msg.file_url ? (
                            isImageMsg ? (
                              <ChatImage
                                src={msg.file_url}
                                alt={msg.file_name || 'imagen'}
                                btnClassName={styles.imgBtn}
                                imgClassName={styles.imgPreview}
                                onOpen={setLightbox}
                              />
                            ) : (
                              <div className={styles.fileRow}>
                                <button
                                  className={styles.fileBtn}
                                  onClick={() => setVerArchivo({ url: msg.file_url, nombre: msg.file_name || 'archivo' })}
                                  title={`Abrir ${msg.file_name || 'archivo'}`}
                                >
                                  <IconPaperclip size={16} />
                                  <span className={styles.fileName}>{msg.file_name}</span>
                                  <span className={styles.fileSize}>{formatSize(msg.file_size)}</span>
                                </button>
                                {/* Descarga con el nombre original (URL firmada fresca).
                                    El cliente no depende de puede_descargar_archivos. */}
                                <button
                                  type="button"
                                  className={styles.downloadBtn}
                                  disabled={descargando === msg.id}
                                  aria-label={`Descargar ${msg.file_name || 'archivo'}`}
                                  title="Descargar"
                                  onClick={async () => {
                                    setDescargando(msg.id)
                                    try {
                                      const ok = await downloadChatFile(msg.file_url, msg.file_name)
                                      if (!ok) setSendError('No se pudo descargar el archivo. Intenta de nuevo.')
                                    } finally { setDescargando(null) }
                                  }}
                                >
                                  <IconDownload size={15} />
                                  <span>{descargando === msg.id ? '…' : 'Descargar'}</span>
                                </button>
                              </div>
                            )
                          ) : (
                            <p className={styles.msgText}>{renderMensaje(msg.content)}</p>
                          )}
                          <p className={mine ? styles.msgMetaMine : styles.msgMetaOther}>
                            {mine ? (localStorage.getItem('chat_nombre') || 'Tú') : 'Abogado'} · {new Date(msg.created_at).toLocaleTimeString('es-CO', { hour:'2-digit', minute:'2-digit' })}
                            {mine && <Visto leidoEn={msg.leido_en} enviando={msg._enviando} />}
                          </p>
                        </div>
                      </div>
                    )
                  })}
                </div>

                {firmaCliente && (
                  <Suspense fallback={null}>
                    <FirmaClienteChat
                      firma={firmaCliente}
                      roomId={roomId}
                      onClose={() => setFirmaCliente(null)}
                      onDone={(solicitudId) => {
                        setFirmaCliente(null)
                        if (solicitudId) setFirmadasLocal(prev => new Set(prev).add(solicitudId))
                        sondeoYaRef.current?.()
                      }}
                    />
                  </Suspense>
                )}

                {/* Adjunto en espera: previsualizar → confirmar / descartar */}
                {pendingFile && (
                  <div className={styles.adjuntoPreview}>
                    {/* La miniatura abre el archivo en el visor, con zoom: "revisa antes de
                      enviar" de verdad, también si es un PDF. */}
                  <MiniaturaAdjunto file={pendingFile.file} preview={pendingFile.preview} />
                    <div className={styles.adjuntoInfo}>
                      <span className={styles.adjuntoNombre}>{pendingFile.file.name}</span>
                      <span className={styles.adjuntoPeso}>
                        {revisando
                          ? 'Revisando el archivo…'
                          : uploading
                            ? `Subiendo… ${uploadPct}%`
                            : pendingFile.preparando
                              ? 'Optimizando imagen…'
                              : `${formatSize(pendingFile.file.size)} · revisa antes de enviar`}
                      </span>
                      {uploading && !revisando && (
                        <span className={styles.adjuntoBar} role="progressbar" aria-valuenow={uploadPct} aria-valuemin={0} aria-valuemax={100}>
                          <span className={styles.adjuntoBarFill} style={{ width: `${uploadPct}%` }} />
                        </span>
                      )}
                    </div>
                    <button type="button" className={styles.adjuntoDescartar} onClick={descartarAdjunto} disabled={uploading}>
                      Descartar
                    </button>
                    <button type="button" className={styles.adjuntoEnviar} onClick={confirmarAdjunto} disabled={uploading}>
                      {uploading ? 'Subiendo…' : 'Enviar'}
                    </button>
                  </div>
                )}

                <div className={styles.chatInputBar}>
                  <button className={styles.attachBtn} onClick={() => fileRef.current?.click()}
                    disabled={uploading} title="Adjuntar archivo"><IconPaperclip size={15} /></button>
                  <input ref={fileRef} type="file"
                    /* Con solo extensiones, el selector de Android oculta los
                       Word; se añaden los MIME para que aparezcan. */
                    /* Cualquier tipo: un expediente puede traer un .zip de anexos, un
                       .csv, un audio o un plano. El límite real es el tamaño. */
                    accept={CHAT_FILE_ACCEPT}
                    onChange={handleFile} style={{ display:'none' }} />
                  {/* Grabando: el micrófono pasa a "cancelar" y la nota se manda con Enviar */}
                  <button className={recording ? styles.recordingBtn : styles.attachBtn}
                    onClick={() => recording ? stopRecording(false) : startRecording()} disabled={uploading}
                    aria-label={recording ? 'Cancelar grabación' : 'Grabar mensaje de voz'}
                    title={recording ? 'Cancelar grabación' : 'Grabar mensaje de voz'}>
                    {recording ? <><span className={styles.recordDot}/>{recordingTime}s ✕</> : <IconMic size={15} />}
                  </button>
                  <input className={styles.chatInput} value={input}
                    onChange={e => setInput(e.target.value)}
                    onKeyDown={e => e.key==='Enter' && !e.shiftKey && (e.preventDefault(), sendMessage())}
                    disabled={recording}
                    placeholder={recording ? 'Grabando… pulsa Enviar para mandar la nota' : 'Escribe un mensaje…'} />
                  <button className={styles.sendBtn}
                    onClick={() => recording ? stopRecording(true) : sendMessage()}
                    disabled={recording ? uploading : !input.trim()}
                    aria-label={recording ? 'Enviar nota de voz' : 'Enviar mensaje'}>
                    <span className={styles.sendBtnText}>Enviar</span>
                    <svg className={styles.sendBtnIcon} viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M22 2 11 13" /><path d="M22 2 15 22l-4-9-9-4 20-7z" />
                    </svg>
                  </button>
                </div>

                {sendError && (
                  <div role="alert" onClick={() => setSendError('')}
                    style={{ margin:'6px 0 0', padding:'8px 12px', borderRadius:8, background:'#fee2e2', color:'#991b1b', fontSize:13, cursor:'pointer' }}>
                    {sendError}
                  </div>
                )}

                {avisoAudio && (
                  <div role="status" onClick={() => setAvisoAudio(false)}
                    style={{ margin:'6px 0 0', padding:'8px 12px', borderRadius:8, background:'#fdf6e3', color:'#6b4e16', fontSize:13, cursor:'pointer' }}>
                    Tu nota de voz se envió. Este navegador no pudo transcribirla, así que queda
                    marcada como <b>sin revisar</b> para el profesional. Recuerda que compartir
                    teléfonos, correos o direcciones por el chat incumple los términos.
                  </div>
                )}

                {/* ── Modal: datos de contacto bloqueados ── */}
                {contactoWarning && (
                  <div
                    className={styles.modalOverlay}
                    onClick={() => setContactoWarning(false)}
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="modalContactoTitleCliente"
                  >
                    <div className={styles.modalCard} onClick={e => e.stopPropagation()}>
                      <div className={styles.modalIconRed}>
                        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                          <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.8"/>
                          <path d="M5.6 5.6 18.4 18.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
                        </svg>
                      </div>
                      <h3 id="modalContactoTitleCliente" className={styles.modalTitle}>No puedes compartir datos de contacto</h3>
                      <p className={styles.modalText}>
                        Por seguridad, no está permitido enviar números de teléfono ni
                        correos electrónicos dentro del chat. Continúa la conversación sin
                        compartir datos de contacto.
                      </p>
                      <div className={styles.modalActions}>
                        <button className={styles.modalBtn} onClick={() => setContactoWarning(false)}>
                          Entendido
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <SideCards cards={CARDS_RIGHT} side="right" />
        </div>
      )}

      {/* ── Mis casos abiertos (multi-chat, máx 5) ─────────────────────────
          El cliente puede tener varias consultas a la vez. Desde aquí abre,
          elimina o inicia una nueva (si tiene cupo). */}
      {step === 'casos' && (
        <div className={styles.floatingLayout}>
          <SideCards cards={CARDS_LEFT} side="left" />
          <div className={styles.centerContent} id="consulta-form" style={{ scrollMarginTop: '90px' }}>
            <div className={`${styles.card} aap-card-casos`} style={{ boxSizing:'border-box' }}>
              <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:10, flexWrap:'wrap', marginBottom:2 }}>
                <p className={styles.cedulaTitle} style={{ marginBottom:0 }}>Tus casos abiertos</p>
                <div style={{ display:'flex', alignItems:'center', gap:10 }}>
                  <span style={{
                    fontSize:'0.74rem', fontWeight:700, padding:'3px 10px', borderRadius:999,
                    background: misCasos.length >= MAX_CASOS_ABIERTOS ? 'rgba(163,58,42,0.12)' : 'rgba(201,168,76,0.16)',
                    color: misCasos.length >= MAX_CASOS_ABIERTOS ? '#a33a2a' : '#8a6a28',
                  }}>
                    {misCasos.length}/{MAX_CASOS_ABIERTOS}
                  </span>
                  {/* Salir: arriba a la derecha, como acción secundaria clara */}
                  <button type="button" onClick={resetToStart}
                    aria-label="Salir de mis casos"
                    style={{
                      border:'1px solid rgba(109,60,27,0.3)', background:'#fff',
                      color:'#6d3c1b', borderRadius:999, padding:'6px 14px',
                      fontSize:'0.74rem', fontWeight:700, cursor:'pointer',
                    }}>
                    Salir ✕
                  </button>
                </div>
              </div>
              <p className={styles.cedulaHint} style={{ marginBottom:14 }}>
                Retoma una conversación o inicia una nueva con otro profesional.
              </p>

              {casosLoading && <p style={{ color:'rgba(109,60,27,0.6)', fontSize:'0.85rem' }}>Cargando tus casos…</p>}

              {!casosLoading && misCasos.length === 0 && (
                <p style={{ color:'rgba(109,60,27,0.6)', fontSize:'0.85rem' }}>
                  No tienes casos abiertos. Inicia una nueva consulta cuando quieras.
                </p>
              )}

              <div style={{ display:'grid', gap:10, minWidth:0 }}>
                {misCasos.map(c => {
                  const nombreProf = c.prof_nombre || 'Esperando profesional'
                  const fecha = c.last_msg_at || c.created_at
                  return (
                    <div key={c.id} style={{
                      display:'flex', alignItems:'center', gap:10, flexWrap:'wrap',
                      width:'100%', boxSizing:'border-box', minWidth:0, overflow:'hidden',
                      padding:'12px 14px', borderRadius:14,
                      border:'1px solid rgba(109,60,27,0.15)', background:'rgba(255,255,255,0.6)',
                    }}>
                      <div aria-hidden="true" style={{
                        width:44, height:44, borderRadius:'50%', flexShrink:0,
                        background: c.prof_foto
                          ? `center / cover no-repeat url(${c.prof_foto})`
                          : 'rgba(201,168,76,0.18)',
                        display:'flex', alignItems:'center', justifyContent:'center',
                        color:'#8a6a28', fontWeight:700,
                      }}>
                        {!c.prof_foto && (c.prof_nombre ? c.prof_nombre[0] : '…')}
                      </div>
                      <div style={{ minWidth:0, flex:'1 1 140px' }}>
                        <p style={{ margin:0, fontWeight:700, color:'#6d3c1b', fontSize:'0.9rem', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                          {nombreProf}
                          <span style={{
                            marginLeft:8, fontSize:'0.64rem', fontWeight:700, letterSpacing:'0.04em',
                            padding:'2px 8px', borderRadius:999, verticalAlign:'middle',
                            background: c.status === 'active' ? 'rgba(47,133,90,0.14)' : 'rgba(201,168,76,0.18)',
                            color: c.status === 'active' ? '#2f855a' : '#8a6a28',
                          }}>
                            {c.status === 'active' ? 'Activo' : c.status === 'open' ? 'Publicada' : 'En espera'}
                          </span>
                        </p>
                        <p style={{ margin:'3px 0 0', fontSize:'0.74rem', color:'rgba(109,60,27,0.6)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                          {c.area_derecho || 'Consulta'}
                          {fecha && ` · ${new Date(fecha).toLocaleDateString('es-CO', { day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' })}`}
                        </p>
                      </div>
                      {/* flex-grow + justify-end: en pantallas angostas los botones
                          bajan a su propia línea alineados a la derecha (no se
                          salen del recuadro). */}
                      <div style={{ display:'flex', gap:6, flex:'1 0 150px', justifyContent:'flex-end', minWidth:0 }}>
                        <button type="button" className={styles.btnGold}
                          style={{ padding:'8px 14px', fontSize:'0.78rem' }}
                          onClick={() => handleResume(c)}>
                          Abrir
                        </button>
                        <button type="button"
                          onClick={() => setCasoEliminando(c)}
                          aria-label={`Eliminar conversación con ${nombreProf}`}
                          title="Eliminar conversación"
                          style={{
                            border:'1px solid rgba(163,58,42,0.35)', background:'none', color:'#a33a2a',
                            borderRadius:10, padding:'8px 10px', cursor:'pointer', fontSize:'0.78rem', fontWeight:600,
                          }}>
                          Eliminar
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>

              {misCasos.length >= MAX_CASOS_ABIERTOS ? (
                <p style={{
                  marginTop:14, padding:'10px 14px', borderRadius:12,
                  background:'rgba(163,58,42,0.08)', border:'1px solid rgba(163,58,42,0.25)',
                  color:'#8f2f22', fontSize:'0.8rem', lineHeight:1.5,
                }}>
                  Si quieres hablar con más profesionales, tienes que eliminar alguna
                  conversación de los casos abiertos.
                </p>
              ) : (
                <button className={styles.btnGold} style={{ marginTop:16, width:'100%' }}
                  onClick={() => {
                    setProfesionalDeepLink(null); setDesdeIA(false); setProfesionalIA(null)
                    setTriageResumen(''); setCostoIA(''); setSolicitudAbierta(false)
                    setAreasBloqueadas(false); setPicked([])
                    setStep('metodo')
                  }}>
                  + Nueva consulta
                </button>
              )}
            </div>
          </div>
          <SideCards cards={CARDS_RIGHT} side="right" />
        </div>
      )}

      {/* Confirmación: eliminar (cerrar) una conversación para liberar cupo */}
      {casoEliminando && (
        <div className={styles.contactoOverlay} role="dialog" aria-modal="true"
          onClick={e => { if (e.target === e.currentTarget && !eliminandoBusy) setCasoEliminando(null) }}
          style={{ position:'fixed', inset:0, zIndex:1000, display:'flex', alignItems:'center', justifyContent:'center', background:'rgba(30,20,10,0.55)', padding:16 }}>
          <div style={{ background:'#fffef7', borderRadius:18, padding:'24px 22px', maxWidth:400, width:'100%', boxShadow:'0 18px 50px rgba(0,0,0,0.3)', textAlign:'center' }}>
            <h4 style={{ margin:'0 0 8px', color:'#6d3c1b', fontSize:'1.02rem' }}>Eliminar conversación</h4>
            <p style={{ margin:'0 0 18px', fontSize:'0.85rem', lineHeight:1.55, color:'#634f3d' }}>
              Se cerrará tu conversación
              {casoEliminando.prof_nombre ? <> con <strong>{casoEliminando.prof_nombre}</strong></> : null} y
              liberarás un cupo. El profesional conservará el historial. ¿Deseas continuar?
            </p>
            <div style={{ display:'flex', gap:8, justifyContent:'center' }}>
              <button type="button" disabled={eliminandoBusy}
                onClick={() => setCasoEliminando(null)}
                style={{ border:'1px solid rgba(109,60,27,0.3)', background:'none', borderRadius:10, padding:'9px 14px', cursor:'pointer', fontSize:'0.8rem', fontWeight:600, color:'#6d3c1b' }}>
                Cancelar
              </button>
              <button type="button" disabled={eliminandoBusy}
                onClick={async () => {
                  setEliminandoBusy(true)
                  const hash = localStorage.getItem('chat_cedula_hash')
                  const ok = await cerrarSalaComoCliente(hash, casoEliminando.id)
                  if (!ok) {
                    // Fallback si la RPC aún no existe: intento directo (RLS mediante).
                    await supabase.from('chat_rooms').update({ status: 'closed' }).eq('id', casoEliminando.id)
                  }
                  setEliminandoBusy(false)
                  setCasoEliminando(null)
                  cargarCasos()
                }}
                style={{ border:'none', background:'#a33a2a', color:'#fff', borderRadius:10, padding:'9px 14px', cursor:'pointer', fontSize:'0.8rem', fontWeight:700 }}>
                {eliminandoBusy ? 'Eliminando…' : 'Eliminar conversación'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de nueva consulta con un profesional elegido (multi-chat) */}
      {nuevaConsulta?.prof && (
        <NuevaConsultaModal
          prof={nuevaConsulta.prof}
          tipo={nuevaConsulta.tipo || nuevaConsulta.prof.rol}
          sending={sending}
          error={formError}
          onCancel={() => { setNuevaConsulta(null); setFormError('') }}
          onConfirm={confirmarNuevaConsulta}
        />
      )}

      {/* Visor SOLO-LECTURA de documentos del profesional (confianza) */}
      {docViewer && (
        <VisorDocumento
          titulo={docViewer.titulo}
          url={docViewer.url}
          onClose={() => setDocViewer(null)}
        />
      )}

      {/* ── Paso intermedio: ¿cómo elegir profesional? ──
          Tras la cédula, el cliente decide si quiere ayuda de la IA para
          encontrar profesional o prefiere elegirlo él mismo. El resto del
          flujo NO cambia: "IA" → triage; "yo mismo" → formulario manual. */}
      {step === 'metodo' && (
        <div className={styles.floatingLayout} ref={lawyersRef}>
          <SideCards cards={CARDS_LEFT} side="left" />
          <div className={styles.centerContent} id="consulta-form" style={{ scrollMarginTop: '90px' }}>
            <div className={`${styles.card} aap-card-cedula`}>
              <button className={styles.btnBack} onClick={() => setStep(misCasos.length ? 'casos' : 'cedula')}>
                ← Volver
              </button>
              <p className={styles.cedulaTitle}>¿Cómo quieres elegir tu profesional?</p>
              <p className={styles.cedulaHint}>
                Deja que nuestro asistente te oriente según tu caso, o elige tú mismo entre los profesionales disponibles.
              </p>

              <div className={styles.metodoGrid}>
                {/* Opción IA */}
                <button
                  type="button"
                  className={`aap-card-tipo ${styles.metodoCard}`}
                  onClick={() => setStep('triage')}
                >
                  <span className={styles.metodoIcon} data-variant="ia" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
                      strokeLinecap="round" strokeLinejoin="round" width="30" height="30">
                      <path d="M12 3v2M12 19v2M5 12H3M21 12h-2M6.3 6.3 4.9 4.9M19.1 19.1l-1.4-1.4M17.7 6.3l1.4-1.4M4.9 19.1l1.4-1.4"/>
                      <circle cx="12" cy="12" r="3.2"/>
                    </svg>
                  </span>
                  <span className={styles.metodoLabel}>IA Parada</span>
                  <span className={styles.metodoDesc}>
                    IA Parada te hace unas preguntas y te recomienda al profesional ideal para tu caso.
                  </span>
                  <span className={styles.metodoTag}>Recomendado</span>
                </button>

                {/* Opción manual */}
                <button
                  type="button"
                  className={`aap-card-tipo ${styles.metodoCard}`}
                  onClick={() => {
                    // Flujo manual: el cliente elige todo → form completo, sin
                    // modo IA y SIN el profesional que trajera de una tarjeta.
                    setSolicitudAbierta(false)
                    setDesdeIA(false); setProfesionalIA(null); setCostoIA('')
                    soltarProfesionalElegido()
                    setStep('form')
                  }}
                >
                  <span className={styles.metodoIcon} data-variant="manual" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
                      strokeLinecap="round" strokeLinejoin="round" width="30" height="30">
                      <path d="M9 11l3 3L22 4"/>
                      <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>
                    </svg>
                  </span>
                  <span className={styles.metodoLabel}>Elegir yo mismo</span>
                  <span className={styles.metodoDesc}>
                    Explora los profesionales disponibles y selecciona directamente a quién consultar.
                  </span>
                </button>
              </div>
            </div>
          </div>
          <SideCards cards={CARDS_RIGHT} side="right" />
        </div>
      )}

      {step === 'triage' && (
        <div className={styles.floatingLayout} ref={lawyersRef}>
          <SideCards cards={CARDS_LEFT} side="left" />
          <div className={styles.centerContent}>
          <TriagePanel
            tipoProfesional={form.tipo_profesional}
            onVolver={() => setStep('metodo')}
            onManual={() => {
              // Flujo manual: el cliente elige todo → form completo, sin modo
              // IA y SIN el profesional que trajera de una tarjeta.
              setSolicitudAbierta(false)
              setDesdeIA(false); setProfesionalIA(null); setCostoIA('')
              soltarProfesionalElegido()
              setStep('form')
            }}
            onIniciarChat={({ profesionalId, area, resumen, costo, profesional }) => {
              // Guiado por IA: el asistente ya tiene el caso, el área y el
              // profesional. El cliente solo completa sus datos y entra directo
              // al chat — no volvemos a mostrar profesional/área/descripción.
              setSolicitudAbierta(false)
              setDesdeIA(true)
              setProfesionalIA(profesional || null)
              setCostoIA(costo || '')
              const areasNorm = normalizarAreas(area, form.tipo_profesional)
              setAreasBloqueadas(areasNorm.length > 0)
              setForm(f => ({
                ...f,
                areas: areasNorm.length ? areasNorm : f.areas,
                descripcion: resumen || f.descripcion,
              }))
              setTriageResumen(resumen || '')
              setPicked([profesionalId])
              setStep('form')
            }}
            onPublicar={({ area, resumen, costo }) => {
              // No hay profesional del área → form reducido (guiado por IA) y
              // modo "publicar": al enviar se publica directo y pasa a esperar.
              setSolicitudAbierta(true)
              setDesdeIA(true)
              setProfesionalIA(null)
              setCostoIA(costo || '')
              const areasNorm = normalizarAreas(area, form.tipo_profesional)
              setAreasBloqueadas(areasNorm.length > 0)
              setForm(f => ({
                ...f,
                areas: areasNorm.length ? areasNorm : f.areas,
                descripcion: resumen || f.descripcion,
              }))
              setTriageResumen(resumen || '')
              setPicked([])
              setStep('form')
            }}
          />
          </div>
          <SideCards cards={CARDS_RIGHT} side="right" />
        </div>
      )}

      {/* ── Form ── */}
      {step === 'form' && (
        <div className={styles.form} id="consulta-form" style={{ scrollMarginTop: '90px' }}>
          <div className={`${styles.formCard} aap-card-form`}>
            {/* Volver SIN perder lo escrito: el estado del formulario se conserva. */}
            <button className={styles.btnBack} onClick={() => setStep(misCasos.length ? 'casos' : 'metodo')}>← Volver</button>

            {/* ── Deep-link desde la tarjeta del profesional: viene ya elegido y
                se muestra BLOQUEADO. El cliente completa sus datos + descripción
                y entra directo al chat con este profesional. ── */}
            {profesionalDeepLink && (
              <div className={styles.deepLinkBanner}>
                <img
                  className={styles.deepLinkAvatar}
                  src={profesionalDeepLink.foto_url || `https://ui-avatars.com/api/?name=${encodeURIComponent(`${profesionalDeepLink.nombre||''} ${profesionalDeepLink.apellido||''}`.trim())}&background=0d2d5e&color=c9a84c`}
                  alt={`${profesionalDeepLink.nombre||''} ${profesionalDeepLink.apellido||''}`.trim()}
                  width="48" height="48" loading="lazy" decoding="async"
                />
                <div className={styles.deepLinkInfo}>
                  <span className={styles.deepLinkLabel}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                    Consulta con
                  </span>
                  <span className={styles.deepLinkName}>
                    {`${profesionalDeepLink.nombre||''} ${profesionalDeepLink.apellido||''}`.trim()}
                  </span>
                  {profesionalDeepLink.esFirma && profesionalDeepLink.miembro && (
                    <span className={styles.deepLinkArea} style={{ color: '#6d3c1b', fontWeight: 600 }}>
                      Dirigida a {`${profesionalDeepLink.miembro.nombre || ''} ${profesionalDeepLink.miembro.apellido || ''}`.trim()}
                      {' · '}{profesionalDeepLink.miembro.cargo === 'director' ? 'Director' : 'Aliado/Colaborador'}
                    </span>
                  )}
                  {profesionalDeepLink.area_derecho && (
                    <span className={styles.deepLinkArea}>{profesionalDeepLink.area_derecho}</span>
                  )}
                </div>
                {/* Quitarlo sin tener que volver atrás ni adivinar dónde se
                    deshace: el cliente cambia de opinión y ya está. */}
                <button
                  type="button"
                  className={styles.deepLinkQuitar}
                  onClick={soltarProfesionalElegido}
                  title="Elegir otro profesional"
                  aria-label={`Quitar a ${`${profesionalDeepLink.nombre||''} ${profesionalDeepLink.apellido||''}`.trim()} y elegir otro profesional`}
                >
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
                    strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              </div>
            )}

            {/* ── Guiado por IA: el asistente ya tiene el caso, el área y el
                profesional; el cliente solo completa sus datos. Recordamos el
                costo sugerido para que no se pierda al cambiar de pantalla. ── */}
            {desdeIA && (
              <div className={styles.iaBanner}>
                <p className={styles.iaBannerText}>
                  Ya registramos tu caso. Completa tus datos y {solicitudAbierta ? 'publicamos tu consulta' : 'entras directo a la consulta'}.
                </p>
                {costoIA && (
                  <div className={styles.iaPrecio}>
                    <span className={styles.iaPrecioTag}>Costo sugerido</span>
                    <span className={styles.iaPrecioValor}>{limpiarCosto(costoIA)}</span>
                    <span className={styles.iaPrecioNota}>Valor orientativo. En Colombia los honorarios son de libre acuerdo entre las partes; el profesional confirma el valor final antes de empezar.</span>
                  </div>
                )}
              </div>
            )}

            {/* ── Selector de tipo de profesional (oculto en flujo IA y en
                deep-link: el tipo ya lo fija el profesional elegido) ───────── */}
            {!desdeIA && !profesionalDeepLink && (
            <div className={styles.field}>
              <label className={styles.label}>
                ¿Qué tipo de profesional necesitas? <span className={styles.required}>*</span>
              </label>
              <div className={styles.tipoCards}>
                {TIPO_OPTIONS.map(opt => {
                  const sel = form.tipo_profesional === opt.value
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      className={`${sel ? styles.tipoCardSelected : styles.tipoCard} aap-card-tipo`}
                      data-selected={sel ? 'true' : 'false'}
                      onClick={() => setForm(f => ({
                        ...f,
                        tipo_profesional: opt.value,
                        // Resetear áreas — las del otro rol no aplican
                        areas: f.tipo_profesional === opt.value ? f.areas : [],
                      }))}
                    >
                      <span className={styles.tipoIcon}>{opt.icon}</span>
                      <span className={styles.tipoLabel}>{opt.label}</span>
                      <span className={styles.tipoDescripcion}>{opt.descripcion}</span>
                    </button>
                  )
                })}
              </div>
            </div>
            )}

            <div className={styles.formRow}>
              <div className={styles.field}>
                <label className={styles.label}>Nombre <span className={styles.required}>*</span></label>
                <input className={styles.input} value={form.nombre}
                  onChange={e => setForm(f => ({ ...f, nombre: e.target.value }))} placeholder="Tu nombre" />
              </div>
              <div className={styles.field}>
                <label className={styles.label}>Apellido <span className={styles.required}>*</span></label>
                <input className={styles.input} value={form.apellido}
                  onChange={e => setForm(f => ({ ...f, apellido: e.target.value }))} placeholder="Tu apellido" />
              </div>
            </div>

            <div className={styles.field}>
              <label className={styles.label}>Género</label>
              <div className={styles.areasGrid} role="radiogroup" aria-label="Género">
                {[
                  { value: 'femenino',          label: 'Femenino' },
                  { value: 'masculino',         label: 'Masculino' },
                  { value: 'otro',              label: 'Otro' },
                  { value: 'prefiero_no_decir', label: 'Prefiero no decirlo' },
                ].map(opt => {
                  // "Otro" guarda lo que la persona escriba (cualquier texto
                  // que no sea una de las opciones fijas cuenta como "otro").
                  const esOtroLibre = opt.value === 'otro' && !!form.genero && !['femenino', 'masculino', 'prefiero_no_decir'].includes(form.genero)
                  const sel = form.genero === opt.value || esOtroLibre
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={sel}
                      className={sel ? styles.areaChipSelected : styles.areaChip}
                      onClick={() => setForm(f => ({ ...f, genero: sel ? '' : opt.value }))}
                    >
                      {opt.label}
                    </button>
                  )
                })}
              </div>
              {!!form.genero && !['femenino', 'masculino', 'prefiero_no_decir'].includes(form.genero) && (
                <input
                  type="text"
                  className={styles.input}
                  style={{ marginTop: 8 }}
                  maxLength={40}
                  placeholder="¿Cómo te identificas?"
                  aria-label="Escribe tu género"
                  value={form.genero === 'otro' ? '' : form.genero}
                  onChange={e => setForm(f => ({ ...f, genero: e.target.value.trim() ? e.target.value : 'otro' }))}
                />
              )}
            </div>

            <Suspense fallback={null}>
            <UbicacionSelector
              departamento={form.departamento}
              municipio={form.ciudad}
              barrio={form.barrio}
              required
              classes={{
                field: styles.field,
                label: styles.label,
                select: styles.select,
              }}
              onChange={({ departamento, municipio, barrio }) =>
                setForm(f => ({ ...f, departamento, ciudad: municipio, barrio }))
              }
            />
            </Suspense>
            <div className={styles.field}>
              <label className={styles.label}>Correo electrónico <span className={styles.required}>*</span></label>
              {(() => {
                const v = validarCorreo(form.correo)
                return (
                  <>
                    <input
                      className={styles.input}
                      type="email"
                      value={form.correo}
                      onChange={e => setForm(f => ({ ...f, correo: e.target.value }))}
                      onBlur={() => setCorreoTouched(true)}
                      placeholder="tu@correo.com"
                      style={correoTouched && form.correo ? {
                        borderColor: v.valid === true
                          ? 'rgba(46,204,113,0.6)'
                          : v.valid === false
                          ? 'rgba(220,80,80,0.5)'
                          : undefined,
                      } : {}}
                    />
                    {correoTouched && form.correo && (
                      <span style={{
                        fontSize: '0.68rem',
                        marginTop: 4,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 4,
                        color: v.valid === true
                          ? 'rgba(46,204,113,0.9)'
                          : 'rgba(220,120,100,0.9)',
                      }}>
                        {v.valid === true ? '✓' : '⚠'} {v.msg}
                      </span>
                    )}
                  </>
                )
              })()}
            </div>

            {/* Celular */}
            <div className={styles.field}>
              <label className={styles.label}>Celular (WhatsApp)</label>
              {(() => {
                const v = validarCelular(form.celular)
                return (
                  <>
                    <input
                      className={styles.input}
                      type="tel"
                      inputMode="numeric"
                      value={form.celular}
                      onChange={e => {
                        const normalizado = normalizarCelular(e.target.value)
                        setForm(f => ({ ...f, celular: normalizado }))
                      }}
                      onBlur={() => setCelularTouched(true)}
                      placeholder="3001234567"
                      maxLength={10}
                      style={celularTouched && form.celular ? {
                        borderColor: v.valid === true
                          ? 'rgba(46,204,113,0.6)'
                          : v.valid === false
                          ? 'rgba(220,80,80,0.5)'
                          : undefined,
                      } : {}}
                    />
                    {celularTouched && form.celular && (
                      <span style={{
                        fontSize: '0.68rem',
                        marginTop: 4,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 4,
                        color: v.valid === true
                          ? 'rgba(46,204,113,0.9)'
                          : 'rgba(220,120,100,0.9)',
                      }}>
                        {v.valid === true ? '✓' : '⚠'} {v.msg}
                      </span>
                    )}
                  </>
                )
              })()}
            </div>
            {!desdeIA && (<>
            <div className={styles.field}>
              <label className={styles.label}>
                {form.tipo_profesional === 'contador' ? 'Especialidad' : 'Área del caso'} <span className={styles.required}>*</span>
                {!areasBloqueadas && <span style={{ color:'rgba(109,60,27,0.45)', fontWeight:400, marginLeft:8 }}>(mínimo 1, máximo 3)</span>}
              </label>
              {areasBloqueadas ? (
                <div className={styles.areasLocked} aria-readonly="true">
                  {form.areas.map(a => (
                    <span key={a} className={styles.areaChipLocked}>
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                      {a}
                    </span>
                  ))}
                  <span className={styles.areaLockHint}>Área detectada por el asistente</span>
                </div>
              ) : (
                <>
                  <div className={styles.areasGrid}>
                    {(form.tipo_profesional === 'contador' ? AREAS_CONTADURIA : AREAS_DERECHO).map(area => {
                      const selected = form.areas.includes(area)
                      const disabled = !selected && form.areas.length >= 3
                      return (
                        <button key={area} type="button"
                          className={selected ? styles.areaChipSelected : styles.areaChip}
                          disabled={disabled}
                          onClick={() => setForm(f => ({ ...f, areas: selected ? f.areas.filter(a => a!==area) : [...f.areas, area] }))}>
                          {area}
                        </button>
                      )
                    })}
                  </div>
                  {form.areas.length > 0 && <p className={styles.areasSelected}>Seleccionadas: <strong>{form.areas.join(' · ')}</strong></p>}
                </>
              )}
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Descripción del caso <span className={styles.required}>*</span></label>
              {/* El aviso sale mientras se escribe, no al enviar: corregir una
                  frase recién tecleada cuesta menos que buscarla después de que
                  el formulario entero rebotó. */}
              <textarea
                className={styles.textarea}
                value={form.descripcion}
                onChange={e => setForm(f => ({ ...f, descripcion: e.target.value }))}
                placeholder="Cuéntanos qué pasó y qué necesitas. Sin teléfonos, correos ni cuentas."
                rows={4}
                aria-invalid={descripcionConContacto || undefined}
                aria-describedby={descripcionConContacto ? 'desc-aviso' : undefined}
                style={descripcionConContacto ? { borderColor: 'rgba(220,80,80,0.55)' } : undefined}
              />
              {descripcionConContacto && (
                <span id="desc-aviso" role="alert" className={styles.descAviso}>
                  Quita los teléfonos, correos, cuentas o llaves de pago. Los datos
                  de contacto se comparten dentro del chat cuando corresponda.
                </span>
              )}
            </div>
            </>)}
            {formError && <p className={styles.formError}>{formError}</p>}
            {/* El precio, donde todavía cambia una decisión: pegado al botón
                que crea la consulta. El rango es el mismo con abogado y con
                contador.

                Va PEGADO al botón, como un solo bloque, porque el formulario es
                todo crema y una caja crema encima de crema no se ve (1,08:1 de
                separación: invisible como forma). Unido al botón no hace falta
                que compita por la mirada; no se puede pulsar sin haberlo visto. */}
            {(() => {
              const boton = (
                <button className={`${styles.btnGold} ${styles.btnGoldPegado}`} onClick={handleFormSubmit} disabled={submitting || sending}>
                  {solicitudAbierta
                    ? ((submitting || sending) ? 'Publicando…' : 'Publicar mi consulta')
                    : (desdeIA || profesionalDeepLink)
                      ? ((submitting || sending) ? 'Entrando a la consulta…' : 'Entrar a la consulta')
                      : (submitting
                          ? (form.tipo_profesional === 'contador' ? 'Buscando contadores…' : 'Buscando abogados…')
                          : (form.tipo_profesional === 'contador' ? 'Buscar contadores disponibles' : 'Buscar abogados disponibles'))}
                </button>
              )
              return (
                <div className={styles.bloqueCosto}>
                  <div className={styles.avisoCosto}>
                    <span className={styles.avisoCostoIcono} aria-hidden="true">
                      <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor"
                        strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="12" cy="12" r="8.5" />
                        <path d="M14.4 9.3a2.8 2.8 0 0 0-2.4-1.1c-1.5 0-2.4.8-2.4 1.8 0 2.4 5 1 5 3.6 0 1.1-1 1.9-2.6 1.9a2.9 2.9 0 0 1-2.5-1.2" />
                        <path d="M12 6.6v1.6M12 15.6v1.6" />
                      </svg>
                    </span>
                    <span className={styles.avisoCostoCuerpo}>
                      <span className={styles.avisoCostoCifra}><strong>{AVISO_COSTO_ANTES.cifra}</strong> <span className={styles.avisoCostoSufijo}>{AVISO_COSTO_ANTES.sufijo}</span></span>
                      <span className={styles.avisoCostoTexto}>{AVISO_COSTO_ANTES.texto}</span>
                    </span>
                  </div>
                  {boton}
                </div>
              )
            })()}
          </div>
        </div>
      )}

      {/* ── Código al correo antes de crear la sala ── */}
      {step === 'verificar' && (
        <div className={styles.form} id="consulta-form" style={{ scrollMarginTop: '90px' }}>
          <div className={`${styles.formCard} aap-card-form ${styles.otpWrap}`}>
            <Suspense fallback={<p className={styles.loadingText}>Cargando…</p>}>
              <VerificationStep
                email={otpEmail}
                error={otpError}
                submitting={otpBusy}
                verificado={otpListo}
                textoVerificado="Preparando tu consulta…"
                onSubmit={verificarOtpConsulta}
                onResend={() => enviarOtpConsulta(otpEmail).catch(err => { setOtpError(err.message); throw err })}
                onCambiarCorreo={cambiarCorreoConsulta}
                onBack={() => { setOtpError(''); otpContinuarRef.current = null; setStep('form') }}
              />
            </Suspense>
          </div>
        </div>
      )}

      {/* ── Selección inicial de profesionales ── */}
      {step === 'lawyers' && (
        <div className={styles.lawyersWrap} ref={lawyersRef}>
          <button className={styles.btnBack} onClick={() => setStep('form')}>← Volver al formulario</button>
          <p className={styles.areaTitle}>{form.areas.join(' · ')}</p>
          <p className={styles.areaSubtitle}>
            Selecciona un {form.tipo_profesional === 'contador' ? 'contador' : 'abogado'} para iniciar el chat.
          </p>
          <LawyerList
            onStart={startChat}
            startLabel={sending
              ? 'Iniciando chat…'
              : `Iniciar chat con el ${form.tipo_profesional === 'contador' ? 'contador' : 'abogado'}`}
          />
        </div>
      )}

      {/* ── Esperando que un profesional tome la solicitud abierta ── */}
      {step === 'esperando' && (
        <div className={styles.esperandoWrap} ref={lawyersRef}>
          <motion.div
            className={styles.esperandoCard}
            initial={{ opacity: 0, y: 16, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
          >
            <div className={styles.radar} aria-hidden="true">
              {prefersReducedMotion ? (
                <span className={styles.radarCore} />
              ) : (
                <>
                  {[0, 1, 2].map(i => (
                    <motion.span
                      key={i}
                      className={styles.radarWave}
                      initial={{ scale: 0.3, opacity: 0.55 }}
                      animate={{ scale: 1.8, opacity: 0 }}
                      transition={{ duration: 2.4, ease: 'easeOut', repeat: Infinity, delay: i * 0.8 }}
                    />
                  ))}
                  <motion.span
                    className={styles.radarCore}
                    animate={{ scale: [1, 1.12, 1] }}
                    transition={{ duration: 1.8, ease: 'easeInOut', repeat: Infinity }}
                  />
                </>
              )}
            </div>

            <p className={styles.esperandoTitle}>Tu consulta fue publicada</p>
            <p className={styles.esperandoText}>
              Estamos avisando a los profesionales disponibles. En cuanto uno tome tu caso, entrarás automáticamente al chat.
            </p>

            <div className={styles.esperandoStatus}>
              <span className={styles.esperandoDots} aria-hidden="true"><i /><i /><i /></span>
              Buscando un profesional para ti
            </div>

            <p className={styles.esperandoHint}>Puedes dejar esta ventana abierta, no necesitas recargar.</p>
            {/* Con otros casos abiertos: volver a la lista sin cancelar nada. */}
            {misCasos.length > 0 ? (
              <button className={styles.esperandoCancel} onClick={volverAMisCasos}>← Volver a mis casos</button>
            ) : (
              <button className={styles.esperandoCancel} onClick={resetToStart}>Cancelar</button>
            )}
          </motion.div>
        </div>
      )}

      {/* ── Post-chat: banner + PQR + opción de continuar con otro profesional ── */}
      {step === 'post_chat' && (
        <div className={styles.lawyersWrap} ref={lawyersRef}>
          <div className={styles.closedBanner}>
            <strong>Tu consulta fue cerrada</strong>
            Gracias por usar Parada Bridge.
          </div>

          {!pqrYaExiste && (
            <div className={`${styles.pqrCard} aap-card-pqr`}>
              <p className={styles.pqrTitle}>¿Quieres contarnos algo sobre tu experiencia?</p>
              <p className={styles.pqrSubtitle}>
                Opcional. Tu mensaje llega al equipo de Parada Bridge y recibes un número de
                radicado para hacerle seguimiento.
              </p>

              {pqrSent ? (
                <div className={styles.pqrSuccess}>
                  <p style={{ margin: 0 }}>✓ Recibimos tu solicitud. Gracias por escribirnos.</p>
                  {pqrRadicado && (
                    <>
                      <p style={{ margin: '10px 0 2px', fontSize: '0.76rem', letterSpacing: '0.08em', textTransform: 'uppercase', opacity: 0.75 }}>
                        Número de radicado
                      </p>
                      <p style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, letterSpacing: '0.04em' }}>
                        {pqrRadicado}
                      </p>
                      <p style={{ margin: '8px 0 0', fontSize: '0.78rem', opacity: 0.8 }}>
                        {pqrCorreo
                          ? `Te lo enviamos a ${pqrCorreo}. Guárdalo para hacer seguimiento.`
                          : 'Guárdalo para hacer seguimiento de tu solicitud.'}
                      </p>
                    </>
                  )}
                </div>
              ) : (
                <>
                  <div className={styles.pqrTipoPills}>
                    {[
                      { v:'peticion', l:'Petición' },
                      { v:'queja',    l:'Queja' },
                      { v:'reclamo',  l:'Reclamo' },
                    ].map(opt => (
                      <button
                        key={opt.v}
                        type="button"
                        className={pqrTipo === opt.v ? styles.pqrTipoPillSelected : styles.pqrTipoPill}
                        onClick={() => setPqrTipo(opt.v)}
                      >
                        {opt.l}
                      </button>
                    ))}
                  </div>

                  <textarea
                    className={styles.pqrTextarea}
                    placeholder="Describe tu situación..."
                    value={pqrMensaje}
                    onChange={e => setPqrMensaje(e.target.value)}
                    rows={4}
                    maxLength={2000}
                  />

                  <div className={styles.pqrFooter}>
                    <span className={styles.pqrContador}>{pqrMensaje.length}/2000</span>
                    <button
                      className={styles.pqrSubmitBtn}
                      onClick={handleSendPqr}
                      disabled={pqrSubmitting}
                    >
                      {pqrSubmitting ? 'Enviando…' : 'Enviar solicitud'}
                    </button>
                  </div>

                  {pqrError && <p className={styles.pqrError}>{pqrError}</p>}
                </>
              )}
            </div>
          )}

          {/* Salida al final del paso: es la acción de cierre, no de entrada. */}
          <div className={styles.postChatSalir}>
            <button type="button" className={styles.btnSalirPost} onClick={resetToStart}>
              Salir e ir al inicio
            </button>
          </div>
        </div>
      )}

      {/* ── Elegir otro profesional (solo se llega desde post_chat al pulsar "Buscar otro") ── */}
      {step === 'choose_another' && (
        <div className={styles.lawyersWrap} ref={lawyersRef}>
          <div className={`${styles.postChatActions} ${styles.postChatActionsTop}`}>
            <button className={styles.btnBack} onClick={() => setStep('post_chat')}>
              ← Volver
            </button>
            <button className={styles.btnBack} onClick={resetToStart}>Salir</button>
          </div>
          <p className={styles.areaTitle}>
            Continuar con otro {form.tipo_profesional === 'contador' ? 'contador' : 'abogado'}
          </p>
          <p className={styles.areaSubtitle}>
            Selecciona un {form.tipo_profesional === 'contador' ? 'contador' : 'abogado'} para iniciar una nueva consulta.
          </p>

          <LawyerList
            onStart={async () => {
              setClosedRoomId(null); setExcludedLawyerIds([])
              await startChat()
            }}
            startLabel={sending ? 'Iniciando chat…' : 'Iniciar nueva consulta'}
          />
        </div>
      )}

      {step === 'rating' && roomId && (
        <RatingPanel roomId={roomId} onDone={() => setStep('post_chat')} />
      )}

      <ChatLightbox src={lightbox} onClose={() => setLightbox(null)} />
      <VisorArchivo archivo={verArchivo} onClose={() => setVerArchivo(null)} />
    </section>
  )
}
