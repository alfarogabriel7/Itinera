import mongoose from 'mongoose';

// Enlaces para restablecer la contraseña (POST /api/auth/olvide).
// Solo se guarda el hash SHA-256 del código del enlace: quien lea la base no
// puede usar los enlaces. Cada enlace sirve una sola vez y vence en 30 minutos;
// Mongo borra los vencidos solo (TTL).
const RecuperacionPasswordSchema = new mongoose.Schema({
  agente: { type: mongoose.Schema.Types.ObjectId, ref: 'Agente', required: true },
  tokenHash: { type: String, required: true, unique: true },
  expiraEn: { type: Date, required: true },
  usadoEn: { type: Date, default: null },
  ip: { type: String },
}, { timestamps: true });

RecuperacionPasswordSchema.index({ expiraEn: 1 }, { expireAfterSeconds: 0 });
RecuperacionPasswordSchema.index({ agente: 1, usadoEn: 1 });

export default mongoose.model('RecuperacionPassword', RecuperacionPasswordSchema, 'recuperacionespassword');
