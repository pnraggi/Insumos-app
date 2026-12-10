"use strict";
// =====================================================================
// Arranque: ingreso con DNI y clave, y carga de los datos desde Supabase.
// Cuando todo está listo, carga app.js (las pantallas).
// =====================================================================
(function () {
  const C = window.INSUMOS_CONFIG;
  const SB = window.SB = supabase.createClient(C.url, C.clave, { auth: { persistSession: true, autoRefreshToken: true, storageKey: "insumos-auth" } });
  const raiz = document.getElementById("app");
  const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const CACHE = "insumos-cache-v1";

  function pintarIngreso(msg) {
    document.documentElement.classList.add("sin-menu");
    raiz.className = "";
    raiz.innerHTML = `<form class="wrap col login" id="fIngreso" novalidate>
      <h1>Insumos</h1>
      <p class="ayuda">Pedido de insumos del edificio</p>
      <label for="dni"><b>Su DNI</b></label><input id="dni" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="username" placeholder="Sin puntos" required>
      <label for="clave"><b>Su clave</b></label><input id="clave" type="password" inputmode="numeric" pattern="[0-9]*" autocomplete="current-password" placeholder="Números" required>
      <p class="ayuda">La primera vez, la clave son los últimos 4 números de su DNI. Después no se la vuelve a pedir en este teléfono.</p>
      <p class="aviso chico" id="errIngreso" role="alert" ${msg ? "" : "hidden"}><span class="ic">!</span><span>${esc(msg || "")}</span></p>
      <button class="btn lleno grande ancho" type="submit" id="btnIngreso">Entrar</button>
      <p class="ayuda">¿Olvidó la clave? Llame a la oficina: se la vuelven a poner en los últimos 4 números de su DNI.</p>
    </form>`;
    const f = document.getElementById("fIngreso");
    f.addEventListener("submit", async ev => {
      ev.preventDefault();
      const dni = f.dni.value.replace(/\D/g, ""), clave = f.clave.value.trim(), err = document.getElementById("errIngreso"), b = document.getElementById("btnIngreso");
      const mal = t => { err.hidden = false; err.lastElementChild.textContent = t; b.disabled = false; b.textContent = "Entrar"; };
      if (!/^\d{7,9}$/.test(dni)) return mal("Escriba su DNI, solo números (7 a 9).");
      if (clave.length < 4) return mal("La clave tiene al menos 4 números.");
      b.disabled = true; b.textContent = "Entrando…";
      const { error } = await SB.auth.signInWithPassword({ email: dni + "@" + C.dominio, password: "ins-" + clave });
      if (error) return mal(/fetch|network/i.test(error.message) ? "No hay conexión. Pruebe de nuevo cuando tenga señal." : "DNI o clave incorrectos.");
      arrancar();
    });
  }

  const fechaLocal = s => { const [a, m, d] = String(s).split("-").map(Number); return new Date(a, m - 1, d); };

  async function traerDatos(uid) {
    const q = async p => { const { data, error } = await p; if (error) throw error; return data; };
    const per = await q(SB.from("personas").select("*").eq("user_id", uid).eq("activo", true).maybeSingle());
    if (!per) return { sinPerfil: true };
    const admin = per.rol === "admin";
    const [periodos, articulos, edificios, personas] = await Promise.all([
      q(SB.from("periodos").select("*").order("apertura", { ascending: false })),
      q(SB.from("articulos").select("*").order("codigo")),
      q(SB.from("edificios").select("*").order("codigo")),
      admin ? q(SB.from("personas").select("*").order("id")) : Promise.resolve([per]),
    ]);
    const periodo = periodos.find(p => p.estado !== "cerrado") || periodos[0] || null;
    let pedidos = [], anterior = null;
    if (periodo) {
      pedidos = await q(SB.from("pedidos").select("*").eq("periodo_id", periodo.id));
      const previo = periodos.filter(p => p.apertura < periodo.apertura)[0];
      if (previo) anterior = await q(SB.from("pedidos").select("cant").eq("periodo_id", previo.id).eq("edificio", per.edificio).maybeSingle());
    }
    // Etapa 2 (solo Administración): si todavía no se corrió sql/02-etapa2.sql, la app sigue andando sin estos datos.
    let etapa2 = null;
    if (admin && periodo) {
      const t = async p => { try { const { data, error } = await p; return error ? null : data; } catch (e) { return null; } };
      const [dec, cot, efe] = await Promise.all([
        t(SB.from("especiales_dec").select("*").eq("periodo_id", periodo.id)),
        t(SB.from("cotizaciones").select("*").eq("periodo_id", periodo.id).order("codigo")),
        t(SB.from("efectuados").select("periodo_id,meses,edificios,renglones,efectuado_at,efectuado_por").eq("periodo_id", periodo.id)),
      ]);
      if (dec && cot && efe) etapa2 = { dec, cot, efe: efe[0] || null };
    }
    return { perfil: per, periodo, periodos, articulos, edificios, personas, pedidos, anterior: anterior ? anterior.cant : {}, etapa2, cuando: Date.now() };
  }

  function publicar(d) {
    window.PERFIL = d.perfil;
    window.PERIODO_DB = d.periodo;
    window.ARTICULOS_DB = d.articulos;
    window.EDIFICIOS_DB = d.edificios;
    window.PERSONAS_DB = d.personas;
    window.PEDIDOS_DB = Object.fromEntries(d.pedidos.map(p => [p.edificio, p]));
    window.ANTERIOR_DB = d.anterior || {};
    window.PERIODOS_DB = d.periodos || (d.periodo ? [d.periodo] : []);
    window.ETAPA2_DB = d.etapa2 || null;
    window.DATOS_DESDE_CACHE = !!d.desdeCache;
    window.fechaLocal = fechaLocal;
  }

  async function arrancar() {
    raiz.innerHTML = `<div class="wrap col login"><h1>Insumos</h1><p class="ayuda">Cargando…</p></div>`;
    const { data: { session } } = await SB.auth.getSession();
    if (!session) return pintarIngreso();
    const uid = session.user.id;
    let d;
    try {
      d = await traerDatos(uid);
      if (d.sinPerfil) { await SB.auth.signOut(); return pintarIngreso("Su usuario no está habilitado. Consulte a la oficina."); }
      try { localStorage.setItem(CACHE, JSON.stringify(Object.assign({ uid }, d))); } catch (e) {}
    } catch (e) {
      // Sin señal: usa lo último que se bajó en este teléfono para este usuario.
      try { const g = JSON.parse(localStorage.getItem(CACHE)); if (g && g.uid === uid) d = Object.assign(g, { desdeCache: true }); } catch (e2) {}
      if (!d) { raiz.innerHTML = `<div class="wrap col login"><h1>Insumos</h1><div class="aviso chico" role="alert"><span class="ic">!</span><span>No hay conexión y este teléfono todavía no tiene los datos. Pruebe de nuevo cuando tenga señal.</span></div><button class="btn lleno grande ancho" type="button" onclick="location.reload()">Reintentar</button></div>`; return; }
    }
    if (!d.periodo) { raiz.innerHTML = `<div class="wrap col login"><h1>Insumos</h1><p>No hay ningún período de pedido cargado todavía.</p></div>`; return; }
    publicar(d);
    window.recargarDatos = async () => { const n = await traerDatos(uid); if (!n.sinPerfil) { try { localStorage.setItem(CACHE, JSON.stringify(Object.assign({ uid }, n))); } catch (e) {} publicar(n); } return n; };
    const s = document.createElement("script"); s.src = "app.js"; document.body.appendChild(s);
  }

  SB.auth.onAuthStateChange(ev => { if (ev === "SIGNED_OUT" && window.PERFIL) location.reload(); });
  arrancar();
})();
