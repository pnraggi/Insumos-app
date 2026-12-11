"use strict";
// ---------- Datos de la base (los carga inicio.js antes de este archivo) ----------
const PERIODO = { id: PERIODO_DB.id, nombre: PERIODO_DB.nombre, apertura: fechaLocal(PERIODO_DB.apertura), cierre: fechaLocal(PERIODO_DB.cierre), estado: PERIODO_DB.estado };
const HOY = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; })();
const ES_ADMIN = PERFIL.rol === "admin";
const YO = { id: PERFIL.id, edificio: PERFIL.edificio, nombre: PERFIL.apellido + (PERFIL.nombre ? ", " + PERFIL.nombre : "") };
const CLAVE = "insumos-pedido-" + PERFIL.id + "-" + PERIODO.id;
const PERIODO_ABIERTO = PERIODO.estado !== "cerrado" && HOY >= PERIODO.apertura && HOY <= PERIODO.cierre;
let CATALOGO_BASE = (window.ARTICULOS_DB || []).slice();
let CATALOGO = CATALOGO_BASE, CATALOGO_TODO = CATALOGO_BASE; // todos los artículos (activos e inactivos)
// Regla de la app: los edificios SIEMPRE se muestran ordenados por código, de menor a mayor (de arriba a abajo o de izquierda a derecha).
const porCodigo = (a, b) => Number(a.codigo) - Number(b.codigo);
const porCodigoD = (a, b) => porCodigo(a.ed, b.ed);
let EDIFICIOS = []; // padrón vigente (base + cambios cargados por planilla)

// ---------- Utilidades ----------
const fmt = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 1 });
const n2 = x => String(x).padStart(2, "0");
const fecha = d => n2(d.getDate()) + "/" + n2(d.getMonth() + 1) + "/" + d.getFullYear();
const hora = d => n2(d.getHours()) + ":" + n2(d.getMinutes());
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const norm = s => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// Regla de normalización mensual (CLAUDE.md 4 + prompt 5.4). En la v1 vive en un solo lugar, con tests.
function mesesDelPeriodo(a, c) {
  const meses = (c.getFullYear() - a.getFullYear()) * 12 + (c.getMonth() - a.getMonth()) + 1;
  const dias = Math.round((c - a) / 864e5) + 1;
  if (meses === 1) {
    const finMes = new Date(a.getFullYear(), a.getMonth() + 1, 0).getDate();
    if (!(a.getDate() === 1 && c.getDate() === finMes)) return dias / 30; // menor a un mes: ponderado por días
  }
  return meses; // meses calendario que abarca
}
const MESES = mesesDelPeriodo(PERIODO.apertura, PERIODO.cierre);

// ---------- Tarjetas del pedido (a partir del catálogo literal) ----------
const ES_MEDIDA = u => /Potencia|Talle|Centímetro|Metro/.test(u);
function etiquetaMedida(unidad, variante) {
  if (/W$/.test(variante || "") || /Potencia/.test(unidad)) return "Potencia";
  if (/Talle/.test(unidad)) return "Talle";
  if (/Centímetro|Metro/.test(unidad)) return "Medida";
  return "Variante";
}
// La planilla guarda las opciones en una sola celda ("1 L o 5 L"). Se interpretan acá; datos.js queda literal.
// Un número suelto hereda la unidad de la opción anterior ("500 g o 750" => "500 g", "750 g").
function opcionesDeVariante(v) {
  let uPrev = "";
  return String(v || "").split(/\s+o\s+/i).map(p => p.trim().replace(/\s+/g, " ")).filter(Boolean).map(p => {
    const m = p.match(/^([\d.,]+)\s*([A-Za-z]+)?$/);
    if (m && m[2]) uPrev = m[2]; else if (m && uPrev) p = m[1] + " " + uPrev;
    p = p.replace(/\b(\d[\d.,]*)\s*(kg|g|l|w|cm)\b/i, (_, n, u) => { u = u.toLowerCase(); return n + " " + (u === "l" ? "L" : u === "w" ? "W" : u); });
    if (/^paq$/i.test(p)) p = "paquete";
    p = p.replace(/\besc\b/i, "escalones");
    return p[0].toUpperCase() + p.slice(1);
  });
}
// Si la opción es una presentación en la unidad del artículo (5 L de un artículo en litros) devuelve cuántas unidades base tiene.
function factorDe(etiqueta, unidad) {
  const m = etiqueta.match(/^(\d+(?:[.,]\d+)?)\s*(L|kg|g)$/); if (!m) return null;
  const base = /Litro/.test(unidad) ? "L" : /Kilogramo/.test(unidad) ? "kg" : /Gramo/.test(unidad) ? "g" : null; if (!base) return null;
  const k = { L: { L: 1 }, kg: { kg: 1, g: 0.001 }, g: { g: 1, kg: 1000 } }[base][m[2]];
  return k == null ? null : parseFloat(m[1].replace(",", ".")) * k;
}
function tipoVariante(unidad, labs, factores) {
  if (labs.some(l => /W$/.test(l)) || /Potencia/.test(unidad)) return "Potencia";
  if (/Talle/.test(unidad)) return "Talle";
  if (factores.every(f => f != null) || labs.every(l => /^paquete$/i.test(l))) return "Presentación";
  if (/Centímetro|Metro/.test(unidad) || labs.some(l => /\d/.test(l))) return "Medida";
  return "Variante";
}
const ARTICULO_DE = { "Presentación": "la presentación", "Medida": "la medida", "Potencia": "la potencia", "Talle": "el talle", "Variante": "la opción" };
function unidadTexto(codigo, unidad, n) {
  const uno = n === 1;
  if (codigo === "E048") return uno ? "rollo" : "rollos"; // decisión: la manguera se pide en rollos
  if (/Litro/.test(unidad)) return uno ? "litro" : "litros";
  if (/Kilogramo/.test(unidad)) return uno ? "kilo" : "kilos";
  if (/Gramo/.test(unidad)) return uno ? "gramo" : "gramos";
  return uno ? "unidad" : "unidades"; // Unidad, y W/Talle/cm/m (se cuentan unidades)
}
function uTxt(o, n) {
  if (o.envase) return n === 1 ? "unidad" : "unidades";
  if (o.paq) return n === 1 ? "paquete" : "paquetes";
  return unidadTexto(o.codigo, o.unidad, n);
}
// Cantidad en la unidad base del artículo (litros, kilos): solo cambia cuando se pidió por envases.
const enBase = (o, n) => o.envase ? n * o.factor : n;
function opcionesDe(a) {
  let labs = opcionesDeVariante(a.variante);
  if (/Talle/.test(a.unidad)) labs = labs.map(l => /^talle/i.test(l) ? l : "Talle " + l); // "38 o 40" => "Talle 38", "Talle 40"
  const fs = labs.map(l => factorDe(l, a.unidad));
  return { labs, fs, tipo: tipoVariante(a.unidad, labs, fs) };
}
function armarTarjetas() {
  const out = [], usados = new Set();
  for (const a of CATALOGO) {
    if (usados.has(a.codigo)) continue;
    const hermanos = CATALOGO.filter(b => b.nombre === a.nombre);
    // Varios renglones del mismo nombre se juntan en una tarjeta solo si todos tienen variante y ninguna se repite (Tubo LED por potencia).
    // Si se repiten, quedan como tarjetas separadas, literales.
    if (hermanos.length > 1 && hermanos.every(b => b.variante)) {
      const todas = hermanos.flatMap(b => opcionesDeVariante(b.variante));
      if (new Set(todas).size === todas.length) {
        hermanos.forEach(b => usados.add(b.codigo));
        const info = opcionesDe(a);
        out.push({ id: a.codigo, nombre: a.nombre, categoria: a.categoria, marca: a.marca, articulo: a.articulo,
          opciones: hermanos.flatMap(b => { const d = opcionesDe(b); return d.labs.map((l, i) => ({ key: d.labs.length > 1 ? b.codigo + "|" + l : b.codigo, codigo: b.codigo, unidad: b.unidad, etiqueta: l, factor: d.fs[i] })); }),
          detalle: info.tipo + ": elija abajo" });
        continue;
      }
    }
    usados.add(a.codigo);
    const { labs, fs, tipo } = opcionesDe(a);
    const t = { id: a.codigo, nombre: a.nombre, categoria: a.categoria, marca: a.marca, articulo: a.articulo, opciones: [] };
    if (labs.length > 1) {
      t.opciones = labs.map((l, i) => ({ key: a.codigo + "|" + l, codigo: a.codigo, unidad: a.unidad, etiqueta: l, factor: fs[i] }));
      t.detalle = "Elija " + (tipo === "Variante" ? "el color" : ARTICULO_DE[tipo]) + " abajo";
    } else {
      t.opciones = [{ key: a.codigo, codigo: a.codigo, unidad: a.unidad, etiqueta: null, factor: labs.length ? fs[0] : null }];
      if (labs.length) { const paq = labs[0] === "Paquete"; t.detalle = tipo + ": " + (paq ? "paquete" : labs[0]); if (paq) t.opciones[0].paq = true; }
      else if (ES_MEDIDA(a.unidad)) t.detalle = etiquetaMedida(a.unidad) + ": la confirma la oficina";
    }
    out.push(t);
  }
  // Con varias presentaciones del mismo artículo (1 L / 5 L), la cantidad que se pide es de envases, no de litros.
  out.forEach(t => { if (t.opciones.length > 1 && t.opciones.every(o => o.factor != null)) t.opciones.forEach(o => o.envase = true); });
  return out.sort((x, y) => x.nombre.localeCompare(y.nombre, "es"));
}
// Datos de la Administración guardados en la base (etapa 2): decisiones sobre pedidos especiales, cotizaciones y pedido EFECTUADO.
const ADM = { dec: {}, cotiz: [], efectuado: null };
function cargarAdm(e2) {
  ADM.dec = {}; ADM.cotiz = []; ADM.efectuado = null; if (!e2) return;
  e2.dec.forEach(d => { ADM.dec[d.id] = { res: d.res, perm: d.perm, codigo: d.codigo }; });
  ADM.cotiz = e2.cot.map(c => ({ codigo: c.codigo, proveedor: c.proveedor, fecha: new Date(c.cargada_at).getTime(), archivo: c.archivo, precios: c.precios || {}, oculta: c.oculta, por: c.cargada_por }));
  ADM.efectuado = e2.efe ? { fecha: new Date(e2.efe.efectuado_at).getTime(), por: e2.efe.efectuado_por || "", edificios: e2.efe.edificios, renglones: e2.efe.renglones } : null;
}
cargarAdm(window.ETAPA2_DB);
try { localStorage.removeItem("insumos-adm-v2-" + PERFIL.id); } catch (e) {} // lo que el prototipo guardaba en la computadora
// Si todavía no se corrió sql/02-etapa2.sql, avisa en lugar de guardar.
function faltaEtapa2() { if (window.ETAPA2_DB) return false; toast("Falta preparar la base: hay que correr sql/02-etapa2.sql en Supabase."); return true; }
async function guardarEnBase(consulta) {
  let r; try { r = await consulta; } catch (e) { r = { error: { message: String(e) } }; }
  if (r.error) { toast("No se pudo guardar: " + (/fetch|network/i.test(r.error.message || "") ? "revise la conexión" : r.error.message || "error") + "."); return null; }
  return r;
}
let TARJETAS, OPCIONES, CATEGORIAS;
function reconstruirCatalogo() {
  CATALOGO_TODO = CATALOGO_BASE;
  CATALOGO = CATALOGO_TODO.filter(a => a.activo);
  TARJETAS = armarTarjetas();
  OPCIONES = TARJETAS.flatMap(t => t.opciones.map(o => Object.assign({ tarjeta: t }, o)));
  CATEGORIAS = [...new Set(CATALOGO.map(a => a.categoria))];
}
reconstruirCatalogo();
function edificiosBase() { return (window.EDIFICIOS_DB || []).map(e => ({ codigo: e.codigo, direccion: e.direccion, telefono: e.telefono || "", tipo: e.tipo, activo: e.activo })); }
function personasBase() { return (window.PERSONAS_DB || []).map(p => ({ id: p.id, dni: p.dni || "", apellido: p.apellido, nombre: p.nombre || "", edificio: p.edificio, telefono: p.telefono || "", rol: p.rol === "admin" ? "Administración" : "Encargado", activo: p.activo, conUsuario: !!p.user_id })); }
function reconstruirPadron() {
  const eds = edificiosBase(), ps = personasBase();
  EDIFICIOS = eds.filter(e => e.activo).map(e => ({ codigo: e.codigo, direccion: e.direccion, tipo: e.tipo, encargados: ps.filter(p => p.activo && p.edificio === e.codigo).map(p => p.apellido + (p.nombre ? ", " + p.nombre : "")) })).sort(porCodigo);
}
reconstruirPadron();

const ANTERIOR = window.ANTERIOR_DB || {}; // lo que pidió este edificio en el período anterior

// ---------- Pedido propio: se guarda en el teléfono y se envía a la base ----------
function estadoInicial() { return { cant: {}, obs: "", especiales: [], confirmado: null, ayuda: 0, mov: null, pendiente: false, estadoDb: null }; }
function eDesdeDb(r) {
  const e = estadoInicial(); if (!r) return e;
  e.cant = Object.assign({}, r.cant || {}); e.obs = r.obs || ""; e.especiales = (r.especiales || []).slice(); e.estadoDb = r.estado;
  if (["confirmado", "revisado", "sin_pedido"].includes(r.estado)) e.confirmado = { fecha: new Date(r.estado === "confirmado" && r.confirmado_at ? r.confirmado_at : r.actualizado_at).getTime(), por: (r.estado === "confirmado" ? r.confirmado_por : r.actualizado_por) || "" };
  e.mov = r.actualizado_at ? new Date(r.actualizado_at).getTime() : null;
  return e;
}
let E = eDesdeDb(PEDIDOS_DB[YO.edificio]);
try {
  const g = JSON.parse(localStorage.getItem(CLAVE)), r = PEDIDOS_DB[YO.edificio];
  if (g) {
    E.ayuda = g.ayuda || 0;
    // Cambios hechos sin señal que todavía no llegaron a la base: se conservan si la base no cambió después.
    if (g.pendiente && (!r || new Date(r.actualizado_at).getTime() <= g.mov) && (!r || ["sin_iniciar", "en_edicion"].includes(r.estado))) Object.assign(E, { cant: g.cant || {}, obs: g.obs || "", especiales: g.especiales || [], confirmado: g.confirmado || null, mov: g.mov, pendiente: true });
  }
} catch (e) {}
for (const k of Object.keys(E.cant)) if (!OPCIONES.some(o => o.key === k)) delete E.cant[k]; // renglones que ya no están en el catálogo
const editable = () => !E.confirmado && (PERIODO_ABIERTO || ES_ADMIN);
function guardarLocal() { try { localStorage.setItem(CLAVE, JSON.stringify(E)); } catch (e) {} }
function guardar() { E.mov = Date.now(); E.pendiente = true; guardarLocal(); pintarSync(); programarSync(); }
let tSync = null, sincronizando = false, errSync = null;
function programarSync(ms) { clearTimeout(tSync); tSync = setTimeout(sincronizar, ms == null ? 900 : ms); }
const esRechazo = e => e && (e.code === "42501" || /row-level security|violates/i.test(e.message || ""));
async function sincronizar() {
  if (!E.pendiente) return true;
  if (sincronizando) { programarSync(); return false; }
  sincronizando = true; pintarSync();
  const mov = E.mov, tiene = Object.keys(E.cant).length + E.especiales.length > 0;
  const estado = E.confirmado ? "confirmado" : tiene ? "en_edicion" : "sin_iniciar";
  let res;
  try { res = await SB.from("pedidos").upsert({ periodo_id: PERIODO.id, edificio: YO.edificio, estado, cant: E.cant, obs: E.obs, especiales: E.especiales }).select().maybeSingle(); }
  catch (e) { res = { error: { message: String(e) } }; }
  sincronizando = false;
  if (res.error) {
    errSync = res.error;
    if (esRechazo(res.error)) { await refrescarMiPedido(true); return false; }
    pintarSync(); programarSync(30000); return false;
  }
  errSync = null; PEDIDOS_DB[YO.edificio] = res.data; E.estadoDb = res.data.estado;
  if (E.mov === mov) E.pendiente = false;
  guardarLocal(); pintarSync(); if (E.pendiente) programarSync();
  return true;
}
// Trae el pedido propio desde la base (por ejemplo, si la oficina lo cambió).
async function refrescarMiPedido(rechazado) {
  const { data, error } = await SB.from("pedidos").select("*").eq("periodo_id", PERIODO.id).eq("edificio", YO.edificio).maybeSingle();
  if (error) return;
  if (data) PEDIDOS_DB[YO.edificio] = data; else delete PEDIDOS_DB[YO.edificio];
  if (E.pendiente && !rechazado) return;
  const ay = E.ayuda; E = eDesdeDb(data); E.ayuda = ay; guardarLocal();
  if (rechazado) toast("La oficina ya tomó su pedido y no se puede cambiar. Si hace falta algo, llame a la oficina.");
  const h = (location.hash || "").slice(1);
  if (!ES_ADMIN || h === "pedido") { ui.pantalla = "lista"; pintarEncargado(); }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && !E.pendiente) refrescarMiPedido(false); });
window.addEventListener("online", () => programarSync(0));
if (E.pendiente) programarSync(0);

let ui = { pantalla: "lista", busca: "", cat: "Todas", formEsp: false };

// ---------- Vistas ----------
const app = document.getElementById("app");
// Encargado: solo su pedido, sin menú. Administración: menú con todas las pantallas (y el pedido de la oficina).
try { localStorage.removeItem("insumos-sesion-v1"); localStorage.removeItem("insumos-prototipo-v1"); localStorage.removeItem("insumos-prototipo-adm-v1"); } catch (e) {}
const PANTALLAS_ADM = ["tablero", "consolidado", "historico", "cotizaciones", "catalogo", "pedido"];
function vista() {
  let h = (location.hash || "").slice(1);
  const adm = ES_ADMIN;
  document.documentElement.classList.toggle("sin-menu", !adm);
  document.documentElement.classList.toggle("vista-pedido", !adm || h === "pedido");
  if (!adm) { // el encargado solo tiene su pedido: cualquier otra dirección vuelve al pedido
    if (h) history.replaceState(null, "", location.pathname + location.search);
    return pintarEncargado();
  }
  if (!PANTALLAS_ADM.includes(h)) { h = "tablero"; history.replaceState(null, "", "#tablero"); }
  document.querySelectorAll(".demo nav a").forEach(a => a.setAttribute("aria-current", a.dataset.v === h ? "page" : "false"));
  if (h === "tablero" || h === "consolidado") refrescarPedidos().then(c => { if (c && (location.hash || "").slice(1) === h && !document.querySelector("#capaModal .modal")) vista(); });
  if (h === "tablero") return pintarTablero();
  if (h === "consolidado") return pintarConsolidado();
  if (h === "historico") return pintarHistorico();
  if (h === "cotizaciones") return pintarCotizaciones();
  if (h === "catalogo") return pintarCatalogo();
  pintarEncargado();
}
window.addEventListener("hashchange", () => { window.scrollTo(0, 0); vista(); });
// La oficina ve los pedidos de todos: se vuelven a leer al abrir el tablero o el consolidado, y cada minuto.
async function refrescarPedidos() {
  if (!ES_ADMIN) return false;
  const { data, error } = await SB.from("pedidos").select("*").eq("periodo_id", PERIODO.id);
  if (error) return false;
  const nuevo = Object.fromEntries(data.map(p => [p.edificio, p]));
  const cambio = JSON.stringify(nuevo) !== JSON.stringify(PEDIDOS_DB);
  Object.keys(PEDIDOS_DB).forEach(k => delete PEDIDOS_DB[k]); Object.assign(PEDIDOS_DB, nuevo);
  return cambio;
}
if (ES_ADMIN) setInterval(() => { const h = (location.hash || "").slice(1); if ((h === "tablero" || h === "consolidado") && document.visibilityState === "visible") refrescarPedidos().then(c => { if (c && !document.querySelector("#capaModal .modal")) vista(); }); }, 60000);
{ const q = document.getElementById("quienSoy"); if (q) q.textContent = YO.nombre; }
// Alto de la barra de la Administración cuando queda fija arriba (PC), para que lo demás que queda fijo se ubique debajo.
function medirMenu() { const d = document.querySelector(".demo"), fija = d && getComputedStyle(d).position === "sticky" && d.offsetHeight; document.documentElement.style.setProperty("--alto-menu", (fija ? d.offsetHeight : 0) + "px"); }
medirMenu(); window.addEventListener("resize", medirMenu);
if (window.ResizeObserver && document.querySelector(".demo")) new ResizeObserver(medirMenu).observe(document.querySelector(".demo"));

