// A small XMLHttpRequest on top of fetch, so the SDK's own React Native EventSource
// (which streams through XHR progress events, as on a phone) runs unchanged under Node.
export class XMLHttpRequest {
  static UNSENT = 0; static OPENED = 1; static HEADERS_RECEIVED = 2; static LOADING = 3; static DONE = 4;
  UNSENT = 0; OPENED = 1; HEADERS_RECEIVED = 2; LOADING = 3; DONE = 4;
  readyState = 0; status = 0; responseText = ''; timeout = 0; withCredentials = false;
  onprogress = null; onreadystatechange = null; onerror = null; onload = null; ontimeout = null;
  #method = 'GET'; #url = ''; #headers = {}; #ac = null;
  open(method, url) { this.#method = method; this.#url = url; this.#set(1); }
  setRequestHeader(k, v) { this.#headers[k] = v; }
  getAllResponseHeaders() { return ''; }
  abort() { this.#ac?.abort(); }
  #set(state) { this.readyState = state; this.onreadystatechange?.(); }
  async send(body) {
    this.#ac = new AbortController();
    try {
      const res = await fetch(this.#url, { method: this.#method, headers: this.#headers, body: body ?? undefined, signal: this.#ac.signal });
      this.status = res.status;
      this.#set(2);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        this.responseText += dec.decode(value, { stream: true });
        if (this.readyState !== 3) this.#set(3);
        this.onprogress?.();
      }
      this.#set(4);
      this.onload?.();
    } catch (e) {
      if (e?.name === 'AbortError') return;
      this.status = 0;
      this.onerror?.(e);
      this.#set(4);
    }
  }
}
