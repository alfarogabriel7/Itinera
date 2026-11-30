import React, { useEffect, useState } from 'react';
import { authApi } from '../api';
import { PantallaAcceso } from './Login';
import IndicadorPassword, { CoincidenciaPassword } from './common/IndicadorPassword';
import { Eye, EyeOff, KeyRound, ArrowLeft, Lock } from 'lucide-react';

// La misma regla que valida el backend (database/models/Agente.js).
const PASSWORD_REGEX = /^(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;
const inputClass = 'mt-1 w-full p-2.5 pr-9 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-petroleo focus:border-brand-petroleo';
const botonPrincipal = 'w-full inline-flex items-center justify-center gap-2 bg-brand-petroleo hover:bg-brand-noche disabled:opacity-60 text-white px-4 py-2.5 rounded-lg text-sm font-semibold shadow-sm transition mt-2';

// Pantalla del enlace del correo: /restablecer?token=…
// onTerminar({ userId, restablecida }) regresa al login.
export default function Restablecer({ token, onTerminar }) {
  const [estado, setEstado] = useState('validando'); // 'validando' | 'valido' | 'invalido'
  const [datos, setDatos] = useState({ nombre: '', userId: '' });
  const [password, setPassword] = useState('');
  const [confirmacion, setConfirmacion] = useState('');
  const [ver, setVer] = useState(false);
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    let cancelado = false;
    authApi.validarEnlace(token)
      .then(r => { if (cancelado) return; if (r.valido) { setDatos(r); setEstado('valido'); } else setEstado('invalido'); })
      .catch(() => { if (!cancelado) setEstado('invalido'); });
    return () => { cancelado = true; };
  }, [token]);

  const guardar = async (e) => {
    e.preventDefault();
    setError('');
    if (!PASSWORD_REGEX.test(password)) { setError('La contraseña debe tener al menos 8 caracteres, una mayúscula, un número y un carácter especial.'); return; }
    if (password !== confirmacion) { setError('Las contraseñas no coinciden.'); return; }
    setGuardando(true);
    try {
      const r = await authApi.restablecer(token, password);
      onTerminar({ userId: r.userId, restablecida: true });
    } catch (err) {
      setError(err.message);
      if (/ya no es válido/.test(err.message)) setEstado('invalido');
    } finally {
      setGuardando(false);
    }
  };

  const volver = (
    <button type="button" onClick={() => onTerminar({})}
      className="mt-4 w-full inline-flex items-center justify-center gap-1.5 text-sm font-semibold text-brand-petroleo hover:text-brand-noche">
      <ArrowLeft size={15} /> Volver a iniciar sesión
    </button>
  );

  if (estado === 'validando') {
    return <PantallaAcceso><p className="text-sm text-slate-500 text-center py-6">Revisando el enlace...</p></PantallaAcceso>;
  }

  if (estado === 'invalido') {
    return (
      <PantallaAcceso>
        <h1 className="text-xl font-bold text-brand-noche text-center">El enlace ya no es válido</h1>
        <p className="text-sm text-slate-600 text-center mt-2">Venció (dura 30 minutos), ya se usó o pediste uno más reciente. Pide un enlace nuevo desde "¿Olvidaste tu contraseña?".</p>
        {volver}
      </PantallaAcceso>
    );
  }

  const campo = (valor, alCambiar, placeholder) => (
    <div className="relative">
      <input type={ver ? 'text' : 'password'} required minLength={8} autoComplete="new-password" placeholder={placeholder}
        className={inputClass} value={valor} onChange={e => alCambiar(e.target.value)} />
      <Lock size={16} className="absolute right-9 top-1/2 -translate-y-1/2 text-slate-400" />
      <button type="button" onClick={() => setVer(v => !v)} aria-label={ver ? 'Ocultar contraseña' : 'Ver contraseña'}
        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">
        {ver ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
    </div>
  );

  return (
    <PantallaAcceso>
      <h1 className="text-xl font-bold text-brand-noche text-center">Elige tu nueva contraseña</h1>
      <p className="text-sm text-slate-500 text-center mb-6">Hola, {datos.nombre}. Usuario <span className="font-mono">{datos.userId}</span>.</p>
      {error && <div role="alert" className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-xl px-4 py-2.5 mb-4">{error}</div>}
      <form onSubmit={guardar} className="space-y-4">
        {/* Para que el gestor de contraseñas del navegador la asocie al usuario. */}
        <input type="text" name="username" autoComplete="username" value={datos.userId} readOnly hidden />
        <div>
          <label className="block text-sm font-semibold text-slate-700">Nueva contraseña</label>
          {campo(password, setPassword, 'Mínimo 8 caracteres')}
          <IndicadorPassword password={password} datosPersonales={[datos.nombre, datos.userId]} />
        </div>
        <div>
          <label className="block text-sm font-semibold text-slate-700">Confirmar contraseña</label>
          {campo(confirmacion, setConfirmacion, 'Repite la contraseña')}
          <CoincidenciaPassword password={password} confirmacion={confirmacion} />
        </div>
        <p className="text-xs text-slate-500">Al guardarla se cerrarán las sesiones que tengas abiertas en otros equipos.</p>
        <button type="submit" disabled={guardando} className={botonPrincipal}>
          <KeyRound size={16} /> {guardando ? 'Guardando...' : 'Guardar contraseña'}
        </button>
      </form>
      {volver}
    </PantallaAcceso>
  );
}