function cabecera() {
  const ed = EDIFICIOS.find(e => e.codigo === YO.edificio) || { direccion: "Edificio " + YO.edificio };
  return `<header class="cab"><div class="in wrap col">
    <div class="grow">
      <h1>${esc(ed.direccion)}</h1>
      <div class="per">${esc(PERIODO.nombre)}</div>
      <div class="fechas num">Del ${fecha(PERIODO.apertura)} al ${fecha(PERIODO.cierre)}</div>
      <div class="usuario">Usuario: ${esc(YO.nombre)}</div>
      <div class="sync" id="sync"><span class="pt"></span><span></span></div>
    </div>
    <button class="btn-salir" type="button" data-acc="salir">Salir</button>
  </div></header>`;
}
function pintarSync() {
  const s = document.getElementById("sync"); if (!s) return;
  const off = !navigator.onLine || (errSync && !esRechazo(errSync));
  s.classList.toggle("off", !!off);
  s.lastElementChild.textContent = off ? (E.pendiente ? "Sin señal: se guarda en el teléfono y se envía cuando vuelva" : "Sin señal: mostrando lo último guardado en el teléfono")
    : (E.pendiente || sincronizando) ? "Guardando…" : (E.mov ? "Guardado " + fecha(new Date(E.mov)) + " " + hora(new Date(E.mov)) : "Todo guardado");
}
window.addEventListener("online", pintarSync); window.addEventListener("offline", pintarSync);

function cargados() { return OPCIONES.filter(o => (E.cant[o.key] || 0) > 0); }

function pintarEncargado() {
  if (!E.confirmado && !PERIODO_ABIERTO && !ES_ADMIN) {
    app.className = "";
    app.innerHTML = cabecera() + `<div class="wrap col stack"><div class="aviso" role="note"><span class="ic" aria-hidden="true">⏸</span><span>${HOY < PERIODO.apertura ? "El período empieza el " + fecha(PERIODO.apertura) + "." : "El período ya cerró."} Por ahora no se pueden cargar pedidos.</span></div>
      ${Object.keys(E.cant).length ? `<div class="caja"><h2>Lo que había cargado</h2>${listaResumen(true)}</div>` : ""}<p class="ayuda">Si necesita algo, llame a la oficina.</p><button class="lnk-txt" type="button" data-acc="miClave">Cambiar mi clave</button></div>`;
    return pintarSync();
  }
  if (E.confirmado) return pintarConfirmado();
  if (ui.pantalla === "resumen") return pintarResumen();
  pintarLista();
}

function globo(i, texto) {
  if (E.ayuda !== i) return "";
  return `<div class="globo" role="note"><p>${texto}</p><button type="button" data-acc="globo">Entendido</button></div>`;
}

function pintarLista() {
  const tieneAnterior = Object.keys(ANTERIOR).length > 0;
  if (!tieneAnterior && E.ayuda === 0) E.ayuda = 1; // sin período anterior no hay "Repetir lo anterior": se saltea esa ayuda
  app.className = "con-pie";
  app.innerHTML = `<div class="fijo">` + cabecera() + `<div class="wrap col stack tope">
    ${globo(0, "Toque <b>Repetir lo anterior</b> y se cargan las cantidades de la vez pasada. Después cambie solo lo que haga falta.")}
    ${tieneAnterior ? `<button class="btn ancho" type="button" data-acc="repetir">↻ Repetir lo anterior</button>` : ""}
    ${globo(1, "Para encontrar un artículo, escriba su nombre o toque una categoría.")}
    <div class="buscar"><input id="busca" type="search" placeholder="Buscar artículo (ej.: detergente)" autocomplete="off" value="${esc(ui.busca)}" aria-label="Buscar artículo"><button class="x" type="button" data-acc="limpiar" aria-label="Borrar búsqueda" ${ui.busca ? "" : "hidden"}>×</button></div>
    <div class="chips" role="group" aria-label="Categorías" id="chips"></div>
  </div></div>
  <div class="wrap col stack">
    ${globo(2, "Use <b>+</b> y <b>−</b> para poner cuánto necesita para el período.")}
    <div class="lista" id="lista"></div>
    <div class="caja">
      <label for="obs">Observaciones del pedido</label>
      <textarea id="obs" placeholder="Ej.: esta vez no hace falta lavandina">${esc(E.obs)}</textarea>
    </div>
    <div class="caja" id="cajaEsp"></div>
    <div class="zona-peligro" id="zonaBlanquear" hidden>
      <button class="btn peligro grande ancho" type="button" data-acc="blanquear">✕ Blanquear pedido</button>
      <p class="ayuda">Pone en cero todos los artículos cargados y borra lo pedido fuera de la lista. Pide confirmación antes de borrar.</p>
    </div>
    <button class="lnk-txt" type="button" data-acc="miClave">Cambiar mi clave</button>
  </div>
  <div class="pie"><div class="wrap col"><button class="btn lleno grande ancho" type="button" data-acc="resumen" id="btnResumen"></button></div></div>`;
  pintarChips(); pintarTarjetas(); pintarEspeciales(); pintarPie(); pintarSync();
  const b = document.getElementById("busca");
  b.addEventListener("input", () => { ui.busca = b.value; if (ui.busca) ui.cat = "Todas"; pintarChips(); pintarTarjetas(); app.querySelector(".x").hidden = !ui.busca; });
  document.getElementById("obs").addEventListener("input", ev => { E.obs = ev.target.value; guardar(); });
}
function pintarPie() {
  const n = cargados().length;
  const b = document.getElementById("btnResumen"); if (!b) return;
  b.textContent = n ? `Ver resumen y confirmar (${n})` : "Ver resumen y confirmar";
  pintarBlanquear();
}
function pintarChips() {
  const n = cargados().length;
  const items = ["Todas", ...CATEGORIAS, ...(n ? ["Lo que ya cargué"] : [])];
  document.getElementById("chips").innerHTML = items.map(c => `<button type="button" class="chip" data-cat="${esc(c)}" aria-pressed="${ui.cat === c}">${esc(c)}${c === "Lo que ya cargué" ? " (" + n + ")" : ""}</button>`).join("");
}
function tarjetaVisible(t) {
  if (ui.cat === "Lo que ya cargué") { if (!t.opciones.some(o => (E.cant[o.key] || 0) > 0)) return false; }
  else if (ui.cat !== "Todas" && t.categoria !== ui.cat) return false;
  if (!ui.busca) return true;
  const q = norm(ui.busca).trim();
  return norm(t.nombre + " " + t.articulo + " " + t.marca + " " + t.categoria).includes(q);
}
function filaOpcion(o, ro) {
  const v = E.cant[o.key] || 0, ant = ANTERIOR[o.key];
  const antTxt = ant ? `La vez anterior: <b class="num">${fmt.format(ant)}</b> ${uTxt(o, ant)}` : "La vez anterior: no pidió";
  return `<div class="fila">
    <div class="izq">${o.etiqueta ? `<div class="opc">${esc(o.etiqueta)}</div>` : ""}<div class="ant">${antTxt}</div></div>
    ${ro ? `<div class="q num"><b>${fmt.format(v)}</b> ${uTxt(o, v)}</div>` :
    `<div class="stepper">
      <button type="button" data-menos="${esc(o.key)}" aria-label="Menos" ${v ? "" : "disabled"}>−</button>
      <div class="campo"><input type="text" inputmode="numeric" pattern="[0-9]*" data-key="${esc(o.key)}" value="${v || ""}" placeholder="0" aria-label="Cantidad para el período${o.etiqueta ? ", " + esc(o.etiqueta) : ""}"><small>${uTxt(o, 2)}<br>para el período</small></div>
      <button type="button" data-mas="${esc(o.key)}" aria-label="Más">+</button>
    </div>`}
  </div>`;
}
function pintarTarjetas() {
  const vis = TARJETAS.filter(tarjetaVisible);
  const L = document.getElementById("lista");
  L.innerHTML = vis.length ? vis.map(t => {
    const carg = t.opciones.some(o => (E.cant[o.key] || 0) > 0);
    return `<article class="card${carg ? " cargado" : ""}" data-t="${esc(t.id)}"><h3>${esc(t.nombre)}</h3>${t.detalle ? `<div class="det">${esc(t.detalle)}</div>` : ""}${t.opciones.map(o => filaOpcion(o, false)).join("")}</article>`;
  }).join("") : `<div class="vacio">No encontramos “${esc(ui.busca)}”.<br>Pruebe con otra palabra o use el botón de abajo para pedir algo que no está en la lista.</div>`;
}
function fijar(key, val) {
  val = Math.max(0, Math.min(99999, Math.round(Number(val) || 0)));
  if (val) E.cant[key] = val; else delete E.cant[key];
  guardar();
  const o = OPCIONES.find(x => x.key === key);
  const card = app.querySelector(`.card[data-t="${CSS.escape(o.tarjeta.id)}"]`);
  if (card) {
    const inp = card.querySelector(`input[data-key="${CSS.escape(key)}"]`);
    if (inp && document.activeElement !== inp) inp.value = val || "";
    const m = card.querySelector(`button[data-menos="${CSS.escape(key)}"]`); if (m) m.disabled = !val;
    card.classList.toggle("cargado", o.tarjeta.opciones.some(x => (E.cant[x.key] || 0) > 0));
  }
  pintarPie();
  if (ui.cat !== "Lo que ya cargué") { const c = app.querySelector('.chip[data-cat="Lo que ya cargué"]'); if (!c || !cargados().length) pintarChips(); else c.textContent = "Lo que ya cargué (" + cargados().length + ")"; }
}
const pasoDe = o => /Gramo/.test(o.unidad) && !o.envase ? 100 : 1; // [PENDIENTE] paso de 100 g para la cera en pasta y el polvo limpiador

function pintarBlanquear() { const z = document.getElementById("zonaBlanquear"); if (z) z.hidden = !(cargados().length + E.especiales.length); }
function pintarEspeciales() {
  const c = document.getElementById("cajaEsp"); if (!c) return;
  const lista = E.especiales.map((s, i) => `<div class="especial"><div><b>${esc(s.nombre)}</b> · <span class="num">${fmt.format(s.cantidad)}</span><div class="ayuda">${esc(s.motivo)} · Lo revisa la oficina</div></div><button type="button" data-quitar="${i}">Quitar</button></div>`).join("");
  c.innerHTML = ui.formEsp ? `<h2>Pedir algo que no está en la lista</h2>
    <p class="ayuda">La oficina lo revisa y le avisa si lo aprueba.</p>
    <label for="espN">¿Qué necesita?</label><input type="text" id="espN" placeholder="Ej.: bolsas de consorcio grandes">
    <label for="espC">¿Cuántos?</label><input type="text" id="espC" inputmode="numeric" pattern="[0-9]*" placeholder="Ej.: 10">
    <label for="espM">¿Para qué?</label><input type="text" id="espM" placeholder="Ej.: se rompió el carro de residuos">
    <p class="ayuda" id="espErr" hidden></p>
    <button class="btn lleno ancho" type="button" data-acc="espOk">Agregar al pedido</button>
    <button class="btn sec ancho" type="button" data-acc="espNo">Cancelar</button>${lista}`
  : `${lista}<button class="btn sec ancho" type="button" data-acc="espAbrir">＋ Pedir algo que no está en la lista</button>`;
  pintarBlanquear();
}

function listaResumen(ro) {
  const filas = TARJETAS.flatMap(t => t.opciones.filter(o => (E.cant[o.key] || 0) > 0).map(o => {
    const v = E.cant[o.key];
    return `<li><span>${esc(t.nombre)}${o.etiqueta ? " · " + esc(o.etiqueta) : ""}</span><span class="q num">${fmt.format(v)} ${uTxt(o, v)}</span></li>`;
  }));
  const esp = E.especiales.map(s => `<li><span>${esc(s.nombre)} <span class="ayuda">(fuera de la lista: lo revisa la oficina)</span></span><span class="q num">${fmt.format(s.cantidad)}</span></li>`);
  return filas.length + esp.length ? `<ul class="resumen">${filas.join("")}${esp.join("")}</ul>` : `<p class="ayuda">Todavía no cargó ningún artículo.</p>`;
}
function pintarResumen() {
  const n = cargados().length + E.especiales.length;
  app.className = "";
  app.innerHTML = cabecera() + `<div class="wrap col stack">
    <button class="btn sec ancho" type="button" data-acc="volver">← Volver a la lista para cambiar algo</button>
    <div class="caja"><h2>Su pedido para el período (${n} ${n === 1 ? "artículo" : "artículos"})</h2>${listaResumen()}</div>
    ${E.obs.trim() ? `<div class="caja"><h2>Observaciones</h2><p style="margin:0">${esc(E.obs)}</p></div>` : ""}
    <div class="aviso" role="note"><span class="ic" aria-hidden="true">⚠</span><span>No pida de más: son costos para el edificio</span></div>
    <button class="btn lleno grande ancho" type="button" data-acc="confirmar" ${n ? "" : "disabled"}>Confirmar pedido</button>
    <p class="ayuda">Al confirmar, la oficina recibe el pedido. Después ya no lo puede cambiar usted: si hace falta un cambio, llame a la oficina.</p>
  </div>`;
  pintarSync();
}
function pintarConfirmado() {
  const c = new Date(E.confirmado.fecha);
  const tit = E.estadoDb === "revisado" ? "✓ Pedido revisado por la oficina" : E.estadoDb === "sin_pedido" ? "Este período no hace falta pedido" : "✓ Pedido confirmado";
  const quien = E.estadoDb === "sin_pedido" ? `Lo marcó la oficina el ${fecha(c)}.` : `El ${fecha(c)} a las ${hora(c)}, por ${esc(E.confirmado.por)}.`;
  app.className = "";
  app.innerHTML = cabecera() + `<div class="wrap col stack">
    <div class="sello" role="status"><strong>${tit}</strong>${quien}${E.pendiente ? "<br><b>Todavía no se envió a la oficina:</b> se envía solo cuando haya señal." : ""}</div>
    <div class="caja"><h2>Lo que pidió</h2>${listaResumen(true)}</div>
    ${E.obs.trim() ? `<div class="caja"><h2>Observaciones</h2><p style="margin:0">${esc(E.obs)}</p></div>` : ""}
    <p class="ayuda">Si necesita cambiar algo, llame a la oficina. Si la oficina cambia una cantidad, lo va a ver acá.</p>
    <button class="lnk-txt" type="button" data-acc="miClave">Cambiar mi clave</button>
  </div>`;
  pintarSync();
}

function abrirModal(html) { document.getElementById("capaModal").innerHTML = `<div class="modal" role="dialog" aria-modal="true"><div class="hoja">${html}</div></div>`; const b = document.querySelector(".modal button"); if (b) b.focus(); }
function cerrarModal() { document.getElementById("capaModal").innerHTML = ""; }
function toast(t) { const el = document.getElementById("toast"); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, 3200); }

// ---------- Eventos del encargado ----------
document.addEventListener("click", ev => {
  const b = ev.target.closest("button"); if (!b) return;
  if (b.dataset.mas) { const o = OPCIONES.find(x => x.key === b.dataset.mas); return fijar(o.key, (E.cant[o.key] || 0) + pasoDe(o)); }
  if (b.dataset.menos) { const o = OPCIONES.find(x => x.key === b.dataset.menos); return fijar(o.key, (E.cant[o.key] || 0) - pasoDe(o)); }
  if (b.dataset.cat) { ui.cat = b.dataset.cat; if (ui.busca && ui.cat !== "Todas") { ui.busca = ""; const i = document.getElementById("busca"); i.value = ""; app.querySelector(".x").hidden = true; } pintarChips(); pintarTarjetas(); return; }
  if (b.dataset.quitar) { E.especiales.splice(+b.dataset.quitar, 1); guardar(); pintarEspeciales(); return; }
  switch (b.dataset.acc) {
    case "globo": E.ayuda++; guardar(); pintarLista(); break;
    case "limpiar": ui.busca = ""; pintarLista(); document.getElementById("busca").focus(); break;
    case "repetir":
      if (cargados().length) abrirModal(`<h2>¿Repetir lo anterior?</h2><p>Se reemplazan las cantidades que ya puso por las de la vez pasada.</p><button class="btn lleno grande ancho" type="button" data-acc="repetirOk">Sí, repetir</button><button class="btn sec ancho" type="button" data-acc="cerrar">No, dejar como está</button>`);
      else repetir();
      break;
    case "repetirOk": cerrarModal(); repetir(); break;
    case "blanquear": {
      const n = cargados().length, ne = E.especiales.length; if (!n && !ne) return;
      const partes = [n ? `se ponen en <b>cero ${n === 1 ? "el artículo cargado" : "los " + n + " artículos cargados"}</b>` : "", ne ? `se <b>borra${ne === 1 ? " el pedido" : "n los " + ne + " pedidos"} fuera de la lista</b>` : ""].filter(Boolean).join(" y ");
      abrirModal(`<h2>¿Blanquear el pedido?</h2><p>${partes[0].toUpperCase() + partes.slice(1)}. No se puede deshacer.</p><p class="ayuda">Las observaciones no se borran.</p><button class="btn sec grande ancho" type="button" data-acc="cerrar">No, dejar como está</button><button class="btn peligro ancho" type="button" data-acc="blanquearOk">Sí, blanquear</button>`);
      break;
    }
    case "blanquearOk": E.cant = {}; E.especiales = []; ui.formEsp = false; guardar(); cerrarModal(); if (ui.cat === "Lo que ya cargué") ui.cat = "Todas"; pintarLista(); window.scrollTo(0, 0); toast("Pedido blanqueado: todo quedó en cero."); break;
    case "cerrar": cerrarModal(); break;
    case "resumen": ui.pantalla = "resumen"; window.scrollTo(0, 0); pintarEncargado(); break;
    case "volver": ui.pantalla = "lista"; window.scrollTo(0, 0); pintarEncargado(); break;
    case "confirmar":
      abrirModal(`<h2>¿Confirmar el pedido?</h2><p>La oficina lo recibe ahora. Después <b>ya no lo puede cambiar</b>; si necesita un cambio, llame a la oficina.</p><button class="btn lleno grande ancho" type="button" data-acc="confirmarOk">Sí, confirmar pedido</button><button class="btn sec ancho" type="button" data-acc="cerrar">No, quiero revisarlo</button>`);
      break;
    case "confirmarOk": {
      E.confirmado = { fecha: Date.now(), por: YO.nombre }; guardar(); clearTimeout(tSync); cerrarModal();
      b.disabled = true;
      sincronizar().then(ok => { window.scrollTo(0, 0); ui.pantalla = "lista"; pintarEncargado(); if (ok) toast("Pedido confirmado: la oficina ya lo tiene."); });
      break;
    }
    case "salir":
      if (E.pendiente) abrirModal(`<h2>¿Salir?</h2><p>Hay cambios que <b>todavía no se enviaron</b> a la oficina (falta señal). Si sale ahora, se pierden.</p><button class="btn sec grande ancho" type="button" data-acc="cerrar">No, quedarme</button><button class="btn peligro ancho" type="button" data-acc="salirOk">Salir igual</button>`);
      else salir();
      break;
    case "salirOk": salir(); break;
    case "miClave": modalClave(); break;
    case "claveOk": guardarClave(); break;
    case "espAbrir": ui.formEsp = true; pintarEspeciales(); document.getElementById("espN").focus(); break;
    case "espNo": ui.formEsp = false; pintarEspeciales(); break;
    case "espOk": {
      const nom = document.getElementById("espN").value.trim(), can = parseInt(document.getElementById("espC").value, 10), mot = document.getElementById("espM").value.trim();
      const err = document.getElementById("espErr");
      if (!nom || !(can > 0) || !mot) { err.hidden = false; err.textContent = "Complete qué necesita, cuántos y para qué."; return; }
      E.especiales.push({ nombre: nom, cantidad: can, motivo: mot }); guardar(); ui.formEsp = false; pintarEspeciales(); pintarPie(); toast("Agregado. La oficina lo va a revisar."); break;
    }
  }
});
async function salir() {
  try { Object.keys(localStorage).filter(k => k.startsWith("insumos-pedido-") || k === "insumos-cache-v1").forEach(k => localStorage.removeItem(k)); } catch (e) {}
  try { await SB.auth.signOut(); } catch (e) {}
  location.replace(location.pathname);
}
function modalClave() {
  abrirModal(`<h2>Cambiar mi clave</h2><p class="ayuda">Solo números, de 4 a 8. Anótela: si se la olvida, la oficina la vuelve a poner en los últimos 4 números de su DNI.</p>
    <label for="cl1"><b>Clave nueva</b></label><input id="cl1" class="cgbus" type="password" inputmode="numeric" pattern="[0-9]*" autocomplete="new-password">
    <label for="cl2"><b>Repita la clave nueva</b></label><input id="cl2" class="cgbus" type="password" inputmode="numeric" pattern="[0-9]*" autocomplete="new-password">
    <p class="ayuda" id="clErr" hidden></p>
    <button class="btn lleno grande ancho" type="button" data-acc="claveOk">Guardar clave</button>
    <button class="btn sec ancho" type="button" data-acc="cerrar">Cancelar</button>`);
  document.getElementById("cl1").focus();
}
async function guardarClave() {
  const a = document.getElementById("cl1").value.trim(), c = document.getElementById("cl2").value.trim(), err = document.getElementById("clErr");
  const mal = t => { err.hidden = false; err.textContent = t; };
  if (!/^\d{4,8}$/.test(a)) return mal("La clave tiene que ser de 4 a 8 números.");
  if (a !== c) return mal("Las dos claves no son iguales.");
  const { error } = await SB.auth.updateUser({ password: "ins-" + a });
  if (error) return mal(/same|different/i.test(error.message) ? "Es la misma clave que ya tiene." : "No se pudo cambiar la clave. Revise la conexión.");
  SB.rpc("registrar", { p_accion: "clave_cambiada", p_clave: YO.id }).then(() => {}, () => {});
  cerrarModal(); toast("Clave cambiada.");
}
function repetir() {
  E.cant = Object.assign({}, ANTERIOR); guardar(); pintarLista();
  toast("Listo: se cargó lo de la vez anterior. Cambie solo lo que haga falta.");
}
document.addEventListener("input", ev => {
  const k = ev.target.dataset && ev.target.dataset.key; if (!k) return;
  ev.target.value = ev.target.value.replace(/\D/g, "").slice(0, 5);
  fijar(k, ev.target.value);
});

