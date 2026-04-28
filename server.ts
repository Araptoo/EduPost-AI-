import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";

import { google } from "googleapis";

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: "200mb" }));
  app.use(express.urlencoded({ limit: "200mb", extended: true }));

  // API routes FIRST
  app.post("/api/backup/drive", async (req, res) => {
    const { token, data, fileName } = req.body;
    if (!token || !data) {
      return res.status(400).json({ error: "Missing token or backup data" });
    }

    try {
      const auth = new google.auth.OAuth2();
      auth.setCredentials({ access_token: token });
      const drive = google.drive({ version: "v3", auth });

      const fileMetadata = {
        name: fileName || `eduauto-backup-${Date.now()}.json`,
        parents: [], // Can specify a folder ID here if needed
      };
      
      const media = {
        mimeType: "application/json",
        body: JSON.stringify(data, null, 2),
      };

      const driveRes = await drive.files.create({
        requestBody: fileMetadata,
        media: media,
        fields: "id",
      });

      res.json({ success: true, fileId: driveRes.data.id });
    } catch (error: any) {
      console.error("Drive API Error:", error);
      res.status(500).json({ error: error.message || "Failed to upload to Google Drive" });
    }
  });

  app.post("/api/publish", async (req, res) => {
    console.log("Received request to /api/publish");
    const { wpUrl, username, password, title, content, status, tags, categories, excerpt, wpPostId, featuredImageUrl } = req.body;
    if (!wpUrl || !username || !password) {
      console.error("Missing WordPress credentials in request");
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
          // If the image is already on this WordPress site, try to find its ID to avoid duplicates
          if (imageUrl.startsWith(cleanUrl)) {
            console.log("Image is already on target WP site, attempting to find ID...");
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 15000);
            const searchRes = await fetch(`${cleanUrl}/wp-json/wp/v2/media?source_url=${encodeURIComponent(imageUrl)}`, { 
              headers,
              signal: controller.signal
            });
            clearTimeout(timeoutId);
            if (searchRes.ok) {
              const searchData = await searchRes.json();
              if (searchData && searchData.length > 0) {
                console.log("Found existing media ID:", searchData[0].id);
                return searchData[0].id;
              }
            }
          }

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
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 60000);
            const response = await fetch(imageUrl, {
              signal: controller.signal,
              headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36"
              }
            });
            clearTimeout(timeoutId);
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
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 120000); // 120s timeout for media
          const uploadRes = await fetch(`${cleanUrl}/wp-json/wp/v2/media`, {
            method: "POST",
            signal: controller.signal,
            headers: {
              "Authorization": `Basic ${auth}`,
              "Content-Disposition": `attachment; filename=${fileName}`,
              "Content-Type": mimeType,
            },
            body: buffer,
          });
          clearTimeout(timeoutId);
          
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
          const controller1 = new AbortController();
          const timeout1 = setTimeout(() => controller1.abort(), 30000);
          const searchRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${taxonomy}?search=${encodeURIComponent(name)}`, { 
            headers,
            signal: controller1.signal
          });
          clearTimeout(timeout1);
          const existingTerms: any[] = await searchRes.json();
          
          const exactMatch = Array.isArray(existingTerms) && existingTerms.find(t => t.name.toLowerCase() === name.toLowerCase());
          if (exactMatch) return exactMatch.id;

          // Create new term if not found
          const controller2 = new AbortController();
          const timeout2 = setTimeout(() => controller2.abort(), 30000);
          const createRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${taxonomy}`, {
            method: "POST",
            headers,
            signal: controller2.signal,
            body: JSON.stringify({ name }),
          });
          clearTimeout(timeout2);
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

      let cleanContent = content;
      if (cleanContent) {
        // Remove markdown code blocks if the AI accidentally wrapped the HTML
        cleanContent = cleanContent.replace(/^```html\n?/i, "").replace(/\n?```$/i, "");
        // Remove full HTML document wrappers that break WordPress themes
        cleanContent = cleanContent.replace(/<!DOCTYPE[^>]*>/gi, "");
        cleanContent = cleanContent.replace(/<html[^>]*>/gi, "");
        cleanContent = cleanContent.replace(/<\/html>/gi, "");
        cleanContent = cleanContent.replace(/<head>[\s\S]*?<\/head>/gi, "");
        cleanContent = cleanContent.replace(/<body[^>]*>/gi, "");
        cleanContent = cleanContent.replace(/<\/body>/gi, "");
      }

      const postData: any = {
        title,
        content: cleanContent,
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

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 120000); // 120 second timeout for publishing

      console.log(`Sending request to WP: ${url}`);
      let wpRes = await fetch(url, {
        method,
        headers,
        signal: controller.signal,
        body: JSON.stringify(postData),
      });
      clearTimeout(timeoutId);
      console.log(`Received response from WP: ${wpRes.status} ${wpRes.statusText}`);

      let data = await wpRes.json();
      if (!wpRes.ok && data.message && data.message.includes("not allowed to assign the provided terms")) {
        console.warn("Retrying without terms due to permission error");
        const postDataWithoutTerms = { ...postData, categories: [], tags: [] };
        
        const retryController = new AbortController();
        const retryTimeout = setTimeout(() => retryController.abort(), 120000);
        wpRes = await fetch(url, {
          method,
          headers,
          signal: retryController.signal,
          body: JSON.stringify(postDataWithoutTerms),
        });
        clearTimeout(retryTimeout);
        data = await wpRes.json();
      }

      if (!wpRes.ok) {
        console.error("WP API Error Response:", data);
        throw new Error(data.message || `Failed to ${method === "PUT" ? "update" : "publish"} to WordPress`);
      }

      // Social Media Sharing
      const { socialMedia, socialMediaSnippets } = req.body;
      if (socialMedia && status === "publish" && !req.body.scheduledAt) {
        const postUrl = data.link;
        
        // Telegram
        if (socialMedia.telegram?.botToken && socialMedia.telegram?.chatId) {
          const snippet = socialMediaSnippets?.find((s: any) => s.platform === "telegram")?.content || `${title}\n\n${postUrl}`;
          fetch(`https://api.telegram.org/bot${socialMedia.telegram.botToken}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: socialMedia.telegram.chatId,
              text: snippet,
            }),
          }).catch(e => console.error("Telegram Share Error:", e));
        }

        // Facebook
        if (socialMedia.facebook?.pageId && socialMedia.facebook?.accessToken) {
          const snippet = socialMediaSnippets?.find((s: any) => s.platform === "facebook")?.content || `${title}\n\n${postUrl}`;
          fetch(`https://graph.facebook.com/${socialMedia.facebook.pageId}/feed`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              message: snippet,
              link: postUrl,
              access_token: socialMedia.facebook.accessToken,
            }),
          }).catch(e => console.error("Facebook Share Error:", e));
        }

        // X (Twitter) - Requires more complex auth, placeholder for now
        if (socialMedia.twitter?.apiKey) {
          console.log("X (Twitter) sharing initiated (placeholder)");
        }
      }

      res.json({ success: true, postUrl: data.link, wpPostId: data.id });
    } catch (error: any) {
      console.error("WP Publish Error:", error);
      res.status(500).json({ error: error.message || "Internal server error" });
    }
  });

  app.post("/api/wp-upload", async (req, res) => {
    const { wpUrl, username, password, fileData, fileName, mimeType, alt_text, caption, description } = req.body;
    if (!wpUrl || !username || !password || !fileData) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    try {
      const cleanUrl = wpUrl.replace(/\/$/, "");
      const auth = Buffer.from(`${username}:${password}`).toString("base64");
      
      let base64Data = fileData;
      let finalMimeType = mimeType || "application/octet-stream";
      
      if (fileData.startsWith("data:")) {
        const matches = fileData.match(/^data:([^;]+);base64,(.+)$/);
        if (matches) {
          finalMimeType = matches[1];
          base64Data = matches[2];
        } else {
          // Fallback if regex fails but starts with data:
          base64Data = fileData.includes(',') ? fileData.split(',')[1] : fileData;
        }
      } else if (fileData.includes(',')) {
        base64Data = fileData.split(',')[1];
      }

      const buffer = Buffer.from(base64Data, "base64");

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 120000);
      
      const uploadRes = await fetch(`${cleanUrl}/wp-json/wp/v2/media`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Authorization": `Basic ${auth}`,
          "Content-Disposition": `attachment; filename=${fileName || 'file.bin'}`,
          "Content-Type": finalMimeType,
        },
        body: buffer,
      });
      clearTimeout(timeoutId);

      let data;
      const contentType = uploadRes.headers.get("content-type");
      if (contentType && contentType.includes("application/json")) {
        data = await uploadRes.json();
      } else {
        const text = await uploadRes.text();
        console.error("Non-JSON Response from WP Media Upload:", text);
        if (uploadRes.status === 403) {
          throw new Error("WordPress returned 403 Forbidden. Check your Application Password and security settings.");
        }
        throw new Error(`WordPress returned status ${uploadRes.status}: ${text.slice(0, 100)}`);
      }
      
      if (!uploadRes.ok) {
        throw new Error(data.message || "Failed to upload to WordPress");
      }

      // Update media details if provided
      if (alt_text || caption || description) {
        const updateData: any = {};
        if (alt_text) updateData.alt_text = alt_text;
        if (caption) updateData.caption = caption;
        if (description) updateData.description = description;

        const updateController = new AbortController();
        const updateTimeoutId = setTimeout(() => updateController.abort(), 60000);
        
        await fetch(`${cleanUrl}/wp-json/wp/v2/media/${data.id}`, {
          method: "POST",
          signal: updateController.signal,
          headers: {
            "Authorization": `Basic ${auth}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(updateData),
        }).catch(err => console.error("Failed to update media details:", err));
        
        clearTimeout(updateTimeoutId);
      }

      res.json({ url: data.source_url, id: data.id });
    } catch (error: any) {
      console.error("WP Upload Error:", error);
      res.status(500).json({ error: error.message || "Failed to upload image to WordPress" });
    }
  });

  app.post("/api/wp-posts", async (req, res) => {
    const { wpUrl, username, password, perPage = 10 } = req.body;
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

      const wpRes = await fetch(`${cleanUrl}/wp-json/wp/v2/posts?per_page=${perPage}&_embed`, {
        headers,
      });

      const data = await wpRes.json();
      if (!wpRes.ok) {
        throw new Error(data.message || "Failed to fetch posts from WordPress");
      }

      const posts = data.map((post: any) => ({
        id: post.id,
        title: post.title.rendered,
        content: post.content.rendered,
        excerpt: post.excerpt.rendered.replace(/<[^>]*>?/gm, ""),
        categories: post._embedded?.["wp:term"]?.[0]?.map((t: any) => t.name) || [],
        tags: post._embedded?.["wp:term"]?.[1]?.map((t: any) => t.name) || [],
        featuredImageUrl: post._embedded?.["wp:featuredmedia"]?.[0]?.source_url || null,
        status: post.status,
        publishedUrl: post.link,
        date: post.date,
      }));

      res.json(posts);
    } catch (error: any) {
      console.error("WP Posts Fetch Error:", error);
      res.status(500).json({ error: error.message || "Internal server error" });
    }
  });

  app.post("/api/sync", async (req, res) => {
    const { wpUrl, username, password, wpPostId } = req.body;
    if (!wpUrl || !username || !password || !wpPostId) {
      return res.status(400).json({ error: "Missing WordPress credentials or post ID" });
    }

    try {
      const cleanUrl = wpUrl.replace(/\/$/, "");
      const auth = Buffer.from(`${username}:${password}`).toString("base64");
      const headers = {
        "Content-Type": "application/json",
        Authorization: `Basic ${auth}`,
      };

      const wpRes = await fetch(`${cleanUrl}/wp-json/wp/v2/posts/${wpPostId}?_embed`, {
        headers,
      });

      const data = await wpRes.json();
      if (!wpRes.ok) {
        throw new Error(data.message || "Failed to fetch post from WordPress");
      }

      // Extract categories and tags names from embedded data
      const categories = data._embedded?.["wp:term"]?.[0]?.map((t: any) => t.name) || [];
      const tags = data._embedded?.["wp:term"]?.[1]?.map((t: any) => t.name) || [];
      
      // Extract featured image URL
      const featuredImageUrl = data._embedded?.["wp:featuredmedia"]?.[0]?.source_url || null;

      res.json({
        success: true,
        title: data.title.rendered,
        content: data.content.rendered,
        excerpt: data.excerpt.rendered.replace(/<[^>]*>?/gm, ""), // Strip HTML from excerpt
        categories,
        tags,
        featuredImageUrl,
        status: data.status,
        publishedUrl: data.link,
      });
    } catch (error: any) {
      console.error("WP Sync Error:", error);
      res.status(500).json({ error: error.message || "Internal server error" });
    }
  });

  app.post("/api/media", async (req, res) => {
    const { wpUrl, username, password } = req.body;
    try {
      const cleanUrl = wpUrl.replace(/\/$/, "");
      const auth = Buffer.from(`${username}:${password}`).toString("base64");
      const response = await fetch(`${cleanUrl}/wp-json/wp/v2/media?per_page=50`, {
        headers: {
          "Authorization": `Basic ${auth}`,
        },
      });
      const data = await response.json();
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/proxy-image", async (req, res) => {
    const { url } = req.query;
    if (!url || typeof url !== 'string') {
      return res.status(400).json({ error: "Missing image URL" });
    }

    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Failed to fetch image: ${response.statusText}`);
      }
      const buffer = await response.arrayBuffer();
      const contentType = response.headers.get("Content-Type");
      
      res.setHeader("Content-Type", contentType || "image/jpeg");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.send(Buffer.from(buffer));
    } catch (error: any) {
      console.error("Proxy Image Error:", error);
      res.status(500).json({ error: error.message || "Failed to proxy image" });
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
