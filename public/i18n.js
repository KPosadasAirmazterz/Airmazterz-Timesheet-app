/**
 * English / Spanish copy for the crew, admin, and company screens.
 * Keys are the English strings. Names, addresses, and reasons the user typed
 * are never keys. Server errors stay English and are mapped here at display time.
 */

const STORAGE_KEY = "airmazterz.lang";

const spanish = {
  "Log in": "Entrar",
  "Log out": "Salir",
  "Logging in…": "Entrando…",
  "Username": "Usuario",
  "PIN": "PIN",
  "Weekly Timesheet": "Hoja de horas",
  "Airmazterz Weekly Timesheet": "Airmazterz — Hoja de horas",
  "Anything is possible when you have the right talent.": "Todo es posible cuando tienes al talento adecuado.",
  "Your PIN is stored only as a hash. Location is saved with clock in and clock out.":
    "Tu PIN solo se guarda cifrado. La ubicación se guarda al marcar entrada y al marcar salida.",
  "Signed in": "Sesión iniciada",
  "Signed in as {name}": "Sesión de {name}",
  "Signed in as {name} · {company}": "Sesión de {name} · {company}",
  "Your name": "Tu nombre",
  "Leave your name blank to use the company PIN. A foreman enters his name and his own PIN.":
    "Deja el nombre en blanco para usar el PIN de la compañía. Un encargado escribe su nombre y su propio PIN.",
  "You are signing as {name}. The time is set by the server.":
    "Estás firmando como {name}. La hora la marca el sistema.",
  "You are signing as {company}. Enter the company PIN to approve or flag. The time is set by the server.":
    "Estás firmando como {company}. Escribe el PIN de la compañía para aprobar o marcar un problema. La hora la marca el sistema.",
  "Ask the office to add you as a foreman.": "Pídele a la oficina que te agregue como encargado.",
  "Foreman PIN": "PIN del encargado",
  "Company PIN": "PIN de la compañía",
  "Enter your foreman PIN": "Escribe tu PIN de encargado",
  "Enter the company PIN": "Escribe el PIN de la compañía",
  "This job": "Este trabajo",
  "No project assigned yet. Contact the office.": "Todavía no tienes proyecto. Llama a la oficina.",
  "No foreman assigned yet. Contact the office.": "Todavía no tienes encargado. Llama a la oficina.",
  "Time clock": "Reloj",
  "Central Time": "Hora del centro",
  "You are clocked out.": "No has marcado entrada.",
  "Clock in needs GPS. Clock out still saves if GPS fails.":
    "La entrada necesita GPS. La salida se guarda aunque falle el GPS.",
  "Clock in": "Marcar entrada",
  "Clock out": "Marcar salida",
  "Retry GPS": "Reintentar GPS",
  "Punches this week": "Registros de esta semana",
  "Hours this week": "Horas de esta semana",
  "Regular": "Regular",
  "Overtime": "Tiempo extra",
  "Total": "Total",
  "Overtime is time after 40 hours across all of your projects this week. It stays on the job you were on when you passed 40. Hours come from real punches and land on the clock-in day.":
    "El tiempo extra es lo que pasa de 40 horas en todos tus trabajos de esta semana. Se queda en el trabajo donde pasaste de 40. Las horas salen de entradas y salidas reales y se cuentan el día de la entrada.",
  "Notes": "Notas",
  "Notes, optional": "Notas, opcionales",
  "Optional notes about the week": "Notas de la semana, si quieres",
  "Submit the week. Your foreman signs it with his own login. The date is today at the job site, and is set by the server.":
    "Envía la semana. Tu encargado la firma con su propio acceso. La fecha es hoy en el sitio de trabajo, y la marca el sistema.",
  "Submit timesheet": "Enviar hoja de horas",
  "Week review": "Revisión de la semana",
  "Dashboard": "Panel",
  "Applicants": "Solicitudes",
  "New to Airmazterz? Apply here": "¿Nuevo en Airmazterz? Solicita aquí",
  "Sign in": "Entrar",
  "Existing Employee": "Empleado actual",
  "New Employee": "Empleado nuevo",
  "Partner": "Socio",
  "Administration": "Administración",
  "Start application": "Empezar solicitud",
  "Airmazterz places skilled trade workers with contractors in the Dallas–Fort Worth area.":
    "Airmazterz coloca trabajadores de oficio con contratistas en el área de Dallas–Fort Worth.",
  "If you want the office to consider you for that kind of work, start here. This form is the employment application, references, and an emergency contact.":
    "Si quieres que la oficina te considere para ese trabajo, empieza aquí. Este formulario es la solicitud de empleo, las referencias y un contacto de emergencia.",
  "Tax forms, direct deposit, and a signature come later, from a link the office sends after a job offer. This form does not ask for a Social Security number or a bank account.":
    "Los formularios de impuestos, el depósito directo y la firma vienen después, en un enlace que la oficina envía tras una oferta de trabajo. Este formulario no pide el número de seguro social ni una cuenta de banco.",
  "Sending this form does not create a timesheet login. It is not a job offer, and it does not set your pay or your hours.":
    "Enviar este formulario no crea un acceso a la hoja de horas. No es una oferta de trabajo y no fija tu pago ni tus horas.",
  "Login is off; turn Login on to save this PIN.": "El acceso está apagado; enciende Acceso para guardar este PIN.",
  "This login is for administrators.": "Este acceso es para administradores.",
  "Existing employee? Set up your login": "¿Ya trabajas aquí? Crea tu acceso",
  "Your account is waiting for office approval.": "Tu cuenta está esperando la aprobación de la oficina.",
  "Waiting for office approval": "Esperando la aprobación de la oficina",
  "The office checks the last 4 of your Social Security number and then turns on this login. Until then you cannot clock in.":
    "La oficina revisa los últimos 4 de tu número de seguro social y después activa este acceso. Hasta entonces no puedes marcar entrada.",
  "Check status": "Revisar estado",
  "Back to sign-in": "Volver a entrar",
  "Still waiting. The office has not approved the login yet.":
    "Sigue en espera. La oficina todavía no aprueba el acceso.",
  "Your login is on. Sign in with your username and PIN.":
    "Tu acceso ya está activo. Entra con tu usuario y tu PIN.",
  "We could not reach the office. Check your connection and try again.":
    "No pudimos hablar con la oficina. Revisa tu conexión e inténtalo otra vez.",
  "Try again": "Intentar otra vez",
  "Show last 4": "Ver últimos 4",
  "Show TIN": "Ver número de impuestos",
  "1099 / W-9": "1099 / W-9",
  "1099 / W-9 not finished": "1099 / W-9 sin terminar",
  "Legal name": "Nombre legal",
  "Business name": "Nombre del negocio",
  "Tax classification": "Clasificación fiscal",
  "Individual / sole proprietor": "Persona / propietario único",
  "LLC": "LLC",
  "C Corporation": "Corporación C",
  "S Corporation": "Corporación S",
  "Partnership": "Sociedad",
  "Mailing address": "Dirección postal",
  "TIN": "Número de impuestos",
  "Not entered": "No se anotó",
  "Social Security number, ITIN, or EIN: not entered": "Número de seguro social, ITIN o EIN: no se anotó",
  "Finish 1099 / W-9": "Terminar 1099 / W-9",
  "Last 4 of SSN": "Últimos 4 del seguro social",
  "Existing employee packet": "Documentos de empleado actual",
  "{name} chose username {username} and is waiting for approval.":
    "{name} eligió el usuario {username} y espera aprobación.",
  "{name} ({phone}) chose username {username} and is waiting for approval.":
    "{name} ({phone}) eligió el usuario {username} y espera aprobación.",
  "Open the applicant": "Abrir al solicitante",
  "Review and approve": "Revisar y aprobar",
  "Review now": "Revisar ahora",
  "Existing employee sign-up": "Alta de empleado actual",
  "1099 / W-9 finished": "1099 / W-9 terminado",
  "{name} chose username {username} and finished the 1099 / W-9.": "{name} eligió el usuario {username} y terminó el 1099 / W-9.",
  "1 existing employee waiting for approval": "1 empleado actual espera aprobación",
  "{count} existing employees waiting for approval": "{count} empleados actuales esperan aprobación",
  "Showed a W-9 TIN": "Mostró un número de impuestos del W-9",
  "Showed last 4 of SSN": "Mostró los últimos 4 del seguro social",
  "Existing employee sign-up": "Alta de empleado actual",
  "No last 4 is on file.": "No hay últimos 4 guardados.",
  "Week ending": "Semana que termina",
  "Monday through Sunday, job site local time. The date snaps to Sunday.":
    "De lunes a domingo, hora local del sitio. La fecha se ajusta al domingo.",
  "Saturday through Friday, job site local time. The date snaps to Friday.":
    "De sábado a viernes, hora local del sitio. La fecha se ajusta al viernes.",
  "No punches for this week.": "No hay registros esta semana.",
  "Turn on JavaScript to use the timesheet.": "Activa JavaScript para usar la hoja de horas.",
  "Turn on JavaScript to use the admin dashboard.": "Activa JavaScript para usar el panel de administración.",
  "Getting a GPS fix… (try {attempt} of 2)": "Buscando el GPS… (intento {attempt} de 2)",
  "Using a recent fix": "Usando una ubicación reciente",
  "GPS ready": "GPS listo",
  "Using a recent fix: {fix}": "Usando una ubicación reciente: {fix}",
  "GPS ready: {fix}": "GPS listo: {fix}",
  "No location": "Sin ubicación",
  "No location: {reason}": "Sin ubicación: {reason}",
  "{label}: No location{reason}": "{label}: Sin ubicación{reason}",
  "Map": "Mapa",
  "Open map": "Abrir mapa",
  "On-site · {distance}": "En obra · {distance}",
  "Off-site · {distance}": "Fuera de obra · {distance}",
  "Site latitude": "Latitud del sitio",
  "Site longitude": "Longitud del sitio",
  "Geofence radius (feet)": "Radio de la cerca (pies)",
  "Find coordinates from address": "Buscar coordenadas por dirección",
  "Filled the site coordinates from that address.": "Se llenaron las coordenadas del sitio con esa dirección.",
  "Edit time": "Editar hora",
  "lunch −{minutes}m": "comida −{minutes}m",
  "Lunch minutes": "Minutos de comida",
  "Save lunch": "Guardar comida",
  "Turn lunch off": "Quitar la comida",
  "Lunch is {minutes} minutes a day, starting the previous week.": "La comida es de {minutes} minutos al día, desde la semana anterior.",
  "Lunch is off.": "La comida está apagada.",
  "Saved lunch.": "Se guardó la comida.",
  "Saved lunch": "Guardó la comida",
  "Lunch must be a whole number of minutes from 0 to 240.": "La comida debe ser un número entero de minutos de 0 a 240.",
  "edited": "editado",
  "{note} · {name} · {when}": "{note} · {name} · {when}",
  "Enter a note before saving the time change.": "Escribe una nota antes de guardar el cambio de hora.",
  "Hours": "Horas",
  "Loading hours…": "Cargando horas…",
  "Times are Central Time. Changing hours clears that week's signature, and the worker signs again.":
    "Las horas están en hora del centro. Si cambias las horas, se borra la firma de esa semana y el trabajador firma otra vez.",
  "Previous week": "Semana anterior",
  "Next week": "Semana siguiente",
  "No punches.": "No hay marcas.",
  "Optional note": "Nota opcional",
  "Add missed punch": "Agregar marca faltante",
  "Use this when a worker forgot to clock in. Hours update as soon as you save.":
    "Úsalo cuando un trabajador olvidó marcar entrada. Las horas se actualizan al guardar.",
  "Choose a worker": "Elige un trabajador",
  "Choose a worker.": "Elige un trabajador.",
  "Use assigned job site": "Usar el sitio asignado",
  "This week's punches": "Marcas de esta semana",
  "Saved the time change.": "Se guardó el cambio de hora.",
  "Clocked the worker out.": "Se marcó la salida del trabajador.",
  "Added the missed punch.": "Se agregó la marca faltante.",
  "Added missed punch": "Marca faltante agregada",
  "±{meters} m": "±{meters} metros",
  "still in": "sigue adentro",
  "In": "Entrada",
  "Out": "Salida",
  "Monday {start} through Sunday {end}.": "Del lunes {start} al domingo {end}.",
  "Saturday {start} through Friday {end}.": "Del sábado {start} al viernes {end}.",
  "Time zone: {zone}": "Zona horaria: {zone}",
  "Times are in the job site's local time. Changing hours clears that week's signature, and the worker signs again.":
    "Las horas están en la hora local del sitio. Cambiar las horas borra la firma de esa semana, y el trabajador firma otra vez.",
  "Approved by {name} on {when}.": "Aprobado por {name} el {when}.",
  "Waiting for approval": "Esperando aprobación",
  "The office changed your hours. You'll need to sign again.": "La oficina cambió tus horas. Tienes que firmar otra vez.",
  "Your foreman flagged this week. The office will review it; you'll need to sign again.":
    "Tu encargado marcó un problema esta semana. La oficina lo va a revisar; tienes que firmar otra vez.",
  "Clocked in since {when} on {project}.": "Entrada desde {when} en {project}.",
  "These hours are added to the week when you clock out.": "Estas horas se suman a la semana cuando marques salida.",
  "This open punch started before this week. Clock out still saves it.":
    "Esta entrada empezó antes de esta semana. Al marcar salida se guarda igual.",
  "Timesheet already submitted": "Hoja de horas ya enviada",
  "Submission ID {id}. Regular {regular}, overtime {overtime}, total {total}.":
    "Folio {id}. Regular {regular}, tiempo extra {overtime}, total {total}.",
  "Enter a reason before fixing the hours.": "Escribe el motivo antes de corregir las horas.",
  "Confirm": "Confirmar",
  "Clock in failed": "No se pudo marcar la entrada",
  "Clock out failed": "No se pudo marcar la salida",
  "Location saved ({fix}).": "Ubicación guardada ({fix}).",
  "Location saved.": "Ubicación guardada.",
  "Saved with no location: {reason}": "Se guardó sin ubicación: {reason}",
  "Clocked in. {saved}": "Entrada marcada. {saved}",
  "Clocked out. {saved}": "Salida marcada. {saved}",
  "Signature is required.": "La firma es obligatoria.",
  "This week has no hours for that project. Clock in and out before submitting.":
    "Esta semana no tiene horas en ese proyecto. Marca entrada y salida antes de enviar.",
  "Timesheet was not submitted": "No se envió la hoja de horas",
  "Timesheet submitted": "Hoja de horas enviada",
  "Login failed.": "No se pudo entrar.",
  "Login required.": "Tienes que entrar.",
  "Could not reach the server.": "No se pudo conectar con el servidor.",
  "Request failed.": "No se pudo completar la solicitud.",
  "Failed to fetch": "No se pudo conectar con el servidor.",
  "Switch to Spanish": "Cambiar a español",
  "Switch to English": "Cambiar a inglés",
  "GPS permission was denied.": "No se dio permiso para el GPS.",
  "GPS location is unavailable.": "El GPS no tiene ubicación.",
  "GPS request timed out.": "El GPS tardó demasiado.",
  "Mon": "Lun",
  "Tue": "Mar",
  "Wed": "Mié",
  "Thu": "Jue",
  "Fri": "Vie",
  "Sat": "Sáb",
  "Sun": "Dom",
  "This person this week: regular {regular}, overtime {overtime}, total {total}.":
    "Esta persona esta semana: regular {regular}, tiempo extra {overtime}, total {total}.",
  "Foreman: {name}": "Encargado: {name}",
  "Foreman: not submitted": "Encargado: no enviado",
  "Flagged by {company} on {when}. {note}": "Marcado por {company} el {when}. {note}",
  "The office changed these hours. A new signature is needed.": "La oficina cambió estas horas. Hace falta una firma nueva.",
  "Approval: waiting": "Aprobación: en espera",
  "Approval: not submitted": "Aprobación: no enviada",
  "Regular {regular} · Overtime {overtime} · Total {total}": "Regular {regular} · Tiempo extra {overtime} · Total {total}",
  "Total {total} h · Regular {regular} · Overtime {overtime}":
    "Total {total} h · Regular {regular} · Tiempo extra {overtime}",
  "Your password": "Tu contraseña",
  "Approve": "Aprobar",
  "Fix hours": "Corregir horas",
  "Why this time changed": "Por qué cambió esta hora",
  "{hours} h": "{hours} h",
  "Overtime {hours} h": "Tiempo extra {hours} h",
  "In: {place}": "Entrada: {place}",
  "Out: {place}": "Salida: {place}",
  "No location{reason}": "Sin ubicación{reason}",
  "Approval": "Aprobación",
  "Airmazterz Approval": "Airmazterz — Aprobación",
  "Partner Dashboard": "Tablero del socio",
  "Airmazterz Partner Dashboard": "Airmazterz — Tablero del socio",
  "Who's on site": "Quién está en obra",
  "Nobody is on site right now.": "Nadie está en obra ahora.",
  "Clocked in at {when}": "Marcó entrada a las {when}",
  "On site": "En obra",
  "Assigned": "Asignado",
  "Site address": "Dirección del sitio",
  "No address on file.": "No hay dirección registrada.",
  "Awaiting clock-in GPS": "Esperando el GPS de la entrada",
  "Clock in needs a GPS location.": "Para marcar entrada se necesita la ubicación GPS.",
  "Work site: {address}": "Sitio de trabajo: {address}",
  "Unspecified": "Sin especificar",
  "No bill rate set.": "No hay tarifa de cobro.",
  "Bill rate {rate}": "Tarifa de cobro {rate}",
  "{trade}: {rate}": "{trade}: {rate}",
  "Timesheets waiting": "Hojas de horas en espera",
  "Show details for {name}": "Mostrar datos de {name}",
  "Hide details for {name}": "Ocultar datos de {name}",
  "Trade": "Oficio",
  "No phone on file.": "No hay teléfono registrado.",
  "Recent timesheets": "Hojas de horas recientes",
  "No hours this week.": "No hay horas esta semana.",
  "No timesheets yet.": "Todavía no hay hojas de horas.",
  "Approved": "Aprobado",
  "Loading…": "Cargando…",
  "Could not load that worker.": "No se pudo cargar a ese trabajador.",
  "Company foremen sign in here.": "Los encargados de la compañía entran aquí.",
  "No timesheets are waiting.": "No hay hojas de horas en espera.",
  "Required to flag a problem": "Obligatorio para marcar un problema",
  "Flag a problem": "Marcar un problema",
  "Mailbox": "Buzón",
  "No mailbox items.": "No hay nada en el buzón.",
  "Open": "Abierta",
  "Handled": "Atendida",
  "Flag": "Aviso",
  "Hour edit": "Cambio de horas",
  "Status: open": "Estado: abierta",
  "Status: handled": "Estado: atendida",
  "Responsible: {name}": "Responsable: {name}",
  "No one assigned": "Nadie asignado",
  "Who: {name}": "Quién: {name}",
  "When: {when}": "Cuándo: {when}",
  "Open the week": "Abrir la semana",
  "Mark handled": "Marcar como atendido",
  "Week of {start} to {end}": "Semana del {start} al {end}",
  "Flagged a problem": "Marcó un problema",
  "Opened the week": "Abrió la semana",
  "Marked handled": "Marcó como atendido",
  "Marked handled.": "Marcado como atendido.",
  "Hours were changed: {reason}": "Las horas cambiaron: {reason}",
  "Mailbox item not found.": "No se encontró ese aviso.",
  "This item is already handled.": "Ese aviso ya está atendido.",
  "Flagged for {worker}. The office will review it.": "Se marcó el problema de {worker}. La oficina lo va a revisar.",
  'Flagged before on {date} by {foreman}: "{note}"':
    'Marcado antes el {date} por {foreman}: "{note}"',
  "Could not save that.": "No se pudo guardar.",
  "Note": "Nota",
  "Approved by {company} on {when}.": "Aprobado por {company} el {when}.",
  "Checking login…": "Revisando la sesión…",
  "Admin": "Administración",
  "Airmazterz Admin": "Airmazterz — Administración",
  "Out now": "En obra",
  "Roster": "Lista",
  "Companies": "Compañías",
  "Activity Log": "Actividad",
  "Password": "Contraseña",
  "Admins": "Administradores",
  "API keys": "Claves de API",
  "Which records": "Qué registros",
  "Mine": "Mías",
  "All": "Todas",
  "Change password": "Cambiar contraseña",
  "At least 10 characters, including a letter, and different from the current password. This browser stays signed in. Other sessions are signed out.":
    "Mínimo 10 caracteres, con una letra, y distinta de la contraseña actual. Este navegador sigue con la sesión abierta. Las otras sesiones se cierran.",
  "Current password": "Contraseña actual",
  "New password": "Contraseña nueva",
  "Confirm new password": "Confirmar contraseña nueva",
  "Changing…": "Cambiando…",
  "Password changed. This browser stays signed in. Other sessions were signed out.":
    "Contraseña cambiada. Este navegador sigue con la sesión abierta. Las otras sesiones se cerraron.",
  "Could not change the password.": "No se pudo cambiar la contraseña.",
  "Not allowed.": "No tienes permiso.",
  "Something went wrong.": "Algo salió mal.",
  "Could not refresh.": "No se pudo actualizar.",
  "Could not load the dashboard.": "No se pudo cargar el panel.",
  "Keys let a bot act as an admin. A new key is shown once. Only a hash is stored.":
    "Las claves permiten que un bot actúe como administrador. Una clave nueva se muestra una sola vez. Solo se guarda un cifrado.",
  "Copy this key now. It will not be shown again.": "Copia esta clave ahora. No se volverá a mostrar.",
  "Copy": "Copiar",
  "New key": "Clave nueva",
  "Label": "Etiqueta",
  "Create key": "Crear clave",
  "Revoke": "Revocar",
  "Created by": "Creada por",
  "Created": "Creada",
  "Last used": "Último uso",
  "Never": "Nunca",
  "Status": "Estado",
  "Revoked": "Revocada",
  "No keys yet.": "Todavía no hay claves.",
  "Key created. Copy it now. It will not be shown again.": "Clave creada. Cópiala ahora. No se volverá a mostrar.",
  "Copied. This key will not be shown again.": "Copiada. Esta clave no se volverá a mostrar.",
  "Select the key and copy it. It will not be shown again.": "Selecciona la clave y cópiala. No se volverá a mostrar.",
  "Revoke {label}?": "¿Revocar {label}?",
  "Revoked {label}.": "Se revocó {label}.",
  "this key": "esta clave",
  "No agent token with that id.": "No hay una clave con ese id.",
  "{count} clocked in": "{count} con entrada",
  "Updated {time}": "Actualizado {time}",
  "Refreshes every 60 seconds.": "Se actualiza cada 60 segundos.",
  "{count} open more than 12 hours": "{count} con más de 12 horas",
  "Nobody is clocked in.": "Nadie ha marcado entrada.",
  "In {time}": "Entrada {time}",
  "{hours} hours so far": "{hours} horas hasta ahora",
  "Open more than 12 hours": "Lleva más de 12 horas",
  "no location": "sin ubicación",
  "No owner yet": "Sin responsable todavía",
  "{name} ({username}) inactive": "{name} ({username}) inactivo",
  "Choose an admin": "Elige un administrador",
  "Active job site": "Obra activa",
  "Inactive job site": "Obra inactiva",
  "Owner: {owner}": "Responsable: {owner}",
  "Unassigned": "Sin asignar",
  "Move": "Mover",
  "Company": "Compañía",
  "Save owner": "Guardar responsable",
  "Owner": "Responsable",
  "Active": "Activo",
  "Inactive": "Inactivo",
  "Contact": "Contacto",
  "Phone": "Teléfono",
  "City": "Ciudad",
  "Address": "Dirección",
  "Edit": "Editar",
  "Change owner": "Cambiar responsable",
  "No job sites yet.": "Todavía no hay obras.",
  "Company name": "Nombre de la compañía",
  "Contact name": "Nombre del contacto",
  "Email": "Correo",
  "Enter a valid email address.": "Escribe un correo válido.",
  "Save changes": "Guardar cambios",
  "Cancel": "Cancelar",
  "Company login": "Acceso de la compañía",
  "This company PIN can sign in and view the queue. Add each foreman below so he can approve or flag with his own PIN.":
    "Este PIN de la compañía puede entrar, ver la lista, y aprobar o marcar un problema. Agrega a cada encargado abajo para que pueda aprobar o marcar un problema con su propio PIN.",
  "Foremen": "Encargados",
  "Add each foreman with his name and PIN. He signs in on the approval page with this company's username, his name, and his PIN.":
    "Agrega a cada encargado con su nombre y su PIN. Entra en la página de aprobación con el usuario de esta compañía, su nombre y su PIN.",
  "No foremen yet.": "Todavía no hay encargados.",
  "Add foreman": "Agregar encargado",
  "Remove": "Quitar",
  "Remove {name}?": "¿Quitar a {name}?",
  "Deactivate": "Desactivar",
  "Reactivate": "Reactivar",
  "Deactivate {name}? They can no longer clock in.": "¿Desactivar a {name}? Ya no puede marcar entrada.",
  "Reactivate {name}? They can clock in again.": "¿Reactivar a {name}? Puede marcar entrada otra vez.",
  "Deactivate {name}? It will no longer appear for crews or new assignments. Hours and timesheets stay.":
    "¿Desactivar {name}? Ya no aparece para las cuadrillas ni para asignaciones nuevas. Las horas y las hojas firmadas se quedan.",
  "Deactivated {name}.": "Se desactivó a {name}.",
  "Reactivated {name}.": "Se reactivó a {name}.",
  "Deactivated job site {name}.": "Se desactivó la obra {name}.",
  "Added foreman {name}.": "Se agregó al encargado {name}.",
  "Removed foreman {name}.": "Se quitó al encargado {name}.",
  "New PIN": "PIN nuevo",
  "Random PIN": "PIN al azar",
  "Show PIN": "Ver PIN",
  "Save PIN": "Guardar PIN",
  "Change PIN": "Cambiar PIN",
  "Current PIN": "PIN actual",
  "Repeat new PIN": "Repetir PIN nuevo",
  "PIN changed.": "El PIN cambió.",
  "Could not change the PIN.": "No se pudo cambiar el PIN.",
  "Current PIN is wrong.": "El PIN actual es incorrecto.",
  "New PIN and repeat PIN do not match.": "El PIN nuevo y la repetición no coinciden.",
  "Choose a new PIN that is different from the current one.": "Elige un PIN nuevo, distinto del actual.",
  "Choose a PIN that is not too easy to guess.": "Elige un PIN que no sea demasiado fácil.",
  "Not viewable – set a new PIN to view": "No se puede ver: pon un PIN nuevo para verlo",
  "The office cannot store a PIN yet.": "La oficina todavía no puede guardar un PIN.",
  "That worker is deactivated.": "Ese trabajador está desactivado.",
  "Removed foremen": "Encargados quitados",
  "Reactivated {name}. The new PIN is {pin}.": "Se reactivó a {name}. El PIN nuevo es {pin}.",
  "Saved the PIN for {name}.": "Se guardó el PIN de {name}.",
  "Saved the PIN for {name}. The new PIN is {pin}.": "Se guardó el PIN de {name}. El PIN nuevo es {pin}.",
  "Saved the company login for {name}. The new PIN is {pin}.": "Se guardó el acceso de {name}. El PIN nuevo es {pin}.",
  "No company": "Sin compañía",
  "PIN change": "Cambio de PIN",
  "The new PIN is {pin}.": "El PIN nuevo es {pin}.",
  "{name} ({role}, {company}) changed their PIN.": "{name} ({role}, {company}) cambió su PIN.",
  "Enter the current PIN, then a new PIN of 6 to 8 digits. It cannot be all one digit or a straight run such as 123456.":
    "Escribe el PIN actual y luego un PIN nuevo de 6 a 8 dígitos. No puede ser el mismo dígito ni una serie seguida como 123456.",
  "On": "Activado",
  "Off": "Apagado",
  "Save login": "Guardar acceso",
  "Login": "Acceso",
  "Crew assignment": "Asignación de cuadrilla",
  "Each worker has one project and one foreman.": "Cada trabajador tiene un proyecto y un encargado.",
  "No workers yet.": "Todavía no hay trabajadores.",
  "{name} (inactive)": "{name} (inactivo)",
  "Inactive project": "Proyecto inactivo",
  "No project": "Sin proyecto",
  "Airmazterz foreman": "Encargado de Airmazterz",
  "Save": "Guardar",
  "Project": "Proyecto",
  "Foreman": "Encargado",
  "Hourly rate": "Pago por hora",
  "Enter an hourly rate greater than 0 and at most 500.": "Escribe un pago por hora mayor que 0 y de 500 como máximo.",
  "Enter an hourly rate.": "Escribe el pago por hora.",
  "Saved": "Guardado",
  "Saving...": "Guardando...",
  "Mine · companies and job sites you own.": "Mías · compañías y obras a tu cargo.",
  "All · every company and job site.": "Todas · cada compañía y cada obra.",
  "New company": "Compañía nueva",
  "Create company": "Crear compañía",
  "Upload proposal": "Subir propuesta",
  "Remove proposal": "Quitar propuesta",
  "Reading proposal…": "Leyendo la propuesta…",
  "PDF or Word, up to 15 MB. Nothing is saved until you press Save.":
    "PDF o Word, hasta 15 MB. No se guarda nada hasta que pulses Guardar.",
  "Filled in from {filename}. Review the highlighted fields, then press Save.":
    "Se llenó con {filename}. Revisa los campos resaltados y luego pulsa Guardar.",
  "Left as entered: {fields}.": "Se dejó como estaba: {fields}.",
  "No text found in this proposal. The fields were left blank.":
    "No hay texto en esta propuesta. Los campos quedaron en blanco.",
  "No company fields were found in this proposal. The fields were left blank.":
    "No se encontraron datos de la compañía en esta propuesta. Los campos quedaron en blanco.",
  "Proposal removed. Nothing was saved.": "Se quitó la propuesta. No se guardó nada.",
  "From the proposal: {snippet}": "De la propuesta: {snippet}",
  "Trade or position": "Oficio o puesto",
  "Bill rate": "Tarifa de cobro",
  "Bill rates": "Tarifas de cobro",
  "Add bill rate": "Agregar tarifa",
  "Overtime terms": "Condiciones de tiempo extra",
  "Choose a PDF or Word file (.docx).": "Elige un archivo PDF o Word (.docx).",
  "The proposal must be 15 MB or smaller.": "La propuesta debe pesar 15 MB o menos.",
  "The proposal could not be read.": "No se pudo leer la propuesta.",
  "Download proposal": "Descargar propuesta",
  "Proposal": "Propuesta",
  "Proposals": "Propuestas",
  "No proposals yet.": "Todavía no hay propuestas.",
  "Open proposal": "Abrir propuesta",
  "Remove {filename}?": "¿Quitar {filename}?",
  "Removed proposal {filename}.": "Se quitó la propuesta {filename}.",
  "Opened {filename}.": "Se abrió {filename}.",
  "Downloaded {filename}.": "Se descargó {filename}.",
  "No text found in this proposal. Nothing was changed.":
    "No hay texto en esta propuesta. No se cambió nada.",
  "No company fields were found in this proposal. Nothing was changed.":
    "No se encontraron datos de la compañía en esta propuesta. No se cambió nada.",
  "That proposal was not found.": "No se encontró esa propuesta.",
  "That company has no proposal.": "Esa compañía no tiene propuesta.",
  "Added proposal": "Agregó una propuesta",
  "Removed proposal": "Quitó una propuesta",
  "Bill rate must be greater than 0 and at most 10000.":
    "La tarifa de cobro debe ser mayor que 0 y de 10000 como máximo.",
  "Enter a trade or position and a bill rate, or remove the row.":
    "Escribe el oficio o puesto y la tarifa, o quita la fila.",
  "Each trade or position can only be listed once.": "Cada oficio o puesto solo puede aparecer una vez.",
  "Too many bill rates.": "Hay demasiadas tarifas.",
  "Uploaded proposal": "Subió una propuesta",
  "File": "Archivo",
  "Text found": "Texto encontrado",
  "Size": "Tamaño",
  "Error": "Error",
  "No companies in Mine.": "No hay compañías en Mías.",
  "No companies yet.": "Todavía no hay compañías.",
  "Company list": "Lista de compañías",
  "Archived": "Archivada",
  "Archive": "Archivar",
  "Unarchive": "Desarchivar",
  "Archive company": "Archivar compañía",
  "Unarchive company": "Desarchivar compañía",
  "This hides the company and turns off partner login. Records stay.":
    "Esto oculta la compañía y apaga el acceso de socio. Los registros se quedan.",
  "Archive {name}?": "¿Archivar {name}?",
  "Partner login and foreman login will stop until you unarchive. Timesheets, invoices, crew, sites, and documents stay.":
    "El acceso de socio y el de encargado se detienen hasta que la desarchives. Las hojas, facturas, cuadrilla, obras y documentos se quedan.",
  "This puts the company back on the Companies list and turns partner login on again.":
    "Esto regresa la compañía a la lista de Compañías y vuelve a encender el acceso de socio.",
  "Archived companies. Unarchive puts a company back on the main list.":
    "Compañías archivadas. Desarchivar regresa una compañía a la lista principal.",
  "No archived companies.": "No hay compañías archivadas.",
  "Archived {name}.": "Se archivó {name}.",
  "Unarchived {name}.": "Se desarchivó {name}.",
  "Confirm archive.": "Confirma el archivo.",
  "That company is archived.": "Esa compañía está archivada.",
  "This company is archived. Contact the office.": "Esta compañía está archivada. Llama a la oficina.",
  "Archived company": "Compañía archivada",
  "Unarchived company": "Compañía desarchivada",
  "Delete company": "Eliminar compañía",
  "This permanently removes the company from the site.": "Esto quita la compañía del sitio de forma permanente.",
  "Permanently delete {name}?": "¿Eliminar {name} de forma permanente?",
  "This removes the company from the site. Partner login and foremen are removed. Job sites with no hours are deleted. Job sites with hours stay as unassigned. Workers stay on the roster. Hours and timesheets stay.":
    "Esto quita la compañía del sitio. Se quitan el acceso de socio y los encargados. Las obras sin horas se eliminan. Las obras con horas se quedan sin compañía. Los trabajadores se quedan en la lista. Las horas y las hojas firmadas se quedan.",
  "This company has {sites} job sites, {crew} assigned workers, {foremen} foremen, {login} partner login, and {files} files.":
    "Esta compañía tiene {sites} obras, {crew} trabajadores asignados, {foremen} encargados, {login} acceso de socio y {files} archivos.",
  "Last chance: permanently delete {name}? This cannot be undone.":
    "Última oportunidad: ¿eliminar {name} de forma permanente? Esto no se puede deshacer.",
  "Permanently delete": "Eliminar de forma permanente",
  "Deleted {name}.": "Se eliminó {name}.",
  "Confirm permanent deletion.": "Confirma la eliminación permanente.",
  "Job sites with no company. Existing projects stay here until you assign them.":
    "Obras sin compañía. Los proyectos que ya existen se quedan aquí hasta que los asignes.",
  "Newest first. This log is append-only.": "Lo más nuevo primero. Este registro solo agrega, no se borra.",
  "No activity yet.": "Todavía no hay actividad.",
  "No field changes.": "No hay cambios en los datos.",
  "Show details": "Ver detalles",
  "Hide details": "Ocultar detalles",
  "Before": "Antes",
  "After": "Después",
  "Created {name}.": "Se creó {name}.",
  "Saved {name}.": "Se guardó {name}.",
  "Moved the job site.": "Se movió la obra.",
  "Saved the company login for {name}.": "Se guardó el acceso de {name}.",
  "Choose an owner.": "Elige un responsable.",
  "Updated the company owner.": "Se actualizó el responsable de la compañía.",
  "Saved assignment for {name}.": "Se guardó la asignación de {name}.",
  "Updated the job site owner.": "Se actualizó el responsable de la obra.",
  "Created company": "Compañía creada",
  "Edited company": "Compañía editada",
  "Deleted company": "Compañía eliminada",
  "Changed owner": "Cambió el responsable",
  "Updated company login": "Actualizó el acceso de la compañía",
  "Added foreman": "Agregó al encargado",
  "Removed foreman": "Quitó al encargado",
  "Approved timesheet": "Aprobó la hoja de horas",
  "Corrected hours": "Corrigió las horas",
  "Added job site": "Agregó la obra",
  "Moved job site": "Movió la obra",
  "Updated assignment": "Actualizó la asignación",
  "Saved hourly rate": "Guardó el pago por hora",
  "Added worker": "Agregó al trabajador",
  "Added admin": "Agregó un administrador",
  "Deactivated worker": "Desactivó al trabajador",
  "Reactivated worker": "Reactivó al trabajador",
  "Deleted worker": "Eliminó al trabajador",
  "Deactivated admin": "Desactivó al administrador",
  "Deleted admin": "Eliminó al administrador",
  "Deactivated job site": "Desactivó la obra",
  "Deleted job site": "Eliminó la obra",
  "Changed password": "Cambió la contraseña",
  "Created set-password link": "Creó un enlace para poner la contraseña",
  "Set password from invite": "Puso la contraseña con el enlace",
  "Created API key": "Creó una clave de API",
  "Revoked API key": "Revocó una clave de API",
  "Updated record": "Registro actualizado",
  "Yes": "Sí",
  "No": "No",
  "Unknown company": "Compañía desconocida",
  "No owner": "Sin responsable",
  "Unknown admin": "Administrador desconocido",
  "Field": "Campo",
  "Name": "Nombre",
  "Role": "Rol",
  "Reason": "Motivo",
  "Approved by": "Aprobado por",
  "[redacted]": "[oculto]",
  "Origin not allowed.": "Origen no permitido.",
  "Company login required.": "Hay que entrar con la cuenta de la compañía.",
  "Administrator login required.": "Hay que entrar como administrador.",
  "Super admin access required.": "Hace falta acceso de superadministrador.",
  "Not found.": "No se encontró.",
  "Invalid request.": "Solicitud no válida.",
  "Request is too large.": "La solicitud es demasiado grande.",
  "Session expired. Log in again.": "La sesión venció. Entra otra vez.",
  "Enter a username and PIN.": "Escribe el usuario y el PIN.",
  "Too many attempts. Try again in 15 minutes.": "Demasiados intentos. Espera 15 minutos.",
  "Too many attempts. Try again in {count} minute.": "Demasiados intentos. Espera {count} minuto.",
  "Too many attempts. Try again in {count} minutes.": "Demasiados intentos. Espera {count} minutos.",
  "Invalid username or PIN.": "Usuario o PIN incorrecto.",
  "Current password is wrong.": "La contraseña actual es incorrecta.",
  "New password and confirmation do not match.": "La contraseña nueva y la confirmación no coinciden.",
  "Choose a new password that is different from the current one.": "Elige una contraseña nueva, distinta de la actual.",
  "Admin passwords must be at least 10 characters and include a letter.":
    "La contraseña de administrador debe tener al menos 10 caracteres y una letra.",
  "Action must be in or out.": "La acción tiene que ser entrada o salida.",
  "You are already clocked in.": "Ya marcaste entrada.",
  "You are not clocked in.": "No has marcado entrada.",
  "Notes must be text.": "Las notas tienen que ser texto.",
  "Notes must be 2000 characters or fewer.": "Las notas deben tener 2000 caracteres o menos.",
  "Signature date is not a real date.": "La fecha de la firma no es una fecha válida.",
  "A timesheet for this week and project was already submitted.": "Ya se envió la hoja de horas de esta semana y este proyecto.",
  "Week ending must be the Sunday that ends the week.": "La semana tiene que terminar en domingo.",
  "Week ending must be the Friday that ends the week, or the Sunday of an earlier Monday–Sunday week.":
    "La semana tiene que terminar en viernes, o en el domingo de una semana anterior de lunes a domingo.",
  "Timesheet not found.": "No se encontró la hoja de horas.",
  "Only an Airmazterz foreman sheet can be approved here.": "Aquí solo se aprueba la hoja de un encargado de Airmazterz.",
  "This timesheet is already approved.": "Esta hoja ya está aprobada.",
  "Password is wrong.": "La contraseña es incorrecta.",
  "Punch not found.": "No se encontró el registro.",
  "Could not look up that address. Check the connection and try again.":
    "No se pudo buscar esa dirección. Revisa la conexión e inténtalo de nuevo.",
  "No coordinates were found for that address.": "No se encontraron coordenadas para esa dirección.",
  "Enter an address to look up.": "Escribe una dirección para buscar.",
  "Enter both site latitude and site longitude, or leave both blank.":
    "Escribe la latitud y la longitud del sitio, o deja las dos en blanco.",
  "Geofence radius must be between 50 and 52800 feet.": "El radio de la cerca debe estar entre 50 y 52800 pies.",
  "Site latitude is invalid.": "La latitud del sitio no es válida.",
  "Site longitude is invalid.": "La longitud del sitio no es válida.",
  "Those times overlap another punch for this worker.": "Esas horas se cruzan con otra marca de este trabajador.",
  "Clock out must be after clock in.": "La salida debe ser después de la entrada.",
  "Clock in cannot be more than a day in the future.": "La entrada no puede ser más de un día en el futuro.",
  "Clock out cannot be more than a day in the future.": "La salida no puede ser más de un día en el futuro.",
  "This worker is already clocked out.": "Este trabajador ya marcó salida.",
  "Choose an active worker.": "Elige un trabajador activo.",
  "Choose a job site.": "Elige un sitio de trabajo.",
  "Job site not found.": "No se encontró el sitio de trabajo.",
  "Note must be 500 characters or fewer.": "La nota debe tener 500 caracteres o menos.",
  "Clock in must be a date and time.": "La entrada debe ser una fecha y hora.",
  "Clock out must be a date and time.": "La salida debe ser una fecha y hora.",
  "Leave blank to keep the worker clocked in": "Déjalo en blanco para que el trabajador siga adentro",
  "Foreman must be text.": "El encargado tiene que ser texto.",
  "Foreman must be 80 characters or fewer.": "El encargado debe tener 80 caracteres o menos.",
  "Worker not found.": "No se encontró al trabajador.",
  "projectId must be a project id or null.": "El proyecto tiene que ser un id de proyecto o vacío.",
  "Choose an active project.": "Elige un proyecto activo.",
  "inHouseForeman must be true or false.": "El encargado de Airmazterz tiene que ser sí o no.",
  "PIN must be 6 to 8 digits.": "El PIN debe tener de 6 a 8 dígitos.",
  "A note is required.": "La nota es obligatoria.",
  "Note must be {max} characters or fewer.": "La nota debe tener {max} caracteres o menos.",
  "Company not found.": "No se encontró la compañía.",
  "active must be true or false.": "Activo tiene que ser sí o no.",
  "Username is required.": "El usuario es obligatorio.",
  "The office approves that timesheet.": "Esa hoja la aprueba la oficina.",
  "That timesheet is not for your company.": "Esa hoja no es de tu compañía.",
  "PIN is wrong.": "El PIN es incorrecto.",
  "Name is required.": "El nombre es obligatorio.",
  "Name must be 80 characters or fewer.": "El nombre debe tener 80 caracteres o menos.",
  "That name is already used for this company.": "Ese nombre ya se usa en esta compañía.",
  "Foreman not found.": "No se encontró al encargado.",
  "Scope must be mine or all.": "El filtro tiene que ser Mías o Todas.",
  "Nothing to change.": "No hay nada que cambiar.",
  "companyId is required.": "La compañía es obligatoria.",
  "companyId must be a company id or null.": "La compañía tiene que ser un id o vacío.",
  "projectId is required.": "El proyecto es obligatorio.",
  "foreman is required.": "El encargado es obligatorio.",
  'Company name "Unassigned" is reserved.': 'El nombre de compañía "Unassigned" está reservado.',
  "Owner is required and must be an active admin.": "El responsable es obligatorio y tiene que ser un administrador activo.",
  "Owner must be an active admin.": "El responsable tiene que ser un administrador activo.",
  "Owner is required and must be an active admin username.":
    "El responsable es obligatorio y tiene que ser el usuario de un administrador activo.",
  "clockOutAt must be after clockInAt.": "La salida tiene que ser después de la entrada.",
  "Provide a new clockInAt or clockOutAt.": "Indica una entrada o una salida nueva.",
  "reason is required and must be 500 characters or fewer.": "El motivo es obligatorio y debe tener 500 caracteres o menos.",
  "Usernames must be 3 to 40 characters: letters, numbers, dots, underscores, or hyphens, and must start and end with a letter or number.":
    "El usuario debe tener de 3 a 40 caracteres: letras, números, puntos, guiones bajos o guiones, y empezar y terminar con letra o número.",
  "Employee PINs must be 6 to 8 digits.": "El PIN del trabajador debe tener de 6 a 8 dígitos.",
  "Role must be employee or admin.": "El rol tiene que ser trabajador o administrador.",
  "Username {name} is already used.": "El usuario {name} ya está en uso.",
  "{label} must be {max} characters or fewer.": "{label}: máximo {max} caracteres.",
  "{label} is required.": "Falta: {label}.",
  "{label} is invalid.": "Revisa: {label}.",
  "{label} must be true or false.": "{label} tiene que ser sí o no.",
  "No active admin with username {name}.": "No hay un administrador activo con el usuario {name}.",
  'Company "{name}" already exists.': 'La compañía "{name}" ya existe.',
  'No company named "{name}".': 'No hay una compañía llamada "{name}".',
  'No project named "{name}".': 'No hay un proyecto llamado "{name}".',
  "Unknown field: {field}": "Campo desconocido: {field}",
  "{label} must be a time.": "{label} tiene que ser una hora.",
  "Signature": "Firma",
  "Project name": "Nombre del proyecto",
  "clockInAt": "Entrada",
  "clockOutAt": "Salida",
  "Invoice": "Factura",
  "Create invoice": "Crear factura",
  "Download CSV": "Descargar CSV",
  "All companies": "Todas las compañías",
  "Optional. All companies is the whole crew.": "Opcional. Todas las compañías incluye a toda la cuadrilla.",
  "Week summary": "Resumen de la semana",
  "Grand total: regular {regular}, overtime {overtime}, total {total}.":
    "Total general: regular {regular}, tiempo extra {overtime}, total {total}.",
  "Company total, {name}: regular {regular}, overtime {overtime}, total {total}.":
    "Total de la compañía, {name}: regular {regular}, tiempo extra {overtime}, total {total}.",
  "Project total, {name}: regular {regular}, overtime {overtime}, total {total}.":
    "Total del proyecto, {name}: regular {regular}, tiempo extra {overtime}, total {total}.",
  "Worker": "Trabajador",
  "Week": "Semana",
  "Day total": "Total del día",
  "{name}: regular {regular}, overtime {overtime}, total {total}.":
    "{name}: regular {regular}, tiempo extra {overtime}, total {total}.",
  "Billed {amount}.": "Facturado {amount}.",
  "Pay": "Pago",
  "Billed": "Facturado",
  "Gross margin": "Margen bruto",
  "Gross margin %": "Margen bruto %",
  "Pay {amount}.": "Pago {amount}.",
  "Gross margin {amount} ({percent}%).": "Margen bruto {amount} ({percent}%).",
  "Gross margin does not include payroll taxes or workers' comp.":
    "El margen bruto no incluye impuestos de nómina ni compensación de trabajadores.",
  "Below 25% target": "Por debajo de la meta del 25%",
  "No pay rate": "Sin tarifa de pago",
  "No bill rate": "Sin tarifa de cobro",
  "1 line excluded from gross margin.": "1 línea excluida del margen bruto.",
  "{count} lines excluded from gross margin.": "{count} líneas excluidas del margen bruto.",
  "Company total": "Total de la compañía",
  "Grand total": "Total general",
  "All projects": "Todos los proyectos",
  "Could not download the CSV.": "No se pudo descargar el CSV.",
  "Downloaded invoice CSV": "Descargó el CSV de la factura",
  "New-hire packet": "Documentos de nuevo ingreso",
  "Viewed new-hire packet": "Vio los documentos de nuevo ingreso",
  "Showed a hidden number": "Mostró un número oculto",
  "Showed a PIN": "Mostró un PIN",
  "Changed PIN": "Cambió el PIN",
  "Set a PIN": "Puso un PIN",
  "Reactivated foreman": "Reactivó al encargado",
  "Attached new-hire packet": "Adjuntó los documentos de nuevo ingreso",
  "Sent new-hire packet": "Envió los documentos de nuevo ingreso",
  "Approved and added to the roster": "Aprobó y agregó a la lista",
  "Job site": "Sitio de trabajo",
  "No job site": "Sin sitio de trabajo",
  "Where": "Dónde",
  "Records": "Registros",
  "Record retention": "Conservación de registros",
  "Years": "Años",
  "How long to keep personal records for applicants and former workers.":
    "Por cuánto tiempo se guardan los datos personales de solicitantes y trabajadores anteriores.",
  "Nothing is deleted on its own. Use Delete expired records when you are ready.":
    "Nada se borra solo. Usa Eliminar registros vencidos cuando estés listo.",
  "Tax records such as the 1099 / W-9 and pay data are normally kept 4 years. This period is under 4 years. Hours and pay rates stay. A lawyer should confirm this period.":
    "Los registros de impuestos, como el 1099 / W-9 y los datos de pago, normalmente se guardan 4 años. Este plazo es menor de 4 años. Las horas y las tarifas de pago se quedan. Un abogado debe confirmar este plazo.",
  "Saved the retention period.": "Se guardó el plazo de conservación.",
  "Records past retention": "Registros fuera del plazo",
  "No records are past the retention period.": "Ningún registro pasó el plazo de conservación.",
  "Applicant": "Solicitante",
  "Former worker": "Trabajador anterior",
  "Former admin": "Administrador anterior",
  "Applied {date}": "Solicitó el {date}",
  "Left on {date}": "Salió el {date}",
  "Eligible since {date}": "Se puede borrar desde el {date}",
  "Form I-9 is kept until {date}. That is the later of 3 years after the hire date or 1 year after the worker left.":
    "El formulario I-9 se conserva hasta el {date}. Es lo que ocurra más tarde: 3 años después de la contratación o 1 año después de que el trabajador salió.",
  "Removes the application and the new-hire packet: 1099 / W-9, I-9, direct deposit, and signature.":
    "Quita la solicitud y los documentos de nuevo ingreso: 1099 / W-9, I-9, depósito directo y firma.",
  "Removes the application.": "Quita la solicitud.",
  "Removes the name, sign-in, and new-hire packet. Hours and pay rates stay.":
    "Quita el nombre, el acceso y los documentos de nuevo ingreso. Las horas y las tarifas de pago se quedan.",
  "Removes the name and sign-in. Hours and pay rates stay.":
    "Quita el nombre y el acceso. Las horas y las tarifas de pago se quedan.",
  "Delete this record": "Eliminar este registro",
  "Delete expired records": "Eliminar registros vencidos",
  "This permanently removes personal details from {count} expired record. Hours and pay rates stay. The activity log stores the record ID and field names, not the values.":
    "Esto quita para siempre los datos personales de {count} registro vencido. Las horas y las tarifas de pago se quedan. El registro de actividad guarda el identificador y los nombres de los campos, no los valores.",
  "This permanently removes personal details from {count} expired records. Hours and pay rates stay. The activity log stores record IDs and field names, not the values.":
    "Esto quita para siempre los datos personales de {count} registros vencidos. Las horas y las tarifas de pago se quedan. El registro de actividad guarda los identificadores y los nombres de los campos, no los valores.",
  "Confirm delete": "Confirmar eliminación",
  "Deleted {count} expired record.": "Se eliminó {count} registro vencido.",
  "Deleted {count} expired records.": "Se eliminaron {count} registros vencidos.",
  "Enter a whole number of years from 1 to 25.": "Escribe un número entero de años del 1 al 25.",
  "Confirm the deletion before expired records are removed.":
    "Confirma la eliminación antes de quitar los registros vencidos.",
  "That record is not past the retention period.": "Ese registro no pasó el plazo de conservación.",
  "Choose a record to delete.": "Elige un registro para eliminar.",
  "Saved retention period": "Guardó el plazo de conservación",
  "Deleted expired personal data": "Eliminó datos personales vencidos",
  "or": "o",
  "Sign in with fingerprint or face": "Entrar con huella o cara",
  "Fingerprint or face login": "Entrar con huella o cara",
  "Use the fingerprint or face on this phone next time, instead of your PIN.":
    "La próxima vez usa la huella o la cara de este teléfono, en vez del PIN.",
  "Use the fingerprint or face on this phone next time, instead of your password.":
    "La próxima vez usa la huella o la cara de este teléfono, en vez de la contraseña.",
  "Turn on fingerprint or face login for this phone": "Activar huella o cara en este teléfono",
  "Turning on…": "Activando…",
  "This phone is ready for fingerprint or face login.": "Este teléfono ya puede entrar con huella o cara.",
  "This phone is already set up for fingerprint or face login.": "Este teléfono ya tiene huella o cara.",
  "This phone already has fingerprint or face login saved. If it does not sign you in, ask the office to revoke it, then delete the saved Airmazterz login in the phone's settings and try again.":
    "Este teléfono ya tiene guardada la huella o la cara. Si no te deja entrar, pide a la oficina que la revoque, borra el acceso de Airmazterz en los ajustes del teléfono e inténtalo otra vez.",
  "Could not turn on fingerprint or face login.": "No se pudo activar la huella o la cara.",
  "Fingerprint or face login failed. Use your name and PIN or password.":
    "No se pudo entrar con huella o cara. Usa tu nombre y tu PIN o contraseña.",
  "Fingerprint or face login is not available on this phone.": "Este teléfono no puede entrar con huella o cara.",
  "Checking fingerprint…": "Revisando la huella…",
  "Name and password still work if fingerprint or face is not set up.":
    "El nombre y la contraseña siguen funcionando si no activas la huella o la cara.",
  "Sign in with your name and password, or with fingerprint or face.":
    "Entra con tu nombre y contraseña, o con huella o cara.",
  "Phones": "Teléfonos",
  "Phones set up": "Teléfonos activados",
  "Each person can turn this on from their phone after they sign in with a PIN or password. Revoke a phone here if it is lost.":
    "Cada persona lo activa en su teléfono después de entrar con PIN o contraseña. Revoca un teléfono aquí si se pierde.",
  "No phones are set up yet.": "Todavía no hay teléfonos.",
  "Revoke this phone": "Revocar este teléfono",
  "Revoke fingerprint login on {label} for {name}?": "¿Revocar la huella de {label} para {name}?",
  "That phone is already revoked.": "Ese teléfono ya está revocado.",
  "No phone with that id.": "No hay un teléfono con ese id.",
  "Added {when}": "Agregado {when}",
  "Last used {when}": "Último uso {when}",
  "Not used yet": "Todavía no se ha usado",
  "Revoked phone login": "Revocó el acceso del teléfono",
  "This person is inactive, so fingerprint login is off.": "Esta persona está inactiva, así que la huella no funciona.",
  "Too many phones are set up. Ask the office to revoke one.": "Hay demasiados teléfonos. Pide a la oficina que revoque uno.",
  "Fingerprint login is not available on this site.": "La huella no está disponible en este sitio.",
  "Use fingerprint or face on this phone the next time you sign in.":
    "Usa la huella o la cara de este teléfono la próxima vez que entres.",
  "Trade / profession": "Oficio / profesión",
  "Profession / Trade": "Profesión / oficio",
  "Select a trade": "Elige un oficio",
  "Other trade": "Otro oficio",
  "Commercial HVAC": "HVAC comercial",
  "Sheet Metal": "Lámina",
  "Pipefitting": "Tubería",
  "Plumbing": "Plomería",
  "Electrical": "Electricidad",
  "Welding": "Soldadura",
  "Concrete": "Concreto",
  "Carpentry": "Carpintería",
  "Drywall": "Tablaroca",
  "Masonry": "Albañilería",
  "Class A CDL Driver": "Chofer con CDL clase A",
  "Heavy Equipment Operator": "Operador de maquinaria pesada",
  "General Labor": "Labor general",
  "Other": "Otro",
  "Save trade": "Guardar oficio",
  "Saved trade.": "Se guardó el oficio.",
  "Add company": "Agregar compañía",
  "Company name is required. Leave any other field blank if you do not have it yet.":
    "El nombre de la compañía es obligatorio. Deja en blanco cualquier otro dato si todavía no lo tienes.",
  "Add site / project": "Agregar sitio / proyecto",
  "Site name or address": "Nombre o dirección del sitio",
  "Enter a site name or address.": "Escribe el nombre o la dirección del sitio.",
  "Added site {name}.": "Se agregó el sitio {name}.",
  "Workers on this site": "Trabajadores en este sitio",
  "No workers assigned yet.": "Todavía no hay trabajadores asignados.",
  "Assigned crew": "Cuadrilla asignada",
  "Add employee from roster": "Agregar empleado de la lista",
  "Choose a worker": "Elige un trabajador",
  "Choose a worker.": "Elige un trabajador.",
  "Choose a job site": "Elige un sitio de trabajo",
  "Choose a job site.": "Elige un sitio de trabajo.",
  "Add to company / Save": "Agregar a la compañía / Guardar",
  "Added the worker to this company.": "Se agregó al trabajador a esta compañía.",
  "Removed {name} from this company.": "Se quitó a {name} de esta compañía.",
  "Employee": "Empleado",
  "Site": "Sitio",
  "Pay rate": "Pago",
  "No trade": "Sin oficio",
  "No pay rate": "Sin pago",
  "Company and job site": "Compañía y sitio de trabajo",
  "Save assignment": "Guardar asignación",
  "Saved assignment.": "Se guardó la asignación.",
  "Work": "Trabajo",
  "Jobs": "Trabajos",
  "Trade is invalid.": "El oficio no es válido.",
  "Choose a company.": "Elige una compañía.",
  "Company not found.": "No se encontró la compañía.",
  "Choose an active job site.": "Elige un sitio de trabajo activo.",
  "Worker not found.": "No se encontró al trabajador.",
  "Add an admin or make a one-time link so they can set their own password. Do not send a password.":
    "Agrega un administrador o crea un enlace de un solo uso para que ponga su propia contraseña. No envíes una contraseña.",
  "Set-password link": "Enlace para poner la contraseña",
  "Copy this link now. It works once and expires in 72 hours.":
    "Copia este enlace ahora. Funciona una sola vez y vence en 72 horas.",
  "Copy link": "Copiar enlace",
  "Expires {when}.": "Vence {when}.",
  "Create set-password link": "Crear enlace para poner la contraseña",
  "Add admin": "Agregar administrador",
  "Display name": "Nombre para mostrar",
  "No password is needed now. You will get a one-time link to share.":
    "Ahora no hace falta una contraseña. Vas a recibir un enlace de un solo uso para compartir.",
  "No active admins.": "No hay administradores activos.",
  "Adding…": "Agregando…",
  "Admin added. Copy the set-password link now.": "Administrador agregado. Copia ahora el enlace para poner la contraseña.",
  "Select the link and copy it.": "Selecciona el enlace y cópialo.",
  "Link copied.": "Enlace copiado.",
  "Set-password link created. Copy it now.": "Enlace creado. Cópialo ahora.",
  "Set admin password": "Poner contraseña de administrador",
  "Checking this link…": "Revisando este enlace…",
  "At least 10 characters, including a letter. Type the password twice.":
    "Mínimo 10 caracteres, con una letra. Escribe la contraseña dos veces.",
  "Save password": "Guardar contraseña",
  "Password saved. Sign in with your username and new password.":
    "Contraseña guardada. Entra con tu usuario y la contraseña nueva.",
  "Go to Admin Sign In": "Ir a entrar como administrador",
  "{name} · {username}": "{name} · {username}",
  "This link expires {when}. It works once.": "Este enlace vence {when}. Funciona una sola vez.",
  "This link is not valid.": "Este enlace no es válido.",
  "This link was already used.": "Este enlace ya se usó.",
  "This link has expired.": "Este enlace venció.",
  "Could not check this link.": "No se pudo revisar este enlace.",
  "Could not save the password.": "No se pudo guardar la contraseña.",
  "Saving…": "Guardando…",
  "Admin not found.": "No se encontró al administrador.",
  "The office cannot build that link.": "La oficina no puede armar ese enlace.",
  "Username {name} already exists.": "El usuario {name} ya existe.",
  "Logs": "Registros",
  "Logs & Notes": "Registros y notas",
  "Settings": "Ajustes",
  "Open menu": "Abrir menú",
  "Close menu": "Cerrar menú",
  "Every worker. Pay rate is the latest rate effective today or earlier.":
    "Todos los trabajadores. El pago es la tarifa más reciente vigente hoy o antes.",
  "+ Add employee": "+ Agregar empleado",
  "Add employee": "Agregar empleado",
  "Search by name, trade, or company…": "Buscar por nombre, oficio o compañía…",
  "All statuses": "Todos los estados",
  "Deactivated": "Desactivado",
  "Showing {count} workers": "Mostrando {count} trabajadores",
  "Showing {shown} of {count} workers": "Mostrando {shown} de {count} trabajadores",
  "No workers match that search.": "Ningún trabajador coincide con esa búsqueda.",
  "← Back to Roster": "← Volver a la lista",
  "Name is required. Leave any other field blank if you do not have it yet.":
    "El nombre es obligatorio. Deja en blanco cualquier otro dato si todavía no lo tienes.",
  "Full name": "Nombre completo",
  "Optional. Made from the name if blank.": "Opcional. Si lo dejas en blanco, se arma con el nombre.",
  "6+ digits (auto-generated)": "6+ dígitos (se genera solo)",
  "No company yet": "Todavía sin compañía",
  "Person": "Persona",
  "Workers": "Trabajadores",
  "State": "Estado",
  "Street address": "Calle",
  "Apartment": "Apartamento",
  "Apt / Unit": "Apto / unidad",
  "ZIP code": "Código postal",
  "Social Security number, ITIN, or EIN": "Número de seguro social, ITIN o EIN",
  "Emergency contact": "Contacto de emergencia",
  "Emergency contact name": "Nombre del contacto de emergencia",
  "Relationship": "Parentesco",
  "Spouse / Parent / etc.": "Cónyuge / padre / etc.",
  "Emergency contact phone": "Teléfono del contacto de emergencia",
  "Optional": "Opcional",
  "Added {name}.": "Se agregó a {name}.",
  "Theme": "Tema",
  "Light": "Claro",
  "Dark": "Oscuro",
  "System": "Sistema",
};