// ---------- Oficina: pedidos de todos los edificios ----------
const ESTADOS = { sin_iniciar: "Sin iniciar", en_edicion: "En edición", confirmado: "Confirmado", revisado: "Revisado", sin_pedido: "Sin pedido" };
function datosBase() {
  return EDIFICIOS.map(ed => {
    if (ed.codigo === YO.edificio) { // el pedido propio, tal como está en este momento
      const tiene = cargados().length + E.especiales.length > 0;
      const st = ["revisado", "sin_pedido"].includes(E.estadoDb) ? E.estadoDb : E.confirmado ? "confirmado" : tiene ? "en_edicion" : "sin_iniciar";
      return { ed, st, cant: E.cant, obs: E.obs, especiales: E.especiales, desde: E.confirmado ? new Date(E.confirmado.fecha) : (tiene && E.mov ? new Date(E.mov) : PERIODO.apertura), por: E.confirmado ? E.confirmado.por : null, vivo: true, adm: PEDIDOS_DB[ed.codigo] && PEDIDOS_DB[ed.codigo].motivo_adm ? { motivo: PEDIDOS_DB[ed.codigo].motivo_adm } : null };
    }
    const r = PEDIDOS_DB[ed.codigo];
    if (!r) return { ed, st: "sin_iniciar", cant: {}, obs: "", especiales: [], desde: PERIODO.apertura, por: null };
    const conf = r.estado === "confirmado";
    return { ed, st: r.estado, cant: r.cant || {}, obs: r.obs || "", especiales: r.especiales || [], desde: new Date(conf && r.confirmado_at ? r.confirmado_at : r.actualizado_at), por: (conf ? r.confirmado_por : r.actualizado_por) || "—", adm: r.motivo_adm ? { motivo: r.motivo_adm } : null };
  });
}
// Agrega a cada pedido especial su identificador y la decisión de la Administración; lo aprobado como permanente suma al renglón del catálogo.
function datosEdificios() {
  return datosBase().map(x => {
    const esp = x.especiales.map((s, i) => { const id = x.ed.codigo + "|" + s.nombre; return Object.assign({}, s, { id, n: i + 1, dec: ADM.dec[id] || null }); });
    let cant = x.cant, st = x.st, desde = x.desde, por = x.por, adm = x.adm || null;
    if (st === "sin_pedido") cant = {};
    const perm = esp.filter(s => s.dec && s.dec.res === "si" && s.dec.perm && OPCIONES.some(o => o.key === s.dec.codigo));
    if (perm.length) { cant = Object.assign({}, cant); for (const s of perm) cant[s.dec.codigo] = (cant[s.dec.codigo] || 0) + s.cantidad; }
    return Object.assign({}, x, { cant, st, desde, por, adm, especiales: esp });
  });
}
const espVis = x => x.especiales.filter(s => !(s.dec && s.dec.res === "si" && s.dec.perm)); // los permanentes ya figuran como renglón del catálogo
const diasDesde = d => Math.max(0, Math.round((HOY - d) / 864e5));

let filtroEst = new Set();   // estados elegidos en el tablero (vacío = se muestran todos)
const abiertos = new Set();  // edificios con el detalle del pedido desplegado
function pintarTablero() {
  app.className = "";
  const D = datosEdificios();
  const cuenta = k => D.filter(x => x.st === k).length;
  const faltan = D.filter(x => x.st === "sin_iniciar" || x.st === "en_edicion");
  const esFaltan = filtroEst.size === 2 && filtroEst.has("sin_iniciar") && filtroEst.has("en_edicion");
  const vis = D.filter(x => !filtroEst.size || filtroEst.has(x.st)).sort(porCodigoD);
  app.innerHTML = `<div class="wrap of">
    <div class="cabof"><div><h1>Tablero · ${esc(PERIODO.nombre)}</h1><p class="sub num">${PERIODO_ABIERTO ? "Período abierto" : PERIODO.estado === "cerrado" ? "Período cerrado" : "Período"}${PERIODO.estado === "reabierto" ? " (reabierto)" : ""} del ${fecha(PERIODO.apertura)} al ${fecha(PERIODO.cierre)} · hoy ${fecha(HOY)}${PERIODO.estado === "cerrado" ? "" : HOY < PERIODO.apertura ? " · abre en " + Math.round((PERIODO.apertura - HOY) / 864e5) + " días" : HOY <= PERIODO.cierre ? " · cierra en " + Math.round((PERIODO.cierre - HOY) / 864e5) + " días" : " · ya cerró"}</p></div><div class="herr"><button class="btn sec chico" type="button" data-adm="refrescar">↻ Actualizar</button>${PERIODO.estado === "cerrado" ? '<button class="btn sec chico" type="button" data-per="reabrir">Reabrir período</button>' : '<button class="btn sec chico" type="button" data-per="cerrar">Cerrar período</button>'}<button class="btn sec chico" type="button" data-per="nuevo">Nuevo período</button></div></div>
    <div class="cuentas">
      <button type="button" class="cuenta faltan" data-filtro="faltan" aria-pressed="${esFaltan}"><div class="n num">${faltan.length} de ${D.length}</div><div class="l">faltan confirmar</div><span class="sel">✓ Filtrando</span></button>
      ${Object.keys(ESTADOS).map(k => `<button type="button" class="cuenta" data-filtro="${k}" aria-pressed="${filtroEst.has(k)}"><div class="n num">${cuenta(k)}</div><div class="l"><span class="pill st-${k}"><span class="pt"></span>${ESTADOS[k]}</span></div><span class="sel">✓ Filtrando</span></button>`).join("")}
    </div>
    <p class="leyenda" aria-live="polite">${filtroEst.size ? `Mostrando ${vis.length} de ${D.length} edificios. <button class="lnk" type="button" data-filtro="todos">Quitar filtros</button>` : "Toque un estado para ver solo esos edificios. Puede elegir más de uno."}</p>
    <div class="tabla-scroll"><table>
      <thead><tr><th>Edificio</th><th>Estado</th><th>Desde cuándo</th><th>Encargados</th><th class="n">Renglones</th><th>Acciones</th></tr></thead>
      <tbody>${vis.length ? vis.map(x => {
        const ren = Object.keys(x.cant).length + espVis(x).length;
        const cuando = x.st === "sin_iniciar" ? `Sin movimiento desde la apertura · <b class="num">${diasDesde(PERIODO.apertura)} días</b>` :
          x.st === "sin_pedido" ? "Marcado por la Administración" :
          x.st === "en_edicion" ? `Último cambio ${fecha(x.desde)} · <b class="num">hace ${diasDesde(x.desde)} días</b>` :
          `${fecha(x.desde)} por ${esc(x.por)}`;
        const nota = x.adm ? `<br><span class="leyenda">Cambio de la Administración: «${esc(x.adm.motivo)}»</span>` : "";
        return `<tr><td><span class="cod">${esc(x.ed.codigo)}</span><br><b>${esc(x.ed.direccion)}</b>${x.ed.tipo === "oficina" ? '<br><span class="leyenda">(oficina)</span>' : ""}</td>
          <td><span class="pill st-${x.st}"><span class="pt"></span>${ESTADOS[x.st]}</span></td>
          <td>${cuando}${nota}</td>
          <td>${x.ed.encargados.map(esc).join("<br>")}</td>
          <td class="n">${ren || "—"}</td>
          <td class="acc">${ren ? `<button class="lnk" type="button" data-ver="${esc(x.ed.codigo)}">${abiertos.has(x.ed.codigo) ? "Ocultar" : "Ver pedido"}</button>` : ""}<button class="lnk" type="button" data-adm="estabrir" data-id="${esc(x.ed.codigo)}">Cambiar estado</button><button class="lnk" type="button" data-adm="cargaabrir" data-id="${esc(x.ed.codigo)}">Cargar pedido</button>${ren || x.st !== "sin_iniciar" ? `<button class="lnk borrar" type="button" data-adm="blqabrir" data-id="${esc(x.ed.codigo)}">Blanquear</button>` : ""}</td></tr>
          <tr class="detalle" data-det="${esc(x.ed.codigo)}" ${abiertos.has(x.ed.codigo) ? "" : "hidden"}><td colspan="6">${detalleEdificio(x)}</td></tr>`;
      }).join("") : '<tr><td colspan="6">No hay edificios en ese estado.</td></tr>'}</tbody></table></div>
    ${registroTablero()}
    <p class="leyenda"><b>Qué significa cada estado.</b> Sin iniciar: todavía no cargó nada. En edición: lo está cargando. Confirmado: el encargado lo dejó firme. <b>Revisado</b>: la Administración lo controló y, si hizo falta, ajustó cantidades; queda listo para el cierre del período. Sin pedido: no necesita insumos. Con «Cambiar estado» la Administración puede pasar un edificio a cualquier estado, con motivo.</p>
    <p class="leyenda">Los estados se leen por el texto, no solo por el color. “Sin pedido” lo marca la Administración. Teléfonos: en la ficha de cada encargado (no se muestran en el prototipo).</p>
  </div>`;
}
function detalleEdificio(x) {
  const filas = OPCIONES.filter(o => x.cant[o.key]).map(o => {
    const datos = [o.tarjeta.marca ? "Marca: " + o.tarjeta.marca : "", o.unidad ? "Unidad: " + o.unidad : ""].filter(Boolean);
    return `<div><span class="ins">${esc(o.tarjeta.nombre)}${o.etiqueta ? " · " + esc(o.etiqueta) : ""}${datos.length ? `<small class="ins-sub">${esc(datos.join(" · "))}</small>` : ""}</span><b class="num">${fmt.format(x.cant[o.key])} ${uTxt(o, x.cant[o.key])}${o.envase ? `<small class="ins-sub">= ${fmt.format(enBase(o, x.cant[o.key]))} ${unidadTexto(o.codigo, o.unidad, enBase(o, x.cant[o.key]))}</small>` : ""}</b></div>`;
  });
  const eTxt = s => !s.dec ? "especial, pendiente de aprobación" : s.dec.res === "no" ? "especial, rechazado" : "especial, aprobado solo esta vez";
  const esp = espVis(x).map(s => `<div><span>${esc(s.nombre)} <i>(${eTxt(s)})</i></span><b class="num">${fmt.format(s.cantidad)}</b></div>`);
  return `<div class="detgrid">${filas.join("")}${esp.join("")}</div>${x.obs ? `<p><b>Observaciones:</b> ${esc(x.obs)}</p>` : ""}`;
}
document.addEventListener("click", ev => {
  const b = ev.target.closest("[data-ver]"); if (!b) return;
  const tr = app.querySelector(`tr[data-det="${CSS.escape(b.dataset.ver)}"]`);
  tr.hidden = !tr.hidden; b.textContent = tr.hidden ? "Ver pedido" : "Ocultar";
  if (tr.hidden) abiertos.delete(b.dataset.ver); else abiertos.add(b.dataset.ver);
});
document.addEventListener("click", ev => {
  const b = ev.target.closest("[data-filtro]"); if (!b) return;
  const k = b.dataset.filtro;
  if (k === "todos") filtroEst.clear();
  else if (k === "faltan") { const ya = filtroEst.size === 2 && filtroEst.has("sin_iniciar") && filtroEst.has("en_edicion"); filtroEst.clear(); if (!ya) { filtroEst.add("sin_iniciar"); filtroEst.add("en_edicion"); } }
  else if (filtroEst.has(k)) filtroEst.delete(k); else filtroEst.add(k);
  pintarTablero();
  const nb = app.querySelector(`[data-filtro="${k}"]`); if (nb) nb.focus();
});

let filtroCons = "";
let filtroConsEst = new Set(); // estados elegidos en el consolidado (vacío = se muestran todos los edificios)
const ABREV = { sin_iniciar: "S/I", en_edicion: "Edic.", confirmado: "Conf.", revisado: "Rev.", sin_pedido: "S/P" };
const ANCHOS = [176, 80, 62, 70, 50], ANCHO_ED = 50; // anchos fijos: Artículo, Marca, Total, Unidad, Por mes; y todas las columnas de edificio iguales
function pintarConsolidado() {
  app.className = "";
  const D = datosEdificios().sort(porCodigoD);
  const DV = D.filter(x => !filtroConsEst.size || filtroConsEst.has(x.st)); // edificios que se muestran (los totales suman solo estos)
  const conPedido = D.filter(x => Object.keys(x.cant).length);
  const filas = [];
  for (const cat of CATEGORIAS) {
    const ts = TARJETAS.filter(t => t.categoria === cat && (!filtroCons || norm(t.nombre).includes(norm(filtroCons))));
    let bloque = "";
    for (const t of ts) {
      const ops = t.opciones.map(o => ({ o, por: DV.map(x => x.cant[o.key] || 0) })).map(z => Object.assign(z, { tot: z.por.reduce((a, b) => a + b, 0) })).filter(z => z.tot > 0);
      if (!ops.length) continue;
      const varias = t.opciones.length > 1, env = t.opciones[0].envase;
      if (varias) {
        const totU = ops.reduce((a, z) => a + enBase(z.o, z.tot), 0);
        bloque += `<tr class="grupo"><td>${esc(t.nombre)} <span class="leyenda">(${ops.length} ${env ? "presentaciones" : "variantes"})</span></td><td>${esc(t.marca || "")}</td><td class="n tot">${fmt.format(totU)}</td><td>${env ? unidadTexto(t.opciones[0].codigo, t.opciones[0].unidad, 2) : uTxt(t.opciones[0], 2)}</td><td class="n mes">${fmt.format(totU / MESES)}</td>${DV.map(x => { const v = ops.reduce((a, z) => a + enBase(z.o, x.cant[z.o.key] || 0), 0); return `<td class="n${v ? "" : " cero"}">${v ? fmt.format(v) : "·"}</td>`; }).join("")}</tr>`;
      }
      bloque += ops.map(z => `<tr><td>${varias ? "&nbsp;&nbsp;↳ " + esc(z.o.etiqueta) : esc(t.nombre) + (z.o.etiqueta ? " · " + esc(z.o.etiqueta) : "")} <span class="cod">${esc(z.o.codigo)}</span></td><td>${varias ? "" : esc(t.marca || "")}</td><td class="n tot">${fmt.format(z.tot)}</td><td>${uTxt(z.o, 2)}</td><td class="n mes">${fmt.format(z.tot / MESES)}</td>${z.por.map(v => `<td class="n${v ? "" : " cero"}">${v ? fmt.format(v) : "·"}</td>`).join("")}</tr>`).join("");
    }
    if (bloque) filas.push(`<tr><th colspan="${5 + DV.length}" class="cat">${esc(cat)}</th></tr>` + bloque);
  }
  const esp = DV.flatMap(x => x.especiales.map(s => ({ x, s })));
  const anchoTabla = ANCHOS.reduce((a, b) => a + b, 0) + ANCHO_ED * DV.length;
  app.innerHTML = `<div class="wrap of">
    <div class="cabof"><div><h1>Consolidado · ${esc(PERIODO.nombre)}</h1><p class="sub num">Del ${fecha(PERIODO.apertura)} al ${fecha(PERIODO.cierre)} · ${MESES} meses calendario · ${conPedido.length} edificios con pedido de ${D.length}</p></div>
      <div class="herr"><button class="btn chico" type="button" data-adm="expcons">Descargar consolidado (Excel)</button>${ADM.efectuado ? '<button class="btn chico" type="button" disabled>✓ Pedido EFECTUADO</button>' : '<button class="btn lleno chico" type="button" data-adm="efectuar">Pedido EFECTUADO</button>'}</div></div>
    ${bannerEfectuado()}
    <p class="leyenda">En la app, el consolidado se calcula sobre los pedidos del período cerrado. “Por mes” = total del período ÷ ${MESES}. Las variantes (Tubo LED por potencia, abrillantador por color) se suman juntas y se desglosan abajo. Si un artículo se pide en varias presentaciones (1 L y 5 L, por ejemplo), la fila del artículo suma en litros o kilos y cada presentación muestra cuántas unidades se pidieron.</p>
    <div class="herr filtros"><span class="leyenda">Estado del pedido (color del código de cada edificio). Toque uno para ver solo esos edificios:</span>
      ${Object.keys(ESTADOS).map(k => `<button type="button" class="pill pillb st-${k}" data-cfiltro="${k}" aria-pressed="${filtroConsEst.has(k)}">${filtroConsEst.has(k) ? "✓ " : ""}<span class="pt"></span>${ESTADOS[k]} (${ABREV[k]})</button>`).join("")}
      ${filtroConsEst.size ? `<button class="lnk" type="button" data-cfiltro="todos">Quitar filtros</button>` : ""}</div>
    <p class="leyenda" aria-live="polite">${filtroConsEst.size ? `Mostrando ${DV.length} de ${D.length} edificios: los totales suman solo esos edificios.` : "También puede tocar el título de una columna para filtrar por su estado."}</p>
    <div class="herr"><input id="filtroCons" type="search" placeholder="Filtrar artículo" value="${esc(filtroCons)}" aria-label="Filtrar artículo"></div>
    <div class="tabla-scroll vert"><table class="cons grilla" style="width:${anchoTabla}px">
      <colgroup>${ANCHOS.map(w => `<col style="width:${w}px">`).join("")}${DV.map(() => `<col style="width:${ANCHO_ED}px">`).join("")}</colgroup>
      <thead><tr><th>Artículo</th><th>Marca</th><th class="n">Total período</th><th>Unidad</th><th class="n mes">Por mes</th>${DV.map(x => `<th class="ed st-${x.st}"><button type="button" class="thb" data-cfiltro="${x.st}" aria-pressed="${filtroConsEst.has(x.st)}" title="${esc(x.ed.direccion)} · ${ESTADOS[x.st]}. Toque para filtrar por este estado.">${esc(x.ed.codigo)}<span class="ab">${ABREV[x.st]}</span></button></th>`).join("")}</tr></thead>
      <tbody>${filas.join("") || `<tr><td colspan="${5 + DV.length}">Ningún artículo coincide.</td></tr>`}</tbody>
    </table></div>
    <p class="leyenda"><b>Referencias</b> · código de edificio → dirección: ${D.map(x => `<span class="cod">${esc(x.ed.codigo)}</span> ${esc(x.ed.direccion)}`).join(" · ")}</p>
    <h2 style="margin:8px 0 0;font-size:22px">Pedidos especiales (fuera del catálogo)</h2>
    <p class="leyenda">Para cada pedido especial toque <b>Sí</b> o <b>No</b>. Si es Sí, la app pregunta si el artículo se incorpora de forma permanente al catálogo o si entra solo por esta vez (en ese caso se pierde la historia del artículo).</p>
    <div class="tabla-scroll"><table><thead><tr><th>Pedido</th><th class="n">Cantidad</th><th>Motivo</th><th>Edificio</th><th>¿Aprobar?</th><th>Resultado</th><th></th></tr></thead>
      <tbody>${esp.length ? esp.map(({ x, s }) => `<tr><td>${esc(s.nombre)}</td><td class="n">${fmt.format(s.cantidad)}</td><td>${esc(s.motivo)}</td><td><span class="cod">${esc(x.ed.codigo)}</span> ${esc(x.ed.direccion)}</td><td>${controlSiNo(s)}</td><td>${resultadoEsp(s)}</td><td><button class="lnk borrar" type="button" data-adm="espborrar" data-id="${esc(s.id)}" title="Quitar este renglón del pedido del edificio">Borrar</button></td></tr>`).join("") : `<tr><td colspan="7">No hay pedidos especiales.</td></tr>`}</tbody></table></div>
  </div>`;
  const f = document.getElementById("filtroCons");
  f.addEventListener("input", () => { filtroCons = f.value; const pos = f.selectionStart; pintarConsolidado(); const g = document.getElementById("filtroCons"); g.focus(); g.setSelectionRange(pos, pos); });
}
document.addEventListener("click", ev => {
  const b = ev.target.closest("[data-cfiltro]"); if (!b) return;
  const k = b.dataset.cfiltro, y = window.scrollY, sc = app.querySelector(".cons"), x = sc ? sc.parentElement.scrollLeft : 0, yt = sc ? sc.parentElement.scrollTop : 0;
  if (k === "todos") filtroConsEst.clear(); else if (filtroConsEst.has(k)) filtroConsEst.delete(k); else filtroConsEst.add(k);
  pintarConsolidado();
  const s2 = app.querySelector(".cons"); if (s2) { s2.parentElement.scrollLeft = x; s2.parentElement.scrollTop = yt; }
  window.scrollTo(0, y);
  const nb = app.querySelector(`.filtros [data-cfiltro="${k}"]`); if (nb) nb.focus({ preventScroll: true });
});

