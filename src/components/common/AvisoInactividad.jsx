import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Clock, LogOut } from 'lucide-react';
import { authApi } from '../../api';

// Cierre de sesión por inactividad: a los 18 minutos sin usar la app aparece
// un aviso con cuenta regresiva de 2 minutos; si nadie presiona "Seguir
// conectado", la sesión se cierra a los 20 minutos.
//
// - Actividad = mover el mouse, teclear, hacer clic, tocar o desplazarse. Las
//   consultas automáticas de la app (contadores) no cuentan.
// - La última actividad se comparte entre pestañas (localStorage): trabajar en
//   una pestaña mantiene viva la sesión en las demás, y "Seguir conectado" en
//   una quita el aviso en todas.
// - Mientras hay actividad se pide un token nuevo como máximo una vez por
//   minuto (el servidor da tokens de 22 minutos; ver server/middleware/auth.js),
//   así que el servidor también rechaza una sesión abandonada.
// - Los tiempos se calculan con la hora real, no contando segundos: si la
//   computadora se suspendió más de 20 minutos, al despertar se cierra.
// VITE_MINUTOS_INACTIVIDAD solo sirve para probar en local (npm run dev); en
// la versión publicada siempre son 20.
const minutosPrueba = import.meta.env?.DEV && Number(import.meta.env.VITE_MINUTOS_INACTIVIDAD);
export const MINUTOS_INACTIVIDAD = minutosPrueba > 0 ? minutosPrueba : 20;
const LIMITE_MS = MINUTOS_INACTIVIDAD * 60 * 1000;
const AVISO_MS = 2 * 60 * 1000;
const RENOVAR_CADA_MS = 60 * 1000;
const REGISTRAR_CADA_MS = 5 * 1000;

const CLAVE_ACTIVIDAD = 'ultimaActividad';
const CLAVE_RENOVACION = 'ultimaRenovacion';
const EVENTOS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'];

const leer = (clave) => { try { return Number(localStorage.getItem(clave)) || 0; } catch { return 0; } };
const escribir = (clave, valor) => { try { localStorage.setItem(clave, String(valor)); } catch { /* sin almacenamiento */ } };
const hayToken = () => { try { return Boolean(localStorage.getItem('token')); } catch { return true; } };