export const es = spanish;
export const en = Object.fromEntries(Object.keys(spanish).map((key) => [key, key]));

const listeners = new Set();
let memoryLang = null;

const MONTH_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_ES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

function fill(text, vars) {
  if (!vars) return text;
  let out = text;
  for (const [name, value] of Object.entries(vars)) {
    out = out.replaceAll(`{${name}}`, value == null ? "" : String(value));
  }
  return out;
}

export function getLang() {
  if (memoryLang === "es" || memoryLang === "en") return memoryLang;
  try {
    const store = globalThis.localStorage;
    if (store && typeof store.getItem === "function" && store.getItem(STORAGE_KEY) === "es") return "es";
  } catch {
    // Private mode or a runtime without storage stays in English.
  }
  return "en";
}

export function t(key, vars) {
  const text = getLang() === "es" ? (es[key] ?? key) : key;
  return fill(text, vars);
}

export function locale() {
  return getLang() === "es" ? "es-MX" : "en-US";
}

export function weekdayShort(name) {
  return t(name);
}

function knownLabel(label) {
  if (es[label]) return t(label);
  return label;
}

const errorPatterns = [
  {
    re: /^Too many attempts\. Try again in (\d+) minute(s)?\.$/,
    toEs(match) {
      const count = match[1];
      const key = count === "1"
        ? "Too many attempts. Try again in {count} minute."
        : "Too many attempts. Try again in {count} minutes.";
      return t(key, { count });
    },
  },
  {
    re: /^Username (.+) is already used\.$/,
    toEs(match) {
      return t("Username {name} is already used.", { name: match[1] });
    },
  },
  {
    re: /^Username (.+) already exists\.$/,
    toEs(match) {
      return t("Username {name} already exists.", { name: match[1] });
    },
  },
  {
    re: /^Note must be (\d+) characters or fewer\.$/,
    toEs(match) {
      return t("Note must be {max} characters or fewer.", { max: match[1] });
    },
  },
  {
    re: /^(.+) must be (\d+) characters or fewer\.$/,
    toEs(match) {
      return t("{label} must be {max} characters or fewer.", { label: knownLabel(match[1]), max: match[2] });
    },
  },
  {
    re: /^(.+) is required\.$/,
    toEs(match) {
      return t("{label} is required.", { label: knownLabel(match[1]) });
    },
  },
  {
    re: /^(.+) is invalid\.$/,
    toEs(match) {
      return t("{label} is invalid.", { label: knownLabel(match[1]) });
    },
  },
  {
    re: /^(.+) must be true or false\.$/,
    toEs(match) {
      return t("{label} must be true or false.", { label: knownLabel(match[1]) });
    },
  },
  {
    re: /^No active admin with username (.+)\.$/,
    toEs(match) {
      return t("No active admin with username {name}.", { name: match[1] });
    },
  },
  {
    re: /^Company "(.+)" already exists\.$/,
    toEs(match) {
      return t('Company "{name}" already exists.', { name: match[1] });
    },
  },
  {
    re: /^No company named "(.+)"\.$/,
    toEs(match) {
      return t('No company named "{name}".', { name: match[1] });
    },
  },
  {
    re: /^No project named "(.+)"\.$/,
    toEs(match) {
      return t('No project named "{name}".', { name: match[1] });
    },
  },
  {
    re: /^Unknown field: (.+)$/,
    toEs(match) {
      return t("Unknown field: {field}", { field: match[1] });
    },
  },
  {
    re: /^(.+) must be a time\.$/,
    toEs(match) {
      return t("{label} must be a time.", { label: knownLabel(match[1]) });
    },
  },
];

