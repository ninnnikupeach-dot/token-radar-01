"use strict";

(function () {
  const DATA = window.RADAR_DATA;
  const boot = document.getElementById("boot");
  const boardView = document.getElementById("board-view");
  const detailView = document.getElementById("detail-view");
  const body = document.getElementById("board-body");
  const form = document.getElementById("filter-form");
  const qInput = document.getElementById("q");
  const categoryEl = document.getElementById("category");
  const chainEl = document.getElementById("chain");
  const sortEl = document.getElementById("sort");
  const watchEl = document.getElementById("watch");
  const matchCount = document.getElementById("match-count");

  if (!DATA || !Array.isArray(DATA.rows)) {
    boot.textContent = "Radar data did not load. Run main.ts so data.js sits beside the dashboard folder.";
    return;
  }

  const bySlug = new Map(DATA.rows.map(function (row) { return [row.slug, row]; }));
  let lastOpened = null;

  fillHeader();
  fillMultiples();
  fillStrips();
  fillOptions();
  bind();
  applyHash();
  window.addEventListener("hashchange", applyHash);

  function fillHeader() {
    document.getElementById("asof").textContent = "As of " + DATA.as_of + " · model " + DATA.model_version;
    document.getElementById("source-line").textContent = DATA.source || "";
    document.getElementById("stat-scanned").textContent = String(DATA.protocols_scanned);
    document.getElementById("stat-ranked").textContent = String(DATA.board_size);
    document.getElementById("stat-screened").textContent = String(DATA.screened_out);
    document.getElementById("screened-count").textContent = String(DATA.screened_out);
    document.getElementById("stat-watch").textContent = String(DATA.watchlist_size);
    document.getElementById("stat-mult").textContent = formatMultiple(categoryMedian());
    document.getElementById("floor-note").textContent = usd(DATA.floor_usd);
    document.title = "Token Radar";
  }

  function categoryMedian() {
    const values = DATA.multiples
      .filter(function (row) { return row.category !== "Global" && row.peers >= 3; })
      .map(function (row) { return row.multiple; });
    return median(values);
  }

  function fillMultiples() {
    const tbody = document.getElementById("multiples-body");
    tbody.replaceChildren();
    DATA.multiples.forEach(function (row) {
      const tr = document.createElement("tr");
      tr.append(
        cell("td", row.category, ""),
        cell("td", formatMultiple(row.multiple), "num"),
        cell("td", peerLabel(row), "num"),
      );
      tbody.append(tr);
    });
  }

  function peerLabel(row) {
    if (row.category !== "Global" && row.peers < 3) return String(row.peers) + " (global median)";
    return String(row.peers);
  }

  function fillStrips() {
    const early = DATA.rows.filter(function (row) {
      return row.age_days != null && row.age_days <= 365;
    }).slice(0, DATA.early_size);
    document.getElementById("early-count").textContent = String(early.length);
    const earlyList = document.getElementById("early-strip");
    earlyList.replaceChildren();
    early.forEach(function (row) {
      const li = document.createElement("li");
      const link = document.createElement("a");
      link.className = "card";
      link.href = "#detail=" + encodeURIComponent(row.slug);
      link.dataset.slug = row.slug;
      link.append(
        p("tag", "Early"),
        p("who", row.name),
        p("meta", catText(row.category) + " · " + ageText(row.age_days)),
        p("figs", usd(row.implied_value_usd) + " · score " + row.score.toFixed(2)),
      );
      li.append(link);
      earlyList.append(li);
    });

    document.getElementById("live-count").textContent = String(DATA.live_size);
    const liveList = document.getElementById("live-strip");
    liveList.replaceChildren();
    DATA.live.forEach(function (row) {
      const li = document.createElement("li");
      const card = document.createElement("article");
      card.className = "card";
      card.append(
        p("tag", "Token live"),
        p("who", row.name),
        p("meta", catText(row.category) + " · " + chainBrief(row.chains)),
        p("figs", "TVL " + usd(row.tvl_usd) + " · mcap " + usd(row.mcap_usd)),
      );
      li.append(card);
      liveList.append(li);
    });
  }

  function fillOptions() {
    const categories = unique(DATA.rows.map(function (row) { return row.category; }).filter(Boolean)).sort(cmpText);
    categories.forEach(function (name) {
      categoryEl.append(option(name, name));
    });
    const chains = [];
    const seen = new Set();
    DATA.rows.forEach(function (row) {
      row.chains.forEach(function (chain) {
        if (!seen.has(chain)) {
          seen.add(chain);
          chains.push(chain);
        }
      });
    });
    chains.sort(cmpText);
    chains.forEach(function (name) {
      chainEl.append(option(name, name));
    });
  }

  function bind() {
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      renderTable();
    });
    qInput.addEventListener("input", renderTable);
    chainEl.addEventListener("change", renderTable);
    sortEl.addEventListener("change", renderTable);
    watchEl.addEventListener("change", renderTable);
    categoryEl.addEventListener("change", onCategory);
    document.getElementById("back").addEventListener("click", function () {
      const cat = categoryEl.value;
      location.hash = cat ? "filter=" + encodeURIComponent(cat) : "board";
    });
    body.addEventListener("click", function (event) {
      const rowEl = event.target.closest("tr");
      if (!rowEl || event.target.closest("a")) return;
      const slug = rowEl.dataset.slug;
      if (slug) location.hash = "detail=" + encodeURIComponent(slug);
    });
  }

  function onCategory() {
    if (!detailView.hidden) {
      renderTable();
      return;
    }
    const cat = categoryEl.value;
    const next = cat ? "filter=" + encodeURIComponent(cat) : "board";
    if (currentHash() !== next) {
      location.hash = next;
      return;
    }
    renderTable();
  }

  function applyHash() {
    const params = new URLSearchParams(currentHash());
    const filter = params.get("filter");
    if (filter) selectIfPresent(categoryEl, filter);
    const slug = params.get("detail");
    const row = slug ? bySlug.get(slug) : undefined;
    if (row) {
      lastOpened = row.slug;
      showDetail(row);
      return;
    }
    const restore = lastOpened;
    lastOpened = null;
    showBoard(restore);
  }

  function showDetail(row) {
    renderDetail(row);
    boardView.hidden = true;
    boardView.inert = true;
    detailView.hidden = false;
    detailView.inert = false;
    document.title = row.name + " | Token Radar";
    document.getElementById("back").focus({ preventScroll: true });
  }

  function showBoard(restoreSlug) {
    detailView.hidden = true;
    detailView.inert = true;
    boardView.hidden = false;
    boardView.inert = false;
    document.title = "Token Radar";
    renderTable();
    if (!restoreSlug) return;
    const link = Array.from(boardView.querySelectorAll("[data-slug]")).find(function (node) {
      return node.dataset.slug === restoreSlug;
    });
    if (link) link.focus({ preventScroll: true });
  }

  function renderTable() {
    const view = DATA.rows.filter(matches).sort(sorter(sortEl.value));
    body.replaceChildren();
    if (view.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 9;
      td.textContent = "No protocols match these filters.";
      tr.append(td);
      body.append(tr);
    } else {
      view.forEach(function (row) { body.append(boardRow(row)); });
    }
    matchCount.textContent = "Showing " + view.length + " of " + DATA.rows.length + " pre-token protocols.";
  }

  function matches(row) {
    const q = qInput.value.trim().toLowerCase();
    if (q && row.name.toLowerCase().indexOf(q) === -1 && row.slug.toLowerCase().indexOf(q) === -1) return false;
    if (categoryEl.value && row.category !== categoryEl.value) return false;
    if (chainEl.value && row.chains.indexOf(chainEl.value) === -1) return false;
    if (watchEl.checked && !row.on_watchlist) return false;
    return true;
  }

  function sorter(mode) {
    if (mode === "implied") return function (a, b) { return b.implied_value_usd - a.implied_value_usd || cmpSlug(a, b); };
    if (mode === "tvl") return function (a, b) { return b.tvl_usd - a.tvl_usd || cmpSlug(a, b); };
    if (mode === "change") return cmpChange;
    if (mode === "young") return cmpYoung;
    return function (a, b) { return b.score - a.score || b.tvl_usd - a.tvl_usd || cmpSlug(a, b); };
  }

  function boardRow(row) {
    const tr = document.createElement("tr");
    tr.dataset.slug = row.slug;
    const th = document.createElement("th");
    th.scope = "row";
    const link = document.createElement("a");
    link.href = "#detail=" + encodeURIComponent(row.slug);
    link.dataset.slug = row.slug;
    const rank = document.createElement("span");
    rank.className = "rank";
    rank.textContent = "#" + row.rank;
    const name = document.createElement("span");
    name.className = "pname";
    name.textContent = row.name;
    link.append(rank, name);
    th.append(link);
    const watch = document.createElement("td");
    const mark = document.createElement("span");
    mark.textContent = row.on_watchlist ? "WL" : "—";
    if (row.on_watchlist) mark.className = "wl";
    watch.append(mark);
    const change = pctParts(row.change_7d);
    tr.append(
      th,
      cell("td", catText(row.category), ""),
      cell("td", chainBrief(row.chains), ""),
      cell("td", usd(row.tvl_usd), "num"),
      cell("td", change.text, change.cls),
      cell("td", ageText(row.age_days), "num"),
      cell("td", usd(row.implied_value_usd), "num"),
      cell("td", row.score.toFixed(2), "num"),
      watch,
    );
    return tr;
  }

  function renderDetail(row) {
    const root = document.getElementById("detail");
    root.replaceChildren();
    const title = document.createElement("h2");
    title.id = "detail-title";
    title.textContent = row.name;
    const slug = p("slug", row.slug);
    const flag = p("meta", row.on_watchlist ? "On the watchlist." : "Not on the watchlist.");
    root.append(title, slug, flag, factGrid(row), heading("Model breakdown"), modelGrid(row), readout(row), heading("Chains"), chainList(row.chains), heading("Farm plan"), stepList(row.farm_steps));
  }

  function factGrid(row) {
    const dl = document.createElement("dl");
    dl.className = "facts";
    addFact(dl, "Rank", "#" + row.rank);
    addFact(dl, "Category", catText(row.category));
    addFact(dl, "TVL", usd(row.tvl_usd));
    addFact(dl, "7d change", pctParts(row.change_7d).text);
    addFact(dl, "Age", ageText(row.age_days));
    addFact(dl, "Implied value", usd(row.implied_value_usd));
    addFact(dl, "Score", row.score.toFixed(2));
    addFact(dl, "Chains", String(row.chains.length));
    return dl;
  }

  function modelGrid(row) {
    const model = row.model;
    const dl = document.createElement("dl");
    dl.className = "model-grid";
    addFact(dl, "Base multiple", formatMultiple(model.base_multiple));
    addFact(dl, "7d change used", pctParts(model.growth_pct).text);
    addFact(dl, "Growth multiplier", model.growth_multiplier.toFixed(3));
    addFact(dl, "Maturity multiplier", model.maturity_multiplier.toFixed(3));
    addFact(dl, "Age in the model", model.age_days == null ? "Unknown" : model.age_days + " days");
    return dl;
  }

  function readout(row) {
    const model = row.model;
    const growth = model.growth_multiplier;
    const maturity = model.maturity_multiplier;
    let week = "The recent week leaves the growth factor near 1.";
    if (growth >= 1.05) week = "The recent week lifts the estimate.";
    else if (growth <= 0.95) week = "The recent week discounts the estimate.";
    let ageLine = "A missing listing date keeps a middle uncertainty weight.";
    if (maturity >= 0.98) ageLine = "The listing is seasoned, so maturity is near full weight.";
    else if (model.age_days != null) ageLine = "Youth still discounts the book.";
    const math = usd(row.tvl_usd) + " × " + formatMultiple(model.base_multiple) + " × " + model.growth_multiplier.toFixed(3) + " × " + model.maturity_multiplier.toFixed(3) + ".";
    return p("readout", week + " " + ageLine + " " + math);
  }

  function chainList(chains) {
    const ul = document.createElement("ul");
    ul.className = "chips";
    if (!chains.length) {
      const li = document.createElement("li");
      li.textContent = "No chain listed";
      ul.append(li);
      return ul;
    }
    chains.forEach(function (chain) {
      const li = document.createElement("li");
      li.textContent = chain;
      ul.append(li);
    });
    return ul;
  }

  function stepList(steps) {
    const ol = document.createElement("ol");
    steps.forEach(function (text) {
      const li = document.createElement("li");
      li.textContent = text;
      ol.append(li);
    });
    return ol;
  }

  function addFact(dl, label, value) {
    const wrap = document.createElement("div");
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value;
    wrap.append(dt, dd);
    dl.append(wrap);
  }

  function heading(text) {
    const h = document.createElement("h3");
    h.textContent = text;
    return h;
  }

  function cell(tag, text, cls) {
    const node = document.createElement(tag);
    const span = document.createElement("span");
    if (cls) span.className = cls;
    span.textContent = text;
    node.append(span);
    return node;
  }

  function p(cls, text) {
    const node = document.createElement("p");
    node.className = cls;
    node.textContent = text;
    return node;
  }

  function option(value, label) {
    const node = document.createElement("option");
    node.value = value;
    node.textContent = label;
    return node;
  }

  function selectIfPresent(select, value) {
    const found = Array.from(select.options).some(function (item) { return item.value === value; });
    if (found) select.value = value;
  }

  function currentHash() {
    return location.hash.charAt(0) === "#" ? location.hash.slice(1) : location.hash;
  }

  function catText(category) {
    return category == null || category === "" ? "Uncategorized" : category;
  }

  function ageText(age) {
    if (age == null) return "—";
    return age + "d";
  }

  function chainBrief(chains) {
    if (!chains || chains.length === 0) return "—";
    if (chains.length <= 3) return chains.join(", ");
    return chains.slice(0, 3).join(", ") + " +" + (chains.length - 3);
  }

  function pctParts(n) {
    if (n == null || !Number.isFinite(n)) return { text: "—", cls: "num" };
    const sign = n > 0 ? "+" : "";
    const cls = n > 0 ? "num pos" : n < 0 ? "num neg" : "num";
    return { text: sign + n.toFixed(1) + "%", cls: cls };
  }

  function usd(n) {
    if (n == null || !Number.isFinite(n)) return "—";
    const sign = n < 0 ? "-" : "";
    const abs = Math.abs(n);
    if (abs >= 1e12) return sign + "$" + (abs / 1e12).toFixed(2) + "T";
    if (abs >= 1e9) return sign + "$" + (abs / 1e9).toFixed(2) + "B";
    if (abs >= 1e6) return sign + "$" + (abs / 1e6).toFixed(2) + "M";
    if (abs >= 1e3) return sign + "$" + (abs / 1e3).toFixed(1) + "k";
    return sign + "$" + Math.round(abs);
  }

  function formatMultiple(n) {
    if (n == null || !Number.isFinite(n)) return "—";
    return n.toFixed(3) + "×";
  }

  function median(values) {
    if (!values.length) return null;
    const sorted = values.slice().sort(function (a, b) { return a - b; });
    const mid = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 1) return sorted[mid];
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }

  function unique(list) {
    return Array.from(new Set(list));
  }

  function cmpText(a, b) {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  }

  function cmpSlug(a, b) {
    if (a.slug < b.slug) return -1;
    if (a.slug > b.slug) return 1;
    return 0;
  }

  function cmpChange(a, b) {
    if (a.change_7d == null && b.change_7d == null) return cmpSlug(a, b);
    if (a.change_7d == null) return 1;
    if (b.change_7d == null) return -1;
    if (a.change_7d !== b.change_7d) return b.change_7d - a.change_7d;
    return cmpSlug(a, b);
  }

  function cmpYoung(a, b) {
    if (a.age_days == null && b.age_days == null) return cmpSlug(a, b);
    if (a.age_days == null) return 1;
    if (b.age_days == null) return -1;
    if (a.age_days !== b.age_days) return a.age_days - b.age_days;
    return cmpSlug(a, b);
  }
})();
