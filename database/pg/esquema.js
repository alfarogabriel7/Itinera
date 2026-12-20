// Tablas de Postgres para las consultas de Drizzle.
//
// La fuente de verdad es database/postgres/*.sql: ahí están las llaves
// foráneas, CHECK e índices, y Postgres las hace cumplir. Este archivo solo
// describe columnas y tipos para poder consultar. Los nombres van en camelCase
// y la conexión (casing: 'snake_case') los traduce: userId -> user_id.
// `npm run pg:verificar` compara este archivo contra la base real.
import { pgTable, uuid, text, integer, boolean, numeric, timestamp, date, bigint, customType } from 'drizzle-orm/pg-core';

// jsonb propio. El de Drizzle, con postgres.js, vuelve a hacer JSON.parse de un
// valor que el driver ya entregó convertido: el texto "4771234567" (un teléfono
// en la bitácora) se leía como el número 4771234567, y "true" como booleano.
// Aquí se escribe como JSON y se lee tal cual lo entrega el driver.
const jsonb = customType({
  dataType: () => 'jsonb',
  toDriver: (valor) => JSON.stringify(valor),
  fromDriver: (valor) => valor,
});

const id = () => uuid().primaryKey().defaultRandom();
const ref = () => uuid();
const dinero = () => numeric({ precision: 12, scale: 2, mode: 'number' });
const porcentaje = () => numeric({ precision: 5, scale: 2, mode: 'number' });
const fechaHora = () => timestamp({ withTimezone: true, mode: 'date' });
// Día de calendario: Drizzle lo entrega como Date a medianoche UTC, igual que Mongo.
const dia = () => date({ mode: 'date' });
const tiempos = {
  createdAt: fechaHora().notNull().defaultNow(),
  updatedAt: fechaHora().notNull().defaultNow(),
};

export const empresas = pgTable('empresas', {
  id: id(),
  nombreEmpresa: text().notNull(),
  correo: text(),
  nombreTitular: text(),
  codigoPostal: text(),
  direccion: text(),
  colonia: text(),
  telefonoPrincipal: text().notNull(),
  telefonoSecundario: text(),
  rfc: text().notNull(),
  ciudad: text(),
  estado: text(),
  pais: text().notNull().default('México'),
  estatus: text().notNull().default('Activo'),
  tema: text().notNull(),
  logoRuta: text(),
  logoTipo: text(),
  logoTamano: integer(),
  logoActualizado: fechaHora(),
  autorizarPagosClientes: boolean().notNull().default(false),
  autorizarPagosProveedores: boolean().notNull().default(false),
  ...tiempos,
});

export const agentes = pgTable('agentes', {
  id: id(),
  empresaId: ref(),
  nombre: text().notNull(),
  userId: text().notNull(),
  correo: text(),
  rol: text().notNull().default('Agente'),
  estatus: text().notNull().default('Activo'),
  porcentajeComision: porcentaje().notNull().default(0),
  passwordHash: text().notNull(),
  passwordCambiadoEn: fechaHora(),
  sesionCambioPassword: text(),
  ...tiempos,
});

export const clientes = pgTable('clientes', {
  id: id(),
  empresaId: ref().notNull(),
  agenteId: ref().notNull(),
  nombreCompleto: text().notNull(),
  tipoDocumento: text(),
  numeroDocumento: text(),
  correo: text(),
  telefono: text().notNull(),
  direccion: text(),
  fechaNacimiento: dia(),
  ciudad: text(),
  observaciones: text(),
  pais: text().notNull().default('México'),
  estatus: text().notNull().default('Activo'),
  ...tiempos,
});

export const prospectos = pgTable('prospectos', {
  id: id(),
  empresaId: ref().notNull(),
  agenteId: ref().notNull(),
  nombreCompleto: text().notNull(),
  correo: text(),
  telefono: text().notNull(),
  direccion: text(),
  fechaNacimiento: dia(),
  ciudad: text(),
  pais: text().notNull().default('México'),
  estatus: text().notNull().default('prospecto'),
  fechaRegistro: fechaHora().notNull().defaultNow(),
  ...tiempos,
});

