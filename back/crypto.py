"""AES-256-GCM sealing — byte-compatible with back-nodejs/src/crypto.ts.

Format `v1.<iv hex>.<tag hex>.<ciphertext base64url>`; AAD binds the value to
its place (`disc:12:creds`), so a sealed value copied into another row or
column refuses to open. Interop is TESTED against the Node implementation
(tests/test_crypto.py cross-seals with back-nodejs).

py3.6 VH slot: no `cryptography` dependency — pure stdlib, GCM built on a
minimal pure-python AES-128/256 encrypt-only core (NIST SP 800-38D
construction). Slow (~1 ms per short block on the VH CPU) but only used for
tiny creds JSON (disc connect/sync), never per request. py3.6-clean code.
"""
import base64
import binascii
import hmac
import json
import os

VERSION = "v1"


class DecryptError(Exception):
    pass


class ConfigError(Exception):
    pass


# --- base64url helpers ------------------------------------------------------

def _b64url_encode(data):
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _b64url_decode(text):
    pad = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + pad)


# --- AES encrypt-only core (FIPS-197) ---------------------------------------

_RCON = (0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1B, 0x36)


def _make_sbox():
    """Standard AES S-box from its definition: multiplicative inverse in
    GF(2^8) (via generator-3 log tables) followed by the affine transform."""
    # log/alog over GF(2^8) with polynomial x^8+x^4+x^3+x+1 (0x1B), generator 3
    alog = [0] * 512
    log = [0] * 256
    x = 1
    for i in range(255):
        alog[i] = x
        log[x] = i
        # x *= 3: double then add, in GF(2^8)
        x ^= (x << 1) ^ (0x1B if x & 0x80 else 0)
        x &= 0xFF
    for i in range(255, 512):
        alog[i] = alog[i - 255]
    sbox = [0x63] * 256  # sbox[0] = inverse(0) mapped = 0x63
    for b in range(1, 256):
        inv = alog[255 - log[b]]
        s = inv
        r = inv
        for _ in range(4):
            r = ((r << 1) | (r >> 7)) & 0xFF
            s ^= r
        sbox[b] = s ^ 0x63
    return bytes(sbox)


_SBOX = _make_sbox()


def _xtime(a):
    a <<= 1
    return (a ^ 0x1B) & 0xFF if a & 0x100 else a


