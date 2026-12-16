"""Crypto unit tests — AES core, GCM construction, Node wire-format interop,
AAD/key binding (py twin of the Node unit tests + cross-interop)."""
import json
import subprocess
import os

import pytest

import crypto


def test_aes128_fips_vector():
    # FIPS-197 C.1
    enc = crypto._aes_block(bytes(range(16)))
    got = enc(bytes.fromhex("00112233445566778899aabbccddeeff")).hex()
    assert got == "69c4e0d86a7b0430d8cdb78070b4c55a"


def test_aes256_fips_vector():
    # FIPS-197 C.3 (verified byte-identical to Node's aes-256-ecb)
    key = bytes.fromhex("603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4")
    enc = crypto._aes_block(key)
    got = enc(bytes.fromhex("6bc1bee22e409f96e93d7e117393172a")).hex()
    node = subprocess.run(
        ["node", "-e",
         'const c=require("crypto");const e=c.createCipheriv("aes-256-ecb",'
         'Buffer.from("%s","hex"),null);e.setAutoPadding(false);'
         'console.log(Buffer.concat([e.update(Buffer.from("%s","hex")),e.final()]).toString("hex"));'
         % (key.hex(), "6bc1bee22e409f96e93d7e117393172a")],
        capture_output=True, text=True).stdout.strip()
    assert got == node


def test_seal_open_roundtrip():
    key = b"K" * 32
    s = crypto.seal("hello world", key, "disc:1:creds")
    assert crypto.open_sealed(s, key, "disc:1:creds") == "hello world"


def test_aad_binds_place():
    key = b"K" * 32
    s = crypto.seal("x", key, "disc:1:creds")
    with pytest.raises(crypto.DecryptError):
        crypto.open_sealed(s, key, "disc:2:creds")


def test_key_binding():
    s = crypto.seal("x", b"K" * 32, "disc:1:creds")
    with pytest.raises(crypto.DecryptError):
        crypto.open_sealed(s, b"J" * 32, "disc:1:creds")


def test_malformed():
    with pytest.raises(crypto.DecryptError):
        crypto.open_sealed("not.a.sealed.value", b"K" * 32, "disc:1:creds")


def test_json_variants():
    key = b"K" * 32
    value = {"a": 1, "ru": "привет"}
    s = crypto.seal_json(value, key, "disc:7:acc_pass_enc")
    assert crypto.open_json(s, key, "disc:7:acc_pass_enc") == value


@pytest.mark.skipif(not os.path.isdir("../back-nodejs"), reason="needs back-nodejs")
class TestNodeInterop(object):
    """The DB rows sealed by the Node backend must open here, and vice versa."""

    KEY = b"K" * 32

    def _node(self, js):
        return subprocess.run(
            ["npx", "tsx", "-e", js],
            capture_output=True, text=True,
            cwd=os.path.join(os.path.dirname(os.path.abspath(__file__)),
                             "..", "..", "back-nodejs"))

    def test_python_opens_node_sealed(self):
        out = self._node(
            'import { seal } from "./src/crypto.ts";\n'
            'console.log(seal("секретный {\\"a\\":1}", Buffer.from(%s), "disc:42:creds"));'
            % json.dumps(list(self.KEY)))
        sealed = out.stdout.strip()
        assert sealed
        assert crypto.open_sealed(sealed, self.KEY, "disc:42:creds") \
            == 'секретный {"a":1}'

    def test_node_opens_python_sealed(self):
        sealed = crypto.seal("pyropy", self.KEY, "disc:42:creds")
        out = self._node(
            'import { open } from "./src/crypto.ts";\n'
            'console.log(open(%s, Buffer.from(%s), "disc:42:creds"));'
            % (json.dumps(sealed), json.dumps(list(self.KEY))))
        assert out.stdout.strip() == "pyropy"
