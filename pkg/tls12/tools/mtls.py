"""Exercise TLS 1.2 and 1.3 client authentication with a temporary OpenSSL CA."""
import http.server
import pathlib
import ssl
import subprocess
import sys
import tempfile
import threading


def openssl(*args):
    subprocess.run(["openssl", *args], check=True, capture_output=True)


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"<p>authenticated</p>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


with tempfile.TemporaryDirectory() as directory:
    root = pathlib.Path(directory)
    ca = root / "ca.pem"
    openssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256",
            "-nodes", "-keyout", root / "ca.key", "-out", ca, "-subj", "/CN=CA")
    algorithm = sys.argv[2] if len(sys.argv) > 2 else "P-256"
    for name in ("localhost", "client"):
        key_args = ["ec", "-pkeyopt", "ec_paramgen_curve:P-256"]
        if name == "client" and algorithm == "P-384":
            key_args = ["ec", "-pkeyopt", "ec_paramgen_curve:P-384"]
        elif name == "client" and algorithm != "P-256":
            key_args = [algorithm]
        openssl("req", "-new", "-newkey", *key_args,
                "-nodes", "-keyout", root / f"{name}.key", "-out", root / "req",
                "-subj", f"/CN={name}", "-addext", f"subjectAltName=DNS:{name}")
        openssl("x509", "-req", "-in", root / "req", "-CA", ca, "-CAkey", root / "ca.key",
                "-CAcreateserial", "-copy_extensions", "copy", "-out", root / f"{name}.pem")
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    version = sys.argv[3] if len(sys.argv) > 3 else "1.3"
    ctx.minimum_version = ctx.maximum_version = {"1.2": ssl.TLSVersion.TLSv1_2,
                                                 "1.3": ssl.TLSVersion.TLSv1_3}[version]
    ctx.load_cert_chain(root / "localhost.pem", root / "localhost.key")
    ctx.load_verify_locations(ca)
    ctx.verify_mode = ssl.CERT_REQUIRED
    with http.server.HTTPServer(("127.0.0.1", 0), Handler) as server:
        server.socket = ctx.wrap_socket(server.socket, server_side=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        args = [sys.argv[1], "localhost", str(server.server_port), "--connect", "127.0.0.1",
                "--ca", ca, "--get", "/"]
        identity = ["--cert", root / "client.pem", "--key", root / "client.key"]
        for extra in ([], identity, identity[:-1] + [root / "localhost.key"], identity + ["--insecure"]):
            result = subprocess.run(args + extra, timeout=10)
            assert (result.returncode == 0) == (extra == identity)
        server.shutdown()
