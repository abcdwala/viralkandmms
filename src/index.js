
const TG = "https://api.telegram.org";
const BATCH_SIZE = 10;
const MAX_CHILD_SITEMAPS = 10;
const MAX_ATTEMPTS = 3;
const BLOCKED_HOSTS = ["viralmms.com"];

async function telegram(env, method, data) {
  const r = await fetch(`${TG}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });
  const j = await r.json();
  if (!j.ok) throw new Error(j.description || "Telegram API error");
  return j;
}

async function db(env, path, options = {}) {
  return fetch(`${env.SUPABASE_URL.replace(/\/+$/, "")}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
}

async function msg(env, chat, text, keyboard) {
  return telegram(env, "sendMessage", {
    chat_id: chat,
    text: String(text).slice(0, 4000),
    disable_web_page_preview: true,
    ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {})
  });
}

const menu = [
  [
    { text: "➕ Add Source", callback_data: "add" },
    { text: "🌐 Sources", callback_data: "sources" }
  ],
  [
    { text: "🎬 Videos", callback_data: "videos" },
    { text: "📊 Analytics", callback_data: "stats" }
  ],
  [
    { text: "📂 Categories", callback_data: "categories" },
    { text: "🧾 Import Jobs", callback_data: "jobs" }
  ],
  [
    { text: "🛡️ Verification Queue", callback_data: "queue" },
    { text: "📜 Activity", callback_data: "activity" }
  ],
  [{ text: "⚙️ Process Batch", callback_data: "process" }],
  [{ text: "❓ Help", callback_data: "help" }]
];

async function dashboard(env, chat) {
  return msg(env, chat,
    "👑 VIRALKANDMMS OWNER PANEL V5\n\nSelect a feature:",
    menu
  );
}

async function dbError(env, chat, title, response) {
  const details = await response.text();
  return msg(env, chat,
    `❌ DATABASE ERROR\n\nFeature: ${title}\nHTTP: ${response.status}\n\n${details.slice(0, 1200)}`
  );
}

async function logActivity(env, sourceId, type, text) {
  return db(env, "import_activity", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({
      source_id: sourceId || null,
      event_type: type,
      message: text
    })
  });
}

function blockedHost(host) {
  host = host.toLowerCase();
  return BLOCKED_HOSTS.some(x => host === x || host.endsWith("." + x));
}

function validHttpsURL(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || blockedHost(u.hostname)) return null;
    return u;
  } catch {
    return null;
  }
}

async function addSource(env, chat, raw) {
  const url = validHttpsURL(raw);
  if (!url) return msg(env, chat, "❌ Invalid or ineligible source URL.");

  const r = await db(env, "sources", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({
      name: url.hostname,
      website_url: url.origin,
      sitemap_url: url.href,
      is_active: false,
      rights_verified: false
    })
  });

  if (!r.ok) return dbError(env, chat, "Add Source", r);

  await logActivity(env, null, "source_added",
    `Source submitted for verification: ${url.href}`);

  return msg(env, chat,
    "✅ SOURCE SAVED\n\nStatus: Inactive\nRights verification: Required\nImport: Disabled\n\nActivate and verify it in the owner panel before scanning."
  );
}

