const ALLOWED_DOMAINS = ["chatgpt.com", "openai.com"];

// Retrieve allowed domains from chrome.storage if available, falling back to default list.
async function getAllowedDomains() {
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      const result = await chrome.storage.local.get("allowedDomains");
      if (Array.isArray(result?.allowedDomains) && result.allowedDomains.length) {
        return result.allowedDomains.filter(Boolean);
      }
    }
  } catch (error) {
    console.warn("Could not retrieve allowed domains from storage:", error);
  }
  return ALLOWED_DOMAINS;
}


// Turn a full URL or hostname into a clean domain name like "chatgpt.com".
function normalizeDomain(value) {
  const source = String(value || "").trim().toLowerCase();
  if (!source) return "";

  try {
    const url = new URL(source.startsWith("http") ? source : `https://${source}`);
    return url.hostname.replace(/^www\./, "");
  } catch {
    return source
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .replace(/\/$/, "")
      .split(/[/?#]/)[0];
  }
}

// Return true when the current hostname matches one of the approved domains.
function matchesAllowedDomain(hostname, allowedDomains = ALLOWED_DOMAINS) {
  const normalizedHost = normalizeDomain(hostname);

  return allowedDomains.some((domain) => {
    const normalizedDomain = normalizeDomain(domain);
    if (!normalizedDomain) return false;
    return normalizedHost === normalizedDomain || normalizedHost.endsWith(`.${normalizedDomain}`);
  });
}

