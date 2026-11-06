from __future__ import annotations

import base64
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from cursor_usage_app import bridge, safe_storage


# AES-256-GCM vector: key 00..1f, nonce 00..0b, plaintext b"cursor-usage".
_KEY = bytes(range(32))
_NONCE = bytes(range(12))
_BLOB = b"v10" + _NONCE + bytes.fromhex("2477a468aa97ef6efe20f0ee215c8aa22a6ace442a4cfb164495cd29")
_STORED = safe_storage.PREFIX + base64.b64encode(_BLOB).decode("ascii")


class SafeStorageTests(unittest.TestCase):
    def test_plaintext_is_unchanged(self) -> None:
        self.assertEqual(safe_storage.open_stored_secret("header.payload.sig"), "header.payload.sig")
        self.assertEqual(safe_storage.open_auth_value("cachedEmail", _STORED), _STORED)

    def test_v10_blob_decrypts_with_injected_key(self) -> None:
        self.assertEqual(safe_storage.open_stored_secret(_STORED, key=_KEY), "cursor-usage")

    def test_bad_ciphertext_raises_without_echoing_the_secret(self) -> None:
        with self.assertRaises(RuntimeError) as caught:
            safe_storage.open_stored_secret(_STORED, key=bytes(32))
        message = str(caught.exception)
        self.assertIn("无法解密", message)
        self.assertNotIn(safe_storage.PREFIX, message)

    def test_read_decrypts_tokens_and_leaves_the_database_unchanged(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "state.vscdb"
            conn = sqlite3.connect(db)
            conn.execute("CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)")
            conn.executemany(
                "INSERT INTO ItemTable VALUES (?, ?)",
                [
                    ("cursorAuth/accessToken", _STORED),
                    ("cursorAuth/refreshToken", _STORED),
                    ("cursorAuth/cachedEmail", "me@x.y"),
                ],
            )
            conn.commit()
            conn.close()
            with patch.object(safe_storage, "_aes_key", return_value=_KEY):
                auth = bridge.read_local_auth(db)
            self.assertEqual(auth["accessToken"], "cursor-usage")
            self.assertEqual(auth["refreshToken"], "cursor-usage")
            self.assertEqual(auth["cachedEmail"], "me@x.y")
            conn = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)
            stored = conn.execute("SELECT value FROM ItemTable WHERE key = 'cursorAuth/accessToken'").fetchone()[0]
            conn.close()
            self.assertEqual(stored, _STORED)


if __name__ == "__main__":
    unittest.main()
