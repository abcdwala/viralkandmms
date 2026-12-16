
const TG = "https://api.telegram.org";

async function telegram(env, method, data) {
  const response = await fetch(
    `${TG}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    }
  );

  const result = await response.json();

  if (!result.ok) {
    throw new Error(result.description || "Telegram API error");
  }

  return result;
}

async function database(env, path, options = {}) {
  const base = env.SUPABASE_URL.replace(/\/+$/, "");

  return fetch(`${base}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
}

async function message(env, chat, text, keyboard) {
  return telegram(env, "sendMessage", {
    chat_id: chat,
    text,
    disable_web_page_preview: true,
    ...(keyboard ? {
      reply_markup: { inline_keyboard: keyboard }
    } : {})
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
    { text: "❓ Help", callback_data: "help" }
  ]
];

async function dashboard(env, chat) {
  return message(
    env,
    chat,
    "👑 VIRALKANDMMS OWNER PANEL\n\nWelcome! Select a feature:",
    menu
  );
}

// ------------------------------
// ADD SOURCE
// ------------------------------

async function addSource(env, chat, raw) {
  let url;

  try {
    url = new URL(raw);
  } catch {
    return message(env, chat, "❌ Invalid sitemap URL.");
  }

  if (
    url.protocol !== "https:" ||
    url.hostname === "viralmms.com" ||
    url.hostname.endsWith(".viralmms.com")
  ) {
    return message(
      env,
      chat,
      "⛔ Only eligible, authorized HTTPS sources can be added."
    );
  }

  const result = await database(env, "sources", {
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

  if (!result.ok) {
    const error = await result.text();

    return message(
      env,
      chat,
      `❌ Could not save source.\n${error.slice(0, 300)}`
    );
  }

  return message(
    env,
    chat,
    "✅ SOURCE SAVED\n\nStatus: Pending verification\nAutomatic import: Disabled\n\nVerify ownership, adult status, consent and distribution rights before activating this source."
  );
}

// ------------------------------
// XML AND METADATA HELPERS
// ------------------------------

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
  return decodeXML(String(value))
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getMeta(html, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const patterns = [
    new RegExp(
      `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["']`,
      "i"
    ),
    new RegExp(
      `<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escaped}["']`,
      "i"
    )
  ];

  for (const pattern of patterns) {
    const match = html.match(pattern);

    if (match) {
      return cleanText(match[1]);
    }
  }

  return "";
}

function getTitle(html) {
  return (
    getMeta(html, "og:title") ||
    getMeta(html, "twitter:title") ||
    cleanText(
      (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || ""
    )
  );
}

function getDescription(html) {
  return (
    getMeta(html, "og:description") ||
    getMeta(html, "description") ||
    getMeta(html, "twitter:description")
  );
}

function getThumbnail(html) {
  return (
    getMeta(html, "og:image") ||
    getMeta(html, "twitter:image")
  );
}

// ------------------------------
// IMPORT JOB RECORD
// ------------------------------

async function saveJob(
  env,
  sourceId,
  sitemapURL,
  status,
  discovered,
  imported,
  errorMessage = null
) {
  return database(env, "import_jobs", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({
      source_id: sourceId,
      sitemap_url: sitemapURL,
      status,
      discovered_count: discovered,
      imported_count: imported,
      error_message: errorMessage
    })
  });
}

// ------------------------------
// SITEMAP IMPORTER
// ------------------------------

async function scanSitemap(env, chat, sitemapURL) {
  let sitemap;

  try {
    sitemap = new URL(sitemapURL);
  } catch {
    return message(env, chat, "❌ Invalid sitemap URL.");
  }

  if (sitemap.protocol !== "https:") {
    return message(env, chat, "❌ HTTPS sitemap required.");
  }

  const sourceResponse = await database(
    env,
    `sources?select=id,name,sitemap_url,website_url,is_active,rights_verified&sitemap_url=eq.${encodeURIComponent(sitemap.href)}&limit=1`
  );

  if (!sourceResponse.ok) {
    return message(env, chat, "❌ Could not verify source in database.");
  }

  const sources = await sourceResponse.json();
  const source = sources[0];

  if (!source) {
    return message(
      env,
      chat,
      "❌ Source not found.\nFirst add it using /add."
    );
  }

  if (!source.is_active || !source.rights_verified) {
    return message(
      env,
      chat,
      "⛔ SOURCE NOT APPROVED\n\nActivate the source and verify its distribution rights in Supabase first."
    );
  }

  let discovered = 0;
  let imported = 0;

  try {
    const sourceURL = new URL(source.website_url);
    const sourceHost = sourceURL.hostname.toLowerCase();

    if (
      sitemap.hostname.toLowerCase() !== sourceHost ||
      sitemap.protocol !== "https:"
    ) {
      throw new Error("Sitemap must belong to the approved source domain.");
    }

    const sitemapResponse = await fetch(sitemap.href, {
      headers: {
        "User-Agent": "Viralkandmms-Authorized-Importer/1.0"
      },
      redirect: "error"
    });

    if (!sitemapResponse.ok) {
      throw new Error(`Sitemap HTTP ${sitemapResponse.status}`);
    }

    const xml = await sitemapResponse.text();

    if (/<sitemapindex[\s>]/i.test(xml)) {
      throw new Error(
        "Sitemap index detected. Submit an approved child sitemap instead."
      );
    }

    const pageURLs = [
      ...xml.matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi)
    ]
      .map(match => decodeXML(match[1]))
      .filter(Boolean)
      .slice(0, 25);

    discovered = pageURLs.length;

    for (const rawURL of pageURLs) {
      let pageURL;

      try {
        pageURL = new URL(rawURL);
      } catch {
        continue;
      }

      if (
        pageURL.protocol !== "https:" ||
        pageURL.hostname.toLowerCase() !== sourceHost
      ) {
        continue;
      }

      // Check duplicate URL.
      const existingResponse = await database(
        env,
        `videos?select=id&source_url=eq.${encodeURIComponent(pageURL.href)}&limit=1`
      );

      if (!existingResponse.ok) continue;

      const existing = await existingResponse.json();

      if (existing.length > 0) continue;

      try {
        const pageResponse = await fetch(pageURL.href, {
          headers: {
            "User-Agent": "Viralkandmms-Authorized-Importer/1.0"
          },
          redirect: "error"
        });

        if (!pageResponse.ok) continue;

        const contentType = pageResponse.headers.get("content-type") || "";

        if (!contentType.includes("text/html")) continue;

        const html = await pageResponse.text();

        const title = getTitle(html);
        const description = getDescription(html);
        const thumbnail = getThumbnail(html);

        if (!title) continue;

        // Metadata only. No video files or playback links are downloaded.
        // All imported records remain pending for manual review.

        const saved = await database(env, "videos", {
          method: "POST",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({
            source_id: source.id,
            title: title.slice(0, 300),
            description: description.slice(0, 3000),
            source_url: pageURL.href,
            thumbnail_url: thumbnail || null,
            status: "pending",
            age_verified: false,
            consent_verified: false,
            rights_verified: false
          })
        });

        if (saved.ok) {
          imported++;
        }
      } catch {
        // Skip individual pages that fail.
      }
    }

    await saveJob(
      env,
      source.id,
      sitemap.href,
      "completed",
      discovered,
      imported
    );

    return message(
      env,
      chat,
      "✅ SCAN COMPLETED\n\n" +
      `Discovered URLs: ${discovered}\n` +
      `Saved as pending: ${imported}\n\n` +
      "Publishing: Disabled\n" +
      "Manual verification required."
    );

  } catch (error) {
    await saveJob(
      env,
      source.id,
      sitemap.href,
      "failed",
      discovered,
      imported,
      String(error.message).slice(0, 500)
    );

    return message(
      env,
      chat,
      `❌ SCAN FAILED\n\n${String(error.message).slice(0, 500)}`
    );
  }
}

// ------------------------------
// LIST DATA
// ------------------------------

async function list(env, chat, table, fields, title) {
  const result = await database(
    env,
    `${table}?select=${fields}&order=created_at.desc&limit=15`
  );

  if (!result.ok) {
    return message(env, chat, `❌ Unable to load ${title}.`);
  }

  const rows = await result.json();

  if (!rows.length) {
    return message(env, chat, `No ${title} found.`);
  }

  const output = rows.map((item, index) =>
    `${index + 1}. ${item.title || item.name || item.sitemap_url || item.id}\nStatus: ${item.status || (item.is_active ? "Active" : "Inactive")}`
  );

  return message(
    env,
    chat,
    `${title}\n\n${output.join("\n\n")}`
  );
}

// ------------------------------
// ANALYTICS
// ------------------------------

async function stats(env, chat) {
  const tables = [
    "sources",
    "videos",
    "categories",
    "import_jobs"
  ];

  let output = "📊 VIRALKANDMMS STATISTICS\n\n";

  for (const table of tables) {
    const result = await database(
      env,
      `${table}?select=id&limit=1`,
      {
        headers: { Prefer: "count=exact" }
      }
    );

    const count =
      result.headers.get("content-range")?.split("/")[1] || "0";

    output += `${table}: ${result.ok ? count : "Unavailable"}\n`;
  }

  return message(env, chat, output);
}

// ------------------------------
// COMMAND HANDLER
// ------------------------------

async function command(env, chat, text) {
  const [cmd, ...args] = text.trim().split(/\s+/);
  const value = args.join(" ");

  switch (cmd.toLowerCase()) {
    case "/start":
    case "/menu":
      return dashboard(env, chat);

    case "/add":
      return value
        ? addSource(env, chat, value)
        : message(
            env,
            chat,
            "Send:\n/add https://your-authorized-domain.com/sitemap.xml"
          );

    case "/scan":
      return value
        ? scanSitemap(env, chat, value)
        : message(
            env,
            chat,
            "Send:\n/scan https://your-approved-domain.com/sitemap.xml"
          );

    case "/sources":
      return list(
        env,
        chat,
        "sources",
        "id,name,sitemap_url,is_active,created_at",
        "🌐 SOURCES"
      );

    case "/videos":
      return list(
        env,
        chat,
        "videos",
        "id,title,status,created_at",
        "🎬 CONTENT"
      );

    case "/jobs":
      return list(
        env,
        chat,
        "import_jobs",
        "id,sitemap_url,status,created_at",
        "🧾 IMPORT JOBS"
      );

    case "/categories":
      return list(
        env,
        chat,
        "categories",
        "id,name,slug,created_at",
        "📂 CATEGORIES"
      );

    case "/stats":
      return stats(env, chat);

    case "/help":
      return message(
        env,
        chat,
        "🤖 VIRALKANDMMS BOT COMMANDS\n\n" +
        "/start - Dashboard\n" +
        "/menu - Owner panel\n" +
        "/add - Add authorized source\n" +
        "/scan - Scan approved sitemap\n" +
        "/sources - View sources\n" +
        "/videos - View content\n" +
        "/jobs - Import jobs\n" +
        "/categories - View categories\n" +
        "/stats - Analytics\n" +
        "/help - Help"
      );

    default:
      return message(
        env,
        chat,
        "Unknown command.\nUse /help."
      );
  }
}

// ------------------------------
// BUTTON HANDLER
// ------------------------------

async function callback(env, query) {
  const chat = query.message.chat.id;
  const action = query.data;

  await telegram(env, "answerCallbackQuery", {
    callback_query_id: query.id
  });

  switch (action) {
    case "add":
      return message(
        env,
        chat,
        "Send /add followed by an authorized sitemap URL."
      );

    case "sources":
      return list(
        env,
        chat,
        "sources",
        "id,name,sitemap_url,is_active,created_at",
        "🌐 SOURCES"
      );

    case "videos":
      return list(
        env,
        chat,
        "videos",
        "id,title,status,created_at",
        "🎬 VIDEOS"
      );

    case "stats":
      return stats(env, chat);

    case "categories":
      return list(
        env,
        chat,
        "categories",
        "id,name,slug,created_at",
        "📂 CATEGORIES"
      );

    case "jobs":
      return list(
        env,
        chat,
        "import_jobs",
        "id,sitemap_url,status,created_at",
        "🧾 IMPORT JOBS"
      );

    case "queue":
      return list(
        env,
        chat,
        "videos",
        "id,title,status,created_at",
        "🛡️ VERIFICATION QUEUE"
      );

    case "help":
      return message(
        env,
        chat,
        "Use /help to see all available commands."
      );
  }
}

// ------------------------------
// CLOUDFLARE WORKER
// ------------------------------

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return Response.json({
        status: "online",
        project: "Viralkandmms.in",
        version: "3.0"
      });
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({
        status: "healthy",
        project: "Viralkandmms.in"
      });
    }

    if (
      request.method !== "POST" ||
      url.pathname !== "/telegram"
    ) {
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
        {
          error: "Missing configuration",
          missing
        },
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

        if (
          String(incoming.from?.id) !==
          String(env.OWNER_TELEGRAM_ID)
        ) {
          return Response.json({ ok: true });
        }

        if (incoming.text) {
          await command(
            env,
            incoming.chat.id,
            incoming.text
          );
        }
      }

      if (update.callback_query) {
        const query = update.callback_query;

        if (
          String(query.from?.id) ===
          String(env.OWNER_TELEGRAM_ID)
        ) {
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
