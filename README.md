# Grandvalira Rutas

App web para el móvil que funciona sin conexión. Te sitúa en el mapa de Grandvalira y calcula la ruta de pistas y remontes hasta donde quieras ir, según vuestro nivel y lo que esté abierto. También muestra WC, restaurantes y puestos de asistencia médica.

## Publicarla en GitHub Pages (una sola vez)

1. En GitHub, crea un repositorio público nuevo, por ejemplo `grandvalira-rutas`.
2. En el repositorio, pulsa **Add file → Upload files**. Arrastra **todo el contenido** de esta carpeta, sin la carpeta `tools/cache`, y pulsa **Commit changes**.
3. Ve a **Settings → Pages**. En *Source* elige **Deploy from a branch**, rama `main` y carpeta `/ (root)`. Pulsa **Save**.
4. En 1 o 2 minutos la app estará en `https://<tu-usuario>.github.io/grandvalira-rutas/`.

## Instalarla en cada móvil Android (con wifi, antes del viaje)

1. Abre el enlace en **Chrome**.
2. Menú ⋮ → **Añadir a pantalla de inicio** (o **Instalar aplicación**).
3. Cuando la app pida la ubicación, dale permiso **mientras se usa la app**.
4. **Recorre la estación en el mapa** con wifi, acercando el zoom a las zonas por las que vais a moverte. El fondo del mapa se guarda según se ve. Las pistas, los remontes, los servicios y las rutas funcionan siempre sin conexión.
5. Abre la app con wifi cada mañana en el hotel: así cada móvil guarda el estado de pistas y remontes del día.

## Uso

- **Ir a**: escribe un remonte, una pista o un restaurante y la app te da los pasos y el tiempo aproximado.
- **Grupo / Expertos** (botón de arriba): *Grupo* usa verdes, azules y rojas; *Expertos* también negras. Con el perfil *Grupo*, si por negras se llega antes, la app enseña también esa ruta en morado discontinuo, para que los que bajan negras se separen y os reunáis en el destino.
- **Servicios**: WC, comida y asistencia médica, ordenados por el tiempo que se tarda en llegar desde donde estás, no por la distancia en línea recta.
- **Estado**: lista oficial de abiertos y cerrados por sector. El indicador de arriba muestra la hora de los datos; tócalo para actualizar (solo en el móvil con datos o con wifi).
- **Mantener pulsado el mapa**: salir desde ese punto, ir allí o guardarlo (coche, hotel, punto de encuentro).
- **Tocar una pista o un remonte**: ver su información, ir allí o marcarlo a mano como cerrado o abierto si veis que el dato oficial no cuadra.
- **Puntuar pistas**: toca una pista en el mapa (o su fila en **Estado**) y ponle de 1 a 5 estrellas; tocar la misma estrella quita la nota. Las pistas puntuadas salen en **Ir a**, ordenadas de más a menos estrellas. Las notas se guardan solo en ese móvil y se pierden si se borran los datos de la app.

## De dónde salen los datos

- **Pistas y remontes**: OpenStreetMap, completado con el plano oficial de Grandvalira (nombres, horarios de los remontes, restaurantes y asistencia médica).
- **Estado en vivo**: el servicio que usa el mapa interactivo oficial de Grandvalira. No es una API pública documentada y podría cambiar. Si deja de responder, la app usa el último estado guardado y siempre se pueden marcar pistas y remontes a mano.
- **Tiempos**: son estimaciones, con la espera en el remonte incluida.
- **Dificultad**: va por tramos según OpenStreetMap. Si el plano oficial clasifica la pista de otra forma, se indica al tocarla.

Para regenerar los datos (no hace falta):

```powershell
powershell -ExecutionPolicy Bypass -File tools\build-data.ps1
```

Para probarla en el ordenador: `powershell -ExecutionPolicy Bypass -File tools\serve.ps1` y abrir http://127.0.0.1:8765/
