import React, { useEffect, useState } from 'react';
import { ClipboardList, Kanban, List, Plus } from 'lucide-react';
import Saludo from './common/Saludo';
import { pendientesApi, agentesApi } from '../api';
import { obtenerSesion } from '../utils/sesion';
import { TIPOS_PENDIENTE } from '../../database/catalogos/tiposPendiente.js';
import { aFecha, aTexto } from './common/Calendario';
import { avisarError, avisarExito } from '../utils/avisos';
import { FormPendiente, FilaPendiente } from './pendientes/Pendientes';

// "Mi día": los pendientes del usuario agrupados en Vencidos / Hoy / Próximos 7
// días, captura rápida y las ventas (prospectos y reservaciones activas) que no
// tienen ningún pendiente abierto. El Administrador puede asignar pendientes y
// ver el día de cualquier usuario de su empresa.

const fechaLarga = (texto) => {
  const t = aFecha(texto)?.toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' }) || '';
  return t.charAt(0).toUpperCase() + t.slice(1);
};

// Vista de los pendientes: 'lista' (secciones una debajo de otra) o 'canvas'
// (tablero con una columna por sección). Se recuerda en este navegador.
const CLAVE_VISTA = 'rutana:miDia:vista';
const leerVista = () => { try { return localStorage.getItem(CLAVE_VISTA) === 'canvas' ? 'canvas' : 'lista'; } catch { return 'lista'; } };
const guardarVista = (v) => { try { localStorage.setItem(CLAVE_VISTA, v); } catch { /* sin almacenamiento */ } };

function Contador({ titulo, valor, clase = 'text-slate-800' }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-slate-200 bg-white p-4">
      <span className="text-xs font-medium text-slate-500">{titulo}</span>
      <span className={`text-2xl font-bold ${clase}`}>{valor}</span>
    </div>
  );
}

