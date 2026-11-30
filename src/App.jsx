import React, { useEffect, useRef, useState } from 'react';
import Clientes from './components/Clientes';
import Proveedores from './components/Proveedores';
import Reservaciones from './components/Reservaciones';
import Pagos from './components/Pagos';
import Cobranza from './components/Cobranza';
import PagoProveedores from './components/PagoProveedores';
import MiDia from './components/MiDia';
import EquipoPendientes from './components/EquipoPendientes';
import Agentes from './components/Agentes';
import PagoComisiones from './components/PagoComisiones';
import Empresas from './components/Empresas';
import Prospectos from './components/Prospectos';
import Dashboard from './components/Dashboard';
import MiPanel from './components/MiPanel';
import Login from './components/Login';
import Restablecer from './components/Restablecer';
import { authApi, dashboardApi, empresasApi, pendientesApi, autorizacionesApi, setUnauthorizedHandler } from './api';
import { obtenerSesion } from './utils/sesion';
import { TEMA_PREDETERMINADO, normalizarTema } from '../database/catalogos/temas.js';
import MasUSD from './components/common/MasUSD';
import CampanaViajes from './components/common/CampanaViajes';
import Avisos from './components/common/Avisos';
import Confirmaciones from './components/common/Confirmaciones';
import AvisoInactividad from './components/common/AvisoInactividad';
import RutanaLogo, { RutanaIsotipo } from './components/common/RutanaLogo';
import isotipoBlanco from './assets/rutana-isotipo-blanco.svg';
import {
  Users, Truck, Compass, DollarSign, ChevronDown, HandCoins, CalendarCheck, ClipboardList,
  Menu, X, LogOut, Users2, UserCog, Building2, UserPlus, Wallet, LayoutDashboard, Home, PanelLeftClose, PanelLeftOpen, BadgePercent,
  Building, ShieldCheck,
} from 'lucide-react';
import MiAgencia from './components/MiAgencia';
import Autorizaciones from './components/Autorizaciones';

const NAV_ITEMS = [
  // Primera opción: los pendientes del usuario (vencidos, de hoy y próximos), con contador.
  { key: 'midia', label: 'Mi día', icon: CalendarCheck, visible: (rol) => rol !== 'superAdmin', contador: 'pendientes' },
  // Carga de pendientes del equipo, vencidos y ventas sin próximo paso (solo Administrador).
  { key: 'equipo', label: 'Pendientes del equipo', icon: ClipboardList, visible: (rol) => rol === 'Administrador' },
  // Tablero de ventas: solo el Administrador (dueño) de cada empresa.
  { key: 'dashboard', label: 'Tablero de Ventas', icon: LayoutDashboard, visible: (rol) => rol === 'Administrador' },
  // Datos, logo y parámetros de la empresa; y la bandeja de pagos por autorizar (con contador).
  { key: 'miAgencia', label: 'Mi agencia', icon: Building, visible: (rol) => rol === 'Administrador' },
  { key: 'autorizaciones', label: 'Autorizaciones', icon: ShieldCheck, visible: (rol) => rol === 'Administrador', contador: 'autorizaciones' },
  // Panel inicial con los pendientes del agente.
  { key: 'inicio', label: 'Mi Panel', icon: Home, visible: (rol) => rol === 'Agente' },
  // Prospectos antes que Clientes: sigue el orden del embudo (prospecto → cliente).
  // superAdmin no consulta ni gestiona prospectos de ninguna empresa.
  { key: 'prospectos', label: 'Prospectos', icon: UserPlus, visible: (rol) => rol !== 'superAdmin' },
  // Clientes y proveedores son datos de negocio de cada empresa: el superAdmin no los ve.
  { key: 'clientes', label: 'Clientes', icon: Users, visible: (rol) => rol !== 'superAdmin' },
  // Empresas solo lo administra el superAdmin.
  { key: 'empresas', label: 'Empresas', icon: Building2, visible: (rol) => rol === 'superAdmin' },
  { key: 'proveedores', label: 'Proveedores', icon: Truck, visible: (rol) => rol !== 'superAdmin' },
  // superAdmin no consulta ni gestiona reservaciones de ninguna empresa.
  { key: 'reservaciones', label: 'Reservaciones', icon: Compass, visible: (rol) => rol !== 'superAdmin' },
  // superAdmin no consulta ni registra pagos de ninguna empresa.
  { key: 'pagos', label: 'Registro de Pagos', icon: DollarSign, visible: (rol) => rol !== 'superAdmin' },
  { key: 'cobranza', label: 'Cobranza Clientes', icon: Wallet, visible: (rol) => rol !== 'superAdmin' },
  // Reservaciones con pagos pendientes a proveedores (cuentas por pagar).
  { key: 'pagoProveedores', label: 'Pago a Proveedores', icon: HandCoins, visible: (rol) => rol !== 'superAdmin' },
  // Un Agente no puede ver el módulo de Agentes en absoluto.
  { key: 'agentes', label: 'Agentes', icon: UserCog, visible: (rol) => rol !== 'Agente' },
  { key: 'comisiones', label: 'Pago de comisiones', icon: BadgePercent, visible: (rol) => rol === 'Administrador' },
];

