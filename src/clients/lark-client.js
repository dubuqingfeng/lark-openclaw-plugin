import axios from "axios";

export class LarkClient {
  constructor(options = {}) {
    const apiBaseUrl = (options.apiBaseUrl || "").trim();
    if (!apiBaseUrl) {
      throw new Error("lark.apiBaseUrl is required");
    }

    this.apiBaseUrl = apiBaseUrl.replace(/\/+$/, "");
    this.authMode = (options.authMode || "app").toString();
    this.appId = options.appId || "";
    this.appSecret = options.appSecret || "";
    this.accessToken = options.accessToken || "";

    this.http = axios.create({
      baseURL: this.apiBaseUrl,
      timeout: 15000,
    });

    this._token = null;
    this._tokenExpireAtMs = 0;
  }

  async healthCheck() {
    try {
      await this.getAccessToken();
      return { available: true };
    } catch (error) {
      return { available: false, error: error?.message || String(error) };
    }
  }

  async getAccessToken() {
    if (this.authMode === "token") {
      if (!this.accessToken) {
        throw new Error("LARK_AUTH_ERROR: No access token provided");
      }
      return this.accessToken;
    }
    // App mode: prefer tenant_access_token, but allow falling back to a provided token
    // to reduce config footguns (common when users only set LARK_ACCESS_TOKEN).
    if (this.appId && this.appSecret) {
      return await this.getTenantAccessToken();
    }
    if (this.accessToken) {
      return this.accessToken;
    }
    throw new Error(
      "LARK_AUTH_ERROR: Missing lark.appId / lark.appSecret (or set lark.authMode=token and provide lark.accessToken)",
    );
  }

  async getTenantAccessToken() {
    const now = Date.now();
    // Keep a small skew to avoid edge expiry.
    if (this._token && now + 60_000 < this._tokenExpireAtMs) return this._token;

    if (!this.appId || !this.appSecret) {
      throw new Error("LARK_AUTH_ERROR: Missing lark.appId / lark.appSecret");
    }

    const res = await this.http.post(
      "/auth/v3/tenant_access_token/internal",
      {
        app_id: this.appId,
        app_secret: this.appSecret,
      },
      { headers: { "Content-Type": "application/json; charset=utf-8" } },
    );

    const data = res?.data || {};
    if (data.code !== 0 || !data.tenant_access_token) {
      if (data.code === 10013 || data.code === 10014) {
        throw new Error(
          `LARK_AUTH_ERROR: App 认证失败 - ${data.msg || "App ID 或 App Secret 无效"}`,
        );
      }
      throw new Error(
        `Failed to get tenant access token: code=${data.code} msg=${data.msg || "unknown"}`,
      );
    }

    this._token = data.tenant_access_token;
    const expiresInSec = Number(data.expire) || 7200;
    this._tokenExpireAtMs = now + expiresInSec * 1000;
    return this._token;
  }

  async authedRequest(method, url, { params, data, headers } = {}) {
    const token = await this.getAccessToken();
    try {
      const res = await this.http.request({
        method,
        url,
        params,
        data,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(headers || {}),
        },
      });
      const payload = res?.data;
      // Most Lark OpenAPI responses follow { code, msg, data }.
      if (payload && typeof payload === "object" && "code" in payload) {
        if (payload.code !== 0) {
          // A few common auth-related codes seen in practice.
          if (
            payload.code === 99991677 ||
            payload.code === 99991663 ||
            payload.code === 99991664
          ) {
            throw new Error(
              `LARK_AUTH_ERROR: 认证失败 - ${payload.msg || "访问令牌已过期或无效"}`,
            );
          }
          throw new Error(
            `Lark API error: code=${payload.code} msg=${payload.msg || "unknown"}`,
          );
        }
      }
      return payload;
    } catch (error) {
      const status = error?.response?.status;
      if (status === 401) {
        throw new Error("LARK_AUTH_ERROR: 认证失败 (401)，请检查访问令牌是否有效");
      }
      throw error;
    }
  }

  async getDocumentBlocks(documentId, { pageSize = 500 } = {}) {
    const all = [];
    let pageToken = undefined;

    do {
      const params = { page_size: pageSize };
      if (pageToken) params.page_token = pageToken;

      const data = await this.authedRequest(
        "GET",
        `/docx/v1/documents/${encodeURIComponent(documentId)}/blocks`,
        { params },
      );

      const items = data?.data?.items || [];
      all.push(...items);
      pageToken = data?.data?.page_token;
    } while (pageToken);

    return { blocks: all };
  }

  /**
   * Create a new docx document.
   * @param {object} opts
   * @param {string} [opts.title]
   * @param {string} [opts.folderToken] - Optional folder_token to mount the document.
   */
  async createDocument({ title, folderToken } = {}) {
    const payload = {};
    if (title) payload.title = title;
    if (folderToken) payload.folder_token = folderToken;

    const data = await this.authedRequest("POST", "/docx/v1/documents", {
      data: payload,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });

    const doc = data?.data?.document || null;
    if (!doc?.document_id) {
      throw new Error("Failed to create document: missing document_id");
    }
    return doc;
  }

  async appendParagraphs(documentId, paragraphs) {
    const children = paragraphs
      .map((p) => (typeof p === "string" ? p : ""))
      .map((p) => p.replace(/\r\n/g, "\n"))
      .filter((p) => p.trim().length > 0)
      .map((content) => ({
        block_type: 2, // text/paragraph
        text: {
          elements: [
            {
              text_run: {
                content,
                text_element_style: {},
              },
            },
          ],
        },
      }));

    if (children.length === 0) return { ok: true, skipped: true };

    // In docx, the root block_id is usually the document_id.
    const url = `/docx/v1/documents/${encodeURIComponent(documentId)}/blocks/${encodeURIComponent(documentId)}/children`;
    return await this.authedRequest("POST", url, { data: { children } });
  }
}
