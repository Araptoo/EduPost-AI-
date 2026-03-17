import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));

  // API routes FIRST
  app.post("/api/publish", async (req, res) => {
    const { wpUrl, username, password, title, content, status, tags, categories, excerpt, wpPostId, featuredImageUrl } = req.body;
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

      // Helper to upload media
      const uploadMedia = async (imageUrl: string, postTitle?: string) => {
        try {
          console.log("Attempting to upload media:", imageUrl.substring(0, 100) + "...");
          let buffer: Buffer;
          let fileName = "featured-image.png";
          let mimeType = "image/png";

          if (imageUrl.startsWith("data:")) {
            const matches = imageUrl.match(/^data:([^;]+);base64,(.+)$/);
            if (!matches) throw new Error("Invalid data URL");
            mimeType = matches[1];
            buffer = Buffer.from(matches[2], "base64");
            const extension = mimeType.split("/")[1] || "png";
            fileName = `featured-image-${Date.now()}.${extension}`;
          } else {
            const response = await fetch(imageUrl, {
              headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36"
              }
            });
            if (!response.ok) throw new Error(`Failed to fetch image: ${response.statusText}`);
            const arrayBuffer = await response.arrayBuffer();
            buffer = Buffer.from(arrayBuffer);
            mimeType = response.headers.get("Content-Type") || "image/png";
            fileName = imageUrl.split("/").pop()?.split("?")[0] || `featured-image-${Date.now()}.png`;
            if (!fileName.includes(".")) {
              const extension = mimeType.split("/")[1] || "png";
              fileName += `.${extension}`;
            }
          }
          
          console.log(`Uploading to WP: ${fileName} (${mimeType}, ${buffer.length} bytes)`);
          const uploadRes = await fetch(`${cleanUrl}/wp-json/wp/v2/media`, {
            method: "POST",
            headers: {
              "Authorization": `Basic ${auth}`,
              "Content-Disposition": `attachment; filename=${fileName}`,
              "Content-Type": mimeType,
            },
            body: buffer,
          });
          
          const mediaData = await uploadRes.json();
          if (uploadRes.ok) {
            console.log("Media uploaded successfully, ID:", mediaData.id);
            
            // Optional: Update media title and alt text
            if (postTitle) {
              await fetch(`${cleanUrl}/wp-json/wp/v2/media/${mediaData.id}`, {
                method: "POST",
                headers,
                body: JSON.stringify({
                  title: postTitle,
                  alt_text: postTitle,
                  description: `Featured image for: ${postTitle}`
                }),
              }).catch(e => console.error("Error updating media metadata:", e));
            }
            
            return mediaData.id;
          }
          console.error("WP Media Upload Failed:", mediaData);
          return null;
        } catch (e) {
          console.error("Error uploading media to WP:", e);
          return null;
        }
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
          
          return null;
        } catch (e) {
          console.error(`Error handling term ${name} in ${taxonomy}:`, e);
          return null;
        }
      };

      // Map category and tag names to IDs
      const categoryIds = categories ? (await Promise.all(categories.map((c: string) => getOrCreateTerm("categories", c)))).filter(id => id !== null) : [];
      const tagIds = tags ? (await Promise.all(tags.map((t: string) => getOrCreateTerm("tags", t)))).filter(id => id !== null) : [];
      
      // Handle featured image
      let featuredMediaId = null;
      if (featuredImageUrl) {
        featuredMediaId = await uploadMedia(featuredImageUrl, title);
      }

      const method = wpPostId ? "PUT" : "POST";
      const url = wpPostId ? `${cleanUrl}/wp-json/wp/v2/posts/${wpPostId}` : `${cleanUrl}/wp-json/wp/v2/posts`;

      const postData: any = {
        title,
        content,
        excerpt,
        status: status || "draft",
        categories: categoryIds,
        tags: tagIds,
      };

      if (featuredMediaId) {
        postData.featured_media = featuredMediaId;
      }

      if (req.body.scheduledAt) {
        postData.date = new Date(req.body.scheduledAt).toISOString();
        postData.status = "future";
      }

      console.log(`Publishing to WP: ${method} ${url}`);
      console.log("Post Data (keys):", Object.keys(postData));
      if (postData.featured_media) {
        console.log("Featured Media ID:", postData.featured_media);
      }

      const wpRes = await fetch(url, {
        method,
        headers,
        body: JSON.stringify(postData),
      });

      const data = await wpRes.json();
      if (!wpRes.ok) {
        console.error("WP API Error Response:", data);
        throw new Error(data.message || `Failed to ${method === "PUT" ? "update" : "publish"} to WordPress`);
      }

      res.json({ success: true, postUrl: data.link, wpPostId: data.id });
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
