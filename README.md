# Asistente del Dr. Adolfo Montenegro

Agente de IA que atiende el WhatsApp del Dr. Adolfo (+56 9 8742 3993) y agenda en la agenda de la web Albar. Es una copia aparte del agente de Clínica Albar: no lo toca.

Qué hace:

- **Leads nuevos.** Se presenta como Mariana, la asistente virtual del Dr. (el nombre se cambia con `ASISTENTE_NOMBRE`), y hace el discovery. Valida en un mensaje aparte. Ofrece dos horas en días distintos y cobra la primera consulta ($25.000) con el link de Mercado Pago de la web. Pide el nombre y el correo antes de reservar, y el RUT después del pago.
- **Pacientes conocidos.** Los reconoce por su celular, con la lista de pacientes de la web Albar (que se carga en Albar con su Estado y Tratamientos), así que no les hace discovery ni les cobra la primera consulta. Los invita a comenzar, agenda su sesión o control y deriva lo clínico al Dr.
- **Órdenes del Dr. Adolfo por WhatsApp.** Escríbele desde tu número personal, por ejemplo *"agenda a Yasna y a Jaime"*:
  1. Busca a los pacientes y arma un bloque de horas seguidas, pegado a los que ya tienes agendados.
  2. Te muestra la propuesta y **espera tu "sí" en un mensaje nuevo** antes de escribirle a nadie.
  3. Cuando apruebas, reserva las horas y les pregunta si pueden asistir.
  4. Entiende "sí", "no" u "otro día": confirma, libera la hora o busca otra.
  5. Al que confirma le manda la confirmación por WhatsApp, y a ti te avisa de cada respuesta.
- **Página en el panel de Albar** ("Asistente WhatsApp", para recepción y el Dr. Adolfo). Muestra cómo van las órdenes y permite marcar pacientes con casillas para agendarlos en bloque o invitarlos a comenzar o a control, siempre viendo la propuesta antes de enviar. Habla con este agente por `/api/ordenes`, con la misma `BOT_API_SECRET`.
- **Horas en bloque.** Siempre prefiere horas pegadas a pacientes ya agendados y días en que ya vas a la consulta.
- **Urgencias.** Te avisa a tu WhatsApp personal y nunca le da ese número al paciente.

Los textos del agente se editan sin tocar código:

- `src/textos/prompt-paciente.md`: lo que habla con pacientes.
- `src/textos/prompt-admin.md`: lo que habla contigo.
- `src/textos/periodontitis.md`: preguntas frecuentes, basadas en la guía EFP S3 adaptada por SEPA.

## Puesta en marcha

1. **En la web Albar** (requiere el cambio "tratamientos internos" de albar-web):
   - Crea **Primera consulta**: categoría Evaluación, $25.000, 60 min, solo con el Dr. Adolfo.
   - Crea **Sesión de tratamiento**: categoría *Interno*, $0, 60 min, solo con el Dr. Adolfo. No aparece en la web pública.
   - Anota los ids de los dos tratamientos y el tuyo como profesional.
2. **En Railway:**
   - Crea un servicio nuevo desde este repositorio, con un volumen en `/data`.
   - Copia las variables de `.env.example`. Usa el mismo `BOT_API_SECRET` que la web, y pon `ALBAR_WEB_URL` y los ids del paso 1.
   - En las variables de **albar-web** agrega `AGENTE_URL` (la dirección de este servicio) y `AGENTE_PROFESIONAL_ID` (tu id de profesional). Así aparece "Asistente WhatsApp" en el panel.
3. **En Dualhook:** conecta el 3993 en coexistencia y apunta el webhook a `https://TU-APP.up.railway.app/webhook`.
4. **Plantillas de Meta** (español; ya creadas en la cuenta de Mariana el 22 dic 2026):