export const notasSeguimiento = pgTable('notas_seguimiento', {
  id: id(),
  empresaId: ref().notNull(),
  clienteId: ref(),
  prospectoId: ref(),
  texto: text().notNull(),
  fecha: fechaHora().notNull().defaultNow(),
  orden: integer().notNull().default(0),
});

export const accionesNota = pgTable('acciones_nota', {
  id: id(),
  notaId: ref().notNull(),
  descripcion: text().notNull(),
  estatus: text().notNull().default('En seguimiento'),
  fecha: fechaHora().notNull().defaultNow(),
  fechaCompletada: fechaHora(),
  migradaACliente: boolean(),
  migradaAPendiente: boolean(),
  orden: integer().notNull().default(0),
});

export const proveedores = pgTable('proveedores', {
  id: id(),
  empresaId: ref().notNull(),
  nombreProveedor: text().notNull(),
  telefono1: text().notNull(),
  telefono2: text(),
  numeroCuenta1: text().notNull(),
  numeroCuenta2: text(),
  porcentajeComision: porcentaje().notNull().default(0),
  estatus: text().notNull().default('Activo'),
  ...tiempos,
});

export const reservaciones = pgTable('reservaciones', {
  id: id(),
  empresaId: ref().notNull(),
  clienteId: ref().notNull(),
  agenteId: ref().notNull(),
  fechaEntrada: dia().notNull(),
  fechaSalida: dia().notNull(),
  destino: text().notNull(),
  descripcion: text(),
  montoTotal: dinero().notNull(),
  moneda: text().notNull().default('MXN'),
  notas: text(),
  estatus: text().notNull().default('Activa'),
  abonado: dinero().notNull().default(0),
  pagadaAlAgente: boolean().notNull().default(false),
  comisionMonto: dinero(),
  comisionPorcentaje: porcentaje(),
  comisionEspecial: boolean(),
  comisionBase: dinero(),
  comisionMoneda: text(),
  comisionFechaLiquidacion: fechaHora(),
  comisionFecha: fechaHora(),
  comisionPagadaPor: jsonb(),
  documentosIniciados: boolean().notNull().default(false),
  version: integer().notNull().default(0),
  ...tiempos,
});

export const detalleReservacion = pgTable('detalle_reservacion', {
  id: id(),
  empresaId: ref().notNull(),
  reservacionId: ref().notNull(),
  proveedorId: ref().notNull(),
  claveReservacion: text().notNull(),
  montoReservacion: dinero().notNull(),
  porcentajeReservacion: porcentaje().notNull().default(0),
  montoComisionable: dinero().notNull(),
  totalReservacion: dinero(),
  pagado: dinero().notNull().default(0),
  orden: integer().notNull().default(0),
});

export const extrasServicio = pgTable('extras_servicio', {
  id: id(),
  detalleId: ref().notNull(),
  descripcion: text().notNull(),
  monto: dinero().notNull(),
  comisionable: boolean().notNull().default(false),
  porcentaje: porcentaje().notNull().default(0),
  montoComisionable: dinero().notNull().default(0),
  total: dinero(),
  orden: integer().notNull().default(0),
});

export const pendientes = pgTable('pendientes', {
  id: id(),
  empresaId: ref().notNull(),
  agenteId: ref().notNull(),
  creadoPor: jsonb(),
  titulo: text().notNull(),
  detalle: text(),
  tipo: text().notNull().default('otro'),
  fecha: dia().notNull(),
  hora: text(),
  prospectoId: ref(),
  clienteId: ref(),
  reservacionId: ref(),
  estatus: text().notNull().default('pendiente'),
  completadoEn: fechaHora(),
  completadoPor: jsonb(),
  pospuesto: integer().notNull().default(0),
  origen: jsonb(),
  automaticoRegla: text(),
  automaticoDetalleId: ref(),
  autorizacionTipo: text(),
  autorizacionPagoId: ref(),
  ...tiempos,
});

