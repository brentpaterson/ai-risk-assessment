"""Hybrid public-key encryption (RSA-OAEP-256 + AES-256-GCM) for protecting local client logs."""

import base64
import hashlib
import json
import os
from pathlib import Path
from typing import Optional

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from .config import KEYS_DIR

ALGORITHM = "RSA-OAEP-256+AES-256-GCM"

_key_cache: dict[str, dict] = {}


def _compute_key_id(spki_der: bytes) -> str:
    return hashlib.sha256(spki_der).hexdigest()[:16]


def ensure_keypair(keys_dir: Optional[Path] = None) -> dict:
    """
    Loads the backend's RSA-2048 keypair from `backend/data/keys/` (creating it on first run).
    The private key never leaves the backend; only the public key is served to client installers.
    """
    target_dir = Path(keys_dir or KEYS_DIR)
    cache_key = str(target_dir.resolve())
    private_path = target_dir / "private_key.pem"
    public_path = target_dir / "public_key.pem"

    if cache_key in _key_cache and private_path.exists() and public_path.exists():
        return _key_cache[cache_key]

    target_dir.mkdir(parents=True, exist_ok=True)

    if private_path.exists():
        private_key = serialization.load_pem_private_key(
            private_path.read_bytes(),
            password=None,
        )
    else:
        private_key = rsa.generate_private_key(
            public_exponent=65537,
            key_size=2048,
        )
        private_pem = private_key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        )
        private_path.write_bytes(private_pem)

    public_key = private_key.public_key()
    public_pem_bytes = public_key.public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    spki_der = public_key.public_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )

    if not public_path.exists():
        public_path.write_bytes(public_pem_bytes)

    bundle = {
        "private_key": private_key,
        "public_key": public_key,
        "keyId": _compute_key_id(spki_der),
        "alg": ALGORITHM,
        "publicKeyPem": public_pem_bytes.decode("ascii"),
        "publicKeySpkiBase64": base64.b64encode(spki_der).decode("ascii"),
    }
    _key_cache[cache_key] = bundle
    return bundle


def get_public_key_bundle(keys_dir: Optional[Path] = None) -> dict:
    """Returns the JSON-serializable public key payload served to client installers & extensions."""
    bundle = ensure_keypair(keys_dir=keys_dir)
    return {
        "keyId": bundle["keyId"],
        "alg": bundle["alg"],
        "publicKeyPem": bundle["publicKeyPem"],
        "publicKeySpkiBase64": bundle["publicKeySpkiBase64"],
    }


def decrypt_log_envelope(envelope: dict, keys_dir: Optional[Path] = None) -> dict:
    """
    Decrypts an RSA-OAEP-256 + AES-256-GCM log entry created by the Chrome extension.
    """
    alg = str(envelope.get("alg") or "")
    if alg != ALGORITHM:
        raise ValueError(f"Unsupported encryption algorithm: {alg}")

    bundle = ensure_keypair(keys_dir=keys_dir)
    private_key = bundle["private_key"]

    try:
        encrypted_key = base64.b64decode(envelope["encryptedKey"])
        iv = base64.b64decode(envelope["iv"])
        ciphertext = base64.b64decode(envelope["ciphertext"])
    except Exception as exc:
        raise ValueError("Invalid Base64 encoding in encrypted log envelope") from exc

    if len(iv) != 12:
        raise ValueError(f"Invalid AES-GCM IV length: expected 12 bytes, got {len(iv)}")

    try:
        aes_key = private_key.decrypt(
            encrypted_key,
            padding.OAEP(
                mgf=padding.MGF1(algorithm=hashes.SHA256()),
                algorithm=hashes.SHA256(),
                label=None,
            ),
        )
        plaintext_bytes = AESGCM(aes_key).decrypt(iv, ciphertext, None)
    except Exception as exc:
        raise ValueError(
            "Failed to decrypt log entry (wrong backend keypair or corrupted ciphertext)"
        ) from exc

    try:
        parsed = json.loads(plaintext_bytes.decode("utf-8"))
    except Exception as exc:
        raise ValueError("Decrypted log payload is not valid UTF-8 JSON") from exc

    if not isinstance(parsed, dict):
        raise ValueError("Decrypted log payload must be a JSON object")
    return parsed


def encrypt_log_entry(entry: dict, public_key_spki_b64: str, key_id: str = "") -> dict:
    """
    Helper matching Chrome Web Crypto's RSA-OAEP-256 + AES-256-GCM format (useful for tests/CLI).
    """
    spki_der = base64.b64decode(public_key_spki_b64)
    public_key = serialization.load_der_public_key(spki_der)

    aes_key = os.urandom(32)
    iv = os.urandom(12)
    plaintext = json.dumps(entry, separators=(",", ":")).encode("utf-8")
    ciphertext = AESGCM(aes_key).encrypt(iv, plaintext, None)
    encrypted_key = public_key.encrypt(
        aes_key,
        padding.OAEP(
            mgf=padding.MGF1(algorithm=hashes.SHA256()),
            algorithm=hashes.SHA256(),
            label=None,
        ),
    )

    return {
        "encrypted": True,
        "alg": ALGORITHM,
        "keyId": key_id or _compute_key_id(spki_der),
        "encryptedKey": base64.b64encode(encrypted_key).decode("ascii"),
        "iv": base64.b64encode(iv).decode("ascii"),
        "ciphertext": base64.b64encode(ciphertext).decode("ascii"),
    }
