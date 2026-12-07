#!/usr/bin/env python3
"""Enroll the two debug APK installations on an authorized handset, using a trusted ECS SSH alias."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import secrets
import shlex
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument('--serial', required=True)
parser.add_argument('--host', required=True)
parser.add_argument('--ssh-config')
args = parser.parse_args()
adb = ['adb', '-s', args.serial]
ssh = ['ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ClearAllForwardings=yes']
if args.ssh_config:
    ssh += ['-F', args.ssh_config]
root = Path(__file__).resolve().parent
# Replace only this role and installation. systemd reads the root-owned registry at startup.
register = """
import fcntl,json,os,sys,tempfile
from pathlib import Path
entry=json.load(sys.stdin)
role=entry['role']
assert role in ('agent-a','agent-b')
dest=Path('/etc/memorykit-agents')/role/'mobile.json'
with (dest.parent/'mobile.lock').open('a') as lock:
    fcntl.flock(lock,fcntl.LOCK_EX)
    clients=json.loads(dest.read_text())
    clients[entry['id']]={k:entry[k] for k in ('request','response')}
    with tempfile.NamedTemporaryFile(mode='w',dir=dest.parent,delete=False) as tmp:
        json.dump(clients,tmp)
        tmp.flush()
        os.fsync(tmp.fileno())
    os.replace(tmp.name,dest)
"""
for variant, suffix, role in [('writer', 'journal', 'agent-a'), ('planner', 'weekend', 'agent-b')]:
    pkg = 'com.fxp.memorykit.travel.' + suffix
    apk = root / f'build/outputs/apk/{variant}/debug/travel-apps-{variant}-debug.apk'
    subprocess.run([*adb, 'install', '-r', str(apk)], check=True, stdout=subprocess.DEVNULL)
    installed = subprocess.check_output([*adb, 'shell', 'pm', 'path', pkg], text=True).strip().removeprefix('package:')
    digest = subprocess.check_output([*adb, 'shell', 'sha256sum', installed], text=True).split()[0]
    if digest != hashlib.sha256(apk.read_bytes()).hexdigest():
        raise RuntimeError('Installed APK differs from the local build')
    key = lambda: base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip('=')
    # Keep the installation slot stable on repeated enrollment without disclosing the device serial.
    slot = hashlib.sha256((args.serial + '/' + pkg).encode()).hexdigest()[:32]
    payload = json.dumps(dict(role=role,id=slot,request=key(),response=key())).encode()
    subprocess.run([*adb, 'shell', 'am', 'force-stop', pkg], check=True)
    private_import = 'mkdir -p files && umask 077 && cat >files/provision.tmp && mv files/provision.tmp files/provision.json'
    subprocess.run([*adb,'shell','-T',shlex.join(['run-as',pkg,'sh','-c',private_import])],input=payload,check=True)
    staged = subprocess.check_output([*adb,'shell','run-as',pkg,'sha256sum','files/provision.json'],text=True).split()[0]
    if staged != hashlib.sha256(payload).hexdigest():
        raise RuntimeError('Device did not receive its enrollment')
    subprocess.run([*ssh,args.host,'python3 -c ' + shlex.quote(register)],input=payload,check=True)
    subprocess.run([*ssh,args.host,'systemctl restart memorykit-agent@'+role+' && systemctl is-active --quiet memorykit-agent@'+role],check=True)
    print(role, 'enrolled')
