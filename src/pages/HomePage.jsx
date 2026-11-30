import Navbar from '../components/layout/Navbar'
import IntroSection from '../components/home/IntroSection'
import LawyersSection from '../components/home/LawyersSection'
import TestimoniosSection from '../components/home/TestimoniosSection'
import NoticiasSection from '../components/home/NoticiasSection'
import ChatSection from '../components/chat/ChatSection'
import Footer from '../components/layout/Footer'
import WhatsAppButton from '../components/home/WhatsAppButton'
import { useState, useRef, useEffect, lazy, Suspense } from 'react'
import { useScroll, useSpring, motion } from 'framer-motion'
import { useNavigate } from 'react-router-dom'
import SubNav from '../components/layout/SubNav'
import { useAuth } from '../context/AuthContext'

// Panel de cada rol (mismo reparto que el menú del Navbar).
const RUTA_PANEL = {
  abogado: '/perfil', contador: '/perfil-contador', gestor: '/perfil-gestor',
  firma: '/perfil-firma', admin: '/admin', superadmin: '/admin',
}

// Modales de registro/login: solo se montan al hacer clic — lazy para que el
// visitante público no descargue ~1.200 líneas de formularios + recaptcha.
const AuthModal = lazy(() => import('../components/auth/AuthModal'))
const RegisterModal = lazy(() => import('../components/auth/RegisterModal'))

function ScrollProgress() {
  const { scrollYProgress } = useScroll()
  const scaleX = useSpring(scrollYProgress, { stiffness: 120, damping: 30, restDelta: 0.001 })
  return (
    <motion.div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        height: 3,
        background: 'var(--gold)',
        scaleX,
        transformOrigin: 'left',
        zIndex: 9999,
        pointerEvents: 'none',
      }}
      aria-hidden="true"
    />
  )
}
import VideoCarousel from '../components/home/VideoCarousel'
import ModelosContractualesSection from '../components/home/ModelosContractualesSection'

// MapSection arrastra d3 + topojson (pesados) y está abajo del fold → se carga
// bajo demanda para no bloquear el render inicial del home.
const MapSection = lazy(() => import('../components/home/MapSection'))

// El lazy() solo saca el chunk del entry; al renderizarse incondicionalmente,
// los 453 kB del mapa se descargaban igual en CADA visita aunque casi nadie
// scrollea hasta la penúltima sección. Montamos el import solo cuando la
// sección se acerca al viewport (mismo patrón que LawyersSection).
function DeferredMap() {
  const [show, setShow] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (show) return
    const el = ref.current
    if (!el) return
    if (!('IntersectionObserver' in window)) { setShow(true); return }
    const io = new IntersectionObserver(
      (entries) => { if (entries.some(e => e.isIntersecting)) { setShow(true); io.disconnect() } },
      { rootMargin: '450px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [show])
  return (
    <div ref={ref} style={show ? undefined : { minHeight: 420 }} aria-hidden={show ? undefined : 'true'}>
      {show && (
        <Suspense fallback={<div style={{ minHeight: 420 }} aria-hidden="true" />}>
          <MapSection />
        </Suspense>
      )}
    </div>
  )
}


export default function HomePage() {
  // 'login' → AuthModal (login). null cierra ambos.
  const [modal, setModal] = useState(null)
  // Registro unificado (abogado / contador / gestor) en un solo modal.
  const [registerOpen, setRegisterOpen] = useState(false)

  // Los botones de los correos y de WhatsApp ("Entrar a Mi Panel", "Ver
  // Consulta") llegan a /?loginModal=true. Con sesión abierta se va directo a
  // su panel; sin sesión se abre el inicio de sesión. El parámetro se quita
  // de la barra para que recargar la página no lo repita.
  const { user, profile, loading } = useAuth()
  const navigate = useNavigate()
  const pideLogin = useRef(new URLSearchParams(window.location.search).get('loginModal') === 'true')
  useEffect(() => {
    if (!pideLogin.current || loading) return
    if (user && !profile) return          // sesión abierta, el perfil aún carga
    pideLogin.current = false
    const url = new URL(window.location.href)
    url.searchParams.delete('loginModal')
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
    const ruta = user && RUTA_PANEL[profile?.rol]
    if (ruta) navigate(ruta)
    else setModal('login')
  }, [loading, user, profile, navigate])

  return (
    <>
      <ScrollProgress />
      <Navbar
        onLogin={() => setModal('login')}
        onRegister={() => setRegisterOpen(true)}
      />
      <SubNav onUnirse={() => setRegisterOpen(true)} />
      <IntroSection onUnirse={() => setRegisterOpen(true)} />
      <ChatSection />
      <LawyersSection />
      {/* Visitantes: solo el primer video, grande tipo publicidad al abrir la
          página. Administradores: además el bloque para gestionar los videos. */}
      <VideoCarousel/>
      <TestimoniosSection />
      <ModelosContractualesSection />
      <NoticiasSection />
      <DeferredMap />
      <Footer />
      <WhatsAppButton phone="573108886571" />
      <Suspense fallback={null}>
        {modal && (
          <AuthModal
            initialTab={modal}
            onClose={() => setModal(null)}
            onRegister={() => { setModal(null); setRegisterOpen(true) }}
          />
        )}
        {registerOpen && <RegisterModal onClose={() => setRegisterOpen(false)} />}
      </Suspense>
    </>
  )
}
