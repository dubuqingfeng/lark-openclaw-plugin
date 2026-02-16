import { readFileSync, existsSync } from "fs";
import { homedir } from "os";
import { join } from "path";

const DEFAULT_CONFIG = {
  lark: {
    // Mainland China / Feishu
    apiBaseUrl: "https://open.larksuite.com/open-apis",
    authMode: "app", // app | token
    appId: "",
    appSecret: "",
    accessToken: "",
  },
  management: {
    enabled: false,
    host: "127.0.0.1",
    port: 17888,
    apiKey: "",
  },
  read: {
    enabled: true,
    maxContextChars: 8000,
  },
  write: {
    enabled: true,
    captureStrategy: "smart", // last_turn | full_session | smart
    throttleMs: 3000,
    minContentLength: 50,
    maxAppendChars: 8000,
    autoCreate: {
      enabled: false,
      folderToken: "",
      titlePrefix: "OpenClaw",
    },
  },
};

function deepMerge(target, source) {
  const result = { ...target };
  for (const key in source) {
    if (
      source[key] &&
      typeof source[key] === "object" &&
      !Array.isArray(source[key])
    ) {
      result[key] = deepMerge(target[key] || {}, source[key]);
    } else {
      result[key] = source[key];
    }
  }
  return result;
}

function resolveConfigPath(configPath) {
  if (configPath) return configPath;
  const candidates = [join(homedir(), ".openclaw", "lark.config.json")];
  return (
    candidates.find((p) => existsSync(p)) || candidates[candidates.length - 1]
  );
}

export function buildConfig(configPath) {
  let userConfig = {};
  configPath = resolveConfigPath(configPath);

  if (existsSync(configPath)) {
    try {
      userConfig = JSON.parse(readFileSync(configPath, "utf-8"));
    } catch (error) {
      console.warn(
        `[OpenClaw Lark] Failed to load config from ${configPath}:`,
        error?.message || error,
      );
    }
  }

  const envConfig = {};
  if (process.env.LARK_API_BASE_URL) {
    envConfig.lark = envConfig.lark || {};
    envConfig.lark.apiBaseUrl = process.env.LARK_API_BASE_URL;
  }
  if (process.env.LARK_AUTH_MODE) {
    envConfig.lark = envConfig.lark || {};
    envConfig.lark.authMode = process.env.LARK_AUTH_MODE;
  }
  if (process.env.LARK_APP_ID) {
    envConfig.lark = envConfig.lark || {};
    envConfig.lark.appId = process.env.LARK_APP_ID;
  }
  if (process.env.LARK_APP_SECRET) {
    envConfig.lark = envConfig.lark || {};
    envConfig.lark.appSecret = process.env.LARK_APP_SECRET;
  }
  if (process.env.LARK_ACCESS_TOKEN) {
    envConfig.lark = envConfig.lark || {};
    envConfig.lark.accessToken = process.env.LARK_ACCESS_TOKEN;
  }

  if (process.env.LARK_AUTO_CREATE_ENABLED) {
    envConfig.write = envConfig.write || {};
    envConfig.write.autoCreate = envConfig.write.autoCreate || {};
    envConfig.write.autoCreate.enabled =
      String(process.env.LARK_AUTO_CREATE_ENABLED).toLowerCase() === "true";
  }
  if (process.env.LARK_AUTO_CREATE_FOLDER_TOKEN) {
    envConfig.write = envConfig.write || {};
    envConfig.write.autoCreate = envConfig.write.autoCreate || {};
    envConfig.write.autoCreate.folderToken =
      process.env.LARK_AUTO_CREATE_FOLDER_TOKEN;
  }
  if (process.env.LARK_AUTO_CREATE_TITLE_PREFIX) {
    envConfig.write = envConfig.write || {};
    envConfig.write.autoCreate = envConfig.write.autoCreate || {};
    envConfig.write.autoCreate.titlePrefix =
      process.env.LARK_AUTO_CREATE_TITLE_PREFIX;
  }

  if (process.env.LARK_MGMT_ENABLED) {
    envConfig.management = envConfig.management || {};
    envConfig.management.enabled =
      String(process.env.LARK_MGMT_ENABLED).toLowerCase() === "true";
  }
  if (process.env.LARK_MGMT_HOST) {
    envConfig.management = envConfig.management || {};
    envConfig.management.host = process.env.LARK_MGMT_HOST;
  }
  if (process.env.LARK_MGMT_PORT) {
    envConfig.management = envConfig.management || {};
    envConfig.management.port = Number(process.env.LARK_MGMT_PORT);
  }
  if (process.env.LARK_MGMT_API_KEY) {
    envConfig.management = envConfig.management || {};
    envConfig.management.apiKey = process.env.LARK_MGMT_API_KEY;
  }

  return deepMerge(deepMerge(DEFAULT_CONFIG, userConfig), envConfig);
}