| Nombre | Categoría | Texto |
|---|---|---|
| `recordatorio_cita` | Utilidad | Hola {{1}}, ¿cómo estás? Soy Mariana, la asistente virtual del Dr. Adolfo Montenegro. Te recuerdo tu {{2}} agendada para el {{3}}. 📍 7 Norte 645, of. 906, Viña del Mar. ¿Nos confirmas tu asistencia? (botones *Confirmo* / *Necesito reagendar*) |
| `confirmacion_cita` | Utilidad | Hola {{1}}, ¿cómo estás? Soy Mariana… Tu {{2}} quedó agendada para el {{3}}. 📍 … Si necesitas cambiarla, respóndeme por aquí. (se manda cuando agendas tú desde el panel o alguien reserva en la web) |
| `orden_agenda` | Utilidad | Hola {{1}}, ¿cómo estás? Soy Mariana… Tengo la misión de agendarte: te reservamos el {{2}} a las {{3}} para seguir con tu tratamiento. ¿Puedes asistir? |
| `aviso_interno` | Utilidad | Aviso de Mariana para el Dr. Adolfo: {{1}} Respóndeme por aquí si necesitas algo más. (`TEMPLATE_AVISO_ADMIN=aviso_interno`) |
| `recaptura_perio` | Marketing | Invitar a comenzar, tratamientos de encías: …Lo complejo de la periodontitis es que avanza sin doler y los dientes se van soltando. ¿Te animas a empezar o lo dejamos para más adelante? 😊 |
| `recaptura_v2` | Marketing | Invitar a comenzar, otros tratamientos: …si pudiste pensar en tu tratamiento de {{2}} y si tomaste alguna decisión. ¿Te animas a empezar…? |
| `recaptura` | Marketing | (antigua, respaldo mientras Meta aprueba las nuevas) |
| `control` | Marketing | …Tengo la misión de agendarte tu control de encías 🦷 ¿Te busco una hora? |
| `primera_consulta` | Marketing | …Quedó pendiente tu primera consulta para revisar tus encías. ¿Te ayudo a buscar una hora que te acomode? |
| `seguimiento` | Marketing | …Te escribo por si te quedó alguna duda sobre tu evaluación de encías 🦷 ¿Te busco una hora? (`TEMPLATE_SEGUIMIENTO=seguimiento`) |

5. **Carga los pacientes en Albar:** Panel → Pacientes → Cargar desde Excel, con el CSV que trae Estado y Tratamientos. El agente copia la lista cada 10 minutos, y al tiro cuando le escribe un número que no conoce. Los que no tienen celular válido, o lo comparten con otro paciente, no se pueden reconocer: corrígelos en la ficha.
6. **Prueba con otro teléfono** antes de abrirlo a pacientes reales.

---

# (Base) Agente de WhatsApp · Clínica Dental Albar

Bot propio que atiende el WhatsApp de la clínica con Claude:

- Responde dudas y da solo los valores permitidos (evaluación $10.000 y limpieza $35.000). Lo demás lo lleva a evaluación.
- Califica a cada persona (caliente / tibio / frío), anota el motivo en lenguaje clínico y guarda de qué anuncio llegó.
- Agenda en tu Google Calendar. Nunca ofrece horas para el mismo día, prefiere horas pegadas a pacientes ya agendados y ofrece un día por línea.
- Sigue tu orden de cierre: hora → datos (nombre, RUT validado, nacimiento, correo) → link de Mercado Pago → foto del comprobante.
- Lee el comprobante con la imagen o el PDF y confirma solo. Manda el resumen de la cita y te avisa para que verifiques el pago.
- Si no pagan en 12 h, recuerda una vez y después libera la hora.
- Recuerda la cita 24 h antes con botones "Confirmo" / "Necesito reagendar".
- Hace seguimiento a los leads que dejan de responder: máximo 3 intentos, nunca de noche y nunca sobre un "no".
- Te pasa el chat a ti ante urgencias, reclamos o lo que no sepa, y en ese chat deja de responder.

En la agenda, las citas sin pago salen en amarillo (🟡 PENDIENTE PAGO) y las confirmadas en verde (✅). Las que el paciente confirmó en el recordatorio salen como ✅✅.

---

## 1. Pruébalo en tu computador (10 minutos)

Solo necesitas una clave de la API de Claude. WhatsApp y Google todavía no hacen falta.

1. Instala Node.js 22 o superior desde nodejs.org.
2. Descomprime la carpeta, abre una terminal dentro de ella y corre `npm install`.
3. Copia `.env.example` como `.env` y pega tu `ANTHROPIC_API_KEY` (la sacas en console.anthropic.com → API Keys).
4. Corre `npm run probar` y chatea como si fueras un paciente. Escribe `/foto` para simular que mandas el comprobante.

Ahí ajustas el tono y las reglas antes de exponerlo a pacientes reales.

## 2. Qué revisar en `src/negocio.js`

Todo lo de la clínica está en ese archivo. Lo marcado con ⚠️ lo dejé supuesto:

