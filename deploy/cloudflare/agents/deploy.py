#!/usr/bin/env python3
"""Deploy one travel Agent with only its own secrets. Run from the target Cloudflare account."""
import argparse
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
from urllib.parse import urlsplit

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("agent", choices=["agent-a", "agent-b"])
parser.add_argument("--profile", required=True, type=Path)
parser.add_argument("--memorykit-origin", help="Use this standalone HTTPS vault instead of the service binding")
parser.add_argument("--config-dir", type=Path, default=Path(__file__).parent,
                    help="Directory containing role-specific Wrangler configs")
args = parser.parse_args()
origin_args = []
if args.memorykit_origin:
    origin = urlsplit(args.memorykit_origin)
    if (origin.scheme != "https" or not origin.hostname or origin.username or origin.password or
            args.memorykit_origin != "https://" + origin.netloc or origin.netloc != origin.netloc.lower()):
        parser.error("Use a canonical HTTPS origin without credentials, path, query or fragment")
    origin_args = ["--var", "AGENT_ID:" + args.agent, "--var", "MEMORYKIT_ORIGIN:" + args.memorykit_origin]
os.umask(0o077)
role = args.profile / args.agent
pair = (role / "pairing.key").read_text().strip()
pem = (role / ("travel.public.pem" if args.agent == "agent-a" else "travel.private.pem")).read_text()
invoke = role / "invoke.key"
if not invoke.exists():
    # Publish a complete key atomically, including when two deployers start together.
    with tempfile.NamedTemporaryFile(mode="w", dir=role) as tmp:
        tmp.write(secrets.token_urlsafe(32))
        tmp.flush()
        try:
            os.link(tmp.name, invoke)
        except FileExistsError:
            pass
key = invoke.read_text().strip()
if len(key) != 43 or not pair:
    raise ValueError("Invalid credentials in the Agent profile")
config = args.config_dir / (args.agent + ".jsonc")
if json.loads(config.read_text())["vars"]["AGENT_ID"] != args.agent:
    parser.error("Worker config role does not match the selected profile")
with tempfile.TemporaryDirectory() as tmp:
    upload = Path(tmp) / "secrets.json"
    upload.write_text(json.dumps({"INVOKE_KEY": key, "PAIRING_KEY": pair, "CONTENT_KEY": pem}))
    subprocess.run(["npx", "--yes", "wrangler@4.169.1", "deploy", "--config", str(config),
                    "--secrets-file", str(upload), *origin_args], check=True)
