/**
 * AI Risk Assessment - Client-Side Hybrid Log Encryption (Background Service Worker)
 *
 * Fetches the backend's RSA-2048 public key provisioned by the Windows installer
 * (via Native Messaging `{ action: "get_public_key" }`) and encrypts every captured
 * log entry using hybrid RSA-OAEP-256 + AES-256-GCM before it is written to disk.
 *
 * Only the backend server holding `private_key.pem` can decrypt `pending_logs.jsonl`.
 */

const AIRiskCrypto = {
  ALGORITHM: "RSA-OAEP-256+AES-256-GCM",
  STORAGE_KEY: "encryptionPublicKey",

  cachedBundle: null,
  cachedSpki: "",
  cachedCryptoKey: null,
  checkedNativeThisSession: false,
  warnedMissingKey: false,

  /**
   * Converts a Uint8Array to Base64 in 32 KB chunks to avoid call-stack limits on large files.
   */
  bytesToBase64(bytes) {
    const chunkSize = 0x8000;
    const chunks = [];
    for (let i = 0; i < bytes.length; i += chunkSize) {
      chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
    }
    return btoa(chunks.join(""));
  },

  /**
   * Decodes a Base64 string into a Uint8Array.
   */
  base64ToBytes(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  },

  /**
   * Requests the installer-provisioned public_key.json from NativeLogWriter over Native Messaging.
   */
  fetchKeyFromNativeHost(hostName = "com.airisk.logger") {
    if (typeof chrome === "undefined" || !chrome.runtime?.sendNativeMessage) {
      return Promise.resolve(null);
    }

    return new Promise((resolve) => {
      try {
        chrome.runtime.sendNativeMessage(hostName, { action: "get_public_key" }, (response) => {
          if (chrome.runtime.lastError || !response?.ok || !response?.publicKey?.publicKeySpkiBase64) {
            resolve(null);
            return;
          }
          resolve(response.publicKey);
        });
      } catch {
        resolve(null);
      }
    });
  },

  /**
   * Refreshes the cached public key bundle from the local client agent and stores it in chrome.storage.local.
   */
  async refreshPublicKey(hostName = "com.airisk.logger") {
    const bundle = await this.fetchKeyFromNativeHost(hostName);
    this.checkedNativeThisSession = true;

    if (bundle && bundle.publicKeySpkiBase64) {
      this.cachedBundle = bundle;
      this.warnedMissingKey = false;
      try {
        if (typeof chrome !== "undefined" && chrome.storage?.local) {
          await chrome.storage.local.set({ [this.STORAGE_KEY]: bundle });
        }
      } catch {}
      return bundle;
    }

    return null;
  },

  /**
   * Resolves the active backend public key bundle (native host first, then chrome.storage.local cache).
   */
  async getPublicKeyBundle(hostName = "com.airisk.logger") {
    if (this.cachedBundle && this.cachedBundle.publicKeySpkiBase64) {
      return this.cachedBundle;
    }

    if (!this.checkedNativeThisSession) {
      const fromNative = await this.refreshPublicKey(hostName);
      if (fromNative) return fromNative;
    }

    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        const stored = await chrome.storage.local.get(this.STORAGE_KEY);
        const candidate = stored?.[this.STORAGE_KEY];
        if (candidate && candidate.publicKeySpkiBase64) {
          this.cachedBundle = candidate;
          return candidate;
        }
      }
    } catch {}

    return null;
  },

  /**
   * Imports and caches the RSA-OAEP-256 Web Crypto public key from SPKI Base64.
   */
  async importRsaPublicKey(spkiBase64) {
    if (this.cachedCryptoKey && this.cachedSpki === spkiBase64) {
      return this.cachedCryptoKey;
    }

    const subtle = globalThis.crypto?.subtle;
    if (!subtle) {
      throw new Error("Web Crypto subtle API is unavailable");
    }

    const spkiBytes = this.base64ToBytes(spkiBase64);
    const key = await subtle.importKey(
      "spki",
      spkiBytes.buffer,
      { name: "RSA-OAEP", hash: "SHA-256" },
      false,
      ["encrypt"]
    );

    this.cachedSpki = spkiBase64;
    this.cachedCryptoKey = key;
    return key;
  },

  /**
   * Encrypts a log entry object using RSA-OAEP-256 (wraps per-entry AES key) + AES-256-GCM.
   * Returns:
   *  - `{ encrypted: true, alg, keyId, encryptedKey, iv, ciphertext }` when a public key is configured
   *  - `null` if no public key has been provisioned yet
   * Throws if a public key IS configured but encryption fails (never silently downgrades to plaintext).
   */
  async encryptEntry(entry, hostName = "com.airisk.logger") {
    const bundle = await this.getPublicKeyBundle(hostName);
    if (!bundle || !bundle.publicKeySpkiBase64) {
      if (!this.warnedMissingKey) {
        this.warnedMissingKey = true;
        console.warn(
          "[AIRiskCrypto] No backend public key provisioned yet; run install-dev.ps1 while backend is running to enable local log encryption."
        );
      }
      return null;
    }

    const subtle = globalThis.crypto?.subtle;
    if (!subtle) {
      throw new Error("Web Crypto subtle API is unavailable");
    }

    const rsaPublicKey = await this.importRsaPublicKey(bundle.publicKeySpkiBase64);

    // 1. Fresh random 256-bit AES-GCM key and 96-bit IV per log entry
    const aesKey = await subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      true,
      ["encrypt"]
    );
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));

    // 2. Encrypt serialized JSON entry with AES-256-GCM
    const plaintextBytes = new TextEncoder().encode(JSON.stringify(entry));
    const ciphertextBuf = await subtle.encrypt(
      { name: "AES-GCM", iv },
      aesKey,
      plaintextBytes
    );

    // 3. Wrap raw 32-byte AES key with backend's RSA-OAEP-256 public key
    const rawAesKeyBuf = await subtle.exportKey("raw", aesKey);
    const encryptedKeyBuf = await subtle.encrypt(
      { name: "RSA-OAEP" },
      rsaPublicKey,
      rawAesKeyBuf
    );

    return {
      encrypted: true,
      alg: this.ALGORITHM,
      keyId: String(bundle.keyId || ""),
      encryptedKey: this.bytesToBase64(new Uint8Array(encryptedKeyBuf)),
      iv: this.bytesToBase64(iv),
      ciphertext: this.bytesToBase64(new Uint8Array(ciphertextBuf))
    };
  }
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = { AIRiskCrypto };
}
