// Envío de correos de la plataforma (recuperar contraseña, avisos).
//
// Todo el envío pasa por enviarCorreo(): cambiar de proveedor (Resend, Amazon
// SES, Brevo…) solo toca este archivo.
//
// Variables de entorno:
//   RESEND_API_KEY    clave de Resend (resend.com → API Keys).
//   CORREO_REMITENTE  p. ej. "Rutana <no-responder@rutana.mx>"; el dominio debe
//                     estar verificado en Resend.
//   APP_URL           dirección pública de la app, p. ej. https://app.rutana.mx
//                     (para armar los enlaces; nunca se toma del encabezado Host).
//
// Sin RESEND_API_KEY, fuera de producción, el correo no se envía: se muestra
// en la consola del servidor (para probar en local sin mandar correos reales).

const ES_PRODUCCION = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
const URL_RESEND = 'https://api.resend.com/emails';

export function urlDeLaApp() {
  const url = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (url) return url;
  if (ES_PRODUCCION) throw new Error('Falta la variable de entorno APP_URL.');
  return 'http://localhost:5173';
}

// Devuelve { id } del proveedor, o { simulado: true } en local.
export async function enviarCorreo({ para, asunto, html, texto }) {
  const clave = process.env.RESEND_API_KEY;
  if (!clave) {
    if (ES_PRODUCCION) throw new Error('Falta la variable de entorno RESEND_API_KEY.');
    console.log(`\n──── Correo (simulado, sin RESEND_API_KEY) ────\nPara: ${para}\nAsunto: ${asunto}\n\n${texto}\n───────────────────────────────────────────────\n`);
    return { simulado: true };
  }
  const remitente = process.env.CORREO_REMITENTE || 'Rutana <no-responder@rutana.mx>';
  const res = await fetch(URL_RESEND, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clave}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: remitente, to: [para], subject: asunto, html, text: texto }),
    signal: AbortSignal.timeout(10000),
  });
  const cuerpo = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Resend respondió ${res.status}: ${cuerpo.message || cuerpo.name || 'error desconocido'}`);
  return { id: cuerpo.id };
}

// ── Plantillas ───────────────────────────────────────────────────────────────
// HTML de correo: tablas y estilos en línea (los clientes de correo ignoran CSS externo).

const escapar = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function marco({ titulo, cuerpoHtml, pie }) {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapar(titulo)}</title></head>
<body style="margin:0;padding:0;background:#F2F6F6;font-family:Arial,Helvetica,sans-serif;color:#36575D;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F2F6F6;padding:24px 12px;"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;overflow:hidden;">
<tr><td style="background:#0B4F5C;padding:20px 28px;color:#ffffff;font-size:22px;font-weight:bold;letter-spacing:.5px;">Rutana</td></tr>
<tr><td style="padding:28px;font-size:15px;line-height:1.55;">${cuerpoHtml}</td></tr>
<tr><td style="padding:16px 28px;background:#F2F6F6;font-size:12px;color:#5b7479;line-height:1.5;">${pie}</td></tr>
</table></td></tr></table></body></html>`;
}

export function correoRecuperarPassword({ nombre, userId, enlace, minutos }) {
  const asunto = 'Restablece tu contraseña de Rutana';
  const html = marco({
    titulo: asunto,
    cuerpoHtml: `<p style="margin:0 0 12px;font-size:18px;font-weight:bold;color:#083E48;">Hola, ${escapar(nombre)}</p>
<p style="margin:0 0 12px;">Recibimos una solicitud para restablecer la contraseña de tu usuario <strong>${escapar(userId)}</strong>.</p>
<p style="margin:0 0 22px;">Presiona el botón para elegir una nueva. El enlace vence en <strong>${minutos} minutos</strong> y solo se puede usar una vez.</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 22px;"><tr><td style="border-radius:10px;background:#F26B4F;">
<a href="${escapar(enlace)}" style="display:inline-block;padding:13px 26px;color:#ffffff;font-weight:bold;text-decoration:none;font-size:15px;">Restablecer contraseña</a>
</td></tr></table>
<p style="margin:0 0 6px;font-size:13px;color:#5b7479;">Si el botón no funciona, copia este enlace en tu navegador:</p>
<p style="margin:0;font-size:12px;word-break:break-all;"><a href="${escapar(enlace)}" style="color:#0B4F5C;">${escapar(enlace)}</a></p>`,
    pie: 'Si no pediste este cambio, ignora este correo: tu contraseña sigue igual. Nadie de Rutana te pedirá tu contraseña.',
  });
  const texto = `Hola, ${nombre}

Recibimos una solicitud para restablecer la contraseña de tu usuario ${userId}.
Abre este enlace para elegir una nueva (vence en ${minutos} minutos y solo se puede usar una vez):

${enlace}

Si no pediste este cambio, ignora este correo: tu contraseña sigue igual.`;
  return { asunto, html, texto };
}

export function correoPasswordCambiada({ nombre, userId, fecha }) {
  const asunto = 'Tu contraseña de Rutana cambió';
  const cuando = new Intl.DateTimeFormat('es-MX', { dateStyle: 'long', timeStyle: 'short', timeZone: 'America/Mexico_City' }).format(fecha);
  const html = marco({
    titulo: asunto,
    cuerpoHtml: `<p style="margin:0 0 12px;font-size:18px;font-weight:bold;color:#083E48;">Hola, ${escapar(nombre)}</p>
<p style="margin:0 0 12px;">La contraseña de tu usuario <strong>${escapar(userId)}</strong> se cambió el ${escapar(cuando)} (hora del centro de México).</p>
<p style="margin:0;">Por seguridad, se cerraron las sesiones que tenías abiertas.</p>`,
    pie: 'Si no fuiste tú, avisa de inmediato al administrador de tu agencia para que bloquee tu usuario.',
  });
  const texto = `Hola, ${nombre}

La contraseña de tu usuario ${userId} se cambió el ${cuando} (hora del centro de México).
Por seguridad, se cerraron las sesiones que tenías abiertas.

Si no fuiste tú, avisa de inmediato al administrador de tu agencia.`;
  return { asunto, html, texto };
}