function decodeXML(value = "") {
  return String(value)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

function cleanText(value = "") {
  return decodeXML(value)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getMeta(html, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["']`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escaped}["']`, "i")
  ];

  for (const p of patterns) {
    const m = html.match(p);
    if (m) return cleanText(m[1]);
  }
  return "";
}

function getTitle(html) {
  return getMeta(html, "og:title") ||
    getMeta(html, "twitter:title") ||
    cleanText((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "");
}

function getDescription(html) {
  return getMeta(html, "og:description") ||
    getMeta(html, "description") ||
    getMeta(html, "twitter:description");
}

function getThumbnail(html, baseURL) {
  const raw = getMeta(html, "og:image") ||
    getMeta(html, "twitter:image");
  if (!raw) return null;

  try {
    const u = new URL(raw, baseURL);
    return u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

function getCanonical(html, baseURL) {
  const match = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i) ||
    html.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i);

  try {
    const u = new URL(match?.[1] || baseURL, baseURL);
    return u.protocol === "https:" ? u.href : baseURL;
  } catch {
    return baseURL;
  }
}

function getKeywords(html) {
  return getMeta(html, "keywords").slice(0, 1000);
}

async function fetchText(url) {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "Viralkandmms-Authorized-Metadata-Importer/5.0",
      "Accept": "application/xml,text/xml,text/html;q=0.9,*/*;q=0.5"
    },
    redirect: "follow",
    signal: AbortSignal.timeout(15000)
  });

  if (!response.ok) {
  throw new Error(`HTTP ${response.status} - URL: ${url}`);
  }

  const type = response.headers.get("content-type") || "";
  const text = await response.text();

  return { text, type };
}

function extractLocs(xml) {
  return [...xml.matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi)]
    .map(x => decodeXML(x[1]))
    .filter(Boolean);
}

async function verifySource(env, sitemapURL) {
  const r = await db(env,
    `sources?select=id,name,website_url,is_active,rights_verified,sitemap_url&sitemap_url=eq.${encodeURIComponent(sitemapURL)}&limit=1`
  );

  if (!r.ok) throw new Error("Could not verify source record.");

  const rows = await r.json();
  const source = rows[0];

  if (!source) throw new Error("Source not found. Use /add first.");
  if (!source.is_active || !source.rights_verified) {
    throw new Error("Source is not active and rights-verified.");
  }

  const site = new URL(source.website_url);
  const sitemap = new URL(sitemapURL);

  if (site.protocol !== "https:" ||
      sitemap.protocol !== "https:" ||
      site.hostname.toLowerCase() !== sitemap.hostname.toLowerCase() ||
      blockedHost(site.hostname)) {
    throw new Error("Source URL is not eligible.");
  }

  return source;
}

async function createJob(env, source, sitemapURL) {
  const r = await db(env, "import_jobs", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      source_id: source.id,
      sitemap_url: sitemapURL,
      status: "queued",
      discovered_count: 0,
      imported_count: 0
    })
  });

  if (!r.ok) throw new Error("Could not create import job: " + await r.text());

  const rows = await r.json();
  if (!rows[0]?.id) throw new Error("Import job ID was not returned.");

  return rows[0];
}