- **Dirección**: puse 7 Norte 645, of. 906. Confirma que es la de Albar.
- **Horario**: lunes a viernes, 10:00–13:00 y 14:30–19:00 (viernes hasta 18:00). Cámbialo a tus días reales.
- **Abono en la limpieza**: dejé $10.000 de abono también para la higiene. Si no lo quieres, pon `abono: 0` y la hora se confirma apenas da los datos.
- **Fonasa / isapre**: dejé "atención particular, sin bonos Fonasa".
- **Feriados y vacaciones**: en `diasBloqueados`.

## 3. Agenda: la web Albar (recomendado)

El bot usa la **misma agenda de tu web** (albar-web en Railway): mismos tratamientos, precios, profesionales, horarios, bloqueos y pagos (Flow / Mercado Pago). Lo que se reserva por WhatsApp aparece en el panel como reserva con origen `whatsapp`.

1. Inventa una clave larga (40+ caracteres). Ponla en **los dos** servicios de Railway:
   - `albar-web` → Variables → `BOT_API_SECRET=…`
   - `agente-albar` → Variables → `BOT_API_SECRET=…` (la misma) y `ALBAR_WEB_URL=https://albar-web-production.up.railway.app`
2. Listo. El bot deja de usar Google Calendar.

Cómo funciona:
- Ofrece horas que calcula la web (respeta turnos, bloqueos y el sillón).
- Cuando el paciente elige y da sus datos, crea la reserva en la web y le manda el **link de pago** de la web. La hora se guarda `MINUTOS_PARA_PAGAR` minutos.
- Cada minuto revisa si pagó: si pagó, le manda el resumen por WhatsApp y te avisa; si no, libera la hora y le avisa.
- Trae las reservas confirmadas de los próximos 7 días (también las hechas en la web o el panel) para mandar el recordatorio 24 h antes.
- Reagendar, cancelar y "Confirmo" quedan registrados en la web.

## 3b. Google Calendar (solo si no usas la web)

1. En Google Calendar crea un calendario nuevo, por ejemplo "Clínica Albar". En su configuración copia el **ID del calendario** (`GOOGLE_CALENDAR_ID`).
2. Entra a console.cloud.google.com, crea un proyecto y activa **Google Calendar API**.
3. Ve a *IAM y administración → Cuentas de servicio*, crea una cuenta y, en *Claves*, descarga una clave **JSON**.
4. Del JSON, copia `client_email` en `GOOGLE_CLIENT_EMAIL` y `private_key` en `GOOGLE_PRIVATE_KEY`.
5. Vuelve a la configuración del calendario. En *Compartir con personas específicas* agrega el `client_email` con el permiso **"Hacer cambios en eventos"**.

Lo que tú bloquees a mano en ese calendario (horas médicas, otros pacientes, vacaciones) el bot lo respeta.

## 4A. WhatsApp con 360dialog (lo que estás usando)

1. En app.360dialog.com da de alta el número. Si eliges **coexistencia**, puedes seguir usando la app WhatsApp Business en ese número y el bot a la vez.
2. Cuando el número esté activo, genera su **API Key** y pégala en `D360_API_KEY`. Deja `WHATSAPP_PROVIDER=360dialog`.
3. Inventa una clave larga para `WHATSAPP_VERIFY_TOKEN`. El bot rechaza cualquier mensaje que no la traiga.
4. Con el bot ya publicado en Railway (paso 5), corre en tu computador:
   `npm run webhook-360 -- https://TU-APP.up.railway.app/webhook`
   Eso le dice a 360dialog adónde mandar los mensajes, junto con la clave secreta.
5. Crea las plantillas de la tabla de más abajo desde el panel de 360dialog (sección de plantillas). Son las mismas que en Meta.

Con coexistencia, cuando respondas tú desde la app, el bot se calla 12 h en ese chat.

## 4B. WhatsApp con Meta directo (alternativa)

**El número.** Con la API oficial, el número del bot no puede estar a la vez en la app normal de WhatsApp. Tienes dos caminos:

- **Número dedicado para Albar (lo más simple).** Usa un chip nuevo, por ejemplo el que compraste para la agenda. Si ese chip tiene WhatsApp, primero borra esa cuenta.
- **Coexistencia.** Permite usar la app WhatsApp Business y la API en el mismo número. Se activa a través de un proveedor (Embedded Signup), así que puedes preguntarle a tu proveedor de API de WhatsApp si lo ofrece. Si la usas, suscribe también el campo `smb_message_echoes`: cuando respondas tú desde la app, el bot se calla 12 h en ese chat.

