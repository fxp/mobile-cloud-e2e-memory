#!/usr/bin/env python3
"""Exercise the installed Android UI against a disposable real MemoryKit service."""
import argparse
import io
import json
import os
import re
import shlex
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path
from PIL import Image

PKG = "com.fxp.memorykit"
TYPE = "mk.type.preference.travel"
REPO = Path(__file__).resolve().parents[1]


class Phone:
    def __init__(self, serial, package=PKG):
        self.package = package
        self.cmd = ["adb", "-s", serial]

    def adb(self, *args, stdin=None):
        return subprocess.run([*self.cmd, *args], input=stdin, capture_output=True,
                              check=True, timeout=30).stdout

    def nodes(self):
        raw = self.adb("exec-out", "uiautomator", "dump", "/dev/tty")
        start = raw.find(b"<?xml")
        end = raw.find(b"</hierarchy>")
        if start < 0 or end < 0:
            return []
        root = ET.fromstring(raw[start:end + len(b"</hierarchy>")])
        return [n for n in root.iter("node") if n.get("package") == self.package]

    def wait(self, label, *, attr="text", cls=None, checked=None, enabled=None):
        end = time.monotonic() + 20
        while time.monotonic() < end:
            for n in self.nodes():
                if n.get(attr) == label and (not cls or n.get("class") == cls):
                    if checked is not None and n.get("checked") != str(checked).lower():
                        continue
                    if enabled is not None and n.get("enabled") != str(enabled).lower():
                        continue
                    return n
        raise RuntimeError("Phone did not display expected control: " + label)

    def tap(self, label, **kwargs):
        n = self.wait(label, **kwargs)
        left, top, right, bottom = map(int, re.findall(r"\d+", n.get("bounds")))
        self.adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))

    def switch(self, label, old):
        self.tap(label, attr="content-desc", checked=old, enabled=True)
        self.wait(label, attr="content-desc", checked=not old, enabled=True)

    def input(self, value):
        # Keep the temporary pairing key out of host process arguments and test output.
        self.adb("shell", stdin=("input text " + shlex.quote(value) + "\n").encode())

    def account_login(self, account_file, origin, check_wrong=False):
        configured = self.adb("shell", "cmd", "overlay", "lookup", self.package,
                              self.package + ":string/service_origin").decode().strip()
        if configured != origin:
            raise RuntimeError("The installed APK targets a different service")
        account = json.loads(account_file.read_text())
        self.wait("用户名", attr="content-desc")
        fields = [n.get("content-desc") for n in self.nodes() if n.get("class") == "android.widget.EditText"]
        assert fields == ["用户名", "密码"]
        self.tap("用户名", attr="content-desc")
        self.adb("shell", "input", "keycombination", "KEYCODE_CTRL_LEFT", "KEYCODE_A")
        self.input(account["username"])
        self.wait(account["username"], cls="android.widget.EditText")

        def enter_password(value):
            self.tap("密码", attr="content-desc")
            field = self.wait("密码", attr="content-desc")
            if field.get("password") != "true" or field.get("focused") != "true":
                raise RuntimeError("The password field is not focused")
            self.input(value)
            self.tap("登录", enabled=True)

        if check_wrong:
            enter_password("invalid-test-" + os.urandom(8).hex())
            self.wait("用户名或密码不正确")
        enter_password(account["password"])

    def screenshot(self, file):
        nodes = self.nodes()
        brand = next(n for n in nodes if n.get("text") == "MemoryKit")
        content = next(n for n in nodes if n.get("class") == "android.widget.ScrollView")
        brand_top = int(re.findall(r"\d+", brand.get("bounds"))[1])
        content_bounds = list(map(int, re.findall(r"\d+", content.get("bounds"))))
        image = Image.open(io.BytesIO(self.adb("exec-out", "screencap", "-p")))
        # Keep the app header and scroll area. Omit system status and navigation.
        top = brand_top - (content_bounds[1] - brand_top) // 3
        image.crop((0, max(0, top), image.width, content_bounds[3])).save(file)


