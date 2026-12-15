import express from "express";
console.log("SERVER BOOTING...");
import http from "http";
import path from "path";

import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import {
  getQuotaStatus,
  getUsageSummary,
  markServerCreditDepleted,
  markServerRateLimited,
  recordServerAiUsage,
  updateCreditConfig,
} from "./server/aiUsageLedger";
import { normalizeGeminiModelName } from "./src/lib/aiOptimization";
import {
  getPinStatus,
  isValidUserId,
  removeUserPin,
  setupOrUpdatePin,
  updatePinPolicy,
  verifyUserPin,
} from "./server/securityPin";
import multer from "multer";
import {
  cancelBackgroundBulkJob,
  createBackgroundBulkJob,
  deleteBackgroundBulkJob,
  listBackgroundBulkJobs,
  markBackgroundJobItemsSynced,
  resumePendingBackgroundJobs,
} from "./server/bulkWorker";
import {
  extractDocumentSession,
  listStoredSessions,
  resolveSafeMediaPath,
  updateSessionUnitsConfig,
} from "./server/notesExtractor";
import {
  cancelNotesGenerationJob,
  createNotesGenerationJob,
  deleteNotesGenerationJob,
  listNotesGenerationJobs,
  markNotesUnitsSynced,
  publishNotesJobSeriesToWp,
  resumePendingNotesJobs,
} from "./server/notesJobWorker";
import {
  ensureWpSeriesParentPage,
  resolveWpFlatTerms,
  resolveWpHierarchyChain,
} from "./server/wpPublishHelper";
import {
  normalizeDestinationConfig,
  resolveWpEndpointsForDestination,
  slugifyCurriculumText,
} from "./src/lib/curriculumHierarchy";
import {
  deletePublishedCatalogEntry,
  isLivePublishedPermalink,
  listPublishedCatalog,
  normalizeCatalogHost,
  syncWpSiteToCatalog,
  upsertPublishedCatalogEntries,
} from "./server/publishedCatalog";
import {
  applyReverseInterlinks,
  auditWpSiteLinks,
  buildPrimarySchemaNode,
  fetchGscAnalytics,
  generateCrossSiteRewrite,
  refreshArticleForTargetYear,
  repairWpPostIssues,
  scanReverseInterlinkCandidates,
  submitIndexNowAndPingSitemap,
} from "./server/seoOperations";
import {
  cancelUploadSession,
  completeUploadSession,
  createUploadSession,
  getUploadSession,
  listUploadSessions,
  resumePendingUploadJobs,
  uploadBufferToWordPress,
  writeUploadChunk,
} from "./server/uploadManager";
import {
  applyInPlaceRefreshUpdate,
  fetchGscPageQueryData,
  rollbackRefreshSnapshot,
  runRankRefreshStageAAudit,
  runRankRefreshStageBGenerate,
  syncWpSiteForRefresh,
} from "./server/rankRefreshIntelligence";

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: "200mb" }));
  app.use(express.urlencoded({ limit: "200mb", extended: true }));

  // Request logger (API routes only to avoid noisy asset/module logs)
  app.use((req, res, next) => {
    if (req.url.startsWith("/api/")) {
      console.log(`${new Date().toISOString()} - ${req.method} ${req.url}`);
    }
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
      const fileMetadata = {
        name: fileName || `eduauto-backup-${Date.now()}.json`,
        mimeType: "application/json",
      };
      const jsonContent = JSON.stringify(data, null, 2);
      const boundary = `eduauto_boundary_${Date.now().toString(36)}`;
      const multipartBody = [
        `--${boundary}`,
        "Content-Type: application/json; charset=UTF-8",
        "",
        JSON.stringify(fileMetadata),
        `--${boundary}`,
        "Content-Type: application/json; charset=UTF-8",
        "",
        jsonContent,
        `--${boundary}--`,
        "",
      ].join("\r\n");

      const driveRes = await fetch(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": `multipart/related; boundary=${boundary}`,
          },
          body: multipartBody,
        }
      );

      const driveData: any = await driveRes.json().catch(() => ({}));
      if (!driveRes.ok || !driveData?.id) {
        throw new Error(driveData?.error?.message || `Failed to upload to Google Drive (HTTP ${driveRes.status})`);
      }

      res.json({ success: true, fileId: driveData.id });
    } catch (error: any) {
      console.error("Drive API Error:", error);
      res.status(500).json({ error: error.message || "Failed to upload to Google Drive" });
    }
  });

  app.post("/api/wp-test", async (req, res) => {
    const { wpUrl, username, password } = req.body;
    if (!wpUrl || !username || !password) {
      return res.status(400).json({ error: "Missing WordPress URL, username, or Application Password." });
    }

    try {
      const cleanUrl = String(wpUrl).trim().replace(/\/$/, "");
      const cleanUser = String(username).trim();
      const cleanPass = String(password).trim();
      const auth = Buffer.from(`${cleanUser}:${cleanPass}`).toString("base64");

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000);
      const wpRes = await fetch(`${cleanUrl}/wp-json/wp/v2/users/me?context=edit`, {
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Type": "application/json",
        },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      const data = await wpRes.json().catch(() => ({}));
      if (!wpRes.ok) {
        let msg = data?.message || `HTTP ${wpRes.status} ${wpRes.statusText}`;
        if (wpRes.status === 401) {
          msg = `Authentication failed (${data?.code || 401}): ${msg}. Ensure you are using a WordPress Application Password and that your server/plugins do not strip the Authorization header.`;
        }
        return res.status(wpRes.status).json({ success: false, error: msg });
      }

      const roles: string[] = Array.isArray(data.roles) ? data.roles : [];
      const caps = data.capabilities || {};
      return res.json({
        success: true,
        user: {
          id: data.id,
          name: data.name,
          slug: data.slug,
          roles,
          capabilities: {
            editPosts: Boolean(caps.edit_posts),
            publishPosts: Boolean(caps.publish_posts),
            uploadFiles: Boolean(caps.upload_files),
            manageCategories: Boolean(caps.manage_categories),
          },
        },
      });
    } catch (error: any) {
      let msg = error?.message || "Connection test failed";
      if (msg.toLowerCase().includes("fetch failed") || error?.name === "TypeError") {
        msg = "WordPress server is unreachable. Verify the URL and ensure the site is online.";
      }
      return res.status(500).json({ success: false, error: msg });
    }
  });

  async function publishHandler(req: any, res: any) {
    console.log("POST /api/publish - Request received");
    const {
      site,
      title,
      content,
      status,
      tags,
      categories,
      excerpt,
      wpPostId,
      featuredImageUrl,
      slug,
      seoTitle,
      focusKeyword,
      seoKeywords,
      schemaType,
      indexNowKey,
      autoIndexNow,
      sitemapUrl,
      faqs,
      authorId,
      destination,
      hierarchy,
      menuOrder,
    } = req.body;
    
    const wpUrl = req.body.wpUrl || site?.wpUrl;
    const username = req.body.username || site?.username;
    const password = req.body.password || site?.appPassword || site?.password;

    if (!wpUrl || !username || !password) {
      console.warn("POST /api/publish - Missing credentials");
      return res.status(400).json({ error: "Missing WordPress credentials" });
    }

    try {
      const cleanUrl = String(wpUrl).trim().replace(/\/$/, "");
      const cleanUser = String(username).trim();
      const cleanPass = String(password).trim();
      const auth = Buffer.from(`${cleanUser}:${cleanPass}`).toString("base64");
      const headers = {
        "Content-Type": "application/json",
        Authorization: `Basic ${auth}`,
      };

      // Preflight: verify WP auth and inspect user capabilities to give accurate diagnostics and avoid permission error spam
      let canManageCategories = true;
      let canCreateTags = true;
      let canUploadFiles = true;
      let detectedRoles: string[] = [];

      try {
        const meController = new AbortController();
        const meTimeout = setTimeout(() => meController.abort(), 15000);
        const meRes = await fetch(`${cleanUrl}/wp-json/wp/v2/users/me?context=edit`, {
          headers,
          signal: meController.signal,
        });
        clearTimeout(meTimeout);

        if (meRes.status === 401) {
          const meErr = await meRes.json().catch(() => ({}));
          const err: any = new Error(
            `WordPress authentication failed for "${cleanUser}" (${meErr?.message || "Not logged in"}). Make sure you are using a valid WordPress Application Password and that your server/security plugin does not strip the Authorization header.`
          );
          err.statusCode = 401;
          throw err;
        }

        if (meRes.ok) {
          const meData: any = await meRes.json().catch(() => ({}));
          detectedRoles = Array.isArray(meData.roles) ? meData.roles : [];
          const caps = meData.capabilities || {};
          if (Object.keys(caps).length > 0) {
            if (!caps.edit_posts) {
              const err: any = new Error(
                `WordPress user "${cleanUser}" (role: ${detectedRoles.join(", ") || "unknown"}) does not have permission to create or edit posts. Upgrade the user role to Author, Editor, or Administrator in WordPress.`
              );
              err.statusCode = 403;
              throw err;
            }
            if ((status === "publish" || req.body.scheduledAt) && !caps.publish_posts) {
              const err: any = new Error(
                `WordPress user "${cleanUser}" (role: ${detectedRoles.join(", ") || "contributor"}) cannot publish posts directly. Save as Draft or upgrade the user role to Author, Editor, or Administrator.`
              );
              err.statusCode = 403;
              throw err;
            }
            canManageCategories = Boolean(caps.manage_categories);
            canCreateTags = Boolean(caps.manage_categories || caps.manage_post_tags || caps.edit_posts);
            canUploadFiles = Boolean(caps.upload_files);
          }
        }
      } catch (preflightErr: any) {
        if (preflightErr?.statusCode) {
          throw preflightErr;
        }
        // If /users/me timed out or was blocked specifically, proceed with publish attempt
        console.log("WP preflight check skipped:", preflightErr?.message || preflightErr);
      }

      // Helper to upload media (returns both WP media ID and uploaded source URL)
      const uploadMediaAsset = async (
        imageUrl: string,
        postTitle?: string
      ): Promise<{ id: number; url: string } | null> => {
        if (!canUploadFiles) {
          console.log(`Skipping media upload: WP user "${cleanUser}" (role: ${detectedRoles.join(", ") || "restricted"}) lacks upload_files capability.`);
          return null;
        }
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
                  return {
                    id: Number(exactMatch.id),
                    url: String(exactMatch.source_url || exactMatch.guid?.rendered || imageUrl),
                  };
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

          if (imageUrl.startsWith("/api/notes-media/")) {
            const relParts = imageUrl.slice("/api/notes-media/".length).split("/").filter(Boolean);
            if (relParts.length !== 2) throw new Error("Invalid local notes media path");
            const localSessionId = decodeURIComponent(relParts[0]);
            const localFileName = decodeURIComponent(relParts[1].split("?")[0]);
            const localDiskPath = resolveSafeMediaPath(localSessionId, localFileName);
            const fsMod = await import("fs");
            if (!localDiskPath || !fsMod.existsSync(localDiskPath)) {
              throw new Error(`Local diagram not found on disk: ${localFileName}`);
            }
            buffer = fsMod.readFileSync(localDiskPath);
            fileName = localFileName;
            const ext = path.extname(localFileName).toLowerCase();
            mimeType = ext === ".png" ? "image/png" : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : "image/webp";
          } else if (imageUrl.startsWith("data:")) {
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
          const safeFileName = path.basename(fileName).replace(/["\r\n]/g, "_");
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 120000); // 120s timeout for media
          const uploadRes = await fetch(`${cleanUrl}/wp-json/wp/v2/media`, {
            method: "POST",
            signal: controller.signal,
            headers: {
              "Authorization": `Basic ${auth}`,
              "Content-Disposition": `attachment; filename="${safeFileName}"`,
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
            
            return {
              id: Number(mediaData.id),
              url: String(mediaData.source_url || mediaData.guid?.rendered || ""),
            };
          }
          console.warn(`WP Media Upload skipped (${uploadRes.status}): ${mediaData?.message || uploadRes.statusText}`);
          return null;
        } catch (e: any) {
          console.warn("Error uploading media to WP:", e?.message || e);
          return null;
        }
      };

      const decodeHtmlEntities = (str: string) =>
        String(str || "")
          .replace(/&#0*38;|&amp;/gi, "&")
          .replace(/&#0*39;|&apos;/gi, "'")
          .replace(/&quot;/gi, '"')
          .replace(/&lt;/gi, "<")
          .replace(/&gt;/gi, ">")
          .trim();

      const termsMatchName = (wpName: string, targetName: string) =>
        decodeHtmlEntities(wpName).toLowerCase() === decodeHtmlEntities(targetName).toLowerCase();

      const noCacheHeaders = {
        ...headers,
        "Cache-Control": "no-cache, no-store",
        Pragma: "no-cache",
      };

      // Helper to get or create a term (category or tag)
      const getOrCreateTerm = async (taxonomy: "categories" | "tags", name: string) => {
        if (!name || typeof name !== "string" || name.trim() === "") return null;
        const termName = name.trim();
        const slug = termName.toLowerCase()
          .replace(/&/g, " ")
          .replace(/[^a-z0-9\s-]/g, '')
          .trim()
          .replace(/\s+/g, '-');
        const compactSlug = termName.toLowerCase()
          .replace(/[^a-z0-9\s-]/g, '')
          .trim()
          .replace(/\s+/g, '-');
        
        const verifyTermId = async (tax: "categories" | "tags", id: number) => {
          try {
            const checkRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${tax}/${id}`, { headers: noCacheHeaders });
            return checkRes.ok;
          } catch {
            return false;
          }
        };
        
        try {
          // 1. Prioritize exact slug match first
          const candidateSlugs = Array.from(new Set([slug, compactSlug].filter(Boolean)));
          for (const candidateSlug of candidateSlugs) {
            try {
              const controllerSlug = new AbortController();
              const timeoutSlug = setTimeout(() => controllerSlug.abort(), 15000);
              const slugRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${taxonomy}?slug=${encodeURIComponent(candidateSlug)}`, {
                headers: noCacheHeaders,
                signal: controllerSlug.signal
              });
              clearTimeout(timeoutSlug);
              
              if (slugRes.ok) {
                const slugTerms = await slugRes.json();
                if (Array.isArray(slugTerms) && slugTerms.length > 0) {
                  const exactMatch = slugTerms.find((t: any) => t.slug === candidateSlug || termsMatchName(t.name, termName));
                  if (exactMatch) {
                    console.log(`Resolved existing ${taxonomy} term via slug "${candidateSlug}" (ID: ${exactMatch.id}).`);
                    return exactMatch.id;
                  }
                }
              }
            } catch (slugErr: any) {
              console.warn(`Slug lookup notice for "${termName}" in ${taxonomy}:`, slugErr?.message || slugErr);
            }
          }

          // 2. Fallback to text search with per_page=100 and HTML-entity normalization
          try {
            const controller1 = new AbortController();
            const timeout1 = setTimeout(() => controller1.abort(), 30000);
            const searchRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${taxonomy}?search=${encodeURIComponent(termName)}&per_page=100`, { 
              headers: noCacheHeaders,
              signal: controller1.signal
            });
            clearTimeout(timeout1);
            
            if (searchRes.ok) {
              const existingTerms: any = await searchRes.json();
              if (Array.isArray(existingTerms)) {
                const exactMatch = existingTerms.find((t: any) => termsMatchName(t.name, termName));
                if (exactMatch) {
                  console.log(`Resolved existing ${taxonomy} term "${termName}" via search (ID: ${exactMatch.id}).`);
                  return exactMatch.id;
                }
              }
            }
          } catch (searchErr: any) {
            console.warn(`Search lookup notice for "${termName}" in ${taxonomy}:`, searchErr?.message || searchErr);
          }

          // 3. Attempt creation only if user has capability for this taxonomy
          if (taxonomy === "categories" && !canManageCategories) {
            console.log(`Skipping creation of category "${termName}": WP user lacks manage_categories capability.`);
            return null;
          }
          if (taxonomy === "tags" && !canCreateTags) {
            return null;
          }

          console.log(`Creating ${taxonomy} term "${termName}"...`);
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

            // Stop retrying term creation for this taxonomy on permission restriction
            if (createRes.status === 401 || createRes.status === 403 || errData?.code === "rest_cannot_create") {
              if (taxonomy === "categories") canManageCategories = false;
              if (taxonomy === "tags") canCreateTags = false;
              console.log(`Skipping ${taxonomy} creation ("${termName}"): ${errData?.message || createRes.statusText}`);
              return null;
            }
            
            // Handle existing term response (e.g., stale REST GET cache or cross-taxonomy conflict)
            if (errData && (errData.code === 'term_exists' || errData.message?.includes("already exists"))) {
              const existingTermId = errData.term_id || errData.data?.term_id;
              if (existingTermId) {
                const isCorrectTax = await verifyTermId(taxonomy, Number(existingTermId));
                if (isCorrectTax) {
                  console.log(`Resolved existing ${taxonomy} term "${termName}" (ID: ${existingTermId}).`);
                  return existingTermId;
                } else {
                  console.log(`Existing term ID ${existingTermId} belongs to a different taxonomy; checking ${taxonomy} separately.`);
                }
              }

              // Try slug recheck
              try {
                const slugRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${taxonomy}?slug=${encodeURIComponent(slug)}`, { headers: noCacheHeaders });
                if (slugRes.ok) {
                  const slugTerms: any = await slugRes.json();
                  if (Array.isArray(slugTerms) && slugTerms.length > 0) {
                    console.log(`Resolved existing ${taxonomy} term "${termName}" via slug lookup (ID: ${slugTerms[0].id}).`);
                    return slugTerms[0].id;
                  }
                }
              } catch {}

              // Try searching all matching terms
              try {
                const searchRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${taxonomy}?search=${encodeURIComponent(termName)}&per_page=100`, { headers: noCacheHeaders });
                if (searchRes.ok) {
                  const existingTerms: any = await searchRes.json();
                  if (Array.isArray(existingTerms)) {
                    const exactMatch = existingTerms.find((t: any) => termsMatchName(t.name, termName));
                    if (exactMatch) {
                      console.log(`Resolved existing ${taxonomy} term "${termName}" via search lookup (ID: ${exactMatch.id}).`);
                      return exactMatch.id;
                    }
                  }
                }
              } catch {}

              // Term exists in WP database under a different taxonomy; create with unique taxonomy slug suffix
              const uniqueSlug = `${slug}-${taxonomy === "categories" ? "cat" : "tag"}`;
              try {
                const retryCreateRes = await fetch(`${cleanUrl}/wp-json/wp/v2/${taxonomy}`, {
                  method: "POST",
                  headers,
                  body: JSON.stringify({ name: termName, slug: uniqueSlug }),
                });
                if (retryCreateRes.ok) {
                  const retryNewTerm = await retryCreateRes.json();
                  console.log(`Created ${taxonomy} term "${termName}" with unique slug "${uniqueSlug}" (ID: ${retryNewTerm.id}).`);
                  return retryNewTerm.id;
                } else {
                  const retryErr = await retryCreateRes.json().catch(() => ({}));
                  console.log(`Skipped ${taxonomy} term "${termName}" (${uniqueSlug}):`, retryErr.message || retryCreateRes.statusText);
                }
              } catch (retryErr: any) {
                console.log(`Could not resolve unique-slug retry for "${termName}":`, retryErr?.message || retryErr);
              }
            }
            console.log(`Could not create ${taxonomy} "${termName}":`, errData.message || createRes.statusText);
          }
          
          return null;
        } catch (e: any) {
          console.warn(`Taxonomy term lookup warning for "${termName}" in ${taxonomy}:`, e?.message || e);
          return null;
        }
      };

      const hasCustomDestination = Boolean(destination && typeof destination === "object" && destination.type);
      const normDestination = hasCustomDestination ? normalizeDestinationConfig(destination) : null;
      const wpEndpoints = hasCustomDestination
        ? resolveWpEndpointsForDestination(normDestination)
        : {
            type: "posts" as const,
            restBase: "posts",
            categoryTaxonomy: "categories" as string | null,
            tagTaxonomy: "tags" as string | null,
            supportsMenuOrder: false,
            supportsParentPage: false,
            docsBaseSlug: "study-notes",
          };

      const wpTermCache = new Map<string, number>();

      // Map category and tag names to IDs (strict hierarchical parent->child chain when destination/hierarchy is provided)
      let categoryIds: number[] = [];
      if (wpEndpoints.categoryTaxonomy && categories && Array.isArray(categories)) {
        const cleanCategories = categories
          .map((c: any) => String(c || "").trim())
          .filter((c: string) => {
            if (!c) return false;
            if (wpEndpoints.type === "docs" && c.toLowerCase() === "study notes") return false;
            return true;
          });

        if (hasCustomDestination && wpEndpoints.type !== "posts") {
          categoryIds = await resolveWpHierarchyChain({
            cleanWpUrl: cleanUrl,
            headers,
            taxonomy: wpEndpoints.categoryTaxonomy,
            chain: cleanCategories.map((name: string) => ({ name })),
            termCache: wpTermCache,
          });
        } else if (wpEndpoints.categoryTaxonomy === "categories") {
          categoryIds = (
            await Promise.all(cleanCategories.map((c: string) => getOrCreateTerm("categories", c)))
          ).filter((id): id is number => id !== null);
        } else {
          categoryIds = await resolveWpHierarchyChain({
            cleanWpUrl: cleanUrl,
            headers,
            taxonomy: wpEndpoints.categoryTaxonomy,
            chain: cleanCategories.map((name: string) => ({ name })),
            termCache: wpTermCache,
          });
        }
      }

      let tagIds: number[] = [];
      if (wpEndpoints.tagTaxonomy && tags && Array.isArray(tags)) {
        const cleanTags = tags.map((t: any) => String(t || "").trim()).filter(Boolean);
        if (wpEndpoints.tagTaxonomy === "tags") {
          tagIds = (
            await Promise.all(cleanTags.map((t: string) => getOrCreateTerm("tags", t)))
          ).filter((id): id is number => id !== null);
        } else {
          tagIds = await resolveWpFlatTerms({
            cleanWpUrl: cleanUrl,
            headers,
            taxonomy: wpEndpoints.tagTaxonomy,
            names: cleanTags,
            termCache: wpTermCache,
          });
        }
      }

      console.log(`Prepared terms (${wpEndpoints.restBase}) - Categories: ${JSON.stringify(categoryIds)}, Tags: ${JSON.stringify(tagIds)}`);
      
      // Handle featured image & cache local notes media uploads
      const uploadedLocalMediaCache = new Map<string, { id: number; url: string }>();
      let featuredMediaId = null;
      if (featuredImageUrl) {
        const uploadedFeat = await uploadMediaAsset(featuredImageUrl, title);
        if (uploadedFeat) {
          featuredMediaId = uploadedFeat.id;
          if (featuredImageUrl.startsWith("/api/notes-media/") && uploadedFeat.url) {
            uploadedLocalMediaCache.set(featuredImageUrl, uploadedFeat);
          }
        }
      }

      const method = wpPostId ? "PUT" : "POST";
      const restBasePath = encodeURIComponent(wpEndpoints.restBase);
      const url = wpPostId
        ? `${cleanUrl}/wp-json/wp/v2/${restBasePath}/${wpPostId}`
        : `${cleanUrl}/wp-json/wp/v2/${restBasePath}`;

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

        // Upload any inline /api/notes-media/... diagrams referenced in single-post content
        const inlineLocalMatches = Array.from(
          new Set(String(cleanContent).match(/\/api\/notes-media\/[a-zA-Z0-9_%-]+\/[a-zA-Z0-9_.%-]+/g) || [])
        );
        for (const localRelUrl of inlineLocalMatches) {
          let uploaded = uploadedLocalMediaCache.get(localRelUrl);
          if (!uploaded) {
            const resMedia = await uploadMediaAsset(localRelUrl, title);
            if (resMedia) {
              uploaded = resMedia;
              uploadedLocalMediaCache.set(localRelUrl, resMedia);
            }
          }
          if (uploaded?.url) {
            cleanContent = cleanContent.split(localRelUrl).join(uploaded.url);
          }
        }
      }

      // Append LearningResource / Course schema if selected and not already present
      if (cleanContent && (schemaType === "LearningResource" || schemaType === "Course")) {
        const typeToken = `"@type":"${schemaType}"`;
        const typeTokenSpaced = `"@type": "${schemaType}"`;
        if (!cleanContent.includes(typeToken) && !cleanContent.includes(typeTokenSpaced)) {
          const schemaNode = buildPrimarySchemaNode({
            schemaType,
            title: String(title || ""),
            seoTitle: seoTitle ? String(seoTitle) : undefined,
            excerpt: excerpt ? String(excerpt) : undefined,
            content: cleanContent,
            focusKeyword: focusKeyword ? String(focusKeyword) : undefined,
            seoKeywords: Array.isArray(seoKeywords) ? seoKeywords : undefined,
            featuredImageUrl: featuredImageUrl ? String(featuredImageUrl) : undefined,
            siteName: req.body.siteName ? String(req.body.siteName) : undefined,
            grade: hierarchy?.grade || undefined,
            resourceCategory: hierarchy?.resourceType || undefined,
          });
          if (schemaNode) {
            cleanContent = `${cleanContent}\n\n<script type="application/ld+json">\n${JSON.stringify(schemaNode, null, 2)}\n</script>`;
          }
        }
      }

      // Append FAQPage JSON-LD script if valid FAQs were provided and not already present
      if (cleanContent && Array.isArray(faqs) && faqs.length > 0 && !cleanContent.includes('"@type":"FAQPage"') && !cleanContent.includes('"@type": "FAQPage"')) {
        const validFaqs = faqs.filter((f: any) => f?.question && f?.answer);
        if (validFaqs.length > 0) {
          const faqJsonLd = {
            "@context": "https://schema.org",
            "@type": "FAQPage",
            mainEntity: validFaqs.map((f: any) => ({
              "@type": "Question",
              name: String(f.question).trim(),
              acceptedAnswer: {
                "@type": "Answer",
                text: String(f.answer).trim(),
              },
            })),
          };
          cleanContent = `${cleanContent}\n\n<script type="application/ld+json">\n${JSON.stringify(faqJsonLd, null, 2)}\n</script>`;
        }
      }

      const postData: any = {
        title,
        content: cleanContent,
        excerpt,
        status: status || "draft",
      };

      if (wpEndpoints.categoryTaxonomy && categoryIds.length > 0) {
        postData[wpEndpoints.categoryTaxonomy] = categoryIds;
      }
      if (wpEndpoints.tagTaxonomy && tagIds.length > 0) {
        postData[wpEndpoints.tagTaxonomy] = tagIds;
      }
      if (
        wpEndpoints.supportsMenuOrder &&
        normDestination?.sequentialMenuOrder !== false &&
        typeof menuOrder === "number" &&
        Number.isFinite(menuOrder)
      ) {
        postData.menu_order = Math.max(0, Math.round(menuOrder));
      }
      if (wpEndpoints.supportsParentPage && normDestination) {
        let resolvedParentId = normDestination.parentPageId || null;
        if (!resolvedParentId && normDestination.createParentPagePerSeries !== false && hierarchy?.subject) {
          const parentTitle = `${hierarchy.grade || ""} ${hierarchy.subject} — ${hierarchy.resourceType || "Study Notes"}`.trim();
          const parentSlug =
            normDestination.parentPageSlug ||
            slugifyCurriculumText(parentTitle, 65);
          const parentPage = await ensureWpSeriesParentPage({
            cleanWpUrl: cleanUrl,
            headers,
            title: parentTitle,
            slug: parentSlug,
            status: status === "publish" ? "publish" : "draft",
          });
          if (parentPage) resolvedParentId = parentPage.id;
        }
        if (resolvedParentId) {
          postData.parent = resolvedParentId;
        }
      }

      if (slug && typeof slug === "string" && slug.trim()) {
        postData.slug = slug
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, "-")
          .replace(/^-+|-+$/g, "");
      }

      const effectiveFocusKw =
        (typeof focusKeyword === "string" && focusKeyword.trim()) ||
        (Array.isArray(seoKeywords) && typeof seoKeywords[0] === "string" ? seoKeywords[0].trim() : "");

      if (seoTitle || excerpt || effectiveFocusKw) {
        const seoMeta: Record<string, string> = {};
        if (seoTitle) {
          seoMeta._yoast_wpseo_title = String(seoTitle);
          seoMeta.rank_math_title = String(seoTitle);
        }
        if (excerpt) {
          seoMeta._yoast_wpseo_metadesc = String(excerpt);
          seoMeta.rank_math_description = String(excerpt);
        }
        if (effectiveFocusKw) {
          seoMeta._yoast_wpseo_focuskw = effectiveFocusKw;
          seoMeta.rank_math_focus_keyword = effectiveFocusKw;
        }
        postData.meta = seoMeta;
      }

      if (featuredMediaId) {
        postData.featured_media = featuredMediaId;
      }

      if (authorId !== undefined && authorId !== null && authorId !== "") {
        const parsedAuthorId = Number(authorId);
        if (Number.isInteger(parsedAuthorId) && parsedAuthorId > 0) {
          postData.author = parsedAuthorId;
          console.log(`[WP] Setting post author ID: ${parsedAuthorId}`);
        }
      }

      const scheduledInput = req.body.scheduledAtIso ?? req.body.scheduledAt;
      if (scheduledInput !== undefined && scheduledInput !== null && scheduledInput !== "") {
        const rawStr = String(scheduledInput).trim();
        const parsedSchedule =
          typeof scheduledInput === "number" || /^\d+$/.test(rawStr)
            ? new Date(Number(scheduledInput))
            : new Date(rawStr);
        if (!Number.isNaN(parsedSchedule.getTime())) {
          postData.date_gmt = parsedSchedule.toISOString();
          if (
            typeof scheduledInput === "string" &&
            /(?:Z|[+-]\d{2}:\d{2})$/i.test(rawStr) &&
            /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(rawStr)
          ) {
            postData.date = rawStr;
          }
          postData.status = req.body.status === "publish" ? "publish" : "future";
        }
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

      // If WP rejects unregistered custom SEO meta keys, strip meta and retry cleanly
      if (!wpRes.ok && postData.meta && (wpRes.status === 400 || wpRes.status === 403 || String(data?.message || "").toLowerCase().includes("meta"))) {
        console.warn(`[WP] SEO meta rejected (${data?.message}), retrying without meta payload...`);
        delete postData.meta;
        const retryMetaController = new AbortController();
        const retryMetaTimeout = setTimeout(() => retryMetaController.abort(), 120000);
        wpRes = await fetch(url, {
          method,
          headers,
          signal: retryMetaController.signal,
          body: JSON.stringify(postData),
        });
        clearTimeout(retryMetaTimeout);
        data = await wpRes.json();
      }
      
      // Handle the specific "not allowed to assign terms" error
      if (!wpRes.ok && data.message && (
        data.message.toLowerCase().includes("not allowed to assign") || 
        data.message.toLowerCase().includes("cannot assign") ||
        data.code === "rest_cannot_assign_term" ||
        data.code === "rest_forbidden_term"
      )) {
        console.warn(`[WP] Permission error assigning terms. Retrying without taxonomy terms... Original Error: ${data.message}`);
        const postDataWithoutTerms = { ...postData };
        if (wpEndpoints.categoryTaxonomy) delete postDataWithoutTerms[wpEndpoints.categoryTaxonomy];
        if (wpEndpoints.tagTaxonomy) delete postDataWithoutTerms[wpEndpoints.tagTaxonomy];
        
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

      // If WP rejects assigning another author (e.g. non-editor credentials or non-existent user ID), retry without explicit author
      if (!wpRes.ok && postData.author && (
        data?.code === "rest_cannot_edit_others" ||
        data?.code === "rest_invalid_author" ||
        String(data?.message || "").toLowerCase().includes("author")
      )) {
        console.warn(`[WP] Author assignment (${postData.author}) rejected (${data?.message}), retrying with authenticated WP user...`);
        delete postData.author;

        const retryAuthorController = new AbortController();
        const retryAuthorTimeout = setTimeout(() => retryAuthorController.abort(), 120000);
        wpRes = await fetch(url, {
          method,
          headers,
          signal: retryAuthorController.signal,
          body: JSON.stringify(postData),
        });
        clearTimeout(retryAuthorTimeout);
        data = await wpRes.json();
      }

      if (!wpRes.ok) {
        console.warn(`WP API Error (${wpRes.status}): ${data?.code || "unknown"} - ${data?.message || wpRes.statusText}`);
        let message = data?.message || `Failed to ${method === "PUT" ? "update" : "publish"} to WordPress`;
        if (wpRes.status === 401 || wpRes.status === 403) {
          const roleNote = detectedRoles.length > 0 ? ` Detected role: ${detectedRoles.join(", ")}.` : "";
          message = `${message}.${roleNote} Ensure the WordPress account uses a valid Application Password and has Author, Editor, or Administrator permissions.`;
        }
        const err: any = new Error(message);
        err.statusCode = wpRes.status;
        throw err;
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
          })
            .then(async (tgRes) => {
              if (!tgRes.ok) {
                const body = await tgRes.text().catch(() => "");
                console.warn(`Telegram Share failed (${tgRes.status}):`, body.slice(0, 200));
              }
            })
            .catch(e => console.error("Telegram Share Error:", e));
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
          })
            .then(async (fbRes) => {
              if (!fbRes.ok) {
                const body = await fbRes.text().catch(() => "");
                console.warn(`Facebook Share failed (${fbRes.status}):`, body.slice(0, 200));
              }
            })
            .catch(e => console.error("Facebook Share Error:", e));
        }

        // X (Twitter) - Requires more complex auth, placeholder for now
        if (socialMedia.twitter?.apiKey) {
          console.log("X (Twitter) sharing initiated (placeholder)");
        }
      }

      if (
        (postData.status === "publish" || status === "publish") &&
        !req.body.scheduledAt &&
        isLivePublishedPermalink(data.link) &&
        req.body.userId &&
        isValidUserId(String(req.body.userId))
      ) {
        try {
          const siteHost = normalizeCatalogHost(cleanUrl);
          upsertPublishedCatalogEntries([
            {
              userId: String(req.body.userId),
              siteId: String(req.body.siteId || siteHost),
              siteName: String(req.body.siteName || siteHost),
              siteHost,
              wpPostId: data.id != null ? String(data.id) : null,
              postType: wpEndpoints.type === "docs" ? "doc" : wpEndpoints.type === "pages" ? "page" : "post",
              title: String(title || ""),
              url: String(data.link),
              excerpt: String(excerpt || ""),
              categories: Array.isArray(categories) ? categories : [],
              tags: Array.isArray(tags) ? tags : [],
              grade: req.body.hierarchy?.grade || undefined,
              source: req.body.catalogSource || "eduauto_publish",
              publishedAt: Date.now(),
            },
          ]);
        } catch (catErr) {
          console.warn("Catalog upsert notice after WP publish:", catErr);
        }
      }

      let indexNowResult: any = null;
      if (
        (postData.status === "publish" || status === "publish") &&
        !req.body.scheduledAt &&
        isLivePublishedPermalink(data.link) &&
        indexNowKey &&
        autoIndexNow !== false
      ) {
        try {
          indexNowResult = await submitIndexNowAndPingSitemap({
            urls: [String(data.link)],
            siteUrl: cleanUrl,
            indexNowKey: String(indexNowKey),
            sitemapUrl: sitemapUrl ? String(sitemapUrl) : undefined,
          });
        } catch (idxErr: any) {
          console.warn("IndexNow auto-ping notice:", idxErr?.message || idxErr);
        }
      }

      res.json({
        success: true,
        postUrl: data.link,
        wpPostId: data.id != null ? String(data.id) : null,
        indexNow: indexNowResult,
      });
    } catch (error: any) {
      console.warn("WP Publish Error:", error?.message || error);
      let errorMessage = error.message || "Internal server error";
      if (errorMessage.toLowerCase().includes("fetch failed") || error.name === "TypeError") {
        errorMessage = "WordPress server is unreachable. Please verify your WordPress URL and ensure your site is online.";
      }
      const statusCode = error?.statusCode && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
      res.status(statusCode).json({ error: errorMessage });
    }
  }

  app.post("/api/publish", publishHandler);
  app.post("/api/wp-publish", publishHandler);

  app.post("/api/wp-upload", async (req, res) => {
    const { wpUrl, username, password, fileData, fileName, mimeType, alt_text, caption, description, tags, title } = req.body;
    if (!wpUrl || !username || !password || !fileData) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    try {
      let base64Data = fileData;
      let finalMimeType = mimeType || "application/octet-stream";

      if (fileData.startsWith("data:")) {
        const matches = fileData.match(/^data:([^;]+);base64,(.+)$/);
        if (matches) {
          finalMimeType = matches[1];
          base64Data = matches[2];
        } else {
          base64Data = fileData.includes(',') ? fileData.split(',')[1] : fileData;
        }
      } else if (fileData.includes(',')) {
        base64Data = fileData.split(',')[1];
      }

      const buffer = Buffer.from(base64Data, "base64");
      const result = await uploadBufferToWordPress({
        wpUrl: String(wpUrl),
        username: String(username),
        appPassword: String(password),
        buffer,
        fileName: String(fileName || "file.bin"),
        mimeType: finalMimeType,
        meta: { title, alt_text, caption, description, tags },
      });

      res.json(result);
    } catch (error: any) {
      console.warn("WP Upload Error:", error?.message || error);
      const statusCode = error?.statusCode && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
      res.status(statusCode).json({ error: error.message || "Failed to upload to WordPress", errorCode: error?.errorCode });
    }
  });

  // ===============================================================
  // Resumable Chunked Upload Sessions & Background Sync Worker
  // ===============================================================
  app.get("/api/upload-sessions", (req, res) => {
    const userId = typeof req.query.userId === "string" ? req.query.userId.trim() : "";
    if (!userId || !isValidUserId(userId)) {
      return res.status(400).json({ error: "Missing or invalid userId." });
    }
    res.json({ sessions: listUploadSessions(userId) });
  });

  app.post("/api/upload-sessions", (req, res) => {
    try {
      const {
        sessionId,
        userId,
        siteId,
        siteName,
        fileName,
        mimeType,
        fileSize,
        chunkSize,
        totalChunks,
        wpUrl,
        username,
        appPassword,
        meta,
      } = req.body || {};

      const session = createUploadSession({
        sessionId,
        userId,
        siteId,
        siteName,
        fileName,
        mimeType,
        fileSize: Number(fileSize),
        chunkSize: Number(chunkSize || 1536 * 1024),
        totalChunks: Number(totalChunks || 1),
        wpUrl,
        username,
        appPassword,
        meta,
      });
      res.status(201).json({ session });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed to initialize upload session." });
    }
  });

  app.get("/api/upload-sessions/:sessionId", (req, res) => {
    const userId = typeof req.query.userId === "string" ? req.query.userId.trim() : undefined;
    const session = getUploadSession(req.params.sessionId, userId);
    if (!session) return res.status(404).json({ error: "Upload session not found." });
    res.json({ session });
  });

  app.put(
    "/api/upload-sessions/:sessionId/chunk/:index",
    express.raw({ type: "*/*", limit: "5mb" }),
    (req, res) => {
      try {
        const chunkIndex = Number(req.params.index);
        const bodyBuffer = Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.from(req.body || "");
        if (!bodyBuffer || bodyBuffer.length === 0) {
          return res.status(400).json({ error: "Empty upload chunk." });
        }
        const session = writeUploadChunk({
          sessionId: req.params.sessionId,
          chunkIndex,
          data: bodyBuffer,
        });
        res.json({ ok: true, session });
      } catch (err: any) {
        res.status(400).json({ error: err?.message || "Failed to write upload chunk." });
      }
    }
  );

  app.post("/api/upload-sessions/:sessionId/complete", async (req, res) => {
    try {
      const wait = Boolean(req.body?.wait);
      const session = await completeUploadSession(req.params.sessionId, { wait });
      res.json({ session });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed to finalize upload session." });
    }
  });

  app.delete("/api/upload-sessions/:sessionId", (req, res) => {
    const userId = typeof req.query.userId === "string" ? req.query.userId.trim() : "";
    if (!userId || !isValidUserId(userId)) {
      return res.status(400).json({ error: "Missing or invalid userId." });
    }
    const ok = cancelUploadSession(req.params.sessionId, userId);
    if (!ok) return res.status(404).json({ error: "Upload session not found." });
    res.json({ success: true });
  });

  app.get("/api/upload-sync-sw.js", (_req, res) => {
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Service-Worker-Allowed", "/api/upload-sessions/");
    res.setHeader("Cache-Control", "no-store");
    res.send(`
self.addEventListener("install", (event) => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function openUploadDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("eduauto_bg_uploads", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("uploads")) {
        db.createObjectStore("uploads", { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function getAllUploads(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("uploads", "readonly");
    const req = tx.objectStore("uploads").getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

function putUpload(db, item) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("uploads", "readwrite");
    const req = tx.objectStore("uploads").put(item);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function processBackgroundUploadQueue() {
  const db = await openUploadDb();
  const items = await getAllUploads(db);
  const pending = items.filter((item) =>
    item &&
    item.fileBlob &&
    (item.status === "queued" ||
      item.status === "uploading" ||
      item.status === "paused_bg" ||
      item.status === "retrying" ||
      item.status === "queued_wp" ||
      item.status === "uploading_wp")
  );

  let completedCount = 0;

  for (const item of pending) {
    try {
      let sessionId = item.sessionId;
      if (!sessionId) {
        const createRes = await fetch("/api/upload-sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            userId: item.userId,
            siteId: item.siteId,
            siteName: item.siteName,
            fileName: item.fileName,
            mimeType: item.mimeType,
            fileSize: item.fileSize,
            chunkSize: item.chunkSize,
            totalChunks: item.totalChunks,
            wpUrl: item.wpSite && item.wpSite.wpUrl,
            username: item.wpSite && item.wpSite.username,
            appPassword: item.wpSite && item.wpSite.appPassword,
          }),
        });
        if (!createRes.ok) throw new Error("Session creation failed");
        const created = await createRes.json();
        sessionId = created.session && created.session.id;
        item.sessionId = sessionId;
        item.uploadedChunks = (created.session && created.session.uploadedChunks) || [];
        await putUpload(db, item);
      }

      const uploadedSet = new Set(item.uploadedChunks || []);
      const chunkSize = item.chunkSize || 1536 * 1024;
      const totalChunks = item.totalChunks || 1;

      if (item.status !== "queued_wp" && item.status !== "uploading_wp") {
        item.status = "uploading";
        await putUpload(db, item);

        for (let idx = 0; idx < totalChunks; idx++) {
          if (uploadedSet.has(idx)) continue;
          const start = idx * chunkSize;
          const end = Math.min(item.fileSize, start + chunkSize);
          const slice = item.fileBlob.slice(start, end);

          const chunkRes = await fetch("/api/upload-sessions/" + encodeURIComponent(sessionId) + "/chunk/" + idx, {
            method: "PUT",
            headers: { "Content-Type": "application/octet-stream" },
            body: slice,
          });
          if (!chunkRes.ok) throw new Error("Chunk " + idx + " failed");
          const chunkData = await chunkRes.json();
          uploadedSet.add(idx);
          item.uploadedChunks = Array.from(uploadedSet);
          item.uploadedBytes = (chunkData.session && chunkData.session.uploadedBytes) || end;
          item.progressPct = Math.min(95, Math.round((item.uploadedBytes / Math.max(1, item.fileSize)) * 95));
          item.updatedAt = Date.now();
          await putUpload(db, item);
        }

        const completeRes = await fetch("/api/upload-sessions/" + encodeURIComponent(sessionId) + "/complete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ wait: true }),
        });
        const compData = await completeRes.json().catch(() => ({}));
        if (!completeRes.ok || !compData.session) {
          throw new Error((compData && compData.error) || "Finalize failed");
        }

        if (compData.session.status === "completed" && compData.session.wpUrl) {
          item.status = "completed";
          item.wpUrl = compData.session.wpUrl;
          item.progressPct = 100;
          item.uploadedBytes = item.fileSize;
          item.fileBlob = null;
          item.updatedAt = Date.now();
          await putUpload(db, item);
          completedCount++;
        } else if (compData.session.status === "failed") {
          item.status = "failed";
          item.error = compData.session.error || "WordPress transfer failed";
          item.errorCode = compData.session.errorCode;
          item.updatedAt = Date.now();
          await putUpload(db, item);
        } else {
          item.status = compData.session.status || "queued_wp";
          item.progressPct = 97;
          item.updatedAt = Date.now();
          await putUpload(db, item);
        }
      }
    } catch (err) {
      item.status = "paused_bg";
      item.error = err && err.message ? err.message : "Background upload paused — will retry";
      item.updatedAt = Date.now();
      await putUpload(db, item);
      throw err;
    }
  }

  if (completedCount > 0 && self.registration && self.registration.showNotification && typeof Notification !== "undefined" && Notification.permission === "granted") {
    await self.registration.showNotification("EduAuto Upload Complete", {
      body: completedCount === 1 ? "1 resource file finished uploading in the background." : completedCount + " resource files finished uploading in the background.",
      icon: "/pwa-192x192.png",
    });
  }
}

self.addEventListener("sync", (event) => {
  if (event.tag === "eduauto-bg-upload") {
    event.waitUntil(processBackgroundUploadQueue());
  }
});
    `.trim());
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

      const postsController = new AbortController();
      const postsTimeout = setTimeout(() => postsController.abort(), 30000);
      const wpRes = await fetch(`${cleanUrl}/wp-json/wp/v2/posts?per_page=${perPage}&_embed`, {
        headers,
        signal: postsController.signal,
      });
      clearTimeout(postsTimeout);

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

      const syncController = new AbortController();
      const syncTimeout = setTimeout(() => syncController.abort(), 30000);
      const wpRes = await fetch(`${cleanUrl}/wp-json/wp/v2/posts/${wpPostId}?_embed`, {
        headers,
        signal: syncController.signal,
      });
      clearTimeout(syncTimeout);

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
    if (!wpUrl || !username || !password) {
      return res.status(400).json({ error: "Missing WordPress credentials" });
    }
    try {
      const cleanUrl = String(wpUrl).trim().replace(/\/$/, "");
      const auth = Buffer.from(`${String(username).trim()}:${String(password).trim()}`).toString("base64");
      const mediaController = new AbortController();
      const mediaTimeout = setTimeout(() => mediaController.abort(), 30000);
      const response = await fetch(`${cleanUrl}/wp-json/wp/v2/media?per_page=50`, {
        headers: {
          "Authorization": `Basic ${auth}`,
        },
        signal: mediaController.signal,
      });
      clearTimeout(mediaTimeout);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        return res.status(response.status).json({ error: data?.message || `WordPress media fetch failed (HTTP ${response.status})` });
      }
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

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      return res.status(400).json({ error: "Invalid image URL" });
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      return res.status(400).json({ error: "Only http and https URLs are supported" });
    }

    const host = parsedUrl.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const isBlockedHost =
      host === "localhost" ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host.startsWith("127.") ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      host.startsWith("169.254.") ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("fe80");

    if (isBlockedHost) {
      return res.status(400).json({ error: "Private or local addresses are not permitted" });
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000);
      const response = await fetch(parsedUrl.toString(), { signal: controller.signal });
      clearTimeout(timeoutId);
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

  app.get("/api/ai/usage-summary", (req, res) => {
    try {
      const timeframeRaw = typeof req.query.timeframe === "string" ? req.query.timeframe : "7d";
      const timeframe = (["24h", "7d", "30d", "all"].includes(timeframeRaw) ? timeframeRaw : "7d") as "24h" | "7d" | "30d" | "all";
      const userId = typeof req.query.userId === "string" && req.query.userId.trim() ? req.query.userId.trim() : undefined;
      res.json(getUsageSummary({ timeframe, userId }));
    } catch (err: any) {
      res.status(500).json({ error: err?.message || "Failed to load AI usage summary." });
    }
  });

  app.get("/api/ai/check-allowance", (_req, res) => {
    try {
      res.json(getQuotaStatus());
    } catch (err: any) {
      res.status(500).json({ error: err?.message || "Failed to check AI quota." });
    }
  });

  app.post("/api/ai/credit-config", (req, res) => {
    try {
      const {
        creditBalanceUsd,
        creditLimitUsd,
        freeDailyTokenLimit,
        freeDailyRequestLimit,
        preferFreeDailyLimit,
        clearDepletedFlag,
      } = req.body || {};

      const updated = updateCreditConfig({
        ...(typeof creditBalanceUsd === "number" ? { creditBalanceUsd } : {}),
        ...(typeof creditLimitUsd === "number" ? { creditLimitUsd } : {}),
        ...(typeof freeDailyTokenLimit === "number" ? { freeDailyTokenLimit } : {}),
        ...(typeof freeDailyRequestLimit === "number" ? { freeDailyRequestLimit } : {}),
        ...(typeof preferFreeDailyLimit === "boolean" ? { preferFreeDailyLimit } : {}),
        ...(clearDepletedFlag ? { clearDepletedFlag: true } : {}),
      });
      res.json({ creditState: updated, quotaStatus: getQuotaStatus() });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Invalid credit configuration." });
    }
  });

  app.post("/api/ai", async (req, res) => {
    const {
      provider,
      contents,
      model: requestedModel,
      config,
      taskType = "utility",
      thinkingLevel: requestedThinkingLevel,
      userId,
      userEmail,
    } = req.body;
    console.log(`POST /api/ai - Provider: ${provider?.type}, Model: ${requestedModel}, Task: ${taskType}`);
    
    if (!provider) {
      console.error("AI API: No provider specified.");
      return res.status(400).json({ error: "No AI provider specified." });
    }

    let modelName = requestedModel || (provider.models?.[0] || "gemini-3.1-flash-lite");
    if (provider.type === "gemini") {
      modelName = normalizeGeminiModelName(modelName);
    }
    console.log(`AI API: Using model ${modelName}`);

    try {
      if (provider.type === "gemini") {
        const apiKey = provider.apiKey || process.env.GEMINI_API_KEY || process.env.API_KEY;
        if (!apiKey) {
          console.error("AI API: Gemini API key is missing on the server.");
          throw new Error("Gemini API key is missing on the server.");
        }
        
        const genAI = new GoogleGenAI({
          apiKey,
          httpOptions: {
            headers: {
              'User-Agent': 'aistudio-build',
            }
          }
        });
        
        let formattedContents = contents;
        if (typeof contents === 'string') {
          formattedContents = contents;
        } else if (contents.parts) {
          formattedContents = [contents];
        } else if (Array.isArray(contents)) {
          formattedContents = contents;
        } else {
          formattedContents = [{ role: "user", parts: [{ text: JSON.stringify(contents) }] }];
        }

        let sanitizedConfig = config ? { ...config } : undefined;
        if (sanitizedConfig) {
          if (modelName.startsWith("gemini-4-")) {
            delete sanitizedConfig.temperature;
            delete sanitizedConfig.topP;
            delete sanitizedConfig.topK;
            delete sanitizedConfig.candidateCount;
          }
          // Gemini 3/4 models count thinking tokens toward maxOutputTokens; remove tiny caps that starve output
          if (typeof sanitizedConfig.maxOutputTokens === "number" && sanitizedConfig.maxOutputTokens < 2048) {
            delete sanitizedConfig.maxOutputTokens;
          }
        }

        // Prevent gemini-4-hydrogen from defaulting to expensive ThinkingLevel.HIGH
        if (modelName.startsWith("gemini-4-")) {
          if (!sanitizedConfig) sanitizedConfig = {};
          const desiredLevel =
            requestedThinkingLevel === "MEDIUM"
              ? ThinkingLevel.MEDIUM
              : requestedThinkingLevel === "HIGH"
                ? ThinkingLevel.HIGH
                : ThinkingLevel.LOW;
          if (!sanitizedConfig.thinkingConfig?.thinkingLevel) {
            sanitizedConfig.thinkingConfig = {
              ...(sanitizedConfig.thinkingConfig || {}),
              thinkingLevel: desiredLevel,
            };
          } else if (sanitizedConfig.thinkingConfig.thinkingLevel === "MINIMAL") {
            sanitizedConfig.thinkingConfig.thinkingLevel = ThinkingLevel.LOW;
          }
        }

        const response = await genAI.models.generateContent({
          model: modelName,
          contents: formattedContents,
          config: sanitizedConfig
        });

        const parts = response.candidates?.[0]?.content?.parts;
        const hasInlineData = Array.isArray(parts) && parts.some((p: any) => Boolean(p?.inlineData?.data));

        let responseText = "";
        if (!hasInlineData) {
          responseText = response.text || "";
        }
        if (!responseText && Array.isArray(parts)) {
          responseText = parts
            .filter((p: any) => typeof p?.text === "string" && !p?.thought)
            .map((p: any) => p.text)
            .join("")
            .trim();
        }

        if (!responseText && !hasInlineData) {
          const finishReason = response.candidates?.[0]?.finishReason;
          console.warn(`AI API: Empty response from ${modelName}. Finish reason: ${finishReason || "unknown"}`);
          return res.status(502).json({
            error: `AI returned an empty response${finishReason ? ` (reason: ${finishReason})` : ""}. Please try again.`,
          });
        }

        const promptTokens = response.usageMetadata?.promptTokenCount || 0;
        const candidatesTokens = response.usageMetadata?.candidatesTokenCount || 0;
        const totalTokens = promptTokens + candidatesTokens;

        const ledgerEntry = recordServerAiUsage({
          userId: typeof userId === "string" ? userId : undefined,
          userEmail: typeof userEmail === "string" ? userEmail : undefined,
          providerId: provider.id,
          providerName: provider.name,
          model: modelName,
          taskType: typeof taskType === "string" ? taskType : "utility",
          source: "server_proxy",
          promptTokens,
          candidatesTokens,
          totalTokens,
          hasCustomKey: Boolean(provider.apiKey && provider.apiKey.trim().length > 0),
        });

        return res.json({
          text: responseText,
          candidates: hasInlineData ? (response.candidates || []) : [],
          groundingMetadata: response.candidates?.[0]?.groundingMetadata || null,
          model: modelName,
          usage: {
            promptTokens,
            candidatesTokens,
            totalTokens,
            estimatedCost: ledgerEntry.estimatedCost,
            listCost: ledgerEntry.listCost,
            billableTier: ledgerEntry.billableTier,
          },
          quotaStatus: getQuotaStatus(),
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
            max_tokens: config?.maxOutputTokens || 4096,
            ...(config?.systemInstruction ? { system: config.systemInstruction } : {}),
            messages: [{ role: "user", content: typeof contents === "string" ? contents : JSON.stringify(contents) }],
            temperature: config?.temperature || 0.7,
          })
        });

        if (!response.ok) {
          const err = await response.json();
          throw new Error(err.error?.message || `Anthropic API Error: ${response.statusText}`);
        }

        const result = await response.json();
        const promptTokens = result.usage?.input_tokens || 0;
        const candidatesTokens = result.usage?.output_tokens || 0;
        const totalTokens = promptTokens + candidatesTokens;
        const ledgerEntry = recordServerAiUsage({
          userId: typeof userId === "string" ? userId : undefined,
          userEmail: typeof userEmail === "string" ? userEmail : undefined,
          providerId: provider.id,
          providerName: provider.name,
          model: modelName,
          taskType: typeof taskType === "string" ? taskType : "utility",
          source: "server_proxy",
          promptTokens,
          candidatesTokens,
          totalTokens,
          hasCustomKey: true,
        });

        return res.json({
          text: result.content?.[0]?.text || "",
          model: modelName,
          usage: {
            promptTokens,
            candidatesTokens,
            totalTokens,
            estimatedCost: ledgerEntry.estimatedCost,
            listCost: ledgerEntry.listCost,
            billableTier: ledgerEntry.billableTier,
          },
          quotaStatus: getQuotaStatus(),
        });
      }

      if (provider.type === "openai" || provider.type === "groq" || provider.type === "openrouter") {
        const baseUrl = provider.type === "openai" ? "https://api.openai.com/v1" : 
                        provider.type === "groq" ? "https://api.groq.com/openai/v1" :
                        "https://openrouter.ai/api/v1";
        
        if (!provider.apiKey) throw new Error(`${provider.name} API key is missing.`);

        const messagesPayload = [
          ...(config?.systemInstruction ? [{ role: "system", content: config.systemInstruction }] : []),
          { role: "user", content: typeof contents === "string" ? contents : JSON.stringify(contents) }
        ];

        const response = await fetch(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${provider.apiKey}`,
            ...(provider.type === "openrouter" ? { "X-Title": "EduAuto" } : {})
          },
          body: JSON.stringify({
            model: modelName,
            messages: messagesPayload,
            ...(config?.responseMimeType === "application/json" ? { response_format: { type: "json_object" } } : {}),
            max_tokens: config?.maxOutputTokens || 4096,
            temperature: config?.temperature || 0.7,
          })
        });

        if (!response.ok) {
          const err = await response.json();
          throw new Error(err.error?.message || `AI API Error: ${response.statusText}`);
        }

        const result = await response.json();
        const promptTokens = result.usage?.prompt_tokens || 0;
        const candidatesTokens = result.usage?.completion_tokens || 0;
        const totalTokens = result.usage?.total_tokens || (promptTokens + candidatesTokens);
        const ledgerEntry = recordServerAiUsage({
          userId: typeof userId === "string" ? userId : undefined,
          userEmail: typeof userEmail === "string" ? userEmail : undefined,
          providerId: provider.id,
          providerName: provider.name,
          model: modelName,
          taskType: typeof taskType === "string" ? taskType : "utility",
          source: "server_proxy",
          promptTokens,
          candidatesTokens,
          totalTokens,
          hasCustomKey: Boolean(provider.apiKey),
          forcedTier: provider.type === "groq" || modelName.includes(":free") ? "free_daily" : undefined,
        });

        return res.json({
          text: result.choices[0]?.message?.content || "",
          model: modelName,
          usage: {
            promptTokens,
            candidatesTokens,
            totalTokens,
            estimatedCost: ledgerEntry.estimatedCost,
            listCost: ledgerEntry.listCost,
            billableTier: ledgerEntry.billableTier,
          },
          quotaStatus: getQuotaStatus(),
        });
      }

      res.status(400).json({ error: `Unsupported provider type: ${provider.type}` });
    } catch (error: any) {
      console.error("AI API Proxy Error:", error);
      let errorMessage = error.message || "Internal server error during AI call";
      let isCreditDepleted = false;
      let isRateLimited = false;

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
        if (!provider?.apiKey) {
          markServerCreditDepleted();
        }
        errorMessage = "Your prepayment credits are depleted. Please go to AI Studio at https://ai.studio/projects to manage your project and billing. Learn more at https://ai.google.dev/gemini-api/docs/billing#prepay.";
      } else if (lower.includes("resource_exhausted") || lower.includes("quota") || lower.includes("rate limit") || lower.includes("429")) {
        isRateLimited = true;
        markServerRateLimited();
      }

      res.status(isCreditDepleted ? 402 : isRateLimited ? 429 : 500).json({ 
        error: errorMessage, 
        isCreditDepleted, 
        isRateLimited,
        code: isCreditDepleted ? 402 : (isRateLimited ? 429 : 500)
      });
    }
  });

  // ===============================================================
  // Security PIN / Password Confirmation Endpoints
  // ===============================================================
  app.get("/api/security/pin-status", (req, res) => {
    const userId = typeof req.query.userId === "string" ? req.query.userId : "";
    res.json(getPinStatus(userId));
  });

  app.post("/api/security/pin-setup", (req, res) => {
    const { userId, pin, currentPin, requireForDelete, requireForCriticalSettings } = req.body || {};
    const result = setupOrUpdatePin({
      userId,
      pin,
      currentPin,
      requireForDelete,
      requireForCriticalSettings,
    });
    if (!result.ok) {
      return res.status(result.statusCode).json({ error: result.error });
    }
    res.json({ success: true, status: result.status });
  });

  app.post("/api/security/pin-verify", (req, res) => {
    const { userId, pin } = req.body || {};
    const result = verifyUserPin(userId, pin);
    if (!result.ok) {
      return res.status(result.statusCode).json({ verified: false, error: result.error });
    }
    res.json({ verified: true });
  });

  app.post("/api/security/pin-policy", (req, res) => {
    const { userId, currentPin, enabled, requireForDelete, requireForCriticalSettings } = req.body || {};
    const result = updatePinPolicy({
      userId,
      currentPin,
      enabled,
      requireForDelete,
      requireForCriticalSettings,
    });
    if (!result.ok) {
      return res.status(result.statusCode).json({ error: result.error });
    }
    res.json({ success: true, status: result.status });
  });

  app.post("/api/security/pin-remove", (req, res) => {
    const { userId, currentPin } = req.body || {};
    const result = removeUserPin(userId, currentPin);
    if (!result.ok) {
      return res.status(result.statusCode).json({ error: result.error });
    }
    res.json({ success: true, status: getPinStatus(userId) });
  });

  // ===============================================================
  // Server-Side Background Bulk Generation Endpoints
  // ===============================================================
  app.get("/api/bulk-jobs", (req, res) => {
    const userId = typeof req.query.userId === "string" ? req.query.userId : "";
    const includeAll = req.query.all === "true";
    if (!userId) {
      return res.status(400).json({ error: "Missing userId query parameter." });
    }
    res.json({ jobs: listBackgroundBulkJobs(userId, includeAll) });
  });

  app.post("/api/bulk-jobs", (req, res) => {
    try {
      const {
        userId,
        topics,
        batchItems,
        autoAuditFix,
        autoScheduleWp,
        wpSites,
        generationOptions,
        personaId,
        personaInstructions,
        publisherId,
        publisherProfile,
        optimization,
        customGeminiApiKey,
        sourceGapReportId,
      } = req.body || {};
      const job = createBackgroundBulkJob({
        userId,
        topics,
        batchItems,
        autoAuditFix,
        autoScheduleWp,
        wpSites,
        generationOptions,
        personaId,
        personaInstructions,
        publisherId,
        publisherProfile,
        optimization,
        customGeminiApiKey,
        sourceGapReportId,
      });
      res.status(201).json({ job });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed to create background bulk job." });
    }
  });

  app.post("/api/bulk-jobs/:jobId/mark-synced", (req, res) => {
    try {
      const { jobId } = req.params;
      const { userId, syncedItems, isSuperAdmin } = req.body || {};
      const job = markBackgroundJobItemsSynced(
        jobId,
        userId,
        Array.isArray(syncedItems) ? syncedItems : [],
        Boolean(isSuperAdmin)
      );
      if (!job) return res.status(404).json({ error: "Job not found." });
      res.json({ job });
    } catch (err: any) {
      res.status(err?.message === "Forbidden" ? 403 : 400).json({ error: err?.message || "Sync mark failed" });
    }
  });

  app.post("/api/bulk-jobs/:jobId/cancel", (req, res) => {
    try {
      const { jobId } = req.params;
      const { userId, isSuperAdmin } = req.body || {};
      const job = cancelBackgroundBulkJob(jobId, userId, Boolean(isSuperAdmin));
      if (!job) return res.status(404).json({ error: "Job not found." });
      res.json({ job });
    } catch (err: any) {
      res.status(err?.message === "Forbidden" ? 403 : 400).json({ error: err?.message || "Cancel failed" });
    }
  });

  app.delete("/api/bulk-jobs/:jobId", (req, res) => {
    try {
      const { jobId } = req.params;
      const userId = typeof req.query.userId === "string" ? req.query.userId : "";
      const isSuperAdmin = req.query.isSuperAdmin === "true";
      const ok = deleteBackgroundBulkJob(jobId, userId, isSuperAdmin);
      if (!ok) return res.status(404).json({ error: "Job not found." });
      res.json({ success: true });
    } catch (err: any) {
      res.status(err?.message === "Forbidden" ? 403 : 400).json({ error: err?.message || "Delete failed" });
    }
  });

  // ===============================================================
  // Curriculum Notes-to-Posts Pipeline Endpoints (PDF, DOCX, XLSX, PPTX)
  // ===============================================================
  const notesUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 60 * 1024 * 1024 },
  });

  app.post("/api/notes/extract", notesUpload.single("file"), async (req: any, res) => {
    try {
      const file = req.file;
      const userId = typeof req.body?.userId === "string" ? req.body.userId.trim() : "";
      if (!userId) {
        return res.status(400).json({ error: "Missing userId." });
      }
      if (!file || !file.buffer) {
        return res.status(400).json({ error: "No curriculum file uploaded." });
      }
      const session = await extractDocumentSession({
        userId,
        fileName: file.originalname || "curriculum-notes.pdf",
        fileBuffer: file.buffer,
        levelOverride: typeof req.body?.level === "string" ? req.body.level : undefined,
        subjectOverride: typeof req.body?.subject === "string" ? req.body.subject : undefined,
        resourceTypeOverride: typeof req.body?.resourceType === "string" ? req.body.resourceType : undefined,
        schoolLevelOverride: typeof req.body?.schoolLevel === "string" ? req.body.schoolLevel : undefined,
        splitMode:
          req.body?.splitMode === "strands" || req.body?.splitMode === "compact_sections"
            ? req.body.splitMode
            : "sub_strands",
        autoMergeShortUnits:
          req.body?.autoMergeShortUnits === "true" || req.body?.autoMergeShortUnits === true,
        autoMergeMinWords: req.body?.autoMergeMinWords ? Number(req.body.autoMergeMinWords) : undefined,
      });
      res.status(201).json({ session });
    } catch (err: any) {
      console.error("[Notes Extract] Error:", err);
      res.status(400).json({ error: err?.message || "Failed to extract document." });
    }
  });

  app.get("/api/notes/sessions", (req, res) => {
    const userId = typeof req.query.userId === "string" ? req.query.userId : "";
    const includeAll = req.query.all === "true";
    if (!userId) return res.status(400).json({ error: "Missing userId query parameter." });
    res.json({ sessions: listStoredSessions(userId, includeAll) });
  });

  app.patch("/api/notes/sessions/:sessionId", (req, res) => {
    try {
      const { sessionId } = req.params;
      const {
        userId,
        isSuperAdmin,
        level,
        subject,
        hierarchy,
        units,
        mergeUnitIdWithPrevious,
        autoMergeMinWords,
      } = req.body || {};
      const session = updateSessionUnitsConfig(
        sessionId,
        userId,
        {
          level,
          subject,
          hierarchy,
          units,
          mergeUnitIdWithPrevious,
          autoMergeMinWords:
            typeof autoMergeMinWords === "number" && Number.isFinite(autoMergeMinWords)
              ? autoMergeMinWords
              : undefined,
        },
        Boolean(isSuperAdmin)
      );
      if (!session) return res.status(404).json({ error: "Extraction session not found." });
      res.json({ session });
    } catch (err: any) {
      res.status(err?.message === "Forbidden" ? 403 : 400).json({ error: err?.message || "Failed to update session." });
    }
  });

  app.get("/api/notes-media/:sessionId/:fileName", (req, res) => {
    const { sessionId, fileName } = req.params;
    const safePath = resolveSafeMediaPath(sessionId, fileName);
    if (!safePath) return res.status(400).send("Invalid media path");
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.sendFile(safePath, (err) => {
      if (err && !res.headersSent) {
        res.status(404).send("Media not found");
      }
    });
  });

  app.get("/api/notes-jobs", (req, res) => {
    const userId = typeof req.query.userId === "string" ? req.query.userId : "";
    const includeAll = req.query.all === "true";
    if (!userId) return res.status(400).json({ error: "Missing userId query parameter." });
    res.json({ jobs: listNotesGenerationJobs(userId, includeAll) });
  });

  app.post("/api/notes-jobs", (req, res) => {
    try {
      const {
        userId,
        sessionId,
        siteName,
        targetSiteId,
        urlBasePrefix,
        destination,
        hierarchy,
        publishMode,
        publisherId,
        publisherProfile,
        personaId,
        personaInstructions,
        modelMode,
        optimization,
        customGeminiApiKey,
      } = req.body || {};
      const job = createNotesGenerationJob({
        userId,
        sessionId,
        siteName,
        targetSiteId,
        urlBasePrefix,
        destination,
        hierarchy,
        publishMode,
        publisherId,
        publisherProfile,
        personaId,
        personaInstructions,
        modelMode,
        optimization,
        customGeminiApiKey,
      });
      res.status(201).json({ job });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed to start Notes-to-Posts job." });
    }
  });

  app.post("/api/notes-jobs/:jobId/mark-synced", (req, res) => {
    try {
      const { jobId } = req.params;
      const { userId, syncedItems, isSuperAdmin } = req.body || {};
      const job = markNotesUnitsSynced(
        jobId,
        userId,
        Array.isArray(syncedItems) ? syncedItems : [],
        Boolean(isSuperAdmin)
      );
      if (!job) return res.status(404).json({ error: "Notes job not found." });
      res.json({ job });
    } catch (err: any) {
      res.status(err?.message === "Forbidden" ? 403 : 400).json({ error: err?.message || "Failed to mark synced." });
    }
  });

  app.post("/api/notes-jobs/:jobId/cancel", (req, res) => {
    try {
      const { jobId } = req.params;
      const { userId, isSuperAdmin } = req.body || {};
      const job = cancelNotesGenerationJob(jobId, userId, Boolean(isSuperAdmin));
      if (!job) return res.status(404).json({ error: "Notes job not found." });
      res.json({ job });
    } catch (err: any) {
      res.status(err?.message === "Forbidden" ? 403 : 400).json({ error: err?.message || "Failed to cancel job." });
    }
  });

  app.delete("/api/notes-jobs/:jobId", (req, res) => {
    try {
      const { jobId } = req.params;
      const userId = typeof req.query.userId === "string" ? req.query.userId : "";
      const isSuperAdmin = req.query.isSuperAdmin === "true";
      const ok = deleteNotesGenerationJob(jobId, userId, isSuperAdmin);
      if (!ok) return res.status(404).json({ error: "Notes job not found." });
      res.json({ success: true });
    } catch (err: any) {
      res.status(err?.message === "Forbidden" ? 403 : 400).json({ error: err?.message || "Failed to delete job." });
    }
  });

  app.post("/api/notes-jobs/:jobId/publish-wp", async (req, res) => {
    try {
      const { jobId } = req.params;
      const {
        userId,
        wpSite,
        publishStatus,
        unitIds,
        destinationOverride,
        hierarchyOverride,
        isSuperAdmin,
      } = req.body || {};
      if (!userId || !wpSite) {
        return res.status(400).json({ error: "Missing userId or WordPress site configuration." });
      }
      const result = await publishNotesJobSeriesToWp({
        jobId,
        userId,
        wpSite,
        publishStatus: publishStatus === "publish" ? "publish" : "draft",
        unitIds: Array.isArray(unitIds) ? unitIds : undefined,
        destinationOverride,
        hierarchyOverride,
        isSuperAdmin: Boolean(isSuperAdmin),
      });
      res.json(result);
    } catch (err: any) {
      res.status(err?.message === "Forbidden" ? 403 : 400).json({ error: err?.message || "Failed to publish series." });
    }
  });

  // ===============================================================
  // Published Catalog (Verified WordPress URLs for Internal Linking)
  // ===============================================================
  app.get("/api/catalog", (req, res) => {
    const userId = typeof req.query.userId === "string" ? req.query.userId : "";
    const isSuperAdmin = req.query.all === "true";
    if (!userId || !isValidUserId(userId)) {
      return res.status(400).json({ error: "Missing or invalid userId query parameter." });
    }
    const entries = listPublishedCatalog({
      userId,
      isSuperAdmin,
      siteHost: typeof req.query.siteHost === "string" ? req.query.siteHost : undefined,
      siteId: typeof req.query.siteId === "string" ? req.query.siteId : undefined,
      category: typeof req.query.category === "string" ? req.query.category : undefined,
      tag: typeof req.query.tag === "string" ? req.query.tag : undefined,
      grade: typeof req.query.grade === "string" ? req.query.grade : undefined,
      postType: typeof req.query.postType === "string" ? req.query.postType : undefined,
      search: typeof req.query.search === "string" ? req.query.search : undefined,
    });
    res.json({ entries });
  });

  app.post("/api/catalog/upsert", (req, res) => {
    try {
      const { userId, entries, entry } = req.body || {};
      if (!userId || !isValidUserId(String(userId))) {
        return res.status(400).json({ error: "Missing or invalid userId." });
      }
      const list = Array.isArray(entries) ? entries : entry ? [entry] : [];
      const stamped = list.map((item: any) => ({
        ...item,
        userId: String(userId),
      }));
      const saved = upsertPublishedCatalogEntries(stamped);
      res.json({ entries: saved });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed to update published catalog." });
    }
  });

  app.post("/api/catalog/sync-wp", async (req, res) => {
    try {
      const { userId, wpSite, maxPerType } = req.body || {};
      if (!userId || !isValidUserId(String(userId)) || !wpSite?.wpUrl) {
        return res.status(400).json({ error: "Missing valid userId or WordPress site details." });
      }
      const result = await syncWpSiteToCatalog({
        userId: String(userId),
        wpSite,
        maxPerType: typeof maxPerType === "number" ? maxPerType : 80,
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed to sync WordPress catalog." });
    }
  });

  app.delete("/api/catalog/:id", (req, res) => {
    try {
      const { id } = req.params;
      const userId = typeof req.query.userId === "string" ? req.query.userId : "";
      const isSuperAdmin = req.query.isSuperAdmin === "true";
      if (!userId || !isValidUserId(userId)) {
        return res.status(400).json({ error: "Missing or invalid userId." });
      }
      const ok = deletePublishedCatalogEntry(id, userId, isSuperAdmin);
      if (!ok) return res.status(404).json({ error: "Catalog entry not found." });
      res.json({ success: true });
    } catch (err: any) {
      res.status(err?.message === "Forbidden" ? 403 : 400).json({
        error: err?.message || "Failed to delete catalog entry.",
      });
    }
  });

  // ===============================================================
  // Advanced SEO, Indexing, GSC Analytics & Maintenance Routes
  // ===============================================================
  app.post("/api/seo/ping-index", async (req, res) => {
    try {
      const { urls, siteUrl, indexNowKey, sitemapUrl } = req.body || {};
      if (!siteUrl || !Array.isArray(urls) || urls.length === 0) {
        return res.status(400).json({ error: "Missing siteUrl or urls array." });
      }
      const result = await submitIndexNowAndPingSitemap({
        urls: urls.map((u: any) => String(u)),
        siteUrl: String(siteUrl),
        indexNowKey: indexNowKey ? String(indexNowKey) : undefined,
        sitemapUrl: sitemapUrl ? String(sitemapUrl) : undefined,
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed to submit IndexNow ping." });
    }
  });

  app.post("/api/seo/reverse-interlink-scan", async (req, res) => {
    try {
      const { wpSite, targetTitle, targetUrl, keywords, maxResults } = req.body || {};
      if (!wpSite?.wpUrl || !targetTitle || !targetUrl) {
        return res.status(400).json({ error: "Missing wpSite, targetTitle, or targetUrl." });
      }
      const candidates = await scanReverseInterlinkCandidates({
        wpSite,
        targetTitle: String(targetTitle),
        targetUrl: String(targetUrl),
        keywords: Array.isArray(keywords) ? keywords : [],
        maxResults: typeof maxResults === "number" ? maxResults : 8,
      });
      res.json({ candidates });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed to scan reverse interlink candidates." });
    }
  });

  app.post("/api/seo/reverse-interlink-apply", async (req, res) => {
    try {
      const { wpSite, targetTitle, targetUrl, items, calloutHeading } = req.body || {};
      if (!wpSite?.wpUrl || !targetTitle || !targetUrl || !Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: "Missing wpSite, targetTitle, targetUrl, or items." });
      }
      const result = await applyReverseInterlinks({
        wpSite,
        targetTitle: String(targetTitle),
        targetUrl: String(targetUrl),
        items,
        calloutHeading: calloutHeading ? String(calloutHeading) : undefined,
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed to apply reverse internal links." });
    }
  });

  app.post("/api/seo/wp-audit-links", async (req, res) => {
    try {
      const { wpSite, maxPosts } = req.body || {};
      if (!wpSite?.wpUrl || !wpSite?.username || !wpSite?.appPassword) {
        return res.status(400).json({ error: "Missing WordPress site credentials." });
      }
      const report = await auditWpSiteLinks({
        wpSite,
        maxPosts: typeof maxPosts === "number" ? maxPosts : 20,
      });
      res.json(report);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed to audit WordPress links." });
    }
  });

  app.post("/api/seo/wp-repair-post", async (req, res) => {
    try {
      const { wpSite, wpPostId, restBase, catalogEntries } = req.body || {};
      if (!wpSite?.wpUrl || !wpPostId) {
        return res.status(400).json({ error: "Missing wpSite or wpPostId." });
      }
      const result = await repairWpPostIssues({
        wpSite,
        wpPostId: String(wpPostId),
        restBase: String(restBase || "posts"),
        catalogEntries: Array.isArray(catalogEntries) ? catalogEntries : undefined,
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed to repair WordPress post." });
    }
  });

  app.post("/api/gsc/analytics", async (req, res) => {
    try {
      const authHeader = req.headers.authorization || "";
      const bearerToken = authHeader.toLowerCase().startsWith("bearer ")
        ? authHeader.slice(7).trim()
        : "";
      const accessToken = bearerToken || String(req.body?.accessToken || "").trim();
      const siteUrl = String(req.body?.siteUrl || "").trim();
      const periodDays = typeof req.body?.periodDays === "number" ? req.body.periodDays : 28;

      if (!accessToken || !siteUrl) {
        return res.status(400).json({ error: "Missing Google Search Console OAuth access token or siteUrl." });
      }
      const report = await fetchGscAnalytics({
        accessToken,
        siteUrl,
        periodDays,
      });
      res.json(report);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed to fetch Google Search Console analytics." });
    }
  });

  app.post("/api/seo/cross-site-rewrite", async (req, res) => {
    try {
      const { title, content, excerpt, seoKeywords, targetSiteName, customGeminiApiKey } = req.body || {};
      if (!title || !content || !targetSiteName) {
        return res.status(400).json({ error: "Missing title, content, or targetSiteName." });
      }
      const rewritten = await generateCrossSiteRewrite({
        title: String(title),
        content: String(content),
        excerpt: excerpt ? String(excerpt) : "",
        seoKeywords: Array.isArray(seoKeywords) ? seoKeywords : [],
        targetSiteName: String(targetSiteName),
        apiKey: customGeminiApiKey ? String(customGeminiApiKey) : undefined,
      });
      res.json(rewritten);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || "Cross-site rewrite failed." });
    }
  });

  app.post("/api/seo/annual-refresh", async (req, res) => {
    try {
      const { title, content, excerpt, seoTitle, urlSlug, targetYear, customGeminiApiKey } = req.body || {};
      if (!title || !content || !targetYear) {
        return res.status(400).json({ error: "Missing title, content, or targetYear." });
      }
      const refreshed = await refreshArticleForTargetYear({
        title: String(title),
        content: String(content),
        excerpt: excerpt ? String(excerpt) : "",
        seoTitle: seoTitle ? String(seoTitle) : undefined,
        urlSlug: urlSlug ? String(urlSlug) : undefined,
        targetYear: String(targetYear),
        apiKey: customGeminiApiKey ? String(customGeminiApiKey) : undefined,
      });
      res.json(refreshed);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || "Annual content refresh failed." });
    }
  });

  // ===============================================================
  // Search Rank & Refresh Intelligence Routes
  // ===============================================================
  app.post("/api/rank-refresh/wp-sync", async (req, res) => {
    try {
      const { wpSite, maxPerType } = req.body || {};
      if (!wpSite?.wpUrl || !wpSite?.username || !wpSite?.appPassword) {
        return res.status(400).json({ error: "Missing WordPress site URL or credentials." });
      }
      const result = await syncWpSiteForRefresh({
        wpSite,
        maxPerType: typeof maxPerType === "number" ? maxPerType : 300,
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed syncing WordPress content." });
    }
  });

  app.post("/api/rank-refresh/gsc-sync", async (req, res) => {
    try {
      const authHeader = req.headers.authorization || "";
      const bearerToken = authHeader.toLowerCase().startsWith("bearer ")
        ? authHeader.slice(7).trim()
        : "";
      const accessToken = bearerToken || String(req.body?.accessToken || "").trim();
      const siteUrl = String(req.body?.siteUrl || "").trim();
      const periodDays: 28 | 90 = Number(req.body?.periodDays) === 90 ? 90 : 28;

      if (!accessToken || !siteUrl) {
        return res.status(400).json({ error: "Missing Google Search Console access token or siteUrl." });
      }
      const result = await fetchGscPageQueryData({
        accessToken,
        siteUrl,
        periodDays,
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Failed fetching Search Console page/query data." });
    }
  });

  app.post("/api/rank-refresh/audit", async (req, res) => {
    try {
      const { opportunity, factSheet, siteInternalCandidates, customGeminiApiKey, userId } = req.body || {};
      if (!opportunity?.url || !opportunity?.title) {
        return res.status(400).json({ error: "Missing opportunity metadata for Stage A audit." });
      }
      const audit = await runRankRefreshStageAAudit({
        opportunity,
        factSheet: factSheet ? String(factSheet) : undefined,
        siteInternalCandidates: Array.isArray(siteInternalCandidates) ? siteInternalCandidates : [],
        customGeminiApiKey: customGeminiApiKey ? String(customGeminiApiKey) : undefined,
        userId: userId ? String(userId) : undefined,
      });
      res.json(audit);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || "Stage A audit failed." });
    }
  });

  app.post("/api/rank-refresh/generate", async (req, res) => {
    try {
      const { wpSite, opportunity, audit, factSheet, editModeOverride, customGeminiApiKey, userId } =
        req.body || {};
      if (!wpSite?.wpUrl || !opportunity?.wpPostId) {
        return res.status(400).json({ error: "Missing wpSite credentials or matched wpPostId." });
      }
      const generated = await runRankRefreshStageBGenerate({
        wpSite,
        opportunity,
        audit,
        factSheet: factSheet ? String(factSheet) : undefined,
        editModeOverride,
        customGeminiApiKey: customGeminiApiKey ? String(customGeminiApiKey) : undefined,
        userId: userId ? String(userId) : undefined,
      });
      res.json(generated);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || "Stage B content generation failed." });
    }
  });

  app.post("/api/rank-refresh/apply-update", async (req, res) => {
    try {
      const { wpSite, wpPostId, endpointBase, title, seoTitle, metaDesc, content, batchId, userId, siteId } =
        req.body || {};
      if (!wpSite?.wpUrl || !wpPostId || !endpointBase || !title || !content || !batchId || !userId || !siteId) {
        return res.status(400).json({
          error: "Missing required fields for strict in-place WordPress update.",
        });
      }
      const result = await applyInPlaceRefreshUpdate({
        wpSite,
        wpPostId: String(wpPostId),
        endpointBase,
        title: String(title),
        seoTitle: seoTitle ? String(seoTitle) : undefined,
        metaDesc: metaDesc ? String(metaDesc) : undefined,
        content: String(content),
        batchId: String(batchId),
        userId: String(userId),
        siteId: String(siteId),
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "In-place WordPress update failed." });
    }
  });

  app.post("/api/rank-refresh/rollback", async (req, res) => {
    try {
      const { wpSite, snapshot } = req.body || {};
      if (!wpSite?.wpUrl || !snapshot?.wpPostId || !snapshot?.endpointBase) {
        return res.status(400).json({ error: "Missing wpSite or snapshot for rollback." });
      }
      const result = await rollbackRefreshSnapshot({
        wpSite,
        snapshot,
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || "Snapshot rollback failed." });
    }
  });

  // Global Error Handler
  app.use((err: any, req: any, res: any, next: any) => {
    console.error("GLOBAL SERVER ERROR:", err);
    res.status(500).json({ error: err.message || "Internal server error" });
  });

  const httpServer = http.createServer(app);
  const disableHmr = process.env.DISABLE_HMR === "true";

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    try {
      const { createServer: createViteServer } = await import("vite");
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: disableHmr ? false : { server: httpServer },
          ...(disableHmr ? { ws: false } : {}),
        },
        appType: "spa",
      });

      if (disableHmr) {
        // Vite 6's @vite/client still attempts a WebSocket connection to port 24678 in middlewareMode
        // even when HMR is disabled, causing "WebSocket closed without opened." in proxied environments.
        // Serve the transformed module with all exports intact (updateStyle, removeStyle, createHotContext)
        // while suppressing the WebSocket connection.
        app.get("/@vite/client", async (_req, res, next) => {
          try {
            const result = await vite.transformRequest("/@vite/client");
            if (!result?.code) {
              return next();
            }
            const patchedCode = result.code
              .replaceAll(
                "await wsTransport.connect(handlers);",
                "return; /* HMR disabled: WebSocket suppressed */"
              )
              .replaceAll(
                "await wsTransport.disconnect();",
                "return; /* HMR disabled */"
              )
              .replaceAll(
                "wsTransport.send(data);",
                "return; /* HMR disabled */"
              )
              .replaceAll(
                "ws.send(JSON.stringify(data));",
                "ws?.readyState === 1 && ws.send(JSON.stringify(data));"
              );

            res.status(200);
            res.setHeader("Content-Type", "application/javascript; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            return res.send(patchedCode);
          } catch {
            return next();
          }
        });
      }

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
    app.use(
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith("index.html") || filePath.endsWith("sw.js") || filePath.endsWith("manifest.webmanifest")) {
            res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
            res.setHeader("Pragma", "no-cache");
            res.setHeader("Expires", "0");
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          }
        },
      })
    );
    app.get("*", (req, res) => {
      // Never serve HTML for missing JS/CSS/media assets or API routes
      if (
        req.path.startsWith("/assets/") ||
        req.path.startsWith("/api/") ||
        /\.(js|mjs|css|map|png|jpg|jpeg|gif|svg|ico|webp|json|webmanifest|woff2?|ttf)$/i.test(req.path)
      ) {
        return res.status(404).send("Not found");
      }
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const server = httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
    resumePendingBackgroundJobs();
    resumePendingNotesJobs();
    resumePendingUploadJobs();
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
