
const TG = "https://api.telegram.org";

const API = {
  async call(env, method, body) {
    const r = await fetch(`${TG}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    return r.json();
  }
};

async function db(env, path, options = {}) {
  return fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      ...options.headers
    }
  });
}

async function say(env, chat, text, keyboard) {
  return API.call(env, "sendMessage", {
    chat_id: chat,
    text,
    reply_markup: keyboard ? { inline_keyboard: keyboard } : undefined
  });
}

function menu() {
  return [
    [{ text: "📥 Add Source", callback_data: "add" },
     { text: "🌐 Sources", callback_data: "sources" }],
    [{ text: "🎬 Videos", callback_data: "videos" },
     { text: "📊 Analytics", callback_data: "stats" }],
    [{ text: "📂 Categories", callback_data: "categories" },
     { text: "🔍 SEO Status", callback_data: "seo" }],
    [{ text: "⚙️ Website Status", callback_data: "website" },
     { text: "❓ Help", callback_data: "help" }]
  ];
}

async function dashboard(env, chat) {
  await say(env, chat,
    "👑 VIRALKANDMMS OWNER PANEL\n\nChoose an option below:",
    menu()
  );
}

async function handleCommand(env, chat, text) {
  const command = text.split(" ")[0].toLowerCase();

  if (command === "/start" || command === "/menu") {
    return dashboard(env, chat);
  }

  if (command === "/help") {
    return say(env, chat,
      "OWNER COMMANDS\n\n" +
      "/start - Dashboard\n" +
      "/add URL - Add source for verification\n" +
      "/sources - List sources\n" +
      "/videos - List published videos\n" +
      "/stats - Website statistics\n" +
      "/categories - List categories\n" +
      "/status - Worker status\n" +
      "/cancel - Cancel current action"
    );
  }

  if (command === "/cancel") {
    return say(env, chat, "Action cancelled.");
  }

  if (command === "/status") {
    return say(env, chat, "🟢 VIRALKANDMMS BOT ONLINE\nCloudflare Worker active.");
  }

  if (command === "/add") {
    const sitemap = text.slice(4).trim();

    if (!sitemap) {
      return say(env, chat,
        "Send a source sitemap like this:\n/add https://example.com/sitemap.xml\n\nOnly add sources you are authorized to use."
      );
    }

    try {
      const u = new URL(sitemap);
      if (u.protocol !== "https:") throw new Error("HTTPS required");

      const result = await db(env, "sources", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          name: u.hostname,
          website_url: u.origin,
          sitemap_url: sitemap,
          is_active: false,
          rights_verified: false
        })
      });

      if (!result.ok) throw new Error("Database error");

      return say(env, chat,
        "✅ Source saved.\n\nStatus: Pending authorization verification\nAutomatic publishing: Disabled"
      );
    } catch {
      return say(env, chat,
        "❌ Could not save source. Check the HTTPS URL or duplicate entry."
      );
    }
  }

  if (command === "/sources") return showSources(env, chat);
  if (command === "/videos") return showVideos(env, chat);
  if (command === "/stats") return showStats(env, chat);
  if (command === "/categories") return showCategories(env, chat);

  return say(env, chat, "Unknown command. Send /help.");
}

async function showSources(env, chat) {
  const r = await db(env,
    "sources?select=id,name,is_active,rights_verified&order=created_at.desc&limit=15"
  );

  if (!r.ok) return say(env, chat, "Could not load sources.");

  const rows = await r.json();
  if (!rows.length) return say(env, chat, "No sources added yet.");

  const buttons = rows.map(s => [{
    text: `${s.is_active ? "🟢" : "🟡"} ${s.name}`,
    callback_data: `source:${s.id}`
  }]);

  return say(env, chat,
    `🌐 SOURCES (${rows.length})\n\n🟢 Active · 🟡 Inactive`,
    buttons
  );
}

async function showVideos(env, chat) {
  const r = await db(env,
    "videos?select=id,title,status,created_at&order=created_at.desc&limit=10"
  );

  if (!r.ok) return say(env, chat, "Could not load videos.");

  const rows = await r.json();
  if (!rows.length) return say(env, chat, "No video records found.");

  const lines = rows.map((v, i) =>
    `${i + 1}. ${v.title}\nStatus: ${v.status}\nID: ${v.id}`
  );

  return say(env, chat, "🎬 CONTENT MANAGER\n\n" + lines.join("\n\n"));
}

async function showStats(env, chat) {
  const tables = ["sources", "videos", "categories", "import_jobs"];
  const counts = {};

  for (const table of tables) {
    const r = await db(env, `${table}?select=id&limit=1000`, {
      headers: { Prefer: "count=exact" }
    });
    const range = r.headers.get("content-range");
    counts[table] = range?.split("/")[1] || "Unavailable";
  }

  return say(env, chat,
    "📊 VIRALKANDMMS ANALYTICS\n\n" +
    `Sources: ${counts.sources}\n` +
    `Video records: ${counts.videos}\n` +
    `Categories: ${counts.categories}\n` +
    `Import jobs: ${counts.import_jobs}`
  );
}

async function showCategories(env, chat) {
  const r = await db(env,
    "categories?select=id,name,slug&order=name.asc&limit=50"
  );

  if (!r.ok) return say(env, chat, "Could not load categories.");

  const rows = await r.json();
  return say(env, chat,
    "📂 CATEGORIES\n\n" +
    (rows.map((x, i) => `${i + 1}. ${x.name} (${x.slug})`).join("\n") ||
      "No categories created.")
  );
}

async function callback(env, query) {
  const chat = query.message?.chat?.id;
  const data = query.data || "";

  await API.call(env, "answerCallbackQuery", {
    callback_query_id: query.id
  });

  if (!chat) return;

  if (data === "add") {
    return say(env, chat,
      "📥 ADD SOURCE\n\nSend:\n/add https://example.com/sitemap.xml"
    );
  }

  if (data === "sources") return showSources(env, chat);
  if (data === "videos") return showVideos(env, chat);
  if (data === "stats") return showStats(env, chat);
  if (data === "categories") return showCategories(env, chat);

  if (data === "seo") {
    return say(env, chat,
      "🔍 SEO STATUS\n\nDynamic sitemap and Search Console integration: Next development phase."
    );
  }

  if (data === "website") {
    return say(env, chat,
      "🌐 WEBSITE STATUS\n\nViralkandmms.in\nBackend: Cloudflare Worker\nDatabase: Supabase"
    );
  }

  if (data === "help") {
    return say(env, chat, "Use /help to view all commands.");
  }

  if (data.startsWith("source:")) {
    const id = data.slice(7);
    if (!/^[0-9a-f-]{36}$/i.test(id)) return;

    const r = await db(env,
      `sources?id=eq.${id}&select=id,name,is_active,rights_verified`
    );

    if (!r.ok) return say(env, chat, "Could not load source.");

    const rows = await r.json();
    if (!rows.length) return say(env, chat, "Source not found.");

    const s = rows[0];
    return say(env, chat,
      `SOURCE: ${s.name}\nActive: ${s.is_active}\nRights verified: ${s.rights_verified}\n\nActivation requires separate rights verification.`
    );
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/" && request.method === "GET") {
      return Response.json({
        status: "online",
        project: "Viralkandmms.in"
      });
    }

    if (url.pathname === "/health") {
      return Response.json({ status: "healthy" });
    }

    if (url.pathname !== "/telegram" || request.method !== "POST") {
      return new Response("Not Found", { status: 404 });
    }

    if (
      request.headers.get("X-Telegram-Bot-Api-Secret-Token") !==
      env.TELEGRAM_WEBHOOK_SECRET
    ) {
      return new Response("Unauthorized", { status: 401 });
    }

    if (!env.TELEGRAM_BOT_TOKEN || !env.SUPABASE_URL ||
        !env.SUPABASE_SERVICE_ROLE_KEY || !env.OWNER_TELEGRAM_ID) {
      return new Response("Configuration missing", { status: 500 });
    }

    const update = await request.json();

    if (update.message) {
      const m = update.message;

      if (String(m.from?.id) !== String(env.OWNER_TELEGRAM_ID)) {
        return Response.json({ ok: true });
      }

      if (m.text) {
        await handleCommand(env, m.chat.id, m.text.trim());
      }
    }

    if (update.callback_query) {
      const q = update.callback_query;

      if (String(q.from?.id) === String(env.OWNER_TELEGRAM_ID)) {
        await callback(env, q);
      } else {
        await API.call(env, "answerCallbackQuery", {
          callback_query_id: q.id,
          text: "Not authorized",
          show_alert: true
        });
      }
    }

    return Response.json({ ok: true });
  }
};
