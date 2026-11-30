import React, { useState } from 'react';
import { authApi } from '../api';
import RutanaLogo from './common/RutanaLogo';
import isotipoBlanco from '../assets/rutana-isotipo-blanco.svg';
import { AtSign, Eye, EyeOff, LogIn, ArrowLeft, Send, MailCheck } from 'lucide-react';

const inputClass = 'mt-1 w-full p-2.5 pr-9 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-petroleo focus:border-brand-petroleo';
const botonPrincipal = 'w-full inline-flex items-center justify-center gap-2 bg-brand-petroleo hover:bg-brand-noche disabled:opacity-60 text-white px-4 py-2.5 rounded-lg text-sm font-semibold shadow-sm transition mt-2';

// Marco de las pantallas sin sesión (login, recuperar y restablecer contraseña).
export function PantallaAcceso({ children }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-brand-noche to-brand-petroleo p-4 relative overflow-hidden">
      {/* La «R de ruta» de Rutana (trayecto punteado → destino coral) como fondo. */}
      <img src={isotipoBlanco} alt="" aria-hidden="true" className="absolute -bottom-16 -right-16 w-96 opacity-10 pointer-events-none select-none" />
      <div className="relative w-full max-w-sm bg-white rounded-2xl shadow-xl p-8">
        <div className="flex justify-center mb-6">
          <RutanaLogo alto={44} />
        </div>
        {children}
      </div>
    </div>
  );
}

// aviso: { tipo: 'aviso' | 'exito', texto } que se muestra arriba del formulario
// (p. ej. sesión cerrada por inactividad o contraseña restablecida).
export default function Login({ onSuccess, aviso = null, usuarioInicial = '' }) {
  const [modo, setModo] = useState('login'); // 'login' | 'olvide' | 'enviado'
  const [userId, setUserId] = useState(usuarioInicial);
  const [password, setPassword] = useState('');
  const [verPassword, setVerPassword] = useState(false);
  const [error, setError] = useState('');
  const [mensaje, setMensaje] = useState('');
  const [cargando, setCargando] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setCargando(true);
    try {
      const { token, agente } = await authApi.login(userId.trim().toLowerCase(), password);
      onSuccess(token, agente);
    } catch (err) {
      setError(err.message);
    } finally {
      setCargando(false);
    }
  };

  const pedirEnlace = async (e) => {
    e.preventDefault();
    setError('');
    setCargando(true);
    try {
      const r = await authApi.olvide(userId.trim().toLowerCase());
      setMensaje(r.mensaje);
      setModo('enviado');
    } catch (err) {
      setError(err.message);
    } finally {
      setCargando(false);
    }
  };

  const irA = (nuevo) => { setError(''); setModo(nuevo); };

  const campoUsuario = (
    <div>
      <label className="block text-sm font-semibold text-slate-700">Usuario</label>
      <div className="relative">
        <input type="text" required autoFocus placeholder="Ej. juan.perez" autoComplete="username"
          className={inputClass} value={userId} onChange={e => setUserId(e.target.value)} />
        <AtSign size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
      </div>
    </div>
  );

  const cajaError = error && (
    <div role="alert" className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-xl px-4 py-2.5 mb-4">{error}</div>
  );

  if (modo === 'enviado') {
    return (
      <PantallaAcceso>
        <div className="flex justify-center mb-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-brand-coral text-white"><MailCheck size={24} /></div>
        </div>
        <h1 className="text-xl font-bold text-brand-noche text-center">Revisa tu correo</h1>
        <p role="status" className="text-sm text-slate-600 text-center mt-2 mb-2">{mensaje}</p>
        <p className="text-xs text-slate-500 text-center mb-6">El enlace vence en 30 minutos. Si no tienes un correo registrado, pide a tu administrador que te asigne una contraseña nueva.</p>
        <button type="button" onClick={() => irA('login')} className={botonPrincipal}>
          <ArrowLeft size={16} /> Volver a iniciar sesión
        </button>
      </PantallaAcceso>
    );
  }

  if (modo === 'olvide') {
    return (
      <PantallaAcceso>
        <h1 className="text-xl font-bold text-brand-noche text-center">¿Olvidaste tu contraseña?</h1>
        <p className="text-sm text-slate-500 text-center mb-6">Escribe tu usuario y te enviaremos un enlace al correo que tienes registrado.</p>
        {cajaError}
        <form onSubmit={pedirEnlace} className="space-y-4">
          {campoUsuario}
          <button type="submit" disabled={cargando} className={botonPrincipal}>
            <Send size={16} /> {cargando ? 'Enviando...' : 'Enviar enlace'}
          </button>
        </form>
        <button type="button" onClick={() => irA('login')}
          className="mt-4 w-full inline-flex items-center justify-center gap-1.5 text-sm font-semibold text-brand-petroleo hover:text-brand-noche">
          <ArrowLeft size={15} /> Volver a iniciar sesión
        </button>
      </PantallaAcceso>
    );
  }

  return (
    <PantallaAcceso>
      <h1 className="text-xl font-bold text-brand-noche text-center">Iniciar sesión</h1>
      <p className="text-sm text-slate-500 text-center mb-6">Accede con tu usuario de agente.</p>

      {aviso?.texto && !error && (
        <div role="status" className={`text-sm rounded-xl px-4 py-2.5 mb-4 border ${aviso.tipo === 'exito'
          ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-amber-50 border-amber-200 text-amber-800'}`}>{aviso.texto}</div>
      )}
      {cajaError}

      <form onSubmit={handleSubmit} className="space-y-4">
        {campoUsuario}

        <div>
          <div className="flex items-baseline justify-between">
            <label className="block text-sm font-semibold text-slate-700">Contraseña</label>
            <button type="button" onClick={() => irA('olvide')} className="text-xs font-semibold text-brand-petroleo hover:text-brand-noche hover:underline">
              ¿Olvidaste tu contraseña?
            </button>
          </div>
          <div className="relative">
            <input type={verPassword ? 'text' : 'password'} required placeholder="Tu contraseña" autoComplete="current-password"
              className={inputClass} value={password} onChange={e => setPassword(e.target.value)} />
            <button type="button" onClick={() => setVerPassword(v => !v)} aria-label={verPassword ? 'Ocultar contraseña' : 'Ver contraseña'}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">
              {verPassword ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </div>

        <button type="submit" disabled={cargando} className={botonPrincipal}>
          <LogIn size={16} /> {cargando ? 'Ingresando...' : 'Ingresar'}
        </button>
      </form>
    </PantallaAcceso>
  );
}