def http(base, path, token=None, body=None, method=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(base + path, data, headers=headers, method=method)
    try:
        response = urllib.request.urlopen(request, timeout=10)
    except urllib.error.HTTPError as e:
        response = e
    with response:
        return response.status, json.load(response)


def acceptance(phone, base, profile, out, log):
    def credential(agent):
        file = profile / "pairing" / "agents" / (agent + ".key")
        status, body = http(base, "/v1/auth/login", body={"agent_id": agent, "pairing_key": file.read_text().strip()})
        assert status == 200
        return body["token"]

    def request(expected, path, token, body=None):
        status, data = http(base, path, token, body)
        assert status == expected, f"{path.split('?')[0].rsplit('/', 1)[0]}: expected {expected}, received {status}"
        return data

    def example(agent, command, value):
        env = {**os.environ, "MEMORYKIT_URL": base,
               "MEMORYKIT_AGENT_KEY_FILE": str(profile / "pairing" / "agents" / (agent + ".key"))}
        return subprocess.check_output(["node", "examples/paired-travel.js", command, value],
                                       cwd=REPO, env=env, text=True, timeout=20)

    phone.adb("shell", "am", "force-stop", phone.package)
    phone.adb("shell", "am", "start", "-W", "-n", phone.package + "/" + PKG + ".MainActivity")
    phone.account_login(profile / "owner-login.json", "http://127.0.0.1:18794")
    phone.wait("记忆类别")
    phone.screenshot(out / "android-memorykit-categories.png")
    phone.tap("出行偏好")
    a, b = credential("agent-a"), credential("agent-b")
    memories = "/v1/mk/memories"
    sample = "合成出行样例-铁路"
    request(403, memories, a, {"type": TYPE, "content": sample})
    owner_key = (profile / "pairing/owner.key").read_text().strip()
    status, auth = http(base, "/v1/owner/login", body={"pairing_key": owner_key})
    assert status == 200
    status, _ = http(base, "/v1/mk/grants", auth["token"],
                     {"agent_id": "agent-a", "type": TYPE, "operation": "read", "enabled": False}, method="PATCH")
    assert status == 200
    phone.tap("Agent A 写入 出行偏好", attr="content-desc", checked=False, enabled=True)
    phone.wait("授权已变更，请核对最新状态后重试。")
    phone.tap("重新获取权限")
    log.append("Concurrent owner change: stale phone edit rejected; refreshed before granting")
    phone.switch("Agent A 写入 出行偏好", False)
    phone.switch("Agent B 读取 出行偏好", False)
    phone.screenshot(out / "android-memorykit-granted.png")
    assert "已保存" in example("agent-a", "remember", sample)
    assert sample in example("agent-b", "plan", "合成任务")
    record = request(200, memories + "?type=" + TYPE, b)["items"][0]["id"]
    item = memories + "/" + record
    assert request(200, item, b)["content"] == sample
    request(403, item, a)
    request(403, memories, b, {"type": TYPE, "content": sample})
    request(403, memories + "?type=mk.type.preference.food", b)
    log.extend(["Phone UI: owner account login; A write and B read enabled for travel",
                "Agent A write before grant 403; after grant 201; read 403",
                "Fresh B process automatically recalled A's synthetic preference",
                "Agent B write 403; reading another category 403"])
    phone.switch("Agent B 读取 出行偏好", True)
    phone.wait("Agent A 写入 出行偏好", attr="content-desc", checked=True)
    phone.screenshot(out / "android-memorykit-revoked.png")
    for token in [b, credential("agent-b")]:
        assert request(403, item, token)["code"] == "MK_READ_NOT_AUTHORIZED"
    assert "默认行程" in example("agent-b", "plan", "合成任务")
    request(201, memories, a, {"type": TYPE, "content": sample})
    log.append("Phone UI revoked B: existing and new B sessions 403; fresh plan used default; A still wrote 201")
    phone.adb("shell", "input", "keyevent", "KEYCODE_BACK")
    phone.wait("记忆类别")
    phone.tap("活动记录")
    phone.wait("Agent A · 写入记忆")
    phone.screenshot(out / "android-memorykit-audit.png")
    phone.tap("已注册助手")
    phone.tap("Agent A")
    phone.tap("撤销该助手的全部授权")
    phone.tap("撤销", cls="android.widget.Button")
    phone.wait("已撤销该助手的全部授权")
    request(403, memories, a, {"type": TYPE, "content": sample})
    log.append("Phone UI: access history displayed; confirmed full A revoke; existing A write 403")
    phone.tap("更多")
    phone.tap("退出登录")
    phone.wait("登录", cls="android.widget.Button")
    log.append("Phone UI: signed out; login screen restored")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    phone = Phone(args.serial, PKG + ".localtest")
    if phone.adb("get-state").strip() != b"device":
        raise RuntimeError("Unlock the selected Android device and authorize USB debugging")
    if not phone.adb("shell", "pm", "path", phone.package).strip():
        raise RuntimeError("Install the MemoryKit APK first")
    args.out.mkdir(parents=True, exist_ok=True)
    model = phone.adb("shell", "getprop", "ro.product.model").decode().strip()
    version = phone.adb("shell", "getprop", "ro.build.version.release").decode().strip()
    log = [f"Physical USB device: {model}; Android {version}", "Service and agent processes: Mac loopback; isolated temporary profile"]
    with tempfile.TemporaryDirectory(prefix="memorykit-android-") as tmp:
        profile = Path(tmp)
        proc = subprocess.Popen(["node", "scripts/memorykit-service.js"], cwd=REPO, text=True, stdout=subprocess.PIPE,
            env={**os.environ, "MEMORYKIT_DIR": tmp, "MEMORYKIT_PORT": "0", "MEMORYKIT_CONTAINER": "0", "MEMORYKIT_ORIGIN": ""})
        binding = None
        try:
            match = re.search(r"http://127\.0\.0\.1:(\d+)", proc.stdout.readline())
            if not match:
                raise RuntimeError("Could not start the fixture service")
            port = match.group(1)
            spec = "tcp:18794"
            phone.adb("reverse", "--no-rebind", spec, "tcp:" + port)
            binding = spec
            acceptance(phone, "http://127.0.0.1:" + port, profile, args.out, log)
            (args.out / "android-memorykit-test.txt").write_text("\n".join(log) + "\n", encoding="utf-8")
            print("\n".join(log))
        finally:
            proc.terminate()
            proc.wait(timeout=10)
            if binding:
                phone.adb("reverse", "--remove", binding)


if __name__ == "__main__":
    main()
