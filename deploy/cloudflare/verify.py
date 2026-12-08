#!/usr/bin/env python3
"""Live single-owner acceptance. Use a dedicated deployment with no travel grants."""
import argparse
import hashlib
import importlib.util
import json
import os
import subprocess
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib import error, parse, request

ROOT = Path(__file__).resolve().parents[2]
TYPE = "mk.type.preference.travel"
MEM = "/v1/mk/memories"
GRANTS = "/v1/mk/grants"


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def native_panel(serial, phase, destination):
    dev = ["adb", "-s", serial]
    pkg = "com.fxp.memorykit"
    if phase == "clean":
        # Check the retained owner session and final permissions from a fresh home screen.
        subprocess.run([*dev, "shell", "am", "force-stop", pkg], check=True, timeout=15)
    result = subprocess.check_output([*dev, "shell", "am", "instrument", "-w", "-e", "phase", phase,
                                      pkg + ".test/com.fxp.memorykit.AccountSmoke"], text=True, timeout=70)
    if "result=PASS panel " + phase not in result:
        raise RuntimeError("Phone panel did not confirm " + phase + ": " + result[:250])
    capture = subprocess.check_output([*dev, "exec-out", "run-as", pkg, "cat", "cache/" + phase + ".png"])
    if not capture.startswith(b"\x89PNG"):
        raise RuntimeError("Missing owner panel screenshot")
    destination.write_bytes(capture)


