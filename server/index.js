// Servidor local (`npm run server`). En Vercel no se usa: la API corre como
// función (api/index.js) con la misma app.
import app from './app.js';
import { connectDB } from '../database/index.js';

const PORT = process.env.PORT || 4000;
const escuchar = () => app.listen(PORT, () => console.log(`API escuchando en http://localhost:${PORT}`));

// Con BASE_DATOS=postgres (migración en curso) no se usa Mongo: la conexión a
// Postgres se abre sola en la primera consulta.
if (process.env.BASE_DATOS === 'postgres') {
  console.log('Base de datos: Postgres');
  escuchar();
} else {
  connectDB()
    .then(escuchar)
    .catch((err) => {
      console.error('No se pudo conectar a MongoDB:', err.message);
      process.exit(1);
    });
}
