const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync, existsSync } = require("node:fs");
const { resolve } = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");
const root = resolve(__dirname, "..");
const site = resolve(process.env.PORTFOLIO_SITE_DIR || resolve(root, "_site"));
const html = readFileSync(resolve(site, "index.html"), "utf8");
const script = readFileSync(resolve(root, "assets/js/portfolio.js"), "utf8");
const data = JSON.parse(readFileSync(resolve(root, "_data/publications.json")));
const news = JSON.parse(readFileSync(resolve(root, "_data/news.json")));
const snapshot = JSON.parse(readFileSync(resolve(root, "_data/scholar.json")));
const flush = () => new Promise((resolve) => setImmediate(resolve));

// Expected orders use bibliography metadata, including first-release month/sequence.
function orderedPapers(rows, mode = "accepted") {
  const chronological = (a, b) => {
    const id = p => p.url.match(/(\d{4}\.\d{4,5})/)[1];
    return id(b).localeCompare(id(a));
  };
  return [...rows].sort((a, b) => {
    if (mode === "newest") return chronological(a, b);
    if (mode === "oldest") return chronological(b, a);
    const aAccepted = a.track !== "preprint", bAccepted = b.track !== "preprint";
    return Number(bAccepted) - Number(aAccepted)
      || (aAccepted && bAccepted ? b.year - a.year : 0)
      || chronological(a, b);
  });
}


function setup(t, options = {}) {
  const errors = [];
  const dom = new JSDOM(html, {
    url: `https://heroding77.github.io/${options.hash || ""}`,
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const w = dom.window,
    d = w.document;
  const media = new Map(),
    intervals = new Map(),
    requests = [],
    scrolls = [];
  let sequence = 0;
  w.addEventListener("error", (event) => errors.push(event.error));
  w.matchMedia = (query) => {
    if (!media.has(query)) {
      const listeners = [];
      const item = {
        matches: query.includes("reduced-motion")
          ? !!options.reduced
          : query.includes("color-scheme")
            ? !!options.dark
            : false,
        addListener: (fn) => listeners.push(fn),
        emit(matches) {
          this.matches = matches;
          listeners.forEach((fn) => fn({ matches }));
        },
      };
      if (!options.legacyMedia)
        item.addEventListener = (_, fn) => listeners.push(fn);
      media.set(query, item);
    }
    return media.get(query);
  };
  w.Element.prototype.scrollIntoView = function (args) {
    scrolls.push({ id: this.id, args });
  };
  w.requestAnimationFrame = (fn) => {
    fn();
    return 1;
  };
  w.setInterval = (fn) => {
    intervals.set(++sequence, fn);
    return sequence;
  };
  w.clearInterval = (id) => intervals.delete(id);
  if (!options.noObserver)
    w.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  let resize;
  w.ResizeObserver = class {
    constructor(fn) {
      resize = fn;
    }
    observe() {}
  };
  if (options.storageDenied)
    Object.defineProperty(w, "localStorage", {
      get() {
        throw new Error("Storage denied");
      },
    });
  else if (options.theme) w.localStorage.setItem("zd-theme", options.theme);
  Object.defineProperty(w.navigator, "clipboard", {
    value: {
      writeText: async (value) => {
        if (options.clipboardDenied) throw new Error("Clipboard denied");
        w.copied = value;
      },
    },
  });
  d.execCommand = () => {
    if (options.legacyClipboardThrows)
      throw new Error("Legacy clipboard denied");
    return !options.legacyClipboardFails;
  };
  if (options.fastTimeout) {
    const schedule = w.setTimeout.bind(w);
    w.setTimeout = (fn, delay, ...args) =>
      schedule(fn, delay === 5000 ? 1 : delay, ...args);
  }
  w.fetch = async (url, init) => {
    requests.push(url);
    if (options.fetch) return options.fetch(url, init, requests.length);
    throw new Error("Offline");
  };
  [...d.querySelectorAll("main > section[id]")].forEach((section, i) => {
    section.getBoundingClientRect = () => ({ top: i * 1000 - w.scrollY });
  });
  if (options.dialogs) {
    w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event("close")); };
  }
  w.eval(script);
  t.after(() => {
    assert.deepEqual(errors, [], "No uncaught UI error");
    dom.window.close();
  });
  const $ = (selector) => d.querySelector(selector);
  const click = (selector) => {
    const element = $(selector);
    assert.ok(element, selector);
    element.click();
  };
  const search = (value) => {
    $("#paper-search").value = value;
    $("#paper-search").dispatchEvent(new w.Event("input", { bubbles: true }));
  };
  const sort = (value) => {
    $("#paper-sort").value = value;
    $("#paper-sort").dispatchEvent(new w.Event("change", { bubbles: true }));
  };
  const ids = () =>
    [...d.querySelectorAll(".paper-card:not([hidden])")].map(
      (paper) => paper.id,
    );
  const loadAll = () => {
    while (!$(".load-papers").hidden) click(".load-papers");
  };
  return {
    w,
    d,
    $,
    click,
    search,
    sort,
    ids,
    loadAll,
    media,
    intervals,
    requests,
    scrolls,
    resize: () => resize(),
  };
}

