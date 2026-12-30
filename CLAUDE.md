# Vértice: reglas para hacer cambios

- **Cada cambio que el equipo deba saber se anuncia.** En el mismo commit, agrega una entrada al comienzo de `NOVEDADES` en `public/index.html`, con `n` una unidad mayor que la anterior, en español sencillo ("A partir de ahora puedes…"). Al recargar, a cada persona le sale "Lo nuevo de Vértice", 10 segundos sin poder saltarlo. Usa `si:'seccion'` si solo le sirve a quien tiene esa sección y `adm:true` si es solo para administradores. No anuncies arreglos internos que nadie nota, ni nada privado de Juanpa o Valen sin `adm:true`.
- Las sesiones del calendario llegan solas a Tareas (`evWorker` en `server.js`): tarjetas con `ev`. Si se quitan del tablero, su id queda en `evOff`.
- Para publicar: push a `main` y luego, en Vértice, Equipo > Actualizar Vértice. Si cambia algo fuera de `public/`, Vértice se reinicia unos segundos.
