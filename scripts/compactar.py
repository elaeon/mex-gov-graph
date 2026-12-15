#!/usr/bin/env python3
"""Genera la versión compacta del grafo, que es la que descarga la página.

Uso:  python3 scripts/compactar.py

Lee   graph/mexico_government_graph_extendido_2025.json  (legible, para quien quiera los datos)
y escribe graph/mexico_government_graph_extendido_2025.compacto.json  (lo lee assets/js/data.js).

No se pierde ningún dato: antes de escribir se decodifica el resultado y se compara con el original.
Hay que volver a correrlo cada vez que cambie el JSON legible.

Formato
-------
- `nodos`: lista de grupos por tipo, {tipo, n, fijos, cols}. `cols` tiene una lista por atributo
  (null = el nodo no lo tiene) y `fijos`, los atributos con el mismo valor en todo el grupo.
- `aristas`: igual, más `s` (posición del nodo origen, como diferencia con la anterior),
  `t` (posición del nodo destino) y `m` (montos; 0 = igual al `presupuesto` del origen).
- Montos en centavos, sin los ceros del final:
  [aprobado, modificado, devengado - modificado, ejercido - devengado, adefas, pagado - (devengado - adefas)]
  `ampliacion` no se guarda: es modificado - aprobado.
- Perfiles (por capítulo y por fuente): {clave: [aprobado, ejercido]}, en centavos.
"""

import gzip
import json
import sys
from itertools import groupby
from pathlib import Path

GRAPH = Path(__file__).resolve().parent.parent / "graph"
ORIGEN = GRAPH / "mexico_government_graph_extendido_2025.json"
DESTINO = GRAPH / "mexico_government_graph_extendido_2025.compacto.json"

FORMATO = 1
CAMPOS = {"aprobado", "modificado", "devengado", "pagado", "ejercido", "adefas", "ampliacion"}
MONTOS = ["presupuesto", "presupuesto_total", "transferencias_recibidas", "no_distribuible",
          "gasto_no_distribuible", "gasto_extranjero", "gasto_federal_directo"]
MONTOS_POR_CLAVE = ["presupuesto_por_ramo"]  # {clave: montos}
PERFILES = ["perfil_capitulo", "perfil_fuente"]  # {clave: {aprobado, ejercido}}


def centavos(v):
    return round(v * 100)


def pesos(c):
    return c / 100


# ---- Montos ----
def cod_monto(m):
    assert set(m) == CAMPOS, f"campos inesperados: {sorted(m)}"
    a, mo, de, pa, ej, ad = (centavos(m[k]) for k in ("aprobado", "modificado", "devengado", "pagado", "ejercido", "adefas"))
    r = [a, mo, de - mo, ej - de, ad, pa - (de - ad)]
    while r and r[-1] == 0:
        r.pop()
    return r


def dec_monto(r):
    a, mo, d, e, ad, p = r + [0] * (6 - len(r))
    de = mo + d
    return {
        "aprobado": pesos(a), "modificado": pesos(mo), "devengado": pesos(de), "pagado": pesos(de - ad + p),
        "ejercido": pesos(de + e), "adefas": pesos(ad), "ampliacion": pesos(mo - a),
    }


def cod_perfil(p):
    for v in p.values():
        assert set(v) == {"aprobado", "ejercido"}, v
    return {k: [centavos(v["aprobado"]), centavos(v["ejercido"])] for k, v in p.items()}


def dec_perfil(p):
    return {k: {"aprobado": pesos(a), "ejercido": pesos(e)} for k, (a, e) in p.items()}


def por_atributo(k, v, monto, perfil):
    if k in MONTOS:
        return monto(v)
    if k in MONTOS_POR_CLAVE:
        return {c: monto(m) for c, m in v.items()}
    if k in PERFILES:
        return perfil(v)
    return v


# ---- Grupos en columnas ----
def columnas(filas):
    """Separa los atributos con el mismo valor en todas las filas (`fijos`) del resto (`cols`)."""
    fijos, cols = {}, {}
    for k in dict.fromkeys(k for f in filas for k in f):
        vals = [f.get(k) for f in filas]
        assert all(k not in f or f[k] is not None for f in filas), f"{k}: null en los datos"
        if len(filas) > 1 and vals[0] is not None and all(type(v) is type(vals[0]) and v == vals[0] for v in vals):
            fijos[k] = vals[0]
        else:
            cols[k] = vals
    return fijos, cols