**Pasos:**

1. En developers.facebook.com crea una app de tipo **Business** y agrégale el producto **WhatsApp**.
2. En *WhatsApp → API Setup* agrega y verifica el número. Copia el **Phone number ID** (`WHATSAPP_PHONE_NUMBER_ID`).
3. Crea el token permanente. En business.facebook.com → *Configuración → Usuarios del sistema*, crea un usuario administrador y asígnale la app y la cuenta de WhatsApp. Genera un token con los permisos `whatsapp_business_messaging` y `whatsapp_business_management` y pégalo en `WHATSAPP_TOKEN`.
4. En *App settings → Basic*, copia el **App secret** en `WHATSAPP_APP_SECRET`.
5. Cuando el servidor esté arriba (paso 6), ve a *WhatsApp → Configuration → Webhook*:
   - Callback URL: `https://TU-APP.up.railway.app/webhook`
   - Verify token: el mismo valor que pusiste en `WHATSAPP_VERIFY_TOKEN`
   - Suscribe el campo **messages** (y `smb_message_echoes` si usas coexistencia).

**Plantillas.** Créalas en *WhatsApp Manager → Plantillas*, en español y en categoría **Utilidad**. Fuera de la ventana de 24 h, WhatsApp solo deja escribir con plantillas aprobadas.

| Nombre | Texto | Botones |
|---|---|---|
| `recordatorio_cita` | Hola {{1}}, ¿cómo estás? Te recuerdo tu {{2}} en Clínica Dental Albar: {{3}}. ¿Nos confirmas tu asistencia? | Respuesta rápida: "Confirmo" y "Necesito reagendar" |
| `aviso_interno` | Aviso del bot de Albar: {{1}} | — |
| `seguimiento` (opcional, categoría Marketing) | Hola {{1}}, ¿cómo estás? Te escribo por tu consulta en Clínica Albar. ¿Te ayudo a dejar tu hora? | — |

Si no creas `aviso_interno`, te llegan igual los avisos siempre que le hayas escrito algo al bot desde tu número en las últimas 24 h. Basta con mandarle "agenda" cada mañana.

## 4C. Instagram (mensajes directos)

Mariana también contesta los DMs de Instagram (ahí llegan los anuncios). Conversa igual que por WhatsApp,
pero **para reservar le pide su WhatsApp**: Instagram solo deja responder dentro de 24 h y no tiene
plantillas, así que la confirmación fuera de esa ventana y el recordatorio le llegan por WhatsApp.
Los dos chats quedan vinculados: si después escribe por WhatsApp, Mariana ve su cita.

1. En developers.facebook.com crea una app (tipo Empresa) y agrega el caso de uso
   **"Administrar mensajes y contenido en Instagram"** (API con inicio de sesión de Instagram).
2. En *Configuración de la API con inicio de sesión de Instagram*: agrega la cuenta @dradolfomontenegro
   y presiona **Generar token** → cópialo en Railway como `INSTAGRAM_TOKEN`.
3. En la misma página, *Configurar webhooks*:
   - URL: `https://agente-dr-adolfo-production.up.railway.app/webhook/instagram`
   - Token de verificación: el mismo `WHATSAPP_VERIFY_TOKEN` (o `INSTAGRAM_VERIFY_TOKEN`)
   - Suscríbete al campo **messages**.
4. Copia la *Clave secreta de la app de Instagram* en Railway como `INSTAGRAM_APP_SECRET`.
5. En la app de Instagram: Configuración → Mensajes → Herramientas conectadas → permitir acceso a los mensajes.
6. Mientras pruebas, Mariana solo le responde a quien autorices: `prueba ig:<id>` (el id sale en los avisos).
   En modo prueba los DMs no autorizados no generan aviso: los sigue atendiendo Zolutium.
7. El día del cambio: apaga el agente de Zolutium en Instagram y escribe `prueba off`.

**Si la app usa "inicio de sesión unificado" (Facebook):** pon `INSTAGRAM_API_URL=https://graph.facebook.com/v23.0`, usa como `INSTAGRAM_TOKEN` el token de la **página de Facebook** vinculada a la cuenta de Instagram (no vence, no se renueva) y como `INSTAGRAM_APP_SECRET` la clave secreta de la app (Configuración → Básica).

Si respondes tú desde Instagram, Mariana se calla en ese chat 12 h, igual que en WhatsApp.

## 5. Railway

