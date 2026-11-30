import React, { useEffect, useState } from 'react';
import { clientesApi, proveedoresApi, reservacionesApi, agentesApi } from '../api';
import PageHeader from './common/PageHeader';
import Paginacion, { SelectorPorPagina } from './common/Paginacion';
import SelectorRemoto from './common/SelectorRemoto';
import { SelectorRangoFechas, aFecha, aTexto } from './common/Calendario';
import { useListadoRemoto } from '../hooks/useListadoRemoto';
import { obtenerSesion } from '../utils/sesion';
import { Compass, Plus, Send, Search, Eye, X, Pencil, Save, Ban, CreditCard } from 'lucide-react';
import { fechaViaje, dinero } from '../utils/formato';
import CampoMonto, { limpiar as limpiarMonto } from './common/CampoMonto';
import FichaReservacion from './FichaReservacion';
import ListadoAdaptable from './common/ListadoAdaptable';
import { pedirTexto } from '../utils/confirmar';
import { avisarExito, avisarError } from '../utils/avisos';

const COLOR_ESTATUS = {
  Activa: 'bg-emerald-100 text-emerald-700',
  Completada: 'bg-slate-100 text-slate-600',
  Cancelada: 'bg-red-100 text-red-700',
};
const estatusReservacion = (r) => (
  <span className={`px-2 py-1 rounded-full text-xs font-semibold ${COLOR_ESTATUS[r.estatus] || COLOR_ESTATUS.Activa}`}>{r.estatus}</span>
);
const totalVenta = (r) => <>{dinero(r.montoTotal)} <span className="text-2xs font-semibold text-slate-400">{r.moneda || 'MXN'}</span></>;

const MAESTRO_VACIO = { idCliente: '', clienteNombre: '', fechaEntrada: '', fechaSalida: '', destino: '', descripcion: '', montoTotal: '', moneda: 'MXN', notas: '' };

// Catálogos con búsqueda en el servidor (pueden tener miles de registros).
const buscarClientes = (q) => clientesApi.list({ q, estatus: 'Activo', orden: 'nombre', porPagina: 15 }).then(r => r.datos);
const MAX_EXTRAS = 3;
// Todo en centavos exactos (35699.20 - 3118.63 no da 32580.57 en punto flotante).
const centavos = (n) => Math.round(n * 100) / 100;

// Recalcula un servicio del detalle: su comisión, la de cada extra y el total
// que se le debe al proveedor = (base - comisión) + Σ (extra - comisión del extra).
// El servidor repite este mismo cálculo al guardar.
function recalcularServicio(fila) {
  const monto = parseFloat(fila.montoReservacion) || 0;
  if (!fila.manual) {
    // Automático: la comisión es monto × %. En Manual se captura a mano.
    const porcentaje = parseFloat(fila.porcentajeReservacion) || 0;
    fila.montoComisionable = Math.round(monto * porcentaje) / 100;
  }
  const totalBase = centavos(monto - (parseFloat(fila.montoComisionable) || 0));
  const extras = (fila.extras || []).map(x => {
    const montoExtra = parseFloat(x.monto) || 0;
    const pct = parseFloat(x.porcentaje) || 0;
    // Sin comisión: 0. Con %: automática. Comisionable sin %: la captura el usuario.
    const montoComisionable = !x.comisionable ? 0 : pct > 0 ? Math.round(montoExtra * pct) / 100 : x.montoComisionable;
    return { ...x, montoComisionable, total: centavos(montoExtra - (parseFloat(montoComisionable) || 0)) };
  });
  const totalExtras = centavos(extras.reduce((a, x) => a + x.total, 0));
  return { ...fila, extras, totalBase, totalExtras, totalReservacion: centavos(totalBase + totalExtras) };
}

const buscarProveedores = (q) => proveedoresApi.list({ q, estatus: 'Activo', orden: 'nombre', porPagina: 15 }).then(r => r.datos);