async function updateJob(env, id, updates) {
  return db(env, `import_jobs?id=eq.${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify(updates)
  });
}

async function insertScanPages(env, jobId, sourceId, urls) {
  const unique = [...new Set(urls)];
  const rows = unique.map(page_url => ({
    job_id: jobId,
    source_id: sourceId,
    page_url,
    status: "pending"
  }));

  if (!rows.length) return 0;

  let inserted = 0;

  for (let i = 0; i < rows.length; i += 100) {
    const batch = rows.slice(i, i + 100);

    const r = await db(env, "import_scan_pages?on_conflict=job_id,page_url", {
      method: "POST",
      headers: {
        Prefer: "resolution=ignore-duplicates,return=representation"
      },
      body: JSON.stringify(batch)
    });

    if (!r.ok) throw new Error("Could not queue sitemap URLs: " + await r.text());

    inserted += (await r.json()).length;
  }

  return inserted;
}

async function discoverSitemap(env, sitemapURL, expectedHost) {
  const visited = new Set();
  const pageURLs = [];
  const pending = [sitemapURL];

  while (pending.length && visited.size < MAX_CHILD_SITEMAPS + 1) {
    const current = pending.shift();
    if (visited.has(current)) continue;
    visited.add(current);

    const u = validHttpsURL(current);
    if (!u || u.hostname.toLowerCase() !== expectedHost) continue;

    const { text: xml } = await fetchText(u.href);

    if (/<sitemapindex[\s>]/i.test(xml)) {
      for (const child of extractLocs(xml)) {
        const childURL = validHttpsURL(child);
        if (childURL &&
            childURL.hostname.toLowerCase() === expectedHost &&
            !visited.has(childURL.href) &&
            pending.length + visited.size < MAX_CHILD_SITEMAPS + 1) {
          pending.push(childURL.href);
        }
      }
    } else {
      for (const raw of extractLocs(xml)) {
        const page = validHttpsURL(raw);
        if (page && page.hostname.toLowerCase() === expectedHost) {
          pageURLs.push(page.href);
        }
      }
    }
  }

  return [...new Set(pageURLs)];
}

async function scanSitemap(env, chat, sitemapURL) {
  const sitemap = validHttpsURL(sitemapURL);
  if (!sitemap) return msg(env, chat, "❌ Invalid sitemap URL.");

  let source;
  try {
    source = await verifySource(env, sitemap.href);
  } catch (e) {
    return msg(env, chat, "⛔ " + e.message);
  }

  const job = await createJob(env, source, sitemap.href);

  await updateJob(env, job.id, {
    status: "discovering",
    started_at: new Date().toISOString()
  });

  try {
    const host = new URL(source.website_url).hostname.toLowerCase();
    const pages = await discoverSitemap(env, sitemap.href, host);

    const queued = await insertScanPages(env, job.id, source.id, pages);

    await updateJob(env, job.id, {
      status: queued ? "queued" : "completed",
      discovered_count: pages.length,
      completed_at: queued ? null : new Date().toISOString()
    });

    await logActivity(env, source.id, "scan_discovered",
      `Job ${job.id}: discovered ${pages.length} URLs; queued ${queued}.`);

    return msg(env, chat,
      `✅ SITEMAP DISCOVERY COMPLETED\n\nJob ID: ${job.id}\nDiscovered: ${pages.length}\nQueued: ${queued}\n\nNext command:\n/process ${job.id}`
    );
  } catch (e) {
    await updateJob(env, job.id, {
      status: "failed",
      error_message: String(e.message).slice(0, 1000),
      completed_at: new Date().toISOString()
    });

    await logActivity(env, source.id, "scan_failed", e.message);
    return msg(env, chat, `❌ SCAN FAILED\n\n${e.message.slice(0, 900)}`);
  }
}

async function processBatch(env, chat, jobId) {
  if (!jobId) return msg(env, chat, "Use:\n/process JOB_UUID");

  const jr = await db(env,
    `import_jobs?select=id,source_id,sitemap_url,status&id=eq.${encodeURIComponent(jobId)}&limit=1`
  );

  if (!jr.ok) return dbError(env, chat, "Find import job", jr);

  const jobs = await jr.json();
  const job = jobs[0];

  if (!job) return msg(env, chat, "❌ Job not found.");

  const sr = await db(env,
    `sources?select=id,website_url,is_active,rights_verified&id=eq.${encodeURIComponent(job.source_id)}&limit=1`
  );

  if (!sr.ok) return dbError(env, chat, "Verify source", sr);

  const source = (await sr.json())[0];

  if (!source || !source.is_active || !source.rights_verified) {
    return msg(env, chat, "⛔ Source is no longer active and rights-verified.");
  }

  const host = new URL(source.website_url).hostname.toLowerCase();

  const pendingResponse = await db(env,
    `import_scan_pages?select=id,page_url,status,attempts&job_id=eq.${encodeURIComponent(jobId)}&status=in.(pending,failed)&attempts=lt.${MAX_ATTEMPTS}&order=id.asc&limit=${BATCH_SIZE}`
  );

  if (!pendingResponse.ok) return dbError(env, chat, "Read batch", pendingResponse);

  const rows = await pendingResponse.json();

  if (!rows.length) {
    const remainingResponse = await db(env,
      `import_scan_pages?select=id&job_id=eq.${encodeURIComponent(jobId)}&status=in.(pending,processing,failed)&limit=1`
    );

    if (!remainingResponse.ok) return dbError(env, chat, "Check remaining", remainingResponse);

    const remaining = await remainingResponse.json();

    if (!remaining.length) {
      await updateJob(env, jobId, {
        status: "completed",
        completed_at: new Date().toISOString()
      });

      await logActivity(env, source.id, "job_completed", `Job ${jobId} completed.`);
      return msg(env, chat, `✅ JOB COMPLETED\n\nJob ID: ${jobId}`);
    }

    return msg(env, chat,
      "⚠️ Remaining pages need attention. Failed items may have reached the retry limit."
    );
  }

  await updateJob(env, jobId, {
    status: "processing",
    started_at: new Date().toISOString()
  });

  let imported = 0;
  let failed = 0;
  let skipped = 0;

  for (const row of rows) {
    const page = validHttpsURL(row.page_url);

    if (!page || page.hostname.toLowerCase() !== host) {
      await db(env, `import_scan_pages?id=eq.${row.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          status: "skipped",
          attempts: row.attempts + 1,
          error_message: "URL is not eligible.",
          processed_at: new Date().toISOString()
        })
      });
      skipped++;
      continue;
    }

    await db(env, `import_scan_pages?id=eq.${row.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        status: "processing",
        attempts: row.attempts + 1,
        error_message: null
      })
    });

    try {
      const duplicate = await db(env,
        `import_queue?select=id&source_url=eq.${encodeURIComponent(page.href)}&limit=1`
      );

      if (!duplicate.ok) throw new Error("Duplicate check failed.");

      if ((await duplicate.json()).length) {
        await db(env, `import_scan_pages?id=eq.${row.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            status: "skipped",
            processed_at: new Date().toISOString()
          })
        });
        skipped++;
        continue;
      }

      const { text: html, type } = await fetchText(page.href);

      if (!type.toLowerCase().includes("text/html")) {
        throw new Error("Page is not HTML.");
      }

      const title = getTitle(html);
      if (!title) throw new Error("Page title not found.");

      const canonical = getCanonical(html, page.href);
      const canonicalURL = validHttpsURL(canonical);

      if (!canonicalURL || canonicalURL.hostname.toLowerCase() !== host) {
        throw new Error("Canonical URL is not eligible.");
      }

      const saved = await db(env, "import_queue", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          source_id: source.id,
          source_url: canonicalURL.href,
          title: title.slice(0, 300),
          description: getDescription(html).slice(0, 3000),
          thumbnail_url: getThumbnail(html, page.href),
          keywords: getKeywords(html),
          status: "pending"
        })
      });

      if (!saved.ok) {
        const detail = await saved.text();
        if (saved.status === 409 || detail.includes("duplicate key")) {
          skipped++;
        } else {
          throw new Error(detail.slice(0, 300));
        }
      } else {
        imported++;
      }

      await db(env, `import_scan_pages?id=eq.${row.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          status: saved.ok ? "completed" : "skipped",
          processed_at: new Date().toISOString(),
          error_message: null
        })
      });

    } catch (e) {
      failed++;

      await db(env, `import_scan_pages?id=eq.${row.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          status: "failed",
          error_message: String(e.message).slice(0, 500)
        })
      });
    }
  }

  const countResponse = await db(env,
    `import_scan_pages?select=id&job_id=eq.${encodeURIComponent(jobId)}&status=eq.completed&limit=1`,
    { headers: { Prefer: "count=exact" } }
  );

  const importedTotal = Number(
    countResponse.headers.get("content-range")?.split("/")[1] || imported
  );

  await updateJob(env, jobId, {
    status: "queued",
    imported_count: importedTotal
  });

  await logActivity(env, source.id, "batch_processed",
    `Job ${jobId}: imported ${imported}, skipped ${skipped}, failed ${failed}.`);

  return msg(env, chat,
    `⚙️ BATCH PROCESSED\n\nJob: ${jobId}\nBatch size: ${rows.length}\nNew metadata: ${imported}\nDuplicates/skipped: ${skipped}\nFailed: ${failed}\n\nRun /process ${jobId} again to continue.`
  );
}

