"""Decrypt Cursor's ``cursor-safe-storage:v1:`` auth secrets.

Cursor stores ``cursorAuth/accessToken`` and ``cursorAuth/refreshToken`` as
Electron safeStorage ciphertext. On Windows that is Chromium's ``os_crypt``
scheme: a DPAPI-wrapped AES-256 key in ``Local State``, then a ``v10`` AES-GCM
blob. The plaintext JWT is returned to the caller and never written back.
"""

from __future__ import annotations

import base64
import ctypes
import json
import sys
from ctypes import wintypes
from pathlib import Path

from .i18n import L

PREFIX = "cursor-safe-storage:v1:"
_SECRET_KEYS = frozenset({"accessToken", "refreshToken"})
_cached_key: bytes | None = None


def _fail() -> RuntimeError:
    return RuntimeError(
        L(
            "无法解密 Cursor 登录令牌。请确认 Cursor 已在本机登录后重试。",
            "Could not decrypt the Cursor sign-in token. Make sure Cursor is signed in on this machine, then try again.",
        )
    )


def local_state_path() -> Path:
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "Cursor" / "Local State"
    if sys.platform == "win32":
        import os

        return Path(os.environ.get("APPDATA", "")) / "Cursor" / "Local State"
    return Path.home() / ".config" / "Cursor" / "Local State"


def open_auth_value(name: str, value: str) -> str:
    """Return ``value`` unchanged, or the decrypted JWT for an encrypted secret."""
    if name not in _SECRET_KEYS or not value.startswith(PREFIX):
        return value
    return open_stored_secret(value)


def open_stored_secret(value: str, *, key: bytes | None = None) -> str:
    """Decrypt one ``cursor-safe-storage:v1:`` value. ``key`` skips the OS key lookup."""
    if not value.startswith(PREFIX):
        return value
    try:
        blob = base64.b64decode(value[len(PREFIX) :], validate=False)
        if blob.startswith(b"v10"):
            if len(blob) < 3 + 12 + 16:
                raise ValueError("short ciphertext")
            aes_key = key if key is not None else _aes_key()
            plain = _aes_gcm_decrypt(aes_key, blob[3:15], blob[15:-16], blob[-16:])
        else:
            plain = _dpapi_unprotect(blob)
        text = plain.decode("utf-8")
    except RuntimeError:
        raise
    except Exception as exc:
        raise _fail() from exc
    if not text:
        raise _fail()
    return text


def _aes_key() -> bytes:
    global _cached_key
    if _cached_key is not None:
        return _cached_key
    path = local_state_path()
    if not path.is_file():
        raise RuntimeError(
            L(
                f"找不到 Cursor 的加密密钥：{path}",
                f"Cursor's encryption key was not found: {path}",
            )
        )
    try:
        encoded = json.loads(path.read_text(encoding="utf-8"))["os_crypt"]["encrypted_key"]
        raw = base64.b64decode(encoded)
        if raw.startswith(b"DPAPI"):
            raw = raw[5:]
        key = _dpapi_unprotect(raw)
    except RuntimeError:
        raise
    except Exception as exc:
        raise _fail() from exc
    if len(key) != 32:
        raise _fail()
    _cached_key = key
    return key


class _DataBlob(ctypes.Structure):
    _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _dpapi_unprotect(data: bytes) -> bytes:
    if sys.platform != "win32":
        raise RuntimeError(
            L(
                "当前系统还不能解密 Cursor 的登录令牌。",
                "Decrypting Cursor sign-in tokens is not supported on this system yet.",
            )
        )
    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    crypt32.CryptUnprotectData.argtypes = [
        ctypes.POINTER(_DataBlob),
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(_DataBlob),
    ]
    crypt32.CryptUnprotectData.restype = wintypes.BOOL
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p
    buffer = ctypes.create_string_buffer(data)
    incoming = _DataBlob(len(data), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_char)))
    outgoing = _DataBlob()
    if not crypt32.CryptUnprotectData(ctypes.byref(incoming), None, None, None, None, 0, ctypes.byref(outgoing)):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.string_at(outgoing.pbData, outgoing.cbData)
    finally:
        kernel32.LocalFree(outgoing.pbData)


class _AuthInfo(ctypes.Structure):
    _fields_ = [
        ("cbSize", ctypes.c_ulong),
        ("dwInfoVersion", ctypes.c_ulong),
        ("pbNonce", ctypes.c_void_p),
        ("cbNonce", ctypes.c_ulong),
        ("pbAuthData", ctypes.c_void_p),
        ("cbAuthData", ctypes.c_ulong),
        ("pbTag", ctypes.c_void_p),
        ("cbTag", ctypes.c_ulong),
        ("pbMacContext", ctypes.c_void_p),
        ("cbMacContext", ctypes.c_ulong),
        ("cbAAD", ctypes.c_ulong),
        ("cbData", ctypes.c_ulonglong),
        ("dwFlags", ctypes.c_ulong),
    ]