const formato = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export default function AvisoInactividad({ onCerrarSesion }) {
  // ms que faltan para el cierre; null = sin aviso.
  const [restante, setRestante] = useState(null);
  const avisoVisible = useRef(false);
  const ultimaLocal = useRef(Date.now()); // respaldo si el navegador no deja usar localStorage
  const renovando = useRef(false);
  const cerrado = useRef(false);
  const cerrarRef = useRef(onCerrarSesion);
  cerrarRef.current = onCerrarSesion;
  const seguirRef = useRef(null);

  const cerrar = useCallback((motivo) => {
    if (cerrado.current) return;
    cerrado.current = true;
    cerrarRef.current(motivo);
  }, []);

  const renovar = useCallback(async (forzar) => {
    if (renovando.current) return;
    if (!forzar && Date.now() - leer(CLAVE_RENOVACION) < RENOVAR_CADA_MS) return;
    renovando.current = true;
    try {
      const { token } = await authApi.renovar();
      if (cerrado.current) return;
      localStorage.setItem('token', token);
      escribir(CLAVE_RENOVACION, Date.now());
    } catch {
      // Un 401 ya cierra la sesión (api.js). Si falló la red, se reintenta con la siguiente actividad.
    } finally {
      renovando.current = false;
    }
  }, []);

  const marcarActividad = useCallback(() => {
    const ahora = Date.now();
    ultimaLocal.current = ahora;
    escribir(CLAVE_ACTIVIDAD, ahora);
  }, []);

  const revisar = useCallback(() => {
    if (cerrado.current) return;
    if (!hayToken()) { cerrar(); return; } // se cerró la sesión en otra pestaña
    const inactivo = Date.now() - Math.max(leer(CLAVE_ACTIVIDAD), ultimaLocal.current);
    if (inactivo >= LIMITE_MS) { cerrar('inactividad'); return; }
    if (inactivo >= LIMITE_MS - AVISO_MS) {
      avisoVisible.current = true;
      setRestante(LIMITE_MS - inactivo);
    } else if (avisoVisible.current) {
      // Otra pestaña registró actividad o presionó "Seguir conectado".
      avisoVisible.current = false;
      setRestante(null);
    }
  }, [cerrar]);

  useEffect(() => {
    // Al abrir o recargar la app: si la última actividad guardada ya pasó el
    // límite (p. ej. se cerró el navegador sin cerrar sesión), se cierra.
    const guardada = leer(CLAVE_ACTIVIDAD);
    if (guardada && Date.now() - guardada >= LIMITE_MS) { cerrar('inactividad'); return undefined; }
    marcarActividad();
    renovar(false);

    const alActuar = () => {
      // Con el aviso abierto solo cuenta el botón "Seguir conectado".
      if (avisoVisible.current || cerrado.current) return;
      if (Date.now() - ultimaLocal.current < REGISTRAR_CADA_MS) return;
      marcarActividad();
      renovar(false);
    };
    EVENTOS.forEach(e => window.addEventListener(e, alActuar, { passive: true, capture: true }));
    document.addEventListener('visibilitychange', revisar);
    const intervalo = setInterval(revisar, 1000);
    return () => {
      EVENTOS.forEach(e => window.removeEventListener(e, alActuar, { capture: true }));
      document.removeEventListener('visibilitychange', revisar);
      clearInterval(intervalo);
    };
  }, [cerrar, marcarActividad, renovar, revisar]);

  const visible = restante !== null;

  // Con el aviso abierto: foco en "Seguir conectado" y la cuenta regresiva en
  // el título de la pestaña (por si el usuario está en otra pestaña).
  useEffect(() => {
    if (!visible) return undefined;
    seguirRef.current?.focus();
    const tituloOriginal = document.title;
    return () => { document.title = tituloOriginal; };
  }, [visible]);
  useEffect(() => {
    if (visible) document.title = `⏱ ${formato(restante)} · Tu sesión se cerrará`;
  }, [visible, restante]);

  const seguirConectado = () => {
    avisoVisible.current = false;
    setRestante(null);
    marcarActividad();
    renovar(true);
  };

  if (!visible) return null;
  const avance = Math.max(0, Math.min(1, restante / AVISO_MS));

  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center bg-black/50 p-4 pt-20 sm:pt-28">
      <div role="alertdialog" aria-modal="true" aria-labelledby="aviso-inactividad-titulo" aria-describedby="aviso-inactividad-texto"
        className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-xl animate-fadeIn">
        <div className="flex items-center gap-3 bg-gradient-to-r from-brand-noche to-brand-petroleo px-6 py-4 text-white">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-coral">
            <Clock size={20} />
          </div>
          <h2 id="aviso-inactividad-titulo" className="text-base font-bold leading-tight">¿Sigues ahí?</h2>
        </div>

        <div className="space-y-4 px-6 py-5">
          <p id="aviso-inactividad-texto" className="text-sm text-slate-600">
            Por seguridad, tu sesión se cerrará por inactividad. Lo que no hayas guardado se perderá.
          </p>
          <div className="text-center">
            <p className="text-2xs font-semibold uppercase tracking-wide text-slate-400">Se cerrará en</p>
            <p className="mt-1 text-4xl font-bold tabular-nums text-brand-noche" aria-live="off">{formato(restante)}</p>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-slate-100">
            <div className="h-full rounded-full bg-brand-coral transition-[width] duration-1000 ease-linear" style={{ width: `${avance * 100}%` }} />
          </div>
        </div>

        <div className="flex justify-end gap-3 border-t border-slate-100 bg-slate-50 px-6 py-3">
          <button onClick={() => cerrar()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-white px-4 py-2 text-sm font-semibold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100">
            <LogOut size={15} /> Cerrar sesión
          </button>
          <button ref={seguirRef} onClick={seguirConectado}
            className="rounded-lg bg-brand-coral px-4 py-2 text-sm font-semibold text-white shadow-sm hover:brightness-90">
            Seguir conectado
          </button>
        </div>
      </div>
    </div>
  );
}
