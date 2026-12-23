import fetch from "node-fetch";
import { NotesGenerationUnitResult, NotesCurriculumHierarchy, WPSite } from "../src/types";
import { generateNotesDocxBuffer } from "./docxArchiver";

export async function archiveUnitDocxToWpMedia(params: {
  unit: NotesGenerationUnitResult;
  hierarchy: NotesCurriculumHierarchy;
  siteName: string;
  wpSite: WPSite;
  wpPostId?: number | string;
  designTheme?: string;
}): Promise<{ mediaId?: number; mediaUrl?: string }> {
  const { unit, hierarchy, siteName, wpSite, wpPostId, designTheme } = params;
  const wpUrl = wpSite.wpUrl;
  const username = wpSite.username;
  const password = wpSite.appPassword || "";

  if (!wpUrl || !username || !password) {
    return {};
  }

  try {
    const cleanUrl = String(wpUrl).trim().replace(/\/$/, "");
    const auth = Buffer.from(`${String(username).trim()}:${String(password).trim()}`).toString("base64");
    const headers = {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    };

    const docxBuffer = await generateNotesDocxBuffer({
      unit,
      hierarchy,
      siteName,
      wpSite,
      designTheme,
    });

    const grade = hierarchy.grade || "Grade 11";
    const subject = hierarchy.subject || "Curriculum Notes";
    const title = unit.title || "Study Notes";
    const fileName = `${grade}-${subject}-${unit.slug || "notes"}-notes.docx`.toLowerCase().replace(/[^a-z0-9._-]/g, "-");
    const docTitle = `${grade} ${subject} - ${title} - Notes (.docx)`;
    const sourceUuid = unit.unitId || `uuid_${Date.now()}`;
    const unitJsonPayload = JSON.stringify(unit);
    const docDescription = `eduauto_note | eduauto_source_json_id:${sourceUuid} | ${grade} | ${subject} | ${title} | wp_post_id:${wpPostId || "none"} | payload:${Buffer.from(unitJsonPayload).toString("base64")}`;

    const uploadRes = await fetch(`${cleanUrl}/wp-json/wp/v2/media`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
      body: docxBuffer,
    });

    const mediaData: any = await uploadRes.json().catch(() => ({}));
    if (!uploadRes.ok || !mediaData?.id) {
      console.warn("Failed to archive .docx to WP Media Library:", mediaData?.message || uploadRes.statusText);
      return {};
    }

    const mediaId = Number(mediaData.id);
    const mediaUrl = String(mediaData.source_url || mediaData.guid?.rendered || "");

    // Update metadata
    await fetch(`${cleanUrl}/wp-json/wp/v2/media/${mediaId}`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        title: docTitle,
        alt_text: `${grade} • ${subject} • ${title}`,
        description: docDescription,
      }),
    }).catch(() => {});

    return { mediaId, mediaUrl };
  } catch (err) {
    console.warn("Error archiving unit .docx to WP Media Library:", err);
    return {};
  }
}