test("build: IDs, asset paths, links, safe markup, redirects and metadata", (t) => {
  const { d, $ } = setup(t);
  const ids = [...d.querySelectorAll("[id]")].map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(d.querySelectorAll(".paper-card").length, data.length);
  assert.equal(d.querySelectorAll(".paper-authors strong").length, data.length);
  assert.ok(!html.includes("{{") && !html.includes("{%"));
  assert.equal($("main").tabIndex, -1);
  assert.equal(
    $('script[src*="googletagmanager"]'),
    null,
    "Unconfigured analytics must not send a request",
  );
  for (const el of d.querySelectorAll('a[href^="#"]'))
    assert.ok(d.getElementById(el.hash.slice(1)), el.hash);
  for (const el of d.querySelectorAll("[aria-controls]"))
    assert.ok(d.getElementById(el.getAttribute("aria-controls")));
  for (const el of d.querySelectorAll(
    'img[src],script[src],link[rel="stylesheet"]',
  )) {
    const url = el.getAttribute("src") || el.getAttribute("href");
    if (url.startsWith("/"))
      assert.ok(existsSync(resolve(site, new URL(url, "https://heroding77.github.io").pathname.slice(1))), url);
  }
  for (const link of d.querySelectorAll('a[target="_blank"]'))
    assert.ok(link.rel.includes("noopener"), link.href);
  assert.ok(
    [...d.querySelectorAll("a")].every(
      (a) => !a.href.startsWith("javascript:"),
    ),
  );
  assert.ok(existsSync(resolve(site, "about/index.html")));
  assert.ok(existsSync(resolve(site, "about.html")));
  const internvl = data.find((p) => p.title.startsWith("InternVL3.5:"));
  assert.equal(internvl.url, "https://arxiv.org/abs/2508.18265");
});

test("search by year includes preprints and ignores interface labels", (t) => {
  const s = setup(t);
  s.search("2026");
  s.loadAll();
  assert.ok(s.ids().includes("paper-2"), "OS-Themis is a 2026 preprint");
  assert.deepEqual(
    new Set(s.ids()),
    new Set(data.filter((p) => p.year === 2026).map((p) => p.id)),
  );
  s.search("ICLR 2027");
  s.loadAll();
  assert.deepEqual(s.ids(), ["paper-29", "paper-1", "paper-10", "paper-11"]);
  s.search("copy reference");
  assert.equal(s.ids().length, 0);
  assert.equal(s.$(".empty-state").hidden, false);
});

test("180 combinations of collection, topic, query and sort agree with publication metadata", (t) => {
  const s = setup(t);
  const names = {
    gui: "Computer use",
    science: "RSI",
    language: "Learning & reasoning",
    multimodal: "Multimodal",
  };
  for (const collection of ["selected", "all"])
    for (const topic of ["all", ...Object.keys(names)])
      for (const query of [
        "",
        "2026",
        "Zichen Ding",
        "OS-Helix",
        "COLM",
        "never-match",
      ])
        for (const sort of ["accepted", "newest", "oldest"]) {
          s.click(".reset-filters");
          s.click(`[data-collection="${collection}"]`);
          s.click(`[data-topic="${topic}"]`);
          s.search(query);
          s.sort(sort);
          s.loadAll();
          const all = collection === "all" || topic !== "all" || !!query;
          const expected = data.filter(
            (p) =>
              (all || p.selected) &&
              (topic === "all" || p.category === topic) &&
              query
                .toLowerCase()
                .split(/\s+/)
                .every((word) =>
                  [p.title, p.authors, p.venue, p.year, names[p.category]]
                    .join(" ")
                    .toLowerCase()
                    .includes(word),
                ),
          );
          const ordered = orderedPapers(expected, sort);
          assert.deepEqual(
            s.ids(),
            ordered.map((p) => p.id),
            `${collection}/${topic}/${query}/${sort}`,
          );
          assert.equal(s.$(".empty-state").hidden, !!expected.length);
        }
});