// clienteInicial ({ id, nombre }): cliente precargado al llegar desde Clientes ("Generar reservación").
// onAbonar(idReservacion): abre Registro de Pagos con esa reservación elegida.
// fichaInicial ({ id }): abrir directo la ficha de esa reservación (desde la campana).
export default function Reservaciones({ clienteInicial = null, fichaInicial = null, onAbonar, onPagarProveedor }) {
  const sesion = obtenerSesion();
  const [guardando, setGuardando] = useState(false);
  // Reservación abierta en la ficha (pantalla completa); null = listado.
  const [fichaId, setFichaId] = useState(fichaInicial?.id || null);
  useEffect(() => { if (fichaInicial?.id) setFichaId(fichaInicial.id); }, [fichaInicial]);

  const [maestro, setMaestro] = useState(MAESTRO_VACIO);
  const [detalles, setDetalles] = useState([]);
  // Reservación que se está editando (null = captura nueva).
  const [editando, setEditando] = useState(null);

  // Editar: solo el agente que registró la reservación o el Administrador (lo
  // valida también el servidor), y solo mientras esté activa.
  const puedeEditar = (r) => r.estatus === 'Activa'
    && (sesion?.rol === 'Administrador' || String(r.agente?._id || r.agente) === String(sesion?.id));

  const limpiarFormulario = () => {
    setMaestro(MAESTRO_VACIO);
    setDetalles([]);
    setEditando(null);
  };

  useEffect(() => {
    if (!clienteInicial) return;
    setEditando(null);
    setDetalles([]);
    setMaestro({ ...MAESTRO_VACIO, idCliente: clienteInicial.id, clienteNombre: clienteInicial.nombre });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [clienteInicial]);

  const [agentes, setAgentes] = useState([]);
  useEffect(() => {
    agentesApi.list({ estatus: 'Activo', orden: 'nombre', porPagina: 100 })
      .then(r => setAgentes(r.datos.filter(a => a.rol !== 'superAdmin')))
      .catch(() => setAgentes([]));
  }, []);
  // Filtros del listado: agente que vendió ('' todos, 'mios', o id) y estatus.
  const [filtroAgente, setFiltroAgente] = useState('');
  // Abre en "Activas" (las vigentes) para que el listado diario no crezca con el
  // histórico; completadas, canceladas o todas se eligen en el filtro.
  const [filtroEstatus, setFiltroEstatus] = useState('Activa');

  const listado = useListadoRemoto(params => reservacionesApi.list(params), {
    porPaginaInicial: 10,
    filtros: {
      ...(filtroAgente === 'mios' ? { mios: 1 } : filtroAgente ? { agente: filtroAgente } : {}),
      ...(filtroEstatus ? { estatus: filtroEstatus } : {}),
    },
  });
  const cargarReservaciones = listado.recargar;
  const { error } = listado;

  const agregarFilaDetalle = () => {
    setDetalles([...detalles, { key: Date.now(), manual: false, idProveedor: '', proveedorNombre: '', claveReservacion: '', montoReservacion: 0, porcentajeReservacion: 0, montoComisionable: 0, totalReservacion: 0, extras: [] }]);
  };

  // Si se dio varias veces clic en "Añadir Proveedor/Servicio", esto permite
  // quitar una línea de más y vaciar/inicializar sus campos.
  const eliminarFilaDetalle = (index) => {
    setDetalles(detalles.filter((_, i) => i !== index));
  };

  const handleDetalleChange = (index, field, value) => {
    const nuevosDetalles = [...detalles];
    const fila = { ...nuevosDetalles[index] };

    if (field === 'proveedor') {
      // value = { id, nombre } desde el selector con búsqueda
      fila.idProveedor = value.id;
      fila.proveedorNombre = value.nombre;
      // Se precarga el % de comisión que tiene el proveedor (editable). En modo
      // Manual no: ahí el % queda en 0 y bloqueado, como siempre.
      if (!fila.manual && value.porcentaje > 0) fila.porcentajeReservacion = String(value.porcentaje);
    } else if (field === 'manual') {
      fila.manual = value;
      if (value) {
        // Modo manual: el % de comisión se limpia y queda bloqueado.
        fila.porcentajeReservacion = 0;
      } else {
        // Modo automático: el monto comisionable vuelve a calcularse solo.
        fila.montoComisionable = 0;
      }
    } else {
      fila[field] = value;
    }

    nuevosDetalles[index] = recalcularServicio(fila);
    setDetalles(nuevosDetalles);
  };

  // Extras de un servicio (máx. 3): cambia un campo y recalcula el servicio.
  const cambiarExtra = (index, ei, field, value) => {
    const fila = { ...detalles[index], extras: [...(detalles[index].extras || [])] };
    const extra = { ...fila.extras[ei], [field]: value };
    if (field === 'comisionable' && !value) { extra.porcentaje = ''; extra.montoComisionable = 0; }
    // Al capturar un %, la comisión vuelve a ser automática.
    if (field === 'porcentaje' && value === '') extra.montoComisionable = 0;
    fila.extras[ei] = extra;
    setDetalles(detalles.map((d, i) => (i === index ? recalcularServicio(fila) : d)));
  };
  const agregarExtra = (index) => {
    const fila = detalles[index];
    if ((fila.extras || []).length >= MAX_EXTRAS) return;
    const extras = [...(fila.extras || []), { key: Date.now(), descripcion: '', monto: 0, comisionable: false, porcentaje: '', montoComisionable: 0, total: 0 }];
    setDetalles(detalles.map((d, i) => (i === index ? recalcularServicio({ ...fila, extras }) : d)));
  };
  const quitarExtra = (index, ei) => {
    const fila = detalles[index];
    const extras = fila.extras.filter((_, j) => j !== ei);
    setDetalles(detalles.map((d, i) => (i === index ? recalcularServicio({ ...fila, extras }) : d)));
  };

  const guardarTodo = async (e) => {
    e.preventDefault();
    if (!maestro.idCliente || detalles.length === 0) {
      avisarError('Completa los datos maestros y añade al menos un servicio en el detalle.');
      return;
    }
    for (const d of detalles) {
      for (const x of d.extras || []) {
        if (!(parseFloat(x.monto) > 0)) { avisarError(`El extra "${x.descripcion || 'sin descripción'}" debe tener un monto mayor a cero.`); return; }
        if (x.total < 0) { avisarError(`La comisión del extra "${x.descripcion}" no puede ser mayor a su monto.`); return; }
      }
    }
    setGuardando(true);
    try {
      const { clienteNombre, ...datosMaestro } = maestro;
      const datos = {
        ...datosMaestro,
        // Se manda totalReservacion ya calculado: en modo manual sale de
        // monto base - monto comisionable, una fórmula que el backend no conoce.
        // Los servicios existentes llevan su _id: así conservan sus pagos al proveedor.
        detalleReservacion: detalles.map(({ key, manual, proveedorNombre, totalBase, totalExtras, extras, ...d }) => ({
          ...d,
          extras: (extras || []).map(({ key: _k, total, ...x }) => ({
            ...x,
            monto: parseFloat(x.monto) || 0,
            porcentaje: x.comisionable ? parseFloat(x.porcentaje) || 0 : 0,
            montoComisionable: parseFloat(x.montoComisionable) || 0,
          })),
        })),
      };
      if (editando) await reservacionesApi.update(editando.id, datos);
      else await reservacionesApi.create(datos);
      limpiarFormulario();
      await cargarReservaciones();
      avisarExito(editando ? 'Reservación actualizada correctamente.' : 'Reservación registrada correctamente.');
    } catch (err) {
      avisarError(err.message);
    } finally {
      setGuardando(false);
    }
  };

  // Carga una reservación del listado en el formulario. El modo "Manual" no se
  // guarda: un servicio con 0 % y comisión capturada se abre como manual.
  const handleEditar = (r) => {
    setEditando({ id: r._id, cliente: r.idCliente?.nombreCompleto || '', destino: r.destino });
    setMaestro({
      idCliente: r.idCliente?._id || r.idCliente || '',
      clienteNombre: r.idCliente?.nombreCompleto || '',
      fechaEntrada: aTexto(aFecha(r.fechaEntrada)),
      fechaSalida: aTexto(aFecha(r.fechaSalida)),
      destino: r.destino || '',
      descripcion: r.descripcion || '',
      montoTotal: String(r.montoTotal ?? ''),
      moneda: r.moneda || 'MXN',
      notas: r.notas || '',
    });
    setDetalles((r.detalleReservacion || []).map(d => recalcularServicio({
      extras: (d.extras || []).map(x => ({
        key: x._id, _id: x._id, descripcion: x.descripcion || '', monto: x.monto ?? 0, comisionable: Boolean(x.comisionable),
        porcentaje: x.porcentaje > 0 ? String(x.porcentaje) : '', montoComisionable: x.montoComisionable ?? 0,
      })),
      key: d._id,
      _id: d._id,
      manual: !(d.porcentajeReservacion > 0) && d.montoComisionable > 0,
      idProveedor: d.idProveedor?._id || d.idProveedor || '',
      proveedorNombre: d.idProveedor?.nombreProveedor || '',
      claveReservacion: d.claveReservacion || '',
      montoReservacion: d.montoReservacion ?? 0,
      porcentajeReservacion: d.porcentajeReservacion ?? 0,
      montoComisionable: d.montoComisionable ?? 0,
      totalReservacion: d.totalReservacion ?? 0,
    })));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Solo el Administrador (lo valida también el servidor). Únicamente cambia el
  // estatus: los abonos y pagos a proveedores se conservan como histórico.
  const esAdministrador = sesion?.rol === 'Administrador';
  const handleCancelar = async (r) => {
    const motivo = await pedirTexto({
      titulo: '¿Cancelar la reservación?',
      detalles: [
        { etiqueta: 'Cliente', valor: r.idCliente?.nombreCompleto || '—' },
        { etiqueta: 'Destino', valor: r.destino },
      ],
      etiqueta: 'Motivo (opcional)', placeholder: 'Ej. el cliente desistió del viaje',
      nota: 'Los abonos del cliente y los pagos a proveedores se conservan como histórico, pero la reservación deja de contar en ventas, cobranza y el acumulado de proveedores.',
      textoAceptar: 'Cancelar reservación', textoCancelar: 'Volver', tono: 'peligro',
    });
    if (motivo === null) return false;
    try {
      await reservacionesApi.cancelar(r._id, motivo.trim());
      if (editando?.id === r._id) limpiarFormulario();
      await cargarReservaciones();
      return true;
    } catch (err) {
      avisarError(err.message);
      return false;
    }
  };

  const handleVer = (r) => setFichaId(r._id);

  if (fichaId) {
    return (
      <FichaReservacion id={fichaId}
        onVolver={() => { setFichaId(null); cargarReservaciones(); }}
        onEditar={(r) => { setFichaId(null); handleEditar(r); }}
        onCancelar={handleCancelar}
        onAbonar={(id) => onAbonar?.(id)}
        onPagarProveedor={(id) => onPagarProveedor?.(id)} />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader icon={Compass} title="Reservaciones" subtitle="Arma el viaje de tu cliente y añade los servicios contratados." />

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-xl px-4 py-3">{error}</div>
      )}

      <div className="bg-white rounded-2xl shadow-sm border border-slate-100 p-6">
        {editando && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-coral/30 bg-brand-coral/5 px-4 py-3 text-sm">
            <span className="flex items-center gap-2 text-slate-700">
              <Pencil size={16} className="text-brand-coral" />
              Editando la reservación de <strong>{editando.cliente}</strong> a <strong>{editando.destino}</strong>
            </span>
            <button type="button" onClick={limpiarFormulario} className="text-sm font-semibold text-slate-500 hover:text-slate-700">
              Cancelar edición
            </button>
          </div>
        )}
        <form onSubmit={guardarTodo} className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 bg-slate-50 p-4 rounded-xl border border-slate-100">
            <div className="md:col-span-3 font-semibold text-brand-noche text-sm">Datos del viaje</div>
            <div>
              <label className="block text-xs font-bold text-slate-600">Cliente Activo *</label>
              <div className="mt-1">
                <SelectorRemoto required buscar={buscarClientes} placeholder="Busca por nombre o teléfono"
                  valor={maestro.idCliente} etiquetaValor={maestro.clienteNombre}
                  etiqueta={c => c.nombreCompleto}
                  detalle={c => `${c.telefono}${c.agente?.nombre ? ` · Agente: ${c.agente.nombre}` : ''}`}
                  onCambio={(id, c) => setMaestro({ ...maestro, idCliente: id, clienteNombre: c?.nombreCompleto || '' })} />
              </div>
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-bold text-slate-600">Fechas del viaje (entrada → salida) *</label>
              <SelectorRangoFechas required desde={maestro.fechaEntrada} hasta={maestro.fechaSalida}
                onCambio={(fechaEntrada, fechaSalida) => setMaestro(m => ({ ...m, fechaEntrada, fechaSalida }))} />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-bold text-slate-600">Destino Turístico *</label>
              <input type="text" maxLength={100} required className="mt-1 w-full p-2.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-petroleo" placeholder="Ej. Cancún, México" value={maestro.destino} onChange={e => setMaestro({ ...maestro, destino: e.target.value })} />
            </div>
            <div>
              <div className="flex items-center justify-between gap-2">
                <label className="block text-xs font-bold text-slate-600">Monto Total *</label>
                {/* Moneda de la reservación: aplica también a sus abonos y pagos a proveedores. */}
                <div role="radiogroup" aria-label="Moneda" className="inline-flex rounded-md border border-slate-300 bg-white p-0.5 text-2xs font-bold">
                  {[['MXN', 'Pesos mexicanos'], ['USD', 'Dólares (USD)']].map(([clave, nombre]) => (
                    <button key={clave} type="button" role="radio" aria-checked={maestro.moneda === clave} title={nombre}
                      onClick={() => setMaestro(m => ({ ...m, moneda: clave }))}
                      className={`rounded px-2 py-0.5 transition ${maestro.moneda === clave ? 'bg-brand-petroleo text-white' : 'text-slate-500 hover:text-slate-700'}`}>
                      {clave}
                    </button>
                  ))}
                </div>
              </div>
              <div className="relative mt-1">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-slate-400">$</span>
                <CampoMonto required min={0} className="w-full p-2.5 pl-6 pr-12 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-petroleo"
                  valor={maestro.montoTotal} onCambio={montoTotal => setMaestro(m => ({ ...m, montoTotal }))} />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-400">{maestro.moneda}</span>
              </div>
            </div>
            <div className="md:col-span-3">
              <label className="block text-xs font-bold text-slate-600">Descripción del viaje</label>
              <textarea rows={2} className="mt-1 w-full p-2.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-petroleo" placeholder="Ej. Viaje familiar todo incluido, vuelo redondo + hotel" value={maestro.descripcion} onChange={e => setMaestro({ ...maestro, descripcion: e.target.value })} />
            </div>
            <div className="md:col-span-3">
              <label className="block text-xs font-bold text-slate-600">Notas / Pendientes del agente</label>
              <textarea rows={2} className="mt-1 w-full p-2.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-petroleo" placeholder="Ej. Confirmar tarifa con el proveedor antes del 10 de diciembre" value={maestro.notas} onChange={e => setMaestro({ ...maestro, notas: e.target.value })} />
            </div>
          </div>

          <div className="border border-slate-100 rounded-xl p-4">
            <div className="flex justify-between items-center mb-4">
              <span className="font-semibold text-slate-700 text-sm">Detalle de servicios / proveedores</span>
              <button type="button" onClick={agregarFilaDetalle} className="inline-flex items-center gap-1.5 bg-brand-coral text-white px-3 py-1.5 text-xs font-semibold rounded-lg hover:brightness-90 disabled:opacity-60">
                <Plus size={14} /> Añadir Proveedor/Servicio
              </button>
            </div>

            {detalles.length === 0 ? (
              <p className="text-slate-400 text-sm text-center py-4">No hay servicios agregados a esta reservación.</p>
            ) : (
              <div className="space-y-3">
                {detalles.map((d, index) => (
                  <div key={d.key} className="p-3 bg-brand-petroleo/10 rounded-lg border border-brand-petroleo/20">
                    <div className="flex items-center justify-between mb-2">
                      <label className="flex items-center gap-1.5 text-2xs uppercase text-slate-600 font-bold cursor-pointer">
                        <input type="checkbox" checked={d.manual}
                          onChange={e => handleDetalleChange(index, 'manual', e.target.checked)}
                          className="rounded border-slate-300 text-brand-petroleo focus:ring-brand-petroleo" />
                        Manual
                      </label>
                      <button type="button" onClick={() => eliminarFilaDetalle(index)} title="Quitar este servicio"
                        className="text-slate-400 hover:text-red-600">
                        <X size={16} />
                      </button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-6 gap-2 items-end">
                      <div>
                        <label className="block text-2xs uppercase text-slate-500 font-bold">Proveedor *</label>
                        <SelectorRemoto required compacto buscar={buscarProveedores} placeholder="-- Prov --"
                          valor={d.idProveedor} etiquetaValor={d.proveedorNombre}
                          etiqueta={p => p.nombreProveedor}
                          onCambio={(id, p) => handleDetalleChange(index, 'proveedor', { id, nombre: p?.nombreProveedor || '', porcentaje: Number(p?.porcentajeComision) || 0 })} />
                      </div>
                      <div>
                        <label className="block text-2xs uppercase text-slate-500 font-bold">Clave Confirmación *</label>
                        <input type="text" required className="w-full p-1.5 border border-slate-300 rounded text-xs" value={d.claveReservacion} onChange={e => handleDetalleChange(index, 'claveReservacion', e.target.value)} />
                      </div>
                      <div>
                        <label className="block text-2xs uppercase text-slate-500 font-bold">Monto Base ($) *</label>
                        <div className="relative">
                          <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-xs text-slate-400">$</span>
                          <CampoMonto required min={0} className="w-full p-1.5 pl-5 border border-slate-300 rounded text-xs"
                            valor={d.montoReservacion} onCambio={v => handleDetalleChange(index, 'montoReservacion', v)} />
                        </div>
                      </div>
                      <div>
                        <label className="block text-2xs uppercase text-slate-500 font-bold">% Comisión {!d.manual && '*'}</label>
                        {/* Solo de 0 a 100, sin negativos y con máximo 2 decimales. */}
                        <input type="text" inputMode="decimal" autoComplete="off" required={!d.manual} disabled={d.manual} placeholder="0"
                          className="w-full p-1.5 border border-slate-300 rounded text-xs text-right tabular-nums disabled:bg-slate-100 disabled:text-slate-400"
                          value={d.porcentajeReservacion}
                          onChange={e => {
                            const v = limpiarMonto(e.target.value);
                            handleDetalleChange(index, 'porcentajeReservacion', Number(v) > 100 ? '100' : v);
                          }} />
                      </div>
                      <div>
                        <label className="block text-2xs uppercase text-slate-500 font-bold">Monto Comisionable ($) {d.manual && '*'}</label>
                        <div className="relative">
                          <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-xs text-slate-400">$</span>
                          <CampoMonto required={d.manual} disabled={!d.manual} min={0}
                            className="w-full p-1.5 pl-5 border border-slate-300 rounded text-xs disabled:bg-slate-100 disabled:text-slate-400"
                            valor={d.montoComisionable} onCambio={v => handleDetalleChange(index, 'montoComisionable', v)} />
                        </div>
                      </div>
                      <div>
                        <label className="block text-2xs uppercase text-slate-500 font-bold">Total Calculado ($)</label>
                        <input type="text" disabled className="w-full p-1.5 border border-slate-200 rounded bg-slate-100 font-bold text-xs text-brand-noche text-right tabular-nums" value={dinero(d.totalReservacion)} />
                      </div>
                    </div>

                    {/* Extras del servicio (ej. "Desayuno a la llegada"), máx. 3. Su total se suma al Total Calculado. */}
                    {(d.extras || []).length > 0 && (
                      <div className="mt-3 space-y-2 border-t border-brand-petroleo/20 pt-3">
                        {d.extras.map((x, ei) => {
                          const pctCapturado = parseFloat(x.porcentaje) > 0;
                          return (
                            <div key={x.key} className="rounded-lg border border-slate-200 bg-white p-2">
                              <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end">
                                <div className="md:col-span-3">
                                  <label className="block text-2xs uppercase text-slate-500 font-bold">Extra {ei + 1} *</label>
                                  <input type="text" required maxLength={100} placeholder="Ej. Desayuno a la llegada" className="w-full p-1.5 border border-slate-300 rounded text-xs"
                                    value={x.descripcion} onChange={e => cambiarExtra(index, ei, 'descripcion', e.target.value)} />
                                </div>
                                <div className="md:col-span-2">
                                  <label className="block text-2xs uppercase text-slate-500 font-bold">Monto ($) *</label>
                                  <div className="relative">
                                    <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-xs text-slate-400">$</span>
                                    <CampoMonto required min={0.01} className="w-full p-1.5 pl-5 border border-slate-300 rounded text-xs"
                                      valor={x.monto} onCambio={v => cambiarExtra(index, ei, 'monto', v)} />
                                  </div>
                                </div>
                                <div className="md:col-span-2">
                                  <span className="block text-2xs uppercase text-slate-500 font-bold">¿Comisionable?</span>
                                  <div className="mt-0.5 flex rounded border border-slate-300 overflow-hidden text-xs font-semibold">
                                    {[[false, 'No'], [true, 'Sí']].map(([valor, texto]) => (
                                      <button key={texto} type="button" onClick={() => cambiarExtra(index, ei, 'comisionable', valor)}
                                        className={`flex-1 py-1.5 ${x.comisionable === valor ? 'bg-brand-petroleo text-white' : 'bg-white text-slate-500 hover:bg-slate-50'}`}>
                                        {texto}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                                <div className="md:col-span-1">
                                  <label className="block text-2xs uppercase text-slate-500 font-bold" title="Déjalo vacío para capturar la comisión en pesos">% Com.</label>
                                  <input type="text" inputMode="decimal" autoComplete="off" disabled={!x.comisionable} placeholder="—"
                                    className="w-full p-1.5 border border-slate-300 rounded text-xs text-right tabular-nums disabled:bg-slate-100 disabled:text-slate-400"
                                    value={x.comisionable ? x.porcentaje : ''}
                                    onChange={e => { const v = limpiarMonto(e.target.value); cambiarExtra(index, ei, 'porcentaje', Number(v) > 100 ? '100' : v); }} />
                                </div>
                                <div className="md:col-span-2">
                                  <label className="block text-2xs uppercase text-slate-500 font-bold">Comisión ($)</label>
                                  <div className="relative">
                                    <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-xs text-slate-400">$</span>
                                    {/* Se captura a mano solo si es comisionable y no se puso %. */}
                                    <CampoMonto min={0} disabled={!x.comisionable || pctCapturado} required={x.comisionable && !pctCapturado}
                                      className="w-full p-1.5 pl-5 border border-slate-300 rounded text-xs disabled:bg-slate-100 disabled:text-slate-400"
                                      valor={x.montoComisionable} onCambio={v => cambiarExtra(index, ei, 'montoComisionable', v)} />
                                  </div>
                                </div>
                                <div className="md:col-span-2 flex items-end gap-2">
                                  <div className="flex-1">
                                    <label className="block text-2xs uppercase text-slate-500 font-bold">Total extra ($)</label>
                                    <input type="text" disabled className={`w-full p-1.5 border border-slate-200 rounded bg-slate-100 font-semibold text-xs text-right tabular-nums ${x.total < 0 ? 'text-red-600' : 'text-brand-noche'}`} value={dinero(x.total)} />
                                  </div>
                                  <button type="button" onClick={() => quitarExtra(index, ei)} title="Quitar este extra" className="mb-1.5 text-slate-400 hover:text-red-600">
                                    <X size={15} />
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                        <p className="text-right text-2xs text-slate-500 tabular-nums">
                          Servicio {dinero(d.totalBase ?? 0)} + extras {dinero(d.totalExtras ?? 0)} = <span className="font-bold text-brand-noche">{dinero(d.totalReservacion)}</span>
                        </p>
                      </div>
                    )}
                    {(d.extras || []).length < MAX_EXTRAS && (
                      <button type="button" onClick={() => agregarExtra(index)}
                        className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-brand-petroleo hover:text-brand-noche">
                        <Plus size={13} /> Agregar extra ({(d.extras || []).length}/{MAX_EXTRAS})
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-3">
            {editando && (
              <button type="button" onClick={limpiarFormulario}
                className="inline-flex items-center gap-2 bg-slate-100 hover:bg-slate-200 text-slate-700 px-4 py-2.5 rounded-lg text-sm font-semibold transition">
                <X size={16} /> Cancelar
              </button>
            )}
            <button type="submit" disabled={guardando} className="inline-flex items-center gap-2 bg-brand-petroleo text-white px-6 py-2.5 rounded-lg font-semibold shadow-sm hover:bg-brand-noche disabled:opacity-60">
              {editando ? <Save size={16} /> : <Send size={16} />}
              {guardando ? 'Guardando...' : editando ? 'Guardar cambios' : 'Procesar y Guardar Reservación'}
            </button>
          </div>
        </form>
      </div>

      <div className="bg-white rounded-2xl shadow-sm border border-slate-100 p-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
          <div className="flex items-center gap-2">
            <Compass size={18} className="text-brand-petroleo" />
            <h2 className="text-base font-bold text-brand-noche">Listado de Reservaciones</h2>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <input type="text" placeholder="Buscar destino, cliente o teléfono..." value={listado.busqueda} onChange={e => listado.setBusqueda(e.target.value)}
                className="w-full sm:w-64 pl-3 pr-9 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-petroleo" />
              <Search size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
            </div>
            <select value={filtroAgente} onChange={e => setFiltroAgente(e.target.value)} title="Agente que vendió"
              className="p-2 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand-petroleo">
              <option value="">Todos los agentes</option>
              <option value="mios">Mis reservaciones</option>
              {agentes.map(a => <option key={a._id} value={a._id}>{a.nombre}</option>)}
            </select>
            <select value={filtroEstatus} onChange={e => setFiltroEstatus(e.target.value)} title="Estatus"
              className="p-2 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand-petroleo">
              <option value="">Todos los estatus</option>
              <option value="Activa">Activas</option>
              <option value="Completada">Completadas</option>
              <option value="Cancelada">Canceladas</option>
            </select>
            <SelectorPorPagina listado={listado} />
          </div>
        </div>

        <ListadoAdaptable
          filas={listado.datos}
          cargando={listado.cargando && listado.datos.length === 0} textoCargando="Cargando reservaciones..."
          vacio={!listado.cargando && listado.total === 0} textoVacio="No se encontraron reservaciones."
          columnas={[
            { titulo: 'Cliente', celda: r => <span className="font-medium text-slate-700">{r.idCliente?.nombreCompleto || '—'}</span> },
            { titulo: 'Destino', celda: r => r.destino },
            { titulo: 'Fechas', celda: r => <><div className="whitespace-nowrap">{fechaViaje(r.fechaEntrada)}</div><div className="whitespace-nowrap text-xs text-slate-400">al {fechaViaje(r.fechaSalida)}</div></> },
            { titulo: 'Agente', celda: r => r.agente?.nombre || '—' },
            // Precio de venta al público (lo que paga el cliente), no el costo con proveedores.
            { titulo: 'Total venta', className: 'whitespace-nowrap tabular-nums', celda: r => totalVenta(r) },
            { titulo: 'Estatus', celda: r => estatusReservacion(r) },
          ]}
          tarjeta={r => ({
            titulo: r.idCliente?.nombreCompleto || '—', subtitulo: r.destino, estatus: estatusReservacion(r),
            campos: [
              { etiqueta: 'Fechas', valor: `${fechaViaje(r.fechaEntrada)} al ${fechaViaje(r.fechaSalida)}` },
              { etiqueta: 'Total venta', valor: totalVenta(r) },
              { etiqueta: 'Agente', valor: r.agente?.nombre },
            ],
          })}
          acciones={r => (
                    <>
                      <button onClick={() => handleVer(r)} title="Ver" className="w-8 h-8 rounded-full bg-brand-petroleo hover:bg-brand-noche text-white flex items-center justify-center">
                        <Eye size={14} />
                      </button>
                      {/* Atajo a Registro de Pagos con esta reservación (solo activas con saldo). */}
                      {onAbonar && r.estatus === 'Activa' && (r.montoTotal || 0) - (r.abonado || 0) > 0.005 && (
                        <button onClick={() => onAbonar(r._id)}
                          title={`Registrar abono · saldo ${dinero((r.montoTotal || 0) - (r.abonado || 0))} ${r.moneda || 'MXN'}`}
                          className="w-8 h-8 rounded-full bg-brand-coral hover:brightness-90 text-white flex items-center justify-center">
                          <CreditCard size={14} />
                        </button>
                      )}
                      {puedeEditar(r) && (
                        <button onClick={() => handleEditar(r)} title="Editar" className="w-8 h-8 rounded-full bg-brand-coralClaro hover:brightness-95 text-brand-noche flex items-center justify-center">
                          <Pencil size={14} />
                        </button>
                      )}
                      {esAdministrador && r.estatus === 'Activa' && (
                        <button onClick={() => handleCancelar(r)} title="Cancelar reservación" className="w-8 h-8 rounded-full bg-red-500 hover:bg-red-600 text-white flex items-center justify-center">
                          <Ban size={14} />
                        </button>
                      )}
                    </>
          )} />

        <Paginacion listado={listado} etiqueta="reservaciones" />
      </div>
    </div>
  );
}
