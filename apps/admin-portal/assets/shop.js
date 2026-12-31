  (() => {
    "use strict";
    const $ = (id) => document.getElementById(id);
    const fmt = (p) => "₹" + ((Number(p) || 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const fmtInt = (n) => (Number(n) || 0).toLocaleString("en-IN");
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));

    const defaults = window.PRINTSETU_CLOUD_CONFIG || {};
    let sbUrl = (defaults.supabaseUrl || "").replace(/\/+$/, "");
    let sbKey = (defaults.supabaseAnonKey || "").trim();
    try { localStorage.removeItem("ps-shop-sb-url"); localStorage.removeItem("ps-shop-sb-key"); } catch {}
    const SHOP_EMAIL_KEY = "ps-shop-email";
    const SHOP_JWT_KEY = "ps-shop-jwt";
    const SHOP_RT_KEY = "ps-shop-rt";
    const SHOP_REM_KEY = "ps-shop-rem";
    const readShopStore = (k) => { try { return localStorage.getItem(k) || sessionStorage.getItem(k) || ""; } catch { return ""; } };
    const clearShopTokens = () => {
      try {
        localStorage.removeItem(SHOP_JWT_KEY); localStorage.removeItem(SHOP_RT_KEY);
        sessionStorage.removeItem(SHOP_JWT_KEY); sessionStorage.removeItem(SHOP_RT_KEY);
      } catch {}
      jwt = ""; refreshToken = "";
    };
    const saveShopSession = (tok, email, remember) => {
      jwt = tok.access_token || "";
      refreshToken = tok.refresh_token || "";
      try {
        localStorage.removeItem(SHOP_JWT_KEY); localStorage.removeItem(SHOP_RT_KEY);
        sessionStorage.removeItem(SHOP_JWT_KEY); sessionStorage.removeItem(SHOP_RT_KEY);
        const store = remember ? localStorage : sessionStorage;
        if (jwt) store.setItem(SHOP_JWT_KEY, jwt);
        if (refreshToken) store.setItem(SHOP_RT_KEY, refreshToken);
        localStorage.setItem(SHOP_REM_KEY, remember ? "1" : "0");
        if (remember && email) localStorage.setItem(SHOP_EMAIL_KEY, email);
        else if (!remember) localStorage.removeItem(SHOP_EMAIL_KEY);
      } catch {}
    };
    let jwt = readShopStore(SHOP_JWT_KEY);
    let refreshToken = readShopStore(SHOP_RT_KEY);
    let authMode = "login";
    let session = null;
    let activeTenant = null;
    let activeBranch = null;
    let lastGeneratedAgentKey = "";
    let ordersCache = [];
    let printersCache = [];
    let orderFilter = "ALL";
    let refreshTimer = null;
    let realtimeHandle = null;
    let realtimeDebounce = null;
    let realtimeState = "fallback";
    try {
      const savedShopEmail = localStorage.getItem(SHOP_EMAIL_KEY) || "";
      if (savedShopEmail && $("a-email")) $("a-email").value = savedShopEmail;
      if ($("a-remember")) $("a-remember").checked = localStorage.getItem(SHOP_REM_KEY) !== "0";
    } catch {}

    const sp = new URLSearchParams(location.search);
    if (sp.get("android") === "1") { try { sessionStorage.setItem("ps-android", "1"); } catch {} }
    if (sp.get("standalone") === "1") { try { sessionStorage.setItem("ps-standalone", "1"); } catch {} }
    if (sp.get("app")) { try { sessionStorage.setItem("ps-app", sp.get("app")); } catch {} }
    const isAndroidApp = (() => { try { return sessionStorage.getItem("ps-android") === "1"; } catch { return false; } })();
    const isStandaloneApp = (() => { try { return sessionStorage.getItem("ps-standalone") === "1"; } catch { return false; } })();
    const appKind = (() => { try { return sessionStorage.getItem("ps-app") || "counter"; } catch { return "counter"; } })();
    if (isAndroidApp && !isStandaloneApp) {
      ["back-apps-auth", "back-apps-sep", "back-apps-hdr"].forEach((id) => $(id)?.classList.remove("hidden"));
    }
    if (isStandaloneApp) {
      const saLink = document.querySelector('#auth-screen a[href="./super-admin.html"]');
      if (saLink) {
        saLink.classList.add("hidden");
        if (saLink.nextElementSibling?.classList.contains("mut")) saLink.nextElementSibling.classList.add("hidden");
      }
      const appsLink = document.querySelector('#auth-screen a[href="../downloads.html"]');
      if (appsLink) {
        appsLink.classList.add("hidden");
        if (appsLink.previousElementSibling?.classList.contains("mut")) appsLink.previousElementSibling.classList.add("hidden");
      }
    }

    function toast(text, kind = "ok") {
      const el = $("toast"); el.textContent = text; el.className = "msg " + kind;
      clearTimeout(toast._t);
      toast._t = setTimeout(() => el.classList.add("hidden"), 5500);
    }
    function authMsg(text, kind = "err") {
      $("auth-msg").textContent = text; $("auth-msg").className = "msg " + kind;
    }

    async function refreshShopToken() {
      if (!refreshToken || !sbUrl || !sbKey) return false;
      try {
        const res = await fetch(sbUrl + "/auth/v1/token?grant_type=refresh_token", {
          method: "POST",
          headers: { "content-type": "application/json", apikey: sbKey },
          body: JSON.stringify({ refresh_token: refreshToken }),
        });
        const tok = await res.json().catch(() => ({}));
        if (!res.ok || !tok.access_token) return false;
        const remember = localStorage.getItem(SHOP_REM_KEY) !== "0";
        saveShopSession(tok, readShopStore(SHOP_EMAIL_KEY), remember);
        return true;
      } catch {
        return false;
      }
    }

    async function callFn(action, body = {}, _retried = false) {
      const r = await fetch(sbUrl + "/functions/v1/printsetu-api", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          apikey: sbKey,
          authorization: "Bearer " + (jwt || sbKey),
        },
        body: JSON.stringify({ action, ...body }),
      });
      if (r.status === 401 && !_retried && refreshToken) {
        const ok = await refreshShopToken();
        if (ok) return callFn(action, body, true);
      }
      const data = await r.json().catch(() => ({}));
      if (!r.ok || data.error) throw new Error(data.error || "HTTP " + r.status);
      return data;
    }

    let recoveryToken = "";
    function showAuthView(mode) {
      const tabs = document.querySelector(".auth-tabs");
      if (mode === "login" || mode === "signup") {
        authMode = mode;
        tabs?.classList.remove("hidden");
        $("auth-form").classList.remove("hidden");
        $("forgot-form").classList.add("hidden");
        $("reset-form").classList.add("hidden");
        $("at-login").classList.toggle("active", mode === "login");
        $("at-signup").classList.toggle("active", mode === "signup");
        $("forgot-link").classList.toggle("hidden", mode !== "login");
        $("auth-submit").textContent = mode === "login" ? "Sign In to Shop Portal" : "Create Owner Account";
      } else if (mode === "forgot") {
        tabs?.classList.add("hidden");
        $("auth-form").classList.add("hidden");
        $("forgot-form").classList.remove("hidden");
        $("reset-form").classList.add("hidden");
        if ($("a-email").value.trim() && !$("f-email").value.trim()) $("f-email").value = $("a-email").value.trim();
      } else if (mode === "reset") {
        tabs?.classList.add("hidden");
        $("auth-form").classList.add("hidden");
        $("forgot-form").classList.add("hidden");
        $("reset-form").classList.remove("hidden");
      }
      $("auth-msg").classList.add("hidden");
    }

    $("at-login").onclick = () => showAuthView("login");
    $("at-signup").onclick = () => showAuthView("signup");
    $("forgot-link").onclick = () => showAuthView("forgot");
    $("forgot-back").onclick = () => showAuthView("login");
    $("reset-cancel").onclick = () => { recoveryToken = ""; showAuthView("login"); };

    $("forgot-form").onsubmit = async (e) => {
      e.preventDefault();
      if (!sbUrl || !sbKey) return authMsg("Cloud connection is not configured yet.");
      const email = $("f-email").value.trim();
      if (!email) return authMsg("Please enter your registered email address.");
      const btn = $("forgot-submit");
      btn.disabled = true; btn.textContent = "Checking account…";
      try {
        const redirectTo = isAndroidApp
          ? "https://doctor4tech.github.io/PrintSetu/admin/shop.html"
          : (location.origin + location.pathname);
        const data = await callFn("shop-request-password-reset", { email, redirect_to: redirectTo });
        authMsg(data.message || ("Password reset link sent to " + email + ". Please check your inbox (and Spam folder)."), "ok");
      } catch (err) {
        authMsg(err.message, "err");
      } finally {
        btn.disabled = false; btn.textContent = "Send Reset Link";
      }
    };

    $("reset-form").onsubmit = async (e) => {
      e.preventDefault();
      const pw = $("rp-new").value;
      const pw2 = $("rp-confirm").value;
      if (pw.length < 6) return authMsg("Password must be at least 6 characters.");
      if (pw !== pw2) return authMsg("Passwords do not match.");
      if (!recoveryToken) return authMsg("Reset link expired or missing. Request a new link.");
      const btn = $("reset-submit");
      btn.disabled = true; btn.textContent = "Updating…";
      try {
        const res = await fetch(sbUrl + "/auth/v1/user", {
          method: "PUT",
          headers: { "content-type": "application/json", apikey: sbKey, authorization: "Bearer " + recoveryToken },
          body: JSON.stringify({ password: pw }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error_description || data.msg || data.error || "Could not update password");
        recoveryToken = "";
        clearShopTokens();
        $("rp-new").value = ""; $("rp-confirm").value = "";
        showAuthView("login");
        authMsg("Password updated successfully! Sign in with your new password.", "ok");
      } catch (err) {
        authMsg(err.message, "err");
      } finally {
        btn.disabled = false; btn.textContent = "Update Password";
      }
    };

    $("auth-form").onsubmit = async (e) => {
      e.preventDefault();
      if (!sbUrl || !sbKey) return authMsg("Cloud connection is not configured yet.");
      $("auth-submit").disabled = true;
      const email = $("a-email").value.trim();
      const remember = Boolean($("a-remember")?.checked);
      try {
        const endpoint = authMode === "signup" ? "/auth/v1/signup" : "/auth/v1/token?grant_type=password";
        const res = await fetch(sbUrl + endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", apikey: sbKey },
          body: JSON.stringify({ email, password: $("a-pass").value }),
        });
        const tok = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(tok.error_description || tok.msg || tok.error || "Authentication failed");
        if (!tok.access_token) return authMsg("Account created! Check your email to confirm, then sign in.", "ok");
        saveShopSession(tok, email, remember);
        await bootSession();
      } catch (err) { authMsg(err.message, "err"); }
      finally { $("auth-submit").disabled = false; }
    };

    $("onb-form").onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await callFn("tenant-signup", {
          shop_name: $("o-shop").value.trim(),
          owner_name: $("o-owner").value.trim(),
          contact_phone: $("o-phone").value.trim() || undefined,
          address: $("o-addr").value.trim() || undefined,
        });
        if (!res.tenant) throw new Error("Shop creation failed.");
        await bootSession();
        toast("Welcome! Your 14-day trial and QR code are ready.");
      } catch (err) {
        $("onb-msg").textContent = err.message;
        $("onb-msg").className = "msg err";
      }
    };

    function stopShopRealtime() {
      if (realtimeDebounce) { clearTimeout(realtimeDebounce); realtimeDebounce = null; }
      if (realtimeHandle) { try { realtimeHandle.close(); } catch {} realtimeHandle = null; }
      realtimeState = "fallback";
    }
    function setLiveStatus(st) {
      realtimeState = st || "fallback";
      const pill = $("q-live-pill");
      const txt = $("q-live-text");
      const lbl = $("auto-refresh-label");
      if (pill) {
        pill.classList.remove("is-live", "is-connecting");
        if (realtimeState === "live") pill.classList.add("is-live");
        else if (realtimeState === "connecting") pill.classList.add("is-connecting");
      }
      if (txt) txt.textContent = realtimeState === "live" ? "Live" : realtimeState === "connecting" ? "Syncing…" : "Polling";
      if (lbl) lbl.textContent = realtimeState === "live" ? "Backup 30s" : "Auto 8s";
      scheduleQueuePoll();
    }
    function scheduleQueuePoll() {
      if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
      const intervalMs = realtimeState === "live" ? 30000 : 8000;
      refreshTimer = setInterval(() => {
        if ($("auto-refresh") && $("auto-refresh").checked) loadQueue(true);
      }, intervalMs);
    }
    function startShopRealtime() {
      stopShopRealtime();
      if (!activeTenant?.id || !window.PrintSetuRealtime || !sbUrl || !sbKey) {
        setLiveStatus("fallback");
        return;
      }
      realtimeHandle = window.PrintSetuRealtime.connect({
        url: sbUrl,
        anonKey: sbKey,
        topic: `ps_shop_${activeTenant.id}`,
        event: "order_update",
        onStatus: (st) => {
          setLiveStatus(st);
          if (st === "live") loadQueue(true);
        },
        onMessage: (payload) => {
          if (payload?.branch_id && activeBranch?.id && String(payload.branch_id) !== String(activeBranch.id)) return;
          if (realtimeDebounce) clearTimeout(realtimeDebounce);
          realtimeDebounce = setTimeout(() => {
            realtimeDebounce = null;
            loadQueue(true);
          }, 250);
        },
      });
    }

    function signOut() {
      stopShopRealtime();
      clearShopTokens();
      if (refreshTimer) clearInterval(refreshTimer);
      resetJobPopups();
      location.reload();
    }
    $("logout-btn").onclick = signOut;
    $("onb-logout").onclick = signOut;

    async function bootSession() {
      if (!sbUrl || !sbKey) return;
      if (!jwt && refreshToken) await refreshShopToken();
      if (!jwt) return;
      try { session = await callFn("my-session"); }
      catch (err) {
        if (refreshToken && await refreshShopToken()) {
          try { session = await callFn("my-session"); } catch {}
        }
        if (!session) {
          clearShopTokens();
          authMsg(err.message || "Session expired — please sign in again.");
          return;
        }
      }
      $("auth-screen").classList.add("hidden");
      if (!session.memberships?.length) {
        stopShopRealtime();
        $("app").classList.add("hidden");
        $("onboarding-screen").classList.remove("hidden");
        return;
      }
      $("onboarding-screen").classList.add("hidden");
      $("app").classList.remove("hidden");
      activeTenant = session.memberships[0].ps_tenants;
      const savedBrId = (() => { try { return sessionStorage.getItem("ps-shop-branch-id") || ""; } catch { return ""; } })();
      const tenantBranches = (session.branches || []).filter((b) => b.tenant_id === activeTenant.id);
      activeBranch = tenantBranches.find((b) => b.id === savedBrId) || tenantBranches[0] || session.branches[0];
      if (typeof resetJobPopups === "function") resetJobPopups();
      hydrateHeaderAndForms();
      const jobs = [loadQueue()];
      if (isOwnerOrManager() || currentRole() === "ACCOUNTANT") jobs.push(loadBilling());
      if (isOwnerOrManager()) jobs.push(loadCounters(true), loadStaff(true));
      await Promise.all(jobs);
      renderPoster();
      scheduleQueuePoll();
      startShopRealtime();
    }

    const ROLE_LABELS = {
      BUSINESS_OWNER: "Owner",
      BUSINESS_MANAGER: "Manager",
      BRANCH_MANAGER: "Branch Manager",
      COUNTER_OPERATOR: "Counter Operator",
      PRINT_TECHNICIAN: "Print Technician",
      ACCOUNTANT: "Accountant",
    };
    const RESTRICTED_STAFF_TABS = new Set(["counters", "staff", "agent", "settings", "billing"]);
    function currentMembership() { return session?.memberships?.[0] || {}; }
    function currentRole() { return String(currentMembership().role_code || "BUSINESS_OWNER"); }
    function isOwner() { return currentRole() === "BUSINESS_OWNER"; }
    function isOwnerOrManager() { return ["BUSINESS_OWNER", "BUSINESS_MANAGER"].includes(currentRole()); }
    function canToggleCounterOpen() { return ["BUSINESS_OWNER", "BUSINESS_MANAGER", "BRANCH_MANAGER"].includes(currentRole()); }
    function canRecordPayment() { return ["BUSINESS_OWNER", "BUSINESS_MANAGER", "COUNTER_OPERATOR", "ACCOUNTANT", "BRANCH_MANAGER"].includes(currentRole()); }
    function canApprovePrint() { return ["BUSINESS_OWNER", "BUSINESS_MANAGER", "COUNTER_OPERATOR", "PRINT_TECHNICIAN", "BRANCH_MANAGER"].includes(currentRole()); }
    function canConfigurePrinters() { return ["BUSINESS_OWNER", "BUSINESS_MANAGER", "BRANCH_MANAGER"].includes(currentRole()); }
    let countersMeta = { used: 0, max: 1 };
    let staffMeta = { used: 0, max: 2 };
    let staffCache = [];

    function switchActiveBranch(branchId) {
      const target = (session?.branches || []).find((b) => b.id === branchId && b.tenant_id === activeTenant?.id);
      if (!target) return;
      activeBranch = target;
      try { sessionStorage.setItem("ps-shop-branch-id", target.id); } catch {}
      $("ag-new-key")?.classList.add("hidden");
      lastGeneratedAgentKey = "";
      if (typeof resetJobPopups === "function") resetJobPopups();
      hydrateHeaderAndForms();
      renderPoster();
      loadQueue(true);
      if (!$("tab-counters").classList.contains("hidden")) renderCountersList();
      if (!$("tab-tools").classList.contains("hidden")) {
        const curTool = $("shop-tools-frame")?.dataset?.tool || "doc";
        openShopTool(curTool);
      }
      toast(`Switched to counter: ${target.name} (${target.short_code})`);
    }

    function agentOnlineStatus() {
      const ag = (session?.agents || []).find((a) => a.branch_id === activeBranch?.id);
      if (!ag) return { state: "NOT PAIRED", pill: "NEUTRAL", ag: null };
      const online = ag.last_seen_at && (Date.now() - Date.parse(ag.last_seen_at)) < 120000;
      return { state: online ? "ONLINE" : "OFFLINE", pill: online ? "ONLINE" : "OFFLINE", ag };
    }

    const VIRTUAL_PRINTER_RE = /(?:^fax(?:\s*\(copy\s*\d+\))?$|\bmicrosoft print to pdf\b|\bmicrosoft xps document writer\b|\bxps document writer\b|\bsend to onenote\b|\bonenote(?:\s*\(desktop\)|\s*for windows(?:\s*\d+)?|\s*\d+)?\b|\bmicrosoft shared fax\b|\bpc[-\s]?fax\b|\blan[-\s]?fax\b|\badobe pdf\b|\bfoxit.*pdf\b|\bcutepdf\b|\bpdfcreator\b|\bbullzip\b|\bdopdf\b|\bprimopdf\b|\bnitro pdf\b|\banydesk printer\b|\bteamviewer printer\b|\bsnagit\b|\bwebex document loader\b|\bevernote\b|\bpdf writer\b|\bpdf printer\b|\bvirtual printer\b)/i;
    function isVirtualPrinterName(name) {
      return VIRTUAL_PRINTER_RE.test(String(name || "").trim());
    }

    function renderAgentStatusUi() {
      if (!activeTenant || !activeBranch) return;
      const agInfo = agentOnlineStatus();
      const kpiEl = $("kpi-agent");
      if (kpiEl) {
        const isOnline = agInfo.state === "ONLINE";
        const shortTime = agInfo.ag?.last_seen_at
          ? new Date(agInfo.ag.last_seen_at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })
          : "";
        kpiEl.className = "bento-agent-chip " + (isOnline ? "on" : "off");
        kpiEl.innerHTML = `<span class="dot"></span><span>${isOnline ? "PC Online" : agInfo.ag ? `PC Offline${shortTime ? " · " + esc(shortTime) : ""}` : "PC Not Paired"}</span>`;
        kpiEl.title = agInfo.ag?.last_seen_at ? `Last seen ${new Date(agInfo.ag.last_seen_at).toLocaleString("en-IN")}` : "Pair Windows PC Agent";
      }
      if ($("fb-agent")) {
        $("fb-agent").textContent = agInfo.state === "ONLINE" ? "Online" : agInfo.ag ? "Offline" : "Not paired";
        $("fb-agent").className = "feat-badge " + (agInfo.state === "ONLINE" ? "live" : "warn");
      }
      if ($("agent-status-box")) {
        if (agInfo.ag) {
          $("agent-status-box").className = "msg " + (agInfo.state === "ONLINE" ? "ok" : "warn");
          const realPrinters = (agInfo.ag.last_printers || []).filter((n) => !isVirtualPrinterName(n));
          const detail = agInfo.ag.last_seen_at
            ? ` · Last seen ${new Date(agInfo.ag.last_seen_at).toLocaleTimeString("en-IN")}`
            : ` · Never connected yet — open PrintSetu PC Agent → paste key → Connect Now`;
          $("agent-status-box").textContent = `${agInfo.ag.label} (${agInfo.ag.key_prefix}…) is ${agInfo.state}` +
            (agInfo.ag.last_version ? ` · v${agInfo.ag.last_version}` : "") +
            (realPrinters.length ? ` · Printers: ${realPrinters.join(", ")}` : "") +
            detail;
        } else {
          $("agent-status-box").className = "msg warn";
          $("agent-status-box").textContent = "No Windows PC Agent paired yet. Generate a key below to start automatic printing.";
        }
      }
    }

    function shopInitials(name) {
      const parts = String(name || "PS").trim().split(/\s+/).filter(Boolean);
      if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
      return String(parts[0] || "PS").slice(0, 2).toUpperCase();
    }
    let pendingLogoUrl = undefined; // undefined = unchanged, null = remove, string = new data URL
    function activeLogoUrl() {
      if (pendingLogoUrl !== undefined) return pendingLogoUrl;
      return activeTenant?.logo_path || null;
    }
    function applyShopAvatars() {
      if (!activeTenant) return;
      const name = activeTenant.name || "Shop";
      const ini = shopInitials(name);
      const color = activeTenant.brand_color && /^#[0-9a-f]{6}$/i.test(activeTenant.brand_color) ? activeTenant.brand_color : "#087ab7";
      const savedLogo = activeTenant.logo_path || null;
      const hasSaved = savedLogo && /^data:image\/(png|jpeg|webp);base64,/i.test(savedLogo);

      // Header avatar
      if (hasSaved) {
        $("hdr-logo").src = savedLogo; $("hdr-logo").classList.remove("hidden"); $("hdr-initial").classList.add("hidden");
      } else {
        $("hdr-initial").textContent = ini; $("hdr-initial").style.color = color;
        $("hdr-initial").classList.remove("hidden"); $("hdr-logo").classList.add("hidden");
      }
      // Poster avatar
      if (hasSaved) {
        $("poster-logo").src = savedLogo; $("poster-logo").classList.remove("hidden"); $("poster-initial").classList.add("hidden");
      } else {
        $("poster-initial").textContent = ini; $("poster-initial").style.color = color;
        $("poster-initial").classList.remove("hidden"); $("poster-logo").classList.add("hidden");
      }
      // Settings preview (reflects unsaved logo pick immediately)
      const prev = activeLogoUrl();
      if (prev && /^data:image\/(png|jpeg|webp);base64,/i.test(prev)) {
        $("s-logo-prev-img").src = prev; $("s-logo-prev-img").classList.remove("hidden"); $("s-logo-prev-ini").classList.add("hidden");
      } else {
        $("s-logo-prev-ini").textContent = ini; $("s-logo-prev-ini").style.color = color;
        $("s-logo-prev-ini").classList.remove("hidden"); $("s-logo-prev-img").classList.add("hidden");
      }
    }

    function hydrateHeaderAndForms() {
      const t = activeTenant, b = activeBranch;
      if (t.brand_color && /^#[0-9a-f]{6}$/i.test(t.brand_color)) {
        document.documentElement.style.setProperty("--brand", t.brand_color);
      }
      const membership = currentMembership();
      const userEmail = String(session?.user?.email || "").trim();
      const userName = String(membership.full_name || userEmail || "Shop User").trim();
      const roleLabel = ROLE_LABELS[membership.role_code] || String(membership.role_code || "Member").replace(/_/g, " ");
      const tenantBranches = (session?.branches || []).filter((x) => x.tenant_id === t.id);
      const branchCount = tenantBranches.length || 1;
      const maxBranches = Math.max(1, Number(t.ps_plans?.max_branches || countersMeta.max || 1));
      const maxStaff = Math.max(1, Number(t.ps_plans?.max_staff || staffMeta.max || 2));
      countersMeta.max = maxBranches;
      if (!countersMeta.used) countersMeta.used = branchCount;
      staffMeta.max = maxStaff;

      $("hdr-shop").textContent = t.name;
      $("hdr-sub").textContent = `${b.name} · ${userName} (${roleLabel})`;
      $("hdr-plan").innerHTML = `<span class="dot"></span>${esc(t.status)}`;
      $("hdr-plan").className = "pill " + t.status;
      $("hdr-toggle-open").textContent = b.is_open ? "● OPEN" : "○ CLOSED";
      $("hdr-toggle-open").className = "bento-open-pill " + (b.is_open ? "open" : "closed");
      $("hdr-toggle-open").classList.toggle("hidden", !canToggleCounterOpen());
      applyShopAvatars();

      // Role-based UI scoping (Owner & Business Manager see everything; Counter staff see Queue/Tools/QR/Updates)
      document.querySelectorAll("#shop-home .feat-btn[data-open]").forEach((btn) => {
        const key = btn.dataset.open;
        if (RESTRICTED_STAFF_TABS.has(key)) {
          btn.classList.toggle("hidden", !isOwnerOrManager() && !(key === "billing" && currentRole() === "ACCOUNTANT"));
        }
      });
      if ($("home-pr-pair")) $("home-pr-pair").classList.toggle("hidden", !isOwnerOrManager());
      // Managers cannot assign BUSINESS_MANAGER role
      const mgrOpt = document.querySelector('#st-role option[value="BUSINESS_MANAGER"]');
      if (mgrOpt) mgrOpt.classList.toggle("hidden", !isOwner());

      const switcherHtml = branchCount > 1
        ? `<div class="bento-counter-row">
            <select id="active-branch-sel" class="branch-sel" aria-label="Switch active counter">
              ${tenantBranches.map((br) => `<option value="${esc(br.id)}"${br.id === b.id ? " selected" : ""}>${esc(br.name)} (${esc(br.short_code)})</option>`).join("")}
            </select>
            ${isOwnerOrManager() ? `<button type="button" class="bento-mini-btn" id="ss-manage-br">Manage</button>` : ""}
          </div>`
        : (isOwnerOrManager() ? `<div class="bento-counter-row"><button type="button" class="bento-mini-btn" id="ss-manage-br">+ Counter (${countersMeta.used}/${maxBranches})</button></div>` : "");

      const stripEl = $("home-status-strip");
      if (stripEl) {
        stripEl.innerHTML = `
          <div class="bento-eyebrow">Shop QR Code</div>
          <button type="button" class="kpi-qr-btn num" id="kpi-copy-qr" title="Tap to copy customer QR link">${esc(b.short_code)} <span class="cp">⧉</span></button>
          ${switcherHtml}`;
        if ($("kpi-copy-qr")) {
          $("kpi-copy-qr").onclick = async () => {
            try { await navigator.clipboard.writeText(currentQrUrl()); toast(`Copied QR link: ${b.short_code}`); }
            catch { toast(currentQrUrl(), "warn"); }
          };
        }
        if ($("active-branch-sel")) $("active-branch-sel").onchange = (ev) => switchActiveBranch(ev.target.value);
        if ($("ss-manage-br")) $("ss-manage-br").onclick = () => openShopFeature("counters");
      }

      const used = Number(t.monthly_jobs_used || 0);
      const limit = Number(t.custom_job_quota || t.ps_plans?.max_jobs_per_month || 150);
      const pct = Math.min(100, Math.round((used / Math.max(1, limit)) * 100));
      const barCls = pct >= 100 ? "full" : pct >= 80 ? "high" : "";
      const expiry = t.status === "TRIAL" ? t.trial_ends_at : t.subscription_ends_at;

      $("kpis").innerHTML = `
        <div class="quota-left">
          <b>${esc(t.ps_plans?.name || t.plan_id)}</b>
          ${expiry ? `<small>· Until ${esc(new Date(expiry).toLocaleDateString("en-IN"))}</small>` : `<small>· ${esc(t.status)}</small>`}
        </div>
        <div class="quota-right">
          <div class="bar" aria-label="Monthly quota usage"><div class="${barCls}" style="width:${pct}%"></div></div>
          <span class="quota-num num">${fmtInt(used)} / ${fmtInt(limit)} jobs</span>
        </div>`;

      if ($("fb-qr")) $("fb-qr").textContent = "QR";
      if ($("fb-plan")) $("fb-plan").textContent = t.status || "Plan";
      if ($("fb-counters")) $("fb-counters").textContent = `${countersMeta.used}/${maxBranches}`;
      if ($("fb-staff")) $("fb-staff").textContent = staffMeta.used ? `${staffMeta.used}/${maxStaff}` : `Max ${maxStaff}`;
      if ($("home-pr-config")) $("home-pr-config").classList.toggle("hidden", !isOwnerOrManager());
      if ($("s-route-branch")) $("s-route-branch").textContent = `${b.name} (${b.short_code})`;
      renderAgentStatusUi();
      renderConnectedPrinters();
      applyShopFeatureEntitlements();

      if (!$("p-phone").dataset.touched) $("p-phone").value = t.contact_phone || "";
      if (!$("p-addr").dataset.touched) $("p-addr").value = t.address || "";
      if (!$("p-color").dataset.touched) $("p-color").value = t.brand_color || "#087ab7";

      $("s-open").checked = Boolean(b.is_open);
      $("s-autoprint").checked = Boolean(b.auto_print);
      $("s-paused").checked = Boolean(b.queue_paused);
      if ($("s-autobalance")) $("s-autobalance").checked = Boolean(b.auto_balance);
      $("s-exp").value = String(b.default_expire_minutes ?? 1440);
      $("s-color").value = t.brand_color || "#087ab7";
      $("s-phone").value = t.contact_phone || "";
      $("s-addr").value = t.address || "";
      if ($("s-upi-id")) {
        $("s-upi-id").value = t.upi_id || "";
        $("s-upi-name").value = t.upi_payee_name || "";
        const ownerEditable = isOwner();
        $("s-upi-id").disabled = !ownerEditable;
        $("s-upi-name").disabled = !ownerEditable;
        if ($("s-gstin")) {
          $("s-gstin").value = t.tax_id || "";
          $("s-gstin").disabled = !ownerEditable;
        }
        $("s-upi-owner-note").textContent = ownerEditable
          ? "Leave UPI ID blank if you only want cash/manual counter payments."
          : "Only the Shop Owner can change the shop UPI ID and payee name.";
        const upiSt = $("s-upi-status");
        if (upiSt) {
          upiSt.textContent = t.upi_id ? "UPI Active · 0% Fee" : "Not Configured";
          upiSt.className = "pill " + (t.upi_id ? "ACTIVE" : "NEUTRAL");
        }
      }
      const a4 = b.pricing_config?.rates_paise?.A4 || {};
      $("r-a4-bw-s").value = ((a4.bw_simplex ?? 200) / 100);
      $("r-a4-bw-d").value = ((a4.bw_duplex ?? 300) / 100);
      $("r-a4-c-s").value = ((a4.color_simplex ?? 1000) / 100);
      $("r-a4-c-d").value = ((a4.color_duplex ?? 1800) / 100);
      $("r-min").value = ((b.pricing_config?.minimum_order_paise ?? 0) / 100);
      $("r-tax").value = ((b.pricing_config?.tax_rate_bps ?? 0) / 100);
    }

    function upiClaimBadgeHtml(o) {
      if (!o.customer_paid_claimed_at || o.payment_status === "PAID") return "";
      const tm = new Date(o.customer_paid_claimed_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      return `<div><span class="pill UPI_CLAIMED"><span class="dot"></span>UPI CLAIMED · ${esc(tm)}</span></div>`
        + (o.customer_upi_ref ? `<div class="upi-ref-line">UTR: ${esc(o.customer_upi_ref)}</div>` : "");
    }

    function buildOrderWaUrl(o) {
      const digitsRaw = String(o.customer_phone || "").replace(/\D/g, "");
      const phone = digitsRaw.length === 10 ? "91" + digitsRaw : (digitsRaw.length >= 11 ? digitsRaw : "");
      const shopTitle = (typeof activeTenant !== "undefined" && activeTenant?.name) ? activeTenant.name : "PrintSetu Shop";
      const due = Math.max(0, Number(o.total_paise || 0) - Number(o.paid_paise || 0));
      const paid = o.payment_status === "PAID";
      const upiId = activeTenant?.upi_id ? String(activeTenant.upi_id).trim() : "";
      let statusLine = `Status: ${o.status}`;
      if (o.status === "COMPLETED" || o.status === "COLLECTED") {
        statusLine = "✅ Your order is ready for pickup at the counter!";
      } else if (o.status === "AWAITING_PAYMENT") {
        statusLine = `⏳ Waiting for payment of ${fmt(due)}.`;
      } else if (o.status === "PRINTING") {
        statusLine = "🖨 Your document is printing now.";
      } else if (o.status === "QUEUED") {
        statusLine = "📋 Your order is in the print queue.";
      }
      const parts = [
        `*${shopTitle}*`,
        `Token: *${o.token_number || "—"}*`,
        statusLine,
        o.file_name ? `Item: ${o.file_name}` : "",
        `Total: ${fmt(o.total_paise)} (${paid ? "Paid ✓" : `Due ${fmt(due)}`})`,
        !paid && due > 0 && upiId ? `Pay via UPI: ${upiId}` : "",
      ].filter(Boolean);
      const text = encodeURIComponent(parts.join("\n"));
      return phone ? `https://wa.me/${phone}?text=${text}` : `https://wa.me/?text=${text}`;
    }

    function orderActionBtns(o) {
      const due = Math.max(0, Number(o.total_paise) - Number(o.paid_paise));
      const claimed = Boolean(o.customer_paid_claimed_at) && o.payment_status !== "PAID";
      return (
        (!o.file_deleted_at && o.storage_path ? `<button type="button" class="btn sec sm" onclick="window.__dlJob('${esc(o.id)}')">File</button>` : "") +
        (o.payment_status !== "PAID" && due > 0 && o.status !== "CANCELLED"
          ? `<button type="button" class="btn ok sm" onclick="window.__payJob('${esc(o.id)}',${due},'CASH')">Cash</button>
             <button type="button" class="btn ${claimed ? "upi-confirm" : "ok"} sm" onclick="window.__payJob('${esc(o.id)}',${due},'UPI')">${claimed ? "✓ Confirm UPI" : "UPI"}</button>` : "") +
        (o.status === "AWAITING_PAYMENT" ? `<button type="button" class="btn sm" onclick="window.__jobAct('job-approve','${esc(o.id)}')">Print</button>` : "") +
        (o.status === "FAILED" || o.reconcile_required ? `<button type="button" class="btn sm" onclick="window.__jobAct('job-retry','${esc(o.id)}')">Retry</button>` : "") +
        (o.status !== "CANCELLED" ? `<button type="button" class="btn sec sm" onclick="window.__openOrderReceipt('${esc(o.id)}')" title="Print 58mm / 80mm / A4 Receipt">🧾 Bill</button>` : "") +
        (o.status !== "CANCELLED" ? `<a class="btn wa sm" href="${esc(buildOrderWaUrl(o))}" target="_blank" rel="noopener" title="Send WhatsApp update / receipt">💬 WA</a>` : "") +
        (!["COMPLETED","CANCELLED","COLLECTED"].includes(o.status) ? `<button type="button" class="btn danger sm" onclick="window.__jobAct('job-cancel','${esc(o.id)}')">Cancel</button>` : "")
      );
    }

    function renderQueue() {
      const activeCnt = ordersCache.filter((o) => ["AWAITING_PAYMENT", "QUEUED", "PRINTING", "RECEIVED"].includes(o.status)).length;
      const claimCnt = ordersCache.filter((o) => o.customer_paid_claimed_at && o.payment_status !== "PAID" && o.status !== "CANCELLED").length;
      if ($("fb-queue")) {
        $("fb-queue").textContent = claimCnt ? `${claimCnt} UPI!` : activeCnt ? `${activeCnt} live` : `${ordersCache.length}`;
        $("fb-queue").className = "feat-badge " + (claimCnt ? "warn" : activeCnt ? "live" : "");
      }
      const q = $("q-search").value.trim().toLowerCase();
      const rows = ordersCache.filter((o) => {
        if (orderFilter !== "ALL" && o.status !== orderFilter) return false;
        if (!q) return true;
        return (o.token_number || "").toLowerCase().includes(q) || (o.customer_name || "").toLowerCase().includes(q) || (o.file_name || "").toLowerCase().includes(q) || (o.customer_upi_ref || "").toLowerCase().includes(q);
      });

      if (!rows.length) {
        const empty = `<div class="empty"><b>${ordersCache.length ? "No matching orders" : "Waiting for your first QR order"}</b>${ordersCache.length ? "Try clearing your search or status filter." : "Open the QR Poster tab, print it, and scan with your phone camera!"}</div>`;
        $("q-body").innerHTML = `<tr><td colspan="6">${empty}</td></tr>`;
        $("q-cards").innerHTML = empty;
      } else {
        $("q-body").innerHTML = rows.map((o) => {
          const specs = `${esc(o.paper_size)} · ${o.is_color ? "Color" : "B&W"} · ${o.is_duplex ? "Duplex" : "Single"} · ${o.copies}×${o.page_count ? " (" + o.page_count + "p)" : ""}`;
          const routed = o.assigned_printer ? `<div class="spec-line" style="color:#0369a1;font-weight:600">→ ${esc(o.assigned_printer)}</div>` : "";
          return `<tr>
            <td><b>${esc(o.token_number)}</b><div class="spec-line">${esc(o.customer_name || "Guest")}${o.customer_phone ? " · " + esc(o.customer_phone) : ""}</div></td>
            <td><div style="font-weight:500;max-width:240px;overflow-wrap:anywhere">${esc(o.file_name || "—")}</div><div class="spec-line">${specs}</div>${routed}</td>
            <td><span class="pill ${esc(o.status)}"><span class="dot"></span>${esc(o.status)}</span>${o.last_error ? `<div class="spec-line" style="color:#b91c1c">${esc(o.last_error)}</div>` : ""}</td>
            <td><span class="pill ${esc(o.payment_status)}">${esc(o.payment_status)}</span>${upiClaimBadgeHtml(o)}</td>
            <td class="num"><b>${fmt(o.total_paise)}</b><div class="spec-line">Paid ${fmt(o.paid_paise)}</div></td>
            <td><div class="row" style="gap:5px">${orderActionBtns(o)}</div></td>
          </tr>`;
        }).join("");

        $("q-cards").innerHTML = rows.map((o) => {
          const specs = `${esc(o.paper_size)} · ${o.is_color ? "Color" : "B&W"} · ${o.is_duplex ? "Duplex" : "Single"} · ${o.copies}×${o.page_count ? " (" + o.page_count + "p)" : ""}`;
          const routed = o.assigned_printer ? `<div class="spec-line" style="color:#0369a1;font-weight:600;margin:-4px 0 8px">→ ${esc(o.assigned_printer)}</div>` : "";
          return `<article class="m-card">
            <div class="m-card-head">
              <div style="min-width:0">
                <div style="font-weight:700;font-size:14.5px">${esc(o.token_number)}</div>
                <div class="spec-line">${esc(o.customer_name || "Guest")}${o.customer_phone ? " · " + esc(o.customer_phone) : ""}</div>
              </div>
              <span class="pill ${esc(o.status)}"><span class="dot"></span>${esc(o.status)}</span>
            </div>
            <div style="font-size:13px;font-weight:500;overflow-wrap:anywhere">${esc(o.file_name || "—")}</div>
            <div class="spec-line" style="margin-bottom:8px">${specs}</div>${routed}
            <div class="m-grid">
              <div class="m-kv"><span>Payment</span><span class="pill ${esc(o.payment_status)}">${esc(o.payment_status)}</span>${upiClaimBadgeHtml(o)}</div>
              <div class="m-kv"><span>Total / Paid</span><b class="num">${fmt(o.total_paise)}</b> <span class="mut">(${fmt(o.paid_paise)})</span></div>
            </div>
            ${o.last_error ? `<div class="spec-line" style="color:#b91c1c;margin-top:6px">${esc(o.last_error)}</div>` : ""}
            <div class="m-acts">${orderActionBtns(o)}</div>
          </article>`;
        }).join("");
      }

      renderConnectedPrinters();
    }

    let printerQuota = { used: 0, max: 2, plan_name: "" };

    function getBranchPrinterPools() {
      const bw = Array.isArray(activeBranch?.bw_printers) ? activeBranch.bw_printers.filter((n) => n && !isVirtualPrinterName(n)) : [];
      const clr = Array.isArray(activeBranch?.color_printers) ? activeBranch.color_printers.filter((n) => n && !isVirtualPrinterName(n)) : [];
      return { bw, clr };
    }

    function getEffectivePrinterQuota() {
      const planMax = Math.max(1, Number(activeTenant?.ps_plans?.max_printers || printerQuota.max || 2));
      const planName = String(activeTenant?.ps_plans?.name || printerQuota.plan_name || activeTenant?.plan_id || "current");
      const branches = (session?.branches || []).filter((br) => br.tenant_id === activeTenant?.id);
      const usedSet = new Set();
      if (branches.length) {
        for (const br of branches) {
          const src = br.id === activeBranch?.id ? activeBranch : br;
          for (const n of [...(Array.isArray(src.bw_printers) ? src.bw_printers : []), ...(Array.isArray(src.color_printers) ? src.color_printers : [])]) {
            const nm = String(n || "").trim();
            if (nm && !isVirtualPrinterName(nm)) usedSet.add(`${br.id}\0${nm}`);
          }
        }
      }
      const used = branches.length ? usedSet.size : Number(printerQuota.used || 0);
      return { used, max: planMax, plan_name: planName };
    }

    function renderPrinterRouteSummaryHtml() {
      const { bw, clr } = getBranchPrinterPools();
      const q = getEffectivePrinterQuota();
      const bwTxt = bw.length ? bw.join(", ") : "Any printer (auto)";
      const clrTxt = clr.length ? clr.join(", ") : "Any printer (auto)";
      const fullCls = q.used >= q.max ? " full" : "";
      return `<span class="pr-sum-pill quota${fullCls}" title="${esc(q.plan_name)} plan limit">Plan limit: ${q.used}/${q.max} printer${q.max === 1 ? "" : "s"}</span>`
        + `<span class="pr-sum-pill bw">B&amp;W: ${esc(bwTxt)}</span>`
        + `<span class="pr-sum-pill clr">Color: ${esc(clrTxt)}</span>`;
    }

    async function savePrinterRoleToggle(printerName, mode, btn) {
      if (!canConfigurePrinters()) return toast("Only Shop Owner or Manager can configure printers.", "err");
      if (!activeTenant?.id || !activeBranch?.id) return;
      const { bw, clr } = getBranchPrinterPools();
      const nextBw = new Set(bw);
      const nextClr = new Set(clr);
      const wasAssignedHere = nextBw.has(printerName) || nextClr.has(printerName);
      if (mode === "bw") {
        if (nextBw.has(printerName)) nextBw.delete(printerName);
        else nextBw.add(printerName);
      } else if (mode === "color") {
        if (nextClr.has(printerName)) nextClr.delete(printerName);
        else nextClr.add(printerName);
      }
      const willBeAssignedHere = nextBw.has(printerName) || nextClr.has(printerName);
      if (!wasAssignedHere && willBeAssignedHere) {
        const q = getEffectivePrinterQuota();
        if (q.used >= q.max) {
          toast(`Printer limit reached (${q.used}/${q.max} on ${q.plan_name}). Unselect a printer or upgrade your plan to add more.`, "err");
          return;
        }
      }
      if (btn) btn.disabled = true;
      try {
        const res = await callFn("branch-update-settings", {
          tenant_id: activeTenant.id,
          branch_id: activeBranch.id,
          bw_printers: [...nextBw],
          color_printers: [...nextClr],
        });
        if (res.branch) {
          activeBranch = res.branch;
          if (session?.branches) {
            session.branches = session.branches.map((x) => (x.id === activeBranch.id ? activeBranch : x));
          }
        }
        if (res.printer_quota) printerQuota = res.printer_quota;
        renderConnectedPrinters();
        const modeLbl = mode === "color" ? "Color" : "B&W";
        const enabled = mode === "color" ? nextClr.has(printerName) : nextBw.has(printerName);
        toast(`${printerName} ${enabled ? "assigned to" : "removed from"} ${modeLbl} prints.`);
      } catch (e) {
        toast(e.message, "err");
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    function bindPrinterRoleClicks(root) {
      if (!root || root.dataset.prBound === "1") return;
      root.dataset.prBound = "1";
      root.addEventListener("click", (ev) => {
        const btn = ev.target.closest("[data-pr-toggle]");
        if (!btn) return;
        savePrinterRoleToggle(btn.dataset.printer, btn.dataset.mode, btn);
      });
    }

    function renderConnectedPrinters(updatedLabel = "") {
      const realPrinters = printersCache.filter((p) => !isVirtualPrinterName(p.printer_name));
      const { bw, clr } = getBranchPrinterPools();
      const bwSet = new Set(bw);
      const clrSet = new Set(clr);
      const editable = canConfigurePrinters();
      const quota = getEffectivePrinterQuota();
      const quotaFull = quota.used >= quota.max;
      const quotaOver = quota.used > quota.max;
      const agOnline = agentOnlineStatus().state === "ONLINE";

      const overWarnHtml = quotaOver
        ? `<div class="msg warn" style="flex-basis:100%;margin:4px 0 0;padding:8px 10px;font-size:12px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">`
          + `<span><b>⚠ Over plan limit (${quota.used}/${quota.max}):</b> Unselect ${quota.used - quota.max} printer${quota.used - quota.max === 1 ? "" : "s"} below or upgrade your plan. Only ${quota.max} printer${quota.max === 1 ? "" : "s"} will run until then.</span>`
          + (isOwnerOrManager() ? `<button type="button" class="btn ok sm" data-open-billing="1" style="padding:3px 9px;font-size:11px">Upgrade Plan →</button>` : "")
          + `</div>`
        : "";
      const sumHtml = renderPrinterRouteSummaryHtml() + overWarnHtml;
      if ($("home-pr-route-summary")) {
        $("home-pr-route-summary").innerHTML = sumHtml;
        $("home-pr-route-summary").classList.toggle("hidden", !realPrinters.length && !quotaOver);
        $("home-pr-route-summary").querySelector("[data-open-billing]")?.addEventListener("click", () => openShopFeature("billing"));
      }
      if ($("pr-route-summary")) {
        $("pr-route-summary").innerHTML = renderPrinterRouteSummaryHtml()
          + (quotaFull && !quotaOver && isOwnerOrManager() ? `<button type="button" class="btn ok sm" id="pr-quota-upg-btn" style="padding:3px 9px;font-size:11px">Upgrade Plan →</button>` : "")
          + overWarnHtml;
        if ($("pr-quota-upg-btn")) $("pr-quota-upg-btn").onclick = () => openShopFeature("billing");
        $("pr-route-summary").querySelector("[data-open-billing]")?.addEventListener("click", () => openShopFeature("billing"));
      }

      const roleChips = (name) => {
        const isBw = bwSet.has(name);
        const isClr = clrSet.has(name);
        const lockedNew = quotaFull && !isBw && !isClr;
        if (editable) {
          return `<div class="pr-roles">
            <button type="button" class="pr-role-btn bw${isBw ? " on" : ""}${lockedNew ? " is-locked" : ""}" data-pr-toggle="1" data-printer="${esc(name)}" data-mode="bw" title="${lockedNew ? `Plan limit reached (${quota.used}/${quota.max})` : "Assign for Black &amp; White prints"}">${isBw ? "✓ " : lockedNew ? "🔒 " : ""}B&amp;W</button>
            <button type="button" class="pr-role-btn clr${isClr ? " on" : ""}${lockedNew ? " is-locked" : ""}" data-pr-toggle="1" data-printer="${esc(name)}" data-mode="color" title="${lockedNew ? `Plan limit reached (${quota.used}/${quota.max})` : "Assign for Color prints"}">${isClr ? "✓ " : lockedNew ? "🔒 " : ""}Color</button>
          </div>`;
        }
        const tags = [];
        if (isBw) tags.push(`<span class="pr-role-tag bw">B&amp;W</span>`);
        if (isClr) tags.push(`<span class="pr-role-tag clr">Color</span>`);
        if (!tags.length) tags.push(`<span class="pr-role-tag">Auto</span>`);
        return `<div class="pr-roles">${tags.join("")}</div>`;
      };

      const cardsHtml = realPrinters.map((p) => {
        const lvl = (v) => (v === null || v === undefined ? "—" : v + "%");
        const hasSupplies = p.paper_level_percent != null || p.toner_level_percent != null || p.ink_level_percent != null;
        const baseSub = hasSupplies
          ? `Q:${p.queue_length || 0} · P:${lvl(p.paper_level_percent)} T:${lvl(p.toner_level_percent)} I:${lvl(p.ink_level_percent)}`
          : `Queue: ${p.queue_length || 0}`;
        const sub = agOnline ? baseSub : `PC offline · Last: ${p.state}`;
        const dotCls = agOnline ? p.state : "";
        const pillCls = agOnline ? p.state : "NEUTRAL";
        const pillTxt = agOnline ? p.state : "OFFLINE";
        return `<div class="pr-card pr-card-col">
          <div class="pr-card-top">
            <div class="pr-card-main">
              <span class="pr-dot ${esc(dotCls)}" aria-hidden="true"></span>
              <div class="pr-meta">
                <b class="pr-name">${esc(p.printer_name)}</b>
                <div class="pr-sub">${esc(sub)}${agOnline && p.alerts?.length ? ` · <span style="color:#b91c1c">${esc(p.alerts.join(", "))}</span>` : ""}</div>
              </div>
            </div>
            <span class="pill ${esc(pillCls)}">${esc(pillTxt)}</span>
          </div>
          ${roleChips(p.printer_name)}
        </div>`;
      }).join("") || `<div class="mut">No physical printers detected yet — pair your Windows PC Agent to see real printers.</div>`;

      if ($("pr-grid")) { $("pr-grid").innerHTML = cardsHtml; bindPrinterRoleClicks($("pr-grid")); }
      if ($("home-pr-grid")) { $("home-pr-grid").innerHTML = cardsHtml; bindPrinterRoleClicks($("home-pr-grid")); }
      if ($("pr-route-list")) {
        $("pr-route-list").innerHTML = realPrinters.map((p) => `
          <div class="pr-route-row">
            <div class="pr-card-main" style="min-width:160px">
              <span class="pr-dot ${esc(agOnline ? p.state : "")}" aria-hidden="true"></span>
              <div class="pr-meta">
                <b class="pr-name">${esc(p.printer_name)}</b>
                <div class="pr-sub">${agOnline ? `${esc(p.state)} · Queue ${p.queue_length || 0}` : `PC offline · Last: ${esc(p.state)}`}</div>
              </div>
            </div>
            ${roleChips(p.printer_name)}
          </div>`).join("") || `<div class="mut">No physical printers detected yet — pair your Windows PC Agent to configure Color &amp; B&amp;W routing.</div>`;
        bindPrinterRoleClicks($("pr-route-list"));
      }
      const cntEl = $("home-pr-count");
      if (cntEl) {
        if (!realPrinters.length) {
          cntEl.textContent = "0 connected";
          cntEl.className = "pill NEUTRAL";
        } else if (!agOnline) {
          cntEl.textContent = `PC offline · ${realPrinters.length} saved`;
          cntEl.className = "pill WARNING";
        } else {
          const readyCnt = realPrinters.filter((p) => p.state === "READY" || p.state === "PRINTING").length;
          cntEl.textContent = readyCnt === realPrinters.length ? `${realPrinters.length} ready` : `${readyCnt}/${realPrinters.length} ready`;
          cntEl.className = "pill " + (readyCnt > 0 ? "ONLINE" : "WARNING");
        }
      }
      if (updatedLabel && $("home-pr-updated")) $("home-pr-updated").textContent = updatedLabel;
    }

    // ── Queue Job Popup Notifications (1-tap payment & print approval on any screen) ──
    const ALERT_SOUND_KEY = "ps-shop-alert-sound";
    let alertSoundOn = (() => { try { return localStorage.getItem(ALERT_SOUND_KEY) !== "0"; } catch { return true; } })();
    let queuePrimed = false;
    let seenOrderState = new Map(); // orderId -> { claimKey, status, payment_status }
    let dismissedPopupKeys = new Set(); // `${orderId}|${claimKey}`

    function orderClaimKey(o) {
      if (o.customer_paid_claimed_at && o.payment_status !== "PAID") {
        return "claim:" + String(o.customer_paid_claimed_at) + ":" + String(o.customer_upi_ref || "");
      }
      return "new";
    }

    function isActionablePopupOrder(o) {
      if (!o || ["CANCELLED", "COMPLETED", "COLLECTED"].includes(o.status)) return false;
      const due = Math.max(0, Number(o.total_paise) - Number(o.paid_paise));
      const needsPay = o.payment_status !== "PAID" && due > 0;
      const awaiting = o.status === "AWAITING_PAYMENT";
      const claimed = Boolean(o.customer_paid_claimed_at) && o.payment_status !== "PAID";
      return claimed || awaiting || needsPay;
    }

    function resetJobPopups() {
      queuePrimed = false;
      seenOrderState.clear();
      dismissedPopupKeys.clear();
      const wrap = $("job-pop-wrap");
      if (wrap) { wrap.innerHTML = ""; wrap.classList.add("hidden"); }
      const cntEl = $("hdr-alert-cnt");
      if (cntEl) cntEl.classList.add("hidden");
    }

    function playJobAlertSound(isUpiClaim) {
      if (!alertSoundOn) return;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        const ctx = new AC();
        const now = ctx.currentTime;
        const freqs = isUpiClaim ? [660, 880, 1046] : [587, 784];
        freqs.forEach((f, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(f, now + idx * 0.11);
          gain.gain.setValueAtTime(0.001, now + idx * 0.11);
          gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.11 + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.24);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + idx * 0.11);
          osc.stop(now + idx * 0.11 + 0.26);
        });
        setTimeout(() => ctx.close?.().catch?.(() => {}), 700);
      } catch {}
      try { navigator.vibrate?.(isUpiClaim ? [140, 70, 140, 70, 140] : [120, 60, 120]); } catch {}
    }

    function showBrowserJobNotif(o, isUpiClaim) {
      try {
        if (!("Notification" in window) || Notification.permission !== "granted" || !document.hidden) return;
        const due = Math.max(0, Number(o.total_paise) - Number(o.paid_paise));
        const title = isUpiClaim ? `UPI Claimed · ${o.token_number}` : `New Print Job · ${o.token_number}`;
        const body = `${o.customer_name || "Guest"} · ${fmt(due)}${o.customer_upi_ref ? ` · UTR: ${o.customer_upi_ref}` : ""}`;
        const n = new Notification(title, { body, tag: "ps-job-" + o.id, icon: "./assets/brand/printsetu-favicon-192.png" });
        n.onclick = () => { window.focus(); openShopFeature("queue"); n.close(); };
      } catch {}
    }

    function getPendingPopupOrders() {
      return ordersCache
        .filter(isActionablePopupOrder)
        .sort((a, b) => {
          const ac = Boolean(a.customer_paid_claimed_at && a.payment_status !== "PAID") ? 0 : (a.status === "AWAITING_PAYMENT" ? 1 : 2);
          const bc = Boolean(b.customer_paid_claimed_at && b.payment_status !== "PAID") ? 0 : (b.status === "AWAITING_PAYMENT" ? 1 : 2);
          if (ac !== bc) return ac - bc;
          return Date.parse(b.customer_paid_claimed_at || b.created_at || 0) - Date.parse(a.customer_paid_claimed_at || a.created_at || 0);
        });
    }

    function renderJobPopups() {
      const wrap = $("job-pop-wrap");
      const btn = $("hdr-alert-btn");
      const cntEl = $("hdr-alert-cnt");
      const pendingAll = getPendingPopupOrders();
      if (cntEl) {
        cntEl.textContent = pendingAll.length > 99 ? "99+" : String(pendingAll.length);
        cntEl.classList.toggle("hidden", pendingAll.length === 0);
      }
      if (btn) {
        btn.innerHTML = `${alertSoundOn ? "🔔" : "🔕"}<span id="hdr-alert-cnt" class="hdr-alert-cnt${pendingAll.length ? "" : " hidden"}">${pendingAll.length > 99 ? "99+" : pendingAll.length}</span>`;
      }
      if (!wrap) return;
      const visible = pendingAll.filter((o) => !dismissedPopupKeys.has(`${o.id}|${orderClaimKey(o)}`));
      if (!visible.length) {
        wrap.innerHTML = "";
        wrap.classList.add("hidden");
        return;
      }
      const shown = visible.slice(0, 2);
      const moreCnt = Math.max(0, visible.length - shown.length);
      const payOk = canRecordPayment();
      const printOk = canApprovePrint();
      wrap.innerHTML = shown.map((o) => {
        const due = Math.max(0, Number(o.total_paise) - Number(o.paid_paise));
        const isClaim = Boolean(o.customer_paid_claimed_at) && o.payment_status !== "PAID";
        const key = `${o.id}|${orderClaimKey(o)}`;
        const specs = `${esc(o.paper_size)} · ${o.is_color ? "Color" : "B&W"} · ${o.is_duplex ? "Duplex" : "Single"} · ${o.copies}×${o.page_count ? " (" + o.page_count + "p)" : ""}`;
        const payBtns = (payOk && o.payment_status !== "PAID" && due > 0)
          ? `<button type="button" class="btn ${isClaim ? "upi-confirm" : "ok"} sm" onclick="window.__popPay('${esc(o.id)}',${due},'UPI',this)">${isClaim ? "✓ Confirm UPI" : "UPI Paid"}</button>
             <button type="button" class="btn ok sm" onclick="window.__popPay('${esc(o.id)}',${due},'CASH',this)">Cash</button>`
          : "";
        const printBtn = (printOk && o.status === "AWAITING_PAYMENT")
          ? `<button type="button" class="btn sm" onclick="window.__popAct('job-approve','${esc(o.id)}',this)">Print</button>`
          : "";
        const fileBtn = (!o.file_deleted_at && o.storage_path)
          ? `<button type="button" class="btn sec sm" style="flex:0 0 auto" onclick="window.__dlJob('${esc(o.id)}')" title="Preview file">File</button>`
          : "";
        return `<div class="job-pop${isClaim ? " upi" : ""}" role="alert">
          <div class="jp-head">
            <div class="jp-title"><span class="jp-dot"></span>${isClaim ? "UPI Payment Claimed" : o.status === "AWAITING_PAYMENT" ? "Payment Pending" : "New Queue Job"}</div>
            <div class="jp-head-acts">
              <button type="button" class="jp-icon-btn" onclick="window.__toggleJobAlertSound()" title="${alertSoundOn ? "Mute sound alerts" : "Unmute sound alerts"}" aria-label="Toggle sound">${alertSoundOn ? "🔊" : "🔇"}</button>
              <button type="button" class="jp-icon-btn" onclick="window.__dismissJobPop('${esc(key)}')" title="Dismiss" aria-label="Dismiss alert">✕</button>
            </div>
          </div>
          <div class="jp-row">
            <div class="jp-main">
              <div class="jp-tok">${esc(o.token_number || "Order")}</div>
              <div class="jp-cust">${esc(o.customer_name || "Guest")}${o.customer_phone ? " · " + esc(o.customer_phone) : ""}</div>
              <div class="jp-file">${esc(o.file_name || "—")} · ${specs}</div>
            </div>
            <div class="jp-amt-box">
              <div class="jp-amt">${fmt(due > 0 ? due : o.total_paise)}</div>
              <div class="jp-amt-sub">${o.payment_status === "PAID" ? "Paid" : "Due"}</div>
            </div>
          </div>
          ${isClaim && o.customer_upi_ref ? `<div class="jp-utr">UTR / Ref: ${esc(o.customer_upi_ref)}</div>` : ""}
          <div class="jp-acts">
            ${payBtns}${printBtn}${fileBtn}
            <button type="button" class="btn sec sm" style="flex:0 0 auto" onclick="window.__openQueueFromPop()">Queue</button>
          </div>
        </div>`;
      }).join("") + (moreCnt > 0 ? `<button type="button" class="jp-more" onclick="window.__openQueueFromPop()">+${moreCnt} more waiting · Open Live Queue →</button>` : "");
      wrap.classList.remove("hidden");
    }

    function syncJobPopups(orders) {
      let hasNewJob = false;
      let hasNewClaim = false;
      let latestAlertOrder = null;
      for (const o of orders) {
        const claimKey = orderClaimKey(o);
        const prev = seenOrderState.get(o.id);
        if (queuePrimed && isActionablePopupOrder(o)) {
          if (!prev) {
            hasNewJob = true;
            if (claimKey.startsWith("claim:")) hasNewClaim = true;
            latestAlertOrder = o;
          } else if (claimKey.startsWith("claim:") && prev.claimKey !== claimKey) {
            hasNewClaim = true;
            latestAlertOrder = o;
          }
        }
        seenOrderState.set(o.id, { claimKey, status: o.status, payment_status: o.payment_status });
      }
      if (!queuePrimed) {
        queuePrimed = true;
        // On initial load, keep previously-seen jobs quiet unless actionable; render silently without chime.
      } else if (hasNewClaim || hasNewJob) {
        playJobAlertSound(hasNewClaim);
        if (latestAlertOrder) showBrowserJobNotif(latestAlertOrder, hasNewClaim);
      }
      renderJobPopups();
    }

    window.__toggleJobAlertSound = () => {
      alertSoundOn = !alertSoundOn;
      try { localStorage.setItem(ALERT_SOUND_KEY, alertSoundOn ? "1" : "0"); } catch {}
      if (alertSoundOn) {
        playJobAlertSound(false);
        try { if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {}); } catch {}
      }
      renderJobPopups();
      toast(alertSoundOn ? "Queue sound alerts ON." : "Queue sound alerts muted.");
    };
    window.__dismissJobPop = (key) => {
      dismissedPopupKeys.add(key);
      renderJobPopups();
    };
    window.__openQueueFromPop = () => {
      openShopFeature("queue");
    };
    window.__popPay = async (orderId, amountPaise, method, btn) => {
      const card = btn?.closest?.(".job-pop");
      if (card) card.querySelectorAll("button").forEach((b) => { b.disabled = true; });
      await window.__payJob(orderId, amountPaise, method);
      if (card) card.querySelectorAll("button").forEach((b) => { b.disabled = false; });
    };
    window.__popAct = async (action, orderId, btn) => {
      const card = btn?.closest?.(".job-pop");
      if (card) card.querySelectorAll("button").forEach((b) => { b.disabled = true; });
      await window.__jobAct(action, orderId);
      if (card) card.querySelectorAll("button").forEach((b) => { b.disabled = false; });
    };
    if ($("hdr-alert-btn")) {
      $("hdr-alert-btn").onclick = () => {
        const pendingAll = getPendingPopupOrders();
        if (pendingAll.length) {
          dismissedPopupKeys.clear();
          renderJobPopups();
          toast(`${pendingAll.length} pending order${pendingAll.length === 1 ? "" : "s"} shown below.`);
          try { if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {}); } catch {}
        } else {
          window.__toggleJobAlertSound();
        }
      };
    }

    async function loadQueue(quiet = false) {
      try {
        const res = await callFn("queue-list", { tenant_id: activeTenant.id, branch_id: activeBranch?.id || undefined });
        ordersCache = res.orders || [];
        printersCache = (res.printers || []).filter((p) => !isVirtualPrinterName(p.printer_name));
        if (Array.isArray(res.agents) && session) {
          const curAgents = Array.isArray(session.agents) ? session.agents : [];
          const others = activeBranch?.id ? curAgents.filter((a) => a.branch_id !== activeBranch.id) : [];
          session.agents = [...others, ...res.agents];
          renderAgentStatusUi();
        }
        if (res.printer_quota && typeof res.printer_quota.max === "number") {
          printerQuota = res.printer_quota;
        }
        if (res.branch_routing && activeBranch && res.branch_routing.id === activeBranch.id) {
          activeBranch = {
            ...activeBranch,
            bw_printers: Array.isArray(res.branch_routing.bw_printers) ? res.branch_routing.bw_printers : [],
            color_printers: Array.isArray(res.branch_routing.color_printers) ? res.branch_routing.color_printers : [],
            auto_balance: Boolean(res.branch_routing.auto_balance),
          };
          if (session?.branches) {
            session.branches = session.branches.map((x) => (x.id === activeBranch.id ? activeBranch : x));
          }
          if ($("s-autobalance")) $("s-autobalance").checked = Boolean(activeBranch.auto_balance);
        }
        const stamp = "Updated " + new Date().toLocaleTimeString("en-IN");
        $("q-updated").textContent = stamp;
        renderQueue();
        syncJobPopups(ordersCache);
        if ($("home-pr-updated")) $("home-pr-updated").textContent = stamp;
      } catch (e) { if (!quiet) toast(e.message, "err"); }
    }

    window.__jobAct = async (action, orderId) => {
      try { await callFn(action, { tenant_id: activeTenant.id, order_id: orderId }); toast("Order updated."); await loadQueue(); }
      catch (e) { toast(e.message, "err"); }
    };
    window.__payJob = async (orderId, amountPaise, method) => {
      try { await callFn("order-record-payment", { tenant_id: activeTenant.id, order_id: orderId, amount_paise: amountPaise, method, idempotency_key: crypto.randomUUID() }); toast(`Recorded ${method} payment (${fmt(amountPaise)}).`); await loadQueue(); }
      catch (e) { toast(e.message, "err"); }
    };
    window.__dlJob = async (orderId) => {
      try {
        const res = await callFn("job-download-url", { tenant_id: activeTenant.id, order_id: orderId });
        window.open(res.signed_url, "_blank", "noopener");
      } catch (e) { toast(e.message, "err"); }
    };

    $("hdr-toggle-open").onclick = async () => {
      try {
        const r = await callFn("branch-update-settings", { tenant_id: activeTenant.id, branch_id: activeBranch.id, is_open: !activeBranch.is_open });
        activeBranch = r.branch;
        if (session?.branches) {
          session.branches = session.branches.map((x) => (x.id === activeBranch.id ? activeBranch : x));
        }
        hydrateHeaderAndForms();
        toast(`Counter is now ${activeBranch.is_open ? "OPEN" : "CLOSED"}.`);
      } catch (e) { toast(e.message, "err"); }
    };

    // Printable QR Standee Poster + High-Res A4 PNG Export
    function currentQrUrl() {
      const base = ($("p-base").value.trim() || "https://doctor4tech.github.io/PrintSetu/").replace(/\/?$/, "/");
      return `${base}?c=${encodeURIComponent(activeBranch?.short_code || "")}`;
    }

    function renderPoster() {
      if (!activeBranch || !activeTenant) return;
      const color = $("p-color").value || activeTenant.brand_color || "#087ab7";
      const title = $("p-title").value.trim() || "Scan & Print Instantly";
      const sub = $("p-sub").value.trim();
      const phone = $("p-phone").value.trim();
      const addr = $("p-addr").value.trim();
      const url = currentQrUrl();

      $("poster-el").style.borderColor = color;
      $("poster-head").style.background = color;
      $("poster-shop-name").textContent = activeTenant.name;
      $("poster-headline").textContent = title;
      $("poster-code").textContent = `COUNTER: ${activeBranch.short_code}`;
      $("poster-sub").textContent = sub;
      $("poster-contact").textContent = [addr, phone ? "Ph: " + phone : ""].filter(Boolean).join(" · ");
      $("poster-foot").textContent = url + "  ·  Powered by PrintSetu";
      $("p-url-code").textContent = url;
      $("p-open-url").href = url;

      const box = $("poster-qr"); box.innerHTML = "";
      if (window.QRCode) {
        new window.QRCode(box, { text: url, width: 225, height: 225, colorDark: "#0f172a", colorLight: "#ffffff", correctLevel: window.QRCode.CorrectLevel.H });
      } else {
        box.textContent = "QR library unavailable";
      }
    }

    ["p-title", "p-sub", "p-color", "p-phone", "p-addr", "p-base"].forEach((id) => {
      $(id).addEventListener("input", () => { $(id).dataset.touched = "1"; renderPoster(); });
    });
    $("p-print").onclick = () => { renderPoster(); setTimeout(() => window.print(), 120); };
    $("p-copy-url").onclick = async () => {
      try { await navigator.clipboard.writeText(currentQrUrl()); toast("QR link copied!"); }
      catch { toast(currentQrUrl(), "warn"); }
    };
    $("p-dl-png").onclick = () => {
      renderPoster();
      const srcEl = $("poster-qr").querySelector("canvas") || $("poster-qr").querySelector("img");
      if (!srcEl) return toast("QR code is not ready yet.", "err");

      const W = 1240, H = 1754;
      const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
      const ctx = cv.getContext("2d");
      const color = $("p-color").value || "#087ab7";
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = color; ctx.lineWidth = 18; ctx.strokeRect(36, 36, W - 72, H - 72);
      ctx.fillStyle = color; ctx.fillRect(45, 45, W - 90, 360);
      // Shop logo or initials badge
      const logoImgEl = !$("poster-logo").classList.contains("hidden") && $("poster-logo").complete && $("poster-logo").naturalWidth ? $("poster-logo") : null;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(W / 2 - 52, 72, 104, 104, 22); else ctx.rect(W / 2 - 52, 72, 104, 104);
      ctx.fill();
      if (logoImgEl) {
        ctx.save();
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(W / 2 - 46, 78, 92, 92, 18); else ctx.rect(W / 2 - 46, 78, 92, 92);
        ctx.clip();
        ctx.drawImage(logoImgEl, W / 2 - 46, 78, 92, 92);
        ctx.restore();
      } else {
        ctx.fillStyle = color; ctx.textAlign = "center"; ctx.font = "900 44px system-ui,sans-serif";
        ctx.fillText(shopInitials(activeTenant.name), W / 2, 139);
      }
      ctx.fillStyle = "#ffffff"; ctx.textAlign = "center";
      ctx.font = "700 24px system-ui,sans-serif"; ctx.fillText("QR-SE-PRINT  ·  NO APP NEEDED", W / 2, 214);
      ctx.font = "800 66px system-ui,sans-serif"; ctx.fillText(activeTenant.name.slice(0, 28), W / 2, 294);
      ctx.font = "600 36px system-ui,sans-serif"; ctx.fillText(($("p-title").value || "Scan & Print Instantly").slice(0, 38), W / 2, 358);
      ctx.fillStyle = "#f0f9ff"; ctx.fillRect(W / 2 - 230, 445, 460, 74);
      ctx.strokeStyle = "#bae6fd"; ctx.lineWidth = 3; ctx.strokeRect(W / 2 - 230, 445, 460, 74);
      ctx.fillStyle = "#075985"; ctx.font = "800 36px system-ui,sans-serif";
      ctx.fillText(`COUNTER: ${activeBranch.short_code}`, W / 2, 494);
      const qs = 620, qx = (W - qs) / 2, qy = 570;
      ctx.strokeStyle = "#93c5fd"; ctx.setLineDash([16, 12]); ctx.lineWidth = 6; ctx.strokeRect(qx - 24, qy - 24, qs + 48, qs + 48);
      ctx.setLineDash([]);
      ctx.drawImage(srcEl, qx, qy, qs, qs);
      ctx.fillStyle = "#0f172a"; ctx.font = "700 34px system-ui,sans-serif";
      ctx.fillText(($("p-sub").value || "Send PDFs & Photos from your phone").slice(0, 56), W / 2, 1295);
      ctx.strokeStyle = "#e2e8f0"; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(110, 1345); ctx.lineTo(W - 110, 1345); ctx.stroke();
      [["1. Scan QR", "Any phone camera"], ["2. Upload File", "Works on your 4G/5G"], ["3. Collect Print", "Show token number"]].forEach(([t, s], idx) => {
        const cx = 240 + idx * 380;
        ctx.fillStyle = "#0f172a"; ctx.font = "800 32px system-ui,sans-serif"; ctx.fillText(t, cx, 1420);
        ctx.fillStyle = "#64748b"; ctx.font = "500 24px system-ui,sans-serif"; ctx.fillText(s, cx, 1462);
      });
      const contact = [$("p-addr").value.trim(), $("p-phone").value.trim() ? "Ph: " + $("p-phone").value.trim() : ""].filter(Boolean).join("  ·  ");
      if (contact) { ctx.fillStyle = "#334155"; ctx.font = "600 28px system-ui,sans-serif"; ctx.fillText(contact.slice(0, 68), W / 2, 1560); }
      ctx.fillStyle = "#f8fafc"; ctx.fillRect(45, H - 135, W - 90, 90);
      ctx.fillStyle = "#64748b"; ctx.font = "600 24px system-ui,sans-serif";
      ctx.fillText(currentQrUrl() + "  ·  Powered by PrintSetu", W / 2, H - 80);

      const a = document.createElement("a");
      a.download = `PrintSetu-QR-${activeBranch.short_code}.png`;
      a.href = cv.toDataURL("image/png");
      a.click();
      toast("High-res A4 QR Poster PNG downloaded!");
    };

    // Windows Agent Key pairing
    $("ag-gen").onclick = async () => {
      try {
        const res = await callFn("agent-key-create", { tenant_id: activeTenant.id, branch_id: activeBranch.id, label: $("ag-label").value.trim() || "Counter PC" });
        lastGeneratedAgentKey = res.agent_key;
        $("ag-key-text").textContent = lastGeneratedAgentKey;
        $("ag-new-key").classList.remove("hidden");
        toast("New Windows Agent key created — old key revoked.");
        loadQueue(true);
      } catch (e) { toast(e.message, "err"); }
    };
    $("ag-copy-key").onclick = async () => {
      try { await navigator.clipboard.writeText(lastGeneratedAgentKey); toast("Agent key copied!"); }
      catch { toast("Select and copy the key manually.", "warn"); }
    };
    $("ag-dl-cfg").onclick = () => {
      const cfg = { mode: "cloud", supabaseUrl: sbUrl, anonKey: sbKey, agentKey: lastGeneratedAgentKey, pollSeconds: 5, dryRun: false };
      const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: "application/json" });
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "config.json"; a.click();
      toast("config.json downloaded — place inside %LOCALAPPDATA%\\PrintSetuData\\");
    };

    // Logo upload (auto-resizes to 192x192 PNG/WebP data URL) & remove
    $("s-logo-file").onchange = () => {
      const f = $("s-logo-file").files[0];
      if (!f) return;
      const url = URL.createObjectURL(f);
      const im = new Image();
      im.onload = () => {
        const cv = document.createElement("canvas");
        cv.width = 192; cv.height = 192;
        const ctx = cv.getContext("2d");
        const side = Math.min(im.naturalWidth, im.naturalHeight);
        const sx = (im.naturalWidth - side) / 2;
        const sy = (im.naturalHeight - side) / 2;
        ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, 192, 192);
        ctx.drawImage(im, sx, sy, side, side, 0, 0, 192, 192);
        URL.revokeObjectURL(url);
        let dataUrl = cv.toDataURL("image/webp", 0.86);
        if (!dataUrl.startsWith("data:image/webp") || dataUrl.length > 180000) {
          dataUrl = cv.toDataURL("image/png");
        }
        if (dataUrl.length > 195000) {
          dataUrl = cv.toDataURL("image/jpeg", 0.82);
        }
        pendingLogoUrl = dataUrl;
        applyShopAvatars();
        toast("Logo ready — click Save Rates & Settings to apply.");
      };
      im.onerror = () => { URL.revokeObjectURL(url); toast("Could not read logo image.", "err"); };
      im.src = url;
    };
    $("s-logo-remove").onclick = () => {
      pendingLogoUrl = null;
      $("s-logo-file").value = "";
      applyShopAvatars();
      toast("Logo cleared — click Save Rates & Settings to use initials.");
    };

    // Rates & Settings save
    $("set-form").onsubmit = async (e) => {
      e.preventDefault();
      try {
        const payload = {
          tenant_id: activeTenant.id, branch_id: activeBranch.id,
          is_open: $("s-open").checked, auto_print: $("s-autoprint").checked,
          queue_paused: $("s-paused").checked, auto_balance: Boolean($("s-autobalance")?.checked), default_expire_minutes: Number($("s-exp").value),
          brand_color: $("s-color").value, contact_phone: $("s-phone").value.trim(), address: $("s-addr").value.trim(),
          pricing_config: {
            rates_paise: {
              ...(activeBranch.pricing_config?.rates_paise || {}),
              A4: {
                bw_simplex: Math.round(Number($("r-a4-bw-s").value) * 100),
                bw_duplex: Math.round(Number($("r-a4-bw-d").value) * 100),
                color_simplex: Math.round(Number($("r-a4-c-s").value) * 100),
                color_duplex: Math.round(Number($("r-a4-c-d").value) * 100),
              },
            },
            minimum_order_paise: Math.round(Number($("r-min").value) * 100),
            tax_rate_bps: Math.round(Number($("r-tax").value) * 100),
          },
        };
        if (isOwner() && $("s-upi-id")) {
          const upiIdVal = $("s-upi-id").value.trim();
          const upiNameVal = $("s-upi-name").value.trim();
          const gstVal = ($("s-gstin")?.value || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 20);
          if (upiIdVal && !/^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9]{2,32}$/.test(upiIdVal)) {
            return toast("Enter a valid UPI ID (example: myshop@okaxis).", "err");
          }
          payload.upi_id = upiIdVal || null;
          payload.upi_payee_name = upiNameVal || null;
          payload.tax_id = gstVal || null;
        }
        if (pendingLogoUrl !== undefined) payload.logo_url = pendingLogoUrl;
        const res = await callFn("branch-update-settings", payload);
        activeBranch = res.branch;
        activeTenant.brand_color = $("s-color").value;
        activeTenant.contact_phone = $("s-phone").value.trim();
        activeTenant.address = $("s-addr").value.trim();
        if (isOwner() && $("s-upi-id")) {
          activeTenant.upi_id = payload.upi_id;
          activeTenant.upi_payee_name = payload.upi_payee_name;
          activeTenant.tax_id = payload.tax_id;
        }
        if (pendingLogoUrl !== undefined) {
          activeTenant.logo_path = pendingLogoUrl;
          pendingLogoUrl = undefined;
        }
        hydrateHeaderAndForms();
        renderPoster();
        toast("Rates, UPI & branding saved!");
      } catch (err) { toast(err.message, "err"); }
    };

    const SHOP_FEAT_LABELS = [
      ["live_queue", "Live Queue"],
      ["qr_poster", "QR Poster"],
      ["print_tools_doc", "Doc / Photo"],
      ["print_tools_id", "ID Card"],
      ["print_tools_pp", "Passport"],
      ["print_tools_tpl", "Templates"],
      ["print_tools_pdf", "PDF Tools"],
      ["pc_agent", "PC Agent"],
      ["custom_branding", "Custom Logo"],
      ["loyalty", "Loyalty"],
    ];
    const TOOL_FKEY = {
      doc: "print_tools_doc",
      id: "print_tools_id",
      pp: "print_tools_pp",
      tpl: "print_tools_tpl",
      pdf: "print_tools_pdf",
    };
    function hasFeature(key) {
      const f = activeTenant?.effective_features;
      if (f && typeof f[key] === "boolean") return f[key];
      const pf = activeTenant?.ps_plans?.features;
      if (pf && typeof pf[key] === "boolean") return pf[key];
      return key !== "loyalty";
    }
    function applyShopFeatureEntitlements() {
      const tileMap = {
        queue: ["live_queue"],
        qr: ["qr_poster"],
        agent: ["pc_agent"],
        tools: ["print_tools_doc", "print_tools_id", "print_tools_pp", "print_tools_tpl", "print_tools_pdf"],
      };
      for (const [openKey, reqKeys] of Object.entries(tileMap)) {
        const btn = document.querySelector(`#shop-home .feat-btn[data-open="${openKey}"]`);
        if (!btn) continue;
        const allowedCnt = reqKeys.filter(hasFeature).length;
        const unlocked = allowedCnt > 0;
        btn.classList.toggle("locked", !unlocked);
        const badge = btn.querySelector(".feat-badge");
        if (openKey === "tools" && badge) {
          badge.textContent = unlocked ? `${allowedCnt}/${reqKeys.length}` : "🔒 Plan";
          badge.className = "feat-badge " + (unlocked ? "" : "lock");
        } else if (!unlocked && badge) {
          badge.textContent = "🔒 Plan";
          badge.className = "feat-badge lock";
        }
      }
      document.querySelectorAll("#tool-switcher .chip").forEach((c) => {
        const t = c.dataset.tool;
        const ok = hasFeature(TOOL_FKEY[t]);
        c.classList.toggle("locked", !ok);
        if (!c.dataset.baseLabel) c.dataset.baseLabel = c.textContent;
        c.textContent = ok ? c.dataset.baseLabel : `🔒 ${c.dataset.baseLabel}`;
      });
      const canLogo = hasFeature("custom_branding");
      const logoLbl = document.querySelector('label[for="s-logo-file"]');
      const logoInp = $("s-logo-file");
      if (logoInp) logoInp.disabled = !canLogo;
      if (logoLbl) {
        logoLbl.style.opacity = canLogo ? "1" : "0.5";
        logoLbl.style.pointerEvents = canLogo ? "auto" : "none";
        logoLbl.textContent = canLogo ? "Upload Logo" : "🔒 Logo (Upgrade)";
      }
    }
    window.__openUpgradeFromLock = () => openShopFeature("billing");

    // Billing & Plan upgrades
    async function loadBilling() {
      try {
        const [pRes, iRes] = await Promise.all([
          callFn("admin-plans-list"),
          callFn("my-invoices", { tenant_id: activeTenant.id }),
        ]);
        const paidPlans = (pRes.plans || []).filter((p) => p.is_active && p.id !== "trial");
        $("plans-grid").innerHTML = paidPlans.map((p) => {
          const isCur = activeTenant.plan_id === p.id;
          const fHtml = SHOP_FEAT_LABELS.map(([k, lbl]) => {
            const on = p.features && typeof p.features[k] === "boolean" ? p.features[k] : (k !== "loyalty");
            return `<span style="display:inline-block;margin:2px 4px 2px 0;padding:2px 7px;border-radius:999px;font-size:10.5px;font-weight:700;background:${on ? "var(--ok-bg)" : "#f1f5f9"};color:${on ? "var(--ok)" : "#64748b"};${on ? "" : "text-decoration:line-through"}">${on ? "✓" : "✕"} ${esc(lbl)}</span>`;
          }).join("");
          return `<div class="plan-card ${isCur ? "current" : ""}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              <b style="font-size:15px">${esc(p.name)}</b>
              ${isCur ? '<span class="pill ACTIVE">CURRENT</span>' : ""}
            </div>
            <div class="plan-price num">${fmt(p.price_monthly_paise)} <small>/ mo</small></div>
            <div class="mut num">${fmt(p.price_yearly_paise)}/yr · ${fmtInt(p.max_jobs_per_month)} jobs/mo · ${p.max_branches} counter(s) · ${p.max_staff || 2} staff · ${p.max_printers} printers</div>
            <div style="margin-top:8px;line-height:1.6">${fHtml}</div>
            <div class="row" style="margin-top:10px">
              <button type="button" class="btn sm" style="flex:1" onclick="window.__reqPlan('${esc(p.id)}','MONTHLY')">Monthly</button>
              <button type="button" class="btn sec sm" style="flex:1" onclick="window.__reqPlan('${esc(p.id)}','YEARLY')">Yearly</button>
            </div>
          </div>`;
        }).join("");

        const invs = iRes.invoices || [];
        if (!invs.length) {
          const empty = `<div class="empty"><b>No invoices yet</b>Request a plan upgrade above when you're ready.</div>`;
          $("inv-body").innerHTML = `<tr><td colspan="6">${empty}</td></tr>`;
          $("inv-cards").innerHTML = empty;
        } else {
          $("inv-body").innerHTML = invs.map((i) => `<tr>
            <td><code>${esc(i.invoice_number)}</code></td><td>${esc(i.plan_id)}</td><td>${esc(i.billing_cycle)}</td>
            <td class="num"><b>${fmt(i.amount_paise)}</b></td><td><span class="pill ${esc(i.status)}"><span class="dot"></span>${esc(i.status)}</span></td>
            <td class="mut">${new Date(i.created_at).toLocaleDateString("en-IN")}</td>
          </tr>`).join("");
          $("inv-cards").innerHTML = invs.map((i) => `<article class="m-card">
            <div class="m-card-head">
              <div><code style="font-weight:700">${esc(i.invoice_number)}</code><div class="mut">${new Date(i.created_at).toLocaleDateString("en-IN")}</div></div>
              <span class="pill ${esc(i.status)}"><span class="dot"></span>${esc(i.status)}</span>
            </div>
            <div class="m-grid">
              <div class="m-kv"><span>Plan</span><b>${esc(i.plan_id)} (${esc(i.billing_cycle)})</b></div>
              <div class="m-kv"><span>Amount</span><b class="num">${fmt(i.amount_paise)}</b></div>
            </div>
          </article>`).join("");
        }
      } catch (e) { toast(e.message, "err"); }
    }
    window.__reqPlan = async (planId, cycle) => {
      try {
        const res = await callFn("subscription-request-upgrade", { tenant_id: activeTenant.id, plan_id: planId, billing_cycle: cycle });
        toast(`Upgrade invoice ${res.invoice.invoice_number} created (${fmt(res.invoice.amount_paise)}). Super Admin will activate after payment.`);
        loadBilling();
      } catch (e) { toast(e.message, "err"); }
    };

    // Embedded Print Tools switcher (explicit index.html so Capacitor Android WebView always loads it!)
    function openShopTool(tool) {
      const frame = $("shop-tools-frame");
      const lockBox = $("tools-locked-box");
      document.querySelectorAll("#tool-switcher .chip").forEach((c) => {
        c.classList.toggle("active", c.dataset.tool === tool);
      });
      if (!hasFeature(TOOL_FKEY[tool])) {
        frame.classList.add("hidden");
        if (lockBox) {
          lockBox.classList.remove("hidden");
          const label = SHOP_FEAT_LABELS.find(([k]) => k === TOOL_FKEY[tool])?.[1] || "This tool";
          $("tools-locked-title").textContent = `${label} is locked on your ${activeTenant?.ps_plans?.name || activeTenant?.plan_id || "current"} plan`;
          $("tools-locked-desc").textContent = "Upgrade your subscription plan (or ask Admin) to unlock this print tool.";
        }
        return;
      }
      lockBox?.classList.add("hidden");
      frame.classList.remove("hidden");
      const baseTools = isAndroidApp ? "../customer/index.html" : "../index.html";
      const sc = activeBranch?.short_code || "";
      const qSc = sc ? `&c=${encodeURIComponent(sc)}` : "";
      const target = `${baseTools}?tool=${encodeURIComponent(tool)}${qSc}`;
      if ($("tools-target-badge")) {
        $("tools-target-badge").textContent = sc ? `🖨 Direct print → ${sc}` : "🖨 Print Tools";
      }
      if (frame.dataset.tool !== tool || frame.dataset.sc !== sc) {
        frame.src = target;
        frame.dataset.tool = tool;
        frame.dataset.sc = sc;
      }
    }
    window.addEventListener("message", (ev) => {
      if (ev.data?.type === "printsetu-order-sent") {
        const tok = ev.data.order?.token_number || "";
        toast(tok ? `🖨 Sent to print queue! Token ${tok}` : "🖨 Print job sent to queue!");
        loadQueue(true);
      }
    });
    document.querySelectorAll("#tool-switcher .chip").forEach((c) => {
      c.onclick = () => openShopTool(c.dataset.tool);
    });

    // ── Counters / Branches Management ──
    function setBar(el, textEl, used, max, label) {
      const pct = Math.min(100, Math.round((used / Math.max(1, max)) * 100));
      if (textEl) textEl.textContent = `${used} / ${max} ${label}`;
      if (el) {
        el.style.width = pct + "%";
        el.className = pct >= 100 ? "full" : pct >= 80 ? "high" : "";
      }
    }
    function renderCountersList() {
      const list = $("br-list");
      if (!list || !activeTenant) return;
      const branches = (session?.branches || []).filter((x) => x.tenant_id === activeTenant.id);
      const used = countersMeta.used || branches.length;
      const max = Math.max(1, countersMeta.max || Number(activeTenant.ps_plans?.max_branches || 1));
      setBar($("br-usage-bar"), $("br-usage-text"), used, max, "counters");
      if ($("fb-counters")) $("fb-counters").textContent = `${used}/${max}`;
      const base = ($("p-base")?.value?.trim() || "https://doctor4tech.github.io/PrintSetu/").replace(/\/?$/, "/");
      const atLimit = used >= max;
      if ($("br-submit")) {
        $("br-submit").disabled = atLimit;
        $("br-submit").textContent = atLimit ? `Limit Reached (${used}/${max}) — Upgrade Plan` : "+ Create Counter";
      }
      if (!branches.length) {
        list.innerHTML = `<div class="empty"><b>No counters found</b>Create your first counter below.</div>`;
        return;
      }
      list.innerHTML = branches.map((br) => {
        const isAct = activeBranch?.id === br.id;
        const ag = (session?.agents || []).find((a) => a.branch_id === br.id);
        const agOnline = ag?.last_seen_at && (Date.now() - Date.parse(ag.last_seen_at)) < 120000;
        const qrUrl = `${base}?c=${encodeURIComponent(br.short_code)}`;
        return `<div class="mgmt-item ${isAct ? "is-active-br" : ""}">
          <div class="mgmt-meta">
            <div class="mgmt-title">
              <span>${esc(br.name)}</span>
              ${isAct ? '<span class="pill ACTIVE">ACTIVE</span>' : ""}
              <span class="pill ${br.is_open ? "ONLINE" : "OFFLINE"}"><span class="dot"></span>${br.is_open ? "OPEN" : "CLOSED"}</span>
              <span class="pill ${agOnline ? "ONLINE" : ag ? "WARNING" : "NEUTRAL"}">${agOnline ? "PC Online" : ag ? "PC Offline" : "No PC"}</span>
            </div>
            <div class="mgmt-sub">QR: <code>${esc(br.short_code)}</code> · <a href="${esc(qrUrl)}" target="_blank" rel="noopener" style="color:var(--brand)">${esc(qrUrl)}</a>${br.contact_phone ? " · " + esc(br.contact_phone) : ""}</div>
          </div>
          <div class="mgmt-acts">
            ${!isAct ? `<button type="button" class="btn sm" onclick="window.__useBranch('${esc(br.id)}')">Use Active</button>` : ""}
            <button type="button" class="btn sec sm" onclick="window.__copyBrQr('${esc(qrUrl)}')">Copy QR</button>
            <button type="button" class="btn sec sm" onclick="window.__openBrQr('${esc(br.id)}')">QR Poster</button>
            <button type="button" class="btn sm ${br.is_open ? "danger" : "ok"}" onclick="window.__toggleBrOpen('${esc(br.id)}',${!br.is_open})">${br.is_open ? "Close" : "Open"}</button>
          </div>
        </div>`;
      }).join("");
      populateStaffBranchSelect();
    }
    function populateStaffBranchSelect() {
      const sel = $("st-branch");
      if (!sel || !activeTenant) return;
      const prev = sel.value;
      const branches = (session?.branches || []).filter((x) => x.tenant_id === activeTenant.id);
      sel.innerHTML = `<option value="">All Counters (Full shop access)</option>` +
        branches.map((br) => `<option value="${esc(br.id)}">${esc(br.name)} (${esc(br.short_code)})</option>`).join("");
      if (prev && [...sel.options].some((o) => o.value === prev)) sel.value = prev;
    }
    async function loadCounters(quiet = false) {
      if (!isOwnerOrManager() || !activeTenant) return;
      try {
        const res = await callFn("branches-list", { tenant_id: activeTenant.id });
        if (Array.isArray(res.branches) && session) {
          const others = (session.branches || []).filter((x) => x.tenant_id !== activeTenant.id);
          session.branches = [...others, ...res.branches];
          if (activeBranch) {
            const refreshed = res.branches.find((x) => x.id === activeBranch.id);
            if (refreshed) activeBranch = refreshed;
          }
        }
        countersMeta = {
          used: Number(res.used_branches ?? (res.branches || []).length),
          max: Math.max(1, Number(res.max_branches || activeTenant.ps_plans?.max_branches || 1)),
        };
        renderCountersList();
        hydrateHeaderAndForms();
      } catch (e) { if (!quiet) toast(e.message, "err"); }
    }
    window.__useBranch = (id) => switchActiveBranch(id);
    window.__copyBrQr = async (url) => {
      try { await navigator.clipboard.writeText(url); toast("Counter QR link copied!"); }
      catch { toast(url, "warn"); }
    };
    window.__openBrQr = (id) => { switchActiveBranch(id); openShopFeature("qr"); };
    window.__toggleBrOpen = async (id, nextOpen) => {
      try {
        const r = await callFn("branch-update-settings", { tenant_id: activeTenant.id, branch_id: id, is_open: nextOpen });
        if (session?.branches) session.branches = session.branches.map((x) => (x.id === id ? r.branch : x));
        if (activeBranch?.id === id) activeBranch = r.branch;
        hydrateHeaderAndForms();
        renderCountersList();
        toast(`Counter "${r.branch.name}" is now ${nextOpen ? "OPEN" : "CLOSED"}.`);
      } catch (e) { toast(e.message, "err"); }
    };
    if ($("br-refresh")) $("br-refresh").onclick = () => loadCounters(false);
    if ($("br-create-form")) $("br-create-form").onsubmit = async (e) => {
      e.preventDefault();
      const msg = $("br-msg");
      const btn = $("br-submit");
      msg.className = "msg hidden";
      btn.disabled = true; btn.textContent = "Creating…";
      try {
        const res = await callFn("branch-create", {
          tenant_id: activeTenant.id,
          name: $("br-name").value.trim(),
          contact_phone: $("br-phone").value.trim() || undefined,
          address: $("br-addr").value.trim() || undefined,
        });
        $("br-name").value = ""; $("br-phone").value = ""; $("br-addr").value = "";
        msg.className = "msg ok";
        msg.textContent = `Counter "${res.branch.name}" created with QR code ${res.branch.short_code}!`;
        toast(`Created counter ${res.branch.name} (${res.branch.short_code}).`);
        await loadCounters(true);
      } catch (err) {
        msg.className = "msg err";
        msg.textContent = err.message;
        btn.disabled = false; btn.textContent = "+ Create Counter";
      }
    };

    // ── Staff Management & RBAC ──
    function renderStaffList() {
      const list = $("st-list");
      if (!list || !activeTenant) return;
      const used = staffMeta.used || staffCache.filter((m) => m.is_active).length;
      const max = Math.max(1, staffMeta.max || Number(activeTenant.ps_plans?.max_staff || 2));
      setBar($("st-usage-bar"), $("st-usage-text"), used, max, "active seats");
      if ($("fb-staff")) $("fb-staff").textContent = `${used}/${max}`;
      const atLimit = used >= max;
      if ($("st-submit")) {
        $("st-submit").disabled = atLimit;
        $("st-submit").textContent = atLimit ? `Seat Limit Reached (${used}/${max}) — Upgrade` : "+ Add Staff Member";
      }
      populateStaffBranchSelect();
      if (!staffCache.length) {
        list.innerHTML = `<div class="empty"><b>No staff accounts yet</b>Add your first counter operator below.</div>`;
        return;
      }
      const myUid = session?.user?.id || "";
      const branches = (session?.branches || []).filter((x) => x.tenant_id === activeTenant.id);
      const editableRoles = ["COUNTER_OPERATOR", "PRINT_TECHNICIAN", "BRANCH_MANAGER", "BUSINESS_MANAGER", "ACCOUNTANT"];
      list.innerHTML = staffCache.map((m) => {
        const isOwnerRow = m.role_code === "BUSINESS_OWNER";
        const isSelf = m.user_id === myUid;
        const canToggle = !isOwnerRow && !isSelf && (isOwner() || m.role_code !== "BUSINESS_MANAGER");
        const canEditRole = isOwner() && !isOwnerRow;
        const roleHtml = canEditRole
          ? `<select class="mgmt-sel" aria-label="Change role" onchange="window.__stUpdate('${esc(m.id)}',{role_code:this.value})">
              ${editableRoles.map((rc) => `<option value="${rc}"${m.role_code === rc ? " selected" : ""}>${esc(ROLE_LABELS[rc] || rc)}</option>`).join("")}
            </select>`
          : `<span class="pill NEUTRAL">${esc(ROLE_LABELS[m.role_code] || m.role_code)}</span>`;
        const brHtml = canEditRole
          ? `<select class="mgmt-sel" aria-label="Change assigned counter" onchange="window.__stUpdate('${esc(m.id)}',{branch_id:this.value||null})">
              <option value=""${!m.branch_id ? " selected" : ""}>All Counters</option>
              ${branches.map((br) => `<option value="${esc(br.id)}"${m.branch_id === br.id ? " selected" : ""}>${esc(br.name)}</option>`).join("")}
            </select>`
          : `<span class="mut" style="font-size:12px">📍 ${esc(m.branch_name || "All Counters")}</span>`;
        return `<div class="mgmt-item">
          <div class="mgmt-meta">
            <div class="mgmt-title">
              <span>${esc(m.full_name || m.email || "Staff")}</span>
              ${isSelf ? '<span class="pill NEUTRAL">YOU</span>' : ""}
              <span class="pill ${m.is_active ? "ACTIVE" : "SUSPENDED"}"><span class="dot"></span>${m.is_active ? "ACTIVE" : "DISABLED"}</span>
            </div>
            <div class="mgmt-sub">${esc(m.email || "—")}</div>
          </div>
          <div class="mgmt-acts">
            ${roleHtml}
            ${brHtml}
            ${canToggle ? `<button type="button" class="btn sm ${m.is_active ? "danger" : "ok"}" onclick="window.__stToggle('${esc(m.id)}',${!m.is_active})">${m.is_active ? "Disable" : "Activate"}</button>` : ""}
          </div>
        </div>`;
      }).join("");
    }
    async function loadStaff(quiet = false) {
      if (!isOwnerOrManager() || !activeTenant) return;
      try {
        const res = await callFn("staff-list", { tenant_id: activeTenant.id });
        staffCache = res.staff || [];
        staffMeta = {
          used: Number(res.used_staff ?? staffCache.filter((m) => m.is_active).length),
          max: Math.max(1, Number(res.max_staff || activeTenant.ps_plans?.max_staff || 2)),
        };
        renderStaffList();
      } catch (e) { if (!quiet) toast(e.message, "err"); }
    }
    window.__stToggle = async (memberId, nextActive) => {
      try {
        await callFn("staff-toggle-active", { tenant_id: activeTenant.id, member_id: memberId, is_active: nextActive });
        toast(nextActive ? "Staff login activated." : "Staff login disabled.");
        await loadStaff(true);
      } catch (e) { toast(e.message, "err"); }
    };
    window.__stUpdate = async (memberId, patch) => {
      try {
        await callFn("staff-update-role", { tenant_id: activeTenant.id, member_id: memberId, ...patch });
        toast("Staff assignment updated.");
        await loadStaff(true);
      } catch (e) { toast(e.message, "err"); loadStaff(true); }
    };
    if ($("st-refresh")) $("st-refresh").onclick = () => loadStaff(false);
    if ($("st-create-form")) $("st-create-form").onsubmit = async (e) => {
      e.preventDefault();
      const msg = $("st-msg");
      const btn = $("st-submit");
      msg.className = "msg hidden";
      btn.disabled = true; btn.textContent = "Adding…";
      try {
        const res = await callFn("staff-create", {
          tenant_id: activeTenant.id,
          full_name: $("st-name").value.trim(),
          email: $("st-email").value.trim().toLowerCase(),
          password: $("st-pass").value,
          role_code: $("st-role").value,
          branch_id: $("st-branch").value || null,
        });
        $("st-name").value = ""; $("st-email").value = ""; $("st-pass").value = "";
        msg.className = "msg ok";
        msg.textContent = `Staff login created for ${res.member.email}. They can sign in to the Shop Portal / App now!`;
        toast(`Added staff: ${res.member.full_name}.`);
        await loadStaff(true);
      } catch (err) {
        msg.className = "msg err";
        msg.textContent = err.message;
        btn.disabled = false; btn.textContent = "+ Add Staff Member";
      }
    };

    // ── Counter & Reports ──
    let lastReportData = null;
    let reportsInitialized = false;
    const IST_MS = 330 * 60 * 1000;
    const SOURCE_LABELS = {
      CUSTOMER_UPLOAD: "QR Upload",
      COUNTER_ORDER: "Counter Order",
      COUNTER_PHOTOCOPY: "Photocopy",
      PASSPORT_PHOTO: "Passport Photo",
      ID_CARD: "ID Card",
      PDF_UTILITY: "PDF Utility",
    };
    const istDateStr = (ms = Date.now()) => new Date(ms + IST_MS).toISOString().slice(0, 10);
    function applyReportPreset(preset) {
      const now = Date.now();
      const today = istDateStr(now);
      let from = today, to = today;
      if (preset === "yesterday") {
        from = to = istDateStr(now - 86400_000);
      } else if (preset === "7d") {
        from = istDateStr(now - 6 * 86400_000);
      } else if (preset === "month") {
        from = today.slice(0, 8) + "01";
      } else if (preset === "prev_month") {
        const [y, m] = today.split("-").map(Number);
        const firstCurr = Date.UTC(y, m - 1, 1);
        const lastPrev = new Date(firstCurr - 86400_000);
        const py = lastPrev.getUTCFullYear();
        const pm = String(lastPrev.getUTCMonth() + 1).padStart(2, "0");
        const pd = String(lastPrev.getUTCDate()).padStart(2, "0");
        from = `${py}-${pm}-01`;
        to = `${py}-${pm}-${pd}`;
      }
      if ($("rep-from")) $("rep-from").value = from;
      if ($("rep-to")) $("rep-to").value = to;
      document.querySelectorAll("#rep-presets .chip").forEach((c) => {
        c.classList.toggle("active", c.dataset.preset === preset);
      });
    }
    function safeCsvCell(v) {
      let s = String(v ?? "");
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
      return `"${s.replace(/"/g, '""')}"`;
    }
    function repMsg(text, kind = "err") {
      const el = $("rep-msg");
      if (!el) return;
      if (!text) { el.classList.add("hidden"); return; }
      el.textContent = text;
      el.className = "msg " + kind;
    }
    function renderReportCountersDropdown(counters, canAll, scopedId) {
      const sel = $("rep-branch");
      if (!sel) return;
      const prev = sel.value;
      const opts = [];
      if (canAll) opts.push(`<option value="">All Counters (${counters.length})</option>`);
      for (const b of counters) {
        opts.push(`<option value="${esc(b.id)}">${esc(b.name)}${b.short_code ? ` (${esc(b.short_code)})` : ""}</option>`);
      }
      sel.innerHTML = opts.join("");
      if (!canAll && scopedId) sel.value = scopedId;
      else if (scopedId !== undefined && scopedId !== null) sel.value = scopedId;
      else if (prev) sel.value = prev;
      sel.disabled = !canAll;
    }
    function renderReportLedger() {
      const data = lastReportData;
      const tb = $("rep-ord-body");
      const cl = $("rep-ord-cards");
      if (!data || !tb || !cl) return;
      const q = ($("rep-search")?.value || "").trim().toLowerCase();
      const pf = $("rep-pay-filter")?.value || "ALL";
      const rows = (data.orders || []).filter((o) => {
        if (pf === "PAID" && o.payment_status !== "PAID") return false;
        if (pf === "UNPAID" && o.payment_status === "PAID") return false;
        if (!q) return true;
        return [o.token_number, o.customer_name, o.file_name, o.assigned_printer, o.branch_name]
          .some((x) => String(x || "").toLowerCase().includes(q));
      });
      if ($("rep-ord-count")) {
        $("rep-ord-count").textContent = `${rows.length} order${rows.length === 1 ? "" : "s"}${data.truncated ? " (capped)" : ""}`;
      }
      if (!rows.length) {
        const empty = `<div class="mut" style="padding:18px;text-align:center">No matching orders in this range.</div>`;
        tb.innerHTML = `<tr><td colspan="9">${empty}</td></tr>`;
        cl.innerHTML = empty;
        return;
      }
      tb.innerHTML = rows.map((o) => {
        const dt = new Date(o.created_at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
        const spec = `${o.paper_size} · ${o.is_color ? "Color" : "B&W"} · ${o.page_count}p×${o.copies}${o.is_duplex ? " · 2S" : ""}`;
        return `<tr>
          <td style="white-space:nowrap;font-size:12px">${esc(dt)}</td>
          <td><b>${esc(o.token_number)}</b>${o.status !== "CANCELLED" ? `<div style="margin-top:2px"><button type="button" class="btn sec sm" style="padding:2px 6px;font-size:10.5px" onclick="window.__openOrderReceipt('${esc(o.id)}')">🧾 Bill</button></div>` : ""}</td>
          <td style="font-size:12px">${esc(o.branch_name)}</td>
          <td><div style="font-weight:600;font-size:12.5px">${esc(o.customer_name)}</div><div class="mut" style="font-size:11px;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(o.file_name)}</div></td>
          <td style="font-size:12px;white-space:nowrap">${esc(spec)}</td>
          <td><span class="pill NEUTRAL">${esc(o.payment_method)}</span></td>
          <td><span class="pill ${esc(o.status)}">${esc(o.status)}</span></td>
          <td style="font-variant-numeric:tabular-nums;white-space:nowrap"><b>${fmt(o.total_paise)}</b></td>
          <td style="font-variant-numeric:tabular-nums;white-space:nowrap;color:${o.payment_status === "PAID" ? "var(--ok)" : "var(--warn)"};font-weight:700">${fmt(o.paid_paise)}</td>
        </tr>`;
      }).join("");
      cl.innerHTML = rows.map((o) => {
        const dt = new Date(o.created_at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
        const spec = `${o.paper_size} · ${o.is_color ? "Color" : "B&W"} · ${o.page_count}p×${o.copies}${o.is_duplex ? " · Duplex" : ""}`;
        return `<div class="m-card">
          <div class="m-card-head">
            <div><div class="tok" style="font-size:15px">${esc(o.token_number)}</div><div class="mut" style="font-size:11px">${esc(dt)} · ${esc(o.branch_name)}</div></div>
            <span class="pill ${esc(o.status)}">${esc(o.status)}</span>
          </div>
          <div style="font-size:12.5px"><b>${esc(o.customer_name)}</b> · ${esc(o.file_name)}</div>
          <div class="mut" style="font-size:11.5px;margin-top:2px">${esc(spec)} · ${esc(o.payment_method)}</div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:8px;padding-top:8px;border-top:1px solid var(--line);font-size:12.5px;font-variant-numeric:tabular-nums">
            <span>Total: <b>${fmt(o.total_paise)}</b> · <span style="color:${o.payment_status === "PAID" ? "var(--ok)" : "var(--warn)"};font-weight:700">Paid: ${fmt(o.paid_paise)}</span></span>
            ${o.status !== "CANCELLED" ? `<button type="button" class="btn sec sm" style="padding:3px 8px;font-size:11px" onclick="window.__openOrderReceipt('${esc(o.id)}')">🧾 Bill</button>` : ""}
          </div>
        </div>`;
      }).join("");
    }
    function renderShopReport(data) {
      lastReportData = data;
      const s = data.summary || {};
      const r = data.range || {};
      renderReportCountersDropdown(data.counters || [], Boolean(r.can_view_all_counters), r.scoped_branch_id || "");

      const shopTitle = (typeof activeTenant !== "undefined" && activeTenant?.name) ? activeTenant.name : "PrintSetu Shop";
      const ctrLabel = r.scoped_branch_id
        ? ((data.counters || []).find((b) => String(b.id) === String(r.scoped_branch_id))?.name || "Selected Counter")
        : "All Counters";
      if ($("rep-print-head")) {
        $("rep-print-head").innerHTML = `<div style="display:flex;justify-content:space-between;align-items:baseline;gap:12px">
          <div><strong style="font-size:18px">${esc(shopTitle)}</strong><div style="font-size:12.5px;color:#475569">Counter &amp; Sales Report · ${esc(ctrLabel)}</div></div>
          <div style="text-align:right;font-size:11.5px;color:#475569"><div><b>${esc(r.from_date)}</b> to <b>${esc(r.to_date)}</b> (IST)</div><div>Generated ${esc(new Date().toLocaleString("en-IN"))}</div></div>
        </div>`;
      }
      if ($("rep-range-meta")) $("rep-range-meta").textContent = `${r.from_date} → ${r.to_date} · ${ctrLabel}`;

      $("rk-collected").textContent = fmt(s.revenue_collected_paise);
      $("rk-collected-sub").textContent = s.refunded_paise > 0 ? `Refunded ${fmt(s.refunded_paise)}` : "Confirmed payments";
      $("rk-billed").textContent = fmt(s.revenue_billed_paise);
      $("rk-billed-sub").textContent = `${s.orders_cancelled || 0} cancelled excl.`;
      $("rk-unpaid").textContent = fmt(s.revenue_unpaid_paise);
      $("rk-jobs").textContent = String(s.orders_total || 0);
      $("rk-jobs-sub").textContent = `${s.orders_completed || 0} done · ${s.orders_active || 0} active · ${s.orders_failed || 0} failed`;
      $("rk-pages").textContent = String(s.total_pages || 0);
      $("rk-pages-sub").textContent = `${s.bw_pages || 0} B&W · ${s.color_pages || 0} Color`;
      $("rk-avg").textContent = fmt(s.avg_order_paise);
      $("rk-avg-sub").textContent = s.rating_count ? `★ ${s.avg_rating} (${s.rating_count} ratings)` : `${s.duplex_jobs || 0} duplex · ${s.single_jobs || 0} single`;

      const pm = data.payments_by_method || {};
      const methods = [
        { k: "UPI", label: "UPI Direct", color: "#0369a1" },
        { k: "CASH", label: "Cash", color: "#15803d" },
        { k: "ONLINE", label: "Online", color: "#6d28d9" },
        { k: "LOYALTY", label: "Loyalty", color: "#b45309" },
      ];
      $("rep-methods").innerHTML = methods.map((m) => {
        const d = pm[m.k] || { amount_paise: 0, count: 0 };
        return `<div class="rep-mcard"><span>${esc(m.label)}</span><b style="color:${m.color}">${fmt(d.amount_paise)}</b><small>${d.count} payment${d.count === 1 ? "" : "s"}</small></div>`;
      }).join("");

      const ctrs = data.by_counter || [];
      if ($("rep-ctr-count")) $("rep-ctr-count").textContent = `${ctrs.length} counter${ctrs.length === 1 ? "" : "s"}`;
      if (!ctrs.length) {
        $("rep-ctr-body").innerHTML = `<tr><td colspan="7"><div class="mut" style="padding:14px;text-align:center">No counters found.</div></td></tr>`;
        $("rep-ctr-cards").innerHTML = "";
      } else {
        $("rep-ctr-body").innerHTML = ctrs.map((c) => `<tr>
          <td><b>${esc(c.name)}</b>${c.short_code ? ` <span class="mut" style="font-size:11px">(${esc(c.short_code)})</span>` : ""}</td>
          <td>${c.jobs} <span class="mut">(${c.completed})</span></td>
          <td><b>${c.pages}</b> <span class="mut">(${c.bw_pages} B&amp;W / ${c.color_pages} C)</span></td>
          <td style="font-variant-numeric:tabular-nums">${fmt(c.upi_paise)}</td>
          <td style="font-variant-numeric:tabular-nums">${fmt(c.cash_paise)}</td>
          <td style="font-variant-numeric:tabular-nums;color:${c.unpaid_paise > 0 ? "var(--warn)" : "var(--mut)"}">${fmt(c.unpaid_paise)}</td>
          <td style="font-variant-numeric:tabular-nums;color:var(--ok)"><b>${fmt(c.collected_paise)}</b></td>
        </tr>`).join("");
        $("rep-ctr-cards").innerHTML = ctrs.map((c) => `<div class="m-card">
          <div class="m-card-head">
            <div><b>${esc(c.name)}</b>${c.short_code ? ` <span class="mut" style="font-size:11px">(${esc(c.short_code)})</span>` : ""}</div>
            <b style="color:var(--ok);font-variant-numeric:tabular-nums">${fmt(c.collected_paise)}</b>
          </div>
          <div class="m-grid" style="border-bottom:0;padding-bottom:0">
            <div class="m-kv"><span>Jobs (Done)</span><b>${c.jobs} (${c.completed})</b></div>
            <div class="m-kv"><span>Pages</span><b>${c.pages} (${c.bw_pages} B&amp;W / ${c.color_pages} C)</b></div>
            <div class="m-kv"><span>UPI / Cash</span><b>${fmt(c.upi_paise)} / ${fmt(c.cash_paise)}</b></div>
            <div class="m-kv"><span>Pending</span><b style="color:${c.unpaid_paise > 0 ? "var(--warn)" : "var(--mut)"}">${fmt(c.unpaid_paise)}</b></div>
          </div>
        </div>`).join("");
      }

      const days = data.by_day || [];
      if (!days.length) {
        $("rep-day-bars").innerHTML = `<div class="mut" style="text-align:center;padding:8px">No non-cancelled orders in this period.</div>`;
      } else {
        const maxAmt = Math.max(1, ...days.map((d) => Number(d.billed_paise || 0)));
        $("rep-day-bars").innerHTML = days.map((d) => {
          const pct = Math.max(2, Math.round((Number(d.billed_paise || 0) / maxAmt) * 100));
          const lbl = d.date.slice(5);
          return `<div class="rep-bar-row">
            <span style="font-weight:700;color:var(--ink-2)">${esc(lbl)}</span>
            <div class="rep-bar-track"><div class="rep-bar-fill" style="width:${pct}%"></div></div>
            <span style="text-align:right;font-variant-numeric:tabular-nums"><b>${fmt(d.billed_paise)}</b><br><small class="mut">${d.jobs}j · ${d.pages}p</small></span>
          </div>`;
        }).join("");
      }

      const srcs = data.by_source || [];
      $("rep-sources").innerHTML = srcs.length
        ? srcs.map((x) => `<div class="rep-mcard"><span>${esc(SOURCE_LABELS[x.source_type] || x.source_type)}</span><b>${fmt(x.billed_paise)}</b><small>${x.jobs} job${x.jobs === 1 ? "" : "s"} · ${x.pages} pages</small></div>`).join("")
        : `<div class="mut">No service activity in this period.</div>`;

      if (data.truncated) repMsg("Report contains more than 5,000 orders — narrow the date range for complete totals.", "warn");
      else repMsg("");
      renderReportLedger();
    }
    async function loadShopReports() {
      const btn = $("rep-run-btn");
      if (btn) { btn.disabled = true; btn.textContent = "Loading…"; }
      repMsg("");
      try {
        const data = await callFn("shop-reports", {
          from_date: $("rep-from")?.value || istDateStr(),
          to_date: $("rep-to")?.value || istDateStr(),
          branch_id: $("rep-branch")?.value || "",
        });
        renderShopReport(data);
        if ($("fb-reports") && $("rep-from")?.value === istDateStr() && $("rep-to")?.value === istDateStr()) {
          $("fb-reports").textContent = `${fmt(data.summary?.revenue_collected_paise || 0)} today`;
        }
      } catch (err) {
        repMsg(err.message || "Failed to generate report.", "err");
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "Generate Report"; }
      }
    }
    function ensureReportsLoaded() {
      if (!reportsInitialized) {
        reportsInitialized = true;
        applyReportPreset("today");
      }
      loadShopReports();
    }
    function downloadReportCsv() {
      const d = lastReportData;
      if (!d) { toast("Generate a report first.", "warn"); return; }
      const s = d.summary || {};
      const lines = [
        ["PrintSetu Counter & Sales Report"],
        ["From (IST)", d.range?.from_date, "To (IST)", d.range?.to_date],
        ["Collected (INR)", (Number(s.revenue_collected_paise || 0) / 100).toFixed(2), "Billed (INR)", (Number(s.revenue_billed_paise || 0) / 100).toFixed(2), "Pending (INR)", (Number(s.revenue_unpaid_paise || 0) / 100).toFixed(2)],
        ["Total Jobs", s.orders_total || 0, "Completed", s.orders_completed || 0, "Total Pages", s.total_pages || 0, "B&W Pages", s.bw_pages || 0, "Color Pages", s.color_pages || 0],
        [],
        ["COUNTER SUMMARY"],
        ["Counter", "QR Code", "Jobs", "Completed", "Pages", "B&W Pages", "Color Pages", "UPI (INR)", "Cash (INR)", "Pending (INR)", "Collected (INR)"],
        ...(d.by_counter || []).map((c) => [
          c.name, c.short_code, c.jobs, c.completed, c.pages, c.bw_pages, c.color_pages,
          (c.upi_paise / 100).toFixed(2), (c.cash_paise / 100).toFixed(2), (c.unpaid_paise / 100).toFixed(2), (c.collected_paise / 100).toFixed(2),
        ]),
        [],
        ["ORDER LEDGER"],
        ["Created (IST)", "Token", "Counter", "Customer", "File", "Source", "Paper", "Color", "Duplex", "Pages", "Copies", "Method", "Status", "Payment Status", "Total (INR)", "Paid (INR)"],
        ...(d.orders || []).map((o) => [
          new Date(new Date(o.created_at).getTime() + IST_MS).toISOString().replace("T", " ").slice(0, 19),
          o.token_number, o.branch_name, o.customer_name, o.file_name,
          SOURCE_LABELS[o.source_type] || o.source_type, o.paper_size,
          o.is_color ? "Color" : "B&W", o.is_duplex ? "Duplex" : "Single",
          o.page_count, o.copies, o.payment_method, o.status, o.payment_status,
          (o.total_paise / 100).toFixed(2), (o.paid_paise / 100).toFixed(2),
        ]),
      ];
      const csv = "\uFEFF" + lines.map((row) => row.map(safeCsvCell).join(",")).join("\r\n");
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `PrintSetu-Report-${d.range?.from_date || "from"}-to-${d.range?.to_date || "to"}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      toast("CSV report downloaded!");
    }
    function printReportPdf() {
      if (!lastReportData) { toast("Generate a report first.", "warn"); return; }
      document.body.classList.add("printing-report");
      const cleanup = () => document.body.classList.remove("printing-report");
      window.addEventListener("afterprint", cleanup, { once: true });
      window.print();
      setTimeout(cleanup, 1500);
    }
    function shareZReportWa() {
      const d = lastReportData;
      if (!d) { toast("Generate a report first.", "warn"); return; }
      const s = d.summary || {};
      const r = d.range || {};
      const pm = d.payments_by_method || {};
      const shopTitle = (typeof activeTenant !== "undefined" && activeTenant?.name) ? activeTenant.name : "PrintSetu Shop";
      const ctrLabel = r.scoped_branch_id
        ? ((d.counters || []).find((b) => String(b.id) === String(r.scoped_branch_id))?.name || "Counter")
        : "All Counters";
      const lines = [
        `*${shopTitle} — Z-Report*`,
        `Period: ${r.from_date} to ${r.to_date} (IST)`,
        `Counter: ${ctrLabel}`,
        `───────────────`,
        `Jobs: *${s.orders_total || 0}* (${s.orders_completed || 0} done · ${s.orders_cancelled || 0} cancelled)`,
        `Pages: *${s.total_pages || 0}* (${s.bw_pages || 0} B&W · ${s.color_pages || 0} Color)`,
        `───────────────`,
        `UPI Direct: ${fmt(pm.UPI?.amount_paise || 0)} (${pm.UPI?.count || 0})`,
        `Cash: ${fmt(pm.CASH?.amount_paise || 0)} (${pm.CASH?.count || 0})`,
        pm.ONLINE?.amount_paise ? `Online: ${fmt(pm.ONLINE.amount_paise)} (${pm.ONLINE.count || 0})` : "",
        `Pending Due: ${fmt(s.revenue_unpaid_paise || 0)}`,
        `───────────────`,
        `*Total Collected: ${fmt(s.revenue_collected_paise || 0)}*`,
        `Total Billed: ${fmt(s.revenue_billed_paise || 0)}`,
        s.avg_order_paise ? `Avg Order: ${fmt(s.avg_order_paise)}` : "",
      ].filter(Boolean);
      const digitsRaw = String(activeTenant?.contact_phone || "").replace(/\D/g, "");
      const phone = digitsRaw.length === 10 ? "91" + digitsRaw : (digitsRaw.length >= 11 ? digitsRaw : "");
      const url = phone
        ? `https://wa.me/${phone}?text=${encodeURIComponent(lines.join("\n"))}`
        : `https://wa.me/?text=${encodeURIComponent(lines.join("\n"))}`;
      window.open(url, "_blank", "noopener");
    }
    document.querySelectorAll("#rep-presets .chip").forEach((c) => {
      c.onclick = () => { applyReportPreset(c.dataset.preset); loadShopReports(); };
    });
    if ($("rep-run-btn")) $("rep-run-btn").onclick = () => {
      document.querySelectorAll("#rep-presets .chip").forEach((c) => c.classList.remove("active"));
      loadShopReports();
    };
    if ($("rep-branch")) $("rep-branch").onchange = loadShopReports;
    if ($("rep-search")) $("rep-search").oninput = renderReportLedger;
    if ($("rep-pay-filter")) $("rep-pay-filter").onchange = renderReportLedger;
    if ($("rep-csv-btn")) $("rep-csv-btn").onclick = downloadReportCsv;
    if ($("rep-print-btn")) $("rep-print-btn").onclick = printReportPdf;
    if ($("rep-zrep-btn")) $("rep-zrep-btn").onclick = shareZReportWa;
    if ($("br-open-reports")) $("br-open-reports").onclick = () => openShopFeature("reports");

    const SHOP_FEAT_TITLES = {
      queue: "📋 Live Queue",
      tools: "🛠 Print Tools",
      qr: "📱 QR Poster",
      agent: "🖥 PC Agent",
      counters: "🏪 Counters & Branches",
      staff: "👥 Staff Management",
      settings: "⚙ Rates & Logo",
      billing: "💳 Plan & Billing",
      updates: "↻ App Updates",
      reports: "📊 Counter & Reports",
    };
    const ALL_SHOP_TABS = ["queue", "tools", "qr", "agent", "counters", "staff", "settings", "billing", "updates", "reports"];
    function openShopFeature(key) {
      if (RESTRICTED_STAFF_TABS.has(key) && !isOwnerOrManager() && !(key === "billing" && currentRole() === "ACCOUNTANT")) {
        toast("Only Shop Owner or Business Manager can open this section.", "err");
        return;
      }
      const tileReq = {
        queue: ["live_queue"],
        qr: ["qr_poster"],
        agent: ["pc_agent"],
        tools: ["print_tools_doc", "print_tools_id", "print_tools_pp", "print_tools_tpl", "print_tools_pdf"],
      };
      if (tileReq[key] && !tileReq[key].some(hasFeature)) {
        toast(`"${SHOP_FEAT_TITLES[key] || key}" is locked on your current plan. Upgrade below to unlock!`, "err");
        key = "billing";
      }
      $("app").classList.remove("on-home");
      $("shop-home").classList.add("hidden");
      $("shop-back-bar").classList.remove("hidden");
      $("shop-feat-title").textContent = SHOP_FEAT_TITLES[key] || "Feature";
      ALL_SHOP_TABS.forEach((t) => $("tab-" + t)?.classList.toggle("hidden", t !== key));
      if (key === "tools") {
        const firstOk = ["doc", "pdf", "id", "pp", "tpl"].find((t) => hasFeature(TOOL_FKEY[t])) || "doc";
        if (!$("shop-tools-frame").dataset.tool || !hasFeature(TOOL_FKEY[$("shop-tools-frame").dataset.tool])) {
          openShopTool(firstOk);
        }
      }
      if (key === "qr") renderPoster();
      if (key === "counters") loadCounters(false);
      if (key === "staff") loadStaff(false);
      if (key === "billing") loadBilling();
      if (key === "reports") ensureReportsLoaded();
      if (key === "updates") {
        renderShopVersionUi();
        if (!shopUpdAutoChecked) {
          shopUpdAutoChecked = true;
          $("shop-upd-check").click();
        }
      }
      if (!isAndroidApp && history.state?.psShopTab !== key) {
        try { history.pushState({ psShopTab: key }, ""); } catch {}
      }
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
    function showShopHome() {
      ALL_SHOP_TABS.forEach((t) => $("tab-" + t)?.classList.add("hidden"));
      $("shop-back-bar").classList.add("hidden");
      $("shop-home").classList.remove("hidden");
      $("app").classList.add("on-home");
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
    if (!isAndroidApp) {
      window.addEventListener("popstate", () => {
        if (!$("app").classList.contains("hidden") && $("shop-home").classList.contains("hidden")) {
          showShopHome();
        }
      });
    }
    // ── Walk-in Quick Billing (No File Upload) ──
    let qbSourceType = "COUNTER_PHOTOCOPY";
    let qbIdempKey = "";
    function qbMsg(text, kind = "err") {
      const el = $("qb-msg");
      if (!el) return;
      if (!text) { el.classList.add("hidden"); return; }
      el.textContent = text;
      el.className = "msg " + kind;
    }
    function qbCalcPaise() {
      const qty = Math.max(1, Math.min(5000, Math.floor(Number($("qb-qty")?.value) || 1)));
      const rateP = Math.max(0, Math.round((Number($("qb-rate")?.value) || 0) * 100));
      const discP = Math.max(0, Math.round((Number($("qb-disc")?.value) || 0) * 100));
      const subP = qty * rateP;
      return { qty, rateP, discP, subP, totalP: Math.max(0, subP - discP) };
    }
    function qbUpdateTotal() {
      const { totalP } = qbCalcPaise();
      if ($("qb-total-val")) $("qb-total-val").textContent = fmt(totalP);
    }
    function resetQuickBillForm() {
      qbMsg("");
      qbIdempKey = "qb_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
      if ($("qb-form-view")) $("qb-form-view").classList.remove("hidden");
      if ($("qb-done-view")) $("qb-done-view").classList.add("hidden");
      if ($("qb-qty")) $("qb-qty").value = "1";
      if ($("qb-disc")) $("qb-disc").value = "0";
      if ($("qb-cust")) $("qb-cust").value = "";
      if ($("qb-phone")) $("qb-phone").value = "";
      if ($("qb-note")) $("qb-note").value = "";
      qbUpdateTotal();
    }
    function openQuickBill() {
      if (!activeBranch?.id) { toast("Select a counter first.", "warn"); return; }
      resetQuickBillForm();
      $("qb-modal")?.classList.remove("hidden");
      setTimeout(() => $("qb-qty")?.select?.(), 40);
    }
    function closeQuickBill() {
      $("qb-modal")?.classList.add("hidden");
    }
    document.querySelectorAll("#qb-presets .chip").forEach((c) => {
      c.onclick = () => {
        document.querySelectorAll("#qb-presets .chip").forEach((x) => x.classList.remove("active"));
        c.classList.add("active");
        qbSourceType = c.dataset.src || "COUNTER_ORDER";
        if ($("qb-service")) $("qb-service").value = c.dataset.lbl || "Walk-in Service";
        if ($("qb-rate")) $("qb-rate").value = c.dataset.rate || "5";
        qbUpdateTotal();
      };
    });
    ["qb-qty", "qb-rate", "qb-disc"].forEach((id) => $(id)?.addEventListener("input", qbUpdateTotal));
    document.querySelectorAll("[data-qb-pay]").forEach((btn) => {
      btn.onclick = async () => {
        const payMethod = btn.dataset.qbPay || "CASH";
        const { qty, rateP, discP, subP } = qbCalcPaise();
        const serviceLabel = ($("qb-service")?.value || "").trim() || "Walk-in Service";
        if (rateP <= 0) { qbMsg("Enter a valid rate (₹).", "err"); return; }
        if (discP >= subP) { qbMsg("Discount must be less than subtotal.", "err"); return; }
        const allBtns = document.querySelectorAll("[data-qb-pay]");
        allBtns.forEach((b) => { b.disabled = true; });
        qbMsg("");
        try {
          const res = await callFn("quick-bill-create", {
            branch_id: activeBranch?.id || "",
            source_type: qbSourceType,
            service_label: serviceLabel,
            qty,
            unit_paise: rateP,
            discount_paise: discP,
            paper_size: $("qb-paper")?.value || "A4",
            is_color: Boolean($("qb-color")?.checked),
            is_duplex: Boolean($("qb-duplex")?.checked),
            customer_name: ($("qb-cust")?.value || "").trim(),
            customer_phone: ($("qb-phone")?.value || "").trim(),
            note: ($("qb-note")?.value || "").trim(),
            payment_method: payMethod,
            idempotency_key: qbIdempKey,
          });
          const ord = res.order || {};
          lastQuickBillOrder = ord;
          $("qb-done-tok").textContent = ord.token_number || "Saved";
          $("qb-done-meta").innerHTML = `<b>${esc(serviceLabel)}</b> · ${qty}× · <b>${fmt(ord.total_paise)}</b> (${esc(payMethod === "UNPAID" ? "Unpaid / Credit" : "Paid " + payMethod)})`;
          if ($("qb-done-wa")) $("qb-done-wa").href = buildOrderWaUrl(ord);
          $("qb-form-view").classList.add("hidden");
          $("qb-done-view").classList.remove("hidden");
          toast(`Quick bill saved: ${ord.token_number || ""} (${fmt(ord.total_paise)})`);
          loadQueue?.();
          if (!$("tab-reports")?.classList.contains("hidden")) loadShopReports?.();
        } catch (err) {
          qbMsg(err.message || "Could not save quick bill.", "err");
        } finally {
          allBtns.forEach((b) => { b.disabled = false; });
        }
      };
    });
    ["home-qb-btn", "q-qb-btn", "rep-qb-btn"].forEach((id) => {
      if ($(id)) $(id).onclick = openQuickBill;
    });
    if ($("qb-close")) $("qb-close").onclick = closeQuickBill;
    if ($("qb-done-close")) $("qb-done-close").onclick = closeQuickBill;
    if ($("qb-new-btn")) $("qb-new-btn").onclick = resetQuickBillForm;
    if ($("qb-modal")) $("qb-modal").addEventListener("click", (e) => { if (e.target === $("qb-modal")) closeQuickBill(); });

    // ── Thermal / GST Bill Receipt Printing (58mm / 80mm / A4) ──
    let lastQuickBillOrder = null;
    let activeReceiptOrder = null;
    let rcptWidth = (() => { try { const w = localStorage.getItem("ps-rcpt-w"); return ["58", "80", "a4"].includes(w) ? w : "80"; } catch { return "80"; } })();
    function setReceiptWidth(w) {
      rcptWidth = ["58", "80", "a4"].includes(w) ? w : "80";
      try { localStorage.setItem("ps-rcpt-w", rcptWidth); } catch {}
      const paper = $("rcpt-paper");
      if (paper) paper.className = `rcpt-paper w-${rcptWidth}`;
      document.querySelectorAll("#rcpt-widths .chip").forEach((c) => {
        c.classList.toggle("active", c.dataset.rw === rcptWidth);
      });
    }
    function openReceiptModal(o) {
      if (!o) return;
      activeReceiptOrder = o;
      const shopName = activeTenant?.name || "PrintSetu Shop";
      const shopAddr = activeTenant?.address || "";
      const shopPhone = activeTenant?.contact_phone || "";
      const gstin = activeTenant?.tax_id || "";
      const logoUrl = activeTenant?.logo_path || "";
      const ctrName = o.branch_name || activeBranch?.name || "Main Counter";
      const dtStr = o.created_at ? new Date(o.created_at).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : new Date().toLocaleString("en-IN");
      const qty = Math.max(1, Number(o.page_count || 1)) * Math.max(1, Number(o.copies || 1));
      const totalP = Math.max(0, Math.round(Number(o.total_paise || 0)));
      const paidP = Math.max(0, Math.round(Number(o.paid_paise || 0)));
      const discP = Math.max(0, Math.round(Number(o.discount_paise || 0)));
      const taxP = Math.max(0, Math.round(Number(o.tax_paise || 0)));
      const subP = Math.max(0, Math.round(Number(o.subtotal_paise || (totalP + discP - taxP))));
      const dueP = Math.max(0, totalP - paidP);
      const spec = `${o.paper_size || "A4"} · ${o.is_color ? "Color" : "B&W"}${o.is_duplex ? " · Duplex" : ""} · ${Math.max(1, Number(o.page_count || 1))}p×${Math.max(1, Number(o.copies || 1))}`;
      const payLabel = o.payment_status === "PAID" ? "PAID" : (paidP > 0 ? "PARTIAL" : "UNPAID");
      const methodLabel = o.payment_method && o.payment_method !== "—" ? ` (${o.payment_method})` : "";

      setReceiptWidth(rcptWidth);
      $("rcpt-paper").innerHTML = `
        <div class="rcpt-center">
          ${logoUrl ? `<img class="rcpt-logo" src="${esc(logoUrl)}" alt="">` : ""}
          <div style="font-size:1.15em;font-weight:900">${esc(shopName)}</div>
          ${shopAddr ? `<div>${esc(shopAddr)}</div>` : ""}
          ${shopPhone ? `<div>Ph: ${esc(shopPhone)}</div>` : ""}
          ${gstin ? `<div><b>GSTIN: ${esc(gstin)}</b></div>` : ""}
          <hr class="rcpt-hr">
          <div style="font-weight:700;text-transform:uppercase;font-size:.9em">${gstin ? "Tax Invoice / Print Receipt" : "Print Receipt"}</div>
          <div class="rcpt-tok">${esc(o.token_number || "—")}</div>
        </div>
        <div class="rcpt-kv"><span>Date:</span><span>${esc(dtStr)}</span></div>
        <div class="rcpt-kv"><span>Counter:</span><span>${esc(ctrName)}</span></div>
        <div class="rcpt-kv"><span>Customer:</span><span>${esc(o.customer_name || "Walk-in")}</span></div>
        <hr class="rcpt-hr">
        <table>
          <thead><tr><th>Item / Spec</th><th>Amt</th></tr></thead>
          <tbody>
            <tr>
              <td><b>${esc(o.file_name || "Print Job")}</b><br><span style="color:#475569">${esc(spec)}</span></td>
              <td>${esc(fmt(subP))}</td>
            </tr>
          </tbody>
        </table>
        <div class="rcpt-kv"><span>Subtotal (${qty} pg)</span><span>${esc(fmt(subP))}</span></div>
        ${discP > 0 ? `<div class="rcpt-kv"><span>Discount</span><span>-${esc(fmt(discP))}</span></div>` : ""}
        ${taxP > 0 ? `<div class="rcpt-kv"><span>GST / Tax</span><span>${esc(fmt(taxP))}</span></div>` : ""}
        <hr class="rcpt-hr">
        <div class="rcpt-kv" style="font-size:1.18em;font-weight:900"><span>TOTAL</span><span>${esc(fmt(totalP))}</span></div>
        <div class="rcpt-kv"><span>Paid${esc(methodLabel)}</span><span>${esc(fmt(paidP))}</span></div>
        ${dueP > 0 ? `<div class="rcpt-kv" style="font-weight:800"><span>Balance Due</span><span>${esc(fmt(dueP))}</span></div>` : ""}
        <div class="rcpt-center" style="margin-top:8px;font-weight:800">STATUS: ${esc(payLabel)}</div>
        <hr class="rcpt-hr">
        <div class="rcpt-center" style="font-size:.88em;color:#475569">
          Thank you for printing with us!<br>
          ${activeTenant?.upi_id ? `UPI: ${esc(activeTenant.upi_id)}<br>` : ""}
          Powered by PrintSetu
        </div>`;
      $("rcpt-modal")?.classList.remove("hidden");
    }
    function closeReceiptModal() {
      $("rcpt-modal")?.classList.add("hidden");
      activeReceiptOrder = null;
    }
    function printReceiptPaper() {
      if (!activeReceiptOrder) return;
      document.body.classList.add("printing-receipt");
      const cleanup = () => document.body.classList.remove("printing-receipt");
      window.addEventListener("afterprint", cleanup, { once: true });
      window.print();
      setTimeout(cleanup, 1500);
    }
    window.__openOrderReceipt = (id) => {
      const o = ordersCache.find((x) => String(x.id) === String(id))
        || (lastReportData?.orders || []).find((x) => String(x.id) === String(id));
      if (o) openReceiptModal(o);
      else toast("Order details not loaded yet.", "warn");
    };
    if ($("qb-done-rcpt")) $("qb-done-rcpt").onclick = () => { if (lastQuickBillOrder) openReceiptModal(lastQuickBillOrder); };
    if ($("rcpt-close")) $("rcpt-close").onclick = closeReceiptModal;
    if ($("rcpt-print-btn")) $("rcpt-print-btn").onclick = printReceiptPaper;
    if ($("rcpt-modal")) $("rcpt-modal").addEventListener("click", (e) => { if (e.target === $("rcpt-modal")) closeReceiptModal(); });
    document.querySelectorAll("#rcpt-widths .chip").forEach((c) => {
      c.onclick = () => setReceiptWidth(c.dataset.rw);
    });

    window.__printsetuHandleBack = () => {
      const rm = document.getElementById("ps-relaunch-modal");
      if (rm) {
        const lb = document.getElementById("ps-rl-later");
        if (lb) lb.click(); else rm.remove();
        return true;
      }
      if ($("rcpt-modal") && !$("rcpt-modal").classList.contains("hidden")) {
        closeReceiptModal();
        return true;
      }
      if ($("qb-modal") && !$("qb-modal").classList.contains("hidden")) {
        closeQuickBill();
        return true;
      }
      if (!$("app").classList.contains("hidden")) {
        const toolsTab = $("tab-tools");
        if (toolsTab && !toolsTab.classList.contains("hidden")) {
          try {
            const frame = $("shop-tools-frame");
            if (frame?.contentWindow?.__printsetuHandleBack?.()) return true;
          } catch {}
        }
        if ($("shop-home").classList.contains("hidden")) {
          showShopHome();
          return true;
        }
        return false;
      }
      if (!$("auth-screen").classList.contains("hidden")) {
        if (!$("forgot-form").classList.contains("hidden") || !$("reset-form").classList.contains("hidden")) {
          showAuthView("login");
          return true;
        }
      }
      return false;
    };
    $("shop-back-btn").onclick = showShopHome;
    if ($("home-pr-pair")) $("home-pr-pair").onclick = () => openShopFeature("agent");
    if ($("home-pr-config")) $("home-pr-config").onclick = () => {
      openShopFeature("settings");
      setTimeout(() => $("s-printer-routing-card")?.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
    };
    document.querySelectorAll("#shop-home .feat-btn[data-open]").forEach((b) => {
      b.onclick = () => openShopFeature(b.dataset.open);
    });

    // Filters
    $("q-search").addEventListener("input", renderQueue);
    document.querySelectorAll("#q-filters .chip").forEach((c) => {
      c.onclick = () => {
        document.querySelectorAll("#q-filters .chip").forEach((x) => x.classList.remove("active"));
        c.classList.add("active"); orderFilter = c.dataset.status; renderQueue();
      };
    });
    let latestShopApk = null;
    let shopInstalledVer = "web";
    let shopInstalledCode = 0;
    let shopUpdAutoChecked = false;
    function renderShopVersionUi() {
      const label = shopInstalledVer === "web" ? "Web / PWA" : `v${shopInstalledVer}`;
      const badge = $("fb-upd-ver");
      const foot = $("shop-home-ver");
      const curVer = $("shop-upd-cur-ver");
      const curCode = $("shop-upd-cur-code");
      if (badge) badge.textContent = label;
      if (foot) foot.textContent = shopInstalledVer === "web"
        ? "PrintSetu Shop · Web / PWA"
        : `PrintSetu Shop · Installed v${shopInstalledVer}${shopInstalledCode ? ` (build ${shopInstalledCode})` : ""}`;
      if (curVer) curVer.textContent = label;
      if (curCode) curCode.textContent = shopInstalledVer === "web"
        ? "Browser"
        : (shopInstalledCode ? `Build #${shopInstalledCode}` : "Android APK");
    }
    async function loadShopInstalledVersion() {
      try {
        const info = await window.PrintSetuUpdaterClient?.getInstalledVersion?.();
        if (info?.versionName) {
          shopInstalledVer = String(info.versionName);
          shopInstalledCode = Number(info.versionCode || 0);
          renderShopVersionUi();
          return;
        }
      } catch {}
      if (isAndroidApp) {
        try {
          const r = await fetch("../app-version.json");
          const m = r.ok ? await r.json() : null;
          if (m?.version) {
            shopInstalledVer = String(m.version);
            shopInstalledCode = Number(m.version_code || 0);
          }
        } catch {}
      }
      renderShopVersionUi();
    }
    loadShopInstalledVersion();
    $("shop-upd-apk").onclick = async () => {
      if (!latestShopApk?.url) return window.open("https://doctor4tech.github.io/PrintSetu/downloads.html", "_blank", "noopener");
      const dl = $("shop-upd-apk");
      const msg = $("shop-upd-msg");
      const progWrap = $("shop-upd-prog-wrap");
      const progBar = $("shop-upd-prog-bar");
      dl.disabled = true;
      progWrap.classList.remove("hidden");
      progBar.style.width = "4%";
      try {
        await window.PrintSetuUpdaterClient.downloadAndInstallApk({
          url: latestShopApk.url,
          sha256Url: latestShopApk.sha256_url,
          version: latestShopApk.version,
          fileName: appKind === "shop"
            ? `PrintSetu-Shop-${latestShopApk.version || "latest"}.apk`
            : `PrintSetu-Counter-${latestShopApk.version || "latest"}.apk`,
          onProgress: (p) => { if (p && p.percent >= 0) progBar.style.width = p.percent + "%"; },
          onStatus: (s) => { msg.className = "msg"; msg.textContent = s; },
        });
      } catch (err) {
        msg.className = "msg err";
        msg.textContent = err?.message || "Update failed.";
      } finally {
        dl.disabled = false;
      }
    };
    $("shop-upd-check").onclick = async () => {
      const btn = $("shop-upd-check");
      const msg = $("shop-upd-msg");
      const dl = $("shop-upd-apk");
      const latEl = $("shop-upd-lat-ver");
      btn.disabled = true; btn.textContent = "Checking…";
      msg.className = "msg"; msg.textContent = "Checking for the latest Windows Installer & Android APK…";
      try {
        const feedBase = isAndroidApp ? "https://doctor4tech.github.io/PrintSetu/latest-version.json" : "../latest-version.json";
        const r = await fetch(feedBase + "?t=" + Date.now());
        if (!r.ok) throw new Error("Feed returned HTTP " + r.status);
        const m = await r.json();
        latestShopApk = (appKind === "shop" && m.shop?.url) ? m.shop : (m.shop || m.android);
        const winObj = m.windows_shop || m.windows;
        if (winObj?.url) $("shop-upd-win").href = winObj.url;
        if (latEl) latEl.textContent = latestShopApk?.version ? `v${latestShopApk.version}` : (m.release_tag || "—");
        if (latestShopApk?.url) dl.classList.remove("hidden");
        const winMb = winObj?.size_bytes ? ` (${(winObj.size_bytes / 1048576).toFixed(1)} MB)` : "";
        const apkMb = latestShopApk?.size_bytes ? ` (${(latestShopApk.size_bytes / 1048576).toFixed(1)} MB)` : "";
        const apkLabel = latestShopApk === m.shop ? "Shop APK" : "Android APK";
        const cmp = window.PrintSetuUpdaterClient?.cmpVer;
        const newer = shopInstalledVer !== "web" && Boolean(latestShopApk?.version && cmp && cmp(latestShopApk.version, shopInstalledVer) > 0);
        const notesLink = m.release_url ? ` <a href="${esc(m.release_url)}" target="_blank" rel="noopener" style="font-weight:700">Release notes ↗</a>` : "";
        if (newer) {
          dl.textContent = `⬇ Update to v${latestShopApk.version}`;
          msg.className = "msg warn";
          msg.innerHTML = `Update available: <b>${apkLabel} v${esc(latestShopApk.version)}</b>${apkMb} (installed <b>v${esc(shopInstalledVer)}</b>). Tap <b>Update to v${esc(latestShopApk.version)}</b> to download &amp; install inside this app. Shop Windows: <b>v${esc(winObj?.version || "—")}</b>${winMb}.${notesLink}`;
        } else if (shopInstalledVer !== "web" && latestShopApk?.version) {
          dl.textContent = `↻ Reinstall v${latestShopApk.version}`;
          msg.className = "msg ok";
          msg.innerHTML = `✓ You are up to date on <b>v${esc(shopInstalledVer)}</b>. Latest release: <b>${esc(m.release_tag || "latest")}</b> · Shop Windows <b>v${esc(winObj?.version || "—")}</b>${winMb}.${notesLink}`;
        } else {
          dl.textContent = `⬇ Download ${apkLabel}`;
          msg.className = "msg ok";
          msg.innerHTML = `Latest release: <b>${esc(m.release_tag || "latest")}</b> · Shop Windows <b>v${esc(winObj?.version || "—")}</b>${winMb} · ${apkLabel} <b>v${esc(latestShopApk?.version || "—")}</b>${apkMb}.${notesLink}`;
        }
      } catch (err) {
        msg.className = "msg err";
        msg.textContent = "Could not check updates: " + (err.message || "Network error") + ". Use the download buttons above.";
      } finally {
        btn.disabled = false; btn.textContent = "↻ Check for Updates";
      }
    };

    $("chg-pass-form").onsubmit = async (e) => {
      e.preventDefault();
      const pw = $("cp-new").value;
      const pw2 = $("cp-confirm").value;
      const msg = $("cp-msg");
      if (pw.length < 6) { msg.style.color = "var(--err)"; msg.textContent = "Minimum 6 characters required."; return; }
      if (pw !== pw2) { msg.style.color = "var(--err)"; msg.textContent = "Passwords do not match."; return; }
      const btn = $("cp-submit");
      btn.disabled = true; btn.textContent = "Updating…";
      msg.style.color = "var(--mut)"; msg.textContent = "";
      try {
        const res = await fetch(sbUrl + "/auth/v1/user", {
          method: "PUT",
          headers: { "content-type": "application/json", apikey: sbKey, authorization: "Bearer " + jwt },
          body: JSON.stringify({ password: pw }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error_description || data.msg || data.error || "Could not update password");
        $("cp-new").value = ""; $("cp-confirm").value = "";
        msg.style.color = "var(--ok)"; msg.textContent = "Password updated!";
        toast("Account password updated successfully.");
      } catch (err) {
        msg.style.color = "var(--err)"; msg.textContent = err.message;
      } finally {
        btn.disabled = false; btn.textContent = "Update Password";
      }
    };

    $("refresh-btn").onclick = bootSession;
    function syncShopThemeUi() {
      const dark = document.documentElement.getAttribute("data-theme") === "dark";
      const btn = $("theme-toggle-btn");
      if (btn) { btn.textContent = dark ? "☀️" : "🌙"; btn.title = dark ? "Switch to Light Mode" : "Switch to Dark Mode"; }
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", dark ? "#071426" : "#0c4a6e");
    }
    syncShopThemeUi();
    if ($("theme-toggle-btn")) $("theme-toggle-btn").onclick = () => {
      const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      if (next === "dark") document.documentElement.setAttribute("data-theme", "dark");
      else document.documentElement.removeAttribute("data-theme");
      try { localStorage.setItem("ps-theme", next); } catch {}
      syncShopThemeUi();
    };

    // Detect password recovery redirect (#access_token=...&type=recovery or #error_description=...)
    const hashParams = new URLSearchParams((location.hash || "").replace(/^#/, ""));
    if (hashParams.get("error_description")) {
      const errText = decodeURIComponent(hashParams.get("error_description").replace(/\+/g, " "));
      history.replaceState(null, "", location.pathname + location.search);
      showAuthView("forgot");
      authMsg("Reset link issue: " + errText + ". Please request a new reset link.", "err");
    } else if (hashParams.get("type") === "recovery" && hashParams.get("access_token")) {
      recoveryToken = hashParams.get("access_token");
      history.replaceState(null, "", location.pathname + location.search);
      $("auth-screen").classList.remove("hidden");
      $("onboarding-screen").classList.add("hidden");
      $("app").classList.add("hidden");
      showAuthView("reset");
    } else {
      bootSession();
    }
  })();