async function showActivity(env, chat) {
  const r = await db(env,
    "import_activity?select=id,event_type,message,created_at&order=created_at.desc&limit=15"
  );

  if (!r.ok) return dbError(env, chat, "Activity", r);

  const rows = await r.json();
  if (!rows.length) return msg(env, chat, "📭 No activity found.");

  return msg(env, chat,
    "📜 RECENT ACTIVITY\n\n" +
    rows.map(x =>
      `#${x.id} | ${x.event_type}\n${x.message || ""}\n${x.created_at || ""}`
    ).join("\n\n")
  );
}

async function list(env, chat, table, fields, title) {
  const r = await db(env,
    `${table}?select=${fields}&order=created_at.desc&limit=15`
  );

  if (!r.ok) return dbError(env, chat, title, r);

  const rows = await r.json();
  if (!rows.length) return msg(env, chat, `📭 No ${title} found.`);

  return msg(env, chat,
    `${title}\n\n` + rows.map((x, i) =>
      `${i + 1}. ${x.title || x.name || x.sitemap_url || x.id}\nID: ${x.id}\nStatus: ${x.status || (x.is_active ? "Active" : "Inactive")}`
    ).join("\n\n")
  );
}

async function showQueue(env, chat) {
  const r = await db(env,
    "import_queue?select=id,title,source_url,status,created_at&status=eq.pending&order=created_at.asc&limit=15"
  );

  if (!r.ok) return dbError(env, chat, "Queue", r);

  const rows = await r.json();
  if (!rows.length) return msg(env, chat, "✅ No pending entries.");

  return msg(env, chat,
    "🛡️ PENDING REVIEW\n\n" +
    rows.map(x =>
      `ID: ${x.id}\nTitle: ${x.title || "Untitled"}\nStatus: ${x.status}\nURL: ${x.source_url}`
    ).join("\n\n") +
    "\n\nUse /approve ID or /reject ID"
  );
}

