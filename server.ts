import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // API routes FIRST
  app.post("/api/publish", async (req, res) => {
    const { wpUrl, username, password, title, content, status, tags, categories, excerpt } = req.body;
    if (!wpUrl || !username || !password) {
      return res.status(400).json({ error: "Missing WordPress credentials" });
    }

    try {
      const cleanUrl = wpUrl.replace(/\/$/, "");
      const auth = Buffer.from(`${username}:${password}`).toString("base64");
      const headers = {
        "Content-Type": "application/json",
        Authorization: `Basic ${auth}`,
      };

      // Helper to get or create a term (category or tag)
      const getOrCreateTerm = async (taxonomy: "categories" | "tags", name: string) => {
        try {
          // Search for existing term
          const searchRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${taxonomy}?search=${encodeURIComponent(name)}`, { headers });
          const existingTerms: any[] = await searchRes.json();
          
          const exactMatch = Array.isArray(existingTerms) && existingTerms.find(t => t.name.toLowerCase() === name.toLowerCase());
          if (exactMatch) return exactMatch.id;

          // Create new term if not found
          const createRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${taxonomy}`, {
            method: "POST",
            headers,
            body: JSON.stringify({ name }),
          });
          const newTerm = await createRes.json();
          if (createRes.ok) return newTerm.id;
          
          // If creation fails (e.g. already exists but search missed it), try searching again or just return null
          return null;
        } catch (e) {
          console.error(`Error handling term ${name} in ${taxonomy}:`, e);
          return null;
        }
      };

      // Map category and tag names to IDs
      const categoryIds = categories ? (await Promise.all(categories.map((c: string) => getOrCreateTerm("categories", c)))).filter(id => id !== null) : [];
      const tagIds = tags ? (await Promise.all(tags.map((t: string) => getOrCreateTerm("tags", t)))).filter(id => id !== null) : [];

      const wpRes = await fetch(`${cleanUrl}/wp-json/wp/v2/posts`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          title,
          content,
          excerpt,
          status: status || "draft",
          categories: categoryIds,
          tags: tagIds,
        }),
      });

      const data = await wpRes.json();
      if (!wpRes.ok) {
        throw new Error(data.message || "Failed to publish to WordPress");
      }

      res.json({ success: true, postUrl: data.link });
    } catch (error: any) {
      console.error("WP Publish Error:", error);
      res.status(500).json({ error: error.message || "Internal server error" });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