def _aes_gcm_decrypt(key: bytes, nonce: bytes, ciphertext: bytes, tag: bytes) -> bytes:
    if sys.platform != "win32":
        raise RuntimeError(
            L(
                "当前系统还不能解密 Cursor 的登录令牌。",
                "Decrypting Cursor sign-in tokens is not supported on this system yet.",
            )
        )
    bcrypt = ctypes.WinDLL("bcrypt", use_last_error=True)
    status_type = ctypes.c_long
    bcrypt.BCryptOpenAlgorithmProvider.argtypes = [ctypes.POINTER(ctypes.c_void_p), wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.ULONG]
    bcrypt.BCryptOpenAlgorithmProvider.restype = status_type
    bcrypt.BCryptSetProperty.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR, ctypes.POINTER(ctypes.c_ubyte), wintypes.ULONG, wintypes.ULONG]
    bcrypt.BCryptSetProperty.restype = status_type
    bcrypt.BCryptGetProperty.argtypes = [
        ctypes.c_void_p,
        wintypes.LPCWSTR,
        ctypes.POINTER(ctypes.c_ubyte),
        wintypes.ULONG,
        ctypes.POINTER(wintypes.ULONG),
        wintypes.ULONG,
    ]
    bcrypt.BCryptGetProperty.restype = status_type
    bcrypt.BCryptGenerateSymmetricKey.argtypes = [
        ctypes.c_void_p,
        ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(ctypes.c_ubyte),
        wintypes.ULONG,
        ctypes.POINTER(ctypes.c_ubyte),
        wintypes.ULONG,
        wintypes.ULONG,
    ]
    bcrypt.BCryptGenerateSymmetricKey.restype = status_type
    bcrypt.BCryptDecrypt.argtypes = [
        ctypes.c_void_p,
        ctypes.POINTER(ctypes.c_ubyte),
        wintypes.ULONG,
        ctypes.c_void_p,
        ctypes.c_void_p,
        wintypes.ULONG,
        ctypes.POINTER(ctypes.c_ubyte),
        wintypes.ULONG,
        ctypes.POINTER(wintypes.ULONG),
        wintypes.ULONG,
    ]
    bcrypt.BCryptDecrypt.restype = status_type
    bcrypt.BCryptDestroyKey.argtypes = [ctypes.c_void_p]
    bcrypt.BCryptDestroyKey.restype = status_type
    bcrypt.BCryptCloseAlgorithmProvider.argtypes = [ctypes.c_void_p, wintypes.ULONG]
    bcrypt.BCryptCloseAlgorithmProvider.restype = status_type

    algorithm = ctypes.c_void_p()
    status = bcrypt.BCryptOpenAlgorithmProvider(ctypes.byref(algorithm), "AES", None, 0)
    if status != 0:
        raise OSError(f"BCryptOpenAlgorithmProvider {status & 0xFFFFFFFF:#010x}")
    key_handle = ctypes.c_void_p()
    try:
        mode = ctypes.create_unicode_buffer("ChainingModeGCM")
        status = bcrypt.BCryptSetProperty(
            algorithm,
            "ChainingMode",
            ctypes.cast(mode, ctypes.POINTER(ctypes.c_ubyte)),
            ctypes.sizeof(mode),
            0,
        )
        if status != 0:
            raise OSError(f"BCryptSetProperty {status & 0xFFFFFFFF:#010x}")
        object_length = wintypes.ULONG()
        copied = wintypes.ULONG()
        status = bcrypt.BCryptGetProperty(
            algorithm,
            "ObjectLength",
            ctypes.cast(ctypes.byref(object_length), ctypes.POINTER(ctypes.c_ubyte)),
            4,
            ctypes.byref(copied),
            0,
        )
        if status != 0:
            raise OSError(f"BCryptGetProperty {status & 0xFFFFFFFF:#010x}")
        key_object = (ctypes.c_ubyte * object_length.value)()
        key_buffer = (ctypes.c_ubyte * len(key)).from_buffer_copy(key)
        status = bcrypt.BCryptGenerateSymmetricKey(
            algorithm, ctypes.byref(key_handle), key_object, object_length.value, key_buffer, len(key), 0
        )
        if status != 0:
            raise OSError(f"BCryptGenerateSymmetricKey {status & 0xFFFFFFFF:#010x}")
        info = _AuthInfo()
        info.cbSize = ctypes.sizeof(_AuthInfo)
        info.dwInfoVersion = 1
        nonce_buffer = (ctypes.c_ubyte * len(nonce)).from_buffer_copy(nonce)
        tag_buffer = (ctypes.c_ubyte * len(tag)).from_buffer_copy(tag)
        info.pbNonce = ctypes.addressof(nonce_buffer)
        info.cbNonce = len(nonce)
        info.pbTag = ctypes.addressof(tag_buffer)
        info.cbTag = len(tag)
        cipher_buffer = (ctypes.c_ubyte * len(ciphertext)).from_buffer_copy(ciphertext)
        output = (ctypes.c_ubyte * len(ciphertext))()
        result_length = wintypes.ULONG()
        status = bcrypt.BCryptDecrypt(
            key_handle,
            cipher_buffer,
            len(ciphertext),
            ctypes.byref(info),
            None,
            0,
            output,
            len(ciphertext),
            ctypes.byref(result_length),
            0,
        )
        if status != 0:
            raise OSError(f"BCryptDecrypt {status & 0xFFFFFFFF:#010x}")
        return bytes(output[: result_length.value])
    finally:
        if key_handle.value:
            bcrypt.BCryptDestroyKey(key_handle)
        bcrypt.BCryptCloseAlgorithmProvider(algorithm, 0)