// =====================================================================
// Pedidos especiales: Sí / No y, si es Sí, ¿permanente o solo esta vez?
// =====================================================================
const UNIDADES_ALTA = ["Unidad", "Litro (L)", "Kilogramo (kg)", "Gramo (g)"];
let adm = { espId: null };
const pesos = n => "$ " + new Intl.NumberFormat("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
function buscarEsp(id) { for (const x of datosEdificios()) for (const s of x.especiales) if (s.id === id) return { x, s }; return null; }
function siguienteCodigo() { const m = Math.max(0, ...CATALOGO_TODO.map(a => parseInt(String(a.codigo).replace(/\D/g, ""), 10) || 0)); return "E" + String(m + 1).padStart(3, "0"); }
// Si se había incorporado al catálogo y se cambia la decisión, el artículo nuevo se borra (o queda inactivo si no se puede borrar).
async function quitarArticuloDe(dec) {
  if (!(dec && dec.perm && dec.codigo)) return true;
  let r = await SB.from("articulos").delete().eq("codigo", dec.codigo);
  if (r.error) { r = await guardarEnBase(SB.from("articulos").update({ activo: false }).eq("codigo", dec.codigo)); if (!r) return false; }
  window.ARTICULOS_DB = (window.ARTICULOS_DB || []).filter(a => a.codigo !== dec.codigo);
  CATALOGO_BASE = window.ARTICULOS_DB.slice(); reconstruirCatalogo();
  if (E.cant[dec.codigo] != null) { delete E.cant[dec.codigo]; guardarLocal(); }
  return true;
}
async function decidirEsp(id, dec) {
  const r = dec ? await guardarEnBase(SB.from("especiales_dec").upsert({ periodo_id: PERIODO.id, id, res: dec.res, perm: !!dec.perm, codigo: dec.codigo || null }))
                : await guardarEnBase(SB.from("especiales_dec").delete().eq("periodo_id", PERIODO.id).eq("id", id));
  if (!r) return false;
  if (dec) ADM.dec[id] = dec; else delete ADM.dec[id];
  return true;
}
function resultadoEsp(s) {
  const d = s.dec;
  if (!d) return `<span class="pill st-sin_pedido"><span class="pt"></span>Pendiente de aprobación</span>`;
  if (d.res === "no") return `<span class="pill st-sin_iniciar"><span class="pt"></span>Rechazado</span>`;
  if (d.perm) return `<span class="pill st-confirmado"><span class="pt"></span>Aprobado · en el catálogo (${esc(d.codigo)})</span>`;
  return `<span class="pill st-en_edicion"><span class="pt"></span>Aprobado · solo esta vez</span>`;
}
function controlSiNo(s) {
  const si = !!(s.dec && s.dec.res === "si"), no = !!(s.dec && s.dec.res === "no");
  return `<div class="ctlesp"><div class="seg" role="group" aria-label="¿Aprobar «${esc(s.nombre)}»?">
    <button type="button" class="si" data-adm="espsi" data-id="${esc(s.id)}" aria-pressed="${si}">${si ? "✓ " : ""}Sí</button>
    <button type="button" class="no" data-adm="espno" data-id="${esc(s.id)}" aria-pressed="${no}">${no ? "✓ " : ""}No</button></div>
    ${s.dec ? `<button class="lnk" type="button" data-adm="espundo" data-id="${esc(s.id)}">Deshacer</button>` : ""}</div>`;
}
function repintar(foco) {
  const y = window.scrollY, w = app.querySelector(".tabla-scroll.vert"), sl = w ? w.scrollLeft : 0, st = w ? w.scrollTop : 0;
  vista();
  const w2 = app.querySelector(".tabla-scroll.vert"); if (w2) { w2.scrollLeft = sl; w2.scrollTop = st; }
  window.scrollTo(0, y);
  if (foco) { const nb = [...app.querySelectorAll("[data-adm]")].find(e => e.dataset.adm === foco.a && e.dataset.id === foco.id); if (nb) nb.focus({ preventScroll: true }); }
}
function modalPermanencia(z) {
  abrirModal(`<h2>Aprobar «${esc(z.s.nombre)}»</h2>
    <p>¿Este artículo se incorpora de forma <b>permanente</b> a la lista de insumos?</p>
    <button class="btn lleno grande ancho" type="button" data-adm="espperm" data-id="${esc(z.s.id)}">Sí, incorporar al catálogo<small>Queda para todos los encargados y conserva su historial.</small></button>
    <button class="btn ancho" type="button" data-adm="espunavez" data-id="${esc(z.s.id)}">No, solo por esta vez<small>Entra en este pedido, no queda en el catálogo y se pierde la historia del artículo.</small></button>
    <button class="btn sec ancho" type="button" data-acc="cerrar">Cancelar</button>`);
}
function modalAltaCatalogo(z) {
  const cod = siguienteCodigo();
  abrirModal(`<h2>Incorporar al catálogo</h2>
    <div class="campo2"><label for="nvNom">Nombre del artículo</label><input id="nvNom" type="text" value="${esc(z.s.nombre)}"></div>
    <div class="campo2"><label for="nvMarca">Marca (opcional)</label><input id="nvMarca" type="text"></div>
    <div class="campo2"><label for="nvCat">Categoría</label><select id="nvCat">${[...new Set(CATALOGO_TODO.map(a => a.categoria))].map(c => `<option${c === "Útiles y consumibles" ? " selected" : ""}>${esc(c)}</option>`).join("")}</select></div>
    <div class="campo2"><label for="nvUni">Unidad de medida</label><select id="nvUni">${UNIDADES_ALTA.map(u => `<option>${esc(u)}</option>`).join("")}</select></div>
    <p class="ayuda">Código que se le asigna: <b>${cod}</b>. No cambia nunca: con ese código se arma su historial.</p>
    <p class="ayuda" id="nvErr" hidden></p>
    <button class="btn lleno grande ancho" type="button" data-adm="espaltaok" data-id="${esc(z.s.id)}">Incorporar y aprobar</button>
    <button class="btn sec ancho" type="button" data-adm="espsi" data-id="${esc(z.s.id)}">Volver</button>`);
  document.getElementById("nvNom").focus();
}

// =====================================================================
// Pedido EFECTUADO → histórico por consorcio
// =====================================================================
function armarSnapshot(cantPorEd, ops) {
  const datos = {}, meta = {};
  for (const ed of Object.keys(cantPorEd)) {
    const cant = cantPorEd[ed], d = {};
    for (const o of ops) {
      const q = cant[o.key]; if (!(q > 0)) continue;
      const hk = o.envase ? "T" + o.tarjeta.id : o.key; // las presentaciones de un mismo artículo (1 L / 5 L) se suman en litros
      d[hk] = (d[hk] || 0) + enBase(o, q);
      if (!meta[hk]) meta[hk] = { nombre: o.envase ? o.tarjeta.nombre : o.tarjeta.nombre + (o.etiqueta ? " · " + o.etiqueta : ""), marca: o.tarjeta.marca || "", categoria: o.tarjeta.categoria, codigo: o.envase ? o.tarjeta.id : o.codigo, unidad: o.envase ? unidadTexto(o.codigo, o.unidad, 2) : uTxt(o, 2) };
    }
    datos[ed] = d;
  }
  return { datos, meta };
}
function bannerEfectuado() {
  const e = ADM.efectuado; if (!e) return "";
  return `<div class="efect" role="status"><p><b>✓ Pedido EFECTUADO</b> el ${fecha(new Date(e.fecha))} a las ${hora(new Date(e.fecha))} por ${esc(e.por || "la Administración")}. Las cantidades de ${e.edificios} edificios (${e.renglones} artículos) quedaron guardadas en el histórico.</p>
    <div class="herr"><a class="lnk" href="#historico">Ver histórico</a><button class="lnk" type="button" data-adm="efectdeshacer">Deshacer</button></div></div>`;
}
// Histórico: un período por cada pedido EFECTUADO guardado en la base (se lee al abrir la pantalla).
let HIST = null, histCargando = false, histError = false;
async function cargarHistorico() {
  if (histCargando) return; histCargando = true;
  const { data, error } = await SB.from("efectuados").select("*").then(r => r, e => ({ error: e }));
  histCargando = false;
  if (error) { histError = true; HIST = []; }
  else {
    histError = false;
    const per = {}; (window.PERIODOS_DB || []).forEach(p => { per[p.id] = p; });
    HIST = data.filter(e => per[e.periodo_id]).map(e => { const p = per[e.periodo_id]; return { nombre: p.nombre, ap: fechaLocal(p.apertura).getTime(), ci: fechaLocal(p.cierre).getTime(), meses: Number(e.meses), datos: e.datos || {}, meta: e.meta || {}, fecha: new Date(e.efectuado_at).getTime(), por: e.efectuado_por || "" }; }).sort((a, b) => a.ap - b.ap);
  }
  if ((location.hash || "").slice(1) === "historico") pintarHistorico();
}
function periodosHist() { return HIST || []; }
let hist = { ed: "todos", modo: "mes", q: "" };
const MES3 = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
function nombreCorto(p) {
  const a = new Date(p.ap), c = new Date(p.ci), y = d => String(d.getFullYear()).slice(2);
  if (a.getFullYear() === c.getFullYear()) return a.getMonth() === c.getMonth() ? MES3[a.getMonth()] + " " + y(a) : MES3[a.getMonth()] + "–" + MES3[c.getMonth()] + " " + y(a);
  return MES3[a.getMonth()] + " " + y(a) + "–" + MES3[c.getMonth()] + " " + y(c);
}
const uCorta = u => ({ unidades: "un.", unidad: "un.", litros: "L", litro: "L", kilos: "kg", kilo: "kg", gramos: "g", gramo: "g", rollos: "rollos", rollo: "rollo", paquetes: "paq.", paquete: "paq." })[u] || u;
function pintarHistorico() {
  app.className = "";
  if (!HIST) { app.innerHTML = `<div class="wrap of"><h1>Histórico por consorcio</h1><p class="ayuda">Cargando…</p></div>`; cargarHistorico(); return; }
  const P = periodosHist(), R = P.slice().reverse(); // columnas de la más nueva a la más antigua
  const enSel = ed => hist.ed === "todos" || ed === hist.ed;
  const val = (p, k) => { let t = 0; for (const ed of Object.keys(p.datos)) if (enSel(ed)) t += p.datos[ed][k] || 0; return t; };
  const meta = {}; P.forEach(p => Object.assign(meta, p.meta));
  const claves = Object.keys(meta).filter(k => P.some(p => val(p, k) > 0) && (!hist.q || norm(meta[k].nombre).includes(norm(hist.q))));
  const cats = [...CATEGORIAS]; claves.forEach(k => { if (!cats.includes(meta[k].categoria)) cats.push(meta[k].categoria); });
  const ver = (p, k) => { const v = val(p, k); return hist.modo === "mes" ? v / p.meses : v; };
  const n = P.length, ult = P[n - 1], ant = P[n - 2];
  const variacion = k => {
    if (!ant) return "·";
    const a = val(ult, k) / ult.meses, b = val(ant, k) / ant.meses;
    if (!a && !b) return "·"; if (!b) return `<span class="var-up">▲ nuevo</span>`; if (!a) return `<span class="var-down">▼ no</span>`;
    const pc = Math.round((a / b - 1) * 100); return pc === 0 ? `<span class="var-eq">= igual</span>` : pc > 0 ? `<span class="var-up">▲${pc}%</span>` : `<span class="var-down">▼${-pc}%</span>`;
  };
  let filas = "";
  for (const cat of cats) {
    const ks = claves.filter(k => meta[k].categoria === cat).sort((a, b) => meta[a].nombre.localeCompare(meta[b].nombre, "es")); if (!ks.length) continue;
    filas += `<tr><th colspan="${3 + n}" class="cat">${esc(cat)}</th></tr>` + ks.map(k => `<tr><td>${esc(meta[k].nombre)} <span class="cod">${esc(meta[k].codigo)}</span></td><td>${esc(uCorta(meta[k].unidad))}</td><td class="n">${variacion(k)}</td>${R.map(p => { const v = ver(p, k); return `<td class="n${v ? "" : " cero"}">${v ? fmt.format(v) : "·"}</td>`; }).join("")}</tr>`).join("");
  }
  const nomEd = hist.ed === "todos" ? "Todos los consorcios" : (() => { const e = EDIFICIOS.find(z => z.codigo === hist.ed); return e.codigo + " · " + e.direccion; })();
  app.innerHTML = `<div class="wrap of">
    <div class="cabof"><div><h1>Histórico por consorcio</h1><p class="sub">Cantidades guardadas cada vez que la Administración marca un pedido como EFECTUADO. Solo lectura.</p>${histError ? `<p class="aviso chico" role="alert"><span class="ic">!</span><span>No se pudo leer el histórico${window.ETAPA2_DB ? " (revise la conexión)" : ": falta correr sql/02-etapa2.sql en Supabase"}.</span></p>` : ""}</div></div>
    <div class="ctl">
      <div class="campo2"><label for="histEd"><b>Consorcio</b></label><select id="histEd"><option value="todos"${hist.ed === "todos" ? " selected" : ""}>Todos los consorcios (suma)</option>${EDIFICIOS.map(e => `<option value="${esc(e.codigo)}"${hist.ed === e.codigo ? " selected" : ""}>${esc(e.codigo)} · ${esc(e.direccion)}</option>`).join("")}</select></div>
      <div class="campo2"><label for="histQ"><b>Filtrar artículo</b></label><input id="histQ" type="search" placeholder="Ej.: detergente" value="${esc(hist.q)}"></div>
      <div class="campo2" style="flex:0 0 auto"><span><b>Ver cantidades</b></span><div class="seg" role="group" aria-label="Ver cantidades">
        <button type="button" data-hm="mes" aria-pressed="${hist.modo === "mes"}">Por mes</button><button type="button" data-hm="total" aria-pressed="${hist.modo === "total"}">Total del período</button></div></div>
    </div>
    <p class="leyenda" aria-live="polite">${esc(nomEd)} · ${hist.modo === "mes" ? "cantidad por mes (total del período ÷ meses calendario), comparable entre períodos de distinta duración" : "total pedido en cada período"}. Columnas de la más nueva a la más antigua. «Var.» compara las cantidades por mes de los dos últimos períodos: <b class="var-down">▼ verde = disminuyó</b>, <b class="var-up">▲ rojo = aumentó</b>, <b class="var-eq">= negro = igual</b>.</p>
    ${n ? "" : `<p class="leyenda">Todavía no hay períodos en el histórico: «${esc(PERIODO.nombre)}» aparece como primera columna cuando se marca <b>Pedido EFECTUADO</b> en el Consolidado.</p>`}${n === 1 ? `<p class="leyenda">Con un solo período guardado todavía no hay contra qué comparar («Var.»).</p>` : ""}
    <div class="tabla-scroll vert"><table class="grilla hist">
      <thead><tr><th>Artículo</th><th>Un.</th><th class="n hp">Var.<span class="sub2">últ. vs ant.</span></th>${R.map(p => `<th class="n hp" title="${esc(p.nombre)} · ${p.meses} ${p.meses === 1 ? "mes" : "meses"}${" · efectuado " + fecha(new Date(p.fecha)) + (p.por ? " por " + esc(p.por) : "")}">${esc(nombreCorto(p))}<span class="sub2">${fmt.format(p.meses)} m</span></th>`).join("")}</tr></thead>
      <tbody>${claves.length ? `<tr class="grupo"><td>Artículos distintos pedidos</td><td></td><td></td>${R.map(p => `<td class="n">${claves.filter(k => val(p, k) > 0).length}</td>`).join("")}</tr>` + filas : `<tr><td colspan="${3 + n}">No hay cantidades guardadas para esta selección.</td></tr>`}</tbody>
    </table></div></div>`;
}
document.addEventListener("click", ev => {
  const b = ev.target.closest("[data-hm]"); if (!b) return;
  hist.modo = b.dataset.hm; pintarHistorico();
  const nb = app.querySelector(`[data-hm="${hist.modo}"]`); if (nb) nb.focus({ preventScroll: true });
});
document.addEventListener("input", ev => {
  if (ev.target.id !== "histQ") return;
  hist.q = ev.target.value; const pos = ev.target.selectionStart; pintarHistorico();
  const g = document.getElementById("histQ"); g.focus(); g.setSelectionRange(pos, pos);
});

// =====================================================================
// Cotizaciones: planilla Excel para el proveedor, carga de la planilla devuelta y comparación
// =====================================================================
function itemsCotizar() {
  const D = datosEdificios(), items = [];
  for (const cat of CATEGORIAS) for (const t of TARJETAS.filter(t => t.categoria === cat)) for (const o of t.opciones) {
    const tot = D.reduce((a, x) => a + (x.cant[o.key] || 0), 0); if (!(tot > 0)) continue;
    items.push({ key: o.key, codigo: o.codigo, nombre: t.nombre, marca: t.marca || "", pres: o.etiqueta || (o.paq ? "Paquete" : ""), unidad: uTxt(o, 1), cant: tot, categoria: cat });
  }
  D.forEach(x => x.especiales.filter(s => s.dec && s.dec.res === "si" && !s.dec.perm).forEach(s => {
    const c = "ESP-" + x.ed.codigo + "-" + s.n;
    items.push({ key: c, codigo: c, nombre: s.nombre, marca: "", pres: "", unidad: "unidad", cant: s.cantidad, categoria: "Pedidos especiales (solo esta vez)" });
  }));
  return items;
}
const slug = s => norm(s).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
// --- escribir .xlsx (JSZip + XML a mano) ---
function estilosXlsx() {
  const borde = `<border><left style="thin"><color rgb="FFB2BEB7"/></left><right style="thin"><color rgb="FFB2BEB7"/></right><top style="thin"><color rgb="FFB2BEB7"/></top><bottom style="thin"><color rgb="FFB2BEB7"/></bottom><diagonal/></border>`;
  const xf = (f, fl, b, nf, al) => `<xf numFmtId="${nf}" fontId="${f}" fillId="${fl}" borderId="${b}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"${al ? ' applyAlignment="1"><alignment ' + al + "/></xf>" : "/>"}`;
  const estilos = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="7"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="15"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><i/><sz val="10"/><color rgb="FF55625C"/><name val="Calibri"/></font><font><sz val="8"/><color rgb="FF8A948F"/><name val="Calibri"/></font><font><b/><sz val="8"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0D6A4C"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF3C4"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FF9AA59F"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>${borde}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="13">${[xf(0, 0, 0, 0), xf(1, 0, 0, 0), xf(2, 2, 1, 0, 'horizontal="center" vertical="center" wrapText="1"'), xf(0, 0, 1, 0, 'vertical="center" wrapText="1"'), xf(0, 0, 1, 0, 'vertical="center"'), xf(0, 3, 1, 4, 'vertical="center"'), xf(3, 0, 1, 4, 'vertical="center"'), xf(3, 0, 0, 0), xf(0, 3, 1, 0, 'vertical="center"'), xf(4, 0, 0, 0), xf(0, 3, 1, 0, 'vertical="center" wrapText="1"'), xf(5, 0, 1, 0, 'vertical="center"'), xf(6, 4, 1, 0, 'horizontal="center" vertical="center" wrapText="1"')].join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  return estilos;
}
function empaquetarXlsx(hoja, estilos, nombreHoja) {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets><sheet name="${nombreHoja}" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  zip.file("xl/styles.xml", estilos);
  zip.file("xl/worksheets/sheet1.xml", hoja);
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
}

async function generarPlantilla(items) {
  if (!window.JSZip) throw new Error("jszip");
  const xe = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const T = (r, t, s) => `<c r="${r}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xe(t)}</t></is></c>`;
  const N = (r, v, s) => `<c r="${r}" s="${s}"><v>${v}</v></c>`;
  const B = (r, s) => `<c r="${r}" s="${s}"/>`;
  const F = (r, f, s) => `<c r="${r}" s="${s}"><f>${xe(f)}</f></c>`;
  const rows = [];
  rows.push(`<row r="1" ht="26" customHeight="1">${T("A1", "Pedido de cotización · Insumos", 1)}</row>`);
  rows.push(`<row r="2">${T("A2", "Período", 7)}${T("B2", PERIODO.nombre + " (" + fecha(PERIODO.apertura) + " al " + fecha(PERIODO.cierre) + ")", 3)}</row>`);
  rows.push(`<row r="3" ht="22" customHeight="1">${T("A3", "Proveedor", 7)}${B("B3", 8)}${T("C3", "← escriba su nombre o código", 9)}</row>`);
  rows.push(`<row r="4">${T("A4", "Complete solo las celdas amarillas: el precio unitario de cada renglón (en pesos, por la unidad indicada). Deje en blanco lo que no cotiza. No cambie los códigos ni agregue o borre filas.", 9)}</row>`);
  const enc = ["Código", "Artículo", "Marca", "Presentación / variante", "Unidad", "Cantidad pedida", "Precio unitario", "Subtotal", "Observaciones del proveedor"];
  rows.push(`<row r="6" ht="32" customHeight="1">${enc.map((h, i) => T(String.fromCharCode(65 + i) + "6", h, 2)).join("")}</row>`);
  items.forEach((it, i) => {
    const r = 7 + i;
    rows.push(`<row r="${r}">${T("A" + r, it.codigo, 3)}${T("B" + r, it.nombre, 3)}${T("C" + r, it.marca, 3)}${T("D" + r, it.pres, 3)}${T("E" + r, it.unidad, 3)}${N("F" + r, it.cant, 4)}${B("G" + r, 5)}${F("H" + r, `IF(G${r}="","",G${r}*F${r})`, 6)}${B("I" + r, 10)}</row>`);
  });
  const ult = 6 + items.length, tr = ult + 1;
  rows.push(`<row r="${tr}">${T("G" + tr, "Total cotizado", 7)}${F("H" + tr, `SUM(H7:H${ult})`, 6)}</row>`);
  const anchos = [12, 40, 16, 24, 11, 15, 18, 16, 32];
  const hoja = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0" tabSelected="1"><pane ySplit="6" topLeftCell="A7" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="B3" sqref="B3"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="18"/><cols>${anchos.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>${rows.join("")}</sheetData><dataValidations count="1"><dataValidation type="decimal" operator="greaterThanOrEqual" allowBlank="1" showErrorMessage="1" errorTitle="Precio" error="Escriba un número mayor o igual a 0, sin el signo $." sqref="G7:G${ult}"><formula1>0</formula1></dataValidation></dataValidations><pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/></worksheet>`;
  return empaquetarXlsx(hoja, estilosXlsx(), "Cotización");
}
// --- leer .xlsx devuelto por el proveedor (con o sin cadenas compartidas) ---
function colIndex(ref) { const m = String(ref).match(/^([A-Z]+)/); let n = 0; if (m) for (const ch of m[1]) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; }
async function leerXlsx(file) {
  if (!window.JSZip) throw new Error("No se pudo cargar el lector de Excel. Revise la conexión y vuelva a abrir la página.");
  let zip; try { zip = await JSZip.loadAsync(await file.arrayBuffer()); } catch (e) { throw new Error("El archivo no es una planilla de Excel (.xlsx). Si es un .xls o un .csv, guárdelo como .xlsx."); }
  const txt = async p => { const f = zip.file(p); return f ? await f.async("string") : null; };
  const dom = s => new DOMParser().parseFromString(s, "application/xml");
  const ns = (d, n) => Array.from(d.getElementsByTagNameNS("*", n));
  let ruta = null;
  const wb = await txt("xl/workbook.xml");
  if (wb) {
    const sh = ns(dom(wb), "sheet")[0], rid = sh && sh.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id"), rels = await txt("xl/_rels/workbook.xml.rels");
    if (rid && rels) { const rel = ns(dom(rels), "Relationship").find(r => r.getAttribute("Id") === rid); if (rel) { const t = rel.getAttribute("Target"); ruta = t.startsWith("/") ? t.slice(1) : "xl/" + t; } }
  }
  if (!ruta || !zip.file(ruta)) ruta = Object.keys(zip.files).filter(n => /^xl\/worksheets\/[^/]+\.xml$/.test(n)).sort()[0];
  if (!ruta) throw new Error("El archivo no parece una planilla de Excel (.xlsx).");
  const ss = await txt("xl/sharedStrings.xml");
  const comp = ss ? ns(dom(ss), "si").map(si => ns(si, "t").filter(t => t.parentNode.localName !== "rPh").map(t => t.textContent).join("")) : [];
  const hoja = dom(await txt(ruta)), filas = [];
  for (const row of ns(hoja, "row")) {
    const cel = {};
    for (const c of Array.from(row.children)) {
      if (c.localName !== "c") continue;
      const t = c.getAttribute("t"), v = c.getElementsByTagNameNS("*", "v")[0]; let val = null;
      if (t === "s" && v) val = comp[parseInt(v.textContent, 10)];
      else if (t === "inlineStr") val = ns(c, "t").map(x => x.textContent).join("");
      else if ((t === "str" || t === "b" || t === "e") && v) val = v.textContent;
      else if (v && v.textContent !== "") { val = parseFloat(v.textContent); if (isNaN(val)) val = v.textContent; }
      if (val !== null && val !== undefined && val !== "") cel[colIndex(c.getAttribute("r"))] = val;
    }
    filas.push(cel);
  }
  return filas;
}
function parsePrecio(v) {
  if (typeof v === "number") return v;
  let s = String(v).replace(/[\s$]/g, "");
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^\d+,\d+$/.test(s)) s = s.replace(",", ".");
  return /^\d+(\.\d+)?$/.test(s) ? parseFloat(s) : NaN;
}
function analizarFilas(filas, items) {
  const Nn = v => norm(String(v == null ? "" : v)).trim();
  const h = filas.findIndex(f => Object.values(f).some(v => Nn(v) === "codigo"));
  if (h < 0) throw new Error("No encuentro la fila de títulos (Código, Artículo, … Precio unitario). ¿Es la planilla que enviamos?");
  const cols = {};
  for (const c of Object.keys(filas[h])) { const t = Nn(filas[h][c]); if (t === "codigo") cols.cod = +c; else if (t.startsWith("presentacion")) cols.pres = +c; else if (t.startsWith("precio")) cols.precio = +c; }
  if (cols.cod == null || cols.precio == null) throw new Error("Falta la columna «Precio unitario». ¿Es la planilla que enviamos?");
  let prov = "";
  for (let i = 0; i < h; i++) { const f = filas[i]; if (Nn(f[0]).startsWith("proveedor") && f[1] != null && !String(f[1]).startsWith("←")) prov = String(f[1]).trim(); }
  const precios = {}, invalidos = [], noRec = [], vistos = new Set();
  for (let i = h + 1; i < filas.length; i++) {
    const f = filas[i], cod = f[cols.cod]; if (cod == null) continue;
    const pres = cols.pres != null ? f[cols.pres] : "";
    const cand = items.filter(it => Nn(it.codigo) === Nn(cod));
    const it = cand.length === 1 ? cand[0] : cand.find(c => Nn(c.pres) === Nn(pres));
    if (!it) { noRec.push(String(cod) + (pres ? " (" + pres + ")" : "")); continue; }
    vistos.add(it.key);
    const raw = f[cols.precio]; if (raw == null) continue;
    const p = parsePrecio(raw);
    if (!(p > 0)) invalidos.push(it.codigo + ": «" + raw + "»"); else precios[it.key] = p;
  }
  return { prov, precios, cotizados: Object.keys(precios).length, items: items.length, sinPrecio: items.length - Object.keys(precios).length - invalidos.length, invalidos, noRec };
}
let cotUI = { parsed: null, archivo: "" };
function vistaPrevia(r, nombre) {
  const lista = a => a.slice(0, 8).map(esc).join("; ") + (a.length > 8 ? "; …" : "");
  return `<div class="caja2"><p><b>${esc(nombre)}</b></p>
    <p><b>${r.cotizados} de ${r.items}</b> renglones con precio.${r.sinPrecio ? ` ${r.sinPrecio} sin precio (no cotiza).` : ""}</p>
    ${r.invalidos.length ? `<p class="mal">⚠ ${r.invalidos.length} con un precio que no se entiende (se ignoran): ${lista(r.invalidos)}</p>` : ""}
    ${r.noRec.length ? `<p class="mal">⚠ ${r.noRec.length} códigos que no están en el consolidado actual (se ignoran): ${lista(r.noRec)}</p>` : ""}
    <button class="btn lleno chico" type="button" data-adm="cotguardar"${r.cotizados ? "" : " disabled"}>Guardar cotización</button>
    <button class="btn sec chico" type="button" data-adm="cotdescartar">Descartar</button></div>`;
}
async function procesarArchivo(file) {
  const prev = document.getElementById("cotPrev"); if (!prev || !file) return;
  prev.innerHTML = `<p class="ayuda">Leyendo «${esc(file.name)}»…</p>`; cotUI = { parsed: null, archivo: file.name };
  try {
    const r = analizarFilas(await leerXlsx(file), itemsCotizar()); cotUI.parsed = r;
    const pv = document.getElementById("cotProv"); if (pv && !pv.value.trim() && r.prov) pv.value = r.prov;
    prev.innerHTML = vistaPrevia(r, file.name);
  } catch (e) { prev.innerHTML = `<div class="aviso chico" role="alert"><span class="ic">!</span><span>${esc(e.message || "No se pudo leer el archivo.")}</span></div>`; }
}
document.addEventListener("change", ev => {
  if (ev.target.id === "histEd") { hist.ed = ev.target.value; pintarHistorico(); const s = document.getElementById("histEd"); if (s) s.focus(); }
  else if (ev.target.id === "cotArch") procesarArchivo(ev.target.files[0]);
});
async function guardarCotizacion(c) {
  const r = await guardarEnBase(SB.from("cotizaciones").upsert({ periodo_id: PERIODO.id, codigo: c.codigo, proveedor: c.proveedor, archivo: c.archivo, precios: c.precios, oculta: false }).select().single());
  if (!r) return false;
  const n = { codigo: c.codigo, proveedor: c.proveedor, fecha: new Date(r.data.cargada_at).getTime(), archivo: c.archivo, precios: c.precios, oculta: false, por: r.data.cargada_por };
  const i = ADM.cotiz.findIndex(z => z.codigo === c.codigo); if (i >= 0) ADM.cotiz[i] = n; else ADM.cotiz.push(n);
  ADM.cotiz.sort((a, b) => a.codigo.localeCompare(b.codigo));
  return true;
}
let cotExacta = false; // filtro «comparación exacta»: solo artículos cotizados por todos los proveedores que se comparan
function pintarCotizaciones() {
  app.className = "";
  const items = itemsCotizar(), C = ADM.cotiz, V = C.filter(c => !c.oculta);
  const cuenta = c => items.filter(it => c.precios[it.key]).length;
  const rango = it => { let m = Infinity, M = -Infinity; V.forEach(c => { const p = c.precios[it.key]; if (p) { if (p < m) m = p; if (p > M) M = p; } }); return [m, M]; };
  const comp = cotExacta ? items.filter(it => V.length && V.every(c => c.precios[it.key])) : items.filter(it => V.some(c => c.precios[it.key]));
  const totalDe = (c, lista) => lista.reduce((a, it) => a + (c.precios[it.key] ? c.precios[it.key] * it.cant : 0), 0);
  const totalComp = {}; V.forEach(c => { totalComp[c.codigo] = totalDe(c, comp); });
  const menor = V.length > 1 && cotExacta ? Math.min(...V.map(c => totalComp[c.codigo])) : null;
  const totalMejor = comp.reduce((a, it) => { const m = rango(it)[0]; return a + (m < Infinity ? m * it.cant : 0); }, 0);
  const pC = n => "$" + new Intl.NumberFormat("es-AR", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }).format(n);
  const calorT = t => `hsl(${Math.round(130 * (1 - t))} 70% 50% / .38)`;
  const calor = (p, m, M) => calorT(M > m ? (p - m) / (M - m) : 0);
  // color de cada proveedor: posición promedio de sus precios dentro de cada fila, llevada de verde (el mejor) a rojo (el peor)
  const puntaje = {};
  V.forEach(c => { let s = 0, n = 0; comp.forEach(it => { const [m, M] = rango(it), p = c.precios[it.key]; if (p && V.filter(v => v.precios[it.key]).length > 1) { s += M > m ? (p - m) / (M - m) : 0; n++; } }); puntaje[c.codigo] = n ? s / n : null; });
  const ps = Object.values(puntaje).filter(x => x != null), pmin = Math.min(...ps), pmax = Math.max(...ps);
  const colorProv = c => V.length > 1 && puntaje[c.codigo] != null ? calorT(pmax > pmin ? (puntaje[c.codigo] - pmin) / (pmax - pmin) : 0) : "transparent";
  let filas = "";
  if (V.length) {
    for (const cat of [...new Set(comp.map(i => i.categoria))]) {
      filas += `<tr><th colspan="${3 + V.length}" class="cat">${esc(cat)}</th></tr>`;
      filas += comp.filter(i => i.categoria === cat).map(it => {
        const [m, M] = rango(it);
        return `<tr><td>${esc(it.nombre)}${it.pres ? " · " + esc(it.pres) : ""} <span class="cod">${esc(it.codigo)}</span></td><td class="n">${fmt.format(it.cant)}</td><td>${esc(uCorta(it.unidad))}</td>${V.map(c => { const p = c.precios[it.key]; if (!p) return `<td class="n sinp">–</td>`; const mejor = p === m && V.length > 1; return `<td class="n" style="background:${V.length > 1 ? calor(p, m, M) : "transparent"}"${mejor ? ' title="Mejor precio"' : ""}>${mejor ? `<b>${pC(p)}</b>` : pC(p)}</td>`; }).join("")}</tr>`;
      }).join("");
    }
  }
  app.innerHTML = `<div class="wrap of">
    <div class="cabof"><div><h1>Cotizaciones · ${esc(PERIODO.nombre)}</h1><p class="sub">Precios por proveedor sobre el consolidado del período. Los precios los ve solo la Administración.</p>${window.ETAPA2_DB ? "" : `<p class="aviso chico" role="alert"><span class="ic">!</span><span>Falta preparar la base (sql/02-etapa2.sql): todavía no se pueden guardar cotizaciones.</span></p>`}</div></div>
    <div class="pasos">
      <section class="paso"><h2>Bajar la planilla</h2>
        <p>Excel con los <b>${items.length} renglones</b> del consolidado (cantidades de todos los edificios) y una columna de precio vacía. Se la mandamos a cada proveedor.</p>
        <button class="btn lleno chico" type="button" data-adm="plantilla"${items.length ? "" : " disabled"}>Descargar planilla para cotizar (.xlsx)</button>
        <p class="ayuda" id="msgPlantilla" role="status"></p></section>
      <section class="paso"><h2>Subir la planilla completada</h2>
        <div class="campo2"><label for="cotProv">Proveedor (nombre)</label><input id="cotProv" type="text" placeholder="Ej.: Distribuidora Norte" autocomplete="off"></div>
        <div class="campo2"><label for="cotCod">Código de proveedor (opcional)</label><input id="cotCod" type="text" placeholder="Si lo deja vacío, se asigna P${n2(C.length + 1)}" autocomplete="off"></div>
        <div class="campo2"><label for="cotArch">Planilla con los precios (.xlsx)</label><input id="cotArch" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></div>
        <div id="cotPrev"></div></section>
      <section class="paso"><h2>Comparar</h2>
        <p>Cada cotización es una columna; los precios van del verde (mejor) al rojo (peor) en cada artículo. Con el interruptor de cada proveedor elige cuáles se comparan.</p>
        <p class="ayuda">Las cotizaciones quedan guardadas en la base: las ve toda la oficina.</p></section>
    </div>
    <h2 class="subt">Cotizaciones cargadas (${C.length}) · se comparan ${V.length}</h2>
    <div class="tabla-scroll"><table><thead><tr><th>Proveedor</th><th>Cód.</th><th>Cargada</th><th class="n">Con precio</th><th class="n">Total cotizado</th><th class="n">Total en la comparación</th><th>En la comparación</th><th></th></tr></thead>
      <tbody>${C.length ? C.map(c => { const n = cuenta(c), on = !c.oculta, bg = on ? colorProv(c) : "transparent"; return `<tr${on ? "" : ' class="apagada"'}><td style="background:${bg}"><b>${esc(c.proveedor)}</b></td><td style="background:${bg}"><span class="cod">${esc(c.codigo)}</span></td><td class="num">${fecha(new Date(c.fecha))}${c.por ? `<br><span class="leyenda">${esc(c.por)}</span>` : ""}</td><td class="n">${n}/${items.length}</td><td class="n">${pesos(totalDe(c, items))}</td><td class="n">${on ? pesos(totalComp[c.codigo]) + (menor != null && totalComp[c.codigo] === menor ? ' <span class="pill st-confirmado">menor</span>' : "") : "—"}</td><td><div class="seg" role="group" aria-label="Incluir ${esc(c.proveedor)} en la comparación"><button type="button" class="si" data-adm="cotver" data-id="${esc(c.codigo)}" aria-pressed="${on}">${on ? "✓ " : ""}Está</button><button type="button" class="no" data-adm="cotver" data-id="${esc(c.codigo)}" data-off="1" aria-pressed="${!on}">${!on ? "✓ " : ""}No está</button></div></td><td><button class="lnk" type="button" data-adm="cotquitar" data-id="${esc(c.codigo)}" title="Borrar esta cotización">Eliminar</button></td></tr>`; }).join("") + `<tr><td colspan="5"><b>Mejor precio artículo por artículo</b> <span class="leyenda">(${comp.length} renglones comparados de ${items.length})</span></td><td class="n"><b>${pesos(totalMejor)}</b></td><td colspan="2"></td></tr>` : `<tr><td colspan="8">Todavía no hay cotizaciones cargadas.</td></tr>`}</tbody></table></div>
    ${C.length ? `<div class="herr"><h2 class="subt" style="margin:0">Comparación por artículo</h2>
      <button class="btn chico${cotExacta ? " lleno" : ""}" type="button" data-adm="cotexacta" aria-pressed="${cotExacta}">${cotExacta ? "✓ " : ""}Comparación exacta</button></div>
    <p class="leyenda leg">Mejor precio <span class="barra" aria-hidden="true"></span> peor precio · en <b>negrita</b> el mejor de cada artículo · «–» = no cotizó. El color de cada proveedor resume cómo le fue en general. ${cotExacta ? `<b>Comparación exacta activada:</b> solo los ${comp.length} artículos que cotizaron todos los proveedores comparados.` : "Con «Comparación exacta» se ocultan los artículos que no cotizaron todos."}</p>
    ${V.length ? `<div class="tabla-scroll vert"><table class="grilla comp"><thead><tr><th>Artículo</th><th class="n">Cant.</th><th>Un.</th>${V.map(c => `<th class="n prov" style="background:${colorProv(c)}" title="${esc(c.proveedor)}">${esc(c.codigo)}<span class="sub2">${esc(c.proveedor)}</span></th>`).join("")}</tr></thead><tbody>${filas || `<tr><td colspan="${3 + V.length}">Ningún artículo lo cotizaron todos los proveedores comparados.</td></tr>`}</tbody></table></div>` : `<p class="leyenda">Ningún proveedor está en la comparación: active al menos uno con «Está».</p>`}` : ""}
  </div>`;
}
document.addEventListener("click", async ev => {
  const b = ev.target.closest("[data-adm]"); if (!b) return;
  const a = b.dataset.adm, id = b.dataset.id;
  switch (a) {
    case "espsi": {
      const z = buscarEsp(id); if (!z) return;
      if (b.closest(".seg") && z.s.dec && z.s.dec.res === "si") return;
      adm.espId = id; modalPermanencia(z); break;
    }
    case "espno": {
      const z = buscarEsp(id); if (!z || (z.s.dec && z.s.dec.res === "no")) return;
      if (faltaEtapa2() || !(await quitarArticuloDe(z.s.dec)) || !(await decidirEsp(id, { res: "no" }))) return;
      repintar({ a: "espno", id }); toast("Rechazado."); break;
    }
    case "espundo": {
      const z = buscarEsp(id); if (!z) return;
      if (faltaEtapa2() || !(await quitarArticuloDe(z.s.dec)) || !(await decidirEsp(id, null))) return;
      repintar({ a: "espsi", id }); toast("Vuelve a quedar pendiente de aprobación."); break;
    }
    case "espunavez": {
      const z = buscarEsp(id); if (!z) return;
      if (faltaEtapa2() || !(await quitarArticuloDe(z.s.dec)) || !(await decidirEsp(id, { res: "si", perm: false }))) return;
      cerrarModal(); repintar({ a: "espsi", id });
      toast("Aprobado solo esta vez: no queda en el catálogo."); break;
    }
    case "espperm": { const z = buscarEsp(id); if (z) modalAltaCatalogo(z); break; }
    case "espaltaok": {
      const z = buscarEsp(id); if (!z) return;
      const nom = document.getElementById("nvNom").value.trim(), marca = document.getElementById("nvMarca").value.trim(), err = document.getElementById("nvErr");
      if (!nom) { err.hidden = false; err.textContent = "Escriba el nombre del artículo."; return; }
      if (faltaEtapa2()) return;
      b.disabled = true;
      if (!(await quitarArticuloDe(z.s.dec))) { b.disabled = false; return; }
      const cod = siguienteCodigo();
      const art = { codigo: cod, articulo: nom, marca, nombre: nom + (marca ? " " + marca : ""), categoria: document.getElementById("nvCat").value, unidad: document.getElementById("nvUni").value, variante: "", presentacion: "", activo: true, observacion: "Incorporado desde un pedido especial del edificio " + z.x.ed.codigo + "." };
      const r = await guardarEnBase(SB.from("articulos").insert(art).select().single());
      if (!r) { b.disabled = false; return; }
      window.ARTICULOS_DB = (window.ARTICULOS_DB || []).concat([r.data]); CATALOGO_BASE = window.ARTICULOS_DB.slice(); reconstruirCatalogo();
      if (!(await decidirEsp(id, { res: "si", perm: true, codigo: cod }))) { b.disabled = false; return; }
      cerrarModal(); repintar({ a: "espsi", id });
      toast("Incorporado al catálogo como " + cod + ". Los encargados ya lo ven."); break;
    }
    case "efectuar": {
      if (faltaEtapa2()) return;
      const D = datosEdificios(), faltan = D.filter(x => x.st === "sin_iniciar" || x.st === "en_edicion"), pend = D.flatMap(x => x.especiales).filter(s => !s.dec);
      const cant = {}; D.forEach(x => cant[x.ed.codigo] = x.cant); const s = armarSnapshot(cant, OPCIONES);
      const claves = new Set(); Object.values(s.datos).forEach(d => Object.keys(d).forEach(k => claves.add(k)));
      abrirModal(`<h2>¿Marcar el pedido como EFECTUADO?</h2>
        <p>Se guardan las cantidades de <b>${claves.size} artículos</b> de <b>${Object.values(s.datos).filter(d => Object.keys(d).length).length} edificios</b> para compararlas mes a mes. Hágalo cuando las cantidades ya fueron chequeadas, ratificadas o rectificadas.</p>
        ${faltan.length ? `<div class="aviso chico"><span class="ic">!</span><span>Faltan confirmar ${faltan.length} edificios (${faltan.map(x => x.ed.codigo).join(", ")}). Entran con lo que tengan cargado.</span></div>` : ""}
        ${pend.length ? `<div class="aviso chico"><span class="ic">!</span><span>${pend.length === 1 ? "Hay 1 pedido especial sin resolver: no se guarda" : "Hay " + pend.length + " pedidos especiales sin resolver: no se guardan"} hasta que se apruebe.</span></div>` : ""}
        <p class="ayuda">Los filtros de la pantalla no cambian lo que se guarda: se guardan todos los edificios. Lo aprobado «solo esta vez» no entra al histórico.</p>
        <button class="btn lleno grande ancho" type="button" data-adm="efectok">Sí, pedido EFECTUADO</button>
        <button class="btn sec ancho" type="button" data-acc="cerrar">No, volver</button>`);
      break;
    }
    case "efectok": {
      const D = datosEdificios(), cant = {}; D.forEach(x => cant[x.ed.codigo] = x.cant);
      const s = armarSnapshot(cant, OPCIONES), claves = new Set(); Object.values(s.datos).forEach(d => Object.keys(d).forEach(k => claves.add(k)));
      const fila = { periodo_id: PERIODO.id, meses: MESES, datos: s.datos, meta: s.meta, edificios: Object.values(s.datos).filter(d => Object.keys(d).length).length, renglones: claves.size };
      b.disabled = true;
      const r = await guardarEnBase(SB.from("efectuados").upsert(fila).select("efectuado_at,efectuado_por").single());
      if (!r) { b.disabled = false; return; }
      ADM.efectuado = { fecha: new Date(r.data.efectuado_at).getTime(), por: r.data.efectuado_por || YO.nombre, edificios: fila.edificios, renglones: fila.renglones }; HIST = null;
      cerrarModal(); repintar(); toast("Pedido EFECTUADO: las cantidades quedaron en el histórico."); break;
    }
    case "efectdeshacer":
      abrirModal(`<h2>¿Deshacer el pedido EFECTUADO?</h2>
        <p>Las cantidades de «${esc(PERIODO.nombre)}» salen del histórico. Después se puede volver a marcar EFECTUADO (por ejemplo, después de corregir un pedido).</p>
        <div class="campo2"><label for="efMot">Motivo (queda en el registro)</label><input id="efMot" type="text" autocomplete="off"></div>
        <p class="ayuda" id="efErr" hidden></p>
        <button class="btn peligro grande ancho" type="button" data-adm="efectdeshacerok">Sí, deshacer</button>
        <button class="btn sec ancho" type="button" data-acc="cerrar">No, volver</button>`);
      document.getElementById("efMot").focus(); break;
    case "efectdeshacerok": {
      const mot = document.getElementById("efMot").value.trim(), err = document.getElementById("efErr");
      if (!mot) { err.hidden = false; err.textContent = "Escriba el motivo."; document.getElementById("efMot").focus(); return; }
      b.disabled = true;
      if (!(await guardarEnBase(SB.from("efectuados").delete().eq("periodo_id", PERIODO.id)))) { b.disabled = false; return; }
      SB.rpc("registrar", { p_accion: "efectuado_deshecho", p_clave: String(PERIODO.id), p_motivo: mot, p_detalle: { periodo: PERIODO.nombre } }).then(() => {}, () => {});
      ADM.efectuado = null; HIST = null; cerrarModal(); repintar(); toast("Se quitó el pedido EFECTUADO del histórico."); break;
    }
    case "plantilla": {
      const msg = document.getElementById("msgPlantilla");
      try {
        const dl = descargas;
        if (!dl) { msg.textContent = "La descarga no está disponible en esta vista. Abra la página desde claude.ai."; return; }
        const buf = await generarPlantilla(itemsCotizar());
        await dl.save({ filename: "Cotizacion-Insumos-" + slug(PERIODO.nombre) + ".xlsx", data: buf });
        msg.textContent = "Planilla lista. Complete solo las celdas amarillas y vuelva a subirla en el paso 2.";
      } catch (e) {
        msg.textContent = e && e.code === "declined" ? "Descarga cancelada." : e && e.message === "jszip" ? "No se pudo cargar el generador de Excel. Revise la conexión y recargue." : "No se pudo descargar la planilla" + (e && e.code ? " (" + e.code + ")" : "") + ".";
      }
      break;
    }
    case "cotdescartar": cotUI = { parsed: null, archivo: "" }; document.getElementById("cotPrev").innerHTML = ""; document.getElementById("cotArch").value = ""; break;
    case "cotguardar": {
      const r = cotUI.parsed, pv = document.getElementById("cotProv"), nombre = pv.value.trim(); if (!r || faltaEtapa2()) return;
      if (!nombre) { toast("Escriba el nombre del proveedor."); pv.focus(); return; }
      let cod = document.getElementById("cotCod").value.trim().toUpperCase();
      if (!cod) { let i = ADM.cotiz.length + 1; while (ADM.cotiz.some(c => c.codigo === "P" + n2(i))) i++; cod = "P" + n2(i); }
      const reemplaza = ADM.cotiz.some(c => c.codigo === cod);
      b.disabled = true;
      if (!(await guardarCotizacion({ codigo: cod, proveedor: nombre, archivo: cotUI.archivo, precios: r.precios }))) { b.disabled = false; return; }
      cotUI = { parsed: null, archivo: "" }; pintarCotizaciones(); toast(reemplaza ? "Cotización " + cod + " reemplazada." : "Cotización guardada como " + cod + "."); break;
    }
    case "cotver": { const c = ADM.cotiz.find(z => z.codigo === id); if (!c || c.oculta === !!b.dataset.off) return; if (!(await guardarEnBase(SB.from("cotizaciones").update({ oculta: !!b.dataset.off }).eq("periodo_id", PERIODO.id).eq("codigo", id)))) return; c.oculta = !!b.dataset.off; pintarCotizaciones(); const nb = [...app.querySelectorAll('[data-adm="cotver"]')].find(e => e.dataset.id === id && !!e.dataset.off === !!b.dataset.off); if (nb) nb.focus({ preventScroll: true }); break; }
    case "cotexacta": cotExacta = !cotExacta; pintarCotizaciones(); { const nb = app.querySelector('[data-adm="cotexacta"]'); if (nb) nb.focus({ preventScroll: true }); } break;
    case "cotquitar": {
      const c = ADM.cotiz.find(z => z.codigo === id); if (!c) return;
      abrirModal(`<h2>¿Eliminar la cotización ${esc(c.codigo)}?</h2><p>Se borran los precios de <b>${esc(c.proveedor)}</b> para todo el equipo de la oficina. Queda en el registro de cambios.</p>
        <button class="btn peligro grande ancho" type="button" data-adm="cotquitarok" data-id="${esc(c.codigo)}">Sí, eliminar</button><button class="btn sec ancho" type="button" data-acc="cerrar">No, volver</button>`); break;
    }
    case "cotquitarok":
      b.disabled = true;
      if (!(await guardarEnBase(SB.from("cotizaciones").delete().eq("periodo_id", PERIODO.id).eq("codigo", id)))) { b.disabled = false; return; }
      ADM.cotiz = ADM.cotiz.filter(c => c.codigo !== id); cerrarModal(); pintarCotizaciones(); toast("Cotización eliminada."); break;
  }
});