/** Map a server or GPS message. User-typed text is not passed here. */
export function translateError(message) {
  if (message == null || message === "") return "";
  const text = String(message);
  if (getLang() !== "es") return text;
  if (Object.hasOwn(es, text)) return es[text];
  for (const pattern of errorPatterns) {
    const match = pattern.re.exec(text);
    if (match) return pattern.toEs(match);
  }
  return text;
}

/** Server clock labels look like "Sat, Dec 12, 3:45 PM CT". */
export function translateClockLabel(label) {
  if (getLang() !== "es" || typeof label !== "string") return label || "";
  const match = /^([A-Z][a-z]{2}), ([A-Z][a-z]{2}) (\d{1,2}), (\d{1,2}):(\d{2}) (AM|PM) ([A-Z]{2,4})$/.exec(label);
  if (!match) return label;
  const weekday = Object.hasOwn(es, match[1]) ? t(match[1]) : match[1];
  const monthIndex = MONTH_EN.indexOf(match[2]);
  const month = monthIndex === -1 ? match[2] : MONTH_ES[monthIndex];
  const suffix = match[6] === "AM" ? "a.m." : "p.m.";
  return `${weekday} ${match[3]} ${month}, ${match[4]}:${match[5]} ${suffix} ${match[7]}`;
}

