(() => {
  "use strict";

  const API = "https://textdb.dev/api/data/";
  const TZ = "Asia/Manila";
  const POLL_MS = 5000;
  const SOON_DAYS = 3;
  const LS_ME = "giftlist:me";
  const LS_LAST = "giftlist:last";

  const $app = document.getElementById("app");
  const $sheet = document.getElementById("sheet");
  const $sheetBody = document.getElementById("sheet-body");
  const $toast = document.getElementById("toast");

  let listId = readListId();
  let doc = null;
  let lastJson = "";
  let me = localStorage.getItem(LS_ME) || "";
  let filter = "all";
  let syncState = "idle";
  let writeChain = Promise.resolve();
  let pending = 0;

  // ---------- utils ----------
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function randomHex(bytes) {
    const a = new Uint8Array(bytes);
    crypto.getRandomValues(a);
    return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  const newId = () => randomHex(6);

  function readListId() {
    const m = location.hash.match(/list=([a-z0-9-]{16,})/i);
    return m ? m[1] : "";
  }
  function shareUrl() {
    return location.origin + location.pathname + "#list=" + listId;
  }

  const peso = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", maximumFractionDigits: 0 });
  const money = (n) => peso.format(n || 0);
  function parseMoney(v) {
    const n = parseFloat(String(v || "").replace(/[^\d.]/g, ""));
    return Number.isFinite(n) ? n : null;
  }

  // ---------- dates (all in Manila time) ----------
  function todayISO() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }
  function isoToUTC(iso) {
    const [y, m, d] = iso.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  }
  function daysUntil(iso) {
    return Math.round((isoToUTC(iso) - isoToUTC(todayISO())) / 864e5);
  }
  function addDays(iso, n) {
    return new Date(isoToUTC(iso) + n * 864e5).toISOString().slice(0, 10);
  }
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
  function giveLabel(iso) {
    if (!iso) return "";
    const p = Object.values(presets()).find((x) => x.date === iso);
    return p ? p.label : fmtDate(iso);
  }
  function dueInfo(iso) {
    if (!iso) return null;
    const d = daysUntil(iso);
    if (d < 0) return { cls: "overdue", text: `Overdue · was ${fmtDate(iso)}`, d };
    if (d === 0) return { cls: "soon", text: "Buy today!", d };
    if (d === 1) return { cls: "soon", text: "Buy by tomorrow", d };
    if (d <= SOON_DAYS) return { cls: "soon", text: `Buy in ${d} days · ${fmtDate(iso)}`, d };
    return { cls: "", text: `Buy by ${fmtDate(iso)}`, d };
  }

  // ---------- data ----------
  function emptyDoc() {
    return { v: 1, title: "Our Christmas Gift List", recipients: {}, gifts: {}, updatedAt: Date.now() };
  }
  function normalize(d) {
    d = d && typeof d === "object" ? d : emptyDoc();
    d.recipients = d.recipients || {};
    d.gifts = d.gifts || {};
    d.title = d.title || "Our Christmas Gift List";
    return d;
  }
  const effBuyBy = (g) => g.buyBy || doc.recipients[g.recipientId]?.buyBy || "";
  const effGive = (g) => g.giveDate || doc.recipients[g.recipientId]?.giveDate || "";
  const giftsOf = (rid) => Object.values(doc.gifts).filter((g) => g.recipientId === rid);

  async function fetchDoc() {
    const r = await fetch(API + encodeURIComponent(listId), { cache: "no-store" });
    if (!r.ok) throw new Error("load failed " + r.status);
    const t = (await r.text()).trim();
    if (!t) return null;
    return normalize(JSON.parse(t));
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
  // server copy right before saving so two people editing at once don't
  // overwrite each other's unrelated changes. `fn` must be deterministic.
  function mutate(fn) {
    fn(doc);
    render();
    pending++;
    setSync("saving");
    writeChain = writeChain
      .then(async () => {
        const remote = (await fetchDoc()) || emptyDoc();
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
        render();
      }
      if (syncState === "error" || syncState === "idle") setSync("saved");
    } catch (e) {
      console.error(e);
      setSync("error");
      if (!doc) {
        $app.innerHTML = `<div class="empty"><div class="big">📡</div><h2>Can't reach the list</h2><p>Check your connection, then <a href="">reload</a>.</p></div>`;
      }
    }
  }

  function setSync(s) {
    syncState = s;
    const el = document.getElementById("sync");
    if (!el) return;
    el.className = "sync" + (s === "error" ? " err" : "");
    el.textContent = s === "saving" ? "Saving…" : s === "error" ? "Offline" : "Synced";
  }

  // ---------- render ----------
  function summary() {
    const gifts = Object.values(doc.gifts);
    const bought = gifts.filter((g) => g.bought);
    const budget = gifts.reduce((s, g) => s + (g.budget || 0), 0);
    const spent = bought.reduce((s, g) => s + (g.price ?? g.budget ?? 0), 0);
    let overdue = 0, soon = 0;
    for (const g of gifts) {
      if (g.bought) continue;
      const i = dueInfo(effBuyBy(g));
      if (i?.cls === "overdue") overdue++;
      else if (i?.cls === "soon") soon++;
    }
    return { total: gifts.length, bought: bought.length, budget, spent, overdue, soon };
  }

  function recipientSortKey(r) {
    const gifts = giftsOf(r.id);
    const open = gifts.filter((g) => !g.bought);
    if (gifts.length && !open.length) return [2, "", r.name.toLowerCase()];
    const dates = (open.length ? open.map(effBuyBy) : [r.buyBy]).filter(Boolean).sort();
    return dates.length ? [0, dates[0], r.name.toLowerCase()] : [1, "", r.name.toLowerCase()];
  }
  function cmpKeys(a, b) {
    for (let i = 0; i < a.length; i++) {
      if (a[i] < b[i]) return -1;
      if (a[i] > b[i]) return 1;
    }
    return 0;
  }
  function giftSortKey(g) {
    const d = effBuyBy(g);
    return [g.bought ? 2 : d ? 0 : 1, d, String(g.createdAt || 0).padStart(15, "0")];
  }
  function matchesFilter(g) {
    if (filter === "todo") return !g.bought;
    if (filter === "bought") return !!g.bought;
    if (filter === "urgent") {
      const i = !g.bought && dueInfo(effBuyBy(g));
      return !!i && (i.cls === "overdue" || i.cls === "soon");
    }
    return true;
  }

  function render() {
    if (!listId) return renderWelcome();
    if (!doc) return;
    const s = summary();
    const daysToXmas = daysUntil(presets().day.date);
    const countdown =
      daysToXmas > 1 ? `<strong>${daysToXmas} sleeps</strong> until Christmas` :
      daysToXmas === 1 ? `<strong>Christmas Eve</strong> is today!` :
      daysToXmas === 0 ? `<strong>Merry Christmas!</strong>` : `See you next Christmas`;
    const pct = s.total ? Math.round((s.bought / s.total) * 100) : 0;

    const recipients = Object.values(doc.recipients)
      .map((r) => ({ r, k: recipientSortKey(r) }))
      .sort((a, b) => cmpKeys(a.k, b.k))
      .map((x) => x.r);

    const cards = recipients
      .map((r) => {
        const all = giftsOf(r.id);
        const shown = all.filter(matchesFilter).sort((a, b) => cmpKeys(giftSortKey(a), giftSortKey(b)));
        if (filter !== "all" && !shown.length && !(filter === "todo" && !all.length)) return "";
        return recipientCard(r, all, shown);
      })
      .join("");

    const alerts = [];
    if (s.overdue) alerts.push(`<span class="alert-pill overdue">⚠️ ${s.overdue} overdue</span>`);
    if (s.soon) alerts.push(`<span class="alert-pill soon">⏰ ${s.soon} due within ${SOON_DAYS} days</span>`);
    if (!s.overdue && !s.soon && s.total && s.bought < s.total) alerts.push(`<span class="alert-pill ok">✓ Nothing urgent</span>`);
    if (s.total && s.bought === s.total) alerts.push(`<span class="alert-pill ok">🎉 Every gift is bought!</span>`);

    $app.innerHTML = `
      <header class="top">
        <button class="me-chip" data-act="who" title="Change who you are"><span class="dot"></span>${me ? esc(me) : "Who are you?"}</button>
        <span id="sync" class="sync">Synced</span>
        <button class="icon-btn" data-act="share">Share 🔗</button>
      </header>

      <section class="hero">
        <div class="garland" aria-hidden="true">🎄✨🎁✨🎄</div>
        <h1>${esc(doc.title)}</h1>
        <p class="sub">${countdown}</p>
      </section>

      <section class="summary" aria-label="Summary">
        <div class="stat"><div class="label">Bought</div><div class="value">${s.bought} <small>of ${s.total}</small></div></div>
        <div class="stat"><div class="label">Left to buy</div><div class="value">${s.total - s.bought}</div></div>
        <div class="stat"><div class="label">Budget</div><div class="value">${money(s.budget)}</div></div>
        <div class="stat ${s.budget && s.spent > s.budget ? "over" : ""}"><div class="label">Spent</div><div class="value">${money(s.spent)}</div></div>
        <div class="bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
      </section>
      ${alerts.length ? `<div class="alerts">${alerts.join("")}</div>` : ""}

      ${recipients.length ? `
      <nav class="filters" aria-label="Filter gifts">
        ${[["all", "All"], ["todo", "To buy"], ["urgent", "Due soon"], ["bought", "Bought"]]
          .map(([k, l]) => `<button data-act="filter" data-filter="${k}" aria-pressed="${filter === k}">${l}</button>`).join("")}
      </nav>` : ""}

      ${cards || (recipients.length
        ? `<div class="empty"><div class="big">🦌</div><h2>Nothing here</h2><p>No gifts match this filter.</p></div>`
        : `<div class="empty"><div class="big">🎅</div><h2>Who are we shopping for?</h2><p>Add the first person, then jot down gift ideas for them.</p><button class="btn" data-act="add-recipient">+ Add a person</button></div>`)}

      <button class="fab" data-act="add-recipient">＋ Add a person</button>
    `;
    setSync(syncState === "idle" ? "saved" : syncState);
  }

  function recipientCard(r, all, shown) {
    const done = all.filter((g) => g.bought).length;
    const allDone = all.length && done === all.length;
    const meta = [];
    if (r.buyBy) {
      const i = dueInfo(r.buyBy);
      meta.push(`<span class="tag ${allDone ? "" : i.cls}">🛍️ ${allDone ? "Buy by " + fmtDate(r.buyBy) : esc(i.text)}</span>`);
    }
    if (r.giveDate) meta.push(`<span class="tag">🎀 Give ${esc(giveLabel(r.giveDate))}</span>`);
    if (r.addedBy) meta.push(`<span class="tag by">added by ${esc(r.addedBy)}</span>`);
    return `
      <article class="recipient">
        <div class="r-head">
          <div class="r-name">
            <h2>${esc(r.name)}</h2>
            ${meta.length ? `<div class="r-meta">${meta.join("")}</div>` : ""}
          </div>
          <span class="r-count">${allDone ? "✅ " : ""}${done}/${all.length}</span>
          <button class="r-edit" data-act="edit-recipient" data-id="${r.id}">Edit</button>
        </div>
        ${r.note ? `<div class="r-note">${esc(r.note)}</div>` : ""}
        ${shown.length ? `<ul class="gifts">${shown.map(giftRow).join("")}</ul>` : ""}
        <button class="add-gift" data-act="add-gift" data-rid="${r.id}">+ Add a gift idea for ${esc(r.name)}</button>
      </article>`;
  }

  function giftRow(g) {
    const tags = [];
    if (!g.bought) {
      const i = dueInfo(effBuyBy(g));
      if (i) tags.push(`<span class="tag ${i.cls}">${i.cls === "overdue" ? "⚠️" : i.cls === "soon" ? "⏰" : "🛍️"} ${esc(i.text)}</span>`);
    }
    const give = effGive(g);
    if (give) tags.push(`<span class="tag">🎀 ${esc(giveLabel(give))}</span>`);
    if (g.bought && g.price != null) tags.push(`<span class="tag money">Paid ${money(g.price)}</span>`);
    else if (g.budget != null) tags.push(`<span class="tag money">Budget ${money(g.budget)}</span>`);
    const who = g.bought && g.boughtBy ? `bought by ${esc(g.boughtBy)}` : g.addedBy ? `added by ${esc(g.addedBy)}` : "";
    if (who) tags.push(`<span class="tag by">${who}</span>`);
    return `
      <li class="gift ${g.bought ? "bought" : ""}">
        <button class="check" data-act="toggle-bought" data-id="${g.id}" aria-label="${g.bought ? "Mark not bought" : "Mark bought"}: ${esc(g.title)}">
          <svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>
        </button>
        <div class="g-body">
          <button class="g-main" data-act="edit-gift" data-id="${g.id}">
            <div class="g-title">${esc(g.title)}</div>
            ${g.notes ? `<div class="g-notes">${esc(g.notes)}</div>` : ""}
          </button>
          <div class="g-meta">${tags.join("")}</div>
          ${g.bought ? `<div class="g-toggles">
            <button class="toggle" data-act="toggle-flag" data-flag="wrapped" data-id="${g.id}" aria-pressed="${!!g.wrapped}">${g.wrapped ? "✓ " : ""}Wrapped</button>
            <button class="toggle" data-act="toggle-flag" data-flag="given" data-id="${g.id}" aria-pressed="${!!g.given}">${g.given ? "✓ " : ""}Given</button>
          </div>` : ""}
        </div>
      </li>`;
  }

  function renderWelcome() {
    $app.innerHTML = `
      <section class="welcome">
        <div class="big">🎁</div>
        <h1>Our Christmas Gift List</h1>
        <p>One shared list for the two of you. Add people, gift ideas, budgets and buy-by dates, then tick things off together.</p>
        <button class="btn" data-act="create-list">Start a new shared list</button>
        <p class="hint" style="margin-top:16px">Already have a link? Just open it — no account needed.</p>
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

  function dateFields(prefix, obj, inheritFrom) {
    const p = presets();
    const give = obj.giveDate || "";
    const giveSel = give ? Object.keys(p).find((k) => p[k].date === give) || "custom" : "";
    const inheritHint = (label, v) => (v ? `<div class="hint">Leave blank to use ${esc(inheritFrom)}'s ${label}: ${esc(label === "give date" ? giveLabel(v) : fmtDate(v))}</div>` : "");
    const parent = inheritFrom ? doc.recipients[obj.recipientId] || {} : {};
    const t = todayISO();
    const quick = [
      ["In 3 days", addDays(t, 3)],
      ["Dec 15", `${christmasYear()}-12-15`],
      ["Dec 20", `${christmasYear()}-12-20`],
      ["Dec 23", `${christmasYear()}-12-23`],
    ].filter(([, d]) => d >= t);
    return `
      <label class="field"><span>Buy by</span>
        <input type="date" name="buyBy" value="${esc(obj.buyBy || "")}" />
        <div class="chips">${quick.map(([l, d]) => `<button type="button" data-quick-buy="${d}" aria-pressed="${obj.buyBy === d}">${l}</button>`).join("")}
          <button type="button" data-quick-buy="">Clear</button></div>
        ${inheritFrom ? inheritHint("buy-by date", parent.buyBy) : ""}
      </label>
      <label class="field"><span>Give on</span>
        <select name="givePreset">
          <option value="">${inheritFrom ? "—" : "No date yet"}</option>
          ${Object.entries(p).map(([k, v]) => `<option value="${k}" ${giveSel === k ? "selected" : ""}>${v.label} (${fmtDate(v.date)})</option>`).join("")}
          <option value="custom" ${giveSel === "custom" ? "selected" : ""}>Custom date…</option>
        </select>
        <input type="date" name="giveCustom" value="${giveSel === "custom" ? esc(give) : ""}" style="margin-top:8px;${giveSel === "custom" ? "" : "display:none"}" />
        ${inheritFrom ? inheritHint("give date", parent.giveDate) : ""}
      </label>`;
  }
  function readDates(form) {
    const p = presets();
    const preset = form.givePreset.value;
    return {
      buyBy: form.buyBy.value || "",
      giveDate: preset === "custom" ? form.giveCustom.value || "" : preset ? p[preset].date : "",
    };
  }

  function recipientSheet(r) {
    const isNew = !r;
    r = r || {};
    openSheet(`
      <form data-form="recipient" data-id="${esc(r.id || "")}">
        <h3 id="sheet-title">${isNew ? "Add a person" : "Edit " + esc(r.name)}</h3>
        <label class="field"><span>Name</span>
          <input name="name" required maxlength="60" placeholder="e.g. Mama, Kuya Paolo, Lola" value="${esc(r.name || "")}" autocomplete="off" /></label>
        ${dateFields("r", r, null)}
        <div class="hint" style="margin:-4px 0 12px">These dates apply to all of their gifts unless a gift has its own.</div>
        <label class="field"><span>Notes (optional)</span>
          <textarea name="note" maxlength="400" placeholder="Sizes, likes, things to avoid…">${esc(r.note || "")}</textarea></label>
        <div class="actions">
          ${isNew ? "<span></span>" : `<button type="button" class="btn danger" data-act="delete-recipient" data-id="${r.id}">Delete</button>`}
          <div class="right">
            <button type="button" class="btn secondary" data-close>Cancel</button>
            <button class="btn">${isNew ? "Add" : "Save"}</button>
          </div>
        </div>
      </form>`, "input[name=name]");
  }

  function giftSheet(g, rid) {
    const isNew = !g;
    g = g || { recipientId: rid };
    const r = doc.recipients[g.recipientId] || {};
    const people = Object.values(doc.recipients).sort((a, b) => a.name.localeCompare(b.name));
    openSheet(`
      <form data-form="gift" data-id="${esc(g.id || "")}">
        <h3 id="sheet-title">${isNew ? "Gift idea for " + esc(r.name) : "Edit gift"}</h3>
        <label class="field"><span>Gift</span>
          <input name="title" required maxlength="120" placeholder="e.g. Cozy pajamas, Lego set" value="${esc(g.title || "")}" autocomplete="off" /></label>
        ${isNew ? `<input type="hidden" name="recipientId" value="${esc(g.recipientId)}" />` : `
        <label class="field"><span>For</span>
          <select name="recipientId">${people.map((p) => `<option value="${p.id}" ${p.id === g.recipientId ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>`}
        <div class="row">
          <label class="field"><span>Budget (₱)</span>
            <input name="budget" inputmode="decimal" placeholder="optional" value="${g.budget ?? ""}" /></label>
          <label class="field"><span>Actual price (₱)</span>
            <input name="price" inputmode="decimal" placeholder="once bought" value="${g.price ?? ""}" /></label>
        </div>
        ${dateFields("g", g, r.name || "this person")}
        <label class="field"><span>Notes / link (optional)</span>
          <textarea name="notes" maxlength="600" placeholder="Size, color, where to buy…">${esc(g.notes || "")}</textarea></label>
        <div class="checks">
          <label><input type="checkbox" name="bought" ${g.bought ? "checked" : ""}/> Bought</label>
          <label><input type="checkbox" name="wrapped" ${g.wrapped ? "checked" : ""}/> Wrapped</label>
          <label><input type="checkbox" name="given" ${g.given ? "checked" : ""}/> Given</label>
        </div>
        ${!isNew && g.addedBy ? `<div class="hint" style="margin:-4px 0 10px">Added by ${esc(g.addedBy)}${g.boughtBy && g.bought ? ` · bought by ${esc(g.boughtBy)}` : ""}</div>` : ""}
        <div class="actions">
          ${isNew ? "<span></span>" : `<button type="button" class="btn danger" data-act="delete-gift" data-id="${g.id}">Delete</button>`}
          <div class="right">
            <button type="button" class="btn secondary" data-close>Cancel</button>
            <button class="btn">${isNew ? "Add gift" : "Save"}</button>
          </div>
        </div>
      </form>`, "input[name=title]");
  }

  function whoSheet(first) {
    const names = new Set();
    Object.values(doc?.gifts || {}).forEach((g) => { g.addedBy && names.add(g.addedBy); g.boughtBy && names.add(g.boughtBy); });
    Object.values(doc?.recipients || {}).forEach((r) => r.addedBy && names.add(r.addedBy));
    names.add("Dee");
    openSheet(`
      <form data-form="who">
        <h3 id="sheet-title">${first ? "Hi! Who's shopping? 🎅" : "Who are you?"}</h3>
        <p class="hint" style="font-size:14px;margin-top:-6px">So we can show who added and bought each gift. Saved on this device only.</p>
        <label class="field"><span>Your name</span>
          <input name="me" required maxlength="30" value="${esc(me)}" placeholder="Your name" autocomplete="given-name" />
          <div class="chips">${[...names].map((n) => `<button type="button" data-pick-name="${esc(n)}">${esc(n)}</button>`).join("")}</div>
        </label>
        <button class="btn block">Let's go</button>
      </form>`, "input[name=me]");
    if (first) $sheet.querySelector(".sheet-backdrop").removeAttribute("data-close");
  }

  function shareSheet() {
    const url = shareUrl();
    openSheet(`
      <h3 id="sheet-title">Share this list</h3>
      <p style="margin-top:-4px">Send this link to your partner. Anyone with it can see and edit the list — no sign-up needed — so keep it between the two of you (and away from the people on it!).</p>
      <div class="share-box"><code>${esc(url)}</code><button class="btn" data-act="copy-link" style="padding:8px 12px;font-size:14px">Copy</button></div>
      ${navigator.share ? `<button class="btn block" data-act="native-share">Share via…</button>` : ""}
      <p class="hint" style="margin-top:12px">Tip: on your phone, open the link and choose “Add to Home Screen” for one-tap access.</p>
      <button class="btn secondary block" data-close style="margin-top:10px">Done</button>`);
  }

  // ---------- toast ----------
  let toastTimer;
  function toast(msg) {
    $toast.textContent = msg;
    $toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ($toast.hidden = true), 2600);
  }

  // ---------- events ----------
  document.addEventListener("click", async (e) => {
    const quickBuy = e.target.closest("[data-quick-buy]");
    if (quickBuy) {
      const form = quickBuy.closest("form");
      form.buyBy.value = quickBuy.dataset.quickBuy;
      form.querySelectorAll("[data-quick-buy]").forEach((b) => b.setAttribute("aria-pressed", b === quickBuy && !!b.dataset.quickBuy));
      return;
    }
    const pick = e.target.closest("[data-pick-name]");
    if (pick) {
      const input = pick.closest("form").me;
      input.value = pick.dataset.pickName;
      return;
    }
    if (e.target.closest("[data-close]")) return closeSheet();

    const el = e.target.closest("[data-act]");
    if (!el) return;
    const id = el.dataset.id;
    switch (el.dataset.act) {
      case "create-list": {
        listId = "xmas-" + randomHex(16);
        history.replaceState(null, "", "#list=" + listId);
        localStorage.setItem(LS_LAST, listId);
        doc = emptyDoc();
        render();
        try { await putDoc(doc); lastJson = JSON.stringify(doc); } catch { toast("Couldn't create the list — try again."); }
        if (!me) whoSheet(true);
        startPolling();
        break;
      }
      case "who": return whoSheet(false);
      case "share": return shareSheet();
      case "copy-link":
        try { await navigator.clipboard.writeText(shareUrl()); toast("Link copied!"); }
        catch { prompt("Copy this link:", shareUrl()); }
        break;
      case "native-share":
        navigator.share({ title: doc.title, text: "Our shared Christmas gift list 🎁", url: shareUrl() }).catch(() => {});
        break;
      case "filter":
        filter = el.dataset.filter;
        render();
        break;
      case "add-recipient": return recipientSheet(null);
      case "edit-recipient": return recipientSheet(doc.recipients[id]);
      case "add-gift": return giftSheet(null, el.dataset.rid);
      case "edit-gift": return giftSheet(doc.gifts[id]);
      case "toggle-bought": {
        const g = doc.gifts[id];
        if (!g) return;
        const val = !g.bought, now = Date.now(), who = me;
        mutate((d) => {
          const x = d.gifts[id];
          if (!x) return;
          x.bought = val;
          x.boughtBy = val ? who : "";
          if (!val) { x.wrapped = false; x.given = false; }
          x.updatedAt = now;
        });
        if (val) toast(`Crossed off “${g.title}” 🎉`);
        break;
      }
      case "toggle-flag": {
        const flag = el.dataset.flag;
        const g = doc.gifts[id];
        if (!g) return;
        const val = !g[flag], now = Date.now();
        mutate((d) => { const x = d.gifts[id]; if (x) { x[flag] = val; x.updatedAt = now; } });
        break;
      }
      case "delete-gift": {
        const g = doc.gifts[id];
        if (!g || !confirm(`Delete “${g.title}”?`)) return;
        closeSheet();
        mutate((d) => { delete d.gifts[id]; });
        toast("Gift deleted");
        break;
      }
      case "delete-recipient": {
        const r = doc.recipients[id];
        const n = giftsOf(id).length;
        if (!r || !confirm(`Delete ${r.name}${n ? ` and their ${n} gift${n > 1 ? "s" : ""}` : ""}?`)) return;
        closeSheet();
        mutate((d) => {
          delete d.recipients[id];
          for (const [gid, g] of Object.entries(d.gifts)) if (g.recipientId === id) delete d.gifts[gid];
        });
        toast(`${r.name} removed`);
        break;
      }
    }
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

    if (kind === "who") {
      me = form.me.value.trim().slice(0, 30);
      if (!me) return;
      localStorage.setItem(LS_ME, me);
      closeSheet();
      render();
      return;
    }

    if (kind === "recipient") {
      const name = form.name.value.trim();
      if (!name) return;
      const id = form.dataset.id || newId();
      const isNew = !form.dataset.id;
      const fields = { name, note: form.note.value.trim(), ...readDates(form), updatedAt: now };
      const who = me;
      mutate((d) => {
        if (isNew) d.recipients[id] = { id, createdAt: now, addedBy: who, ...fields };
        else if (d.recipients[id]) Object.assign(d.recipients[id], fields);
      });
      closeSheet();
      if (isNew) toast(`Added ${name}. Now add a gift idea!`);
      return;
    }

    if (kind === "gift") {
      const title = form.title.value.trim();
      if (!title) return;
      const id = form.dataset.id || newId();
      const isNew = !form.dataset.id;
      const prev = doc.gifts[id] || {};
      const bought = form.bought.checked;
      const fields = {
        title,
        recipientId: form.recipientId.value,
        budget: parseMoney(form.budget.value),
        price: parseMoney(form.price.value),
        notes: form.notes.value.trim(),
        ...readDates(form),
        bought,
        boughtBy: bought ? (prev.bought ? prev.boughtBy || me : me) : "",
        wrapped: form.wrapped.checked,
        given: form.given.checked,
        updatedAt: now,
      };
      const who = me;
      mutate((d) => {
        if (isNew) d.gifts[id] = { id, createdAt: now, addedBy: who, ...fields };
        else if (d.gifts[id]) Object.assign(d.gifts[id], fields);
      });
      closeSheet();
      return;
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$sheet.hidden && $sheet.querySelector("[data-close]")) closeSheet();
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
    const id = readListId();
    if (id && id !== listId) { listId = id; doc = null; lastJson = ""; localStorage.setItem(LS_LAST, id); boot(); }
  });

  // ---------- boot ----------
  async function boot() {
    if (!listId) {
      const last = localStorage.getItem(LS_LAST);
      if (last) {
        listId = last;
        history.replaceState(null, "", "#list=" + listId);
      }
    }
    if (!listId) return renderWelcome();
    localStorage.setItem(LS_LAST, listId);
    await refresh(true);
    if (doc && !me) whoSheet(true);
    startPolling();
  }
  boot();
})();
