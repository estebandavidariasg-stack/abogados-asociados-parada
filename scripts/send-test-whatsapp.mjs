/* ────────────────────────────────────────────────────────────────────────
   Envía un mensaje de PRUEBA por WhatsApp (Cloud API de Meta) a un celular,
   con el MISMO helper que usa el servidor (api/_lib/whatsapp.js). Sirve para
   comprobar que las credenciales funcionan antes de desplegar nada.

   Uso:
     node scripts/send-test-whatsapp.mjs 3101234567
         → envía la plantilla hello_world (en_US), la que Meta deja lista en
           el número de prueba.
     node scripts/send-test-whatsapp.mjs 3101234567 --plantilla codigo_verificacion --idioma es --param 482913 --copiar 482913
         → una plantilla propia ya aprobada, con sus {{1}}, {{2}}… (--param,
           repetible) y el botón "Copiar código" (--copiar).
     node scripts/send-test-whatsapp.mjs 3101234567 --texto "Hola, probando"
         → texto libre; SOLO llega si ese celular le escribió al número en las
           últimas 24 h.

   Requiere WHATSAPP_TOKEN y WHATSAPP_PHONE_NUMBER_ID (los lee de .env y luego
   de .env.local, que manda). Con el número de prueba de Meta, el celular
   destino tiene que estar en la lista "Para" de WhatsApp → Configuración de
   la API y haber confirmado su código.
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
// .env primero, .env.local encima; lo que ya venga del shell no se toca.
const env = { ...loadEnv('.env'), ...loadEnv('.env.local') }
for (const [k, v] of Object.entries(env)) if (process.env[k] === undefined) process.env[k] = v

// El helper lee las variables en cada llamada, así que el import puede ir
// después de cargar el .env sin problema.
const { aE164, enviarPlantilla, enviarTexto, whatsappConfigurado } =
  await import('../api/_lib/whatsapp.js')

// ── Argumentos ────────────────────────────────────────────────────────────
const args = process.argv.slice(2)
// El celular es el primer argumento suelto que no sea el valor de una opción.
const celular = args.find((a, i) => !a.startsWith('--') && !(args[i - 1] || '').startsWith('--'))
const opt = { plantilla: 'hello_world', idioma: 'en_US', param: [], copiar: null, texto: null }
for (let i = 0; i < args.length; i++) {
  const a = args[i]
  if (!a.startsWith('--')) continue
  const v = args[i + 1]
  if (a === '--plantilla') { opt.plantilla = v; i++ }
  else if (a === '--idioma') { opt.idioma = v; i++ }
  else if (a === '--param')  { opt.param.push(v); i++ }
  else if (a === '--copiar') { opt.copiar = v; i++ }
  else if (a === '--texto')  { opt.texto = v; i++ }
  else { console.error(`Opción desconocida: ${a}`); process.exit(2) }
}

if (!celular) {
  console.error('Falta el celular.  Ej: node scripts/send-test-whatsapp.mjs 3101234567')
  process.exit(2)
}
if (!whatsappConfigurado()) {
  console.error('Faltan WHATSAPP_TOKEN y/o WHATSAPP_PHONE_NUMBER_ID en .env.local.')
  console.error('Están en Meta for Developers → app Parada Bridge → Conectar en WhatsApp → Paso 1. Pruébalo.')
  console.error('¿Pegaste el token pero no guardaste el archivo (Ctrl+S)?')
  process.exit(1)
}
const destino = aE164(celular)
if (!destino) {
  console.error(`"${celular}" no parece un celular válido (10 dígitos que empiezan por 3, o internacional con indicativo).`)
  process.exit(2)
}

// Con --texto es texto libre; si no, plantilla.
console.log(`Destino: +${destino}`)
let r
if (opt.texto !== null) {
  console.log('Enviando texto libre…')
  r = await enviarTexto({ to: destino, texto: opt.texto })
} else {
  const botones = opt.copiar !== null ? [{ tipo: 'copiar', indice: 0, valor: opt.copiar }] : []
  console.log(`Enviando plantilla "${opt.plantilla}" (${opt.idioma})${opt.param.length ? ' con ' + JSON.stringify(opt.param) : ''}…`)
  r = await enviarPlantilla({ to: destino, nombre: opt.plantilla, idioma: opt.idioma, parametros: opt.param, botones })
}

console.log(JSON.stringify(r, null, 2))

// Sin process.exit() después del envío: en Windows, salir a la fuerza con la
// conexión de fetch aún cerrándose aborta Node con un aviso de libuv.
if (r.ok) {
  console.log('\nMeta aceptó el mensaje. Revisa el WhatsApp de ese celular.')
  console.log('(Si no llega en un minuto: con el número de prueba el destino debe estar en la lista "Para";')
  console.log(' con un número real, el celular debe tener WhatsApp y no haberte bloqueado.)')
  process.exitCode = 0
} else {
  // Pistas por código de error de Meta.
  const PISTAS = {
    190:    'Token inválido o vencido. El temporal dura 24 h: genera otro en Configuración de la API, o crea el token de usuario del sistema (no caduca).',
    100:    'Revisa WHATSAPP_PHONE_NUMBER_ID: es el "Identificador de número de teléfono", no el número. También puede ser un parámetro mal formado.',
    131030: 'Ese celular no está en la lista "Para" del número de prueba (o no confirmó el código). Agrégalo en Configuración de la API → Para → Administrar lista.',
    131047: 'Pasaron más de 24 h desde el último mensaje de ese celular: el texto libre no llega. Usa una plantilla.',
    131026: 'Mensaje no entregable: el celular no tiene WhatsApp, o bloqueó el número, o no ha aceptado los términos nuevos de WhatsApp.',
    132001: 'La plantilla no existe con ese nombre e idioma. hello_world es "en_US"; las tuyas, el idioma con el que las aprobaste.',
    132000: 'La cantidad de --param no coincide con los {{n}} de la plantilla.',
    132012: 'Algún parámetro no cumple el formato de la plantilla (p. ej. saltos de línea o más de 1024 caracteres).',
    133010: 'El número remitente no está registrado en la Cloud API. Para un número real: WhatsApp Manager → Números → Registrar.',
    130429: 'Límite de envíos alcanzado (tasa o destinatarios únicos por día). Espera y reintenta.',
    80007:  'Límite de peticiones de la API. Espera y reintenta.',
  }
  const pista = PISTAS[r.codigo]
  console.error('\nNo se envió.' + (pista ? '\n→ ' + pista : ''))
  process.exitCode = 1
}