def _expand_key(key):
    """AES key expansion. Returns flat list of 4-byte words."""
    nk = len(key) // 4
    rounds = 10 if nk == 4 else (12 if nk == 6 else 14)
    w = [key[4 * i:4 * i + 4] for i in range(nk)]
    for i in range(nk, 4 * (rounds + 1)):
        t = bytearray(w[i - 1])
        if i % nk == 0:
            t = t[1:] + t[:1]
            t = bytes(bytearray(_SBOX[b] for b in t))
            t = bytes(bytearray([t[0] ^ _RCON[i // nk]]) + t[1:])
        elif nk > 6 and i % nk == 4:
            t = bytes(bytearray(_SBOX[b] for b in t))
        w.append(bytes(a ^ b for a, b in zip(w[i - nk], t)))
    return w, rounds

def _aes_block(key):
    """Return a one-block encryptor closure (key schedule cached)."""
    w, rounds = _expand_key(key)
    sbox = _SBOX

    def encrypt(block):
        # state[r][c], FIPS-197 input map
        s = [[block[r + 4 * c] for c in range(4)] for r in range(4)]

        def ark(rnd):
            for c in range(4):
                word = w[4 * rnd + c]
                for r in range(4):
                    s[r][c] ^= word[r]

        ark(0)
        for rnd in range(1, rounds + 1):
            # SubBytes
            for r in range(4):
                for c in range(4):
                    s[r][c] = sbox[s[r][c]]
            # ShiftRows (row r rotates left by r)
            for r in range(1, 4):
                s[r] = s[r][r:] + s[r][:r]
            # MixColumns (skipped in the last round) — matrix rows [2 3 1 1; 1 2 3 1; 1 1 2 3; 3 1 1 2]
            if rnd != rounds:
                for c in range(4):
                    a = [s[r][c] for r in range(4)]
                    s[0][c] = _xtime(a[0]) ^ (_xtime(a[1]) ^ a[1]) ^ a[2] ^ a[3]
                    s[1][c] = a[0] ^ _xtime(a[1]) ^ (_xtime(a[2]) ^ a[2]) ^ a[3]
                    s[2][c] = a[0] ^ a[1] ^ _xtime(a[2]) ^ (_xtime(a[3]) ^ a[3])
                    s[3][c] = (_xtime(a[0]) ^ a[0]) ^ a[1] ^ a[2] ^ _xtime(a[3])
            ark(rnd)
        return bytes(s[r][c] for c in range(4) for r in range(4))

    return encrypt


# --- GCM (NIST SP 800-38D) --------------------------------------------------

def _gcm_mul(x, y):
    """Multiply in GF(2^128) with the GCM polynomial. Bit order per SP 800-38D:
    bit 0 of the string is the MSB of the int's first byte, so iteration is
    MSB-first (Y bit 127-i at step i). Verified against Node's aes-256-gcm."""
    z = 0
    v = x
    r = 0xE1 << 120
    for i in range(128):
        if (y >> (127 - i)) & 1:
            z ^= v
        if v & 1:
            v = (v >> 1) ^ r
        else:
            v >>= 1
    return z


def _ghash_blocks(y, h, data):
    for i in range(0, len(data), 16):
        block = data[i:i + 16]
        block = block + b"\x00" * (16 - len(block))
        y = _gcm_mul(y ^ int.from_bytes(block, "big"), h)
    return y


def _gcm_ctr(key, j0_int, data):
    """GCTR: counter mode with GCM's increment function; j0_int = int of J0."""
    encrypt = _aes_block(key)
    out = bytearray()
    cb_inc = j0_int + 1
    for i in range(0, len(data), 16):
        keystream = encrypt(cb_inc.to_bytes(16, "big"))
        chunk = data[i:i + 16]
        out += bytes(a ^ b for a, b in zip(chunk, keystream))
        cb_inc += 1
    return bytes(out)


def _gcm_tag(key, iv, aad, ct):
    """GCM tag over the CIPHERTEXT bytes (SP 800-38D GHASH + E(J0) mask)."""
    encrypt = _aes_block(key)
    h = int.from_bytes(encrypt(b"\x00" * 16), "big")
    j0 = iv + b"\x00\x00\x00\x01"
    y = 0
    y = _ghash_blocks(y, h, aad)
    y = _ghash_blocks(y, h, ct)
    lb = (len(aad) * 8).to_bytes(8, "big") + (len(ct) * 8).to_bytes(8, "big")
    y = _gcm_mul(y ^ int.from_bytes(lb, "big"), h)
    tag = (int.from_bytes(encrypt(j0), "big") ^ y) & ((1 << 128) - 1)
    return tag.to_bytes(16, "big")


def _gcm_encrypt(key, iv, plaintext, aad):
    """Returns (ciphertext, tag). iv is 12 bytes (GCM standard length)."""
    j0 = iv + b"\x00\x00\x00\x01"
    ct = _gcm_ctr(key, int.from_bytes(j0, "big"), plaintext)
    return ct, _gcm_tag(key, iv, aad, ct)


# --- seal/open (Node-compatible wire format) --------------------------------

def seal(plain, key, aad):
    iv = os.urandom(12)
    ct, tag = _gcm_encrypt(key, iv, plain.encode("utf-8"), aad.encode("utf-8"))
    return ".".join([VERSION, binascii.hexlify(iv).decode(),
                     binascii.hexlify(tag).decode(), _b64url_encode(ct)])


def open_sealed(sealed, key, aad):
    parts = sealed.split(".")
    if len(parts) != 4 or parts[0] != VERSION or not all(parts[1:]):
        raise DecryptError("malformed sealed value")
    _, iv_hex, tag_hex, data_b64 = parts
    iv = binascii.unhexlify(iv_hex)
    tag = binascii.unhexlify(tag_hex)
    ct = _b64url_decode(data_b64)
    expected_tag = _gcm_tag(key, iv, aad.encode("utf-8"), ct)
    # the tag check is the auth; decryption then falls out of the same CTR pass
    if not hmac.compare_digest(expected_tag, tag):
        raise DecryptError(
            "cannot open sealed value — ENCRYPTION_KEY changed or the row was tampered with")
    plain = _gcm_ctr(key, int.from_bytes(iv + b"\x00\x00\x00\x01", "big"), ct)
    return plain.decode("utf-8")


def seal_json(value, key, aad):
    return seal(json.dumps(value, separators=(",", ":"), ensure_ascii=False), key, aad)


def open_json(sealed, key, aad):
    return json.loads(open_sealed(sealed, key, aad))
