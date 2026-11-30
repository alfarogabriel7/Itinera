import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { campoCorreo } from '../validaciones/correo.js';

const SALT_ROUNDS = 12;

// Mínimo 8 caracteres, al menos una mayúscula, un número y un carácter especial.
const PASSWORD_REGEX = /^(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;

const AgenteSchema = new mongoose.Schema(
  {
    nombre: { type: String, required: true, trim: true, maxlength: 100 },
    // Usuario para iniciar sesión: único en toda la BD.
    userId: {
      type: String,
      required: [true, 'El usuario (userId) es obligatorio'],
      unique: true,
      trim: true,
      lowercase: true,
      minlength: 3,
      maxlength: 40,
      match: [/^[a-z0-9._-]+$/, 'El usuario solo puede contener letras, números, puntos, guiones y guiones bajos'],
    },
    // A dónde llega el enlace para recuperar la contraseña. Opcional: sin correo,
    // el Administrador le asigna una contraseña nueva desde Agentes.
    // Regla única de correo: database/validaciones/correo.js.
    correo: campoCorreo(),
    rol: { type: String, enum: ['superAdmin', 'Administrador', 'Agente'], required: true, default: 'Agente' },
    // Empresa a la que pertenece el agente. Solo el rol superAdmin no está
    // ligado a ninguna empresa (opera a nivel de toda la plataforma).
    empresa: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Empresa',
      required: function () { return this.rol !== 'superAdmin'; },
    },
    // Mismos valores que Empresa. "Baja" = sin acceso, pero conserva su historial.
    estatus: { type: String, enum: ['Activo', 'Baja'], default: 'Activo' },
    // % de cada venta que la agencia le paga al agente. Lo fija y lo ve solo el
    // Administrador de la empresa (ver agentes.routes.js).
    porcentajeComision: {
      type: Number, default: 0,
      min: [0, 'El % de comisión del agente no puede ser negativo'],
      max: [100, 'El % de comisión del agente no puede ser mayor a 100'],
    },
    // select: false -> nunca se incluye en find()/findById() salvo que se pida explícitamente con .select('+password')
    password: {
      type: String,
      required: [true, 'La contraseña es obligatoria'],
      select: false,
      validate: {
        validator: (v) => PASSWORD_REGEX.test(v),
        message: 'La contraseña debe tener al menos 8 caracteres, una mayúscula, un número y un carácter especial',
      },
    },
    // Al cambiar la contraseña se cierran las sesiones abiertas: requireAuth
    // rechaza los tokens emitidos antes de esta fecha, salvo los de la sesión
    // que hizo el cambio (sesionCambioPassword = su sid), para no sacar de la
    // app a quien acaba de cambiar su propia contraseña.
    passwordCambiadoEn: { type: Date, select: false },
    sesionCambioPassword: { type: String, select: false },
  },
  { timestamps: true }
);

AgenteSchema.index({ nombre: 'text' });
AgenteSchema.index({ empresa: 1, estatus: 1 });

// Regla de negocio: solo puede existir un Administrador por empresa.
// partialFilterExpression hace que el índice único solo aplique a los
// documentos con rol 'Administrador'; los Agente de la misma empresa no chocan.
AgenteSchema.index(
  { empresa: 1 },
  { unique: true, partialFilterExpression: { rol: 'Administrador' } }
);

// Hashea la contraseña solo cuando se crea el agente o cuando se le asigna una nueva.
// Corre después de la validación (pre-save, no pre-validate), así el validador de arriba
// siempre evalúa la contraseña en texto plano, nunca el hash.
AgenteSchema.pre('save', async function () {
  if (!this.isModified('password')) return;
  this.password = await bcrypt.hash(this.password, SALT_ROUNDS);
  if (!this.isNew) {
    this.passwordCambiadoEn = new Date();
    // Solo sigue activa la sesión indicada con cambiarPassword(); si no hay
    // (p. ej. recuperación por correo), se cierran todas.
    this.sesionCambioPassword = this._sidCambioPassword || undefined;
  }
});

// Cambia la contraseña. sidQueLaCambia: la sesión que hace el cambio, que sigue
// activa (cuando alguien cambia la suya); las demás sesiones se cierran.
AgenteSchema.methods.cambiarPassword = function (nueva, sidQueLaCambia = null) {
  this.password = nueva;
  this._sidCambioPassword = sidQueLaCambia || null;
};

AgenteSchema.methods.compararPassword = function (passwordPlano) {
  return bcrypt.compare(passwordPlano, this.password);
};

// Defensa en profundidad: aunque password ya viene excluido por select:false,
// nos aseguramos de que nunca se filtre si algún día se selecciona explícitamente.
AgenteSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.password;
    delete ret.passwordCambiadoEn;
    delete ret.sesionCambioPassword;
    return ret;
  },
});

export default mongoose.model('Agente', AgenteSchema);
