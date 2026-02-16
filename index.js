import { buildConfig } from "./src/clients/config.js";
import { LarkClient } from "./src/clients/lark-client.js";
import {
  extractLarkDocLinks,
  buildDocContext,
} from "./src/services/lark-doc.js";
import { ConversationExtractor } from "./src/services/conversation-extractor.js";
import { LarkDocWriter } from "./src/services/lark-doc-writer.js";
import { createServer } from "http";

/**
 * Plugin state
 */
let config = null;
let larkClient = null;
let larkAvailable = false;
let initPromise = null;

// sessionId -> { url, docId, title }
const sessionDocTargets = new Map();

let conversationExtractor = null;
let docWriter = null;

let managementServer = null;
let managementBinding = null; // { host, port }

function maskSecret(s) {
  const v = (s || "").toString();
  if (!v) return "";
  if (v.length <= 6) return "***";
  return `${v.slice(0, 3)}***${v.slice(-3)}`;
}

function parseLarkCommand(prompt) {
  const text = (prompt || "").toString().trim();
  if (!text.toLowerCase().startsWith("/lark")) return null;

  const parts = text.split(/\s+/).filter(Boolean);
  const sub = (parts[1] || "").toLowerCase();

  if (sub === "token") {
    const accessToken = parts[2] || "";
    const apiBaseUrl =
      parts[3] && /^https?:\/\//i.test(parts[3]) ? parts[3] : undefined;
    return { kind: "token", accessToken, apiBaseUrl };
  }

  if (sub === "app") {
    const appId = parts[2] || "";
    const appSecret = parts[3] || "";
    const apiBaseUrl =
      parts[4] && /^https?:\/\//i.test(parts[4]) ? parts[4] : undefined;
    return { kind: "app", appId, appSecret, apiBaseUrl };
  }

  if (sub === "status") return { kind: "status" };

  return { kind: "help" };
}

// Test helper (do not use in runtime code).
export function __test__parseLarkCommand(prompt) {
  return parseLarkCommand(prompt);
}

function deepMerge(target, source) {
  const t = target && typeof target === "object" ? target : {};
  const s = source && typeof source === "object" ? source : {};
  const out = { ...t };
  for (const key of Object.keys(s)) {
    const sv = s[key];
    const tv = t[key];
    if (
      sv &&
      typeof sv === "object" &&
      !Array.isArray(sv) &&
      tv &&
      typeof tv === "object" &&
      !Array.isArray(tv)
    ) {
      out[key] = deepMerge(tv, sv);
    } else {
      out[key] = sv;
    }
  }
  return out;
}

function readJsonBody(req, { maxBytes = 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("Body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      const text = Buffer.concat(chunks).toString("utf-8");
      try {
        resolve(JSON.parse(text));
      } catch (e) {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", (err) => reject(err));
  });
}

function sendJson(res, statusCode, obj) {
  const payload = JSON.stringify(obj ?? {});
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(payload));
  res.end(payload);
}

function authOk(req) {
  const key = (config?.management?.apiKey || "").toString();
  if (!key) return true;
  const got = (req.headers["x-api-key"] || "").toString();
  return got === key;
}