def filas(g):
    for i in range(g["n"]):
        yield {**g["fijos"], **{k: c[i] for k, c in g["cols"].items() if c[i] is not None}}


def codificar(d):
    pos = {n["id"]: i for i, n in enumerate(d["nodes"])}
    nodos = []
    # groupby respeta el orden original: un tipo puede repetirse si no está junto
    for tipo, grupo in groupby(d["nodes"], key=lambda n: n["tipo"]):
        fs = [{k: por_atributo(k, v, cod_monto, cod_perfil) for k, v in n.items() if k != "tipo"} for n in grupo]
        fijos, cols = columnas(fs)
        nodos.append({"tipo": tipo, "n": len(fs), "fijos": fijos, "cols": cols})

    aristas = []
    for tipo, grupo in groupby(d["edges"], key=lambda e: e["tipo"]):
        grupo = list(grupo)
        fijos, cols = columnas([{k: v for k, v in e.items() if k not in ("source", "target", "tipo", "monto")} for e in grupo])
        s = [pos[e["source"]] for e in grupo]
        g = {
            "tipo": tipo, "n": len(grupo),
            "s": [b - a for a, b in zip([0] + s, s)],
            "t": [pos[e["target"]] for e in grupo],
            "fijos": fijos, "cols": cols,
        }
        if any("monto" in e for e in grupo):
            g["m"] = [0 if d["nodes"][pos[e["source"]]].get("presupuesto") == e["monto"] else cod_monto(e["monto"]) for e in grupo]
        aristas.append(g)
    return {"formato": FORMATO, "meta": d["meta"], "nodos": nodos, "aristas": aristas}


def decodificar(c):
    nodes = []
    for g in c["nodos"]:
        for f in filas(g):
            nodes.append({"tipo": g["tipo"], **{k: por_atributo(k, v, dec_monto, dec_perfil) for k, v in f.items()}})
    edges = []
    for g in c["aristas"]:
        s = 0
        for i, f in enumerate(filas(g)):
            s += g["s"][i]
            e = {"source": nodes[s]["id"], "target": nodes[g["t"][i]]["id"], "tipo": g["tipo"], **f}
            if "m" in g:
                e["monto"] = nodes[s]["presupuesto"] if g["m"][i] == 0 else dec_monto(g["m"][i])
            edges.append(e)
    return {"meta": c["meta"], "nodes": nodes, "edges": edges}


def diferencias(a, b, ruta=""):
    """Rutas donde dos estructuras difieren (los montos deben coincidir al centavo)."""
    if isinstance(a, dict) and isinstance(b, dict):
        for k in {**a, **b}:
            if k not in a or k not in b:
                yield f"{ruta}.{k}: falta"
            else:
                yield from diferencias(a[k], b[k], f"{ruta}.{k}")
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            yield f"{ruta}: {len(a)} y {len(b)} elementos"
        for i, (x, y) in enumerate(zip(a, b)):
            yield from diferencias(x, y, f"{ruta}[{i}]")
    elif isinstance(a, float) and isinstance(b, (int, float)):
        if abs(a - b) >= 0.005:
            yield f"{ruta}: {a} y {b}"
    elif a != b or type(a) is not type(b):
        yield f"{ruta}: {a!r} y {b!r}"


def main():
    crudo = ORIGEN.read_bytes()
    original = json.loads(crudo)
    texto = json.dumps(codificar(original), ensure_ascii=False, separators=(",", ":"))
    malas = list(diferencias(original, decodificar(json.loads(texto))))
    if malas:
        print(f"ERROR: {len(malas)} diferencias con el original; no se escribió nada.", *malas[:10], sep="\n  ")
        return 1
    salida = texto.encode()
    DESTINO.write_bytes(salida)
    kb = lambda b: f"{len(b) / 1e3:,.0f} KB ({len(gzip.compress(b, 6)) / 1e3:,.0f} KB con gzip)"
    print(f"Sin diferencias: {len(original['nodes']):,} nodos y {len(original['edges']):,} aristas.")
    print(f"  {ORIGEN.name}: {kb(crudo)}\n  {DESTINO.name}: {kb(salida)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
