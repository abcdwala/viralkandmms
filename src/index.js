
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
  return response.json();
}

async function database(env, path, options = {}) {
  return fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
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

async function addSource(env, chat, raw) {
  let url;

  try {
    url = new URL(raw);
  } catch {
    return message(env, chat, "Invalid sitemap URL.");
  }

  if (url.protocol !== "https:" ||
      url.hostname === "viralmms.com" ||
      url.hostname.endsWith(".viralmms.com")) {
    return message(env, chat,
      "Only authorized HTTPS sources can be added. This source is not eligible for automatic import.");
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
    return message(env, chat, "Could not save source. Check for duplicate URL.");
  }

  return message(env, chat,
    "✅ Source saved.\nStatus: Pending rights verification.\nPublishing disabled."
  );
}

async function list(env, chat, table, fields, title) {
  const result = await database(
    env,
    `${table}?select=${fields}&order=created_at.desc&limit=15`
  );

  if (!result.ok) {
    return message(env, chat, `Unable to load ${title}.`);
  }

  const rows = await result.json();

  if (!rows.length) {
    return message(env, chat, `No ${title} found.`);
  }

  const output = rows.map((x, i) =>
    `${i + 1}. ${x.title || x.name || x.sitemap_url || x.id}\n${x.status || ""}`
  );

  return message(env, chat, `${title}\n\n${output.join("\n\n")}`);
}

async function stats(env, chat) {
  const tables = ["sources", "videos", "categories", "import_jobs"];
  let output = "📊 VIRALKANDMMS STATISTICS\n\n";

  for (const table of tables) {
    const r = await database(env, `${table}?select=id&limit=1`, {
      headers: { Prefer: "count=exact" }
    });

    const count = r.headers.get("content-range")?.split("/")[1] || "0";
    output += `${table}: ${r.ok ? count : "Unavailable"}\n`;
  }

  return message(env, chat, output);
}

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
        : message(env, chat, "Send:\n/add https://your-authorized-domain.com/sitemap.xml");

    case "/sources":
      return list(env, chat, "sources",
        "id,name,sitemap_url,is_active,created_at", "🌐 SOURCES");

    case "/videos":
      return list(env, chat, "videos",
        "id,title,status,created_at", "🎬 CONTENT");

    case "/jobs":
      return list(env, chat, "import_jobs",
        "id,sitemap_url,status,created_at", "🧾 IMPORT JOBS");

    case "/categories":
      return list(env, chat, "categories",
        "id,name,slug,created_at", "📂 CATEGORIES");

    case "/stats":
      return stats(env, chat);

    case "/help":
      return message(env, chat,
        "/start - Dashboard\n/add - Add source\n/sources - Sources\n/videos - Videos\n/jobs - Import jobs\n/categories - Categories\n/stats - Analytics");

    default:
      return message(env, chat, "Unknown command. Use /help.");
  }
}

async function callback(env, query) {
  const chat = query.message.chat.id;
  const action = query.data;

  await telegram(env, "answerCallbackQuery", {
    callback_query_id: query.id
  });

  switch (action) {
    case "add":
      return message(env, chat, "Send /add followed by an authorized sitemap URL.");

    case "sources":
      return list(env, chat, "sources",
        "id,name,sitemap_url,is_active,created_at", "🌐 SOURCES");

    case "videos":
      return list(env, chat, "videos",
        "id,title,status,created_at", "🎬 VIDEOS");

    case "stats":
      return stats(env, chat);

    case "categories":
      return list(env, chat, "categories",
        "id,name,slug,created_at", "📂 CATEGORIES");

    case "jobs":
      return list(env, chat, "import_jobs",
        "id,sitemap_url,status,created_at", "🧾 IMPORT JOBS");

    case "queue":
      return list(env, chat, "videos",
        "id,title,status,created_at",
        "🛡️ PENDING VERIFICATION");

    case "help":
      return message(env, chat, "Use /help to see available commands.");
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return Response.json({
        status: "online",
        project: "Viralkandmms.in",
        version: "2.0"
      });
    }

    if (url.pathname === "/health") {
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
      return Response.json({ error: "Missing configuration", missing }, { status: 500 });
    }

    if (
      request.headers.get("X-Telegram-Bot-Api-Secret-Token") !==
      env.TELEGRAM_WEBHOOK_SECRET
    ) {
      return new Response("Unauthorized", { status: 401 });
    }

    const update = await request.json();

    if (update.message) {
      const m = update.message;

      if (String(m.from?.id) !== String(env.OWNER_TELEGRAM_ID)) {
        return Response.json({ ok: true });
      }

      if (m.text) {
        await command(env, m.chat.id, m.text);
      }
    }

    if (update.callback_query) {
      const q = update.callback_query;

      if (String(q.from?.id) === String(env.OWNER_TELEGRAM_ID)) {
        await callback(env, q);
      } else {
        await telegram(env, "answerCallbackQuery", {
          callback_query_id: q.id,
          text: "Unauthorized",
          show_alert: true
        });
      }
    }

    return Response.json({ ok: true });
  }
};