export function applyStatic(root = typeof document === "undefined" ? null : document) {
  if (!root || typeof document === "undefined") return;
  const lang = getLang();
  document.documentElement.lang = lang === "es" ? "es" : "en";
  const titleKey = document.body?.dataset.title;
  if (titleKey) document.title = t(titleKey);
  for (const node of root.querySelectorAll("[data-i18n]")) {
    node.textContent = t(node.dataset.i18n);
  }
  for (const node of root.querySelectorAll("[data-i18n-placeholder]")) {
    node.placeholder = t(node.dataset.i18nPlaceholder);
  }
  for (const node of root.querySelectorAll("[data-i18n-aria]")) {
    node.setAttribute("aria-label", t(node.dataset.i18nAria));
  }
  const label = lang === "es" ? "English" : "Español";
  for (const button of root.querySelectorAll(".lang-toggle")) {
    button.textContent = label;
  }
}

export function setLang(lang) {
  memoryLang = lang === "es" ? "es" : "en";
  try {
    const store = globalThis.localStorage;
    if (store && typeof store.setItem === "function") store.setItem(STORAGE_KEY, memoryLang);
  } catch {
    // The in-memory choice still applies for this page view.
  }
  applyStatic();
  for (const fn of listeners) fn(memoryLang);
}

export function onLanguageChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function initI18n() {
  if (typeof document === "undefined") return;
  applyStatic();
  if (document.documentElement.dataset.i18nBound) return;
  document.documentElement.dataset.i18nBound = "1";
  document.addEventListener("click", (event) => {
    const button = event.target.closest?.(".lang-toggle");
    if (!button) return;
    setLang(getLang() === "es" ? "en" : "es");
  });
}

initI18n();
