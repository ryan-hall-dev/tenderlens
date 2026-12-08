// @ts-check
// Serve every built site in dist/<environment>/ on its own localhost port (Node built-ins only).
//
// Usage: node scripts/serve-all.mjs [local] [--dist-directory <path>]
//
// Each site's port comes from its origin in config/environments.json. Responses get the
// site's Cloudflare-style _headers rules, the right Content-Type and Cache-Control: no-store.
// Directories serve index.html; paths outside the site folder are refused. Stop with Ctrl+C.
// Not emulated: Cloudflare Pages' default headers and its ".html"-stripping redirects.

import { readFile, realpath, stat } from "node:fs/promises";
import http from "node:http";
import { once } from "node:events";
import path from "node:path";
import { distDirectoryFor, isRunDirectly, loadEnvironmentConfiguration, pathExists, warn } from "./build-env.mjs";

const CONTENT_TYPES_BY_EXTENSION = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".hocon": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};
const FALLBACK_CONTENT_TYPE = "application/octet-stream";
// Cloudflare Pages consumes these and never serves them.
const UNSERVED_CONFIG_PATHS = new Set(["/_headers", "/_redirects"]);
const HEADERS_FILE_NAME = "_headers";
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * @typedef {{urlPattern: string, pathMatcher: RegExp, headersToSet: Array<[string, string]>, headerNamesToDetach: string[]}} HeadersRule
 */

/**
 * Turn a Cloudflare _headers path pattern into an anchored RegExp.
 * Supports "*" (splat, any characters including "/") and ":name" (one path segment).
 * @param {string} urlPattern
 */
