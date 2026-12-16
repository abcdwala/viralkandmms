
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return Response.json({
        status: "online",
        project: "Viralkandmms.in",
        service: "Telegram Importer API"
      });
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ status: "healthy" });
    }

    return new Response("Not Found", { status: 404 });
  }
};
