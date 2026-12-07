#!/usr/bin/env python3
"""Exercise cold account login and process restoration on a Pixel with the debug test APK installed."""
import argparse
import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, build_opener, HTTPRedirectHandler

PKG = "com.fxp.memorykit"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--serial", required=True)
    cli.add_argument("--profile", type=Path, required=True)
    cli.add_argument("--out", type=Path, required=True)
    cli.add_argument("--url", required=True, help="HTTPS origin configured in the installed APK")
    cli.add_argument("--device-proxy-port", type=int, help="Optional loopback HTTPS CONNECT proxy for this test process only")
    args = cli.parse_args()
    args.out.mkdir(mode=0o700, parents=True, exist_ok=True)
    log = [datetime.now(timezone.utc).isoformat(timespec="seconds")]

    def adb(*parts, data=None):
        return subprocess.run(["adb", "-s", args.serial, *parts], input=data, capture_output=True,
                              check=True, timeout=75).stdout

    origin = adb("shell", "cmd", "overlay", "lookup", PKG, PKG + ":string/service_origin").decode().strip()
    if origin != args.url or not origin.startswith("https://"):
        raise RuntimeError("Installed APK origin does not match test profile URL")
    model = adb("shell", "getprop", "ro.product.model").decode().strip()
    version = adb("shell", "getprop", "ro.build.version.release").decode().strip()
    log.append(f"{model} | Android {version} | {origin} | native account form and owner session")
    if args.device_proxy_port:
        log.append("Test transport: end-to-end HTTPS through USB CONNECT proxy; Worker certificate validated on Pixel")
    opener = build_opener(NoRedirect())
    token = None

    def api(route, body=None):
        headers = {"User-Agent": "MemoryKit-Acceptance/1.2", "Content-Type": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        payload = json.dumps(body).encode() if body is not None else None
        with opener.open(Request(origin + route, data=payload, headers=headers), timeout=20) as res:
            return json.load(res)

    token = api("/v1/auth/login", {"agent_id": "agent-b",
                "pairing_key": (args.profile / "agent-b/pairing.key").read_text().strip()})["token"]
    fixture = "cache/account-smoke.json"
    try:
        for phase in ["login", "restore"]:
            issued = api("/v1/mk/requests", {"type": "mk.type.preference.travel", "operations": ["read"], "purpose": "根据出行偏好规划行程"})
            data = {"origin": origin, "request": issued["id"]}
            if args.device_proxy_port:
                data["deviceProxyPort"] = args.device_proxy_port
            if phase == "login":
                data.update(json.loads((args.profile / "owner-login.json").read_text()))
            adb("shell", "am", "force-stop", PKG)
            adb("shell", "run-as", PKG, "mkdir", "-p", "cache")
            adb("shell", "run-as", PKG, "tee", fixture, ">/dev/null", data=json.dumps(data).encode())
            result = adb("shell", "am", "instrument", "-w", "-e", "phase", phase,
                         PKG + ".test/com.fxp.memorykit.AccountSmoke").decode()
            if "result=PASS" not in result or "INSTRUMENTATION_CODE: -1" not in result:
                raise RuntimeError(result.strip()[:1000])
            if api("/v1/mk/requests/" + issued["id"])["status"] != "denied":
                raise RuntimeError("Agent did not receive the decision for the original request")
            if phase == "login":
                screenshot = adb("exec-out", "run-as", PKG, "cat", "cache/account-consent.png")
                if not screenshot.startswith(b'\x89PNG'):
                    raise RuntimeError("Missing device screenshot")
                (args.out / "account-login-consent.png").write_bytes(screenshot)
                log.append("Cold start in the original B request: wrong password rejected, correct account login displayed scoped consent, agent received denial")
            else:
                log.append("Second process after force-stop: consent displayed without credentials, agent received denial")
            print(log[-1], flush=True)
    finally:
        adb("shell", "run-as", PKG, "rm", "-f", fixture, "cache/account-consent.png")
        api("/v1/auth/logout", {})
    (args.out / "account-login-device.txt").write_text("\n".join(log) + "\n")


if __name__ == "__main__":
    main()
