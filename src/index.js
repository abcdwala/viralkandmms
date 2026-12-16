
const TG = "https://api.telegram.org";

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
  [{ text: "❓ Help", callback_data: "help" }]
];

async function dashboard(env, chat) {
  return msg(env, chat,
    "👑 VIRALKANDMMS OWNER PANEL\n\nWelcome! Select a feature:",
    menu
  );
}

async function dbError(env, chat, title, response) {
  const details = await response.text();
  return msg(env, chat,
    `❌ DATABASE ERROR\n\nFeature: ${title}\nHTTP: ${response.status}\n\n${details.slice(0, 1400)}`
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

async function addSource(env, chat, raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return msg(env, chat, "❌ Invalid sitemap URL.");
  }

  if (
    url.protocol !== "https:" ||
    url.hostname === "viralmms.com" ||
    url.hostname.endsWith(".viralmms.com")
  ) {
    return msg(env, chat, "⛔ This source is not eligible.");
  }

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

  await logActivity(env, null, "source_added", url.href);

  return msg(env, chat,
    "✅ SOURCE SAVED\n\nStatus: Pending verification\nImport: Disabled"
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

function getThumbnail(html) {
  return getMeta(html, "og:image") || getMeta(html, "twitter:image");
}

async function saveJob(env, sourceId, sitemap, status, discovered, imported, error = null) {
  return db(env, "import_jobs", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({
      source_id: sourceId,
      sitemap_url: sitemap,
      status,
      discovered_count: discovered,
      imported_count: imported,
      error_message: error
    })
  });
}

async function scanSitemap(env, chat, sitemapURL) {
  let sitemap;
  try {
    sitemap = new URL(sitemapURL);
  } catch {
    return msg(env, chat, "❌ Invalid sitemap URL.");
  }

  if (sitemap.protocol !== "https:") {
    return msg(env, chat, "❌ HTTPS required.");
  }

  const sr = await db(env,
    `sources?select=id,name,website_url,is_active,rights_verified,sitemap_url&sitemap_url=eq.${encodeURIComponent(sitemap.href)}&limit=1`
  );

  if (!sr.ok) return dbError(env, chat, "Source verification", sr);

  const sources = await sr.json();
  const source = sources[0];

  if (!source) return msg(env, chat, "❌ Source not found. Use /add first.");

  if (!source.is_active || !source.rights_verified) {
    return msg(env, chat,
      "⛔ Source not approved.\nVerify ownership and distribution rights first."
    );
  }

  let discovered = 0;
  let imported = 0;

  try {
    const host = new URL(source.website_url).hostname.toLowerCase();

    if (sitemap.hostname.toLowerCase() !== host) {
      throw new Error("Sitemap must belong to the approved source.");
    }

    const response = await fetch(sitemap.href, {
      headers: { "User-Agent": "Viralkandmms-Authorized-Importer/1.0" },
      redirect: "error"
    });

    if (!response.ok) throw new Error(`Sitemap HTTP ${response.status}`);

    const xml = await response.text();

    if (/<sitemapindex[\s>]/i.test(xml)) {
      throw new Error("Submit an approved child sitemap.");
    }

    const pages = [...xml.matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi)]
      .map(x => decodeXML(x[1]))
      .filter(Boolean)
      .slice(0, 25);

    discovered = pages.length;

    for (const raw of pages) {
      let page;
      try {
        page = new URL(raw);
      } catch {
        continue;
      }

      if (
        page.protocol !== "https:" ||
        page.hostname.toLowerCase() !== host
      ) continue;

      const duplicate = await db(env,
        `import_queue?select=id&source_url=eq.${encodeURIComponent(page.href)}&limit=1`
      );

      if (!duplicate.ok) continue;
      if ((await duplicate.json()).length) continue;

      try {
        const pr = await fetch(page.href, {
          headers: { "User-Agent": "Viralkandmms-Authorized-Importer/1.0" },
          redirect: "error"
        });

        if (!pr.ok) continue;
        if (!(pr.headers.get("content-type") || "").includes("text/html")) continue;

        const html = await pr.text();
        const title = getTitle(html);
        if (!title) continue;

        const saved = await db(env, "import_queue", {
          method: "POST",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({
            source_id: source.id,
            source_url: page.href,
            title: title.slice(0, 300),
            description: getDescription(html).slice(0, 3000),
            thumbnail_url: getThumbnail(html) || null,
            keywords: "",
            status: "pending"
          })
        });

        if (saved.ok) imported++;
      } catch {
        // Skip inaccessible pages.
      }
    }

    const jr = await saveJob(
      env, source.id, sitemap.href, "completed", discovered, imported
    );

    if (!jr.ok) return dbError(env, chat, "Import job", jr);

    await logActivity(env, source.id, "scan_completed",
      `Discovered ${discovered}; added ${imported} pending records.`
    );

    return msg(env, chat,
      `✅ SCAN COMPLETED\n\nDiscovered: ${discovered}\nAdded to queue: ${imported}\n\nPublishing: Disabled`
    );

  } catch (e) {
    await saveJob(env, source.id, sitemap.href,
      "failed", discovered, imported, String(e.message));

    await logActivity(env, source.id, "scan_failed", String(e.message));

    return msg(env, chat, `❌ SCAN FAILED\n\n${e.message.slice(0, 900)}`);
  }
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

  const rows = await r.json();
  const entry = rows[0];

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

  const changed = await updated.json();
  if (!changed.length) return msg(env, chat, "⚠️ Entry already reviewed.");

  const log = await logActivity(env, entry.source_id,
    `entry_${status}`, `Queue ID ${id}: ${entry.title || "Untitled"}. ${note}`
  );

  if (!log.ok) return dbError(env, chat, "Activity log", log);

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
        "🤖 VIRALKANDMMS V4.1\n\n" +
        "/start - Dashboard\n" +
        "/menu - Owner panel\n" +
        "/add - Add source\n" +
        "/scan - Scan approved sitemap\n" +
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

    case "help":
      return command(env, chat, "/help");
  }
}

// CLOUDFLARE WORKER

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // ADMIN PANEL ROUTES - MUST BE BEFORE TELEGRAM CHECK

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

    if (request.method === "GET" && url.pathname === "/") {
      return Response.json({
        status: "online",
        project: "Viralkandmms.in",
        version: "4.2"
      });
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ status: "healthy" });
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
