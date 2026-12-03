(() => {
  "use strict";

  const API = "https://textdb.dev/api/data/";
  const TZ = "Asia/Manila";
  const POLL_MS = 5000;
  const SOON_DAYS = 3;
  const ROW_LIMIT = 12;
  const LS_ME = "giftlist:me";
  const LS_LAST = "giftlist:last";
  const LS_VIEW = "giftlist:view";
  const LS_COLLAPSED = "giftlist:collapsed";

  const STATUSES = [
    { k: "todo", label: "To buy" },
    { k: "bought", label: "Bought" },
    { k: "wrapped", label: "Wrapped" },
    { k: "given", label: "Given" },
  ];
  const LABEL = Object.fromEntries(STATUSES.map((s) => [s.k, s.label]));
  const NEXT = { todo: "bought", bought: "wrapped", wrapped: "given", given: "todo" };
  const PEOPLE = ["Dee", "Anael"];
  const ROLES = [
    { k: "housekeeping", label: "Housekeeping" },
    { k: "security", label: "Security" },
    { k: "other", label: "Other staff" },
  ];
  const ROLE_LABEL = Object.fromEntries(ROLES.map((r) => [r.k, r.label]));
  const PAGES = [["board", "Board"], ["family", "For Family"], ["rice", "5KG Rice"]];
  const isBought = (s) => !!s && s !== "todo";

  const $app = document.getElementById("app");
  const $sheet = document.getElementById("sheet");
  const $sheetBody = document.getElementById("sheet-body");
  const $toast = document.getElementById("toast");

  let { listId, page } = readHash();
  let doc = null;
  let lastJson = "";
  let me = localStorage.getItem(LS_ME) || "";
  if (!["Dee", "Anael"].includes(me)) me = "";
  let view = localStorage.getItem(LS_VIEW) || (matchMedia("(min-width: 820px)").matches ? "kanban" : "list");
  let catFilter = "all";
  let statusFilter = "all";
  let mobileCol = "todo";
  let collapsed = new Set(JSON.parse(localStorage.getItem(LS_COLLAPSED) || "[]"));
  let expanded = new Set();
  let syncState = "idle";
  let writeChain = Promise.resolve();
  let pending = 0;
  let dragging = null;
  let renderQueued = false;

  // ---------- utils ----------
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function randomHex(bytes) {
    const a = new Uint8Array(bytes);
    crypto.getRandomValues(a);
    return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  const newId = () => randomHex(6);

  function readHash() {
    const h = location.hash;
    const m = h.match(/list=([a-z0-9-]{16,})/i);
    const pm = h.match(/page=(family|rice)/);
    return { listId: m ? m[1] : "", page: pm ? pm[1] : "board" };
  }
  const listHash = (p) => "#list=" + listId + (p && p !== "board" ? "&page=" + p : "");
  const shareUrl = () => location.origin + location.pathname + "#list=" + listId;

  const pesoFmt = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", maximumFractionDigits: 0 });
  const peso = (n) => pesoFmt.format(Math.round(n || 0));
  const plain = (n) => (n == null ? "" : Math.round(n).toLocaleString("en-PH"));
  function parseMoney(v) {
    const n = parseFloat(String(v ?? "").replace(/[^\d.]/g, ""));
    return Number.isFinite(n) ? n : null;
  }

  // ---------- dates (Manila time) ----------
  function todayISO() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }
  function isoToUTC(iso) {
    const [y, m, d] = iso.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  }
  const daysUntil = (iso) => Math.round((isoToUTC(iso) - isoToUTC(todayISO())) / 864e5);
  const addDays = (iso, n) => new Date(isoToUTC(iso) + n * 864e5).toISOString().slice(0, 10);
  function christmasYear() {
    const t = todayISO();
    const y = Number(t.slice(0, 4));
    return t.slice(5) > "12-26" ? y + 1 : y;
  }
  function presets() {
    const y = christmasYear();
    return {
      eve: { label: "Christmas Eve", date: `${y}-12-24` },
      day: { label: "Christmas Day", date: `${y}-12-25` },
      nye: { label: "New Year's Eve", date: `${y}-12-31` },
    };
  }
  function fmtDate(iso) {
    if (!iso) return "";
    return new Date(isoToUTC(iso)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
  }
  const shortDate = (iso) => new Date(isoToUTC(iso)).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
  function giveLabel(iso) {
    if (!iso) return "";
    const p = Object.values(presets()).find((x) => x.date === iso);
    return p ? p.label : fmtDate(iso);
  }
  function fmtStamp(ms) {
    return new Date(ms).toLocaleString("en-US", { timeZone: TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  function dueInfo(iso) {
    if (!iso) return null;
    const d = daysUntil(iso);
    if (d < 0) return { cls: "overdue", short: "Overdue", text: `Overdue · was ${shortDate(iso)}` };
    if (d === 0) return { cls: "soon", short: "Buy today", text: "Buy today" };
    if (d === 1) return { cls: "soon", short: "Tomorrow", text: "Buy by tomorrow" };
    if (d <= SOON_DAYS) return { cls: "soon", short: `${d} days`, text: `Buy in ${d} days` };
    return { cls: "", short: shortDate(iso), text: `Buy by ${shortDate(iso)}` };
  }

  // ---------- data ----------
  function seedCategory(d, id, name, count, budget, order) {
    d.categories[id] = { id, name, budget, buyBy: "", giveDate: "", order };
    for (let i = 1; i <= count; i++) {
      d.cards[`${id}-${i}`] = {
        id: `${id}-${i}`, page: "board", categoryId: id, number: i,
        recipient: "", store: "", notes: "", budget: null, price: null,
        buyBy: "", giveDate: "", status: "todo", addedBy: "", createdAt: i, updatedAt: 0,
      };
    }
  }
  // Deterministic so it can run on both the local and the freshly fetched copy.
  function ensureSchema(d) {
    d.categories = d.categories || {};
    d.cards = d.cards || {};
    if (!d.seeded) {
      if (!Object.keys(d.categories).length) {
        seedCategory(d, "soap", "Soap Bottles", 50, 3500, 1);
        seedCategory(d, "ginger", "Gingerbread House", 3, null, 2);
      }
      d.seeded = true;
    }
    if (d.gifts) {
      const recips = d.recipients || {};
      for (const g of Object.values(d.gifts)) {
        const r = recips[g.recipientId] || {};
        d.cards["f-" + g.id] = {
          id: "f-" + g.id, page: "family", recipient: r.name || "Someone", title: g.title || "", store: "",
          notes: g.notes || "", budget: g.budget ?? null, price: g.price ?? null,
          buyBy: g.buyBy || r.buyBy || "", giveDate: g.giveDate || r.giveDate || "",
          status: g.given ? "given" : g.wrapped ? "wrapped" : g.bought ? "bought" : "todo",
          addedBy: g.addedBy || "", movedBy: g.boughtBy || "", createdAt: g.createdAt || 0, updatedAt: g.updatedAt || 0,
        };
      }
    }
    delete d.gifts;
    delete d.recipients;
    d.people = d.people || {};
    if (!d.peopleSeeded) {
      if (!d.people.anael) d.people.anael = { name: "Anael" };
      d.peopleSeeded = true;
    }
    d.rice = d.rice || { pricePerBag: null };
    if (!d.riceSeeded) {
      const seed = [["housekeeping", 3], ["security", 3], ["other", 2]];
      for (const [role, n] of seed) {
        for (let i = 1; i <= n; i++) {
          const id = `rice-${role}-${i}`;
          if (!d.cards[id]) d.cards[id] = { id, page: "rice", role, recipient: "", notes: "", price: null, status: "todo", addedBy: "", createdAt: i, updatedAt: 0 };
        }
      }
      d.riceSeeded = true;
    }
    d.v = 3;
    d.title = d.title || "Christmas Gift List";
  }
  const needsSchema = (d) => !d.seeded || !d.riceSeeded || !d.peopleSeeded || !d.cards || !!d.gifts;
  const emptyDoc = () => { const d = { recipients: {}, gifts: {} }; ensureSchema(d); d.updatedAt = Date.now(); return d; };

  const cat = (c) => (c.categoryId ? doc.categories[c.categoryId] : null);
  const effBuyBy = (c) => c.buyBy || cat(c)?.buyBy || "";
  const effGive = (c) => c.giveDate || cat(c)?.giveDate || "";
  const catCards = (id) => Object.values(doc.cards).filter((c) => c.page === "board" && c.categoryId === id);
  function cardBudget(c) {
    if (c.page === "rice") return c.price ?? doc.rice?.pricePerBag ?? null;
    if (c.budget != null) return c.budget;
    const k = cat(c);
    if (k && k.budget != null) {
      const n = catCards(k.id).length;
      return n ? k.budget / n : null;
    }
    return null;
  }
  const cardSpent = (c) => (isBought(c.status) ? c.price ?? cardBudget(c) ?? 0 : 0);
  const due = (c) => (c.status === "todo" ? dueInfo(effBuyBy(c)) : null);
  const familyCards = () => Object.values(doc.cards).filter((c) => c.page === "family");
  const riceCards = () => Object.values(doc.cards).filter((c) => c.page === "rice");
  const recipKey = (s) => String(s || "").trim().toLowerCase();

  async function fetchDoc() {
    const r = await fetch(API + encodeURIComponent(listId), { cache: "no-store" });
    if (!r.ok) throw new Error("load failed " + r.status);
    const t = (await r.text()).trim();
    return t ? JSON.parse(t) : null;
  }
  async function putDoc(d) {
    // textdb.dev 500s if a charset is appended to the content type.
    const r = await fetch(API + encodeURIComponent(listId), {
      method: "POST",
      body: new Blob([JSON.stringify(d)], { type: "text/plain" }),
    });
    if (!r.ok) throw new Error("save failed " + r.status);
  }

  // Each change is applied optimistically, then re-applied to the freshest
  // server copy right before saving so simultaneous edits don't clobber each
  // other. `fn` must be deterministic.
  function mutate(fn) {
    fn(doc);
    render();
    pending++;
    setSync("saving");
    writeChain = writeChain
      .then(async () => {
        const remote = (await fetchDoc()) || emptyDoc();
        if (needsSchema(remote)) ensureSchema(remote);
        fn(remote);
        remote.updatedAt = Date.now();
        await putDoc(remote);
        if (pending === 1) {
          doc = remote;
          lastJson = JSON.stringify(remote);
          render();
        }
        setSync("saved");
      })
      .catch((e) => {
        console.error(e);
        setSync("error");
        toast("Couldn't save — check your connection and try again.");
        refresh(true);
      })
      .finally(() => pending--);
    return writeChain;
  }

  async function refresh(force) {
    if (!listId || (pending > 0 && !force)) return;
    try {
      const remote = (await fetchDoc()) || emptyDoc();
      const json = JSON.stringify(remote);
      if (json !== lastJson && (pending === 0 || force)) {
        lastJson = json;
        doc = remote;
        if (needsSchema(doc)) {
          ensureSchema(doc);
          mutate(ensureSchema);
        } else render();
      }
      if (syncState === "error" || syncState === "idle") setSync("saved");
    } catch (e) {
      console.error(e);
      setSync("error");
      if (!doc) $app.innerHTML = `<div class="empty"><h2>Can't reach the list</h2><p>Check your connection, then <a href="">reload</a>.</p></div>`;
    }
  }

  function setSync(s) {
    syncState = s;
    const el = document.getElementById("sync");
    if (!el) return;
    el.className = "sync" + (s === "error" ? " err" : "");
    el.textContent = s === "saving" ? "Saving…" : s === "error" ? "Offline" : "Synced";
  }

  // ---------- icons ----------
  const ICON = {
    check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
    box: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="5" y="9" width="14" height="10"/><path d="M4 9h16M12 9v10"/></svg>`,
    done: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 12.5l4 4L15 9M10.5 15.5l1 1L20 8"/></svg>`,
    cart: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#b3202c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4h2.5l2.2 10.5h10.6L20.5 8H7"/><circle cx="9.5" cy="19" r="1.5"/><circle cx="17" cy="19" r="1.5"/></svg>`,
    chevron: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>`,
  };
  const tickIcon = (s) => (s === "bought" ? ICON.check : s === "wrapped" ? ICON.box : s === "given" ? ICON.done : "");

  function roman(n) {
    const map = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
    let out = "";
    for (const [v, r] of map) while (n >= v) { out += r; n -= v; }
    return out;
  }
  const leaves = (side) => {
    const sx = side < 0 ? "scale(-1,1) translate(-120,0)" : "";
    return `<g transform="${sx}" fill="none" stroke="#2c4a36" stroke-width="1"><path d="M66 92 C80 90 90 82 94 68"/>
      ${[[72, 90, -20], [80, 86, -35], [87, 80, -50], [92, 72, -65]].map(([x, y, r]) => `<ellipse cx="${x}" cy="${y}" rx="4.2" ry="1.7" transform="rotate(${r} ${x} ${y})" fill="#2c4a36" stroke="none"/>`).join("")}</g>`;
  };
  const CREST = `
    <svg class="crest" viewBox="0 0 120 120" aria-hidden="true">
      <circle cx="60" cy="60" r="57" fill="none" stroke="#b49a6a" stroke-width=".9"/>
      <circle cx="60" cy="60" r="52.5" fill="none" stroke="#b49a6a" stroke-width=".5"/>
      <path d="M60 17 L61.6 22.4 L67 24 L61.6 25.6 L60 31 L58.4 25.6 L53 24 L58.4 22.4 Z" fill="#7a1f2b"/>
      <text x="60" y="70" text-anchor="middle" font-family="'Cormorant Garamond', Georgia, serif" font-size="30" font-style="italic" font-weight="500" fill="#1b2a41">D<tspan font-size="20" dx="1" dy="-2" fill="#b49a6a">&amp;</tspan><tspan dx="1" dy="2">A</tspan></text>
      ${leaves(1)}${leaves(-1)}
      <text x="60" y="104" text-anchor="middle" font-family="Poppins, sans-serif" font-size="6.5" letter-spacing="2.6" fill="#1b2a41">${roman(christmasYear())}</text>
    </svg>`;

  // ---------- model for rendering ----------
  function boxes() {
    if (page === "board") {
      return Object.values(doc.categories)
        .sort((a, b) => (a.order || 0) - (b.order || 0))
        .filter((k) => catFilter === "all" || catFilter === k.id)
        .map((k) => ({
          key: "cat:" + k.id, kind: "cat", id: k.id, name: k.name, cat: k,
          cards: catCards(k.id).sort((a, b) => (a.number || 0) - (b.number || 0)),
        }));
    }
    if (page === "rice") {
      return ROLES.map((r) => ({
        key: "rice:" + r.k, kind: "rice", id: r.k, name: r.label,
        cards: riceCards().filter((c) => (ROLE_LABEL[c.role] ? c.role : "other") === r.k).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)),
      }));
    }
    const groups = new Map();
    for (const [k, p] of Object.entries(doc.people || {})) {
      groups.set(recipKey(p.name), { key: "fam:" + recipKey(p.name), kind: "fam", id: recipKey(p.name), name: p.name, cards: [], person: k });
    }
    for (const c of familyCards()) {
      const k = recipKey(c.recipient);
      if (!groups.has(k)) groups.set(k, { key: "fam:" + k, kind: "fam", id: k, name: c.recipient.trim() || "Someone", cards: [] });
      groups.get(k).cards.push(c);
    }
    const sortKey = (c) => [isBought(c.status) ? 1 : 0, effBuyBy(c) || "9999", String(c.createdAt || 0).padStart(15, "0")].join("|");
    const list = [...groups.values()];
    for (const g of list) {
      g.cards.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1));
      const open = g.cards.filter((c) => c.status === "todo").map(effBuyBy).filter(Boolean).sort();
      g.sort = (open[0] || (g.cards.some((c) => c.status === "todo") ? "9998" : "9999")) + "|" + g.name.toLowerCase();
    }
    return list.sort((a, b) => (a.sort < b.sort ? -1 : 1));
  }

  function stats(cards, budgetOverride) {
    const bought = cards.filter((c) => isBought(c.status)).length;
    const budget = budgetOverride !== undefined ? budgetOverride : cards.reduce((s, c) => s + (cardBudget(c) || 0), 0);
    const spent = cards.reduce((s, c) => s + cardSpent(c), 0);
    let overdue = 0, soon = 0;
    for (const c of cards) {
      const i = due(c);
      if (i?.cls === "overdue") overdue++;
      else if (i?.cls === "soon") soon++;
    }
    return { total: cards.length, bought, budget, spent, overdue, soon };
  }

  // ---------- render ----------
  function render() {
    if (dragging) { renderQueued = true; return; }
    if (!listId) return renderWelcome();
    if (!doc) return;
    const bx = boxes();
    const pageCards = page === "board"
      ? Object.values(doc.cards).filter((c) => c.page === "board" && (catFilter === "all" || c.categoryId === catFilter))
      : page === "rice" ? riceCards() : familyCards();
    const s = stats(pageCards);
    const colCounts = Object.fromEntries(STATUSES.map((x) => [x.k, pageCards.filter((c) => (c.status || "todo") === x.k).length]));
    const daysToXmas = daysUntil(presets().day.date);
    const countdown =
      daysToXmas > 1 ? `<strong>${daysToXmas} days</strong> until Christmas` :
      daysToXmas === 1 ? `<strong>Christmas Eve</strong> is today` :
      daysToXmas === 0 ? `<strong>Merry Christmas!</strong>` : `See you next Christmas`;

    const alerts = [];
    if (s.overdue) alerts.push(`<span class="flag overdue">${s.overdue} overdue</span>`);
    if (s.soon) alerts.push(`<span class="flag soon">${s.soon} due within ${SOON_DAYS} days</span>`);

    $app.dataset.col = mobileCol;
    $app.innerHTML = `
      <header class="top">
        <button class="pill-btn" data-act="who" title="Change who you are"><span class="dot"></span>${me ? esc(me) : "Who are you?"}</button>
        <span id="sync" class="sync">Synced</span>
        <button class="pill-btn" data-act="share">Share link</button>
      </header>

      <section class="hero">
        ${CREST}
        <p class="eyebrow">Christmas ${christmasYear()}</p>
        <h1>The Gift List</h1>
        <p class="countdown">${countdown}</p>
      </section>

      <div class="navrow">
        <nav class="tabs" aria-label="Pages">
          ${PAGES.map(([k, l]) => `<a href="${listHash(k)}" ${page === k ? 'aria-current="page"' : ""}>${l}</a>`).join("")}
        </nav>
      </div>

      <section class="summary" aria-label="Summary">
        ${page === "rice" ? `<div class="stat"><div class="label">Given</div><div class="value">${colCounts.given} <small>of ${s.total}</small></div></div>
        <div class="stat"><div class="label">Bought</div><div class="value">${s.bought} <small>of ${s.total}</small></div></div>
        <div class="stat money"><div class="label">Total</div><div class="value">${peso(s.budget)}</div></div>
        <div class="stat money"><div class="label">Spent</div><div class="value">${peso(s.spent)}</div></div>` : `
        <div class="stat"><div class="label">Bought</div><div class="value">${s.bought} <small>of ${s.total}</small></div></div>
        <div class="stat"><div class="label">Left to buy</div><div class="value">${s.total - s.bought}</div></div>
        <div class="stat money"><div class="label">Budget</div><div class="value">${peso(s.budget)}</div></div>
        <div class="stat money ${s.budget && s.spent > s.budget ? "over" : ""}"><div class="label">Spent</div><div class="value">${peso(s.spent)}</div></div>`}
      </section>
      ${alerts.length ? `<div class="alerts">${alerts.join("")}</div>` : ""}

      ${filterRow()}

      ${view === "kanban" ? `<div class="coltabs" role="group" aria-label="Column">${STATUSES.map((x) =>
        `<button data-act="col" data-v="${x.k}" aria-pressed="${mobileCol === x.k}">${x.label} <span>${colCounts[x.k]}</span></button>`).join("")}</div>` : ""}

      <div class="boxes ${view}">
        ${bx.map((b) => (view === "kanban" ? kanbanBox(b) : listBox(b))).join("") ||
          (page === "family"
            ? `<div class="empty"><h2>Personalized gifts for family</h2><p>Add a gift and who it's for — each person gets their own list.</p><button class="btn" data-act="add-family">+ Add a family gift</button></div>`
            : `<div class="empty"><h2>No categories</h2></div>`)}
      </div>

      ${page === "board" && catFilter === "all" ? `<button class="add-cat" data-act="add-category">+ Add a category</button>` : ""}
      ${page === "family" ? `<button class="fab" data-act="add-family">Add a family gift</button>` : ""}
      ${page === "rice" ? `<button class="fab" data-act="add-rice">Add recipient</button>` : ""}
    `;
    setSync(syncState === "idle" ? "saved" : syncState);
  }

  function filterRow() {
    const groups = [];
    if (page === "board" && Object.keys(doc.categories).length > 1) {
      groups.push([["all", "All"], ...Object.values(doc.categories).sort((a, b) => a.order - b.order).map((k) => [k.id, k.name])]
        .map(([k, l]) => `<button class="chip" data-act="cat-filter" data-v="${esc(k)}" aria-pressed="${catFilter === k}">${esc(l)}</button>`).join(""));
    }
    if (view === "list") {
      groups.push([["all", page === "board" ? "Any status" : "All"], ...STATUSES.map((x) => [x.k, x.label])]
        .map(([k, l]) => `<button class="chip" data-act="status-filter" data-v="${k}" aria-pressed="${statusFilter === k}">${l}</button>`).join(""));
    }
    const seg = `<div class="seg" role="group" aria-label="View">
          <button data-act="view" data-v="list" aria-pressed="${view === "list"}">List</button>
          <button data-act="view" data-v="kanban" aria-pressed="${view === "kanban"}">Columns</button>
        </div>`;
    return `<div class="toolbar"><div class="chips filters" aria-label="Filter">${groups.join('<span class="divider" aria-hidden="true"></span>')}</div>${seg}</div>`;
  }

  function boxHeader(b, st) {
    const pct = st.total ? Math.round((st.bought / st.total) * 100) : 0;
    const flags = [];
    if (st.overdue) flags.push(`<span class="flag overdue">${st.overdue} overdue</span>`);
    if (st.soon) flags.push(`<span class="flag soon">${st.soon} due soon</span>`);
    const k = b.cat;
    const dates = [];
    if (k?.buyBy) dates.push(`buy by ${shortDate(k.buyBy)}`);
    if (k?.giveDate) dates.push(`give ${giveLabel(k.giveDate)}`);
    return `
      <div class="box-tab">
        <button class="tab" data-act="${b.kind === "cat" ? "edit-category" : b.kind === "rice" ? "rice-settings" : "edit-recipient"}" data-id="${esc(b.id)}" title="Edit">
          <span class="for">FOR</span><span class="name">${esc(b.name)}</span>
        </button>
        <button class="collapse" data-act="collapse" data-key="${esc(b.key)}" aria-label="Collapse ${esc(b.name)}" aria-expanded="${!collapsed.has(b.key)}">${ICON.chevron}</button>
      </div>
      <div class="box-meta">
        <span class="count">${b.kind === "rice" ? `${b.cards.filter((c) => c.status === "given").length}/${st.total} given` : `${st.bought}/${st.total} bought`}</span>
        <span class="progress" aria-hidden="true"><span style="width:${pct}%"></span></span>
        ${flags.join("")}
        ${dates.length ? `<span>${esc(dates.join(" · "))}</span>` : ""}
      </div>`;
  }
  function boxFooter(st, b) {
    const hasBudget = b.kind === "cat" ? b.cat.budget != null : st.budget > 0;
    return `
      <div class="box-foot"><span class="label">TOTAL</span>
        <span class="line ${hasBudget && st.spent > st.budget ? "over" : ""}">${peso(st.spent)} <small>spent${hasBudget ? ` of ${peso(st.budget)}` : b.kind === "cat" ? ` · <a href="#" data-act="edit-category" data-id="${esc(b.id)}">set a budget</a>` : ""}</small></span>
      </div>`;
  }

  function addRow(b) {
    if (b.kind === "cat") return `<button class="add-row" data-act="add-card" data-id="${esc(b.id)}">+ Add #${(Math.max(0, ...b.cards.map((c) => c.number || 0)) + 1)}</button>`;
    if (b.kind === "rice") return `<button class="add-row" data-act="add-rice" data-role="${esc(b.id)}">+ Add ${esc(b.name.toLowerCase())}</button>`;
    return `<button class="add-row" data-act="add-family" data-recipient="${esc(b.name)}">+ Add a gift for ${esc(b.name)}</button>`;
  }

  function listBox(b) {
    const st = stats(b.cards, b.kind === "cat" ? b.cat.budget ?? 0 : undefined);
    const shown = b.cards.filter((c) => statusFilter === "all" || (c.status || "todo") === statusFilter);
    const limit = expanded.has(b.key) ? Infinity : ROW_LIMIT;
    const rows = shown.slice(0, limit).map((c) => listRow(c, b.kind)).join("");
    const more = shown.length - Math.min(shown.length, limit);
    return `
      <section class="box ${b.kind} ${collapsed.has(b.key) ? "collapsed" : ""}">
        ${boxHeader(b, st)}
        <div class="box-body">
          <div class="rows">
            <div class="row head">${b.kind === "cat" ? "<span>#</span>" : ""}${b.kind === "rice" ? "<span>Name</span><span>Note</span>" : `<span>Store</span><span>${b.kind === "cat" ? "For / Note" : "Gift"}</span>`}<span class="amt">₱</span><span class="hd-st">Status</span></div>
            ${rows || `<div class="kempty">Nothing ${statusFilter === "all" ? "here yet" : "marked “" + LABEL[statusFilter] + "”"}</div>`}
          </div>
          ${more > 0 ? `<button class="more" data-act="expand" data-key="${esc(b.key)}">Show ${more} more</button>` : ""}
          ${expanded.has(b.key) && shown.length > ROW_LIMIT ? `<button class="more" data-act="expand" data-key="${esc(b.key)}">Show less</button>` : ""}
          ${addRow(b)}
          ${boxFooter(st, b)}
        </div>
      </section>`;
  }

  function listRow(c, kind) {
    const status = c.status || "todo";
    const sub = [];
    if (isBought(status)) sub.push(`<span class="st">${LABEL[status]}</span>`);
    const i = due(c);
    if (i) sub.push(i.cls ? `<span class="flag ${i.cls}">${esc(i.text)}</span>` : `<span>${esc(i.text)}</span>`);
    const give = effGive(c);
    if (give && (kind === "fam" || c.giveDate)) sub.push(`<span>give ${esc(giveLabel(give))}</span>`);
    let main;
    if (kind === "rice") {
      const amt = cardBudget(c);
      return `
      <div class="row item ${isBought(status) ? "done" : ""}" data-act="open-card" data-id="${esc(c.id)}" role="button" tabindex="0">
        <span class="store name-cell">${c.recipient ? esc(c.recipient) : '<span class="blank-name">Add name</span>'}</span>
        <span class="gift"><span class="t ${c.notes ? "" : "blank"}">${c.notes ? esc(c.notes) : "—"}</span>${isBought(status) ? `<span class="sub"><span class="st">${LABEL[status]}</span></span>` : ""}</span>
        <span class="amt">${plain(amt)}</span>
        <button class="tick ${status}" data-act="cycle" data-id="${esc(c.id)}" aria-label="${esc(LABEL[status])} — tap to mark ${esc(LABEL[NEXT[status]])}">${tickIcon(status)}</button>
      </div>`;
    }
    if (kind === "cat") {
      const bits = [c.recipient && "for " + c.recipient, c.notes].filter(Boolean).join(" · ");
      main = bits ? `<span class="t">${esc(bits)}</span>` : `<span class="t blank">—</span>`;
    } else {
      main = `<span class="t">${esc(c.title)}</span>`;
    }
    const amt = isBought(status) ? (c.price ?? cardBudget(c)) : cardBudget(c);
    return `
      <div class="row item ${isBought(status) ? "done" : ""}" data-act="open-card" data-id="${esc(c.id)}" role="button" tabindex="0">
        ${kind === "cat" ? `<span class="num">${c.number}</span>` : ""}
        <span class="store">${esc(c.store || "")}</span>
        <span class="gift">${main}${sub.length ? `<span class="sub">${sub.join("")}</span>` : ""}</span>
        <span class="amt">${plain(amt)}</span>
        <button class="tick ${status}" data-act="cycle" data-id="${esc(c.id)}" aria-label="${esc(LABEL[status])} — tap to mark ${esc(LABEL[NEXT[status]])}">${tickIcon(status)}</button>
      </div>`;
  }

  function kanbanBox(b) {
    const st = stats(b.cards, b.kind === "cat" ? b.cat.budget ?? 0 : undefined);
    const fine = matchMedia("(pointer: fine)").matches;
    const cols = STATUSES.map((x) => {
      const cards = b.cards.filter((c) => (c.status || "todo") === x.k);
      const body = cards.map((c) => kanbanCard(c, b.kind, fine)).join("");
      return `
        <div class="kcol" data-status="${x.k}" data-drop="1">
          <h4>${x.label} <span>${cards.length}</span></h4>
          <div class="kcards ${b.kind === "cat" ? "tiles" : ""}">${body || `<div class="kempty">${fine ? "Drop here" : "Nothing yet"}</div>`}</div>
        </div>`;
    }).join("");
    return `
      <section class="box ${b.kind} ${collapsed.has(b.key) ? "collapsed" : ""}">
        ${boxHeader(b, st)}
        <div class="box-body">
          <div class="kcols">${cols}</div>
          ${addRow(b)}
          ${boxFooter(st, b)}
        </div>
      </section>`;
  }

  function kanbanCard(c, kind, fine) {
    const i = due(c);
    const cls = `kcard ${kind === "cat" ? "tile" : ""} ${i?.cls || ""}`;
    const drag = fine ? 'draggable="true"' : "";
    if (kind === "cat") {
      const t = [`#${c.number}`, c.recipient && `for ${c.recipient}`, i?.cls && i.text].filter(Boolean).join(" · ");
      return `<div class="${cls}" ${drag} data-act="open-card" data-card="${esc(c.id)}" data-id="${esc(c.id)}" title="${esc(t)}" role="button" tabindex="0">
        <span class="n">#${c.number}</span>${c.recipient ? `<span class="w">${esc(c.recipient)}</span>` : ""}</div>`;
    }
    if (kind === "rice") {
      const amt = cardBudget(c);
      return `<div class="${cls}" ${drag} data-act="open-card" data-card="${esc(c.id)}" data-id="${esc(c.id)}" role="button" tabindex="0">
        <div class="kt ${c.recipient ? "" : "blank-name"}">${c.recipient ? esc(c.recipient) : "Add name"}</div>
        <div class="km">${c.notes ? `<span>${esc(c.notes)}</span>` : ""}${amt != null ? `<span>${peso(amt)}</span>` : ""}${c.movedBy && isBought(c.status) ? `<span>moved by ${esc(c.movedBy)}</span>` : ""}</div></div>`;
    }
    const meta = [];
    if (i) meta.push(i.cls ? `<span class="flag ${i.cls}">${esc(i.text)}</span>` : `<span>${esc(i.text)}</span>`);
    const amt = isBought(c.status) ? c.price ?? cardBudget(c) : cardBudget(c);
    if (amt != null) meta.push(`<span>${peso(amt)}</span>`);
    if (c.movedBy && isBought(c.status)) meta.push(`<span>moved by ${esc(c.movedBy)}</span>`);
    else if (c.addedBy) meta.push(`<span>added by ${esc(c.addedBy)}</span>`);
    return `<div class="${cls}" ${drag} data-act="open-card" data-card="${esc(c.id)}" data-id="${esc(c.id)}" role="button" tabindex="0">
      <div class="kt">${esc(c.title)}</div>${c.store ? `<div class="kf">${esc(c.store)}</div>` : ""}
      ${meta.length ? `<div class="km">${meta.join("")}</div>` : ""}</div>`;
  }

  function renderWelcome() {
    $app.innerHTML = `
      <section class="welcome">
        <section class="hero">${CREST}<p class="eyebrow">Christmas ${christmasYear()}</p><h1>The Gift List</h1></section>
        <p>One shared list for the two of you. No sign-up — just share the link.</p>
        <button class="btn" data-act="create-list">Start a new shared list</button>
        <p class="hint" style="margin-top:16px">Already have a link? Just open it.</p>
      </section>`;
  }

  // ---------- sheets ----------
  function openSheet(html, focusSel) {
    $sheetBody.innerHTML = html;
    $sheet.hidden = false;
    document.body.style.overflow = "hidden";
    const f = focusSel && $sheetBody.querySelector(focusSel);
    if (f && matchMedia("(min-width: 640px)").matches) f.focus();
  }
  function closeSheet() {
    $sheet.hidden = true;
    $sheetBody.innerHTML = "";
    document.body.style.overflow = "";
  }

  function dateFields(obj, inherit) {
    const p = presets();
    const give = obj.giveDate || "";
    const giveSel = give ? Object.keys(p).find((k) => p[k].date === give) || "custom" : "";
    const t = todayISO();
    const y = christmasYear();
    const quick = [["In 3 days", addDays(t, 3)], ["Dec 15", `${y}-12-15`], ["Dec 20", `${y}-12-20`], ["Dec 23", `${y}-12-23`]].filter(([, d]) => d >= t);
    return `
      <div class="row2">
        <label class="field"><span>Buy by</span><input type="date" name="buyBy" value="${esc(obj.buyBy || "")}" /></label>
        <label class="field"><span>Give on</span>
          <select name="givePreset">
            <option value="">${inherit?.giveDate ? "Same as category" : "No date yet"}</option>
            ${Object.entries(p).map(([k, v]) => `<option value="${k}" ${giveSel === k ? "selected" : ""}>${v.label}</option>`).join("")}
            <option value="custom" ${giveSel === "custom" ? "selected" : ""}>Custom date…</option>
          </select>
        </label>
      </div>
      <input type="date" name="giveCustom" value="${giveSel === "custom" ? esc(give) : ""}" style="${giveSel === "custom" ? "" : "display:none;"}margin:-6px 0 14px" aria-label="Custom give date" />
      <div class="quick" style="margin:-6px 0 6px">${quick.map(([l, d]) => `<button type="button" data-quick-buy="${d}" aria-pressed="${obj.buyBy === d}">${l}</button>`).join("")}<button type="button" data-quick-buy="">Clear</button></div>
      ${inherit && (inherit.buyBy || inherit.giveDate) ? `<div class="hint" style="margin-bottom:12px">Blank dates use ${esc(inherit.name)}'s: ${[inherit.buyBy && "buy by " + shortDate(inherit.buyBy), inherit.giveDate && "give " + giveLabel(inherit.giveDate)].filter(Boolean).join(", ")}</div>` : ""}`;
  }
  function readDates(form) {
    const p = presets();
    const preset = form.givePreset.value;
    return { buyBy: form.buyBy.value || "", giveDate: preset === "custom" ? form.giveCustom.value || "" : preset ? p[preset].date : "" };
  }

  function cardSheet(c, prefill) {
    const isNew = !c;
    c = c || { page: "family", status: "todo", recipient: prefill?.recipient || "" };
    const k = cat(c);
    const isCat = c.page === "board";
    const names = [...new Set(familyCards().map((x) => x.recipient.trim()).filter(Boolean))].sort();
    const each = cardBudget({ ...c, budget: null });
    const metaBits = [];
    if (!isNew && c.addedBy) metaBits.push(`Added by ${esc(c.addedBy)}`);
    if (!isNew && c.movedBy) metaBits.push(`Moved to ${esc(LABEL[c.status] || "To buy")} by ${esc(c.movedBy)}${c.movedAt ? " · " + esc(fmtStamp(c.movedAt)) : ""}`);
    openSheet(`
      <form data-form="card" data-id="${esc(c.id || "")}">
        <h3 id="sheet-title">${isCat ? `${esc(k?.name || "")} #${c.number}` : isNew ? "Add a family gift" : esc(c.title)}
          ${!isCat && !isNew ? `<small>for ${esc(c.recipient)}</small>` : ""}</h3>
        ${metaBits.length ? `<p class="meta-line">${metaBits.join(" · ")}</p>` : ""}
        ${isNew ? "" : `<div class="status-pick" role="group" aria-label="Move to">${STATUSES.map((x) =>
          `<button type="button" data-act="move" data-id="${esc(c.id)}" data-v="${x.k}" aria-pressed="${(c.status || "todo") === x.k}">${x.label}</button>`).join("")}</div>`}
        ${isCat ? "" : `
          <label class="field"><span>For</span>
            <input name="recipient" required maxlength="60" list="recips" placeholder="e.g. Mama, Kuya Paolo" value="${esc(c.recipient || "")}" autocomplete="off" />
            <datalist id="recips">${names.map((n) => `<option value="${esc(n)}">`).join("")}</datalist></label>
          <label class="field"><span>Gift</span>
            <input name="title" required maxlength="120" placeholder="e.g. Engraved tumbler" value="${esc(c.title || "")}" autocomplete="off" /></label>`}
        ${isCat ? `<label class="field"><span>For (optional)</span>
            <input name="recipient" maxlength="60" placeholder="Who gets this one?" value="${esc(c.recipient || "")}" autocomplete="off" /></label>` : ""}
        <label class="field"><span>Store</span><input name="store" maxlength="60" placeholder="optional" value="${esc(c.store || "")}" autocomplete="off" /></label>
        <div class="row2">
          <label class="field"><span>Budget ₱</span><input name="budget" inputmode="decimal" placeholder="${isCat && each != null ? plain(each) + " (share of total)" : "optional"}" value="${c.budget ?? ""}" /></label>
          <label class="field"><span>Paid ₱</span><input name="price" inputmode="decimal" placeholder="once bought" value="${c.price ?? ""}" /></label>
        </div>
        ${dateFields(c, k)}
        <label class="field"><span>Notes</span><textarea name="notes" maxlength="600" placeholder="Scent, color, personalization…">${esc(c.notes || "")}</textarea></label>
        ${isNew ? `<input type="hidden" name="status" value="todo" />` : ""}
        <div class="actions">
          ${isNew ? "<span></span>" : `<button type="button" class="btn danger" data-act="delete-card" data-id="${esc(c.id)}">Delete</button>`}
          <div class="right">
            <button type="button" class="btn secondary" data-close>Cancel</button>
            <button class="btn green">${isNew ? "Add" : "Save"}</button>
          </div>
        </div>
      </form>`, isCat ? null : "input[name=recipient]");
  }

  function riceSheet(c, role) {
    const isNew = !c;
    c = c || { page: "rice", role: role || "housekeeping", status: "todo" };
    const def = doc.rice?.pricePerBag;
    const metaBits = [];
    if (!isNew && c.addedBy) metaBits.push(`Added by ${esc(c.addedBy)}`);
    if (!isNew && c.movedBy) metaBits.push(`Moved to ${esc(LABEL[c.status] || "To buy")} by ${esc(c.movedBy)}${c.movedAt ? " · " + esc(fmtStamp(c.movedAt)) : ""}`);
    openSheet(`
      <form data-form="rice" data-id="${esc(c.id || "")}">
        <h3 id="sheet-title">${isNew ? "Add a recipient" : c.recipient ? esc(c.recipient) : "5kg rice recipient"}<small>5kg rice · ${esc(ROLE_LABEL[c.role] || "Other staff")}</small></h3>
        ${metaBits.length ? `<p class="meta-line">${metaBits.join(" · ")}</p>` : ""}
        ${isNew ? "" : `<div class="status-pick" role="group" aria-label="Move to">${STATUSES.map((x) =>
          `<button type="button" data-act="move" data-id="${esc(c.id)}" data-v="${x.k}" aria-pressed="${(c.status || "todo") === x.k}">${x.label}</button>`).join("")}</div>`}
        <label class="field"><span>Name</span><input name="recipient" maxlength="60" placeholder="e.g. Ate Joy" value="${esc(c.recipient || "")}" autocomplete="off" /></label>
        <div class="row2">
          <label class="field"><span>Role</span><select name="role">${ROLES.map((r) => `<option value="${r.k}" ${c.role === r.k ? "selected" : ""}>${r.label}</option>`).join("")}</select></label>
          <label class="field"><span>₱ per bag</span><input name="price" inputmode="decimal" placeholder="${def != null ? plain(def) + " (default)" : "e.g. 320"}" value="${c.price ?? ""}" /></label>
        </div>
        <label class="field"><span>Note</span><input name="notes" maxlength="120" placeholder="optional — e.g. night shift, Tower 2" value="${esc(c.notes || "")}" autocomplete="off" /></label>
        <div class="actions">
          ${isNew ? "<span></span>" : `<button type="button" class="btn danger" data-act="delete-card" data-id="${esc(c.id)}">Delete</button>`}
          <div class="right">
            <button type="button" class="btn secondary" data-close>Cancel</button>
            <button class="btn green">${isNew ? "Add" : "Save"}</button>
          </div>
        </div>
      </form>`, "input[name=recipient]");
  }

  function riceSettingsSheet() {
    const n = riceCards().length;
    const def = doc.rice?.pricePerBag;
    openSheet(`
      <form data-form="rice-settings">
        <h3 id="sheet-title">5kg rice<small>${n} recipient${n === 1 ? "" : "s"}</small></h3>
        <label class="field"><span>Default ₱ per bag</span><input name="pricePerBag" inputmode="decimal" placeholder="e.g. 320" value="${def ?? ""}" /></label>
        <p class="hint" style="margin:-6px 0 12px">Used for every recipient without their own price.${def != null && n ? ` Total for ${n}: ${peso(def * n)}.` : ""}</p>
        <div class="actions"><span></span>
          <div class="right">
            <button type="button" class="btn secondary" data-close>Cancel</button>
            <button class="btn green">Save</button>
          </div>
        </div>
      </form>`, "input[name=pricePerBag]");
  }

  function categorySheet(k) {
    const isNew = !k;
    k = k || { name: "", budget: null };
    const n = isNew ? 0 : catCards(k.id).length;
    const todo = isNew ? 0 : catCards(k.id).filter((c) => c.status === "todo").length;
    openSheet(`
      <form data-form="category" data-id="${esc(k.id || "")}">
        <h3 id="sheet-title">${isNew ? "Add a category" : esc(k.name)}${!isNew ? `<small>${n} numbered cards</small>` : ""}</h3>
        ${!isNew && todo ? `<div class="bulk">Mark the next <input name="bulkN" inputmode="numeric" value="${Math.min(10, todo)}" aria-label="How many" /> of ${todo} to-buy as
          <button type="button" class="btn green" data-act="bulk-buy" data-id="${esc(k.id)}">Bought</button></div>` : ""}
        <label class="field"><span>Name</span><input name="name" required maxlength="60" value="${esc(k.name)}" placeholder="e.g. Ref magnets" autocomplete="off" /></label>
        <div class="row2">
          ${isNew ? `<label class="field"><span>How many</span><input name="count" inputmode="numeric" required value="10" /></label>` : ""}
          <label class="field"><span>Total budget ₱</span><input name="budget" inputmode="decimal" placeholder="optional" value="${k.budget ?? ""}" /></label>
        </div>
        ${!isNew && k.budget != null && n ? `<p class="hint" style="margin:-6px 0 12px">That's about ${peso(k.budget / n)} each.</p>` : ""}
        ${dateFields(k, null)}
        <div class="actions">
          ${isNew ? "<span></span>" : `<button type="button" class="btn danger" data-act="delete-category" data-id="${esc(k.id)}">Delete</button>`}
          <div class="right">
            <button type="button" class="btn secondary" data-close>Cancel</button>
            <button class="btn green">${isNew ? "Add" : "Save"}</button>
          </div>
        </div>
      </form>`);
  }

  function recipientSheet(key) {
    const cards = familyCards().filter((c) => recipKey(c.recipient) === key);
    const person = Object.values(doc.people || {}).find((p) => recipKey(p.name) === key);
    if (!cards.length && !person) return;
    const name = person ? person.name : cards[0].recipient.trim();
    openSheet(`
      <form data-form="recipient" data-key="${esc(key)}">
        <h3 id="sheet-title">For ${esc(name)}<small>${cards.length} gift${cards.length === 1 ? "" : "s"}</small></h3>
        <label class="field"><span>Name</span><input name="name" required maxlength="60" value="${esc(name)}" autocomplete="off" /></label>
        <div class="actions">
          <button type="button" class="btn danger" data-act="delete-recipient" data-key="${esc(key)}">Delete ${esc(name)}'s list</button>
          <div class="right">
            <button type="button" class="btn secondary" data-close>Cancel</button>
            <button class="btn green">Save</button>
          </div>
        </div>
      </form>`);
  }

  function whoSheet(first) {
    openSheet(`
      <div>
        <h3 id="sheet-title">${first ? "Welcome. Who's this?" : "Who are you?"}</h3>
        <p class="hint" style="font-size:14px;margin-top:-6px">So the list can show who added and moved each gift. Saved on this device only.</p>
        <div class="who-pick">${PEOPLE.map((n) => `<button type="button" class="btn ${me === n ? "green" : "secondary"}" data-act="pick-me" data-v="${n}">${n}</button>`).join("")}</div>
        ${first ? "" : `<button type="button" class="btn secondary block" data-close style="margin-top:10px">Cancel</button>`}
      </div>`);
    if (first) $sheet.querySelector(".sheet-backdrop").removeAttribute("data-close");
  }

  function shareSheet() {
    const url = shareUrl();
    openSheet(`
      <h3 id="sheet-title">Share this list</h3>
      <p style="margin-top:-4px">Send this link to your partner. Anyone with it can see and edit — no sign-up — so keep it between the two of you.</p>
      <div class="share-box"><code>${esc(url)}</code><button class="btn" data-act="copy-link" style="padding:7px 12px;font-size:14px">Copy</button></div>
      ${navigator.share ? `<button class="btn green block" data-act="native-share">Share via…</button>` : ""}
      <p class="hint" style="margin-top:12px">Tip: open it on your phone and choose “Add to Home Screen”.</p>
      <button class="btn secondary block" data-close style="margin-top:10px">Done</button>`);
  }

  // ---------- toast ----------
  let toastTimer;
  function toast(msg, undo) {
    $toast.innerHTML = `<span>${esc(msg)}</span>${undo ? `<button type="button">Undo</button>` : ""}`;
    $toast.hidden = false;
    if (undo) $toast.querySelector("button").onclick = () => { $toast.hidden = true; undo(); };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ($toast.hidden = true), undo ? 4500 : 2600);
  }

  // ---------- actions ----------
  function moveCard(id, status, quiet) {
    const c = doc.cards[id];
    if (!c || (c.status || "todo") === status) return;
    const prev = c.status || "todo", prevBy = c.movedBy || "", prevAt = c.movedAt || 0;
    const now = Date.now(), who = me;
    mutate((d) => { const x = d.cards[id]; if (x) { x.status = status; x.movedBy = who; x.movedAt = now; x.updatedAt = now; } });
    if (!quiet) {
      const name = c.page === "board" ? `#${c.number}` : c.page === "rice" ? (c.recipient || "Recipient") : `“${c.title}”`;
      toast(`${name} → ${LABEL[status]}`, () =>
        mutate((d) => { const x = d.cards[id]; if (x) { x.status = prev; x.movedBy = prevBy; x.movedAt = prevAt; x.updatedAt = Date.now(); } }));
    }
  }

  document.addEventListener("click", async (e) => {
    const quickBuy = e.target.closest("[data-quick-buy]");
    if (quickBuy) {
      const form = quickBuy.closest("form");
      form.buyBy.value = quickBuy.dataset.quickBuy;
      form.querySelectorAll("[data-quick-buy]").forEach((b) => b.setAttribute("aria-pressed", b === quickBuy && !!b.dataset.quickBuy));
      return;
    }
    if (e.target.closest("[data-close]")) return closeSheet();

    const el = e.target.closest("[data-act]");
    if (!el) return;
    const id = el.dataset.id;
    switch (el.dataset.act) {
      case "create-list": {
        listId = "xmas-" + randomHex(16);
        page = "board";
        history.replaceState(null, "", listHash("board"));
        localStorage.setItem(LS_LAST, listId);
        doc = emptyDoc();
        render();
        try { await putDoc(doc); lastJson = JSON.stringify(doc); } catch { toast("Couldn't create the list — try again."); }
        if (!me) whoSheet(true);
        startPolling();
        break;
      }
      case "who": return whoSheet(false);
      case "pick-me":
        me = el.dataset.v;
        localStorage.setItem(LS_ME, me);
        closeSheet();
        render();
        break;
      case "add-rice": return riceSheet(null, el.dataset.role);
      case "rice-settings": return riceSettingsSheet();
      case "share": return shareSheet();
      case "copy-link":
        try { await navigator.clipboard.writeText(shareUrl()); toast("Link copied!"); }
        catch { prompt("Copy this link:", shareUrl()); }
        break;
      case "native-share":
        navigator.share({ title: "Christmas gift list", url: shareUrl() }).catch(() => {});
        break;
      case "view":
        view = el.dataset.v;
        localStorage.setItem(LS_VIEW, view);
        render();
        break;
      case "cat-filter": catFilter = el.dataset.v; render(); break;
      case "status-filter": statusFilter = el.dataset.v; render(); break;
      case "col": mobileCol = el.dataset.v; render(); break;
      case "collapse": {
        const k = el.dataset.key;
        collapsed.has(k) ? collapsed.delete(k) : collapsed.add(k);
        localStorage.setItem(LS_COLLAPSED, JSON.stringify([...collapsed]));
        render();
        break;
      }
      case "expand": {
        const k = el.dataset.key;
        expanded.has(k) ? expanded.delete(k) : expanded.add(k);
        render();
        break;
      }
      case "cycle": {
        const c = doc.cards[id];
        if (c) moveCard(id, NEXT[c.status || "todo"]);
        break;
      }
      case "open-card": {
        const c = doc.cards[id];
        if (c) c.page === "rice" ? riceSheet(c) : cardSheet(c);
        break;
      }
      case "move": moveCard(id, el.dataset.v); closeSheet(); break;
      case "add-family": return cardSheet(null, { recipient: el.dataset.recipient || "" });
      case "edit-category": e.preventDefault(); if (doc.categories[id]) categorySheet(doc.categories[id]); break;
      case "add-category": return categorySheet(null);
      case "edit-recipient": return recipientSheet(id);
      case "add-card": {
        const cid = id + "-" + newId(), now = Date.now(), who = me;
        mutate((d) => {
          if (!d.categories[id]) return;
          const nums = Object.values(d.cards).filter((c) => c.categoryId === id).map((c) => c.number || 0);
          const number = Math.max(0, ...nums) + 1;
          d.cards[cid] = { id: cid, page: "board", categoryId: id, number, recipient: "", store: "", notes: "", budget: null, price: null,
            buyBy: "", giveDate: "", status: "todo", addedBy: who, createdAt: now, updatedAt: now };
        });
        toast(`Added a card to ${doc.categories[id]?.name}`);
        break;
      }
      case "bulk-buy": {
        const n = Math.max(0, parseInt(el.closest("form").bulkN.value, 10) || 0);
        const ids = catCards(id).filter((c) => c.status === "todo").sort((a, b) => a.number - b.number).slice(0, n).map((c) => c.id);
        if (!ids.length) return;
        const now = Date.now(), who = me;
        closeSheet();
        mutate((d) => { for (const cid of ids) { const x = d.cards[cid]; if (x && x.status === "todo") { x.status = "bought"; x.movedBy = who; x.movedAt = now; x.updatedAt = now; } } });
        toast(`${ids.length} marked bought`, () =>
          mutate((d) => { for (const cid of ids) { const x = d.cards[cid]; if (x && x.status === "bought" && x.movedAt === now) { x.status = "todo"; x.movedBy = ""; } } }));
        break;
      }
      case "delete-card": {
        const c = doc.cards[id];
        if (!c || !confirm(`Delete ${c.page === "board" ? "#" + c.number : c.page === "rice" ? c.recipient || "this recipient" : "“" + c.title + "”"}?`)) return;
        closeSheet();
        mutate((d) => { delete d.cards[id]; });
        toast("Deleted");
        break;
      }
      case "delete-category": {
        const k = doc.categories[id];
        if (!k || !confirm(`Delete ${k.name} and all ${catCards(id).length} of its cards?`)) return;
        closeSheet();
        if (catFilter === id) catFilter = "all";
        mutate((d) => { delete d.categories[id]; for (const [cid, c] of Object.entries(d.cards)) if (c.categoryId === id) delete d.cards[cid]; });
        break;
      }
      case "delete-recipient": {
        const key = el.dataset.key;
        const n = familyCards().filter((c) => recipKey(c.recipient) === key).length;
        if (!confirm(`Delete this person and their ${n} gift${n === 1 ? "" : "s"}?`)) return;
        closeSheet();
        mutate((d) => {
          for (const [cid, c] of Object.entries(d.cards)) if (c.page === "family" && recipKey(c.recipient) === key) delete d.cards[cid];
          for (const [pk, p] of Object.entries(d.people || {})) if (recipKey(p.name) === key) delete d.people[pk];
        });
        break;
      }
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$sheet.hidden && $sheet.querySelector("[data-close]")) return closeSheet();
    if ((e.key === "Enter" || e.key === " ") && e.target.matches?.('[role="button"][data-act]')) { e.preventDefault(); e.target.click(); }
  });

  document.addEventListener("change", (e) => {
    if (e.target.name === "givePreset") {
      const custom = e.target.form.giveCustom;
      custom.style.display = e.target.value === "custom" ? "" : "none";
      if (e.target.value === "custom") custom.focus();
    }
  });

  document.addEventListener("submit", (e) => {
    const form = e.target.closest("form[data-form]");
    if (!form) return;
    e.preventDefault();
    const kind = form.dataset.form;
    const now = Date.now();
    const who = me;

    if (kind === "rice") {
      const id = form.dataset.id || "rice-" + newId();
      const isNew = !form.dataset.id;
      const fields = {
        recipient: form.recipient.value.trim(),
        role: ROLE_LABEL[form.role.value] ? form.role.value : "other",
        price: parseMoney(form.price.value),
        notes: form.notes.value.trim(),
        updatedAt: now,
      };
      mutate((d) => {
        if (isNew) d.cards[id] = { id, page: "rice", status: "todo", addedBy: who, createdAt: now, ...fields };
        else if (d.cards[id]) Object.assign(d.cards[id], fields);
      });
      closeSheet();
      if (isNew) toast(`Added ${fields.recipient || "a recipient"}`);
      return;
    }

    if (kind === "rice-settings") {
      const v = parseMoney(form.pricePerBag.value);
      mutate((d) => { d.rice = d.rice || {}; d.rice.pricePerBag = v; });
      closeSheet();
      return;
    }

    if (kind === "card") {
      const id = form.dataset.id || "f-" + newId();
      const isNew = !form.dataset.id;
      const prev = doc.cards[id] || {};
      const isCat = prev.page === "board";
      const fields = {
        recipient: form.recipient.value.trim(),
        store: form.store.value.trim(),
        budget: parseMoney(form.budget.value),
        price: parseMoney(form.price.value),
        notes: form.notes.value.trim(),
        ...readDates(form),
        updatedAt: now,
      };
      if (!isCat) {
        fields.title = form.title.value.trim();
        if (!fields.title || !fields.recipient) return;
      }
      mutate((d) => {
        if (isNew) d.cards[id] = { id, page: "family", status: "todo", addedBy: who, createdAt: now, ...fields };
        else if (d.cards[id]) Object.assign(d.cards[id], fields);
      });
      closeSheet();
      if (isNew) toast(`Added for ${fields.recipient}`);
      return;
    }

    if (kind === "category") {
      const name = form.name.value.trim();
      if (!name) return;
      const isNew = !form.dataset.id;
      const id = form.dataset.id || "c" + newId();
      const fields = { name, budget: parseMoney(form.budget.value), ...readDates(form) };
      if (isNew) {
        const count = Math.min(200, Math.max(1, parseInt(form.count.value, 10) || 1));
        mutate((d) => {
          const order = Math.max(0, ...Object.values(d.categories).map((k) => k.order || 0)) + 1;
          d.categories[id] = { id, order, ...fields };
          for (let i = 1; i <= count; i++) {
            d.cards[`${id}-${i}`] = { id: `${id}-${i}`, page: "board", categoryId: id, number: i, recipient: "", store: "", notes: "",
              budget: null, price: null, buyBy: "", giveDate: "", status: "todo", addedBy: who, createdAt: now + i, updatedAt: now };
          }
        });
      } else {
        mutate((d) => { if (d.categories[id]) Object.assign(d.categories[id], fields); });
      }
      closeSheet();
      return;
    }

    if (kind === "recipient") {
      const key = form.dataset.key;
      const name = form.name.value.trim();
      if (!name) return;
      mutate((d) => {
        for (const c of Object.values(d.cards)) if (c.page === "family" && recipKey(c.recipient) === key) { c.recipient = name; c.updatedAt = now; }
        for (const p of Object.values(d.people || {})) if (recipKey(p.name) === key) p.name = name;
      });
      closeSheet();
    }
  });

  // ---------- drag and drop (mouse / trackpad) ----------
  document.addEventListener("dragstart", (e) => {
    const card = e.target.closest?.("[data-card]");
    if (!card) return;
    dragging = card.dataset.card;
    card.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", dragging);
  });
  document.addEventListener("dragover", (e) => {
    const col = e.target.closest?.("[data-drop]");
    if (!col || !dragging) return;
    e.preventDefault();
    document.querySelectorAll(".kcol.over").forEach((c) => c !== col && c.classList.remove("over"));
    col.classList.add("over");
  });
  document.addEventListener("dragleave", (e) => {
    const col = e.target.closest?.("[data-drop]");
    if (col && !col.contains(e.relatedTarget)) col.classList.remove("over");
  });
  document.addEventListener("drop", (e) => {
    const col = e.target.closest?.("[data-drop]");
    if (!col || !dragging) return;
    e.preventDefault();
    const id = dragging;
    dragging = null;
    moveCard(id, col.dataset.status);
  });
  document.addEventListener("dragend", () => {
    dragging = null;
    document.querySelectorAll(".kcol.over, .dragging").forEach((el) => el.classList.remove("over", "dragging"));
    if (renderQueued) { renderQueued = false; render(); }
  });

  // ---------- live updates ----------
  let pollTimer;
  function startPolling() {
    clearInterval(pollTimer);
    pollTimer = setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS);
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  window.addEventListener("focus", () => refresh());
  window.addEventListener("hashchange", () => {
    const h = readHash();
    if (h.listId && h.listId !== listId) {
      listId = h.listId; page = h.page; doc = null; lastJson = "";
      localStorage.setItem(LS_LAST, listId);
      boot();
    } else if (h.page !== page) {
      page = h.page;
      statusFilter = "all";
      render();
      scrollTo(0, 0);
    }
  });
  let lastWide = matchMedia("(pointer: fine)").matches;
  window.addEventListener("resize", () => {
    const w = matchMedia("(pointer: fine)").matches;
    if (w !== lastWide) { lastWide = w; render(); }
  });

  // ---------- boot ----------
  async function boot() {
    if (!listId) {
      const last = localStorage.getItem(LS_LAST);
      if (last) { listId = last; history.replaceState(null, "", listHash(page)); }
    }
    if (!listId) return renderWelcome();
    localStorage.setItem(LS_LAST, listId);
    await refresh(true);
    if (doc && !me) whoSheet(true);
    startPolling();
  }
  boot();
})();
