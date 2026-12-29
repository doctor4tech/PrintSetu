(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmtInr = (paise) => {
    const val = Math.round((Number(paise) || 0) / 100);
    return val === 0 ? "₹0" : "₹" + val.toLocaleString("en-IN");
  };
  const fmtInt = (n) => (Number(n) || 0).toLocaleString("en-IN");

  // Mobile menu toggle
  const menuBtn = $("menu-btn");
  const mobileNav = $("mobile-nav");
  if (menuBtn && mobileNav) {
    menuBtn.addEventListener("click", () => {
      const open = mobileNav.classList.toggle("open");
      menuBtn.setAttribute("aria-expanded", String(open));
      menuBtn.textContent = open ? "✕" : "☰";
    });
    mobileNav.querySelectorAll("a").forEach((a) => {
      a.addEventListener("click", () => {
        mobileNav.classList.remove("open");
        menuBtn.setAttribute("aria-expanded", "false");
        menuBtn.textContent = "☰";
      });
    });
  }

  // Fallback seeded plans (used immediately before live plan fetch resolves)
  const FALLBACK_PLANS = [
    {
      id: "trial",
      name: "14-Day Free Trial",
      description: "Full QR-se-Print setup to test with your counter PC and walk-in customers.",
      price_monthly_paise: 0,
      price_yearly_paise: 0,
      max_branches: 1,
      max_staff: 2,
      max_printers: 2,
      max_jobs_per_month: 150,
      features: { live_queue: true, qr_poster: true, print_tools_doc: true, print_tools_id: false, print_tools_pp: false, print_tools_tpl: false, print_tools_pdf: true, pc_agent: true, custom_branding: true, loyalty: false },
    },
    {
      id: "starter",
      name: "Starter Shop",
      description: "Ideal for single-counter print, photocopy, and cyber cafe shops.",
      price_monthly_paise: 29900,
      price_yearly_paise: 299900,
      max_branches: 1,
      max_staff: 3,
      max_printers: 2,
      max_jobs_per_month: 1500,
      features: { live_queue: true, qr_poster: true, print_tools_doc: true, print_tools_id: true, print_tools_pp: true, print_tools_tpl: true, print_tools_pdf: true, pc_agent: true, custom_branding: true, loyalty: false },
    },
    {
      id: "pro",
      name: "Pro Print Hub",
      description: "High-volume shops with dual counters, color printers, and loyalty tools.",
      price_monthly_paise: 69900,
      price_yearly_paise: 699900,
      max_branches: 2,
      max_staff: 10,
      max_printers: 6,
      max_jobs_per_month: 8000,
      features: { live_queue: true, qr_poster: true, print_tools_doc: true, print_tools_id: true, print_tools_pp: true, print_tools_tpl: true, print_tools_pdf: true, pc_agent: true, custom_branding: true, loyalty: true },
    },
    {
      id: "enterprise",
      name: "Enterprise / Multi-Branch",
      description: "Multi-branch print centers needing large staff RBAC and custom quotas.",
      price_monthly_paise: 149900,
      price_yearly_paise: 1499900,
      max_branches: 10,
      max_staff: 50,
      max_printers: 25,
      max_jobs_per_month: 50000,
      features: { live_queue: true, qr_poster: true, print_tools_doc: true, print_tools_id: true, print_tools_pp: true, print_tools_tpl: true, print_tools_pdf: true, pc_agent: true, custom_branding: true, loyalty: true },
    },
  ];

  const PLAN_FEATS = [
    ["live_queue", "Live Print Queue & Tokens"],
    ["qr_poster", "Printable A4 QR Poster"],
    ["print_tools_doc", "Document & Photo Printing"],
    ["print_tools_id", "ID Card Auto-Crop Tool"],
    ["print_tools_pp", "Passport Photo Sheet"],
    ["print_tools_tpl", "Ready Print Templates"],
    ["print_tools_pdf", "PDF Merge / Split / Rotate"],
    ["pc_agent", "Windows Counter PC Agent"],
    ["custom_branding", "Custom Shop Logo & Color"],
    ["loyalty", "Customer Loyalty Rewards"],
  ];

  let plans = FALLBACK_PLANS.slice();
  let cycle = "MONTHLY";

  function renderPricing() {
    const grid = $("pricing-grid");
    if (!grid) return;
    grid.innerHTML = plans.map((p) => {
      const isPro = p.id === "pro";
      const isTrial = p.id === "trial" || (Number(p.price_monthly_paise) === 0 && Number(p.price_yearly_paise) === 0);
      const price = cycle === "YEARLY" ? Number(p.price_yearly_paise) : Number(p.price_monthly_paise);
      const dayMatch = String(p.name || "").match(/(\d+)\s*[-\s]?\s*day/i);
      const period = isTrial ? (dayMatch ? `for ${dayMatch[1]} days` : "free trial") : (cycle === "YEARLY" ? "/ year" : "/ month");
      const alt = isTrial
        ? "No credit card required"
        : cycle === "YEARLY"
          ? `~${fmtInr(Math.round(price / 12))}/month billed yearly`
          : `or ${fmtInr(p.price_yearly_paise)} / year`;
      const fList = PLAN_FEATS.map(([k, label]) => {
        const on = p.features && typeof p.features[k] === "boolean" ? p.features[k] : (k !== "loyalty");
        return `<li class="${on ? "on" : "off"}">${esc(label)}</li>`;
      }).join("");
      const brCnt = Number(p.max_branches || 1);
      const stCnt = Number(p.max_staff || 1);
      const prCnt = Number(p.max_printers || 1);
      const ctaHref = isTrial ? "../admin/shop.html" : "#purchase";
      const ctaLabel = isTrial ? "Start Free Trial" : `Choose ${p.name}`;
      const ctaClick = isTrial ? "" : ` onclick="window.__pickPlan('${esc(p.id)}')"`;
      return `<article class="price-card${isPro ? " featured" : ""}">
        ${isPro ? '<span class="plan-badge">Most Popular</span>' : (isTrial ? '<span class="plan-badge">Try Free</span>' : "")}
        <div>
          <h3>${esc(p.name)}</h3>
          <p class="plan-desc">${esc(p.description || "")}</p>
        </div>
        <div>
          <div class="price-num">${fmtInr(price)} <small style="letter-spacing:0;font-family:Inter,sans-serif">${esc(period)}</small></div>
          <div class="price-alt">${esc(alt)}</div>
        </div>
        <div class="limits-box">
          <div><b>${fmtInt(p.max_jobs_per_month)}</b> jobs/mo</div>
          <div><b>${fmtInt(brCnt)}</b> counter${brCnt === 1 ? "" : "s"}</div>
          <div><b>${fmtInt(stCnt)}</b> staff seat${stCnt === 1 ? "" : "s"}</div>
          <div><b>${fmtInt(prCnt)}</b> printer${prCnt === 1 ? "" : "s"}</div>
        </div>
        <ul class="plan-feats">${fList}</ul>
        <a class="btn ${isPro ? "btn-primary" : (isTrial ? "btn-ok" : "btn-sec")}" href="${ctaHref}"${ctaClick}>${esc(ctaLabel)}</a>
      </article>`;
    }).join("");

    // Keep quote builder plan select synced
    const sel = $("q-plan");
    if (sel) {
      const prev = sel.value;
      const paid = plans.filter((p) => p.id !== "trial" && (Number(p.price_monthly_paise) > 0 || Number(p.price_yearly_paise) > 0));
      sel.innerHTML = paid.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} (${fmtInr(p.price_monthly_paise)}/mo · ${fmtInr(p.price_yearly_paise)}/yr)</option>`).join("");
      if (prev && [...sel.options].some((o) => o.value === prev)) sel.value = prev;
      else if (paid.some((p) => p.id === "pro")) sel.value = "pro";
    }
  }

  window.__pickPlan = (planId) => {
    const sel = $("q-plan");
    const cyc = $("q-cycle");
    if (sel) sel.value = planId;
    if (cyc) cyc.value = cycle;
    updateQuotePreview();
  };

  document.querySelectorAll("#billing-toggle button").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#billing-toggle button").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      cycle = btn.dataset.cycle === "YEARLY" ? "YEARLY" : "MONTHLY";
      if ($("q-cycle")) $("q-cycle").value = cycle;
      renderPricing();
      updateQuotePreview();
    });
  });

  // Load live public plans from backend if cloud-config.js is injected
  async function loadLivePlans() {
    const cfg = window.PRINTSETU_CLOUD_CONFIG || {};
    const url = (cfg.supabaseUrl || "").replace(/\/+$/, "");
    const key = (cfg.supabaseAnonKey || "").trim();
    if (!url || !key) return;
    try {
      const r = await fetch(url + "/functions/v1/printsetu-api", {
        method: "POST",
        headers: { "content-type": "application/json", apikey: key, authorization: "Bearer " + key },
        body: JSON.stringify({ action: "admin-plans-list" }),
      });
      if (!r.ok) return;
      const data = await r.json();
      const live = (data.plans || []).filter((p) => p.is_active);
      if (!live.length) return;
      const hasTrial = live.some((p) => p.id === "trial");
      plans = hasTrial ? live : [FALLBACK_PLANS[0], ...live];
      const tr = plans.find((p) => p.id === "trial");
      const dm = tr && String(tr.name || "").match(/(\d+)\s*[-\s]?\s*day/i);
      if (dm && $("hero-trial-stat")) $("hero-trial-stat").textContent = `${dm[1]} Days Free`;
      renderPricing();
      updateQuotePreview();
    } catch {
      // Keep fallback plans silently
    }
  }

  // Install Guide tabs
  document.querySelectorAll("#install-tabs .tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;
      document.querySelectorAll("#install-tabs .tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
      document.querySelectorAll(".install-panel").forEach((p) => p.classList.toggle("hidden", p.id !== "guide-" + target));
    });
  });

  // Live download links & sizes from latest-version.json (4 current apps only)
  fetch("../latest-version.json?t=" + Date.now()).then((r) => (r.ok ? r.json() : null)).then((m) => {
    if (!m) return;
    const bind = (obj, btnId, metaId, label) => {
      if (!obj) return;
      const a = $(btnId);
      const meta = $(metaId);
      if (a && obj.url) a.href = obj.url;
      const mb = obj.size_bytes ? ` · ${(obj.size_bytes / 1048576).toFixed(1)} MB` : "";
      if (meta) meta.textContent = `v${obj.version || "—"}${mb} · ${label}`;
    };
    bind(m.windows_shop, "site-dl-win-shop", "site-meta-win-shop", "Windows Installer");
    bind(m.shop, "site-dl-shop", "site-meta-shop", "Android APK");
    const rel = $("site-rel-badge");
    if (rel && m.release_tag) rel.textContent = `Latest release: ${m.release_tag}`;
  }).catch(() => {});

  // Purchase request builder & live backend submission
  function buildQuoteText() {
    const shop = ($("q-shop")?.value || "").trim() || "[Your Shop Name]";
    const city = ($("q-city")?.value || "").trim() || "[City]";
    const phone = ($("q-phone")?.value || "").trim() || "[Phone]";
    const email = ($("q-email")?.value || "").trim();
    const notes = ($("q-notes")?.value || "").trim();
    const cyc = $("q-cycle")?.value || "MONTHLY";
    const planId = $("q-plan")?.value || "pro";
    const p = plans.find((x) => x.id === planId) || plans[2] || plans[0];
    const amt = cyc === "YEARLY" ? fmtInr(p.price_yearly_paise) + "/year" : fmtInr(p.price_monthly_paise) + "/month";
    const counters = ($("q-counters")?.value || "1").trim();
    const lines = [
      "PrintSetu Subscription Request",
      `Shop: ${shop}`,
      `City: ${city}`,
      `Phone: ${phone}`,
    ];
    if (email) lines.push(`Email: ${email}`);
    lines.push(`Plan: ${p.name} (${cyc} — ${amt})`);
    lines.push(`Counters needed: ${counters}`);
    if (notes) lines.push(`Message: ${notes}`);
    lines.push("Please share payment details / activate after invoice confirmation.");
    return lines.join("\n");
  }
  function updateQuotePreview() {
    const out = $("quote-out");
    if (!out) return;
    out.textContent = buildQuoteText();
    out.classList.remove("hidden");
  }
  ["q-shop", "q-city", "q-phone", "q-email", "q-plan", "q-cycle", "q-counters", "q-notes"].forEach((id) => {
    const el = $(id);
    if (el) el.addEventListener("input", updateQuotePreview);
  });
  const quoteForm = $("quote-form");
  if (quoteForm) {
    quoteForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = $("quote-submit");
      const msg = $("quote-msg");
      const showMsg = (text, kind) => {
        if (!msg) return;
        msg.textContent = text;
        msg.className = "quote-msg " + kind;
      };
      const cfg = window.PRINTSETU_CLOUD_CONFIG || {};
      const url = (cfg.supabaseUrl || "").replace(/\/+$/, "");
      const key = (cfg.supabaseAnonKey || "").trim();
      if (!url || !key) {
        showMsg("Online submission is temporarily unavailable. Please click Copy Summary to send your request manually.", "err");
        return;
      }
      if (btn) { btn.disabled = true; btn.textContent = "Submitting…"; }
      if (msg) msg.className = "quote-msg hidden";
      try {
        const res = await fetch(url + "/functions/v1/printsetu-api", {
          method: "POST",
          headers: { "content-type": "application/json", apikey: key, authorization: "Bearer " + key },
          body: JSON.stringify({
            action: "purchase-request-create",
            shop_name: ($("q-shop")?.value || "").trim(),
            city: ($("q-city")?.value || "").trim() || undefined,
            contact_phone: ($("q-phone")?.value || "").trim(),
            contact_email: ($("q-email")?.value || "").trim() || undefined,
            plan_id: $("q-plan")?.value || "pro",
            billing_cycle: $("q-cycle")?.value || "MONTHLY",
            counters_needed: Number($("q-counters")?.value) || 1,
            notes: ($("q-notes")?.value || "").trim() || undefined,
            source: "website",
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
        const code = data.request?.request_code || "";
        showMsg(`✓ Request submitted! Reference ID: ${code}. Our team will contact you shortly on your phone/WhatsApp.`, "ok");
        ["q-shop", "q-city", "q-phone", "q-email", "q-notes"].forEach((id) => { if ($(id)) $(id).value = ""; });
        if ($("q-counters")) $("q-counters").value = "1";
        updateQuotePreview();
      } catch (err) {
        showMsg(err?.message || "Could not submit request. Please try again or use Copy Summary.", "err");
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "📨 Submit Request"; }
      }
    });
  }
  const copyBtn = $("quote-copy");
  if (copyBtn) {
    copyBtn.addEventListener("click", async () => {
      updateQuotePreview();
      try {
        await navigator.clipboard.writeText(buildQuoteText());
        copyBtn.textContent = "✓ Summary Copied!";
        setTimeout(() => { copyBtn.textContent = "📋 Copy Summary"; }, 2400);
      } catch {
        copyBtn.textContent = "Select text above to copy";
      }
    });
  }

  // ── Contact Us (managed live from backend site settings) ──
  let siteContact = {
    enabled: true,
    button_label: "Contact Us",
    phone: "",
    whatsapp: "",
    email: "",
    address: "",
    hours: "Mon–Sat · 9:00 AM – 8:00 PM",
    note: "Reach out for setup assistance, pricing questions, or multi-branch plans.",
  };
  function toWaDigits(raw) {
    const d = String(raw || "").replace(/\D/g, "");
    return d.length === 10 ? "91" + d : d;
  }
  function applySiteContact() {
    const on = siteContact.enabled !== false;
    const lbl = siteContact.button_label || "Contact Us";
    ["nav-contact-btn", "mob-contact-btn", "fab-contact-btn"].forEach((id) => {
      const el = $(id);
      if (el) el.classList.toggle("hidden", !on);
    });
    if ($("nav-contact-btn")) $("nav-contact-btn").textContent = lbl;
    if ($("mob-contact-btn")) $("mob-contact-btn").textContent = lbl;
    if ($("fab-contact-label")) $("fab-contact-label").textContent = lbl;
    if ($("cm-title")) $("cm-title").textContent = lbl;
    if ($("cm-note")) $("cm-note").textContent = siteContact.note || "Reach out for setup assistance or pricing questions.";

    const rows = [];
    if (siteContact.whatsapp) {
      const wd = toWaDigits(siteContact.whatsapp);
      const url = wd ? `https://wa.me/${wd}?text=${encodeURIComponent("Hi, I'd like to know more about PrintSetu.")}` : "#";
      rows.push(`<a class="c-row" href="${esc(url)}" target="_blank" rel="noopener"><span class="c-row-ic">💬</span><div><b>WhatsApp</b><small>${esc(siteContact.whatsapp)}</small></div></a>`);
    }
    if (siteContact.phone) {
      const tel = String(siteContact.phone).replace(/[^\d+]/g, "");
      rows.push(`<a class="c-row" href="tel:${esc(tel)}"><span class="c-row-ic">📞</span><div><b>Call Us</b><small>${esc(siteContact.phone)}</small></div></a>`);
    }
    if (siteContact.email) {
      rows.push(`<a class="c-row" href="mailto:${esc(siteContact.email)}"><span class="c-row-ic">✉️</span><div><b>Email</b><small>${esc(siteContact.email)}</small></div></a>`);
    }
    if (siteContact.hours) {
      rows.push(`<div class="c-row"><span class="c-row-ic">🕒</span><div><b>Business Hours</b><small>${esc(siteContact.hours)}</small></div></div>`);
    }
    if (siteContact.address) {
      rows.push(`<div class="c-row"><span class="c-row-ic">📍</span><div><b>Address</b><small>${esc(siteContact.address)}</small></div></div>`);
    }
    if (!rows.length) {
      rows.push(`<div class="c-row"><span class="c-row-ic">📨</span><div><b>Send us a request</b><small>Use the Purchase / Upgrade Request form below and our team will reach back.</small></div></div>`);
    }
    if ($("cm-list")) $("cm-list").innerHTML = rows.join("");
  }
  function openContactModal(ev) {
    if (ev) ev.preventDefault();
    applySiteContact();
    $("contact-modal")?.classList.remove("hidden");
  }
  function closeContactModal() {
    $("contact-modal")?.classList.add("hidden");
  }
  ["nav-contact-btn", "mob-contact-btn", "fab-contact-btn"].forEach((id) => {
    const el = $(id);
    if (el) el.addEventListener("click", openContactModal);
  });
  if ($("cm-close")) $("cm-close").addEventListener("click", closeContactModal);
  if ($("cm-done")) $("cm-done").addEventListener("click", closeContactModal);
  if ($("cm-req-link")) $("cm-req-link").addEventListener("click", closeContactModal);
  if ($("contact-modal")) {
    $("contact-modal").addEventListener("click", (ev) => {
      if (ev.target === $("contact-modal")) closeContactModal();
    });
  }
  async function loadSiteContact() {
    const cfg = window.PRINTSETU_CLOUD_CONFIG || {};
    const url = (cfg.supabaseUrl || "").replace(/\/+$/, "");
    const key = (cfg.supabaseAnonKey || "").trim();
    if (!url || !key) return;
    try {
      const r = await fetch(url + "/functions/v1/printsetu-api", {
        method: "POST",
        headers: { "content-type": "application/json", apikey: key, authorization: "Bearer " + key },
        body: JSON.stringify({ action: "site-contact-get" }),
      });
      if (!r.ok) return;
      const data = await r.json();
      if (data?.contact) {
        siteContact = { ...siteContact, ...data.contact };
        applySiteContact();
      }
    } catch {
      // Keep default Contact Us button
    }
  }

  renderPricing();
  updateQuotePreview();
  applySiteContact();
  loadLivePlans();
  loadSiteContact();
})();