test("searching selected work broadens temporarily; clearing it restores selection", (t) => {
  const s = setup(t);
  s.search("ScienceBoard");
  assert.deepEqual(s.ids(), ["paper-22"]);
  assert.equal(
    s.$('[data-collection="all"]').getAttribute("aria-pressed"),
    "true",
  );
  s.search("");
  s.loadAll();
  assert.deepEqual(
    s.ids(),
    orderedPapers(data.filter((p) => p.selected), "newest").map((p) => p.id),
  );
});

test("pagination reaches every paper once, and reset clears all filter state", (t) => {
  const s = setup(t);
  s.click('[data-collection="all"]');
  assert.equal(s.ids().length, 6);
  s.click(".load-papers");
  assert.equal(s.ids().length, 12);
  assert.equal(s.d.activeElement.closest(".paper-card").id, orderedPapers(data)[6].id);
  assert.equal(s.scrolls.at(-1).id, orderedPapers(data)[6].id);
  s.loadAll();
  assert.equal(new Set(s.ids()).size, data.length);
  s.search("absent-paper");
  s.click(".reset-filters");
  assert.equal(s.$("#paper-search").value, "");
  assert.equal(s.ids().length, 6);
});

test("profile keywords and research directions apply their topic across all publications", (t) => {
  const s = setup(t);
  const topics = ["gui", "science", "multimodal"];
  for (const [area, categories] of [
    [".about-interests", topics],
    [".focus-grid", [...topics, "language"]],
  ]) {
    for (const topic of categories) {
      s.click('[data-collection="selected"]');
      s.search("absent-paper");
      s.click(`${area} a[href="#publications"][data-research="${topic}"]`);
      assert.equal(s.$("#paper-search").value, "");
      assert.equal(s.$(".paper-tab.active").dataset.collection, "all");
      assert.equal(s.$(".topic-chip.active").dataset.topic, topic);
      assert.ok(s.$(".filter-switch").classList.contains("active"));
      const matches = data.filter((paper) => paper.category === topic);
      assert.deepEqual(
        s.ids(),
        orderedPapers(matches).slice(0, 6).map((paper) => paper.id),
      );
    }
  }
  s.click('[data-topic="all"]');
  assert.ok(!s.$(".filter-switch").classList.contains("active"));
});

test("direct publication links reveal work outside the selected collection", (t) => {
  const deep = setup(t, { hash: "#paper-27" });
  assert.equal(deep.$("#paper-27").hidden, false);
  assert.equal(deep.scrolls.at(-1).id, "paper-27");
});

test("news archive toggles all entries and restores its collapsed state", (t) => {
  const s = setup(t);
  assert.equal(s.d.querySelectorAll(".news-item:not([hidden])").length, 5);
  assert.match(s.$(".news-item .news-body").textContent, /ICLR 2027.*🇺🇸/);
  s.click(".news-toggle");
  assert.equal(s.d.querySelectorAll(".news-item:not([hidden])").length, news.length);
  s.click(".news-toggle");
  assert.equal(s.d.querySelectorAll(".news-item:not([hidden])").length, 5);
  assert.equal(s.$(".news-toggle").getAttribute("aria-expanded"), "false");
});