async function reviewEntry(env, chat, action, args) {
  const id = args[0];

  if (!id || !/^\d+$/.test(id)) {
    return msg(env, chat, `❌ Example: /${action} 12`);
  }

  const note = args.slice(1).join(" ").slice(0, 500);

  const r = await db(env,
    `import_queue?select=id,source_id,title,status&id=eq.${id}&limit=1`
  );

  if (!r.ok) return dbError(env, chat, "Find entry", r);

  const entry = (await r.json())[0];
  if (!entry) return msg(env, chat, "❌ Entry not found.");

  if (entry.status !== "pending") {
    return msg(env, chat, `⚠️ Entry status is already ${entry.status}.`);
  }

  const status = action === "approve" ? "approved" : "rejected";

  const updated = await db(env,
    `import_queue?id=eq.${id}&status=eq.pending`,
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        status,
        review_note: note || null,
        reviewed_at: new Date().toISOString()
      })
    }
  );

  if (!updated.ok) return dbError(env, chat, "Review entry", updated);

  if (!(await updated.json()).length) {
    return msg(env, chat, "⚠️ Entry already reviewed.");
  }

  await logActivity(env, entry.source_id,
    `entry_${status}`, `Queue ID ${id}: ${entry.title || "Untitled"}. ${note}`
  );

  return msg(env, chat,
    `${status === "approved" ? "✅ APPROVED" : "❌ REJECTED"}\n\nID: ${id}\nTitle: ${entry.title || "Untitled"}\n\nPublic publishing: Not performed.`
  );
}

