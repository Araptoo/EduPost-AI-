import localforage from "localforage";
import LZString from "lz-string";

export const saveDraftsLocally = async (userId: string, drafts: any[]) => {
  try {
    await localforage.setItem(`drafts_${userId}`, drafts);
  } catch (error) {
    console.error("Failed to save drafts locally", error);
  }
};

export const loadDraftsLocally = async (userId: string): Promise<any[] | null> => {
  try {
    const storedData = await localforage.getItem<any>(`drafts_${userId}`);
    if (!storedData) return null;

    if (typeof storedData === 'string') {
      // Legacy compressed data
      let decompressed = LZString.decompressFromUTF16(storedData);
      if (!decompressed) {
        decompressed = LZString.decompress(storedData);
      }
      if (decompressed) {
        const parsed = JSON.parse(decompressed);
        // Migrate to uncompressed format
        await saveDraftsLocally(userId, parsed);
        return parsed;
      }
      return null;
    } else {
      // New uncompressed data
      return storedData;
    }
  } catch (error) {
    console.error("Failed to load local drafts", error);
    return null;
  }
};
