import { slugifyCurriculumText } from "../src/lib/curriculumHierarchy";

export function decodeWpEntities(str: string): string {
  return String(str || "")
    .replace(/&#0*38;|&amp;/gi, "&")
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .trim();
}

export function wpTermsMatchName(wpName: string, targetName: string): boolean {
  return (
    decodeWpEntities(wpName).replace(/\s+/g, " ").toLowerCase() ===
    decodeWpEntities(targetName).replace(/\s+/g, " ").toLowerCase()
  );
}

/**
 * Resolves/creates a single WordPress taxonomy term under an explicit parent term ID,
 * avoiding cross-grade/cross-subject slug collisions while preserving parent->child nesting.
 */
export async function resolveWpTermWithParent(params: {
  cleanWpUrl: string;
  headers: Record<string, string>;
  taxonomy: string;
  name: string;
  parentId?: number;
  parentSlugHint?: string;
  termCache: Map<string, number>;
}): Promise<number | null> {
  const { cleanWpUrl, headers, taxonomy, name, parentId = 0, parentSlugHint = "", termCache } = params;
  const cleanName = String(name || "").trim();
  if (!cleanName || !taxonomy) return null;

  const cacheKey = `${taxonomy}:parent=${parentId}:${cleanName.toLowerCase()}`;
  if (termCache.has(cacheKey)) {
    return termCache.get(cacheKey)!;
  }

  const noCacheHeaders = {
    ...headers,
    "Cache-Control": "no-cache, no-store",
    Pragma: "no-cache",
  };
  const taxPath = encodeURIComponent(taxonomy);
  const baseSlug = slugifyCurriculumText(cleanName, 58) || "term";

  try {
    // 1. Check existing children under exact parentId first
    const byParentRes = await fetch(
      `${cleanWpUrl}/wp-json/wp/v2/${taxPath}?parent=${parentId}&per_page=100`,
      { headers: noCacheHeaders }
    );
    if (byParentRes.ok) {
      const children = (await byParentRes.json().catch(() => [])) as any[];
      if (Array.isArray(children)) {
        const match = children.find((t) => wpTermsMatchName(t?.name || "", cleanName));
        if (match?.id) {
          termCache.set(cacheKey, Number(match.id));
          return Number(match.id);
        }
      }
    }

    // 2. If parentId === 0, also check direct slug lookup
    if (parentId === 0) {
      const slugRes = await fetch(
        `${cleanWpUrl}/wp-json/wp/v2/${taxPath}?slug=${encodeURIComponent(baseSlug)}`,
        { headers: noCacheHeaders }
      );
      if (slugRes.ok) {
        const found = (await slugRes.json().catch(() => [])) as any[];
        if (Array.isArray(found) && found[0]?.id && Number(found[0]?.parent || 0) === 0) {
          termCache.set(cacheKey, Number(found[0].id));
          return Number(found[0].id);
        }
      }
    }

    // 3. Create term under explicit parentId
    const createPayload: Record<string, any> = {
      name: cleanName,
      slug: baseSlug,
    };
    if (parentId > 0) {
      createPayload.parent = parentId;
    }

    const createRes = await fetch(`${cleanWpUrl}/wp-json/wp/v2/${taxPath}`, {
      method: "POST",
      headers,
      body: JSON.stringify(createPayload),
    });

    if (createRes.ok) {
      const created: any = await createRes.json().catch(() => null);
      if (created?.id) {
        termCache.set(cacheKey, Number(created.id));
        return Number(created.id);
      }
    } else {
      const errData: any = await createRes.json().catch(() => ({}));
      const existingId = Number(errData?.term_id || errData?.data?.term_id || 0);

      if (existingId > 0) {
        // Verify whether the colliding existing term already has our expected parentId
        const checkRes = await fetch(
          `${cleanWpUrl}/wp-json/wp/v2/${taxPath}/${existingId}`,
          { headers: noCacheHeaders }
        );
        if (checkRes.ok) {
          const existingTerm: any = await checkRes.json().catch(() => null);
          if (existingTerm?.id && Number(existingTerm.parent || 0) === parentId) {
            termCache.set(cacheKey, Number(existingTerm.id));
            return Number(existingTerm.id);
          }
        }
      }

      // Slug exists globally in WordPress under a different parent (e.g. another Subject's "1.0 Introduction").
      // Create with a clean parent-scoped slug so hierarchy stays strictly nested!
      const suffixSource = parentSlugHint || (parentId > 0 ? `p${parentId}` : taxonomy);
      const suffix = slugifyCurriculumText(suffixSource, 22) || `p${parentId}`;
      const scopedSlug = `${baseSlug.slice(0, 44)}-${suffix}`.replace(/-+/g, "-");

      const retryRes = await fetch(`${cleanWpUrl}/wp-json/wp/v2/${taxPath}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: cleanName,
          slug: scopedSlug,
          ...(parentId > 0 ? { parent: parentId } : {}),
        }),
      });
      if (retryRes.ok) {
        const retryData: any = await retryRes.json().catch(() => null);
        if (retryData?.id) {
          termCache.set(cacheKey, Number(retryData.id));
          return Number(retryData.id);
        }
      } else {
        const retryErr: any = await retryRes.json().catch(() => ({}));
        const retryExistingId = Number(retryErr?.term_id || retryErr?.data?.term_id || 0);
        if (retryExistingId > 0) {
          termCache.set(cacheKey, retryExistingId);
          return retryExistingId;
        }
      }
    }
  } catch (err: any) {
    console.warn(`[WP Taxonomy] Could not resolve "${cleanName}" in ${taxonomy}:`, err?.message || err);
  }

  return null;
}

/**
 * Resolves a strict parent -> child taxonomy chain step-by-step so each term's parent ID
 * points directly to its ancestor (e.g. School Level -> Grade -> Subject -> Strand -> Sub-Strand).
 */
export async function resolveWpHierarchyChain(params: {
  cleanWpUrl: string;
  headers: Record<string, string>;
  taxonomy: string;
  chain: { name: string; level?: string }[];
  termCache: Map<string, number>;
}): Promise<number[]> {
  const { cleanWpUrl, headers, taxonomy, chain, termCache } = params;
  const resolvedIds: number[] = [];
  let parentId = 0;
  let parentHintParts: string[] = [];

  for (const node of chain) {
    const cleanName = String(node?.name || "").trim();
    if (!cleanName) continue;

    const termId = await resolveWpTermWithParent({
      cleanWpUrl,
      headers,
      taxonomy,
      name: cleanName,
      parentId,
      parentSlugHint: parentHintParts.slice(-2).join("-"),
      termCache,
    });

    if (termId) {
      resolvedIds.push(termId);
      parentId = termId;
      parentHintParts.push(cleanName);
    }
  }

  return Array.from(new Set(resolvedIds));
}

export async function resolveWpFlatTerms(params: {
  cleanWpUrl: string;
  headers: Record<string, string>;
  taxonomy: string;
  names: string[];
  termCache: Map<string, number>;
}): Promise<number[]> {
  const { cleanWpUrl, headers, taxonomy, names, termCache } = params;
  const ids: number[] = [];
  for (const name of names) {
    const clean = String(name || "").trim();
    if (!clean) continue;
    const id = await resolveWpTermWithParent({
      cleanWpUrl,
      headers,
      taxonomy,
      name: clean,
      parentId: 0,
      termCache,
    });
    if (id) ids.push(id);
  }
  return Array.from(new Set(ids));
}

/**
 * Finds or creates a parent WordPress Page when publishing a curriculum series to Pages
 * without a pre-existing parentPageId.
 */
export async function ensureWpSeriesParentPage(params: {
  cleanWpUrl: string;
  headers: Record<string, string>;
  title: string;
  slug: string;
  status: "draft" | "publish";
  description?: string;
}): Promise<{ id: number; slug: string; link: string } | null> {
  const { cleanWpUrl, headers, title, slug, status, description } = params;
  const cleanSlug = slugifyCurriculumText(slug, 72);
  if (!cleanSlug) return null;

  try {
    const lookupRes = await fetch(
      `${cleanWpUrl}/wp-json/wp/v2/pages?slug=${encodeURIComponent(cleanSlug)}&status=any`,
      { headers }
    );
    if (lookupRes.ok) {
      const existing = (await lookupRes.json().catch(() => [])) as any[];
      if (Array.isArray(existing) && existing[0]?.id) {
        return {
          id: Number(existing[0].id),
          slug: String(existing[0].slug || cleanSlug),
          link: String(existing[0].link || ""),
        };
      }
    }

    const createRes = await fetch(`${cleanWpUrl}/wp-json/wp/v2/pages`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        title,
        slug: cleanSlug,
        status,
        content: description ? `<p>${description}</p>` : "",
        menu_order: 0,
      }),
    });
    if (createRes.ok) {
      const created: any = await createRes.json().catch(() => null);
      if (created?.id) {
        return {
          id: Number(created.id),
          slug: String(created.slug || cleanSlug),
          link: String(created.link || ""),
        };
      }
    }
  } catch (err: any) {
    console.warn("[WP Pages] Could not ensure series parent page:", err?.message || err);
  }
  return null;
}