1. Sube esta carpeta a un repositorio de GitHub y créalo como servicio nuevo en Railway (*New → GitHub Repo*). También puedes usar `railway up` desde la terminal.
2. En *Variables* pega todo lo de `.env.example` con tus valores.
3. En *Settings → Volumes* agrega un volumen montado en `/data` y deja `DATA_DIR=/data`. Sin el volumen, la base de datos se borra en cada despliegue.
4. En *Settings → Networking* genera el dominio público. Esa es la URL del webhook.
5. Abre `https://TU-APP.up.railway.app/`. Debe decir "Agente WhatsApp Clínica Albar funcionando ✅".

## 6. Uso del día a día (desde tu WhatsApp personal)

Escríbele al número del bot desde el número que pusiste en `ADMIN_PHONES`:

| Comando | Qué hace |
|---|---|
| `agenda` | Lista las citas de los próximos 7 días |
| `ficha 912345678` | Datos, motivo y notas del paciente |
| `pausa 912345678` | El bot deja de responderle (tomas tú el chat) |
| `activa 912345678` | El bot vuelve a responderle |
| `pagado 912345678` | Marcas el abono como verificado |
| `nopago 912345678` | La hora vuelve a "pendiente de pago" y el bot se pausa para que hables tú |
| `estado` | Muestra si Mariana está en pausa general o en modo prueba |
| `pausa todo` / `activa todo` | Apaga o prende a Mariana con todos (a ti te sigue respondiendo) |
| `prueba 912345678` | Autoriza ese número en modo prueba |
| `quitar 912345678` | Lo saca del modo prueba |
| `prueba off` / `prueba on` | Mariana habla con todos / solo con los autorizados |

**Notas de voz:** si agregas `OPENAI_API_KEY` (o `GROQ_API_KEY`) en Railway, Mariana transcribe los audios y los responde. Sin clave, pide con amabilidad que le escriban.

**Modo prueba (viene encendido):** Mariana solo le escribe a los números autorizados. Si le escribe alguien más, no le responde y te avisa (máximo una vez cada 6 h por persona) para que contestes tú. Tampoco salen recordatorios, seguimientos ni órdenes a números no autorizados. Lo mismo pasa con `pausa todo`, pero con todos.

Te llegan avisos de 🔥 leads calientes, 💰 horas pagadas (para verificar en Mercado Pago), 🙋 derivaciones, 🚨 urgencias, 🔁 reagendamientos, ❌ cancelaciones y 🕓 horas liberadas.

Desde tu número no puedes probar como paciente. Para probar en WhatsApp real usa otro teléfono.

### Recordatorios y confirmación

Mariana recuerda cada hora **2 días antes, 1 día antes y la mañana del día** (desde las 8:00), con botones
"Confirmo / Necesito reagendar". Si ya confirmó, no le vuelve a preguntar: solo le llega "te esperamos hoy".
Si a 3 horas de la cita sigue sin confirmar, te avisa y puedes escribir `libera <n° de cita>`: la hora queda
libre en Albar y Mariana le ofrece reagendar. Para que la libere sola, en `src/negocio.js` cambia
`sinConfirmar.accion` a `'liberar'`. Los tiempos se ajustan en `negocio.recordatorios`.

## 7. Costos

- **Claude**: se paga por uso en console.anthropic.com. El modelo por defecto es `claude-sonnet-5-5`. Puedes cambiar a `claude-haiku-5-5` en `CLAUDE_MODEL` si quieres algo más barato.
- **WhatsApp**: responder a quien te escribe no se cobra. Las plantillas (recordatorios y seguimientos fuera de las 24 h) se cobran por mensaje según la tarifa de Meta para Chile.
- **Railway**: el plan básico alcanza.

## 8. Pruebas

`npm test` corre las pruebas sin conectarse a nada:

- RUT
- cálculo de horas
- webhook
- una conversación completa de lead a hora confirmada
- liberación de horas sin pago
- seguimientos

## Estructura

```
src/negocio.js       ← lo que editas: precios, horarios, reglas, textos
src/prompt.js        ← personalidad y guion de venta del agente
src/herramientas.js  ← lo que el agente puede hacer (buscar horas, reservar, cobrar…)
src/agente.js        ← conversación con Claude
src/calendar.js      ← Google Calendar y cálculo de horas
src/programador.js   ← recordatorios, pagos pendientes y seguimientos (cada 5 min)
src/admin.js         ← tus comandos
src/index.js         ← servidor y webhook
src/probar.js        ← chat de prueba en la terminal
```