// Pantalla con la que arranca cada rol al iniciar sesión.
// Agente y Administrador arrancan en "Mi día" (sus pendientes y la bienvenida).
const TAB_INICIAL = { Administrador: 'midia', Agente: 'midia', superAdmin: 'empresas' };
const tabInicial = (rol) => TAB_INICIAL[rol] || 'inicio';

// Pantallas que ocupan todo el ancho (sin el panel lateral de frase + resumen).
const PANTALLA_COMPLETA = new Set(['dashboard', 'inicio', 'midia', 'equipo', 'comisiones', 'miAgencia', 'autorizaciones']);

const PAGE_TITLES = {
  dashboard: 'Panel de Control',
  inicio: 'Panel de Control',
  clientes: 'Panel de Control',
  prospectos: 'Panel de Control',
  empresas: 'Panel de Control',
  proveedores: 'Panel de Control',
  reservaciones: 'Panel de Control',
  pagos: 'Panel de Control',
  cobranza: 'Panel de Control',
  pagoProveedores: 'Panel de Control',
  midia: 'Panel de Control',
  equipo: 'Panel de Control',
  agentes: 'Panel de Control',
  comisiones: 'Panel de Control',
  miAgencia: 'Panel de Control',
  autorizaciones: 'Panel de Control',
};

function iniciales(nombre) {
  return nombre
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map(p => p[0].toUpperCase())
    .join('');
}

const ETIQUETA_ROL = { superAdmin: 'Super Administrador', Administrador: 'Administrador', Agente: 'Agente' };