function compileUrlPattern(urlPattern) {
  let regexSource = "";
  for (const patternPart of urlPattern.split(/(\*|:[A-Za-z_][A-Za-z0-9_]*)/)) {
    if (patternPart === "*") {
      regexSource += ".*";
    } else if (patternPart.startsWith(":")) {
      regexSource += "[^/]+";
    } else {
      regexSource += patternPart.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${regexSource}$`);
}

/**
 * Parse a Cloudflare Pages _headers file. Malformed lines are errors, not ignored.
 * @param {string} headersFileText
 * @param {string} headersFilePath
 * @returns {HeadersRule[]}
 */
export function parseHeadersFile(headersFileText, headersFilePath) {
  /** @type {HeadersRule[]} */
  const headersRules = [];
  const fileLines = headersFileText.split(/\r?\n/);
  fileLines.forEach((rawLine, lineIndex) => {
    const trimmedLine = rawLine.trim();
    const location = `${headersFilePath}:${lineIndex + 1}`;
    if (trimmedLine === "" || trimmedLine.startsWith("#")) {
      return;
    }
    const isIndented = /^\s/.test(rawLine);
    if (!isIndented) {
      if (!trimmedLine.startsWith("/")) {
        throw new Error(`${location}: URL pattern must start with "/" (absolute-URL patterns are not supported locally): ${trimmedLine}`);
      }
      headersRules.push({ urlPattern: trimmedLine, pathMatcher: compileUrlPattern(trimmedLine), headersToSet: [], headerNamesToDetach: [] });
      return;
    }
    const currentRule = headersRules.at(-1);
    if (!currentRule) {
      throw new Error(`${location}: header line before any URL pattern.`);
    }
    if (trimmedLine.startsWith("!")) {
      currentRule.headerNamesToDetach.push(trimmedLine.slice(1).trim().toLowerCase());
      return;
    }
    const colonIndex = trimmedLine.indexOf(":");
    const headerName = colonIndex > 0 ? trimmedLine.slice(0, colonIndex).trim() : "";
    if (!headerName) {
      throw new Error(`${location}: expected "Header-Name: value", got: ${trimmedLine}`);
    }
    currentRule.headersToSet.push([headerName, trimmedLine.slice(colonIndex + 1).trim()]);
  });
  return headersRules;
}

/**
 * Headers from every matching rule, in file order. Repeated headers are joined with ", "
 * and "! Name" removes a header set by an earlier rule, as Cloudflare Pages does.
 * @param {HeadersRule[]} headersRules
 * @param {string} requestPathname
 * @returns {Map<string, {headerName: string, headerValues: string[]}>}
 */
function collectHeadersForPath(headersRules, requestPathname) {
  const headersByLowercaseName = new Map();
  for (const headersRule of headersRules) {
    if (!headersRule.pathMatcher.test(requestPathname)) {
      continue;
    }
    for (const detachedHeaderName of headersRule.headerNamesToDetach) {
      headersByLowercaseName.delete(detachedHeaderName);
    }
    for (const [headerName, headerValue] of headersRule.headersToSet) {
      const lowercaseName = headerName.toLowerCase();
      const existingHeader = headersByLowercaseName.get(lowercaseName);
      if (existingHeader) {
        existingHeader.headerValues.push(headerValue);
      } else {
        headersByLowercaseName.set(lowercaseName, { headerName, headerValues: [headerValue] });
      }
    }
  }
  return headersByLowercaseName;
}

/**
 * @param {http.ServerResponse} response
 * @param {number} statusCode
 * @param {string} message
 */
function sendPlainText(response, statusCode, message) {
  response.writeHead(statusCode, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  response.end(`${message}\n`);
}

/**
 * Resolve a request path to a file inside the site, or null when it must not be served.
 * @param {string} realSiteRoot
 * @param {string} decodedPathname
 */
async function resolveFileInsideSite(realSiteRoot, decodedPathname) {
  const candidatePath = path.resolve(realSiteRoot, `.${decodedPathname}`);
  if (candidatePath !== realSiteRoot && !candidatePath.startsWith(realSiteRoot + path.sep)) {
    return null;
  }
  // realpath also catches symlinks that point outside the site folder.
  const realCandidatePath = await realpath(candidatePath);
  if (realCandidatePath !== realSiteRoot && !realCandidatePath.startsWith(realSiteRoot + path.sep)) {
    return null;
  }
  return realCandidatePath;
}

/**
 * @param {{siteId: string, siteDirectory: string, siteOrigin: string}} siteToServe
 * @returns {Promise<http.Server>}
 */
async function startSiteServer({ siteId, siteDirectory, siteOrigin }) {
  const realSiteRoot = await realpath(siteDirectory);
  const headersFilePath = path.join(realSiteRoot, HEADERS_FILE_NAME);
  const headersRules = (await pathExists(headersFilePath))
    ? parseHeadersFile(await readFile(headersFilePath, "utf8"), headersFilePath)
    : [];
  if (headersRules.length === 0) {
    warn(`${siteId}: no _headers rules; serving without them.`);
  }

  const server = http.createServer(async (request, response) => {
    try {
      if (request.method !== "GET" && request.method !== "HEAD") {
        response.writeHead(405, { Allow: "GET, HEAD", "Cache-Control": "no-store" });
        response.end();
        return;
      }
      const requestUrl = new URL(request.url ?? "/", siteOrigin);
      /** @type {string} */
      let decodedPathname;
      try {
        decodedPathname = decodeURIComponent(requestUrl.pathname);
      } catch {
        sendPlainText(response, 400, "Bad request: malformed URL encoding.");
        return;
      }
      if (decodedPathname.includes("\0") || decodedPathname.includes("\\")) {
        sendPlainText(response, 400, "Bad request.");
        return;
      }
      if (UNSERVED_CONFIG_PATHS.has(decodedPathname)) {
        sendPlainText(response, 404, "Not found.");
        return;
      }
      let filePath = await resolveFileInsideSite(realSiteRoot, decodedPathname).catch((error) => {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") {
          return undefined;
        }
        throw error;
      });
      if (filePath === null) {
        sendPlainText(response, 403, "Forbidden.");
        return;
      }
      if (filePath === undefined) {
        sendPlainText(response, 404, "Not found.");
        return;
      }
      if ((await stat(filePath)).isDirectory()) {
        if (!decodedPathname.endsWith("/")) {
          response.writeHead(301, { Location: `${requestUrl.pathname}/${requestUrl.search}`, "Cache-Control": "no-store" });
          response.end();
          return;
        }
        filePath = path.join(filePath, "index.html");
        if (!(await pathExists(filePath))) {
          sendPlainText(response, 404, "Not found.");
          return;
        }
      }
      const fileBytes = await readFile(filePath);
      const contentType = CONTENT_TYPES_BY_EXTENSION[/** @type {keyof typeof CONTENT_TYPES_BY_EXTENSION} */ (path.extname(filePath).toLowerCase())] ?? FALLBACK_CONTENT_TYPE;
      response.setHeader("Content-Type", contentType);
      for (const { headerName, headerValues } of collectHeadersForPath(headersRules, decodedPathname).values()) {
        response.setHeader(headerName, headerValues.join(", "));
      }
      // Local development must never serve stale files, whatever _headers says.
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Content-Length", fileBytes.length);
      response.writeHead(200);
      response.end(request.method === "HEAD" ? undefined : fileBytes);
    } catch (error) {
      console.error(`[serve-all] ${siteId} ${request.method} ${request.url} failed:`, error);
      if (!response.headersSent) {
        sendPlainText(response, 500, "Internal server error.");
      } else {
        response.destroy();
      }
    }
  });

  const parsedOrigin = new URL(siteOrigin);
  // Bind loopback only. "localhost" binds 127.0.0.1; browsers and Node fall back to it.
  const listenHost = parsedOrigin.hostname === "localhost" ? "127.0.0.1" : parsedOrigin.hostname.replace(/^\[|\]$/g, "");
  server.listen(Number(parsedOrigin.port), listenHost);
  try {
    await once(server, "listening");
  } catch (error) {
    throw new Error(`${siteId}: cannot listen on ${siteOrigin}: ${error instanceof Error ? error.message : error}`, { cause: error });
  }
  console.log(`[serve-all] ${siteId}: ${siteOrigin}/ → ${siteDirectory}`);
  return server;
}

/** @param {string[]} commandLineArguments */
function parseCommandLine(commandLineArguments) {
  let environmentName = "local";
  /** @type {string | null} */
  let distDirectoryOverride = null;
  for (let argumentIndex = 0; argumentIndex < commandLineArguments.length; argumentIndex += 1) {
    const commandLineArgument = commandLineArguments[argumentIndex];
    if (commandLineArgument === "--dist-directory") {
      distDirectoryOverride = commandLineArguments[argumentIndex + 1];
      if (!distDirectoryOverride) {
        throw new Error("--dist-directory needs a path.");
      }
      argumentIndex += 1;
    } else if (!commandLineArgument.startsWith("--")) {
      environmentName = commandLineArgument;
    } else {
      throw new Error(`Unknown option ${commandLineArgument}. Usage: node scripts/serve-all.mjs [local] [--dist-directory <path>]`);
    }
  }
  return { environmentName, distDirectoryOverride };
}

async function serveAllSites() {
  const { environmentName, distDirectoryOverride } = parseCommandLine(process.argv.slice(2));
  const { sites, settings } = await loadEnvironmentConfiguration(environmentName);
  const distDirectory = distDirectoryOverride ? path.resolve(distDirectoryOverride) : distDirectoryFor(environmentName);

  const sitesToServe = [];
  for (const site of sites) {
    const siteOrigin = settings.siteOrigins[site.siteId];
    const parsedOrigin = new URL(siteOrigin);
    if (parsedOrigin.protocol !== "http:" || !LOOPBACK_HOSTNAMES.has(parsedOrigin.hostname) || !parsedOrigin.port) {
      throw new Error(`serve-all only serves loopback http origins with an explicit port; ${environmentName}.${site.siteId} is ${siteOrigin}.`);
    }
    const siteDirectory = path.join(distDirectory, site.siteId);
    if (!(await pathExists(siteDirectory))) {
      warn(`${site.siteId}: ${siteDirectory} does not exist; not served.`);
      continue;
    }
    sitesToServe.push({ siteId: site.siteId, siteDirectory, siteOrigin });
  }
  if (sitesToServe.length === 0) {
    throw new Error(`Nothing to serve in ${distDirectory}. Run "npm run build:${environmentName}" first.`);
  }

  const servers = [];
  for (const siteToServe of sitesToServe) {
    servers.push(await startSiteServer(siteToServe));
  }
  const stopAllServers = () => {
    for (const server of servers) {
      server.close();
      server.closeAllConnections();
    }
  };
  process.once("SIGINT", stopAllServers);
  process.once("SIGTERM", stopAllServers);
}

if (isRunDirectly(import.meta.url)) {
  try {
    await serveAllSites();
  } catch (error) {
    console.error(`[serve-all] FAILED: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
