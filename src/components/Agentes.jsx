import React, { useMemo, useState } from 'react';
import { agentesApi, empresasApi } from '../api';
import { obtenerSesion } from '../utils/sesion';
import PageHeader from './common/PageHeader';
import Paginacion, { SelectorPorPagina } from './common/Paginacion';
import SelectorRemoto from './common/SelectorRemoto';
import IndicadorPassword, { CoincidenciaPassword } from './common/IndicadorPassword';
import { useListadoRemoto } from '../hooks/useListadoRemoto';
import { UserCog, Plus, X, Save, Search, Pencil, Trash2, Lock, Eye, EyeOff, AtSign, BadgePercent } from 'lucide-react';
import CampoCorreo from './common/CampoCorreo';
import { errorCorreo } from '../../database/validaciones/correo.js';
import { avisarExito, avisarError } from '../utils/avisos';
import ListadoAdaptable from './common/ListadoAdaptable';
import { confirmar } from '../utils/confirmar';
import { limpiar as limpiarMonto } from './common/CampoMonto';

const estatusAgente = (a) => (
  <span className={`px-2 py-1 rounded-full text-xs font-semibold ${a.estatus === 'Activo' ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>
    {a.estatus}
  </span>
);

const EMPTY_FORM = { _id: null, nombre: '', userId: '', correo: '', rol: 'Agente', empresa: '', empresaNombre: '', estatus: 'Activo', password: '', confirmPassword: '', porcentajeComision: '' };

const porcentaje = (n) => `${Number(n || 0).toLocaleString('es-MX', { maximumFractionDigits: 2 })} %`;

// Debe reflejar la misma regla que valida el backend (database/models/Agente.js):
// mínimo 8 caracteres, al menos una mayúscula, un número y un carácter especial.
const PASSWORD_REGEX = /^(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;
const inputClass = 'mt-1 w-full p-2.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-petroleo focus:border-brand-petroleo';
const labelClass = 'block text-sm font-semibold text-slate-700';

// onPagarComisiones(idAgente): abre "Pago de comisiones" con ese agente (solo Administrador).
export default function Agentes({ onPagarComisiones }) {
  const sesion = obtenerSesion();
  const esSuperAdmin = sesion?.rol === 'superAdmin';
  const esAdministrador = sesion?.rol === 'Administrador';
  const puedeCrear = esSuperAdmin || esAdministrador;
  // superAdmin solo da de alta Administradores (eligiendo empresa);
  // un Administrador solo da de alta Agentes (la empresa se toma de su sesión).
  const rolFijo = esSuperAdmin ? 'Administrador' : esAdministrador ? 'Agente' : '';

  const formVacio = () => ({ ...EMPTY_FORM, rol: rolFijo });

  const [guardando, setGuardando] = useState(false);
  const [form, setForm] = useState(formVacio);
  const [verPassword, setVerPassword] = useState(false);
  const [verConfirmPassword, setVerConfirmPassword] = useState(false);

  const esEdicion = Boolean(form._id);

  // Listado paginado y filtrado en el servidor.
  const listado = useListadoRemoto(params => agentesApi.list(params), { porPaginaInicial: 10 });
  const cargarAgentes = listado.recargar;
  const { error } = listado;

  // El selector de empresa (solo superAdmin) busca en el servidor entre las empresas activas.
  const buscarEmpresas = (q) => empresasApi.list({ q, estatus: 'Activo', orden: 'nombre', porPagina: 15 }).then(r => r.datos);

  // El rol también queda fijo según quién está creando; al editar un registro con
  // otro rol (p.ej. un superAdmin abriendo un Agente ya existente) lo dejamos visible.
  const opcionesRol = useMemo(() => {
    const base = rolFijo ? [rolFijo] : [];
    if (form.rol && !base.includes(form.rol)) return [...base, form.rol];
    return base;
  }, [rolFijo, form.rol]);


  const resetForm = () => {
    setForm(formVacio());
    setVerPassword(false);
    setVerConfirmPassword(false);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (!esEdicion && !form.password) {
      avisarError('La contraseña es obligatoria para un nuevo agente.');
      return;
    }
    if (form.password && !PASSWORD_REGEX.test(form.password)) {
      avisarError('La contraseña debe tener al menos 8 caracteres, una mayúscula, un número y un carácter especial.');
      return;
    }
    const problemaCorreo = errorCorreo(form.correo);
    if (problemaCorreo) {
      avisarError(problemaCorreo);
      return;
    }
    if (form.password !== form.confirmPassword) {
      avisarError('Las contraseñas no coinciden.');
      return;
    }
    if (!esEdicion && esSuperAdmin && !form.empresa) {
      avisarError('Selecciona la empresa para el administrador.');
      return;
    }

    const { _id, confirmPassword, password, empresaNombre, porcentajeComision, ...resto } = form;
    const payload = password ? { ...resto, password } : resto;
    // Solo el Administrador fija el % de comisión del agente (el servidor también lo valida).
    if (esAdministrador) payload.porcentajeComision = Number(porcentajeComision) || 0;

    setGuardando(true);
    try {
      if (_id) {
        await agentesApi.update(_id, payload);
      } else {
        await agentesApi.create(payload);
      }
      resetForm();
      await cargarAgentes();
      avisarExito(_id ? 'Datos del usuario actualizados correctamente.' : 'Usuario registrado correctamente.');
    } catch (err) {
      avisarError(err.message);
    } finally {
      setGuardando(false);
    }
  };

  const handleEditar = (agente) => setForm({
    ...formVacio(),
    ...agente,
    correo: agente.correo || '',
    empresa: agente.empresa?._id || agente.empresa || '',
    empresaNombre: agente.empresa?.nombreEmpresa || '',
    porcentajeComision: agente.porcentajeComision ? String(agente.porcentajeComision) : '',
    password: '',
    confirmPassword: '',
  });

  // Baja lógica: el servidor solo cambia el estatus a "Baja" (no borra el registro)
  // y lo deja en la bitácora. Se reactiva editándolo.
  const handleBaja = async (agente) => {
    if (!(await confirmar({
      titulo: `¿Dar de baja a ${agente.nombre}?`,
      mensaje: 'Ya no podrá iniciar sesión, pero se conserva su historial. Puedes reactivarlo editándolo.',
      textoAceptar: 'Dar de baja', tono: 'peligro',
    }))) return;
    try {
      await agentesApi.remove(agente._id);
      await cargarAgentes();
    } catch (err) {
      avisarError(err.message);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        icon={UserCog}
        title="Agentes"
        subtitle="Administra los usuarios que operan el sistema."
        action={
          puedeCrear ? (
            <button
              onClick={resetForm}
              className="inline-flex items-center gap-2 bg-brand-petroleo hover:bg-brand-noche text-white px-4 py-2.5 rounded-lg text-sm font-semibold shadow-sm transition"
            >
              <Plus size={16} /> Nuevo Agente
            </button>
          ) : null
        }
      />

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-xl px-4 py-3">{error}</div>
      )}

      {puedeCrear && (
        <div className="bg-white rounded-2xl shadow-sm border border-slate-100 p-6">
          <div className="flex items-center gap-2 mb-6">
            <UserCog size={18} className="text-brand-petroleo" />
            <h2 className="text-base font-bold text-brand-noche">Información del Agente</h2>
          </div>

          <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-4">
            <div>
              <label className={labelClass}>Nombre del agente *</label>
              <input type="text" required placeholder="Ej. Juan Pérez López" className={inputClass}
                value={form.nombre} onChange={e => setForm({ ...form, nombre: e.target.value })} />
            </div>
            <div>
              <label className={labelClass}>Usuario (para iniciar sesión) *</label>
              <div className="relative">
                <input type="text" required minLength={3} pattern="[a-z0-9._-]+"
                  title="Solo minúsculas, números, puntos, guiones y guiones bajos"
                  placeholder="Ej. juan.perez" className={`${inputClass} pr-9`}
                  value={form.userId} onChange={e => setForm({ ...form, userId: e.target.value.toLowerCase() })} />
                <AtSign size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
              </div>
            </div>

            <CampoCorreo id="agente-correo" className="md:col-span-2" placeholder="Ej. juan.perez@agencia.com"
              valor={form.correo} onCambio={correo => setForm(f => ({ ...f, correo }))}
              ayuda="Aquí le llega el enlace si olvida su contraseña. Sin correo, solo tú puedes asignarle una nueva." />

            <div>
              <label className={labelClass}>Rol *</label>
              <select required className={`${inputClass} bg-white`}
                value={form.rol} onChange={e => setForm({ ...form, rol: e.target.value })}>
                {opcionesRol.map(r => <option key={r} value={r}>{r}</option>)}
              </select>
            </div>
            <div>
              <label className={labelClass}>Estatus *</label>
              <select required className={`${inputClass} bg-white`}
                value={form.estatus} onChange={e => setForm({ ...form, estatus: e.target.value })}>
                <option value="Activo">Activo</option>
                <option value="Baja">Baja</option>
              </select>
            </div>

            {esSuperAdmin && (
              <div className="md:col-span-2">
                <label className={labelClass}>Empresa *</label>
                <div className="mt-1">
                  <SelectorRemoto required buscar={buscarEmpresas} placeholder="Busca y selecciona una empresa"
                    valor={form.empresa} etiquetaValor={form.empresaNombre}
                    etiqueta={emp => emp.nombreEmpresa} detalle={emp => `RFC ${emp.rfc}${emp.ciudad ? ` · ${emp.ciudad}` : ''}`}
                    onCambio={(id, emp) => setForm({ ...form, empresa: id, empresaNombre: emp?.nombreEmpresa || '' })} />
                </div>
              </div>
            )}

            <div>
              <label className={labelClass}>Contraseña {esEdicion ? '' : '*'}</label>
              <div className="relative">
                <input type={verPassword ? 'text' : 'password'} required={!esEdicion} minLength={8} autoComplete="new-password"
                  placeholder={esEdicion ? 'Dejar en blanco para no cambiarla' : 'Mínimo 8 caracteres'}
                  className={`${inputClass} pr-9`}
                  value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} />
                <Lock size={16} className="absolute right-9 top-1/2 -translate-y-1/2 text-slate-400" />
                <button type="button" onClick={() => setVerPassword(v => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">
                  {verPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              {form.password
                ? <IndicadorPassword password={form.password} datosPersonales={[form.nombre, form.userId]} />
                : <p className="mt-1 text-2xs text-slate-500">Mín. 8 caracteres, una mayúscula, un número y un carácter especial.</p>}
            </div>
            <div>
              <label className={labelClass}>Confirmar contraseña {esEdicion ? '' : '*'}</label>
              <div className="relative">
                <input type={verConfirmPassword ? 'text' : 'password'} required={!esEdicion} minLength={8} autoComplete="new-password"
                  placeholder={esEdicion ? 'Dejar en blanco para no cambiarla' : 'Repite la contraseña'}
                  className={`${inputClass} pr-9`}
                  value={form.confirmPassword} onChange={e => setForm({ ...form, confirmPassword: e.target.value })} />
                <Lock size={16} className="absolute right-9 top-1/2 -translate-y-1/2 text-slate-400" />
                <button type="button" onClick={() => setVerConfirmPassword(v => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">
                  {verConfirmPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              <CoincidenciaPassword password={form.password} confirmacion={form.confirmPassword} />
            </div>

            {esAdministrador && (
              <div>
                <label className={labelClass}>% Comisión por venta</label>
                {/* De 0 a 100, máximo 2 decimales. Solo lo ve el Administrador. */}
                <div className="relative">
                  <input type="text" inputMode="decimal" autoComplete="off" placeholder="Ej. 10" className={`${inputClass} pr-8 tabular-nums`}
                    value={form.porcentajeComision}
                    onChange={e => { const v = limpiarMonto(e.target.value); setForm({ ...form, porcentajeComision: Number(v) > 100 ? '100' : v }); }} />
                  <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 mt-0.5 text-sm text-slate-400">%</span>
                </div>
                <p className="mt-1 text-xs text-slate-500">Lo que la agencia le paga al agente por cada venta. Solo lo ve el Administrador.</p>
              </div>
            )}

            <div className="md:col-span-2 flex justify-end gap-3 mt-4">
              <button type="button" onClick={resetForm}
                className="inline-flex items-center gap-2 bg-slate-100 hover:bg-slate-200 text-slate-700 px-4 py-2.5 rounded-lg text-sm font-semibold transition">
                <X size={16} /> Cancelar
              </button>
              <button type="submit" disabled={guardando}
                className="inline-flex items-center gap-2 bg-brand-petroleo hover:bg-brand-noche disabled:opacity-60 text-white px-4 py-2.5 rounded-lg text-sm font-semibold shadow-sm transition">
                <Save size={16} /> {guardando ? 'Guardando...' : 'Guardar Agente'}
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="bg-white rounded-2xl shadow-sm border border-slate-100 p-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
          <div className="flex items-center gap-2">
            <UserCog size={18} className="text-brand-petroleo" />
            <h2 className="text-base font-bold text-brand-noche">Listado de Agentes</h2>
          </div>
          <div className="flex items-center gap-3">
            <div className="relative">
              <input type="text" placeholder="Buscar por nombre, usuario o empresa..." value={listado.busqueda} onChange={e => listado.setBusqueda(e.target.value)}
                className="w-full sm:w-64 pl-3 pr-9 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-petroleo" />
              <Search size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
            </div>
            <SelectorPorPagina listado={listado} />
          </div>
        </div>

        <ListadoAdaptable
          filas={listado.datos}
          cargando={listado.cargando && listado.datos.length === 0} textoCargando="Cargando agentes..."
          vacio={!listado.cargando && listado.total === 0} textoVacio="No se encontraron agentes."
          columnas={[
            { titulo: 'Nombre', celda: a => <><div className="font-medium text-slate-700">{a.nombre}</div><div className="font-mono text-xs text-slate-500">{a.userId}</div>
              {puedeCrear && <div className={`text-xs ${a.correo ? 'text-slate-500' : 'text-amber-600'}`}>{a.correo || 'Sin correo'}</div>}</> },
            { titulo: 'Rol', celda: a => a.rol },
            { titulo: 'Empresa', celda: a => a.empresa?.nombreEmpresa || '—' },
            ...(esAdministrador ? [{ titulo: '% Comisión', className: 'whitespace-nowrap tabular-nums text-right', celda: a => porcentaje(a.porcentajeComision) }] : []),
            { titulo: 'Estatus', celda: a => estatusAgente(a) },
          ]}
          tarjeta={a => ({
            titulo: a.nombre, subtitulo: a.userId, estatus: estatusAgente(a),
            campos: [
              ...(puedeCrear ? [{ etiqueta: 'Correo', valor: a.correo || 'Sin correo' }] : []),
              { etiqueta: 'Rol', valor: a.rol },
              { etiqueta: 'Empresa', valor: a.empresa?.nombreEmpresa },
              ...(esAdministrador ? [{ etiqueta: '% Comisión por venta', valor: porcentaje(a.porcentajeComision) }] : []),
            ],
          })}
          acciones={puedeCrear ? (a => (
                      <>
                        <button onClick={() => handleEditar(a)} title="Editar" className="w-8 h-8 rounded-full bg-brand-coralClaro hover:brightness-95 text-brand-noche flex items-center justify-center">
                          <Pencil size={14} />
                        </button>
                        <button onClick={() => handleBaja(a)} disabled={a.estatus === 'Baja'}
                          title={a.estatus === 'Baja' ? 'Ya está dado de baja' : 'Dar de baja'}
                          className="w-8 h-8 rounded-full bg-red-500 hover:bg-red-600 text-white flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-red-500">
                          <Trash2 size={14} />
                        </button>
                        {/* Acción rápida: abre Pago de comisiones con este agente elegido. */}
                        {esAdministrador && onPagarComisiones && (
                          <button onClick={() => onPagarComisiones(a._id)} title="Pagar comisiones" aria-label={`Pagar comisiones a ${a.nombre}`}
                            className="w-8 h-8 rounded-full bg-brand-coral hover:brightness-90 text-white flex items-center justify-center">
                            <BadgePercent size={14} />
                          </button>
                        )}
                      </>
          )) : undefined} />

        <Paginacion listado={listado} etiqueta="agentes" />
      </div>
    </div>
  );
}
