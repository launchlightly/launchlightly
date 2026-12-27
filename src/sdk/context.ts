export function decodeContext(b64: string): Record<string, unknown> | null {
  try {
    const norm = decodeURIComponent(b64).replace(/-/g, '+').replace(/_/g, '/');
    const padded = norm + '==='.slice((norm.length + 3) % 4);
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    const ctx = JSON.parse(new TextDecoder().decode(bytes));
    return ctx && typeof ctx === 'object' ? ctx : null;
  } catch {
    return null;
  }
}

export async function readJsonBody(request: Request): Promise<any> {
  try { return await request.json(); } catch { return null; }
}