def device_decisions(opts, url, api, owner, a, b, out, report, cloud=None):
    pkg = "com.fxp.memorykit"
    dev = ["adb", "-s", opts.serial]

    def adb(*args, data=None):
        return subprocess.run([*dev, *args], input=data, capture_output=True, check=True, timeout=75).stdout

    if adb("reverse", "--list").strip():
        raise RuntimeError("Remove USB reverse forwarding on the selected phone before this test")
    origin = adb("shell", "cmd", "overlay", "lookup", pkg, pkg + ":string/service_origin").decode().strip()
    if origin != url:
        raise RuntimeError("APK is configured for a different service")
    proxy = adb("shell", "settings", "get", "global", "http_proxy").decode().strip()
    if proxy not in ("null", "", ":0"):
        raise RuntimeError("Expected a direct connection with no global HTTP proxy")
    mode = opts.device_decisions
    requests = []
    try:
        for token, operations in [(a, ["write"]), (b, ["read", "write"])]:
            body = {"purpose": "根据出行偏好规划行程", "operations": operations}
            if cloud:
                issued = cloud.call("agent-a" if token == a else "agent-b", "/authorize", body, 201)
            else:
                issued = api("/v1/mk/requests", 201, token, "POST", {"type": TYPE, **body})
            requests.append(issued["id"])
        data = {"origin": url, "writer": requests[0], "reader": requests[1]}
        adb("shell", "run-as", pkg, "rm", "-f", "cache/unplug-armed")
        adb("shell", "run-as", pkg, "tee", "cache/account-smoke.json", ">/dev/null", data=json.dumps(data).encode())
        args = ["shell", "am", "instrument"]
        if mode == "direct":
            args.append("-w")
        result = adb(*args, "-e", "phase", mode, pkg + ".test/com.fxp.memorykit.AccountSmoke").decode()
        if mode == "direct":
            if "result=PASS direct consent" not in result:
                raise RuntimeError("Device did not confirm both approvals: " + result[:300])
            for name in ("direct-write.png", "direct-read.png"):
                screenshot = adb("exec-out", "run-as", pkg, "cat", "cache/" + name)
                if not screenshot.startswith(b"\x89PNG"):
                    raise RuntimeError("Missing phone capture")
                (out / name).write_bytes(screenshot)
        else:
            for _ in range(60):
                check = subprocess.run([*dev, "shell", "run-as", pkg, "test", "-f", "cache/unplug-armed"], capture_output=True)
                if check.returncode == 0:
                    break
                time.sleep(.25)
            else:
                raise RuntimeError("Phone did not arm the USB disconnect check")
            report("ARMED: unplug the selected phone now; native approval waits for USB disconnect and absence of wired power")
        deadline = time.monotonic() + 270
        while time.monotonic() < deadline:
            states = [api("/v1/mk/requests/" + rid, 200, token) for rid, token in zip(requests, (a, b))]
            if all(state["status"] == "approved" for state in states):
                if [state["approved"] for state in states] != [["write"], ["read"]]:
                    raise RuntimeError("Server decisions do not match selected operations")
                break
            if any(state["status"] not in ("pending", "approved") for state in states):
                raise RuntimeError("Consent request expired or denied")
            time.sleep(1.5)
        else:
            report("Timed out waiting for both native approvals; this run did not verify consent")
            raise TimeoutError("Cloud did not receive both device decisions")
        if mode == "unplugged":
            devices = subprocess.check_output(["adb", "devices"], text=True).splitlines()
            if any(line.split()[:2] == [opts.serial, "device"] for line in devices):
                raise RuntimeError("USB transport still present at confirmation")
            report("Both decisions confirmed after the on-device USB/power check; Mac USB transport absent")
        model = "Android"
        if mode == "direct":
            model = adb("shell", "getprop", "ro.product.model").decode().strip()
        report(model + " native consent over public HTTPS: both requests approved, A write only, B read only; zero reverse forwards")
        return "/v1/mk/requests/" + requests[1]
    finally:
        for rid, token in zip(requests, (a, b)):
            path = "/v1/mk/requests/" + rid
            if api(path, 200, token)["status"] == "pending":
                api(path + "/decision", 200, owner, "POST", {"approved": []})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", required=True)
    parser.add_argument("--backend", choices=["cloudflare", "standalone"], default="cloudflare")
    parser.add_argument("--profile", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    runtimes = parser.add_mutually_exclusive_group()
    runtimes.add_argument("--deployed-agents", action="store_true", help="Use the deployed A/B services for consent requests, writes and plans")
    runtimes.add_argument("--containers", action="store_true", help="Run A and B in separate disposable Linux containers")
    consent = parser.add_mutually_exclusive_group()
    consent.add_argument("--manual-consent", action="store_true", help="Wait for the owner to use the deployed web app")
    consent.add_argument("--serial", help="Use this Android phone for owner grant and revoke")
    parser.add_argument("--agent-consent", action="store_true", help="Use the independent Agent app to launch the installed Kit")
    parser.add_argument("--device-decisions", choices=["direct", "unplugged"],
                        help="Test the native consent UI on a signed-in phone with the test APK installed")
    parser.add_argument("--reuse-device-login", action="store_true",
                        help="Continue cross-app testing after android/test-account.py verified native login on this phone")
    parser.add_argument("--agent-config-dir", type=Path, default=Path(__file__).with_name("agents"),
                        help="Read deployed A/B hostnames from this Wrangler config directory")
    parser.add_argument("--agent-ssh-ports", nargs=2, type=int, metavar=("PORT_A", "PORT_B"),
                        help="Call ECS Agents through two existing SSH forwards bound to local loopback")
    parser.add_argument("--direct-https", action="store_true",
                        help="Use the standalone HTTPS origin for the Vault and /agents/agent-a and /agents/agent-b")
    opts = parser.parse_args()
    if opts.direct_https and (not opts.deployed_agents or opts.backend != "standalone" or opts.agent_ssh_ports):
        parser.error("--direct-https requires standalone deployed Agents and is incompatible with SSH forwards")
    if opts.agent_ssh_ports and (not opts.deployed_agents or len(set(opts.agent_ssh_ports)) != 2 or
                                 any(not 1 <= port <= 65535 for port in opts.agent_ssh_ports)):
        parser.error("--agent-ssh-ports needs --deployed-agents and two distinct valid local ports")
    if opts.deployed_agents and not (opts.agent_consent or opts.device_decisions == "direct"):
        parser.error("--deployed-agents requires --agent-consent or --device-decisions direct for the on-device approval and revocation flow")
    if opts.reuse_device_login and not opts.agent_consent:
        parser.error("--reuse-device-login requires --agent-consent")
    if opts.device_decisions and (not opts.serial or opts.agent_consent):
        parser.error("--device-decisions needs --serial and is separate from --agent-consent")
    if opts.agent_consent and not opts.serial:
        parser.error("--agent-consent requires --serial")
    url = opts.url.rstrip("/")
    loc = parse.urlsplit(url)
    if loc.scheme != "https" or not loc.hostname or loc.username or loc.password or loc.path or loc.query or loc.fragment:
        parser.error("A trusted HTTPS service origin is required")
    out = opts.out
    out.mkdir(exist_ok=True, parents=True)
    log_file = out / (opts.backend + "-memorykit-acceptance.txt")
    log_file.write_text("")
    def report(line):
        print(line, flush=True)
        with log_file.open("a") as log:
            print(line, file=log)
    opener = request.build_opener(NoRedirect(), request.ProxyHandler({})) if opts.direct_https else request.build_opener(NoRedirect())
    def api(path, expected, token=None, method="GET", body=None):
        headers = {"Accept": "application/json", "User-Agent": "MemoryKit-Acceptance/1.0"}
        if token:
            headers["Authorization"] = "Bearer " + token
        data = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body).encode()
        req = request.Request(url + path, data, headers=headers, method=method)
        for attempt in range(3):
            try:
                try:
                    res = opener.open(req, timeout=20)
                except error.HTTPError as e:
                    res = e
                with res:
                    if opts.direct_https and (res.headers.get("X-MemoryKit-Ingress") != "mobilecloud-https" or res.headers.get("CF-Ray")):
                        raise RuntimeError("Vault did not respond through the direct ECS HTTPS listener")
                    if res.status != expected:
                        raise RuntimeError(f"{method} {path.split('?')[0]} expected {expected}, got {res.status}")
                    return json.load(res)
            except (error.URLError, ConnectionError, TimeoutError):
                if method != "GET" or attempt == 2:
                    raise
                time.sleep(attempt + 1)
    tokens = []
    def login(who):
        owner = who == "owner"
        body = json.loads((opts.profile / "owner-login.json").read_text()) if owner else {
            "agent_id": who, "pairing_key": (opts.profile / who / "pairing.key").read_text().strip()
        }
        token = api("/v1/owner/login" if owner else "/v1/auth/login", 200, method="POST", body=body)["token"]
        tokens.append(token)
        return token
    def agent(who, command, value):
        env = {**os.environ, "MEMORYKIT_URL": url,
               "MEMORYKIT_AGENT_KEY_FILE": str(opts.profile / who / "pairing.key"),
               "MEMORYKIT_ENVELOPE_KEY_FILE": str(opts.profile / who / ("travel.public.pem" if who == "agent-a" else "travel.private.pem"))}
        if command == "remember":
            args = ["-e", "require('./examples/paired-travel').run(process.argv.slice(1)).then(r=>console.log(r.id)).catch(()=>process.exit(1))"]
        else:
            args = ["examples/paired-travel.js"]
        cmd = ["node"]
        if opts.containers:
            cmd = ["docker", "run", "--rm", "--read-only", "--cap-drop=ALL", "--workdir", "/client",
                   "-v", str(ROOT / "examples/paired-travel.js") + ":/client/examples/paired-travel.js:ro",
                   "-v", str(ROOT / "lib/cloud-envelope.js") + ":/client/lib/cloud-envelope.js:ro",
                   "-v", str(ROOT / "lib/memory-schema.js") + ":/client/lib/memory-schema.js:ro",
                   "-v", str(ROOT / "schemas/memorykit-2.schema.json") + ":/client/schemas/memorykit-2.schema.json:ro",
                   "-v", str((opts.profile / who).resolve()) + ":/pair:ro",
                   "-e", "MEMORYKIT_URL=" + url, "-e", "MEMORYKIT_AGENT_KEY_FILE=/pair/pairing.key",
                   "-e", "MEMORYKIT_ENVELOPE_KEY_FILE=/pair/" + Path(env["MEMORYKIT_ENVELOPE_KEY_FILE"]).name,
                   "node:20-alpine", "node"]
        return subprocess.check_output([*cmd, *args, command, value], cwd=ROOT, env=env, timeout=90, text=True).strip()

    health = api("/health", 200)
    store = "sqlite" if opts.backend == "standalone" else "durable-object-sqlite"
    assert health["contentMode"] == "agent-envelope-v1" and health["store"] == store
    report(datetime.now(timezone.utc).isoformat(timespec="seconds") + " | " + url + " | " + opts.backend + " / " + store)
    if opts.containers:
        report("Agent runtime: separate disposable Linux containers; each mounted only its own credentials and content key")
    cloud = None
    if opts.deployed_agents:
        from deployed_agents import DeployedAgents
        agent_opener = request.build_opener(NoRedirect(), request.ProxyHandler({})) if opts.agent_ssh_ports else opener
        cloud = DeployedAgents(opts.profile, agent_opener, report, opts.agent_config_dir, opts.agent_ssh_ports, url if opts.direct_https else None)
    phone = None
    record = None
    touched = False
    owner = login("owner")
    try:
        a, b = login("agent-a"), login("agent-b")
        assert api("/v1/whoami", 200, owner)["role"] == "owner"
        assert api("/v1/whoami", 200, a)["agentId"] == "agent-a"
        directory = api("/v1/mk/agents", 200, owner)["agents"]
        if any(g["type"] == TYPE for item in directory for g in item["grants"]):
            raise RuntimeError("Travel grants already exist; run this acceptance on a dedicated profile")
        if cloud:
            cloud.preflight()
        assert len(api("/v1/mk/types", 200, owner)["types"]) == 9
        api("/v1/mk/agents", 403, a)
        api(MEM, 403, a, "POST", {"type": TYPE})
        api(MEM + "?type=" + TYPE, 403, b)
        report("Default deny: A write 403, B typed list 403, agent access to owner directory 403")
        def grant(who, op, enabled):
            api(GRANTS, 200, owner, "PATCH", {"agent_id": who, "type": TYPE, "operation": op, "enabled": enabled})

        def wait_for_owner(read):
            deadline = time.monotonic() + 180
            while time.monotonic() < deadline:
                states = {item["id"]: next((g for g in item["grants"] if g["type"] == TYPE), {})
                          for item in api("/v1/mk/agents", 200, owner)["agents"]}
                ga, gb = states["agent-a"], states["agent-b"]
                if ga.get("write") and not ga.get("read") and bool(gb.get("read")) == read and not gb.get("write"):
                    return
                time.sleep(1)
            raise TimeoutError("Timed out waiting for owner consent")

        if opts.serial and not opts.device_decisions:
            sys.dont_write_bytecode = True
            spec = importlib.util.spec_from_file_location("device", ROOT / "android/test-device.py")
            device = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(device)
            phone = device.Phone(opts.serial)
            phone.adb("shell", "am", "force-stop", device.PKG)
            phone.adb("shell", "am", "start", "-W", "-n", device.PKG + "/.MainActivity")
            if opts.reuse_device_login:
                phone.wait("记忆类别")
            else:
                if any(n.get("text") == "更多" for n in phone.nodes()):
                    phone.tap("更多")
                    phone.tap("退出登录")
                phone.wait("登录", cls="android.widget.Button")
            if not opts.agent_consent:
                phone.account_login(opts.profile / "owner-login.json", url)
                phone.wait("记忆类别")
                phone.tap("出行偏好")
        touched = True
        if opts.device_decisions:
            b_request = device_decisions(opts, url, api, owner, a, b, out, report, cloud)
            if cloud:
                native_panel(opts.serial, "grants", out / "cloudflare-memorykit-grant.png")
        elif opts.agent_consent:
            demo = "com.fxp.memorykit.demo"
            caller = device.Phone(opts.serial, demo)
            requests = "/v1/mk/requests"

            def issue(token, ops, purpose):
                body = {"operations": ops, "purpose": purpose}
                if cloud:
                    return cloud.call("agent-a" if token == a else "agent-b", "/authorize", body, 201)
                return api(requests, 201, token, "POST", {"type": TYPE, **body})

            def ask(token, name, ops, allowed, screenshot=None):
                issued = issue(token, ops, "根据出行偏好规划行程")
                path = requests + "/" + issued["id"]
                api(path, 404, a if token == b else b)
                api(path + "/decision", 403, token, "POST", {"approved": ops})
                caller.adb("shell", "am", "start", "-S", "-W", "-n", demo + "/.TripActivity", "--es", "request_id", issued["id"])
                caller.tap("打开 MemoryKit 授权")
                # Some nubia builds ask before opening a second app. Choose the one-time option.
                guard = device.Phone(opts.serial, "com.android.permissioncontroller")
                guard_nodes = guard.nodes()
                if any(n.get("text") == '"出行助手" wants to open "MemoryKit"' for n in guard_nodes):
                    guard.tap("Allow only once")
                phone.wait(name)
                assert phone.wait("允许所选权限").get("enabled") == "false"
                for op, label in [("read", "读取出行偏好"), ("write", "写入出行偏好")]:
                    if op in ops:
                        phone.wait(label, checked=False)
                    if op in allowed:
                        phone.tap(label, checked=False)
                if screenshot:
                    phone.screenshot(out / screenshot)
                phone.tap("允许所选权限" if allowed else "拒绝申请", enabled=True)
                expected = "已返回出行助手 · 用户已" + ("批准" if allowed else "拒绝")
                caller.wait(expected)
                if screenshot == "agent-consent-prompt.png":
                    import io
                    from PIL import Image
                    import re
                    nodes = caller.nodes()
                    info = next(n for n in nodes if n.get("text") == "出行助手")
                    top = int(re.findall(r"\d+", info.get("bounds"))[1])
                    bottom = int(re.findall(r"\d+", caller.wait(expected).get("bounds"))[3])
                    screen = Image.open(io.BytesIO(caller.adb("exec-out", "screencap", "-p")))
                    screen.crop((0, top, screen.width, bottom)).save(out / "agent-consent-return.png")
                state = api(path, 200, token)
                assert state["status"] == ("approved" if allowed else "denied") and state["approved"] == allowed
                return path

            open_request = issue(b, ["read"], "查看出行偏好")
            phone.adb("shell", "am", "start", "-W", "-a", "android.intent.action.VIEW",
                      "-d", open_request["launchUri"], "-p", device.PKG)
            if not opts.reuse_device_login:
                phone.wait("登录后继续授权")
                phone.account_login(opts.profile / "owner-login.json", url, check_wrong=True)
            phone.wait("Agent B · agent-b")
            phone.screenshot(out / "account-login-consent.png")
            if opts.reuse_device_login:
                report("Cloud Agent request opened natively with the phone session from the account test")
            else:
                report("Android login: only username and password; incorrect password rejected; valid login resumed the initiating Agent B request")
            phone.adb("shell", "input", "keyevent", "KEYCODE_BACK")
            pending = requests + "/" + open_request["id"]
            assert api(pending, 200, b)["status"] == "pending"
            api(MEM + "?type=" + TYPE, 403, b)
            api(pending + "/decision", 200, owner, "POST", {"approved": []})
            report("Cloud Agent deep link opened native Kit; Android Back left request pending with no access")
            ask(b, "Agent B · agent-b", ["read"], [])
            api(MEM + "?type=" + TYPE, 403, b)
            report("Agent B launched Android Kit; owner declined; result returned to caller, server recorded denial, list still 403")
            ask(a, "Agent A · agent-a", ["write"], ["write"], "agent-a-write.png")
            phone.adb("shell", "am", "force-stop", device.PKG)
            b_request = ask(b, "Agent B · agent-b", ["read", "write"], ["read"], "agent-consent-prompt.png")
            report("After Android process restart, a new Agent request opened straight at consent using the saved session")
            report("Agent A requested and received write only; Agent B requested read+write, owner selected only read; callback and authenticated poll matched")
            phone.adb("shell", "am", "start", "-W", "-n", device.PKG + "/.MainActivity")
            phone.tap("出行偏好")
            phone.wait("Agent B 读取 出行偏好", attr="content-desc", checked=True)
            phone.screenshot(out / "cloudflare-memorykit-grant.png")
        elif phone:
            phone.switch("Agent A 写入 出行偏好", False)
            phone.switch("Agent B 读取 出行偏好", False)
            phone.screenshot(out / "cloudflare-memorykit-grant.png")
        elif opts.manual_consent:
            print("WAIT: grant A write only and B read only in the web app", flush=True)
            wait_for_owner(True)
        else:
            grant("agent-a", "write", True)
            grant("agent-b", "read", True)
        report(("Android owner UI via HTTPS" if phone or opts.device_decisions else "Owner web app" if opts.manual_consent else "Owner HTTPS API") + ": A write only, B read only")
        marker = "synthetic-travel-" + uuid.uuid4().hex
        if cloud:
            record = cloud.remember(marker)
            cloud.recall("synthetic-task", marker)
            report("Cloud A encrypted and wrote (201); fresh cloud B received only a task, recalled and decrypted the exact synthetic preference (200)")
        else:
            record = agent("agent-a", "remember", marker)
            result = agent("agent-b", "plan", "synthetic-task")
            assert marker in result
            report("Separate Agent A and fresh Agent B processes: write accepted, B automatically recalled and decrypted the exact synthetic value")
        path = MEM + "/" + record
        raw = api(path, 200, b)
        assert "content" not in raw and marker not in json.dumps(raw)
        assert set(raw["envelope"]) == {"v", "alg", "wrappedKey", "iv", "tag", "data"}
        report("Authorized cloud GET returned encrypted envelope only; Agent plaintext matched; ciphertext SHA-256 " +
               hashlib.sha256(raw["envelope"]["data"].encode()).hexdigest())
        api(path, 403, a)
        api(MEM, 403, b, "POST", {"type": TYPE, "envelope": raw["envelope"], "id": record})
        api(MEM + "?type=mk.type.preference.food", 403, b)
        report("A read 403, B write 403, B read of another type 403")
        if phone:
            phone.switch("Agent B 读取 出行偏好", True)
        elif cloud:
            native_panel(opts.serial, "revoke", out / "cloudflare-memorykit-revoke.png")
        elif opts.manual_consent:
            print("WAIT: revoke B read in the web app", flush=True)
            wait_for_owner(False)
        else:
            grant("agent-b", "read", False)
        if cloud:
            confirmed = time.monotonic()
            for resumed in (True, False):
                denied = cloud.call("agent-b", "/plan", {"task": "synthetic-task"}, 403, resume=resumed)
                assert denied == {"code": "MK_READ_NOT_AUTHORIZED"}
                elapsed = round((time.monotonic() - confirmed) * 1000)
                mode = "existing" if resumed else "fresh"
                report(f"Cloud B {mode} session: first plan after phone UI confirmed revoke returned 403 at +{elapsed} ms; no preference returned")
        if phone:
            phone.screenshot(out / "cloudflare-memorykit-revoke.png")
        if opts.agent_consent or opts.device_decisions:
            api(b_request + "/decision", 409, owner, "POST", {"approved": ["read"]})
            report("Replay of the original approval after revocation: 409")
        for token in [b, login("agent-b")]:
            assert api(path, 403, token)["code"] == "MK_READ_NOT_AUTHORIZED"
            api(MEM + "?type=" + TYPE, 403, token)
        report("After revoke: existing and fresh MemoryKit B credentials both denied on list and detail (403)")
        if not cloud:
            assert "默认行程" in agent("agent-b", "plan", "synthetic-task")
            report("New planning process used default")
        audit = api("/v1/mk/audit?limit=40", 200, owner)["items"]
        assert any(e["action"] == "write" and e["result"] == "OK" for e in audit)
        assert any(e["action"] == "read" and e["result"] == "DENIED" for e in audit)
        assert marker not in json.dumps(audit)
        if cloud and opts.device_decisions == "direct":
            native_panel(opts.serial, "audit", out / "cloudflare-memorykit-audit.png")
        if phone:
            phone.tap("‹  返回记忆类别")
            phone.tap("活动记录")
            phone.wait("Agent B · 读取记忆")
            phone.screenshot(out / "cloudflare-memorykit-audit.png")
            phone.tap("更多")
            phone.tap("退出登录")
            phone.wait("登录", cls="android.widget.Button")
    finally:
        try:
            if record:
                api(MEM + "/" + record, 200, a, "DELETE")
            if touched:
                for who in ["agent-a", "agent-b"]:
                    api(GRANTS, 200, owner, "DELETE", {"agent_id": who, "type": TYPE})
                directory = api("/v1/mk/agents", 200, owner)["agents"]
                assert not any(g["type"] == TYPE for item in directory for g in item["grants"])
                if record:
                    api(MEM + "/" + record, 404, b)
                    report("Cleanup verified: synthetic memory deleted, both travel grants removed")
                else:
                    report("Cleanup verified: no remaining travel grants")
        finally:
            try:
                if cloud:
                    cloud.close()
            finally:
                for token in tokens:
                    api("/v1/auth/logout", 200, token, "POST", {})
    if cloud and opts.device_decisions == "direct":
        native_panel(opts.serial, "clean", out / "clean.png")
        report("Phone remained signed in; all four A/B travel switches verified off on the native panel")
    api("/v1/mk/types", 401, owner)
    report("Logged-out owner session: 401")


if __name__ == "__main__":
    main()