test("mobile menu, Escape, desktop resize and search shortcut preserve keyboard access", (t) => {
  const s = setup(t);
  s.click(".menu-toggle");
  assert.equal(s.$("#mobile-nav").hidden, false);
  s.d.dispatchEvent(
    new s.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  assert.equal(s.$("#mobile-nav").hidden, true);
  assert.equal(s.d.activeElement, s.$(".menu-toggle"));
  s.click(".menu-toggle");
  s.media.get("(min-width: 641px)").emit(true);
  assert.equal(s.$("#mobile-nav").hidden, true);
  s.click(".menu-toggle");
  s.d.body.dispatchEvent(
    new s.w.KeyboardEvent("keydown", { key: "/", bubbles: true }),
  );
  assert.equal(s.$("#mobile-nav").hidden, true);
  assert.equal(s.d.activeElement, s.$("#paper-search"));
  s.search("OS-Helix");
  s.$("#paper-search").dispatchEvent(
    new s.w.KeyboardEvent("keydown", {
      key: "/",
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.equal(s.$("#paper-search").value, "OS-Helix");
});

test("mobile navigation closes on home, section links and clicks outside the header", (t) => {
  const s = setup(t);
  for (const target of [".site-header .wordmark", '#mobile-nav a[href="#news"]', "main"]) {
    s.click(".menu-toggle");
    s.click(".theme-toggle");
    assert.equal(s.$("#mobile-nav").hidden, false);
    s.click(target);
    assert.equal(s.$("#mobile-nav").hidden, true);
    assert.equal(s.$(".menu-toggle").getAttribute("aria-expanded"), "false");
  }
});

test("theme follows the OS until manually chosen, including denied or invalid storage", (t) => {
  for (const options of [
    {},
    { theme: "invalid" },
    { storageDenied: true },
    { legacyMedia: true },
  ]) {
    const s = setup(t, options),
      mq = s.media.get("(prefers-color-scheme: dark)");
    mq.emit(true);
    assert.equal(s.d.documentElement.dataset.theme, "dark");
    s.click(".theme-toggle");
    assert.equal(s.d.documentElement.dataset.theme, "light");
    mq.emit(true);
    assert.equal(s.d.documentElement.dataset.theme, "light");
  }
  const saved = setup(t, { theme: "dark" });
  assert.equal(saved.d.documentElement.dataset.theme, "dark");
});

test("reduced motion and unavailable observers do not disable filtering or hide content", (t) => {
  const s = setup(t, { reduced: true, noObserver: true });
  assert.equal(s.intervals.size, 0);
  assert.equal(s.d.querySelectorAll(".reveal-ready").length, 0);
  s.search("ScienceBoard");
  assert.deepEqual(s.ids(), ["paper-22"]);
});

test("homepage reading order leads with identity and recent updates, and preserves all logos", (t) => {
  const s = setup(t);
  const sectionIds = [...s.d.querySelectorAll("main > section[id]")].map(
    (section) => section.id,
  );
  assert.deepEqual(sectionIds, [
    "about",
    "news",
    "experience",
    "publications",
    "honors",
    "contact",
  ]);
  assert.equal(s.d.querySelectorAll("#agent-loop, .mast-illustration").length, 0);
  const logoSrcs = [...s.d.querySelectorAll('img[src*="/images/logos/"]')].map(
    (img) => img.getAttribute("src"),
  );
  for (const expected of [
    "naiveai.svg",
    "shailab-logo.svg",
    "ECNU-logo.svg.png",
    "dlut-identity.png",
  ]) {
    assert.ok(
      logoSrcs.some((src) => src.endsWith(expected)),
      `Expected logo ${expected} to be present`,
    );
  }
  const globe = s.$("#mmvst_globe");
  assert.ok(globe, "MapMyVisitors globe script should be present");
  assert.ok(globe.hasAttribute("async"), "The visitor widget must not block navigation and filtering");
  assert.equal(
    globe.getAttribute("src"),
    "https://mapmyvisitors.com/globe.js?d=C73LXGj9hHgRHh1tddEIc_z3OH7DwCLi_0X65fA9TeQ",
  );
  assert.equal(s.d.querySelectorAll(".honors-list li").length, 4);
  assert.ok(
    [...s.d.querySelectorAll(".service-tags span")].some((el) =>
      el.textContent.includes("IJCAI"),
    ),
    "Expected IJCAI '27 reviewing service to be listed",
  );
});

test("copy reference uses the correct paper; clipboard failures clean up and report failure", async (t) => {
  const s = setup(t);
  s.click("#paper-1 .copy-citation");
  await flush();
  assert.ok(s.w.copied.includes("OS-Helix:"));
  assert.ok(s.w.copied.includes("ICLR 2027."));
  for (const options of [
    { clipboardDenied: true },
    { clipboardDenied: true, legacyClipboardFails: true },
    { clipboardDenied: true, legacyClipboardThrows: true },
  ]) {
    const f = setup(t, options);
    f.click(".email-copy");
    await flush();
    assert.equal(f.d.querySelectorAll("textarea").length, 0);
    assert.match(
      f.$(".toast").textContent,
      options.legacyClipboardFails || options.legacyClipboardThrows
        ? /unavailable/
        : /copied/,
    );
  }
});

test("navigation highlighting follows the reading order", (t) => {
  const s = setup(t);
  Object.defineProperty(s.w, "scrollY", { value: 0, writable: true });
  s.w.dispatchEvent(new s.w.Event("scroll"));
  assert.equal(s.$(".desktop-nav [aria-current]").hash, "#about");
  s.w.scrollY = 1000;
  s.w.dispatchEvent(new s.w.Event("scroll"));
  assert.equal(s.$(".desktop-nav [aria-current]").hash, "#news");
  s.w.scrollY = 3000;
  s.w.dispatchEvent(new s.w.Event("scroll"));
  assert.equal(s.$(".desktop-nav [aria-current]").hash, "#publications");
  s.w.scrollY = 4000;
  s.w.dispatchEvent(new s.w.Event("scroll"));
  assert.equal(s.$(".desktop-nav [aria-current]").hash, "#honors");
});

test("Scholar keeps the dated snapshot offline and falls back from CDN to the original raw endpoint", async (t) => {
  const offline = setup(t);
  await flush();
  assert.equal(
    offline.$("#total_cit").textContent,
    Number(snapshot.citedby).toLocaleString("en-US"),
  );
  const s = setup(t, {
    fetch: async (url, init, n) =>
      n === 1
        ? { ok: false }
        : {
            ok: true,
            json: async () => ({
              scholar_id: snapshot.scholar_id,
              citedby: 3000,
              updated: "2026-10-20 12:00:00",
            }),
          },
  });
  await flush();
  assert.equal(s.$("#total_cit").textContent, "3,000");
  assert.equal(s.$("#scholar-updated").dateTime, "2026-10-20");
  assert.match(s.requests[0], /cdn\.jsdelivr\.net/);
  assert.match(s.requests[1], /raw\.githubusercontent\.com/);
});

test("Scholar rejects mismatched identity, stale data, invalid numbers and invalid payloads", async (t) => {
  for (const patch of [
    { scholar_id: "someone-else" },
    { citedby: null },
    { citedby: -1 },
    { citedby: "oops" },
    { updated: "2020-01-01" },
    { updated: "not-a-date" },
    { updated: "2026-11-31" },
  ]) {
    const s = setup(t, {
      fetch: async () => ({
        ok: true,
        json: async () => ({
          scholar_id: snapshot.scholar_id,
          citedby: 3000,
          updated: "2026-10-20",
          ...patch,
        }),
      }),
    });
    await flush();
    assert.equal(
      s.$("#total_cit").textContent,
      Number(snapshot.citedby).toLocaleString("en-US"),
    );
  }
  const zero = setup(t, {
    fetch: async () => ({
      ok: true,
      json: async () => ({
        scholar_id: snapshot.scholar_id,
        citedby: 0,
        updated: "2026-10-20",
      }),
    }),
  });
  await flush();
  assert.equal(zero.$("#total_cit").textContent, "0");
});

test("a timed out Scholar request is aborted before trying the fallback endpoint", async (t) => {
  let finish;
  const completed = new Promise((resolve) => {
    finish = resolve;
  });
  const s = setup(t, {
    fastTimeout: true,
    fetch: async (url, init, n) => {
      if (n === 1)
        return new Promise((resolve, reject) =>
          init.signal.addEventListener("abort", () =>
            reject(new Error("Timeout")),
          ),
        );
      return {
        ok: true,
        json: async () => {
          finish();
          return {
            scholar_id: snapshot.scholar_id,
            citedby: 3001,
            updated: "2026-10-20",
          };
        },
      };
    },
  });
  await completed;
  await flush();
  assert.equal(s.requests.length, 2);
  assert.equal(s.$("#total_cit").textContent, "3,001");
  assert.equal(s.$(".scholar-summary").dataset.scholarState, "refreshed");
});

test("brand geometry, favicon sizes and manifest resolve consistently", () => {
  const page = new JSDOM(html).window.document;
  const brand = JSON.parse(readFileSync(resolve(root, "_data/brand.json")));
  const marks = [...page.querySelectorAll(".wordmark .brand-mark path")];
  assert.equal(marks.length, 2);
  marks.forEach(mark => assert.equal(mark.getAttribute("d"), brand.path));
  for (const link of page.querySelectorAll('link[rel*="icon"],link[rel="manifest"]')) {
    assert.ok(existsSync(resolve(site, link.getAttribute("href").split("?")[0].replace(/^\//, ""))));
  }
  const manifest = JSON.parse(readFileSync(resolve(site, "images/site.webmanifest")));
  assert.equal(manifest.short_name, "heroding77");
  for (const icon of manifest.icons) {
    const png = readFileSync(resolve(site, "images", icon.src));
    const [width, height] = icon.sizes.split("x").map(Number);
    assert.equal(png.readUInt32BE(16), width);
    assert.equal(png.readUInt32BE(20), height);
  }
  const ico = readFileSync(resolve(site, "favicon.ico"));
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 4);
  assert.deepEqual([0, 1, 2, 3].map(i => ico[6 + i * 16]), [16, 32, 48, 64]);
  assert.deepEqual(ico, readFileSync(resolve(site, "images/favicon.ico")));
});

test("all papers have figures, venue tiers reflect tracks, and contribution marks stay inside the name highlight", t => {
  const s = setup(t);
  assert.equal(s.d.querySelectorAll('.paper-card .paper-image img').length, data.length);
  for (const p of data) {
    const card = s.$('#' + p.id);
    const ownName = card.querySelector('.paper-authors strong').textContent;
    const mark = p.authors.includes('Zichen Ding*') ? '*' : p.authors.includes('Zichen Ding✉') ? '✉' : '';
    assert.equal(ownName, 'Zichen Ding' + mark);
    assert.equal(!!card.querySelector('.ccf-badge'), !!p.ccf);
    if (p.ccf) assert.ok(p.track === 'conference' || p.track === 'findings');
    if (p.track === 'workshop') assert.equal(p.ccf, undefined);
  }
  assert.equal(s.$('#paper-9 .ccf-badge.ccf-b')?.textContent, 'CCF-B');
  assert.equal(s.$('#paper-23 .ccf-badge.ccf-a')?.textContent, 'CCF-A');
  assert.equal(s.$('#paper-25 .honor-badge--spotlight use')?.getAttribute('href'), '#i-award-spotlight');
  assert.equal(s.$('#paper-5 .honor-badge--oral use')?.getAttribute('href'), '#i-award-oral');
  assert.equal(s.$('#paper-22 .honor-badge--oral use')?.getAttribute('href'), '#i-award-oral');
  assert.equal(s.$('#paper-20 .honor-badge--best use')?.getAttribute('href'), '#i-award-best');
  assert.equal(s.$('#paper-5 .contribution-badge--cofirst use')?.getAttribute('href'), '#i-role-first');
  assert.equal(s.$('#paper-4 .contribution-badge--corresponding use')?.getAttribute('href'), '#i-role-corr');
  const longPaper = s.$('#paper-28 .paper-authors');
  assert.match(longPaper.textContent, /…/);
  assert.ok(longPaper.textContent.length < 400);
  assert.equal(longPaper.querySelector('strong').textContent, 'Zichen Ding');
  s.search('Intern-S1-Pro');
  assert.deepEqual(s.ids(), ['paper-28']);
});

test("figure preview opens the matching image, preserves the paper link, closes and restores focus", t => {
  const s = setup(t, { dialogs: true });
  const figure = s.$('#paper-4 .paper-image');
  figure.focus(); figure.click();
  const dialog = s.$('.figure-dialog');
  assert.equal(dialog.open, true);
  assert.equal(s.$('.figure-full').src, figure.href);
  assert.equal(s.$('.figure-paper-link').href, figure.dataset.paperUrl);
  assert.equal(s.$('#figure-dialog-title').textContent, figure.dataset.figureTitle);
  s.click('.figure-close');
  assert.equal(dialog.open, false);
  assert.equal(s.d.activeElement, figure);
});


test("the resume overview reflects source contributions and restores selected work from any filter", t => {
  const s = setup(t);
  const selected = data.filter(p => p.selected);
  assert.equal(selected.filter(p => p.contribution === 'Co-first author').length, 6);
  assert.equal(selected.filter(p => p.contribution === 'Corresponding author').length, 3);
  assert.equal(s.$('[data-selected-link] strong').textContent, selected.length + ' selected papers');
  s.search('not-a-paper');
  s.click('[data-selected-link]');
  assert.equal(s.$('#paper-search').value, '');
  assert.deepEqual(s.ids(), orderedPapers(selected, "newest").slice(0, 6).map(p => p.id));
  assert.equal(s.$('.paper-tab.active').dataset.collection, 'selected');
});

test("repeated filtering does not multiply the selected-work click handler", t => {
  const s = setup(t);
  for (let index = 0; index < 30; index++) s.search(index % 2 ? '2026' : 'agent');
  const list = s.$('.paper-list');
  const append = list.append;
  let appended = 0;
  list.append = function (...nodes) { appended += nodes.length; return append.apply(this, nodes); };
  s.click('[data-selected-link]');
  assert.equal(appended, data.filter(p => p.selected).length, 'One click performs one bibliography render');
});

test("RSI research blog filters and searches independently of the academic bibliography", t => {
  const s = setup(t, { dialogs: true });
  const blog = s.$('.research-blog');
  assert.ok(blog.hidden, 'Selected papers retain their contribution-based scope');
  assert.equal(s.d.querySelectorAll('.paper-card').length, data.length);
  s.click('[data-research="science"]');
  assert.equal(blog.hidden, false);
  assert.match(blog.textContent, /Naive-N0.5-Flash/);
  assert.match(blog.textContent, /NaiveAI Team/);
  assert.equal(blog.querySelector('time').dateTime, '2026-09-27');
  s.click('[data-topic="gui"]');
  assert.equal(blog.hidden, true);
  s.click('[data-topic="all"]');
  s.search('Naive-N0.5-Flash');
  assert.equal(blog.hidden, false);
  assert.deepEqual(s.ids(), []);
  assert.equal(s.$('.empty-state').hidden, true);
  assert.equal(s.$('.result-count').textContent, '1 research blog');
  assert.equal(s.$('.load-papers').hidden, true);
  blog.querySelector('.paper-image').click();
  assert.equal(s.$('.figure-paper-link').href, 'https://naive.ai/en/research/');
  assert.equal(s.$('.figure-paper-link').textContent, 'Read the blog ↗');
  s.click('.figure-close');
  s.click('[data-selected-link]');
  assert.equal(blog.hidden, true);
  s.$('#paper-5 .paper-image').click();
  assert.equal(s.$('.figure-paper-link').textContent, 'Read the paper ↗');
});

test("all matching papers can be revealed from the topic toolbar without losing the category", t => {
  const s = setup(t);
  s.click('[data-topic="gui"]');
  assert.equal(s.$('#paper-20').hidden, true, 'OS-Sentinel initially falls beyond the first page');
  assert.equal(s.$('.show-all-papers').hidden, false);
  s.click('.show-all-papers');
  assert.deepEqual(s.ids(), orderedPapers(data.filter(p => p.category === 'gui')).map(p => p.id));
  assert.equal(s.$('#paper-20').hidden, false);
  assert.equal(s.$('.show-all-papers').hidden, true);
  assert.equal(s.$('.load-papers').hidden, true);
  assert.equal(s.$('.topic-chip.active').dataset.topic, 'gui');
  assert.equal(s.d.activeElement, s.$('.paper-card:not([hidden]) h3 a'));
  s.click('[data-topic="language"]');
  assert.equal(s.$('#paper-17').hidden, false, 'OdysseyArena belongs to learning and reasoning');
  s.click('[data-topic="gui"]');
  assert.equal(s.$('#paper-17').hidden, true);
});

test("search includes visible presentation, contribution and ranking badges", t => {
  const s = setup(t);
  for (const query of ['Oral', 'CCF-A', 'Corresponding author']) {
    s.search(query); s.loadAll();
    const expected = data.filter(p => [p.venue, p.distinction || '', p.note || '', p.ccf ? `CCF-${p.ccf}` : '', p.contribution || ''].join(' ').toLowerCase().includes(query.toLowerCase()));
    assert.deepEqual(s.ids(), orderedPapers(expected).map(p => p.id), query);
    assert.equal(s.$('.empty-state').hidden, true);
  }
});

test("blog-only and empty searches hide irrelevant academic footnotes", t => {
  const s = setup(t);
  s.search('Naive-N0.5-Flash');
  assert.equal(s.$('.ranking-note').hidden, true);
  assert.equal(s.$('.papers-footer').hidden, true);
  assert.equal(s.$('.empty-state').hidden, true);
  s.search('never-match');
  assert.equal(s.$('.empty-state').hidden, false);
  assert.equal(s.$('.show-all-papers').hidden, true);
  s.search('ScaleCUA');
  assert.equal(s.$('.ranking-note').hidden, false);
  assert.equal(s.$('.papers-footer').hidden, false);
});

test("figure dialogs preserve modified image links and keep the search shortcut outside the modal", t => {
  const s = setup(t, { dialogs: true });
  const image = s.$('#paper-5 .paper-image');
  let prevented;
  image.addEventListener('click', event => { prevented = event.defaultPrevented; event.preventDefault(); });
  image.dispatchEvent(new s.w.MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
  assert.equal(prevented, false, 'Modifier clicks remain ordinary new-tab image links');
  assert.equal(s.$('.figure-dialog').open, false);
  image.click();
  assert.equal(s.$('.figure-dialog').open, true);
  s.$('.figure-close').focus();
  const before = s.scrolls.length;
  s.$('.figure-close').dispatchEvent(new s.w.KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }));
  assert.equal(s.scrolls.length, before);
  assert.equal(s.d.activeElement, s.$('.figure-close'));
});

test("Selected defaults to first-release chronology and All publications defaults to accepted work", t => {
  const s = setup(t);
  assert.equal(s.$('#paper-sort').value, 'newest');
  s.click('.show-all-papers');
  assert.deepEqual(s.ids(), ['paper-1', 'paper-2', 'paper-3', 'paper-4', 'paper-5', 'paper-6', 'paper-7', 'paper-8', 'paper-9']);
  s.click('[data-collection="all"]');
  assert.equal(s.$('#paper-sort').value, 'accepted');
  s.click('.show-all-papers');
  const all = s.ids().map(id => data.find(p => p.id === id));
  const firstPreprint = all.findIndex(p => p.track === 'preprint');
  assert.ok(firstPreprint > 0);
  assert.ok(all.slice(0, firstPreprint).every(p => p.track !== 'preprint'));
  assert.ok(all.slice(firstPreprint).every(p => p.track === 'preprint'));
  assert.deepEqual(all.slice(0, 6).map(p => p.id), ['paper-29', 'paper-1', 'paper-10', 'paper-11', 'paper-14', 'paper-15']);
  s.sort('oldest');
  s.click('[data-collection="selected"]');
  assert.equal(s.$('#paper-sort').value, 'newest');
  s.click('[data-collection="all"]');
  assert.equal(s.$('#paper-sort').value, 'oldest', 'Manual choices are remembered per collection');
  s.click('.reset-filters');
  assert.equal(s.$('#paper-sort').value, 'accepted');
  s.click('[data-selected-link]');
  assert.equal(s.$('#paper-sort').value, 'newest');
  s.search('Zichen Ding');
  assert.equal(s.$('#paper-sort').value, 'accepted', 'A global search uses the full bibliography order');
  s.search('');
  assert.equal(s.$('#paper-sort').value, 'newest', 'Clearing search restores selected work order');
});

test('topic disclosure follows a research shortcut and can reopen the topic list', t => {
  const s = setup(t);
  const panel = s.$('#topic-panel');
  const toggle = s.$('.filter-switch');
  assert.equal(panel.hidden, true);
  s.click('[data-research="science"]');
  assert.equal(toggle.textContent.trim(), 'RSI');
  s.click('.filter-switch');
  assert.equal(panel.hidden, false);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  s.click('[data-topic="all"]');
  assert.equal(toggle.textContent.trim(), 'Topics');
  s.click('.filter-switch');
  assert.equal(panel.hidden, true);
});

test('navigating to a paper hash reveals it even after an empty search', t => {
  const s = setup(t);
  s.search('no such paper');
  assert.ok(s.$('#paper-5').hidden);
  s.w.location.hash = '#paper-5';
  s.w.dispatchEvent(new s.w.Event('hashchange'));
  assert.equal(s.$('#paper-5').hidden, false);
});
