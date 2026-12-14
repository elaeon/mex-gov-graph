# Grafo del Gobierno de México 2025

Visualización interactiva del Gobierno Federal de México: poderes, ramos, unidades responsables, entidades federativas y leyes, con los montos de la **Cuenta Pública 2025**.

**Sitio:** https://elaeon.github.io/mex-gov-graph/

## Cómo se navega

La vista empieza **solo con los niveles más altos**: los 4 poderes y sus 50 ramos. Al **hacer clic** en un nodo se despliega el siguiente nivel: sus unidades responsables, las transferencias a estados y su fundamento legal. Un **segundo clic** sobre el nodo seleccionado los vuelve a ocultar. Cuando un ramo tiene una sola unidad principal (su "Secretaría"), esa unidad también se despliega automáticamente.

Para que el mapa se lea sin saturarse de texto, **el nombre de un nodo solo se escribe en el mapa al seleccionarlo** con un clic (y siempre en los 4 poderes, como referencia). Al pasar el cursor aparece un recuadro con su nombre, tipo, monto y cuántas conexiones tiene por desplegar. Un **anillo** alrededor de un nodo indica que tiene conexiones ocultas.

### Tres vistas

Un selector arriba del grafo cambia entre:

- **Radial** (predeterminada): cada **anillo** es un nivel de la jerarquía (ramos → unidades nivel 1 → 2 → 3) y cada **sector** de color, un poder. Las posiciones se calculan una vez para el árbol completo, así que un nodo siempre aparece en el mismo lugar y desplegar otro no mueve a los demás. Estados y leyes van en un anillo exterior, en el ángulo promedio de los nodos con los que se relacionan, para reducir cruces.
- **Vínculos**: acomodo por fuerzas. Lo relacionado queda cerca y los vecinos se recorren para hacer lugar al desplegar.
- **Tabla**: los montos como filas para **ordenar, comparar y descargar** (CSV). Tiene pestañas por nivel (unidades responsables, ramos, entidades federativas y poderes), un filtro de texto, un filtro por ejecución y una fila de totales. Los montos van en millones de pesos y respetan los filtros de poder y tipo de UR de la barra lateral. Al hacer clic en una fila se abre ese nodo en el mapa.

El cambio entre Radial y Vínculos conserva lo desplegado y la selección. La vista se guarda en el enlace (`#vista=radial`, `#vista=vinculos` o `#vista=tabla`); la del grafo, también en el navegador.

### Color por ejecución del presupuesto

En **Color del nodo** se puede colorear por **poder** (predeterminado) o por **ejecución del presupuesto**: el porcentaje ejercido respecto al aprobado. La escala es divergente:

- en **naranja**, el subejercicio (menos de 95%);
- en **gris**, lo que se ejerció en línea con lo aprobado (95% a 105%);
- en **azul**, el sobreejercicio (105% o más);
- en **negro** (blanco en tema oscuro), las unidades sin monto aprobado que aun así ejercieron recursos (todo su gasto fue adicional).

Ambos brazos de la escala se validaron para daltonismo, en tema claro y oscuro. La leyenda indica cuántos nodos caen en cada rango. Un sobreejercicio puede venir de ampliaciones autorizadas o de reestructuras. El criterio se guarda en el enlace (`&color=ejecucion`).

## Qué se puede hacer

- **Explorar por niveles** con clic. Los botones **Vista inicial** y **Mostrar todo** están en la barra lateral.
- **Buscar** cualquier dependencia, ramo, estado o ley por nombre o clave. Pulsa <kbd>/</kbd> para ir a la búsqueda.
- **Pasar el cursor** sobre un nodo para ver un recuadro con sus datos y resaltar sus conexiones.
- **Hacer clic** en un nodo para abrir un panel con:
  - su ruta jerárquica,
  - el presupuesto (aprobado, modificado, devengado, pagado, ejercido, ampliación y ADEFAS),
  - su fundamento legal,
  - sus vecinos agrupados por tipo de relación, todos navegables.
- **Filtrar** por poder, tipo de nodo, tipo de relación y tipo de unidad responsable.
- **Colorear por ejecución** para ver de un vistazo qué gastó menos o más de lo aprobado.
- **Ordenar y descargar** los montos en la vista de **Tabla**.
- **Cambiar la métrica** que define el tamaño de los nodos: aprobado, modificado o ejercido.
- **Arrastrar** nodos, hacer zoom y usar pantalla completa.
- **Compartir** un nodo con un enlace directo, por ejemplo `#vista=radial&nodo=ramo:12&color=ejecucion`.

## Tecnología

- [Sigma.js 3](https://www.sigmajs.org/) dibuja el grafo con WebGL. Mueve miles de nodos con fluidez, también en móvil.
- [Graphology](https://graphology.github.io/) guarda el modelo del grafo. Se usan dos grafos: uno con todos los datos y otro con lo que está visible.
- El modo **Radial** usa un layout propio (sin dependencias). El modo **Vínculos** usa [d3-force](https://d3js.org/d3-force), que acomoda los nodos de forma incremental, con colisión para que no se encimen.
- Las bibliotecas se cargan como módulos ES con versiones fijas desde jsDelivr, mediante un import map en `index.html`. Pesan unos 85 KB comprimidas.

## Verlo en local

Los datos se cargan con `fetch`, así que hace falta un servidor HTTP. Abrir el archivo directamente no funciona.

```bash
python3 -m http.server 8000
# abrir http://localhost:8000/
```

## Datos

`graph/mexico_government_graph_2025.json` tiene tres partes:

- `meta`: ciclo, fuentes y totales de control.
- `nodes`: tipos `poder`, `ramo`, `unidad_responsable`, `entidad_federativa` y `ley`.
- `edges`: relaciones `contiene`, `adscribe`, `coordina`, `administra`, `financia`, `transfiere_a` y `fundamento`.

