# Grafo del Gobierno de México 2025

Visualización interactiva del Gobierno Federal de México: poderes, ramos, unidades responsables, entidades federativas y leyes, con los montos de la **Cuenta Pública 2025**.

**Sitio:** https://elaeon.github.io/mex-gov-graph/

## Cómo se navega

La vista empieza **solo con los niveles más altos**: los 4 poderes y sus 50 ramos. Al **hacer clic** en un nodo se despliega el siguiente nivel: sus unidades responsables, las transferencias a estados y su fundamento legal. Un **segundo clic** sobre el nodo seleccionado los vuelve a ocultar. Cuando un ramo tiene una sola unidad principal (su "Secretaría"), esa unidad también se despliega automáticamente.

Para que el mapa se lea sin saturarse de texto, **el nombre de un nodo solo se escribe en el mapa al seleccionarlo** con un clic (y siempre en los 4 poderes, como referencia). Al pasar el cursor aparece un recuadro con su nombre, tipo, monto y cuántas conexiones tiene por desplegar. Un **anillo** alrededor de un nodo indica que tiene conexiones ocultas.

### Dos tipos de visualización

Un selector sobre el grafo cambia entre:

- **Radial** (predeterminada): cada **anillo** es un nivel de la jerarquía (ramos → unidades nivel 1 → 2 → 3) y cada **sector** de color, un poder. Las posiciones se calculan una vez para el árbol completo, así que un nodo siempre aparece en el mismo lugar y desplegar otro no mueve a los demás. Estados y leyes van en un anillo exterior, en el ángulo promedio de los nodos con los que se relacionan, para reducir cruces.
- **Vínculos**: acomodo por fuerzas. Lo relacionado queda cerca y los vecinos se recorren para hacer lugar al desplegar.

El cambio conserva lo desplegado y la selección. La elección se guarda en el navegador y en el enlace (`#vista=radial` o `#vista=vinculos`).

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
- **Cambiar la métrica** que define el tamaño de los nodos: aprobado, modificado o ejercido.
- **Arrastrar** nodos, hacer zoom y usar pantalla completa.
- **Compartir** un nodo con un enlace directo, por ejemplo `#vista=radial&nodo=ramo:12`.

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