async function stats(env, chat) {
  const tables = [
    "sources", "videos", "categories",
    "import_jobs", "import_queue", "import_activity"
  ];

  let output = "📊 VIRALKANDMMS STATISTICS\n\n";

  for (const table of tables) {
    const r = await db(env, `${table}?select=id&limit=1`,
      { headers: { Prefer: "count=exact" } }
    );

    if (!r.ok) {
      output += `${table}: Error ${r.status}\n`;
      continue;
    }

    output += `${table}: ${r.headers.get("content-range")?.split("/")[1] || "0"}\n`;
  }

  return msg(env, chat, output);
}

async function command(env, chat, text) {
  const [cmd, ...args] = text.trim().split(/\s+/);
  const value = args.join(" ");

  switch (cmd.toLowerCase()) {
    case "/start":
    case "/menu":
      return dashboard(env, chat);

    case "/add":
      return value ? addSource(env, chat, value) :
        msg(env, chat, "Send:\n/add https://your-authorized-domain.com/sitemap.xml");

    case "/scan":
      return value ? scanSitemap(env, chat, value) :
        msg(env, chat, "Send:\n/scan https://your-approved-domain.com/sitemap.xml");

    case "/process":
      return processBatch(env, chat, args[0]);

    case "/sources":
      return list(env, chat, "sources",
        "id,name,sitemap_url,is_active,created_at", "🌐 SOURCES");

    case "/videos":
      return list(env, chat, "videos",
        "id,title,status,created_at", "🎬 VIDEOS");

    case "/jobs":
      return list(env, chat, "import_jobs",
        "id,sitemap_url,status,created_at", "🧾 IMPORT JOBS");

    case "/categories":
      return list(env, chat, "categories",
        "id,name,slug,created_at", "📂 CATEGORIES");

    case "/queue":
      return showQueue(env, chat);

    case "/approve":
      return reviewEntry(env, chat, "approve", args);

    case "/reject":
      return reviewEntry(env, chat, "reject", args);

    case "/activity":
      return showActivity(env, chat);

    case "/stats":
      return stats(env, chat);

    case "/help":
      return msg(env, chat,
        "🤖 VIRALKANDMMS V5\n\n" +
        "/start - Dashboard\n" +
        "/menu - Owner panel\n" +
        "/add URL - Add source\n" +
        "/scan URL - Discover sitemap URLs\n" +
        "/process JOB_UUID - Process next batch\n" +
        "/sources - Sources\n" +
        "/videos - Videos\n" +
        "/jobs - Import jobs\n" +
        "/categories - Categories\n" +
        "/queue - Pending review\n" +
        "/approve ID - Approve entry\n" +
        "/reject ID - Reject entry\n" +
        "/activity - Activity logs\n" +
        "/stats - Analytics\n" +
        "/help - Help"
      );

    default:
      return msg(env, chat, "Unknown command. Use /help.");
  }
}

