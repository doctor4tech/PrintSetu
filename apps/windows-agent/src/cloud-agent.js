import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockPrintDriver, WindowsPrintDriver } from "@printsetu/print-engine";

const EXT_BY_MIME = {
  "application/pdf": ".pdf",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "text/plain": ".txt",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.ms-powerpoint": ".ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
};

/**
 * Outbound HTTPS cloud-polling print agent for PrintSetu multi-tenant SaaS.
 * Customers scan the shop QR on their own 4G/5G internet -> upload to private
 * Supabase Storage -> this agent pulls the job safely over HTTPS with a scoped
 * x-agent-key (pst_...), prints on the shop's physical printer, deletes the temp
 * file, and reports COMPLETED / FAILED back to the cloud.
 */
export function createCloudPrintAgent({
  supabaseUrl,
  anonKey,
  agentKey,
  pollSeconds = 5,
  dryRun = process.platform !== "win32",
  sumatraPath = process.env.PRINTSETU_SUMATRA_PATH || "SumatraPDF.exe",
  version = "0.1.0",
  fetchImpl = globalThis.fetch,
  printDriver = null,
}) {
  if (!supabaseUrl || !anonKey || !agentKey) {
    throw new Error("supabaseUrl, anonKey, and agentKey are required for cloud-polling mode.");
  }
  const endpoint = String(supabaseUrl).replace(/\/+$/, "") + "/functions/v1/printsetu-api";
  const headers = {
    "content-type": "application/json",
    apikey: anonKey,
    authorization: `Bearer ${anonKey}`,
    "x-agent-key": agentKey,
  };
  const pollMs = Math.max(3, Number(pollSeconds) || 5) * 1000;
  const driver = printDriver || (dryRun ? new MockPrintDriver() : new WindowsPrintDriver({ sumatraPath }));
  let stopped = false;
  const status = {
    running: false,
    connected: false,
    shop_name: null,
    short_code: null,
    last_poll_at: null,
    last_error: null,
    paused: false,
    subscription_ok: true,
    printers: [],
    jobs_printed: 0,
  };

  async function callApi(action, body = {}) {
    const res = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ action, ...body }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || `Cloud API HTTP ${res.status}`);
    return data;
  }

  async function executeJob(job) {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(String(job?.id || ""))) {
      return { ok: false, job_id: String(job?.id || ""), error: "Invalid job ID format." };
    }
    const workDir = join(tmpdir(), "printsetu-cloud", job.id);
    const ext = EXT_BY_MIME[job.mime_type] || ".bin";
    const filePath = join(workDir, `job${ext}`);
    try {
      mkdirSync(workDir, { recursive: true });
      if (!job.download_url) throw new Error("Missing signed download URL for job.");
      const dl = await fetchImpl(job.download_url);
      if (!dl.ok) throw new Error(`File download failed (HTTP ${dl.status}).`);
      writeFileSync(filePath, Buffer.from(await dl.arrayBuffer()));

      await driver.printJob(
        {
          id: job.id,
          copies: job.copies,
          is_color: Boolean(job.is_color),
          is_duplex: Boolean(job.is_duplex),
          paper_size: job.paper_size,
          orientation: job.orientation,
          page_range: job.page_range,
          page_scaling: job.page_scaling,
          custom_scale_percent: job.custom_scale_percent,
          collate: true,
        },
        filePath,
        job.printer,
      );
      await callApi("agent-report", { job_id: job.id, ok: true });
      status.jobs_printed += 1;
      return { ok: true, job_id: job.id, printer: job.printer };
    } catch (err) {
      const msg = String(err.message || err).slice(0, 300);
      await callApi("agent-report", { job_id: job.id, ok: false, error: msg }).catch(() => {});
      return { ok: false, job_id: job.id, error: msg };
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }

  async function pollOnce() {
    let names = [];
    let telemetry = [];
    let printerError = null;
    try {
      const discovered = await driver.discoverPrinters();
      names = Array.isArray(discovered) ? discovered.map((p) => p.name).filter(Boolean) : [];
    } catch (e) {
      printerError = String(e?.message || e).slice(0, 200);
    }
    if (names.length) {
      try {
        telemetry = await driver.readTelemetry(names);
      } catch (e) {
        printerError = printerError || String(e?.message || e).slice(0, 200);
      }
    }
    try {
      const reply = await callApi("agent-poll", {
        agent_version: version,
        printers: names,
        printer_status: telemetry,
      });
      status.connected = true;
      status.last_poll_at = new Date().toISOString();
      status.last_error = null;
      status.printer_error = printerError;
      status.paused = Boolean(reply.paused);
      status.subscription_ok = reply.subscription_ok !== false;
      status.shop_name = reply.shop?.name || status.shop_name;
      status.short_code = reply.shop?.short_code || status.short_code;
      status.printers = names;
      if (reply.job) {
        const outcome = await executeJob(reply.job);
        return { polled: true, hadJob: true, outcome, shop: reply.shop };
      }
      return { polled: true, hadJob: false, paused: Boolean(reply.paused), subscription_ok: reply.subscription_ok, shop: reply.shop };
    } catch (err) {
      status.connected = false;
      status.last_error = String(err.message || err);
      throw err;
    }
  }

  async function startLoop(log = console.log) {
    stopped = false;
    status.running = true;
    log(`PrintSetu Cloud Agent started (poll ${pollMs / 1000}s${dryRun ? ", dry-run" : ""})`);
    let lastErr = "";
    try {
      while (!stopped) {
        try {
          const res = await pollOnce();
          if (lastErr) { log("Cloud connection restored."); lastErr = ""; }
          if (res.hadJob) {
            log(res.outcome.ok ? `Printed job ${res.outcome.job_id} on ${res.outcome.printer}` : `Job ${res.outcome.job_id} failed: ${res.outcome.error}`);
            continue;
          }
        } catch (err) {
          const m = String(err.message || err);
          if (m !== lastErr) { log("Cloud poll error:", m); lastErr = m; }
        }
        await new Promise((r) => setTimeout(r, pollMs));
      }
    } finally {
      status.running = false;
    }
  }

  return {
    pollOnce,
    executeJob,
    startLoop,
    getStatus: () => ({ ...status, printers: [...status.printers] }),
    stop: () => { stopped = true; status.running = false; },
    driver,
  };
}
