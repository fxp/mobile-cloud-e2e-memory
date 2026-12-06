"""Authenticated HTTPS client for the two deployed travel Workers used by live acceptance."""
import json
import re
from pathlib import Path
from urllib import error, request


class DeployedAgents:
    def __init__(self, profile, opener, report, configs=Path(__file__).with_name("agents")):
        self.opener = opener
        self.keys = {}
        self.hosts = {}
        self.versions = {}
        self.session = None
        self.report = report
        for role in ("agent-a", "agent-b"):
            self.keys[role] = (profile / role / "invoke.key").read_text().strip()
            config = json.loads(configs.joinpath(role + ".jsonc").read_text())
            self.hosts[role] = "https://" + config["routes"][0]["pattern"]

    def call(self, role, path, body, expected, *, resume=False, credential=None):
        headers = {"Authorization": "Bearer " + (credential if credential is not None else self.keys[role]),
                   "Content-Type": "application/json", "User-Agent": "MemoryKit-Cloud-Agent-Acceptance/1"}
        if resume:
            if not self.session:
                raise RuntimeError("No existing cloud reader session")
            headers["X-Agent-Session"] = self.session
        req = request.Request(self.hosts[role] + path, headers=headers, data=json.dumps(body).encode())
        try:
            response = self.opener.open(req, timeout=25)
        except error.HTTPError as e:
            response = e
        with response:
            if response.status != expected:
                try:
                    code = json.load(response).get("code", "")
                except (ValueError, AttributeError):
                    code = ""
                detail = code if isinstance(code, str) and re.fullmatch(r"[A-Z0-9_]{1,64}", code) else "upstream"
                raise RuntimeError(f"{role} {path} expected {expected}, got {response.status} ({detail})")
            h = response.headers
            version = h.get("X-MemoryKit-Version")
            if h.get("X-MemoryKit-Agent") != role or not version or not h.get("CF-Ray"):
                raise RuntimeError("Missing deployed Worker identity or edge receipt")
            if self.versions.setdefault(role, version) != version:
                raise RuntimeError("Agent version changed during acceptance")
            if not resume and h.get("X-Agent-Session-Mode") == "resumed":
                raise RuntimeError("Unexpected reused session")
            if path == "/plan" and expected in (200, 403):
                if h.get("X-Agent-Session-Mode") != ("resumed" if resume else "fresh"):
                    raise RuntimeError("Wrong cloud reader session mode")
            return json.load(response)

    def preflight(self):
        for role, other in (("agent-a", "agent-b"), ("agent-b", "agent-a")):
            self.call(role, "/authorize", {}, 401, credential=self.keys[other])
            self.report(f"{role}: {self.hosts[role]} | deployed Worker {self.versions[role]} | other caller key rejected (401)")
        assert self.versions["agent-a"] != self.versions["agent-b"]
        assert self.call("agent-a", "/remember", {"preference": "synthetic-preflight"}, 403)["code"] == "MK_WRITE_NOT_AUTHORIZED"
        assert self.call("agent-b", "/plan", {"task": "synthetic-task"}, 403)["code"] == "MK_READ_NOT_AUTHORIZED"
        self.report("Cloud A write and fresh cloud B plan both denied before phone grants (403)")

    def remember(self, value):
        return self.call("agent-a", "/remember", {"preference": value}, 201)["id"]

    def recall(self, task, original):
        result = self.call("agent-b", "/plan", {"task": task, "keepSession": True}, 200)
        self.session = result["session"]
        assert result["recalled"] and result["message"] == task + " · 规划时采用的出行偏好：" + original

    def close(self):
        if self.session:
            self.call("agent-b", "/session/close", {}, 200, resume=True)
            self.session = None
