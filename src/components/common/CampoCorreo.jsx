import React, { useState } from 'react';
import { Mail } from 'lucide-react';
import { limpiarCorreo, esCorreoValido, CARACTERES_CORREO, MAX_CORREO } from '../../../database/validaciones/correo.js';

// Campo de correo electrónico de todos los formularios (Agentes, Clientes,
// Prospectos, Empresas, Mi agencia…). La regla vive en
// database/validaciones/correo.js, la misma que valida el servidor.
//
// - Al escribir (o pegar) pasa a minúsculas y quita lo no permitido; si quitó
//   algo, lo explica bajo el campo.
// - Al salir del campo, si el correo está incompleto (p. ej. "juan@agencia"),
//   lo marca. Antes de guardar, el formulario llama a errorCorreo().
//
// onCambio recibe el correo ya limpio.
const INPUT = 'mt-1 w-full p-2.5 pr-9 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-petroleo focus:border-brand-petroleo';
const LABEL = 'block text-sm font-semibold text-slate-700';

export default function CampoCorreo({
  id, valor, onCambio, etiqueta = 'Correo electrónico', placeholder = 'Ej. juan.perez@correo.com',
  ayuda = '', requerido = false, className = '',
}) {
  const [quitado, setQuitado] = useState(false);
  const [escribiendo, setEscribiendo] = useState(false);
  const idCampo = id || `correo-${etiqueta.replace(/\W+/g, '-').toLowerCase()}`;
  const invalido = Boolean(valor) && !esCorreoValido(valor) && !escribiendo;

  const cambiar = (e) => {
    const texto = e.target.value;
    const limpio = limpiarCorreo(texto);
    setQuitado(limpio !== texto.toLowerCase());
    onCambio(limpio);
  };

  let nota = ayuda ? { texto: ayuda, aviso: false } : null;
  if (invalido) nota = { texto: 'Correo incompleto: debe tener la forma usuario@dominio.com.', aviso: true };
  if (quitado) nota = { texto: `${CARACTERES_CORREO}.`, aviso: true };

  return (
    <div className={className}>
      <label htmlFor={idCampo} className={LABEL}>{etiqueta}{requerido && ' *'}</label>
      <div className="relative">
        <input id={idCampo} type="text" inputMode="email" maxLength={MAX_CORREO} required={requerido}
          autoComplete="off" spellCheck={false} autoCapitalize="none" placeholder={placeholder}
          aria-invalid={invalido} aria-describedby={nota ? `${idCampo}-nota` : undefined}
          className={`${INPUT} ${invalido ? 'border-amber-400' : ''}`}
          value={valor || ''} onChange={cambiar}
          onFocus={() => setEscribiendo(true)}
          onBlur={() => { setEscribiendo(false); setQuitado(false); }} />
        <Mail size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
      </div>
      {nota && (
        <p id={`${idCampo}-nota`} aria-live="polite" className={`mt-1 text-xs ${nota.aviso ? 'font-medium text-amber-700' : 'text-slate-500'}`}>{nota.texto}</p>
      )}
    </div>
  );
}
