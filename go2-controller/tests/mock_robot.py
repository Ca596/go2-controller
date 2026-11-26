"""
Robô Go2 "falso" para testar a sinalização local (fluxo con_notify).

Usa as funções de criptografia do driver de referência (MIT) como implementação
independente do outro lado do protocolo. Uso:

    python3 mock_robot.py <porta> <caminho para encryption.py do driver> [data2] [aes_hex]

Imprime READY quando estiver ouvindo. Endpoints:
    POST /con_notify          → entrega a chave pública protegida
    POST /con_ing_<sufixo>    → recebe o SDP cifrado e devolve uma answer cifrada
    GET  /last                → último SDP recebido (para o teste conferir)
"""
import base64
import importlib.util
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer

from Crypto.Cipher import PKCS1_v1_5
from Crypto.PublicKey import RSA
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

PORT = int(sys.argv[1])
ENC_PATH = sys.argv[2]
DATA2 = int(sys.argv[3]) if len(sys.argv) > 3 else 2
AES_HEX = sys.argv[4] if len(sys.argv) > 4 else ""

spec = importlib.util.spec_from_file_location("ref_encryption", ENC_PATH)
enc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(enc)

LEGACY_KEY = bytes([232, 86, 130, 189, 22, 84, 155, 0, 142, 4, 166, 104, 43, 179, 235, 227])

rsa_key = RSA.generate(2048)
pub_b64 = base64.b64encode(rsa_key.publickey().export_key("DER")).decode()
# 10 caracteres de enchimento + chave pública + 10 caracteres finais (zAzBzCzDzE → "01234")
DATA1_PLAIN = "XXXXXXXXXX" + pub_b64 + "zAzBzCzDzE"
EXPECTED_PATH = "01234"
state = {"last_sdp": None}


def gcm_pack(plaintext: str, key: bytes) -> str:
    nonce = os.urandom(12)
    ct_and_tag = AESGCM(key).encrypt(nonce, plaintext.encode(), None)
    ciphertext, tag = ct_and_tag[:-16], ct_and_tag[-16:]
    return base64.b64encode(ciphertext + nonce + tag).decode()


def build_con_notify() -> str:
    if DATA2 == 1:
        data1 = DATA1_PLAIN
    elif DATA2 == 2:
        data1 = gcm_pack(DATA1_PLAIN, LEGACY_KEY)
    else:
        data1 = gcm_pack(DATA1_PLAIN, bytes.fromhex(AES_HEX))
    return base64.b64encode(json.dumps({"data1": data1, "data2": DATA2}).encode()).decode()


def rsa_decrypt_chunks(b64: str) -> str:
    raw = base64.b64decode(b64)
    k = rsa_key.size_in_bytes()
    cipher = PKCS1_v1_5.new(rsa_key)
    out = b""
    for i in range(0, len(raw), k):
        piece = cipher.decrypt(raw[i : i + k], b"__fail__")
        if piece == b"__fail__":
            raise ValueError("RSA decrypt failed")
        out += piece
    return out.decode()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):  # silencia o log padrão
        pass

    def _send(self, code: int, body: str):
        data = body.encode()
        self.send_response(code)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/last":
            self._send(200, json.dumps(state["last_sdp"]))
        else:
            self._send(404, "")

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length).decode() if length else ""
        if self.path == "/con_notify":
            self._send(200, build_con_notify())
        elif self.path == f"/con_ing_{EXPECTED_PATH}":
            try:
                payload = json.loads(body)
                aes_key = rsa_decrypt_chunks(payload["data2"])
                sdp_json = enc.aes_decrypt(payload["data1"], aes_key)
                state["last_sdp"] = json.loads(sdp_json)
                answer = json.dumps({"sdp": "v=0\r\nmock-answer", "type": "answer"})
                self._send(200, enc.aes_encrypt(answer, aes_key))
            except Exception as e:  # noqa: BLE001
                self._send(500, f"erro: {e}")
        else:
            self._send(404, "")


if __name__ == "__main__":
    server = HTTPServer(("127.0.0.1", PORT), Handler)
    print("READY", flush=True)
    server.serve_forever()
