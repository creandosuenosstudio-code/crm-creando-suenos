# CRM Creando Sueños

CRM interno: embudos, leads, respuestas rápidas, mensajes programados y conexión a WhatsApp por QR (Evolution API).

Este repositorio solo tiene el código. Los datos (leads, conversaciones, usuarios y claves) viven únicamente en el servidor.

## Cómo corre

Node 22 o superior, sin dependencias: `node server.js`

Variables de entorno:

- `EVO_URL`: dirección interna de Evolution API (por ejemplo `http://api:8080`)
- `EVO_KEY`: clave global de Evolution API
- `ADMIN_EMAIL`: correo del administrador (crea su contraseña en el primer ingreso)
- `DATA_DIR`: carpeta donde se guarda la base de datos
- `SELF_URL`: dirección interna de este servicio para recibir los avisos de WhatsApp (por defecto `http://crm:3000`)
