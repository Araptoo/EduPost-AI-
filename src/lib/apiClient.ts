
export async function apiFetch(endpoint: string, options: RequestInit = {}) {
  const url = endpoint.startsWith("http") ? endpoint : (endpoint.startsWith("/") ? endpoint : `/${endpoint}`);
  
  try {
    const response = await fetch(url, options);
    return response;
  } catch (error: any) {
    console.error(`API Fetch Error (${endpoint}):`, error);
    throw error;
  }
}
