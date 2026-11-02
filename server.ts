import express from "express";
console.log("SERVER BOOTING...");
import { createServer as createViteServer } from "vite";
import path from "path";

import { google } from "googleapis";
import { GoogleGenAI } from "@google/genai";

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: "200mb" }));
  app.use(express.urlencoded({ limit: "200mb", extended: true }));

  // Request logger
  app.use((req, res, next) => {
    console.log(`${new Date().toISOString()} - ${req.method} ${req.url}`);
    next();
  });

  // CORS middleware for local API
  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      return res.sendStatus(200);
    }
    next();
  });

  // API routes FIRST
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok", time: Date.now() });
  });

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
    console.log("POST /api/publish - Request received");
    const { wpUrl, username, password, title, content, status, tags, categories, excerpt, wpPostId, featuredImageUrl } = req.body;
    
    if (!wpUrl || !username || !password) {
      console.error("POST /api/publish - Missing credentials");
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
              if (Array.isArray(searchData) && searchData.length > 0) {
                const targetNorm = imageUrl.replace(/^https?:\/\//i, "").replace(/\/$/, "");
                const exactMatch = searchData.find((item: any) => {
                  const itemUrl = item.source_url || item.guid?.rendered;
                  if (!itemUrl) return false;
                  const itemNorm = itemUrl.replace(/^https?:\/\//i, "").replace(/\/$/, "");
                  return itemNorm === targetNorm;
                });
                if (exactMatch) {
                  console.log("Found exact existing media ID:", exactMatch.id);
                  return exactMatch.id;
                } else {
                  console.log("wp/v2/media query returned results but none matched imageUrl exactly. Uploading image to prevent incorrect matching.");
                }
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
        if (!name || typeof name !== "string" || name.trim() === "") return null;
        const termName = name.trim();
        const slug = termName.toLowerCase()
          .replace(/[^a-z0-9\s-]/g, '')
          .trim()
          .replace(/\s+/g, '-');
        
        const verifyTermId = async (tax: "categories" | "tags", id: number) => {
          try {
            const checkRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${tax}/${id}`, { headers });
            return checkRes.ok;
          } catch (e) {
            return false;
          }
        };
        
        try {
          // 1. Prioritize and try exact match slug search first
          if (slug) {
            try {
              const controllerSlug = new AbortController();
              const timeoutSlug = setTimeout(() => controllerSlug.abort(), 15000);
              const slugRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${taxonomy}?slug=${encodeURIComponent(slug)}`, {
                headers,
                signal: controllerSlug.signal
              });
              clearTimeout(timeoutSlug);
              
              if (slugRes.ok) {
                const slugTerms = await slugRes.json();
                if (Array.isArray(slugTerms) && slugTerms.length > 0) {
                  const exactMatch = slugTerms.find((t: any) => t.slug === slug || t.name.toLowerCase() === termName.toLowerCase());
                  if (exactMatch) {
                    console.log(`Found existing term using slug "${slug}" with ID: ${exactMatch.id}`);
                    return exactMatch.id;
                  }
                }
              }
            } catch (slugErr) {
              console.warn(`Slug search failed for "${termName}" in ${taxonomy}:`, slugErr);
            }
          }

          // 2. Fallback to fuzzy text search
          try {
            const controller1 = new AbortController();
            const timeout1 = setTimeout(() => controller1.abort(), 30000);
            const searchRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${taxonomy}?search=${encodeURIComponent(termName)}`, { 
              headers,
              signal: controller1.signal
            });
            clearTimeout(timeout1);
            
            if (searchRes.ok) {
              const existingTerms: any = await searchRes.json();
              if (Array.isArray(existingTerms)) {
                const exactMatch = existingTerms.find(t => t.name.toLowerCase() === termName.toLowerCase());
                if (exactMatch) return exactMatch.id;
              }
            }
          } catch (searchErr) {
            console.warn(`Search failed for "${termName}" in ${taxonomy}:`, searchErr);
          }

          // 3. Attempt creation if both search strategies yielded nothing
          console.log(`Term "${termName}" not found in ${taxonomy}, attempting to create...`);
          const controller2 = new AbortController();
          const timeout2 = setTimeout(() => controller2.abort(), 30000);
          const createRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${taxonomy}`, {
            method: "POST",
            headers,
            signal: controller2.signal,
            body: JSON.stringify({ name: termName }),
          });
          clearTimeout(timeout2);
          
          if (createRes.ok) {
            const newTerm = await createRes.json();
            return newTerm.id;
          } else {
            const errData = await createRes.json().catch(() => ({}));
            
            // Check if term already exists error
            if (errData && (errData.code === 'term_exists' || errData.message?.includes("already exists"))) {
              // Exact term_id sometimes directly returned in data properties
              const termIdFromError = errData.term_id || errData.data?.term_id;
              if (termIdFromError) {
                const isCorrectTax = await verifyTermId(taxonomy, Number(termIdFromError));
                if (isCorrectTax) {
                  console.log(`Found existing term "${termName}" ID ${termIdFromError} directly from error data (verified for ${taxonomy}).`);
                  return termIdFromError;
                } else {
                  console.warn(`Term ID ${termIdFromError} from conflict error does NOT belong to ${taxonomy}. It probably belongs to another taxonomy.`);
                }
              }

              console.log(`Term "${termName}" creation failed because it already exists, checking via deeper slug & search...`);
              
              // Try slug recheck
              try {
                const slugRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${taxonomy}?slug=${encodeURIComponent(slug)}`, { headers });
                if (slugRes.ok) {
                  const slugTerms: any = await slugRes.json();
                  if (Array.isArray(slugTerms) && slugTerms.length > 0) {
                    console.log(`Found existing term "${termName}" via slug after conflict check with ID: ${slugTerms[0].id}`);
                    return slugTerms[0].id;
                  }
                }
              } catch (e) {}

              // Try searching all as last-ditch effort to find any partial/exact match
              try {
                const searchRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${taxonomy}?search=${encodeURIComponent(termName)}&per_page=100`, { headers });
                if (searchRes.ok) {
                  const existingTerms: any = await searchRes.json();
                  if (Array.isArray(existingTerms)) {
                    const exactMatch = existingTerms.find((t: any) => t.name.toLowerCase() === termName.toLowerCase());
                    if (exactMatch) {
                      console.log(`Found existing term "${termName}" with ID: ${exactMatch.id} after final conflict search`);
                      return exactMatch.id;
                    }
                  }
                }
              } catch (e) {}

              // If we reached here, the term exists in WP database but DOES NOT exist under this requested taxonomy.
              // This is a cross-taxonomy slug/name conflict!
              // Let's create it with a unique slug suffix to bypass WordPress's unique slug/name constraint.
              const uniqueSlug = `${slug}-${taxonomy === "categories" ? "cat" : "tag"}`;
              console.log(`Bypassing cross-taxonomy conflict for "${termName}". Creating with unique slug "${uniqueSlug}" under ${taxonomy}...`);
              try {
                const retryCreateRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${taxonomy}`, {
                  method: "POST",
                  headers,
                  body: JSON.stringify({ name: termName, slug: uniqueSlug }),
                });
                if (retryCreateRes.ok) {
                  const retryNewTerm = await retryCreateRes.json();
                  console.log(`Successfully created term "${termName}" with unique slug under ${taxonomy}. ID: ${retryNewTerm.id}`);
                  return retryNewTerm.id;
                } else {
                  const retryErr = await retryCreateRes.json().catch(() => ({}));
                  console.warn(`Failed unique-slug retry to create ${taxonomy} "${termName}":`, retryErr.message || retryCreateRes.statusText);
                }
              } catch (retryErr) {
                console.error(`Error during unique-slug retry for "${termName}":`, retryErr);
              }
            }
            console.warn(`Failed to create ${taxonomy} "${termName}":`, errData.message || createRes.statusText);
          }
          
          return null;
        } catch (e) {
          console.error(`Error handling term "${termName}" in ${taxonomy}:`, e);
          return null;
        }
      };

      // Map category and tag names to IDs
      const categoryIds = categories && Array.isArray(categories) 
        ? (await Promise.all(categories.map((c: any) => getOrCreateTerm("categories", String(c))))).filter(id => id !== null) 
        : [];
      const tagIds = tags && Array.isArray(tags) 
        ? (await Promise.all(tags.map((t: any) => getOrCreateTerm("tags", String(t))))).filter(id => id !== null) 
        : [];
      
      console.log(`Prepared terms - Categories: ${JSON.stringify(categoryIds)}, Tags: ${JSON.stringify(tagIds)}`);
      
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
      
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 120000); 

      let wpRes = await fetch(url, {
        method,
        headers,
        signal: controller.signal,
        body: JSON.stringify(postData),
      });
      clearTimeout(timeoutId);

      let data = await wpRes.json();
      
      // Handle the specific "not allowed to assign terms" error
      if (!wpRes.ok && data.message && (
        data.message.toLowerCase().includes("not allowed to assign") || 
        data.message.toLowerCase().includes("cannot assign") ||
        data.code === "rest_cannot_assign_term" ||
        data.code === "rest_forbidden_term"
      )) {
        console.warn(`[WP] Permission error assigning terms. Retrying without categories/tags... Original Error: ${data.message}`);
        const postDataWithoutTerms = { ...postData };
        delete postDataWithoutTerms.categories;
        delete postDataWithoutTerms.tags;
        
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
      let errorMessage = error.message || "Internal server error";
      if (errorMessage.toLowerCase().includes("fetch failed") || error.name === "TypeError") {
        errorMessage = "WordPress server is unreachable. Please verify your WordPress URL and ensure your site is online.";
      }
      res.status(500).json({ error: errorMessage });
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
      let errorMessage = error.message || "Failed to upload image to WordPress";
      if (errorMessage.toLowerCase().includes("fetch failed") || error.name === "TypeError") {
        errorMessage = "WordPress server is unreachable. Please verify your WordPress URL and ensure your site is online.";
      }
      res.status(500).json({ error: errorMessage });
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
      let errorMessage = error.message || "Internal server error";
      if (errorMessage.toLowerCase().includes("fetch failed") || error.name === "TypeError") {
        errorMessage = "WordPress server is unreachable. Please verify your WordPress URL and ensure your site is online.";
      }
      res.status(500).json({ error: errorMessage });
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
      let errorMessage = error.message || "Internal server error";
      if (errorMessage.toLowerCase().includes("fetch failed") || error.name === "TypeError") {
        errorMessage = "WordPress server is unreachable. Please verify your WordPress URL and ensure your site is online.";
      }
      res.status(500).json({ error: errorMessage });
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
      let errorMessage = err.message || "Failed to fetch media from WordPress";
      if (errorMessage.toLowerCase().includes("fetch failed") || err.name === "TypeError") {
        errorMessage = "WordPress server is unreachable. Please verify your WordPress URL and ensure your site is online.";
      }
      res.status(500).json({ error: errorMessage });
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

  app.post("/api/ai", async (req, res) => {
    const { provider, contents, model: requestedModel, config } = req.body;
    console.log(`POST /api/ai - Provider: ${provider?.type}, Model: ${requestedModel}`);
    
    if (!provider) {
      console.error("AI API: No provider specified.");
      return res.status(400).json({ error: "No AI provider specified." });
    }

    let modelName = requestedModel || (provider.models?.[0] || "gemini-3.8-flash");
    if (provider.type === "gemini") {
      // Normalize deprecated or preview model aliases to standard Gemini 3 models
      if (modelName === "gemini-3-flash-preview" || modelName === "default" || modelName === "gemini-flash") {
        modelName = "gemini-3.8-flash";
      } else if (modelName === "gemini-3.1-pro-preview") {
        modelName = "gemini-3.8-flash";
      }
    }
    console.log(`AI API: Using model ${modelName}`);

    try {
      if (provider.type === "gemini") {
        const apiKey = provider.apiKey || process.env.GEMINI_API_KEY || process.env.API_KEY;
        if (!apiKey) {
          console.error("AI API: Gemini API key is missing on the server.");
          throw new Error("Gemini API key is missing on the server.");
        }
        
        console.log("AI API: Gemini provider, API key present, initiating call...");
        const genAI = new GoogleGenAI({
          apiKey,
          httpOptions: {
            headers: {
              'User-Agent': 'aistudio-build',
            }
          }
        });
        
        let formattedContents = contents;
        // The @google/genai library expects specific structure
        if (typeof contents === 'string') {
          formattedContents = contents;
        } else if (contents.parts) {
          formattedContents = [contents];
        } else if (Array.isArray(contents)) {
          formattedContents = contents;
        } else {
          // Fallback
          formattedContents = [{ role: "user", parts: [{ text: JSON.stringify(contents) }] }];
        }

        const response = await genAI.models.generateContent({
          model: modelName,
          contents: formattedContents,
          config: config
        });

        return res.json({
          text: response.text || "",
          usage: {
            promptTokens: response.usageMetadata?.promptTokenCount || 0,
            candidatesTokens: response.usageMetadata?.candidatesTokenCount || 0,
            totalTokens: (response.usageMetadata?.promptTokenCount || 0) + (response.usageMetadata?.candidatesTokenCount || 0),
          }
        });
      }

      if (provider.type === "anthropic") {
        if (!provider.apiKey) throw new Error("Anthropic API key is missing.");
        
        const response = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": provider.apiKey,
            "anthropic-version": "2023-06-01"
          },
          body: JSON.stringify({
            model: modelName,
            max_tokens: config?.maxOutputTokens || 2048,
            messages: [{ role: "user", content: typeof contents === "string" ? contents : JSON.stringify(contents) }],
            temperature: config?.temperature || 0.7,
          })
        });

        if (!response.ok) {
          const err = await response.json();
          throw new Error(err.error?.message || `Anthropic API Error: ${response.statusText}`);
        }

        const result = await response.json();
        return res.json({
          text: result.content?.[0]?.text || "",
          usage: {
            promptTokens: result.usage?.input_tokens || 0,
            candidatesTokens: result.usage?.output_tokens || 0,
            totalTokens: (result.usage?.input_tokens || 0) + (result.usage?.output_tokens || 0),
          }
        });
      }

      if (provider.type === "openai" || provider.type === "groq" || provider.type === "openrouter") {
        const baseUrl = provider.type === "openai" ? "https://api.openai.com/v1" : 
                        provider.type === "groq" ? "https://api.groq.com/openai/v1" :
                        "https://openrouter.ai/api/v1";
        
        if (!provider.apiKey) throw new Error(`${provider.name} API key is missing.`);

        const response = await fetch(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${provider.apiKey}`,
            ...(provider.type === "openrouter" ? { "X-Title": "EduAuto" } : {})
          },
          body: JSON.stringify({
            model: modelName,
            messages: [{ role: "user", content: typeof contents === "string" ? contents : JSON.stringify(contents) }],
            ...(config?.responseMimeType === "application/json" ? { response_format: { type: "json_object" } } : {}),
            max_tokens: config?.maxOutputTokens || 2000,
            temperature: config?.temperature || 0.7,
          })
        });

        if (!response.ok) {
          const err = await response.json();
          throw new Error(err.error?.message || `AI API Error: ${response.statusText}`);
        }

        const result = await response.json();
        return res.json({
          text: result.choices[0]?.message?.content || "",
          usage: {
            promptTokens: result.usage?.prompt_tokens || 0,
            candidatesTokens: result.usage?.completion_tokens || 0,
            totalTokens: result.usage?.total_tokens || 0,
          }
        });
      }

      res.status(400).json({ error: `Unsupported provider type: ${provider.type}` });
    } catch (error: any) {
      console.error("AI API Proxy Error:", error);
      let errorMessage = error.message || "Internal server error during AI call";
      let isCreditDepleted = false;
      let isRateLimited = false;

      // Unpack stringified JSON error message if present
      try {
        if (typeof errorMessage === "string" && (errorMessage.startsWith("{") || errorMessage.includes('{"error"'))) {
          const jsonStart = errorMessage.indexOf('{');
          const jsonEnd = errorMessage.lastIndexOf('}');
          if (jsonStart !== -1 && jsonEnd !== -1) {
            const parsed = JSON.parse(errorMessage.substring(jsonStart, jsonEnd + 1));
            if (parsed?.error?.message) {
              errorMessage = parsed.error.message;
            }
            if (parsed?.error?.code === 402 || parsed?.error?.status === "RESOURCE_EXHAUSTED" || parsed?.error?.message?.toLowerCase().includes("prepayment credits")) {
              isCreditDepleted = true;
            }
          }
        }
      } catch (e) {
        // ignore JSON parse error
      }

      const lower = String(errorMessage).toLowerCase();
      if (lower.includes("prepayment credits are depleted") || lower.includes("code\":402") || lower.includes("402")) {
        isCreditDepleted = true;
        errorMessage = "Your prepayment credits are depleted. Please go to AI Studio at https://ai.studio/projects to manage your project and billing. Learn more at https://ai.google.dev/gemini-api/docs/billing#prepay.";
      } else if (lower.includes("resource_exhausted") || lower.includes("quota") || lower.includes("rate limit") || lower.includes("429")) {
        isRateLimited = true;
      }

      res.status(isCreditDepleted ? 402 : 500).json({ 
        error: errorMessage, 
        isCreditDepleted, 
        isRateLimited,
        code: isCreditDepleted ? 402 : (isRateLimited ? 429 : 500)
      });
    }
  });

  // Global Error Handler
  app.use((err: any, req: any, res: any, next: any) => {
    console.error("GLOBAL SERVER ERROR:", err);
    res.status(500).json({ error: err.message || "Internal server error" });
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    try {
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: "spa",
      });
      app.use(vite.middlewares);
    } catch (viteError) {
      console.error("Vite server failed to start in middlewareMode. Falling back to static files:", viteError);
      const distPath = path.join(process.cwd(), "dist");
      app.use(express.static(distPath));
      app.get("*", (req, res) => {
        res.sendFile(path.join(distPath, "index.html"), (err) => {
          if (err && !res.headersSent) {
            res.status(500).send("Vite server failed to start and dist/index.html is missing. Rebuild may be needed.");
          }
        });
      });
    }
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });

  server.on("error", (err: any) => {
    console.error("EXPRESS SERVER ERROR EVENT:", err);
    if (err.code === "EADDRINUSE") {
      console.error(`Port ${PORT} is already in use by another process. Please restart the dev server or terminate other processes.`);
    }
  });
}

startServer().catch((err) => {
  console.error("FATAL: Critical error occurred while running startServer():", err);
});