async function callback(env, query) {
  const chat = query.message.chat.id;

  await telegram(env, "answerCallbackQuery", {
    callback_query_id: query.id
  });

  switch (query.data) {
    case "add":
      return msg(env, chat, "Send /add followed by an authorized sitemap URL.");

    case "sources":
      return list(env, chat, "sources",
        "id,name,sitemap_url,is_active,created_at", "🌐 SOURCES");

    case "videos":
      return list(env, chat, "videos",
        "id,title,status,created_at", "🎬 VIDEOS");

    case "jobs":
      return list(env, chat, "import_jobs",
        "id,sitemap_url,status,created_at", "🧾 IMPORT JOBS");

    case "categories":
      return list(env, chat, "categories",
        "id,name,slug,created_at", "📂 CATEGORIES");

    case "queue":
      return showQueue(env, chat);

    case "activity":
      return showActivity(env, chat);

    case "stats":
      return stats(env, chat);

    case "process":
      return msg(env, chat, "Use /process JOB_UUID to process the next batch.");

    case "help":
      return command(env, chat, "/help");
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // ADMIN PANEL ROUTES
    if (
      request.method === "GET" &&
      (url.pathname === "/admin" ||
       url.pathname === "/admin/" ||
       url.pathname === "/admin.html")
    ) {
      if (!env.ASSETS) {
        return new Response("ASSETS binding missing", { status: 503 });
      }

      const assetURL = new URL("/admin.html", request.url);
      const assetRequest = new Request(assetURL.toString(), {
        method: "GET",
        headers: request.headers
      });

      const assetResponse = await env.ASSETS.fetch(assetRequest);

      if (assetResponse.status === 404) {
        return new Response("admin.html not found in public folder", {
          status: 404
        });
      }

      return assetResponse;
    }

    if (request.method === "GET" && url.pathname === "/" && env.ASSETS) {
  return env.ASSETS.fetch(request);
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ status: "healthy", version: "5.0" });
    }
    
    // PUBLIC VERIFIED VIDEOS API
    if (request.method === "GET" && url.pathname === "/api/videos") {
      const page = Math.min(
        Math.max(Number(url.searchParams.get("page") || 0), 0),
        100
      );

      const limit = 12;
      const from = page * limit;
      const to = from + limit - 1;

      const apiURL = new URL(
        `${env.SUPABASE_URL}/rest/v1/videos`
      );

      apiURL.searchParams.set(
        "select",
        "id,title,description,thumbnail_url,embed_url,category_id,created_at"
      );
      apiURL.searchParams.set("status", "eq.published");
      apiURL.searchParams.set("age_verified", "eq.true");
      apiURL.searchParams.set("consent_verified", "eq.true");
      apiURL.searchParams.set("rights_verified", "eq.true");
      apiURL.searchParams.set("order", "created_at.desc");
      apiURL.searchParams.set("limit", String(limit));
      apiURL.searchParams.set("offset", String(from));

      const result = await fetch(apiURL, {
        headers: {
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
          Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`
        }
      });

      return new Response(await result.text(), {
        status: result.status,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "public, max-age=30"
        }
      });
    }
    
     // PUBLIC STATIC ASSETS
if (request.method === "GET" && env.ASSETS) {
  return env.ASSETS.fetch(request);
}
    if (request.method !== "POST" || url.pathname !== "/telegram") {
      return new Response("Not Found", { status: 404 });
    }

    const required = [
      "TELEGRAM_BOT_TOKEN",
      "TELEGRAM_WEBHOOK_SECRET",
      "OWNER_TELEGRAM_ID",
      "SUPABASE_URL",
      "SUPABASE_SERVICE_ROLE_KEY"
    ];

    const missing = required.filter(key => !env[key]);

    if (missing.length) {
      return Response.json(
        { error: "Missing configuration", missing },
        { status: 500 }
      );
    }

    if (
      request.headers.get("X-Telegram-Bot-Api-Secret-Token") !==
      env.TELEGRAM_WEBHOOK_SECRET
    ) {
      return new Response("Unauthorized", { status: 401 });
    }

    try {
      const update = await request.json();

      if (update.message) {
        const incoming = update.message;

        if (String(incoming.from?.id) !== String(env.OWNER_TELEGRAM_ID)) {
          return Response.json({ ok: true });
        }

        if (incoming.text) {
          await command(env, incoming.chat.id, incoming.text);
        }
      }

      if (update.callback_query) {
        const query = update.callback_query;

        if (String(query.from?.id) === String(env.OWNER_TELEGRAM_ID)) {
          await callback(env, query);
        } else {
          await telegram(env, "answerCallbackQuery", {
            callback_query_id: query.id,
            text: "Unauthorized",
            show_alert: true
          });
        }
      }

      return Response.json({ ok: true });

    } catch (error) {
      console.error("Webhook error:", error);
      return Response.json(
        { ok: false, error: "Webhook processing failed" },
        { status: 500 }
      );
    }
  }
};