// =====================================================================
// Descargas: consolidado (Excel) y base de datos de productos (Excel, bajar y subir)
// =====================================================================
async function bajarArchivo(filename, data) {
  try {
    const dl = descargas;
    if (!dl) { toast("La descarga no está disponible en esta vista. Abra la página desde claude.ai."); return false; }
    await dl.save({ filename, data }); return true;
  } catch (e) { toast(e && e.code === "declined" ? "Descarga cancelada." : e && e.message === "jszip" ? "No se pudo cargar el generador de Excel. Revise la conexión y recargue." : "No se pudo descargar el archivo" + (e && e.code ? " (" + e.code + ")" : "") + "."); return false; }
}
function colLetra(i) { let s = ""; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
async function generarXlsxTabla(nombreHoja, heads, filas, anchos, congelarCols, opc) {
  opc = opc || {}; const chica = new Set(opc.chicas || []);
  if (!window.JSZip) throw new Error("jszip");
  const xe = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const cel = (r, c, v, est) => { const ref = colLetra(c) + r; return typeof v === "number" ? `<c r="${ref}" s="${est}"><v>${v}</v></c>` : `<c r="${ref}" s="${est}" t="inlineStr"><is><t xml:space="preserve">${xe(v == null ? "" : v)}</t></is></c>`; };
  const rows = [`<row r="1" ht="34" customHeight="1">${heads.map((h, i) => cel(1, i, h, chica.has(i) ? 12 : 2)).join("")}</row>`];
  filas.forEach((f, i) => rows.push(`<row r="${i + 2}">${f.map((v, c) => cel(i + 2, c, v, chica.has(c) ? 11 : typeof v === "number" ? 4 : 3)).join("")}</row>`));
  if (opc.pie) { let r = filas.length + 3; rows.push(`<row r="${r++}">${cel(r - 1, 0, opc.pie.titulo, 7)}</row>`); opc.pie.filas.forEach(f => rows.push(`<row r="${r++}">${f.map((v, c) => cel(r - 1, c, v, 3)).join("")}</row>`)); }
  const pane = congelarCols ? `<pane xSplit="${congelarCols}" ySplit="1" topLeftCell="${colLetra(congelarCols)}2" activePane="bottomRight" state="frozen"/>` : `<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>`;
  const hoja = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0" tabSelected="1">${pane}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="18"/><cols>${anchos.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>${rows.join("")}</sheetData><pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/></worksheet>`;
  return empaquetarXlsx(hoja, estilosXlsx(), nombreHoja);
}
const PIE_ED = eds => ({ titulo: "Referencias: código de edificio → dirección", filas: eds.slice().sort(porCodigo).map(e => [e.codigo, e.direccion]) });
async function descargarConsolidado() {
  const D = datosEdificios().sort(porCodigoD), filas = [];
  for (const cat of CATEGORIAS) for (const t of TARJETAS.filter(t => t.categoria === cat)) for (const o of t.opciones) {
    const por = D.map(x => x.cant[o.key] || 0), tot = por.reduce((a, b) => a + b, 0); if (!(tot > 0)) continue;
    filas.push([o.codigo, t.nombre, t.marca || "", o.etiqueta || (o.paq ? "Paquete" : ""), uTxt(o, 2), tot, Math.round(tot / MESES * 100) / 100, ...por.map(v => v || "")]);
  }
  const buf = await generarXlsxTabla("Consolidado", ["Código", "Artículo", "Marca", "Presentación / variante", "Unidad", "Total período", "Por mes", ...D.map(x => x.ed.codigo)], filas, [10, 38, 16, 22, 11, 13, 6, ...D.map(() => 7)], 2, { chicas: [6], pie: PIE_ED(D.map(x => x.ed)) });
  if (await bajarArchivo("Consolidado-Insumos-" + slug(PERIODO.nombre) + ".xlsx", buf)) toast("Consolidado descargado: " + filas.length + " renglones, " + D.length + " edificios.");
}
// --- base de datos de productos ---
const CAMPOS_CAT = [["codigo", "Código"], ["articulo", "Artículo"], ["marca", "Marca"], ["nombre", "Nombre al encargado"], ["categoria", "Categoría"], ["unidad", "Unidad de medida"], ["variante", "Variante"], ["presentacion", "Presentación"], ["activo", "Activo"], ["observacion", "Observación"]];
async function descargarCatalogo() {
  const filas = CATALOGO_TODO.map(a => CAMPOS_CAT.map(([k]) => k === "activo" ? (a.activo ? "Sí" : "No") : (a[k] || "")));
  const buf = await generarXlsxTabla("Catálogo", CAMPOS_CAT.map(c => c[1]), filas, [10, 30, 14, 34, 22, 18, 20, 16, 8, 44], 2);
  if (await bajarArchivo("Insumos-catalogo.xlsx", buf)) toast("Catálogo descargado: " + filas.length + " renglones.");
}
let catUI = { parsed: null };
function analizarCatalogo(filas) {
  const Nn = v => norm(String(v == null ? "" : v)).trim();
  const h = filas.findIndex(f => Object.values(f).some(v => Nn(v) === "codigo") && Object.values(f).some(v => Nn(v) === "articulo"));
  if (h < 0) throw new Error("No encuentro los títulos (Código, Artículo, Categoría, Unidad de medida…). ¿Es la planilla del catálogo?");
  const mapa = { codigo: "codigo", articulo: "articulo", marca: "marca", "nombre al encargado": "nombre", categoria: "categoria", "unidad de medida": "unidad", variante: "variante", presentacion: "presentacion", activo: "activo", observacion: "observacion" };
  const col = {}; for (const c of Object.keys(filas[h])) { const k = mapa[Nn(filas[h][c])]; if (k) col[k] = +c; }
  const existentes = new Map(CATALOGO_TODO.map(a => [a.codigo, a]));
  const nuevos = [], cambios = [], errores = [], vistos = new Set(); let iguales = 0;
  for (let i = h + 1; i < filas.length; i++) {
    const f = filas[i], g = k => col[k] == null || f[col[k]] == null ? "" : String(f[col[k]]).replace(/\s+/g, " ").trim();
    if (!Object.keys(f).length) continue;
    const r = { codigo: g("codigo"), articulo: g("articulo"), marca: g("marca"), nombre: g("nombre"), categoria: g("categoria"), unidad: g("unidad"), variante: g("variante"), presentacion: g("presentacion"), activo: !/^(no|false|0)$/i.test(g("activo")) , observacion: g("observacion") };
    if (!r.articulo || !r.categoria || !r.unidad) { errores.push("Fila " + (i + 1) + ": falta " + [!r.articulo && "artículo", !r.categoria && "categoría", !r.unidad && "unidad"].filter(Boolean).join(", ")); continue; }
    if (!r.nombre) r.nombre = r.articulo + (r.marca ? " " + r.marca : "");
    const ex = r.codigo && existentes.get(r.codigo);
    if (r.codigo) { if (vistos.has(r.codigo)) { errores.push("Fila " + (i + 1) + ": código repetido " + r.codigo); continue; } vistos.add(r.codigo); }
    if (!ex) { nuevos.push(r); continue; }
    const dif = CAMPOS_CAT.filter(([k]) => k !== "codigo" && (k === "activo" ? !!ex.activo !== r.activo : String(ex[k] || "").trim() !== r[k])).map(c => c[1]);
    if (dif.length) cambios.push({ r, dif, antes: ex }); else iguales++;
  }
  const desactivar = CATALOGO_TODO.filter(a => a.activo && !vistos.has(a.codigo));
  return { nuevos, cambios, iguales, errores, desactivar, total: nuevos.length + cambios.length + iguales };
}
function vistaPreviaCat(r, nombre) {
  const lista = a => a.slice(0, 8).map(esc).join("; ") + (a.length > 8 ? "; …" : "");
  return `<div class="caja2"><p><b>${esc(nombre)}</b>: ${r.total} renglones válidos</p>
    <p><b>${r.nuevos.length}</b> nuevos · <b>${r.cambios.length}</b> actualizados · <b>${r.iguales}</b> sin cambios · <b>${r.desactivar.length}</b> se desactivan</p>
    ${r.nuevos.length ? `<p>Nuevos: ${lista(r.nuevos.map(x => x.nombre))}</p>` : ""}
    ${r.cambios.length ? `<p>Actualizados: ${lista(r.cambios.map(x => x.r.codigo + " (" + x.dif.join(", ") + ")"))}</p>` : ""}
    ${r.desactivar.length ? `<p class="mal">Desactivar (no están en la planilla; el histórico se conserva): ${lista(r.desactivar.map(x => x.codigo + " " + x.nombre))}</p>` : ""}
    ${r.errores.length ? `<p class="mal">⚠ ${r.errores.length} filas con error (se ignoran): ${lista(r.errores)}</p>` : ""}
    <div class="herr"><button class="btn lleno chico" type="button" data-adm="catguardar"${r.total ? "" : " disabled"}>Aplicar cambios</button><button class="btn sec chico" type="button" data-adm="catdescartar">Cancelar</button></div></div>`;
}
async function procesarCatalogo(file) {
  const prev = document.getElementById("catPrev"); if (!prev || !file) return;
  prev.innerHTML = `<p class="ayuda">Leyendo «${esc(file.name)}»…</p>`; catUI = { parsed: null };
  try { const r = analizarCatalogo(await leerXlsx(file)); catUI.parsed = r; prev.innerHTML = vistaPreviaCat(r, file.name); }
  catch (e) { prev.innerHTML = `<div class="aviso chico" role="alert"><span class="ic">!</span><span>${esc(e.message || "No se pudo leer el archivo.")}</span></div>`; }
}
function pintarCatalogo() {
  app.className = "";
  const sec = (tit, desc, tipo, arch, prev, btn) => `<section class="paso"><h2>${tit}</h2><p>${desc}</p>${btn}<div class="campo2"><label for="${arch}">Subir planilla actualizada (.xlsx)</label><input id="${arch}" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></div><div id="${prev}"></div></section>`;
  app.innerHTML = `<div class="wrap of">
    <div class="cabof"><div><h1>Base de datos: productos, edificios y encargados</h1><p class="sub">Se baja a Excel, se corrige o amplía, se vuelve a subir y se ve una vista previa antes de aplicar. Siempre se busca por código: nada se borra, lo que falta queda inactivo y el histórico se conserva.</p></div></div>
    <div class="pasos">
      ${sec("Productos (catálogo)", `${CATALOGO.length} activos de ${CATALOGO_TODO.length} renglones. Código vacío = artículo nuevo.`, "cat", "catArch", "catPrev", '<button class="btn lleno chico" type="button" data-adm="expcat">Descargar catálogo (.xlsx)</button>')}
      ${sec("Edificios", `${EDIFICIOS.length} activos de ${edificiosEf().length}. Código de 3 dígitos, guardado como texto (079).`, "ed", "edArch", "edPrev", '<button class="btn lleno chico" type="button" data-adm="expad" data-t="ed">Descargar edificios (.xlsx)</button>')}
      ${sec("Encargados", `${personasEf().filter(p => p.activo).length} activos. Entre 1 y 3 por edificio (avisa, no bloquea). Persona nueva: requiere DNI; se le crea el usuario con clave = últimos 4 números del DNI.`, "per", "perArch", "perPrev", '<button class="btn lleno chico" type="button" data-adm="expad" data-t="per">Descargar encargados (.xlsx)</button>')}
    </div>
    <h2 class="subt">Usuarios y claves</h2>
    <p class="leyenda">Cada persona entra con su DNI. La clave inicial son los últimos 4 números del DNI; cada uno puede cambiarla desde la app. Para dar de alta, cambiar o dar de baja a alguien, use la planilla de encargados (Rol «Administración» para la oficina). Inactivo = no puede entrar.</p>
    <div class="tabla-scroll"><table><thead><tr><th>ID</th><th>Persona</th><th>Edificio</th><th>Rol</th><th>Estado</th><th>Clave</th></tr></thead><tbody>${personasBase().slice().sort((a, b) => Number(a.edificio) - Number(b.edificio) || a.apellido.localeCompare(b.apellido)).map(p => { const e = edificiosBase().find(z => z.codigo === p.edificio); return `<tr${p.activo ? "" : ' class="apagada"'}><td class="cod">${esc(p.id)}</td><td><b>${esc(p.apellido)}</b>${p.nombre ? ", " + esc(p.nombre) : ""}</td><td><span class="cod">${esc(p.edificio)}</span> ${e ? esc(e.direccion) : ""}</td><td>${esc(p.rol)}</td><td>${p.activo ? (p.conUsuario ? "Activo" : "Sin usuario") : "Inactivo"}</td><td>${p.activo && p.conUsuario ? `<button class="lnk" type="button" data-adm="clave" data-id="${esc(p.id)}">Restablecer clave</button>` : ""}</td></tr>`; }).join("")}</tbody></table></div>
    <h2 class="subt">Registro de cambios</h2>
    <p class="leyenda">Últimos 40 movimientos: quién hizo cada cosa y cuándo.</p>
    <div id="regBase"><p class="ayuda">Cargando…</p></div>
    </div>`;
  cargarRegistro("regBase", null, 40);
}
document.addEventListener("change", ev => { if (ev.target.id === "catArch") procesarCatalogo(ev.target.files[0]); });
document.addEventListener("click", async ev => {
  const b = ev.target.closest("[data-adm]"); if (!b) return;
  switch (b.dataset.adm) {
    case "expcons": try { await descargarConsolidado(); } catch (e) { toast("No se pudo generar el Excel."); } break;
    case "expcat": try { await descargarCatalogo(); } catch (e) { toast("No se pudo generar el Excel."); } break;
    case "catdescartar": catUI = { parsed: null }; document.getElementById("catPrev").innerHTML = ""; document.getElementById("catArch").value = ""; break;
    case "catguardar": {
      const r = catUI.parsed; if (!r) return;
      const campos = x => ({ articulo: x.articulo, marca: x.marca || "", nombre: x.nombre, categoria: x.categoria, unidad: x.unidad, variante: x.variante || "", presentacion: x.presentacion || "", activo: !!x.activo, observacion: x.observacion || "" });
      const filas = [];
      r.cambios.forEach(c => filas.push(Object.assign({ codigo: c.r.codigo }, campos(c.r))));
      r.desactivar.forEach(a => filas.push(Object.assign({ codigo: a.codigo }, campos(a), { activo: false })));
      let sig = Math.max(0, ...CATALOGO_TODO.map(a => parseInt(String(a.codigo).replace(/\D/g, ""), 10) || 0));
      r.nuevos.forEach(n => filas.push(Object.assign({ codigo: n.codigo || "E" + String(++sig).padStart(3, "0") }, campos(n))));
      b.disabled = true;
      const { error } = filas.length ? await SB.from("articulos").upsert(filas) : { error: null };
      if (error) { b.disabled = false; toast("No se pudo guardar: " + error.message); return; }
      await SB.rpc("registrar", { p_accion: "planilla_catalogo", p_detalle: { nuevos: r.nuevos.length, cambios: r.cambios.length, desactivados: r.desactivar.length } });
      await recargarTodo();
      catUI = { parsed: null }; pintarCatalogo(); toast("Catálogo actualizado: " + r.nuevos.length + " nuevos, " + r.cambios.length + " actualizados, " + r.desactivar.length + " desactivados."); break;
    }
  }
});

// Vuelve a leer todo de la base (después de aplicar una planilla).
async function recargarTodo() {
  try { await recargarDatos(); } catch (e) { toast("Guardado, pero no se pudo volver a leer la base. Recargue la página."); return; }
  CATALOGO_BASE = (window.ARTICULOS_DB || []).slice(); reconstruirCatalogo(); reconstruirPadron(); cargarAdm(window.ETAPA2_DB);
}
document.addEventListener("click", async ev => {
  const b = ev.target.closest("[data-adm]"); if (!b) return;
  if (b.dataset.adm === "refrescar") { b.disabled = true; await refrescarPedidos(); vista(); toast("Tablero actualizado."); }
  if (b.dataset.adm === "clave") {
    const p = personasBase().find(x => x.id === b.dataset.id); if (!p) return;
    abrirModal(`<h2>Restablecer clave · ${esc(p.apellido)}, ${esc(p.nombre)}</h2><p>La clave vuelve a ser los <b>últimos 4 números de su DNI</b>. Queda en el registro de cambios.</p><button class="btn lleno grande ancho" type="button" data-adm="claveOk" data-id="${esc(p.id)}">Sí, restablecer</button><button class="btn sec ancho" type="button" data-acc="cerrar">Cancelar</button>`);
  }
  if (b.dataset.adm === "claveOk") {
    b.disabled = true;
    const { error } = await SB.rpc("admin_restablecer_clave", { p_persona: b.dataset.id });
    cerrarModal(); toast(error ? "No se pudo restablecer: " + error.message : "Clave restablecida: los últimos 4 números del DNI.");
    cargarRegistro("regBase", null, 40);
  }
});

// --- padrón: edificios y encargados (misma mecánica: bajar, subir, vista previa, aplicar) ---
const normCod = v => { const t = String(v == null ? "" : v).trim(); return /^\d+$/.test(t) && t.length < 3 ? t.padStart(3, "0") : t; };
const CAMPOS_ED = [["codigo", "Código"], ["direccion", "Dirección"], ["telefono", "Teléfono"], ["activo", "Activo"]];
const CAMPOS_PER = [["id", "ID"], ["dni", "DNI"], ["apellido", "Apellido"], ["nombre", "Nombre"], ["edificio", "Código edificio"], ["telefono", "Teléfono"], ["rol", "Rol"], ["activo", "Activo"]];
const siNo = b => b ? "Sí" : "No", esSi = v => !/^(no|false|0)$/i.test(String(v == null ? "" : v).trim());
function edificiosEf() { return edificiosBase(); }
function personasEf() { return personasBase(); }
async function descargarPadron(tipo) {
  if (tipo === "ed") {
    const buf = await generarXlsxTabla("Edificios", CAMPOS_ED.map(c => c[1]), edificiosEf().map(e => [e.codigo, e.direccion, e.telefono || "", siNo(e.activo)]), [10, 30, 16, 8], 1);
    if (await bajarArchivo("Insumos-edificios.xlsx", buf)) toast("Edificios descargados: " + edificiosEf().length + ".");
  } else {
    const buf = await generarXlsxTabla("Encargados", CAMPOS_PER.map(c => c[1]), personasEf().map(p => [p.id, p.dni || "", p.apellido, p.nombre, p.edificio, p.telefono || "", p.rol || "Encargado", siNo(p.activo)]), [8, 12, 22, 24, 14, 16, 12, 8], 3, { pie: PIE_ED(edificiosEf().map(e => ({ codigo: e.codigo, direccion: e.direccion }))) });
    if (await bajarArchivo("Insumos-encargados.xlsx", buf)) toast("Encargados descargados: " + personasEf().length + ". Contiene DNI y teléfonos: no lo comparta.");
  }
}
function leerTabla(filas, mapa, req) {
  const Nn = v => norm(String(v == null ? "" : v)).trim();
  const h = filas.findIndex(f => { const t = Object.values(f).map(Nn); return req.every(k => t.includes(k)); });
  if (h < 0) throw new Error("No encuentro los títulos (" + req.join(", ") + "). ¿Es la planilla correcta?");
  const col = {}; for (const c of Object.keys(filas[h])) { const k = mapa[Nn(filas[h][c])]; if (k) col[k] = +c; }
  const rows = [];
  for (let i = h + 1; i < filas.length; i++) { if (!Object.keys(filas[i]).length) continue; if (/^referencias/i.test(String(filas[i][0] || ""))) break; const r = { _fila: i + 1 }; for (const k of Object.keys(col)) r[k] = filas[i][col[k]] == null ? "" : String(filas[i][col[k]]).replace(/\s+/g, " ").trim(); rows.push(r); }
  return rows;
}
function analizarEdificios(filas) {
  const rows = leerTabla(filas, { codigo: "codigo", direccion: "direccion", telefono: "telefono", activo: "activo" }, ["codigo", "direccion"]);
  const actual = edificiosEf(), mapa = new Map(actual.map(e => [e.codigo, e]));
  const nuevos = [], cambios = [], errores = [], vistos = new Set(); let iguales = 0; const nuevaLista = actual.map(e => Object.assign({}, e));
  for (const r of rows) {
    const cod = normCod(r.codigo), act = esSi(r.activo);
    if (!cod || !r.direccion) { errores.push("Fila " + r._fila + ": falta " + (!cod ? "código" : "dirección")); continue; }
    if (vistos.has(cod)) { errores.push("Fila " + r._fila + ": código repetido " + cod); continue; } vistos.add(cod);
    if (cod === YO.edificio && !act) { errores.push("El edificio " + cod + " es el de su propio usuario: no se puede desactivar desde acá"); vistos.delete(cod); continue; }
    const ex = mapa.get(cod), nuevo = { codigo: cod, direccion: r.direccion, telefono: r.telefono || "", activo: act };
    if (!ex) { nuevos.push(cod + " " + r.direccion); nuevaLista.push(nuevo); continue; }
    const dif = []; if (ex.direccion !== nuevo.direccion) dif.push("Dirección"); if ((ex.telefono || "") !== nuevo.telefono) dif.push("Teléfono"); if (ex.activo !== act) dif.push("Activo");
    if (dif.length) { cambios.push(cod + " (" + dif.join(", ") + ")"); Object.assign(nuevaLista.find(e => e.codigo === cod), nuevo); } else iguales++;
  }
  const desactivar = actual.filter(e => e.activo && !vistos.has(e.codigo));
  if (desactivar.some(e => e.codigo === YO.edificio)) errores.push("Falta el edificio " + YO.edificio + " (el de su propio usuario): no se aplica");
  desactivar.forEach(e => { nuevaLista.find(x => x.codigo === e.codigo).activo = false; });
  return { nuevos, cambios, iguales, errores, desactivar: desactivar.map(e => e.codigo + " " + e.direccion), avisos: [], lista: nuevaLista, total: nuevos.length + cambios.length + iguales, bloquea: desactivar.some(e => e.codigo === YO.edificio) };
}
function analizarPersonas(filas) {
  const rows = leerTabla(filas, { id: "id", dni: "dni", apellido: "apellido", nombre: "nombre", "codigo edificio": "edificio", telefono: "telefono", rol: "rol", activo: "activo" }, ["apellido", "nombre", "codigo edificio"]);
  const actual = personasEf(), edOk = new Set(edificiosEf().filter(e => e.activo).map(e => e.codigo));
  const nuevaLista = actual.map(p => Object.assign({}, p)), nuevos = [], cambios = [], errores = [], avisos = [], vistos = new Set(), dnis = new Set(); let iguales = 0;
  let sig = Math.max(0, ...actual.map(p => parseInt(String(p.id).replace(/\D/g, ""), 10) || 0));
  for (const r of rows) {
    const dni = r.dni.replace(/\D/g, ""), ed = normCod(r.edificio), act = esSi(r.activo), etq = "Fila " + r._fila;
    if (!r.apellido || !r.nombre || !ed) { errores.push(etq + ": falta " + [!r.apellido && "apellido", !r.nombre && "nombre", !ed && "código de edificio"].filter(Boolean).join(", ")); continue; }
    if (!edOk.has(ed)) { errores.push(etq + ": el edificio " + ed + " no existe o está inactivo"); continue; }
    let ex = (r.id && nuevaLista.find(p => p.id === r.id)) || (dni && nuevaLista.find(p => p.dni && p.dni === dni));
    if (!ex && !/^\d{7,9}$/.test(dni)) { errores.push(etq + ": persona nueva sin DNI válido (7 a 9 números)"); continue; }
    const fd = dni || (ex && ex.dni) || ""; if (fd) { if (dnis.has(fd)) { errores.push(etq + ": DNI repetido " + fd); continue; } dnis.add(fd); }
    const tel = r.telefono; if (tel && tel.replace(/\D/g, "").length < 10) avisos.push(etq + ": teléfono «" + tel + "» incompleto");
    const nuevo = { dni: fd, apellido: r.apellido, nombre: r.nombre, edificio: ed, telefono: tel, rol: r.rol || "Encargado", activo: act };
    if (!ex) { const id = "U" + String(++sig).padStart(3, "0"); nuevaLista.push(Object.assign({ id }, nuevo)); vistos.add(id); nuevos.push(r.apellido + ", " + r.nombre + " → " + ed); continue; }
    vistos.add(ex.id);
    const dif = CAMPOS_PER.filter(([k]) => k !== "id" && String(ex[k] == null ? "" : ex[k]) !== String(nuevo[k])).map(c => c[1]);
    if (dif.length) { cambios.push(ex.id + " " + ex.apellido + " (" + dif.join(", ") + ")"); Object.assign(ex, nuevo); } else iguales++;
  }
  const desactivar = actual.filter(p => p.activo && !vistos.has(p.id)); desactivar.forEach(p => { nuevaLista.find(x => x.id === p.id).activo = false; });
  const eds = edificiosEf().filter(e => e.activo);
  eds.forEach(e => { const n = nuevaLista.filter(p => p.activo && p.edificio === e.codigo).length; if (n > 3) avisos.push("Edificio " + e.codigo + ": " + n + " encargados (el tope es 3; avisa pero no bloquea)"); if (n === 0) avisos.push("Edificio " + e.codigo + ": quedaría sin encargados (el mínimo es 1)"); });
  return { nuevos, cambios, iguales, errores, avisos, desactivar: desactivar.map(p => p.id + " " + p.apellido), lista: nuevaLista, total: nuevos.length + cambios.length + iguales };
}
const PAD = { ed: { parsed: null, prev: "edPrev", arch: "edArch", fn: analizarEdificios }, per: { parsed: null, prev: "perPrev", arch: "perArch", fn: analizarPersonas } };
function vistaPreviaPadron(t, r, nombre) {
  const lista = a => a.slice(0, 8).map(esc).join("; ") + (a.length > 8 ? "; …" : "");
  return `<div class="caja2"><p><b>${esc(nombre)}</b>: ${r.total} filas válidas</p>
    <p><b>${r.nuevos.length}</b> nuevos · <b>${r.cambios.length}</b> actualizados · <b>${r.iguales}</b> sin cambios · <b>${r.desactivar.length}</b> se desactivan</p>
    ${r.nuevos.length ? `<p>Nuevos: ${lista(r.nuevos)}</p>` : ""}${r.cambios.length ? `<p>Actualizados: ${lista(r.cambios)}</p>` : ""}
    ${r.desactivar.length ? `<p class="mal">Desactivar (no están en la planilla; el histórico se conserva): ${lista(r.desactivar)}</p>` : ""}
    ${r.avisos.length ? `<p class="mal">⚠ Avisos: ${lista(r.avisos)}</p>` : ""}
    ${r.errores.length ? `<p class="mal">⚠ ${r.errores.length} errores (esas filas se ignoran): ${lista(r.errores)}</p>` : ""}
    <div class="herr"><button class="btn lleno chico" type="button" data-adm="padguardar" data-t="${t}"${r.total && !r.bloquea ? "" : " disabled"}>Aplicar cambios</button><button class="btn sec chico" type="button" data-adm="paddescartar" data-t="${t}">Cancelar</button></div></div>`;
}
async function procesarPadron(t, file) {
  const c = PAD[t], prev = document.getElementById(c.prev); if (!prev || !file) return;
  prev.innerHTML = `<p class="ayuda">Leyendo «${esc(file.name)}»…</p>`; c.parsed = null;
  try { const r = c.fn(await leerXlsx(file)); c.parsed = r; prev.innerHTML = vistaPreviaPadron(t, r, file.name); }
  catch (e) { prev.innerHTML = `<div class="aviso chico" role="alert"><span class="ic">!</span><span>${esc(e.message || "No se pudo leer el archivo.")}</span></div>`; }
}
document.addEventListener("change", ev => { if (ev.target.id === "edArch") procesarPadron("ed", ev.target.files[0]); else if (ev.target.id === "perArch") procesarPadron("per", ev.target.files[0]); });
document.addEventListener("click", async ev => {
  const b = ev.target.closest("[data-adm]"); if (!b) return; const t = b.dataset.t;
  switch (b.dataset.adm) {
    case "expad": try { await descargarPadron(t); } catch (e) { toast("No se pudo generar el Excel."); } break;
    case "paddescartar": PAD[t].parsed = null; document.getElementById(PAD[t].prev).innerHTML = ""; document.getElementById(PAD[t].arch).value = ""; break;
    case "padguardar": {
      const r = PAD[t].parsed; if (!r || r.bloquea) return;
      b.disabled = true;
      let error = null;
      if (t === "ed") {
        const antes = new Map(edificiosBase().map(e => [e.codigo, e]));
        const filas = r.lista.filter(e => { const a = antes.get(e.codigo); return !a || a.direccion !== e.direccion || (a.telefono || "") !== (e.telefono || "") || a.activo !== e.activo; }).map(e => ({ codigo: e.codigo, direccion: e.direccion, telefono: e.telefono || "", activo: e.activo }));
        if (filas.length) ({ error } = await SB.from("edificios").upsert(filas));
      } else {
        const antes = new Map(personasBase().map(p => [p.id, p]));
        const filas = r.lista.filter(p => { const a = antes.get(p.id); return !a || ["dni", "apellido", "nombre", "edificio", "telefono", "rol", "activo"].some(k => String(a[k]) !== String(p[k])); })
          .map(p => ({ id: antes.has(p.id) ? p.id : "", dni: p.dni, apellido: p.apellido, nombre: p.nombre, edificio: p.edificio, telefono: p.telefono || "", rol: /admin/i.test(p.rol) ? "admin" : "encargado", activo: p.activo }));
        if (filas.length) ({ error } = await SB.rpc("admin_guardar_personas", { lista: filas }));
      }
      if (error) { b.disabled = false; toast("No se pudo guardar: " + error.message); return; }
      await SB.rpc("registrar", { p_accion: t === "ed" ? "planilla_edificios" : "planilla_personas", p_detalle: { nuevos: r.nuevos.length, cambios: r.cambios.length, desactivados: r.desactivar.length } });
      await recargarTodo(); PAD[t].parsed = null; pintarCatalogo();
      toast((t === "ed" ? "Edificios" : "Encargados") + " actualizados: " + r.nuevos.length + " nuevos, " + r.cambios.length + " actualizados, " + r.desactivar.length + " desactivados."); break;
    }
  }
});

// =====================================================================
// Administración: cambiar el estado de un edificio y cargar su pedido en su nombre
// =====================================================================
const EXPLICA_ST = {
  sin_iniciar: "El edificio todavía no empezó a cargar su pedido.",
  en_edicion: "Se está cargando y se puede cambiar. Sirve para reabrir un pedido confirmado o ya revisado.",
  confirmado: "El pedido quedó firme (lo confirmó el encargado, o la Administración en su nombre).",
  revisado: "La Administración lo controló y, si hizo falta, ajustó cantidades. Queda listo para el cierre del período.",
  sin_pedido: "El edificio no necesita insumos en este período (cuenta como cero, no como silencio)."
};
let estUI = { cod: null };
function modalEstado(cod) {
  const x = datosEdificios().find(z => z.ed.codigo === cod); if (!x) return; estUI.cod = cod;
  const vacio = !Object.keys(x.cant).length;
  abrirModal(`<h2>Cambiar el estado · ${esc(x.ed.codigo)} ${esc(x.ed.direccion)}</h2>
    <p class="ayuda">Estado actual: <span class="pill st-${x.st}"><span class="pt"></span>${ESTADOS[x.st]}</span>. El cambio es de la Administración, queda registrado con su motivo y no necesita al encargado.</p>
    <div class="opcest" role="radiogroup" aria-label="Nuevo estado">${Object.keys(ESTADOS).map(k => `<label class="orad"><input type="radio" name="nuevoSt" value="${k}"${k === x.st ? " checked" : ""}><span><span class="pill st-${k}"><span class="pt"></span>${ESTADOS[k]}</span><small>${EXPLICA_ST[k]}</small></span></label>`).join("")}</div>
    ${vacio ? `<div class="aviso chico"><span class="ic">!</span><span>Este edificio no tiene cantidades cargadas. Si lo confirma, use «Cargar pedido» para completar lo que necesita.</span></div>` : ""}
    ${x.especiales.length ? `<label class="chk"><input type="checkbox" id="estEsp" checked> Si pasa a «Sin pedido», borrar también ${x.especiales.length === 1 ? "el pedido especial" : "los " + x.especiales.length + " pedidos especiales"} (${x.especiales.map(z => esc(z.nombre)).join(", ")})</label>` : ""}
    <div class="campo2"><label for="estMot">Motivo (obligatorio)</label><input id="estMot" type="text" placeholder="Ej.: licencia médica del encargado; se pidió por teléfono"></div>
    <p class="ayuda" id="estErr" hidden></p>
    <button class="btn lleno grande ancho" type="button" data-adm="estok">Guardar el cambio</button>
    <button class="btn sec ancho" type="button" data-acc="cerrar">Cancelar</button>`);
}
function modalCarga(cod) {
  const x = datosEdificios().find(z => z.ed.codigo === cod); if (!x) return; estUI.cod = cod;
  const base = x.cant;
  abrirModal(`<h2>Cargar pedido · ${esc(x.ed.codigo)} ${esc(x.ed.direccion)}</h2>
    <p class="ayuda">La Administración carga o corrige las cantidades en nombre del edificio (por ejemplo, si el encargado está de licencia). Reemplaza lo que había.</p>
    <input id="cgBus" type="search" placeholder="Buscar artículo" aria-label="Buscar artículo" class="cgbus">
    <div class="cglista" id="cgLista">${OPCIONES.map(o => `<label class="cgfila" data-n="${esc(norm(o.tarjeta.nombre + " " + (o.etiqueta || "")))}"><span>${esc(o.tarjeta.nombre)}${o.etiqueta ? " · " + esc(o.etiqueta) : ""} <span class="cod">${esc(o.codigo)}</span></span><span class="cgq"><input type="text" inputmode="numeric" data-q="${esc(o.key)}" value="${base[o.key] || ""}" placeholder="0" aria-label="Cantidad ${esc(o.tarjeta.nombre)}"> <small>${esc(uCorta(uTxt(o, 2)))}</small></span></label>`).join("")}</div>
    <div class="campo2"><label for="cgSt">Estado del pedido al guardar</label><select id="cgSt">${["confirmado", "revisado", "en_edicion"].map(k => `<option value="${k}"${k === "confirmado" ? " selected" : ""}>${ESTADOS[k]}</option>`).join("")}</select></div>
    <div class="campo2"><label for="cgMot">Motivo (obligatorio)</label><input id="cgMot" type="text" placeholder="Ej.: pedido tomado por teléfono, el encargado está de vacaciones"></div>
    <p class="ayuda" id="cgErr" hidden></p>
    <button class="btn lleno grande ancho" type="button" data-adm="cargaok">Guardar pedido</button>
    <button class="btn sec ancho" type="button" data-acc="cerrar">Cancelar</button>`);
  document.getElementById("cgBus").focus();
}
document.addEventListener("input", ev => {
  if (ev.target.id === "cgBus") { const q = norm(ev.target.value).trim(); document.querySelectorAll("#cgLista .cgfila").forEach(f => f.hidden = !!q && !f.dataset.n.includes(q)); }
  else if (ev.target.dataset && ev.target.dataset.q) ev.target.value = ev.target.value.replace(/\D/g, "").slice(0, 5);
});
// Borrar pedidos especiales (Administración): se quitan del pedido del edificio y se olvida la decisión tomada.
// Si se había incorporado al catálogo, el artículo queda en el catálogo (la decisión de sumarlo no depende de este pedido).
async function olvidarEspeciales(lista, mot) {
  for (const z of lista) {
    if (window.ETAPA2_DB && ADM.dec[z.id]) await decidirEsp(z.id, null);
    SB.rpc("registrar", { p_accion: "especial_borrado", p_clave: z.id.split("|")[0], p_motivo: mot, p_detalle: { nombre: z.nombre, cantidad: z.cantidad } }).then(() => {}, () => {});
  }
}
document.addEventListener("click", async ev => {
  const b = ev.target.closest("[data-adm]"); if (!b) return;
  if (b.dataset.adm === "espborrar") {
    const z = buscarEsp(b.dataset.id); if (!z) return;
    abrirModal(`<h2>¿Borrar «${esc(z.s.nombre)}»?</h2>
      <p>Se quita del pedido de <b>${esc(z.x.ed.codigo)} ${esc(z.x.ed.direccion)}</b> (${fmt.format(z.s.cantidad)} pedidos${z.s.motivo ? ", motivo: «" + esc(z.s.motivo) + "»" : ""}). Deja de aparecer en el consolidado y en las cotizaciones.</p>
      ${z.s.dec && z.s.dec.perm ? `<p class="ayuda">El artículo ${esc(z.s.dec.codigo)} que se incorporó al catálogo <b>queda en el catálogo</b>.</p>` : ""}
      <div class="campo2"><label for="ebMot">Motivo (queda en el registro)</label><input id="ebMot" type="text" autocomplete="off" placeholder="Ej.: el edificio no lo necesita; pedido duplicado"></div>
      <p class="ayuda" id="ebErr" hidden></p>
      <button class="btn peligro grande ancho" type="button" data-adm="espborrarok" data-id="${esc(z.s.id)}">Sí, borrar</button>
      <button class="btn sec ancho" type="button" data-acc="cerrar">No, volver</button>`);
    document.getElementById("ebMot").focus();
  }
  if (b.dataset.adm === "espborrarok") {
    const z = buscarEsp(b.dataset.id); if (!z) { cerrarModal(); return; }
    const mot = document.getElementById("ebMot").value.trim(), err = document.getElementById("ebErr");
    if (!mot) { err.hidden = false; err.textContent = "Escriba el motivo."; document.getElementById("ebMot").focus(); return; }
    const cod = z.x.ed.codigo, actuales = (cod === YO.edificio ? E.especiales : (PEDIDOS_DB[cod] || {}).especiales) || [];
    const quedan = actuales.filter((e, i) => i !== z.s.n - 1);
    b.disabled = true;
    if (!(await guardarPedidoAdm(cod, { especiales: quedan, motivo_adm: mot }))) { b.disabled = false; return; }
    await olvidarEspeciales([z.s], mot);
    cerrarModal(); repintar(); toast("Pedido especial borrado.");
  }
});
// Blanquear el pedido de un edificio (Administración): vuelve a cero y a «Sin iniciar». Doble control: casilla + motivo.
document.addEventListener("click", async ev => {
  const b = ev.target.closest("[data-adm]"); if (!b) return;
  if (b.dataset.adm === "blqabrir") {
    const x = datosEdificios().find(z => z.ed.codigo === b.dataset.id); if (!x) return;
    const ren = Object.keys(x.cant).length, ne = x.especiales.length;
    abrirModal(`<h2>Blanquear el pedido · ${esc(x.ed.codigo)} ${esc(x.ed.direccion)}</h2>
      <p>El pedido vuelve a cero: se borran <b>${ren} ${ren === 1 ? "artículo" : "artículos"}</b>${ne ? ` y <b>${ne} ${ne === 1 ? "pedido especial" : "pedidos especiales"}</b> (${x.especiales.map(z => esc(z.nombre)).join(", ")})` : ""}, y el estado pasa de <span class="pill st-${x.st}"><span class="pt"></span>${ESTADOS[x.st]}</span> a <span class="pill st-sin_iniciar"><span class="pt"></span>Sin iniciar</span>.</p>
      <p class="ayuda">${PERIODO_ABIERTO ? "El encargado puede volver a cargarlo mientras el período esté abierto." : "El período no está abierto: el encargado no puede volver a cargarlo (la Administración sí, con «Cargar pedido»)."} Las observaciones no se borran.</p>
      <label class="chk"><input type="checkbox" id="blqSi"> Entiendo que se borra todo el pedido de este edificio y que no se puede deshacer.</label>
      <div class="campo2"><label for="blqMot">Motivo (queda en el registro)</label><input id="blqMot" type="text" autocomplete="off" placeholder="Ej.: el encargado cargó todo mal y lo rehace"></div>
      <p class="ayuda" id="blqErr" hidden></p>
      <button class="btn sec grande ancho" type="button" data-acc="cerrar">No, dejar como está</button>
      <button class="btn peligro ancho" type="button" data-adm="blqok" data-id="${esc(x.ed.codigo)}" disabled>Sí, blanquear el pedido</button>`);
  }
  if (b.dataset.adm === "blqok") {
    const cod = b.dataset.id, x = datosEdificios().find(z => z.ed.codigo === cod); if (!x) return;
    const mot = document.getElementById("blqMot").value.trim(), err = document.getElementById("blqErr");
    if (!document.getElementById("blqSi").checked) { err.hidden = false; err.textContent = "Marque la casilla para confirmar."; return; }
    if (!mot) { err.hidden = false; err.textContent = "Escriba el motivo."; document.getElementById("blqMot").focus(); return; }
    b.disabled = true;
    if (!(await guardarPedidoAdm(cod, { estado: "sin_iniciar", cant: {}, especiales: [], motivo_adm: mot }))) { b.disabled = false; return; }
    if (x.especiales.length) await olvidarEspeciales(x.especiales, mot);
    abiertos.delete(cod); cerrarModal(); vista(); toast("Pedido de " + cod + " blanqueado: quedó en cero y «Sin iniciar».");
  }
});
document.addEventListener("change", ev => { if (ev.target.id === "blqSi") { const k = document.querySelector('[data-adm="blqok"]'); if (k) k.disabled = !ev.target.checked; } });
// Guarda en la base un cambio de la Administración sobre el pedido de un edificio (queda en el registro con su motivo).
async function guardarPedidoAdm(cod, cambios) {
  const fila = Object.assign({ periodo_id: PERIODO.id, edificio: cod }, cambios);
  const { data, error } = await SB.from("pedidos").upsert(fila).select().maybeSingle();
  if (error) { toast("No se pudo guardar: " + (error.message || "revise la conexión") + "."); return false; }
  PEDIDOS_DB[cod] = data;
  if (cod === YO.edificio) { const ay = E.ayuda; E = eDesdeDb(data); E.ayuda = ay; guardarLocal(); }
  return true;
}
document.addEventListener("click", ev => {
  const b = ev.target.closest("[data-adm]"); if (!b) return;
  const a = b.dataset.adm, cod = estUI.cod;
  if (a === "estabrir") return modalEstado(b.dataset.id);
  if (a === "cargaabrir") return modalCarga(b.dataset.id);
  if (a === "estok") {
    const st = (document.querySelector('input[name="nuevoSt"]:checked') || {}).value, mot = document.getElementById("estMot").value.trim(), err = document.getElementById("estErr");
    if (!mot) { err.hidden = false; err.textContent = "Escriba el motivo del cambio."; document.getElementById("estMot").focus(); return; }
    const x = datosEdificios().find(z => z.ed.codigo === cod);
    if (st === x.st) { cerrarModal(); toast("Sin cambios."); return; }
    const chk = document.getElementById("estEsp"), borraEsp = st === "sin_pedido" && chk && chk.checked && x.especiales.length;
    b.disabled = true;
    guardarPedidoAdm(cod, borraEsp ? { estado: st, especiales: [], motivo_adm: mot } : { estado: st, motivo_adm: mot }).then(async ok => {
      if (!ok) { b.disabled = false; return; }
      if (borraEsp) await olvidarEspeciales(x.especiales, mot);
      cerrarModal(); vista(); toast("Estado cambiado a «" + ESTADOS[st] + "»" + (borraEsp ? " y se borraron los pedidos especiales." : "."));
    });
    return;
  }
  if (a === "cargaok") {
    const mot = document.getElementById("cgMot").value.trim(), err = document.getElementById("cgErr");
    if (!mot) { err.hidden = false; err.textContent = "Escriba el motivo (por ejemplo, quién lo pidió y por qué)."; document.getElementById("cgMot").focus(); return; }
    const cant = {}; document.querySelectorAll("#cgLista input[data-q]").forEach(i => { const v = parseInt(i.value, 10); if (v > 0) cant[i.dataset.q] = v; });
    const st = document.getElementById("cgSt").value;
    b.disabled = true;
    guardarPedidoAdm(cod, { estado: st, cant, motivo_adm: mot }).then(ok => { if (!ok) { b.disabled = false; return; } cerrarModal(); abiertos.add(cod); pintarTablero(); toast("Pedido guardado: " + Object.keys(cant).length + " renglones, estado «" + ESTADOS[st] + "»."); });
    return;
  }
});
const ACCIONES = { pedido_estado: "Cambio de estado", pedido_administracion: "Cambio de la Administración", clave_restablecida: "Clave restablecida", clave_cambiada: "Cambió su clave", planilla_catalogo: "Planilla de productos", planilla_edificios: "Planilla de edificios", planilla_personas: "Planilla de encargados", efectuado_deshecho: "Pedido EFECTUADO deshecho", especial_borrado: "Pedido especial borrado", periodo_reabierto: "Período reabierto", periodo_cerrado: "Período cerrado", periodo_nuevo: "Período nuevo", insert: "Alta", update: "Cambio", delete: "Baja" };
const TABLAS = { edificios: "Edificio", articulos: "Producto", personas: "Persona", periodos: "Período", pedidos: "Pedido", especiales_dec: "Pedido especial", cotizaciones: "Cotización", efectuados: "Pedido EFECTUADO" };
function textoRegistro(l) {
  const d = l.detalle || {};
  if (l.accion === "pedido_estado" || l.accion === "pedido_administracion") return (d.estado_antes ? ESTADOS[d.estado_antes] + " → " : "") + (ESTADOS[d.estado] || d.estado || "") + (d.renglones != null ? " · " + d.renglones + " renglones" : "");
  if (l.tabla === "especiales_dec" && l.accion !== "delete") return d.res ? (d.res === "no" ? "Rechazado" : d.perm ? "Aprobado · al catálogo " + (d.codigo || "") : "Aprobado · solo esta vez") : Object.keys(d).join(", ");
  if (l.accion === "especial_borrado") return (d.nombre || "") + (d.cantidad != null ? " × " + d.cantidad : "");
  if (l.tabla === "cotizaciones" && l.accion === "insert") return d.proveedor || "";
  if (l.tabla === "efectuados" && l.accion === "insert") return d.edificios + " edificios · " + d.renglones + " artículos";
  if (l.accion === "update") return Object.keys(d).join(", ");
  if (l.accion.startsWith("planilla_")) return ["nuevos", "cambios", "desactivados"].filter(k => d[k]).map(k => d[k] + " " + k).join(", ") || "sin cambios";
  return "";
}
function tablaRegistro(filas) {
  return `<div class="tabla-scroll"><table><thead><tr><th>Cuándo</th><th>Quién</th><th>Qué</th><th>Sobre</th><th>Detalle</th><th>Motivo</th></tr></thead><tbody>${filas.map(l => { const c = new Date(l.cuando), e = l.tabla === "pedidos" || l.accion.startsWith("pedido_") ? EDIFICIOS.find(z => z.codigo === l.clave) : null; return `<tr><td class="num">${fecha(c)} ${hora(c)}</td><td>${esc(l.quien || "—")}</td><td>${esc(ACCIONES[l.accion] || l.accion)}${l.tabla && TABLAS[l.tabla] && !l.accion.startsWith("pedido_") ? " · " + esc(TABLAS[l.tabla]) : ""}</td><td><span class="cod">${esc(l.clave || "")}</span>${e ? " " + esc(e.direccion) : ""}</td><td>${esc(textoRegistro(l))}</td><td>${esc(l.motivo || "")}</td></tr>`; }).join("")}</tbody></table></div>`;
}
async function cargarRegistro(destino, filtro, n) {
  const el = document.getElementById(destino); if (!el) return;
  let q = SB.from("registro").select("*").order("id", { ascending: false }).limit(n || 15);
  if (filtro) q = q.in("accion", filtro);
  const { data, error } = await q;
  if (!document.getElementById(destino)) return;
  el.innerHTML = error ? `<p class="ayuda">No se pudo leer el registro.</p>` : data.length ? tablaRegistro(data) : `<p class="ayuda">Todavía no hay cambios registrados.</p>`;
}
function registroTablero() {
  setTimeout(() => cargarRegistro("regTablero", ["pedido_estado", "pedido_administracion"], 15), 0);
  return `<h2 class="subt">Movimientos de los pedidos</h2><div id="regTablero"><p class="ayuda">Cargando…</p></div>`;
}

// ---------- Períodos: cerrar, reabrir y crear uno nuevo (Administración) ----------
const MES_L = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const isoDia = d => d.getFullYear() + "-" + n2(d.getMonth() + 1) + "-" + n2(d.getDate());
const may1 = t => t.charAt(0).toUpperCase() + t.slice(1);
function nombrePeriodo(a, c) {
  const n = (c.getFullYear() - a.getFullYear()) * 12 + c.getMonth() - a.getMonth();
  if (n <= 0) return may1(MES_L[a.getMonth()]) + " " + a.getFullYear();
  const une = n === 1 ? " y " : " a ";
  if (a.getFullYear() === c.getFullYear()) return may1(MES_L[a.getMonth()]) + une + MES_L[c.getMonth()] + " " + c.getFullYear();
  return may1(MES_L[a.getMonth()]) + " " + a.getFullYear() + une + MES_L[c.getMonth()] + " " + c.getFullYear();
}
let perNombreTocado = false;
function sugerirNombrePeriodo() {
  const a = document.getElementById("pnAp"), c = document.getElementById("pnCi"), nom = document.getElementById("pnNom");
  if (!a || !c || !nom || perNombreTocado || !a.value || !c.value) return;
  nom.value = nombrePeriodo(fechaLocal(a.value), fechaLocal(c.value));
}
document.addEventListener("input", ev => { if (ev.target.id === "pnNom") perNombreTocado = true; if (ev.target.id === "pnAp" || ev.target.id === "pnCi") sugerirNombrePeriodo(); });
document.addEventListener("click", async ev => {
  const b = ev.target.closest("[data-per]"); if (!b) return;
  const a = b.dataset.per, err = document.getElementById("pnErr");
  const mal = t => { err.hidden = false; err.textContent = t; b.disabled = false; };
  if (a === "cerrar") abrirModal(`<h2>¿Cerrar «${esc(PERIODO.nombre)}»?</h2>
      <p>Los encargados ya no pueden cargar ni cambiar su pedido. La Administración sí puede seguir corrigiendo pedidos y marcar el pedido EFECTUADO.</p>
      <p class="ayuda" id="pnErr" hidden></p>
      <button class="btn lleno grande ancho" type="button" data-per="cerrarok">Sí, cerrar el período</button><button class="btn sec ancho" type="button" data-acc="cerrar">No, volver</button>`);
  if (a === "cerrarok") {
    b.disabled = true;
    if (!(await guardarEnBase(SB.from("periodos").update({ estado: "cerrado" }).eq("id", PERIODO.id)))) { b.disabled = false; return; }
    location.reload();
  }
  if (a === "reabrir") {
    const ci = new Date(Math.max(PERIODO.cierre, HOY.getTime() + 7 * 864e5));
    abrirModal(`<h2>Reabrir «${esc(PERIODO.nombre)}»</h2>
      <p>Los encargados que todavía no confirmaron pueden volver a cargar su pedido hasta la nueva fecha de cierre.</p>
      <div class="campo2"><label for="prCi">Cierra el</label><input id="prCi" type="date" value="${isoDia(ci)}"></div>
      <div class="campo2"><label for="prMot">Motivo (queda en el registro)</label><input id="prMot" type="text" autocomplete="off"></div>
      <p class="ayuda" id="pnErr" hidden></p>
      <button class="btn lleno grande ancho" type="button" data-per="reabrirok">Reabrir</button><button class="btn sec ancho" type="button" data-acc="cerrar">Cancelar</button>`);
    document.getElementById("prMot").focus();
  }
  if (a === "reabrirok") {
    const ci = document.getElementById("prCi").value, mot = document.getElementById("prMot").value.trim();
    if (!ci) return mal("Elija la fecha de cierre.");
    if (fechaLocal(ci) < PERIODO.apertura) return mal("El cierre no puede ser antes de la apertura (" + fecha(PERIODO.apertura) + ").");
    if (!mot) return mal("Escriba el motivo.");
    b.disabled = true;
    if (!(await guardarEnBase(SB.from("periodos").update({ estado: "reabierto", cierre: ci }).eq("id", PERIODO.id)))) { b.disabled = false; return; }
    await SB.rpc("registrar", { p_accion: "periodo_reabierto", p_clave: String(PERIODO.id), p_motivo: mot, p_detalle: { cierre: ci } }).then(() => {}, () => {});
    location.reload();
  }
  if (a === "nuevo") {
    const d1 = new Date(PERIODO.cierre.getTime() + 864e5), ap = d1 < HOY ? new Date(HOY) : d1, ci = new Date(ap.getFullYear(), ap.getMonth() + 2, 0);
    perNombreTocado = false;
    abrirModal(`<h2>Nuevo período de pedido</h2>
      ${ADM.efectuado ? "" : `<div class="aviso chico"><span class="ic">!</span><span>«${esc(PERIODO.nombre)}» todavía <b>no se marcó EFECTUADO</b>: si sigue, sus cantidades no entran al histórico. Puede hacerlo antes desde el Consolidado.</span></div>`}
      <div class="campo2"><label for="pnAp">Abre el</label><input id="pnAp" type="date" value="${isoDia(ap)}"></div>
      <div class="campo2"><label for="pnCi">Cierra el</label><input id="pnCi" type="date" value="${isoDia(ci)}"></div>
      <div class="campo2"><label for="pnNom">Nombre</label><input id="pnNom" type="text" value="${esc(nombrePeriodo(ap, ci))}" autocomplete="off"></div>
      <p class="ayuda">${PERIODO.estado === "cerrado" ? "" : `«${esc(PERIODO.nombre)}» queda cerrado. `}Los encargados ven el período nuevo la próxima vez que abran la app; «Repetir lo anterior» les trae lo que pidieron en este.</p>
      <p class="ayuda" id="pnErr" hidden></p>
      <button class="btn lleno grande ancho" type="button" data-per="nuevook">Crear el período</button><button class="btn sec ancho" type="button" data-acc="cerrar">Cancelar</button>`);
  }
  if (a === "nuevook") {
    const ap = document.getElementById("pnAp").value, ci = document.getElementById("pnCi").value, nom = document.getElementById("pnNom").value.trim();
    if (!ap || !ci) return mal("Elija las fechas de apertura y de cierre.");
    if (fechaLocal(ci) < fechaLocal(ap)) return mal("El cierre no puede ser antes de la apertura.");
    if (fechaLocal(ap) <= PERIODO.apertura) return mal("El período nuevo tiene que abrir después del " + fecha(PERIODO.apertura) + ".");
    if (!nom) return mal("Escriba el nombre del período.");
    b.disabled = true;
    if (PERIODO.estado !== "cerrado" && !(await guardarEnBase(SB.from("periodos").update({ estado: "cerrado" }).eq("id", PERIODO.id)))) { b.disabled = false; return; }
    if (!(await guardarEnBase(SB.from("periodos").insert({ nombre: nom, apertura: ap, cierre: ci })))) { b.disabled = false; return; }
    location.hash = "#tablero"; location.reload();
  }
});

// ---------- Inicio ----------
vista();