function reconcileManagementServer() {
  const enabled = !!config?.management?.enabled;
  const host = (config?.management?.host || "127.0.0.1").toString();
  const port = Number(config?.management?.port) || 17888;

  // Stop if disabled.
  if (!enabled) {
    if (managementServer) {
      try {
        managementServer.close();
      } catch {}
      managementServer = null;
      managementBinding = null;
      console.log("[OpenClaw Lark] Management API stopped");
    }
    return;
  }

  // Restart if binding changed.
  if (
    managementServer &&
    managementBinding &&
    (managementBinding.host !== host || managementBinding.port !== port)
  ) {
    try {
      managementServer.close();
    } catch {}
    managementServer = null;
    managementBinding = null;
  }

  if (managementServer) return;

  managementServer = createServer(async (req, res) => {
    try {
      if (!authOk(req)) {
        return sendJson(res, 401, { ok: false, error: "Unauthorized" });
      }

      const url = new URL(req.url || "/", `http://${host}:${port}`);
      const { pathname } = url;
      const method = (req.method || "GET").toUpperCase();

      if (method === "GET" && pathname === "/status") {
        return sendJson(res, 200, { ok: true, status: getStatus() });
      }

      if (method === "POST" && pathname === "/config") {
        const body = await readJsonBody(req);
        const result = updateConfig(body);
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      if (method === "POST" && pathname === "/token") {
        const body = await readJsonBody(req);
        const accessToken = body?.accessToken || body?.token || "";
        const apiBaseUrl = body?.apiBaseUrl;
        const result = setAccessToken(accessToken, { apiBaseUrl });
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      if (method === "POST" && pathname === "/app") {
        const body = await readJsonBody(req);
        const appId = body?.appId || "";
        const appSecret = body?.appSecret || "";
        const apiBaseUrl = body?.apiBaseUrl;
        const result = setAppCredentials(appId, appSecret, { apiBaseUrl });
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      if (method === "POST" && pathname === "/shutdown") {
        sendJson(res, 200, { ok: true });
        try {
          managementServer?.close();
        } catch {}
        managementServer = null;
        managementBinding = null;
        console.log("[OpenClaw Lark] Management API stopped via /shutdown");
        return;
      }

      return sendJson(res, 404, { ok: false, error: "Not Found" });
    } catch (error) {
      return sendJson(res, 500, {
        ok: false,
        error: error?.message || String(error),
      });
    }
  });

  managementServer.on("error", (err) => {
    console.warn(
      "[OpenClaw Lark] Management API server error:",
      err?.message || err,
    );
  });

  managementServer.listen(port, host, () => {
    managementBinding = { host, port };
    console.log(
      `[OpenClaw Lark] Management API listening on http://${host}:${port}`,
    );
  });
}

async function ensureInitialized() {
  if (!initPromise) return;
  try {
    await initPromise;
  } catch (error) {
    console.warn(
      "[OpenClaw Lark] Background init failed:",
      error?.message || error,
    );
  }
}

function initializeRuntime(nextConfig) {
  config = nextConfig || buildConfig();

  try {
    larkClient = new LarkClient(config.lark);
  } catch (error) {
    console.error(
      "[OpenClaw Lark] Failed to initialize client:",
      error?.message || error,
    );
    return { ok: false, error: error?.message || String(error) };
  }

  if (!conversationExtractor) {
    conversationExtractor = new ConversationExtractor(config);
  } else {
    conversationExtractor.config = config;
  }

  if (!docWriter) {
    docWriter = new LarkDocWriter(larkClient, config);
  } else {
    docWriter.client = larkClient;
    docWriter.config = config;
  }

  reconcileManagementServer();

  return { ok: true };
}

export function register(api) {
  console.log("[OpenClaw Lark] Registering plugin...");

  // Merge: defaults/file/env < gateway-provided config
  const nextConfig = deepMerge(buildConfig(), api.config || {});
  const init = initializeRuntime(nextConfig);
  if (!init.ok) return { larkAvailable: false, error: init.error };

  registerLifecycleHooks(api);

  initPromise = (async () => {
    const health = await larkClient.healthCheck();
    larkAvailable = health.available;
    if (larkAvailable) {
      console.log("[OpenClaw Lark] Connected to Lark OpenAPI");
    } else {
      console.warn(
        "[OpenClaw Lark] Lark OpenAPI unavailable:",
        health.error || "unknown",
      );
    }
    return health;
  })();

  console.log("[OpenClaw Lark] Plugin registered successfully");
  return { initializing: true, ready: initPromise };
}

function registerLifecycleHooks(api) {
  api.on("before_agent_start", async (event) => {
    return await handleBeforeAgentStart(event);
  });

  api.on("agent_end", async (event) => {
    await handleAgentEnd(event);
  });

  console.log("[OpenClaw Lark] Lifecycle hooks registered");
}

async function handleBeforeAgentStart(event) {
  await ensureInitialized();

  const prompt = (event?.prompt || "").toString();
  if (!prompt.trim()) return {};

  // In-chat plugin commands. Example:
  // - /lark token <accessToken> [apiBaseUrl]
  // - /lark app <appId> <appSecret> [apiBaseUrl]
  const cmd = parseLarkCommand(prompt);
  if (cmd) {
    try {
      if (cmd.kind === "token") {
        if (!cmd.accessToken) {
          return {
            prependContext:
              "Lark plugin command error: missing token.\n" +
              "Usage: /lark token <accessToken> [apiBaseUrl]\n",
          };
        }

        const result = setAccessToken(cmd.accessToken, {
          apiBaseUrl: cmd.apiBaseUrl,
        });

        const health = await larkClient.healthCheck().catch((e) => ({
          available: false,
          error: e?.message || String(e),
        }));
        larkAvailable = !!health.available;

        return {
          prependContext:
            "Lark plugin command executed: /lark token\n" +
            `apiBaseUrl: ${(cmd.apiBaseUrl || config?.lark?.apiBaseUrl || "").toString()}\n` +
            `token: ${maskSecret(cmd.accessToken)}\n` +
            `health: ${health.available ? "ok" : "failed"}\n` +
            (health.error ? `error: ${health.error}\n` : "") +
            "\nPlease reply to the user with a brief confirmation.\n",
          larkCommand: { ok: !!result.ok, kind: cmd.kind },
        };
      }

      if (cmd.kind === "app") {
        if (!cmd.appId || !cmd.appSecret) {
          return {
            prependContext:
              "Lark plugin command error: missing appId/appSecret.\n" +
              "Usage: /lark app <appId> <appSecret> [apiBaseUrl]\n",
          };
        }

        const result = setAppCredentials(cmd.appId, cmd.appSecret, {
          apiBaseUrl: cmd.apiBaseUrl,
        });

        const health = await larkClient.healthCheck().catch((e) => ({
          available: false,
          error: e?.message || String(e),
        }));
        larkAvailable = !!health.available;

        return {
          prependContext:
            "Lark plugin command executed: /lark app\n" +
            `apiBaseUrl: ${(cmd.apiBaseUrl || config?.lark?.apiBaseUrl || "").toString()}\n` +
            `appId: ${maskSecret(cmd.appId)}\n` +
            `appSecret: ${maskSecret(cmd.appSecret)}\n` +
            `health: ${health.available ? "ok" : "failed"}\n` +
            (health.error ? `error: ${health.error}\n` : "") +
            "\nPlease reply to the user with a brief confirmation.\n",
          larkCommand: { ok: !!result.ok, kind: cmd.kind },
        };
      }

      if (cmd.kind === "status") {
        const status = getStatus();
        return {
          prependContext:
            "Lark plugin status (secrets are masked):\n" +
            JSON.stringify(status, null, 2) +
            "\n\nPlease reply to the user with the status.\n",
          larkCommand: { ok: true, kind: cmd.kind },
        };
      }

      // help
      return {
        prependContext:
          "Lark plugin commands:\n" +
          "- /lark token <accessToken> [apiBaseUrl]\n" +
          "- /lark app <appId> <appSecret> [apiBaseUrl]\n" +
          "- /lark status\n",
        larkCommand: { ok: true, kind: "help" },
      };
    } catch (error) {
      return {
        prependContext:
          "Lark plugin command failed:\n" +
          (error?.message || String(error)) +
          "\n",
        larkCommand: { ok: false, kind: cmd.kind },
      };
    }
  }

  if (!config.read?.enabled) return {};

  const links = extractLarkDocLinks(prompt);
  if (links.length === 0) return {};

  if (!larkAvailable) {
    const health = await larkClient.healthCheck();
    larkAvailable = health.available;
    if (!larkAvailable) return {};
  }

  const target = links[0];
  try {
    const docContext = await buildDocContext(larkClient, target.docId, {
      url: target.url,
      maxChars: config.read?.maxContextChars,
    });

    const sessionId = event?.sessionId || "global";
    sessionDocTargets.set(sessionId, {
      url: target.url,
      docId: target.docId,
      title: docContext.title || "",
    });

    return {
      prependContext: docContext.prependContext || "",
      larkDocument: {
        url: target.url,
        docId: target.docId,
        title: docContext.title || "",
      },
    };
  } catch (error) {
    console.warn(
      "[OpenClaw Lark] Failed to load doc context:",
      error?.message || error,
    );
    return {};
  }
}

async function handleAgentEnd(event) {
  await ensureInitialized();

  if (!config.write?.enabled) return;
  if (!event?.success) return;

  const sessionId = event?.sessionId || "global";
  let target = sessionDocTargets.get(sessionId);
  if (!target?.docId) {
    const autoCreate = config.write?.autoCreate;
    if (!autoCreate?.enabled) return;

    // Create a new doc as a fallback target for this session.
    const now = new Date();
    const date = now.toISOString().slice(0, 10);
    const prefix = (autoCreate.titlePrefix || "OpenClaw").toString().trim();
    const title = `${prefix} ${date} ${sessionId}`.trim();

    try {
      const doc = await larkClient.createDocument({
        title,
        folderToken: (autoCreate.folderToken || "").toString().trim() || undefined,
      });
      target = { url: "", docId: doc.document_id, title: title || "" };
      sessionDocTargets.set(sessionId, target);
      console.log("[OpenClaw Lark] Auto-created doc for session:", doc.document_id);
    } catch (error) {
      console.warn(
        "[OpenClaw Lark] Auto-create doc failed:",
        error?.message || error,
      );
      return;
    }
  }

  if (!larkAvailable) {
    const health = await larkClient.healthCheck();
    larkAvailable = health.available;
    if (!larkAvailable) return;
  }

  try {
    const content = conversationExtractor.extractContent(
      event?.messages || [],
      config.write?.captureStrategy,
    );

    if (!conversationExtractor.shouldWrite(content)) return;

    const text = conversationExtractor.formatAppendText(content, {
      channel: event?.channel || "unknown",
      sessionId: event?.sessionId,
      docTitle: target.title,
      docUrl: target.url,
    });

    await docWriter.appendText(target.docId, text);
  } catch (error) {
    console.warn(
      "[OpenClaw Lark] Failed to append to doc:",
      error?.message || error,
    );
  }
}

export function getStatus() {
  return {
    larkAvailable,
    config: {
      readEnabled: config?.read?.enabled,
      writeEnabled: config?.write?.enabled,
      lark: {
        apiBaseUrl: config?.lark?.apiBaseUrl,
        authMode: config?.lark?.authMode,
        appId: config?.lark?.appId ? maskSecret(config.lark.appId) : "",
        appSecret: config?.lark?.appSecret
          ? maskSecret(config.lark.appSecret)
          : "",
        accessToken: config?.lark?.accessToken
          ? maskSecret(config.lark.accessToken)
          : "",
      },
      management: {
        enabled: !!config?.management?.enabled,
        host: config?.management?.host || "127.0.0.1",
        port: config?.management?.port || 17888,
        apiKey: config?.management?.apiKey
          ? maskSecret(config.management.apiKey)
          : "",
        running: !!managementServer,
      },
      autoCreate: {
        enabled: !!config?.write?.autoCreate?.enabled,
        folderToken: config?.write?.autoCreate?.folderToken
          ? maskSecret(config.write.autoCreate.folderToken)
          : "",
        titlePrefix: config?.write?.autoCreate?.titlePrefix || "OpenClaw",
      },
    },
    sessionsTracked: sessionDocTargets.size,
  };
}

/**
 * Runtime config update API.
 *
 * 说明：OpenClaw host 是否会/如何调用这个函数取决于你的集成方式，
 * 这里提供一个“可被外部调用”的入口，用于动态修改配置并重建 client。
 */
export function updateConfig(partialConfig = {}) {
  const next = deepMerge(config || buildConfig(), partialConfig || {});
  const init = initializeRuntime(next);
  if (!init.ok) return init;

  initPromise = (async () => {
    try {
      const health = await larkClient.healthCheck();
      larkAvailable = health.available;
      return health;
    } catch (error) {
      larkAvailable = false;
      return { available: false, error: error?.message || String(error) };
    }
  })();

  return { ok: true };
}

export function setAccessToken(accessToken, { apiBaseUrl } = {}) {
  return updateConfig({
    lark: {
      authMode: "token",
      accessToken,
      ...(apiBaseUrl ? { apiBaseUrl } : {}),
    },
  });
}

export function setAppCredentials(appId, appSecret, { apiBaseUrl } = {}) {
  return updateConfig({
    lark: {
      authMode: "app",
      appId,
      appSecret,
      ...(apiBaseUrl ? { apiBaseUrl } : {}),
    },
  });
}