// Nombre del usuario en la cabecera; al hacer clic despliega el menú con "Cerrar sesión".
function MenuUsuario({ auth, onLogout }) {
  const [abierto, setAbierto] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!abierto) return undefined;
    const alClicFuera = (e) => { if (!ref.current?.contains(e.target)) setAbierto(false); };
    const alEscape = (e) => { if (e.key === 'Escape') setAbierto(false); };
    document.addEventListener('mousedown', alClicFuera);
    document.addEventListener('keydown', alEscape);
    return () => {
      document.removeEventListener('mousedown', alClicFuera);
      document.removeEventListener('keydown', alEscape);
    };
  }, [abierto]);

  return (
    <div ref={ref} className="relative pl-4 border-l border-slate-200">
      <button
        onClick={() => setAbierto(a => !a)}
        aria-haspopup="menu"
        aria-expanded={abierto}
        className="flex items-center gap-2 rounded-lg px-1 py-1 hover:bg-slate-50"
      >
        <div className="w-9 h-9 rounded-full bg-brand-petroleo text-white flex items-center justify-center text-xs font-bold">
          {iniciales(auth.nombre)}
        </div>
        <span className="hidden sm:block text-sm font-medium text-slate-700">{auth.nombre}</span>
        <ChevronDown size={16} className={`text-slate-400 transition-transform ${abierto ? 'rotate-180' : ''}`} />
      </button>

      {abierto && (
        <div role="menu" className="absolute right-0 mt-2 w-56 rounded-xl bg-white shadow-lg border border-slate-100 py-2 z-30">
          <div className="px-4 py-2 border-b border-slate-100">
            <div className="text-sm font-semibold text-slate-700 truncate">{auth.nombre}</div>
            <div className="text-xs text-slate-500">{ETIQUETA_ROL[auth.rol] || auth.rol}</div>
          </div>
          <button
            role="menuitem"
            onClick={() => { setAbierto(false); onLogout(); }}
            className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-red-600 hover:bg-red-50"
          >
            <LogOut size={16} />
            Cerrar sesión
          </button>
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [auth, setAuth] = useState(obtenerSesion);
  const [activeTab, setActiveTab] = useState(() => tabInicial(obtenerSesion()?.rol));
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // Menú lateral compactado a íconos (solo computadora). Se recuerda en este
  // navegador; si el almacenamiento no está disponible, inicia expandido.
  const [menuCompacto, setMenuCompacto] = useState(() => {
    try { return localStorage.getItem('menuCompacto') === '1'; } catch { return false; }
  });
  const alternarMenuCompacto = () => setMenuCompacto((v) => {
    try { localStorage.setItem('menuCompacto', v ? '0' : '1'); } catch { /* sin almacenamiento: solo en esta sesión */ }
    return !v;
  });

  const [resumen, setResumen] = useState({ clientesRegistrados: 0, reservacionesActivas: 0, pagosDelMes: 0 });

  // Destruye la sesión por completo: revoca el token en el servidor (así ya no
  // sirve aunque alguien lo hubiera copiado), borra lo guardado en el navegador
  // y limpia el estado en memoria, para que el siguiente login (de otro usuario
  // u otro rol) arranque limpio y no arrastre datos del usuario anterior.
  // Aviso arriba del login: sesión cerrada por inactividad o contraseña restablecida.
  const [avisoLogin, setAvisoLogin] = useState(null);
  const [usuarioLogin, setUsuarioLogin] = useState('');

  // Enlace del correo de recuperación: /restablecer?token=…  El código se quita
  // de la barra de direcciones (y del historial) en cuanto se lee.
  const [tokenRestablecer, setTokenRestablecer] = useState(() => {
    if (window.location.pathname !== '/restablecer') return null;
    const token = new URLSearchParams(window.location.search).get('token') || '';
    window.history.replaceState(null, '', '/restablecer');
    return token;
  });

  // motivo: 'inactividad' cuando lo cierra AvisoInactividad (el login lo explica).
  // Desde un botón llega el evento del clic, por eso se revisa que sea texto.
  const handleLogout = (motivo) => {
    setAvisoLogin(motivo === 'inactividad'
      ? { tipo: 'aviso', texto: 'Tu sesión se cerró por inactividad. Vuelve a iniciar sesión para continuar.' } : null);
    authApi.logout().catch(() => {}); // best-effort: el logout local sigue aunque falle la red
    // Se borra todo lo de la sesión; solo se conserva la preferencia visual del menú.
    let preferenciaMenu = null;
    try { preferenciaMenu = localStorage.getItem('menuCompacto'); } catch { /* sin almacenamiento */ }
    localStorage.clear();
    try { if (preferenciaMenu) localStorage.setItem('menuCompacto', preferenciaMenu); } catch { /* sin almacenamiento */ }
    sessionStorage.clear();
    setAuth(null);
    setActiveTab('clientes');
    setSidebarOpen(false);
    setResumen({ clientesRegistrados: 0, reservacionesActivas: 0, pagosDelMes: 0 });
  };

  const handleLoginSuccess = (token, agente) => {
    localStorage.setItem('token', token);
    localStorage.setItem('agente', JSON.stringify(agente));
    setAvisoLogin(null);
    setAuth(agente);
    setActiveTab(tabInicial(agente.rol));
  };

  useEffect(() => {
    setUnauthorizedHandler(handleLogout);
  }, []);

  // Colores del grupo de la empresa (database/catalogos/temas.js). Sin sesión
  // (login) o con superAdmin se queda Rutana, que es el tema de :root.
  useEffect(() => {
    const raiz = document.documentElement;
    const tema = auth && auth.rol !== 'superAdmin' ? normalizarTema(auth.tema) : null;
    if (tema && tema !== TEMA_PREDETERMINADO) raiz.dataset.tema = tema;
    else delete raiz.dataset.tema;
  }, [auth]);

  useEffect(() => {
    // superAdmin no tiene acceso a los datos de negocio de las empresas (el backend responde 403).
    if (!auth || auth.rol === 'superAdmin') return;
    let cancelado = false;
    (async () => {
      try {
        // Contadores calculados en el servidor (antes se descargaban listas completas).
        const r = await dashboardApi.resumen();
        if (!cancelado) setResumen(r);
      } catch (err) {
        console.error('No se pudo cargar el resumen:', err.message);
      }
    })();
    return () => { cancelado = true; };
  }, [activeTab, auth]);

  // Logo de la empresa del usuario para la barra lateral. El superAdmin y las
  // empresas sin logo ven el de la plataforma (Rutana). Los colores son los del
  // grupo de la empresa (ver el efecto del tema, arriba).
  // undefined = descargando (no se muestra nada para que no parpadee el de Rutana).
  const [logoEmpresa, setLogoEmpresa] = useState(undefined);
  // "Mi agencia" avisa cuando el Administrador cambia o quita el logo.
  const [versionLogo, setVersionLogo] = useState(0);
  useEffect(() => {
    const alCambiar = () => setVersionLogo(v => v + 1);
    window.addEventListener('rutana:logo-actualizado', alCambiar);
    return () => window.removeEventListener('rutana:logo-actualizado', alCambiar);
  }, []);
  useEffect(() => {
    if (!auth?.empresa) { setLogoEmpresa(null); return undefined; }
    setLogoEmpresa(undefined);
    let url = null;
    let cancelado = false;
    empresasApi.descargarLogo(auth.empresa)
      .then(blob => {
        if (cancelado) return;
        url = URL.createObjectURL(blob);
        setLogoEmpresa(url);
      })
      .catch(() => { if (!cancelado) setLogoEmpresa(null); }); // 404 = la empresa no tiene logo
    return () => {
      cancelado = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [auth?.empresa, versionLogo]);

  // Contador del menú "Mi día": pendientes vencidos + de hoy del usuario.
  const [pendientesUrgentes, setPendientesUrgentes] = useState(0);
  const cargarPendientesUrgentes = () => {
    pendientesApi.resumen().then(r => setPendientesUrgentes(r.vencidos + r.hoy)).catch(() => {});
  };
  useEffect(() => {
    if (!auth || auth.rol === 'superAdmin') { setPendientesUrgentes(0); return; }
    cargarPendientesUrgentes();
  }, [auth, activeTab]);

  // Contador del menú "Autorizaciones": pagos esperando autorización (solo Administrador).
  const [porAutorizar, setPorAutorizar] = useState(0);
  const cargarPorAutorizar = () => {
    autorizacionesApi.resumen().then(r => setPorAutorizar(r.total)).catch(() => {});
  };
  useEffect(() => {
    if (auth?.rol !== 'Administrador') { setPorAutorizar(0); return; }
    cargarPorAutorizar();
  }, [auth, activeTab]);
  const contadores = { pendientes: pendientesUrgentes, autorizaciones: porAutorizar };

  // Desde el seguimiento de un pago por autorizar (Mi día): abrir Autorizaciones con ese pago.
  const [autorizacionDe, setAutorizacionDe] = useState(null);
  useEffect(() => {
    const alPedir = (e) => {
      setAutorizacionDe(e.detail || null);
      setActiveTab('autorizaciones');
      setSidebarOpen(false);
      window.scrollTo({ top: 0 });
    };
    window.addEventListener('rutana:ir-autorizacion', alPedir);
    return () => window.removeEventListener('rutana:ir-autorizacion', alPedir);
  }, []);

  // Reservación que Cobranza manda preseleccionada al abrir Registro de Pagos,
  // y la pestaña con la que abre ('cobros' o 'proveedores').
  const [reservaParaAbonar, setReservaParaAbonar] = useState('');
  const [pestanaPagos, setPestanaPagos] = useState('cobros');
  // Cliente ({ id, nombre }) que Clientes manda preseleccionado al abrir Reservaciones.
  const [clienteParaReservar, setClienteParaReservar] = useState(null);
  // Desde la campana: abrir Reservaciones directo en la ficha de una reservación.
  // Es un objeto nuevo en cada clic para que vuelva a abrirse aunque sea la misma.
  const [fichaParaVer, setFichaParaVer] = useState(null);

  // Usuario cuyo "Mi día" abre el Administrador desde "Pendientes del equipo".
  const [diaDe, setDiaDe] = useState('');
  const verDiaDe = (idAgente) => {
    setDiaDe(idAgente);
    setActiveTab('midia');
    window.scrollTo({ top: 0 });
  };

  // Desde Agentes: abrir Pago de comisiones con ese agente ya elegido.
  const [comisionesDe, setComisionesDe] = useState('');
  const pagarComisionesDe = (idAgente) => {
    setComisionesDe(idAgente);
    setActiveTab('comisiones');
    window.scrollTo({ top: 0 });
  };

  const goTo = (key) => {
    setActiveTab(key);
    setDiaDe('');
    setComisionesDe('');
    setAutorizacionDe(null);
    setReservaParaAbonar('');
    setPestanaPagos('cobros');
    setClienteParaReservar(null);
    setFichaParaVer(null);
    setSidebarOpen(false);
  };

  const verReservacion = (idReservacion) => {
    setClienteParaReservar(null);
    setFichaParaVer({ id: idReservacion });
    setActiveTab('reservaciones');
    window.scrollTo({ top: 0 });
  };

  const abonarDesdeCobranza = (idReservacion) => {
    setReservaParaAbonar(idReservacion);
    setPestanaPagos('cobros');
    setActiveTab('pagos');
  };

  // Desde "Pago a Proveedores": Registro de Pagos → pestaña Proveedores.
  const pagarProveedorDesde = (idReservacion) => {
    setReservaParaAbonar(idReservacion);
    setPestanaPagos('proveedores');
    setActiveTab('pagos');
  };

  const reservarDesdeClientes = (cliente) => {
    setClienteParaReservar(cliente);
    setActiveTab('reservaciones');
  };

  if (tokenRestablecer !== null) {
    const terminar = ({ userId, restablecida } = {}) => {
      window.history.replaceState(null, '', '/');
      setTokenRestablecer(null);
      if (restablecida) {
        // La contraseña cambió: si había una sesión abierta en este navegador, se cierra.
        if (auth) handleLogout();
        setUsuarioLogin(userId || '');
        setAvisoLogin({ tipo: 'exito', texto: 'Tu contraseña se actualizó. Ya puedes iniciar sesión con la nueva.' });
      }
    };
    return <Restablecer token={tokenRestablecer} onTerminar={terminar} />;
  }

  if (!auth) {
    return <Login key={usuarioLogin} onSuccess={handleLoginSuccess} aviso={avisoLogin} usuarioInicial={usuarioLogin} />;
  }

  const navItemsVisibles = NAV_ITEMS.filter(item => !item.visible || item.visible(auth.rol));

  return (
    <div className="min-h-screen bg-brand-arena md:flex">
      <Avisos />
      <Confirmaciones />
      <AvisoInactividad onCerrarSesion={handleLogout} />
      {sidebarOpen && (
        <div className="fixed inset-0 bg-black/40 z-30 md:hidden" onClick={() => setSidebarOpen(false)} />
      )}

      {/* Sidebar. En computadora se puede compactar a una barra de íconos (menuCompacto);
          en celular siempre es el panel completo que se abre y se cierra. */}
      <aside className={`fixed md:static inset-y-0 left-0 z-40 w-64 shrink-0 flex flex-col text-white bg-gradient-to-b from-brand-noche to-brand-petroleo transition-all duration-200 overflow-y-auto overflow-x-hidden ${menuCompacto ? 'md:w-20' : ''} ${sidebarOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0'}`}>
        {/* Logo compacto (solo computadora con el menú compactado). */}
        {menuCompacto && (
          <div className="hidden md:flex justify-center py-6">
            {logoEmpresa
              ? <div className="h-12 w-12 rounded-xl bg-white shadow-sm flex items-center justify-center overflow-hidden p-1"><img src={logoEmpresa} alt="Logo de la empresa" className="max-w-full max-h-full object-contain" /></div>
              : <RutanaIsotipo size={40} color="#FFFFFF" />}
          </div>
        )}
        <div className={`flex items-center justify-between gap-3 px-6 py-6 ${menuCompacto ? 'md:hidden' : ''}`}>
          {logoEmpresa === undefined ? (
            <div className="flex-1 h-24" />
          ) : logoEmpresa ? (
            // Los logos de empresa suelen ser horizontales: recuadro en vez de círculo para no recortarlos.
            <div className="flex-1 min-w-0 h-24 rounded-2xl bg-white shadow-sm flex items-center justify-center overflow-hidden p-2">
              <img src={logoEmpresa} alt="Logo de la empresa" className="max-w-full max-h-full object-contain" />
            </div>
          ) : (
            <div className="flex-1 min-w-0 h-24 flex items-center">
              <RutanaLogo variante="blanco" alto={40} />
            </div>
          )}
          <button className="md:hidden text-white/80" onClick={() => setSidebarOpen(false)}>
            <X size={20} />
          </button>
        </div>

        <nav className={`flex-1 py-2 space-y-1 ${menuCompacto ? 'px-4 md:px-3' : 'px-4'}`}>
          {navItemsVisibles.map(({ key, label, icon: Icon, contador }) => {
            const n = contador ? contadores[contador] : 0;
            const etiqueta = !n ? label : contador === 'autorizaciones' ? `${label} · ${n} por autorizar` : `${label} · ${n} vencido(s) o para hoy`;
            return (
            <button
              key={key}
              onClick={() => goTo(key)}
              title={menuCompacto ? etiqueta : undefined}
              aria-label={etiqueta}
              className={`relative w-full flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition ${menuCompacto ? 'md:justify-center md:px-0' : ''} ${
                activeTab === key
                  ? 'bg-white text-brand-noche shadow-sm'
                  : 'text-white/75 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Icon size={18} className={`shrink-0 ${activeTab === key ? 'text-brand-coral' : ''}`} />
              <span className={`whitespace-nowrap ${menuCompacto ? 'md:hidden' : ''}`}>{label}</span>
              {n > 0 && (
                <span className={`ml-auto rounded-full bg-red-600 px-2 py-0.5 text-2xs font-bold text-white ${menuCompacto ? 'md:absolute md:right-1 md:top-1 md:ml-0 md:px-1.5' : ''}`}>
                  {n > 99 ? '99+' : n}
                </span>
              )}
            </button>
            );
          })}
        </nav>

        {/* Con el logo de la empresa arriba, la marca de la plataforma queda como firma. */}
        <div className={`px-6 py-5 min-h-[64px] shrink-0 flex items-end ${menuCompacto ? 'md:hidden' : ''}`}>
          {logoEmpresa && (
            <div className="flex items-center gap-2 text-2xs uppercase tracking-wider text-white/50">
              con tecnología de <RutanaLogo variante="blanco" slogan={false} alto={16} className="opacity-80 normal-case tracking-normal" />
            </div>
          )}
        </div>

        <button onClick={handleLogout} title={menuCompacto ? 'Cerrar sesión' : undefined} aria-label="Cerrar sesión"
          className={`shrink-0 flex items-center gap-3 px-6 py-5 text-sm font-medium text-white/75 hover:text-white hover:bg-white/10 border-t border-white/10 ${menuCompacto ? 'md:justify-center md:px-0' : ''}`}>
          <LogOut size={18} className="shrink-0" />
          <span className={`whitespace-nowrap ${menuCompacto ? 'md:hidden' : ''}`}>Cerrar sesión</span>
        </button>
      </aside>

      {/* Right column: header + content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 flex items-center justify-between gap-4 bg-white px-4 md:px-8 py-4 shadow-sm border-b border-slate-200">
          <div className="flex items-center gap-3">
            <button className="md:hidden text-slate-500" onClick={() => setSidebarOpen(true)}>
              <Menu size={22} />
            </button>
            <button onClick={alternarMenuCompacto} className="hidden md:block text-slate-400 hover:text-slate-600"
              title={menuCompacto ? 'Mostrar menú' : 'Ocultar menú'} aria-label={menuCompacto ? 'Mostrar menú' : 'Ocultar menú'} aria-expanded={!menuCompacto}>
              {menuCompacto ? <PanelLeftOpen size={20} /> : <PanelLeftClose size={20} />}
            </button>
            <h2 className="text-lg font-semibold text-slate-700">{PAGE_TITLES[activeTab]}</h2>
          </div>
          <div className="flex items-center gap-4">
            {/* El superAdmin no tiene reservaciones: sin campana de viajes. */}
            {auth.rol !== 'superAdmin' && <CampanaViajes auth={auth} onAbonar={abonarDesdeCobranza} onVer={verReservacion} />}
            <MenuUsuario auth={auth} onLogout={handleLogout} />
          </div>
        </header>

        <div className="flex-1 flex flex-col xl:flex-row gap-6 p-4 md:p-8">
          <main className="flex-1 min-w-0">
            {activeTab === 'dashboard' && auth.rol === 'Administrador' && <Dashboard />}
            {activeTab === 'inicio' && auth.rol === 'Agente' && <MiPanel nombre={auth.nombre} onAbonar={abonarDesdeCobranza} onIr={goTo} onCambioPendientes={cargarPendientesUrgentes} />}
            {activeTab === 'clientes' && auth.rol !== 'superAdmin' && <Clientes onGenerarReservacion={reservarDesdeClientes} />}
            {activeTab === 'prospectos' && auth.rol !== 'superAdmin' && <Prospectos />}
            {activeTab === 'empresas' && auth.rol === 'superAdmin' && <Empresas />}
            {activeTab === 'proveedores' && auth.rol !== 'superAdmin' && <Proveedores />}
            {activeTab === 'reservaciones' && auth.rol !== 'superAdmin' && <Reservaciones clienteInicial={clienteParaReservar} fichaInicial={fichaParaVer} onAbonar={abonarDesdeCobranza} onPagarProveedor={pagarProveedorDesde} />}
            {activeTab === 'pagos' && auth.rol !== 'superAdmin' && <Pagos reservaInicial={reservaParaAbonar} pestanaInicial={pestanaPagos} />}
            {activeTab === 'cobranza' && auth.rol !== 'superAdmin' && <Cobranza onAbonar={abonarDesdeCobranza} />}
            {activeTab === 'pagoProveedores' && auth.rol !== 'superAdmin' && <PagoProveedores onPagar={pagarProveedorDesde} />}
            {activeTab === 'midia' && auth.rol !== 'superAdmin' && <MiDia key={diaDe} agenteInicial={diaDe} onCambioPendientes={cargarPendientesUrgentes} onIr={goTo} />}
            {activeTab === 'equipo' && auth.rol === 'Administrador' && <EquipoPendientes onVerDia={verDiaDe} onCambioPendientes={cargarPendientesUrgentes} />}
            {activeTab === 'agentes' && auth.rol !== 'Agente' && <Agentes onPagarComisiones={pagarComisionesDe} />}
            {activeTab === 'comisiones' && auth.rol === 'Administrador' && <PagoComisiones key={comisionesDe} agenteInicial={comisionesDe} />}
            {activeTab === 'miAgencia' && auth.rol === 'Administrador' && <MiAgencia />}
            {activeTab === 'autorizaciones' && auth.rol === 'Administrador' && (
              <Autorizaciones key={autorizacionDe?.pago || 'todas'} pagoInicial={autorizacionDe} onCambio={() => { cargarPorAutorizar(); cargarPendientesUrgentes(); }} />
            )}
          </main>

          {/* Right panel: promo + resumen */}
          <aside className={`w-full xl:w-72 shrink-0 flex-col gap-6 ${PANTALLA_COMPLETA.has(activeTab) ? 'hidden' : 'flex'}`}>
            <div className="relative rounded-2xl overflow-hidden bg-gradient-to-br from-brand-noche to-brand-petroleo p-6 min-h-[220px] flex flex-col justify-between shadow-sm">
              <img src={isotipoBlanco} alt="" aria-hidden="true" className="absolute -bottom-6 -left-6 w-36 opacity-20 pointer-events-none select-none" />
              <div />
              <p className="relative text-white text-center italic font-medium leading-snug">
                "Viajar es la única cosa que compras y te hace más rico."
              </p>
            </div>

            <div className={`bg-white rounded-2xl shadow-sm border border-slate-100 p-5 ${auth.rol === 'superAdmin' ? 'hidden' : ''}`}>
              <h3 className="text-sm font-bold text-slate-700 mb-4">{resumen.alcance === 'cartera' ? 'Mi resumen' : 'Resumen de la agencia'}</h3>
              <div className="space-y-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-brand-petroleo text-white flex items-center justify-center shrink-0">
                    <Users2 size={18} />
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">{resumen.alcance === 'cartera' ? 'Mis clientes' : 'Clientes registrados'}</div>
                    <div className="text-lg font-bold text-slate-800">{resumen.clientesRegistrados}</div>
                  </div>
                </div>
                {auth.rol !== 'superAdmin' && (<>
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-brand-coral text-white flex items-center justify-center shrink-0">
                    <Compass size={18} />
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">{resumen.alcance === 'cartera' ? 'Mis reservaciones activas' : 'Reservaciones activas'}</div>
                    <div className="text-lg font-bold text-slate-800">{resumen.reservacionesActivas}</div>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-brand-coralClaro text-brand-noche flex items-center justify-center shrink-0">
                    <DollarSign size={18} />
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">{resumen.alcance === 'cartera' ? 'Cobrado este mes (mi cartera)' : 'Pagos este mes'}</div>
                    <div className="text-lg font-bold text-slate-800">
                      ${resumen.pagosDelMes.toLocaleString('es-MX', { maximumFractionDigits: 0 })} MXN
                    </div>
                    <MasUSD monto={resumen.pagosDelMesUSD} />
                  </div>
                </div>
                </>)}
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