export const pendientesAutomaticos = pgTable('pendientes_automaticos', {
  id: id(),
  empresaId: ref().notNull(),
  clave: text().notNull(),
  regla: text().notNull(),
  registroId: ref(),
  pendienteId: ref(),
  creadoEn: fechaHora().notNull().defaultNow(),
});

export const peticionesReservacion = pgTable('peticiones_reservacion', {
  id: id(),
  empresaId: ref().notNull(),
  reservacionId: ref().notNull(),
  descripcion: text().notNull(),
  canal: text(),
  estatus: text().notNull().default('Solicitada'),
  motivo: text(),
  fechaSolicitud: fechaHora().notNull().defaultNow(),
  fechaEnviada: fechaHora(),
  fechaRespuesta: fechaHora(),
  registradoPor: jsonb(),
  pendienteId: ref(),
  orden: integer().notNull().default(0),
});

export const documentosReservacion = pgTable('documentos_reservacion', {
  id: id(),
  empresaId: ref().notNull(),
  reservacionId: ref().notNull(),
  nombre: text().notNull(),
  estatus: text().notNull().default('Pendiente'),
  actualizado: fechaHora(),
  orden: integer().notNull().default(0),
});

export const comprobantes = pgTable('comprobantes', {
  id: id(),
  empresaId: ref().notNull(),
  ruta: text().notNull(),
  nombreArchivo: text().notNull(),
  tipo: text().notNull(),
  tamano: integer().notNull(),
  subidoPor: jsonb(),
  ...tiempos,
});

// Columnas comunes de cobros al cliente y pagos a proveedores.
const columnasPago = () => ({
  monto: dinero().notNull(),
  moneda: text().notNull().default('MXN'),
  formaPago: text().notNull(),
  fecha: fechaHora().notNull().defaultNow(),
  referencia: text(),
  comprobanteId: ref(),
  estatus: text().notNull().default('Aplicado'),
  autorizadoPor: jsonb(),
  fechaAutorizacion: fechaHora(),
  motivoCancelacion: text(),
  fechaCancelacion: fechaHora(),
  canceladoPor: jsonb(),
  ...tiempos,
});

export const pagos = pgTable('pagos', {
  id: id(),
  empresaId: ref().notNull(),
  agenteId: ref().notNull(),
  reservacionId: ref().notNull(),
  ...columnasPago(),
});

export const pagosProveedores = pgTable('pagos_proveedores', {
  id: id(),
  empresaId: ref().notNull(),
  reservacionId: ref().notNull(),
  detalleId: ref().notNull(),
  proveedorId: ref().notNull(),
  agenteId: ref().notNull(),
  ...columnasPago(),
});

export const bitacora = pgTable('bitacora', {
  id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  entidad: text().notNull(),
  entidadId: ref().notNull(),
  empresaId: ref(),
  campo: text().notNull(),
  valorAnterior: jsonb(),
  valorNuevo: jsonb(),
  usuario: jsonb(),
  fecha: fechaHora().notNull().defaultNow(),
});

export const tokensRevocados = pgTable('tokens_revocados', {
  token: text().primaryKey(),
  expiraEn: fechaHora().notNull(),
});

export const intentosLogin = pgTable('intentos_login', {
  clave: text().primaryKey(),
  intentos: integer().notNull().default(0),
  expiraEn: fechaHora().notNull(),
});

export const recuperacionesPassword = pgTable('recuperaciones_password', {
  id: id(),
  agenteId: ref().notNull(),
  tokenHash: text().notNull(),
  expiraEn: fechaHora().notNull(),
  usadoEn: fechaHora(),
  ip: text(),
  ...tiempos,
});
