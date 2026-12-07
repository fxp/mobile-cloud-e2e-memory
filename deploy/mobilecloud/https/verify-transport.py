#!/usr/bin/env python3
"""Compare the trusted leaf on the ECS, from the public network and from the Android app."""
import argparse
import base64
import hashlib
import ipaddress
from pathlib import Path
import re
import socket
import ssl
import subprocess
from urllib.parse import urlsplit


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", required=True)
    parser.add_argument("--cert", required=True, type=Path, help="Public leaf cert.pem retrieved from the ECS")
    parser.add_argument("--serial", required=True, help="Nubia ADB serial")
    args = parser.parse_args()
    origin = urlsplit(args.origin)
    if not origin.hostname or args.origin != f"https://{origin.hostname}":
        parser.error("Supply only the HTTPS IPv4 origin on port 443")
    ipaddress.IPv4Address(origin.hostname)
    expected = hashlib.sha256(ssl.PEM_cert_to_DER_cert(args.cert.read_text())).digest()
    with socket.create_connection((origin.hostname, 443), timeout=10) as sock:
        with ssl.create_default_context().wrap_socket(sock, server_hostname=origin.hostname) as tls:
            if hashlib.sha256(tls.getpeercert(binary_form=True)).digest() != expected:
                raise RuntimeError("Public peer certificate differs from the ECS leaf")
    adb = ["adb", "-s", args.serial]
    if subprocess.check_output([*adb, "reverse", "--list"]).strip():
        raise RuntimeError("Phone has ADB reverse forwarding")
    pkg = "com.fxp.memorykit"
    installed = subprocess.check_output([*adb, "shell", "cmd", "overlay", "lookup", pkg,
                                         pkg + ":string/service_origin"], text=True).strip()
    if installed != args.origin:
        raise RuntimeError("Installed APK uses a different origin")
    result = subprocess.run([*adb, "shell", "am", "instrument", "-w", "-e", "phase", "transport",
                             pkg + ".test/" + pkg + ".AccountSmoke"], capture_output=True, text=True, timeout=40, check=True)
    match = re.search(r"^INSTRUMENTATION_RESULT: leafSha256=(\S+)$", result.stdout, re.MULTILINE)
    if ("result=PASS direct HTTPS using Android trust store" not in result.stdout or
            "INSTRUMENTATION_CODE: -1" not in result.stdout or not match or
            base64.b64decode(match[1].strip(), validate=True) != expected):
        raise RuntimeError("Android could not verify the ECS HTTPS listener and the same certificate")
    print("Public network and Nubia validated the ECS leaf with their trust stores. Direct IPv4 HTTPS, no ADB reverse.")


if __name__ == "__main__":
    main()