export default function MiDia({ onCambioPendientes, agenteInicial = '', onIr }) {
  const sesion = obtenerSesion();
  const esAdmin = sesion?.rol === 'Administrador';
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState('');
  const [filtro, setFiltro] = useState('todos');
  const [usuarios, setUsuarios] = useState(null);
  const [verDe, setVerDe] = useState(esAdmin ? agenteInicial : '');
  const [inicial, setInicial] = useState(null);
  const [vista, setVista] = useState(leerVista);
  const cambiarVista = (v) => { setVista(v); guardarVista(v); };
  const esCanvas = vista === 'canvas';
  // Arrastre en Canvas: qué tarjeta se arrastra ({ id, desde }) y sobre qué columna.
  const [arrastre, setArrastre] = useState(null);
  const [sobre, setSobre] = useState('');
  const [moviendo, setMoviendo] = useState('');

  // Fecha a la que queda el pendiente al soltarlo en una columna. A "Vencidos"
  // no se puede soltar (sería una fecha pasada).
  const fechaDeColumna = (clave) => {
    if (clave === 'hoy') return datos.hoy;
    if (clave === 'proximos') { const f = aFecha(datos.hoy); f.setDate(f.getDate() + 1); return aTexto(f); }
    return null;
  };
  const aceptaSoltar = (clave) => arrastre && arrastre.desde !== clave && fechaDeColumna(clave);

  const soltarEn = async (clave) => {
    const a = arrastre;
    setArrastre(null);
    setSobre('');
    if (!a || a.desde === clave) return;
    const fecha = fechaDeColumna(clave);
    if (!fecha) return;
    setMoviendo(a.id);
    try {
      await pendientesApi.posponer(a.id, { fecha });
      avisarExito(clave === 'hoy' ? 'Pendiente movido a hoy.' : 'Pendiente movido a mañana.');
      await cargar();
    } catch (err) {
      avisarError(err.message);
    } finally {
      setMoviendo('');
    }
  };

  useEffect(() => {
    if (!esAdmin) return;
    agentesApi.list({ estatus: 'Activo', orden: 'nombre', porPagina: 100 })
      .then(r => setUsuarios(r.datos.filter(a => a.rol !== 'superAdmin' && a._id !== sesion?.id)))
      .catch(() => setUsuarios([]));
  }, [esAdmin]);

  const cargar = async () => {
    try {
      setDatos(await pendientesApi.miDia(verDe ? { agente: verDe } : {}));
      setError('');
    } catch (err) {
      setError(err.message);
    }
    onCambioPendientes?.();
  };
  useEffect(() => { cargar(); }, [verDe]);

  const pasa = (p) => filtro === 'todos' || p.tipo === filtro;
  const abiertos = (lista) => lista.filter(p => p.estatus === 'pendiente').length;
  const secciones = datos ? [
    { clave: 'vencidos', titulo: 'Vencidos', clase: 'text-red-700', borde: 'border-t-red-500', lista: datos.vencidos },
    { clave: 'hoy', titulo: 'Hoy', clase: 'text-slate-800', borde: 'border-t-brand-petroleo', lista: datos.hoyLista },
    { clave: 'proximos', titulo: 'Próximos 7 días', clase: 'text-slate-800', borde: 'border-t-slate-400', lista: datos.proximos },
  ] : [];

  // "Hoy es viernes 7 de noviembre. Tienes 3 pendiente(s) para hoy (1 vencido)."
  const mensajeBienvenida = !datos ? 'Cargando tus pendientes…' : (() => {
    const v = abiertos(datos.vencidos);
    const total = v + abiertos(datos.hoyLista);
    const de = verDe ? `${usuarios?.find(u => u._id === verDe)?.nombre || 'Este usuario'} tiene` : 'Tienes';
    return `Hoy es ${fechaLarga(datos.hoy).toLowerCase()}. ${total ? `${de} ${total} pendiente(s) para hoy${v ? ` (${v} vencido${v === 1 ? '' : 's'})` : ''}.` : `${de} todo al día.`}`;
  })();

  const agregarPara = (venta) => {
    setInicial({ titulo: '', liga: venta.tipo === 'prospecto'
      ? { tipo: 'prospecto', id: venta.id, nombre: venta.nombre }
      : { tipo: 'reservacion', id: venta.id, nombre: `${venta.nombre} · ${venta.detalle.split(' · ')[0]}` } });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="flex flex-col gap-6">
      <Saludo nombre={sesion?.nombre} mensaje={mensajeBienvenida}>
        {esAdmin && (
        <div className="flex flex-wrap items-center gap-3">
        {/* Acción rápida del Administrador: la vista de pendientes de todo el equipo. */}
        {onIr && (
          <button type="button" onClick={() => onIr('equipo')}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-white px-3 text-sm font-semibold text-brand-noche shadow-sm hover:bg-white/90">
            <ClipboardList size={16} /> Pendientes del equipo
          </button>
        )}
        {usuarios?.length > 0 && (
          <label className="flex items-center gap-2 text-sm text-white/90">
            Ver el día de
            <select value={verDe} onChange={e => setVerDe(e.target.value)} className="rounded-lg border border-white/30 bg-white p-2 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-white">
              <option value="">Mí</option>
              {usuarios.map(u => <option key={u._id} value={u._id}>{u.nombre}</option>)}
            </select>
          </label>
        )}
        </div>
        )}
      </Saludo>

      <section className="rounded-2xl border border-slate-100 bg-white p-5 shadow-sm">
        <h2 className="mb-3 text-sm font-semibold text-slate-700">Nuevo pendiente</h2>
        <FormPendiente elegirLiga responsables={esAdmin ? usuarios || [] : null} inicial={inicial} onCreado={cargar} />
      </section>

      {error && <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}

      {datos && (
        <>
          <div className="grid grid-cols-3 gap-3">
            <Contador titulo="Vencidos" valor={abiertos(datos.vencidos)} clase="text-red-700" />
            <Contador titulo="Para hoy" valor={abiertos(datos.hoyLista)} />
            <Contador titulo="Próximos 7 días" valor={abiertos(datos.proximos)} />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="group" aria-label="Filtrar por tipo" className="flex flex-wrap gap-2">
              {[['todos', 'Todos'], ...Object.entries(TIPOS_PENDIENTE).map(([k, t]) => [k, t.nombre])].map(([clave, nombre]) => (
                <button key={clave} type="button" onClick={() => setFiltro(clave)} aria-pressed={filtro === clave}
                  className={`min-h-[36px] rounded-full border px-3.5 text-sm font-medium ${filtro === clave ? 'border-brand-noche bg-brand-noche text-white' : 'border-slate-300 bg-white text-slate-600 hover:text-slate-800'}`}>
                  {nombre}
                </button>
              ))}
            </div>
            <div role="group" aria-label="Vista" className="inline-flex shrink-0 rounded-lg border border-slate-300 bg-white p-0.5">
              {[['lista', 'Lista', List], ['canvas', 'Canvas', Kanban]].map(([clave, nombre, Icono]) => (
                <button key={clave} type="button" onClick={() => cambiarVista(clave)} aria-pressed={vista === clave}
                  className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-md px-3 text-sm font-medium ${vista === clave ? 'bg-brand-noche text-white' : 'text-slate-600 hover:text-slate-800'}`}>
                  <Icono size={15} /> {nombre}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-start gap-6">
            {esCanvas ? (
              <div className="grid min-w-0 basis-full grid-cols-1 items-start gap-4 lg:grid-cols-3">
                {secciones.map(s => {
                  const lista = s.lista.filter(pasa);
                  const acepta = aceptaSoltar(s.clave);
                  const bloqueada = arrastre && arrastre.desde !== s.clave && !acepta;
                  return (
                    <section key={s.clave}
                      onDragOver={(e) => { if (!acepta) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (sobre !== s.clave) setSobre(s.clave); }}
                      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setSobre(''); }}
                      onDrop={(e) => { e.preventDefault(); soltarEn(s.clave); }}
                      className={`flex min-h-[8rem] min-w-0 flex-col gap-2 rounded-2xl border border-t-4 border-slate-200 bg-slate-100/70 p-3 transition-colors ${s.borde}
                        ${sobre === s.clave ? 'bg-brand-petroleo/10 ring-2 ring-brand-petroleo' : ''} ${bloqueada ? 'opacity-50' : ''}`}>
                      <h2 className={`flex items-center gap-2 px-1 text-sm font-semibold ${s.clase}`}>
                        {s.titulo}
                        <span className="rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-slate-600">{abiertos(lista)}</span>
                        {acepta && <span className="ml-auto text-2xs font-medium text-brand-petroleo">Suelta aquí · {s.clave === 'hoy' ? 'hoy' : 'mañana'}</span>}
                      </h2>
                      {lista.length === 0
                        ? <p className="rounded-xl border border-dashed border-slate-300 bg-white/60 p-4 text-center text-sm text-slate-500">Nada pendiente aquí.</p>
                        : lista.map(p => {
                          const movible = p.estatus === 'pendiente';
                          return (
                            <div key={p._id} draggable={movible}
                              onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', p._id); setArrastre({ id: p._id, desde: s.clave }); }}
                              onDragEnd={() => { setArrastre(null); setSobre(''); }}
                              title={movible ? 'Arrastra a otra columna para cambiar la fecha' : undefined}
                              className={`${movible ? 'cursor-grab active:cursor-grabbing' : ''} ${arrastre?.id === p._id || moviendo === p._id ? 'opacity-40' : ''}`}>
                              <FilaPendiente p={p} hoy={datos.hoy} onCambio={cargar} compacta tarjeta />
                            </div>
                          );
                        })}
                    </section>
                  );
                })}
              </div>
            ) : (
            <div className="flex min-w-0 flex-[999_1_520px] flex-col gap-5">
              {secciones.map(s => {
                const lista = s.lista.filter(pasa);
                return (
                  <section key={s.clave} className="flex flex-col gap-2">
                    <h2 className={`flex items-center gap-2 text-sm font-semibold ${s.clase}`}>
                      {s.titulo}
                      <span className="rounded-full bg-slate-200/70 px-2 py-0.5 text-xs font-semibold text-slate-600">{abiertos(lista)}</span>
                    </h2>
                    {lista.length === 0
                      ? <p className="rounded-xl border border-dashed border-slate-300 bg-white p-4 text-sm text-slate-500">Nada pendiente aquí.</p>
                      : lista.map(p => <FilaPendiente key={p._id} p={p} hoy={datos.hoy} onCambio={cargar} />)}
                  </section>
                );
              })}
            </div>
            )}

            {/* En Canvas el tablero usa todo el ancho y este panel baja debajo. */}
            <aside className={`flex min-w-0 flex-col gap-4 ${esCanvas ? 'basis-full' : 'flex-[1_1_280px]'}`}>
              <section className="flex flex-col gap-3 rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
                <h2 className="text-sm font-semibold text-slate-800">Ventas sin próximo paso</h2>
                <p className="text-xs text-slate-500">Toda venta abierta debería tener un pendiente. Asígnale uno para no perderla.</p>
                {datos.sinProximoPaso.length === 0 && <p className="text-sm text-emerald-700">Todas tus ventas tienen un próximo paso.</p>}
                {datos.sinProximoPaso.map(v => (
                  <div key={`${v.tipo}-${v.id}`} className="flex items-center gap-3 border-t border-slate-100 pt-3">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-slate-700">{v.nombre}</div>
                      <div className="truncate text-xs text-slate-500">{v.detalle} · {v.diasSinActividad} día(s) sin actividad</div>
                    </div>
                    <button type="button" onClick={() => agregarPara(v)}
                      className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg border border-brand-petroleo px-2.5 text-xs font-semibold text-brand-petroleo hover:bg-brand-petroleo/5">
                      <Plus size={13} /> Pendiente
                    </button>
                  </div>
                ))}
              </section>
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
