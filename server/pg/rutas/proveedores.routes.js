// /api/proveedores en Postgres. Mismo comportamiento que server/routes/proveedores.routes.js.
import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { db, transaccion } from '../../../database/pg/conexion.js';
import { proveedores } from '../../../database/pg/esquema.js';
import { registrarCambios, registrarEvento } from '../../../database/pg/bitacora.js';
import { normalizar, validarProveedor, aApi } from '../../../database/pg/modelos/proveedores.js';
import { soloCambios } from '../../../database/pg/formato.js';
import {
  condicionEmpresa, perteneceAlAlcance, empresaDeLaSesion, sinSuperAdmin, soloCampos, busqueda,
  usuarioDeLaSesion, errorHttp, idValido, ordenDe, paginar, ascTexto, count,
} from '../tenant.js';

const router = Router();

router.use(sinSuperAdmin('El rol superAdmin no puede consultar ni gestionar proveedores de las empresas.'));

const CAMPOS = ['nombreProveedor', 'telefono1', 'telefono2', 'numeroCuenta1', 'numeroCuenta2', 'porcentajeComision', 'estatus'];

const buscarProveedor = async (id) => (await db().select().from(proveedores).where(eq(proveedores.id, idValido(id))))[0];

router.get('/', async (req, res, next) => {
  try {
    const condiciones = [condicionEmpresa(req, proveedores)];
    const busca = busqueda(req.query.q);
    if (busca) condiciones.push(busca(proveedores.nombreProveedor));
    if (req.query.estatus) condiciones.push(eq(proveedores.estatus, String(req.query.estatus)));
    const where = and(...condiciones);
    const orden = ordenDe(req, { nombre: [ascTexto(proveedores.nombreProveedor)] }, [desc(proveedores.createdAt)]);
    res.json(await paginar(req, {
      consulta: async (limite, saltar) => (await db().select().from(proveedores).where(where)
        .orderBy(...orden, desc(proveedores.id)).limit(limite).offset(saltar)).map((f) => aApi(f)),
      contar: db().select({ total: count() }).from(proveedores).where(where),
    }));
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const proveedor = await buscarProveedor(req.params.id);
    if (!proveedor) return res.status(404).json({ error: 'Proveedor no encontrado' });
    if (!perteneceAlAlcance(proveedor, req)) {
      return res.status(403).json({ error: 'No tienes permiso para ver este proveedor.' });
    }
    res.json(aApi(proveedor));
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    // La empresa nunca se toma del body: siempre es la de la sesión de quien crea.
    const empresa = empresaDeLaSesion(req, 'Tu sesión no tiene una empresa asociada; no puedes crear proveedores.');
    const datos = normalizar(soloCampos(req.body, CAMPOS));
    validarProveedor(datos);
    const proveedor = await transaccion(async (tx) => {
      const [nuevo] = await tx.insert(proveedores).values({ ...datos, empresaId: empresa }).returning();
      await registrarEvento({
        entidad: 'Proveedor', entidadId: nuevo.id, empresa, evento: 'alta',
        detalle: nuevo.nombreProveedor, usuario: usuarioDeLaSesion(req),
      }, tx);
      return nuevo;
    });
    res.status(201).json(aApi(proveedor));
  } catch (err) {
    next(err);
  }
});

router.put('/:id', async (req, res, next) => {
  try {
    const proveedor = await buscarProveedor(req.params.id);
    if (!proveedor) return res.status(404).json({ error: 'Proveedor no encontrado' });
    if (!perteneceAlAlcance(proveedor, req)) {
      return res.status(403).json({ error: 'No tienes permiso para editar este proveedor.' });
    }

    const cambios = soloCampos(req.body, CAMPOS);
    // Un Agente puede editar proveedores de su empresa, pero no darlos de baja.
    if (cambios.estatus === 'Baja' && proveedor.estatus !== 'Baja' && req.agente.rol === 'Agente') {
      throw errorHttp(403, 'No tienes permiso para dar de baja proveedores.');
    }
    const datos = normalizar(cambios);
    validarProveedor({ ...proveedor, ...datos });
    const modificadas = soloCambios(datos, proveedor);

    const actualizado = await transaccion(async (tx) => {
      let fila = proveedor;
      if (Object.keys(modificadas).length) {
        [fila] = await tx.update(proveedores).set(modificadas).where(eq(proveedores.id, proveedor.id)).returning();
      }
      await registrarCambios({
        entidad: 'Proveedor', entidadId: proveedor.id, empresa: proveedor.empresaId,
        anterior: aApi(proveedor), nuevo: cambios, usuario: usuarioDeLaSesion(req),
      }, tx);
      return fila;
    });
    res.json(aApi(actualizado));
  } catch (err) {
    next(err);
  }
});

// No hay DELETE: los proveedores se dan de baja lógicamente (estatus = Baja)
// porque las reservaciones históricas los siguen referenciando.

export default router;
